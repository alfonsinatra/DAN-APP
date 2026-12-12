// Encuesta de satisfacción al cliente al cerrar un parte.
// El técnico la manda por WhatsApp desde su móvil (enlace wa.me, gratis). El cliente abre /e/<id>,
// puntúa de 1 a 5 y, puntúe lo que puntúe, se le ofrece dejar reseña en Google (sin filtrar, como pide Google).
// Si la nota es baja se avisa al administrador por correo.
import { EMPRESAS } from "./empresas.js";

const TZ = "Europe/Madrid";
const hoyMadrid = () => new Date().toLocaleDateString("sv-SE", { timeZone: TZ });
const TTL_ENC = 60 * 60 * 24 * 90;
const TTL_REG = 60 * 60 * 24 * 800;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const resenaUrl = (env, empresa) => (empresa === "NANS" ? env.RESENA_NANS : env.RESENA_DOTICS) || EMPRESAS[empresa]?.resena || "";

export async function crearEncuesta(env, origin, { numero, empresa, cliente, tecnico }) {
  if (!env.DAN_KV) return null;
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  await env.DAN_KV.put(`enc:${id}`, JSON.stringify({ id, numero, empresa, cliente, tecnico, creada: hoyMadrid() }), { expirationTtl: TTL_ENC });
  const E = EMPRESAS[empresa] || EMPRESAS.DOTICS;
  const url = `${origin}/e/${id}`;
  const resena = resenaUrl(env, empresa) ? `${origin}/r/${empresa.toLowerCase()}` : "";
  const texto = `Hola, soy ${tecnico} de ${E.nombreComercial}. Gracias por confiar en nosotros. ` +
    `¿Nos dices en 10 segundos qué tal ha ido el servicio de hoy? ${url}` +
    (resena ? `\nY si quieres, también puedes dejarnos tu opinión en Google: ${resena}` : "") + `\nUn saludo.`;
  return { id, url, resena, texto };
}

// Teléfono español o internacional -> formato wa.me (solo dígitos, con prefijo)
export function telWhatsApp(t) {
  let d = String(t || "").replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  else if (d.startsWith("00")) d = d.slice(2);
  else if (/^[6789]\d{8}$/.test(d)) d = "34" + d;
  return /^\d{10,15}$/.test(d) ? d : "";
}

// ---------- Página pública para el cliente ----------

