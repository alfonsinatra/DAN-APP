// Vacaciones, permisos y ausencias (RR. HH.)
// - Cada persona ve su saldo por año (vacaciones por defecto 22 días laborables + arrastre del año anterior) y sus peticiones.
// - Pide por la app o por voz. A Sandra (RRHH_EMAIL o FICHAJE_EMAIL, por defecto s.alvira@dotics.es) le llega un correo
//   (correo Microsoft de DAN, Resend de respaldo) y un aviso push; en DAN la aprueba o deniega con un comentario.
// - Al aprobar: se descuenta del saldo y cada día laborable queda como ausencia en el fichaje (no se espera fichaje).
// - Justificantes y partes de baja: foto o PDF -> adjunto en el correo a Sandra (ella lo guarda) + copia en KV para verlo en DAN.
// - Sandra (y el administrador) configuran días por persona y año y los tipos de permiso; ven el calendario con solapes.
// KV: rrhh:config = { tipos: [...], personas: { "2026": { Vasyl: { vacaciones, arrastre, extra: {tipoId: n} } } } }
//     rrhh:sol:<año> = [ solicitudes ]   rrhh:doc:<id> = { nombre, tipo, b64 }

import { enviarPush } from "./push.js";
import { enviarEmail } from "./correo.js";
import { tecnicos, gestionaFichajes, nombreReal, madrid, esLaborable, ausencia as ausenciaFichaje } from "./fichajes.js";

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const fechaES = (f) => f.split("-").reverse().join("/");

export const TIPOS_DEFECTO = [
  { id: "vacaciones", nombre: "Vacaciones", unidad: "dias", cupo: "persona", clase: "vacaciones" },
  { id: "asuntos_propios", nombre: "Asuntos propios", unidad: "dias", cupo: 0, clase: "permiso" },
  { id: "medico", nombre: "Médico", unidad: "horas", cupo: null, clase: "permiso", justificante: true },
  { id: "permiso_retribuido", nombre: "Permiso retribuido (boda, fallecimiento, mudanza…)", unidad: "dias", cupo: null, clase: "permiso", justificante: true },
  { id: "baja", nombre: "Baja médica", unidad: "dias", cupo: null, clase: "baja", justificante: true },
  { id: "horas", nombre: "Horas sueltas", unidad: "horas", cupo: null, clase: "permiso" },
  { id: "otro", nombre: "Otro", unidad: "dias", cupo: null, clase: "otro" },
];
const vacDefecto = (env) => parseFloat(env.VACACIONES_DIAS) || 22;
const correoRRHH = (env) => env.RRHH_EMAIL || env.FICHAJE_EMAIL || "s.alvira@dotics.es";
// El dueño (Alfonso) no es empleado: no tiene vacaciones ni portal; solo supervisa
const exentos = (env) => String(env.RRHH_EXENTOS ?? "Alfonso").split(/[,;]+/).map(norm).filter(Boolean);
export const esEmpleado = (env, n) => !exentos(env).includes(norm(n));
const empleados = (env) => tecnicos(env).filter((n) => esEmpleado(env, n));
const oficina = (env) => tecnicos(env).filter((n) => gestionaFichajes(env, n));

// KV puede devolver durante ~1 minuto el valor anterior a una escritura: lo recién guardado se
// recuerda en memoria y manda sobre la lectura de KV mientras tanto.
let cfgReciente = null;
export const olvidarCfgReciente = () => { cfgReciente = null; };
async function config(env) {
  const leido = (await env.DAN_KV.get("rrhh:config", "json")) || {};
  const c = cfgReciente && Date.now() - cfgReciente.ts < 120000 ? JSON.parse(cfgReciente.json) : leido;
  return { tipos: Array.isArray(c.tipos) && c.tipos.length ? c.tipos : TIPOS_DEFECTO, personas: c.personas || {} };
}
const tipoDe = (cfg, id) => cfg.tipos.find((t) => t.id === id);
async function solicitudes(env, anio) { return (await env.DAN_KV.get(`rrhh:sol:${anio}`, "json")) || []; }
async function guardarSol(env, anio, lista) { await env.DAN_KV.put(`rrhh:sol:${anio}`, JSON.stringify(lista)); }

