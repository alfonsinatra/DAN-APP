import { enviarEmail, hayCorreo } from "./correo.js";
// Estadísticas de uso de DAN (solo para el administrador).
// Se guarda un contador por día en KV: "stats:AAAA-MM-DD". Cada petición suma lo suyo.
import { esAdmin } from "./recordatorios.js";
import { eur } from "./presupuesto.js";

const hoyMadrid = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" });
const horaMadrid = () => new Date().toLocaleTimeString("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", hour12: false }).slice(0, 2);
function sumarDias(iso, n) {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Precios oficiales en src/precios.js (este cálculo es el antiguo por tokens sumados; el gasto real
// por llamada está en src/gasto.js)
import { precioModelo, BUSQUEDA_WEB_USD } from "./precios.js";
const MODELO_FAMILIA = { sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-5-5", opus: "claude-opus-5-5" };

// Suma profunda de números: a += b
function sumar(a, b) {
  for (const [k, v] of Object.entries(b || {})) {
    if (typeof v === "number") a[k] = (a[k] || 0) + v;
    else if (v && typeof v === "object") sumar((a[k] = a[k] && typeof a[k] === "object" ? a[k] : {}), v);
  }
  return a;
}

// Registra un evento de uso. delta: objeto de contadores a sumar al día de hoy.
export async function registrar(env, ctx, user, delta) {
  if (!env.DAN_KV) return;
  const tarea = (async () => {
    try {
      const key = `stats:${hoyMadrid()}`;
      const dia = (await env.DAN_KV.get(key, "json")) || {};
      sumar(dia, delta);
      if (user) sumar(dia, { usuarios: { [user]: { peticiones: 1 } }, horas: { [horaMadrid()]: 1 } });
      await env.DAN_KV.put(key, JSON.stringify(dia), { expirationTtl: 60 * 60 * 24 * 400 });
    } catch (e) {
      console.error("Stats", e?.message);
    }
  })();
  if (ctx?.waitUntil) ctx.waitUntil(tarea);
  else await tarea;
}

// Uso del modelo en una respuesta
export function usoModelo(resp) {
  const u = resp?.usage || {};
  const m = /haiku/.test(resp?.model || "") ? "haiku" : /opus/.test(resp?.model || "") ? "opus" : "sonnet";
  return {
    tokens: { [m]: { entrada: u.input_tokens || 0, escritura: (u.cache_creation_input_tokens || 0) - (u.cache_creation?.ephemeral_1h_input_tokens || 0), escritura_1h: u.cache_creation?.ephemeral_1h_input_tokens || 0, salida: u.output_tokens || 0, cache: u.cache_read_input_tokens || 0 } },
    busquedas_web: u.server_tool_use?.web_search_requests || 0,
  };
}

// Junta varios días
export async function leerPeriodo(env, dias, hasta) {
  const hoy = /^\d{4}-\d{2}-\d{2}$/.test(hasta || "") ? hasta : hoyMadrid();
  const fechas = Array.from({ length: dias }, (_, i) => sumarDias(hoy, -i)).reverse();
  const docs = await Promise.all(fechas.map((f) => env.DAN_KV.get(`stats:${f}`, "json").catch(() => null)));
  const total = {};
  const porDia = fechas.map((f, i) => {
    sumar(total, docs[i] || {});
    return { fecha: f, consultas: docs[i]?.consultas || 0 };
  });
  return { desde: fechas[0], hasta: hoy, dias, total, porDia };
}

export function costeUSD(tokens = {}, busquedas = 0) {
  let c = busquedas * BUSQUEDA_WEB_USD;
  for (const [m, t] of Object.entries(tokens)) {
    const p = precioModelo(MODELO_FAMILIA[m] || m);
    c += ((t.entrada || 0) * p.entrada + (t.escritura || 0) * p.escritura_5m + (t.escritura_1h || 0) * p.escritura_1h + (t.salida || 0) * p.salida + (t.cache || 0) * p.lectura_cache) / 1e6;
  }
  return c;
}

// Resumen listo para mostrar, leer o enviar
export async function resumen(env, dias, hastaF) {
  const { desde, hasta, total: t, porDia } = await leerPeriodo(env, dias, hastaF);
  const usuarios = Object.entries(t.usuarios || {})
    .map(([nombre, u]) => ({ nombre, consultas: u.consultas || 0, fotos: u.fotos || 0, pdfs: u.pdfs || 0, dictados: u.dictados || 0, partes: u.partes || 0, presupuestos: u.presupuestos || 0 }))
    .sort((a, b) => b.consultas - a.consultas);
  const horas = Array.from({ length: 24 }, (_, h) => (t.horas || {})[String(h).padStart(2, "0")] || 0);
  const pico = horas.indexOf(Math.max(...horas));
  const pres = t.presupuestos || {};
  const partes = t.partes || {};
  return {
    periodo: dias === 1 ? "hoy" : `últimos ${dias} días`,
    desde, hasta,
    consultas: t.consultas || 0,
    usuarios_activos: usuarios.filter((u) => u.consultas || u.dictados || u.partes).length,
    usuarios,
    fotos: t.fotos || 0,
    pdfs: t.pdfs || 0,
    dictados: t.dictados || 0,
    voz_caracteres: t.voz_caracteres || 0,
    busquedas_web: t.busquedas_web || 0,
    presupuestos: {
      DOTICS: { n: pres.DOTICS?.n || 0, importe: eur(pres.DOTICS?.base_c || 0) + " €" },
      NANS: { n: pres.NANS?.n || 0, importe: eur(pres.NANS?.base_c || 0) + " €" },
    },
    subcontratas: { n: t.subcontratas?.n || 0, coste: eur(t.subcontratas?.coste_c || 0) + " €", venta: eur(t.subcontratas?.venta_c || 0) + " €", margen: eur((t.subcontratas?.venta_c || 0) - (t.subcontratas?.coste_c || 0)) + " €" },
    partes: { DOTICS: partes.DOTICS || 0, NANS: partes.NANS || 0 },
    herramientas: t.herramientas || {},
    errores: t.errores || 0,
    hora_pico: Math.max(...horas) ? `${String(pico).padStart(2, "0")}:00` : "-",
    horas,
    por_dia: porDia,
    coste_api_usd: Math.round(costeUSD(t.tokens, t.busquedas_web) * 100) / 100,
    coste_por_consulta_cent: t.consultas ? Math.round((costeUSD(t.tokens, t.busquedas_web) / t.consultas) * 1000) / 10 : 0,
    consultas_rapidas: t.rapidas || 0,
    pct_rapidas: t.consultas ? Math.round(((t.rapidas || 0) / t.consultas) * 100) : 0,
    pct_cache: (() => { let lei = 0, tot = 0; for (const x of Object.values(t.tokens || {})) { lei += x.cache || 0; tot += (x.cache || 0) + (x.entrada || 0) + (x.escritura || 0) + (x.escritura_1h || 0); } return tot ? Math.round((lei / tot) * 100) : 0; })(),
  };
}

// ---------- Herramienta para DAN (solo administrador) ----------

export const TOOL_ESTADISTICAS = {
  name: "estadisticas",
  description: "Estadísticas de uso de DAN (consultas por técnico, presupuestos, partes, subcontratas, coste del API...). SOLO para el administrador.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["dias"],
    properties: { dias: { type: "integer", description: "Días hacia atrás incluyendo hoy: 1 = hoy, 7 = semana, 30 = mes (máximo 90)." } },
  },
};

export async function estadisticasTool(env, input, user) {
  if (!esAdmin(env, user)) return { error: "Las estadísticas solo las puede ver el administrador." };
  if (!env.DAN_KV) return { error: "Las estadísticas no están disponibles (falta KV)." };
  const r = await resumen(env, Math.min(90, Math.max(1, parseInt(input?.dias, 10) || 7)));
  delete r.horas;
  delete r.por_dia;
  return { resultado: r };
}

// ---------- Correo con el resumen ----------

export async function enviarResumen(env, dias, user) {
  const to = String(env.ADMIN_EMAIL || env.REVIEW_EMAIL || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!hayCorreo(env) || !to.length) return { ok: false, motivo: "Correo no configurado (falta RESEND_API_KEY o ADMIN_EMAIL/REVIEW_EMAIL)." };
  const r = await resumen(env, dias);
  const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const fila = (k, v) => `<tr><td style="padding:4px 10px">${esc(k)}</td><td style="padding:4px 10px" align="right"><b>${esc(v)}</b></td></tr>`;
  const html = `<h2 style="font-family:Arial">D.A.N. · Estadísticas (${esc(r.periodo)})</h2>
<p style="font-family:Arial">Del ${esc(r.desde)} al ${esc(r.hasta)}. Pedido por ${esc(user)}.</p>
<table border="1" cellspacing="0" style="border-collapse:collapse;font-family:Arial;font-size:14px">
${fila("Consultas a DAN", r.consultas)}${fila("Usuarios activos", r.usuarios_activos)}${fila("Fotos analizadas", r.fotos)}${fila("PDF leídos", r.pdfs)}
${fila("Dictados por voz", r.dictados)}${fila("Búsquedas en internet", r.busquedas_web)}
${fila("Presupuestos DOTICS", `${r.presupuestos.DOTICS.n} · ${r.presupuestos.DOTICS.importe}`)}${fila("Presupuestos NANS", `${r.presupuestos.NANS.n} · ${r.presupuestos.NANS.importe}`)}
${fila("Subcontratas convertidas", `${r.subcontratas.n} · venta ${r.subcontratas.venta} · margen ${r.subcontratas.margen}`)}
${fila("Partes DOTICS / NANS", `${r.partes.DOTICS} / ${r.partes.NANS}`)}${fila("Hora de más uso", r.hora_pico)}${fila("Errores", r.errores)}
${fila("Coste aprox. del API de IA", `${r.coste_api_usd} USD`)}</table>
<h3 style="font-family:Arial">Por usuario</h3>
<table border="1" cellspacing="0" style="border-collapse:collapse;font-family:Arial;font-size:14px"><tr><th>Usuario</th><th>Consultas</th><th>Fotos</th><th>Dictados</th><th>Partes</th><th>Presup.</th></tr>
${r.usuarios.map((u) => `<tr><td style="padding:4px 10px">${esc(u.nombre)}</td><td align="right">${u.consultas}</td><td align="right">${u.fotos}</td><td align="right">${u.dictados}</td><td align="right">${u.partes}</td><td align="right">${u.presupuestos}</td></tr>`).join("")}</table>`;
  const res = await enviarEmail(env, { from: env.MAIL_FROM || "DAN <onboarding@resend.dev>", to, subject: `[DAN] Estadísticas · ${r.periodo}`, html });
  if (!res.ok) return { ok: false, motivo: `El servicio de correo respondió ${res.status}` };
  return { ok: true, destino: to.join(", ") };
}
