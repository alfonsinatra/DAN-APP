// Copia en Google Drive (opcional) mediante el Apps Script de google-drive/apps-script.gs
export async function guardarEnDrive(env, { tipo, empresa, subcarpetas, nombre, pdfB64, mime }) {
  if (!env.DRIVE_WEBHOOK_URL || !env.DRIVE_TOKEN) return { ok: false, motivo: "Drive no configurado" };
  try {
    const r = await fetch(env.DRIVE_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: env.DRIVE_TOKEN, tipo, empresa, subcarpetas, nombre, pdf: pdfB64, mime }),
      redirect: "follow",
    });
    const d = await r.json().catch(() => null);
    if (d && d.ok) return { ok: true, url: d.url };
    console.error("Drive", r.status, d);
    return { ok: false, motivo: (d && d.error) || `Drive respondió ${r.status}` };
  } catch (e) {
    console.error("Drive", e?.message);
    return { ok: false, motivo: "No se pudo conectar con Drive" };
  }
}
