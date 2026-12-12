// Clientes que llaman al chatbot telefónico (correos "Aviso de Mensaje <Nombre> <Teléfono>").
// El script de Google (cuenta donde llegan esos correos) los devuelve con tipo "leads"; el cron de 5 minutos
// los recoge, los clasifica y:
//   - avería / reparación  -> tarjeta en ABIERTAS de Trello + aviso a todos los técnicos
//   - instalación / otro   -> lead comercial + aviso a la oficina (LEADS_AVISAR, por defecto los ADMINS)
// Nunca se escribe al cliente solo: DAN prepara el WhatsApp (wa.me) y lo manda una persona.
// KV: reg:lead:AAAA-MM (lista del mes), leads:vistos (ids de correo ya leídos).
import Anthropic from "@anthropic-ai/sdk";
import { crearAveria, trelloConfigurado } from "./trello.js";
import { enviarPush } from "./push.js";
import { telWhatsApp } from "./encuesta.js";
import { correosDe } from "./correo.js";

const TZ = "Europe/Madrid";
const hoyMadrid = () => new Date().toLocaleDateString("sv-SE", { timeZone: TZ });
const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
export const ESTADOS_LEAD = ["nuevo", "contactado", "visita", "presupuestado", "ganado", "perdido", "en_trello"];

// ---------- Lectura del correo ----------
export function parsearCorreo(asunto, texto) {
  const t = String(texto || "").replace(/\r/g, "").replace(/\*/g, "");
  const campo = (re) => (t.match(re)?.[1] || "").trim();
  const nombre = campo(/Nombre:\s*([^\n]+)/i) || (String(asunto).match(/Aviso de Mensaje\s+(.+?)\s+[+\d][\d\s]{7,}$/i)?.[1] || "").trim();
  const contacto = campo(/Tel[eé]fono o Mail:\s*([^\n]+)/i);
  const tipoTxt = (t.match(/Tipo de Actuaci[oó]n:\s*([\s\S]+?)(?:\n\s*\n|Con AMOR|$)/i)?.[1] || "").replace(/\s+/g, " ").trim();
  const fecha = campo(/Fecha:\s*([^\n]+)/i);
  const telAsunto = String(asunto).match(/([+\d][\d\s]{8,})\s*$/)?.[1] || "";
  const tel = (contacto.match(/(\+?\d[\d\s.-]{7,}\d)/)?.[1] || telAsunto).replace(/[\s.-]/g, "");
  const email = contacto.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0] || "";
  return { nombre: nombre || "Sin nombre", telefono: tel, email, texto: tipoTxt || t.slice(0, 400), fecha_llamada: fecha };
}

// Clasificación: Haiku (barato) y, si falla, palabras clave
const RE_AVERIA = /averi|no (abre|cierra|funciona|va|sube|baja)|rot[oa]|arregl|repar|ruido|atasc|se para|bloque|estropead|fall[ao]|no responde|descolgad|golpe/;
const RE_INSTAL = /instal|poner|colocar|nuev[oa]|presupuesto|motoriz|automatiz|sustitu|cambiar (la|el|una|un)? ?(puerta|motor)|montar|fabricar/;
export function clasificarPalabras(texto) {
  const n = norm(texto);
  const av = RE_AVERIA.test(n), ins = RE_INSTAL.test(n);
  if (av && !ins) return "averia";
  if (ins && !av) return "instalacion";
  if (av && ins) return /repar|arregl|no (abre|cierra|funciona)/.test(n) ? "averia" : "instalacion";
  return "otro";
}
async function clasificar(env, l) {
  const base = { tipo: clasificarPalabras(l.texto), resumen: l.texto.slice(0, 120), direccion: "", urgente: false };
  if (!env.ANTHROPIC_API_KEY) return base;
  try {
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    const r = await client.messages.create({
      model: env.MODEL_FAST || "claude-haiku-5-5",
      max_tokens: 1000,
      output_config: { effort: "low" },
      system: "Clasificas avisos de clientes particulares de una empresa de puertas automáticas y de garaje. Responde SOLO con JSON: " +
        '{"tipo":"averia|instalacion|otro","resumen":"máx 12 palabras","direccion":"si la dice, si no vacío","urgente":true|false}. ' +
        "averia = algo que ya tiene y falla o hay que reparar. instalacion = quiere poner, cambiar o motorizar algo nuevo, o pide presupuesto. otro = resto. urgente solo si no puede sacar/entrar el coche o hay riesgo.",
      messages: [{ role: "user", content: `Cliente: ${l.nombre}\nLo que pide: ${l.texto}` }],
    });
    const txt = r.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    const j = JSON.parse(txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1));
    return { tipo: ["averia", "instalacion", "otro"].includes(j.tipo) ? j.tipo : base.tipo, resumen: String(j.resumen || base.resumen).slice(0, 140), direccion: String(j.direccion || "").slice(0, 160), urgente: !!j.urgente };
  } catch { return base; }
}

