// 📁 Plataformas documentales (CAE: coordinación de actividades empresariales) — Sandra y el administrador
// DAN NO entra en las plataformas (cada una tiene su web y su acceso): es el control central.
//  - Documentos "maestros" de empresa (DOTICS/NANS) y de cada trabajador, con caducidad y archivo.
//  - Plataformas editables: qué documentos pide cada una y en qué estado está cada uno allí.
//  - Semáforo, avisos a 30 y 7 días (y al caducar) con las plataformas donde hay que resubir.
//  - Lectura de la fecha de caducidad al subir el documento (IA), preguntas por voz y resumen semanal.
// KV: cae:config = { tipos:{empresa:[],trabajador:[]}, plataformas:[], trabajadores:[] }
//     cae:docs = [ { id, ambito, titular, tipo, caduca, emitido, archivo:{nombre,mime}|null, subido, por, nota, avisado:{} } ]
//     cae:file:<id> = { nombre, mime, b64 }
// Nunca se guardan contraseñas de las plataformas (solo el usuario de referencia).

import { clienteIA } from "./gasto.js";
import { enviarEmail } from "./correo.js";
import { enviarPush } from "./push.js";
import { tecnicos, gestionaFichajes, madrid } from "./fichajes.js";

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const slug = (s) => norm(s).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "x";
const EMPRESAS = ["DOTICS", "NANS"];
const ESTADOS = ["subido", "pendiente", "rechazado", "no_aplica"];
const fISO = /^\d{4}-\d{2}-\d{2}$/;

// meses = validez orientativa si el documento no trae fecha de caducidad (Sandra la cambia)
const TIPOS_DEFECTO = {
  empresa: [
    { id: "rc", nombre: "Seguro de responsabilidad civil (póliza)" },
    { id: "rc_recibo", nombre: "Recibo pagado del seguro RC", meses: 12 },
    { id: "rnt_rlc", nombre: "RNT y RLC (antiguos TC2) del último mes", meses: 1 },
    { id: "hacienda", nombre: "Certificado de estar al corriente con Hacienda", meses: 12 },
    { id: "seg_social", nombre: "Certificado de estar al corriente con la Seguridad Social", meses: 1 },
    { id: "rea", nombre: "Inscripción en el REA" },
    { id: "plan_prl", nombre: "Plan de prevención y evaluación de riesgos" },
    { id: "spa", nombre: "Contrato y recibo del servicio de prevención ajeno", meses: 12 },
    { id: "m036", nombre: "Modelo 036 / alta en el IAE" },
  ],
  trabajador: [
    { id: "dni", nombre: "DNI / NIE" },
    { id: "alta_ss", nombre: "Alta en la Seguridad Social (IDC / TA2)" },
    { id: "formacion_prl", nombre: "Formación en PRL del puesto" },
    { id: "formacion_metal", nombre: "Formación PRL del convenio del metal (TPC)" },
    { id: "reconocimiento", nombre: "Reconocimiento médico (apto)", meses: 12 },
    { id: "epis", nombre: "Entrega de EPIs" },
    { id: "info_riesgos", nombre: "Información de riesgos del puesto" },
    { id: "pemp", nombre: "Carné de plataformas elevadoras (PEMP)", opcional: true },
  ],
};
const DOCS_EMPRESA_BASE = ["rc", "rc_recibo", "rnt_rlc", "hacienda", "seg_social", "rea", "plan_prl", "spa"];
const DOCS_TRAB_BASE = ["dni", "alta_ss", "formacion_prl", "reconocimiento", "epis", "info_riesgos"];
const PLATAFORMAS_DEFECTO = [
  ["Dokify", "https://app.dokify.net/"], ["Prevengos", ""], ["CTAIMA", "https://www.ctaima.com/"], ["Metacontratas", "https://www.metacontratas.com/"],
  ["e-coordina", "https://www.e-coordina.com/"], ["Nalanda", "https://www.nalandaglobal.com/"], ["Obralia", "https://www.obralia.com/"], ["6conecta", "https://www.6conecta.com/"],
].map(([nombre, url]) => ({ id: slug(nombre), nombre, url, usuario: "", clientes: "", empresas: ["DOTICS"], docs_empresa: [...DOCS_EMPRESA_BASE], docs_trabajador: [...DOCS_TRAB_BASE], trabajadores: null, estados: {}, notas: "" }));