export function diasLaborables(env, desde, hasta) {
  const out = [];
  for (let t = Date.parse(desde + "T12:00:00Z"); t <= Date.parse(hasta + "T12:00:00Z") && out.length < 400; t += 86400000) {
    const f = new Date(t).toISOString().slice(0, 10);
    if (esLaborable(env, f)) out.push(f);
  }
  return out;
}

// ---------- Saldo ----------
export async function saldo(env, user, anio) {
  anio = String(anio || madrid().fecha.slice(0, 4));
  const n = nombreReal(env, user); if (!n) return { error: "Persona desconocida." };
  if (!esEmpleado(env, n)) return { error: `${n} no es empleado: no tiene saldo de vacaciones.` };
  const cfg = await config(env);
  const p = cfg.personas[anio]?.[n] || {};
  const sols = (await solicitudes(env, anio)).filter((s) => norm(s.user) === norm(n));
  const hoy = madrid().fecha;
  const tipos = cfg.tipos.map((t) => {
    const mias = sols.filter((s) => s.tipo === t.id);
    const suma = (l) => +l.reduce((a, s) => a + (t.unidad === "horas" ? s.horas || 0 : s.dias || 0), 0).toFixed(2);
    const aprob = mias.filter((s) => s.estado === "aprobada");
    const vac = t.cupo === "persona";
    const cupo = vac ? (p.vacaciones ?? vacDefecto(env)) + (p.arrastre || 0) : t.cupo == null ? null : (p.extra?.[t.id] ?? t.cupo);
    const previos = vac ? p.previos || 0 : 0; // ajuste manual de RR. HH. sobre los disfrutados (puede ser negativo)
    const aprobados = Math.max(0, +(suma(aprob) + previos).toFixed(2));
    return {
      id: t.id, nombre: t.nombre, unidad: t.unidad, cupo, arrastre: vac ? p.arrastre || 0 : undefined, previos: vac ? previos : undefined,
      aprobados, disfrutados: +(suma(aprob.filter((s) => (s.hasta || s.fecha) < hoy)) + previos).toFixed(2), pendientes: suma(mias.filter((s) => s.estado === "pendiente")),
      disponibles: cupo == null ? null : +(cupo - aprobados).toFixed(2),
    };
  });
  return { user: n, anio, tipos };
}

