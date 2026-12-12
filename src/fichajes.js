// Registro de jornada (art. 34.9 del Estatuto de los Trabajadores).
// - Fichan todos los de TECNICOS menos FICHAJE_EXENTOS (por defecto Sandra y Alfonso).
// - Cada fichaje guarda la hora real y la ubicación SOLO de ese momento (nunca seguimiento continuo).
// - Nada se borra: las correcciones se añaden como un registro nuevo que apunta al original (con quién, cuándo y motivo).
// - Cada registro lleva una huella encadenada (SHA-256 del anterior + el registro): si alguien tocara el KV a mano, se nota.
// - Oficina (FICHAJE_OFICINA, por defecto Sandra) y el administrador ven a todos, fichan por otros (con motivo) y corrigen.
// - Recordatorio push a la hora de entrada y de salida (por defecto 08:00 y 16:00, L-V) a quien no haya fichado.
// - Si a la salida + 15 min alguien sigue sin fichar salida, se cierra a la hora de salida de su horario,
//   con una marca discreta "automático" (sin avisos ni listas). Se puede corregir si alguien lo pide. Nunca horas inventadas.
// - Se guarda sin caducidad (hay que conservarlo 4 años).
// KV: fich:AAAA-MM:<usuario> = { user, eventos: [...] }   fich:aviso:<fecha>:<tipo> = enviado

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { enviarPush } from "./push.js";
import { esAdmin } from "./recordatorios.js";
import { EMPRESAS } from "./empresas.js";
import { guardarEnDrive } from "./drive.js";
import { enviarEmail } from "./correo.js";

const TZ = "Europe/Madrid";
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const lista = (v, def) => String(v ?? def).split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);
const CLASES_AUSENCIA = ["vacaciones", "baja", "permiso", "festivo", "otro"];

// ---------- Personas y permisos ----------
export function tecnicos(env) {
  return String(env.TECNICOS || "").replace(/^["']|["']$/g, "").split(/[,;\n]+/)
    .map((p) => p.trim().match(/^(.+?)\s*[:=\s-]\s*([^\s:=-]+)$/)?.[1]?.trim()).filter(Boolean);
}
export function quienesFichan(env) {
  const exentos = lista(env.FICHAJE_EXENTOS, "Sandra, Alfonso").map(norm);
  return tecnicos(env).filter((n) => !exentos.includes(norm(n)));
}
export const ficha = (env, user) => quienesFichan(env).some((n) => norm(n) === norm(user));
export const esOficina = (env, user) => lista(env.FICHAJE_OFICINA, "Sandra").map(norm).includes(norm(user));
export const gestionaFichajes = (env, user) => esOficina(env, user) || esAdmin(env, user);
export function nombreReal(env, n) { return tecnicos(env).find((t) => norm(t) === norm(n)) || null; }

// ---------- Horario ----------
function hm(s, def) { const m = String(s || def).match(/(\d{1,2}):(\d{2})/); return m ? +m[1] * 60 + +m[2] : hm(def, "08:00"); }
export function horario(env) {
  const DIAS = { L: 1, M: 2, X: 3, J: 4, V: 5, S: 6, D: 7 };
  const d = String(env.FICHAJE_DIAS || "L-V").toUpperCase().match(/^([LMXJVSD])(?:\s*-\s*([LMXJVSD]))?$/);
  const dias = []; if (d) for (let i = DIAS[d[1]]; i <= DIAS[d[2] || d[1]]; i++) dias.push(i); else dias.push(1, 2, 3, 4, 5);
  return {
    entrada: hm(env.FICHAJE_ENTRADA, "08:00"), salida: hm(env.FICHAJE_SALIDA, "16:00"), dias,
    horasDia: parseFloat(env.FICHAJE_HORAS_DIA) || 8,
    festivos: lista(env.FICHAJE_FESTIVOS, ""),
  };
}
const txtHM = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

// Fecha/hora en Madrid
export function madrid(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { fecha: `${p.year}-${p.month}-${p.day}`, mes: `${p.year}-${p.month}`, dia: { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday], min: +p.hour * 60 + +p.minute, hora: `${p.hour}:${p.minute}` };
}
// "2026-12-12" + "08:05" (hora de Madrid) -> Date
export function fechaHoraMadrid(fecha, hora) {
  const [y, mo, d] = fecha.split("-").map(Number); const [h, mi] = hora.split(":").map(Number);
  let t = Date.UTC(y, mo - 1, d, h, mi);
  for (let i = 0; i < 2; i++) { const m = madrid(new Date(t)); const dif = (h * 60 + mi) - m.min + (m.fecha === fecha ? 0 : (m.fecha < fecha ? 1440 : -1440)); t += dif * 60000; }
  return new Date(t);
}
export const esLaborable = (env, fecha) => { const h = horario(env); const dia = madrid(fechaHoraMadrid(fecha, "12:00")).dia; return h.dias.includes(dia) && !h.festivos.includes(fecha); };

// ---------- Almacén con huella encadenada ----------
const clave = (mes, user) => `fich:${mes}:${norm(user)}`;
async function leer(env, mes, user) { return (await env.DAN_KV.get(clave(mes, user), "json")) || { user, eventos: [] }; }
async function sha(txt) { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(txt)))].map((b) => b.toString(16).padStart(2, "0")).join(""); }
const sinHuella = ({ hash, ...e }) => e;
async function anadir(env, mes, user, evento) {
  const doc = await leer(env, mes, user);
  const prev = doc.eventos.length ? doc.eventos[doc.eventos.length - 1].hash : "inicio:" + clave(mes, user);
  const e = { id: crypto.randomUUID().slice(0, 8), reg: new Date().toISOString(), ...evento, prev };
  e.hash = await sha(prev + JSON.stringify(sinHuella(e)));
  doc.user = nombreReal(env, user) || user;
  doc.eventos.push(e);
  await env.DAN_KV.put(clave(mes, user), JSON.stringify(doc));
  return e;
}
export async function verificar(doc, mes, user) {
  let prev = "inicio:" + clave(mes, user);
  for (const e of doc.eventos) {
    if (e.prev !== prev || e.hash !== await sha(prev + JSON.stringify(sinHuella(e)))) return false;
    prev = e.hash;
  }
  return true;
}

