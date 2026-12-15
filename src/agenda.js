// Agenda por técnico: lee el Google Calendar de DOTICS (vía el Apps Script de google-drive/apps-script.gs)
// y asigna cada cita a un técnico según su color.

// colorId de Google Calendar -> técnico. Se puede cambiar sin tocar código con la variable
// COLORES_TECNICOS en Cloudflare, ej. "4:Mireya, 3:Julián, 5:Alfonso, 1:Pavlo, 10:Pavlo, 2:Sergio, 7:Vasyl"
// Colores de Google: 1 Lavanda, 2 Salvia, 3 Uva, 4 Flamenco, 5 Plátano, 6 Mandarina, 7 Pavo real,
// 8 Grafito, 9 Arándano, 10 Albahaca, 11 Tomate. "" = sin color (el del calendario).
// 6 (zanahoria/mandarina) = trabajos subcontratados
// 10 (verde lima) = Pavlo también (Alfonso, 15-12-2026); Sergio = 2 (verde esmeralda)
const COLORES_POR_DEFECTO = "4:Mireya, 3:Julián, 5:Alfonso, 1:Pavlo, 10:Pavlo, 2:Sergio, 7:Vasyl, 9:Cristina, 6:Subcontrata";
export const NOMBRE_COLOR = { 1: "lavanda", 2: "verde esmeralda", 3: "morado", 4: "rosa", 5: "amarillo", 6: "zanahoria", 7: "turquesa", 8: "gris", 9: "azul oscuro", 10: "verde lima", 11: "rojo" };

export function mapaColores(env) {
  const m = {};
  for (const par of String(env.COLORES_TECNICOS || COLORES_POR_DEFECTO).split(/[,;\n]+/)) {
    const [c, n] = par.split(/[:=]/).map((s) => (s || "").trim());
    if (c && n) m[c] = n;
  }
  return m;
}

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

const fechaMadrid = (d) => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" }); // AAAA-MM-DD
function sumarDias(iso, n) {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export async function leerAgenda(env, desde, dias) {
  if (!env.DRIVE_WEBHOOK_URL || !env.DRIVE_TOKEN) return { ok: false, motivo: "La agenda no está conectada (falta el script de Google en Cloudflare)." };
  const hasta = sumarDias(desde, dias);
  const key = `agenda:${desde}:${hasta}`;
  if (env.DAN_KV) {
    const c = await env.DAN_KV.get(key, "json").catch(() => null);
    if (c) return c;
  }
  try {
    const r = await fetch(env.DRIVE_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: env.DRIVE_TOKEN, tipo: "agenda", desde, hasta }),
      redirect: "follow",
    });
    const d = await r.json().catch(() => null);
    if (!d || !d.ok) {
      console.error("Agenda", r.status, d);
      const e = (d && d.error) || "";
      return { ok: false, motivo: /desconocido/i.test(e) ? "Hay que actualizar el script de Google para que lea el calendario." : `No se pudo leer el calendario (${e || r.status}).` };
    }
    const colores = mapaColores(env);
    const citas = (d.citas || []).map((c) => ({ ...c, tecnico: colores[c.color] || "" }));
    const out = { ok: true, desde, hasta, citas };
    if (env.DAN_KV) await env.DAN_KV.put(key, JSON.stringify(out), { expirationTtl: 300 }).catch(() => {});
    return out;
  } catch (e) {
    console.error("Agenda", e?.message);
    return { ok: false, motivo: "No se pudo conectar con Google Calendar." };
  }
}

// Filtra las citas de un técnico ("todos" = todas). Las de varios días cuentan en cada día que ocupan.
export function citasDe(agenda, tecnico) {
  const t = norm(tecnico);
  if (!t || t === "todos") return agenda.citas;
  return agenda.citas.filter((c) => norm(c.tecnico) === t);
}

