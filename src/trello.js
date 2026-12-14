// Averías desde Trello: lista de pendientes, aviso de averías nuevas, "voy de camino" que asigna
// la avería al técnico en Trello, y cierre con el parte de trabajo.
// Secretos en Cloudflare: TRELLO_KEY y TRELLO_TOKEN (https://trello.com/power-ups/admin → API key → Token).
// Variables opcionales (si no se ponen, DAN las busca por el nombre):
//   TRELLO_TABLERO            nombre (o parte) del tablero de averías. Por defecto "AVER"
//   TRELLO_LISTAS_PENDIENTES  listas con averías sin asignar, separadas por comas. Por defecto las que contienen PENDIENTE, NUEVA o AVER
//   TRELLO_LISTA_EN_CURSO     lista a la que se mueve al aceptarla. Por defecto la que contiene CURSO, ASIGNAD, PROCESO o CAMINO
//   TRELLO_LISTA_HECHAS       lista a la que se mueve al terminar con el parte. Por defecto la que contiene HECH, TERMINAD, FINALIZ o RESUELT
//   TRELLO_MIEMBROS           "Vasyl:usuario_trello, Sergio:otro" para añadir al técnico como miembro de la tarjeta
import { datosContacto } from "./agenda.js";

const API = "https://api.trello.com/1";
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().trim();
const TTL_ACTIVA = 60 * 60 * 24 * 3;

export const trelloConfigurado = (env) => !!(env.TRELLO_KEY && env.TRELLO_TOKEN);

async function t(env, path, { method = "GET", params = {} } = {}) {
  const q = new URLSearchParams(params).toString();
  const r = await fetch(`${API}${path}${q ? (path.includes("?") ? "&" : "?") + q : ""}`, {
    method,
    headers: { Authorization: `OAuth oauth_consumer_key="${env.TRELLO_KEY}", oauth_token="${env.TRELLO_TOKEN}"`, Accept: "application/json" },
  });
  if (!r.ok) {
    const txt = await r.text().catch(() => "");
    console.error("Trello", method, path, r.status, txt.slice(0, 200));
    throw new Error(r.status === 401 ? "La clave de Trello no es válida (revisa TRELLO_KEY y TRELLO_TOKEN)." : `Trello respondió ${r.status}.`);
  }
  return r.json();
}

const contiene = (nombre, claves) => claves.some((c) => norm(nombre).includes(norm(c)));
const lista = (v, def) => (v ? String(v).split(",").map((s) => s.trim()).filter(Boolean) : def);

// Si cambian las variables, se vuelve a leer la estructura
const claveEstructura = (env) => "trello:estructura:" + [env.TRELLO_TABLERO, env.TRELLO_LISTAS_PENDIENTES, env.TRELLO_LISTA_EN_CURSO, env.TRELLO_LISTA_HECHAS].map((x) => x || "").join("|").slice(0, 300);
// Tablero y listas (se guarda 1 hora)
export async function estructura(env, forzar = false) {
  if (!forzar && env.DAN_KV) {
    const c = await env.DAN_KV.get(claveEstructura(env), "json").catch(() => null);
    if (c) return c;
  }
  const tableros = await t(env, "/members/me/boards", { params: { fields: "name,closed", filter: "open" } });
  const tab = tableros.find((b) => contiene(b.name, lista(env.TRELLO_TABLERO, ["AVER"])));
  if (!tab) return { ok: false, motivo: `No encuentro el tablero de averías en Trello. Tableros que veo: ${tableros.map((b) => b.name).join(", ") || "ninguno"}. Dime cuál es.`, tableros: tableros.map((b) => b.name) };
  const listas = await t(env, `/boards/${tab.id}/lists`, { params: { fields: "name,closed", filter: "open" } });
  // Pendientes: las que diga TRELLO_LISTAS_PENDIENTES; si no, las que se llamen PENDIENTE / NUEVA / SIN ASIGNAR
  // y, si no hay, las de AVERÍAS. Nunca las de subcontratadas salvo que se pongan a mano.
  const excluir = (l) => !env.TRELLO_LISTAS_PENDIENTES && contiene(l.name, ["SUBCONTRAT", "SUBCONTRATA", "EXTERN"]);
  let pend = listas.filter((l) => !excluir(l) && contiene(l.name, lista(env.TRELLO_LISTAS_PENDIENTES, ["PENDIENTE", "NUEVA", "SIN ASIGNAR", "POR ASIGNAR"])));
  if (!pend.length && !env.TRELLO_LISTAS_PENDIENTES) pend = listas.filter((l) => !excluir(l) && contiene(l.name, ["AVER", "AVISO"]));
  const curso = listas.find((l) => contiene(l.name, lista(env.TRELLO_LISTA_EN_CURSO, ["CURSO", "ASIGNAD", "PROCESO", "CAMINO"])));
  const hechas = listas.find((l) => contiene(l.name, lista(env.TRELLO_LISTA_HECHAS, ["HECH", "TERMINAD", "FINALIZ", "RESUELT"])));
  const pendientes = (pend.length ? pend : listas.filter((l) => !excluir(l)).slice(0, 1)).filter((l) => l.id !== curso?.id && l.id !== hechas?.id);
  const out = { ok: true, tablero: { id: tab.id, nombre: tab.name }, pendientes: pendientes.map((l) => ({ id: l.id, nombre: l.name })),
    en_curso: curso ? { id: curso.id, nombre: curso.name } : null, hechas: hechas ? { id: hechas.id, nombre: hechas.name } : null,
    todas: listas.map((l) => l.name) };
  if (env.DAN_KV) await env.DAN_KV.put(claveEstructura(env), JSON.stringify(out), { expirationTtl: 3600 }).catch(() => {});
  return out;
}

