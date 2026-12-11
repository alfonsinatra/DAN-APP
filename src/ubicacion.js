// Localización de técnicos (app Android de DAN).
// - El móvil Android del técnico manda su posición a POST /api/ubicacion SOLO en horario laboral.
// - Quien tenga permiso (UBICACION_PERMITIDOS, por defecto Alfonso, Mireya y Julián) pregunta a DAN "¿dónde está Sergio?":
//   DAN da la última posición conocida, pide una actualizada al móvil y la cruza con la agenda.
// - Cada consulta queda registrada y el técnico recibe un aviso en su móvil.
// Todo se guarda en DAN_KV. Sin DAN_KV la función simplemente no está disponible.

import { leerAgenda, citasDe } from "./agenda.js";

const TZ = "Europe/Madrid";
const HORARIO_POR_DEFECTO = "L-V 08:00-19:00";
const GUARDAR_CADA_MS = 10 * 60_000; // si no se mueve, como mucho una escritura cada 10 min (KV gratis: 1000 escrituras/día)
const DISTANCIA_MIN_M = 75;
const PETICION_TTL_S = 30 * 60;

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

// HORARIO_UBICACION = "L-V 08:00-19:00"  o  "L-J 08:00-18:00, V 08:00-15:00"
const DIAS = { L: 1, M: 2, X: 3, J: 4, V: 5, S: 6, D: 7 };
export function leerHorario(env) {
  const tramos = [];
  for (const parte of String(env.HORARIO_UBICACION || HORARIO_POR_DEFECTO).split(/[,;]+/)) {
    const m = parte.trim().toUpperCase().match(/^([LMXJVSD])(?:\s*-\s*([LMXJVSD]))?\s+(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
    if (!m) continue;
    const d1 = DIAS[m[1]], d2 = DIAS[m[2] || m[1]];
    const dias = [];
    for (let d = d1; d <= d2; d++) dias.push(d);
    tramos.push({ dias, inicio: +m[3] * 60 + +m[4], fin: +m[5] * 60 + +m[6] });
  }
  return tramos.length ? tramos : leerHorario({ HORARIO_UBICACION: HORARIO_POR_DEFECTO });
}

function ahoraMadrid(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  const dia = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday];
  return { dia, min: +p.hour * 60 + +p.minute };
}

export function enHorario(env, d = new Date()) {
  const { dia, min } = ahoraMadrid(d);
  return leerHorario(env).some((t) => t.dias.includes(dia) && min >= t.inicio && min < t.fin);
}

function permitidos(env) {
  return String(env.UBICACION_PERMITIDOS || "Alfonso, Mireya, Julián").split(/[,;\n]+/).map(norm).filter(Boolean);
}

function distanciaM(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const horaMadrid = (ms) => new Date(ms).toLocaleTimeString("es-ES", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });

// ---------- El móvil del técnico manda su posición ----------

export async function recibirUbicacion(request, env, user) {
  const horario = String(env.HORARIO_UBICACION || HORARIO_POR_DEFECTO);
  if (!env.DAN_KV) return { status: 200, body: { ok: false, motivo: "sin almacenamiento", horario } };
  if (!enHorario(env)) return { status: 200, body: { ok: true, fuera_de_horario: true, horario } };
  const b = await request.json().catch(() => null);
  const lat = Number(b?.lat), lng = Number(b?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return { status: 400, body: { error: "Posición no válida" } };
  const pos = {
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    precision_m: Math.round(Number(b.acc) || 0),
    bateria: Number.isFinite(Number(b.bat)) ? Math.round(Number(b.bat)) : null,
    ts: Date.now(),
  };
  const kLast = `ubic:last:${norm(user)}`;
  const kReq = `ubic:req:${norm(user)}`;
  const [last, req] = await Promise.all([
    env.DAN_KV.get(kLast, "json").catch(() => null),
    env.DAN_KV.get(kReq, "json").catch(() => null),
  ]);
  const pendiente = !!req?.pendiente;
  const guardar = !last || b.precisa || pendiente || pos.ts - last.ts > GUARDAR_CADA_MS || distanciaM(last, pos) > DISTANCIA_MIN_M;
  if (guardar) await env.DAN_KV.put(kLast, JSON.stringify(pos), { expirationTtl: 7 * 86400 });
  // Con la posición precisa ya enviada, la petición queda atendida (los avisos de consulta se conservan un rato)
  if (pendiente && b.precisa) await env.DAN_KV.put(kReq, JSON.stringify({ ...req, pendiente: false }), { expirationTtl: PETICION_TTL_S });
  return {
    status: 200,
    body: { ok: true, horario, pendiente: pendiente && !b.precisa, consultas: req?.consultas || [] },
  };
}

// ---------- El técnico pregunta quién ha mirado su ubicación ----------

export async function consultasDe(env, user) {
  if (!env.DAN_KV) return [];
  return (await env.DAN_KV.get(`ubic:log:${norm(user)}`, "json").catch(() => null)) || [];
}

// ---------- Herramientas para DAN ----------

export const TOOL_LOCALIZAR = {
  name: "localizar_tecnico",
  description:
    "Dice dónde está un técnico: última ubicación conocida de su móvil Android (app DAN), enlace a Google Maps, y su agenda de hoy para cruzarla. " +
    "Además pide al móvil una ubicación actualizada (llega en 1-3 minutos; se puede volver a consultar). " +
    "Solo funciona en horario laboral y solo para quien tiene permiso. Úsala cuando pregunten dónde está o por dónde anda un técnico.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["tecnico"],
    properties: { tecnico: { type: "string", description: "Nombre del técnico a localizar." } },
  },
};

export const TOOL_MIS_CONSULTAS = {
  name: "consultas_de_mi_ubicacion",
  description: "Lista quién ha consultado la ubicación del técnico que habla y cuándo (últimas 30 consultas). Úsala si pregunta quién le ha localizado o ha mirado su ubicación.",
  input_schema: { type: "object", additionalProperties: false, properties: {} },
};

export async function localizarTecnico(env, input, user) {
  if (!env.DAN_KV) return { error: "La localización no está disponible (falta el almacén DAN_KV)." };
  if (!permitidos(env).includes(norm(user))) return { error: `${user} no tiene permiso para consultar ubicaciones. Solo pueden hacerlo: ${permitidos(env).join(", ")}.` };
  const tecnico = String(input?.tecnico || "").trim();
  if (!tecnico) return { error: "Falta el nombre del técnico." };
  if (!enHorario(env)) return { error: `Fuera del horario laboral (${env.HORARIO_UBICACION || HORARIO_POR_DEFECTO}) no se consultan ubicaciones.` };

  const t = norm(tecnico);
  const ahora = Date.now();
  const kReq = `ubic:req:${t}`, kLog = `ubic:log:${t}`;
  const [last, req, log] = await Promise.all([
    env.DAN_KV.get(`ubic:last:${t}`, "json").catch(() => null),
    env.DAN_KV.get(kReq, "json").catch(() => null),
    env.DAN_KV.get(kLog, "json").catch(() => null),
  ]);
  const consulta = { quien: user, cuando: ahora, hora: horaMadrid(ahora) };
  await Promise.all([
    env.DAN_KV.put(kReq, JSON.stringify({ pendiente: true, desde: ahora, consultas: [...(req?.consultas || []), consulta].slice(-10) }), { expirationTtl: PETICION_TTL_S }),
    env.DAN_KV.put(kLog, JSON.stringify([consulta, ...(log || [])].slice(0, 30)), { expirationTtl: 180 * 86400 }),
  ]);

  let agenda = null;
  const ag = await leerAgenda(env, new Date().toLocaleDateString("sv-SE", { timeZone: TZ }), 1).catch(() => null);
  if (ag?.ok) agenda = citasDe(ag, tecnico).map((c) => ({ titulo: c.titulo, cuando: c.todo_el_dia ? "todo el día" : `${c.inicio.slice(11)}-${c.fin.slice(11)}`, lugar: c.lugar }));

  return {
    resultado: {
      tecnico,
      ultima_ubicacion: last
        ? {
            hace_minutos: Math.round((ahora - last.ts) / 60000),
            hora: horaMadrid(last.ts),
            precision_metros: last.precision_m,
            bateria_movil: last.bateria,
            google_maps: `https://www.google.com/maps?q=${last.lat},${last.lng}`,
          }
        : null,
      sin_datos: last ? undefined : "No hay ubicación de este técnico: puede que no tenga instalada la app Android de DAN, que no haya dado permiso de ubicación o que tenga el móvil apagado o sin datos.",
      actualizacion_pedida: "Se ha pedido una ubicación actualizada a su móvil. Tarda 1-3 minutos; si quieren la posición nueva, que vuelvan a preguntar.",
      agenda_hoy: agenda,
      aviso: `Al técnico le llega un aviso de que ${user} ha consultado su ubicación.`,
    },
  };
}

export async function misConsultas(env, user) {
  const log = await consultasDe(env, user);
  return {
    resultado: {
      tecnico: user,
      consultas: log.map((c) => ({ quien: c.quien, fecha: new Date(c.cuando).toLocaleString("es-ES", { timeZone: TZ, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) })),
    },
  };
}