function resumenCita(c) {
  const desc = String(c.descripcion || "")
    .replace(/This appointment has been added[\s\S]*?(<hr\/?>|Trello\s*<\/a>|Trello)/i, "")
    .replace(/\n{2,}/g, "\n").trim().slice(0, 500);
  return {
    titulo: c.titulo,
    tecnico: c.tecnico || "sin asignar",
    color: NOMBRE_COLOR[c.color] || "sin color",
    cuando: c.todo_el_dia ? (c.fin && sumarDias(c.inicio, 1) !== c.fin ? `del ${c.inicio} al ${sumarDias(c.fin, -1)}` : c.inicio) : `${c.inicio.replace("T", " ")} - ${c.fin.slice(11)}`,
    lugar: c.lugar,
    detalles: desc,
  };
}

// ---------- Herramienta para DAN ----------

export const TOOL_AGENDA = {
  name: "consultar_agenda",
  description:
    "Consulta la agenda de trabajos (Google Calendar de DOTICS). Cada cita está asignada a un técnico por su color. " +
    "Úsala cuando pregunten qué tienen hoy, mañana, esta semana, dónde tienen que ir, o qué tiene otro técnico.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["tecnico", "desde", "dias"],
    properties: {
      tecnico: { type: "string", description: "Nombre del técnico. Vacío = el técnico que pregunta. 'todos' = todas las citas, incluidas las sin asignar. 'Subcontrata' = trabajos subcontratados (color zanahoria)." },
      desde: { type: "string", description: "Fecha inicial AAAA-MM-DD (hoy si no dicen otra cosa)." },
      dias: { type: "integer", description: "Número de días a consultar, de 1 a 14 (1 = solo ese día; semana = 7)." },
    },
  },
};

export async function consultarAgenda(env, input, user) {
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(input?.desde || "") ? input.desde : fechaMadrid(new Date());
  const dias = Math.min(14, Math.max(1, parseInt(input?.dias, 10) || 1));
  const tecnico = (input?.tecnico || "").trim() || user;
  const ag = await leerAgenda(env, desde, dias);
  if (!ag.ok) return { error: ag.motivo };
  const lista = citasDe(ag, tecnico).map(resumenCita);
  const sinAsignar = norm(tecnico) === "todos" ? 0 : ag.citas.filter((c) => !c.tecnico).length;
  return {
    resultado: {
      tecnico,
      desde,
      hasta_sin_incluir: ag.hasta,
      citas: lista,
      citas_sin_tecnico_asignado: sinAsignar,
      nota: "Las citas sin técnico son las que no tienen color de técnico en el calendario.",
    },
  };
}

// Teléfono y dirección de la cita (de las citas de Trello/Placker: "TELÉFONO: ...", "DIRECCIÓN: ...", o el campo lugar)
export function datosContacto(c) {
  const d = String(c.descripcion || "");
  const campo = (re) => { const v = (d.match(re)?.[1] || "").split("\n")[0].trim(); return /^-\s/.test(v) ? "" : v; };
  const tel = (campo(/TEL[EÉ]FONO[^:\n]*:[ \t]*([^\n]*)/i).match(/\+?\d[\d\s.-]{7,}\d/) || [""])[0].replace(/[\s.-]/g, "");
  const dir = String(c.lugar || "").trim() || campo(/DIRECCI[OÓ]N[^:\n]*:[ \t]*([^\n]*)/i);
  const cliente = campo(/CLIENTE[^:\n]*:[ \t]*([^\n]*)/i);
  return { telefono: tel, direccion: dir.slice(0, 200), cliente: cliente.slice(0, 120) };
}

// ---------- Para la pantalla de inicio de la app ----------

export async function agendaHoy(env, user) {
  const hoy = fechaMadrid(new Date());
  const ag = await leerAgenda(env, hoy, 1);
  if (!ag.ok) return { ok: false, motivo: ag.motivo };
  const mias = citasDe(ag, user).map((c) => ({ titulo: c.titulo, cuando: c.todo_el_dia ? "" : c.inicio.slice(11), ...datosContacto(c) }));
  return { ok: true, fecha: hoy, citas: mias, sin_asignar: ag.citas.filter((c) => !c.tecnico).length };
}
