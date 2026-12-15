// 👥 Personal: altas, bajas y cambios de la plantilla desde DAN (sin tocar el secreto TECNICOS de Cloudflare).
// KV personal = { personas: [ { nombre, codigo, rol, empresa, colores:[n], ficha, carolina, vacaciones, idioma, email,
//                               activo, alta, baja, motivo_baja, codigo_desde } ], cambios: [ ... ] }
// Mientras no exista (nadie ha tocado nada), DAN funciona exactamente como antes con TECNICOS y las variables.
// En cuanto Alfonso o Sandra guardan algo, la lista se copia a KV con los MISMOS códigos y manda la de KV.
// Una baja quita el acceso al momento (se cierran sus sesiones) y deja de salir en listas, avisos y agenda,
// pero se conserva todo su historial (fichajes, partes, documentos, vacaciones). Se puede reactivar.
import { esAdmin } from "./recordatorios.js";
import { mapaColores, NOMBRE_COLOR } from "./agenda.js";
import { equipoCarolina } from "./leads.js";

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const lista = (v, def) => String(v ?? def).split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);
export const ROLES = { tecnico: "Técnico", oficina: "Oficina", rrhh: "RR. HH. y administración", ceo: "Dirección (CEO)" };
// Puesto de trabajo (lo que se ve junto al nombre y decide la barra de partida). Independiente de los permisos (rol).
export const PUESTOS = { ceo: "CEO", rrhh: "Administración y RR. HH.", planner: "Planner", calle: "Técnico de calle", almacen: "Almacén y soporte" };
const PUESTOS_SEMILLA = "Mireya:planner, Julián:planner, Cristina:almacen";
export function puestoDe(env, nombre) {
  const x = env._PERSONAL?.personas?.find((p) => norm(p.nombre) === norm(nombre));
  if (x?.puesto && PUESTOS[x.puesto]) return x.puesto;
  const sem = Object.fromEntries(lista(env.PUESTOS, PUESTOS_SEMILLA).map((p) => p.split(":").map((t) => t.trim())).filter((p) => p.length === 2).map(([n, q]) => [norm(n), q]));
  if (PUESTOS[sem[norm(nombre)]]) return sem[norm(nombre)];
  const rol = x?.rol || (lista(env.ADMINS, "Alfonso").map(norm).includes(norm(nombre)) ? "ceo" : lista(env.FICHAJE_OFICINA, "Sandra").map(norm).includes(norm(nombre)) ? "rrhh" : "tecnico");
  return { ceo: "ceo", rrhh: "rrhh", oficina: "planner" }[rol] || "calle";
}
const EMPRESAS = ["DOTICS", "NANS", "DOTICS y NANS"];
const IDIOMAS = ["es", "uk", "ru", "ro", "en"];