// ---------- Cálculo de jornadas ----------
// Aplica correcciones y agrupa por día: pares entrada→salida, horas, extra, incidencias
export function calcular(env, doc) {
  const h = horario(env);
  const corr = new Map();
  for (const e of doc.eventos) if (e.tipo === "correccion") corr.set(e.ref, [...(corr.get(e.ref) || []), e]);
  const fich = doc.eventos.filter((e) => e.tipo === "entrada" || e.tipo === "salida").map((e) => {
    const cs = corr.get(e.id) || [];
    const ult = cs[cs.length - 1];
    const efectiva = ult && !ult.anular && ult.hora_nueva ? ult.hora_nueva : e.hora;
    return { ...e, efectiva, anulado: !!(ult && ult.anular), correcciones: cs };
  });
  const ausencias = doc.eventos.filter((e) => e.tipo === "ausencia");
  const dias = new Map();
  const dia = (f) => { if (!dias.has(f)) dias.set(f, { fecha: f, fichajes: [], tramos: [], minutos: 0, extra: 0, incidencias: [], ausencia: null }); return dias.get(f); };
  for (const f of fich) dia(madrid(new Date(f.efectiva)).fecha).fichajes.push(f);
  for (const a of ausencias) dia(a.fecha).ausencia = a;
  for (const d of dias.values()) {
    d.fichajes.sort((a, b) => a.efectiva.localeCompare(b.efectiva));
    let abierta = null;
    for (const f of d.fichajes.filter((x) => !x.anulado)) {
      if (f.tipo === "entrada") { if (abierta) d.incidencias.push("Entrada sin salida a las " + horaTxt(abierta.efectiva)); abierta = f; }
      else if (abierta) { const min = Math.round((new Date(f.efectiva) - new Date(abierta.efectiva)) / 60000); d.tramos.push({ entrada: abierta, salida: f, min }); d.minutos += min; abierta = null; }
      else d.incidencias.push("Salida sin entrada a las " + horaTxt(f.efectiva));
    }
    if (abierta) d.abierta = abierta;
    d.extra = Math.max(0, d.minutos - Math.round(h.horasDia * 60));
    for (const f of d.fichajes) {
      if (f.origen === "auto" && !f.correcciones.length) d.incidencias.push("Salida automática (horario)");
      if (f.origen === "oficina") d.incidencias.push(`${f.tipo === "entrada" ? "Entrada" : "Salida"} fichada por oficina (${f.por})${f.motivo ? ": " + f.motivo : ""}`);
      if (f.correcciones.length) d.incidencias.push(`${f.tipo === "entrada" ? "Entrada" : "Salida"} corregida (original ${horaTxt(f.hora)})`);
    }
  }
  return [...dias.values()].sort((a, b) => a.fecha.localeCompare(b.fecha));
}
const horaTxt = (iso) => madrid(new Date(iso)).hora;

