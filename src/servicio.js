// Historial por cliente/dirección, averías repetidas, errores frecuentes por equipo,
// fichas de instalación (marca, modelo, garantía, mantenimientos) y mantenimientos pendientes.
// Los partes se leen del registro mensual reg:parte:AAAA-MM (ceo.js). Las fichas van en la clave KV "fichas".

const TZ = "Europe/Madrid";
export const hoyMadrid = () => new Date().toLocaleDateString("sv-SE", { timeZone: TZ });
export const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9ñ ]+/g, " ").replace(/\s+/g, " ").trim();
const VACIAS = new Set(["calle", "c", "cl", "avda", "avenida", "av", "plaza", "pza", "pl", "paseo", "po", "camino", "ctra", "carretera", "de", "del", "la", "el", "los", "las", "n", "no", "num", "numero", "s", "sn", "nave", "local", "bajo", "y"]);
// Clave de dirección comparable: sin tipo de vía, artículos ni signos ("C/ Severo Ochoa, 4" == "calle severo ochoa 4")
export const claveDir = (dir, loc) => norm(`${dir || ""} ${loc || ""}`).split(" ").filter((w) => w && !VACIAS.has(w)).join(" ");
const diasEntre = (a, b) => Math.round((new Date(b + "T12:00:00Z") - new Date(a + "T12:00:00Z")) / 86400000);
const sumarMeses = (iso, m) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCMonth(d.getUTCMonth() + Number(m || 0)); return d.toISOString().slice(0, 10); };

function mesesAtras(n) {
  const out = [];
  const d = new Date(hoyMadrid() + "T12:00:00Z");
  for (let i = 0; i < n; i++) { out.push(d.toISOString().slice(0, 7)); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); }
  return out;
}
export async function partesUltimosMeses(env, n = 24) {
  if (!env.DAN_KV) return [];
  const listas = await Promise.all(mesesAtras(n).map((m) => env.DAN_KV.get(`reg:parte:${m}`, "json").catch(() => null)));
  return listas.flatMap((l) => l || []);
}
// Solo lo técnico: el coste de material es interno (administrador)
const fmtParte = (p) => ({ numero: p.numero, fecha: p.fecha, cliente: p.cliente, direccion: [p.direccion, p.localidad].filter(Boolean).join(", "), equipo: p.equipo,
  tipo: p.tipo, estado: p.estado, averia: p.averia || "", trabajo: p.trabajo || "", tecnicos: (p.tecnicos || []).join(", ") });

// ¿Este cliente/dirección ha tenido partes recientes? (aviso de avería repetida)
export async function averiaRepetida(env, parte, dias = 90) {
  const partes = await partesUltimosMeses(env, 4);
  const k = claveDir(parte.direccion_servicio, parte.localidad);
  const c = norm(parte.cliente), l = norm(parte.localidad);
  const hoy = hoyMadrid();
  const previos = partes.filter((p) => diasEntre(p.fecha, hoy) <= dias &&
    ((k && claveDir(p.direccion, p.localidad) === k) || (c && norm(p.cliente) === c && (!l || norm(p.localidad) === l))));
  return previos.sort((a, b) => (a.fecha < b.fecha ? 1 : -1)).slice(0, 5).map((p) => ({ ...fmtParte(p), hace_dias: diasEntre(p.fecha, hoy) }));
}

// ---------- Fichas de instalación ----------

async function leerFichas(env) { return (await env.DAN_KV.get("fichas", "json").catch(() => null)) || []; }
async function guardarFichas(env, l) { await env.DAN_KV.put("fichas", JSON.stringify(l)); }
const garantiaMeses = (env) => Number(env.GARANTIA_MESES) || 36;
const mantMeses = (env) => Number(env.MANT_MESES) || 12;

