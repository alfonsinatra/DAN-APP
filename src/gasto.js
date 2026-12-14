// 💸 Contador REAL del gasto de IA: cada llamada al API de Anthropic se apunta con su bloque "usage"
// (entrada, escritura de caché 5 min y 1 h, lectura de caché, salida y búsquedas web) y su coste
// calculado con src/precios.js.
// KV: una clave por petición  gasto:AAAA-MM-DD:<hora>-<id>  (valor: detalle de cada llamada;
// metadatos: resumen para sumar sin leer el valor). Se guarda 400 días.
// Aviso: si el gasto del día pasa de GASTO_AVISO_USD (1 $ por defecto) se manda UN correo al día a
// GASTO_AVISO_EMAIL (a.diaz@dotics.es por defecto). Solo avisa: DAN sigue funcionando.
import Anthropic from "@anthropic-ai/sdk";
import { precioModelo, BUSQUEDA_WEB_USD } from "./precios.js";
import { enviarEmail, hayCorreo } from "./correo.js";

const hoyMadrid = (d = new Date()) => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" });
const familia = (m = "") => (/haiku/.test(m) ? "haiku" : /opus/.test(m) ? "opus" : "sonnet");
const r6 = (n) => Math.round(n * 1e6) / 1e6;

// Tokens de una respuesta del API (con la escritura de caché separada en 5 min y 1 h)
export function tokensDe(resp) {
  const u = resp?.usage || {};
  const w1h = u.cache_creation?.ephemeral_1h_input_tokens || 0;
  const w5 = u.cache_creation?.ephemeral_5m_input_tokens ?? Math.max(0, (u.cache_creation_input_tokens || 0) - w1h);
  return { in: u.input_tokens || 0, w5, w1h, cr: u.cache_read_input_tokens || 0, out: u.output_tokens || 0, ws: u.server_tool_use?.web_search_requests || 0 };
}

// Coste en USD de una llamada
export function costeLlamada(model, t) {
  let p = precioModelo(model);
  const totalEntrada = t.in + t.w5 + t.w1h + t.cr;
  if (p.limite && p.largo && totalEntrada > p.limite) p = p.largo;
  return (t.in * p.entrada + t.w5 * p.escritura_5m + t.w1h * p.escritura_1h + t.cr * p.lectura_cache + t.out * p.salida) / 1e6 + t.ws * BUSQUEDA_WEB_USD;
}

// Cliente de Anthropic que apunta todas sus llamadas. info = { usuario, origen }
// Uso: const ia = clienteIA(env, { usuario, origen: "chat" }); await ia.beta.messages.create(...); await ia.guardar(ctx);
export function clienteIA(env, info = {}) {
  const c = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const llamadas = [];
  const apuntar = (r) => {
    if (!r?.usage) return r;
    const t = tokensDe(r);
    llamadas.push({ ts: Date.now(), m: r.model || "", ...t, usd: r6(costeLlamada(r.model || "", t)) });
    return r;
  };
  const envolver = (obj) => ({ create: async (p, o) => apuntar(await obj.create(p, o)) });
  let guardado = false;
  return {
    messages: envolver(c.messages),
    beta: { messages: envolver(c.beta.messages) },
    llamadas,
    coste: () => llamadas.reduce((s, l) => s + l.usd, 0),
    guardar: (ctx) => {
      if (guardado || !llamadas.length) return Promise.resolve();
      guardado = true;
      const t = guardarGasto(env, info, llamadas).catch((e) => console.error("Gasto IA", e?.message));
      if (ctx?.waitUntil) { ctx.waitUntil(t); return Promise.resolve(); }
      return t;
    },
  };
}

