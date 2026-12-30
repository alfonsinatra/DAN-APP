// Ahorro de coste (regla de Alfonso, 14-12-2026): Haiku por defecto para TODO.
// Sonnet solo si: se pide que piense bien / use toda su capacidad, se repite la pregunta, es un presupuesto / PRT / subcontrata
// (también confirmar uno), hay un PDF, o Haiku contesta que no puede (marca ESCALAR).

export const ESCALAR = "[[SONNET]]";

// Presupuestos (DAN, STEL PRT/PDT, subcontratas): siempre Sonnet
const PRESUPUESTO = /presupuest|subcontrat|\b(prt|pdt)\b|partida|margen|cuadro de precios|oferta econ[oó]mica/i;
// Si DAN estaba con un presupuesto (resumen, pidiendo precios o confirmación), se sigue en Sonnet
const CONTEXTO_PRESUPUESTO = /presupuest|subcontrat|\b(prt|pdt)\b|partida|margen|base imponible|¿lo genero/i;
// Se pide expresamente que piense más (por voz o escrito), en cualquier parte de la frase
export const DIFICIL = /consulta dif[ií]cil|pregunta dif[ií]cil|pi[eé]ns(a|alo|atelo) (bien|mejor|a fondo|despacio|con calma)|pi[eé]nsatelo|toda tu (capacidad|inteligencia)|m[aá]xima capacidad|a fondo|modo experto|esfu[eé]rzate|r[aá]zonalo|usa (la|el) (ia|modelo|inteligencia) (lista|potente|buen[ao]|complet[ao]|grande)|con (toda|m[aá]s) (la )?inteligencia/i;
// Quejas de que la respuesta no vale: la repregunta va al modelo potente
const QUEJA = /\b(no me (has|habéis) (contestado|respondido)|no es eso|eso no es (as[ií]|correcto|verdad)|no me sirve|est[aá] mal|incorrect[oa]|te has equivocado|no (lo )?entiendes|otra vez|rep[ií]te(lo)?|vuelve a (mirarlo|pensarlo|intentarlo)|no me convence)\b/i;
const palabras = (t) => new Set(String(t).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\[resumen[\s\S]*?\[fin del resumen\]/, "").match(/[a-z0-9ñ]{3,}/g) || []);
// ¿Repite la pregunta anterior? (casi las mismas palabras que su mensaje anterior)
export function repitePregunta(history) {
  const us = history.filter((m) => m.role === "user");
  if (us.length < 2) return false;
  const a = palabras(texto(us.at(-1).content)), b = palabras(texto(us.at(-2).content));
  if (a.size < 3 || b.size < 3) return false;
  let comun = 0; for (const w of a) if (b.has(w)) comun++;
  return comun / Math.min(a.size, b.size) >= 0.7;
}

const texto = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b.type === "text").map((b) => b.text).join(" ") : "");

// Devuelve { modelo: "haiku" | "sonnet", motivo }
export function elegirModelo(history, { pdf = false, dificil = false, partesSonnet = false } = {}) {
  if (dificil) return { modelo: "sonnet", motivo: "dificil" };
  if (pdf) return { modelo: "sonnet", motivo: "pdf" };
  const last = history[history.length - 1];
  const t = texto(last?.content);
  if (DIFICIL.test(t)) return { modelo: "sonnet", motivo: "dificil" };
  if (QUEJA.test(t) || repitePregunta(history)) return { modelo: "sonnet", motivo: "repetida" };
  if (PRESUPUESTO.test(t)) return { modelo: "sonnet", motivo: "presupuesto" };
  const prev = [...history].reverse().find((m) => m.role === "assistant");
  if (prev && CONTEXTO_PRESUPUESTO.test(texto(prev.content).slice(-800))) return { modelo: "sonnet", motivo: "presupuesto" };
  if (partesSonnet && /\bparte\b/i.test(t + " " + texto(prev?.content).slice(-400))) return { modelo: "sonnet", motivo: "parte" };
  return { modelo: "haiku", motivo: "normal" };
}

// Herramientas que Haiku no usa (presupuestos)
export const SOLO_SONNET = new Set(["crear_presupuesto", "convertir_subcontrata"]);
// Herramientas que solo leen: si Haiku las usó y aun así pide Sonnet, se puede repetir sin riesgo
export const SOLO_LECTURA = new Set(["web_search", "manuales", "historial_y_fichas", "consultar_agenda", "estadisticas", "localizar_tecnico", "consultas_de_mi_ubicacion"]);