export const puedeCAE = (env, user) => gestionaFichajes(env, user);
const hoyISO = () => madrid().fecha;
const diasHasta = (f) => Math.round((Date.parse(f + "T12:00:00Z") - Date.parse(hoyISO() + "T12:00:00Z")) / 86400000);
const sumaMeses = (f, m) => { const d = new Date(f + "T12:00:00Z"); d.setUTCMonth(d.getUTCMonth() + m); return d.toISOString().slice(0, 10); };

// ---------- Datos ----------
async function leerConfig(env) {
  const c = (await env.DAN_KV.get("cae:config", "json")) || {};
  return {
    tipos: c.tipos || structuredClone(TIPOS_DEFECTO),
    plataformas: c.plataformas || structuredClone(PLATAFORMAS_DEFECTO),
    trabajadores: c.trabajadores || tecnicos(env).filter((n) => !["sandra", "cristina"].includes(norm(n))),
  };
}
const guardarConfig = (env, c) => env.DAN_KV.put("cae:config", JSON.stringify(c));
const leerDocs = async (env) => (await env.DAN_KV.get("cae:docs", "json")) || [];
const guardarDocs = (env, d) => env.DAN_KV.put("cae:docs", JSON.stringify(d));
const tipoDe = (cfg, ambito, id) => (cfg.tipos[ambito] || []).find((t) => t.id === id);
const docDe = (docs, ambito, titular, tipo) => docs.find((d) => d.ambito === ambito && norm(d.titular) === norm(titular) && d.tipo === tipo);
const claveEstado = (ambito, titular, tipo) => `${ambito}|${norm(titular)}|${tipo}`;

// Semáforo de un documento maestro
function semaforo(doc, enFecha) {
  if (!doc) return { color: "rojo", txt: "Falta" };
  if (!doc.caduca) return { color: "verde", txt: "Sin caducidad" };
  const d = enFecha ? Math.round((Date.parse(doc.caduca + "T12:00:00Z") - Date.parse(enFecha + "T12:00:00Z")) / 86400000) : diasHasta(doc.caduca);
  if (d < 0) return { color: "rojo", txt: `Caducado (${doc.caduca})`, dias: d };
  if (d <= 30) return { color: "amarillo", txt: d === 0 ? "Caduca hoy" : `Caduca en ${d} días`, dias: d };
  return { color: "verde", txt: `Válido hasta ${doc.caduca}`, dias: d };
}

// Lo que pide una plataforma: lista de { ambito, titular, tipo }
function requisitos(cfg, p) {
  const out = [];
  for (const e of p.empresas || []) for (const t of p.docs_empresa || []) out.push({ ambito: "empresa", titular: e, tipo: t });
  const trab = p.trabajadores?.length ? p.trabajadores : cfg.trabajadores;
  for (const w of trab) for (const t of p.docs_trabajador || []) out.push({ ambito: "trabajador", titular: w, tipo: t });
  return out;
}
// Estado de un requisito en una plataforma (rojo si el documento falta o está caducado, aunque se subiera)
function estadoEn(p, docs, r, enFecha) {
  const doc = docDe(docs, r.ambito, r.titular, r.tipo);
  const sem = semaforo(doc, enFecha);
  const e = p.estados?.[claveEstado(r.ambito, r.titular, r.tipo)] || {};
  if (e.estado === "no_aplica") return { estado: "no_aplica", color: "gris", txt: "No aplica" };
  if (!doc) return { estado: "falta", color: "rojo", txt: "Falta el documento" };
  if (sem.color === "rojo") return { estado: "caducado", color: "rojo", txt: sem.txt };
  const est = e.estado || "pendiente";
  if (est === "rechazado") return { estado: est, color: "rojo", txt: "Rechazado" + (e.nota ? `: ${e.nota}` : "") };
  if (est === "pendiente") return { estado: est, color: "amarillo", txt: "Pendiente de subir" };
  return { estado: est, color: sem.color === "amarillo" ? "amarillo" : "verde", txt: sem.color === "amarillo" ? `Subido · ${sem.txt.toLowerCase()}` : "Subido" };
}
const plataformasQuePiden = (cfg, ambito, titular, tipo) => cfg.plataformas.filter((p) => requisitos(cfg, p).some((r) => r.ambito === ambito && norm(r.titular) === norm(titular) && r.tipo === tipo));