// El id de Trello lleva la fecha de creación en sus 8 primeros caracteres
const creada = (id) => new Date(parseInt(String(id).slice(0, 8), 16) * 1000).toISOString();
// Campos de la tarjeta. Formatos admitidos: el de la oficina ("•NOMBRE: … •DIRECCION: … •NUMERO DE CONTACTO: …",
// en una línea o en varias) y el de Placker ("- CLIENTE/NOMBRE: …").
const CAMPOS = [
  ["cliente", /^(CLIENTE|NOMBRE)/], ["direccion", /^DIRECCI/], ["telefono", /^(N[UÚ]MERO DE CONTACTO|TEL[EÉ]FONO|CONTACTO|M[OÓ]VIL)/],
  ["descripcion", /^(DESCRIPCI|AVER[IÍ]A|INCIDENCIA)/], ["equipo", /^TIPO DE PUERTA|^EQUIPO/], ["contrato", /CONTRATO/], ["otra", /^OTRA INF/],
];
export function camposTarjeta(desc) {
  const out = {};
  const partes = String(desc || "").replace(/\r/g, "").split(/\n|•|·(?=\s*[A-ZÁÉÍÓÚÑ/ ]{4,}:)/);
  for (let p of partes) {
    p = p.replace(/^[\s\-*]+/, "");
    const m = p.match(/^([A-ZÁÉÍÓÚÑa-záéíóúñ/ ]{3,40}?)\s*:\s*(.*)$/);
    if (!m) continue;
    const etiqueta = norm(m[1]);
    const campo = CAMPOS.find(([, re]) => re.test(etiqueta));
    if (campo && !out[campo[0]]) out[campo[0]] = m[2].trim();
  }
  return out;
}
// Tarjeta plantilla o sin datos reales (todos los campos vacíos)
export const esPlantilla = (card) => {
  const c = camposTarjeta(card.desc);
  const hay = ["cliente", "direccion", "telefono", "descripcion"].some((k) => (c[k] || "").length > 1);
  return !hay && /NOMBRE\s*:|DIRECCI[OÓ]N\s*:/i.test(`${card.name} ${card.desc}`) || (!String(card.desc || "").trim() && /^\s*AVER[IÍ]A\s*:?\s*$/i.test(card.name || ""));
};
const PREFIJO_TEC = /^👷 [^·]+ · /;
function resumen(card, listas) {
  const c = camposTarjeta(card.desc);
  const tel = ((c.telefono || "").match(/\+?\d[\d\s.-]{7,}\d/) || [""])[0].replace(/[\s.-]/g, "");
  return {
    id: card.id, titulo: String(card.name || "").replace(PREFIJO_TEC, ""), cliente: (c.cliente || "").slice(0, 120), telefono: tel, direccion: (c.direccion || "").slice(0, 200),
    descripcion: (c.descripcion || "").slice(0, 600) || (Object.keys(c).length ? "" : String(card.desc || "").replace(/\s+/g, " ").slice(0, 400)),
    equipo: (c.equipo || "").slice(0, 100), contrato: (c.contrato || "").slice(0, 60), otra: (c.otra || "").slice(0, 300),
    creada: creada(card.id), url: card.shortUrl, lista: listas.find((l) => l.id === card.idList)?.nombre || "",
    etiquetas: (card.labels || []).map((l) => l.name).filter(Boolean),
    urgente: /URGENTE/i.test(card.name || "") || (card.labels || []).some((l) => /URGENTE/i.test(l.name || "")),
    tecnico: (String(card.name || "").match(/^👷 ([^·]+) · /) || [])[1]?.trim() || "",
  };
}