function fmtFicha(f, env) {
  const hoy = hoyMadrid();
  const finGarantia = f.fecha_instalacion ? sumarMeses(f.fecha_instalacion, f.garantia_meses ?? garantiaMeses(env)) : "";
  const base = f.ultimo_mantenimiento || f.fecha_instalacion;
  const proximo = base && (f.mant_meses ?? mantMeses(env)) > 0 ? sumarMeses(base, f.mant_meses ?? mantMeses(env)) : "";
  return { ...f, fin_garantia: finGarantia, en_garantia: finGarantia ? finGarantia >= hoy : null, proximo_mantenimiento: proximo,
    mantenimiento_vencido: proximo ? proximo < hoy : false };
}

export async function buscarFichas(env, texto) {
  const t = norm(texto);
  const k = claveDir(texto, "");
  return (await leerFichas(env)).filter((f) => !t || norm([f.cliente, f.direccion, f.localidad, f.equipo, f.marca, f.modelo].join(" ")).includes(t) ||
    (k && claveDir(f.direccion, f.localidad).includes(k))).map((f) => fmtFicha(f, env));
}

export async function guardarFicha(env, d, user) {
  if (!String(d.cliente || "").trim() || !String(d.direccion || "").trim()) return { error: "Para la ficha hacen falta al menos el cliente y la dirección." };
  const lista = await leerFichas(env);
  const k = claveDir(d.direccion, d.localidad);
  const eq = norm(d.equipo || `${d.marca || ""} ${d.modelo || ""}`);
  let f = d.id ? lista.find((x) => x.id === d.id) : lista.find((x) => claveDir(x.direccion, x.localidad) === k && (!eq || norm(x.equipo) === eq));
  if (!f) { f = { id: crypto.randomUUID().slice(0, 8), creado_por: user, creado: hoyMadrid() }; lista.push(f); }
  for (const c of ["cliente", "direccion", "localidad", "equipo", "marca", "modelo", "fecha_instalacion", "ultimo_mantenimiento", "notas", "contacto"]) {
    if (d[c] !== undefined && d[c] !== null && String(d[c]).trim() !== "") f[c] = String(d[c]).trim().slice(0, 300);
  }
  for (const c of ["garantia_meses", "mant_meses"]) if (d[c] !== undefined && d[c] !== null && d[c] !== "" && Number.isFinite(Number(d[c]))) f[c] = Number(d[c]);
  f.actualizado = hoyMadrid();
  await guardarFichas(env, lista);
  return { resultado: fmtFicha(f, env) };
}

// Al terminar un parte: una instalación crea/actualiza la ficha; un mantenimiento apunta la fecha
export async function fichaDesdeParte(env, p) {
  if (!env.DAN_KV || !p) return;
  const tipo = String(p.tipo || "");
  const lista = await leerFichas(env);
  const k = claveDir(p.direccion, p.localidad);
  const delSitio = lista.filter((x) => claveDir(x.direccion, x.localidad) === k);
  if (tipo === "Instalación") {
    await guardarFicha(env, { cliente: p.cliente, direccion: p.direccion, localidad: p.localidad, equipo: p.equipo, fecha_instalacion: p.fecha,
      notas: `Instalado según parte ${p.numero}` }, p.enviado_por);
  } else if (tipo === "Mantenimiento" && delSitio.length) {
    const eq = norm(p.equipo);
    const objetivo = delSitio.filter((x) => !eq || norm(x.equipo).includes(eq) || eq.includes(norm(x.equipo)));
    for (const f of objetivo.length ? objetivo : delSitio) { f.ultimo_mantenimiento = p.fecha; f.actualizado = p.fecha; }
    await guardarFichas(env, lista);
  }
}

export async function mantenimientosPendientes(env, dias = 30) {
  const lim = new Date(Date.now() + dias * 86400000).toLocaleDateString("sv-SE", { timeZone: TZ });
  return (await leerFichas(env)).map((f) => fmtFicha(f, env)).filter((f) => f.proximo_mantenimiento && f.proximo_mantenimiento <= lim)
    .sort((a, b) => (a.proximo_mantenimiento < b.proximo_mantenimiento ? -1 : 1));
}

export async function todasLasFichas(env) { return env.DAN_KV ? leerFichas(env) : []; }

// ---------- Herramienta para DAN ----------