// Todo lo que necesita el panel
export async function datosCAE(env) {
  const cfg = await leerConfig(env); const docs = await leerDocs(env);
  const titulares = [...EMPRESAS.map((e) => ({ ambito: "empresa", titular: e })), ...cfg.trabajadores.map((w) => ({ ambito: "trabajador", titular: w }))];
  const maestros = titulares.map(({ ambito, titular }) => ({ ambito, titular, docs: (cfg.tipos[ambito] || []).map((t) => {
    const d = docDe(docs, ambito, titular, t.id);
    const pl = plataformasQuePiden(cfg, ambito, titular, t.id);
    return { tipo: t.id, nombre: t.nombre, opcional: !!t.opcional, doc: d ? { ...d, avisado: undefined } : null, sem: semaforo(d), plataformas: pl.map((p) => p.nombre), requerido: pl.length > 0 };
  }) }));
  const plataformas = cfg.plataformas.map((p) => {
    const items = requisitos(cfg, p).map((r) => ({ ...r, nombre: tipoDe(cfg, r.ambito, r.tipo)?.nombre || r.tipo, ...estadoEn(p, docs, r) }));
    const cuenta = { verde: 0, amarillo: 0, rojo: 0 }; items.forEach((i) => cuenta[i.color] != null && cuenta[i.color]++);
    return { ...p, items, cuenta };
  });
  // Lo que requiere atención (documentos requeridos en rojo/amarillo)
  const atencion = [];
  for (const m of maestros) for (const d of m.docs) if (d.requerido && d.sem.color !== "verde")
    atencion.push({ ambito: m.ambito, titular: m.titular, tipo: d.tipo, nombre: d.nombre, ...d.sem, plataformas: plataformasQuePiden(cfg, m.ambito, m.titular, d.tipo).map((p) => ({ nombre: p.nombre, url: p.url })) });
  for (const p of plataformas) for (const i of p.items) if (i.estado === "rechazado") atencion.push({ ambito: i.ambito, titular: i.titular, tipo: i.tipo, nombre: i.nombre, color: "rojo", txt: `Rechazado en ${p.nombre}`, plataformas: [{ nombre: p.nombre, url: p.url }] });
  atencion.sort((a, b) => (a.color === b.color ? (a.dias ?? -999) - (b.dias ?? -999) : a.color === "rojo" ? -1 : 1));
  const semaf = { verde: 0, amarillo: 0, rojo: 0 }; maestros.forEach((m) => m.docs.filter((d) => d.requerido).forEach((d) => semaf[d.sem.color]++));
  return { tipos: cfg.tipos, trabajadores: cfg.trabajadores, todos: tecnicos(env), empresas: EMPRESAS, maestros, plataformas, atencion, semaforo: semaf, estados: ESTADOS, hoy: hoyISO() };
}

