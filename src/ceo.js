// Funciones de administrador (CEO): registro de presupuestos y partes, embudo de presupuestos,
// horas por técnico, preguntas libres sobre la empresa, avisos, mapa del equipo y resumen semanal.
// Todo solo para el administrador (ADMINS). Se guarda en DAN_KV por meses: reg:pres:AAAA-MM y reg:parte:AAAA-MM.
import { listaLeads, cambiarEstadoLead, avisosLeads } from "./leads.js";
import { esAdmin } from "./recordatorios.js";
import { eur } from "./presupuesto.js";
import { resumen } from "./estadisticas.js";
import { resumenEncuestas, encuestasRango } from "./encuesta.js";
import { mantenimientosPendientes } from "./servicio.js";
import { leerAgenda } from "./agenda.js";
import { EMPRESAS } from "./empresas.js";
import { resumenAverias } from "./trello.js";

const TZ = "Europe/Madrid";
const hoyMadrid = () => new Date().toLocaleDateString("sv-SE", { timeZone: TZ });
const mes = (iso) => iso.slice(0, 7);
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const aC = (s) => (typeof s === "number" ? Math.round(s * 100) : Math.round(parseFloat(String(s || "0").replace(/[^\d,.-]/g, "").replace(/\./g, "").replace(",", ".")) * 100) || 0);
const TTL = 60 * 60 * 24 * 800; // ~2 años
const ESTADOS = ["pendiente", "aceptado", "rechazado"];

function diasEntre(a, b) { return Math.round((new Date(b + "T12:00:00Z") - new Date(a + "T12:00:00Z")) / 86400000); }
function mesesEntre(desde, hasta) {
  const out = [];
  let [y, m] = desde.slice(0, 7).split("-").map(Number);
  const [y2, m2] = hasta.slice(0, 7).split("-").map(Number);
  while (y < y2 || (y === y2 && m <= m2)) { out.push(`${y}-${String(m).padStart(2, "0")}`); if (++m > 12) { m = 1; y++; } if (out.length > 36) break; }
  return out;
}
async function leerMes(env, tipo, m) { return (await env.DAN_KV.get(`reg:${tipo}:${m}`, "json").catch(() => null)) || []; }
async function leerRango(env, tipo, desde, hasta) {
  const listas = await Promise.all(mesesEntre(desde, hasta).map((m) => leerMes(env, tipo, m)));
  return listas.flat().filter((r) => r.fecha >= desde && r.fecha <= hasta);
}

// ---------- Registro (lo llama el servidor al crear presupuestos y partes) ----------

export async function registrarPresupuesto(env, r, tecnico, subcontrata) {
  if (!env.DAN_KV) return;
  const fecha = hoyMadrid();
  const reg = {
    numero: r.numero, empresa: r.empresa, fecha, tecnico,
    cliente: r.cliente || "", titulo: r.titulo || "",
    base_c: aC(r.venta_base || r.base), coste_c: subcontrata ? aC(r.coste_subcontrata) : null,
    subcontrata: !!subcontrata, estado: "pendiente", estado_fecha: fecha,
    email: String(r.email || "").trim(), telefono: String(r.telefono || "").trim(),
  };
  const key = `reg:pres:${mes(fecha)}`;
  const lista = await leerMes(env, "pres", mes(fecha));
  lista.push(reg);
  await env.DAN_KV.put(key, JSON.stringify(lista), { expirationTtl: TTL });
  await env.DAN_KV.put(`reg:presidx:${r.numero}`, mes(fecha), { expirationTtl: TTL });
}

export async function registrarParte(env, r) {
  if (!env.DAN_KV || !r) return;
  const fecha = hoyMadrid();
  const lista = await leerMes(env, "parte", mes(fecha));
  lista.push({ ...r, fecha });
  await env.DAN_KV.put(`reg:parte:${mes(fecha)}`, JSON.stringify(lista), { expirationTtl: TTL });
}