export const TOOL_HISTORIAL = {
  name: "historial_y_fichas",
  description:
    "Historial de trabajos y fichas de instalación. Acciones: " +
    "historial (partes anteriores de un cliente, dirección o localidad: qué se hizo y cuándo); " +
    "averias_equipo (averías y soluciones que ya hemos visto en un equipo o modelo, ej. 'FAAC 844', para diagnosticar más rápido); " +
    "ficha (ficha de instalación de un cliente o dirección: marca, modelo, fecha de instalación, garantía y próximo mantenimiento); " +
    "guardar_ficha (crear o corregir una ficha con lo que diga el técnico); " +
    "mantenimientos (instalaciones con el mantenimiento vencido o que vence pronto).",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["accion", "buscar"],
    properties: {
      accion: { type: "string", enum: ["historial", "averias_equipo", "ficha", "guardar_ficha", "mantenimientos"] },
      buscar: { type: "string", description: "Cliente, dirección, localidad o equipo/modelo a buscar. Vacío en mantenimientos." },
      ficha: {
        type: "object",
        description: "Solo para guardar_ficha. Deja fuera lo que no se sepa.",
        properties: {
          id: { type: "string", description: "Id de una ficha existente para corregirla" },
          cliente: { type: "string" }, direccion: { type: "string" }, localidad: { type: "string" }, contacto: { type: "string" },
          equipo: { type: "string", description: "Tipo de puerta o instalación, ej. 'Corredera 6 m'" },
          marca: { type: "string" }, modelo: { type: "string" },
          fecha_instalacion: { type: "string", description: "AAAA-MM-DD" },
          ultimo_mantenimiento: { type: "string", description: "AAAA-MM-DD" },
          garantia_meses: { type: "number" }, mant_meses: { type: "number", description: "Cada cuántos meses toca mantenimiento (0 = sin contrato)" },
          notas: { type: "string" },
        },
      },
    },
  },
};

export async function historialTool(env, input, user) {
  if (!env.DAN_KV) return { error: "No disponible (falta KV)." };
  const accion = input?.accion;
  const q = String(input?.buscar || "").trim();
  if (accion === "guardar_ficha") return guardarFicha(env, input.ficha || {}, user);
  if (accion === "mantenimientos") {
    const l = await mantenimientosPendientes(env, 30);
    return { resultado: { n: l.length, mantenimientos: l.slice(0, 30), nota: `Próximo mantenimiento = último (o instalación) + ${mantMeses(env)} meses salvo que la ficha diga otra cosa.` } };
  }
  if (accion === "ficha") {
    const l = await buscarFichas(env, q);
    return { resultado: { n: l.length, fichas: l.slice(0, 10), ...(l.length ? {} : { nota: "No hay ficha. Se crean solas con los partes de instalación, o con guardar_ficha." }) } };
  }
  if (!q) return { error: "Dime qué cliente, dirección o equipo buscar." };
  const partes = await partesUltimosMeses(env, 24);
  const t = norm(q), k = claveDir(q, "");
  if (accion === "averias_equipo") {
    const palabras = t.split(" ").filter((w) => w.length > 1);
    const l = partes.filter((p) => palabras.every((w) => norm(p.equipo + " " + p.averia).includes(w)));
    return { resultado: { equipo: q, casos: l.length, casos_recientes: l.slice(-25).reverse().map((p) => ({ fecha: p.fecha, equipo: p.equipo, averia: p.averia, solucion: p.trabajo })),
      nota: "Casos sacados de nuestros propios partes. Agrupa las averías que se repiten y di qué solución funcionó." } };
  }
  const l = partes.filter((p) => norm([p.cliente, p.localidad, p.equipo].join(" ")).includes(t) || (k && claveDir(p.direccion, p.localidad).includes(k)));
  const fichas = await buscarFichas(env, q);
  return { resultado: { buscar: q, partes: l.length, ultimos: l.sort((a, b) => (a.fecha < b.fecha ? 1 : -1)).slice(0, 15).map(fmtParte), fichas: fichas.slice(0, 5),
    nota: "Solo incluye partes hechos con DAN." } };
}