// Averías pendientes (sin asignar)
export async function averiasPendientes(env) {
  if (!trelloConfigurado(env)) return { ok: false, motivo: "Trello no está conectado (faltan TRELLO_KEY y TRELLO_TOKEN en Cloudflare)." };
  const e = await estructura(env);
  if (!e.ok) return e;
  const cards = (await Promise.all(e.pendientes.map((l) => t(env, `/lists/${l.id}/cards`, { params: { fields: "name,desc,idList,shortUrl,labels,idMembers", members: "true", member_fields: "fullName,username" } })))).flat();
  const porUsu = Object.fromEntries(lista(env.TRELLO_MIEMBROS, []).map((p) => p.split(/[:=]/).map((x) => x.trim())).map(([n, u]) => [String(u || "").toLowerCase(), n]));
  const asignados = (c) => (c.members || []).map((m) => porUsu[String(m.username || "").toLowerCase()] || String(m.fullName || m.username || "").split(" ")[0]).filter(Boolean).join(", ");
  const tomadas = env.DAN_KV ? await Promise.all(cards.map((c) => env.DAN_KV.get(`averia:tomada:${c.id}`).catch(() => null))) : [];
  const averias = cards.map((c, i) => (esPlantilla(c) ? null : { ...resumen(c, e.pendientes), tomada_por: tomadas[i] || "", asignados: asignados(c) })).filter((a) => a && !a.tomada_por)
    .sort((a, b) => (a.creada < b.creada ? 1 : -1));
  // En curso: quién va a cada una (para que todos lo vean)
  let en_curso = [];
  if (e.en_curso) {
    const cc = await t(env, `/lists/${e.en_curso.id}/cards`, { params: { fields: "name,desc,idList,shortUrl,labels,idMembers", members: "true", member_fields: "fullName,username" } }).catch(() => []);
    const quien = env.DAN_KV ? await Promise.all(cc.map((c) => env.DAN_KV.get(`averia:tomada:${c.id}`).catch(() => null))) : [];
    // Si no la cogió nadie desde DAN, se usan los miembros asignados en Trello (TRELLO_MIEMBROS traduce usuario -> nombre)
    const porUsuario = Object.fromEntries(lista(env.TRELLO_MIEMBROS, []).map((p) => p.split(/[:=]/).map((x) => x.trim())).map(([n, u]) => [String(u || "").toLowerCase(), n]));
    const nombres = (c) => (c.members || []).map((m) => porUsuario[String(m.username || "").toLowerCase()] || String(m.fullName || m.username || "").split(" ")[0]).filter(Boolean).join(", ");
    en_curso = cc.filter((c) => !esPlantilla(c)).map((c) => { const r = resumen(c, [e.en_curso]); return { ...r, tecnico: quien[cc.indexOf(c)] || r.tecnico || nombres(c) }; });
  }
  return { ok: true, tablero: e.tablero.nombre, averias, en_curso };
}

export async function averiaActiva(env, user) {
  return env.DAN_KV ? env.DAN_KV.get(`averia:activa:${norm(user)}`, "json").catch(() => null) : null;
}

const hora = () => new Date().toLocaleTimeString("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit" });

