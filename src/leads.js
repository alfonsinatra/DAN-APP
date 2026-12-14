// Clientes que llaman al chatbot telefónico (correos "Aviso de Mensaje <Nombre> <Teléfono>").
// El script de Google (cuenta donde llegan esos correos) los devuelve con tipo "leads"; el cron de 5 minutos
// los recoge, los clasifica y:
//   - avería / reparación  -> tarjeta en ABIERTAS de Trello + aviso a todos los técnicos
//   - instalación / otro   -> lead comercial + aviso a la oficina (LEADS_AVISAR, por defecto los ADMINS)
// Nunca se escribe al cliente solo: DAN prepara el WhatsApp (wa.me) y lo manda una persona.
// KV: reg:lead:AAAA-MM (lista del mes), leads:vistos (ids de correo ya leídos).
import { clienteIA } from "./gasto.js";
import { crearAveria, trelloConfigurado } from "./trello.js";
import { enviarPush } from "./push.js";
import { telWhatsApp } from "./encuesta.js";
import { correosDe } from "./correo.js";

const TZ = "Europe/Madrid";
const hoyMadrid = () => new Date().toLocaleDateString("sv-SE", { timeZone: TZ });
const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
export const ESTADOS_LEAD = ["nuevo", "contactado", "visita", "presupuestado", "ganado", "perdido", "en_trello", "anterior"];
// Archivadas (pedido por Alfonso 28-12-2026): ganadas, rechazadas (con motivo obligatorio) y las marcadas «En Trello»
// salen de la pantalla de trabajo; se pueden consultar en «Archivadas» y cuentan en el informe mensual.
export const ESTADOS_ARCHIVO = ["ganado", "perdido", "en_trello"];
export const archivada = (l) => ESTADOS_ARCHIVO.includes(l.estado);
// Fecha en que se archivó (las antiguas, sin el campo, por su último cambio de estado)
export const fechaArchivo = (l) => l.archivado || (l.historial || []).filter((h) => ESTADOS_ARCHIVO.includes(h.estado)).at(-1)?.fecha || l.creado;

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
    const client = clienteIA(env, { usuario: "sistema", origen: "carolina" });
    const r = await client.messages.create({
      model: env.MODEL_FAST || "claude-haiku-5-5",
      max_tokens: 1000,
      output_config: { effort: "low" },
      system: "Clasificas avisos de clientes particulares de una empresa de puertas automáticas y de garaje. Responde SOLO con JSON: " +
        '{"tipo":"averia|instalacion|otro","resumen":"máx 12 palabras","direccion":"si la dice, si no vacío","urgente":true|false}. ' +
        "averia = algo que ya tiene y falla o hay que reparar. instalacion = quiere poner, cambiar o motorizar algo nuevo, o pide presupuesto. otro = resto. urgente solo si no puede sacar/entrar el coche o hay riesgo.",
      messages: [{ role: "user", content: `Cliente: ${l.nombre}\nLo que pide: ${l.texto}` }],
    });
    await client.guardar();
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
export async function leerLeads(env, meses = 3) {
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

// Quién trabaja los avisos de Carolina (los ve, recibe las notificaciones y cambia el estado).
// El administrador solo ve las estadísticas.
export const equipoCarolina = (env) => String(env.CAROLINA_EQUIPO || env.LEADS_AVISAR || "Julián, Mireya, Cristina").split(/[,;]+/).map((s) => s.trim()).filter(Boolean);
export const esEquipoCarolina = (env, user) => equipoCarolina(env).map(norm).includes(norm(user));
const avisarA = equipoCarolina;

// ---------- Procesar un correo ----------
export async function procesarCorreo(env, m, { avisar = true } = {}) {
  const p = parsearCorreo(m.asunto, m.texto);
  const c = await clasificar(env, p);
  const l = { id: idLead(m) || crypto.randomUUID().slice(0, 12), creado: new Date(m.fecha || Date.now()).toISOString(), ...p, ...c, estado: "nuevo", historial: [] };
  if (l.tipo === "averia" && avisar && trelloConfigurado(env)) {
    const r = await crearAveria(env, {
      cliente: l.nombre, telefono: l.telefono, direccion: l.direccion || "SIN DIRECCIÓN (llamar al cliente)",
      descripcion: `📞 Aviso de Carolina (centralita): ${l.texto}`, urgente: l.urgente, contrato: "SIN CONTRATO (particular)",
    }, "Carolina").catch((e) => ({ error: e.message }));
    if (r.resultado) {
      l.en_trello = true; l.averia_id = r.resultado.id;
      await enviarPush(env, "todos", { title: `${l.urgente ? "🚨 AVERÍA URGENTE" : "🆕 NUEVA AVERÍA"} (Carolina): ${l.nombre}`, body: `${l.resumen} · ${l.telefono}`.slice(0, 160), url: "/?averias=1", tag: "averia-" + r.resultado.id }).catch(() => {});
    } else l.error_trello = r.error;
  }
  // Al equipo de Carolina le llegan todos (también las averías, para llamar al cliente); a los técnicos, las averías por Trello
  if (avisar) {
    const tit = l.tipo === "instalacion" ? "📞 CAROLINA · Cliente nuevo (presupuesto)" : l.tipo === "averia" ? `📞 CAROLINA · Avería${l.urgente ? " URGENTE" : ""}${l.en_trello ? " (ya en Trello)" : ""}` : "📞 CAROLINA · Aviso";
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
  const ms = await correosDe(env, remitente).catch((e) => ({ mensajes: [], diagnostico: [{ buzon: "?", encontrados: 0, error: e.message }] }));
  if (ms) {
    d = { ok: true, mensajes: ms.mensajes }; viaMs = true;
    await guardarEstadoLectura(env, { via: "Microsoft", buzones: ms.diagnostico });
    // La primera vez se importa el último año para las estadísticas (sin avisar ni crear tarjetas).
    // Si es la primera lectura de todas, lo de las últimas 48 h entra abajo como pendiente, sin avisar.
    if (!(await env.DAN_KV.get("leads:historico"))) {
      const yaLeido = await env.DAN_KV.get("leads:vistos");
      await importarHistorico(env).catch((e) => console.error("Histórico Carolina", e.message));
      if (!yaLeido) await env.DAN_KV.delete("leads:vistos");
    }
  } else if (env.DRIVE_WEBHOOK_URL && env.DRIVE_TOKEN) {
    d = await script(env, { tipo: "leads", remitente, asunto: env.LEADS_ASUNTO || "Aviso de Mensaje" }).catch(() => null);
    await guardarEstadoLectura(env, { via: "Gmail (script de Google)", buzones: [{ buzon: "Gmail", encontrados: d?.mensajes?.length || 0, ...(d?.ok ? {} : { error: d?.error || "sin respuesta" }) }] });
  }
  if (!d?.ok) return [];
  d.mensajes = (d.mensajes || []).filter(esAvisoCarolina);
  const vistos = await env.DAN_KV.get("leads:vistos", "json").catch(() => null);
  const primera = !vistos;
  const set = new Set(vistos || []);
  const yaMes = new Set((await leerLeads(env, 2)).map((l) => l.id));
  const hechos = [];
  for (const m of d.mensajes.filter((x) => !set.has(x.id) && !yaMes.has(idLead(x))).slice(0, 10)) {
    // La primera vez solo se apuntan (sin crear tarjetas ni avisar) para no repetir lo que ya se ha atendido
    hechos.push(await procesarCorreo(env, m, { avisar: !primera }));
    set.add(m.id);
  }
  if (hechos.length || primera) {
    await env.DAN_KV.put("leads:vistos", JSON.stringify([...set].slice(-500)));
    if (!viaMs && d.mensajes.length) await script(env, { tipo: "leads_ok", ids: d.mensajes.map((x) => x.id) }).catch(() => {});
  }
  await aviso24h(env).catch(() => {});
  return hechos;
}
const esAvisoCarolina = (x) => /aviso de mensaje|lead/i.test(x.asunto + " " + String(x.texto || "").slice(0, 300));
const idLead = (m) => String(m.id).replace(/[^\w-]/g, "").slice(-24);

// Estado de la última lectura (para el panel). Solo se escribe si cambia, para no gastar escrituras de KV.
async function guardarEstadoLectura(env, e) {
  const prev = await env.DAN_KV.get("leads:lectura", "json").catch(() => null);
  const firma = JSON.stringify([e.via, e.buzones]);
  const ahora = new Date().toISOString();
  if (prev && prev.firma === firma && Date.now() - new Date(prev.fecha) < 36e5) return;
  await env.DAN_KV.put("leads:lectura", JSON.stringify({ ...e, firma, fecha: ahora }));
}

// Avisos de Carolina del último año: se apuntan como "anterior" (cuentan en las estadísticas; no avisan,
// no crean tarjetas, no salen como sin contestar). Una escritura por mes, clasificación por palabras clave.
export async function importarHistorico(env, dias = 365) {
  const ms = await correosDe(env, env.LEADS_REMITENTE || "uaeup2019@gmail.com", { horas: dias * 24, max: 1000 });
  if (!ms) return { ok: false, motivo: "No hay correo de Microsoft conectado." };
  const porMes = {};
  const limite = new Date(Date.now() - 48 * 36e5).toISOString(); // lo reciente lo procesa la lectura normal
  const yaLeidos = new Set((await env.DAN_KV.get("leads:vistos", "json").catch(() => null)) || []);
  for (const m of ms.mensajes.filter((x) => esAvisoCarolina(x) && (x.fecha < limite || yaLeidos.has(x.id)))) {
    const p = parsearCorreo(m.asunto, m.texto);
    const creado = new Date(m.fecha || Date.now()).toISOString();
    (porMes[creado.slice(0, 7)] ||= []).push({ id: idLead(m), creado, ...p, tipo: clasificarPalabras(p.texto), resumen: p.texto.slice(0, 120), direccion: "", urgente: false, estado: "anterior", importado: true, historial: [] });
  }
  let n = 0;
  for (const [mes, nuevos] of Object.entries(porMes)) {
    const lista = await leerMes(env, mes);
    const ids = new Set(lista.map((l) => l.id));
    const add = nuevos.filter((l) => !ids.has(l.id));
    n += add.length;
    if (add.length) await env.DAN_KV.put(`reg:lead:${mes}`, JSON.stringify([...lista, ...add].sort((a, b) => a.creado.localeCompare(b.creado)).slice(-1000)));
  }
  const vistos = new Set((await env.DAN_KV.get("leads:vistos", "json").catch(() => null)) || []);
  for (const m of ms.mensajes) if (m.fecha < limite) vistos.add(m.id);
  await env.DAN_KV.put("leads:vistos", JSON.stringify([...vistos].slice(-500)));
  await env.DAN_KV.put("leads:historico", new Date().toISOString());
  await guardarEstadoLectura(env, { via: "Microsoft", buzones: ms.diagnostico, historico: { encontrados: ms.mensajes.length, nuevos: n } });
  return { ok: true, encontrados: ms.mensajes.length, importados: n, buzones: ms.diagnostico };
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
export async function listaLeads(env, meses = 3, { archivadas = false, buscar = "" } = {}) {
  const todos = (await leerLeads(env, 13)).filter((l) => l.estado !== "anterior");
  const desde = new Date(Date.now() - meses * 31 * 864e5).toISOString();
  const ls = todos.filter((l) => l.creado >= desde);
  const cuenta = (f) => ls.filter(f).length;
  const enCurso = todos.filter((l) => !archivada(l));
  const archivo = todos.filter(archivada);
  const resumen = {
    total: ls.length,
    averias: cuenta((l) => l.tipo === "averia"), instalaciones: cuenta((l) => l.tipo === "instalacion"), otros: cuenta((l) => l.tipo === "otro"),
    sin_contestar: enCurso.filter((l) => l.estado === "nuevo").length, sin_contestar_24h: enCurso.filter((l) => l.estado === "nuevo" && Date.now() - new Date(l.creado) > 864e5).length,
    contactados: cuenta((l) => !["nuevo", "en_trello"].includes(l.estado)), visitas: cuenta((l) => ["visita", "presupuestado", "ganado"].includes(l.estado)),
    presupuestados: cuenta((l) => ["presupuestado", "ganado"].includes(l.estado)), ganados: cuenta((l) => l.estado === "ganado"), perdidos: cuenta((l) => l.estado === "perdido"),
    en_curso: enCurso.length, archivadas: archivo.length,
  };
  if (archivadas) {
    const q = norm(buscar);
    const lista = archivo.filter((l) => !q || norm(`${l.nombre} ${l.telefono} ${l.resumen} ${l.texto} ${l.motivo || ""} ${l.direccion || ""}`).includes(q))
      .sort((a, b) => String(fechaArchivo(b)).localeCompare(String(fechaArchivo(a))));
    return { ok: true, resumen, archivadas: true, leads: lista.slice(0, 150).map((l) => ({ ...conUrl(l), archivado: fechaArchivo(l) })) };
  }
  return { ok: true, resumen, leads: enCurso.slice(0, 100).map(conUrl) };
}
export async function cambiarEstadoLead(env, id, estado, user, nota) {
  estado = norm(estado).replace(/\s+/g, "_").replace(/^presupuesto$/, "presupuestado").replace(/^contactad[oa]$/, "contactado").replace(/^(rechazad[oa]|perdid[oa])$/, "perdido").replace(/^ganad[oa]$/, "ganado");
  if (!ESTADOS_LEAD.includes(estado)) return { error: `Estado no válido. Usa: ${ESTADOS_LEAD.slice(0, 6).join(", ")}.` };
  nota = String(nota || "").trim();
  if (estado === "perdido" && nota.length < 3) return { error: "Para marcarla como rechazada hay que escribir el motivo." };
  const ls = await leerLeads(env, 13);
  const q = norm(id);
  const l = ls.find((x) => x.id === id) || ls.find((x) => q && (norm(x.nombre).includes(q) || String(x.telefono).includes(q.replace(/\s/g, ""))));
  if (!l) return { error: "No encuentro ese cliente de Carolina. Dime el nombre o el teléfono." };
  const ahora = new Date().toISOString();
  l.historial = [...(l.historial || []), { fecha: ahora, estado, por: user, ...(nota ? { nota: nota.slice(0, 200) } : {}) }].slice(-20);
  l.estado = estado;
  if (estado !== "nuevo" && !l.contactado_en) l.contactado_en = ahora;
  if (ESTADOS_ARCHIVO.includes(estado)) { l.archivado = ahora; l.archivado_por = user; if (estado === "perdido") l.motivo = nota.slice(0, 300); else delete l.motivo; }
  else { delete l.archivado; delete l.archivado_por; delete l.motivo; } // reabierta: vuelve a la pantalla
  await guardarLead(env, l);
  return { resultado: conUrl(l) };
}
// ---------- Estadísticas para el administrador ----------
export const PERIODOS_CAROLINA = { hoy: "Hoy", mes: "Este mes", m3: "3 meses", m6: "6 meses", anio: "Último año" };
export async function statsCarolina(env, periodo = "m3") {
  if (!PERIODOS_CAROLINA[periodo]) periodo = "m3";
  const todos = await leerLeads(env, 13);
  const dia = (iso) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: TZ });
  const hoy = hoyMadrid();
  const desdeDe = { hoy: hoy, mes: hoy.slice(0, 8) + "01", m3: dia(Date.now() - 91 * 864e5), m6: dia(Date.now() - 182 * 864e5), anio: dia(Date.now() - 365 * 864e5) };
  const enPeriodo = (k) => todos.filter((l) => dia(l.creado) >= desdeDe[k]);
  const kpis = Object.fromEntries(Object.keys(PERIODOS_CAROLINA).map((k) => [k, enPeriodo(k).length]));
  const sinContestar = todos.filter((l) => l.estado === "nuevo");
  const ls = enPeriodo(periodo);
  const n = (f) => ls.filter(f).length;
  const gestionados = ls.filter((l) => l.estado !== "anterior");
  const resp = gestionados.filter((l) => l.contactado_en).map((l) => (new Date(l.contactado_en) - new Date(l.creado)) / 36e5).filter((h) => h >= 0);
  const media = resp.length ? Math.round((resp.reduce((a, b) => a + b, 0) / resp.length) * 10) / 10 : null;
  // Gráfica: por día (hasta 3 meses) o por mes (6 meses y año)
  const grafica = {};
  if (["hoy", "mes", "m3"].includes(periodo)) {
    const ndias = periodo === "m3" ? 91 : 30;
    for (let i = ndias - 1; i >= 0; i--) grafica[dia(Date.now() - i * 864e5)] = 0;
    for (const l of todos) if (dia(l.creado) in grafica) grafica[dia(l.creado)]++;
  } else {
    const nm = periodo === "m6" ? 6 : 12;
    const d = new Date();
    for (let i = nm - 1; i >= 0; i--) grafica[new Date(d.getFullYear(), d.getMonth() - i, 15).toISOString().slice(0, 7)] = 0;
    for (const l of todos) if (l.creado.slice(0, 7) in grafica) grafica[l.creado.slice(0, 7)]++;
  }
  const porGestor = {};
  for (const l of ls) { const p = (l.historial || [])[0]?.por; if (p) porGestor[p] = (porGestor[p] || 0) + 1; }
  const inst = gestionados.filter((l) => l.tipo === "instalacion");
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const lectura = await env.DAN_KV.get("leads:lectura", "json").catch(() => null);
  return {
    ok: true, periodo, periodos: PERIODOS_CAROLINA, kpis, sin_contestar: sinContestar.length,
    total: ls.length, anteriores_a_dan: n((l) => l.estado === "anterior"),
    por_tipo: { averias: n((l) => l.tipo === "averia"), instalaciones: n((l) => l.tipo === "instalacion"), otros: n((l) => l.tipo === "otro") },
    averias_a_trello: n((l) => l.en_trello || l.estado === "en_trello"),
    sin_contestar_24h: sinContestar.filter((l) => Date.now() - new Date(l.creado) > 864e5).length,
    respuesta_media_horas: media, contestados_en_24h_pct: pct(resp.filter((h) => h <= 24).length, gestionados.length),
    instalaciones: { total: inst.length, visita: inst.filter((l) => ["visita", "presupuestado", "ganado"].includes(l.estado)).length, presupuestado: inst.filter((l) => ["presupuestado", "ganado"].includes(l.estado)).length, ganadas: inst.filter((l) => l.estado === "ganado").length, perdidas: inst.filter((l) => l.estado === "perdido").length, conversion_pct: pct(inst.filter((l) => l.estado === "ganado").length, inst.length) },
    contestados_por: porGestor, grafica, grafica_por: ["hoy", "mes", "m3"].includes(periodo) ? "día" : "mes",
    equipo: equipoCarolina(env),
    lectura: lectura ? { fecha: lectura.fecha, via: lectura.via, buzones: lectura.buzones, historico: lectura.historico } : null,
    historico_importado: await env.DAN_KV.get("leads:historico"),
  };
}

export async function avisosLeads(env) {
  const ls = (await leerLeads(env, 1)).filter((l) => l.estado === "nuevo" && !l.importado);
  const viejos = ls.filter((l) => Date.now() - new Date(l.creado) > 864e5);
  const out = [];
  if (ls.length) out.push({ tipo: "leads", texto: `${ls.length} cliente${ls.length > 1 ? "s" : ""} de Carolina sin contestar${viejos.length ? ` (${viejos.length} hace más de 24 h)` : ""}` });
  return out;
}

// ---------- Herramienta de voz para el equipo de Carolina ----------
export const TOOL_CAROLINA = {
  name: "carolina",
  description: "Avisos de Carolina, el chatbot que coge el teléfono de particulares. listar: avisos (por defecto los sin contestar y los abiertos), con nombre, qué quiere, teléfono y WhatsApp preparado. " +
    "estado: cambia el estado de un cliente (cliente = nombre o teléfono; estado = contactado, visita, presupuestado, ganado o perdido). Ganado y perdido (rechazado) se archivan; para perdido el motivo es OBLIGATORIO en nota (pregúntalo si no lo dice). listar: los que se están trabajando; con archivadas true, las archivadas. Nunca se escribe al cliente desde DAN.",
  input_schema: {
    type: "object",
    required: ["accion"],
    properties: {
      accion: { type: "string", enum: ["listar", "estado"] },
      archivadas: { type: "boolean", description: "listar: true para ver las archivadas (ganadas, rechazadas con su motivo, pasadas a Trello)." },
      buscar: { type: "string", description: "listar archivadas: filtra por nombre, teléfono o texto." },
      cliente: { type: "string" }, estado: { type: "string" }, nota: { type: "string" },
    },
  },
};
export async function carolinaTool(env, input, user) {
  if (!esEquipoCarolina(env, user)) return { error: "Los avisos de Carolina los gestionan " + equipoCarolina(env).join(", ") + "." };
  if (input?.accion === "estado") return cambiarEstadoLead(env, String(input.cliente || ""), input.estado, user, input.nota);
  const r = await listaLeads(env, 3, { archivadas: !!(input?.archivadas || input?.todos), buscar: input?.buscar });
  return { resultado: { resumen: r.resumen, archivadas: !!r.archivadas, avisos: r.leads.slice(0, 20).map(({ historial, whatsapp, ...l }) => ({ ...l, tiene_whatsapp: !!whatsapp })), nota: "El WhatsApp y la llamada se hacen desde el panel 📞 Carolina." } };
}
