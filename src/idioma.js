// Idioma de cada persona (pref:<usuario>.idioma). Español por defecto para todos (decisión de Alfonso:
// que se esfuercen en aprender; cada uno puede cambiarlo en «⋯ Más → Idioma»).
// DAN le habla y le entiende en su idioma, pero todo lo que sale a clientes, oficina y sistemas va en español.
import { clienteIA } from "./gasto.js";

export const IDIOMAS = {
  es: { nombre: "español", whisper: "es", voz: "es-MX-JorgeNeural", xml: "es-ES" },
  uk: { nombre: "ucraniano", whisper: "uk", voz: "uk-UA-OstapNeural", xml: "uk-UA" },
  ru: { nombre: "ruso", whisper: "ru", voz: "ru-RU-DmitryNeural", xml: "ru-RU" },
  ro: { nombre: "rumano", whisper: "ro", voz: "ro-RO-EmilNeural", xml: "ro-RO" },
  en: { nombre: "inglés", whisper: "en", voz: "en-GB-RyanNeural", xml: "en-GB" },
};
export async function idiomaDe(env, user) {
  if (!env.DAN_KV || !user) return "es";
  const p = await env.DAN_KV.get(`pref:${String(user).toLowerCase()}`, "json").catch(() => null);
  return IDIOMAS[p?.idioma] ? p.idioma : "es";
}
export function instruccionIdioma(i) {
  if (!i || i === "es") return "";
  const n = IDIOMAS[i].nombre;
  return `\n\n## IDIOMA DE ESTE TÉCNICO: ${n.toUpperCase()}
- Entiende mal el español. Háblale y escríbele SIEMPRE en ${n}, con frases cortas y claras, aunque te escriba en español. Entiende lo que te diga en ${n}, ruso, ucraniano o español.
- Cuando le leas datos que vienen en español (averías, agenda, avisos, direcciones), explícaselos en ${n}; las direcciones, nombres de clientes, marcas y modelos déjalos tal cual.
- PERO todo lo que sale a clientes, a la oficina o a otros sistemas va SIEMPRE en ESPAÑOL, traducido por ti: los campos de las herramientas (partes de trabajo, averías y comentarios de Trello, presupuestos, mensajes de WhatsApp al cliente, encuesta, peticiones de vacaciones, recordatorios, correos). Nunca metas texto en ${n} en esos campos.
- Antes de enviar algo en español, dile en ${n} qué vas a enviar.`;
}
// Traduce un aviso push (título y texto) al idioma de la persona; si falla, va en español
export async function traducirAviso(env, idioma, datos) {
  if (!idioma || idioma === "es" || !env.ANTHROPIC_API_KEY) return datos;
  try {
    const client = clienteIA(env, { usuario: "sistema", origen: "traduccion" });
    const r = await client.messages.create({
      model: env.MODEL_FAST || "claude-haiku-5-5", max_tokens: 400, output_config: { effort: "low" },
      messages: [{ role: "user", content: `Traduce al ${IDIOMAS[idioma].nombre} este aviso de una app de técnicos. Deja igual emojis, nombres propios, direcciones, marcas y números. Responde SOLO con JSON {"title":"…","body":"…"}.\n${JSON.stringify({ title: datos.title || "", body: datos.body || "" })}` }],
    });
    await client.guardar();
    const j = JSON.parse(r.content.filter((b) => b.type === "text").map((b) => b.text).join("").match(/\{[\s\S]*\}/)?.[0] || "{}");
    return { ...datos, title: String(j.title || datos.title), body: String(j.body || datos.body) };
  } catch { return datos; }
}