// "Voy de camino": se asigna al técnico (bloqueo en DAN, lista "en curso", miembro y comentario en Trello)
export async function aceptarAveria(env, id, user, minutos) {
  if (!trelloConfigurado(env)) return { error: "Trello no está conectado." };
  if (!/^[a-f0-9]{24}$/.test(String(id || ""))) return { error: "Avería no válida." };
  const e = await estructura(env);
  if (!e.ok) return { error: e.motivo };
  const ya = env.DAN_KV ? await env.DAN_KV.get(`averia:tomada:${id}`) : null;
  if (ya && norm(ya) !== norm(user)) return { error: `Esa avería ya la ha cogido ${ya}.` };
  const card = await t(env, `/cards/${id}`, { params: { fields: "name,desc,idList,shortUrl,labels,idMembers" } });
  if (!e.pendientes.some((l) => l.id === card.idList) && !ya) return { error: "Esa avería ya no está en pendientes (puede que la haya cogido alguien en Trello)." };
  if (env.DAN_KV) await env.DAN_KV.put(`averia:tomada:${id}`, user, { expirationTtl: 60 * 60 * 24 * 30 });
  const avisos = [];
  const nombreNuevo = `👷 ${user.toUpperCase()} · ${String(card.name || "").replace(PREFIJO_TEC, "")}`.slice(0, 250);
  await t(env, `/cards/${id}`, { method: "PUT", params: { name: nombreNuevo, ...(e.en_curso ? { idList: e.en_curso.id, pos: "top" } : {}) } }).catch((x) => avisos.push("no se pudo mover/renombrar: " + x.message));
  const usuario = Object.fromEntries(lista(env.TRELLO_MIEMBROS, []).map((p) => p.split(/[:=]/).map((s) => s.trim())))[user];
  if (usuario) {
    try {
      const m = await t(env, `/members/${encodeURIComponent(usuario)}`, { params: { fields: "id" } });
      if (!(card.idMembers || []).includes(m.id)) await t(env, `/cards/${id}/idMembers`, { method: "POST", params: { value: m.id } });
    } catch (x) { avisos.push("no se pudo añadir el miembro: " + x.message); }
  }
  await t(env, `/cards/${id}/actions/comments`, { method: "POST", params: { text: `🚗 ${user} va de camino${minutos ? ` (llega en unos ${minutos} min)` : ""}. Aceptada desde D.A.N. a las ${hora()}.` } })
    .catch((x) => avisos.push("no se pudo comentar: " + x.message));
  const a = resumen(card, e.pendientes.concat(e.en_curso ? [e.en_curso] : []));
  if (env.DAN_KV) await env.DAN_KV.put(`averia:activa:${norm(user)}`, JSON.stringify({ ...a, aceptada: new Date().toISOString() }), { expirationTtl: TTL_ACTIVA });
  await registrarAveria(env, "aceptada", a, user).catch(() => {});
  return { resultado: { ...a, asignada_a: user, movida_a: e.en_curso?.nombre || "", avisos } };
}

// Vincular una avería de Trello al parte que se va a hacer (sin «voy de camino»): queda como avería en curso
// del técnico para que DAN rellene el parte con sus datos y, al enviarlo, la mueva a RESUELTAS.
export async function vincularAveria(env, id, user) {
  if (!trelloConfigurado(env)) return { error: "Trello no está conectado." };
  if (!/^[a-f0-9]{24}$/.test(String(id || ""))) return { error: "Avería no válida." };
  const e = await estructura(env);
  if (!e.ok) return { error: e.motivo };
  const ya = env.DAN_KV ? await env.DAN_KV.get(`averia:tomada:${id}`) : null;
  if (ya && norm(ya) !== norm(user)) return { error: `Esa avería la tiene ${ya} en DAN.` };
  const card = await t(env, `/cards/${id}`, { params: { fields: "name,desc,idList,shortUrl,labels,idMembers" } });
  const a = resumen(card, e.pendientes.concat(e.en_curso ? [e.en_curso] : []));
  if (env.DAN_KV) {
    await env.DAN_KV.put(`averia:tomada:${id}`, user, { expirationTtl: 60 * 60 * 24 * 30 });
    await env.DAN_KV.put(`averia:activa:${norm(user)}`, JSON.stringify({ ...a, aceptada: new Date().toISOString(), vinculada_en_parte: true }), { expirationTtl: TTL_ACTIVA });
  }
  return { resultado: a };
}