export async function guardarGasto(env, info, llamadas) {
  if (!env.DAN_KV || !llamadas.length) return;
  const ahora = new Date();
  const dia = hoyMadrid(ahora);
  const hora = ahora.toLocaleTimeString("es-ES", { timeZone: "Europe/Madrid", hour12: false }).replace(/:/g, "");
  const usd = r6(llamadas.reduce((s, l) => s + l.usd, 0));
  const mods = {};
  for (const l of llamadas) { const f = familia(l.m); mods[f] = (mods[f] || 0) + 1; }
  const meta = { u: String(info.usuario || "sistema").slice(0, 40), o: String(info.origen || "chat").slice(0, 20), usd, n: llamadas.length, mo: mods, ws: llamadas.reduce((s, l) => s + l.ws, 0) };
  if (info.ruta) meta.r = String(info.ruta).slice(0, 12);
  await env.DAN_KV.put(`gasto:${dia}:${hora}-${crypto.randomUUID().slice(0, 6)}`, JSON.stringify({ ...meta, llamadas }), { metadata: meta, expirationTtl: 60 * 60 * 24 * 400 });
  await avisoGasto(env, dia, usd).catch((e) => console.error("Aviso gasto", e?.message));
}

// Lee todas las entradas de un prefijo (paginando) y devuelve sus metadatos
async function listar(env, prefijo) {
  const out = [];
  let cursor;
  for (let i = 0; i < 20; i++) {
    const r = await env.DAN_KV.list({ prefix: prefijo, cursor, limit: 1000 });
    for (const k of r.keys) if (k.metadata) out.push({ dia: k.name.slice(6, 16), ...k.metadata });
    if (r.list_complete || !r.cursor) break;
    cursor = r.cursor;
  }
  return out;
}