export async function cambiarEstado(env, numero, estado) {
  if (!ESTADOS.includes(estado)) return { error: `Estado no válido. Usa: ${ESTADOS.join(", ")}.` };
  const m = await env.DAN_KV.get(`reg:presidx:${String(numero).trim()}`);
  if (!m) return { error: `No encuentro el presupuesto ${numero}.` };
  const lista = await leerMes(env, "pres", m);
  const p = lista.find((x) => x.numero === String(numero).trim());
  if (!p) return { error: `No encuentro el presupuesto ${numero}.` };
  p.estado = estado;
  p.estado_fecha = hoyMadrid();
  await env.DAN_KV.put(`reg:pres:${m}`, JSON.stringify(lista), { expirationTtl: TTL });
  return { resultado: { numero: p.numero, cliente: p.cliente, estado } };
}

// ---------- Consultas ----------

const fmtPres = (p) => ({ numero: p.numero, fecha: p.fecha, empresa: p.empresa, cliente: p.cliente, titulo: p.titulo, tecnico: p.tecnico,
  importe: eur(p.base_c) + " €", ...(p.subcontrata ? { subcontrata: true, margen: eur(p.base_c - (p.coste_c || 0)) + " €" } : {}),
  estado: p.estado, dias_desde: diasEntre(p.fecha, hoyMadrid()),
  ...(p.email ? { email: p.email } : {}), ...(p.telefono ? { telefono: p.telefono } : {}), ...(p.reclamado ? { reclamado: p.reclamado } : {}) });

export async function embudo(env, desde, hasta) {
  const lista = await leerRango(env, "pres", desde, hasta);
  const por = (e) => lista.filter((p) => p.estado === e);
  const suma = (l) => l.reduce((n, p) => n + (p.base_c || 0), 0);
  const ac = por("aceptado"), re = por("rechazado"), pe = por("pendiente");
  const cerrados = ac.length + re.length;
  return {
    desde, hasta, total: lista.length, importe_total: eur(suma(lista)) + " €",
    aceptados: { n: ac.length, importe: eur(suma(ac)) + " €" },
    rechazados: { n: re.length, importe: eur(suma(re)) + " €" },
    pendientes: { n: pe.length, importe: eur(suma(pe)) + " €" },
    tasa_aceptacion: cerrados ? Math.round((ac.length / cerrados) * 100) + " %" : "-",
    pendientes_mas_de_7_dias: pe.filter((p) => diasEntre(p.fecha, hoyMadrid()) > 7).map(fmtPres),
    lista: lista.slice().reverse().map(fmtPres),
  };
}

export async function horasTecnicos(env, desde, hasta) {
  const partes = await leerRango(env, "parte", desde, hasta);
  const h = {};
  for (const p of partes) for (const t of p.tecnicos || []) {
    const k = String(t).trim();
    h[k] = h[k] || { horas: 0, partes: 0 };
    h[k].horas += Number(p.horas_por_tecnico) || 0;
    h[k].partes++;
  }
  return { desde, hasta, partes: partes.length, por_tecnico: Object.entries(h).map(([tecnico, v]) => ({ tecnico, horas: Math.round(v.horas * 100) / 100, partes: v.partes })).sort((a, b) => b.horas - a.horas) };
}

// ---------- Margen real por obra ----------
// Venta = importe del presupuesto. Coste real = horas de los partes vinculados x COSTE_HORA + material de esos partes
// + (si viene de subcontrata) lo que cobra el subcontratista.

const costeHoraC = (env) => aC(env.COSTE_HORA || 25);

async function partesRecientes(env, meses = 12) {
  const hoy = hoyMadrid();
  const desde = new Date(Date.now() - meses * 31 * 86400000).toLocaleDateString("sv-SE", { timeZone: TZ });
  return leerRango(env, "parte", desde, hoy);
}