function estadoHoy(env, doc, fecha) {
  const d = calcular(env, doc).find((x) => x.fecha === fecha);
  if (!d) return { fecha, entrada: null, salida: null, siguiente: "entrada", minutos: 0 };
  const validos = d.fichajes.filter((f) => !f.anulado);
  const ult = validos[validos.length - 1];
  const ent = validos.find((f) => f.tipo === "entrada"), sal = [...validos].reverse().find((f) => f.tipo === "salida");
  return {
    fecha, entrada: ent ? horaTxt(ent.efectiva) : null, salida: sal && (!ult || ult.tipo === "salida") ? horaTxt(sal.efectiva) : null,
    siguiente: ult?.tipo === "entrada" ? "salida" : "entrada", minutos: d.minutos, ausencia: d.ausencia?.clase || null,
    oficina: validos.some((f) => f.origen === "oficina"), auto: validos.some((f) => f.origen === "auto"), sin_ubicacion: validos.some((f) => f.origen !== "oficina" && f.origen !== "auto" && !f.geo),
  };
}

function limpiarGeo(g) {
  const lat = Number(g?.lat), lon = Number(g?.lon);
  if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5, prec: Math.round(Number(g.prec) || 0) || null };
}

// ---------- Acciones ----------
export async function fichar(env, user, { tipo, geo, origen = "app" } = {}) {
  if (!env.DAN_KV) return { error: "El fichaje no está disponible (falta KV)." };
  if (!ficha(env, user)) return { error: `${user} no está en la lista de personas que fichan.` };
  if (!["entrada", "salida"].includes(tipo)) return { error: "Indica si es entrada o salida." };
  const ahora = new Date(), m = madrid(ahora);
  const doc = await leer(env, m.mes, user);
  const est = estadoHoy(env, doc, m.fecha);
  if (tipo !== est.siguiente) return { error: tipo === "entrada" ? `Ya tienes la entrada fichada hoy a las ${est.entrada}. Lo siguiente es la salida.` : "No tienes una entrada abierta hoy. Ficha primero la entrada." };
  const e = await anadir(env, m.mes, user, { tipo, hora: ahora.toISOString(), por: nombreReal(env, user) || user, origen: ["app", "voz", "aviso"].includes(origen) ? origen : "app", geo: limpiarGeo(geo) });
  return { resultado: { ok: true, tipo, hora: m.hora, fecha: m.fecha, ubicacion: !!e.geo, texto: `${tipo === "entrada" ? "Entrada" : "Salida"} fichada a las ${m.hora}${e.geo ? "" : " (sin ubicación: el móvil no la ha dado)"}.` } };
}

export async function ficharPorOficina(env, quien, { user, tipo, fecha, hora, motivo } = {}) {
  if (!gestionaFichajes(env, quien)) return { error: "Solo oficina puede fichar por otra persona." };
  const nombre = nombreReal(env, user);
  if (!nombre || !ficha(env, nombre)) return { error: "Esa persona no está en la lista de quienes fichan." };
  if (!["entrada", "salida"].includes(tipo)) return { error: "Indica entrada o salida." };
  if (!String(motivo || "").trim()) return { error: "Escribe el motivo (por ejemplo: «me lo ha pedido por teléfono»)." };
  const hoy = madrid();
  fecha = /^\d{4}-\d{2}-\d{2}$/.test(fecha || "") ? fecha : hoy.fecha;
  hora = /^\d{1,2}:\d{2}$/.test(hora || "") ? hora.padStart(5, "0") : hoy.hora;
  const t = fechaHoraMadrid(fecha, hora);
  if (t - Date.now() > 5 * 60000) return { error: "No se puede fichar una hora futura." };
  const e = await anadir(env, fecha.slice(0, 7), nombre, { tipo, hora: t.toISOString(), por: nombreReal(env, quien) || quien, origen: "oficina", motivo: String(motivo).trim().slice(0, 300), geo: null });
  return { resultado: { ok: true, id: e.id, user: nombre, tipo, fecha, hora, texto: `${tipo === "entrada" ? "Entrada" : "Salida"} de ${nombre} fichada por oficina: ${fecha} ${hora}.` } };
}

