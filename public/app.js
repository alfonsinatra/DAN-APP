// D.A.N. - app del técnico (PWA)
"use strict";

const $ = (id) => document.getElementById(id);
const store = {
  get token() { return localStorage.getItem("dan_token"); },
  set token(v) { v ? localStorage.setItem("dan_token", v) : localStorage.removeItem("dan_token"); },
  get name() { return localStorage.getItem("dan_name") || ""; },
  set name(v) { localStorage.setItem("dan_name", v || ""); },
  get voice() { return localStorage.getItem("dan_voice") !== "off"; },
  set voice(v) { localStorage.setItem("dan_voice", v ? "on" : "off"); },
  get history() { try { return JSON.parse(localStorage.getItem("dan_history") || "[]"); } catch { return []; } },
  // Los PDF adjuntos se quedan solo en memoria (pesan demasiado para guardarlos en el móvil)
  set history(v) { localStorage.setItem("dan_history", JSON.stringify(v.slice(-40).map(({ file, ...m }) => m))); },
};

let history = store.history;
let pendingPhoto = null; // { media_type, data, url } o PDF { media_type: "application/pdf", data, name }
let busy = false;
let azureVoice = true;

// ---------------- Animación del núcleo ----------------
const stage = $("stage"), core = $("core"), stateLabel = $("stateLabel");
const LABELS = {
  idle: "SYSTEM ONLINE // EN ESPERA",
  listening: "ESCUCHANDO…",
  thinking: "PROCESANDO…",
  speaking: "DAN HABLANDO",
};
let mode = "idle", rot = 0, level = 0, t0 = performance.now();
let analyser = null, analyserData = null, audioCtx = null, fakeSpeech = false;

function setMode(m) {
  mode = m;
  if (m === "listening" || m === "thinking") document.body.classList.remove("reading");
  const sb = document.getElementById("btnStopVoice");
  if (sb) sb.classList.toggle("hidden", m !== "speaking");
  stage.className = "stage " + m;
  stateLabel.textContent = LABELS[m];
}

function animate(now) {
  const t = (now - t0) / 1000;
  let target = 0, scale = 1, hue = 0;
  if (mode === "idle") { scale = 1 + Math.sin(t * 1.3) * 0.015; rot += 0.03; }
  else if (mode === "listening") { scale = 1 + Math.sin(t * 4) * 0.02 + micLevel * 0.1; target = 0.2 + micLevel * 0.8; rot += 0.1; }
  else if (mode === "thinking") { rot += 2.2; scale = 1 + Math.sin(t * 6) * 0.02 + absorb * 0.05; target = Math.min(1, 0.3 + absorb); hue = -25 + Math.sin(t * 3) * 10; }
  else if (mode === "speaking") {
    if (analyser) {
      analyser.getByteTimeDomainData(analyserData);
      let sum = 0;
      for (let i = 0; i < analyserData.length; i++) { const v = (analyserData[i] - 128) / 128; sum += v * v; }
      target = Math.min(1, Math.sqrt(sum / analyserData.length) * 5);
    } else if (fakeSpeech) {
      target = 0.35 + 0.35 * Math.abs(Math.sin(t * 9) * Math.sin(t * 3.7));
    }
    rot += 0.25;
  }
  level += (target - level) * (mode === "speaking" ? 0.35 : 0.08);
  if (mode === "speaking") scale = 1 + level * 0.12;
  core.style.setProperty("--rot", (rot % 360).toFixed(2) + "deg");
  core.style.setProperty("--scale", scale.toFixed(4));
  core.style.setProperty("--glow", level.toFixed(3));
  core.style.setProperty("--hue", hue.toFixed(1) + "deg");
  drawLinks(now);
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);