export async function margenObras(env, desde, hasta, filtro = "") {
  const [pres, partes] = await Promise.all([leerRango(env, "pres", desde, hasta), partesRecientes(env)]);
  const hC = costeHoraC(env);
  const f = norm(filtro);
  const obras = pres.filter((p) => !f || norm(`${p.numero} ${p.cliente} ${p.titulo} ${p.empresa}`).includes(f)).map((p) => {
    const ps = partes.filter((x) => x.presupuesto && x.presupuesto === p.numero);
    const horas = ps.reduce((n, x) => n + (Number(x.horas_totales) || 0), 0);
    const manoC = Math.round(horas * hC);
    const matC = ps.reduce((n, x) => n + (x.coste_material != null ? Math.round(x.coste_material * 100) : 0), 0);
    const sinMaterial = ps.filter((x) => x.coste_material == null).length;
    const subC = p.subcontrata ? p.coste_c || 0 : 0;
    const costeC = manoC + matC + subC;
    const margenC = p.base_c - costeC;
    return {
      numero: p.numero, cliente: p.cliente, estado: p.estado, venta: eur(p.base_c) + " €",
      partes: ps.map((x) => x.numero), horas, mano_obra: eur(manoC) + " €", material: eur(matC) + " €",
      ...(p.subcontrata ? { subcontrata: eur(subC) + " €" } : {}),
      coste_real: eur(costeC) + " €", margen_real: eur(margenC) + " €",
      margen_pct: p.base_c ? String(Math.round((margenC / p.base_c) * 1000) / 10).replace(".", ",") + " %" : "-",
      aviso: !ps.length ? "Sin partes vinculados todavía" : sinMaterial ? `${sinMaterial} parte(s) sin coste de material` : "",
      venta_c: p.base_c, margen_c: margenC,
    };
  });
  return { desde, hasta, coste_hora: eur(hC) + " €/h", obras };
}

export async function vincularParte(env, numeroParte, presupuesto, costeMaterial) {
  const n = String(numeroParte || "").trim().toUpperCase();
  const hoy = hoyMadrid();
  for (const m of mesesEntre(new Date(Date.now() - 12 * 31 * 86400000).toLocaleDateString("sv-SE", { timeZone: TZ }), hoy).reverse()) {
    const lista = await leerMes(env, "parte", m);
    const x = lista.find((p) => p.numero === n);
    if (!x) continue;
    if (presupuesto) x.presupuesto = String(presupuesto).trim().toUpperCase();
    if (costeMaterial !== null && costeMaterial !== undefined && costeMaterial !== "" && Number.isFinite(Number(costeMaterial))) x.coste_material = Number(costeMaterial);
    await env.DAN_KV.put(`reg:parte:${m}`, JSON.stringify(lista), { expirationTtl: TTL });
    return { resultado: { parte: x.numero, presupuesto: x.presupuesto || "", coste_material: x.coste_material } };
  }
  return { error: `No encuentro el parte ${n}.` };
}

// ---------- Herramienta para DAN (solo administrador) ----------