// Lista tal como está hoy en TECNICOS y las variables (semilla)
function desdeVariables(env) {
  const raw = String(env.TECNICOS || "").replace(/^["']|["']$/g, "");
  const pares = raw.split(/[,;\n]+/).map((p) => p.trim().match(/^(.+?)\s*[:=\s-]\s*([^\s:=-]+)$/)).filter(Boolean).map((m) => [m[1].trim(), m[2].trim()]);
  const admins = lista(env.ADMINS, "Alfonso").map(norm), oficina = lista(env.FICHAJE_OFICINA, "Sandra").map(norm), exentos = lista(env.FICHAJE_EXENTOS, "Sandra, Alfonso").map(norm);
  const carol = equipoCarolina(env).map(norm), col = mapaColores(env);
  return pares.map(([nombre, codigo]) => ({
    nombre, codigo, rol: admins.includes(norm(nombre)) ? "ceo" : oficina.includes(norm(nombre)) ? "rrhh" : "tecnico", empresa: "DOTICS",
    colores: Object.entries(col).filter(([, n]) => norm(n) === norm(nombre)).map(([c]) => +c), ficha: !exentos.includes(norm(nombre)), carolina: carol.includes(norm(nombre)),
    vacaciones: null, idioma: "es", email: "", activo: true, alta: null, baja: null,
  }));
}

let cache = null;
export async function leerPersonal(env, { fresco } = {}) {
  if (!env.DAN_KV) return null;
  if (!fresco && cache && Date.now() - cache.t < 5000) return cache.v;
  const v = await env.DAN_KV.get("personal", "json").catch(() => null);
  cache = { t: Date.now(), v }; return v;
}
async function guardarPersonal(env, p) { await env.DAN_KV.put("personal", JSON.stringify(p)); cache = { t: Date.now(), v: p }; }

// Devuelve un env en el que TECNICOS y los roles salen de la lista de personal (si ya existe en KV)
export async function conPersonal(env) {
  const p = await leerPersonal(env);
  if (!p?.personas?.length) return env;
  const act = p.personas.filter((x) => x.activo);
  const nom = (f) => act.filter(f).map((x) => x.nombre).join(", ");
  const colores = act.flatMap((x) => (x.colores || []).map((c) => `${c}:${x.nombre}`));
  return {
    ...env, _TECNICOS_SEMILLA: env.TECNICOS, _PERSONAL: p,
    TECNICOS: act.map((x) => `${x.nombre}:${x.codigo}`).join(", "),
    ADMINS: nom((x) => x.rol === "ceo") || env.ADMINS,
    FICHAJE_OFICINA: nom((x) => x.rol === "rrhh") || "-",
    FICHAJE_EXENTOS: nom((x) => !x.ficha) || "-",
    RRHH_EXENTOS: nom((x) => x.rol === "ceo") || "-",
    CAROLINA_EQUIPO: nom((x) => x.carolina) || "-",
    COLORES_TECNICOS: colores.length ? [...colores, "6:Subcontrata"].join(", ") : env.COLORES_TECNICOS,
  };
}
// Sesión anterior a un cambio de código → caducada
export function sesionValida(env, nombre, emitido) {
  const x = env._PERSONAL?.personas?.find((p) => p.nombre === nombre);
  return !x?.codigo_desde || emitido >= x.codigo_desde;
}

export const puedeGestionar = (env, user) => esAdmin(env, user) || lista(env.FICHAJE_OFICINA, "Sandra").map(norm).includes(norm(user));

export async function verPersonal(env, user) {
  if (!puedeGestionar(env, user)) return { error: "Solo la dirección y RR. HH." };
  const p = await leerPersonal(env, { fresco: true });
  const personas = p?.personas || desdeVariables(env);
  return { resultado: { personas: personas.map((x) => ({ ...x, puesto: puestoDe({ ...env, _PERSONAL: { personas } }, x.nombre) })), migrado: !!p, roles: ROLES, puestos: PUESTOS, empresas: EMPRESAS, colores: NOMBRE_COLOR, ocupados: Object.fromEntries(personas.filter((x) => x.activo).flatMap((x) => (x.colores || []).map((c) => [c, x.nombre]))), cambios: (p?.cambios || []).slice(0, 30) } };
}

function nuevoCodigo(personas) {
  const usados = new Set(personas.map((x) => String(x.codigo)));
  for (let i = 0; i < 200; i++) { const c = String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000)); if (!usados.has(c)) return c; }
  return String(Date.now()).slice(-6);
}