// ---------------- Conectores: mientras piensa, llegan datos, fotos y códigos por líneas hasta el núcleo ----------------
const linksCanvas = $("links");
const lctx = linksCanvas.getContext("2d");
let links = [], packets = [], flashes = [], linksAlpha = 0, absorb = 0, lastLinks = 0, spawnAcc = 0, wasThinking = false;
const CODIGOS = ["0x3F", "E12", "101", "FAAC", "C720", "24V", "IP54", "OK", "PDF", "IMG", "01", "LED", "Ω", "dB", "M8", "RX", "ERR", "§", "kW", "1102"];
// Coordenadas normalizadas: 0..1 sobre el lienzo (que es un 24 % mayor que la escena); núcleo en el centro
const C = 0.5, R_CORE = 0.172, R_OUT = 0.5;
function crearLinks() {
  links = [];
  const n = 11;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + Math.random() * 0.35;
    const d = (Math.random() < 0.5 ? -1 : 1) * (0.12 + Math.random() * 0.25);
    const rMid = 0.3 + Math.random() * 0.1;
    const pt = (ang, r) => [C + Math.cos(ang) * r, C + Math.sin(ang) * r];
    const pts = [pt(a + d, R_OUT - Math.random() * 0.06), pt(a + d, rMid), pt(a, R_CORE)];
    const lens = [];
    let total = 0;
    for (let k = 1; k < pts.length; k++) { const l = Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]); lens.push(l); total += l; }
    links.push({ pts, lens, total, color: Math.random() < 0.7 ? "92,200,255" : "255,154,60", lit: 0 });
  }
}
function posEn(link, s) {
  let d = s * link.total;
  for (let k = 0; k < link.lens.length; k++) {
    if (d <= link.lens[k] || k === link.lens.length - 1) {
      const f = Math.min(1, d / link.lens[k]);
      const [x0, y0] = link.pts[k], [x1, y1] = link.pts[k + 1];
      return [x0 + (x1 - x0) * f, y0 + (y1 - y0) * f];
    }
    d -= link.lens[k];
  }
}
function drawLinks(now) {
  const dt = Math.min(0.05, (now - (lastLinks || now)) / 1000);
  lastLinks = now;
  const thinking = mode === "thinking";
  if (thinking && !wasThinking) { crearLinks(); packets = []; }
  wasThinking = thinking;
  linksAlpha += ((thinking ? 1 : 0) - linksAlpha) * Math.min(1, dt * (thinking ? 3 : 2));
  absorb *= Math.pow(0.15, dt);
  if (linksAlpha < 0.01) { if (linksCanvas.width) { lctx.clearRect(0, 0, linksCanvas.width, linksCanvas.height); linksCanvas.width = 0; } return; }
  // Tamaño real del lienzo (nítido en pantallas retina, máx. 2x para no cargar el móvil)
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.round(linksCanvas.clientWidth * dpr);
  if (!W) return;
  if (linksCanvas.width !== W) { linksCanvas.width = W; linksCanvas.height = W; }
  const S = W;
  lctx.clearRect(0, 0, S, S);
  lctx.globalAlpha = linksAlpha;
  lctx.lineCap = "round";
  // Líneas con conectores en los extremos y el codo
  for (const L of links) {
    L.lit *= Math.pow(0.05, dt);
    lctx.strokeStyle = `rgba(${L.color},${0.28 + L.lit * 0.6})`;
    lctx.lineWidth = (0.9 + L.lit * 1.4) * dpr;
    lctx.beginPath();
    L.pts.forEach(([x, y], k) => (k ? lctx.lineTo(x * S, y * S) : lctx.moveTo(x * S, y * S)));
    lctx.stroke();
    lctx.fillStyle = `rgba(${L.color},.85)`;
    const [x0, y0] = L.pts[0], [x1, y1] = L.pts[1];
    lctx.beginPath(); lctx.arc(x0 * S, y0 * S, 2.2 * dpr, 0, 7); lctx.fill();
    lctx.strokeStyle = `rgba(${L.color},.7)`; lctx.lineWidth = 1 * dpr;
    lctx.beginPath(); lctx.arc(x1 * S, y1 * S, 2.6 * dpr, 0, 7); lctx.stroke();
  }
  // Nuevos paquetes (solo mientras piensa)
  if (thinking && links.length) {
    spawnAcc += dt * 7;
    while (spawnAcc >= 1 && packets.length < 24) {
      spawnAcc--;
      const r = Math.random();
      packets.push({ link: links[(Math.random() * links.length) | 0], s: 0, v: 0.45 + Math.random() * 0.5,
        tipo: r < 0.45 ? "dato" : r < 0.75 ? "codigo" : "foto", txt: CODIGOS[(Math.random() * CODIGOS.length) | 0] });
    }
  }
  lctx.textAlign = "center"; lctx.textBaseline = "middle";
  lctx.font = `600 ${Math.round(7.5 * dpr)}px ui-monospace, Menlo, monospace`;
  packets = packets.filter((p) => {
    p.s += p.v * dt * (0.6 + p.s); // aceleran al acercarse al núcleo
    if (p.s >= 1) {
      p.link.lit = 1;
      absorb = Math.min(0.7, absorb + 0.06);
      flashes.push({ xy: p.link.pts[p.link.pts.length - 1], a: 1, color: p.link.color });
      return false;
    }
    const [x, y] = posEn(p.link, p.s);
    const X = x * S, Y = y * S, fade = Math.min(1, p.s * 6) * (1 - Math.max(0, p.s - 0.85) * 4);
    const col = p.link.color;
    lctx.globalAlpha = linksAlpha * fade;
    // estela
    const [tx, ty] = posEn(p.link, Math.max(0, p.s - 0.06));
    const g = lctx.createLinearGradient(tx * S, ty * S, X, Y);
    g.addColorStop(0, `rgba(${col},0)`); g.addColorStop(1, `rgba(${col},.9)`);
    lctx.strokeStyle = g; lctx.lineWidth = 2 * dpr;
    lctx.beginPath(); lctx.moveTo(tx * S, ty * S); lctx.lineTo(X, Y); lctx.stroke();
    if (p.tipo === "dato") {
      lctx.fillStyle = "#fff"; lctx.shadowColor = `rgb(${col})`; lctx.shadowBlur = 8 * dpr;
      lctx.beginPath(); lctx.arc(X, Y, 2 * dpr, 0, 7); lctx.fill(); lctx.shadowBlur = 0;
    } else if (p.tipo === "foto") {
      const w = 9 * dpr, h = 7 * dpr;
      lctx.fillStyle = `rgba(${col},.25)`; lctx.strokeStyle = `rgba(${col},1)`; lctx.lineWidth = 1 * dpr;
      lctx.fillRect(X - w / 2, Y - h / 2, w, h); lctx.strokeRect(X - w / 2, Y - h / 2, w, h);
      lctx.beginPath(); lctx.moveTo(X - w / 2 + dpr, Y + h / 2 - dpr); lctx.lineTo(X - dpr, Y); lctx.lineTo(X + w / 2 - dpr, Y + h / 2 - dpr); lctx.stroke();
    } else {
      lctx.fillStyle = `rgba(${col},1)`; lctx.fillText(p.txt, X, Y - 6 * dpr);
      lctx.beginPath(); lctx.arc(X, Y, 1.5 * dpr, 0, 7); lctx.fill();
    }
    return true;
  });
  // Destellos al absorber en el borde del núcleo
  flashes = flashes.filter((f) => {
    f.a -= dt * 2.5;
    if (f.a <= 0) return false;
    lctx.globalAlpha = linksAlpha * f.a;
    lctx.strokeStyle = `rgba(${f.color},1)`; lctx.lineWidth = 1.5 * dpr;
    lctx.beginPath(); lctx.arc(f.xy[0] * S, f.xy[1] * S, (1 - f.a) * 12 * dpr + 2 * dpr, 0, 7); lctx.stroke();
    return true;
  });
  lctx.globalAlpha = 1;
}

