// Correo de Microsoft 365 del administrador (solo lectura, Microsoft Graph).
// Solo lo ve quien conectó su cuenta (las credenciales se guardan con su nombre de usuario de DAN) y
// solo si es administrador. DAN nunca envía, borra ni mueve correos: el permiso es Mail.Read.
// Secretos/vars en Cloudflare: MS_CLIENT_ID, MS_CLIENT_SECRET, MS_TENANT (id del directorio o "organizations"),
// CORREO_BUZONES (opcional, buzones compartidos extra, ej. "adm@dotics.es").
// KV: ms:cuentas:<USUARIO> = [{ email, refresh }], ms:at:<USUARIO>:<email> = token de acceso (55 min), ms:state:<x>.
const SCOPES = "offline_access User.Read Mail.Read Mail.Read.Shared";
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().trim();
const tenant = (env) => env.MS_TENANT || "organizations";
export const correoConfigurado = (env) => !!(env.MS_CLIENT_ID && env.MS_CLIENT_SECRET && env.DAN_KV);
const redirectUri = (origin) => origin + "/oauth/ms";

export async function cuentas(env, user) {
  if (!env.DAN_KV) return [];
  return (await env.DAN_KV.get(`ms:cuentas:${norm(user)}`, "json").catch(() => null)) || [];
}
async function guardarCuentas(env, user, cs) { await env.DAN_KV.put(`ms:cuentas:${norm(user)}`, JSON.stringify(cs)); }

// 1) La app pide el enlace de inicio de sesión de Microsoft
export async function urlConectar(env, user, origin) {
  if (!correoConfigurado(env)) return { error: "Falta registrar la app en Microsoft (MS_CLIENT_ID, MS_CLIENT_SECRET y MS_TENANT en Cloudflare)." };
  const state = crypto.randomUUID();
  await env.DAN_KV.put(`ms:state:${state}`, norm(user), { expirationTtl: 600 });
  const p = new URLSearchParams({ client_id: env.MS_CLIENT_ID, response_type: "code", redirect_uri: redirectUri(origin), response_mode: "query", scope: SCOPES, state, prompt: "select_account" });
  return { url: `https://login.microsoftonline.com/${tenant(env)}/oauth2/v2.0/authorize?${p}` };
}