// Aplica un alta, baja, reactivación o cambio. b.accion: alta | baja | reactivar | editar
export async function cambiarPersonal(env, user, b = {}) {
  if (!puedeGestionar(env, user)) return { error: "Solo la dirección y RR. HH." };
  const admin = esAdmin(env, user);
  const p = (await leerPersonal(env, { fresco: true })) || { personas: desdeVariables(env), cambios: [] };
  const ps = p.personas; const ahora = new Date().toISOString();
  const buscar = (n) => ps.find((x) => norm(x.nombre) === norm(n));
  const acc = b.accion;
  let x, texto;
  if (acc === "alta") {
    const nombre = String(b.nombre || "").trim().replace(/[,;:=\n]/g, "").slice(0, 40);
    if (nombre.length < 2) return { error: "Falta el nombre." };
    if (buscar(nombre)) return { error: `Ya hay alguien llamado ${nombre}${buscar(nombre).activo ? "" : " (dado de baja: puedes reactivarlo)"}. Usa otro nombre, por ejemplo con la inicial del apellido.` };
    const rol = ROLES[b.rol] ? b.rol : "tecnico";
    if (rol === "ceo" && !admin) return { error: "Solo la dirección puede dar de alta a otro CEO." };
    const codigo = String(b.codigo || "").trim() || nuevoCodigo(ps);
    if (!/^[A-Za-z0-9]{4,12}$/.test(codigo)) return { error: "El código debe tener de 4 a 12 letras o números, sin espacios." };
    if (ps.some((y) => String(y.codigo) === codigo)) return { error: "Ese código ya lo usa otra persona (o alguien de baja). Elige otro." };
    x = { nombre, codigo, rol, empresa: EMPRESAS.includes(b.empresa) ? b.empresa : "DOTICS", colores: b.color ? [+b.color] : [], ficha: b.ficha ?? (rol === "tecnico" || rol === "oficina"),
      puesto: PUESTOS[b.puesto] && (b.puesto !== "ceo" || admin) ? b.puesto : ({ ceo: "ceo", rrhh: "rrhh", oficina: "planner" }[rol] || "calle"),
      carolina: !!b.carolina, vacaciones: +b.vacaciones > 0 ? +b.vacaciones : null, idioma: IDIOMAS.includes(b.idioma) ? b.idioma : "es", email: String(b.email || "").trim().slice(0, 120), activo: true, alta: ahora, baja: null };
    ps.push(x); texto = `Alta de ${nombre} (${ROLES[rol]}). Su código de acceso es ${codigo}.`;
  } else {
    x = buscar(b.nombre); if (!x) return { error: `No encuentro a «${b.nombre}» en el personal.` };
    if (x.rol === "ceo" && !admin) return { error: "Solo la dirección puede cambiar a un CEO." };
    if (acc === "baja") {
      if (!x.activo) return { error: `${x.nombre} ya está de baja.` };
      if (norm(x.nombre) === norm(user)) return { error: "No puedes darte de baja a ti mismo." };
      if (x.rol === "ceo" && ps.filter((y) => y.activo && y.rol === "ceo").length < 2) return { error: "Tiene que quedar al menos un CEO activo." };
      Object.assign(x, { activo: false, baja: b.fecha && /^\d{4}-\d{2}-\d{2}$/.test(b.fecha) ? b.fecha : ahora.slice(0, 10), motivo_baja: String(b.motivo || "").slice(0, 200) });
      texto = `Baja de ${x.nombre}. Ya no puede entrar en DAN; su historial se conserva.`;
    } else if (acc === "reactivar") {
      if (x.activo) return { error: `${x.nombre} ya está activo.` };
      Object.assign(x, { activo: true, baja: null, motivo_baja: "", reactivado: ahora }); texto = `${x.nombre} vuelve a estar de alta con su código ${x.codigo}.`;
    } else if (acc === "editar") {
      const antes = JSON.stringify(x); const codAntes = x.codigo;
      if (b.rol && ROLES[b.rol]) { if (b.rol === "ceo" && !admin) return { error: "Solo la dirección puede nombrar CEO." }; x.rol = b.rol; }
      if (b.codigo != null && String(b.codigo).trim() && String(b.codigo).trim() !== String(x.codigo)) {
        const c = String(b.codigo).trim();
        if (!/^[A-Za-z0-9]{4,12}$/.test(c)) return { error: "El código debe tener de 4 a 12 letras o números." };
        if (ps.some((y) => y !== x && String(y.codigo) === c)) return { error: "Ese código ya lo usa otra persona." };
        x.codigo = c; x.codigo_desde = Date.now();
      }
      if (b.nuevo_codigo) { x.codigo = nuevoCodigo(ps); x.codigo_desde = Date.now(); }
      if (EMPRESAS.includes(b.empresa)) x.empresa = b.empresa;
      if (PUESTOS[b.puesto] && (b.puesto !== "ceo" || admin)) x.puesto = b.puesto;
      if (b.color !== undefined) x.colores = b.color ? [+b.color] : [];
      for (const k of ["ficha", "carolina"]) if (typeof b[k] === "boolean") x[k] = b[k];
      if (b.vacaciones !== undefined) x.vacaciones = +b.vacaciones > 0 ? +b.vacaciones : null;
      if (IDIOMAS.includes(b.idioma)) x.idioma = b.idioma;
      if (b.email !== undefined) x.email = String(b.email || "").trim().slice(0, 120);
      if (JSON.stringify(x) === antes) return { error: "No hay cambios." };
      texto = `Datos de ${x.nombre} actualizados${x.codigo !== codAntes ? `. Nuevo código: ${x.codigo} (se le cierra la sesión y entra con el nuevo)` : ""}.`;
    } else return { error: "Acción desconocida." };
  }
  if (!ps.some((y) => y.activo && y.rol === "ceo")) return { error: "Tiene que quedar al menos un CEO activo." };
  p.cambios = [{ cuando: ahora, por: user, accion: acc, nombre: x.nombre }, ...(p.cambios || [])].slice(0, 200);
  await guardarPersonal(env, p);
  // Efectos: idioma, vacaciones del año y ficha documental
  if (acc === "alta" || acc === "editar") {
    const kp = `pref:${x.nombre.toLowerCase()}`; const pref = (await env.DAN_KV.get(kp, "json")) || {};
    if (pref.idioma !== x.idioma) { pref.idioma = x.idioma; await env.DAN_KV.put(kp, JSON.stringify(pref)); }
    if (x.vacaciones) {
      const anio = new Date().toISOString().slice(0, 4); const c = (await env.DAN_KV.get("rrhh:config", "json")) || {};
      c.personas = c.personas || {}; c.personas[anio] = c.personas[anio] || {}; c.personas[anio][x.nombre] = { ...(c.personas[anio][x.nombre] || {}), vacaciones: x.vacaciones };
      await env.DAN_KV.put("rrhh:config", JSON.stringify(c)); (await import("./rrhh.js")).olvidarCfgReciente();
    }
  }
  if (acc === "alta" && b.cae && x.rol !== "ceo") {
    const c = await env.DAN_KV.get("cae:config", "json");
    if (c?.trabajadores && !c.trabajadores.some((w) => norm(w) === norm(x.nombre))) { c.trabajadores.push(x.nombre); await env.DAN_KV.put("cae:config", JSON.stringify(c)); }
  }
  if ((acc === "baja") ) {
    const c = await env.DAN_KV.get("cae:config", "json");
    if (c?.trabajadores?.some((w) => norm(w) === norm(x.nombre))) { c.trabajadores = c.trabajadores.filter((w) => norm(w) !== norm(x.nombre)); await env.DAN_KV.put("cae:config", JSON.stringify(c)); }
  }
  return { resultado: { texto, persona: x } };
}