// ---------------- Audio (voz de DAN) ----------------
const player = new Audio();
player.preload = "auto";
let audioUnlocked = false;

const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

function unlockAudio() {
  // iOS/Android necesitan un toque del usuario para permitir el sonido
  if (audioUnlocked) return;
  audioUnlocked = true;
  if (IS_IOS) return; // en iPhone el analizador de audio bloquea luego el micrófono: allí la esfera late de forma simulada
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const src = audioCtx.createMediaElementSource(player);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    analyserData = new Uint8Array(analyser.fftSize);
    src.connect(analyser);
    analyser.connect(audioCtx.destination);
  } catch { analyser = null; }
  if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
}
document.addEventListener("pointerdown", unlockAudio, { capture: true });

// Para no leer textos largos enteros: si es largo, DAN dice solo el principio y la pregunta final
function speechVersion(t) {
  if (t.length <= 600) return t;
  const sentences = t.match(/[^.!?¿¡]*[.!?]+|[^.!?]+$/g) || [t];
  let head = "";
  for (const x of sentences) { if ((head + x).length > 450) break; head += x; }
  if (!head) head = t.slice(0, 420) + ".";
  const lastQ = (t.match(/¿[^?]*\?\s*$/) || [""])[0];
  return (head.trim() + " El resto lo tienes en pantalla. " + (lastQ && !head.includes(lastQ) ? lastQ : "")).trim();
}

function plainForSpeech(text) {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_#>`|]/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\n{2,}/g, ". ")
    .replace(/\n/g, ", ")
    .replace(/\s{2,}/g, " ")
    .replace(/([.?!:])[,.]+/g, "$1")
    .trim();
}

function stopSpeaking() {
  player.pause();
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  fakeSpeech = false;
  if (mode === "speaking") setMode("idle");
}

// Modo conversación (partes): cuando DAN termina de hablar, se vuelve a abrir el micrófono solo
let conversa = false;
function onSpeechDone() {
  if (conversa && !busy && !listening && $("partePanel").classList.contains("hidden")) setTimeout(() => startListening(true), 250);
}

async function speak(text) {
  if (!store.voice) { onSpeechDone(); return; }
  // Solo los resúmenes para confirmar (parte o presupuesto) no se leen enteros: se dice la pregunta final.
  // El resto de respuestas se leen; si son muy largas, lo esencial del principio y la pregunta final.
  const lines = text.split("\n").filter((l) => l.trim());
  const q = (lines.at(-1) || "").trim();
  const campos = lines.filter((l) => /^\s*(\*\*[^*]{2,40}:\*\*|[-•*]\s|\d+[.)]\s)/.test(l)).length;
  const esResumen = campos >= 3 && /\?$/.test(q) && CONFIRM_RE.test(text.slice(-220));
  const clean = esResumen
    ? plainForSpeech("Te dejo el resumen en pantalla. " + q)
    : speechVersion(plainForSpeech(text));
  if (!clean) { onSpeechDone(); return; }
  if (azureVoice) {
    try {
      const r = await api("/api/tts", { text: clean }, true);
      if (r.status === 501) { azureVoice = false; return speakBrowser(clean); }
      if (!r.ok) throw new Error("tts " + r.status);
      const blob = await r.blob();
      if (player.src.startsWith("blob:")) URL.revokeObjectURL(player.src);
      player.src = URL.createObjectURL(blob);
      if (audioCtx && audioCtx.state === "suspended") await audioCtx.resume();
      if (!analyser) fakeSpeech = true;
      setMode("speaking");
      player.onended = () => { fakeSpeech = false; setMode("idle"); onSpeechDone(); };
      await player.play();
      return;
    } catch (e) {
      console.warn("Voz Azure falló, uso la del navegador", e);
    }
  }
  speakBrowser(clean);
}

function speakBrowser(text) {
  if (!("speechSynthesis" in window)) { onSpeechDone(); return; }
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "es-ES";
  u.pitch = 0.7;
  u.rate = 1.0;
  const voices = speechSynthesis.getVoices().filter((v) => v.lang.startsWith("es"));
  const male = voices.find((v) => /jorge|alvaro|álvaro|pablo|diego|male|hombre/i.test(v.name));
  if (male || voices[0]) u.voice = male || voices[0];
  u.onstart = () => { fakeSpeech = true; setMode("speaking"); };
  u.onend = u.onerror = () => { fakeSpeech = false; setMode("idle"); onSpeechDone(); };
  speechSynthesis.speak(u);
}

// Tocar el núcleo o el botón "Callar" calla a DAN
core.addEventListener("click", stopSpeaking);
$("btnStopVoice").onclick = () => { conversa = false; stopSpeaking(); };

// ---------------- API ----------------
async function api(path, body, raw = false) {
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + (store.token || "") },
    body: JSON.stringify(body),
  });
  if (r.status === 401 && path !== "/api/login") { logout(); throw new Error("Sesión caducada"); }
  if (raw) return r;
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || "Error " + r.status);
  return data;
}

// ---------------- Conversación ----------------
const log = $("log");

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function renderMarkdown(text) {
  const lines = escapeHtml(text).split("\n");
  let html = "", list = null;
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of lines) {
    const line = raw.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/^#{1,6}\s*(.*)$/, "<b>$1</b>");
    let m;
    if ((m = line.match(/^\s*[-•*]\s+(.*)$/))) { if (list !== "ul") { close(); html += "<ul>"; list = "ul"; } html += `<li>${m[1]}</li>`; }
    else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { if (list !== "ol") { close(); html += "<ol>"; list = "ol"; } html += `<li>${m[1]}</li>`; }
    else if (line.trim() === "") { close(); }
    else { close(); html += `<p>${line}</p>`; }
  }
  close();
  return html;
}

