// Correo de Microsoft 365 del administrador (Microsoft Graph). Leer, y enviar SOLO con borrador y confirmación.
// Solo lo ve quien conectó su cuenta (las credenciales se guardan con su nombre de usuario de DAN) y
// solo si es administrador. DAN nunca borra ni mueve correos, y nunca envía sin que él lo confirme.
// Secretos/vars en Cloudflare: MS_CLIENT_ID, MS_CLIENT_SECRET, MS_TENANT (id del directorio o "organizations"),
// CORREO_BUZONES (opcional, buzones compartidos extra, ej. "adm@dotics.es").
// KV: ms:cuentas:<USUARIO> = [{ email, refresh }], ms:at:<USUARIO>:<email> = token de acceso (55 min), ms:state:<x>.
const SCOPES = "offline_access User.Read Mail.Read Mail.Read.Shared Mail.Send Mail.Send.Shared";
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
  description: "Correo de Microsoft 365 del administrador. Nunca borra ni mueve nada. " +
    "resumen: correos recibidos en las últimas 'horas' (24 por defecto) para decirle qué es importante. buscar: busca por texto (cliente, asunto, remitente). leer: abre uno (id y buzon de la lista) para ver el texto completo. " +
    "borrador: PREPARA un correo nuevo o una respuesta (responder_a_id) desde su cuenta o desde otro buzón suyo (desde, ej. adm@dotics.es); NO lo envía. " +
    "enviar: envía un borrador (borrador_id) SOLO si en su último mensaje te ha dicho expresamente que lo envíes ('envíalo', 'sí, mándalo'). Si no, no lo uses: él también puede pulsar Enviar en la tarjeta.",
  input_schema: {
    type: "object",
    required: ["accion"],
    properties: {
      accion: { type: "string", enum: ["resumen", "buscar", "leer", "borrador", "enviar"] },
      para: { type: "string", description: "borrador: direcciones de correo separadas por comas (solo las que él diga o las que salen en un correo leído)." },
      cc: { type: "string" }, asunto: { type: "string" },
      desde: { type: "string", description: "borrador: buzón desde el que sale (por defecto su cuenta). Ej. adm@dotics.es." },
      responder_a_id: { type: "string", description: "borrador: id del correo al que se responde (de la lista)." },
      borrador_id: { type: "string", description: "enviar: id del borrador." },
      horas: { type: "number", description: "resumen: cuántas horas hacia atrás (24 por defecto, máx. 168)." },
      solo_no_leidos: { type: "boolean", description: "resumen: solo los no leídos." },
      texto: { type: "string", description: "buscar: texto a buscar. borrador: cuerpo del correo." },
      id: { type: "string", description: "leer: id del correo." },
      buzon: { type: "string", description: "leer: buzón del correo (viene en la lista)." },
    },
  },
};

export async function correoTool(env, input, user, ctx = {}) {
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
  if (acc === "borrador") return prepararBorrador(env, user, input);
  if (acc === "enviar") {
    // Confirmación explícita: tiene que estar en el último mensaje que él ha escrito
    if (!/\b(env[ií]a(lo|la)?|m[aá]nda(lo|la)?|s[ií],? (env[ií]a|m[aá]nda)|adelante|dale|ok,? env[ií]a)\b/i.test(String(ctx.ultimoMensaje || ""))) return { error: "No envíes todavía: pregúntale si lo envías y espera a que diga que sí (o que pulse Enviar en la tarjeta)." };
    const bor = await env.DAN_KV.get(`ms:borrador:${norm(user)}:${String(input.borrador_id || "").replace(/[^\w-]/g, "")}`, "json");
    if (bor && ctx.inicio && bor.creado >= ctx.inicio) return { error: "Este borrador se acaba de preparar: enséñaselo primero y espera a que te diga que lo envíes." };
    return enviarBorrador(env, user, input.borrador_id);
  }
  if (acc === "leer") {
    const bs = await buzones(env, user);
    const b = bs.find((x) => x.buzon === String(input.buzon || "").toLowerCase()) || bs[0];
    const m = await graph(env, user, b.cuenta, `${b.base}/messages/${encodeURIComponent(String(input.id || ""))}?$select=${SEL},body,toRecipients`);
    return { resultado: { ...corto(m, b.buzon), para: (m.toRecipients || []).map((x) => x.emailAddress?.address).join(", "), texto: String(m.body?.content || "").replace(/\n{3,}/g, "\n\n").slice(0, 6000) } };
  }
  return { error: "Acción no válida." };
}

