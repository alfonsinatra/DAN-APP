// Copia de seguridad semanal de los datos de DAN (registro de presupuestos y partes, encuestas,
// fichas, recordatorios, estadísticas y contadores) en Google Drive: DAN/Copias de seguridad.
const PREFIJOS = ["reg:", "rec:", "fichas", "stats:", "contador", "enc:"];

export async function copiaSeguridad(env) {
  if (!env.DAN_KV) return { ok: false, motivo: "Falta KV" };
  if (!env.DRIVE_WEBHOOK_URL || !env.DRIVE_TOKEN) return { ok: false, motivo: "Drive no configurado" };
  const datos = {};
  for (const prefix of PREFIJOS) {
    let cursor;
    do {
      const r = await env.DAN_KV.list({ prefix, cursor });
      for (const k of r.keys) {
        const v = await env.DAN_KV.get(k.name);
        try { datos[k.name] = JSON.parse(v); } catch { datos[k.name] = v; }
      }
      cursor = r.list_complete ? null : r.cursor;
    } while (cursor);
  }
  const fecha = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" });
  const json = JSON.stringify({ app: "D.A.N.", fecha, claves: Object.keys(datos).length, datos });
  const bytes = new TextEncoder().encode(json);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const r = await fetch(env.DRIVE_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: env.DRIVE_TOKEN, tipo: "backup", nombre: `DAN-copia-${fecha}.json`, datos: btoa(s) }),
    redirect: "follow",
  });
  const d = await r.json().catch(() => null);
  if (!d?.ok) console.error("Copia de seguridad", r.status, d);
  return { ok: !!d?.ok, claves: Object.keys(datos).length, url: d?.url, error: d?.error };
}