// ---------- Documentos ----------
export async function guardarDoc(env, user, b = {}) {
  if (!puedeCAE(env, user)) return { error: "Solo Sandra y la dirección." };
  const cfg = await leerConfig(env);
  const ambito = b.ambito === "empresa" ? "empresa" : "trabajador";
  const titular = ambito === "empresa" ? EMPRESAS.find((e) => norm(e) === norm(b.titular)) : (cfg.trabajadores.find((w) => norm(w) === norm(b.titular)) || tecnicos(env).find((w) => norm(w) === norm(b.titular)));
  if (!titular) return { error: "¿De qué empresa o trabajador es?" };
  const t = tipoDe(cfg, ambito, b.tipo); if (!t) return { error: "Tipo de documento desconocido." };
  if (b.caduca && !fISO.test(b.caduca)) return { error: "Fecha de caducidad no válida (AAAA-MM-DD)." };
  if (b.emitido && !fISO.test(b.emitido)) return { error: "Fecha de emisión no válida." };
  const docs = await leerDocs(env);
  const viejo = docDe(docs, ambito, titular, t.id);
  const caduca = b.caduca || (b.emitido && t.meses ? sumaMeses(b.emitido, t.meses) : null);
  const nuevoArchivo = b.archivo?.b64 ? b.archivo : null;
  if (nuevoArchivo && nuevoArchivo.b64.length > 9.5e6) return { error: "Archivo demasiado grande (máximo unos 7 MB)." };
  const renovado = !!(nuevoArchivo || (viejo && caduca && caduca !== viejo.caduca));
  const id = renovado || !viejo ? crypto.randomUUID().slice(0, 10) : viejo.id;
  const doc = { id, ambito, titular, tipo: t.id, caduca, emitido: b.emitido || viejo?.emitido || null, archivo: nuevoArchivo ? { nombre: String(nuevoArchivo.nombre || "documento").slice(0, 120), mime: nuevoArchivo.tipo || nuevoArchivo.mime || "application/pdf" } : (viejo?.archivo || null), subido: new Date().toISOString(), por: user, nota: String(b.nota ?? viejo?.nota ?? "").slice(0, 300), avisado: renovado ? {} : (viejo?.avisado || {}) };
  if (nuevoArchivo) await env.DAN_KV.put(`cae:file:${id}`, JSON.stringify({ nombre: doc.archivo.nombre, mime: doc.archivo.mime, b64: nuevoArchivo.b64 }));
  else if (viejo?.archivo && id !== viejo.id) { const f = await env.DAN_KV.get(`cae:file:${viejo.id}`); if (f) await env.DAN_KV.put(`cae:file:${id}`, f); }
  if (viejo && id !== viejo.id) await env.DAN_KV.delete(`cae:file:${viejo.id}`).catch(() => {});
  await guardarDocs(env, [...docs.filter((d) => d !== viejo), doc]);
  // Al renovar un documento hay que volver a subirlo en las plataformas que lo piden
  let resubir = [];
  if (renovado) {
    const k = claveEstado(ambito, titular, t.id);
    resubir = plataformasQuePiden(cfg, ambito, titular, t.id);
    for (const p of cfg.plataformas) if (resubir.includes(p) && p.estados?.[k]?.estado !== "no_aplica") { p.estados = p.estados || {}; p.estados[k] = { estado: "pendiente", cuando: doc.subido, por: user }; }
    await guardarConfig(env, cfg);
  }
  return { resultado: { doc, sem: semaforo(doc), resubir: resubir.map((p) => ({ nombre: p.nombre, url: p.url })) } };
}
export async function borrarDoc(env, user, { id } = {}) {
  if (!puedeCAE(env, user)) return { error: "Solo Sandra y la dirección." };
  const docs = await leerDocs(env);
  if (!docs.some((d) => d.id === id)) return { error: "No encontrado." };
  await guardarDocs(env, docs.filter((d) => d.id !== id)); await env.DAN_KV.delete(`cae:file:${id}`).catch(() => {});
  return { resultado: { ok: true } };
}
export async function archivoDoc(env, user, id) {
  if (!puedeCAE(env, user)) return null;
  return await env.DAN_KV.get(`cae:file:${String(id || "").replace(/[^\w-]/g, "")}`, "json");
}