// ---------- Para Carolina (leads): correos de un remitente en los buzones conectados ----------
// Lee los buzones conectados (y LEADS_BUZON si es un buzón aparte; adm@dotics.es es un alias de a.diaz, no hace falta).
// Devuelve { mensajes, diagnostico: [{ buzon, encontrados, error }] } o null si no hay correo de Microsoft.
export async function correosDe(env, remitente, { horas = 48, max = 50 } = {}) {
  if (!correoConfigurado(env)) return null;
  const lst = await env.DAN_KV.list({ prefix: "ms:cuentas:" });
  if (!lst.keys.length) return null;
  const desde = new Date(Date.now() - horas * 36e5).toISOString().replace(/\.\d+Z$/, "Z");
  const out = [], diag = []; const vistos = new Set();
  const extra = String(env.LEADS_BUZON || "").toLowerCase(); // adm@ es alias de a.diaz: basta con /me
  for (const k of lst.keys) {
    const user = k.name.slice("ms:cuentas:".length);
    const bs = await buzones(env, user);
    if (bs[0] && extra && !bs.some((b) => b.buzon === extra)) bs.push({ cuenta: bs[0].cuenta, buzon: extra, base: `/users/${encodeURIComponent(extra)}` });
    for (const b of bs) {
      let n = 0, error = "";
      try {
        const sel = `&$top=${Math.min(100, max)}&$select=id,subject,receivedDateTime,body,internetMessageId`;
        const f = `receivedDateTime ge ${desde} and from/emailAddress/address eq '${remitente.replace(/'/g, "")}'`;
        let url = `${b.base}/messages?$filter=${encodeURIComponent(f)}${sel}`;
        let j = await graph(env, user, b.cuenta, url).catch(async (e) => {
          // Si Microsoft no acepta el filtro, se busca por remitente y se filtra la fecha aquí
          url = `${b.base}/messages?$search=${encodeURIComponent(`"from:${remitente}"`)}${sel}`;
          return graph(env, user, b.cuenta, url);
        });
        for (let pag = 0; j && pag < 10; pag++) {
          for (const m of j.value || []) {
            if (m.receivedDateTime < desde) continue;
            n++;
            const clave = m.internetMessageId || m.id;
            if (vistos.has(clave)) continue; // el mismo aviso puede llegar a varios buzones
            vistos.add(clave);
            const h = [...new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(clave)))].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 20);
            out.push({ id: "ms" + h, asunto: m.subject || "", fecha: m.receivedDateTime, texto: String(m.body?.content || "").slice(0, 4000) });
          }
          const next = j["@odata.nextLink"];
          if (!next || out.length >= max) break;
          j = await graph(env, user, b.cuenta, next.replace("https://graph.microsoft.com/v1.0", ""));
        }
      } catch (e) { error = e.message; }
      diag.push({ buzon: b.buzon, encontrados: n, ...(error ? { error: error.slice(0, 160) } : {}) });
    }
  }
  return { mensajes: out, diagnostico: diag };
}

// Aviso al abrir la app (solo el dueño del correo)
export async function avisosCorreo(env, user) {
  if (!(await cuentas(env, user)).length) return [];
  const r = await mensajesRecientes(env, user, { horas: 24, soloNoLeidos: true, top: 50 }).catch(() => null);
  if (!r) return [];
  const imp = r.mensajes.filter((m) => m.importante || m.marcado).length;
  return r.mensajes.length ? [{ tipo: "correo", texto: `📧 ${r.mensajes.length} correo${r.mensajes.length > 1 ? "s" : ""} sin leer en las últimas 24 h${imp ? ` (${imp} importante${imp > 1 ? "s" : ""})` : ""}. Pregúntame "¿hay algo importante en el correo?"` }] : [];
}

// ---------- Envío ----------
// Correos de DAN (presupuestos a revisión, partes, avisos): si CORREO_SISTEMA está puesto (ej. adm@dotics.es) y el
// administrador tiene su correo de Microsoft conectado con permiso de envío, salen desde ese buzón; si no, por Resend.
export const hayCorreo = (env) => !!(env.RESEND_API_KEY || (env.CORREO_SISTEMA && correoConfigurado(env)));

async function cuentaSistema(env) {
  const lst = await env.DAN_KV.list({ prefix: "ms:cuentas:" });
  const sis = String(env.CORREO_SISTEMA || "").toLowerCase();
  let alguna = null;
  for (const k of lst.keys) {
    const user = k.name.slice("ms:cuentas:".length);
    for (const c of (await env.DAN_KV.get(k.name, "json")) || []) {
      if (c.email === sis) return { user, cuenta: c, base: "/me" };
      // adm@dotics.es es un alias de la cuenta conectada: se envía desde /me poniendo el alias como remitente
      alguna = alguna || { user, cuenta: c, base: "/me", alias: sis };
    }
  }
  return alguna;
}
const destinatarios = (l) => (Array.isArray(l) ? l : String(l || "").split(/[,;]+/)).map((s) => String(s).trim()).filter(Boolean).map((address) => ({ emailAddress: { address } }));