function addMessage(role, text, opts = {}) {
  const empty = log.querySelector(".empty");
  if (empty) empty.remove();
  const div = document.createElement("div");
  div.className = "msg " + (role === "user" ? "user" : "dan") + (opts.error ? " error" : "");
  let html = "";
  if (role !== "user") html += `<div class="tag">D.A.N.</div>`;
  if (opts.photo) html += `<img class="thumb" src="${opts.photo}" alt="Foto enviada">`;
  html += role === "user" ? `<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p>` : renderMarkdown(text);
  if (opts.sources && opts.sources.length) {
    html += `<div class="sources">Fuentes:` + opts.sources.map((s) =>
      `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener">↗ ${escapeHtml(s.title || s.url)}</a>`).join("") + `</div>`;
  }
  div.innerHTML = html;
  for (const pr of opts.presupuestos || []) div.appendChild(budgetCard(pr));
  if (role !== "user" && !opts.error) {
    const b = document.createElement("button");
    b.className = "replay";
    b.textContent = "🔊 Escuchar";
    b.onclick = () => { stopSpeaking(); speak(text); };
    div.appendChild(b);
  }
  log.appendChild(div);
  // Al llegar la respuesta de DAN, el núcleo se hace pequeño y el texto grande; con una consulta nueva vuelve a ser grande
  document.body.classList.toggle("reading", role !== "user");
  // Las respuestas de DAN se muestran desde el principio; lo del técnico, abajo del todo
  requestAnimationFrame(() => {
    if (role === "user" || opts.toBottom) log.scrollTop = log.scrollHeight;
    else log.scrollTop = Math.max(0, div.offsetTop - log.offsetTop - 6);
  });
  return div;
}

function budgetCard(pr) {
  const c = document.createElement("div");
  c.className = "budget";
  const ok = /^Enviado/.test(pr.correo || "");
  c.innerHTML = `<div class="b-title">📄 ${escapeHtml(pr.tipo || "Presupuesto")} ${escapeHtml(pr.numero)} · ${escapeHtml(pr.empresa)}</div>
    <div>${pr.tipo ? "" : "Total: "}<b>${escapeHtml(pr.total)}</b>${pr.precios_pendientes ? ` · <span class="warn">${pr.precios_pendientes} precio(s) pendiente(s)</span>` : ""}</div>
    <div class="${ok ? "ok" : "warn"}">${ok ? "✔ " : "⚠️ "}${escapeHtml(pr.correo || "")}</div>
    ${pr.driveUrl ? `<div class="ok">✔ <a href="${escapeHtml(pr.driveUrl)}" target="_blank" rel="noopener">Guardado en Drive</a></div>` : pr.drive && /^Guardado/.test(pr.drive) ? `<div class="ok">✔ ${escapeHtml(pr.drive)}</div>` : ""}`;
  if (pr.pdf) {
    const b = document.createElement("button");
    b.className = "replay";
    b.textContent = "Ver PDF";
    b.onclick = () => {
      const bytes = Uint8Array.from(atob(pr.pdf), (ch) => ch.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url; a.target = "_blank"; a.rel = "noopener"; a.download = `${pr.tipo || "Presupuesto"}-${pr.numero}.pdf`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    };
    c.appendChild(b);
  }
  return c;
}

function renderHistory() {
  log.innerHTML = "";
  document.body.classList.toggle("reading", history.length > 0 && history.at(-1).role === "assistant");
  if (!history.length) {
    log.innerHTML = `<div class="empty">Hola${store.name ? ", " + escapeHtml(store.name) : ""}. Soy DAN.<br>Pulsa <b>Hablar</b>, <b>Foto / PDF</b> o <b>Escribir</b>.</div>`;
    return;
  }
  for (const m of history) addMessage(m.role, m.content, { sources: m.sources, photo: null, presupuestos: m.presupuestos });
}

async function send(text) {
  text = (text || "").trim();
  if (busy) return;
  if (!text && !pendingPhoto) return;
  stopSpeaking();
  document.querySelectorAll(".quick").forEach((q) => q.remove());
  busy = true;
  setButtons(false);
  const photo = pendingPhoto;
  clearPhoto();
  const esPdf = photo && photo.media_type === "application/pdf";
  const shown = esPdf ? `📄 ${photo.name}${text ? "\n" + text : ""}` : text || "📷 (foto)";
  addMessage("user", shown, { photo: photo && !esPdf && photo.url });
  const msg = { role: "user", content: esPdf ? `[PDF adjunto: ${photo.name}] ${text}` : photo ? `[Foto adjunta] ${text}` : text };
  if (esPdf) msg.file = { media_type: photo.media_type, data: photo.data };
  history.push(msg);
  store.history = history;
  setMode("thinking");
  try {
    const payload = { messages: history.map(({ role, content, file }) => (file ? { role, content, file } : { role, content })) };
    if (photo && !esPdf) payload.image = { media_type: photo.media_type, data: photo.data };
    const data = await api("/api/chat", payload);
    const prs = data.presupuestos || [];
    history.push({ role: "assistant", content: data.text, sources: data.sources || [], presupuestos: prs.map(({ pdf, ...r }) => r) });
    store.history = history;
    addMessage("assistant", data.text, { sources: data.sources, presupuestos: prs });
    setMode("idle");
    if (data.parte) { conversa = false; openParte(data.parte); }
    else maybeQuickReplies(data.text);
    speak(data.text);
  } catch (e) {
    history.pop();
    store.history = history;
    addMessage("assistant", "⚠️ " + e.message, { error: true });
    setMode("idle");
  } finally {
    busy = false;
    setButtons(true);
  }
}

function setButtons(on) {
  for (const id of ["btnTalk", "btnPhoto", "btnParte"]) $(id).disabled = !on;
  document.querySelector(".send").disabled = !on;
}

// Botones rápidos cuando DAN pide confirmación (no hace falta escuchar todo el resumen)
const CONFIRM_RE = /(lo genero|lo env[ií]o|genero y env|est[aá] (todo )?bien|es correcto|lo confirmas|confirmas|¿env[ií]o|¿lo preparo|¿preparo el parte|¿todo correcto)/i;
function maybeQuickReplies(text) {
  const tail = text.slice(-220);
  if (!/\?\s*$/.test(text.trim()) || !CONFIRM_RE.test(tail)) return;
  const last = log.lastElementChild;
  if (!last) return;
  const row = document.createElement("div");
  row.className = "quick";
  const yes = document.createElement("button");
  yes.className = "btn primary";
  yes.textContent = "✔ Sí, enviar";
  yes.onclick = () => { row.remove(); stopSpeaking(); send("Sí, adelante."); };
  const fix = document.createElement("button");
  fix.className = "btn";
  fix.textContent = "✏️ Corregir";
  fix.onclick = () => { row.remove(); stopSpeaking(); startListening(false); };
  row.append(yes, fix);
  last.appendChild(row);
}

// ---------------- Escribir ----------------
const compose = $("compose"), textInput = $("textInput");
function openCompose(focus = true) {
  document.body.classList.remove("reading");
  compose.classList.remove("hidden");
  document.body.classList.add("typing");
  $("btnWrite").classList.add("active");
  if (focus) setTimeout(() => textInput.focus(), 50);
}
function closeCompose() {
  if (pendingPhoto) return;
  compose.classList.add("hidden");
  document.body.classList.remove("typing");
  $("btnWrite").classList.remove("active");
}
$("btnWrite").onclick = () => (compose.classList.contains("hidden") ? openCompose() : closeCompose());
$("textForm").onsubmit = (e) => {
  e.preventDefault();
  const t = textInput.value;
  textInput.value = "";
  autoGrow();
  send(t);
  if (!pendingPhoto) { textInput.blur(); closeCompose(); }
};
textInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !/Mobi|Android/i.test(navigator.userAgent)) { e.preventDefault(); $("textForm").requestSubmit(); }
});
function autoGrow() { textInput.style.height = "auto"; textInput.style.height = Math.min(textInput.scrollHeight, 120) + "px"; }
textInput.addEventListener("input", autoGrow);

