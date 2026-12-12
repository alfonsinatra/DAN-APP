// 🎵 Spotify de Alfonso (solo los usuarios de SPOTIFY_USUARIOS; por defecto, solo Alfonso).
// DAN no reproduce música: manda órdenes a la app de Spotify del móvil (Spotify Connect, Web API, requiere Premium),
// así suena por el Bluetooth / CarPlay como siempre.
// Secretos: SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET (app de Spotify for Developers de Alfonso; redirect <origen>/oauth/spotify).
// KV: spotify:tok:<usuario> = { refresh }   spotify:at:<usuario> = token de acceso (55 min)   spotify:state:<x>
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const SCOPES = "user-read-playback-state user-modify-playback-state user-read-currently-playing";
const API = "https://api.spotify.com/v1";
const redirectUri = (origin) => origin + "/oauth/spotify";

export const spotifyConfigurado = (env) => !!(env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET);
export function puedeSpotify(env, user) {
  const lista = String(env.SPOTIFY_USUARIOS || "Alfonso").split(",").map(norm).filter(Boolean);
  return !!user && lista.includes(norm(user));
}
export async function conectado(env, user) { return !!(await env.DAN_KV.get(`spotify:tok:${norm(user)}`)); }

export async function urlConectar(env, user, origin) {
  if (!spotifyConfigurado(env)) return { error: "Falta registrar DAN en Spotify (SPOTIFY_CLIENT_ID y SPOTIFY_CLIENT_SECRET en Cloudflare)." };
  const state = crypto.randomUUID();
  await env.DAN_KV.put(`spotify:state:${state}`, norm(user), { expirationTtl: 600 });
  const p = new URLSearchParams({ client_id: env.SPOTIFY_CLIENT_ID, response_type: "code", redirect_uri: redirectUri(origin), scope: SCOPES, state, show_dialog: "true" });
  return { url: `https://accounts.spotify.com/authorize?${p}` };
}