async function graphPost(env, user, cuenta, path, body) {
  const at = await accessToken(env, user, cuenta);
  const r = await fetch("https://graph.microsoft.com/v1.0" + path, { method: "POST", headers: { Authorization: "Bearer " + at, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error?.message || "Microsoft respondió " + r.status); }
  return true;
}

// Misma forma que el cuerpo de Resend: { from, to, subject, html, attachments: [{ filename, content(base64) }] }.
// Devuelve algo parecido a una respuesta de fetch ({ ok, status, text() }).
// Copia de presupuestos y partes (regla de Alfonso, 2026-12-14): var COPIA_DOCUMENTOS, por defecto info@dotics.es
export const copiaDocumentos = (env) => String(env.COPIA_DOCUMENTOS ?? "info@dotics.es").split(/[,;\s]+/).map((x) => x.trim()).filter((x) => /@/.test(x));
export async function enviarEmail(env, m) {
  // microsoft: true -> usa el correo de Microsoft conectado aunque no esté CORREO_SISTEMA (envíos internos autorizados)
  const { microsoft, ...resto } = m; m = resto;
  if ((env.CORREO_SISTEMA || microsoft) && correoConfigurado(env)) {
    try {
      const s = await cuentaSistema(env);
      if (!s) throw new Error("no hay correo de Microsoft conectado");
      const mensaje = {
          subject: m.subject, body: { contentType: "HTML", content: m.html || "" }, toRecipients: destinatarios(m.to), ...(m.cc && destinatarios(m.cc).length ? { ccRecipients: destinatarios(m.cc) } : {}),
          attachments: (m.attachments || []).map((a) => ({ "@odata.type": "#microsoft.graph.fileAttachment", name: a.filename, contentType: /\.pdf$/i.test(a.filename) ? "application/pdf" : "application/octet-stream", contentBytes: a.content })),
      };
      // Con alias: primero como el alias; si Exchange no lo permite, desde la cuenta principal
      if (s.alias) await graphPost(env, s.user, s.cuenta, "/me/sendMail", { message: { ...mensaje, from: { emailAddress: { address: s.alias } } }, saveToSentItems: true })
        .catch(() => graphPost(env, s.user, s.cuenta, "/me/sendMail", { message: mensaje, saveToSentItems: true }));
      else await graphPost(env, s.user, s.cuenta, `${s.base}/sendMail`, { message: mensaje, saveToSentItems: true });
      return { ok: true, status: 202, via: "microsoft", text: async () => "" };
    } catch (e) {
      console.error("Envío por Microsoft", e.message);
      if (!env.RESEND_API_KEY) return { ok: false, status: 500, text: async () => e.message };
    }
  }
  if (!env.RESEND_API_KEY) return { ok: false, status: 0, text: async () => "Correo no configurado" };
  // Con el remitente de pruebas de Resend solo se puede escribir al dueño de la cuenta: la copia se quita para no perder el correo
  if (/resend\.dev/i.test(m.from || env.MAIL_FROM || "onboarding@resend.dev")) { const { cc, ...sinCopia } = m; m = sinCopia; }
  return fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ from: env.MAIL_FROM || "DAN <onboarding@resend.dev>", ...m }) });
}