// ---------- Pedir ----------
export async function pedir(env, user, b = {}) {
  if (!env.DAN_KV) return { error: "No disponible (falta KV)." };
  const n = nombreReal(env, b.para && gestionaFichajes(env, user) ? b.para : user);
  if (!n) return { error: "Persona desconocida." };
  if (!esEmpleado(env, n)) return { error: `${n} no es empleado: no pide vacaciones ni permisos.` };
  const cfg = await config(env);
  const t = tipoDe(cfg, b.tipo);
  if (!t) return { error: "Tipo de petición desconocido. Tipos: " + cfg.tipos.map((x) => x.id).join(", ") };
  let { desde, hasta } = b, dias = 0, horas = 0, fecha;
  if (t.unidad === "horas") {
    fecha = FECHA.test(b.fecha || "") ? b.fecha : FECHA.test(desde || "") ? desde : null;
    horas = Math.round((parseFloat(String(b.horas).replace(",", ".")) || 0) * 4) / 4;
    if (!fecha || horas <= 0 || horas > 12) return { error: "Indica el día y cuántas horas (por ejemplo 2 o 1,5)." };
    desde = hasta = fecha;
  } else {
    if (!FECHA.test(desde || "")) return { error: "Indica la fecha de inicio." };
    if (!FECHA.test(hasta || "")) hasta = desde;
    if (hasta < desde) return { error: "La fecha final es anterior a la inicial." };
    dias = diasLaborables(env, desde, hasta).length;
    if (!dias && t.id !== "baja") return { error: "En esas fechas no hay ningún día laborable." };
  }
  const anio = desde.slice(0, 4);
  const sal = await saldo(env, n, anio);
  const st = sal.tipos.find((x) => x.id === t.id);
  if (st?.disponibles != null && (t.unidad === "horas" ? horas : dias) > st.disponibles - st.pendientes)
    return { error: `No te quedan suficientes: disponibles ${st.disponibles}${st.pendientes ? ` (y ${st.pendientes} ya pedidos pendientes)` : ""} ${t.unidad === "horas" ? "horas" : "días"} de ${t.nombre.toLowerCase()} en ${anio}.` };
  const lista = await solicitudes(env, anio);
  const s = { id: crypto.randomUUID().slice(0, 8), user: n, tipo: t.id, tipo_nombre: t.nombre, desde, hasta, fecha, dias, horas, nota: String(b.nota || "").trim().slice(0, 500),
    estado: t.id === "baja" ? "comunicada" : "pendiente", creada: new Date().toISOString(), por: nombreReal(env, user) || user, justificantes: [] };
  // Las bajas no se aprueban: se comunican (y van al fichaje directamente)
  lista.push(s);
  await guardarSol(env, anio, lista);
  if (t.id === "baja") await aplicarAFichaje(env, s, "Baja comunicada").catch(() => {});
  const adjuntos = [];
  if (b.justificante) {
    const j = await anadirJustificante(env, user, { id: s.id, anio, ...b.justificante }, { sinCorreo: true }).catch((e) => ({ error: e?.message }));
    if (j.resultado) adjuntos.push({ filename: j.resultado.nombre, content: b.justificante.b64 });
  }
  const fin = (await solicitudes(env, anio)).find((x) => x.id === s.id) || s;
  await avisarOficina(env, fin, adjuntos).catch((e) => console.error("Aviso RRHH", e?.message));
  return { resultado: { ok: true, id: s.id, estado: s.estado, texto: t.id === "baja" ? `Baja comunicada a Sandra (${fechaES(desde)}${hasta !== desde ? " – " + fechaES(hasta) : ""}).` : `Petición enviada a Sandra: ${t.nombre.toLowerCase()} ${t.unidad === "horas" ? `${horas} h el ${fechaES(fecha)}` : `${fechaES(desde)}${hasta !== desde ? " – " + fechaES(hasta) : ""} (${dias} día${dias === 1 ? "" : "s"} laborable${dias === 1 ? "" : "s"})`}.` } };
}

function textoSol(s) {
  return s.horas ? `${s.tipo_nombre}: ${s.horas} h el ${fechaES(s.fecha)}` : `${s.tipo_nombre}: ${fechaES(s.desde)}${s.hasta !== s.desde ? " – " + fechaES(s.hasta) : ""} (${s.dias} día${s.dias === 1 ? "" : "s"} laborable${s.dias === 1 ? "" : "s"})`;
}

async function avisarOficina(env, s, adjuntos = []) {
  const sal = await saldo(env, s.user, s.desde.slice(0, 4));
  const st = sal.tipos?.find((x) => x.id === s.tipo);
  const titulo = s.estado === "comunicada" ? `🤒 Baja de ${s.user}` : `🏖️ Petición de ${s.user}`;
  await enviarPush(env, oficina(env).filter((n) => norm(n) !== norm(s.user)), { title: titulo, body: textoSol(s), url: "/?rrhh=pendientes", tag: "rrhh-" + s.id }).catch(() => {});
  const docs = s.justificantes.map((j) => j.drive ? `<li><a href="${esc(j.drive)}">${esc(j.nombre)}</a></li>` : `<li>${esc(j.nombre)} (adjunto)</li>`).join("");
  await enviarEmail(env, {
    microsoft: true, to: correoRRHH(env), subject: `${titulo}: ${textoSol(s)}`,
    html: `<p><b>${esc(s.user)}</b> ${s.estado === "comunicada" ? "comunica una baja" : "pide"}:</p><p style="font-size:16px"><b>${esc(textoSol(s))}</b></p>
${s.nota ? `<p>Nota: ${esc(s.nota)}</p>` : ""}${st && st.cupo != null ? `<p>Saldo de ${esc(s.tipo_nombre.toLowerCase())} en ${sal.anio}: ${st.cupo} · aprobados ${st.aprobados} · disponibles ${st.disponibles}</p>` : ""}
${docs ? `<p>Justificantes:</p><ul>${docs}</ul>` : ""}
${s.estado === "pendiente" ? `<p>Para aceptarla o denegarla entra en DAN → 🏖️ → Pendientes.</p>` : ""}<p>— DAN</p>`,
    attachments: adjuntos,
  });
}