export const INSTRUCCION_HAIKU = `\n\nIMPORTANTE: si para contestar necesitas hacer un presupuesto, un PRT o convertir una subcontrata, o la pregunta es una duda técnica muy difícil que no sabes resolver bien, NO lo intentes: responde solo con ${ESCALAR} y nada más (otro modelo lo hará).`;

// Historial: solo los últimos N mensajes enteros; lo anterior va como un resumen corto hecho en código
// (sin llamar a la IA) para no perder datos que ya dio el técnico (cliente, dirección...).
export function recortarHistorial(history, n = 4, maxResumen = 1500) {
  if (history.length <= n) return [...history];
  let inicio = history.length - n;
  if (history[inicio].role !== "user") inicio--; // que empiece por el técnico
  const viejos = history.slice(0, inicio);
  const recientes = history.slice(inicio).map((m) => ({ ...m }));
  // Un PDF (subcontrata) se conserva aunque sea antiguo: va pegado al primer mensaje que se manda
  const conPdf = viejos.filter((m) => Array.isArray(m.content) && m.content.some((b) => b.type === "document")).at(-1);
  const lineas = [];
  for (const m of viejos) {
    const t = texto(m.content).replace(/\s+/g, " ").trim();
    if (t) lineas.push(`${m.role === "user" ? "Técnico" : "DAN"}: ${t.slice(0, m.role === "user" ? 220 : 160)}`);
  }
  let resumen = lineas.join("\n");
  if (resumen.length > maxResumen) resumen = "…" + resumen.slice(-maxResumen);
  const cab = `[Resumen de lo hablado antes en esta conversación]\n${resumen}\n[Fin del resumen]\n\n`;
  const primero = recientes[0];
  const docs = conPdf ? conPdf.content.filter((b) => b.type === "document") : [];
  if (typeof primero.content === "string") primero.content = docs.length ? [...docs, { type: "text", text: cab + primero.content }] : cab + primero.content;
  else primero.content = [...docs, { type: "text", text: cab }, ...primero.content];
  return recientes;
}

// Caché del prompt: un punto en la última herramienta, otro en la parte fija del system
// y otro en el último bloque del último mensaje (se quita de los anteriores: máximo 4 puntos).
const CC = { type: "ephemeral" }; // 5 min: la conversación en curso
export const CC_1H = { type: "ephemeral", ttl: "1h" }; // 1 hora: herramientas y prompt fijo (lo comparte todo el equipo)
// Haiku (muchas consultas repartidas en el día): 1 hora. Sonnet (pocas, en ráfagas: un presupuesto son
// varios mensajes seguidos): 5 min, porque escribir la caché de 1 h cuesta el doble que la entrada.
export function conCache(params) {
  const p = { ...params };
  const fijo = /haiku/.test(p.model || "") ? CC_1H : CC;
  if (Array.isArray(p.tools) && p.tools.length) p.tools = p.tools.map((t, i) => (i === p.tools.length - 1 ? { ...t, cache_control: fijo } : t));
  if (Array.isArray(p.system)) p.system = p.system.map((b) => (b?.cache_control ? { ...b, cache_control: fijo } : b));
  if (Array.isArray(p.messages) && p.messages.length) {
    p.messages = p.messages.map((m, i) => {
      const ultimo = i === p.messages.length - 1;
      if (typeof m.content === "string") return ultimo && m.role === "user" ? { ...m, content: [{ type: "text", text: m.content, cache_control: CC }] } : m;
      if (!Array.isArray(m.content)) return m;
      const content = m.content.map((b) => { if (!b || !b.cache_control) return b; const { cache_control, ...r } = b; return r; });
      if (ultimo && m.role === "user") {
        for (let j = content.length - 1; j >= 0; j--) if (!["thinking", "redacted_thinking"].includes(content[j]?.type)) { content[j] = { ...content[j], cache_control: CC }; break; }
      }
      return { ...m, content };
    });
  }
  return p;
}

// Recorta resultados de herramientas muy largos (cada vuelta se vuelven a mandar enteros)
export function recortar(s, max = 12000) {
  s = String(s ?? "");
  return s.length > max ? s.slice(0, max) + " …(recortado)" : s;
}