async function token(env, body) {
  const r = await fetch(`https://login.microsoftonline.com/${tenant(env)}/oauth2/v2.0/token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.MS_CLIENT_ID, client_secret: env.MS_CLIENT_SECRET, scope: SCOPES, ...body }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(j.error_description?.split("\n")[0] || j.error || "Microsoft no ha dado acceso");
  return j;
}

// 2) Microsoft vuelve aquí con el código: se guarda la cuenta con el usuario de DAN que la pidió
export async function callbackMs(request, env) {
  const url = new URL(request.url);
  const volver = (q) => Response.redirect(url.origin + "/?correo=" + q, 302);
  const state = url.searchParams.get("state") || "";
  const user = state && (await env.DAN_KV.get(`ms:state:${state}`));
  if (!user) return volver("caducado");
  await env.DAN_KV.delete(`ms:state:${state}`);
  if (url.searchParams.get("error")) return volver("cancelado");
  try {
    const t = await token(env, { grant_type: "authorization_code", code: url.searchParams.get("code") || "", redirect_uri: redirectUri(url.origin) });
    const me = await (await fetch("https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName", { headers: { Authorization: "Bearer " + t.access_token } })).json();
    const email = String(me.mail || me.userPrincipalName || "").toLowerCase();
    if (!email) return volver("error");
    const cs = (await cuentas(env, user)).filter((c) => c.email !== email);
    cs.push({ email, refresh: t.refresh_token });
    await guardarCuentas(env, user, cs);
    await env.DAN_KV.put(`ms:at:${user}:${email}`, t.access_token, { expirationTtl: 3000 });
    return volver("ok");
  } catch (e) { console.error("Correo MS", e.message); return volver("error"); }
}

export async function desconectar(env, user, email) {
  const cs = (await cuentas(env, user)).filter((c) => email && c.email !== String(email).toLowerCase());
  await guardarCuentas(env, user, cs);
  return { ok: true, cuentas: cs.map((c) => c.email) };
}

async function accessToken(env, user, cuenta) {
  const k = `ms:at:${norm(user)}:${cuenta.email}`;
  const ya = await env.DAN_KV.get(k);
  if (ya) return ya;
  const t = await token(env, { grant_type: "refresh_token", refresh_token: cuenta.refresh });
  await env.DAN_KV.put(k, t.access_token, { expirationTtl: 3000 });
  if (t.refresh_token && t.refresh_token !== cuenta.refresh) {
    const cs = await cuentas(env, user);
    const c = cs.find((x) => x.email === cuenta.email);
    if (c) { c.refresh = t.refresh_token; await guardarCuentas(env, user, cs); }
  }
  return t.access_token;
}

async function graph(env, user, cuenta, path) {
  const at = await accessToken(env, user, cuenta);
  const r = await fetch("https://graph.microsoft.com/v1.0" + path, { headers: { Authorization: "Bearer " + at, Prefer: 'outlook.body-content-type="text"', ConsistencyLevel: "eventual" } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || "Error de Microsoft " + r.status);
  return j;
}

// Buzones que se leen: cada cuenta conectada (/me) y los compartidos de CORREO_BUZONES (con la primera cuenta)
async function buzones(env, user) {
  const cs = await cuentas(env, user);
  const out = cs.map((c) => ({ cuenta: c, buzon: c.email, base: "/me" }));
  const extra = String(env.CORREO_BUZONES || "").split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter((s) => s && !cs.some((c) => c.email === s));
  if (cs[0]) for (const b of extra) out.push({ cuenta: cs[0], buzon: b, base: `/users/${encodeURIComponent(b)}` });
  return out;
}

const SEL = "id,subject,from,receivedDateTime,bodyPreview,importance,isRead,hasAttachments,flag";
const corto = (m, buzon) => ({
  id: m.id, buzon, de: m.from?.emailAddress?.name || "", de_correo: m.from?.emailAddress?.address || "", asunto: m.subject || "(sin asunto)",
  fecha: new Date(m.receivedDateTime).toLocaleString("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }),
  leido: !!m.isRead, importante: m.importance === "high", marcado: m.flag?.flagStatus === "flagged", adjuntos: !!m.hasAttachments, resumen: String(m.bodyPreview || "").replace(/\s+/g, " ").slice(0, 220),
});

export async function mensajesRecientes(env, user, { horas = 24, soloNoLeidos = false, top = 40 } = {}) {
  const desde = new Date(Date.now() - horas * 36e5).toISOString().replace(/\.\d+Z$/, "Z");
  const out = [], errores = [];
  for (const b of await buzones(env, user)) {
    try {
      const f = `receivedDateTime ge ${desde}` + (soloNoLeidos ? " and isRead eq false" : "");
      const j = await graph(env, user, b.cuenta, `${b.base}/mailFolders/inbox/messages?$filter=${encodeURIComponent(f)}&$orderby=receivedDateTime desc&$top=${top}&$select=${SEL}`);
      out.push(...(j.value || []).map((m) => corto(m, b.buzon)));
    } catch (e) { errores.push(`${b.buzon}: ${e.message}`); }
  }
  return { mensajes: out, errores };
}

// ---------- Herramienta de DAN (solo administrador con cuenta conectada) ----------
export const TOOL_CORREO = {
  name: "correo",
  description: "Lee el correo de Microsoft 365 del administrador (solo lectura: nunca envía, borra ni mueve nada). " +
    "resumen: correos recibidos en las últimas 'horas' (24 por defecto) para decirle qué es importante. buscar: busca por texto (cliente, asunto, remitente). leer: abre uno (id y buzon de la lista) para ver el texto completo.",
  input_schema: {
    type: "object",
    required: ["accion"],
    properties: {
      accion: { type: "string", enum: ["resumen", "buscar", "leer"] },
      horas: { type: "number", description: "resumen: cuántas horas hacia atrás (24 por defecto, máx. 168)." },
      solo_no_leidos: { type: "boolean", description: "resumen: solo los no leídos." },
      texto: { type: "string", description: "buscar: texto a buscar." },
      id: { type: "string", description: "leer: id del correo." },
      buzon: { type: "string", description: "leer: buzón del correo (viene en la lista)." },
    },
  },
};

export async function correoTool(env, input, user) {
  const cs = await cuentas(env, user);
  if (!cs.length) return { error: "No hay ningún correo conectado. Se conecta desde 👑 → Conectar mi correo." };
  const acc = input?.accion;
  if (acc === "resumen") {
    const horas = Math.min(168, Math.max(1, Number(input.horas) || 24));
    const r = await mensajesRecientes(env, user, { horas, soloNoLeidos: !!input.solo_no_leidos });
    return { resultado: { horas, n: r.mensajes.length, no_leidos: r.mensajes.filter((m) => !m.leido).length, mensajes: r.mensajes.slice(0, 60), ...(r.errores.length ? { errores: r.errores } : {}),
      nota: "Di primero lo importante (clientes, presupuestos aceptados o pedidos, pagos y facturas, bancos y Hacienda, quejas, urgencias, proveedores con plazos), después lo demás en una línea. Ignora publicidad y boletines. Los avisos de Carolina (el chatbot, uaeup2019) ya los gestiona DAN solo: no los cuentes como pendientes." } };
  }
  if (acc === "buscar") {
    const q = String(input.texto || "").replace(/"/g, "").trim();
    if (!q) return { error: "Dime qué busco." };
    const out = [];
    for (const b of await buzones(env, user)) {
      try { const j = await graph(env, user, b.cuenta, `${b.base}/messages?$search=${encodeURIComponent(`"${q}"`)}&$top=15&$select=${SEL}`); out.push(...(j.value || []).map((m) => corto(m, b.buzon))); } catch {}
    }
    return { resultado: { texto: q, n: out.length, mensajes: out.slice(0, 30) } };
  }
  if (acc === "leer") {
    const bs = await buzones(env, user);
    const b = bs.find((x) => x.buzon === String(input.buzon || "").toLowerCase()) || bs[0];
    const m = await graph(env, user, b.cuenta, `${b.base}/messages/${encodeURIComponent(String(input.id || ""))}?$select=${SEL},body,toRecipients`);
    return { resultado: { ...corto(m, b.buzon), para: (m.toRecipients || []).map((x) => x.emailAddress?.address).join(", "), texto: String(m.body?.content || "").replace(/\n{3,}/g, "\n\n").slice(0, 6000) } };
  }
  return { error: "Acción no válida." };
}

// ---------- Para el chatbot (leads): correos de un remitente en los buzones conectados ----------
export async function correosDe(env, remitente, horas = 48) {
  if (!correoConfigurado(env)) return null;
  const lst = await env.DAN_KV.list({ prefix: "ms:cuentas:" });
  if (!lst.keys.length) return null;
  const desde = new Date(Date.now() - horas * 36e5).toISOString().replace(/\.\d+Z$/, "Z");
  const out = []; const vistos = new Set();
  for (const k of lst.keys) {
    const user = k.name.slice("ms:cuentas:".length);
    for (const b of await buzones(env, user)) {
      try {
        const f = `receivedDateTime ge ${desde} and from/emailAddress/address eq '${remitente.replace(/'/g, "")}'`;
        const sel = "&$top=25&$select=id,subject,receivedDateTime,body,internetMessageId";
        // Si Microsoft no acepta el filtro, se busca por remitente y se filtra la fecha aquí
        const j = await graph(env, user, b.cuenta, `${b.base}/messages?$filter=${encodeURIComponent(f)}${sel}`)
          .catch(async () => { const r = await graph(env, user, b.cuenta, `${b.base}/messages?$search=${encodeURIComponent(`"from:${remitente}"`)}${sel}`); return { value: (r.value || []).filter((m) => m.receivedDateTime >= desde) }; });
        for (const m of j.value || []) {
          const clave = m.internetMessageId || m.id;
          if (vistos.has(clave)) continue; // el mismo aviso puede llegar a varios buzones
          vistos.add(clave);
          const h = [...new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(clave)))].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 20);
          out.push({ id: "ms" + h, asunto: m.subject || "", fecha: m.receivedDateTime, texto: String(m.body?.content || "").slice(0, 4000) });
        }
      } catch (e) { console.error("Correo leads", b.buzon, e.message); }
    }
  }
  return out;
}

// Aviso al abrir la app (solo el dueño del correo)
export async function avisosCorreo(env, user) {
  if (!(await cuentas(env, user)).length) return [];
  const r = await mensajesRecientes(env, user, { horas: 24, soloNoLeidos: true, top: 50 }).catch(() => null);
  if (!r) return [];
  const imp = r.mensajes.filter((m) => m.importante || m.marcado).length;
  return r.mensajes.length ? [{ tipo: "correo", texto: `📧 ${r.mensajes.length} correo${r.mensajes.length > 1 ? "s" : ""} sin leer en las últimas 24 h${imp ? ` (${imp} importante${imp > 1 ? "s" : ""})` : ""}. Pregúntame "¿hay algo importante en el correo?"` }] : [];
}