// ---------- Justificantes ----------
export async function anadirJustificante(env, user, { id, anio, nombre, tipo, b64 } = {}, { sinCorreo = false } = {}) {
  anio = String(anio || "");
  const lista = await solicitudes(env, anio);
  const s = lista.find((x) => x.id === id);
  if (!s) return { error: "No encuentro esa petición." };
  if (norm(s.user) !== norm(user) && !gestionaFichajes(env, user)) return { error: "Solo puedes adjuntar a tus propias peticiones." };
  if (!/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(tipo || "")) return { error: "Solo foto o PDF." };
  if (!b64 || b64.length > 9_000_000) return { error: "El archivo es demasiado grande (máximo unos 6 MB)." };
  const ext = tipo === "application/pdf" ? "pdf" : tipo.split("/")[1].replace("jpeg", "jpg");
  const nom = `${s.desde}-${s.tipo}-${s.user}-${(nombre || "justificante").replace(/\.[a-z0-9]+$/i, "").replace(/[^\w\-áéíóúñÁÉÍÓÚÑ ]/g, "").slice(0, 40)}.${ext}`;
  // Sin Drive (decisión de Alfonso): va adjunto a Sandra por correo y queda una copia en DAN para verlo desde la app
  const j = { nombre: nom, subido: new Date().toISOString(), por: nombreReal(env, user) || user, doc: crypto.randomUUID().slice(0, 12) };
  await env.DAN_KV.put(`rrhh:doc:${j.doc}`, JSON.stringify({ nombre: nom, tipo, b64 }));
  s.justificantes.push(j);
  await guardarSol(env, anio, lista);
  if (!sinCorreo) await enviarEmail(env, { microsoft: true, to: correoRRHH(env), subject: `📎 Justificante de ${s.user}: ${textoSol(s)}`, html: `<p><b>${esc(s.user)}</b> ha enviado un justificante para <b>${esc(textoSol(s))}</b>. Va adjunto.</p><p>— DAN</p>`, attachments: [{ filename: nom, content: b64 }] }).catch(() => {});
  return { resultado: { ok: true, nombre: nom, texto: "Justificante enviado a Sandra." } };
}
export async function leerDoc(env, user, doc) {
  if (!gestionaFichajes(env, user)) return null;
  return await env.DAN_KV.get(`rrhh:doc:${doc}`, "json");
}