// Lee la fecha de caducidad (y emisión, titular, tipo) de una foto o PDF
export async function leerDocumento(env, user, { archivo, ambito } = {}) {
  if (!puedeCAE(env, user)) return { error: "Solo Sandra y la dirección." };
  if (!archivo?.b64) return { error: "Falta el archivo." };
  if (!env.ANTHROPIC_API_KEY) return { error: "Falta la clave de Anthropic." };
  const cfg = await leerConfig(env);
  const mime = archivo.tipo || archivo.mime || "";
  const bloque = mime === "application/pdf" ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: archivo.b64 } }
    : { type: "image", source: { type: "base64", media_type: /^image\/(png|gif|webp)$/.test(mime) ? mime : "image/jpeg", data: archivo.b64 } };
  const tipos = (ambito ? [ambito] : ["empresa", "trabajador"]).flatMap((a) => cfg.tipos[a].map((t) => `${a}:${t.id} = ${t.nombre}`)).join("\n");
  const client = clienteIA(env, { usuario: "sistema", origen: "cae" });
  const r = await client.messages.create({
    model: env.MODEL_DOCS || "claude-haiku-5-5", max_tokens: 800, output_config: { effort: "low" },
    messages: [{ role: "user", content: [bloque, { type: "text", text:
      `Hoy es ${hoyISO()}. Es un documento de coordinación de actividades empresariales (CAE) de una empresa española (DOTICS o NANS) o de uno de sus trabajadores (${cfg.trabajadores.join(", ")}).\n` +
      `Tipos posibles:\n${tipos}\n\nResponde SOLO con un JSON: {"tipo":"ambito:id o null","titular":"DOTICS, NANS, nombre del trabajador o null","emitido":"AAAA-MM-DD o null","caduca":"AAAA-MM-DD o null","nota":"máx. 15 palabras"}. ` +
      `"caduca" solo si el documento trae fecha de caducidad, vencimiento o validez hasta (en una póliza, la fecha de fin del periodo de seguro). No inventes fechas.` }] }],
  });
  await client.guardar();
  if (r.stop_reason === "refusal") return { error: "No he podido leer el documento." };
  const txt = r.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  let j = {}; try { j = JSON.parse(txt.match(/\{[\s\S]*\}/)?.[0] || "{}"); } catch {}
  const [amb, tid] = String(j.tipo || "").split(":");
  const t = amb && tid ? tipoDe(cfg, amb, tid) : null;
  const out = { ambito: t ? amb : null, tipo: t ? tid : null, titular: j.titular || null, emitido: fISO.test(j.emitido || "") ? j.emitido : null, caduca: fISO.test(j.caduca || "") ? j.caduca : null, nota: String(j.nota || "").slice(0, 120) };
  if (!out.caduca && out.emitido && t?.meses) { out.caduca = sumaMeses(out.emitido, t.meses); out.calculada = true; }
  return { resultado: out };
}