export async function corregir(env, quien, { user, mes, id, hora, anular, motivo } = {}) {
  if (!gestionaFichajes(env, quien)) return { error: "Solo oficina puede corregir fichajes." };
  const nombre = nombreReal(env, user);
  if (!nombre) return { error: "Persona desconocida." };
  if (!String(motivo || "").trim()) return { error: "Escribe el motivo de la corrección." };
  if (!/^\d{4}-\d{2}$/.test(mes || "")) return { error: "Falta el mes." };
  const doc = await leer(env, mes, nombre);
  const orig = doc.eventos.find((e) => e.id === id && (e.tipo === "entrada" || e.tipo === "salida"));
  if (!orig) return { error: "No encuentro ese fichaje." };
  let hora_nueva = null;
  if (!anular) {
    if (!/^\d{1,2}:\d{2}$/.test(hora || "")) return { error: "Indica la hora correcta (HH:MM)." };
    hora_nueva = fechaHoraMadrid(madrid(new Date(orig.hora)).fecha, hora.padStart(5, "0")).toISOString();
    if (new Date(hora_nueva) - Date.now() > 5 * 60000) return { error: "No se puede poner una hora futura." };
  }
  const e = await anadir(env, mes, nombre, { tipo: "correccion", ref: id, hora_nueva, anular: !!anular, por: nombreReal(env, quien) || quien, motivo: String(motivo).trim().slice(0, 300) });
  return { resultado: { ok: true, id: e.id, texto: anular ? "Fichaje anulado (el original se conserva)." : `Corregido a las ${hora} (el original se conserva).` } };
}

export async function ausencia(env, quien, { user, fecha, clase, motivo } = {}) {
  if (!gestionaFichajes(env, quien)) return { error: "Solo oficina puede marcar ausencias." };
  const nombre = nombreReal(env, user);
  if (!nombre) return { error: "Persona desconocida." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha || "")) return { error: "Indica la fecha." };
  if (!CLASES_AUSENCIA.includes(clase)) return { error: "Tipo de ausencia: " + CLASES_AUSENCIA.join(", ") };
  await anadir(env, fecha.slice(0, 7), nombre, { tipo: "ausencia", fecha, clase, por: nombreReal(env, quien) || quien, motivo: String(motivo || "").trim().slice(0, 300) });
  return { resultado: { ok: true, texto: `${nombre}: ${clase} el ${fecha}.` } };
}

// ---------- Consultas ----------
function resumenMes(env, doc) {
  const dias = calcular(env, doc);
  const min = dias.reduce((s, d) => s + d.minutos, 0), extra = dias.reduce((s, d) => s + d.extra, 0);
  return {
    dias_trabajados: dias.filter((d) => d.minutos > 0).length, horas: +(min / 60).toFixed(2), extra: +(extra / 60).toFixed(2),
    ausencias: dias.filter((d) => d.ausencia).length,
  };
}
const vistaDia = (d) => ({
  fecha: d.fecha, horas: +(d.minutos / 60).toFixed(2), extra: +(d.extra / 60).toFixed(2), ausencia: d.ausencia ? { clase: d.ausencia.clase, motivo: d.ausencia.motivo, por: d.ausencia.por } : null,
  incidencias: d.incidencias, abierta: !!d.abierta,
  fichajes: d.fichajes.map((f) => ({ id: f.id, tipo: f.tipo, hora: horaTxt(f.efectiva), original: f.correcciones.length ? horaTxt(f.hora) : null, anulado: f.anulado, origen: f.origen, por: f.por, motivo: f.motivo || "", ubicacion: f.geo ? `https://maps.google.com/?q=${f.geo.lat},${f.geo.lon}` : null,
    correcciones: f.correcciones.map((c) => ({ por: c.por, motivo: c.motivo, hora_nueva: c.hora_nueva ? horaTxt(c.hora_nueva) : null, anular: c.anular, cuando: madrid(new Date(c.reg)).fecha + " " + madrid(new Date(c.reg)).hora })) })),
});

export async function misFichajes(env, user, mes) {
  mes = /^\d{4}-\d{2}$/.test(mes || "") ? mes : madrid().mes;
  const doc = await leer(env, mes, user);
  const hoy = madrid();
  return { user, mes, ficha: ficha(env, user), hoy: estadoHoy(env, await leer(env, hoy.mes, user), hoy.fecha), resumen: resumenMes(env, doc), dias: calcular(env, doc).map(vistaDia).reverse(), integridad: await verificar(doc, mes, user) };
}

export async function panelHoy(env) {
  const hoy = madrid(), h = horario(env);
  const filas = [];
  for (const n of quienesFichan(env)) {
    const doc = await leer(env, hoy.mes, n);
    filas.push({ user: n, ...estadoHoy(env, doc, hoy.fecha) });
  }
  const laborable = esLaborable(env, hoy.fecha);
  const sinEntrada = laborable && hoy.min >= h.entrada + 15 ? filas.filter((f) => !f.entrada && !f.ausencia).map((f) => f.user) : [];
  return { fecha: hoy.fecha, hora: hoy.hora, laborable, horario: `${txtHM(h.entrada)}-${txtHM(h.salida)}`, filas, sin_entrada: sinEntrada };
}