export const TOOL_EMPRESA = {
  name: "datos_empresa",
  description:
    "SOLO para el administrador. Consulta los presupuestos y partes de trabajo que se han hecho con DAN, y cambia el estado de un presupuesto. " +
    "Úsala para preguntas como '¿cuánto hemos presupuestado a Serveo este año?', '¿qué presupuestos siguen pendientes?', '¿cuántas horas ha hecho Vasyl este mes?', " +
    "'el presupuesto DAN-DOT-0005 lo han aceptado', '¿qué margen real hemos sacado en la obra de Serveo?' (margen_obras) " +
    "o 'el parte DAN-PT-DOT-0003 es del presupuesto DAN-DOT-0005 y llevó 120 € de material' (vincular_parte, con numero = presupuesto). " +
    "averias: averías del mes (creadas, aceptadas, resueltas, anuladas con motivo, devueltas). encuestas: valoraciones de los clientes (media, por técnico, notas bajas). reclamar: texto para reclamar un presupuesto sin respuesta (numero) y lo marca como reclamado. leads: clientes que han llamado a Carolina (el chatbot telefónico) (sin contestar, contactados, visitas, presupuestados, ganados, perdidos; cada uno con su WhatsApp preparado). estado_lead: cambia el estado de uno (numero = nombre, teléfono o id; estado = contactado, visita, presupuestado, ganado o perdido; texto = nota opcional). Los importes son sin IVA.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["accion", "desde", "hasta", "texto", "numero", "estado", "parte", "coste_material"],
    properties: {
      accion: { type: "string", enum: ["presupuestos", "partes", "horas_tecnicos", "cambiar_estado", "margen_obras", "vincular_parte", "encuestas", "reclamar", "averias", "leads", "estado_lead"] },
      desde: { type: "string", description: "AAAA-MM-DD. Por defecto el 1 de enero del año actual." },
      hasta: { type: "string", description: "AAAA-MM-DD. Por defecto hoy." },
      texto: { type: "string", description: "Filtro opcional: cliente, técnico, empresa (DOTICS/NANS), estado o palabra del título. Vacío = todo." },
      numero: { type: "string", description: "cambiar_estado: número del presupuesto (ej. DAN-DOT-0005). estado_lead: nombre, teléfono o id del cliente de Carolina. Vacío si no." },
      estado: { type: "string", description: "cambiar_estado: pendiente, aceptado o rechazado. estado_lead: contactado, visita, presupuestado, ganado o perdido. Vacío si no." },
      parte: { type: "string", description: "vincular_parte: número del parte (ej. DAN-PT-DOT-0003). Vacío si no." },
      coste_material: { type: ["number", "null"], description: "vincular_parte: coste del material de ese parte en euros sin IVA. null si no se cambia." },
    },
  },
};

export async function datosEmpresa(env, input, user) {
  if (!esAdmin(env, user)) return { error: "Esta información solo la puede consultar el administrador." };
  if (!env.DAN_KV) return { error: "No disponible (falta KV)." };
  const hoy = hoyMadrid();
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(input?.desde || "") ? input.desde : hoy.slice(0, 4) + "-01-01";
  const hasta = /^\d{4}-\d{2}-\d{2}$/.test(input?.hasta || "") ? input.hasta : hoy;
  const f = norm(input?.texto);
  const casa = (o) => !f || norm(Object.values(o).join(" ")).includes(f);
  if (input?.accion === "cambiar_estado") return cambiarEstado(env, input.numero, norm(input.estado));
  if (input?.accion === "vincular_parte") return vincularParte(env, input.parte, input.numero, input.coste_material);
  if (input?.accion === "encuestas") return { resultado: await resumenEncuestas(env, 6) };
  if (input?.accion === "averias") return { resultado: { ...(await resumenAverias(env, 1)), nota: "Mes en curso. Solo cuenta lo hecho desde DAN (crear, aceptar, resolver con parte, anular, devolver)." } };
  if (input?.accion === "reclamar") return reclamarUno(env, input.numero);
  if (input?.accion === "leads") { const r = await listaLeads(env, 3); return { resultado: { ...r, leads: r.leads.slice(0, 25).map(({ historial, ...l }) => l), nota: "Clientes de Carolina (chatbot telefónico). Nunca se escribe al cliente solo: el WhatsApp lo manda una persona." } }; }
  if (input?.accion === "estado_lead") return cambiarEstadoLead(env, input.numero, input.estado, user, input.texto);
  if (input?.accion === "margen_obras") {
    const r = await margenObras(env, desde, hasta, input?.texto);
    return { resultado: { ...r, obras: r.obras.map(({ venta_c, margen_c, ...o }) => o), nota: "Coste real = horas de los partes vinculados x coste por hora + material + subcontrata." } };
  }
  if (input?.accion === "horas_tecnicos") {
    const r = await horasTecnicos(env, desde, hasta);
    if (f) r.por_tecnico = r.por_tecnico.filter((t) => norm(t.tecnico).includes(f));
    return { resultado: { ...r, nota: "Horas sacadas de los partes de trabajo enviados con DAN." } };
  }
  if (input?.accion === "partes") {
    const partes = (await leerRango(env, "parte", desde, hasta)).filter(casa);
    return { resultado: { desde, hasta, n: partes.length, horas_totales: partes.reduce((n, p) => n + (Number(p.horas_totales) || 0), 0), partes: partes.slice(-40).reverse() } };
  }
  const e = await embudo(env, desde, hasta);
  if (f) {
    const lista = e.lista.filter(casa);
    const suma = lista.reduce((n, p) => n + aC(p.importe), 0);
    return { resultado: { desde, hasta, filtro: input.texto, n: lista.length, importe: eur(suma) + " €", lista: lista.slice(0, 40) } };
  }
  return { resultado: { ...e, lista: e.lista.slice(0, 40), nota: "Solo incluye presupuestos hechos con DAN desde el 11-12-2026." } };
}