// ---------- Plataformas, tipos y trabajadores ----------
export async function guardarPlataforma(env, user, b = {}) {
  if (!puedeCAE(env, user)) return { error: "Solo Sandra y la dirección." };
  const cfg = await leerConfig(env);
  const nombre = String(b.nombre || "").trim().slice(0, 60); if (!nombre) return { error: "Pon el nombre de la plataforma." };
  if (/contrase|password|clave/i.test(JSON.stringify(b.usuario || ""))) return { error: "No guardes contraseñas en DAN: solo el usuario." };
  let p = cfg.plataformas.find((x) => x.id === b.id);
  if (!p) { p = { id: slug(nombre) + (cfg.plataformas.some((x) => x.id === slug(nombre)) ? "_" + Date.now().toString(36) : ""), estados: {} }; cfg.plataformas.push(p); }
  const url = String(b.url || "").trim();
  Object.assign(p, {
    nombre, url: url && !/^https?:\/\//.test(url) ? "https://" + url : url, usuario: String(b.usuario || "").slice(0, 80), clientes: String(b.clientes || "").slice(0, 300), notas: String(b.notas || "").slice(0, 400),
    empresas: (b.empresas || p.empresas || ["DOTICS"]).filter((e) => EMPRESAS.includes(e)),
    docs_empresa: (b.docs_empresa || p.docs_empresa || []).filter((t) => tipoDe(cfg, "empresa", t)),
    docs_trabajador: (b.docs_trabajador || p.docs_trabajador || []).filter((t) => tipoDe(cfg, "trabajador", t)),
    trabajadores: Array.isArray(b.trabajadores) && b.trabajadores.length ? b.trabajadores : null,
  });
  await guardarConfig(env, cfg);
  return { resultado: p };
}
export async function borrarPlataforma(env, user, { id } = {}) {
  if (!puedeCAE(env, user)) return { error: "Solo Sandra y la dirección." };
  const cfg = await leerConfig(env); const n = cfg.plataformas.length;
  cfg.plataformas = cfg.plataformas.filter((p) => p.id !== id);
  if (cfg.plataformas.length === n) return { error: "No encontrada." };
  await guardarConfig(env, cfg); return { resultado: { ok: true } };
}
export async function marcarEstado(env, user, { plataforma, ambito, titular, tipo, estado, nota } = {}) {
  if (!puedeCAE(env, user)) return { error: "Solo Sandra y la dirección." };
  if (!ESTADOS.includes(estado)) return { error: "Estado no válido." };
  const cfg = await leerConfig(env); const p = cfg.plataformas.find((x) => x.id === plataforma || norm(x.nombre) === norm(plataforma));
  if (!p) return { error: "Plataforma no encontrada." };
  p.estados = p.estados || {};
  p.estados[claveEstado(ambito, titular, tipo)] = { estado, nota: String(nota || "").slice(0, 200), cuando: new Date().toISOString(), por: user };
  await guardarConfig(env, cfg); return { resultado: { ok: true } };
}
export async function ajustesCAE(env, user, { tipo_nuevo, ambito, meses, borrar_tipo, trabajadores } = {}) {
  if (!puedeCAE(env, user)) return { error: "Solo Sandra y la dirección." };
  const cfg = await leerConfig(env);
  if (tipo_nuevo) {
    const a = ambito === "empresa" ? "empresa" : "trabajador"; const id = slug(tipo_nuevo);
    if (!tipoDe(cfg, a, id)) cfg.tipos[a].push({ id, nombre: String(tipo_nuevo).slice(0, 80), ...(+meses > 0 ? { meses: +meses } : {}) });
  }
  if (borrar_tipo) for (const a of ["empresa", "trabajador"]) cfg.tipos[a] = cfg.tipos[a].filter((t) => !(a === ambito && t.id === borrar_tipo));
  if (Array.isArray(trabajadores)) cfg.trabajadores = trabajadores.map((t) => String(t).trim()).filter(Boolean);
  await guardarConfig(env, cfg); return { resultado: { tipos: cfg.tipos, trabajadores: cfg.trabajadores } };
}

// ---------- Preguntas ----------
const buscarPlataforma = (cfg, q) => cfg.plataformas.find((p) => norm(p.nombre) === norm(q)) || cfg.plataformas.find((p) => norm(p.nombre).includes(norm(q)) || norm(q).includes(norm(p.nombre)))
  || cfg.plataformas.find((p) => String(p.clientes || "").split(/[,;\n]+/).some((c) => c.trim() && (norm(c).includes(norm(q)) || norm(q).includes(norm(c.trim())))));
export async function puedeEntrar(env, { persona, plataforma, fecha } = {}) {
  const cfg = await leerConfig(env); const docs = await leerDocs(env);
  const w = cfg.trabajadores.find((x) => norm(x) === norm(persona)) || tecnicos(env).find((x) => norm(x) === norm(persona));
  if (!w) return { error: `No conozco a «${persona}».` };
  const p = buscarPlataforma(cfg, plataforma || "");
  if (!p) return { error: `No encuentro la plataforma o el cliente «${plataforma}». Plataformas: ${cfg.plataformas.map((x) => x.nombre).join(", ")}. Añade el cliente en la ficha de su plataforma.` };
  const f = fISO.test(fecha || "") ? fecha : hoyISO();
  const reqs = requisitos(cfg, p).filter((r) => r.ambito === "empresa" || norm(r.titular) === norm(w));
  if (!reqs.some((r) => r.ambito === "trabajador") && p.trabajadores?.length) return { resultado: { puede: false, persona: w, plataforma: p.nombre, fecha: f, faltan: [`${w} no está dado de alta en ${p.nombre}`] } };
  const faltan = reqs.map((r) => ({ r, e: estadoEn(p, docs, r, f) })).filter(({ e }) => e.color === "rojo" || e.estado === "pendiente")
    .map(({ r, e }) => `${tipoDe(cfg, r.ambito, r.tipo)?.nombre || r.tipo} (${r.titular}): ${e.txt}`);
  return { resultado: { puede: !faltan.length, persona: w, plataforma: p.nombre, url: p.url, fecha: f, faltan } };
}
export async function caducan(env, dias = 30) {
  const d = await datosCAE(env);
  return d.maestros.flatMap((m) => m.docs.filter((x) => x.doc?.caduca && x.sem.dias != null && x.sem.dias <= dias).map((x) => ({ titular: m.titular, documento: x.nombre, caduca: x.doc.caduca, estado: x.sem.txt, plataformas: x.plataformas })))
    .sort((a, b) => a.caduca.localeCompare(b.caduca));
}