function sumarDias(iso, n) { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

// Entradas entre dos fechas (incluidas)
export async function gastoEntre(env, desde, hasta) {
  const meses = new Set();
  for (let d = desde; d <= hasta; d = sumarDias(d, 1)) meses.add(d.slice(0, 7));
  const todas = (await Promise.all([...meses].map((m) => listar(env, `gasto:${m}`)))).flat();
  return todas.filter((e) => e.dia >= desde && e.dia <= hasta);
}

function totalizar(entradas) {
  const t = { usd: 0, peticiones: 0, llamadas: 0, busquedas: 0, modelos: {}, usuarios: {}, origenes: {}, rutas: {} };
  for (const e of entradas) {
    t.usd += e.usd || 0; t.peticiones++; t.llamadas += e.n || 0; t.busquedas += e.ws || 0;
    for (const [m, n] of Object.entries(e.mo || {})) t.modelos[m] = (t.modelos[m] || 0) + n;
    const u = (t.usuarios[e.u] = t.usuarios[e.u] || { usd: 0, peticiones: 0 }); u.usd += e.usd || 0; u.peticiones++;
    const o = (t.origenes[e.o] = t.origenes[e.o] || { usd: 0, peticiones: 0 }); o.usd += e.usd || 0; o.peticiones++;
    if (e.r) t.rutas[e.r] = (t.rutas[e.r] || 0) + 1;
  }
  const redo = (x) => Math.round(x * 10000) / 10000;
  t.usd = redo(t.usd);
  for (const x of [...Object.values(t.usuarios), ...Object.values(t.origenes)]) x.usd = redo(x.usd);
  return t;
}

// Total de hoy, de la semana (lunes a hoy) y del mes, más el desglose del mes por día
export async function resumenGasto(env, hasta) {
  const hoy = /^\d{4}-\d{2}-\d{2}$/.test(hasta || "") ? hasta : hoyMadrid();
  const dow = (new Date(hoy + "T12:00:00Z").getUTCDay() + 6) % 7; // 0 = lunes
  const lunes = sumarDias(hoy, -dow);
  const ini = hoy.slice(0, 8) + "01";
  const desde = lunes < ini ? lunes : ini;
  const e = await gastoEntre(env, desde, hoy);
  const porDia = {};
  for (const x of e) if (x.dia >= ini) porDia[x.dia] = Math.round(((porDia[x.dia] || 0) + (x.usd || 0)) * 10000) / 10000;
  return {
    hoy: totalizar(e.filter((x) => x.dia === hoy)),
    semana: totalizar(e.filter((x) => x.dia >= lunes)),
    mes: totalizar(e.filter((x) => x.dia >= ini)),
    por_dia: porDia,
    aviso_usd: Number(env.GASTO_AVISO_USD || 1),
  };
}

// ⚠️ Aviso por correo si el día pasa del límite (una vez al día)
async function avisoGasto(env, dia, ultimo) {
  const limite = Number(env.GASTO_AVISO_USD || 1);
  if (!(limite > 0)) return;
  const flag = `gasto:aviso:${dia}`;
  if (await env.DAN_KV.get(flag)) return;
  const e = await gastoEntre(env, dia, dia);
  // la lista de KV puede tardar unos segundos en incluir lo último: lo sumamos si no aparece
  let total = e.reduce((s, x) => s + (x.usd || 0), 0);
  if (total < limite) total += ultimo;
  if (total < limite) return;
  await env.DAN_KV.put(flag, "1", { expirationTtl: 60 * 60 * 48 });
  const to = String(env.GASTO_AVISO_EMAIL || "a.diaz@dotics.es").split(",").map((s) => s.trim()).filter(Boolean);
  if (!hayCorreo(env) || !to.length) return;
  const t = totalizar(e);
  const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const filas = Object.entries(t.usuarios).sort((a, b) => b[1].usd - a[1].usd).map(([u, x]) => `<tr><td style="padding:4px 10px">${esc(u)}</td><td align="right" style="padding:4px 10px">${x.peticiones}</td><td align="right" style="padding:4px 10px">${x.usd.toFixed(2)} $</td></tr>`).join("");
  const html = `<p style="font-family:Arial">Hoy (${esc(dia)}) el gasto de IA de DAN ha pasado de <b>${limite.toFixed(2)} $</b>: lleva <b>${total.toFixed(2)} $</b>.</p>
<p style="font-family:Arial">DAN sigue funcionando con normalidad; esto es solo un aviso. Llamadas: Haiku ${t.modelos.haiku || 0}, Sonnet ${t.modelos.sonnet || 0}. Búsquedas web: ${t.busquedas}.</p>
<table border="1" cellspacing="0" style="border-collapse:collapse;font-family:Arial;font-size:14px"><tr><th>Quién</th><th>Peticiones</th><th>Gasto</th></tr>${filas}</table>
<p style="font-family:Arial;color:#666">Detalle en DAN → 👑 → 📊 Estadísticas. Solo se avisa una vez al día.</p>`;
  await enviarEmail(env, { microsoft: true, from: env.MAIL_FROM || "DAN <onboarding@resend.dev>", to, subject: `[DAN] ⚠️ Gasto de IA de hoy: ${total.toFixed(2)} $`, html });
}

// 📧 Correo diario (L-V, 17:00 Madrid; pedido por Alfonso 14-12-2026): gasto real de cada persona,
// modelo usado y tipos de consulta (temas de consultas.js). Var GASTO_DIARIO_EMAIL (por defecto
// a.diaz@dotics.es), GASTO_DIARIO_HORA (17), GASTO_DIARIO="0" lo apaga. KV gasto:diario:<fecha>.
export async function cronGastoDiario(env, ahora = new Date()) {
  if (!env.DAN_KV || env.GASTO_DIARIO === "0") return;
  const dia = hoyMadrid(ahora);
  const hora = Number(ahora.toLocaleTimeString("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", hour12: false }).slice(0, 2));
  const dow = new Date(dia + "T12:00:00Z").getUTCDay();
  if (dow === 0 || dow === 6 || hora < Number(env.GASTO_DIARIO_HORA || 17)) return;
  const flag = `gasto:diario:${dia}`;
  if (await env.DAN_KV.get(flag)) return;
  await env.DAN_KV.put(flag, "1", { expirationTtl: 60 * 60 * 72 });
  const r = await correoGastoDiario(env, dia);
  if (!r.ok) await env.DAN_KV.delete(flag); // se reintenta en el siguiente cron
  return r;
}

