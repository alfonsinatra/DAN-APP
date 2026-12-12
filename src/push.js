import { idiomaDe, traducirAviso } from "./idioma.js";
// Notificaciones push (Web Push estándar, gratis): llegan al móvil aunque DAN esté cerrada.
// Android (app y Chrome) y iPhone (con DAN instalada en la pantalla de inicio, iOS 16.4 o más).
// Las claves VAPID se crean solas la primera vez y se guardan en DAN_KV.
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const deB64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((String(s).length + 3) % 4)), (c) => c.charCodeAt(0));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

async function claves(env) {
  let k = await env.DAN_KV.get("push:vapid", "json").catch(() => null);
  if (!k) {
    const par = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const priv = await crypto.subtle.exportKey("jwk", par.privateKey);
    const pub = new Uint8Array(await crypto.subtle.exportKey("raw", par.publicKey));
    k = { priv, pub: b64u(pub) };
    await env.DAN_KV.put("push:vapid", JSON.stringify(k));
  }
  return k;
}
export async function clavePublica(env) { return (await claves(env)).pub; }

export async function altaPush(env, user, sub) {
  if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) return { error: "Suscripción no válida" };
  const key = `push:sub:${norm(user)}`;
  const l = ((await env.DAN_KV.get(key, "json").catch(() => null)) || []).filter((s) => s.endpoint !== sub.endpoint);
  l.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, alta: new Date().toISOString() });
  await env.DAN_KV.put(key, JSON.stringify(l.slice(-4)));
  return { ok: true };
}

async function jwtVapid(env, aud) {
  const k = await claves(env);
  const key = await crypto.subtle.importKey("jwk", k.priv, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const h = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const p = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.PUSH_CONTACTO || "mailto:info@dotics.es" })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${h}.${p}`));
  return { jwt: `${h}.${p}.${b64u(sig)}`, pub: k.pub };
}

async function hmac(key, data) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

// Cifrado aes128gcm (RFC 8291)
export async function cifrar(sub, texto, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const uaPub = deB64u(sub.keys.p256dh), auth = deB64u(sub.keys.auth);
  const as = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", as.publicKey));
  const ua = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: ua }, as.privateKey, 256));
  const prkKey = await hmac(auth, shared);
  const ikm = (await hmac(prkKey, cat(enc.encode("WebPush: info\0"), uaPub, asPub, new Uint8Array([1])))).slice(0, 32);
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, cat(enc.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, cat(enc.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);
  const k = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, k, cat(enc.encode(texto), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([asPub.length]), asPub, ct);
}

async function enviarUno(env, sub, datos) {
  const aud = new URL(sub.endpoint).origin;
  const { jwt, pub } = await jwtVapid(env, aud);
  const r = await fetch(sub.endpoint, {
    method: "POST",
    headers: { Authorization: `vapid t=${jwt}, k=${pub}`, "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "high" },
    body: await cifrar(sub, JSON.stringify(datos)),
  });
  return r.status;
}

// destinatarios: lista de nombres o "todos" (todos los de TECNICOS)
export async function enviarPush(env, destinatarios, datos) {
  if (!env.DAN_KV) return { enviados: 0 };
  const nombres = destinatarios === "todos"
    ? String(env.TECNICOS || "").split(/[,;\n]+/).map((p) => p.trim().split(/[:=\s]+/)[0]).filter(Boolean)
    : destinatarios;
  let enviados = 0; const traducidos = {};
  for (const n of nombres) {
    const key = `push:sub:${norm(n)}`;
    const subs = (await env.DAN_KV.get(key, "json").catch(() => null)) || [];
    if (!subs.length) continue;
    const vivas = [];
    // Aviso en el idioma de la persona (una traducción por idioma y aviso)
    const idioma = await idiomaDe(env, n);
    const d = idioma === "es" ? datos : (traducidos[idioma] ||= await traducirAviso(env, idioma, datos));
    for (const s of subs) {
      const st = await enviarUno(env, s, d).catch(() => 0);
      if (st === 404 || st === 410) continue; // suscripción caducada
      vivas.push(s);
      if (st >= 200 && st < 300) enviados++;
    }
    if (vivas.length !== subs.length) await env.DAN_KV.put(key, JSON.stringify(vivas));
  }
  return { enviados };
}