export const TOOL_CAE = {
  name: "documentacion",
  description: "Plataformas documentales de coordinación de actividades (CAE: Dokify, Prevengos, CTAIMA, Nalanda, Obralia…) y documentos de empresa y de trabajadores. Solo Sandra y la dirección. " +
    "accion 'caducan' (dias: 30 por defecto; «¿qué caduca este mes?»), 'resumen' (semáforo y lo que requiere atención), 'puede_entrar' (persona, plataforma o cliente, fecha AAAA-MM-DD; «¿puede Sergio entrar mañana en Obramat?»), " +
    "'documentos' (titular: DOTICS, NANS o trabajador), 'plataforma' (nombre: estado de todo lo que pide). DAN no entra en las plataformas; para subir documentos se usa el botón 📁 del portal.",
  input_schema: { type: "object", properties: { accion: { type: "string", enum: ["caducan", "resumen", "puede_entrar", "documentos", "plataforma"] }, dias: { type: "number" }, persona: { type: "string" }, plataforma: { type: "string" }, fecha: { type: "string" }, titular: { type: "string" }, nombre: { type: "string" } }, required: ["accion"] },
};
export async function caeTool(env, input = {}, user) {
  if (!env.DAN_KV) return { error: "No disponible." };
  if (!puedeCAE(env, user)) return { error: "La documentación de plataformas solo la ven Sandra y la dirección." };
  const a = input.accion;
  if (a === "caducan") return { resultado: await caducan(env, input.dias || 30) };
  if (a === "puede_entrar") return await puedeEntrar(env, input);
  const d = await datosCAE(env);
  if (a === "resumen") return { resultado: { semaforo: d.semaforo, atencion: d.atencion.slice(0, 15).map((x) => ({ titular: x.titular, documento: x.nombre, estado: x.txt, plataformas: x.plataformas.map((p) => p.nombre) })) } };
  if (a === "documentos") { const m = d.maestros.find((x) => norm(x.titular) === norm(input.titular)); return m ? { resultado: m.docs.map((x) => ({ documento: x.nombre, estado: x.sem.txt, plataformas: x.plataformas })) } : { error: "¿De quién? DOTICS, NANS o un trabajador." }; }
  if (a === "plataforma") { const cfg = await leerConfig(env); const p0 = buscarPlataforma(cfg, input.nombre || input.plataforma || ""); const p = p0 && d.plataformas.find((x) => x.id === p0.id); return p ? { resultado: { nombre: p.nombre, url: p.url, cuenta: p.cuenta, problemas: p.items.filter((i) => i.color !== "verde").map((i) => `${i.nombre} (${i.titular}): ${i.txt}`).slice(0, 25) } } : { error: "No encuentro esa plataforma." }; }
  return { error: "Acción desconocida." };
}

// Avisos para la pantalla de inicio de Sandra
export async function avisosCAE(env) {
  if (!env.DAN_KV) return [];
  const d = await datosCAE(env); const rojos = d.atencion.filter((x) => x.color === "rojo").length, amar = d.atencion.filter((x) => x.color === "amarillo").length;
  return rojos || amar ? [{ tipo: "cae", texto: `📁 Documentación CAE: ${rojos ? `${rojos} en rojo` : ""}${rojos && amar ? " y " : ""}${amar ? `${amar} caducan pronto` : ""}` }] : [];
}

