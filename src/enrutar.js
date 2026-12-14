// Ahorro de coste: qué consultas puede contestar el modelo barato (Haiku) y caché del prompt.
// Regla: solo lo sencillo y de datos va a Haiku; presupuestos, partes, subcontratas, fotos, PDF,
// dudas técnicas, correo y todo lo que no esté claro sigue en Sonnet. Haiku puede devolver la
// consulta a Sonnet con la marca ESCALAR si ve que no puede.

export const ESCALAR = "[[SONNET]]";

// Lo que nunca va a Haiku (aunque también parezca sencillo)
const COMPLEJO = /presupuest|subcontrat|\bpartes?\b|partida|margen|cuadro|placa|fotoc[eé]lula|motor|final(es)? de carrera|encoder|program|error|\bno (abre|cierra|funciona|va|arranca|para)\b|falla|fallo|pita|parpade|manual|esquema|conect(o|ar)|cablea|configur|ajust|\bc[oó]mo (se|hago|hacer|puedo|conecto|cambio|pongo)\b|\bpor qu[eé]\b|ley|convenio|legal|correo|e-?mail|\bmail\b|redact|carta|contrato|buscar? en internet|precio|cu[aá]nto cuesta|tarifa|factura|foto|imagen|pdf|cliente nuevo|instalaci[oó]n nueva|estelorder|stelorder|\bstel\b|\b(prt|pdt|abt|fac)\b|albar[aá]n|pedido de trabajo|cat[aá]logo/i;

// Intenciones sencillas (datos y gestiones con herramienta)
const SENCILLO = /fich(o|ar|aje|ajes)|\b(entrada|salida)\b|vacaciones|d[ií]as (libres|que me quedan)|permiso|\bbaja\b|qu[eé] tengo (hoy|mañana)|mi d[ií]a|agenda|recordatorio|recu[eé]rdame|ap[uú]ntame|d[oó]nde est[aá]|localiza|por d[oó]nde (anda|va)|ubicaci[oó]n|aver[ií]as?\b|en curso|ya no voy|voy de camino|estad[ií]stic|cu[aá]nt[oa]s|horas|gastos?|ticket|monedero|saldo|carolina|avisos|m[uú]sica|canci[oó]n|spotify|\bpon (a|el|la|una|un|m[uú]sica|algo)\b|p[aá]ra(la)? (la )?m[uú]sica|siguiente|volumen|mantenimientos?|encuestas?|reseñas?|personal|plantilla|documentos? (caduca|que caducan)|caducan|plataformas|qu[eé] hora|qu[eé] d[ií]a|gracias|vale|ok|perfecto|de acuerdo|s[ií],? (adelante|confirma|vale|hazlo|env[ií]a)|no,? (gracias|d[eé]jalo)/i;

// Si DAN estaba con algo complejo (p. ej. preguntando datos de un presupuesto), se sigue en Sonnet
const CONTEXTO_COMPLEJO = /presupuest|subcontrat|parte de trabajo|\bparte\b|partida|margen|precio|firma del cliente|\bstel\b|\b(prt|pdt|abt)\b/i;

const texto = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b.type === "text").map((b) => b.text).join(" ") : "");

export function esSencilla(history, { img = false, pdf = false } = {}) {
  if (img || pdf || !history.length) return false;
  const last = history[history.length - 1];
  if (typeof last.content !== "string") return false;
  const t = last.content.trim();
  if (!t || t.length > 300) return false;
  if (COMPLEJO.test(t) || !SENCILLO.test(t)) return false;
  const prev = [...history].reverse().find((m) => m.role === "assistant");
  if (prev && CONTEXTO_COMPLEJO.test(texto(prev.content).slice(-600))) return false;
  return true;
}

// Herramientas que Haiku no usa (se quedan para Sonnet)
export const SOLO_SONNET = new Set(["web_search", "crear_presupuesto", "preparar_parte", "convertir_subcontrata", "correo"]);

export const INSTRUCCION_HAIKU = `\n\nIMPORTANTE (modo rápido): si para contestar necesitas hacer un presupuesto o un PRT, crear o convertir algo en STEL, un parte de trabajo, convertir una subcontrata, buscar en internet, leer el correo, analizar una foto o PDF, o resolver una duda técnica de una instalación, NO lo intentes: responde solo con ${ESCALAR} y nada más.`;

// Caché del prompt: un punto en la última herramienta, otro en la parte fija del system
// y otro en el último bloque del último mensaje (se quita de los anteriores: máximo 4 puntos).
const CC = { type: "ephemeral" }; // 5 min: la conversación en curso
export const CC_1H = { type: "ephemeral", ttl: "1h" }; // 1 hora: herramientas y prompt fijo (lo comparte todo el equipo en horario de trabajo)
export function conCache(params) {
  const p = { ...params };
  if (Array.isArray(p.tools) && p.tools.length) p.tools = p.tools.map((t, i) => (i === p.tools.length - 1 ? { ...t, cache_control: CC_1H } : t));
  if (Array.isArray(p.messages) && p.messages.length) {
    p.messages = p.messages.map((m, i) => {
      const ultimo = i === p.messages.length - 1;
      if (typeof m.content === "string") return ultimo && m.role === "user" ? { ...m, content: [{ type: "text", text: m.content, cache_control: CC }] } : m;
      if (!Array.isArray(m.content)) return m;
      const content = m.content.map((b) => { if (!b || !b.cache_control) return b; const { cache_control, ...r } = b; return r; });
      if (ultimo && m.role === "user") {
        // El último bloque que admite caché (no los de pensamiento)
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
