// Registro de consultas a DAN por persona (solo lo ve la Dirección), para controlar el gasto.
// Guarda texto (recortado), tema, modelo y coste de cada consulta desde la fecha de aviso a los
// trabajadores (var CONSULTAS_DESDE, por defecto 2026-12-14, cuando Alfonso lo comunica por escrito).
// Se conservan 12 meses (TTL en KV) y luego se borran solos. KV consultas:AAAA-MM:<usuario>.
import { costeUSD } from "./estadisticas.js";

const TZ = "Europe/Madrid";
const hoy = () => new Date().toLocaleDateString("sv-SE", { timeZone: TZ });
export const desdeRegistro = (env) => (/^\d{4}-\d{2}-\d{2}$/.test(env.CONSULTAS_DESDE || "") ? env.CONSULTAS_DESDE : "2026-12-14");
export const MESES_CONSERVACION = 12;
const TTL = 60 * 60 * 24 * 372; // 12 meses y unos días

// Tema: por la herramienta que usó DAN y, si no usó ninguna, por palabras de la pregunta
const POR_HERRAMIENTA = { crear_presupuesto: "Presupuestos", convertir_subcontrata: "Presupuestos", preparar_parte: "Partes", averias: "Averías", consultar_agenda: "Agenda", fichaje: "Fichajes", vacaciones: "Vacaciones y permisos", gastos: "Gastos", recordatorios: "Recordatorios", localizar_tecnico: "Equipo y ubicación", historial_y_fichas: "Historial de clientes", manuales: "Dudas técnicas", web_search: "Dudas técnicas", musica: "Música", correo: "Correo", estadisticas: "Dirección y datos", datos_empresa: "Dirección y datos", carolina: "Carolina (clientes)", documentacion: "Plataformas CAE", personal: "Personal" };
const POR_TEXTO = [
  [/presupuest|subcontrat|partida|precio/i, "Presupuestos"], [/\bparte\b/i, "Partes"], [/aver[ií]a/i, "Averías"],
  [/fich/i, "Fichajes"], [/vacacion|permiso|\bbaja\b/i, "Vacaciones y permisos"], [/agenda|qu[eé] tengo/i, "Agenda"], [/gasto|ticket/i, "Gastos"],
  [/faac|clemsa|motor|cuadro|fotoc|placa|programa|no (abre|cierra|funciona)|error|cable|final de carrera|puerta|barrera|automatism/i, "Dudas técnicas"],
  [/m[uú]sica|canci|spotify/i, "Música"], [/correo|mail/i, "Correo"], [/^\s*(hola|buenas|gracias|vale|ok)\b/i, "Saludos y confirmaciones"],
];
export function temaDe(texto, herramientas = {}) {
  for (const h of Object.keys(herramientas)) if (POR_HERRAMIENTA[h]) return POR_HERRAMIENTA[h];
  for (const [re, t] of POR_TEXTO) if (re.test(texto || "")) return t;
  return "Otras consultas";
}

export async function registrarConsulta(env, user, { texto, uso, modelo, foto = false, pdf = false, coste }) {
  if (!env.DAN_KV || !user) return;
  const f = hoy();
  if (f < desdeRegistro(env)) return;
  const k = `consultas:${f.slice(0, 7)}:${user}`;
  const l = (await env.DAN_KV.get(k, "json").catch(() => null)) || [];
  l.push({ ts: new Date().toISOString(), t: String(texto || "").replace(/\s+/g, " ").trim().slice(0, 300), tema: temaDe(texto, uso?.herramientas), m: /haiku/.test(modelo || "") ? "rápido" : "completo",
    c: Math.round((typeof coste === "number" ? coste : costeUSD(uso?.tokens, uso?.busquedas_web)) * 10000) / 10000, ...(foto ? { foto: 1 } : {}), ...(pdf ? { pdf: 1 } : {}) });
  await env.DAN_KV.put(k, JSON.stringify(l.slice(-2000)), { expirationTtl: TTL });
}

// Informe del mes: por persona, nº de consultas, coste, temas y la lista de preguntas
export async function informeConsultas(env, mes) {
  mes = /^\d{4}-\d{2}$/.test(mes || "") ? mes : hoy().slice(0, 7);
  const lst = await env.DAN_KV.list({ prefix: `consultas:${mes}:` });
  const personas = [];
  for (const key of lst.keys) {
    const user = key.name.slice(`consultas:${mes}:`.length);
    const l = (await env.DAN_KV.get(key.name, "json").catch(() => null)) || [];
    const temas = {}; for (const x of l) temas[x.tema] = (temas[x.tema] || 0) + 1;
    const coste = l.reduce((a, x) => a + (x.c || 0), 0);
    personas.push({ user, consultas: l.length, coste_usd: Math.round(coste * 1000) / 1000, coste_medio_cent: l.length ? Math.round((coste / l.length) * 1000) / 10 : 0,
      rapidas: l.filter((x) => x.m === "rápido").length, fotos: l.filter((x) => x.foto).length,
      temas: Object.entries(temas).sort((a, b) => b[1] - a[1]).map(([tema, n]) => ({ tema, n })), lista: l.slice().reverse() });
  }
  personas.sort((a, b) => b.coste_usd - a.coste_usd);
  const temas = {}; for (const p of personas) for (const t of p.temas) temas[t.tema] = (temas[t.tema] || 0) + t.n;
  return { mes, desde: desdeRegistro(env), conservacion_meses: MESES_CONSERVACION, total: personas.reduce((a, p) => a + p.consultas, 0),
    coste_usd: Math.round(personas.reduce((a, p) => a + p.coste_usd, 0) * 1000) / 1000, temas: Object.entries(temas).sort((a, b) => b[1] - a[1]).map(([tema, n]) => ({ tema, n })), personas };
}

// CSV (para adjuntar al informe mensual)
export function csvConsultas(inf) {
  const q = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
  const filas = [["Fecha", "Hora", "Persona", "Tema", "Modo", "Coste (USD)", "Pregunta"].map(q).join(";")];
  for (const p of inf.personas) for (const x of p.lista.slice().reverse()) {
    const d = new Date(x.ts);
    filas.push([d.toLocaleDateString("es-ES", { timeZone: TZ }), d.toLocaleTimeString("es-ES", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }), p.user, x.tema, x.m, String(x.c).replace(".", ","), x.t].map(q).join(";"));
  }
  return "﻿" + filas.join("\r\n");
}
