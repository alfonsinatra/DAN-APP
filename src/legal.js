// ⚖️ Consultas legales de RR. HH. (Sandra y el administrador)
// Asistente de derecho laboral español que busca SIEMPRE en fuentes oficiales y cita norma, enlace y fecha,
// así que está "al día" sin tener que actualizarlo. Convenio configurable. Historial por persona.
// Revisión semanal de novedades (SMI, convenio, registro de jornada, cotizaciones...) con aviso a Sandra.
// KV: legal:config = { convenio }   legal:hist:<usuario> = [ { id, cuando, pregunta, respuesta, fuentes } ] (últimas 100)
//     legal:novedades = { cuando, texto, fuentes }

import { clienteIA } from "./gasto.js";
import { enviarEmail } from "./correo.js";
import { enviarPush } from "./push.js";
import { tecnicos, gestionaFichajes } from "./fichajes.js";

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const CONVENIO_DEFECTO = "Convenio Colectivo del Sector de Industria, Servicios e Instalaciones del Metal de la Comunidad de Madrid (indicado por Alfonso; SIN CONFIRMAR con la gestoría).";
const DOMINIOS = ["boe.es", "bocm.es", "comunidad.madrid", "mites.gob.es", "trabajo.gob.es", "sepe.es", "seg-social.es", "poderjudicial.es", "tribunalconstitucional.es", "aepd.es", "insst.es", "inclusion.gob.es", "lamoncloa.gob.es", "ilo.org", "eur-lex.europa.eu"];

export async function configLegal(env) { return { convenio: CONVENIO_DEFECTO, ...((await env.DAN_KV.get("legal:config", "json")) || {}) }; }
export async function guardarConfigLegal(env, user, { convenio } = {}) {
  if (!gestionaFichajes(env, user)) return { error: "Solo Sandra (RR. HH.) o el administrador." };
  const c = await configLegal(env);
  if (typeof convenio === "string" && convenio.trim()) c.convenio = convenio.trim().slice(0, 400);
  await env.DAN_KV.put("legal:config", JSON.stringify(c));
  return { resultado: c };
}

function sistema(conv, empresa) {
  const hoy = new Date().toLocaleDateString("es-ES", { timeZone: "Europe/Madrid", day: "numeric", month: "long", year: "numeric" });
  return `Eres el asesor de RR. HH. y derecho laboral español de ${empresa} (Rivas-Vaciamadrid, Comunidad de Madrid). Hoy es ${hoy}.
Respondes a Sandra (RR. HH.) o a la dirección. Sabes de Estatuto de los Trabajadores, convenios colectivos, LOPDGDD/RGPD en el ámbito laboral, prevención de riesgos laborales, Seguridad Social, permisos, vacaciones, despidos y sanciones, registro de jornada, igualdad, y también de dudas poco habituales (código de vestimenta o uniforme, uso del móvil, videovigilancia, geolocalización, redes sociales, tatuajes, etc.), incluida la jurisprudencia del Tribunal Supremo y del Constitucional.
Convenio colectivo de la empresa: ${conv}

Reglas:
- Busca SIEMPRE en la web antes de responder, en fuentes oficiales (BOE, BOCM, Ministerio de Trabajo, Seguridad Social, SEPE, CENDOJ/poder judicial, Tribunal Constitucional, AEPD, INSST), para dar la norma vigente hoy. Si una norma ha cambiado hace poco, dilo con la fecha.
- Empieza con la respuesta directa en una o dos frases («Sí, puedes…», «No, salvo que…»). Después explica brevemente las condiciones y los límites y qué tendría que hacer la empresa en la práctica (por ejemplo, comunicarlo por escrito o recogerlo en el convenio).
- Cita cada norma con su artículo (por ejemplo «art. 20.3 ET») y, si es jurisprudencia, el tribunal, la fecha y el número. Al final pon «Fuentes:» con los enlaces y su fecha de publicación o actualización.
- Si la respuesta depende del convenio y no está confirmado o no lo encuentras, dilo y explica qué habría que mirar en él.
- No inventes artículos, sentencias ni cifras. Si no lo encuentras, dilo.
- Escribe en español claro, sin jerga innecesaria. Usa listas cortas. Unas 250-450 palabras salvo que haga falta más.
- Termina siempre con una línea en cursiva: «Orientativo: en casos delicados (despidos, sanciones, bajas, conflictos) confírmalo con la gestoría o un abogado laboralista.»`;
}