// ---------------- Foto ----------------
$("btnPhoto").onclick = () => { releaseMic(); $("fileInput").click(); };
$("fileInput").onchange = async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (file) await usePhoto(file);
};

const MAX_PDF = 4.5 * 1024 * 1024;
const esAdjuntable = (f) => f && (/^image\//.test(f.type) || f.type === "application/pdf");

// PDF (por ejemplo un presupuesto de subcontrata): se manda tal cual a DAN
async function usePdf(file) {
  if (file.size > MAX_PDF) return addMessage("assistant", "⚠️ El PDF es demasiado grande (máximo 4,5 MB).", { error: true });
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    pendingPhoto = { media_type: "application/pdf", data: btoa(bin), name: file.name || "documento.pdf" };
    $("photoPreview").classList.add("hidden");
    $("pdfName").textContent = "📄 " + pendingPhoto.name;
    $("pdfName").classList.remove("hidden");
    $("photoChip").classList.remove("hidden");
    textInput.placeholder = "¿Qué hago con el PDF? (ej. pásalo a NANS con un 20 %)";
    openCompose();
  } catch {
    addMessage("assistant", "⚠️ No he podido leer el PDF.", { error: true });
  }
}

// Foto o PDF para una consulta (o foto para el parte si está abierto). Cámara, galería, archivo, arrastrar o pegar.
async function usePhoto(file) {
  if (!esAdjuntable(file)) return;
  const parteAbierto = !$("partePanel").classList.contains("hidden");
  if (file.type === "application/pdf") return parteAbierto ? undefined : usePdf(file);
  if (parteAbierto) return addParteFoto(file);
  try {
    pendingPhoto = await resizeImage(file, 1568, 0.85);
    $("photoPreview").src = pendingPhoto.url;
    $("photoPreview").classList.remove("hidden");
    $("pdfName").classList.add("hidden");
    $("photoChip").classList.remove("hidden");
    textInput.placeholder = "¿Qué quieres saber de la foto? (opcional)";
    openCompose();
  } catch {
    addMessage("assistant", "⚠️ No he podido leer la foto.", { error: true });
  }
}

// PC: pegar con Ctrl+V una captura o una foto copiada (por ejemplo de WhatsApp Web)
document.addEventListener("paste", (e) => {
  const items = [...(e.clipboardData?.items || [])].filter((i) => i.kind === "file" && (i.type.startsWith("image/") || i.type === "application/pdf"));
  if (!items.length) return;
  e.preventDefault();
  for (const it of items.slice(0, $("partePanel").classList.contains("hidden") ? 1 : 8)) usePhoto(it.getAsFile());
});

// PC: arrastrar y soltar fotos sobre la app
let dragDepth = 0;
document.addEventListener("dragenter", (e) => { if ([...(e.dataTransfer?.types || [])].includes("Files")) { dragDepth++; $("dropHint").classList.remove("hidden"); } });
document.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("dropHint").classList.add("hidden"); } });
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0; $("dropHint").classList.add("hidden");
  const files = [...(e.dataTransfer?.files || [])].filter(esAdjuntable);
  for (const f of files.slice(0, $("partePanel").classList.contains("hidden") ? 1 : 8)) usePhoto(f);
});
$("photoRemove").onclick = () => { clearPhoto(); closeCompose(); };
function clearPhoto() {
  pendingPhoto = null;
  $("photoChip").classList.add("hidden");
  textInput.placeholder = "Escribe tu consulta…";
}