// ---------- Avisos y resumen ----------
const destinoCAE = (env) => env.CAE_EMAIL || env.RRHH_EMAIL || env.FICHAJE_EMAIL || "s.alvira@dotics.es";
const oficina = (env) => tecnicos(env).filter((n) => gestionaFichajes(env, n) && !/^alfonso$/i.test(n));
const listaHTML = (items) => `<ul>${items.map((x) => `<li><b>${esc(x.nombre)}</b> · ${esc(x.titular)} — ${esc(x.txt)}${x.plataformas?.length ? `<br><small>Resubir en: ${x.plataformas.map((p) => p.url ? `<a href="${esc(p.url)}">${esc(p.nombre)}</a>` : esc(p.nombre)).join(", ")}</small>` : ""}</li>`).join("")}</ul>`;

// Cada día: aviso a 30 y 7 días antes de caducar y el día que caduca (una sola vez cada uno)
export async function avisosCaducidad(env) {
  if (!env.DAN_KV) return { avisos: 0 };
  const cfg = await leerConfig(env); const docs = await leerDocs(env);
  const nuevos = []; let cambio = false;
  for (const d of docs) {
    if (!d.caduca) continue;
    const dias = diasHasta(d.caduca); const umbral = dias < 0 ? "0" : dias <= 7 ? "7" : dias <= 30 ? "30" : null;
    if (!umbral || d.avisado?.[umbral]) continue;
    const pl = plataformasQuePiden(cfg, d.ambito, d.titular, d.tipo);
    if (!pl.length) continue;
    d.avisado = { ...(d.avisado || {}), [umbral]: true, ...(umbral !== "30" ? { 30: true } : {}), ...(umbral === "0" ? { 7: true } : {}) }; cambio = true;
    nuevos.push({ nombre: tipoDe(cfg, d.ambito, d.tipo)?.nombre || d.tipo, titular: d.titular, txt: semaforo(d).txt, dias, plataformas: pl.map((p) => ({ nombre: p.nombre, url: p.url })) });
  }
  if (cambio) await guardarDocs(env, docs);
  if (!nuevos.length) return { avisos: 0 };
  const titulo = nuevos.some((x) => x.dias < 0) ? "📁 Documentos CADUCADOS en plataformas" : "📁 Documentos que caducan pronto";
  await enviarPush(env, oficina(env), { title: titulo, body: nuevos.map((x) => `${x.nombre} (${x.titular}): ${x.txt}`).join(" · ").slice(0, 170), url: "/?cae=1", tag: "cae-caduca" }).catch(() => {});
  await enviarEmail(env, { microsoft: true, to: destinoCAE(env), subject: `${titulo} (${nuevos.length})`,
    html: `<p>Hola, Sandra:</p><p>Estos documentos necesitan renovarse y volver a subirse a las plataformas:</p>${listaHTML(nuevos)}<p>Cuando tengas el documento nuevo, súbelo en DAN (👤 → 📁 Plataformas documentales) y DAN te marcará en qué plataformas hay que resubirlo.</p><p>— DAN</p>` }).catch(() => {});
  return { avisos: nuevos.length };
}
// Lunes: resumen semanal
export async function resumenCAE(env) {
  if (!env.DAN_KV) return { ok: false };
  const d = await datosCAE(env);
  const pend = d.plataformas.map((p) => ({ p, n: p.items.filter((i) => i.estado === "pendiente").length })).filter((x) => x.n);
  await enviarEmail(env, { microsoft: true, to: destinoCAE(env), subject: `📁 Documentación CAE: ${d.semaforo.rojo} 🔴 · ${d.semaforo.amarillo} 🟡 · ${d.semaforo.verde} 🟢`,
    html: `<p>Resumen semanal de la documentación para plataformas.</p>${d.atencion.length ? `<h3>Requiere atención</h3>${listaHTML(d.atencion.slice(0, 40))}` : "<p>✅ Todo en verde.</p>"}` +
      `${pend.length ? `<h3>Pendiente de subir</h3><ul>${pend.map(({ p, n }) => `<li>${p.url ? `<a href="${esc(p.url)}">${esc(p.nombre)}</a>` : esc(p.nombre)}: ${n} documentos</li>`).join("")}</ul>` : ""}<p>— DAN</p>` }).catch(() => {});
  return { ok: true };
}
