// Recordatorios privados por técnico. Se guardan en KV con la clave del técnico que ha iniciado sesión.
// Solo el propio técnico los ve y los cambia; el administrador (variable ADMINS, por defecto Alfonso)
// puede además CONSULTAR los de cualquiera. El técnico ve un aviso de ello.

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const clave = (user) => `rec:${norm(user)}`;
const hoyMadrid = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" });
const MAX = 100;
export const esAdmin = (env, user) => String(env.ADMINS || "Alfonso").split(/[,;]+/).map(norm).includes(norm(user));
export const AVISO_ADMIN = "Son privados: solo los ves tú y el administrador.";

async function cargar(env, user) {
  return (await env.DAN_KV.get(clave(user), "json").catch(() => null)) || [];
}
async function guardar(env, user, lista) {
  await env.DAN_KV.put(clave(user), JSON.stringify(lista.slice(-MAX)));
}

export const TOOL_RECORDATORIOS = {
  name: "recordatorios",
  description:
    "Recordatorios PRIVADOS del técnico que está hablando contigo (solo los ve él y el administrador). " +
    "Úsala cuando diga 'recuérdame...', pregunte qué recordatorios tiene, o quiera borrar o marcar uno como hecho. " +
    "Solo el administrador puede listar los de otro técnico (campo de_tecnico).",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["accion", "texto", "fecha", "hora", "id", "de_tecnico"],
    properties: {
      accion: { type: "string", enum: ["crear", "listar", "borrar", "hecho"] },
      texto: { type: "string", description: "crear: qué hay que recordar, breve (ej. 'Manicura'). Vacío en las demás acciones." },
      fecha: { type: "string", description: "crear: día AAAA-MM-DD, calculado a partir de la fecha de hoy ('el lunes' = el próximo lunes). Vacío si no hay día." },
      hora: { type: "string", description: "crear: hora HH:MM si la dice. Vacío si no." },
      id: { type: "string", description: "borrar/hecho: id del recordatorio (consulta antes con listar). Vacío en crear y listar." },
      de_tecnico: { type: "string", description: "Solo para listar y solo si quien pregunta es el administrador: nombre de otro técnico, o 'todos'. Vacío normalmente." },
    },
  },
};

export async function gestionarRecordatorios(env, input, user) {
  if (!env.DAN_KV) return { error: "Los recordatorios no están disponibles (falta el almacenamiento KV en Cloudflare)." };
  const acc = input?.accion;
  const otro = String(input?.de_tecnico || "").trim();
  if (otro && norm(otro) !== norm(user)) {
    if (acc !== "listar") return { error: "Solo se pueden crear, borrar o marcar los recordatorios propios." };
    if (!esAdmin(env, user)) return { error: "Los recordatorios de otros técnicos son privados. Solo el administrador puede consultarlos." };
    const nombres = norm(otro) === "todos" ? tecnicos(env) : [otro];
    const out = {};
    for (const n of nombres) out[n] = (await cargar(env, n)).filter((r) => !r.hecho);
    return { resultado: { consulta_de_administrador: true, pendientes_por_tecnico: out } };
  }
  const lista = await cargar(env, user);
  if (acc === "crear") {
    const texto = String(input.texto || "").trim().slice(0, 300);
    if (!texto) return { error: "Falta qué hay que recordar." };
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(input.fecha || "") ? input.fecha : "";
    const hora = /^\d{1,2}:\d{2}$/.test(input.hora || "") ? input.hora.padStart(5, "0") : "";
    const r = { id: crypto.randomUUID().slice(0, 8), texto, fecha, hora, creado: hoyMadrid(), hecho: false };
    lista.push(r);
    await guardar(env, user, lista);
    return { resultado: { guardado: r, nota: `${AVISO_ADMIN} Se le mostrará al abrir la app ese día.` } };
  }
  if (acc === "borrar" || acc === "hecho") {
    const i = lista.findIndex((r) => r.id === input.id);
    if (i < 0) return { error: "No encuentro ese recordatorio. Usa listar para ver los ids." };
    const [r] = acc === "borrar" ? lista.splice(i, 1) : [Object.assign(lista[i], { hecho: true })];
    await guardar(env, user, lista);
    return { resultado: { [acc === "borrar" ? "borrado" : "marcado_hecho"]: r } };
  }
  const pendientes = lista.filter((r) => !r.hecho).sort((a, b) => (a.fecha || "9999").localeCompare(b.fecha || "9999") || a.hora.localeCompare(b.hora));
  return { resultado: { hoy: hoyMadrid(), pendientes } };
}

// Nombres de los técnicos configurados en TECNICOS ("Nombre:codigo, ...")
function tecnicos(env) {
  return String(env.TECNICOS || "").split(/[,;\n]+/).map((p) => p.trim().split(/[:=\s]+/)[0]).filter(Boolean);
}

// Para la pantalla de inicio: pendientes de hoy o atrasados, y los que no tienen fecha
export async function recordatoriosHoy(env, user) {
  if (!env.DAN_KV) return [];
  const hoy = hoyMadrid();
  return (await cargar(env, user))
    .filter((r) => !r.hecho && (!r.fecha || r.fecha <= hoy))
    .sort((a, b) => (a.fecha || "").localeCompare(b.fecha || "") || a.hora.localeCompare(b.hora))
    .map(({ id, texto, fecha, hora }) => ({ id, texto, hora, atrasado: !!fecha && fecha < hoy }));
}

// Marcar como hecho desde la app (botón ✓)
export async function marcarHecho(env, user, id) {
  if (!env.DAN_KV) return false;
  const lista = await cargar(env, user);
  const r = lista.find((x) => x.id === id);
  if (!r) return false;
  r.hecho = true;
  await guardar(env, user, lista);
  return true;
}