export async function panelMes(env, mes, user) {
  mes = /^\d{4}-\d{2}$/.test(mes || "") ? mes : madrid().mes;
  if (user) {
    const n = nombreReal(env, user); if (!n) return { error: "Persona desconocida." };
    const doc = await leer(env, mes, n);
    return { mes, user: n, resumen: resumenMes(env, doc), dias: calcular(env, doc).map(vistaDia).reverse(), integridad: await verificar(doc, mes, n) };
  }
  const filas = [];
  for (const n of quienesFichan(env)) { const doc = await leer(env, mes, n); filas.push({ user: n, ...resumenMes(env, doc), integridad: await verificar(doc, mes, n) }); }
  const firmas = await firmasMes(env, mes);
  for (const f of filas) f.firmado = firmas[f.user] ? madrid(new Date(firmas[f.user].cuando)).fecha : null;
  return { mes, filas };
}

export async function avisosFichaje(env) {
  const p = await panelHoy(env).catch(() => null);
  const out = [];
  if (p?.sin_entrada?.length) out.push({ tipo: "fichaje", texto: `⏱️ Sin fichar entrada hoy: ${p.sin_entrada.join(", ")}` });
  return out;
}

// ---------- Cron cada 5 min: recordatorios y cierre automático ----------
export async function cronFichajes(env) {
  if (!env.DAN_KV || !quienesFichan(env).length) return;
  const hoy = madrid(), h = horario(env);
  if (hoy.fecha.endsWith("-01") && hoy.min >= 7 * 60) await informeMensual(env).catch((e) => console.error("Informe fichajes", e?.message));
  if (!esLaborable(env, hoy.fecha)) return;
  const enVentana = (min) => hoy.min >= min && hoy.min < min + 30;
  const una = async (tipo) => { const k = `fich:aviso:${hoy.fecha}:${tipo}`; if (await env.DAN_KV.get(k)) return false; await env.DAN_KV.put(k, "1", { expirationTtl: 3 * 86400 }); return true; };
  if (enVentana(h.entrada) && await una("entrada")) {
    const a = [];
    for (const n of quienesFichan(env)) { const e = estadoHoy(env, await leer(env, hoy.mes, n), hoy.fecha); if (!e.entrada && !e.ausencia) a.push(n); }
    if (a.length) await enviarPush(env, a, { title: "⏱️ ¿Fichas la entrada?", body: "Toca aquí y ficha con un toque (o dile a DAN «ficho entrada»).", url: "/?fichar=entrada", tag: "fichaje-entrada" });
  }
  if (enVentana(h.salida) && await una("salida")) {
    const a = [];
    for (const n of quienesFichan(env)) { const e = estadoHoy(env, await leer(env, hoy.mes, n), hoy.fecha); if (e.siguiente === "salida" && !e.ausencia) a.push(n); }
    if (a.length) await enviarPush(env, a, { title: "⏱️ ¿Fichas la salida?", body: "Toca aquí y ficha con un toque (o dile a DAN «ficho salida»).", url: "/?fichar=salida", tag: "fichaje-salida" });
  }
  // Cierre automático a la hora de salida del horario (sin avisos): a partir de salida + 15 min
  if (hoy.min >= h.salida + 15 && await una("cierre")) {
    const horaSalida = fechaHoraMadrid(hoy.fecha, txtHM(h.salida));
    for (const n of quienesFichan(env)) {
      const doc = await leer(env, hoy.mes, n);
      const d = calcular(env, doc).find((x) => x.fecha === hoy.fecha);
      if (!d?.abierta) continue;
      const hora = new Date(d.abierta.efectiva) < horaSalida ? horaSalida : new Date(new Date(d.abierta.efectiva).getTime() + 60000); // si entró después de su hora de salida, se cierra al minuto
      await anadir(env, hoy.mes, n, { tipo: "salida", hora: hora.toISOString(), por: "DAN", origen: "auto", motivo: "Salida automática a la hora del horario (no fichó salida)", geo: null });
    }
  }
}