// ---------- Avisos al abrir la app (administrador) ----------

export async function avisosAdmin(env) {
  if (!env.DAN_KV) return [];
  const hoy = hoyMadrid();
  const desde = new Date(Date.now() - 60 * 86400000).toLocaleDateString("sv-SE", { timeZone: TZ });
  const lista = await leerRango(env, "pres", desde, hoy);
  const limite = aC(env.AVISO_IMPORTE || 5000);
  const avisos = [];
  for (const p of lista) {
    if (p.fecha === hoy && p.base_c >= limite) avisos.push({ tipo: "grande", texto: `Presupuesto grande hoy: ${p.numero} · ${p.cliente} · ${eur(p.base_c)} € (${p.tecnico})` });
  }
  const viejos = lista.filter((p) => p.estado === "pendiente" && diasEntre(p.fecha, hoy) > 7);
  if (viejos.length) avisos.push({ tipo: "pendientes", texto: `${viejos.length} presupuesto${viejos.length > 1 ? "s" : ""} sin respuesta hace más de 7 días (${eur(viejos.reduce((n, p) => n + p.base_c, 0))} €)` });
  const enc = (await encuestasRango(env, 1).catch(() => [])).filter((e) => e.nota <= Number(env.ENCUESTA_AVISO || 3) && diasEntre(e.fecha, hoy) <= 3);
  for (const e of enc) avisos.push({ tipo: "encuesta", texto: `Encuesta baja: ${e.cliente} puso ${e.nota}/5 a ${e.tecnico} (${e.numero})` });
  const mant = await mantenimientosPendientes(env, 30).catch(() => []);
  const vencidos = mant.filter((f) => f.mantenimiento_vencido).length;
  if (mant.length) avisos.push({ tipo: "mantenimientos", texto: `${mant.length} mantenimiento${mant.length > 1 ? "s" : ""} por hacer este mes según las fichas${vencidos ? ` (${vencidos} ya vencido${vencidos > 1 ? "s" : ""})` : ""}` });
  const ag = await leerAgenda(env, hoy, 7).catch(() => null);
  const mSin = ag?.ok ? ag.citas.filter((c) => /^\s*\(M\)/i.test(c.titulo || "") && !c.tecnico) : [];
  if (mSin.length) avisos.push({ tipo: "mantenimientos", texto: `${mSin.length} mantenimiento${mSin.length > 1 ? "s" : ""} (M) en los próximos 7 días sin técnico asignado` });
  avisos.push(...(await avisosLeads(env).catch(() => [])));
  const st = await env.DAN_KV.get(`stats:${hoy}`, "json").catch(() => null);
  if (st?.errores >= 3) avisos.push({ tipo: "errores", texto: `Hoy ha habido ${st.errores} errores en la app` });
  return avisos;
}

// ---------- Mapa del equipo ----------