function resizeImage(file, max, quality) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      let { width: w, height: h } = img;
      const k = Math.min(1, max / Math.max(w, h));
      w = Math.round(w * k); h = Math.round(h * k);
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      const dataUrl = c.toDataURL("image/jpeg", quality);
      resolve({ media_type: "image/jpeg", data: dataUrl.split(",")[1], url: dataUrl });
    };
    img.onerror = reject;
    img.src = url;
  });
}

// ---------------- Hablar (reconocimiento de voz del navegador) ----------------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false, finalText = "", interimText = "", recWatchdog = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const talkLabel = (t) => { $("btnTalk").querySelector("span:last-child").textContent = t; };

function resetTalk() {
  listening = false;
  clearTimeout(recWatchdog);
  $("btnTalk").classList.remove("active");
  talkLabel("Hablar");
  if (mode === "listening") setMode("idle");
}

function voiceFallback(msg) {
  // Si el dictado del navegador falla, abrimos el cuadro de texto: el micrófono del teclado del móvil también sirve
  addMessage("assistant", "⚠️ " + msg + " Mientras tanto, pulsa el micrófono del teclado para dictar.", { error: true });
  openCompose();
}

$("btnTalk").onclick = () => startListening(false);

// ---- Dictado grabando audio y transcribiendo en el servidor (Whisper). Funciona igual en iPhone y Android.
let useWhisper = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (window.AudioContext || window.webkitAudioContext));
let recSession = null;
let micLevel = 0;