// ---------- PDF mensual por trabajador ----------
export async function pdfMes(env, user, mes, firma = null) {
  const n = nombreReal(env, user); if (!n) return null;
  const doc = await leer(env, mes, n);
  const dias = calcular(env, doc), res = resumenMes(env, doc), integro = await verificar(doc, mes, n);
  const emp = EMPRESAS[env.FICHAJE_EMPRESA || "DOTICS"] || EMPRESAS.DOTICS;
  const pdf = await PDFDocument.create();
  const F = await pdf.embedFont(StandardFonts.Helvetica), B = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 595, H = 842, M = 40;
  let page = pdf.addPage([W, H]), y = H - M;
  const t = (s, x, yy, size = 9, font = F, color = rgb(0, 0, 0)) => page.drawText(String(s ?? "").replace(/[^\x20-\xFF€]/g, ""), { x, y: yy, size, font, color });
  const nueva = () => { page = pdf.addPage([W, H]); y = H - M; };
  t("REGISTRO DE JORNADA", M, y, 15, B); y -= 18;
  t(`${emp.razonSocial} · CIF ${emp.cif} · ${emp.direccion}, ${emp.cpPoblacion}`, M, y, 8); y -= 14;
  const [yy, mm] = mes.split("-");
  const nomMes = new Date(+yy, +mm - 1, 15).toLocaleDateString("es-ES", { month: "long", year: "numeric" });
  t(`Trabajador/a: ${n}`, M, y, 11, B); t(`Mes: ${nomMes}`, 360, y, 11, B); y -= 22;
  const cols = [M, 110, 160, 210, 255, 300];
  const cab = ["Fecha", "Entrada", "Salida", "Horas", "Extra", "Observaciones"];
  page.drawRectangle({ x: M - 4, y: y - 4, width: W - 2 * M + 8, height: 16, color: rgb(0.88, 0.92, 0.97) });
  cab.forEach((c, i) => t(c, cols[i], y, 9, B)); y -= 18;
  const hhmm = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;
  for (const d of dias) {
    const tramos = d.tramos.length ? d.tramos : [null];
    const obs = [d.ausencia ? `Ausencia: ${d.ausencia.clase}${d.ausencia.motivo ? " (" + d.ausencia.motivo + ")" : ""}` : "", ...d.incidencias, d.abierta ? "Jornada sin cerrar" : ""].filter(Boolean);
    const lineas = [];
    for (const o of obs) { let s = o; while (s.length > 52) { lineas.push(s.slice(0, 52)); s = s.slice(52); } lineas.push(s); }
    const alto = Math.max(tramos.length, lineas.length, 1) * 11 + 4;
    if (y - alto < M + 90) nueva();
    const [, m2, d2] = d.fecha.split("-");
    t(`${d2}/${m2}`, cols[0], y);
    tramos.forEach((tr, i) => { if (!tr) return; t(horaTxt(tr.entrada.efectiva), cols[1], y - i * 11); t(horaTxt(tr.salida.efectiva), cols[2], y - i * 11); });
    if (d.abierta && !d.tramos.length) t(horaTxt(d.abierta.efectiva), cols[1], y);
    t(d.minutos ? hhmm(d.minutos) : "", cols[3], y); t(d.extra ? hhmm(d.extra) : "", cols[4], y);
    lineas.forEach((l, i) => t(l, cols[5], y - i * 11, 7.5));
    y -= alto;
    page.drawLine({ start: { x: M - 4, y: y + 6 }, end: { x: W - M + 4, y: y + 6 }, thickness: 0.3, color: rgb(0.75, 0.75, 0.75) });
  }
  if (y < M + 150) nueva();
  y -= 6;
  t(`Total: ${res.dias_trabajados} días · ${String(res.horas).replace(".", ",")} h · horas extra ${String(res.extra).replace(".", ",")} h`, M, y, 10, B); y -= 16;
  // Anexo: cambios hechos por oficina o automáticos (trazabilidad)
  const cambios = doc.eventos.filter((e) => e.tipo === "correccion" || e.origen === "oficina" || e.origen === "auto");
  if (cambios.length) {
    t("Registros hechos por oficina, correcciones y salidas automáticas:", M, y, 9, B); y -= 12;
    for (const e of cambios) {
      if (y < M + 70) nueva();
      const cuando = `${madrid(new Date(e.reg)).fecha} ${madrid(new Date(e.reg)).hora}`;
      const txt = e.tipo === "correccion"
        ? `${cuando} · ${e.por} corrige ${(() => { const o = doc.eventos.find((x) => x.id === e.ref); return o ? `${o.tipo} de ${madrid(new Date(o.hora)).fecha} ${horaTxt(o.hora)}` : e.ref; })()} -> ${e.anular ? "ANULADO" : horaTxt(e.hora_nueva)} · ${e.motivo}`
        : `${cuando} · ${e.por} registra ${e.tipo} ${madrid(new Date(e.hora)).fecha} ${horaTxt(e.hora)} · ${e.motivo || ""}`;
      let s = txt; while (s.length) { t(s.slice(0, 110), M, y, 7.5); y -= 10; s = s.slice(110); }
    }
    y -= 6;
  }
  t(`Integridad del registro: ${integro ? "correcta (huella encadenada SHA-256 sin alteraciones)" : "ATENCIÓN: el registro no cuadra con su huella"}.`, M, y, 7.5, F, integro ? rgb(0.2, 0.2, 0.2) : rgb(0.8, 0, 0)); y -= 10;
  t("Registro diario de jornada según el art. 34.9 del Estatuto de los Trabajadores. Se conserva durante 4 años.", M, y, 7.5); y -= 10;
  t(`Generado por DAN el ${madrid().fecha} ${madrid().hora}.`, M, y, 7.5); y -= 16;
  if (y < M + 110) nueva();
  t("El/la trabajador/a declara que ha revisado este registro de jornada y que está conforme con lo que en él se recoge.", M, y, 8.5, B); y -= 60;
  if (firma?.png) {
    const img = await pdf.embedPng(firma.png);
    const esc = Math.min(180 / img.width, 50 / img.height);
    page.drawImage(img, { x: W - M - 190, y: y + 2, width: img.width * esc, height: img.height * esc });
  }
  page.drawLine({ start: { x: M, y }, end: { x: M + 190, y }, thickness: 0.6 }); page.drawLine({ start: { x: W - M - 190, y }, end: { x: W - M, y }, thickness: 0.6 });
  t("Firma de la empresa", M, y - 12, 8); t(`Firma del trabajador/a: ${n}`, W - M - 190, y - 12, 8);
  t("Fecha: ____ / ____ / ________", M, y - 30, 8); t(firma?.cuando ? `Fecha: ${firma.cuando}` : "Fecha: ____ / ____ / ________", W - M - 190, y - 30, 8);
  if (firma?.cuando) t(`Firmado en pantalla en DAN${firma.presentado && norm(firma.presentado) !== norm(n) ? ` (presentado por ${firma.presentado})` : ""}.`, W - M - 190, y - 42, 7);
  return await pdf.save();
}