// Datos del parte que se pueden sacar ya de la tarjeta (sobre todo para los partes de ASSA ABLOY)
export function datosParteDesdeAveria(a) {
  if (!a) return null;
  const todo = `${a.titulo || ""} ${a.cliente || ""}`;
  const assa = /ASSA\s*ABLOY/i.test(todo);
  const nans = !assa && /\bNANS\b/i.test(todo);
  const dotics = !assa && !nans && /DOTICS/i.test(todo);
  const eq = String(a.equipo || "");
  const ref = (eq.match(/(?:^|[\s\-–])(\d[\d.\/-]{4,}\d)\s*$/) || [])[1] || "";
  const textoNum = `${a.otra || ""} ${a.descripcion || ""}`;
  const num = (textoNum.match(/(?:orden|aviso|n[ºo°.]*\s*(?:de\s*)?parte|pedido)[^0-9]{0,45}(\d{6,})/i) || [])[1] || "";
  return {
    // ASSA ABLOY → su parte; DOTICS o NANS → el propio; si la tarjeta no lo deja claro, vacío (DAN pregunta)
    plantilla: assa ? "ASSA ABLOY" : nans || dotics ? "propia" : "",
    empresa: nans ? "NANS" : "DOTICS",
    ref_equipo: ref,
    equipo: ref ? eq.replace(ref, "").replace(/[\s\-–]+$/, "").trim() : eq,
    numero_referencia: num,
    tipo_numero: num ? "Aviso" : "",
  };
}

// Registro mensual de averías para las estadísticas del administrador: creada, aceptada, resuelta, anulada, devuelta
export async function registrarAveria(env, accion, a, user, extra = {}) {
  if (!env.DAN_KV) return;
  const fecha = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" });
  const key = `reg:averia:${fecha.slice(0, 7)}`;
  const l = (await env.DAN_KV.get(key, "json").catch(() => null)) || [];
  l.push({ fecha, accion, id: a?.id || "", titulo: String(a?.titulo || "").slice(0, 120), direccion: String(a?.direccion || "").slice(0, 120), tecnico: user, ...extra });
  await env.DAN_KV.put(key, JSON.stringify(l.slice(-3000)), { expirationTtl: 60 * 60 * 24 * 800 });
}
export async function resumenAverias(env, meses = 1) {
  const out = [];
  const d = new Date();
  for (let i = 0; i < meses; i++) {
    const m = new Date(d.getFullYear(), d.getMonth() - i, 15).toISOString().slice(0, 7);
    out.push(...((await env.DAN_KV.get(`reg:averia:${m}`, "json").catch(() => null)) || []));
  }
  const cuenta = (acc) => out.filter((x) => x.accion === acc).length;
  const porTec = {};
  for (const x of out.filter((x) => x.accion === "resuelta")) porTec[x.tecnico] = (porTec[x.tecnico] || 0) + 1;
  return { meses, creadas_desde_dan: cuenta("creada"), aceptadas: cuenta("aceptada"), resueltas: cuenta("resuelta"), anuladas: cuenta("anulada"), devueltas: cuenta("devuelta"),
    resueltas_por_tecnico: porTec, anuladas_detalle: out.filter((x) => x.accion === "anulada").slice(-15).reverse().map(({ fecha, titulo, direccion, tecnico, motivo }) => ({ fecha, titulo, direccion, anulada_por: tecnico, motivo })) };
}

// Anular: el cliente la cancela, ya se la han arreglado, etc. Etiqueta ANULADA, comentario con el motivo,
// a la lista ANULADAS (si existe) o a RESUELTAS, y deja de salir en DAN. No es lo mismo que "Ya no voy".
export async function anularAveria(env, id, motivo, user) {
  if (!trelloConfigurado(env)) return { error: "Trello no está conectado." };
  if (!String(motivo || "").trim()) return { error: "Falta el motivo de la anulación. Pregúntaselo." };
  if (!id) { const a = await averiaActiva(env, user); id = a?.id; }
  if (!/^[a-f0-9]{24}$/.test(String(id || ""))) return { error: "No sé qué avería anular: usa listar para ver su id." };
  const e = await estructura(env);
  if (!e.ok) return { error: e.motivo };
  const card = await t(env, `/cards/${id}`, { params: { fields: "name,desc,idList,shortUrl,labels,idBoard" } });
  const tomada = env.DAN_KV ? await env.DAN_KV.get(`averia:tomada:${id}`) : null;
  const listas = await t(env, `/boards/${e.tablero.id}/lists`, { params: { fields: "name", filter: "open" } }).catch(() => []);
  const destino = listas.find((l) => contiene(l.name, ["ANULAD", "CANCELAD"])) || e.hechas;
  const etiqueta = await etiquetaNombre(env, e.tablero.id, "ANULADA", "black").catch(() => null);
  const nombre = `❌ ANULADA · ${String(card.name || "").replace(PREFIJO_TEC, "").replace(/^❌ ANULADA · /, "")}`.slice(0, 250);
  await t(env, `/cards/${id}`, { method: "PUT", params: { name: nombre, ...(destino ? { idList: destino.id, pos: "top" } : {}) } });
  if (etiqueta && !(card.labels || []).some((l) => l.id === etiqueta)) await t(env, `/cards/${id}/idLabels`, { method: "POST", params: { value: etiqueta } }).catch(() => {});
  await t(env, `/cards/${id}/actions/comments`, { method: "POST", params: { text: `❌ Anulada por ${user} desde D.A.N. a las ${hora()}. Motivo: ${String(motivo).trim()}` } }).catch(() => {});
  if (env.DAN_KV) {
    await env.DAN_KV.delete(`averia:tomada:${id}`).catch(() => {});
    for (const u of new Set([user, tomada].filter(Boolean))) {
      const a = await averiaActiva(env, u);
      if (a?.id === id) await env.DAN_KV.delete(`averia:activa:${norm(u)}`).catch(() => {});
    }
  }
  const r = resumen(card, e.pendientes.concat(e.en_curso ? [e.en_curso] : []));
  await registrarAveria(env, "anulada", r, user, { motivo: String(motivo).trim().slice(0, 200), tenia_tecnico: tomada || "" }).catch(() => {});
  return { resultado: { titulo: r.titulo, direccion: r.direccion, motivo, movida_a: destino?.nombre || destino?.name || "", tenia_tecnico: tomada || "" } };
}