function encodeWav(chunks, inRate, outRate = 16000) {
  let len = 0; for (const c of chunks) len += c.length;
  const data = new Float32Array(len); let o = 0; for (const c of chunks) { data.set(c, o); o += c.length; }
  const ratio = inRate / outRate, n = Math.floor(len / ratio);
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const ws = (off, str) => { for (let i = 0; i < str.length; i++) v.setUint8(off + i, str.charCodeAt(i)); };
  ws(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); ws(8, "WAVE"); ws(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, outRate, true); v.setUint32(28, outRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  ws(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    // media simple de las muestras que caen en cada hueco (filtro anti-aliasing básico)
    const a = Math.floor(i * ratio), b = Math.min(len, Math.floor((i + 1) * ratio));
    let sum = 0; for (let k = a; k < b; k++) sum += data[k];
    const x = Math.max(-1, Math.min(1, sum / Math.max(1, b - a)));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

function bytesToB64(bytes) {
  let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function recordWhisper(auto) {
  stopSpeaking();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    if (!auto) voiceFallback("No tengo permiso para usar el micrófono. Actívalo en los ajustes.");
    return;
  }
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  try { await ctx.resume(); } catch {}
  const src = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const chunks = [];
  const t0 = performance.now();
  let noise = 0.01, spoke = false, lastVoice = t0, done = false;
  const sess = { stop: null };
  recSession = sess;
  listening = true; setMode("listening"); $("btnTalk").classList.add("active"); talkLabel("Parar");
  stateLabel.textContent = "ESCUCHANDO… (pulsa Parar al terminar)";

  const finish = async (send, quiet = false) => {
    if (done) return; done = true;
    try { proc.disconnect(); src.disconnect(); } catch {}
    stream.getTracks().forEach((t) => t.stop()); // suelta el micrófono
    try { await ctx.close(); } catch {}
    recSession = null; micLevel = 0;
    resetTalk();
    if (!send || !spoke) { if (!auto && !spoke && !quiet) addMessage("assistant", "No te he oído. Pulsa Hablar y prueba otra vez.", { error: true }); return; }
    setMode("thinking"); stateLabel.textContent = "TRANSCRIBIENDO…";
    try {
      const r = await api("/api/stt", { audio: bytesToB64(encodeWav(chunks, ctx.sampleRate)) }, true);
      if (!r.ok) {
        // si el dictado del servidor falla, pasamos al del navegador
        useWhisper = false; setMode("idle");
        voiceFallback(`El dictado del servidor ha fallado (${r.status}). Vuelve a pulsar Hablar.`);
        return;
      }
      const d = await r.json().catch(() => ({}));
      setMode("idle");
      const t = String(d.text || "").trim();
      if (!t && !pendingPhoto) { addMessage("assistant", "No te he entendido. Pulsa Hablar y repite, por favor.", { error: true }); return; }
      send && sendText(t);
    } catch (e) {
      setMode("idle");
      addMessage("assistant", "⚠️ Error al transcribir: " + e.message, { error: true });
    }
  };
  sess.stop = () => finish(true);
  sess.abort = () => finish(false, true);

  proc.onaudioprocess = (ev) => {
    if (done) return;
    const x = ev.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(x));
    let sum = 0; for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
    const rms = Math.sqrt(sum / x.length);
    micLevel = Math.min(1, rms * 8);
    const now = performance.now();
    if (now - t0 < 400) { noise = Math.max(noise, rms); return; }       // medir ruido de fondo
    if (rms > Math.max(0.02, noise * 2.5)) { spoke = true; lastVoice = now; }
    if (spoke && now - lastVoice > 1500) finish(true);                   // 1,5 s de silencio tras hablar
    else if (!spoke && now - t0 > 8000) finish(false);                   // nadie habla
    else if (now - t0 > 60000) finish(true);                             // máximo 1 minuto
  };
  src.connect(proc);
  proc.connect(ctx.destination);
}

// Cerrar del todo micrófono y voz (en iPhone, si el micro sigue abierto la cámara sale en negro)
function releaseMic() {
  conversa = false;
  stopSpeaking();
  if (recSession && recSession.abort) recSession.abort();
  if (rec) { try { rec.onend = null; rec.abort(); } catch {} rec = null; resetTalk(); }
}
document.addEventListener("visibilitychange", () => { if (document.hidden) releaseMic(); });

function sendText(t) {
  send(t);
  if (!pendingPhoto) closeCompose();
}

let starting = false;
async function startListening(auto) {
  if (listening) {
    if (!auto) { if (recSession) recSession.stop(); else { try { rec && rec.stop(); } catch {} } }
    return;
  }
  if (busy || starting) return;
  starting = true;
  try { if (useWhisper) await recordWhisper(auto); else await openMic(auto); } finally { starting = false; }
}

async function openMic(auto) {
  if (!SR) {
    if (auto) return;
    voiceFallback("Este navegador no permite dictar por voz (usa Chrome en Android o Safari en iPhone).");
    return;
  }
  // Callar a DAN y liberar el audio antes de abrir el micrófono (si no, el móvil a veces no escucha)
  stopSpeaking();
  try { if (audioCtx && audioCtx.state === "running") await audioCtx.suspend(); } catch {}
  if (rec) { try { rec.onend = null; rec.onerror = null; rec.abort(); } catch {} rec = null; }
  await sleep(300);

  finalText = ""; interimText = "";
  const r = new SR();
  rec = r;
  r.lang = "es-ES";
  r.interimResults = true;
  r.continuous = false;
  r.maxAlternatives = 1;
  r.onstart = () => {
    clearTimeout(recWatchdog);
    listening = true; setMode("listening"); $("btnTalk").classList.add("active"); talkLabel("Parar");
  };
  r.onresult = (ev) => {
    let interim = "";
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      if (ev.results[i].isFinal) finalText += ev.results[i][0].transcript;
      else interim += ev.results[i][0].transcript;
    }
    interimText = interim;
    stateLabel.textContent = (finalText + interim).slice(-60) || LABELS.listening;
  };
  r.onerror = (ev) => {
    console.warn("Dictado:", ev.error);
    if (ev.error === "no-speech" || ev.error === "aborted" || auto) return;
    if (ev.error === "not-allowed" || ev.error === "service-not-allowed")
      voiceFallback("No tengo permiso para usar el micrófono. Actívalo en los ajustes del navegador.");
    else voiceFallback(`El dictado ha fallado (${ev.error}). Vuelve a pulsar Hablar.`);
  };
  r.onend = () => {
    if (rec !== r) return;
    resetTalk();
    rec = null;
    // Algunos móviles terminan sin marcar la última frase como "final": la usamos igual
    const t = (finalText || interimText).trim();
    if (t || pendingPhoto) { send(t); if (!pendingPhoto) closeCompose(); }
  };
  try {
    r.start();
    recWatchdog = setTimeout(() => {
      if (!listening && rec === r) { try { r.abort(); } catch {} rec = null; resetTalk(); if (!auto) voiceFallback("No he podido abrir el micrófono."); }
    }, 4000);
  } catch (e) {
    rec = null; resetTalk();
    if (!auto) voiceFallback("No he podido abrir el micrófono.");
  }
}


// ---------------- Partes de trabajo ----------------
let parteActual = null, parteFotos = [];
const INICIO_PARTE = "Vamos con el parte de trabajo. Cuéntame la avería: el cliente y la dirección, qué equipo es, qué le pasaba, qué has hecho, quién ha trabajado y cuántas horas.";

$("btnParte").onclick = () => {
  if (busy) return;
  stopSpeaking();
  history.push({ role: "user", content: "Quiero hacer un parte de trabajo." });
  history.push({ role: "assistant", content: INICIO_PARTE });
  store.history = history;
  addMessage("user", "📋 Parte de trabajo");
  addMessage("assistant", INICIO_PARTE);
  conversa = true;
  speak(INICIO_PARTE);
};

function openParte(p) {
  releaseMic();
  parteActual = p;
  parteFotos = [];
  $("parteResumen").innerHTML =
    `<b>${escapeHtml(p.cliente)}</b> · ${escapeHtml(p.direccion_servicio)}, ${escapeHtml(p.localidad)}<br>` +
    `${escapeHtml(p.equipo)} · ${escapeHtml(p.tipo_servicio)} · <b>${escapeHtml(p.estado)}</b><br>` +
    `Técnicos: ${escapeHtml(p.tecnicos.join(", "))} · ${escapeHtml(String(p.horas_totales))} h totales`;
  $("firmaNombre").value = p.contacto || "";
  $("parteError").textContent = "";
  renderFotos();
  $("partePanel").classList.remove("hidden");
  setupFirma();
  clearFirma();
}

function renderFotos() {
  const box = $("parteFotos");
  box.innerHTML = "";
  parteFotos.forEach((f, i) => {
    const d = document.createElement("div");
    d.innerHTML = `<img src="${f.url}" alt="Foto ${i + 1}"><button class="chip-x" aria-label="Quitar">✕</button>`;
    d.querySelector("button").onclick = () => { parteFotos.splice(i, 1); renderFotos(); };
    box.appendChild(d);
  });
  $("fotoCount").textContent = `(${parteFotos.length} de mínimo 2)`;
  updateEnviar();
}

$("btnParteFoto").onclick = () => { releaseMic(); $("parteFotoInput").click(); };
$("parteFotoInput").onchange = async (e) => {
  const files = [...(e.target.files || [])];
  e.target.value = "";
  for (const f of files) await addParteFoto(f);
};
async function addParteFoto(file) {
  if (parteFotos.length >= 8) { $("parteError").textContent = "Máximo 8 fotos."; return; }
  try { parteFotos.push(await resizeImage(file, 1280, 0.8)); renderFotos(); }
  catch { $("parteError").textContent = "No he podido leer la foto."; }
}

// Firma en pantalla
const firmaCanvas = $("firma");
let firmaCtx = null, firmaHecha = false, drawing = false, last = null;
function setupFirma() {
  const r = firmaCanvas.getBoundingClientRect();
  const k = window.devicePixelRatio || 1;
  firmaCanvas.width = Math.round(r.width * k);
  firmaCanvas.height = Math.round(r.height * k);
  firmaCtx = firmaCanvas.getContext("2d");
  firmaCtx.scale(k, k);
  firmaCtx.lineWidth = 2.4;
  firmaCtx.lineCap = "round";
  firmaCtx.lineJoin = "round";
  firmaCtx.strokeStyle = "#0b1f4d";
}
function clearFirma() {
  if (!firmaCtx) return;
  firmaCtx.save(); firmaCtx.setTransform(1, 0, 0, 1, 0, 0);
  firmaCtx.clearRect(0, 0, firmaCanvas.width, firmaCanvas.height); firmaCtx.restore();
  firmaHecha = false; updateEnviar();
}
const pos = (ev) => { const r = firmaCanvas.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };
firmaCanvas.addEventListener("pointerdown", (ev) => { drawing = true; last = pos(ev); firmaCanvas.setPointerCapture(ev.pointerId); ev.preventDefault(); });
firmaCanvas.addEventListener("pointermove", (ev) => {
  if (!drawing) return;
  const p = pos(ev);
  firmaCtx.beginPath(); firmaCtx.moveTo(last.x, last.y); firmaCtx.lineTo(p.x, p.y); firmaCtx.stroke();
  last = p;
  if (!firmaHecha) { firmaHecha = true; updateEnviar(); }
  ev.preventDefault();
});
const endDraw = () => { drawing = false; };
firmaCanvas.addEventListener("pointerup", endDraw);
firmaCanvas.addEventListener("pointercancel", endDraw);
$("btnFirmaBorrar").onclick = clearFirma;

function updateEnviar() { $("btnParteEnviar").disabled = !(parteFotos.length >= 2 && firmaHecha); }

function firmaPNG() {
  // Recorta y reduce la firma para que pese poco
  const out = document.createElement("canvas");
  const maxW = 600, k = Math.min(1, maxW / firmaCanvas.width);
  out.width = Math.round(firmaCanvas.width * k); out.height = Math.round(firmaCanvas.height * k);
  out.getContext("2d").drawImage(firmaCanvas, 0, 0, out.width, out.height);
  return out.toDataURL("image/png").split(",")[1];
}

$("btnParteCancelar").onclick = () => {
  $("partePanel").classList.add("hidden");
  addMessage("assistant", "Parte cancelado. Los datos siguen en la conversación por si quieres retomarlo.");
};

$("btnParteEnviar").onclick = async () => {
  const btn = $("btnParteEnviar");
  btn.disabled = true; btn.textContent = "Enviando…";
  $("parteError").textContent = "";
  setMode("thinking");
  try {
    const data = await api("/api/parte", {
      parte: parteActual,
      fotos: parteFotos.map((f) => f.data),
      firma: { png: firmaPNG(), nombre: $("firmaNombre").value.trim() },
    });
    $("partePanel").classList.add("hidden");
    const ok = /^Enviado/.test(data.correo || "");
    const txt = `Parte ${data.numero} terminado. ${ok ? "Lo he enviado a la oficina." : "Ojo: " + data.correo}`;
    history.push({ role: "assistant", content: txt });
    store.history = history;
    const div = addMessage("assistant", txt);
    div.insertBefore(budgetCard({ numero: data.numero, empresa: parteActual.empresa, total: `${parteFotos.length} fotos · firmado`, correo: data.correo, pdf: data.pdf, tipo: "Parte", driveUrl: data.drive }), div.querySelector(".replay"));
    setMode("idle");
    speak(txt);
  } catch (e) {
    $("parteError").textContent = e.message;
    setMode("idle");
  } finally {
    btn.textContent = "Enviar parte";
    updateEnviar();
  }
};

// ---------------- Cabecera ----------------
function paintVoice() { $("btnVoice").textContent = store.voice ? "🔊" : "🔇"; $("btnVoice").classList.toggle("off", !store.voice); }
$("btnVoice").onclick = () => { store.voice = !store.voice; if (!store.voice) stopSpeaking(); paintVoice(); };
$("btnNew").onclick = () => { stopSpeaking(); conversa = false; history = []; store.history = history; renderHistory(); };
$("btnLogout").onclick = () => logout();

// ---------------- Acceso ----------------
function logout() {
  store.token = null;
  stopSpeaking();
  $("login").classList.remove("hidden");
}
$("loginForm").onsubmit = async (e) => {
  e.preventDefault();
  $("loginError").textContent = "";
  try {
    const data = await api("/api/login", { codigo: $("codigo").value });
    store.token = data.token;
    if (store.name !== data.nombre) { history = []; store.history = history; }
    store.name = data.nombre;
    $("codigo").value = "";
    start();
  } catch (err) {
    $("loginError").textContent = err.message;
  }
};

async function start() {
  $("login").classList.add("hidden");
  $("userName").textContent = store.name;
  paintVoice();
  renderHistory();
  try {
    const r = await fetch("/api/status", { headers: { Authorization: "Bearer " + store.token } });
    if (r.status === 401) return logout();
    const s = await r.json();
    azureVoice = !!s.voz;
  } catch {}
}

if (store.token) start(); else logout();
if ("speechSynthesis" in window) speechSynthesis.getVoices();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