export function textoWhatsApp(l) {
  const nom = String(l.nombre || "").split(" ")[0];
  const que = l.tipo === "averia" ? "sobre la avería" : l.tipo === "instalacion" ? "de presupuesto" : "";
  const sig = l.tipo === "averia" ? "¿Nos confirma la dirección y cuándo podemos pasar?" : l.tipo === "instalacion" ? "¿Cuándo le viene bien que pasemos a verlo y tomar medidas, sin compromiso?" : "¿Cuándo le podemos llamar?";
  return `Hola${nom ? " " + nom : ""}, somos DOTICS Automatismos. Hemos recibido su solicitud ${que}${l.resumen ? ` (${l.resumen.replace(/\.$/, "")})` : ""}. ${sig}`.replace(/\s+/g, " ");
}
const waUrl = (l) => { const t = telWhatsApp(l.telefono); return t ? `https://wa.me/${t}?text=${encodeURIComponent(textoWhatsApp(l))}` : ""; };

// ---------- Registro ----------
async function leerMes(env, mes) { return (await env.DAN_KV.get(`reg:lead:${mes}`, "json").catch(() => null)) || []; }
async function leerLeads(env, meses = 3) {
  const out = [];
  const d = new Date();
  for (let i = 0; i < meses; i++) {
    const m = new Date(d.getFullYear(), d.getMonth() - i, 15).toLocaleDateString("sv-SE", { timeZone: TZ }).slice(0, 7);
    out.push(...(await leerMes(env, m)));
  }
  return out.sort((a, b) => String(b.creado).localeCompare(String(a.creado)));
}
async function guardarLead(env, l) {
  const mes = l.creado.slice(0, 7);
  const lista = await leerMes(env, mes);
  const i = lista.findIndex((x) => x.id === l.id);
  if (i >= 0) lista[i] = l; else lista.push(l);
  await env.DAN_KV.put(`reg:lead:${mes}`, JSON.stringify(lista.slice(-1000)));
}
const conUrl = (l) => ({ ...l, whatsapp: waUrl(l), horas_sin_contestar: l.estado === "nuevo" ? Math.round((Date.now() - new Date(l.creado)) / 36e5) : null });

const avisarA = (env) => String(env.LEADS_AVISAR || env.ADMINS || "Alfonso").split(/[,;]+/).map((s) => s.trim()).filter(Boolean);

// ---------- Procesar un correo ----------
export async function procesarCorreo(env, m, { avisar = true } = {}) {
  const p = parsearCorreo(m.asunto, m.texto);
  const c = await clasificar(env, p);
  const l = { id: String(m.id).replace(/[^\w-]/g, "").slice(-24) || crypto.randomUUID().slice(0, 12), creado: new Date(m.fecha || Date.now()).toISOString(), ...p, ...c, estado: "nuevo", historial: [] };
  if (l.tipo === "averia" && avisar && trelloConfigurado(env)) {
    const r = await crearAveria(env, {
      cliente: l.nombre, telefono: l.telefono, direccion: l.direccion || "SIN DIRECCIÓN (llamar al cliente)",
      descripcion: `📞 Aviso de Carolina (centralita): ${l.texto}`, urgente: l.urgente, contrato: "SIN CONTRATO (particular)",
    }, "Carolina").catch((e) => ({ error: e.message }));
    if (r.resultado) {
      l.estado = "en_trello"; l.averia_id = r.resultado.id;
      await enviarPush(env, "todos", { title: `${l.urgente ? "🚨 AVERÍA URGENTE" : "🆕 NUEVA AVERÍA"} (Carolina): ${l.nombre}`, body: `${l.resumen} · ${l.telefono}`.slice(0, 160), url: "/?averias=1", tag: "averia-" + r.resultado.id }).catch(() => {});
    } else l.error_trello = r.error;
  }
  if (l.estado === "nuevo" && avisar) {
    const tit = l.tipo === "instalacion" ? "📞 NUEVO CLIENTE de Carolina (presupuesto)" : l.tipo === "averia" ? "📞 AVERÍA de Carolina" : "📞 NUEVO AVISO de Carolina";
    await enviarPush(env, avisarA(env), { title: `${tit}: ${l.nombre}`, body: `${l.resumen} · ${l.telefono || l.email}`.slice(0, 160), url: "/?leads=1", tag: "lead-" + l.id }).catch(() => {});
  }
  if (!avisar) l.importado = true;
  await guardarLead(env, l);
  return l;
}