async function etiquetaNombre(env, idBoard, nombre, color) {
  const ls = await t(env, `/boards/${idBoard}/labels`, { params: { fields: "name,color", limit: "100" } });
  const ya = ls.find((l) => norm(l.name) === nombre);
  if (ya) return ya.id;
  return (await t(env, "/labels", { method: "POST", params: { name: nombre, color, idBoard } })).id;
}

// Al enviar el parte de la avería en curso: comentario con el número y, si está finalizado, a la lista de hechas
export async function cerrarConParte(env, user, { numero, estado, drive }) {
  const a = await averiaActiva(env, user);
  if (!a || !trelloConfigurado(env)) return null;
  const e = await estructura(env).catch(() => null);
  await t(env, `/cards/${a.id}/actions/comments`, { method: "POST", params: { text: `✅ Parte ${numero} enviado por ${user} desde D.A.N. Estado: ${estado}.${drive ? `\n${drive}` : ""}` } }).catch(() => {});
  if (estado === "Finalizado" && e?.hechas) await t(env, `/cards/${a.id}`, { method: "PUT", params: { idList: e.hechas.id, pos: "top" } }).catch(() => {});
  await env.DAN_KV.delete(`averia:activa:${norm(user)}`).catch(() => {});
  await env.DAN_KV.delete(`averia:tomada:${a.id}`).catch(() => {});
  await registrarAveria(env, estado === "Finalizado" ? "resuelta" : "parte", a, user, { parte: numero, estado }).catch(() => {});
  return { id: a.id, titulo: a.titulo };
}

export async function soltarAveria(env, user) {
  const a = await averiaActiva(env, user);
  if (!a) return { ok: true };
  await env.DAN_KV.delete(`averia:activa:${norm(user)}`).catch(() => {});
  await env.DAN_KV.delete(`averia:tomada:${a.id}`).catch(() => {});
  // Vuelve a ABIERTAS, sin el nombre del técnico, con comentario
  if (trelloConfigurado(env)) {
    const e = await estructura(env).catch(() => null);
    const card = await t(env, `/cards/${a.id}`, { params: { fields: "name" } }).catch(() => null);
    if (card) await t(env, `/cards/${a.id}`, { method: "PUT", params: { name: String(card.name).replace(PREFIJO_TEC, ""), ...(e?.pendientes?.[0] ? { idList: e.pendientes[0].id, pos: "top" } : {}) } }).catch(() => {});
    await t(env, `/cards/${a.id}/actions/comments`, { method: "POST", params: { text: `↩️ ${user} ya no va. Vuelve a pendientes (desde D.A.N. a las ${hora()}).` } }).catch(() => {});
  }
  await registrarAveria(env, "devuelta", a, user).catch(() => {});
  return { ok: true, titulo: a.titulo, devuelta: true };
}