function pagina(E, cuerpo) {
  const c = `rgb(${(E.color || [0.2, 0.3, 0.6]).map((v) => Math.round(v * 255)).join(",")})`;
  return new Response(`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(E.nombreComercial)} · Valoración del servicio</title>
<style>body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f3f5f9;color:#1b2333}
.card{max-width:440px;margin:6vh auto;background:#fff;border-radius:16px;box-shadow:0 6px 30px rgba(0,0,0,.08);padding:28px 24px;text-align:center}
h1{font-size:20px;margin:0 0 4px;color:${c}}p{line-height:1.45}.stars{display:flex;justify-content:center;gap:6px;margin:18px 0}
.stars button{font-size:40px;background:none;border:0;cursor:pointer;color:#c9ced8;padding:0 2px}.stars button.on{color:#f5b301}
textarea{width:100%;box-sizing:border-box;min-height:80px;border:1px solid #d5dae3;border-radius:10px;padding:10px;font:inherit}
.btn{display:inline-block;margin-top:14px;background:${c};color:#fff;border:0;border-radius:10px;padding:12px 20px;font-size:16px;text-decoration:none;cursor:pointer}
.btn[disabled]{opacity:.4}.g{background:#fff;color:#1b2333;border:1px solid #d5dae3}small{color:#7a8396}</style></head><body><div class="card">${cuerpo}</div></body></html>`,
  { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

function botonResena(env, enc) {
  const r = resenaUrl(env, enc.empresa);
  return r ? `<p>¿Nos ayudas con una reseña en Google? Nos ayuda mucho a que otros nos conozcan.</p><a class="btn g" href="${esc(r)}" target="_blank" rel="noopener">⭐ Dejar reseña en Google</a>` : "";
}

export async function paginaEncuesta(request, env, ctx, id) {
  const enc = env.DAN_KV && /^[a-f0-9]{12}$/.test(id) ? await env.DAN_KV.get(`enc:${id}`, "json").catch(() => null) : null;
  if (!enc) return pagina(EMPRESAS.DOTICS, `<h1>Enlace caducado</h1><p>Esta encuesta ya no está disponible. ¡Gracias!</p>`);
  const E = EMPRESAS[enc.empresa] || EMPRESAS.DOTICS;
  if (request.method === "POST") {
    if (enc.nota) return pagina(E, `<h1>¡Gracias!</h1><p>Ya habíamos recibido tu valoración.</p>${botonResena(env, enc)}`);
    const f = await request.formData().catch(() => null);
    const nota = parseInt(f?.get("nota"), 10);
    if (!(nota >= 1 && nota <= 5)) return pagina(E, `<h1>Falta la puntuación</h1><p>Vuelve atrás y elige de 1 a 5 estrellas.</p>`);
    enc.nota = nota;
    enc.comentario = String(f.get("comentario") || "").slice(0, 1000).trim();
    enc.respondida = hoyMadrid();
    await env.DAN_KV.put(`enc:${id}`, JSON.stringify(enc), { expirationTtl: TTL_ENC });
    ctx?.waitUntil?.(registrarRespuesta(env, enc).catch((e) => console.error("Encuesta", e?.message)));
    return pagina(E, `<h1>¡Muchas gracias!</h1><p>${nota >= 4 ? "Nos alegra que haya ido bien." : "Sentimos que no haya sido perfecto. Lo revisamos y te llamaremos si hace falta."}</p>${botonResena(env, enc)}`);
  }
  if (enc.nota) return pagina(E, `<h1>¡Gracias!</h1><p>Ya habíamos recibido tu valoración.</p>${botonResena(env, enc)}`);
  return pagina(E, `<h1>${esc(E.nombreComercial)}</h1><p>¿Qué tal ha ido el servicio${enc.tecnico ? ` de <b>${esc(enc.tecnico)}</b>` : ""}?</p>
<form method="post"><div class="stars" role="radiogroup" aria-label="Puntuación">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}" aria-label="${n} de 5">★</button>`).join("")}</div>
<input type="hidden" name="nota" id="nota"><textarea name="comentario" placeholder="Comentario (opcional)"></textarea><br>
<button class="btn" id="enviar" disabled>Enviar</button></form><p><small>Parte ${esc(enc.numero)}</small></p>
<script>const b=[...document.querySelectorAll('.stars button')];b.forEach(x=>x.onclick=()=>{const n=+x.dataset.n;document.getElementById('nota').value=n;b.forEach(y=>y.classList.toggle('on',+y.dataset.n<=n));document.getElementById('enviar').disabled=false;});</script>`);
}

export function redirigirResena(env, empresa) {
  const r = resenaUrl(env, String(empresa || "").toUpperCase());
  return r ? Response.redirect(r, 302) : new Response("No disponible", { status: 404 });
}

async function registrarRespuesta(env, enc) {
  const m = enc.respondida.slice(0, 7);
  const key = `reg:enc:${m}`;
  const lista = (await env.DAN_KV.get(key, "json").catch(() => null)) || [];
  lista.push({ fecha: enc.respondida, numero: enc.numero, empresa: enc.empresa, cliente: enc.cliente, tecnico: enc.tecnico, nota: enc.nota, comentario: enc.comentario });
  await env.DAN_KV.put(key, JSON.stringify(lista), { expirationTtl: TTL_REG });
  const umbral = Number(env.ENCUESTA_AVISO || 3);
  const to = String(env.ADMIN_EMAIL || env.REVIEW_EMAIL || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (enc.nota <= umbral && env.RESEND_API_KEY && to.length) {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env.MAIL_FROM || "DAN <onboarding@resend.dev>", to, subject: `[DAN] Encuesta baja: ${enc.nota}/5 · ${enc.cliente}`,
        html: `<p>El cliente <b>${esc(enc.cliente)}</b> ha puntuado <b>${enc.nota} de 5</b> el parte ${esc(enc.numero)} (técnico: ${esc(enc.tecnico)}).</p><p>Comentario: ${esc(enc.comentario || "(sin comentario)")}</p>` }),
    }).catch(() => {});
  }
}

export async function encuestasRango(env, meses = 3) {
  if (!env.DAN_KV) return [];
  const out = [];
  const d = new Date(hoyMadrid() + "T12:00:00Z");
  for (let i = 0; i < meses; i++) {
    out.push(...((await env.DAN_KV.get(`reg:enc:${d.toISOString().slice(0, 7)}`, "json").catch(() => null)) || []));
    d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1);
  }
  return out.sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
}

export async function resumenEncuestas(env, meses = 3) {
  const l = await encuestasRango(env, meses);
  const media = l.length ? Math.round((l.reduce((n, e) => n + e.nota, 0) / l.length) * 10) / 10 : null;
  const porTec = {};
  for (const e of l) { const t = (porTec[e.tecnico] = porTec[e.tecnico] || { n: 0, suma: 0 }); t.n++; t.suma += e.nota; }
  return { respuestas: l.length, media: media === null ? "-" : String(media).replace(".", ","), por_tecnico: Object.entries(porTec).map(([tecnico, v]) => ({ tecnico, respuestas: v.n, media: String(Math.round((v.suma / v.n) * 10) / 10).replace(".", ",") })),
    bajas: l.filter((e) => e.nota <= Number(env.ENCUESTA_AVISO || 3)).slice(0, 10), ultimas: l.slice(0, 15) };
}