// ---------- Resolver (Sandra / administrador) ----------
async function aplicarAFichaje(env, s, motivo) {
  const t = tipoDe(await config(env), s.tipo);
  if (!t || t.unidad === "horas") return;
  const quien = oficina(env)[0] || "DAN";
  for (const f of diasLaborables(env, s.desde, s.hasta)) await ausenciaFichaje(env, quien, { user: s.user, fecha: f, clase: t.clase || "otro", motivo: `${s.tipo_nombre} (${motivo})` });
}
export async function resolver(env, user, { id, anio, aprobar, comentario } = {}) {
  if (!gestionaFichajes(env, user)) return { error: "Solo Sandra (RR. HH.) o el administrador pueden aprobar o denegar." };
  anio = String(anio || "");
  const lista = await solicitudes(env, anio);
  const s = lista.find((x) => x.id === id);
  if (!s) return { error: "No encuentro esa petición." };
  if (s.estado !== "pendiente") return { error: `Esa petición ya está ${s.estado}.` };
  if (aprobar) {
    const st = (await saldo(env, s.user, anio)).tipos.find((x) => x.id === s.tipo);
    if (st?.disponibles != null && (s.horas || s.dias) > st.disponibles) return { error: `No le quedan suficientes (${st.disponibles} disponibles).` };
  }
  s.estado = aprobar ? "aprobada" : "denegada";
  s.resuelta = new Date().toISOString(); s.resuelta_por = nombreReal(env, user) || user; s.comentario = String(comentario || "").trim().slice(0, 500);
  await guardarSol(env, anio, lista);
  if (aprobar) await aplicarAFichaje(env, s, `aprobado por ${s.resuelta_por}`).catch((e) => console.error("RRHH fichaje", e?.message));
  await enviarPush(env, [s.user], { title: aprobar ? "✅ Petición aceptada" : "❌ Petición denegada", body: textoSol(s) + (s.comentario ? ` · ${s.comentario}` : ""), url: "/?rrhh=mio", tag: "rrhh-" + s.id }).catch(() => {});
  return { resultado: { ok: true, estado: s.estado, texto: `${aprobar ? "Aceptada" : "Denegada"}: ${s.user} · ${textoSol(s)}.` } };
}
export async function cancelar(env, user, { id, anio } = {}) {
  const lista = await solicitudes(env, String(anio || ""));
  const s = lista.find((x) => x.id === id);
  if (!s || norm(s.user) !== norm(user)) return { error: "No encuentro esa petición." };
  if (s.estado !== "pendiente") return { error: "Solo se pueden cancelar las pendientes. Para las aceptadas, habla con Sandra." };
  s.estado = "cancelada"; s.resuelta = new Date().toISOString();
  await guardarSol(env, String(anio), lista);
  return { resultado: { ok: true, texto: "Petición cancelada." } };
}

// ---------- Listados ----------
const anios = () => { const a = +madrid().fecha.slice(0, 4); return [a - 1, a, a + 1].map(String); };
export async function mias(env, user) {
  const out = [];
  for (const a of anios()) out.push(...(await solicitudes(env, a)).filter((s) => norm(s.user) === norm(user)).map((s) => ({ ...s, anio: a })));
  const anio = madrid().fecha.slice(0, 4);
  return { saldo: await saldo(env, user, anio), saldo_siguiente: madrid().fecha.slice(5, 7) >= "10" ? await saldo(env, user, +anio + 1) : null, solicitudes: out.sort((a, b) => b.creada.localeCompare(a.creada)).slice(0, 60), tipos: (await config(env)).tipos };
}
export async function pendientes(env) {
  const out = [];
  for (const a of anios()) out.push(...(await solicitudes(env, a)).filter((s) => s.estado === "pendiente").map((s) => ({ ...s, anio: a })));
  for (const s of out) { const st = (await saldo(env, s.user, s.anio)).tipos?.find((x) => x.id === s.tipo); s.saldo = st || null; s.solapes = await solapes(env, s); }
  return out.sort((a, b) => a.desde.localeCompare(b.desde));
}
async function solapes(env, s) {
  const out = new Set();
  for (const a of anios()) for (const o of await solicitudes(env, a)) {
    if (o.id === s.id || norm(o.user) === norm(s.user) || !["aprobada", "pendiente", "comunicada"].includes(o.estado)) continue;
    if (o.desde <= s.hasta && o.hasta >= s.desde) out.add(`${o.user} (${o.tipo_nombre.toLowerCase()}${o.estado === "pendiente" ? ", pendiente" : ""})`);
  }
  return [...out];
}
// Calendario del equipo: quién falta cada día laborable de un mes (aceptadas, pendientes y bajas)
export async function equipo(env, mes) {
  mes = /^\d{4}-\d{2}$/.test(mes || "") ? mes : madrid().mes;
  const sols = (await solicitudes(env, mes.slice(0, 4))).filter((s) => ["aprobada", "pendiente", "comunicada"].includes(s.estado));
  const [y, m] = mes.split("-").map(Number);
  const ult = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dias = [];
  for (let d = 1; d <= ult; d++) {
    const f = `${mes}-${String(d).padStart(2, "0")}`;
    const quien = sols.filter((s) => s.desde <= f && s.hasta >= f).map((s) => ({ user: s.user, tipo: s.tipo_nombre, estado: s.estado, horas: s.horas || 0 }));
    if (quien.length) dias.push({ fecha: f, laborable: esLaborable(env, f), quien, solape: new Set(quien.map((q) => q.user)).size > 1 });
  }
  const saldos = [];
  for (const n of empleados(env)) { const s = await saldo(env, n, mes.slice(0, 4)); const v = s.tipos.find((t) => t.id === "vacaciones"); saldos.push({ user: n, cupo: v.cupo, arrastre: v.arrastre, previos: v.previos, aprobados: v.aprobados, pendientes: v.pendientes, disponibles: v.disponibles }); }
  return { mes, dias, saldos };
}
export async function avisosRRHH(env) {
  const p = await pendientes(env).catch(() => []);
  return p.length ? [{ tipo: "rrhh", texto: `🏖️ ${p.length} petición(es) de vacaciones/permisos por responder` }] : [];
}