// Cron cada 5 min: averías nuevas desde la última revisión (solo en horario de avisos)
export async function averiasNuevas(env) {
  if (!trelloConfigurado(env) || !env.DAN_KV) return [];
  const p = await averiasPendientes(env);
  if (!p.ok) return [];
  const vistas = await env.DAN_KV.get("trello:vistas", "json").catch(() => null);
  const ids = p.averias.map((a) => a.id);
  if (!vistas) { await env.DAN_KV.put("trello:vistas", JSON.stringify(ids)); return []; } // primera vez: no avisa de las antiguas
  const nuevas = p.averias.filter((a) => !vistas.includes(a.id));
  if (!nuevas.length) return [];
  if (!enHorario(env)) return []; // fuera de horario no se marcan: se avisan al empezar el horario
  await env.DAN_KV.put("trello:vistas", JSON.stringify([...new Set([...ids, ...vistas])].slice(-500)));
  return nuevas;
}

function enHorario(env) {
  const m = String(env.HORARIO_AVISOS || "07:00-21:00").match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
  if (!m) return true;
  const [h, mi] = new Date().toLocaleTimeString("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit", hour12: false }).split(":").map(Number);
  const ahora = h * 60 + mi;
  return ahora >= +m[1] * 60 + +m[2] && ahora < +m[3] * 60 + +m[4];
}

export const tituloAviso = (a) => `${a.urgente ? "🚨 AVERÍA URGENTE EN" : "🆕 NUEVA AVERÍA EN"} ${(a.direccion || a.cliente || a.titulo).toUpperCase().slice(0, 80)}`;

// ---------- Herramienta para DAN (por voz) ----------

export const TOOL_AVERIAS = {
  name: "averias",
  description:
    "Averías pendientes del tablero de Trello. listar: las averías sin asignar (léelas cortas: dónde y qué pasa, y pregunta si va a ir a alguna). " +
    "aceptar: cuando el técnico diga que va a una, se la asigna a él en Trello (con el id de listar). Después pregúntale si quiere avisar al cliente de que va de camino: " +
    "la app le muestra un botón de WhatsApp con el mensaje ya escrito. en_curso: la avería que tiene asignada ahora. soltar: si se equivocó y no va. " +
    "anular: cuando la avería ya no hay que hacerla (el cliente cancela, se la arreglaron otros, duplicada...): pide el motivo y confirma antes; usa el id de listar (sirve para pendientes y en curso). " +
    "OJO: 'soltar' es solo 'ya no voy yo' (vuelve a pendientes para otro); 'anular' la quita del todo. " +
    "avisar_cliente: cuando, tras aceptar, el técnico diga que SÍ quiere avisar al cliente; prepara el WhatsApp de 'voy de camino' (en modo conducción se abre solo). " +
    "crear: da de alta una avería nueva en Trello (en pendientes) con cliente, teléfono, dirección y descripción, y avisa al momento a todos los técnicos. Solo después de confirmar el resumen.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["accion"],
    properties: {
      accion: { type: "string", enum: ["listar", "aceptar", "en_curso", "soltar", "anular", "crear", "avisar_cliente"] },
      motivo: { type: "string", description: "anular: por qué se anula (el cliente la cancela, ya está arreglada, duplicada...)" },
      cliente: { type: "string", description: "crear: cliente o nombre (obligatorio)" },
      telefono: { type: "string", description: "crear: teléfono de contacto, vacío si no se sabe" },
      direccion: { type: "string", description: "crear: dirección completa con población (obligatorio)" },
      descripcion: { type: "string", description: "crear: qué le pasa a la puerta, redactado claro (obligatorio)" },
      urgente: { type: "boolean", description: "crear: true si es urgente" },
      equipo: { type: "string", description: "crear: tipo de puerta, si lo dice" },
      contrato: { type: "string", description: "crear: 'CON CONTRATO' o 'SIN CONTRATO', si lo dice" },
      id: { type: "string", description: "aceptar: id de la avería (de listar). Vacío en el resto." },
      minutos: { type: ["integer", "null"], description: "aceptar: en cuántos minutos llega, si lo dice. null si no." },
    },
  },
};