// ---------- Herramienta de voz ----------
export const TOOL_FICHAJE = {
  name: "fichaje",
  description: "Registro de jornada (fichajes). accion 'fichar' (tipo entrada/salida): ficha a la persona que habla con la hora de ahora y su ubicación (la app la toma del móvil). " +
    "'mis_fichajes': cómo lleva hoy y el mes. Solo oficina/administrador: 'hoy' (quién ha fichado hoy y quién no), 'mes' (horas y extras del mes por persona, o de una con 'persona'), " +
    "'fichar_por' (fichar por otra persona: persona, tipo, hora HH:MM opcional, motivo obligatorio). Nunca inventes horas ni fiches por alguien sin que oficina lo pida.",
  input_schema: {
    type: "object",
    properties: {
      accion: { type: "string", enum: ["fichar", "mis_fichajes", "hoy", "mes", "fichar_por"] },
      tipo: { type: "string", enum: ["entrada", "salida"] },
      persona: { type: "string" },
      hora: { type: "string", description: "HH:MM (hora de Madrid)" },
      fecha: { type: "string", description: "AAAA-MM-DD" },
      mes: { type: "string", description: "AAAA-MM" },
      motivo: { type: "string" },
    },
    required: ["accion"],
  },
};

export async function fichajeTool(env, input, user) {
  if (!env.DAN_KV) return { error: "El fichaje no está disponible." };
  const a = input?.accion;
  if (a === "fichar") {
    if (!ficha(env, user)) return { error: `${user} no ficha (está exento).` };
    if (!["entrada", "salida"].includes(input.tipo)) return { error: "¿Entrada o salida?" };
    const est = estadoHoy(env, await leer(env, madrid().mes, user), madrid().fecha);
    if (input.tipo !== est.siguiente) return { error: input.tipo === "entrada" ? `Ya tiene la entrada fichada hoy a las ${est.entrada}.` : "No tiene una entrada abierta hoy: primero la entrada." };
    return { resultado: { pendiente: true, nota: "La app está registrando ahora el fichaje con la hora y la ubicación del móvil y lo confirma en pantalla. Dile solo «Hecho, fichando la " + input.tipo + "»." }, accion: { tipo: "fichar", que: input.tipo } };
  }
  if (a === "mis_fichajes") {
    const r = await misFichajes(env, user, input.mes);
    return { resultado: { hoy: r.hoy, resumen: r.resumen, ultimos_dias: r.dias.slice(0, 7).map((d) => ({ fecha: d.fecha, horas: d.horas, fichajes: d.fichajes.map((f) => `${f.tipo} ${f.hora}${f.anulado ? " (anulado)" : ""}`), incidencias: d.incidencias })) } };
  }
  if (!gestionaFichajes(env, user)) return { error: "Los fichajes de los demás solo los ve oficina." };
  if (a === "hoy") return { resultado: await panelHoy(env) };
  if (a === "mes") return { resultado: await panelMes(env, input.mes, input.persona) };
  if (a === "fichar_por") return await ficharPorOficina(env, user, { user: input.persona, tipo: input.tipo, fecha: input.fecha, hora: input.hora, motivo: input.motivo });
  return { error: "Acción desconocida." };
}