// ---------- Ajustes (Sandra / administrador) ----------
// Días de vacaciones aceptados en DAN (sin el ajuste manual)
async function aprobadosVacDAN(env, n, anio) {
  const sols = (await solicitudes(env, anio)).filter((s) => norm(s.user) === norm(n) && s.tipo === "vacaciones" && s.estado === "aprobada");
  return +sols.reduce((a, s) => a + (s.dias || 0), 0).toFixed(2);
}
export async function ajustes(env, user, b = {}) {
  if (!gestionaFichajes(env, user)) return { error: "Solo Sandra (RR. HH.) o el administrador." };
  const cfg = await config(env);
  const anio = String(b.anio || madrid().fecha.slice(0, 4));
  if (b.guardar) {
    if (Array.isArray(b.tipos)) {
      const tipos = b.tipos.filter((t) => t && t.nombre).slice(0, 20).map((t) => ({
        id: String(t.id || norm(t.nombre).replace(/[^a-z0-9]+/g, "_")).slice(0, 30), nombre: String(t.nombre).slice(0, 60), unidad: t.unidad === "horas" ? "horas" : "dias",
        cupo: t.id === "vacaciones" ? "persona" : t.cupo === "" || t.cupo == null ? null : Math.max(0, parseFloat(t.cupo) || 0),
        clase: ["vacaciones", "baja", "permiso", "otro"].includes(t.clase) ? t.clase : "permiso", justificante: !!t.justificante,
      }));
      if (!tipos.some((t) => t.id === "vacaciones")) tipos.unshift(TIPOS_DEFECTO[0]);
      cfg.tipos = tipos;
    }
    const cambios = [];
    if (b.personas && typeof b.personas === "object") {
      cfg.personas[anio] = cfg.personas[anio] || {};
      const num = (x, min, max) => { const v = parseFloat(String(x ?? "").replace(",", ".")); return Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v * 2) / 2)) : 0; };
      for (const [n0, v] of Object.entries(b.personas)) {
        const n = nombreReal(env, n0); if (!n) continue;
        const antes = cfg.personas[anio][n] || {};
        // «Disfrutados» = total del año (aceptados en DAN + ajuste manual). Se guarda solo el ajuste (previos).
        const enDan = await aprobadosVacDAN(env, n, anio);
        const previosAntes = antes.previos || 0;
        const viejo = { vacaciones: antes.vacaciones ?? vacDefecto(env), arrastre: antes.arrastre || 0, disfrutados: +(enDan + previosAntes).toFixed(2) };
        const disfr = v.disfrutados == null || v.disfrutados === "" ? viejo.disfrutados : num(v.disfrutados, 0, 400);
        const nuevo = { ...antes, vacaciones: num(v.vacaciones, 0, 60), arrastre: num(v.arrastre, -60, 60), previos: +(disfr - enDan).toFixed(2) };
        const despues = { vacaciones: nuevo.vacaciones, arrastre: nuevo.arrastre, disfrutados: disfr };
        for (const k of ["vacaciones", "arrastre", "disfrutados"]) if (despues[k] !== viejo[k]) cambios.push({ persona: n, campo: k, antes: viejo[k], despues: despues[k] });
        cfg.personas[anio][n] = nuevo;
      }
    }
    const motivo = String(b.motivo || "").trim().slice(0, 200);
    if (cambios.length && !motivo) return { error: "Pon el motivo del cambio de días (queda registrado)." };
    await env.DAN_KV.put("rrhh:config", JSON.stringify(cfg));
    cfgReciente = { ts: Date.now(), json: JSON.stringify(cfg) };
    if (cambios.length) {
      const log = (await env.DAN_KV.get("rrhh:ajustes:log", "json")) || [];
      const cuando = new Date().toISOString();
      for (const c of cambios) log.push({ cuando, por: nombreReal(env, user) || user, anio, ...c, motivo });
      await env.DAN_KV.put("rrhh:ajustes:log", JSON.stringify(log.slice(-300)));
    }
  }
  const personas = [];
  for (const n of empleados(env)) {
    const p = cfg.personas[anio]?.[n] || {};
    const v = (await saldo(env, n, anio)).tipos?.find((t) => t.id === "vacaciones") || {};
    personas.push({ user: n, vacaciones: p.vacaciones ?? vacDefecto(env), arrastre: p.arrastre || 0, disfrutados: v.aprobados || 0, ajuste: p.previos || 0, aprobados_dan: +((v.aprobados || 0) - (p.previos || 0)).toFixed(2), pendientes: v.pendientes || 0, quedan: v.disponibles });
  }
  const historial = ((await env.DAN_KV.get("rrhh:ajustes:log", "json")) || []).filter((x) => x.anio === anio).slice(-40).reverse();
  return { resultado: { anio, tipos: cfg.tipos, personas, historial, por_defecto: vacDefecto(env) } };
}