// Por voz: primero se prepara (resumen) y solo se aplica con "confirmar" en un turno posterior
export const TOOL_PERSONAL = {
  name: "personal",
  description: "Altas, bajas y cambios del personal (solo dirección y RR. HH.). accion 'listar'; 'preparar' con cambio = {accion: alta|baja|reactivar|editar, nombre, rol (tecnico, oficina, rrhh, ceo), puesto (ceo, rrhh, planner, calle, almacen: lo que se ve junto al nombre y decide su barra de partida), codigo (opcional; si no, se genera), empresa (DOTICS, NANS, DOTICS y NANS), color (número de color de Calendar), ficha (bool), carolina (bool), vacaciones, idioma (es, uk, ru, ro, en), email, motivo, fecha}: NO aplica nada, devuelve el resumen para leérselo y preguntar «¿Lo confirmo?». " +
    "'confirmar' con id: aplica lo preparado, SOLO si la persona ha dicho que sí en su último mensaje. 'cancelar' descarta lo preparado.",
  input_schema: { type: "object", properties: { accion: { type: "string", enum: ["listar", "preparar", "confirmar", "cancelar"] }, id: { type: "string" }, cambio: { type: "object" } }, required: ["accion"] },
};
export async function personalTool(env, input = {}, user) {
  if (!env.DAN_KV) return { error: "No disponible." };
  if (!puedeGestionar(env, user)) return { error: "Las altas y bajas solo las hacen la dirección y RR. HH." };
  const kp = `personal:pendiente:${norm(user)}`;
  if (input.accion === "listar") { const v = await verPersonal(env, user); return { resultado: v.resultado.personas.map((x) => ({ nombre: x.nombre, rol: ROLES[x.rol], puesto: PUESTOS[x.puesto], empresa: x.empresa, activo: x.activo, baja: x.baja, ficha: x.ficha })) }; }
  if (input.accion === "cancelar") { await env.DAN_KV.delete(kp); return { resultado: "Descartado, no he cambiado nada." }; }
  if (input.accion === "preparar") {
    const c = input.cambio || {}; if (!["alta", "baja", "reactivar", "editar"].includes(c.accion)) return { error: "¿Alta, baja, reactivar o editar?" };
    if (!c.nombre) return { error: "¿De quién?" };
    const v = (await verPersonal(env, user)).resultado;
    const ex = v.personas.find((x) => norm(x.nombre) === norm(c.nombre));
    if (c.accion === "alta" && ex) return { error: `Ya existe ${ex.nombre}${ex.activo ? "" : " (de baja: se puede reactivar)"}.` };
    if (c.accion !== "alta" && !ex) return { error: `No encuentro a «${c.nombre}».` };
    const id = crypto.randomUUID().slice(0, 6);
    await env.DAN_KV.put(kp, JSON.stringify({ id, cambio: c, cuando: Date.now() }), { expirationTtl: 1800 });
    const r = c.accion === "alta" ? `Alta de ${c.nombre} como ${ROLES[c.rol] || "Técnico"} en ${c.empresa || "DOTICS"}${c.color ? `, color ${NOMBRE_COLOR[c.color] || c.color}` : ""}, ${c.ficha === false ? "no ficha" : "ficha"}, ${c.vacaciones || 22} días de vacaciones, idioma ${c.idioma || "es"}${c.codigo ? `, código ${c.codigo}` : ", código generado al confirmar"}.`
      : c.accion === "baja" ? `Baja de ${ex.nombre} (${ROLES[ex.rol]})${c.fecha ? ` con fecha ${c.fecha}` : " con fecha de hoy"}: perderá el acceso al momento; se conserva su historial.`
      : c.accion === "reactivar" ? `Reactivar a ${ex.nombre} con su código de antes.` : `Cambiar datos de ${ex.nombre}: ${JSON.stringify(Object.fromEntries(Object.entries(c).filter(([k]) => !["accion", "nombre"].includes(k))))}.`;
    return { resultado: { id, resumen: r, pregunta: "Léele el resumen y pregunta si lo confirma. No llames a 'confirmar' hasta que diga que sí." } };
  }
  if (input.accion === "confirmar") {
    const pend = await env.DAN_KV.get(kp, "json");
    if (!pend || (input.id && pend.id !== input.id)) return { error: "No hay ningún cambio preparado (o ha caducado). Prepáralo de nuevo." };
    if (Date.now() - pend.cuando < 3000) return { error: "Primero léele el resumen y espera a que diga que sí." };
    await env.DAN_KV.delete(kp);
    return await cambiarPersonal(env, user, pend.cambio);
  }
  return { error: "Acción desconocida." };
}

// Cambio de colores pedido por Alfonso (15-12-2026): el verde lima (10) también es de Pavlo (antes estaba en
// Sergio, que sigue con el 2). Se aplica una vez a la lista de personal guardada (KV personal:mig:lima).
export async function migrarColorLima(env) {
  if (!env.DAN_KV || (await env.DAN_KV.get("personal:mig:lima"))) return;
  const p = await leerPersonal(env, { fresco: true });
  if (p?.personas?.length) {
    const pav = p.personas.find((x) => /^pa(v|b)lo$/i.test(norm(x.nombre)));
    if (!pav) return; // aún no está: se intenta en la próxima vuelta
    for (const x of p.personas) if (x !== pav && (x.colores || []).includes(10)) x.colores = x.colores.filter((c) => c !== 10);
    pav.colores = [...new Set([...(pav.colores || []), 10])];
    p.cambios = [{ cuando: new Date().toISOString(), por: "DAN (pedido por Alfonso)", accion: "color verde lima añadido", nombre: pav.nombre }, ...(p.cambios || [])].slice(0, 200);
    await guardarPersonal(env, p);
  }
  await env.DAN_KV.put("personal:mig:lima", "1");
}