// ---------- Correos del administrador: siempre borrador y confirmación ----------
// La herramienta solo PREPARA el borrador (KV, 24 h). Se envía cuando él pulsa "Enviar" en la tarjeta,
// o cuando dice "envíalo" en un mensaje posterior (accion enviar comprueba que ese mensaje lo pide).
export async function prepararBorrador(env, user, d) {
  const bs = await buzones(env, user);
  if (!bs.length) return { error: "No hay ningún correo conectado." };
  const desde = String(d.desde || "").toLowerCase();
  const b = bs.find((x) => x.buzon === desde) || bs[0];
  const alias = desde && !bs.some((x) => x.buzon === desde) && /@dotics\.es$/.test(desde) ? desde : "";
  const para = destinatarios(d.para).map((x) => x.emailAddress.address);
  if (!d.responder_a_id && !para.length) return { error: "Falta a quién va el correo (dirección de correo)." };
  if (para.some((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) return { error: "Alguna dirección no es válida: " + para.join(", ") };
  if (!String(d.texto || "").trim()) return { error: "Falta el texto del correo." };
  const id = crypto.randomUUID().slice(0, 8);
  const bor = { id, desde: alias || b.buzon, cuenta: b.buzon, para, cc: destinatarios(d.cc).map((x) => x.emailAddress.address), asunto: String(d.asunto || "").slice(0, 200), texto: String(d.texto).slice(0, 8000), responder_a_id: d.responder_a_id || "", creado: Date.now() };
  await env.DAN_KV.put(`ms:borrador:${norm(user)}:${id}`, JSON.stringify(bor), { expirationTtl: 86400 });
  return { resultado: { borrador: bor, nota: "BORRADOR, NO ENVIADO. Enséñaselo en pocas palabras (para, asunto, texto) y pregunta si lo envías. Solo se envía si él pulsa Enviar o te dice que lo envíes en su siguiente mensaje." } };
}

export async function enviarBorrador(env, user, id) {
  const k = `ms:borrador:${norm(user)}:${String(id || "").replace(/[^\w-]/g, "")}`;
  const bor = await env.DAN_KV.get(k, "json");
  if (!bor) return { error: "Ese borrador ya no existe (caducan a las 24 h o ya se envió)." };
  const b = (await buzones(env, user)).find((x) => x.buzon === (bor.cuenta || bor.desde));
  if (!b) return { error: "La cuenta " + (bor.cuenta || bor.desde) + " ya no está conectada." };
  const from = bor.desde !== b.buzon ? { from: { emailAddress: { address: bor.desde } } } : {};
  const html = String(bor.texto).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c])).replace(/\n/g, "<br>");
  if (bor.responder_a_id) {
    await graphPost(env, user, b.cuenta, `${b.base}/messages/${encodeURIComponent(bor.responder_a_id)}/reply`, { message: { body: { contentType: "HTML", content: html }, ...(bor.cc.length ? { ccRecipients: destinatarios(bor.cc) } : {}) } });
  } else {
    await graphPost(env, user, b.cuenta, `${b.base}/sendMail`, { message: { subject: bor.asunto, body: { contentType: "HTML", content: html }, toRecipients: destinatarios(bor.para), ccRecipients: destinatarios(bor.cc), ...from }, saveToSentItems: true });
  }
  await env.DAN_KV.delete(k);
  return { resultado: { enviado: true, desde: bor.desde, para: bor.para, asunto: bor.asunto, respuesta: !!bor.responder_a_id } };
}
export async function descartarBorrador(env, user, id) { await env.DAN_KV.delete(`ms:borrador:${norm(user)}:${String(id || "").replace(/[^\w-]/g, "")}`); return { ok: true }; }

// ---------- Facturas de Anthropic (las reenvía el Gmail de Alfonso a su correo de Microsoft) ----------
// Busca en los buzones conectados correos recientes que hablen de Anthropic y sean recibo/factura.
export async function correosFacturaIA(env, { horas = 72 } = {}) {
  if (!correoConfigurado(env)) return [];
  const lst = await env.DAN_KV.list({ prefix: "ms:cuentas:" });
  const desde = new Date(Date.now() - horas * 36e5).toISOString();
  const out = []; const vistos = new Set();
  for (const k of lst.keys) {
    const user = k.name.slice("ms:cuentas:".length);
    for (const b of (await buzones(env, user)).filter((x) => x.base === "/me")) {
      try {
        const j = await graph(env, user, b.cuenta, `/me/mailFolders/inbox/messages?$search=${encodeURIComponent('"Anthropic"')}&$top=25&$select=id,subject,from,receivedDateTime,body,internetMessageId,hasAttachments`);
        for (const m of j.value || []) {
          if (m.receivedDateTime < desde) continue;
          const txt = String(m.body?.content || "");
          const asunto = String(m.subject || "");
          if (!/anthropic/i.test(asunto + " " + (m.from?.emailAddress?.address || "") + " " + (m.from?.emailAddress?.name || "") + " " + txt.slice(0, 3000))) continue;
          if (!/receipt|invoice|recibo|factura|payment|pago|credit/i.test(asunto)) continue;
          // Nunca lo que DAN ya reenvió (RV:/FW:) ni lo enviado desde la propia cuenta: evita bucles
          if (/^\s*(rv|fw|fwd|re|reenv)\s*:/i.test(asunto) || String(m.from?.emailAddress?.address || "").toLowerCase() === String(b.cuenta.email || "").toLowerCase()) continue;
          const clave = m.internetMessageId || m.id;
          if (vistos.has(clave)) continue; vistos.add(clave);
          out.push({ user, cuenta: b.cuenta, id: m.id, clave, asunto, fecha: m.receivedDateTime, texto: txt.slice(0, 6000), adjuntos: !!m.hasAttachments });
        }
      } catch (e) { console.error("Facturas IA", e.message); }
    }
  }
  return out;
}
// Reenvía el correo original (con sus PDF) desde el buzón donde está
export async function reenviarCorreo(env, f, to, comentario) {
  return graphPost(env, f.user, f.cuenta, `/me/messages/${encodeURIComponent(f.id)}/forward`, { comment: comentario || "", toRecipients: destinatarios(to) });
}