// ---------- Cron (cada 5 min): pide al script de Google los correos nuevos ----------
async function script(env, body) {
  const r = await fetch(env.DRIVE_WEBHOOK_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: env.DRIVE_TOKEN, ...body }), redirect: "follow" });
  return r.json();
}
export async function leadsNuevos(env) {
  if (!env.DAN_KV || env.LEADS === "off") return [];
  const remitente = env.LEADS_REMITENTE || "uaeup2019@gmail.com";
  // 1.º el correo de Microsoft conectado por el administrador (sin reenvíos); si no, el script de Google
  let d = null, viaMs = false;
  const ms = await correosDe(env, remitente).catch(() => null);
  if (ms) { d = { ok: true, mensajes: ms }; viaMs = true; }
  else if (env.DRIVE_WEBHOOK_URL && env.DRIVE_TOKEN) d = await script(env, { tipo: "leads", remitente, asunto: env.LEADS_ASUNTO || "Aviso de Mensaje" }).catch(() => null);
  if (!d?.ok) return [];
  d.mensajes = (d.mensajes || []).filter((x) => /aviso de mensaje|lead/i.test(x.asunto + " " + x.texto.slice(0, 200)));
  const vistos = await env.DAN_KV.get("leads:vistos", "json").catch(() => null);
  const primera = !vistos;
  const set = new Set(vistos || []);
  const hechos = [];
  for (const m of (d.mensajes || []).filter((x) => !set.has(x.id)).slice(0, 10)) {
    // La primera vez solo se apuntan (sin crear tarjetas ni avisar) para no repetir lo que ya se ha atendido
    hechos.push(await procesarCorreo(env, m, { avisar: !primera }));
    set.add(m.id);
  }
  if (hechos.length || primera) {
    await env.DAN_KV.put("leads:vistos", JSON.stringify([...set].slice(-500)));
    if (!viaMs && (d.mensajes || []).length) await script(env, { tipo: "leads_ok", ids: (d.mensajes || []).map((x) => x.id) }).catch(() => {});
  }
  await aviso24h(env).catch(() => {});
  return hechos;
}

// Lead sin contestar más de 24 h -> un aviso (una sola vez)
async function aviso24h(env) {
  const ls = (await leerLeads(env, 1)).filter((l) => l.estado === "nuevo" && !l.aviso24 && !l.importado && Date.now() - new Date(l.creado) > 864e5);
  for (const l of ls.slice(0, 3)) {
    await enviarPush(env, avisarA(env), { title: `⏰ Cliente de Carolina sin contestar 24 h: ${l.nombre}`, body: `${l.resumen} · ${l.telefono}`.slice(0, 160), url: "/?leads=1", tag: "lead-" + l.id }).catch(() => {});
    l.aviso24 = true; await guardarLead(env, l);
  }
}

// ---------- Consultas y cambios (panel 👑 y voz) ----------
export async function listaLeads(env, meses = 3) {
  const ls = await leerLeads(env, meses);
  const cuenta = (f) => ls.filter(f).length;
  const resumen = {
    total: ls.length,
    averias: cuenta((l) => l.tipo === "averia"), instalaciones: cuenta((l) => l.tipo === "instalacion"), otros: cuenta((l) => l.tipo === "otro"),
    sin_contestar: cuenta((l) => l.estado === "nuevo"), sin_contestar_24h: cuenta((l) => l.estado === "nuevo" && Date.now() - new Date(l.creado) > 864e5),
    contactados: cuenta((l) => !["nuevo", "en_trello"].includes(l.estado)), visitas: cuenta((l) => ["visita", "presupuestado", "ganado"].includes(l.estado)),
    presupuestados: cuenta((l) => ["presupuestado", "ganado"].includes(l.estado)), ganados: cuenta((l) => l.estado === "ganado"), perdidos: cuenta((l) => l.estado === "perdido"),
  };
  return { ok: true, resumen, leads: ls.slice(0, 60).map(conUrl) };
}
export async function cambiarEstadoLead(env, id, estado, user, nota) {
  estado = norm(estado).replace(/\s+/g, "_").replace(/^presupuesto$/, "presupuestado").replace(/^contactad[oa]$/, "contactado");
  if (!ESTADOS_LEAD.includes(estado)) return { error: `Estado no válido. Usa: ${ESTADOS_LEAD.slice(0, 6).join(", ")}.` };
  const ls = await leerLeads(env, 3);
  const q = norm(id);
  const l = ls.find((x) => x.id === id) || ls.find((x) => q && (norm(x.nombre).includes(q) || String(x.telefono).includes(q.replace(/\s/g, ""))));
  if (!l) return { error: "No encuentro ese cliente de Carolina. Dime el nombre o el teléfono." };
  l.historial = [...(l.historial || []), { fecha: new Date().toISOString(), estado, por: user, ...(nota ? { nota: String(nota).slice(0, 200) } : {}) }].slice(-20);
  l.estado = estado;
  if (estado !== "nuevo" && !l.contactado_en) l.contactado_en = new Date().toISOString();
  await guardarLead(env, l);
  return { resultado: conUrl(l) };
}
export async function avisosLeads(env) {
  const ls = (await leerLeads(env, 1)).filter((l) => l.estado === "nuevo" && !l.importado);
  const viejos = ls.filter((l) => Date.now() - new Date(l.creado) > 864e5);
  const out = [];
  if (ls.length) out.push({ tipo: "leads", texto: `${ls.length} cliente${ls.length > 1 ? "s" : ""} de Carolina sin contestar${viejos.length ? ` (${viejos.length} hace más de 24 h)` : ""}` });
  return out;
}