// ---------- Herramienta de voz ----------
export const TOOL_RRHH = {
  name: "vacaciones",
  description: "Vacaciones, permisos y ausencias. accion 'saldo' (días que le quedan), 'pedir' (tipo: vacaciones, asuntos_propios, medico, permiso_retribuido, baja, horas, otro; desde/hasta AAAA-MM-DD; para horas: fecha y horas), " +
    "'mis_peticiones', 'cancelar' (id, anio). Solo Sandra/administrador: 'pendientes', 'resolver' (id, anio, aprobar true/false, comentario), 'equipo' (mes AAAA-MM). " +
    "Convierte fechas dichas («el 23 y 24 de diciembre», «la semana que viene») a AAAA-MM-DD con la fecha de hoy. Confirma con la persona antes de pedir si hay duda en las fechas.",
  input_schema: {
    type: "object",
    properties: {
      accion: { type: "string", enum: ["saldo", "pedir", "mis_peticiones", "cancelar", "pendientes", "resolver", "equipo"] },
      tipo: { type: "string" }, desde: { type: "string" }, hasta: { type: "string" }, fecha: { type: "string" }, horas: { type: "number" },
      nota: { type: "string" }, id: { type: "string" }, anio: { type: "string" }, aprobar: { type: "boolean" }, comentario: { type: "string" }, mes: { type: "string" },
    },
    required: ["accion"],
  },
};
export async function rrhhTool(env, input = {}, user) {
  if (!env.DAN_KV) return { error: "No disponible." };
  const a = input.accion;
  if (a === "saldo") return { resultado: await saldo(env, user, input.anio) };
  if (a === "pedir") return await pedir(env, user, input);
  if (a === "mis_peticiones") { const m = await mias(env, user); return { resultado: m.solicitudes.slice(0, 15).map((s) => ({ id: s.id, anio: s.anio, que: textoSol(s), estado: s.estado, comentario: s.comentario || "" })) }; }
  if (a === "cancelar") return await cancelar(env, user, input);
  if (!gestionaFichajes(env, user)) return { error: "Eso solo lo ve Sandra (RR. HH.)." };
  if (a === "pendientes") return { resultado: (await pendientes(env)).map((s) => ({ id: s.id, anio: s.anio, user: s.user, que: textoSol(s), nota: s.nota, disponibles: s.saldo?.disponibles, solapes: s.solapes })) };
  if (a === "resolver") return await resolver(env, user, input);
  if (a === "equipo") return { resultado: await equipo(env, input.mes) };
  return { error: "Acción desconocida." };
}