export async function averiasTool(env, input, user) {
  const acc = input?.accion;
  if (acc === "en_curso") return { resultado: (await averiaActiva(env, user)) || { nada: "No tienes ninguna avería asignada desde DAN." } };
  if (acc === "soltar") return { resultado: await soltarAveria(env, user) };
  if (acc === "aceptar") return aceptarAveria(env, input.id, user, input.minutos);
  if (acc === "crear") return crearAveria(env, input, user);
  if (acc === "anular") return anularAveria(env, input.id, input.motivo, user);
  if (acc === "avisar_cliente") {
    const a = await averiaActiva(env, user);
    if (!a) return { error: "No tienes ninguna avería asignada." };
    if (!a.telefono) return { error: "La avería no tiene teléfono del cliente: no se puede avisar por WhatsApp." };
    return { resultado: { ...a, minutos: input.minutos || null, aviso: "WhatsApp preparado: el técnico solo tiene que pulsar enviar." } };
  }
  const p = await averiasPendientes(env);
  if (!p.ok) return { error: p.motivo };
  const limpiar = ({ url, etiquetas, tomada_por, ...a }) => a;
  return { resultado: { n: p.averias.length, averias: p.averias.slice(0, 15).map(limpiar), en_curso: (p.en_curso || []).slice(0, 15).map(limpiar) } };
}

export function textoDeCamino(user, a, minutos) {
  return `Hola, soy ${user} de DOTICS Automatismos. Voy de camino${a.direccion ? " a " + a.direccion : ""} por la avería que nos comunicó${minutos ? `, llegaré en unos ${minutos} minutos` : ""}. Un saludo.`;
}

// Alta de una avería desde DAN: tarjeta en la primera lista de pendientes, con el mismo formato que usa la oficina
export async function crearAveria(env, d, user) {
  if (!trelloConfigurado(env)) return { error: "Trello no está conectado." };
  const faltan = [["cliente", "cliente"], ["direccion", "dirección"], ["descripcion", "descripción de la avería"]].filter(([k]) => !String(d?.[k] || "").trim()).map(([, v]) => v);
  if (faltan.length) return { error: `Faltan datos: ${faltan.join(", ")}. Pídeselos.` };
  const e = await estructura(env);
  if (!e.ok) return { error: e.motivo };
  const lista = e.pendientes[0];
  const cl = String(d.cliente).trim(), dir = String(d.direccion).trim();
  const name = `${d.urgente ? "🚨 URGENTE · " : "🟢 "}AVERÍA: ${cl.toUpperCase()}. ${dir.toUpperCase()}`.slice(0, 200);
  const etiqueta = await etiquetaPrioridad(env, e.tablero.id, !!d.urgente).catch(() => null);
  // Mismo formato que las tarjetas de la oficina
  const desc = `•NOMBRE: ${cl}\n•DIRECCION: ${dir}\n•TIPO DE PUERTA: ${String(d.equipo || "").trim()}\n•DESCRIPCION: ${String(d.descripcion).trim()}\n` +
    `•OTRA INFORMACION: Creada desde D.A.N. por ${user}\n•NUMERO DE CONTACTO: ${String(d.telefono || "").trim()}\n•CON CONTRATO/SIN CONTRATO: ${String(d.contrato || "").trim()}`;
  const card = await t(env, "/cards", { method: "POST", params: { idList: lista.id, name, desc, pos: "top", ...(etiqueta ? { idLabels: etiqueta } : {}) } });
  // Se marca como vista para que el aviso de 5 minutos no la repita (el aviso se manda ya desde el servidor)
  if (env.DAN_KV) {
    const v = (await env.DAN_KV.get("trello:vistas", "json").catch(() => null)) || [];
    await env.DAN_KV.put("trello:vistas", JSON.stringify([...v, card.id].slice(-500)));
  }
  const res = resumen(card, e.pendientes);
  await registrarAveria(env, "creada", res, user).catch(() => {});
  return { resultado: { ...res, lista: lista.nombre, creada_por: user, nueva: true } };
}

// Etiqueta de color en Trello: URGENTE (roja) o NORMAL (verde). Si no existe en el tablero, se crea.
async function etiquetaPrioridad(env, idBoard, urgente) {
  const nombre = urgente ? "URGENTE" : "NORMAL", color = urgente ? "red" : "green";
  const ls = await t(env, `/boards/${idBoard}/labels`, { params: { fields: "name,color", limit: "100" } });
  const ya = ls.find((l) => norm(l.name) === nombre);
  if (ya) return ya.id;
  const nueva = await t(env, "/labels", { method: "POST", params: { name: nombre, color, idBoard } });
  return nueva.id;
}