// ---------- Firma en pantalla del registro mensual (opcional) ----------
export async function firmarMes(env, quien, { user, mes, firma } = {}) {
  const n = nombreReal(env, user || quien);
  if (!n) return { error: "Persona desconocida." };
  if (norm(n) !== norm(quien) && !gestionaFichajes(env, quien)) return { error: "Solo puedes firmar tu propio registro." };
  if (!/^\d{4}-\d{2}$/.test(mes || "")) return { error: "Falta el mes." };
  const m = String(firma || "").match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
  if (!m || m[1].length < 800) return { error: "Falta la firma." };
  const png = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
  const ahora = madrid();
  const cuando = `${ahora.fecha.split("-").reverse().join("/")} ${ahora.hora}`;
  const bytes = await pdfMes(env, n, mes, { png, cuando, presentado: nombreReal(env, quien) || quien });
  let b64 = ""; for (let i = 0; i < bytes.length; i += 0x8000) b64 += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  b64 = btoa(b64);
  const drive = await guardarEnDrive(env, { tipo: "fichaje", subcarpetas: [mes.slice(0, 4), mes.slice(5, 7)], nombre: `Registro-jornada-${mes}-${n}-firmado.pdf`, pdfB64: b64 });
  await env.DAN_KV.put(`fich:firma:${mes}:${norm(n)}`, JSON.stringify({ cuando: new Date().toISOString(), presentado: nombreReal(env, quien) || quien, drive: drive.ok ? drive.url : null, huella: await sha(b64) }));
  return { resultado: { ok: true, user: n, mes, drive: drive.ok ? drive.url : null, drive_motivo: drive.ok ? "" : drive.motivo, pdf: b64 } };
}
export async function firmasMes(env, mes) {
  const out = {};
  for (const n of quienesFichan(env)) { const f = await env.DAN_KV.get(`fich:firma:${mes}:${norm(n)}`, "json"); if (f) out[n] = f; }
  return out;
}

// ---------- Informe mensual a oficina (Sandra) ----------
// El día 1 (desde las 07:00) se mandan los registros del mes anterior, un PDF por trabajador, a FICHAJE_EMAIL
// (por defecto s.alvira@dotics.es), con el correo de Microsoft que tiene conectado DAN (Resend de respaldo).
export async function informeMensual(env, { mes, forzar = false } = {}) {
  if (!mes) { const d = new Date(); d.setUTCDate(1); d.setUTCHours(12); d.setUTCDate(0); mes = madrid(d).mes; }
  const k = `fich:informe:${mes}`;
  if (!forzar && await env.DAN_KV.get(k)) return { ok: true, ya: true };
  if (!forzar) await env.DAN_KV.put(k, "enviando", { expirationTtl: 3 * 3600 }); // evita duplicados mientras se envía
  const attachments = [], filas = [];
  for (const n of quienesFichan(env)) {
    const bytes = await pdfMes(env, n, mes);
    let b = ""; for (let i = 0; i < bytes.length; i += 0x8000) b += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    attachments.push({ filename: `Registro-jornada-${mes}-${n}.pdf`, content: btoa(b) });
    const r = resumenMes(env, await leer(env, mes, n));
    filas.push(`<tr><td>${n}</td><td>${r.dias_trabajados}</td><td>${String(r.horas).replace(".", ",")} h</td><td>${String(r.extra).replace(".", ",")} h</td></tr>`);
  }
  const [y, m] = mes.split("-");
  const nomMes = new Date(+y, +m - 1, 15).toLocaleDateString("es-ES", { month: "long", year: "numeric" });
  const to = env.FICHAJE_EMAIL || "s.alvira@dotics.es";
  const r = await enviarEmail(env, {
    microsoft: true, to, subject: `Registros de jornada de ${nomMes}`,
    html: `<p>Hola:</p><p>Te adjunto los registros de jornada de <b>${nomMes}</b>, uno por trabajador, para imprimirlos y que cada uno lo firme.</p>
<table border="1" cellpadding="5" style="border-collapse:collapse"><tr><th>Trabajador</th><th>Días</th><th>Horas</th><th>Extra</th></tr>${filas.join("")}</table>
<p>También se pueden firmar en pantalla desde DAN (⏱️ → Mes → Firmar).</p><p>— DAN</p>`,
    attachments,
  });
  if (!r.ok) { if (!forzar) await env.DAN_KV.delete(k); return { ok: false, motivo: await r.text().catch(() => "") }; }
  if (!forzar) await env.DAN_KV.put(k, new Date().toISOString());
  return { ok: true, to, mes, enviados: attachments.length };
}