async function token(env, body) {
  const r = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + btoa(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`) },
    body: new URLSearchParams(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(j.error_description || j.error || "Spotify " + r.status);
  return j;
}

export async function callbackSpotify(request, env) {
  const url = new URL(request.url);
  const volver = (q) => Response.redirect(url.origin + "/?spotify=" + q, 302);
  const state = url.searchParams.get("state") || "";
  const user = state && (await env.DAN_KV.get(`spotify:state:${state}`));
  if (!user) return volver("caducado");
  await env.DAN_KV.delete(`spotify:state:${state}`);
  if (url.searchParams.get("error")) return volver("cancelado");
  try {
    const t = await token(env, { grant_type: "authorization_code", code: url.searchParams.get("code") || "", redirect_uri: redirectUri(url.origin) });
    await env.DAN_KV.put(`spotify:tok:${user}`, JSON.stringify({ refresh: t.refresh_token }));
    await env.DAN_KV.put(`spotify:at:${user}`, t.access_token, { expirationTtl: 3300 });
    return volver("ok");
  } catch (e) { console.error("Spotify", e.message); return volver("error"); }
}

export async function desconectar(env, user) {
  await env.DAN_KV.delete(`spotify:tok:${norm(user)}`); await env.DAN_KV.delete(`spotify:at:${norm(user)}`);
  return { ok: true };
}

async function accessToken(env, user) {
  const u = norm(user);
  const at = await env.DAN_KV.get(`spotify:at:${u}`); if (at) return at;
  const tok = await env.DAN_KV.get(`spotify:tok:${u}`, "json");
  if (!tok?.refresh) return null;
  const t = await token(env, { grant_type: "refresh_token", refresh_token: tok.refresh });
  if (t.refresh_token && t.refresh_token !== tok.refresh) await env.DAN_KV.put(`spotify:tok:${u}`, JSON.stringify({ refresh: t.refresh_token }));
  await env.DAN_KV.put(`spotify:at:${u}`, t.access_token, { expirationTtl: 3300 });
  return t.access_token;
}

class ErrorSpotify extends Error { constructor(status, razon, msg) { super(msg); this.status = status; this.razon = razon; } }
async function sp(env, user, metodo, path, body) {
  const at = await accessToken(env, user);
  if (!at) throw new ErrorSpotify(401, "NO_CONECTADO", "Tu Spotify no está conectado. Conéctalo en 👑 → 🎵 Mi Spotify.");
  const r = await fetch(API + path, { method: metodo, headers: { Authorization: "Bearer " + at, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 204) return {};
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const razon = j.error?.reason || "";
    if (r.status === 401) await env.DAN_KV.delete(`spotify:at:${norm(user)}`);
    throw new ErrorSpotify(r.status, razon, razon === "PREMIUM_REQUIRED" ? "Esto necesita Spotify Premium." : razon === "NO_ACTIVE_DEVICE" || r.status === 404 ? "NO_DEVICE" : j.error?.message || "Spotify " + r.status);
  }
  return j;
}

// El móvil donde sonará: el que esté activo; si no, el teléfono; si no, el primero.
async function dispositivo(env, user) {
  const d = (await sp(env, user, "GET", "/me/player/devices")).devices || [];
  return d.find((x) => x.is_active) || d.find((x) => /smartphone/i.test(x.type)) || d[0] || null;
}
const TIPOS = { cancion: "track", artista: "artist", album: "album", playlist: "playlist", podcast: "show", episodio: "episode" };

async function buscar(env, user, q, tipo) {
  const t = TIPOS[tipo] || "track";
  const p = new URLSearchParams({ q, type: t, limit: "5", market: "from_token" });
  const j = await sp(env, user, "GET", "/search?" + p);
  const it = (j[t + "s"]?.items || []).filter(Boolean)[0];
  if (!it) return null;
  const de = it.artists?.map((a) => a.name).join(", ") || it.owner?.display_name || it.publisher || it.show?.name || "";
  return { tipo: t, uri: it.uri, nombre: it.name, de };
}

export const TOOL_MUSICA = {
  name: "musica",
  description: "Controla el Spotify del usuario (suena en su móvil y por el Bluetooth/CarPlay del coche). accion: 'poner' (busqueda + tipo: cancion | artista | album | playlist | podcast | episodio; para «pon algo de Estopa» usa artista; para «pon Despacito» cancion; para «pon una lista de rock» playlist), 'cola' (añadir a la cola), 'pausa', 'seguir', 'siguiente', 'anterior', 'volumen' (0-100), 'aleatorio' (activar true/false), 'que_suena'. Contesta MUY corto («Pongo Estopa.»): con la música sonando DAN no habla.",
  input_schema: { type: "object", properties: { accion: { type: "string", enum: ["poner", "cola", "pausa", "seguir", "siguiente", "anterior", "volumen", "aleatorio", "que_suena"] }, busqueda: { type: "string" }, tipo: { type: "string", enum: Object.keys(TIPOS) }, volumen: { type: "number" }, activar: { type: "boolean" } }, required: ["accion"] },
};

// Devuelve { resultado, accion } ; accion va al móvil: { tipo: "musica", sonando, abrir? }
export async function musicaTool(env, input = {}, user) {
  if (!puedeSpotify(env, user)) return { error: "La música solo está activada para Alfonso." };
  if (!spotifyConfigurado(env)) return { error: "Falta registrar DAN en Spotify (lo hace Alfonso en Cloudflare)." };
  const a = input.accion;
  try {
    if (a === "poner" || a === "cola") {
      const q = String(input.busqueda || "").trim(); if (!q) return { error: "¿Qué quieres que ponga?" };
      const it = await buscar(env, user, q, a === "cola" && !["cancion", "episodio"].includes(input.tipo) ? "cancion" : input.tipo);
      if (!it) return { error: `No encuentro «${q}» en Spotify.` };
      const dev = await dispositivo(env, user);
      if (!dev) return { resultado: { texto: `Abre Spotify en el móvil y te pongo ${it.nombre}.`, sin_dispositivo: true }, accion: { tipo: "musica", abrir: it.uri, nombre: it.nombre } };
      if (a === "cola") { await sp(env, user, "POST", `/me/player/queue?uri=${encodeURIComponent(it.uri)}&device_id=${dev.id}`); return { resultado: { texto: `${it.nombre} en la cola.`, ...it }, accion: { tipo: "musica", sonando: true } }; }
      const body = ["track", "episode"].includes(it.tipo) ? { uris: [it.uri] } : { context_uri: it.uri };
      await sp(env, user, "PUT", `/me/player/play?device_id=${dev.id}`, body);
      return { resultado: { texto: `Sonando: ${it.nombre}${it.de ? " · " + it.de : ""}`, dispositivo: dev.name, ...it }, accion: { tipo: "musica", sonando: true, nombre: it.nombre, de: it.de } };
    }
    if (a === "que_suena") {
      const j = await sp(env, user, "GET", "/me/player/currently-playing");
      const it = j.item; if (!it) return { resultado: { texto: "Ahora no suena nada." } };
      return { resultado: { texto: `${it.name} · ${it.artists?.map((x) => x.name).join(", ") || it.show?.name || ""}`, sonando: !!j.is_playing } };
    }
    const dev = await dispositivo(env, user);
    if (!dev) return { resultado: { texto: "No veo Spotify abierto en ningún dispositivo. Ábrelo en el móvil.", sin_dispositivo: true } };
    const q = `?device_id=${dev.id}`;
    if (a === "pausa") { await sp(env, user, "PUT", "/me/player/pause" + q); return { resultado: { texto: "Música en pausa." }, accion: { tipo: "musica", sonando: false } }; }
    if (a === "seguir") { await sp(env, user, "PUT", "/me/player/play" + q); return { resultado: { texto: "Sigue la música." }, accion: { tipo: "musica", sonando: true } }; }
    if (a === "siguiente") { await sp(env, user, "POST", "/me/player/next" + q); return { resultado: { texto: "Siguiente." }, accion: { tipo: "musica", sonando: true } }; }
    if (a === "anterior") { await sp(env, user, "POST", "/me/player/previous" + q); return { resultado: { texto: "Anterior." }, accion: { tipo: "musica", sonando: true } }; }
    if (a === "volumen") { const v = Math.max(0, Math.min(100, Math.round(+input.volumen || 0))); await sp(env, user, "PUT", `/me/player/volume${q}&volume_percent=${v}`); return { resultado: { texto: `Volumen al ${v} %.` }, accion: { tipo: "musica", sonando: true } }; }
    if (a === "aleatorio") { await sp(env, user, "PUT", `/me/player/shuffle${q}&state=${input.activar !== false}`); return { resultado: { texto: input.activar !== false ? "Aleatorio activado." : "Aleatorio desactivado." }, accion: { tipo: "musica", sonando: true } }; }
    return { error: "Acción desconocida." };
  } catch (e) {
    if (e.message === "NO_DEVICE") return { resultado: { texto: "Abre Spotify en el móvil y vuelve a pedírmelo.", sin_dispositivo: true } };
    return { error: e.message };
  }
}

// Tras hablar DAN (el iPhone pausa Spotify al usar el micro o la voz), se reanuda la música.
export async function reanudar(env, user) {
  if (!puedeSpotify(env, user)) return { error: "No disponible." };
  try { const dev = await dispositivo(env, user); if (!dev) return { ok: false }; await sp(env, user, "PUT", `/me/player/play?device_id=${dev.id}`); return { ok: true }; }
  catch (e) { return { ok: false, motivo: e.message }; }
}