export async function datosDia(env, dia) {
  const e = await gastoEntre(env, dia, dia);
  const t = totalizar(e);
  const porUsuario = {};
  for (const x of e) {
    const u = (porUsuario[x.u] = porUsuario[x.u] || { usd: 0, peticiones: 0, haiku: 0, sonnet: 0, temas: {}, consultas: 0 });
    u.usd += x.usd || 0; u.peticiones++;
    u.haiku += x.mo?.haiku || 0; u.sonnet += x.mo?.sonnet || 0;
  }
  // Temas de las consultas del día (registro de consultas.js)
  const lista = await env.DAN_KV.list({ prefix: `consultas:${dia.slice(0, 7)}:` }).catch(() => ({ keys: [] }));
  for (const k of lista.keys) {
    const user = k.name.split(":").slice(2).join(":");
    const l = (await env.DAN_KV.get(k.name, "json").catch(() => null)) || [];
    for (const c of l) {
      if (hoyMadrid(new Date(c.ts)) !== dia) continue;
      const u = (porUsuario[user] = porUsuario[user] || { usd: 0, peticiones: 0, haiku: 0, sonnet: 0, temas: {}, consultas: 0 });
      u.consultas++;
      u.temas[c.tema || "Otras consultas"] = (u.temas[c.tema || "Otras consultas"] || 0) + 1;
    }
  }
  return { dia, total: t, porUsuario };
}

export async function correoGastoDiario(env, dia = hoyMadrid()) {
  const to = String(env.GASTO_DIARIO_EMAIL || "a.diaz@dotics.es").split(",").map((s) => s.trim()).filter(Boolean);
  if (!hayCorreo(env) || !to.length) return { ok: false, motivo: "Correo no configurado." };
  const { total: t, porUsuario } = await datosDia(env, dia);
  const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const $ = (n) => (Number(n) || 0).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " $";
  const fecha = new Date(dia + "T12:00:00Z").toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" });
  const filas = Object.entries(porUsuario).sort((a, b) => b[1].usd - a[1].usd).map(([n, u]) => {
    const temas = Object.entries(u.temas).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${esc(k)} (${v})`).join(", ") || "-";
    const nombre = n === "sistema" ? "Automático (Carolina, documentos, traducciones…)" : n;
    return `<tr><td style="padding:4px 8px">${esc(nombre)}</td><td align="right" style="padding:4px 8px">${u.consultas || u.peticiones}</td><td align="right" style="padding:4px 8px">${u.haiku} / ${u.sonnet}</td><td align="right" style="padding:4px 8px"><b>${$(u.usd)}</b></td><td style="padding:4px 8px">${temas}</td></tr>`;
  }).join("");
  const html = Object.keys(porUsuario).length
    ? `<p style="font-family:Arial">Gasto de IA de DAN del ${esc(fecha)} (hasta ahora): <b>${$(t.usd)}</b> en ${t.peticiones} peticiones. Llamadas a Haiku: ${t.modelos.haiku || 0} · a Sonnet: ${t.modelos.sonnet || 0} · búsquedas web: ${t.busquedas}.</p>
<table border="1" cellspacing="0" style="border-collapse:collapse;font-family:Arial;font-size:13px"><tr><th>Quién</th><th>Consultas</th><th>Haiku / Sonnet</th><th>Gasto</th><th>Tipos de consulta</th></tr>${filas}</table>
<p style="font-family:Arial;color:#666;font-size:12px">Coste calculado con el bloque «usage» de cada respuesta del API y los precios oficiales de Anthropic. Lo que se gaste después de esta hora se ve en DAN → 👑 → 📊.</p>`
    : `<p style="font-family:Arial">Hoy (${esc(fecha)}) nadie ha usado la IA de DAN: gasto 0,00 $.</p>`;
  const res = await enviarEmail(env, { microsoft: true, from: env.MAIL_FROM || "DAN <onboarding@resend.dev>", to, subject: `[DAN] Consumo de IA de hoy: ${$(t.usd)}`, html });
  return { ok: !!res?.ok, destino: to.join(", ") };
}