async function preguntarIA(env, system, mensajes, maxUses = 2, quien = "sistema") {
  const client = clienteIA(env, { usuario: quien, origen: "legal" });
  let params = {
    model: env.MODEL_MAIN || "claude-sonnet-5-5", max_tokens: 3000, system,
    output_config: { effort: "medium" },
    tools: [{ type: "web_search_20260318", name: "web_search", max_uses: maxUses, allowed_domains: DOMINIOS, user_location: { type: "approximate", country: "ES", region: "Madrid", timezone: "Europe/Madrid" } }],
    betas: ["server-side-fallback-2026-07-01"], fallbacks: "default", messages: mensajes,
  };
  const textos = [], fuentes = new Map();
  for (let i = 0; i < 5; i++) {
    let r;
    try { r = await client.beta.messages.create(params); }
    catch (e) { if (![500, 502, 503, 529].includes(e?.status) || i) throw e; await new Promise((x) => setTimeout(x, 1500)); continue; }
    if (r.stop_reason === "refusal") { textos.push("No puedo responder a esta consulta. Reformúlala o consúltala con la gestoría."); break; }
    for (const b of r.content) {
      if (b.type === "text") { textos.push(b.text); for (const c of b.citations || []) if (c.url) fuentes.set(c.url, c.title || c.url); }
    }
    if (r.stop_reason === "pause_turn") { params = { ...params, messages: [...params.messages, { role: "assistant", content: r.content }] }; continue; }
    break;
  }
  await client.guardar();
  return { texto: textos.join("").trim(), fuentes: [...fuentes].map(([url, titulo]) => ({ url, titulo })).slice(0, 12) };
}

export async function consultar(env, user, { pregunta, seguir } = {}) {
  if (!gestionaFichajes(env, user)) return { error: "Las consultas legales de RR. HH. son para Sandra y la dirección." };
  pregunta = String(pregunta || "").trim();
  if (pregunta.length < 5) return { error: "Escribe la consulta." };
  if (!env.ANTHROPIC_API_KEY) return { error: "Falta la clave de Anthropic." };
  const cfg = await configLegal(env);
  const k = `legal:hist:${norm(user)}`;
  const hist = (await env.DAN_KV.get(k, "json")) || [];
  // Para repreguntar sobre la última respuesta ("¿y si es en verano?")
  const previa = seguir ? hist.find((h) => h.id === seguir) : null;
  const mensajes = previa ? [{ role: "user", content: previa.pregunta }, { role: "assistant", content: previa.respuesta }, { role: "user", content: pregunta.slice(0, 4000) }] : [{ role: "user", content: pregunta.slice(0, 4000) }];
  const r = await preguntarIA(env, sistema(cfg.convenio, "DOTICS AUTOMATISMOS S.L. y NANS GLOBAL SERVICES S.L."), mensajes, 2, user);
  const item = { id: crypto.randomUUID().slice(0, 8), cuando: new Date().toISOString(), pregunta: pregunta.slice(0, 4000), respuesta: r.texto, fuentes: r.fuentes, sigue: previa?.id || null };
  hist.unshift(item);
  await env.DAN_KV.put(k, JSON.stringify(hist.slice(0, 100)));
  return { resultado: item };
}

export async function historial(env, user) {
  if (!gestionaFichajes(env, user)) return { error: "Solo Sandra y la dirección." };
  return { resultado: { hist: (await env.DAN_KV.get(`legal:hist:${norm(user)}`, "json")) || [], config: await configLegal(env), novedades: await env.DAN_KV.get("legal:novedades", "json") } };
}

// Revisión semanal (lunes): novedades laborales que afecten a la empresa -> correo y aviso a Sandra
export async function novedadesSemanales(env) {
  if (!env.ANTHROPIC_API_KEY || !env.DAN_KV) return { ok: false };
  const cfg = await configLegal(env);
  const r = await preguntarIA(env, sistema(cfg.convenio, "DOTICS AUTOMATISMOS S.L. y NANS GLOBAL SERVICES S.L."), [{ role: "user", content:
    "Revisión semanal: busca las novedades de los últimos 7-10 días en normativa laboral y de Seguridad Social en España y en la Comunidad de Madrid que puedan afectar a una pequeña empresa de automatismos e instalaciones con unos 8 trabajadores: SMI, cotizaciones, registro de jornada, reducción de jornada, permisos, calendario laboral y festivos, tablas salariales o revisión del convenio, PRL, protección de datos laboral y sentencias relevantes. " +
    "Si no hay nada relevante, dilo en una línea. Si hay algo, lista cada novedad con qué cambia, desde cuándo, a quién afecta, qué tiene que hacer la empresa y el enlace oficial." }], 2, "sistema");
  const item = { cuando: new Date().toISOString(), texto: r.texto, fuentes: r.fuentes };
  await env.DAN_KV.put("legal:novedades", JSON.stringify(item));
  const oficina = tecnicos(env).filter((n) => gestionaFichajes(env, n));
  await enviarPush(env, oficina, { title: "⚖️ Novedades laborales de la semana", body: r.texto.replace(/[#*_]/g, "").slice(0, 150), url: "/?legal=1", tag: "legal-novedades" }).catch(() => {});
  await enviarEmail(env, { microsoft: true, to: env.RRHH_EMAIL || env.FICHAJE_EMAIL || "s.alvira@dotics.es", subject: "⚖️ Novedades laborales de la semana",
    html: `<div style="white-space:pre-wrap;font-family:sans-serif">${esc(r.texto)}</div>${r.fuentes.length ? `<p><b>Fuentes</b></p><ul>${r.fuentes.map((f) => `<li><a href="${esc(f.url)}">${esc(f.titulo)}</a></li>`).join("")}</ul>` : ""}<p>— DAN · Orientativo: confírmalo con la gestoría.</p>` }).catch(() => {});
  return { ok: true };
}