export async function equipo(env) {
  const nombres = String(env.TECNICOS || "").split(/[,;\n]+/).map((p) => p.trim().split(/[:=\s]+/)[0]).filter(Boolean);
  const out = await Promise.all(nombres.map(async (n) => {
    const last = await env.DAN_KV.get(`ubic:last:${norm(n)}`, "json").catch(() => null);
    return { nombre: n, ...(last ? { lat: last.lat, lng: last.lng, hace_min: Math.round((Date.now() - last.ts) / 60000), precision_m: last.precision_m, bateria: last.bateria } : {}) };
  }));
  return { ok: true, tecnicos: out };
}

// ---------- Resumen semanal (cada lunes, Cron de Cloudflare) ----------

export async function resumenSemanal(env) {
  const to = String(env.ADMIN_EMAIL || env.REVIEW_EMAIL || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!env.RESEND_API_KEY || !to.length || !env.DAN_KV) return { ok: false };
  const hoy = hoyMadrid();
  const hace7 = new Date(Date.now() - 7 * 86400000).toLocaleDateString("sv-SE", { timeZone: TZ });
  const [st, emb, horas] = await Promise.all([resumen(env, 7), embudo(env, hace7, hoy), horasTecnicos(env, hace7, hoy)]);
  const pendTodos = await embudo(env, new Date(Date.now() - 90 * 86400000).toLocaleDateString("sv-SE", { timeZone: TZ }), hoy);
  const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const td = 'style="padding:4px 10px"';
  const html = `<div style="font-family:Arial;font-size:14px">
<h2>D.A.N. · Resumen semanal</h2><p>Del ${esc(hace7)} al ${esc(hoy)}.</p>
<h3>Actividad</h3><p>${st.consultas} consultas · ${st.usuarios_activos} usuarios activos · ${st.dictados} dictados · coste IA aprox. ${st.coste_api_usd} USD</p>
<h3>Presupuestos de la semana</h3><p>${emb.total} presupuestos por ${esc(emb.importe_total)} · aceptados ${emb.aceptados.n} · rechazados ${emb.rechazados.n} · pendientes ${emb.pendientes.n}</p>
<h3>Pendientes de respuesta hace más de 7 días</h3>
${pendTodos.pendientes_mas_de_7_dias.length ? `<table border="1" cellspacing="0" style="border-collapse:collapse">${pendTodos.pendientes_mas_de_7_dias.map((p) => `<tr><td ${td}>${esc(p.numero)}</td><td ${td}>${esc(p.cliente)}</td><td ${td} align="right">${esc(p.importe)}</td><td ${td}>${p.dias_desde} días</td></tr>`).join("")}</table>` : "<p>Ninguno.</p>"}
<h3>Horas por técnico (según partes)</h3>
${horas.por_tecnico.length ? `<table border="1" cellspacing="0" style="border-collapse:collapse">${horas.por_tecnico.map((t) => `<tr><td ${td}>${esc(t.tecnico)}</td><td ${td} align="right">${t.horas} h</td><td ${td}>${t.partes} partes</td></tr>`).join("")}</table>` : "<p>Sin partes esta semana.</p>"}
<h3>Uso por persona</h3><p>${st.usuarios.map((u) => `${esc(u.nombre)}: ${u.consultas}`).join(" · ") || "-"}</p></div>`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM || "DAN <onboarding@resend.dev>", to, subject: `[DAN] Resumen semanal · ${hoy}`, html }),
  });
  return { ok: r.ok };
}

// ---------- Reclamar presupuestos sin respuesta ----------
// Nunca se escribe al cliente automáticamente: DAN prepara el texto y avisa al administrador,
// que lo envía él (botón Reclamar del panel, que abre el correo o WhatsApp ya escrito).

export function textoReclamar(p) {
  const E = EMPRESAS[p.empresa] || EMPRESAS.DOTICS;
  return `Buenos días. Le escribimos de ${E.nombreComercial} en relación con el presupuesto ${p.numero}${p.titulo ? ` (${p.titulo})` : ""} que le enviamos el ${p.fecha.split("-").reverse().join("/")}. ` +
    `¿Ha podido revisarlo? Quedamos a su disposición para cualquier duda o ajuste. Un saludo.`;
}

