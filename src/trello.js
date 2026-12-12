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
function resumen(card, listas) {
  const desc = String(card.desc || "");
  const c = datosContacto({ descripcion: desc });
  const descr = (desc.match(/(?:DESCRIPCI[OÓ]N|AVER[IÍ]A|INCIDENCIA)[^:\n]*:[ \t]*([^\n]*)/i)?.[1] || "").trim();
  return {
    id: card.id, titulo: card.name, cliente: c.cliente, telefono: c.telefono, direccion: c.direccion,
    descripcion: (/^-\s/.test(descr) ? "" : descr).slice(0, 300) || desc.replace(/\s+/g, " ").slice(0, 200),
    creada: creada(card.id), url: card.shortUrl, lista: listas.find((l) => l.id === card.idList)?.nombre || "",
    etiquetas: (card.labels || []).map((l) => l.name).filter(Boolean),
    urgente: /URGENTE/i.test(card.name || "") || (card.labels || []).some((l) => /URGENTE/i.test(l.name || "")),
  };
}

// Averías pendientes (sin asignar)
export async function averiasPendientes(env) {
  if (!trelloConfigurado(env)) return { ok: false, motivo: "Trello no está conectado (faltan TRELLO_KEY y TRELLO_TOKEN en Cloudflare)." };
  const e = await estructura(env);
  if (!e.ok) return e;
  const cards = (await Promise.all(e.pendientes.map((l) => t(env, `/lists/${l.id}/cards`, { params: { fields: "name,desc,idList,shortUrl,labels,idMembers" } })))).flat();
  const tomadas = env.DAN_KV ? await Promise.all(cards.map((c) => env.DAN_KV.get(`averia:tomada:${c.id}`).catch(() => null))) : [];
  const averias = cards.map((c, i) => ({ ...resumen(c, e.pendientes), tomada_por: tomadas[i] || "" })).filter((a) => !a.tomada_por)
    .sort((a, b) => (a.creada < b.creada ? 1 : -1));
  return { ok: true, tablero: e.tablero.nombre, averias };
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
  if (e.en_curso) await t(env, `/cards/${id}`, { method: "PUT", params: { idList: e.en_curso.id, pos: "top" } }).catch((x) => avisos.push("no se pudo mover de lista: " + x.message));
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
  return { resultado: { ...a, asignada_a: user, movida_a: e.en_curso?.nombre || "", avisos } };
}

// Al enviar el parte de la avería en curso: comentario con el número y, si está finalizado, a la lista de hechas
export async function cerrarConParte(env, user, { numero, estado, drive }) {
  const a = await averiaActiva(env, user);
  if (!a || !trelloConfigurado(env)) return null;
  const e = await estructura(env).catch(() => null);
  await t(env, `/cards/${a.id}/actions/comments`, { method: "POST", params: { text: `✅ Parte ${numero} enviado por ${user} desde D.A.N. Estado: ${estado}.${drive ? `\n${drive}` : ""}` } }).catch(() => {});
  if (estado === "Finalizado" && e?.hechas) await t(env, `/cards/${a.id}`, { method: "PUT", params: { idList: e.hechas.id, pos: "top" } }).catch(() => {});
  await env.DAN_KV.delete(`averia:activa:${norm(user)}`).catch(() => {});
  return { id: a.id, titulo: a.titulo };
}

export async function soltarAveria(env, user) {
  const a = await averiaActiva(env, user);
  if (!a) return { ok: true };
  await env.DAN_KV.delete(`averia:activa:${norm(user)}`).catch(() => {});
  return { ok: true, titulo: a.titulo };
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
    "crear: da de alta una avería nueva en Trello (en pendientes) con cliente, teléfono, dirección y descripción, y avisa al momento a todos los técnicos. Solo después de confirmar el resumen.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["accion"],
    properties: {
      accion: { type: "string", enum: ["listar", "aceptar", "en_curso", "soltar", "crear"] },
      cliente: { type: "string", description: "crear: cliente o nombre (obligatorio)" },
      telefono: { type: "string", description: "crear: teléfono de contacto, vacío si no se sabe" },
      direccion: { type: "string", description: "crear: dirección completa con población (obligatorio)" },
      descripcion: { type: "string", description: "crear: qué le pasa a la puerta, redactado claro (obligatorio)" },
      urgente: { type: "boolean", description: "crear: true si es urgente" },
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
  const p = await averiasPendientes(env);
  if (!p.ok) return { error: p.motivo };
  return { resultado: { n: p.averias.length, averias: p.averias.slice(0, 15).map(({ url, etiquetas, tomada_por, ...a }) => a) } };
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
  const desc = `- CLIENTE/NOMBRE: ${cl}\n- TELÉFONO DE CONTACTO: ${String(d.telefono || "").trim()}\n- DIRECCIÓN COMPLETA: ${dir}\n- DESCRIPCIÓN DE LA AVERÍA: ${String(d.descripcion).trim()}\n- OTRA INFORMACIÓN DE INTERES: Creada desde D.A.N. por ${user}`;
  const card = await t(env, "/cards", { method: "POST", params: { idList: lista.id, name, desc, pos: "top", ...(etiqueta ? { idLabels: etiqueta } : {}) } });
  // Se marca como vista para que el aviso de 5 minutos no la repita (el aviso se manda ya desde el servidor)
  if (env.DAN_KV) {
    const v = (await env.DAN_KV.get("trello:vistas", "json").catch(() => null)) || [];
    await env.DAN_KV.put("trello:vistas", JSON.stringify([...v, card.id].slice(-500)));
  }
  return { resultado: { ...resumen(card, e.pendientes), lista: lista.nombre, creada_por: user, nueva: true } };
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
