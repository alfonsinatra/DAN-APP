// Biblioteca de manuales en PDF (FAAC, CLEMSA...): están en Google Drive, carpeta DAN/Manuales
// (con subcarpetas por marca si se quiere). Los lee el Apps Script. DAN busca por nombre, abre el PDF
// y responde citando la página.

const MAX_PDF_B64 = 9_000_000; // ~6,5 MB de PDF

async function script(env, body) {
  const r = await fetch(env.DRIVE_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: env.DRIVE_TOKEN, ...body }),
    redirect: "follow",
  });
  return r.json().catch(() => null);
}

export async function listaManuales(env) {
  if (!env.DRIVE_WEBHOOK_URL || !env.DRIVE_TOKEN) return { ok: false, motivo: "Drive no está conectado." };
  if (env.DAN_KV) {
    const c = await env.DAN_KV.get("manuales:lista", "json").catch(() => null);
    if (c) return c;
  }
  const d = await script(env, { tipo: "manuales" });
  if (!d || !d.ok) return { ok: false, motivo: /desconocido/i.test(d?.error || "") ? "Hay que actualizar el script de Google para que lea los manuales." : `No se pudo leer la carpeta de manuales (${d?.error || "sin respuesta"}).` };
  const out = { ok: true, manuales: d.manuales || [] };
  if (env.DAN_KV) await env.DAN_KV.put("manuales:lista", JSON.stringify(out), { expirationTtl: 3600 }).catch(() => {});
  return out;
}

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function buscarEnLista(lista, q) {
  const palabras = norm(q).split(" ").filter((w) => w.length > 1);
  if (!palabras.length) return lista;
  return lista.map((m) => {
    const n = norm(`${m.carpeta || ""} ${m.nombre}`);
    return { m, puntos: palabras.filter((w) => n.includes(w)).length };
  }).filter((x) => x.puntos > 0).sort((a, b) => b.puntos - a.puntos).map((x) => x.m);
}

export const TOOL_MANUAL = {
  name: "manuales",
  description:
    "Biblioteca de manuales en PDF de la empresa (FAAC, CLEMSA y otros), guardados en Drive. Úsala ANTES de buscar en internet cuando pregunten por cableado, bornas, " +
    "programación, códigos de error o parámetros de un equipo concreto. Primero busca por marca y modelo (ej. 'FAAC 455D'); si hay un manual que encaja, ábrelo con su id " +
    "y responde con lo que dice el manual, indicando la página.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["buscar", "abrir_id"],
    properties: {
      buscar: { type: "string", description: "Marca y modelo, ej. 'CLEMSA MUTAN'. Vacío = listar todos." },
      abrir_id: { type: "string", description: "Id del manual a abrir (de una búsqueda anterior). Vacío para solo buscar." },
    },
  },
};

// Devuelve { error } o { contenido } (lista de bloques para el tool_result)
export async function manualesTool(env, input) {
  const l = await listaManuales(env);
  if (!l.ok) return { error: l.motivo };
  const id = String(input?.abrir_id || "").trim();
  if (id) {
    const m = l.manuales.find((x) => x.id === id);
    if (!m) return { error: "Ese manual no está en la biblioteca. Busca primero." };
    const d = await script(env, { tipo: "manual", id });
    if (!d || !d.ok || !d.pdf) return { error: `No se pudo abrir el manual (${d?.error || "sin respuesta"}).` };
    if (d.pdf.length > MAX_PDF_B64) return { error: `El manual "${m.nombre}" es demasiado grande para leerlo entero (${m.mb} MB). Pide a la oficina una versión más ligera o solo las páginas útiles.` };
    return { contenido: [
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: d.pdf }, title: m.nombre },
      { type: "text", text: `Manual "${m.nombre}" abierto. Responde con lo que dice e indica la página.` },
    ], manual: m };
  }
  const encontrados = buscarEnLista(l.manuales, input?.buscar);
  return { contenido: JSON.stringify({ total_biblioteca: l.manuales.length, encontrados: encontrados.slice(0, 12),
    nota: encontrados.length ? "Abre el que encaje con abrir_id." : "No hay manual de ese equipo en la biblioteca: busca en internet en la web del fabricante." }) };
}