async function buscarPres(env, numero) {
  const n = String(numero || "").trim().toUpperCase();
  const m = await env.DAN_KV.get(`reg:presidx:${n}`);
  if (!m) return null;
  const lista = await leerMes(env, "pres", m);
  const p = lista.find((x) => x.numero === n);
  return p ? { p, lista, m } : null;
}

export async function marcarReclamado(env, numero) {
  const r = await buscarPres(env, numero);
  if (!r) return { error: `No encuentro el presupuesto ${numero}.` };
  r.p.reclamado = hoyMadrid();
  await env.DAN_KV.put(`reg:pres:${r.m}`, JSON.stringify(r.lista), { expirationTtl: TTL });
  return { resultado: { numero: r.p.numero, reclamado: r.p.reclamado } };
}

async function reclamarUno(env, numero) {
  const r = await buscarPres(env, numero);
  if (!r) return { error: `No encuentro el presupuesto ${numero}.` };
  await marcarReclamado(env, numero);
  return { resultado: { numero: r.p.numero, cliente: r.p.cliente, email: r.p.email || "", telefono: r.p.telefono || "", texto: textoReclamar(r.p),
    nota: "Marcado como reclamado. El texto lo envía el administrador (en el panel 💶 el botón Reclamar lo abre ya escrito). DAN no escribe al cliente." } };
}

// Cron diario: aviso al administrador de los pendientes de más de RECLAMAR_DIAS días (repite cada 7 días como mucho)
export async function avisoReclamar(env) {
  const to = String(env.ADMIN_EMAIL || env.REVIEW_EMAIL || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!env.DAN_KV || !env.RESEND_API_KEY || !to.length) return { ok: false };
  const hoy = hoyMadrid();
  const dias = Number(env.RECLAMAR_DIAS) || 10;
  const desde = new Date(Date.now() - 120 * 86400000).toLocaleDateString("sv-SE", { timeZone: TZ });
  const out = [];
  for (const m of mesesEntre(desde, hoy)) {
    const lista = await leerMes(env, "pres", m);
    let cambio = false;
    for (const p of lista) {
      if (p.estado !== "pendiente" || diasEntre(p.fecha, hoy) < dias) continue;
      const ultimo = p.reclamado || p.aviso_reclamar;
      if (ultimo && diasEntre(ultimo, hoy) < 7) continue;
      p.aviso_reclamar = hoy; cambio = true; out.push(p);
    }
    if (cambio) await env.DAN_KV.put(`reg:pres:${m}`, JSON.stringify(lista), { expirationTtl: TTL });
  }
  if (!out.length) return { ok: true, n: 0 };
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const filas = out.map((p) => {
    const t = textoReclamar(p);
    const mail = p.email ? `<a href="mailto:${esc(p.email)}?subject=${encodeURIComponent("Presupuesto " + p.numero)}&body=${encodeURIComponent(t)}">Escribir correo</a>` : "";
    return `<li><b>${esc(p.numero)}</b> · ${esc(p.cliente)} · ${esc(eur(p.base_c))} € · hace ${diasEntre(p.fecha, hoy)} días ${mail}</li>`;
  }).join("");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM || "DAN <onboarding@resend.dev>", to, subject: `[DAN] ${out.length} presupuesto${out.length > 1 ? "s" : ""} para reclamar`,
      html: `<div style="font-family:Arial;font-size:14px"><p>Presupuestos sin respuesta desde hace más de ${dias} días:</p><ul>${filas}</ul><p>En la app (👑 → Presupuestos y margen) el botón <b>Reclamar</b> abre el mensaje ya escrito. Cuando te contesten, márcalo como aceptado o rechazado.</p></div>` }),
  });
  return { ok: r.ok, n: out.length };
}
