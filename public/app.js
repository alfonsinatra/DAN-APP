// D.A.N. - app del técnico (PWA)
"use strict";

const $ = (id) => document.getElementById(id);
const store = {
  get token() { return localStorage.getItem("dan_token"); },
  set token(v) { v ? localStorage.setItem("dan_token", v) : localStorage.removeItem("dan_token"); },
  get name() { return localStorage.getItem("dan_name") || ""; },
  set name(v) { localStorage.setItem("dan_name", v || ""); },
  get conduccion() { return localStorage.getItem("dan_conduccion") === "on"; },
  set conduccion(v) { localStorage.setItem("dan_conduccion", v ? "on" : "off"); },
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
  const ah = document.getElementById("avHablar");
  if (ah) { ah.classList.toggle("on", m === "listening"); document.getElementById("avHablarTxt").textContent = m === "listening" ? "ESCUCHANDO… (toca para parar)" : m === "thinking" ? "PENSANDO…" : m === "speaking" ? "DAN HABLANDO… (toca para contestar)" : "HÁBLALE A DAN"; }
  const ch = document.getElementById("condHablar");
  if (ch) { ch.classList.toggle("on", m === "listening"); ch.querySelector("span").textContent = m === "listening" ? "ESCUCHANDO… (toca para parar)" : m === "thinking" ? "PENSANDO…" : m === "speaking" ? "HABLANDO… (toca para callar)" : "HABLAR"; }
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

// ---------------- HUD mientras piensa: paneles que se abren (consola, manual, web, foto), marcas FAAC/CLEMSA,
// y todo acaba absorbido por el núcleo, que se ilumina ----------------
const linksCanvas = $("links");
const lctx = linksCanvas.getContext("2d");
let trineos = [], regalos = [], nextTrineo = 0, nextRegalo = 0;
let paneles = [], marcas = [], flashes = [], linksAlpha = 0, absorb = 0, lastLinks = 0, wasThinking = false, nextPanel = 0, nextMarca = 0, marcaIdx = 0;
// Coordenadas normalizadas 0..1 sobre el lienzo (24 % mayor que la escena); núcleo en el centro
const C = 0.5, R_CORE = 0.172;
const AZUL = "92,200,255", NARANJA = "255,154,60";
// Huecos alrededor del núcleo donde se abren los paneles (centro x, y)
const HUECOS = [[0.27, 0.22], [0.73, 0.22], [0.25, 0.5], [0.75, 0.5], [0.27, 0.78], [0.73, 0.78]];
const PW = 0.3, PH = 0.15;
const CONTENIDO = [
  { tipo: "consola", titulo: "CONSOLA // DAN", lineas: ["> dan.query('FAAC 740')", "  GET manual.pdf  200 OK", "  bornas[1..12] ... ok", "  E12 -> fotocélula", "> analizar(foto)", "  match 0.97 ✓"] },
  { tipo: "consola", titulo: "LOG // DIAGNÓSTICO", lines: null, lineas: ["> leer leds DL1-DL6", "  DL3 off -> STOP", "> check 24V ... 23.8V", "  encoder ok", "> fuerza motor 60%", "  OK"] },
  { tipo: "consola", titulo: "CLEMSA // MUTANCODE", lineas: ["> rx.scan(433.92)", "  código 0x3F7A", "  canal 2 ... ok", "> grabar emisor", "  memoria 12/200", "  ✓ guardado"] },
  { tipo: "manual", titulo: "MANUAL FAAC 780D" },
  { tipo: "manual", titulo: "FICHA CLEMSA AB" },
  { tipo: "manual", titulo: "EN 12453 // NORMA" },
  { tipo: "web", titulo: "WEB // faac.es" },
  { tipo: "web", titulo: "WEB // clemsa.es" },
  { tipo: "foto", titulo: "IMG_0423.JPG" },
];
let contIdx = 0;

function nuevoPanel(now) {
  const libres = HUECOS.map((_, i) => i).filter((i) => !paneles.some((p) => p.hueco === i));
  if (!libres.length) return;
  const hueco = libres[(Math.random() * libres.length) | 0];
  const [cx, cy] = HUECOS[hueco];
  const ang = Math.atan2(cy - C, cx - C);
  // punto del panel más cercano al núcleo (donde engancha el conector)
  const ax = cx - Math.sign(cx - C) * (Math.abs(cx - C) > 0.05 ? PW / 2 : 0);
  const ay = Math.abs(cx - C) > 0.25 ? cy : cy - Math.sign(cy - C) * PH / 2;
  const cont = CONTENIDO[contIdx++ % CONTENIDO.length];
  paneles.push({ hueco, cx, cy, ax, ay, ex: C + Math.cos(Math.atan2(ay - C, ax - C)) * R_CORE, ey: C + Math.sin(Math.atan2(ay - C, ax - C)) * R_CORE,
    ang, t0: now, dur: 1.9 + Math.random() * 0.8, cont, color: Math.random() < 0.75 ? AZUL : NARANJA, hecho: false });
}

function esquinas(x, y, w, h, l) {
  lctx.beginPath();
  lctx.moveTo(x, y + l); lctx.lineTo(x, y); lctx.lineTo(x + l, y);
  lctx.moveTo(x + w - l, y); lctx.lineTo(x + w, y); lctx.lineTo(x + w, y + l);
  lctx.moveTo(x + w, y + h - l); lctx.lineTo(x + w, y + h); lctx.lineTo(x + w - l, y + h);
  lctx.moveTo(x + l, y + h); lctx.lineTo(x, y + h); lctx.lineTo(x, y + h - l);
  lctx.stroke();
}

function dibujarPanel(p, S, t, dpr) {
  const T_LINEA = 0.3, T_ABRIR = 0.25, T_CERRAR = 0.22, T_VIAJE = 0.4;
  const tCerrar = T_LINEA + T_ABRIR + p.dur;
  const col = p.color;
  // conector desde el núcleo hasta el panel (se dibuja y luego se apaga)
  const kLinea = Math.min(1, t / T_LINEA);
  const fin = tCerrar + T_CERRAR + T_VIAJE;
  const aLinea = t > fin ? Math.max(0, 1 - (t - fin) * 4) : 1;
  if (aLinea <= 0) return false;
  lctx.globalAlpha = linksAlpha * aLinea;
  lctx.strokeStyle = `rgba(${col},.9)`; lctx.lineWidth = 1.4 * dpr;
  lctx.shadowColor = `rgb(${col})`; lctx.shadowBlur = 8 * dpr;
  const mx = p.ex + (p.ax - p.ex) * kLinea, my = p.ey + (p.ay - p.ey) * kLinea;
  lctx.beginPath(); lctx.moveTo(p.ex * S, p.ey * S); lctx.lineTo(mx * S, my * S); lctx.stroke();
  lctx.shadowBlur = 0;
  lctx.fillStyle = `rgba(${col},.9)`;
  lctx.beginPath(); lctx.arc(p.ex * S, p.ey * S, 2 * dpr, 0, 7); lctx.fill();
  if (kLinea >= 1) { lctx.beginPath(); lctx.arc(p.ax * S, p.ay * S, 2.4 * dpr, 0, 7); lctx.fill(); }

  // panel: se abre, muestra contenido, se cierra hacia el conector
  let k = 0;
  if (t > T_LINEA && t < tCerrar) k = Math.min(1, (t - T_LINEA) / T_ABRIR);
  else if (t >= tCerrar && t < tCerrar + T_CERRAR) k = 1 - (t - tCerrar) / T_CERRAR;
  if (k > 0) {
    const e = 1 - Math.pow(1 - k, 3);
    const w = PW * S * (t >= tCerrar ? e : 1), h = PH * S * e;
    const cx = (t >= tCerrar ? p.ax + (p.cx - p.ax) * e : p.cx) * S, cy = (t >= tCerrar ? p.ay + (p.cy - p.ay) * e : p.cy) * S;
    const x = cx - w / 2, y = cy - h / 2;
    // haz de luz que proyecta el panel desde el núcleo (holograma)
    const lado = Math.abs(p.cx - C) > 0.25;
    const ox = p.ex * S, oy = p.ey * S;
    const [b1, b2] = lado
      ? (p.cx < C ? [[x + w, y], [x + w, y + h]] : [[x, y], [x, y + h]])
      : (p.cy < C ? [[x, y + h], [x + w, y + h]] : [[x, y], [x + w, y]]);
    const gb = lctx.createLinearGradient(ox, oy, (b1[0] + b2[0]) / 2, (b1[1] + b2[1]) / 2);
    gb.addColorStop(0, `rgba(${col},.45)`); gb.addColorStop(1, `rgba(${col},.06)`);
    lctx.fillStyle = gb;
    lctx.beginPath(); lctx.moveTo(ox, oy); lctx.lineTo(b1[0], b1[1]); lctx.lineTo(b2[0], b2[1]); lctx.closePath(); lctx.fill();
    lctx.strokeStyle = `rgba(${col},.35)`; lctx.lineWidth = 0.7 * dpr;
    lctx.beginPath(); lctx.moveTo(b1[0], b1[1]); lctx.lineTo(ox, oy); lctx.lineTo(b2[0], b2[1]); lctx.stroke();
    // panel holográfico: fondo translúcido del color, líneas de barrido y borde de neón
    const gf = lctx.createLinearGradient(0, y, 0, y + h);
    gf.addColorStop(0, `rgba(${col},.22)`); gf.addColorStop(1, `rgba(${col},.08)`);
    lctx.fillStyle = gf; lctx.fillRect(x, y, w, h);
    lctx.fillStyle = `rgba(${col},.07)`;
    for (let yy = y + ((t * 20 * dpr) % (4 * dpr)); yy < y + h; yy += 4 * dpr) lctx.fillRect(x, yy, w, 1 * dpr);
    lctx.shadowColor = `rgb(${col})`; lctx.shadowBlur = 10 * dpr;
    lctx.strokeStyle = `rgba(${col},.9)`; lctx.lineWidth = 1.2 * dpr; lctx.strokeRect(x, y, w, h);
    lctx.strokeStyle = "rgba(255,255,255,.95)"; lctx.lineWidth = 1.6 * dpr; esquinas(x, y, w, h, 7 * dpr);
    lctx.shadowBlur = 0;
    if (k >= 1) dibujarContenido(p, x, y, w, h, t - T_LINEA - T_ABRIR, dpr, col);
  }
  // al cerrarse, el contenido viaja como un destello hasta el núcleo
  const tv = t - tCerrar - T_CERRAR;
  if (tv >= 0 && tv < T_VIAJE) {
    const f = tv / T_VIAJE, q = f * f;
    const X = (p.ax + (p.ex - p.ax) * q) * S, Y = (p.ay + (p.ey - p.ay) * q) * S;
    lctx.fillStyle = "#fff"; lctx.shadowColor = `rgb(${col})`; lctx.shadowBlur = 12 * dpr;
    lctx.beginPath(); lctx.arc(X, Y, (3.5 - f * 1.5) * dpr, 0, 7); lctx.fill(); lctx.shadowBlur = 0;
  } else if (tv >= T_VIAJE && !p.hecho) {
    p.hecho = true;
    absorb = Math.min(0.8, absorb + 0.22);
    flashes.push({ x: p.ex, y: p.ey, a: 1, color: col });
  }
  return true;
}

function dibujarContenido(p, x, y, w, h, tc, dpr, col) {
  const fs = Math.max(7, w * 0.058);
  lctx.save();
  lctx.beginPath(); lctx.rect(x, y, w, h); lctx.clip();
  // cabecera
  lctx.fillStyle = `rgba(${col},.35)`; lctx.fillRect(x, y, w, fs * 1.6);
  lctx.shadowColor = `rgb(${col})`; lctx.shadowBlur = 6 * dpr;
  lctx.fillStyle = "#fff"; lctx.font = `700 ${fs}px ui-monospace, Menlo, monospace`;
  lctx.textAlign = "left"; lctx.textBaseline = "middle";
  lctx.fillText(p.cont.titulo, x + fs * 0.6, y + fs * 0.85);
  const parpadeo = Math.sin(tc * 12) > 0;
  lctx.fillStyle = parpadeo ? "#7dffb5" : `rgba(${col},.4)`;
  lctx.beginPath(); lctx.arc(x + w - fs * 0.8, y + fs * 0.8, fs * 0.25, 0, 7); lctx.fill();
  const top = y + fs * 2.3, lh = fs * 1.25, left = x + fs * 0.6, ancho = w - fs * 1.2;
  lctx.font = `500 ${fs * 0.92}px ui-monospace, Menlo, monospace`;
  const tipo = p.cont.tipo;
  if (tipo === "consola") {
    // líneas que se escriben solas
    let chars = Math.floor(tc * 34);
    const max = Math.floor((h - fs * 2.3) / lh);
    const ls = p.cont.lineas;
    let fila = 0;
    for (let i = 0; i < ls.length && chars > 0; i++) {
      const vis = ls[i].slice(0, chars);
      chars -= ls[i].length + 3;
      const yy = top + (fila++ - Math.max(0, Math.min(ls.length, i + 1) - max)) * lh;
      if (yy < top - 1) continue;
      lctx.fillStyle = ls[i].startsWith(">") ? "#e8f6ff" : ls[i].includes("✓") || ls[i].includes("OK") || ls[i].includes("ok") ? "#7dffb5" : `rgba(${col},.95)`;
      lctx.fillText(vis + (chars <= 0 && parpadeo ? "▌" : ""), left, yy);
    }
  } else if (tipo === "manual") {
    // páginas de un manual: esquema a la izquierda y texto en barras que va apareciendo
    const dw = ancho * 0.36, dh = h - fs * 3;
    lctx.strokeStyle = `rgba(${col},.8)`; lctx.lineWidth = 0.8 * dpr;
    lctx.strokeRect(left, top - fs * 0.5, dw, dh);
    for (let i = 0; i < 4; i++) { const yy = top + i * dh / 4; lctx.beginPath(); lctx.moveTo(left + dw * 0.15, yy); lctx.lineTo(left + dw * 0.85, yy); lctx.stroke(); }
    lctx.beginPath(); lctx.arc(left + dw * 0.5, top + dh * 0.45, dw * 0.16, 0, 7); lctx.stroke();
    const n = Math.min(6, Math.floor(tc * 4));
    for (let i = 0; i < n; i++) {
      lctx.fillStyle = i === 0 ? `rgba(${col},.9)` : `rgba(${col},.55)`;
      lctx.fillRect(left + dw + fs * 0.7, top - fs * 0.3 + i * lh * 0.8, (ancho - dw - fs) * (i === 0 ? 0.7 : 0.55 + ((i * 37) % 40) / 100), fs * 0.45);
    }
    // línea de lectura
    const sy = top - fs * 0.5 + ((tc * 0.6) % 1) * dh;
    lctx.fillStyle = `rgba(${col},.25)`; lctx.fillRect(left + dw + fs * 0.5, sy, ancho - dw - fs * 0.5, fs * 0.25);
  } else if (tipo === "web") {
    lctx.strokeStyle = `rgba(${col},.7)`; lctx.lineWidth = 0.8 * dpr;
    lctx.strokeRect(left, top - fs * 0.6, ancho, fs * 1.2);
    lctx.fillStyle = "#e8f6ff";
    lctx.fillText(("buscar: " + (p.cont.titulo.includes("clemsa") ? "receptor clemsa" : "cuadro faac 780d")).slice(0, Math.floor(tc * 30)), left + fs * 0.4, top);
    const prog = Math.min(1, tc / 1.2);
    lctx.fillStyle = `rgba(${col},.9)`; lctx.fillRect(left, top + fs * 0.9, ancho * prog, fs * 0.25);
    if (prog >= 1) {
      const n = Math.min(3, Math.floor((tc - 1.2) * 5) + 1);
      for (let i = 0; i < n; i++) {
        const yy = top + fs * 1.9 + i * lh;
        lctx.fillStyle = "#7dffb5"; lctx.fillRect(left, yy - fs * 0.25, fs * 0.5, fs * 0.5);
        lctx.fillStyle = `rgba(${col},.6)`; lctx.fillRect(left + fs, yy - fs * 0.2, ancho * (0.75 - i * 0.12), fs * 0.4);
      }
    }
  } else if (tipo === "foto") {
    const fw = ancho * 0.55, fh = h - fs * 3;
    lctx.strokeStyle = `rgba(${col},.9)`; lctx.lineWidth = 0.8 * dpr;
    lctx.strokeRect(left, top - fs * 0.5, fw, fh);
    lctx.beginPath(); lctx.moveTo(left + fw * 0.1, top - fs * 0.5 + fh * 0.85); lctx.lineTo(left + fw * 0.4, top + fh * 0.25); lctx.lineTo(left + fw * 0.6, top + fh * 0.55); lctx.lineTo(left + fw * 0.9, top - fs * 0.5 + fh * 0.85); lctx.stroke();
    const sy = top - fs * 0.5 + ((tc * 0.8) % 1) * fh;
    lctx.fillStyle = "rgba(125,255,181,.6)"; lctx.fillRect(left, sy, fw, 1.2 * dpr);
    const datos = ["cuadro: 780D", "leds: 3/6", "borna 7: suelta", "conf. 97 %"];
    lctx.font = `500 ${fs * 0.82}px ui-monospace, Menlo, monospace`;
    for (let i = 0; i < Math.min(4, Math.floor(tc * 2.2)); i++) {
      lctx.fillStyle = i === 2 ? `rgb(${NARANJA})` : "#e8f6ff";
      lctx.fillText(datos[i], left + fw + fs * 0.5, top + i * lh);
    }
  }
  lctx.restore();
}

// Logos oficiales (con permiso de las marcas). Si aún no están en /marcas/, se usa el nombre en estilo HUD.
const LOGOS = {};
for (const n of ["FAAC", "CLEMSA"]) {
  for (const ext of ["png"]) {
    const img = new Image();
    img.onload = () => { if (!LOGOS[n]) LOGOS[n] = img; };
    img.src = `/marcas/${n.toLowerCase()}.${ext}`;
  }
}

// Marcas FAAC y CLEMSA que vuelan hacia el núcleo
function dibujarMarca(m, S, t, dpr) {
  const dur = 1.1;
  const f = t / dur;
  if (f >= 1) {
    absorb = Math.min(0.8, absorb + 0.3);
    flashes.push({ x: C, y: C, a: 1, color: m.color, grande: true });
    return false;
  }
  const q = f * f;
  const x = (m.x + (C - m.x) * q) * S, y = (m.y + (C - m.y) * q) * S;
  const esc = 1 - q * 0.75;
  const fs = S * 0.042 * esc;
  lctx.globalAlpha = linksAlpha * Math.min(1, f * 5) * (1 - Math.max(0, f - 0.8) * 5);
  const logo = LOGOS[m.txt];
  if (logo && logo.naturalWidth) {
    // logo en neón (ya trae su brillo): sin caja, solo esquinas HUD
    const lh = fs * 1.9, lw = lh * (logo.naturalWidth / logo.naturalHeight);
    lctx.strokeStyle = `rgba(${m.color},.8)`; lctx.lineWidth = 1.2 * dpr;
    esquinas(x - lw / 2, y - lh / 2, lw, lh, 6 * dpr * esc);
    lctx.drawImage(logo, x - lw / 2, y - lh / 2, lw, lh);
    return true;
  }
  lctx.font = `800 ${fs}px "Arial Black", Arial, sans-serif`;
  lctx.textAlign = "center"; lctx.textBaseline = "middle";
  const tw = lctx.measureText(m.txt).width + fs * 0.9, th = fs * 1.5;
  lctx.fillStyle = "rgba(4,14,28,.8)"; lctx.fillRect(x - tw / 2, y - th / 2, tw, th);
  lctx.strokeStyle = `rgb(${m.color})`; lctx.lineWidth = 1.2 * dpr; esquinas(x - tw / 2, y - th / 2, tw, th, 5 * dpr * esc);
  lctx.fillStyle = "#fff"; lctx.shadowColor = `rgb(${m.color})`; lctx.shadowBlur = 10 * dpr;
  lctx.fillText(m.txt, x, y + fs * 0.05); lctx.shadowBlur = 0;
  return true;
}

// ---- Navidad: trineo con renos en neón que cruza por encima y entra en el núcleo, y regalos que salen de él ----
function neon(color, dpr, ancho = 1.6) { lctx.strokeStyle = `rgb(${color})`; lctx.lineWidth = ancho * dpr; lctx.shadowColor = `rgb(${color})`; lctx.shadowBlur = 9 * dpr; lctx.lineCap = "round"; lctx.lineJoin = "round"; }
// ---- sprite del trineo (coordenadas locales, mirando a la derecha; unidad ≈ 1px a escala 1) ----
const TRINEO_RENOS = [ // [x, y, fase]
  [238, -66, 0.0],
  [184, -44, 1.1], [172, -72, 2.3],
  [124, -26, 0.6], [112, -54, 1.8],
  [64, -8, 2.9], [52, -36, 0.3],
];
function trineoPierna(p, x, y, a1, l1, a2, l2) {
  // a = ángulo desde la vertical hacia delante (+x)
  const kx = x + Math.sin(a1) * l1, ky = y + Math.cos(a1) * l1;
  const hx = kx + Math.sin(a2) * l2, hy = ky + Math.cos(a2) * l2;
  p.moveTo(x, y); p.lineTo(kx, ky); p.lineTo(hx, hy);
}
function pintarTrineo(ctx, t, glow, AZ, NA) {
  const cuerpo = new Path2D(), patas = new Path2D(), cuernos = new Path2D(), riendas = new Path2D();
  const narices = [];
  const enganches = [];
  for (const [x0, y0, fase] of TRINEO_RENOS) {
    const p = t * 9 + fase;            // ciclo de galope
    const s = Math.sin(p), c = Math.cos(p);
    const x = x0, y = y0 - s * 3.2;
    const inc = -0.12 + c * 0.1;        // cabeceo del cuerpo
    const ci = Math.cos(inc), si = Math.sin(inc);
    const K = 0.82, P = (lx, ly) => [x + (lx * ci - ly * si) * K, y + (lx * si + ly * ci) * K];
    // cuerpo
    const [bx, by] = P(0, 0);
    cuerpo.ellipse(bx, by, 19 * K, 7.5 * K, inc, 0, Math.PI * 2);
    // pecho + cuello
    let q = [P(7, -6), P(16, -13), P(21, -19), P(27, -17), P(21, -4), P(15, 6)];
    cuerpo.moveTo(...q[0]); for (const v of q.slice(1)) cuerpo.lineTo(...v); cuerpo.closePath();
    // cabeza con hocico
    const [hx, hy] = P(26, -19);
    cuerpo.moveTo(hx + 9, hy); cuerpo.ellipse(hx + 2, hy + 1, 7.5 * K, 3.6 * K, inc + 0.3, 0, Math.PI * 2);
    // oreja
    q = [P(22, -21), P(17, -26), P(25, -22)]; cuerpo.moveTo(...q[0]); cuerpo.lineTo(...q[1]); cuerpo.lineTo(...q[2]); cuerpo.closePath();
    // cola
    q = [P(-17, -4), P(-25, -11), P(-18, 1)]; cuerpo.moveTo(...q[0]); cuerpo.lineTo(...q[1]); cuerpo.lineTo(...q[2]); cuerpo.closePath();
    // cuernos
    const [ax, ay] = P(23, -22);
    const ram = (dx, dy) => { const [ex, ey] = P(23 + dx, -22 + dy); return [ex, ey]; };
    cuernos.moveTo(ax, ay); cuernos.quadraticCurveTo(...ram(-10, -6), ...ram(-14, -18));
    cuernos.moveTo(...ram(-6, -6)); cuernos.lineTo(...ram(-2, -14));
    cuernos.moveTo(...ram(-11, -11)); cuernos.lineTo(...ram(-8, -19));
    cuernos.moveTo(...ram(-12, -9)); cuernos.lineTo(...ram(-20, -12));
    cuernos.moveTo(ax + 1, ay); cuernos.quadraticCurveTo(...ram(-3, -9), ...ram(-1, -17));
    cuernos.moveTo(...ram(-2, -10)); cuernos.lineTo(...ram(4, -14));
    // patas: salto (delanteras plegadas hacia delante, traseras estiradas atrás) que se cierra y abre
    const abre = (s + 1) / 2;           // 0 recogido, 1 estirado
    const [fx, fy] = P(12, 3), [tx, ty] = P(-13, 2);
    trineoPierna(patas, fx, fy, 0.9 + abre * 0.9, 10, 0.2 + abre * 1.8, 10);
    trineoPierna(patas, fx - 3, fy, 0.6 + abre * 0.8, 10, -0.1 + abre * 1.6, 10);
    trineoPierna(patas, tx, ty, -0.3 - abre * 1.0, 11, -1.4 - abre * 0.6 + 0.5, 11);
    trineoPierna(patas, tx + 3, ty, -0.1 - abre * 0.9, 11, -1.2 - abre * 0.6 + 0.6, 11);
    narices.push(P(34, -17));
    enganches.push(P(6, -3));
  }
  // ---- trineo ----
  const tb = Math.sin(t * 4.5) * 2.5;  // balanceo suave
  const tri = new Path2D();
  // caja con respaldo curvo
  tri.moveTo(-146, -40 + tb);
  tri.bezierCurveTo(-158, -46 + tb, -164, -30 + tb, -152, -26 + tb);
  tri.bezierCurveTo(-148, -10 + tb, -146, 2 + tb, -134, 8 + tb);
  tri.lineTo(-62, 8 + tb);
  tri.bezierCurveTo(-48, 6 + tb, -40, -6 + tb, -36, -16 + tb);
  tri.bezierCurveTo(-34, -24 + tb, -42, -26 + tb, -46, -20 + tb);
  tri.bezierCurveTo(-52, -10 + tb, -66, -12 + tb, -80, -14 + tb);
  tri.lineTo(-126, -14 + tb);
  tri.bezierCurveTo(-134, -18 + tb, -136, -36 + tb, -146, -40 + tb);
  tri.closePath();
  const pat = new Path2D(); // patines con rizo delantero y puntales
  pat.moveTo(-150, 24 + tb); pat.lineTo(-40, 24 + tb);
  pat.bezierCurveTo(-24, 24 + tb, -18, 10 + tb, -26, 4 + tb);
  pat.bezierCurveTo(-32, 0 + tb, -38, 8 + tb, -32, 12 + tb);
  pat.moveTo(-160, 30 + tb); pat.lineTo(-52, 30 + tb);
  pat.moveTo(-128, 8 + tb); pat.lineTo(-132, 30 + tb);
  pat.moveTo(-72, 8 + tb); pat.lineTo(-76, 30 + tb);
  // Papá Noel (naranja): cuerpo, cabeza, gorro con borla, brazo con riendas
  const pn = new Path2D();
  pn.moveTo(-116, -14 + tb); pn.bezierCurveTo(-118, -36 + tb, -108, -48 + tb, -96, -48 + tb);
  pn.bezierCurveTo(-86, -48 + tb, -80, -36 + tb, -82, -14 + tb); pn.closePath();
  pn.moveTo(-89, -56 + tb); pn.arc(-96, -56 + tb, 7, 0, Math.PI * 2);
  const borla = Math.sin(t * 6) * 3;
  pn.moveTo(-103, -60 + tb); pn.quadraticCurveTo(-104, -74 + tb, -120 + borla * 0.3, -70 + tb + borla); pn.lineTo(-89, -61 + tb); pn.closePath();
  pn.moveTo(-117 + borla * 0.3, -70 + tb + borla); pn.arc(-120 + borla * 0.3, -70 + tb + borla, 3.2, 0, Math.PI * 2);
  const barba = new Path2D(); barba.moveTo(-102, -53 + tb); barba.quadraticCurveTo(-100, -40 + tb, -92, -40 + tb); barba.quadraticCurveTo(-88, -46 + tb, -89, -53 + tb); barba.closePath();
  const brazo = new Path2D(); brazo.moveTo(-90, -36 + tb); brazo.quadraticCurveTo(-78, -30 + tb, -66, -34 + tb);
  // saco con regalos
  const saco = new Path2D();
  saco.moveTo(-142, -30 + tb); saco.bezierCurveTo(-150, -56 + tb, -122, -66 + tb, -116, -44 + tb);
  saco.bezierCurveTo(-114, -34 + tb, -118, -28 + tb, -124, -26 + tb); saco.closePath();
  saco.rect(-114, -40 + tb, 9, 9);
  // riendas: de la mano a cada reno, ondulando
  for (let i = 0; i < enganches.length; i++) {
    const [ex, ey] = enganches[i];
    const mx = (-66 + ex) / 2, my = (-34 + tb + ey) / 2 + 10 + Math.sin(t * 7 + i) * 3;
    riendas.moveTo(-66, -34 + tb); riendas.quadraticCurveTo(mx, my, ex, ey);
  }
  // ---- pintar en neón ----
  const az = `rgb(${AZ})`, na = `rgb(${NA})`;
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.shadowColor = az; ctx.shadowBlur = glow;
  ctx.strokeStyle = `rgba(${AZ},.55)`; ctx.lineWidth = 1; ctx.stroke(riendas);
  ctx.fillStyle = `rgba(${AZ},.92)`; ctx.fill(cuerpo); ctx.fill(tri, "nonzero");
  ctx.strokeStyle = az; ctx.lineWidth = 2.6; ctx.stroke(patas); ctx.lineWidth = 3; ctx.stroke(pat);
  ctx.lineWidth = 1.8; ctx.stroke(cuernos);
  // brillo interior (tubo de neón)
  ctx.shadowBlur = 0; ctx.strokeStyle = "rgba(225,248,255,.9)"; ctx.lineWidth = 1.1; ctx.stroke(patas); ctx.stroke(pat);
  ctx.lineWidth = 0.9; ctx.stroke(tri);
  ctx.shadowColor = na; ctx.shadowBlur = glow;
  ctx.fillStyle = `rgba(${NA},.95)`; ctx.fill(pn); ctx.fill(saco);
  ctx.strokeStyle = na; ctx.lineWidth = 3.2; ctx.stroke(brazo);
  ctx.shadowBlur = 0; ctx.strokeStyle = "rgba(255,236,210,.9)"; ctx.lineWidth = 0.9; ctx.stroke(pn); ctx.stroke(saco);
  ctx.fillStyle = "rgba(255,240,225,.95)"; ctx.fill(barba);
  // nariz del reno que va delante
  const [nx, ny] = narices[0];
  ctx.shadowColor = na; ctx.shadowBlur = glow * 1.6; ctx.fillStyle = "rgb(255,190,120)";
  ctx.beginPath(); ctx.arc(nx, ny, 2.6 + Math.sin(t * 10) * 0.6, 0, Math.PI * 2); ctx.fill();
  ctx.shadowBlur = 0;
}

function estrella4(x, y, r) { lctx.moveTo(x, y - r); lctx.quadraticCurveTo(x, y, x + r, y); lctx.quadraticCurveTo(x, y, x, y + r); lctx.quadraticCurveTo(x, y, x - r, y); lctx.quadraticCurveTo(x, y, x, y - r); }
function dibujarTrineo(tr, S, t, dpr) {
  const dur = 3.4, f = t / dur;
  tr.est = tr.est || [];
  if (f >= 1) {
    if (!tr.fin) { tr.fin = true; absorb = Math.min(0.9, absorb + 0.45); flashes.push({ x: C, y: C, a: 1, color: AZUL, grande: true }); flashes.push({ x: C, y: C, a: 0.8, color: NARANJA, grande: true }); }
  }
  // Curva: entra por un lado alto, cruza por encima del núcleo y cae hacia el centro
  const dir = tr.izq ? 1 : -1;
  const p0 = { x: C - dir * 0.62, y: 0.3 }, p1 = { x: C + dir * 0.05, y: 0.1 }, p2 = { x: C + dir * 0.42, y: 0.3 }, p3 = { x: C, y: C };
  const e = Math.min(1, f < 0.72 ? f / 0.72 * 0.78 : 0.78 + (f - 0.72) / 0.28 * 0.22);
  const b = (a, b2, c, d, u) => (1 - u) ** 3 * a + 3 * (1 - u) ** 2 * u * b2 + 3 * (1 - u) * u * u * c + u ** 3 * d;
  const x = b(p0.x, p1.x, p2.x, p3.x, e) * S, y = b(p0.y, p1.y, p2.y, p3.y, e) * S;
  const e2 = Math.min(1, e + 0.01);
  const vx = b(p0.x, p1.x, p2.x, p3.x, e2) * S - x, vy = b(p0.y, p1.y, p2.y, p3.y, e2) * S - y;
  const haciaDer = e < 1 ? vx >= 0 : dir > 0;
  const ang = Math.max(-0.4, Math.min(0.4, Math.atan2(vy, Math.abs(vx) || 0.001)));
  const esc = S * 0.0014 * (1 - Math.max(0, f - 0.68) / 0.32 * 0.9);
  lctx.save();
  if (f < 1) {
    lctx.globalAlpha = linksAlpha * Math.min(1, f * 5);
    lctx.translate(x, y); lctx.scale(haciaDer ? esc : -esc, esc); lctx.rotate(ang); lctx.translate(-50, 20);
    // estela de estrellas que sale de los patines
    if (Math.random() < 0.85) {
      const m = lctx.getTransform(), q = m.transformPoint(new DOMPoint(-150 - Math.random() * 10, 26 + (Math.random() - 0.5) * 14));
      tr.est.push({ x: q.x + (Math.random() - 0.5) * 6 * dpr, y: q.y, t0: t, r: (2 + Math.random() * 3.5) * dpr, c: Math.random() < 0.75 ? AZUL : NARANJA, vy: (0.5 + Math.random()) * dpr });
    }
    pintarTrineo(lctx, t, 8 * dpr, AZUL, NARANJA);
  }
  lctx.restore();
  // estrellas: titilan, caen un poco y se apagan
  lctx.save();
  tr.est = tr.est.filter((st) => {
    const v = t - st.t0; if (v > 1.1) return false;
    const a = (1 - v / 1.1) * (0.55 + 0.45 * Math.sin(v * 26 + st.r));
    lctx.globalAlpha = linksAlpha * a; lctx.fillStyle = `rgb(${st.c})`; lctx.shadowColor = `rgb(${st.c})`; lctx.shadowBlur = 6 * dpr;
    lctx.beginPath(); estrella4(st.x, st.y + v * 14 * st.vy, st.r * (1 - v * 0.4)); lctx.fill();
    return true;
  });
  lctx.restore();
  lctx.shadowBlur = 0;
  return f < 1 || tr.est.length > 0;
}
function dibujarRegalo(g, S, t, dpr) {
  const dur = 1.6, f = t / dur;
  if (f >= 1) return false;
  const ease = 1 - (1 - f) ** 3;
  const r = R_CORE + (0.43 - R_CORE) * ease;
  const x = (C + Math.cos(g.a) * r) * S, y = (C + Math.sin(g.a) * r) * S - Math.sin(f * Math.PI) * S * 0.03;
  const lado = S * 0.045 * (0.5 + ease * 0.6);
  lctx.save();
  lctx.globalAlpha = linksAlpha * Math.min(1, f * 6) * (1 - Math.max(0, f - 0.75) * 4);
  lctx.translate(x, y); lctx.rotate(g.giro * f);
  neon(g.color, dpr, 1.5);
  lctx.fillStyle = "rgba(4,14,28,.75)";
  lctx.fillRect(-lado / 2, -lado / 2, lado, lado); lctx.strokeRect(-lado / 2, -lado / 2, lado, lado);
  neon(g.color === AZUL ? NARANJA : AZUL, dpr, 1.3);
  lctx.beginPath(); lctx.moveTo(0, -lado / 2); lctx.lineTo(0, lado / 2); lctx.moveTo(-lado / 2, 0); lctx.lineTo(lado / 2, 0); lctx.stroke(); // cinta
  lctx.beginPath(); lctx.ellipse(-lado * 0.16, -lado / 2 - lado * 0.1, lado * 0.16, lado * 0.09, -0.5, 0, 7); lctx.ellipse(lado * 0.16, -lado / 2 - lado * 0.1, lado * 0.16, lado * 0.09, 0.5, 0, 7); lctx.stroke(); // lazo
  lctx.restore();
  lctx.shadowBlur = 0;
  return true;
}

function drawLinks(now) {
  const dt = Math.min(0.05, (now - (lastLinks || now)) / 1000);
  lastLinks = now;
  const s = now / 1000;
  const thinking = mode === "thinking";
  if (thinking && !wasThinking) { trineos = []; regalos = []; nextTrineo = s + 1.2; nextRegalo = s + 0.9; paneles = []; marcas = []; flashes = []; nextPanel = s + 0.1; nextMarca = s + 0.7; contIdx = (Math.random() * CONTENIDO.length) | 0; }
  wasThinking = thinking;
  linksAlpha += ((thinking ? 1 : 0) - linksAlpha) * Math.min(1, dt * (thinking ? 4 : 2.5));
  absorb *= Math.pow(0.12, dt);
  if (linksAlpha < 0.01) { if (linksCanvas.width) { lctx.clearRect(0, 0, linksCanvas.width, linksCanvas.height); linksCanvas.width = 0; } return; }
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const S = Math.round(linksCanvas.clientWidth * dpr);
  if (!S) return;
  if (linksCanvas.width !== S) { linksCanvas.width = S; linksCanvas.height = S; }
  lctx.clearRect(0, 0, S, S);
  if (thinking && s >= nextPanel && paneles.length < 3) { nuevoPanel(s); nextPanel = s + 0.7 + Math.random() * 0.5; }
  if (thinking && s >= nextMarca) {
    const a = Math.random() * Math.PI * 2;
    const txt = marcaIdx++ % 2 ? "CLEMSA" : "FAAC";
    marcas.push({ txt, x: C + Math.cos(a) * 0.34, y: C + Math.sin(a) * 0.4, t0: s, color: txt === "CLEMSA" ? NARANJA : AZUL });
    nextMarca = s + 1.6 + Math.random() * 0.8;
  }
  if (document.body.classList.contains("navidad")) {
    if (thinking && s >= nextTrineo) { const izq = Math.random() < 0.5; trineos.push({ t0: s, izq }); nextTrineo = s + 4 + Math.random() * 2; }
    if (thinking && s >= nextRegalo && regalos.length < 6) { regalos.push({ t0: s, a: Math.random() * Math.PI * 2, color: Math.random() < 0.5 ? AZUL : NARANJA, giro: (Math.random() - 0.5) * 4 }); nextRegalo = s + 0.45 + Math.random() * 0.5; }
    regalos = regalos.filter((g) => dibujarRegalo(g, S, s - g.t0, dpr));
  }
  paneles = paneles.filter((p) => dibujarPanel(p, S, s - p.t0, dpr));
  marcas = marcas.filter((m) => dibujarMarca(m, S, s - m.t0, dpr));
  if (trineos.length) trineos = trineos.filter((tr) => dibujarTrineo(tr, S, s - tr.t0, dpr)); // el trineo va por encima de los paneles
  // destellos de absorción en el borde del núcleo
  flashes = flashes.filter((f) => {
    f.a -= dt * (f.grande ? 1.8 : 2.5);
    if (f.a <= 0) return false;
    lctx.globalAlpha = linksAlpha * f.a;
    lctx.strokeStyle = `rgba(${f.color},1)`; lctx.lineWidth = (f.grande ? 2 : 1.5) * dpr;
    const r = f.grande ? (R_CORE * S) * (1 + (1 - f.a) * 0.25) : (1 - f.a) * 14 * dpr + 2 * dpr;
    lctx.beginPath(); lctx.arc(f.x * S, f.y * S, r, 0, 7); lctx.stroke();
    return true;
  });
  lctx.globalAlpha = 1;
}

// ---------------- Estadísticas (solo administrador) ----------------
let statsDias = 1;
function abrirStats() { releaseMic(); $("statsPanel").classList.remove("hidden"); cargarStats(statsDias); }
async function cargarStats(dias) {
  statsDias = dias;
  document.querySelectorAll(".stats-tab").forEach((b) => b.classList.toggle("active", +b.dataset.dias === dias));
  $("statsMsg").textContent = "";
  $("statsMail").classList.remove("hidden");
  const body = $("statsBody");
  body.innerHTML = "Cargando…";
  try {
    const r = await api("/api/stats", { dias });
    const e = escapeHtml;
    const tarjeta = (n, t) => `<div class="stat"><div class="stat-n">${e(String(n))}</div><div class="stat-t">${e(t)}</div></div>`;
    const maxU = Math.max(1, ...r.usuarios.map((u) => u.consultas + u.dictados));
    const maxH = Math.max(1, ...r.horas);
    const maxD = Math.max(1, ...r.por_dia.map((d) => d.consultas));
    body.innerHTML =
      `<div class="stats-grid">${tarjeta(r.consultas, "consultas")}${tarjeta(r.usuarios_activos, "usuarios activos")}${tarjeta(r.dictados, "dictados por voz")}${tarjeta(r.fotos + r.pdfs, "fotos y PDF")}` +
      `${tarjeta(r.presupuestos.DOTICS.n + r.presupuestos.NANS.n, "presupuestos")}${tarjeta(r.partes.DOTICS + r.partes.NANS, "partes")}${tarjeta(r.subcontratas.n, "subcontratas")}${r.gasto_real ? tarjeta(usd(r.gasto_real.hoy.usd), "gasto IA real hoy") + tarjeta(usd(r.gasto_real.semana.usd), "gasto IA esta semana") + tarjeta(usd(r.gasto_real.mes.usd), "gasto IA este mes") + tarjeta((r.gasto_real.mes.modelos.haiku || 0) + " / " + (r.gasto_real.mes.modelos.sonnet || 0), "llamadas Haiku / Sonnet (mes)") : tarjeta(r.coste_api_usd + " $", "coste IA aprox.")}${r.coste_por_consulta_cent != null ? tarjeta(String(r.coste_por_consulta_cent).replace(".", ",") + " ¢", "coste por consulta") + tarjeta((r.pct_rapidas || 0) + " %", "consultas en modo barato") + tarjeta((r.pct_cache || 0) + " %", "texto leído de la caché") : ""}${r.ia_facturado ? tarjeta(Object.entries(r.ia_facturado.mes_total).map(([m, v]) => v.toLocaleString("es-ES", { minimumFractionDigits: 2 }) + (m === "EUR" ? " €" : " $")).join(" + ") || "0", "facturado por Anthropic este mes") + tarjeta(Object.entries(r.ia_facturado.anio_total).map(([m, v]) => v.toLocaleString("es-ES", { minimumFractionDigits: 2 }) + (m === "EUR" ? " €" : " $")).join(" + ") || "0", "facturado en el año") : ""}</div>` +
      `<h4>Presupuestos</h4><div class="stat-line">DOTICS: <b>${r.presupuestos.DOTICS.n}</b> · ${e(r.presupuestos.DOTICS.importe)}</div>` +
      `<div class="stat-line">NANS: <b>${r.presupuestos.NANS.n}</b> · ${e(r.presupuestos.NANS.importe)}</div>` +
      (r.subcontratas.n ? `<div class="stat-line">Subcontratas: coste ${e(r.subcontratas.coste)} → venta ${e(r.subcontratas.venta)} (<b>+${e(r.subcontratas.margen)}</b>)</div>` : "") +
      `<div class="stat-line">Partes: DOTICS <b>${r.partes.DOTICS}</b> · NANS <b>${r.partes.NANS}</b></div>` +
      (r.gasto_real ? `<h4>Gasto real de IA este mes</h4>` +
        (Object.entries(r.gasto_real.mes.usuarios).sort((a, b) => b[1].usd - a[1].usd).map(([n, x]) => `<div class="stat-line">${e(n)}: <b>${usd(x.usd)}</b> · ${x.peticiones} peticiones</div>`).join("") || `<div class="stat-line">Aún no hay datos.</div>`) +
        `<div class="stat-line">Por tipo: ${Object.entries(r.gasto_real.mes.origenes).map(([o, x]) => `${e(o)} ${usd(x.usd)}`).join(" · ") || "-"}</div>` +
        `<div class="stat-line">Aviso por correo si un día pasa de ${usd(r.gasto_real.aviso_usd)}.</div>` : "") +
      `<h4>Uso por persona</h4>` + (r.usuarios.length ? r.usuarios.map((u) =>
        `<div class="bar-row"><span class="bar-name">${e(u.nombre)}</span><span class="bar"><i style="width:${((u.consultas + u.dictados) / maxU) * 100}%"></i></span><span class="bar-val">${u.consultas}</span></div>`).join("") : `<div class="stat-line">Sin uso todavía.</div>`) +
      (dias > 1 ? `<h4>Consultas por día</h4><div class="mini-chart">${r.por_dia.map((d) => `<i title="${e(d.fecha)}: ${d.consultas}" style="height:${(d.consultas / maxD) * 100}%"></i>`).join("")}</div>` : "") +
      `<h4>Horas de uso</h4><div class="mini-chart horas">${r.horas.map((h, i) => `<i title="${i}:00 · ${h}" style="height:${(h / maxH) * 100}%"></i>`).join("")}</div><div class="chart-axis"><span>0h</span><span>6h</span><span>12h</span><span>18h</span><span>23h</span></div>` +
      `<h4>Otros</h4><div class="stat-line">Hora de más uso: <b>${e(r.hora_pico)}</b> · Búsquedas web: <b>${r.busquedas_web}</b> · Errores: <b>${r.errores}</b></div>` +
      `<div class="stat-line">Herramientas: ${Object.entries(r.herramientas).map(([k, v]) => `${e(k.replace(/_/g, " "))} ${v}`).join(" · ") || "-"}</div>` +
      `<div class="stat-line small">Del ${e(r.desde)} al ${e(r.hasta)}. Coste del API estimado en dólares.</div>`;
  } catch (err) {
    body.innerHTML = `<div class="stat-line">⚠️ ${escapeHtml(err.message)}</div>`;
  }
}
// Menú desplegable de funciones de CEO (solo administrador)
const CEO_PREGUNTAS = {
  agenda: "¿Qué hay hoy en la agenda de todos? Dime quién va a cada sitio y qué está sin asignar.",
  averias: "¿Cómo van las averías este mes? Cuántas se han creado, resuelto, devuelto y anulado, quién ha resuelto más y por qué se han anulado.",
  horas: "¿Cuántas horas ha hecho cada técnico este mes según los partes?",
  margen: "¿Qué margen real llevamos en cada obra?",
  pendientes: "¿Qué presupuestos siguen pendientes de respuesta y desde cuándo?",
  recordatorios: "¿Qué recordatorios pendientes tienen todos los técnicos?",
  encuestas: "¿Qué tal nos puntúan los clientes en las encuestas? Media, por técnico y las notas bajas.",
  mantenimientos: "¿Qué mantenimientos tocan este mes o están vencidos según las fichas de instalación?",
};
// Menú 👑 por departamentos: primero los departamentos y, al entrar, sus herramientas
function ceoNivel(dep) {
  $("ceoDeps").classList.toggle("hidden", !!dep);
  document.querySelectorAll("#ceoMenu .ceo-grupo").forEach((g) => g.classList.toggle("hidden", g.dataset.grupo !== dep));
  $("ceoAtras").classList.toggle("hidden", !dep);
  $("ceoTit").textContent = dep ? document.querySelector(`#ceoMenu [data-grupo="${dep}"]`).dataset.tit : "👑 Departamentos";
}
$("btnStats").onclick = (ev) => { ev.stopPropagation(); ceoNivel(null); ceoBadges(); $("ceoMenu").classList.toggle("hidden"); };
document.addEventListener("click", (ev) => { if (!ev.target.closest("#ceoMenu")) $("ceoMenu").classList.add("hidden"); });
$("ceoAtras").onclick = (ev) => { ev.stopPropagation(); ceoNivel(null); };
document.querySelectorAll("#ceoMenu .ceo-dep").forEach((b) => (b.onclick = (ev) => { ev.stopPropagation(); ceoNivel(b.dataset.dep); }));
// Números de pendientes por departamento (y la suma en la 👑)
function ceoBadges() {
  if (!perfilRol.admin) return;
  const num = (id) => { const e = $(id); return e && !e.classList.contains("hidden") ? +e.textContent.replace("+", "") || 0 : 0; };
  const v = { tecnico: num("averiasBadge"), marketing: num("ceoLeadsBadge"), rrhh: +portalAvisos.rrhh || 0, administracion: +portalAvisos.cae || 0, direccion: 0 };
  let total = 0;
  for (const [k, n] of Object.entries(v)) { const e = $("ceoDep-" + k); if (!e) continue; e.textContent = n > 9 ? "9+" : String(n); e.classList.toggle("hidden", !n); total += n; }
  // El mismo número en la herramienta concreta, para saber dónde están los pendientes
  for (const [id, n] of [["ceoTool-averias", v.tecnico], ["ceoTool-cae", v.administracion], ["ceoTool-rrhh", v.rrhh]]) { const e = $(id); if (e) { e.textContent = n > 9 ? "9+" : String(n); e.classList.toggle("hidden", !n); } }
  $("ceoBadge").textContent = total > 9 ? "9+" : String(total); $("ceoBadge").classList.toggle("hidden", !total);
}
$("ceoMenu").querySelectorAll("button[data-a]").forEach((b) => (b.onclick = async () => {
  $("ceoMenu").classList.add("hidden");
  desdePortal = false; actualizarVolver();
  const a = b.dataset.a;
  if (a === "stats") return abrirStats();
  if (a === "rrhh") return abrirRRHH("pendientes");
  if (a === "vacequipo") return abrirRRHH("equipo");
  if (a === "legal") return abrirLegal();
  if (a === "cae") return abrirCAE("resumen");
  if (a === "averias_pend") return abrirAverias();
  if (a === "gastos") return abrirGastos("equipo");
  if (a === "personal") return abrirPersonal();
  if (a === "fichajes") { fichVista = "hoy"; fichDetalle = null; return abrirFichajes(); }
  if (a === "leads") { $("leadsBody").innerHTML = ""; return abrirStatsCarolina("m3"); }
  if (a === "spotify") {
    try {
      const st = await api("/api/spotify/estado", {});
      if (!st.configurado) return addMessage("assistant", "🎵 Para manejar tu Spotify falta registrar DAN en Spotify for Developers y poner SPOTIFY_CLIENT_ID y SPOTIFY_CLIENT_SECRET en Cloudflare. Tienes los pasos en el manual de Dirección.", { error: true });
      if (!st.conectado) { const r = await api("/api/spotify/conectar", {}); location.href = r.url; return; }
      const d = addMessage("assistant", "🎵 Tu Spotify está conectado. Pídeme por voz: «pon a Estopa», «pon una lista de rock», «siguiente», «para la música». Suena en la app de Spotify del móvil (y en CarPlay).");
      const b = document.createElement("button"); b.className = "btn fich-mini"; b.textContent = "Desconectar Spotify";
      b.onclick = async () => { if (!confirm("¿Desconectar tu Spotify de DAN?")) return; await api("/api/spotify/desconectar", {}); musicaSonando = false; b.replaceWith(document.createTextNode("Spotify desconectado.")); };
      d.appendChild(b); return;
    } catch (err) { return addMessage("assistant", "⚠️ " + err.message, { error: true }); }
  }
  if (a === "correo" || a === "correo_conectar") {
    try {
      const st = await api("/api/correo/estado", {});
      if (!st.configurado) return addMessage("assistant", "📧 Para leer tu correo falta registrar DAN en Microsoft (MS_CLIENT_ID, MS_CLIENT_SECRET y MS_TENANT en Cloudflare). Te he dejado los pasos en el chat del proyecto.", { error: true });
      if (a === "correo_conectar" && st.cuentas.length) {
        // Ya está conectado: se informa y solo se vuelve a Microsoft si lo pide
        const d = addMessage("assistant", `📧 Tu correo ya está conectado: ${st.cuentas.join(", ")}. No hace falta hacer nada más. Si algún día deja de leerlo (por ejemplo, tras cambiar la contraseña), pulsa «Volver a conectar».`);
        const bt = document.createElement("button"); bt.className = "btn fich-mini"; bt.textContent = "🔗 Volver a conectar";
        bt.onclick = async () => { try { const r = await api("/api/correo/conectar", {}); location.href = r.url; } catch (err) { addMessage("assistant", "⚠️ " + err.message, { error: true }); } };
        d.appendChild(bt); return;
      }
      if (!st.cuentas.length) {
        const r = await api("/api/correo/conectar", {});
        location.href = r.url; return;
      }
      return send("¿Hay algo importante en mi correo? Resúmeme lo de las últimas 24 horas.");
    } catch (err) { return addMessage("assistant", "⚠️ " + err.message, { error: true }); }
  }
  if (a === "presupuestos" || a === "equipo") {
    releaseMic();
    $("statsPanel").classList.remove("hidden");
    const tab = document.querySelector(`.stats-tab[data-vista="${a}"]`);
    return a === "presupuestos" ? cargarPresupuestos(tab) : cargarEquipo(tab);
  }
  if (a === "donde") { openCompose(true); textInput.value = "¿Dónde está "; autoGrow(); return; }
  if (a === "consultas") { releaseMic(); $("statsPanel").classList.remove("hidden"); return cargarConsultas(document.querySelector('.stats-tab[data-vista="consultas"]')); }
  if (a === "facturas_ia") {
    addMessage("assistant", "🧾 Buscando recibos de Anthropic en tu correo…");
    try { const r = await api("/api/ceo/facturas-ia", {}); addMessage("assistant", r.ok ? (r.nuevas ? `🧾 ${r.nuevas} recibo${r.nuevas > 1 ? "s" : ""} nuevo${r.nuevas > 1 ? "s" : ""} reenviado${r.nuevas > 1 ? "s" : ""} a Sandra y apuntado${r.nuevas > 1 ? "s" : ""} en 📊.` : "🧾 No hay recibos nuevos de Anthropic (los ya enviados no se repiten). Lo reviso solo cada hora.") : "⚠️ No he podido leer el correo.", { error: !r.ok }); }
    catch (err) { addMessage("assistant", "⚠️ " + err.message, { error: true }); }
    return;
  }
  if (a === "informe_mes") {
    addMessage("assistant", "📨 Preparando el informe del mes y enviándolo a tu correo…");
    try { const r = await api("/api/ceo/informe-mensual", {}); addMessage("assistant", r.ok ? `📨 Informe de ${r.mes} enviado a tu correo.` : "⚠️ No se ha podido enviar el informe.", { error: !r.ok }); }
    catch (err) { addMessage("assistant", "⚠️ " + err.message, { error: true }); }
    return;
  }
  if (a === "resumen") {
    addMessage("assistant", "📧 Enviando el resumen semanal a tu correo…");
    try {
      const r = await api("/api/ceo/resumen-semanal", {});
      addMessage("assistant", r.ok ? "📧 Resumen semanal enviado a tu correo." : "⚠️ No se ha podido enviar el resumen (revisa el correo de Resend en Cloudflare).", { error: !r.ok });
    } catch (err) { addMessage("assistant", "⚠️ " + err.message, { error: true }); }
    return;
  }
  if (a === "trello") {
    try {
      const r = await api("/api/averias/config", {});
      addMessage("assistant", r.ok
        ? `🔧 Trello conectado. Tablero: "${r.tablero.nombre}".\nAverías pendientes se leen de: ${r.pendientes.map((l) => `"${l.nombre}"`).join(", ")}.\nAl pulsar Voy de camino pasan a: ${r.en_curso ? `"${r.en_curso.nombre}"` : "(no hay lista de en curso: se quedan donde están, con comentario)"}.\nAl enviar el parte finalizado pasan a: ${r.hechas ? `"${r.hechas.nombre}"` : "(no hay lista de hechas)"}.\nTodas las listas: ${r.todas.join(" · ")}`
        : "⚠️ " + (r.motivo || "Trello no disponible"), { error: !r.ok });
    } catch (err) { addMessage("assistant", "⚠️ " + err.message, { error: true }); }
    return;
  }
  if (a === "copia") {
    addMessage("assistant", "💾 Haciendo copia de seguridad en Drive…");
    try {
      const r = await api("/api/ceo/copia", {});
      addMessage("assistant", r.ok ? `💾 Copia guardada en Drive (DAN → Copias de seguridad), ${r.claves} registros.` : `⚠️ No se ha podido guardar la copia: ${r.error || r.motivo || "revisa el script de Google"}.`, { error: !r.ok });
    } catch (err) { addMessage("assistant", "⚠️ " + err.message, { error: true }); }
    return;
  }
  if (CEO_PREGUNTAS[a]) send(CEO_PREGUNTAS[a]);
}));
$("statsClose").onclick = () => $("statsPanel").classList.add("hidden");
document.querySelectorAll(".stats-tab").forEach((b) => (b.onclick = () => {
  if (b.dataset.vista === "presupuestos") return cargarPresupuestos(b);
  if (b.dataset.vista === "equipo") return cargarEquipo(b);
  if (b.dataset.vista === "consultas") return cargarConsultas(b);
  cargarStats(+b.dataset.dias);
}));

// Consultas por persona: cuántas, coste, temas y qué preguntó (solo Dirección; se guardan 12 meses)
async function cargarConsultas(btn, mes) {
  activarTab(btn);
  const e = escapeHtml;
  const ahora = new Date(), mesAct = ahora.toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" }).slice(0, 7);
  const mesAnt = new Date(Date.UTC(+mesAct.slice(0, 4), +mesAct.slice(5) - 2, 15)).toISOString().slice(0, 7);
  mes = mes || mesAct;
  try {
    const r = await api("/api/ceo/consultas", { mes });
    const nom = (m) => new Date(+m.slice(0, 4), +m.slice(5) - 1, 15).toLocaleDateString("es-ES", { month: "long", year: "numeric" });
    const tarjeta = (n, t) => `<div class="stat"><div class="stat-n">${e(String(n))}</div><div class="stat-t">${e(t)}</div></div>`;
    const usd = (v) => String(v).replace(".", ",") + " $";
    $("statsBody").innerHTML =
      `<div class="stats-tabs"><button class="btn stats-tab ${mes === mesAct ? "active" : ""}" data-cm="${mesAct}">${e(nom(mesAct))}</button><button class="btn stats-tab ${mes === mesAnt ? "active" : ""}" data-cm="${mesAnt}">${e(nom(mesAnt))}</button></div>` +
      `<div class="stats-grid">${tarjeta(r.total, "consultas")}${tarjeta(usd(r.coste_usd), "coste IA")}${tarjeta(r.personas.length, "personas")}</div>` +
      (r.temas.length ? `<h4>Temas</h4><div class="stat-line">${r.temas.map((t) => `${e(t.tema)}: <b>${t.n}</b>`).join(" · ")}</div>` : "") +
      `<h4>Por persona</h4>` + (r.personas.length ? r.personas.map((p) => `<details class="cons-p"><summary><b>${e(p.user)}</b> · ${p.consultas} consultas · ${usd(p.coste_usd)} <span class="small">(${String(p.coste_medio_cent).replace(".", ",")} ¢/consulta)</span></summary>
        <div class="small">${p.temas.map((t) => `${e(t.tema)} ${t.n}`).join(" · ")}</div>
        ${p.lista.slice(0, 200).map((x) => `<div class="cons-q"><span class="small">${e(new Date(x.ts).toLocaleString("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }))} · ${e(x.tema)}${x.foto ? " · 📷" : ""} · ${String(x.c).replace(".", ",")} $</span><br>${e(x.t || "(sin texto)")}</div>`).join("")}</details>`).join("")
        : `<div class="stat-line">Aún no hay consultas registradas este mes.</div>`) +
      `<div class="stat-line small">Se registran desde el ${e(new Date(r.desde + "T12:00:00").toLocaleDateString("es-ES"))} (aviso por escrito a los trabajadores) y se borran solas a los ${r.conservacion_meses} meses. Solo las ve la Dirección. El día 1 te llega el listado completo en el informe del mes.</div>`;
    $("statsBody").querySelectorAll("[data-cm]").forEach((b2) => (b2.onclick = () => cargarConsultas(btn, b2.dataset.cm)));
  } catch (err) { $("statsBody").innerHTML = `<div class="stat-line">⚠️ ${e(err.message)}</div>`; }
}

function activarTab(btn) {
  document.querySelectorAll(".stats-tab").forEach((x) => x.classList.toggle("active", x === btn));
  $("statsMail").classList.add("hidden");
  $("statsMsg").textContent = "";
  $("statsBody").innerHTML = "Cargando…";
}

// Embudo de presupuestos: estado de cada presupuesto hecho con DAN
async function cargarPresupuestos(btn) {
  activarTab(btn);
  const e = escapeHtml;
  try {
    const r = await api("/api/ceo/presupuestos", { dias: 90 });
    const tarjeta = (n, t, extra = "") => `<div class="stat ${extra}"><div class="stat-n">${e(String(n))}</div><div class="stat-t">${e(t)}</div></div>`;
    $("statsBody").innerHTML =
      `<div class="stats-grid">${tarjeta(r.total, "presupuestos (90 días)")}${tarjeta(r.aceptados.n, "aceptados · " + r.aceptados.importe)}${tarjeta(r.pendientes.n, "pendientes · " + r.pendientes.importe)}${tarjeta(r.tasa_aceptacion, "tasa de aceptación")}</div>` +
      (r.pendientes_mas_de_7_dias.length ? `<h4>⚠️ Sin respuesta hace más de 7 días</h4>` + r.pendientes_mas_de_7_dias.map((p) => `<div class="stat-line">${e(p.numero)} · ${e(p.cliente)} · <b>${e(p.importe)}</b> · ${p.dias_desde} días</div>`).join("") : "") +
      `<h4>Todos</h4>` + (r.lista.length ? r.lista.map((p) => `<div class="pres-row" data-n="${e(p.numero)}">
        <div><b>${e(p.numero)}</b> · ${e(p.cliente || "-")}<br><span class="small">${e(p.fecha)} · ${e(p.tecnico)} · ${e(p.importe)}${p.subcontrata && !p.real ? " · margen " + e(p.margen) : ""}</span>
        ${p.real ? `<br><span class="real ${p.real.margen_c < 0 ? "neg" : ""}">Real: coste ${e(p.real.coste_real)} · margen <b>${e(p.real.margen_real)}</b> (${e(p.real.margen_pct)})${p.real.horas ? ` · ${p.real.horas} h` : ""}${p.real.aviso ? ` · ⚠️ ${e(p.real.aviso)}` : ""}</span>` : ""}
        ${p.texto_reclamar ? `<br><button class="reclamar" data-t="${e(p.texto_reclamar)}" data-mail="${e(p.email || "")}" data-tel="${e(p.telefono || "")}">📨 Reclamar</button>${p.reclamado ? ` <span class="small">reclamado ${e(p.reclamado)}</span>` : ""}` : ""}</div>
        <div class="pres-est">${["pendiente", "aceptado", "rechazado"].map((s) => `<button class="est ${s} ${p.estado === s ? "on" : ""}" data-e="${s}" title="${s}">${s === "aceptado" ? "✓" : s === "rechazado" ? "✕" : "…"}</button>`).join("")}</div></div>`).join("")
        : `<div class="stat-line">Aún no hay presupuestos hechos con DAN.</div>`) +
      `<div class="stat-line small">Marca cada presupuesto como aceptado (✓), rechazado (✕) o pendiente (…). También puedes decírselo a DAN de palabra. Margen real = venta − (horas de los partes vinculados × ${e(r.coste_hora || "")} + material + subcontrata).</div>`;
    $("statsBody").querySelectorAll(".est").forEach((b) => (b.onclick = async () => {
      const row = b.closest(".pres-row");
      const out = await api("/api/ceo/estado", { numero: row.dataset.n, estado: b.dataset.e }).catch((err) => ({ error: err.message }));
      if (out.error) { $("statsMsg").textContent = "⚠️ " + out.error; return; }
      row.querySelectorAll(".est").forEach((x) => x.classList.toggle("on", x === b));
    }));
    // Reclamar: abre el correo o WhatsApp ya escrito (lo envía el administrador), o copia el texto
    $("statsBody").querySelectorAll(".reclamar").forEach((b) => (b.onclick = async () => {
      const n = b.closest(".pres-row").dataset.n, t = b.dataset.t, tel = telWhatsApp(b.dataset.tel);
      if (b.dataset.mail) location.href = `mailto:${b.dataset.mail}?subject=${encodeURIComponent("Presupuesto " + n)}&body=${encodeURIComponent(t)}`;
      else if (tel) window.open(`https://wa.me/${tel}?text=${encodeURIComponent(t)}`, "_blank");
      else { try { await navigator.clipboard.writeText(t); $("statsMsg").textContent = "Texto copiado: no hay correo ni teléfono del cliente, pégalo donde quieras."; } catch { $("statsMsg").textContent = t; } }
      api("/api/ceo/reclamado", { numero: n }).then(() => { b.insertAdjacentHTML("afterend", ` <span class="small">reclamado hoy</span>`); b.disabled = true; }).catch(() => {});
    }));
  } catch (err) { $("statsBody").innerHTML = `<div class="stat-line">⚠️ ${e(err.message)}</div>`; }
}

// Mapa del equipo con la última ubicación de cada técnico (app Android)
async function cargarEquipo(btn) {
  activarTab(btn);
  const e = escapeHtml;
  try {
    const r = await api("/api/ceo/equipo", {});
    const con = r.tecnicos.filter((t) => t.lat != null);
    const hace = (m) => (m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} días`);
    $("statsBody").innerHTML = (con.length ? `<div id="mapaEquipo" class="mapa-equipo"></div>` : "") +
      r.tecnicos.map((t) => `<div class="stat-line">${t.lat != null
        ? `📍 <b>${e(t.nombre)}</b> · ${hace(t.hace_min)}${t.bateria != null ? ` · 🔋${t.bateria}%` : ""} · <a href="https://www.google.com/maps?q=${t.lat},${t.lng}" target="_blank" rel="noopener">Ver en Maps</a>`
        : `⚪ <b>${e(t.nombre)}</b> · sin ubicación (sin la app Android o fuera de horario)`}</div>`).join("") +
      `<div class="stat-line small">Última posición que ha enviado cada móvil. Para pedir una posición nueva, pregúntale a DAN "¿dónde está Vasyl?".</div>`;
    if (con.length) pintarMapa(con);
  } catch (err) { $("statsBody").innerHTML = `<div class="stat-line">⚠️ ${e(err.message)}</div>`; }
}

// Mapa con OpenStreetMap (Leaflet se carga solo cuando hace falta)
function cargarLeaflet() {
  if (window.L) return Promise.resolve();
  return new Promise((res, rej) => {
    const css = document.createElement("link");
    css.rel = "stylesheet"; css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
    document.head.appendChild(css);
    const js = document.createElement("script");
    js.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
    js.onload = res; js.onerror = rej;
    document.head.appendChild(js);
  });
}
async function pintarMapa(lista) {
  try {
    await cargarLeaflet();
    const el = $("mapaEquipo");
    if (!el) return;
    const map = L.map(el, { attributionControl: true });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" }).addTo(map);
    const pts = lista.map((t) => {
      L.circleMarker([t.lat, t.lng], { radius: 9, color: "#ff9a3c", fillColor: "#5cc8ff", fillOpacity: 0.9, weight: 2 })
        .addTo(map).bindTooltip(t.nombre, { permanent: true, direction: "top", offset: [0, -8] });
      return [t.lat, t.lng];
    });
    if (pts.length === 1) map.setView(pts[0], 14); else map.fitBounds(pts, { padding: [30, 30] });
  } catch { const el = $("mapaEquipo"); if (el) el.remove(); }
}
$("statsMail").onclick = async () => {
  $("statsMsg").textContent = "Enviando…";
  try {
    const r = await api("/api/stats-email", { dias: statsDias });
    $("statsMsg").textContent = r.ok ? `Enviado a ${r.destino}` : `No enviado: ${r.motivo}`;
  } catch (err) { $("statsMsg").textContent = "⚠️ " + err.message; }
};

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
let pendienteWhatsApp = null; // en modo conducción, WhatsApp se abre solo cuando DAN termina de hablar
// 🎵 Con Spotify sonando, el iPhone lo pausa al usar el micro o la voz de DAN: al terminar de hablar se reanuda y no se reabre el micro.
let musicaSonando = false;
const enlaceSpotify = (uri) => { const m = String(uri || "").match(/^spotify:(\w+):(\w+)$/); return m ? `https://open.spotify.com/${m[1]}/${m[2]}` : "https://open.spotify.com/"; };
function onSpeechDone() {
  if (store.conduccion && pendienteWhatsApp) { const u = pendienteWhatsApp; pendienteWhatsApp = null; location.href = u; return; }
  if (musicaSonando) { api("/api/spotify/reanudar", {}).catch(() => {}); return; }
  if ((conversa || store.conduccion) && !busy && !listening && $("partePanel").classList.contains("hidden")) setTimeout(() => startListening(true), 250);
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
  u.lang = window.DAN_I18N?.voz || "es-ES";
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

// ---------------- Averías de Trello ----------------
let averiasCache = null;
async function cargarAverias(abrir = false) {
  if (!store.token) return;
  try {
    const d = await api("/api/averias", {});
    averiasCache = d;
    if (!d.ok && !d.activa) { $("btnAverias").classList.add("hidden"); return; }
    $("btnAverias").classList.remove("hidden");
    if (typeof pintarBarra === "function" && !document.querySelector('footer [data-acc="averias"]') && barraActual().includes("averias")) pintarBarra();
    const n = (d.averias || []).length;
    $("averiasBadge").textContent = n > 9 ? "9+" : String(n);
    $("averiasBadge").classList.toggle("hidden", !n);
    // Aviso dentro de la app de las que no había visto (las notificaciones push llegan aunque esté cerrada)
    const vistas = new Set(JSON.parse(localStorage.getItem("dan_av_vistas") || "null") || []);
    const primera = !localStorage.getItem("dan_av_vistas");
    const nuevas = (d.averias || []).filter((a) => !vistas.has(a.id));
    localStorage.setItem("dan_av_vistas", JSON.stringify((d.averias || []).map((a) => a.id)));
    if (!primera && nuevas.length && !abrir) avisoNuevas(nuevas);
    if (abrir || !$("averiasPanel").classList.contains("hidden")) pintarAverias(d);
    if (leerAlPintar) { leerAlPintar = false; conversa = true; if (store.voice) speak(textoAveriasVoz(d)); else startListening(true); }
    const empty = log.querySelector(".empty");
    if (d.activa && empty && !log.querySelector(".averia-curso")) {
      const box = document.createElement("div");
      box.className = "agenda-hoy averia-curso";
      box.innerHTML = `<div class="agenda-tit">🚗 Avería en curso</div><div class="agenda-item">${escapeHtml(d.activa.titulo)}</div><button class="btn agenda-btn">📋 Hacer el parte</button>`;
      box.querySelector("button").onclick = () => send("Quiero hacer el parte de la avería en curso.");
      empty.after(box);
    }
  } catch { /* sin Trello */ }
}
function tituloAveria(a) { return (a.urgente ? "🚨 AVERÍA URGENTE EN " : "🆕 NUEVA AVERÍA EN ") + String(a.direccion || a.cliente || a.titulo).toUpperCase(); }
function avisoNuevas(nuevas) {
  const empty = log.querySelector(".empty");
  const box = document.createElement("div");
  box.className = "agenda-hoy avisos averia-nueva";
  box.innerHTML = nuevas.slice(0, 3).map((a) => `<div class="agenda-tit">${escapeHtml(tituloAveria(a))}</div><div class="agenda-item">${escapeHtml(a.descripcion || a.titulo)}</div>`).join("") +
    `<button class="btn agenda-btn">Ver averías pendientes</button>`;
  box.querySelector("button").onclick = () => { box.remove(); abrirAverias(); };
  if (empty) empty.after(box); else log.appendChild(box);
  log.scrollTop = log.scrollHeight;
  // Las urgentes (y en modo conducción, todas) se dicen en voz alta
  const leer = nuevas.filter((a) => a.urgente || store.conduccion);
  if (leer.length && store.voice && mode === "idle") speak(leer.map((a) => `${a.urgente ? "Atención, avería urgente" : "Nueva avería"} en ${a.direccion || a.cliente || a.titulo}.`).join(" ") + (store.conduccion ? " ¿Vas a ir?" : ""));
}
// El panel no corta la voz: al abrirlo DAN lee las averías y abre el micrófono para contestar (manos libres).
let leerAlPintar = false;
function abrirAverias() { stopSpeaking(); $("averiasPanel").classList.remove("hidden"); $("averiasBody").innerHTML = "Cargando…"; $("averiasMsg").textContent = ""; leerAlPintar = true; cargarAverias(true); }
function textoAveriasVoz(d) {
  const L = (d.averias || []);
  let t = d.activa ? `Tienes asignada la avería de ${d.activa.direccion || d.activa.titulo}. ` : "";
  if (!d.ok) return t + "Ahora mismo no puedo leer Trello.";
  if (!L.length) return t + "No hay averías pendientes. Si quieres dar de alta una, dímelo.";
  t += L.length === 1 ? "Hay una avería pendiente: " : `Hay ${L.length} averías pendientes. `;
  t += L.slice(0, 5).map((a, i) => `${L.length > 1 ? (i + 1) + ", " : ""}${a.urgente ? "urgente, " : ""}en ${a.direccion || a.cliente || a.titulo}: ${a.descripcion || ""}`.trim().replace(/[:\s]+$/, "") + ".").join(" ");
  if (L.length > 5) t += ` Y ${L.length - 5} más en la pantalla.`;
  return t + (L.length === 1 ? " ¿Vas a ir tú?" : " ¿Vas a ir a alguna?");
}
$("avHablar").onclick = () => {
  if (mode === "speaking") { stopSpeaking(); startListening(true); return; }
  conversa = true; startListening(false);
};
$("btnAverias").onclick = abrirAverias;
$("averiasClose").onclick = () => { $("averiasPanel").classList.add("hidden"); if (!store.conduccion) releaseMic(); };
const haceCuanto = (iso) => { const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} días`; };
function pintarAverias(d) {
  const e = escapeHtml;
  const push = "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
  $("averiasBody").innerHTML =
    (d.activa ? `<div class="averia activa"><div class="av-tit">🚗 Vas tú (${e(store.name)}): ${e(d.activa.direccion || d.activa.titulo)}</div><div class="small">${e(d.activa.direccion || "")}</div>
      <div class="av-acc"><button class="btn av-parte">📋 Hacer el parte</button><button class="btn av-soltar">Ya no voy</button><button class="btn av-anular" data-id="${e(d.activa.id)}">❌ Anular</button></div></div>` : "") +
    (!d.ok ? `<div class="stat-line">⚠️ ${e(d.motivo || "Trello no disponible")}</div>` :
      (d.averias.length ? d.averias.map((a) => `<div class="averia ${a.urgente ? "urgente" : ""}" data-id="${e(a.id)}"><div class="av-tit">${a.urgente ? '<span class="prio urg">🚨 URGENTE</span> ' : '<span class="prio">🟢 NORMAL</span> '}${e(a.direccion || a.cliente || a.titulo)}</div>
        <div>${e(a.descripcion || a.titulo)}</div><div class="small">${e(a.cliente || "")}${a.cliente ? " · " : ""}${haceCuanto(a.creada)}${a.telefono ? " · 📞 " + e(a.telefono) : ""}</div>
        <div class="av-acc"><button class="btn av-voy">🚗 Voy de camino</button><button class="btn av-hparte" data-id="${e(a.id)}" title="Hacer el parte de esta avería">📋 Parte</button>${a.direccion ? `<a class="btn" href="${e(mapsIr(a.direccion))}" target="_blank" rel="noopener">📍</a>` : ""}<button class="btn av-anular" data-id="${e(a.id)}" title="Anular">❌</button></div></div>`).join("")
        : `<div class="stat-line">No hay averías pendientes. 👍</div>`)) +
    `<button class="btn agenda-btn av-nueva">➕ Dar de alta una avería</button>` +
    ((d.en_curso || []).filter((a) => !d.activa || a.id !== d.activa.id).length ? `<h4 class="av-h">🚗 En curso</h4>` + d.en_curso.filter((a) => !d.activa || a.id !== d.activa.id).map((a) =>
      `<div class="averia curso"><div class="av-tit">${a.tecnico ? "👷 " + e(a.tecnico) : "⚪ Sin asignar"} · ${e(a.direccion || a.cliente || a.titulo)}</div><div class="small">${e(a.descripcion || a.titulo)}</div><div class="av-acc"><button class="btn av-hparte" data-id="${e(a.id)}">📋 Hacer el parte</button><button class="btn av-anular" data-id="${e(a.id)}">❌ Anular</button></div></div>`).join("") : "") +
    (push && Notification.permission !== "granted" ? `<button class="btn agenda-btn av-push">🔔 Activar avisos de averías nuevas</button>` : "");
  const b = $("averiasBody");
  b.querySelectorAll(".av-voy").forEach((x) => (x.onclick = () => elegirMinutos(x, (min) => aceptar(x.closest(".averia").dataset.id, min))));
  b.querySelector(".av-parte")?.addEventListener("click", () => { $("averiasPanel").classList.add("hidden"); send("Quiero hacer el parte de la avería en curso."); });
  b.querySelectorAll(".av-hparte").forEach((x) => (x.onclick = () => {
    const a = [...(d.averias || []), ...(d.en_curso || [])].find((y) => y.id === x.dataset.id);
    if (a) parteDeAveria(a, () => { $("averiasPanel").classList.add("hidden"); }, (msg) => { $("averiasMsg").textContent = "⚠️ " + msg; });
  }));
  b.querySelector(".av-soltar")?.addEventListener("click", async () => { await api("/api/averias/soltar", {}).catch(() => {}); cargarAverias(true); });
  b.querySelector(".av-push")?.addEventListener("click", activarPush);
  b.querySelectorAll(".av-anular").forEach((x) => (x.onclick = () => pedirMotivo(x)));
  b.querySelector(".av-nueva")?.addEventListener("click", () => { $("averiasPanel").classList.add("hidden"); send("Quiero dar de alta una avería nueva."); });
}
// ---------------- Clientes del chatbot telefónico (solo admin) ----------------
const LEAD_TIPO = { averia: "🔧 Avería", instalacion: "🚪 Instalación / presupuesto", otro: "💬 Otro" };
const LEAD_EST = { nuevo: "🔴 Sin contestar", contactado: "📲 Contactado", visita: "📏 Visita", presupuestado: "💶 Presupuestado", ganado: "✅ Ganada (archivar)", perdido: "❌ Rechazada (archivar)", en_trello: "🔧 En Trello (archivar)" };
function abrirLeads() { leadsVista = "curso"; leadsBuscar = ""; $("leadsTit").textContent = "📞 Avisos de Carolina"; $("leadsPanel").classList.remove("hidden"); $("leadsMsg").textContent = ""; $("leadsBody").innerHTML = "Cargando…"; cargarLeads(); }
$("btnCarolina").onclick = abrirLeads;
$("leadsClose").onclick = () => $("leadsPanel").classList.add("hidden");
async function badgeCarolina() {
  if (!store.token) return;
  // Dirección: no gestiona los avisos, pero ve en 👑 cuántos siguen sin atender
  if ($("btnCarolina").classList.contains("hidden")) {
    if (!perfilRol.admin) return;
    try { const d = await api("/api/leads/stats", { periodo: "mes" }); const n = d.sin_contestar || 0; $("ceoLeadsBadge").textContent = n > 9 ? "9+" : String(n); $("ceoLeadsBadge").classList.toggle("hidden", !n); ceoBadges(); } catch {}
    return;
  }
  try { const d = await api("/api/leads", {}); const n = d.resumen.sin_contestar; $("carolinaBadge").textContent = n > 9 ? "9+" : String(n); $("carolinaBadge").classList.toggle("hidden", !n); } catch {}
}
setInterval(() => { if (!document.hidden) badgeCarolina(); }, 180000);
// Administrador: solo cifras
let periodoCarolina = "m3";
async function abrirStatsCarolina(periodo) {
  if (periodo) periodoCarolina = periodo;
  $("leadsTit").textContent = "📞 Carolina · estadísticas"; $("leadsPanel").classList.remove("hidden"); $("leadsMsg").textContent = "";
  if (!$("leadsBody").querySelector(".car-kpis")) $("leadsBody").innerHTML = "Cargando…";
  const e = escapeHtml;
  try {
    const d = await api("/api/leads/stats", { periodo: periodoCarolina });
    const barras = Object.entries(d.grafica), max = Math.max(1, ...barras.map(([, v]) => v));
    const fila = (k, v) => `<div class="stat-line"><span>${k}</span> <b>${v}</b></div>`;
    const tarjetas = Object.entries(d.periodos).map(([k, t]) => `<button class="car-kpi ${k === d.periodo ? "on" : ""}" data-p="${k}"><b>${d.kpis[k]}</b><span>${t}</span></button>`).join("") +
      `<button class="car-kpi alerta" data-p="sin"><b>${d.sin_contestar}</b><span>Sin contestar</span></button>`;
    const fmt = (iso) => new Date(iso).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    const lect = d.lectura ? `Última lectura: ${fmt(d.lectura.fecha)} · ${e(d.lectura.via)} · ` + d.lectura.buzones.map((b) => `${e(b.buzon)} ${b.error ? "⚠️ " + e(b.error) : "✅"}`).join(" · ") +
      (d.historico_importado ? ` · Último año importado el ${fmt(d.historico_importado)}${d.lectura.historico ? ` (${d.lectura.historico.encontrados} avisos)` : ""}` : "") : "Todavía no se ha leído el correo. Se lee cada 5 minutos: si acabas de conectarlo, en unos minutos aparece aquí la última lectura.";
    $("leadsBody").innerHTML =
      `<div class="car-kpis">${tarjetas}</div>` +
      `<div class="small car-lectura">${lect} <button class="mini car-releer">🔄 Releer el último año</button></div>` +
      `<h4 class="av-h">${e(d.periodos[d.periodo])}: llamadas por ${d.grafica_por}</h4><div class="car-barras">${barras.map(([f, v]) => `<div class="car-barra" title="${f}: ${v}"><i style="height:${Math.round((v / max) * 100)}%"></i></div>`).join("")}</div>` +
      `<h4 class="av-h">Por tipo (${d.total})</h4>` + fila("🔧 Averías", `${d.por_tipo.averias}${d.averias_a_trello ? ` (${d.averias_a_trello} a Trello)` : ""}`) + fila("🚪 Instalación / presupuesto", d.por_tipo.instalaciones) + fila("💬 Otros", d.por_tipo.otros) +
      (d.anteriores_a_dan ? `<div class="small">${d.anteriores_a_dan} de ellos son de antes de DAN: cuentan como llamadas, pero no en respuesta ni conversión.</div>` : "") +
      `<h4 class="av-h">Respuesta</h4>` + fila("Tiempo medio hasta contestar", d.respuesta_media_horas == null ? "—" : d.respuesta_media_horas + " h") + fila("Contestados en menos de 24 h", d.contestados_en_24h_pct + " %") + fila("⏰ Más de 24 h sin contestar", d.sin_contestar_24h) +
      `<h4 class="av-h">Instalaciones: de llamada a trabajo</h4>` + fila("Visitas", d.instalaciones.visita) + fila("Presupuestados", d.instalaciones.presupuestado) + fila("✅ Ganados", d.instalaciones.ganadas) + fila("❌ Perdidos", d.instalaciones.perdidas) + fila("Conversión", d.instalaciones.conversion_pct + " %") +
      `<h4 class="av-h">Quién contesta</h4>` + (Object.keys(d.contestados_por).length ? Object.entries(d.contestados_por).map(([k, v]) => fila(e(k), v)).join("") : `<div class="stat-line">Todavía nadie.</div>`) +
      `<div class="small" style="margin-top:10px">Los avisos los gestionan ${e(d.equipo.join(", "))}.</div>`;
    $("leadsBody").querySelectorAll(".car-kpi").forEach((b) => (b.onclick = () => b.dataset.p === "sin" ? ($("leadsMsg").textContent = d.sin_contestar ? `${d.sin_contestar} sin contestar (${d.sin_contestar_24h} con más de 24 h). Los gestionan ${d.equipo.join(", ")}.` : "No hay ninguno sin contestar. 👍") : abrirStatsCarolina(b.dataset.p)));
    $("leadsBody").querySelector(".car-releer").onclick = async () => {
      $("leadsMsg").textContent = "Leyendo el correo del último año…";
      try { const r = await api("/api/leads/importar", {}); $("leadsMsg").textContent = r.ok ? `Leídos ${r.encontrados} avisos de Carolina, ${r.importados} nuevos añadidos.` : "⚠️ " + (r.motivo || "No se ha podido leer"); } catch (err) { $("leadsMsg").textContent = "⚠️ " + err.message; }
      abrirStatsCarolina();
    };
  } catch (err) { $("leadsBody").innerHTML = `<div class="stat-line">⚠️ ${e(err.message)}</div>`; }
}

let leadsVista = "curso", leadsBuscar = "";
async function cargarLeads() {
  const e = escapeHtml;
  const archivo = leadsVista === "archivo";
  try {
    const d = await api("/api/leads", archivo ? { archivadas: true, buscar: leadsBuscar } : {});
    const r = d.resumen;
    const fecha = (iso) => new Date(iso).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
    const tabs = `<div class="lead-tabs"><button class="btn fich-mini ${archivo ? "" : "on"}" data-v="curso">📋 En curso (${r.en_curso})</button><button class="btn fich-mini ${archivo ? "on" : ""}" data-v="archivo">🗄️ Archivadas (${r.archivadas})</button></div>`;
    const cab = archivo
      ? `<input id="leadsBuscar" class="lead-buscar" type="search" placeholder="Buscar por nombre, teléfono o motivo…" value="${e(leadsBuscar)}">
         <div class="stat-line small">Ganadas, rechazadas (con su motivo) y las pasadas a Trello. Cuentan en el informe de cada mes. Para reabrir una, cámbiale el estado.</div>`
      : `<div class="stat-line">Últimos 3 meses: <b>${r.total}</b> llamadas · ${r.instalaciones} presupuestos · ${r.averias} averías · ${r.otros} otros</div>
         <div class="stat-line">Sin contestar <b>${r.sin_contestar}</b>${r.sin_contestar_24h ? ` (⏰ ${r.sin_contestar_24h} más de 24 h)` : ""} · visitas ${r.visitas} · presupuestados ${r.presupuestados} · ganados <b>${r.ganados}</b> · rechazados ${r.perdidos}</div>`;
    $("leadsBody").innerHTML = tabs + cab +
      (d.leads.length ? d.leads.map((l) => `<div class="averia lead ${l.estado === "nuevo" ? "urgente" : ""} ${archivo ? "archivada" : ""}" data-id="${e(l.id)}">
        <div class="av-tit">${e(l.nombre)} <span class="prio ${l.urgente ? "urg" : ""}">${l.urgente ? "🚨 " : ""}${LEAD_TIPO[l.tipo] || l.tipo}</span>${l.en_trello ? ' <span class="prio">en Trello</span>' : ""}</div>
        <div>${e(l.resumen || l.texto)}</div>
        ${archivo && l.motivo ? `<div class="lead-motivo">Motivo: ${e(l.motivo)}</div>` : ""}
        <div class="small">${fecha(l.creado)} · ${e(l.telefono || l.email || "sin contacto")} · ${(LEAD_EST[l.estado] || l.estado).replace(" (archivar)", "")}${archivo && l.archivado ? ` · archivada ${fecha(l.archivado)}${l.archivado_por ? " por " + e(l.archivado_por) : ""}` : ""}${l.horas_sin_contestar >= 24 ? ` · ⏰ ${l.horas_sin_contestar} h` : ""}</div>
        <div class="av-acc">${!archivo && l.whatsapp ? `<a class="btn whatsapp lead-wa" href="${e(l.whatsapp)}" target="_blank" rel="noopener">📲 WhatsApp</a>` : ""}${l.telefono ? `<a class="btn lead-tel" href="tel:${e(l.telefono)}">📞</a>` : ""}
          <select class="lead-est">${Object.entries(LEAD_EST).filter(([k]) => k !== "en_trello" || l.estado === "en_trello" || l.en_trello).map(([k, v]) => `<option value="${k}" ${k === l.estado ? "selected" : ""}>${v}</option>`).join("")}</select></div></div>`).join("")
        : `<div class="stat-line">${archivo ? (leadsBuscar ? "No hay archivadas que coincidan." : "Todavía no hay ninguna archivada.") : "No hay ningún aviso en curso. 👍"}</div>`);
    const b = $("leadsBody");
    b.querySelectorAll(".lead-tabs button").forEach((t) => (t.onclick = () => { leadsVista = t.dataset.v; $("leadsMsg").textContent = ""; cargarLeads(); }));
    const bus = $("leadsBuscar");
    if (bus) { let tm; bus.oninput = () => { clearTimeout(tm); tm = setTimeout(() => { leadsBuscar = bus.value.trim(); cargarLeads().then(() => { const x = $("leadsBuscar"); if (x) { x.focus(); x.setSelectionRange(x.value.length, x.value.length); } }); }, 400); }; }
    const cambiar = async (id, estado, nota) => {
      try {
        await api("/api/leads/estado", { id, estado, nota });
        if (["ganado", "perdido", "en_trello"].includes(estado) && !archivo) $("leadsMsg").textContent = estado === "ganado" ? "✅ Ganada: archivada. La tienes en 🗄️ Archivadas." : estado === "perdido" ? "❌ Rechazada: archivada con su motivo." : "Archivada (en Trello).";
        else if (archivo && !["ganado", "perdido", "en_trello"].includes(estado)) $("leadsMsg").textContent = "Reabierta: vuelve a 📋 En curso.";
      } catch (err) { $("leadsMsg").textContent = "⚠️ " + err.message; }
      cargarLeads(); badgeCarolina();
    };
    b.querySelectorAll(".lead-est").forEach((s) => (s.onchange = () => {
      const id = s.closest(".lead").dataset.id;
      if (s.value === "perdido") {
        const motivo = (prompt("¿Por qué se ha rechazado? (obligatorio, p. ej. «precio alto», «ya lo hizo otro», «no contesta»)") || "").trim();
        if (motivo.length < 3) { $("leadsMsg").textContent = "Sin motivo no se puede marcar como rechazada."; return cargarLeads(); }
        return cambiar(id, "perdido", motivo);
      }
      cambiar(id, s.value);
    }));
    // Al abrir el WhatsApp o llamar, queda como contactado (si estaba sin contestar)
    b.querySelectorAll(".lead-wa, .lead-tel").forEach((a) => a.addEventListener("click", () => { const c = a.closest(".lead"); if (c.classList.contains("urgente")) setTimeout(() => cambiar(c.dataset.id, "contactado"), 300); }));
  } catch (err) { $("leadsBody").innerHTML = `<div class="stat-line">⚠️ ${e(err.message)}</div>`; }
}

// Anular (el cliente cancela, se la arreglaron otros…): distinto de "Ya no voy", que la devuelve a pendientes
function pedirMotivo(btn) {
  const cont = btn.closest(".av-acc");
  if (cont.parentNode.querySelector(".anular-sel")) return;
  const sel = document.createElement("div");
  sel.className = "anular-sel";
  sel.innerHTML = `<span>¿Por qué se anula?</span><div class="anular-motivos">${["El cliente ya no la quiere", "Se la han arreglado otros", "Duplicada", "No era avería"].map((m) => `<button class="mini" data-m="${m}">${m}</button>`).join("")}</div>
    <input class="anular-txt" placeholder="Otro motivo…" maxlength="200"><div class="av-acc"><button class="btn anular-ok">❌ Confirmar anulación</button><button class="btn anular-no">Cancelar</button></div>`;
  const txt = sel.querySelector(".anular-txt");
  sel.querySelectorAll(".anular-motivos button").forEach((b) => (b.onclick = () => { txt.value = b.dataset.m; }));
  sel.querySelector(".anular-no").onclick = () => sel.remove();
  sel.querySelector(".anular-ok").onclick = async () => {
    const motivo = txt.value.trim();
    if (!motivo) { txt.focus(); txt.placeholder = "Escribe o elige el motivo"; return; }
    $("averiasMsg").textContent = "Anulándola…";
    try {
      const r = await api("/api/averias/anular", { id: btn.dataset.id, motivo });
      const m = `❌ Avería anulada: ${r.direccion || r.titulo}. Motivo: ${motivo}.${r.movida_a ? ` En Trello está en "${r.movida_a}".` : ""}`;
      $("averiasMsg").textContent = m;
      history.push({ role: "assistant", content: m }); store.history = history; addMessage("assistant", m);
    } catch (err) { $("averiasMsg").textContent = "⚠️ " + err.message; }
    cargarAverias(true);
  };
  cont.after(sel);
}
function elegirMinutos(btn, fn) {
  const cont = btn.closest(".av-acc");
  if (cont.querySelector(".camino-sel")) return;
  const sel = document.createElement("div");
  sel.className = "camino-sel";
  sel.innerHTML = `<span>¿En cuánto llegas?</span>` + [15, 30, 45, 60].map((m) => `<button class="mini" data-m="${m}">${m} min</button>`).join("");
  sel.querySelectorAll("button").forEach((b) => (b.onclick = () => { sel.remove(); fn(+b.dataset.m); }));
  cont.after(sel);
}
async function aceptar(id, minutos) {
  $("averiasMsg").textContent = "Asignándotela…";
  try {
    const r = await api("/api/averias/aceptar", { id, minutos });
    $("averiasMsg").textContent = "";
    $("averiasPanel").classList.add("hidden");
    const txt = `🚗 Avería asignada a ti: ${r.titulo}.${r.movida_a ? ` En Trello está en "${r.movida_a}".` : ""} Cuando termines, pulsa Parte o dime "hacer el parte".`;
    history.push({ role: "assistant", content: txt }); store.history = history;
    const div = addMessage("assistant", txt);
    if (r.whatsapp) div.insertBefore(botonWhatsApp(r.whatsapp), div.querySelector(".replay"));
    cargarAverias();
  } catch (err) { $("averiasMsg").textContent = "⚠️ " + err.message; cargarAverias(true); }
}
// Borrador de correo del administrador: no sale nada hasta que pulsa Enviar (o dice "envíalo")
function tarjetaBorrador(b) {
  const e = escapeHtml;
  const box = document.createElement("div");
  box.className = "borrador-correo";
  box.innerHTML = `<div class="bc-tit">✉️ Borrador · NO enviado</div>
    <div class="small">De: ${e(b.desde)}${b.responder_a_id ? " · respuesta" : ""}</div>${b.para.length ? `<div class="small">Para: ${e(b.para.join(", "))}${b.cc.length ? " · CC: " + e(b.cc.join(", ")) : ""}</div>` : ""}
    ${b.asunto ? `<div><b>${e(b.asunto)}</b></div>` : ""}<div class="bc-texto">${e(b.texto).replace(/\n/g, "<br>")}</div>
    <div class="av-acc"><button class="btn bc-enviar">📤 Enviar</button><button class="btn bc-no">Descartar</button></div><div class="small bc-msg"></div>`;
  const msg = box.querySelector(".bc-msg");
  box.querySelector(".bc-enviar").onclick = async () => {
    msg.textContent = "Enviando…";
    try { const r = await api("/api/correo/enviar", { id: b.id }); box.querySelector(".av-acc").remove(); box.querySelector(".bc-tit").textContent = "✅ Enviado desde " + r.desde; msg.textContent = ""; }
    catch (err) { msg.textContent = "⚠️ " + err.message; }
  };
  box.querySelector(".bc-no").onclick = async () => { await api("/api/correo/descartar", { id: b.id }).catch(() => {}); box.querySelector(".av-acc").remove(); box.querySelector(".bc-tit").textContent = "🗑️ Borrador descartado"; };
  return box;
}
function botonWhatsApp(url) {
  const a = document.createElement("a");
  a.className = "btn whatsapp"; a.href = url; a.target = "_blank"; a.rel = "noopener";
  a.textContent = "📲 Avisar al cliente por WhatsApp";
  return a;
}
// Notificaciones push (llegan aunque DAN esté cerrada)
async function activarPush() {
  try {
    if ((await Notification.requestPermission()) !== "granted") { $("averiasMsg").textContent = "Sin permiso de notificaciones. Actívalo en los ajustes del móvil."; return; }
    const reg = await navigator.serviceWorker.ready;
    const { clave } = await api("/api/push/clave", {});
    const raw = Uint8Array.from(atob(clave.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((clave.length + 3) % 4)), (c) => c.charCodeAt(0));
    const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw }));
    await api("/api/push/alta", { sub: sub.toJSON() });
    await api("/api/push/prueba", {});
    $("averiasMsg").textContent = "🔔 Avisos activados en este móvil.";
    document.querySelector(".av-push")?.remove();
  } catch (err) { $("averiasMsg").textContent = "No se han podido activar los avisos: " + err.message + (/iPhone|iPad/.test(navigator.userAgent) ? " (en iPhone, DAN tiene que estar instalada en la pantalla de inicio)." : ""); }
}
// Si ya dio permiso, renueva la suscripción al abrir (por si ha caducado)
async function renovarPush() {
  try {
    if (!("PushManager" in window) || Notification.permission !== "granted") return;
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await api("/api/push/alta", { sub: sub.toJSON() });
  } catch {}
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) { cargarAverias(); if (store.conduccion && store.token) setTimeout(() => arrancarConduccion(true), 600); } });
setInterval(() => { if (!document.hidden) cargarAverias(); }, 180000);

// ---------------- Fichajes (registro de jornada) ----------------
// Cada uno ficha con un toque (hora real + ubicación de ese momento). Oficina (Sandra) y el administrador ven a todos,
// fichan por otros con motivo, corrigen (sin borrar nunca), sacan el PDF mensual y lo pueden firmar en pantalla.
let fichRol = { ficha: false, oficina: false }, fichVista = "mio", fichMesSel = null, fichDetalle = null;
const escF = (x) => escapeHtml(String(x ?? ""));
const mesActual = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" }).slice(0, 7);
const horaAhora = () => new Date().toLocaleTimeString("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const fechaHoy = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" });
const nomMes = (m) => new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 15).toLocaleDateString("es-ES", { month: "long", year: "numeric" });
const hNum = (h) => String(h).replace(".", ",");
function ubicacionAhora() {
  return new Promise((ok) => {
    if (!navigator.geolocation) return ok(null);
    navigator.geolocation.getCurrentPosition((p) => ok({ lat: p.coords.latitude, lon: p.coords.longitude, prec: p.coords.accuracy }), () => ok(null), { enableHighAccuracy: true, timeout: 9000, maximumAge: 60000 });
  });
}
async function hacerFichaje(tipo, origen = "app") {
  const geo = await ubicacionAhora();
  return api("/api/fichaje/fichar", { tipo, geo, origen });
}
function abrirFichajes(opts = {}) {
  $("fichajePanel").classList.remove("hidden");
  $("fichMsg").textContent = "";
  if (opts.fichar || opts.mio) fichVista = "mio";
  else if (fichRol.oficina && !opts.mio) fichVista = fichVista === "mio" && !fichRol.ficha ? "hoy" : fichVista;
  pintarTabsFich();
  cargarFich(opts);
}
$("fichajeClose").onclick = () => $("fichajePanel").classList.add("hidden");
function pintarTabsFich() {
  const tabs = [];
  if (fichRol.ficha) tabs.push(["mio", "Lo mío"]);
  if (fichRol.oficina) tabs.push(["hoy", "Hoy"], ["mes", "Mes"]);
  $("fichTabs").classList.toggle("hidden", tabs.length < 2);
  if (!tabs.some((t) => t[0] === fichVista)) fichVista = tabs[0]?.[0] || "mio";
  $("fichTabs").innerHTML = tabs.map(([k, t]) => `<button class="btn stats-tab ${k === fichVista ? "active" : ""}" data-k="${k}">${t}</button>`).join("");
  $("fichTabs").querySelectorAll("button").forEach((b) => (b.onclick = () => { fichVista = b.dataset.k; fichDetalle = null; pintarTabsFich(); cargarFich(); }));
}
async function cargarFich(opts = {}) {
  const body = $("fichBody");
  body.innerHTML = "Cargando…";
  try {
    if (fichVista === "mio") pintarMio(await api("/api/fichaje/mio", { mes: fichMesSel || mesActual() }), opts);
    else if (fichVista === "hoy") pintarHoy(await api("/api/fichaje/hoy", {}));
    else if (fichDetalle) pintarDetalle(await api("/api/fichaje/mes", { mes: fichMesSel || mesActual(), user: fichDetalle }));
    else pintarMes(await api("/api/fichaje/mes", { mes: fichMesSel || mesActual() }));
  } catch (e) { body.innerHTML = `<div class="stat-line">⚠️ ${escF(e.message)}</div>`; }
}
function chipsFich(f) {
  return [f.origen === "oficina" ? `<span class="fich-chip">oficina (${escF(f.por)})</span>` : "", f.origen === "auto" ? `<span class="fich-chip">automático</span>` : "",
    f.original ? `<span class="fich-chip">corregido (era ${escF(f.original)})</span>` : "", f.anulado ? `<span class="fich-chip alerta">anulado</span>` : "",
    f.ubicacion ? `<a class="fich-chip" href="${escF(f.ubicacion)}" target="_blank" rel="noopener">📍</a>` : ""].join("");
}
function diaHtml(d, gestion) {
  const fecha = new Date(d.fecha + "T12:00:00").toLocaleDateString("es-ES", { weekday: "short", day: "numeric", month: "short" });
  return `<div class="fich-dia"><div class="fich-dia-h"><b>${escF(fecha)}</b><span>${d.horas ? hNum(d.horas) + " h" : ""}${d.extra ? ` · extra ${hNum(d.extra)} h` : ""}</span></div>
    ${d.ausencia ? `<div class="fich-f">🏖️ ${escF(d.ausencia.clase)}${d.ausencia.motivo ? " · " + escF(d.ausencia.motivo) : ""}</div>` : ""}
    ${d.fichajes.map((f) => `<div class="fich-f ${f.anulado ? "tachado" : ""}">${f.tipo === "entrada" ? "▶️ Entrada" : "⏹️ Salida"} <b>${escF(f.hora)}</b> ${chipsFich(f)}${gestion ? ` <button class="btn fich-mini" data-corr="${escF(f.id)}" data-hora="${escF(f.hora)}">Corregir</button>` : ""}
      ${f.motivo ? `<div class="fich-mot">${escF(f.motivo)}</div>` : ""}${f.correcciones.map((c) => `<div class="fich-mot">✏️ ${escF(c.cuando)} · ${escF(c.por)}: ${c.anular ? "anulado" : "→ " + escF(c.hora_nueva)} · ${escF(c.motivo)}</div>`).join("")}</div>`).join("")}</div>`;
}
function pintarMio(d, opts = {}) {
  const h = d.hoy || {};
  const sig = h.siguiente || "entrada";
  const body = $("fichBody");
  body.innerHTML = `<div class="fich-hoy">
      <div class="fich-estado">Hoy: ${h.entrada ? `entrada <b>${escF(h.entrada)}</b>` : "sin entrada"}${h.salida ? ` · salida <b>${escF(h.salida)}</b>` : ""}${h.ausencia ? ` · ${escF(h.ausencia)}` : ""}</div>
      ${d.ficha ? `<button id="fichBtn" class="btn primary fich-grande ${opts.fichar === sig ? "fich-pulso" : ""}">⏱️ FICHAR ${sig.toUpperCase()}</button>
      <div class="fich-nota">Se guarda la hora de ahora y la ubicación del móvil solo en este momento. También puedes decir «DAN, ficho ${sig}».</div>` : ""}
    </div>
    <h4>${escF(nomMes(d.mes))}</h4>
    <div class="fich-res">${d.resumen.dias_trabajados} días · ${hNum(d.resumen.horas)} h${d.resumen.extra ? ` · extra ${hNum(d.resumen.extra)} h` : ""}</div>
    <div class="av-acc"><input type="month" id="fichMes" value="${escF(d.mes)}"><button class="btn" id="fichPdf">📄 Mi registro (PDF)</button><button class="btn" id="fichFirmar">✍️ Firmar</button></div>
    ${d.dias.map((x) => diaHtml(x, false)).join("") || `<div class="stat-line">Sin fichajes este mes.</div>`}`;
  const b = $("fichBtn");
  if (b) b.onclick = async () => {
    b.disabled = true; b.textContent = "Fichando… (tomando ubicación)";
    try { const r = await hacerFichaje(sig, opts.fichar ? "aviso" : "app"); $("fichMsg").textContent = "✅ " + r.texto; if (store.voice) speak(r.texto); }
    catch (e) { $("fichMsg").textContent = "⚠️ " + e.message; }
    cargarFich(); refrescarFichBadge();
  };
  $("fichMes").onchange = (e) => { fichMesSel = e.target.value; cargarFich(); };
  $("fichPdf").onclick = () => abrirPdfFich(store.name, d.mes, $("fichPdf"));
  $("fichFirmar").onclick = () => panelFirmaFich(store.name, d.mes);
}
function pintarHoy(d) {
  const body = $("fichBody");
  body.innerHTML = `<div class="fich-res">${escF(new Date(d.fecha + "T12:00:00").toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" }))} · horario ${escF(d.horario)}${d.laborable ? "" : " · no laborable"}</div>
    ${d.sin_entrada.length ? `<div class="fich-alerta">Sin fichar entrada: ${d.sin_entrada.map(escF).join(", ")}</div>` : ""}
    ${d.filas.map((f) => `<div class="fich-fila" data-u="${escF(f.user)}">
      <div class="fich-fila-h"><b>${escF(f.user)}</b><span>${f.ausencia ? "🏖️ " + escF(f.ausencia) : `${f.entrada ? "▶️ " + escF(f.entrada) : "▶️ —"} ${f.salida ? "⏹️ " + escF(f.salida) : f.entrada ? "· trabajando" : ""}`}</span></div>
      <div class="fich-fila-c">${f.oficina ? '<span class="fich-chip">oficina</span>' : ""}${f.auto ? '<span class="fich-chip">automático</span>' : ""}${f.sin_ubicacion ? '<span class="fich-chip">sin ubicación</span>' : ""}
      <button class="btn fich-mini" data-por="${escF(f.user)}" data-tipo="${escF(f.siguiente)}">＋ Fichar ${escF(f.siguiente)} por oficina</button>
      <button class="btn fich-mini" data-aus="${escF(f.user)}">Ausencia</button></div></div>`).join("")}`;
  body.querySelectorAll("[data-por]").forEach((b) => (b.onclick = () => formOficina(b, b.dataset.por, b.dataset.tipo)));
  body.querySelectorAll("[data-aus]").forEach((b) => (b.onclick = () => formAusencia(b, b.dataset.aus)));
}
function formOficina(btn, user, tipo) {
  const f = document.createElement("div");
  f.className = "fich-form";
  f.innerHTML = `<div class="av-acc"><select class="fo-tipo"><option value="entrada">Entrada</option><option value="salida">Salida</option></select><input type="date" class="fo-fecha" value="${fechaHoy()}"><input type="time" class="fo-hora" value="${horaAhora()}"></div>
    <input class="fo-mot" placeholder="Motivo (obligatorio): p. ej. «me lo ha pedido por teléfono»" maxlength="300">
    <div class="av-acc"><button class="btn primary fo-ok">Guardar fichaje de ${escF(user)}</button><button class="btn fo-no">Cancelar</button></div>`;
  f.querySelector(".fo-tipo").value = tipo;
  btn.closest(".fich-fila, .fich-dia, .stats-body").appendChild(f); btn.disabled = true;
  f.querySelector(".fo-no").onclick = () => { f.remove(); btn.disabled = false; };
  f.querySelector(".fo-ok").onclick = async () => {
    try { const r = await api("/api/fichaje/oficina", { user, tipo: f.querySelector(".fo-tipo").value, fecha: f.querySelector(".fo-fecha").value, hora: f.querySelector(".fo-hora").value, motivo: f.querySelector(".fo-mot").value }); $("fichMsg").textContent = "✅ " + r.texto; cargarFich(); }
    catch (e) { $("fichMsg").textContent = "⚠️ " + e.message; }
  };
}
function formAusencia(btn, user) {
  const f = document.createElement("div");
  f.className = "fich-form";
  f.innerHTML = `<div class="av-acc"><input type="date" class="fa-fecha" value="${fechaHoy()}"><select class="fa-clase"><option>vacaciones</option><option>baja</option><option>permiso</option><option>festivo</option><option>otro</option></select></div>
    <input class="fa-mot" placeholder="Nota (opcional)" maxlength="300"><div class="av-acc"><button class="btn primary fa-ok">Guardar ausencia de ${escF(user)}</button><button class="btn fa-no">Cancelar</button></div>`;
  btn.closest(".fich-fila, .stats-body").appendChild(f); btn.disabled = true;
  f.querySelector(".fa-no").onclick = () => { f.remove(); btn.disabled = false; };
  f.querySelector(".fa-ok").onclick = async () => {
    try { const r = await api("/api/fichaje/ausencia", { user, fecha: f.querySelector(".fa-fecha").value, clase: f.querySelector(".fa-clase").value, motivo: f.querySelector(".fa-mot").value }); $("fichMsg").textContent = "✅ " + r.texto; cargarFich(); }
    catch (e) { $("fichMsg").textContent = "⚠️ " + e.message; }
  };
}
function pintarMes(d) {
  const body = $("fichBody");
  body.innerHTML = `<div class="av-acc"><input type="month" id="fichMes" value="${escF(d.mes)}"><button class="btn" id="fichEnviar">📧 Enviar todos los PDF a oficina</button></div>
    <div class="fich-tabla"><div class="fich-tr fich-th"><span>Persona</span><span>Días</span><span>Horas</span><span>Extra</span><span></span></div>
    ${d.filas.map((f) => `<div class="fich-tr"><span><b>${escF(f.user)}</b>${f.firmado ? ' <span class="fich-chip">✍️ firmado</span>' : ""}${f.integridad ? "" : ' <span class="fich-chip alerta">revisar</span>'}</span><span>${f.dias_trabajados}</span><span>${hNum(f.horas)}</span><span>${hNum(f.extra)}</span>
      <span class="fich-acc"><button class="btn fich-mini" data-det="${escF(f.user)}">Ver</button><button class="btn fich-mini" data-pdf="${escF(f.user)}">PDF</button><button class="btn fich-mini" data-fir="${escF(f.user)}">Firmar</button></span></div>`).join("")}</div>
    <div class="fich-nota">El PDF de cada persona trae cada día con entrada y salida, lo fichado por oficina, las salidas automáticas, el total de horas y huecos para firma y fecha. El día 1 de cada mes se envían todos por correo a oficina.</div>`;
  $("fichMes").onchange = (e) => { fichMesSel = e.target.value; cargarFich(); };
  $("fichEnviar").onclick = async () => {
    $("fichEnviar").disabled = true;
    try { const r = await api("/api/fichaje/enviar-informe", { mes: d.mes }); $("fichMsg").textContent = r.ok ? `✅ Enviados ${r.enviados} PDF a ${r.to}.` : "⚠️ No se ha podido enviar: " + (r.motivo || ""); }
    catch (e) { $("fichMsg").textContent = "⚠️ " + e.message; }
    $("fichEnviar").disabled = false;
  };
  body.querySelectorAll("[data-det]").forEach((b) => (b.onclick = () => { fichDetalle = b.dataset.det; cargarFich(); }));
  body.querySelectorAll("[data-pdf]").forEach((b) => (b.onclick = () => abrirPdfFich(b.dataset.pdf, d.mes, b)));
  body.querySelectorAll("[data-fir]").forEach((b) => (b.onclick = () => panelFirmaFich(b.dataset.fir, d.mes)));
}
function pintarDetalle(d) {
  const body = $("fichBody");
  body.innerHTML = `<div class="av-acc"><button class="btn" id="fichVolver">← Volver</button><button class="btn" id="fichPdfU">📄 PDF</button><button class="btn" id="fichFirU">✍️ Firmar</button><button class="btn" id="fichPorU">＋ Fichar por oficina</button></div>
    <h4>${escF(d.user)} · ${escF(nomMes(d.mes))}</h4><div class="fich-res">${d.resumen.dias_trabajados} días · ${hNum(d.resumen.horas)} h${d.resumen.extra ? ` · extra ${hNum(d.resumen.extra)} h` : ""}${d.integridad ? "" : " · ⚠️ el registro no cuadra con su huella"}</div>
    ${d.dias.map((x) => diaHtml(x, true)).join("") || `<div class="stat-line">Sin fichajes este mes.</div>`}`;
  $("fichVolver").onclick = () => { fichDetalle = null; cargarFich(); };
  $("fichPdfU").onclick = () => abrirPdfFich(d.user, d.mes, $("fichPdfU"));
  $("fichFirU").onclick = () => panelFirmaFich(d.user, d.mes);
  $("fichPorU").onclick = () => formOficina($("fichPorU"), d.user, "entrada");
  body.querySelectorAll("[data-corr]").forEach((b) => (b.onclick = () => {
    const f = document.createElement("div");
    f.className = "fich-form";
    f.innerHTML = `<div class="av-acc"><input type="time" class="fc-hora" value="${escF(b.dataset.hora)}"><label class="fich-lbl"><input type="checkbox" class="fc-anular"> Anular</label></div>
      <input class="fc-mot" placeholder="Motivo de la corrección (obligatorio)" maxlength="300"><div class="av-acc"><button class="btn primary fc-ok">Guardar corrección</button><button class="btn fc-no">Cancelar</button></div>
      <div class="fich-nota">El fichaje original no se borra: queda guardado junto a la corrección.</div>`;
    b.closest(".fich-f").appendChild(f); b.disabled = true;
    f.querySelector(".fc-no").onclick = () => { f.remove(); b.disabled = false; };
    f.querySelector(".fc-ok").onclick = async () => {
      try { const r = await api("/api/fichaje/corregir", { user: d.user, mes: d.mes, id: b.dataset.corr, hora: f.querySelector(".fc-hora").value, anular: f.querySelector(".fc-anular").checked, motivo: f.querySelector(".fc-mot").value }); $("fichMsg").textContent = "✅ " + r.texto; cargarFich(); }
      catch (e) { $("fichMsg").textContent = "⚠️ " + e.message; }
    };
  }));
}
async function abrirPdfFich(user, mes, btn) {
  const txt = btn.textContent; btn.disabled = true; btn.textContent = "…";
  try {
    const r = await fetch(`/api/fichaje/pdf?user=${encodeURIComponent(user)}&mes=${encodeURIComponent(mes)}`, { headers: { Authorization: "Bearer " + store.token } });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Error " + r.status);
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement("a"); a.href = url; a.target = "_blank"; a.rel = "noopener"; a.download = `Registro-jornada-${mes}-${user}.pdf`; a.className = "btn fich-mini"; a.textContent = "📄 Abrir PDF";
    btn.replaceWith(a); a.click();
  } catch (e) { $("fichMsg").textContent = "⚠️ " + e.message; btn.disabled = false; btn.textContent = txt; }
}
// Firma en pantalla del registro mensual (la persona firma con el dedo; si lo presenta oficina, queda anotado)
function panelFirmaFich(user, mes) {
  const body = $("fichBody");
  body.innerHTML = `<h4>Firma del registro de ${escF(nomMes(mes))}</h4>
    <div class="fich-nota"><b>${escF(user)}</b>: revisa tu registro (botón PDF) y, si estás conforme con lo que pone, firma aquí con el dedo.</div>
    <div class="av-acc"><button class="btn" id="ffPdf">📄 Ver el registro</button></div>
    <canvas id="ffCanvas" class="fich-firma"></canvas>
    <div class="av-acc"><button class="btn primary" id="ffOk">✍️ Firmar y guardar</button><button class="btn" id="ffBorrar">Borrar</button><button class="btn" id="ffNo">Cancelar</button></div>`;
  const cv = $("ffCanvas"), k = Math.min(2, window.devicePixelRatio || 1);
  const r = cv.getBoundingClientRect(); cv.width = Math.round(r.width * k); cv.height = Math.round(r.height * k);
  const cx = cv.getContext("2d"); cx.scale(k, k); cx.lineWidth = 2.4; cx.lineCap = "round"; cx.lineJoin = "round"; cx.strokeStyle = "#0b1f4d";
  const fondo = () => { cx.fillStyle = "#fff"; cx.fillRect(0, 0, r.width, r.height); };
  fondo();
  let pinta = false, ult = null, hecha = false;
  const pos = (e) => { const b = cv.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
  cv.onpointerdown = (e) => { pinta = true; ult = pos(e); cv.setPointerCapture(e.pointerId); };
  cv.onpointermove = (e) => { if (!pinta) return; const p = pos(e); cx.beginPath(); cx.moveTo(ult.x, ult.y); cx.lineTo(p.x, p.y); cx.stroke(); ult = p; hecha = true; };
  cv.onpointerup = cv.onpointercancel = () => { pinta = false; };
  $("ffBorrar").onclick = () => { fondo(); hecha = false; };
  $("ffNo").onclick = () => cargarFich();
  $("ffPdf").onclick = () => abrirPdfFich(user, mes, $("ffPdf"));
  $("ffOk").onclick = async () => {
    if (!hecha) { $("fichMsg").textContent = "⚠️ Falta la firma."; return; }
    $("ffOk").disabled = true; $("ffOk").textContent = "Guardando…";
    try {
      const out = await api("/api/fichaje/firmar", { user, mes, firma: cv.toDataURL("image/png") });
      $("fichMsg").textContent = out.enviado ? `✅ Registro firmado y enviado a Sandra (${out.to}).` : "✅ Registro firmado. ⚠️ No se ha podido enviar por correo: descárgalo y pásaselo a Sandra.";
      const bytes = Uint8Array.from(atob(out.pdf), (c) => c.charCodeAt(0));
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" })); a.target = "_blank"; a.download = `Registro-jornada-${mes}-${user}-firmado.pdf`; a.className = "btn"; a.textContent = "📄 Abrir el PDF firmado";
      body.innerHTML = ""; body.appendChild(a);
    } catch (e) { $("fichMsg").textContent = "⚠️ " + e.message; $("ffOk").disabled = false; $("ffOk").textContent = "✍️ Firmar y guardar"; }
  };
}
function refrescarFichBadge() { refrescarPortal(); }
// «DAN, ficho entrada» se ficha directamente, sin pasar por la IA
const FICHAR_RE = /^(?:oye\s+)?(?:dan[,\s]+)?(?:ficho|fichar|f[ií]chame|ficha(?:r)?me|quiero fichar|voy a fichar)\s+(?:la\s+|mi\s+)?(entrada|salida)\b/i;
async function ficharPorVoz(tipo) {
  try { const r = await hacerFichaje(tipo, "voz"); addMessage("assistant", "⏱️ " + r.texto); speak(r.texto); refrescarFichBadge(); }
  catch (e) { addMessage("assistant", "⚠️ " + e.message, { error: true }); speak(e.message); }
}

// ---------------- Portal del empleado (contenedor de secciones) ----------------
// Cada sección es una tarjeta del portal que abre su propio panel. Para añadir una nueva, se añade a SECCIONES_PORTAL.
// El portal es solo lo PERSONAL del trabajador. Lo de oficina (RR. HH., plataformas, legal, fichajes del equipo) va en la barra de su perfil (ver ACCESOS).
const SECCIONES_PORTAL = [
  { id: "fichajes", ico: "⏱️", tit: "Mis fichajes", txt: "Fichar, ver mis horas y mi registro mensual (PDF)", ver: () => fichRol.ficha, abrir: () => abrirFichajes({ mio: true }) },
  { id: "gastos", ico: "💶", tit: "Gastos", txt: "Mis tickets y lo que me debe la empresa", ver: () => !fichRol.dueno, abrir: () => abrirGastos("mio") },
  { id: "vacaciones", ico: "🏖️", tit: "Vacaciones y permisos", txt: "Mis días, pedir vacaciones u horas, enviar justificantes y bajas", ver: () => true, abrir: () => abrirRRHH("mio") },
  { id: "rrhh", ico: "🗂️", tit: "RR. HH. (oficina)", txt: "Peticiones pendientes, calendario del equipo y ajustes", ver: () => false, abrir: () => abrirRRHH("pendientes") },
  { id: "cae", ico: "📁", tit: "Plataformas documentales", txt: "Dokify, Nalanda, CTAIMA… documentos, caducidades y qué está subido en cada una", ver: () => false, abrir: () => abrirCAE() },
  { id: "legal", ico: "⚖️", tit: "Consultas legales RR. HH.", txt: "Convenio, Estatuto, permisos, vestimenta… con la norma y su enlace oficial", ver: () => false, abrir: () => abrirLegal() },
  { id: "fichajes_equipo", ico: "📋", tit: "Fichajes del equipo", txt: "Quién ha fichado hoy, horas del mes, PDF y firmas", ver: () => fichRol.oficina, abrir: () => { fichVista = "hoy"; abrirFichajes(); } },
];
let portalAvisos = {};
function abrirPortal() {
  ["fichajePanel", "rrhhPanel", "legalPanel", "caePanel", "gastosPanel"].forEach((id) => $(id).classList.add("hidden"));
  $("portalPanel").classList.remove("hidden");
  $("portalBody").innerHTML = `<div class="portal-hola">Hola, ${escF(store.name)}.</div><div class="portal-grid">${SECCIONES_PORTAL.filter((s) => s.ver()).map((s) => `<button class="portal-tile" data-s="${s.id}"><span class="portal-ico">${s.ico}</span><b>${escF(s.tit)}</b><span>${escF(s.txt)}</span>${portalAvisos[s.id] ? `<i class="badge">${escF(portalAvisos[s.id])}</i>` : ""}</button>`).join("")}</div>`;
  if (fichRol.oficina) { $("portalBody").insertAdjacentHTML("beforeend", `<h4>👥 Plantilla</h4><div id="plantilla" class="plantilla">Cargando…</div>`); pintarPlantilla(); }
  $("portalBody").querySelectorAll("[data-s]").forEach((b) => (b.onclick = () => { $("portalPanel").classList.add("hidden"); desdePortal = true; SECCIONES_PORTAL.find((s) => s.id === b.dataset.s).abrir(); actualizarVolver(); }));
}
$("btnPortal").onclick = () => { desdePortal = false; abrirPortal(); };
// Portal de Sandra: todos los empleados de un vistazo (fichaje de hoy, vacaciones que le quedan, documentos para plataformas)
async function pintarPlantilla() {
  const [hoy, eq, cae] = await Promise.all([api("/api/fichaje/hoy", {}).catch(() => null), api("/api/rrhh/equipo", { mes: mesActual() }).catch(() => null), api("/api/cae/datos", {}).catch(() => null)]);
  const nombres = [...new Set([...(hoy?.filas || []).map((f) => f.user), ...(eq?.saldos || []).map((x) => x.user)])];
  const el = $("plantilla"); if (!el) return;
  el.innerHTML = nombres.map((n) => {
    const f = hoy?.filas.find((x) => x.user === n), v = eq?.saldos.find((x) => x.user === n), m = cae?.maestros.find((x) => x.ambito === "trabajador" && x.titular === n);
    const rojos = m ? m.docs.filter((d) => d.requerido && d.sem.color === "rojo").length : 0, amar = m ? m.docs.filter((d) => d.requerido && d.sem.color === "amarillo").length : 0;
    const estado = !f ? "No ficha" : f.ausencia ? "🏖️ " + f.ausencia : f.entrada ? (f.salida ? `⏹️ Salió ${f.salida}` : `🟢 Trabajando desde ${f.entrada}`) : (hoy.sin_entrada.includes(n) ? "⚠️ Sin fichar" : "—");
    return `<div class="plant-card"><div class="plant-h"><b>${escF(n)}</b><span>${escF(estado)}</span></div>
      <div class="plant-c">${v ? `<span class="fich-chip">🏖️ ${escF(String(v.disponibles))} días libres${v.pendientes ? ` · ${escF(String(v.pendientes))} pendientes` : ""}</span>` : ""}${m ? `<span class="fich-chip">📁 ${rojos ? `🔴 ${rojos} ` : ""}${amar ? `🟡 ${amar}` : ""}${!rojos && !amar ? "🟢 en regla" : ""}</span>` : ""}</div>
      <div class="plant-acc">${f ? `<button class="btn fich-mini" data-pf="${escF(n)}">⏱️ Fichajes</button>` : ""}<button class="btn fich-mini" data-pv="1">🏖️ Vacaciones</button>${m ? `<button class="btn fich-mini" data-pd="${escF(n)}">📁 Documentos</button>` : ""}</div></div>`;
  }).join("") || `<div class="stat-line">No hay empleados.</div>`;
  const ir = (fn) => () => { $("portalPanel").classList.add("hidden"); desdePortal = true; fn(); actualizarVolver(); };
  el.querySelectorAll("[data-pf]").forEach((b) => (b.onclick = ir(() => { fichVista = "mes"; fichDetalle = b.dataset.pf; abrirFichajes(); })));
  el.querySelectorAll("[data-pv]").forEach((b) => (b.onclick = ir(() => abrirRRHH("equipo"))));
  el.querySelectorAll("[data-pd]").forEach((b) => (b.onclick = ir(() => { caeAbierto = b.dataset.pd; abrirCAE("docs"); })));
}
$("portalClose").onclick = () => $("portalPanel").classList.add("hidden");
document.querySelectorAll(".portal-volver").forEach((b) => (b.onclick = () => { if (fichRol.dueno || !desdePortal) b.closest(".stats-panel").classList.add("hidden"); else abrirPortal(); }));
function pintarBadgePortal() {
  // Solo cuenta lo que está en su portal (lo de oficina lleva su propio contador en la barra)
  const n = SECCIONES_PORTAL.filter((s) => s.ver()).reduce((a, s) => { const v = portalAvisos[s.id]; return a + (typeof v === "number" ? v : v ? 1 : 0); }, 0);
  if (typeof badgesBarra === "function") badgesBarra();
  $("portalBadge").textContent = n > 9 ? "9+" : String(n);
  $("portalBadge").classList.toggle("hidden", !n);
}

// ---------------- Vacaciones, permisos y ausencias ----------------
let rrhhVista = "mio", rrhhTipos = [];
function abrirRRHH(vista) {
  if (vista) rrhhVista = vista;
  $("rrhhPanel").classList.remove("hidden"); $("rrhhMsg").textContent = "";
  pintarTabsRRHH(); cargarRRHH();
}
$("rrhhClose").onclick = () => $("rrhhPanel").classList.add("hidden");
function pintarTabsRRHH() {
  const tabs = fichRol.dueno ? [] : [["mio", "Lo mío"]];
  if (fichRol.oficina) tabs.push(["pendientes", "Pendientes"], ["equipo", "Vacaciones de todos"], ["ajustes", "Ajustes"]);
  $("rrhhTabs").classList.toggle("hidden", tabs.length < 2);
  if (!tabs.some((t) => t[0] === rrhhVista)) rrhhVista = tabs[0][0];
  $("rrhhTabs").innerHTML = tabs.map(([k, t]) => `<button class="btn stats-tab ${k === rrhhVista ? "active" : ""}" data-k="${k}">${t}</button>`).join("");
  $("rrhhTabs").querySelectorAll("button").forEach((b) => (b.onclick = () => { rrhhVista = b.dataset.k; pintarTabsRRHH(); cargarRRHH(); }));
}
async function cargarRRHH() {
  $("rrhhBody").innerHTML = "Cargando…";
  try {
    if (rrhhVista === "mio") pintarRRHHMio(await api("/api/rrhh/mio", {}));
    else if (rrhhVista === "pendientes") pintarPendientes(await api("/api/rrhh/pendientes", {}));
    else if (rrhhVista === "equipo") pintarEquipo(await api("/api/rrhh/equipo", { mes: $("rrhhMes")?.value || mesActual() }));
    else pintarAjustes(await api("/api/rrhh/ajustes", { anio: $("rrhhAnio")?.value }));
  } catch (e) { $("rrhhBody").innerHTML = `<div class="stat-line">⚠️ ${escF(e.message)}</div>`; }
}
const ESTADO_RRHH = { pendiente: "⏳ pendiente", aprobada: "✅ aceptada", denegada: "❌ denegada", cancelada: "cancelada", comunicada: "📨 comunicada" };
const unidadTxt = (t, n) => `${hNum(n)} ${t.unidad === "horas" ? "h" : n === 1 ? "día" : "días"}`;
function solTexto(s) { return s.horas ? `${s.tipo_nombre}: ${hNum(s.horas)} h el ${s.fecha.split("-").reverse().join("/")}` : `${s.tipo_nombre}: ${s.desde.split("-").reverse().join("/")}${s.hasta !== s.desde ? " – " + s.hasta.split("-").reverse().join("/") : ""} · ${s.dias} día${s.dias === 1 ? "" : "s"}`; }
function justifHtml(s) {
  return (s.justificantes || []).map((j) => j.drive ? `<a class="fich-chip" href="${escF(j.drive)}" target="_blank" rel="noopener">📎 ${escF(j.nombre)}</a>` : j.doc && fichRol.oficina ? `<button class="fich-chip rr-doc" data-doc="${escF(j.doc)}">📎 ${escF(j.nombre)}</button>` : `<span class="fich-chip">📎 ${escF(j.nombre)}</span>`).join("");
}
// Foto o PDF -> base64 (las fotos grandes se reducen para que pesen menos)
async function leerArchivoRRHH(file) {
  if (!file) return null;
  if (file.type === "application/pdf") {
    if (file.size > 6.5e6) throw new Error("El PDF es demasiado grande (máximo unos 6 MB).");
    const buf = new Uint8Array(await file.arrayBuffer()); let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { nombre: file.name || "justificante.pdf", tipo: "application/pdf", b64: btoa(bin) };
  }
  if (!/^image\//.test(file.type)) throw new Error("Solo foto o PDF.");
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) throw new Error("No he podido leer la foto.");
  const k = Math.min(1, 2000 / Math.max(img.width, img.height));
  const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return { nombre: (file.name || "foto").replace(/\.[^.]+$/, "") + ".jpg", tipo: "image/jpeg", b64: c.toDataURL("image/jpeg", 0.85).split(",")[1] };
}
function pintarRRHHMio(d) {
  rrhhTipos = d.tipos;
  const sal = (s) => s ? `<h4>Mis días ${escF(s.anio)}</h4><div class="rr-saldos">${s.tipos.filter((t) => t.cupo != null || t.aprobados || t.pendientes).map((t) => `<div class="stat"><div class="stat-n">${t.cupo != null ? hNum(t.disponibles) : hNum(t.aprobados)}</div><div class="stat-t">${escF(t.nombre)}<br>${t.cupo != null ? `de ${hNum(t.cupo)}${t.arrastre ? ` (incl. ${hNum(t.arrastre)} del año pasado)` : ""} · ${hNum(t.disfrutados)} disfrutados` : `${t.unidad === "horas" ? "horas" : "días"} usados`}${t.pendientes ? ` · ${hNum(t.pendientes)} pendientes` : ""}</div></div>`).join("")}</div>` : "";
  const hoy = fechaHoy();
  $("rrhhBody").innerHTML = `${sal(d.saldo)}${sal(d.saldo_siguiente)}
    <button class="btn primary fich-grande" id="rrPedirBtn">＋ PEDIR DÍAS, HORAS O COMUNICAR UNA BAJA</button>
    <div id="rrForm" class="fich-form hidden">
      <select id="rrTipo">${d.tipos.map((t) => `<option value="${escF(t.id)}">${escF(t.nombre)}</option>`).join("")}</select>
      <div class="av-acc rr-dias"><label>Desde <input type="date" id="rrDesde" value="${hoy}"></label><label>Hasta <input type="date" id="rrHasta" value="${hoy}"></label></div>
      <div class="av-acc rr-horas hidden"><label>Día <input type="date" id="rrFecha" value="${hoy}"></label><label>Horas <input type="number" id="rrNh" min="0.25" max="12" step="0.25" value="2"></label></div>
      <input id="rrNota" placeholder="Nota para Sandra (opcional)" maxlength="500">
      <label class="rr-adj">📎 Justificante (foto o PDF, opcional) <input type="file" id="rrFile" accept="image/*,application/pdf"></label>
      <div class="av-acc"><button class="btn primary" id="rrEnviar">Enviar a Sandra</button><button class="btn" id="rrNo">Cancelar</button></div>
      <div class="fich-nota">También se lo puedes decir a DAN: «quiero el 23 y 24 de diciembre libres».</div>
    </div>
    <h4>Mis peticiones</h4>
    ${d.solicitudes.map((s) => `<div class="fich-dia"><div class="fich-dia-h"><b>${escF(solTexto(s))}</b><span>${ESTADO_RRHH[s.estado] || escF(s.estado)}</span></div>
      ${s.nota ? `<div class="fich-mot">${escF(s.nota)}</div>` : ""}${s.comentario ? `<div class="fich-mot">💬 ${escF(s.resuelta_por)}: ${escF(s.comentario)}</div>` : ""}
      <div class="fich-fila-c">${justifHtml(s)}<label class="btn fich-mini rr-adj">📎 Añadir justificante<input type="file" accept="image/*,application/pdf" data-adj="${escF(s.id)}" data-anio="${escF(s.anio)}"></label>
      ${s.estado === "pendiente" ? `<button class="btn fich-mini" data-can="${escF(s.id)}" data-anio="${escF(s.anio)}">Cancelar</button>` : ""}</div></div>`).join("") || `<div class="stat-line">Todavía no has pedido nada.</div>`}`;
  const tipo = () => d.tipos.find((t) => t.id === $("rrTipo").value);
  const ajusta = () => { const h = tipo()?.unidad === "horas"; document.querySelector(".rr-dias").classList.toggle("hidden", h); document.querySelector(".rr-horas").classList.toggle("hidden", !h); };
  $("rrTipo").onchange = ajusta; ajusta();
  $("rrDesde").onchange = () => { if ($("rrHasta").value < $("rrDesde").value) $("rrHasta").value = $("rrDesde").value; };
  $("rrPedirBtn").onclick = () => { $("rrForm").classList.remove("hidden"); $("rrPedirBtn").classList.add("hidden"); };
  $("rrNo").onclick = () => { $("rrForm").classList.add("hidden"); $("rrPedirBtn").classList.remove("hidden"); };
  $("rrEnviar").onclick = async () => {
    const b = $("rrEnviar"); b.disabled = true; b.textContent = "Enviando…";
    try {
      const justificante = await leerArchivoRRHH($("rrFile").files[0]);
      const r = await api("/api/rrhh/pedir", { tipo: $("rrTipo").value, desde: $("rrDesde").value, hasta: $("rrHasta").value, fecha: $("rrFecha").value, horas: $("rrNh").value, nota: $("rrNota").value, justificante });
      $("rrhhMsg").textContent = "✅ " + r.texto; cargarRRHH();
    } catch (e) { $("rrhhMsg").textContent = "⚠️ " + e.message; b.disabled = false; b.textContent = "Enviar a Sandra"; }
  };
  $("rrhhBody").querySelectorAll("[data-adj]").forEach((inp) => (inp.onchange = async () => {
    try { const j = await leerArchivoRRHH(inp.files[0]); $("rrhhMsg").textContent = "Enviando justificante…"; const r = await api("/api/rrhh/justificante", { id: inp.dataset.adj, anio: inp.dataset.anio, ...j }); $("rrhhMsg").textContent = "✅ " + r.texto; cargarRRHH(); }
    catch (e) { $("rrhhMsg").textContent = "⚠️ " + e.message; }
  }));
  $("rrhhBody").querySelectorAll("[data-can]").forEach((b) => (b.onclick = async () => {
    try { const r = await api("/api/rrhh/cancelar", { id: b.dataset.can, anio: b.dataset.anio }); $("rrhhMsg").textContent = "✅ " + r.texto; cargarRRHH(); } catch (e) { $("rrhhMsg").textContent = "⚠️ " + e.message; }
  }));
}
async function abrirDocRRHH(b) {
  try {
    const r = await fetch(`/api/rrhh/doc?doc=${encodeURIComponent(b.dataset.doc)}`, { headers: { Authorization: "Bearer " + store.token } });
    if (!r.ok) throw new Error("No encontrado");
    const a = document.createElement("a"); a.href = URL.createObjectURL(await r.blob()); a.target = "_blank"; a.className = "fich-chip"; a.textContent = b.textContent; b.replaceWith(a); a.click();
  } catch (e) { $("rrhhMsg").textContent = "⚠️ " + e.message; }
}
function pintarPendientes(lista) {
  portalAvisos.rrhh = lista.length; pintarBadgePortal();
  $("rrhhBody").innerHTML = lista.map((s) => `<div class="fich-fila"><div class="fich-fila-h"><b>${escF(s.user)}</b><span>${escF(new Date(s.creada).toLocaleDateString("es-ES"))}</span></div>
      <div class="rr-que">${escF(solTexto(s))}</div>
      ${s.nota ? `<div class="fich-mot">${escF(s.nota)}</div>` : ""}
      ${s.saldo && s.saldo.cupo != null ? `<div class="fich-mot">Le quedan ${hNum(s.saldo.disponibles)} de ${hNum(s.saldo.cupo)} (${escF(s.saldo.nombre.toLowerCase())})</div>` : ""}
      ${s.solapes.length ? `<div class="fich-alerta">Coincide con: ${s.solapes.map(escF).join(", ")}</div>` : ""}
      <div class="fich-fila-c">${justifHtml(s)}</div>
      <input class="rr-com" placeholder="Comentario (opcional)" maxlength="500">
      <div class="av-acc"><button class="btn primary" data-ok="${escF(s.id)}" data-anio="${escF(s.anio)}">✅ Aceptar</button><button class="btn" data-ko="${escF(s.id)}" data-anio="${escF(s.anio)}">❌ Denegar</button></div></div>`).join("") || `<div class="stat-line">No hay peticiones pendientes. 👍</div>`;
  $("rrhhBody").querySelectorAll(".rr-doc").forEach((b) => (b.onclick = () => abrirDocRRHH(b)));
  $("rrhhBody").querySelectorAll("[data-ok],[data-ko]").forEach((b) => (b.onclick = async () => {
    const aprobar = !!b.dataset.ok;
    try { const r = await api("/api/rrhh/resolver", { id: b.dataset.ok || b.dataset.ko, anio: b.dataset.anio, aprobar, comentario: b.closest(".fich-fila").querySelector(".rr-com").value }); $("rrhhMsg").textContent = "✅ " + r.texto; cargarRRHH(); }
    catch (e) { $("rrhhMsg").textContent = "⚠️ " + e.message; }
  }));
}
function pintarEquipo(d) {
  $("rrhhBody").innerHTML = `<div class="av-acc"><input type="month" id="rrhhMes" value="${escF(d.mes)}"></div>
    <h4>Vacaciones ${escF(d.mes.slice(0, 4))}: días de cada uno</h4>
    <div class="fich-tabla"><div class="fich-tr rr-tr fich-th"><span>Persona</span><span>Le tocan</span><span>Aceptadas</span><span>Pendientes</span><span>Quedan</span></div>
    ${d.saldos.map((s) => `<div class="fich-tr rr-tr"><span><b>${escF(s.user)}</b></span><span>${hNum(s.cupo)}</span><span>${hNum(s.aprobados)}</span><span>${hNum(s.pendientes)}</span><span>${hNum(s.disponibles)}</span></div>`).join("")}</div>
    <h4>Quién falta en ${escF(nomMes(d.mes))}</h4>
    ${d.dias.map((x) => `<div class="fich-dia ${x.solape ? "rr-solape" : ""}"><div class="fich-dia-h"><b>${escF(new Date(x.fecha + "T12:00:00").toLocaleDateString("es-ES", { weekday: "short", day: "numeric", month: "short" }))}</b>${x.solape ? "<span>⚠️ coinciden</span>" : ""}</div>
      ${x.quien.map((q) => `<span class="fich-chip">${escF(q.user)} · ${escF(q.tipo)}${q.horas ? ` ${hNum(q.horas)} h` : ""}${q.estado === "pendiente" ? " (pendiente)" : ""}</span>`).join("")}</div>`).join("") || `<div class="stat-line">Nadie falta este mes.</div>`}`;
  $("rrhhMes").onchange = () => cargarRRHH();
}
function pintarAjustes(d) {
  const num = (x) => { const v = parseFloat(String(x).replace(",", ".")); return Number.isFinite(v) ? v : 0; };
  $("rrhhBody").innerHTML = `<div class="av-acc"><label>Año <input type="number" id="rrhhAnio" value="${escF(d.anio)}" min="2024" max="2035"></label></div>
    <h4>Días de vacaciones de cada persona</h4>
    <div class="fich-nota">Ajusta a mano lo que haga falta: días del año, lo que viene del año pasado (en positivo) o lo que pidieron <b>a cuenta</b> (en negativo, p. ej. −3), y los <b>disfrutados</b> del año (suma los aceptados en DAN; corrígelo si hay días cogidos por otra vía). Cada cambio queda registrado con el motivo.</div>
    ${d.personas.map((p) => `<div class="rr-aj" data-per="${escF(p.user)}"><div class="rr-aj-h"><b>${escF(p.user)}</b><span class="rr-quedan">Quedan <b>${hNum(p.quedan ?? 0)}</b></span></div>
      <label>Días del año<input type="number" step="0.5" min="0" class="aj-vac" value="${escF(p.vacaciones)}"></label>
      <label>Del año pasado (+) o a cuenta (−)<input type="number" step="0.5" min="-60" class="aj-arr" value="${escF(p.arrastre)}"></label>
      <label>Disfrutados<input type="number" step="0.5" min="0" class="aj-dis" value="${escF(p.disfrutados)}"></label>
      <div class="fich-nota">Aceptados en DAN: ${hNum(p.aprobados_dan)}${p.ajuste ? ` · ajuste manual: ${p.ajuste > 0 ? "+" : ""}${hNum(p.ajuste)}` : ""}${p.pendientes ? ` · pedidos sin contestar: ${hNum(p.pendientes)}` : ""}</div></div>`).join("")}
    <label class="rr-motivo">Motivo del cambio<input type="text" id="rrMotivo" maxlength="200" placeholder="Ej.: días cogidos antes de usar DAN"></label>
    <h4>Tipos de permiso</h4>
    <div id="rrTiposEd">${d.tipos.map((t) => filaTipo(t)).join("")}</div>
    <button class="btn fich-mini" id="rrTipoMas">＋ Añadir tipo</button>
    <div class="fich-nota">Cupo vacío = sin límite (se registra y ya está). Las vacaciones usan los días de cada persona.</div>
    <button class="btn primary fich-grande" id="rrGuardar">Guardar ajustes</button><div id="rrGuardarMsg" class="rr-guardar-msg"></div>
    ${(d.historial || []).length ? `<h4>Cambios hechos (${escF(d.anio)})</h4>${d.historial.map((h) => `<div class="stat-line small">${escF(new Date(h.cuando).toLocaleDateString("es-ES"))} · <b>${escF(h.persona)}</b> · ${escF({ vacaciones: "días del año", arrastre: "año pasado / a cuenta", previos: "disfrutados", disfrutados: "disfrutados" }[h.campo] || h.campo)}: ${hNum(h.antes)} → ${hNum(h.despues)} · ${escF(h.por)}${h.motivo ? " · «" + escF(h.motivo) + "»" : ""}</div>`).join("")}` : ""}`;
  // Recalcula «Quedan» al escribir
  document.querySelectorAll(".rr-aj").forEach((c) => c.addEventListener("input", () => {
    const q = num(c.querySelector(".aj-vac").value) + num(c.querySelector(".aj-arr").value) - num(c.querySelector(".aj-dis").value);
    c.querySelector(".rr-quedan b").textContent = hNum(Math.round(q * 2) / 2);
  }));
  $("rrhhAnio").onchange = () => cargarRRHH();
  $("rrTipoMas").onclick = () => $("rrTiposEd").insertAdjacentHTML("beforeend", filaTipo({ id: "", nombre: "", unidad: "dias", cupo: null, clase: "permiso" }));
  $("rrTiposEd").onclick = (e) => { if (e.target.classList.contains("rr-quitar")) e.target.closest(".rr-tipo").remove(); };
  // Valores con los que se abrió, para saber si se han cambiado días (entonces el motivo es obligatorio)
  document.querySelectorAll(".rr-aj input").forEach((i) => (i.dataset.orig = i.value));
  const avisar = (t) => { $("rrhhMsg").textContent = t; $("rrGuardarMsg").textContent = t; };
  $("rrGuardar").onclick = async () => {
    const personas = {};
    document.querySelectorAll(".rr-aj").forEach((c) => (personas[c.dataset.per] = { vacaciones: c.querySelector(".aj-vac").value, arrastre: c.querySelector(".aj-arr").value, disfrutados: c.querySelector(".aj-dis").value }));
    const tipos = [...document.querySelectorAll(".rr-tipo")].map((f) => ({ id: f.dataset.id, nombre: f.querySelector(".rt-nom").value.trim(), unidad: f.querySelector(".rt-uni").value, cupo: f.dataset.id === "vacaciones" ? "persona" : f.querySelector(".rt-cupo").value, clase: f.dataset.clase, justificante: f.dataset.just === "1" }));
    const cambiado = [...document.querySelectorAll(".rr-aj input")].some((i) => num(i.value) !== num(i.dataset.orig));
    let motivo = $("rrMotivo").value.trim();
    if (cambiado && !motivo) {
      motivo = (prompt("¿Motivo del cambio de días? (queda registrado)", "") || "").trim();
      if (!motivo) { avisar("⚠️ Falta el motivo del cambio: escríbelo y vuelve a pulsar Guardar."); $("rrMotivo").classList.add("campo-error"); $("rrMotivo").focus(); return; }
      $("rrMotivo").value = motivo;
    }
    $("rrGuardar").disabled = true; avisar("Guardando…");
    try {
      // Se pinta con lo que devuelve el servidor al guardar (no se vuelve a leer: evita ver datos de hace un minuto)
      const r = await api("/api/rrhh/ajustes", { guardar: true, anio: $("rrhhAnio").value, personas, tipos, motivo });
      pintarAjustes(r);
      avisar(cambiado ? "✅ Guardado. Ya se ve en «Vacaciones de todos» y en el saldo de cada uno." : "✅ Ajustes guardados.");
    } catch (e) { avisar("⚠️ No se ha guardado: " + e.message); $("rrGuardar").disabled = false; }
  };
}
function filaTipo(t) {
  const vac = t.id === "vacaciones";
  return `<div class="rr-tipo av-acc" data-id="${escF(t.id)}" data-clase="${escF(t.clase || "permiso")}" data-just="${t.justificante ? 1 : 0}"><input class="rt-nom" value="${escF(t.nombre)}" placeholder="Nombre"><select class="rt-uni"><option value="dias" ${t.unidad !== "horas" ? "selected" : ""}>días</option><option value="horas" ${t.unidad === "horas" ? "selected" : ""}>horas</option></select>
    ${vac ? `<span class="fich-nota">por persona</span>` : `<input class="rt-cupo" type="number" min="0" step="0.5" placeholder="sin límite" value="${t.cupo == null ? "" : escF(t.cupo)}"><button class="btn fich-mini rr-quitar">✕</button>`}</div>`;
}
async function refrescarPortal() {
  try {
    if (fichRol.oficina) portalAvisos.rrhh = (await api("/api/rrhh/pendientes", {})).length;
    if (fichRol.oficina) portalAvisos.cae = (await api("/api/cae/datos", {})).atencion.filter((a) => a.color === "rojo").length;
    if (fichRol.ficha) { const d = await api("/api/fichaje/mio", {}); portalAvisos.fichajes = d.hoy && !d.hoy.ausencia && !d.hoy.entrada && new Date().getDay() % 6 ? "!" : 0; }
  } catch {}
  pintarBadgePortal();
}

// ---------------- ⚖️ Consultas legales de RR. HH. ----------------
let legalSigue = null;
const EJEMPLOS_LEGAL = ["¿Puedo exigir un uniforme o un código de vestimenta a los técnicos?", "¿Cuántos días de permiso hay por fallecimiento de un familiar?", "¿Se pueden fraccionar las vacaciones en más de dos periodos?", "¿Qué pasa si un trabajador no ficha?", "¿Puedo revisar el móvil de empresa de un trabajador?"];
function abrirLegal() {
  ["portalPanel"].forEach((id) => $(id).classList.add("hidden"));
  $("legalPanel").classList.remove("hidden"); $("legalMsg").textContent = "";
  cargarLegal();
}
$("legalClose").onclick = () => $("legalPanel").classList.add("hidden");
function respuestaLegal(h, abierta) {
  return `<details class="legal-item" ${abierta ? "open" : ""}><summary><b>${escF(h.pregunta.slice(0, 140))}</b><span>${escF(new Date(h.cuando).toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" }))}</span></summary>
    <div class="legal-resp">${renderMarkdown(h.respuesta || "")}</div>
    ${h.fuentes?.length ? `<div class="legal-fuentes">${h.fuentes.map((f) => `<a class="fich-chip" href="${escF(f.url)}" target="_blank" rel="noopener">🔗 ${escF(f.titulo.slice(0, 60))}</a>`).join("")}</div>` : ""}
    <button class="btn fich-mini legal-seguir" data-id="${escF(h.id)}">↪ Repreguntar sobre esto</button></details>`;
}
async function cargarLegal() {
  const body = $("legalBody");
  body.innerHTML = "Cargando…";
  try {
    const d = await api("/api/legal/historial", {});
    body.innerHTML = `<div class="legal-conv"><span>📘 Convenio: <b id="legalConvTxt">${escF(d.config.convenio)}</b></span> <button class="btn fich-mini" id="legalConvBtn">Cambiar</button></div>
      <div class="legal-caja">
        <div id="legalSigueTxt" class="fich-nota hidden"></div>
        <textarea id="legalQ" rows="3" placeholder="Escribe tu consulta… por ejemplo: ¿puedo exigir que vengan con el polo de la empresa?"></textarea>
        <div class="av-acc"><button class="btn primary" id="legalBtn">⚖️ Consultar</button><button class="btn" id="legalMic">🎙️ Dictar</button></div>
        <div class="legal-ejemplos">${EJEMPLOS_LEGAL.map((e) => `<button class="fich-chip legal-ej">${escF(e)}</button>`).join("")}</div>
        <div class="fich-nota">Busca siempre en fuentes oficiales (BOE, BOCM, Ministerio de Trabajo, Seguridad Social, tribunales) y cita la norma con su enlace. Es orientativo: en casos delicados, gestoría o abogado.</div>
      </div>
      <div id="legalNueva"></div>
      ${d.novedades ? `<h4>Novedades de la semana</h4>${respuestaLegal({ id: "", pregunta: "⚖️ Revisión semanal de novedades laborales", cuando: d.novedades.cuando, respuesta: d.novedades.texto, fuentes: d.novedades.fuentes }, false)}` : ""}
      <h4>Mis consultas</h4>${d.hist.map((h) => respuestaLegal(h, false)).join("") || `<div class="stat-line">Aún no has hecho ninguna consulta.</div>`}`;
    body.querySelectorAll(".legal-ej").forEach((b) => (b.onclick = () => { $("legalQ").value = b.textContent; $("legalQ").focus(); }));
    $("legalBtn").onclick = preguntarLegal;
    $("legalMic").onclick = () => { $("legalPanel").classList.add("hidden"); addMessage("assistant", "🎙️ Dime tu consulta legal y te la contesto aquí. (Para guardarla en el historial, escríbela en ⚖️.)"); startListening(true); };
    $("legalConvBtn").onclick = async () => {
      const v = prompt("Convenio colectivo que aplica (nombre y, si lo sabes, código o BOCM):", d.config.convenio);
      if (!v) return;
      try { const c = await api("/api/legal/config", { convenio: v }); $("legalConvTxt").textContent = c.convenio; } catch (e) { $("legalMsg").textContent = "⚠️ " + e.message; }
    };
    body.querySelectorAll(".legal-seguir").forEach((b) => (b.onclick = () => {
      if (!b.dataset.id) return;
      legalSigue = b.dataset.id; $("legalSigueTxt").textContent = "↪ Repregunta sobre: " + b.closest("details").querySelector("summary b").textContent; $("legalSigueTxt").classList.remove("hidden");
      $("legalQ").focus(); body.scrollTo?.(0, 0); $("legalPanel").scrollTo(0, 0);
    }));
  } catch (e) { body.innerHTML = `<div class="stat-line">⚠️ ${escF(e.message)}</div>`; }
}
async function preguntarLegal() {
  const q = $("legalQ").value.trim();
  if (q.length < 5) return;
  const b = $("legalBtn"); b.disabled = true; b.textContent = "Buscando en el BOE y las fuentes oficiales…";
  setMode("thinking");
  try {
    const r = await api("/api/legal/preguntar", { pregunta: q, seguir: legalSigue });
    legalSigue = null; $("legalQ").value = "";
    await cargarLegal();
    $("legalNueva").innerHTML = respuestaLegal(r, true);
    $("legalNueva").querySelector(".legal-seguir").onclick = () => { legalSigue = r.id; $("legalSigueTxt").textContent = "↪ Repregunta sobre: " + r.pregunta.slice(0, 140); $("legalSigueTxt").classList.remove("hidden"); $("legalQ").focus(); $("legalPanel").scrollTo(0, 0); };
  } catch (e) { $("legalMsg").textContent = "⚠️ " + e.message; b.disabled = false; b.textContent = "⚖️ Consultar"; }
  setMode("idle");
}

// ---------------- 📁 Plataformas documentales (CAE) ----------------
// DAN no entra en las plataformas: guarda los documentos maestros con su caducidad y lleva el control de qué está subido en cada una.
let caeVista = "resumen", caeDatos = null, caeAbierto = null;
const CAE_COL = { verde: "🟢", amarillo: "🟡", rojo: "🔴", gris: "⚪" };
const CAE_EST = { subido: "Subido", pendiente: "Pendiente", rechazado: "Rechazado", no_aplica: "No aplica" };
function abrirCAE(vista) {
  ["portalPanel"].forEach((id) => $(id).classList.add("hidden"));
  if (vista) caeVista = vista;
  $("caePanel").classList.remove("hidden"); $("caeMsg").textContent = "";
  pintarTabsCAE(); cargarCAE();
}
$("caeClose").onclick = () => $("caePanel").classList.add("hidden");
function pintarTabsCAE() {
  $("caeTabs").innerHTML = [["resumen", "Resumen"], ["docs", "Documentos"], ["plat", "Plataformas"]].map(([k, t]) => `<button class="btn stats-tab ${k === caeVista ? "active" : ""}" data-k="${k}">${t}</button>`).join("");
  $("caeTabs").querySelectorAll("button").forEach((b) => (b.onclick = () => { caeVista = b.dataset.k; caeAbierto = null; pintarTabsCAE(); cargarCAE(); }));
}
async function cargarCAE(mantener) {
  if (!mantener) $("caeBody").innerHTML = "Cargando…";
  try {
    caeDatos = await api("/api/cae/datos", {});
    portalAvisos.cae = caeDatos.atencion.filter((a) => a.color === "rojo").length; pintarBadgePortal();
    ({ resumen: pintarResumenCAE, docs: pintarDocsCAE, plat: pintarPlatCAE })[caeVista]();
  } catch (e) { $("caeBody").innerHTML = `<div class="stat-line">⚠️ ${escF(e.message)}</div>`; }
}
const caeLinks = (pl) => pl.map((p) => p.url ? `<a class="fich-chip" href="${escF(p.url)}" target="_blank" rel="noopener">↗ ${escF(p.nombre)}</a>` : `<span class="fich-chip">${escF(p.nombre)}</span>`).join("");
function pintarResumenCAE() {
  const d = caeDatos, s = d.semaforo;
  $("caeBody").innerHTML = `<div class="rr-saldos cae-sem"><div class="stat"><div class="stat-n">🟢 ${s.verde}</div><div class="stat-t">en regla</div></div><div class="stat"><div class="stat-n">🟡 ${s.amarillo}</div><div class="stat-t">caducan en 30 días</div></div><div class="stat"><div class="stat-n">🔴 ${s.rojo}</div><div class="stat-t">faltan o caducados</div></div></div>
    <h4>¿Puede entrar?</h4>
    <div class="fich-form cae-puede"><select id="caePPer">${d.trabajadores.map((w) => `<option>${escF(w)}</option>`).join("")}</select>
      <select id="caePPla">${d.plataformas.map((p) => `<option value="${escF(p.id)}">${escF(p.nombre)}${p.clientes ? ` (${escF(p.clientes.slice(0, 40))})` : ""}</option>`).join("")}</select>
      <input type="date" id="caePFec" value="${escF(d.hoy)}"><button class="btn primary" id="caePBtn">Comprobar</button><div id="caePRes"></div></div>
    <h4>Requiere atención (${d.atencion.length})</h4>
    ${d.atencion.slice(0, 60).map((a) => `<div class="cae-item cae-${a.color}"><div><b>${CAE_COL[a.color]} ${escF(a.nombre)}</b> · ${escF(a.titular)}<br><span class="small">${escF(a.txt)}</span></div>
      <div class="cae-acc"><button class="btn fich-mini cae-subir" data-amb="${escF(a.ambito)}" data-tit="${escF(a.titular)}" data-tipo="${escF(a.tipo)}">⬆️ Subir</button></div>
      ${a.plataformas?.length ? `<div class="cae-plats">${a.color === "rojo" && /Rechaz/.test(a.txt) ? "" : "Lo piden: "}${caeLinks(a.plataformas)}</div>` : ""}</div>`).join("") || `<div class="stat-line">✅ Todo en regla.</div>`}
    <div class="fich-nota">DAN no entra en las plataformas: aquí tienes los documentos y el control de qué está subido en cada una. Avisa a Sandra 30 y 7 días antes de cada caducidad y cada lunes le manda el resumen por correo.</div>`;
  $("caePBtn").onclick = async () => {
    try { const r = await api("/api/cae/puede", { persona: $("caePPer").value, plataforma: $("caePPla").value, fecha: $("caePFec").value });
      $("caePRes").innerHTML = r.puede ? `<div class="cae-ok">✅ ${escF(r.persona)} puede entrar en ${escF(r.plataforma)} el ${escF(r.fecha)}.</div>` : `<div class="cae-no">⛔ ${escF(r.persona)} NO tiene todo en regla en ${escF(r.plataforma)} el ${escF(r.fecha)}:<ul>${r.faltan.map((f) => `<li>${escF(f)}</li>`).join("")}</ul></div>`;
    } catch (e) { $("caePRes").textContent = "⚠️ " + e.message; }
  };
  enlazarSubirCAE();
}
function pintarDocsCAE() {
  const d = caeDatos;
  $("caeBody").innerHTML = d.maestros.map((m) => {
    const rojos = m.docs.filter((x) => x.requerido && x.sem.color === "rojo").length, amar = m.docs.filter((x) => x.requerido && x.sem.color === "amarillo").length;
    return `<details class="legal-item cae-tit" ${caeAbierto === m.titular ? "open" : ""} data-tit="${escF(m.titular)}"><summary><b>${m.ambito === "empresa" ? "🏢" : "👷"} ${escF(m.titular)}</b><span>${rojos ? `🔴 ${rojos} ` : ""}${amar ? `🟡 ${amar}` : ""}${!rojos && !amar ? "🟢" : ""}</span></summary>
      ${m.docs.map((x) => `<div class="cae-item cae-${x.requerido ? x.sem.color : "gris"}"><div><b>${x.requerido ? CAE_COL[x.sem.color] : "⚪"} ${escF(x.nombre)}</b><br><span class="small">${escF(x.doc ? x.sem.txt : x.requerido ? "Falta" : "No lo pide ninguna plataforma")}${x.doc?.nota ? " · " + escF(x.doc.nota) : ""}</span>${x.plataformas.length ? `<br><span class="small">Lo piden: ${escF(x.plataformas.join(", "))}</span>` : ""}</div>
        <div class="cae-acc">${x.doc?.archivo ? `<button class="btn fich-mini cae-ver" data-id="${escF(x.doc.id)}">📎 Ver</button>` : ""}<button class="btn fich-mini cae-subir" data-amb="${escF(m.ambito)}" data-tit="${escF(m.titular)}" data-tipo="${escF(x.tipo)}">${x.doc ? "🔄 Renovar" : "⬆️ Subir"}</button></div></div>`).join("")}
    </details>`;
  }).join("") + `<div class="av-acc"><button class="btn" id="caeTipoNuevo">＋ Tipo de documento</button><button class="btn" id="caeTrab">👷 Trabajadores</button></div>`;
  $("caeBody").querySelectorAll("details.cae-tit").forEach((el) => el.addEventListener("toggle", () => { if (el.open) caeAbierto = el.dataset.tit; }));
  $("caeBody").querySelectorAll(".cae-ver").forEach((b) => (b.onclick = async () => {
    try { const r = await fetch(`/api/cae/archivo?id=${encodeURIComponent(b.dataset.id)}`, { headers: { Authorization: "Bearer " + store.token } }); if (!r.ok) throw new Error("No encontrado"); window.open(URL.createObjectURL(await r.blob()), "_blank"); }
    catch (e) { $("caeMsg").textContent = "⚠️ " + e.message; }
  }));
  $("caeTipoNuevo").onclick = async () => {
    const n = prompt("Nombre del nuevo tipo de documento (p. ej. «Curso de trabajos en altura»):"); if (!n) return;
    const emp = confirm("¿Es un documento de la EMPRESA? (Aceptar = empresa, Cancelar = de cada trabajador)");
    const meses = prompt("Si no trae fecha de caducidad, ¿cuántos meses vale? (déjalo vacío si no caduca)", "");
    try { await api("/api/cae/ajustes", { tipo_nuevo: n, ambito: emp ? "empresa" : "trabajador", meses }); cargarCAE(true); } catch (e) { $("caeMsg").textContent = "⚠️ " + e.message; }
  };
  $("caeTrab").onclick = async () => {
    const v = prompt("Trabajadores que van a clientes con plataforma (separados por comas):", d.trabajadores.join(", ")); if (!v) return;
    try { await api("/api/cae/ajustes", { trabajadores: v.split(",") }); cargarCAE(true); } catch (e) { $("caeMsg").textContent = "⚠️ " + e.message; }
  };
  enlazarSubirCAE();
}
function enlazarSubirCAE() { $("caeBody").querySelectorAll(".cae-subir").forEach((b) => (b.onclick = () => formSubirCAE(b.dataset.amb, b.dataset.tit, b.dataset.tipo, b.closest(".cae-item")))); }
function formSubirCAE(ambito, titular, tipo, donde) {
  document.querySelectorAll(".cae-form").forEach((f) => f.remove());
  const t = caeDatos.tipos[ambito].find((x) => x.id === tipo);
  const f = document.createElement("div"); f.className = "fich-form cae-form";
  f.innerHTML = `<b>${escF(t?.nombre || tipo)} · ${escF(titular)}</b>
    <label class="btn">📷 Foto o PDF<input type="file" accept="image/*,application/pdf" id="caeFile" hidden></label><span id="caeFileTxt" class="small"></span>
    <label>Fecha de emisión <input type="date" id="caeEmi"></label>
    <label>Caduca <input type="date" id="caeCad"></label>
    <input id="caeNota" placeholder="Nota (opcional)">
    <div class="small">${t?.meses ? `Si no trae caducidad, se calcula a ${t.meses} meses de la emisión.` : "Deja «Caduca» vacío si no caduca."}</div>
    <div class="av-acc"><button class="btn primary" id="caeGuardar">Guardar</button><button class="btn" id="caeCancel">Cancelar</button></div>`;
  donde.after(f); f.scrollIntoView({ block: "nearest" });
  let archivo = null;
  f.querySelector("#caeCancel").onclick = () => f.remove();
  f.querySelector("#caeFile").onchange = async (e) => {
    try {
      archivo = await leerArchivoRRHH(e.target.files[0]); $("caeFileTxt").textContent = "📎 " + archivo.nombre + " · leyendo la fecha…";
      const r = await api("/api/cae/leer", { archivo, ambito });
      if (r.emitido) $("caeEmi").value = r.emitido;
      if (r.caduca) $("caeCad").value = r.caduca;
      $("caeFileTxt").textContent = "📎 " + archivo.nombre + (r.caduca ? ` · caduca el ${r.caduca}${r.calculada ? " (calculado)" : ""}. Revísalo.` : " · no he visto fecha de caducidad; ponla tú si tiene.") + (r.tipo && r.tipo !== tipo ? " ⚠️ Parece otro tipo de documento." : "");
    } catch (err) { $("caeFileTxt").textContent = archivo ? "📎 " + archivo.nombre + " · no he podido leer la fecha." : "⚠️ " + err.message; }
  };
  f.querySelector("#caeGuardar").onclick = async () => {
    try {
      const r = await api("/api/cae/doc", { ambito, titular, tipo, emitido: $("caeEmi").value || null, caduca: $("caeCad").value || null, nota: $("caeNota").value, archivo });
      caeAbierto = titular; await cargarCAE(true);
      $("caeMsg").innerHTML = `✅ Guardado (${escF(r.sem.txt)}).${r.resubir.length ? ` Súbelo ahora en: ${caeLinks(r.resubir)} y márcalo como subido en Plataformas.` : ""}`;
    } catch (e) { $("caeMsg").textContent = "⚠️ " + e.message; }
  };
}
function pintarPlatCAE() {
  const d = caeDatos;
  $("caeBody").innerHTML = d.plataformas.map((p) => `<details class="legal-item" ${caeAbierto === p.id ? "open" : ""} data-id="${escF(p.id)}"><summary><b>${escF(p.nombre)}</b><span>${p.cuenta.rojo ? `🔴 ${p.cuenta.rojo} ` : ""}${p.cuenta.amarillo ? `🟡 ${p.cuenta.amarillo} ` : ""}🟢 ${p.cuenta.verde}</span></summary>
      <div class="cae-pinfo">${p.url ? `<a class="btn primary fich-mini" href="${escF(p.url)}" target="_blank" rel="noopener">↗ Abrir ${escF(p.nombre)}</a>` : `<span class="small">Sin dirección web</span>`}
        ${p.usuario ? `<span class="small">Usuario: <b>${escF(p.usuario)}</b></span>` : ""}${p.clientes ? `<span class="small">Clientes: ${escF(p.clientes)}</span>` : ""}
        <button class="btn fich-mini cae-editp" data-id="${escF(p.id)}">✏️ Editar</button></div>
      ${p.items.map((i) => `<div class="cae-item cae-${i.color}"><div><b>${CAE_COL[i.color] || "⚪"} ${escF(i.nombre)}</b> · ${escF(i.titular)}<br><span class="small">${escF(i.txt)}</span></div>
        <select class="cae-est" data-p="${escF(p.id)}" data-amb="${escF(i.ambito)}" data-tit="${escF(i.titular)}" data-tipo="${escF(i.tipo)}">${d.estados.map((e) => `<option value="${e}" ${e === i.estado ? "selected" : ""}>${CAE_EST[e]}</option>`).join("")}${["falta", "caducado"].includes(i.estado) ? `<option selected disabled>${i.estado === "falta" ? "Falta doc." : "Caducado"}</option>` : ""}</select></div>`).join("")}
    </details>`).join("") + `<button class="btn primary fich-grande" id="caeNuevaP">＋ AÑADIR PLATAFORMA</button><div class="fich-nota">No guardes contraseñas en DAN: solo el usuario de referencia.</div>`;
  $("caeBody").querySelectorAll("details[data-id]").forEach((el) => el.addEventListener("toggle", () => { if (el.open) caeAbierto = el.dataset.id; }));
  $("caeBody").querySelectorAll(".cae-est").forEach((s) => (s.onchange = async () => {
    let nota = ""; if (s.value === "rechazado") nota = prompt("¿Por qué lo han rechazado? (opcional)") || "";
    try { await api("/api/cae/estado", { plataforma: s.dataset.p, ambito: s.dataset.amb, titular: s.dataset.tit, tipo: s.dataset.tipo, estado: s.value, nota }); cargarCAE(true); } catch (e) { $("caeMsg").textContent = "⚠️ " + e.message; }
  }));
  $("caeBody").querySelectorAll(".cae-editp").forEach((b) => (b.onclick = () => formPlatCAE(d.plataformas.find((p) => p.id === b.dataset.id), b.closest("details"))));
  $("caeNuevaP").onclick = () => formPlatCAE(null, $("caeNuevaP"));
}
function formPlatCAE(p, donde) {
  document.querySelectorAll(".cae-form").forEach((f) => f.remove());
  const d = caeDatos; const pp = p || { nombre: "", url: "", usuario: "", clientes: "", empresas: ["DOTICS"], docs_empresa: [], docs_trabajador: [], trabajadores: null };
  const chk = (name, vals, sel, lab = (v) => v) => vals.map((v) => `<label class="cae-chk"><input type="checkbox" name="${name}" value="${escF(v.id || v)}" ${sel.includes(v.id || v) ? "checked" : ""}> ${escF(v.nombre || lab(v))}</label>`).join("");
  const f = document.createElement("div"); f.className = "fich-form cae-form";
  f.innerHTML = `<b>${p ? "Editar " + escF(p.nombre) : "Nueva plataforma"}</b>
    <input id="cpNom" placeholder="Nombre" value="${escF(pp.nombre)}"><input id="cpUrl" placeholder="Web de acceso" value="${escF(pp.url)}">
    <input id="cpUsu" placeholder="Usuario de referencia (sin contraseña)" value="${escF(pp.usuario)}"><input id="cpCli" placeholder="Clientes que la usan (Obramat, Leroy Merlin…)" value="${escF(pp.clientes)}">
    <div class="small">Empresas dadas de alta</div><div class="cae-chks">${chk("emp", d.empresas, pp.empresas || [])}</div>
    <div class="small">Documentos de empresa que pide</div><div class="cae-chks">${chk("de", d.tipos.empresa, pp.docs_empresa || [])}</div>
    <div class="small">Documentos de cada trabajador que pide</div><div class="cae-chks">${chk("dt", d.tipos.trabajador, pp.docs_trabajador || [])}</div>
    <div class="small">Trabajadores dados de alta (ninguno marcado = todos)</div><div class="cae-chks">${chk("tr", d.trabajadores, pp.trabajadores || [])}</div>
    <div class="av-acc"><button class="btn primary" id="cpG">Guardar</button>${p ? `<button class="btn" id="cpB">🗑️ Quitar</button>` : ""}<button class="btn" id="cpC">Cancelar</button></div>`;
  donde.after(f); f.scrollIntoView({ block: "nearest" });
  const sel = (n) => [...f.querySelectorAll(`input[name=${n}]:checked`)].map((i) => i.value);
  f.querySelector("#cpC").onclick = () => f.remove();
  f.querySelector("#cpG").onclick = async () => {
    try { const r = await api("/api/cae/plataforma", { id: p?.id, nombre: $("cpNom").value, url: $("cpUrl").value, usuario: $("cpUsu").value, clientes: $("cpCli").value, empresas: sel("emp"), docs_empresa: sel("de"), docs_trabajador: sel("dt"), trabajadores: sel("tr") }); caeAbierto = r.id; cargarCAE(true); $("caeMsg").textContent = "✅ Plataforma guardada."; }
    catch (e) { $("caeMsg").textContent = "⚠️ " + e.message; }
  };
  if (p) f.querySelector("#cpB").onclick = async () => { if (!confirm(`¿Quitar ${p.nombre} de la lista?`)) return; try { await api("/api/cae/plataforma-borrar", { id: p.id }); cargarCAE(true); } catch (e) { $("caeMsg").textContent = "⚠️ " + e.message; } };
}

// ---------------- Barra de accesos por perfil (personalizable) ----------------
// Cada persona tiene la barra de su perfil (técnico, oficina/RR. HH., dirección) y puede elegir y ordenar sus iconos
// desde «⋯ Más → Personalizar». Se guarda en su perfil (KV pref:<usuario>), así la ve igual en todos sus dispositivos.
let barraUsuario = null, desdePortal = false, perfilRol = { admin: false, carolina: false };
// ---------------- 💶 Gastos (tickets) ----------------
// Cada empleado sube la foto del ticket y marca si pagó la empresa (solo justificante) o él (suma a su monedero).
// Sandra (y la dirección) ve los tickets del equipo, los saldos y marca los reembolsos.
let gastosVista = "mio", gastosMes = null, gastosCats = {};
const eurF = (n) => (+n || 0).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
const fechaCorta = (f) => f ? `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(2, 4)}` : "";
function abrirGastos(vista) {
  ["portalPanel"].forEach((id) => $(id).classList.add("hidden"));
  if (vista) gastosVista = vista;
  if (fichRol.dueno) gastosVista = "equipo";
  $("gastosPanel").classList.remove("hidden"); $("gastosMsg").textContent = "";
  pintarTabsGastos(); cargarGastos();
}
$("gastosClose").onclick = () => $("gastosPanel").classList.add("hidden");
function pintarTabsGastos() {
  const tabs = [...(fichRol.dueno ? [] : [["mio", "Lo mío"]]), ...(fichRol.oficina ? [["equipo", "Equipo"]] : [])];
  $("gastosTabs").innerHTML = tabs.length > 1 ? tabs.map(([k, t]) => `<button class="btn stats-tab ${k === gastosVista ? "active" : ""}" data-k="${k}">${t}</button>`).join("") : "";
  $("gastosTabs").querySelectorAll("button").forEach((b) => (b.onclick = () => { gastosVista = b.dataset.k; pintarTabsGastos(); cargarGastos(); }));
}
async function cargarGastos() {
  $("gastosBody").innerHTML = "Cargando…";
  try { if (gastosVista === "equipo") await pintarEquipoGastos(); else await pintarMisGastos(); }
  catch (e) { $("gastosBody").innerHTML = `<div class="stat-line">⚠️ ${escF(e.message)}</div>`; }
}
async function verTicket(id) {
  try { const r = await fetch(`/api/gastos/archivo?id=${encodeURIComponent(id)}`, { headers: { Authorization: "Bearer " + store.token } }); if (!r.ok) throw new Error("No encontrado"); window.open(URL.createObjectURL(await r.blob()), "_blank"); }
  catch (e) { $("gastosMsg").textContent = "⚠️ " + e.message; }
}
const filaTicket = (t, anular) => `<div class="gas-t ${t.anulado ? "gas-anulado" : ""} ${t.pago === "propio" ? "gas-propio" : ""}">
  <div><b>${escF(t.comercio || "Ticket")}</b> <span class="small">${escF(fechaCorta(t.fecha))} · ${escF(gastosCats[t.categoria] || "")}</span>
  <div class="small">${escF(t.concepto || "")}${t.anulado ? ` · <b>Anulado</b>${t.motivo_anulado ? ": " + escF(t.motivo_anulado) : ""}` : ""}</div>
  <div class="small">${t.pago === "propio" ? "💳 Pagado con su dinero" : "🏢 Pagado por la empresa"}</div></div>
  <div class="gas-der"><b class="gas-imp">${eurF(t.importe)}</b><div class="cae-acc"><button class="btn fich-mini" data-ver="${escF(t.id)}">👁️ Ver</button>${anular && !t.anulado ? `<button class="btn fich-mini" data-anular="${escF(t.id)}" data-mes="${escF(t.fecha.slice(0, 7))}">Anular</button>` : ""}</div></div></div>`;
function enlazarTickets(cont, recargar) {
  cont.querySelectorAll("[data-ver]").forEach((b) => (b.onclick = () => verTicket(b.dataset.ver)));
  cont.querySelectorAll("[data-anular]").forEach((b) => (b.onclick = async () => {
    const motivo = fichRol.oficina ? prompt("Motivo para anular el ticket:") : "";
    if (motivo === null) return;
    try { await api("/api/gastos/anular", { id: b.dataset.anular, mes: b.dataset.mes, motivo }); $("gastosMsg").textContent = "Ticket anulado."; recargar(); }
    catch (e) { $("gastosMsg").textContent = "⚠️ " + e.message; }
  }));
}
async function pintarMisGastos() {
  const d = await api("/api/gastos/mio", {}); gastosCats = d.categorias || {};
  const m = d.monedero;
  $("gastosBody").innerHTML = `<div class="gas-monedero"><div class="small">La empresa te debe</div><div class="gas-saldo">${eurF(m.saldo)}</div>
      <div class="small">Pagado con tu dinero: ${eurF(m.gastado)} · Ya devuelto: ${eurF(m.reembolsado)}</div></div>
    <button class="btn primary gas-subir" id="gasSubir">📷 Subir ticket</button>
    <div id="gasForm"></div>
    <h4>Mis tickets</h4>
    ${d.tickets.length ? d.tickets.map((t) => filaTicket(t, !t.anulado && t.subido && new Date(t.subido).toDateString() === new Date().toDateString())).join("") : `<div class="stat-line">Aún no has subido ningún ticket.</div>`}
    ${m.reembolsos.length ? `<h4>Devoluciones</h4>${m.reembolsos.map((r) => `<div class="stat-line">✅ ${escF(fechaCorta(r.fecha))} · ${eurF(r.importe)}${r.nota ? " · " + escF(r.nota) : ""}</div>`).join("")}` : ""}`;
  $("gasSubir").onclick = () => formTicket();
  enlazarTickets($("gastosBody"), cargarGastos);
}
function formTicket(para) {
  const hoy = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  $("gasForm").innerHTML = `<div class="fich-form gas-form">
    <label class="gas-foto">📷 Foto o PDF del ticket<input type="file" id="gasFile" accept="image/*,application/pdf" capture="environment"></label>
    <div id="gasFileTxt" class="small"></div>
    <label>Importe (€)<input type="text" inputmode="decimal" id="gasImp" placeholder="0,00"></label>
    <label>Fecha<input type="date" id="gasFec" value="${hoy}" max="${hoy}"></label>
    <label>Comercio<input type="text" id="gasCom" maxlength="80"></label>
    <label>Concepto<input type="text" id="gasCon" maxlength="160" placeholder="Gasoil, material, comida…"></label>
    <label>Categoría<select id="gasCat">${Object.entries(gastosCats).map(([k, v]) => `<option value="${k}">${escF(v)}</option>`).join("")}</select></label>
    <div class="gas-pago"><b>¿Quién lo pagó?</b>
      <label><input type="radio" name="gasPago" value="empresa"> 🏢 La empresa (tarjeta o dinero de la empresa)</label>
      <label><input type="radio" name="gasPago" value="propio"> 💳 Yo, con mi dinero (me lo tienen que devolver)</label></div>
    <div class="gas-bot"><button class="btn" id="gasCancel">Cancelar</button><button class="btn primary" id="gasEnviar">Guardar ticket</button></div></div>`;
  let archivo = null;
  $("gasCancel").onclick = () => ($("gasForm").innerHTML = "");
  $("gasFile").onchange = async (e) => {
    try {
      archivo = await leerArchivoRRHH(e.target.files[0]); if (!archivo) return;
      $("gasFileTxt").textContent = "📎 " + archivo.nombre + " · DAN está leyendo el ticket…";
      const r = await api("/api/gastos/leer", { archivo });
      if (r.importe) $("gasImp").value = String(r.importe).replace(".", ",");
      if (r.fecha && r.fecha <= hoy) $("gasFec").value = r.fecha;
      if (r.comercio) $("gasCom").value = r.comercio;
      if (r.concepto) $("gasCon").value = r.concepto;
      if (r.categoria) $("gasCat").value = r.categoria;
      $("gasFileTxt").textContent = "📎 " + archivo.nombre + (r.legible === false || !r.importe ? " · No se lee bien: revisa los datos." : " · Leído. Revisa que esté bien y marca quién lo pagó.");
    } catch (er) { $("gasFileTxt").textContent = "⚠️ " + er.message; }
  };
  $("gasEnviar").onclick = async () => {
    const pago = document.querySelector('input[name="gasPago"]:checked')?.value;
    if (!archivo) return ($("gasFileTxt").textContent = "⚠️ Falta la foto del ticket.");
    if (!pago) return ($("gastosMsg").textContent = "⚠️ Marca quién lo pagó: la empresa o tú.");
    $("gasEnviar").disabled = true;
    try {
      const r = await api("/api/gastos/subir", { archivo, pago, para, importe: $("gasImp").value, fecha: $("gasFec").value, comercio: $("gasCom").value, concepto: $("gasCon").value, categoria: $("gasCat").value });
      $("gastosMsg").textContent = "✅ " + r.texto; cargarGastos(); $("gastosPanel").scrollTo(0, 0);
    } catch (er) { $("gastosMsg").textContent = "⚠️ " + er.message; $("gasEnviar").disabled = false; }
  };
}
async function pintarEquipoGastos() {
  const d = await api("/api/gastos/equipo", { mes: gastosMes }); gastosCats = d.categorias || {}; gastosMes = d.mes;
  const nTick = d.personas.reduce((a, p) => a + p.tickets.filter((t) => !t.anulado).length, 0);
  $("gastosBody").innerHTML = `<div class="gas-mesbar"><input type="month" id="gasMes" value="${escF(d.mes)}"><button class="btn fich-mini" id="gasPdf">📄 PDF resumen</button>${fichRol.oficina ? `<button class="btn fich-mini" id="gasInforme">✉️ Enviar correo del mes</button>` : ""}</div>
    <div class="rr-saldos"><div class="stat"><div class="stat-n">${eurF(d.total.empresa)}</div><div class="stat-t">pagado por la empresa</div></div><div class="stat"><div class="stat-n">${eurF(d.total.propio)}</div><div class="stat-t">pagado por empleados</div></div><div class="stat"><div class="stat-n gas-naranja">${eurF(d.total.a_devolver)}</div><div class="stat-t">pendiente de devolver</div></div></div>
    <div class="small gas-nota">${nTick} tickets este mes. El día 1 se manda a Sandra por correo el resumen y todos los tickets del mes anterior.</div>
    ${d.personas.map((p) => `<details class="gas-per" ${p.tickets.length ? "" : ""}><summary><b>${escF(p.user)}</b><span>🏢 ${eurF(p.empresa)} · 💳 ${eurF(p.propio)}</span><span class="${p.monedero.saldo > 0 ? "gas-naranja" : "small"}">Se le debe ${eurF(p.monedero.saldo)}</span></summary>
      ${p.monedero.saldo > 0 ? `<div class="gas-reemb"><input type="text" inputmode="decimal" placeholder="${escF(String(p.monedero.saldo).replace(".", ","))}" data-imp="${escF(p.user)}"><button class="btn primary fich-mini" data-reemb="${escF(p.user)}" data-saldo="${p.monedero.saldo}">✅ Marcar reembolsado</button></div>` : ""}
      ${p.tickets.length ? p.tickets.map((t) => filaTicket(t, true)).join("") : `<div class="stat-line small">Sin tickets este mes.</div>`}
      ${p.monedero.reembolsos.length ? `<div class="small">Últimas devoluciones: ${p.monedero.reembolsos.slice(0, 3).map((r) => `${escF(fechaCorta(r.fecha))} ${eurF(r.importe)}`).join(" · ")}</div>` : ""}</details>`).join("")}`;
  $("gasMes").onchange = (e) => { gastosMes = e.target.value; cargarGastos(); };
  $("gasPdf").onclick = async () => {
    try { const r = await fetch(`/api/gastos/pdf?mes=${encodeURIComponent(gastosMes)}`, { headers: { Authorization: "Bearer " + store.token } }); if (!r.ok) throw new Error("No se pudo generar"); window.open(URL.createObjectURL(await r.blob()), "_blank"); }
    catch (e) { $("gastosMsg").textContent = "⚠️ " + e.message; }
  };
  if ($("gasInforme")) $("gasInforme").onclick = async () => {
    if (!confirm(`¿Mandar ahora a Sandra el correo con los gastos de ${gastosMes}?`)) return;
    $("gastosMsg").textContent = "Enviando…";
    try { const r = await api("/api/gastos/informe", { mes: gastosMes }); $("gastosMsg").textContent = `✅ Enviado a ${r.to} (${r.tickets} tickets${r.correos > 1 ? `, ${r.correos} correos` : ""}).`; }
    catch (e) { $("gastosMsg").textContent = "⚠️ " + e.message; }
  };
  $("gastosBody").querySelectorAll("[data-reemb]").forEach((b) => (b.onclick = async () => {
    const imp = $("gastosBody").querySelector(`[data-imp="${CSS.escape(b.dataset.reemb)}"]`).value.trim();
    const cuanto = imp || String(b.dataset.saldo).replace(".", ",");
    if (!confirm(`¿Anotar que se le han devuelto ${cuanto} € a ${b.dataset.reemb}?`)) return;
    try { const r = await api("/api/gastos/reembolsar", { para: b.dataset.reemb, importe: imp || null }); $("gastosMsg").textContent = "✅ " + r.texto; cargarGastos(); }
    catch (e) { $("gastosMsg").textContent = "⚠️ " + e.message; }
  }));
  enlazarTickets($("gastosBody"), cargarGastos);
}

const ACCESOS = [
  { id: "talk", ico: "🎙️", txt: "Hablar", ver: () => true },
  { id: "write", ico: "⌨️", txt: "Escribir", ver: () => true },
  { id: "photo", ico: "📷", txt: "Foto / PDF", ver: () => true },
  { id: "parte", ico: "📋", txt: "Parte", ver: () => true },
  { id: "averias", ico: "🔧", txt: "Averías", ver: () => averiasCache && (averiasCache.ok || averiasCache.activa), run: () => abrirAverias(), badge: () => +($("averiasBadge").classList.contains("hidden") ? 0 : $("averiasBadge").textContent.replace("+", "")) || 0 },
  { id: "agenda", ico: "📅", txt: "Mi día", ver: () => true, run: () => send("¿Qué tengo hoy?") },
  { id: "carolina", ico: "📞", txt: "Carolina", ver: () => perfilRol.carolina, run: () => abrirLeads(), badge: () => +($("carolinaBadge").classList.contains("hidden") ? 0 : $("carolinaBadge").textContent.replace("+", "")) || 0 },
  { id: "rrhh", ico: "🗂️", txt: "RR. HH.", ver: () => fichRol.oficina, run: () => abrirRRHH("pendientes"), badge: () => portalAvisos.rrhh || 0 },
  { id: "vacequipo", ico: "🏖️", txt: "Vacaciones de todos", ver: () => fichRol.oficina, run: () => abrirRRHH("equipo") },
  { id: "fichequipo", ico: "⏱️", txt: "Fichajes equipo", ver: () => fichRol.oficina, run: () => { fichVista = "hoy"; fichDetalle = null; abrirFichajes(); } },
  { id: "cae", ico: "📁", txt: "Plataformas", ver: () => fichRol.oficina, run: () => abrirCAE("resumen"), badge: () => portalAvisos.cae || 0 },
  { id: "legal", ico: "⚖️", txt: "Legal RR. HH.", ver: () => fichRol.oficina, run: () => abrirLegal() },
  { id: "personal", ico: "👥", txt: "Personal", ver: () => fichRol.oficina, run: () => abrirPersonal() },
  { id: "fichar", ico: "🕗", txt: "Fichar", ver: () => fichRol.ficha, run: () => abrirFichajes({ mio: true }) },
  { id: "gastos", ico: "💶", txt: "Gastos", ver: () => !fichRol.dueno || fichRol.oficina, run: () => abrirGastos(fichRol.dueno ? "equipo" : "mio") },
  { id: "vacaciones", ico: "🏖️", txt: "Mis vacaciones", ver: () => !fichRol.dueno, run: () => abrirRRHH("mio") },
  { id: "portal", ico: "👤", get txt() { return fichRol.oficina ? "Portal empleado" : "Mi portal"; }, ver: () => !fichRol.dueno, run: () => abrirPortal() },
  { id: "conduccion", ico: "🚐", txt: "Conducción", ver: () => true, run: () => $("btnConduccion").click() },
];
// Perfil: oficina pura (Sandra) = gestiona RR. HH. y no es técnico ni la dirección
const perfilOficina = () => fichRol.oficina && !perfilRol.admin && !fichRol.ficha;
// Barra de partida según el puesto (cada uno la puede cambiar en ⋯ Más → Personalizar)
const BARRA_PUESTO = {
  ceo: ["talk", "write", "photo", "averias"],
  planner: ["talk", "write", "photo", "averias", "carolina"],
  almacen: ["talk", "write", "photo", "carolina", "averias"],
  calle: ["talk", "photo", "parte", "averias"],
};
function barraDefecto() {
  if (perfilOficina()) return ["talk", "write", "rrhh", "portal", "cae", "legal"];
  return BARRA_PUESTO[perfilRol.puesto] || ["talk", "photo", "write", "parte"];
}
const accesosDisponibles = () => ACCESOS.filter((a) => a.ver());
function barraActual() {
  const disp = new Set(accesosDisponibles().map((a) => a.id));
  const b = (barraUsuario || barraDefecto()).filter((id) => disp.has(id));
  return b.length ? b : ["talk", "write"];
}
function pintarBarra() {
  const cont = document.querySelector("footer .actions");
  document.body.classList.toggle("perfil-oficina", perfilOficina());
  document.body.classList.toggle("perfil-sin-coche", ["planner", "almacen"].includes(perfilRol.puesto));
  cont.querySelectorAll(".acc-extra, #btnMas").forEach((b) => b.remove());
  cont.querySelectorAll("[data-acc]").forEach((b) => b.classList.add("hidden"));
  const ids = barraActual();
  for (const id of ids) {
    let b = cont.querySelector(`[data-acc="${id}"]`);
    if (!b) {
      const a = ACCESOS.find((x) => x.id === id);
      b = document.createElement("button"); b.className = "btn action acc-extra"; b.dataset.acc = id;
      b.innerHTML = `<span class="ico">${a.ico}</span><span>${escF(a.txt)}</span><i class="badge acc-badge hidden"></i>`;
      b.onclick = () => { releaseMic(); desdePortal = false; actualizarVolver(); a.run(); };
    }
    b.classList.remove("hidden"); cont.appendChild(b);
  }
  const mas = document.createElement("button"); mas.id = "btnMas"; mas.className = "btn action acc-extra";
  mas.innerHTML = `<span class="ico">⋯</span><span>Más</span>`; mas.onclick = () => abrirMas(); cont.appendChild(mas);
  const n = ids.length + 1;
  cont.style.gridTemplateColumns = `repeat(${n <= 5 ? n : Math.ceil(n / 2)}, 1fr)`;
  badgesBarra();
}
function badgesBarra() {
  document.querySelectorAll("footer .acc-extra[data-acc]").forEach((b) => {
    const a = ACCESOS.find((x) => x.id === b.dataset.acc); const i = b.querySelector(".acc-badge");
    if (!a?.badge || !i) return; const n = a.badge(); i.textContent = n > 9 ? "9+" : String(n); i.classList.toggle("hidden", !n);
  });
  ceoBadges();
  // ⋯ Más: suma lo pendiente de lo que no está en la barra
  const mas = $("btnMas"); if (!mas) return;
  const enBarra = new Set(barraActual());
  const n = accesosDisponibles().filter((a) => !enBarra.has(a.id) && a.badge).reduce((t, a) => t + (a.badge() || 0), 0);
  let i = mas.querySelector(".acc-badge"); if (!i) { i = document.createElement("i"); i.className = "badge acc-badge"; mas.appendChild(i); }
  i.textContent = n > 9 ? "9+" : String(n); i.classList.toggle("hidden", !n);
}
function actualizarVolver() { document.querySelectorAll(".portal-volver").forEach((b) => b.classList.toggle("hidden", fichRol.dueno || !desdePortal)); }
function abrirMas() {
  releaseMic();
  const enBarra = new Set(barraActual());
  $("masTit").textContent = "Más";
  $("masBody").innerHTML = `<div class="mas-grid">${accesosDisponibles().filter((a) => !enBarra.has(a.id)).map((a) => `<button class="btn mas-item" data-id="${a.id}"><span class="ico">${a.ico}</span><span>${escF(a.txt)}</span>${a.badge && a.badge() ? `<i class="badge acc-badge">${a.badge() > 9 ? "9+" : a.badge()}</i>` : ""}</button>`).join("")}</div>
    <div class="av-acc"><button class="btn" id="masIdioma">🌐 Idioma</button></div>
    <button class="btn primary fich-grande" id="masPers">⚙️ Personalizar mi barra</button>`;
  $("masIdioma").onclick = elegirIdioma;
  $("masBody").querySelectorAll(".mas-item").forEach((b) => (b.onclick = () => { $("masPanel").classList.add("hidden"); usarAcceso(b.dataset.id); }));
  $("masPers").onclick = personalizarBarra;
  $("masPanel").classList.remove("hidden");
}
function usarAcceso(id) {
  desdePortal = false; actualizarVolver();
  const a = ACCESOS.find((x) => x.id === id); if (a.run) return a.run();
  $(({ talk: "btnTalk", write: "btnWrite", photo: "btnPhoto", parte: "btnParte" })[id]).click();
}
$("masClose").onclick = () => $("masPanel").classList.add("hidden");
$("masPanel").onclick = (ev) => { if (ev.target.id === "masPanel") $("masPanel").classList.add("hidden"); };
function elegirIdioma() {
  const I = window.DAN_I18N;
  $("masTit").textContent = "🌐 Idioma";
  $("masBody").innerHTML = `<div class="small mas-ayuda">DAN te hablará y te entenderá en tu idioma. Lo que se envía a clientes y a la oficina sigue en español.</div>` +
    Object.entries(I.IDIOMAS).map(([k, v]) => `<button class="btn mas-idioma ${k === I.idioma ? "primary" : ""}" data-i="${k}"><span class="ico">${v.bandera}</span> ${escF(v.nombre)}</button>`).join("") + `<div id="masMsg" class="small"></div>`;
  $("masBody").querySelectorAll(".mas-idioma").forEach((b) => (b.onclick = async () => {
    try { await api("/api/prefs", { idioma: b.dataset.i }); I.poner(b.dataset.i, true); } catch (e) { $("masMsg").textContent = "⚠️ " + e.message; }
  }));
}
function personalizarBarra() {
  let sel = barraActual().slice();
  const pintar = () => {
    const disp = accesosDisponibles();
    $("masTit").textContent = "⚙️ Mi barra";
    $("masBody").innerHTML = `<div class="small mas-ayuda">Marca los iconos que quieres tener abajo y ordénalos con las flechas. El resto queda en «⋯ Más».</div>
      ${[...sel.map((id) => disp.find((a) => a.id === id)), ...disp.filter((a) => !sel.includes(a.id))].map((a) => { const i = sel.indexOf(a.id);
        return `<div class="mas-fila ${i >= 0 ? "on" : ""}"><label><input type="checkbox" data-id="${a.id}" ${i >= 0 ? "checked" : ""}> <span class="ico">${a.ico}</span> ${escF(a.txt)}</label>
        ${i >= 0 ? `<span><button class="btn fich-mini mas-mov" data-id="${a.id}" data-d="-1" ${i === 0 ? "disabled" : ""}>▲</button><button class="btn fich-mini mas-mov" data-id="${a.id}" data-d="1" ${i === sel.length - 1 ? "disabled" : ""}>▼</button></span>` : ""}</div>`; }).join("")}
      <div class="av-acc"><button class="btn primary" id="masGuardar">Guardar</button><button class="btn" id="masDefecto">La de mi perfil</button></div><div id="masMsg" class="small"></div>`;
    $("masBody").querySelectorAll("input[type=checkbox]").forEach((c) => (c.onchange = () => { sel = c.checked ? [...sel, c.dataset.id] : sel.filter((x) => x !== c.dataset.id); pintar(); }));
    $("masBody").querySelectorAll(".mas-mov").forEach((b) => (b.onclick = () => { const i = sel.indexOf(b.dataset.id), j = i + +b.dataset.d; [sel[i], sel[j]] = [sel[j], sel[i]]; pintar(); }));
    $("masGuardar").onclick = () => guardarBarra(sel.length ? sel : ["talk"]);
    $("masDefecto").onclick = () => guardarBarra(null);
  };
  pintar();
}
async function guardarBarra(b) {
  try { await api("/api/prefs", { barra: b }); barraUsuario = b; localStorage.setItem("dan_barra", JSON.stringify(b)); pintarBarra(); $("masPanel").classList.add("hidden"); }
  catch (e) { $("masMsg").textContent = "⚠️ " + e.message; }
}
try { barraUsuario = JSON.parse(localStorage.getItem("dan_barra") || "null"); } catch {}
new MutationObserver(badgesBarra).observe($("averiasBadge"), { childList: true, attributes: true });
new MutationObserver(badgesBarra).observe($("carolinaBadge"), { childList: true, attributes: true });
new MutationObserver(badgesBarra).observe($("portalBadge"), { childList: true, attributes: true });

// ---------------- 👥 Personal: altas, bajas y cambios (dirección y RR. HH.) ----------------
let persDatos = null;
const COLOR_HEX = { 1: "#7986cb", 2: "#33b679", 3: "#8e24aa", 4: "#e67c73", 5: "#f6bf26", 6: "#f4511e", 7: "#039be5", 8: "#616161", 9: "#3f51b5", 10: "#0b8043", 11: "#d50000" };
const IDIOMA_TXT = { es: "Español", uk: "Ucraniano", ru: "Ruso", ro: "Rumano", en: "Inglés" };
function abrirPersonal() {
  $("personalPanel").classList.remove("hidden"); $("personalMsg").textContent = "";
  cargarPersonal();
}
$("personalClose").onclick = () => $("personalPanel").classList.add("hidden");
async function cargarPersonal() {
  $("personalBody").innerHTML = "Cargando…";
  try { persDatos = await api("/api/personal/ver", {}); pintarPersonal(); } catch (e) { $("personalBody").innerHTML = `<div class="stat-line">⚠️ ${escF(e.message)}</div>`; }
}
function tarjetaPersona(x) {
  const d = persDatos;
  return `<div class="pers-card ${x.activo ? "" : "pers-baja"}" data-n="${escF(x.nombre)}"><div class="pers-h"><b>${(x.colores || []).map((c) => `<i class="pers-dot" style="background:${COLOR_HEX[c] || "#888"}" title="${escF(d.colores[c] || c)}"></i>`).join("")}${escF(x.nombre)}</b><span>${escF((d.puestos && d.puestos[x.puesto]) || d.roles[x.rol] || x.rol)}</span></div>
    <div class="plant-c"><span class="fich-chip">🏢 ${escF(x.empresa)}</span>${x.ficha ? `<span class="fich-chip">⏱️ ficha</span>` : ""}${x.carolina ? `<span class="fich-chip">📞 Carolina</span>` : ""}${x.idioma && x.idioma !== "es" ? `<span class="fich-chip">🌐 ${escF(IDIOMA_TXT[x.idioma])}</span>` : ""}${x.vacaciones ? `<span class="fich-chip">🏖️ ${escF(String(x.vacaciones))} días</span>` : ""}
      <span class="fich-chip pers-cod" data-c="${escF(x.codigo)}">🔑 ••••</span></div>
    ${x.activo ? "" : `<div class="small">De baja desde ${escF(x.baja || "")}${x.motivo_baja ? ` · ${escF(x.motivo_baja)}` : ""}</div>`}
    <div class="plant-acc">${x.activo ? `<button class="btn fich-mini" data-ed="${escF(x.nombre)}">✏️ Editar</button><button class="btn fich-mini" data-baja="${escF(x.nombre)}">⛔ Dar de baja</button>` : `<button class="btn fich-mini" data-re="${escF(x.nombre)}">↩️ Reactivar</button>`}</div></div>`;
}
function pintarPersonal() {
  const d = persDatos, act = d.personas.filter((x) => x.activo), bajas = d.personas.filter((x) => !x.activo);
  $("personalBody").innerHTML = `<button class="btn primary fich-grande" id="persAlta">＋ DAR DE ALTA A ALGUIEN</button>
    <h4>En plantilla (${act.length})</h4><div class="plantilla">${act.map(tarjetaPersona).join("")}</div>
    ${bajas.length ? `<h4>De baja (${bajas.length})</h4><div class="plantilla">${bajas.map(tarjetaPersona).join("")}</div>` : ""}
    <div class="fich-nota">Una baja quita el acceso a DAN al momento y la persona deja de salir en listas, avisos, agenda y fichajes. Su historial (fichajes, partes, vacaciones, documentos) se conserva y se puede reactivar. También puedes decírselo a DAN: «da de alta a Iván como técnico» o «da de baja a Pedro».</div>
    ${d.cambios?.length ? `<h4>Últimos cambios</h4>${d.cambios.slice(0, 8).map((c) => `<div class="small">${escF(new Date(c.cuando).toLocaleDateString("es-ES"))} · ${escF(c.por)}: ${escF(c.accion)} ${escF(c.nombre)}</div>`).join("")}` : ""}`;
  $("persAlta").onclick = () => formPersona(null, $("persAlta"));
  $("personalBody").querySelectorAll(".pers-cod").forEach((c) => (c.onclick = () => { c.textContent = c.textContent.includes("•") ? "🔑 " + c.dataset.c : "🔑 ••••"; }));
  $("personalBody").querySelectorAll("[data-ed]").forEach((b) => (b.onclick = () => formPersona(d.personas.find((x) => x.nombre === b.dataset.ed), b.closest(".pers-card"))));
  $("personalBody").querySelectorAll("[data-baja]").forEach((b) => (b.onclick = async () => {
    const n = b.dataset.baja;
    if (!confirm(`¿Dar de baja a ${n}? Perderá el acceso a DAN ahora mismo. Su historial se conserva.`)) return;
    const motivo = prompt("Motivo (opcional):", "") ?? "";
    cambioPersonal({ accion: "baja", nombre: n, motivo });
  }));
  $("personalBody").querySelectorAll("[data-re]").forEach((b) => (b.onclick = () => { if (confirm(`¿Reactivar a ${b.dataset.re} con su código de antes?`)) cambioPersonal({ accion: "reactivar", nombre: b.dataset.re }); }));
}
async function cambioPersonal(b) {
  try { const r = await api("/api/personal/cambiar", b); await cargarPersonal(); $("personalMsg").textContent = "✅ " + r.texto; $("personalPanel").scrollTo(0, 0); }
  catch (e) { $("personalMsg").textContent = "⚠️ " + e.message; }
}
function formPersona(x, donde) {
  document.querySelectorAll(".pers-form").forEach((f) => f.remove());
  const d = persDatos, alta = !x, v = x || { rol: "tecnico", empresa: "DOTICS", ficha: true, idioma: "es", colores: [] };
  const opts = (o, sel) => Object.entries(o).map(([k, t]) => `<option value="${escF(k)}" ${String(k) === String(sel) ? "selected" : ""}>${escF(t)}</option>`).join("");
  const colorSel = (v.colores || [])[0] || "";
  const f = document.createElement("div"); f.className = "fich-form cae-form pers-form";
  f.innerHTML = `<b>${alta ? "Alta de personal" : "Editar " + escF(x.nombre)}</b>
    ${alta ? `<input id="pfNom" placeholder="Nombre (como aparecerá en DAN)">` : ""}
    <label>Rol <select id="pfRol">${opts(d.roles, v.rol)}</select></label>
    ${d.puestos ? `<label>Puesto <select id="pfPue">${opts(d.puestos, v.puesto || "calle")}</select></label>` : ""}
    <label>Empresa <select id="pfEmp">${opts(Object.fromEntries(d.empresas.map((e) => [e, e])), v.empresa)}</select></label>
    <label>Color en Calendar <select id="pfCol"><option value="">Sin color</option>${Object.entries(d.colores).map(([c, t]) => `<option value="${c}" ${String(c) === String(colorSel) ? "selected" : ""}>${escF(t)}${d.ocupados[c] && d.ocupados[c] !== x?.nombre ? ` (ya es de ${escF(d.ocupados[c])})` : ""}</option>`).join("")}</select></label>
    <label class="cae-chk"><input type="checkbox" id="pfFicha" ${v.ficha ? "checked" : ""}> Ficha (registro de jornada)</label>
    <label class="cae-chk"><input type="checkbox" id="pfCar" ${v.carolina ? "checked" : ""}> Gestiona los avisos de Carolina</label>
    <label>Días de vacaciones <input type="number" id="pfVac" min="0" max="60" placeholder="22" value="${escF(v.vacaciones || "")}"></label>
    <label>Idioma <select id="pfIdi">${opts(IDIOMA_TXT, v.idioma || "es")}</select></label>
    <input id="pfMail" type="email" placeholder="Correo (opcional)" value="${escF(v.email || "")}">
    <label>Código de acceso <input id="pfCod" placeholder="${alta ? "Vacío = lo genera DAN" : "Igual que ahora"}" value=""></label>
    ${alta ? `<label class="cae-chk"><input type="checkbox" id="pfCae" checked> Crear su ficha en Plataformas documentales</label>` : `<button class="btn fich-mini" id="pfNuevoCod">🔄 Generar código nuevo (cierra su sesión)</button>`}
    <div class="av-acc"><button class="btn primary" id="pfG">${alta ? "Dar de alta" : "Guardar"}</button><button class="btn" id="pfC">Cancelar</button></div>`;
  donde.after(f); f.scrollIntoView({ block: "nearest" });
  f.querySelector("#pfC").onclick = () => f.remove();
  const datos = () => ({ rol: $("pfRol").value, empresa: $("pfEmp").value, color: $("pfCol").value ? +$("pfCol").value : 0, ficha: $("pfFicha").checked, carolina: $("pfCar").checked, vacaciones: +$("pfVac").value || 0, idioma: $("pfIdi").value, email: $("pfMail").value, codigo: $("pfCod").value.trim() || undefined, ...($("pfPue") ? { puesto: $("pfPue").value } : {}) });
  f.querySelector("#pfG").onclick = () => alta ? cambioPersonal({ accion: "alta", nombre: $("pfNom").value, ...datos(), cae: $("pfCae").checked }) : cambioPersonal({ accion: "editar", nombre: x.nombre, ...datos() });
  if (!alta) f.querySelector("#pfNuevoCod").onclick = () => { if (confirm(`¿Generar un código nuevo para ${x.nombre}? Tendrá que entrar con el nuevo.`)) cambioPersonal({ accion: "editar", nombre: x.nombre, nuevo_codigo: true }); };
}

// El núcleo de DAN se ve también con los paneles abiertos (pequeño, arriba)
{
  const paneles = ["averiasPanel", "leadsPanel", "statsPanel", "partePanel", "fichajePanel", "portalPanel", "rrhhPanel", "legalPanel", "caePanel", "personalPanel", "gastosPanel"].map((id) => document.getElementById(id)).filter(Boolean);
  const mirar = () => document.body.classList.toggle("con-panel", paneles.some((p) => !p.classList.contains("hidden")));
  const obsP = new MutationObserver(mirar);
  paneles.forEach((p) => obsP.observe(p, { attributes: true, attributeFilter: ["class"] }));
  mirar();
}

// Diciembre: mientras DAN piensa, además de FAAC y CLEMSA entran el trineo de Papá Noel y salen regalos (del 1 al 31; ?navidad=1 para verlo cualquier día)
document.body.classList.toggle("navidad", new Date().getMonth() === 11 || new URLSearchParams(location.search).has("navidad"));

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
    const line = raw.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, "$1<i>$2</i>").replace(/^#{1,6}\s*(.*)$/, "<b>$1</b>");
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

// Al abrir la app: los trabajos de hoy del técnico (si la agenda está conectada)
async function mostrarAgendaHoy() {
  if (!store.token) return;
  try {
    const d = await api("/api/agenda", {});
    const empty = log.querySelector(".empty");
    if (!empty) return;
    mostrarRecordatorios(d.recordatorios || [], empty);
    mostrarAvisos(d.avisos || [], empty);
    if (!d.ok) return;
    const box = document.createElement("div");
    box.className = "agenda-hoy";
    const n = d.citas.length;
    const e = escapeHtml;
    const conDir = d.citas.filter((c) => c.direccion);
    box.innerHTML = `<div class="agenda-tit">📅 ${n ? `Hoy tienes ${n} trabajo${n > 1 ? "s" : ""}` : "Hoy no tienes trabajos asignados"}</div>` +
      d.citas.map((c, i) => `<div class="agenda-item cita" data-i="${i}"><span>${c.cuando ? `<b>${e(c.cuando)}</b> ` : ""}${e(c.titulo)}</span><span class="cita-acc">` +
        (c.telefono ? `<button class="mini camino" title="Avisar al cliente: voy de camino">🚗</button>` : "") +
        (c.direccion ? `<a class="mini" href="${e(mapsIr(c.direccion))}" target="_blank" rel="noopener" title="Cómo llegar">📍</a>` : "") + `</span></div>`).join("") +
      (d.sin_asignar ? `<div class="agenda-nota">${d.sin_asignar} cita${d.sin_asignar > 1 ? "s" : ""} sin técnico asignado</div>` : "") +
      `<div class="agenda-botones"><button class="btn agenda-btn" data-b="ver">Ver detalles</button>` +
      (n ? `<button class="btn agenda-btn" data-b="material">🧰 Material</button>` : "") +
      (conDir.length ? `<a class="btn agenda-btn" href="${e(mapsRuta(conDir.map((c) => c.direccion)))}" target="_blank" rel="noopener">🗺️ Ruta</a>` : "") + `</div>`;
    box.querySelector('[data-b="ver"]').onclick = () => send(n ? "¿Qué tengo hoy? Dame direcciones y qué hay que hacer." : "¿Qué hay hoy en la agenda de todos?");
    const mat = box.querySelector('[data-b="material"]');
    if (mat) mat.onclick = () => send("¿Qué material debería llevar hoy según mis trabajos de la agenda?");
    box.querySelectorAll(".camino").forEach((b) => (b.onclick = () => vozDeCamino(d.citas[+b.closest(".cita").dataset.i], b)));
    empty.after(box);
  } catch { /* sin agenda: no se muestra nada */ }
}

// Google Maps: cómo llegar a una dirección, y ruta del día con todas las paradas (desde donde estés)
function mapsIr(dir) { return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dir)}&travelmode=driving`; }
function mapsRuta(dirs) {
  const l = dirs.slice(0, 10);
  const dest = l.pop();
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}${l.length ? `&waypoints=${encodeURIComponent(l.join("|"))}` : ""}&travelmode=driving`;
}
// Teléfono -> formato wa.me (34 + móvil español si no lleva prefijo)
function telWhatsApp(t) {
  let d = String(t || "").replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1); else if (d.startsWith("00")) d = d.slice(2); else if (/^[6789]\d{8}$/.test(d)) d = "34" + d;
  return /^\d{10,15}$/.test(d) ? d : "";
}
// "Voy de camino": elige minutos y abre WhatsApp con el mensaje ya escrito (lo envía el técnico desde su móvil)
function vozDeCamino(c, btn) {
  const tel = telWhatsApp(c.telefono);
  if (!tel) return;
  const item = btn.closest(".cita");
  let sel = item.nextElementSibling;
  if (sel && sel.classList.contains("camino-sel")) { sel.remove(); return; }
  sel = document.createElement("div");
  sel.className = "camino-sel";
  sel.innerHTML = `<span>¿En cuánto llegas?</span>` + [15, 30, 45, 60].map((m) => `<button class="mini" data-m="${m}">${m} min</button>`).join("");
  sel.querySelectorAll("button").forEach((b) => (b.onclick = () => {
    const txt = `Hola, soy ${store.name} de DOTICS Automatismos. Voy de camino${c.direccion ? " a " + c.direccion : ""}, llegaré en unos ${b.dataset.m} minutos. Un saludo.`;
    window.open(`https://wa.me/${tel}?text=${encodeURIComponent(txt)}`, "_blank");
    sel.remove();
  }));
  item.after(sel);
}

// Avisos para el administrador (presupuestos grandes, pendientes sin respuesta, errores)
function mostrarAvisos(lista, empty) {
  if (!lista.length) return;
  const box = document.createElement("div");
  box.className = "agenda-hoy avisos";
  box.innerHTML = `<div class="agenda-tit">⚠️ Avisos</div>` + lista.map((a) => `<div class="agenda-item">${escapeHtml(a.texto)}</div>`).join("") +
    `<button class="btn agenda-btn">Ver presupuestos</button>`;
  box.querySelector("button").onclick = () => { releaseMic(); $("statsPanel").classList.remove("hidden"); cargarPresupuestos(document.querySelector('.stats-tab[data-vista="presupuestos"]')); };
  empty.after(box);
}

// Recordatorios privados del técnico para hoy (o atrasados), con botón ✓ para darlos por hechos
function mostrarRecordatorios(lista, empty) {
  if (!lista.length) return;
  const box = document.createElement("div");
  box.className = "agenda-hoy recordatorios";
  box.innerHTML = `<div class="agenda-tit">🔔 Tus recordatorios</div><div class="agenda-nota">Privados: solo los ves tú y el administrador.</div>` + lista.map((r) =>
    `<div class="agenda-item rec-item" data-id="${escapeHtml(r.id)}"><span>${r.hora ? `<b>${escapeHtml(r.hora)}</b> ` : ""}${escapeHtml(r.texto)}${r.atrasado ? ' <em class="rec-atr">(pendiente)</em>' : ""}</span><button class="rec-ok" aria-label="Hecho">✓</button></div>`).join("");
  box.querySelectorAll(".rec-ok").forEach((b) => (b.onclick = async () => {
    const item = b.closest(".rec-item");
    b.disabled = true;
    try { await api("/api/recordatorio-hecho", { id: item.dataset.id }); item.remove(); if (!box.querySelector(".rec-item")) box.remove(); }
    catch { b.disabled = false; }
  }));
  empty.after(box);
}

const usd = (n) => (Number(n) || 0).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " $";
function renderHistory() {
  log.innerHTML = "";
  document.body.classList.toggle("reading", history.length > 0 && history.at(-1).role === "assistant");
  if (!history.length) {
    log.innerHTML = `<div class="empty">Hola${store.name ? ", " + escapeHtml(store.name) : ""}. Soy DAN.<br>Pulsa <b>Hablar</b> o <b>Escribir</b>, o usa los botones de abajo.</div>`;
    mostrarAgendaHoy();
    return;
  }
  for (const m of history) addMessage(m.role, m.content, { sources: m.sources, photo: null, presupuestos: m.presupuestos });
}

let modoDificil = false;
async function send(text, opts = {}) {
  text = (text || "").trim();
  if (busy) return;
  if (!text && !pendingPhoto) return;
  stopSpeaking();
  const mf = !pendingPhoto && fichRol.ficha && text.match(FICHAR_RE);
  if (mf) { addMessage("user", text); return ficharPorVoz(mf[1].toLowerCase()); }
  $("averiasPanel").classList.add("hidden"); // lo que se dice desde el panel de averías se contesta en la pantalla de DAN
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
    if (opts.dificil || modoDificil) payload.dificil = true;
    modoDificil = false; $("btnDificil")?.classList.remove("on");
    const data = await api("/api/chat", payload);
    const prs = data.presupuestos || [];
    history.push({ role: "assistant", content: data.text, sources: data.sources || [], presupuestos: prs.map(({ pdf, ...r }) => r) });
    store.history = history;
    const divR = addMessage("assistant", data.text, { sources: data.sources, presupuestos: prs });
    // Contestó el modelo rápido: botón para repetir la pregunta como «consulta difícil» (modelo potente)
    if (/haiku/.test(data.model || "") && !payload.dificil && (text || photo) && !data.parte && !(data.presupuestos || []).length) {
      const b = document.createElement("button"); b.className = "btn fich-mini dificil-otra"; b.textContent = "🧠 Consulta difícil";
      b.title = "Repetir la pregunta con el modelo más potente (cuesta más)";
      b.onclick = () => { b.remove(); if (photo && !esPdf) pendingPhoto = photo; send(text, { dificil: true }); };
      divR.insertBefore(b, divR.querySelector(".replay"));
    }
    for (const ac of data.acciones || []) {
      if (ac.tipo === "borrador_correo") divR.insertBefore(tarjetaBorrador(ac.borrador), divR.querySelector(".replay"));
      if (ac.whatsapp) divR.insertBefore(botonWhatsApp(ac.whatsapp), divR.querySelector(".replay"));
      if (ac.whatsapp && ac.abrir && store.conduccion) pendienteWhatsApp = ac.whatsapp;
      if (ac.tipo === "rrhh") refrescarPortal();
      if (ac.tipo === "musica") {
        if ("sonando" in ac) musicaSonando = !!ac.sonando;
        if (ac.abrir) {
          const a = document.createElement("a"); a.className = "btn primary fich-mini"; a.href = enlaceSpotify(ac.abrir); a.target = "_blank"; a.rel = "noopener"; a.textContent = "▶️ Abrir en Spotify";
          divR.insertBefore(a, divR.querySelector(".replay"));
          if (store.conduccion) pendienteWhatsApp = a.href;
        }
      }
      if (ac.tipo === "fichar") hacerFichaje(ac.que, "voz").then((r) => { addMessage("assistant", "⏱️ " + r.texto); refrescarFichBadge(); }).catch((e) => addMessage("assistant", "⚠️ " + e.message, { error: true }));
    }
    if (store.conduccion) $("condTexto").textContent = plainForSpeech(data.text).slice(0, 400);
    if ((data.acciones || []).length) cargarAverias();
    setMode("idle");
    if (data.parte) { conversa = false; openParte(data.parte); }
    else maybeQuickReplies(data.text);
    // Si acaba de empezar la música, DAN no habla (cortaría Spotify)
    if ((data.acciones || []).some((ac) => ac.tipo === "musica" && ac.sonando)) { conversa = false; return; }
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
    pendingPhoto = await resizeImage(file, 1024, 0.7); // ahorro: 1024 px y JPEG 70 % antes de mandarla a la IA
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
  r.lang = window.DAN_I18N?.voz || "es-ES";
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

// Al pulsar Parte, DAN pregunta primero para qué empresa es (cada una tiene su formato de parte)
const PREGUNTA_EMPRESA_PARTE = "Vamos con el parte. ¿Para qué empresa es? ASSA ABLOY, DOTICS o NANS.";
const INICIO_PARTE_ASSA = "Parte de servicio posventa de ASSA ABLOY. Cuéntame el trabajo: cliente, dirección y localidad, qué habéis hecho, cómo queda el producto (no usar, operativo o en perfecto estado), si habéis usado elevador, los técnicos, las horas y el desplazamiento. Si tienes el número de aviso de ASSA, dímelo también.";
// Averías de Trello que puede ser este parte: la que tiene en curso y las asignadas a él (en curso o con él como miembro)
function averiasParaParte() {
  const d = averiasCache || {}, yo = String(store.name || "").toLowerCase();
  const mia = (t) => String(t || "").toLowerCase().split(/\s*,\s*/).includes(yo);
  const out = [];
  if (d.activa) out.push({ ...d.activa, activa: true });
  for (const a of [...(d.en_curso || []).filter((x) => mia(x.tecnico)), ...(d.averias || []).filter((x) => mia(x.asignados))]) if (!out.some((o) => o.id === a.id)) out.push(a);
  return out.slice(0, 4);
}
// Parte vinculado a una avería de Trello: queda como avería en curso y DAN rellena el parte con sus datos
async function parteDeAveria(av, antes, alFallar) {
  if (busy) return;
  try {
    if (!av.activa) { await api("/api/averias/vincular", { id: av.id }); cargarAverias().catch(() => {}); }
    antes?.();
    send(`Quiero hacer el parte de la avería ${av.activa ? "en curso" : "de Trello"}: ${av.titulo}.`);
  } catch (e) { alFallar?.(e.message); }
}
$("btnParte").onclick = async () => {
  if (busy) return;
  stopSpeaking();
  if (!averiasCache) await cargarAverias().catch(() => {});
  const avs = averiasParaParte();
  const pregunta = avs.length ? "Vamos con el parte. ¿Es de una de tus averías de Trello? Si no, dime para qué empresa es: ASSA ABLOY, DOTICS o NANS." : PREGUNTA_EMPRESA_PARTE;
  history.push({ role: "user", content: "Quiero hacer un parte de trabajo." });
  history.push({ role: "assistant", content: pregunta });
  store.history = history;
  addMessage("user", "📋 Parte de trabajo");
  const div = addMessage("assistant", pregunta);
  const box = document.createElement("div");
  box.className = "emp-opc";
  box.innerHTML = avs.map((a, i) => `<button class="btn emp av-parte-op" data-av="${i}" style="grid-column:1/-1"><b>🔧 ${escapeHtml(String(a.titulo || "").slice(0, 70))}</b><small>${a.activa ? "Avería en curso" : "Avería de Trello asignada a ti"}${a.urgente ? " · URGENTE" : ""}</small></button>`).join("") + `<button class="btn emp assa" data-emp="ASSA ABLOY"><b>ASSA ABLOY</b><small>Parte de servicio posventa</small></button>
    <button class="btn emp" data-emp="DOTICS"><b>DOTICS</b><small>Parte propio</small></button>
    <button class="btn emp" data-emp="NANS"><b>NANS</b><small>Parte propio</small></button>`;
  box.querySelectorAll("button").forEach((b) => b.onclick = async () => {
    if (busy) return;
    box.querySelectorAll("button").forEach((x) => (x.disabled = true));
    if (b.dataset.emp) return elegirEmpresaParte(b.dataset.emp);
    parteDeAveria(avs[+b.dataset.av], null, (msg) => {
      addMessage("assistant", "No he podido vincular la avería: " + msg, { error: true });
      box.querySelectorAll("button").forEach((x) => (x.disabled = false));
    });
  });
  (div || log.lastElementChild)?.appendChild(box);
  conversa = true;
  speak(PREGUNTA_EMPRESA_PARTE);
};
function elegirEmpresaParte(emp) {
  stopSpeaking();
  const txt = emp === "ASSA ABLOY" ? INICIO_PARTE_ASSA : `Parte de ${emp}. ${INICIO_PARTE.replace("Vamos con el parte de trabajo. ", "")}`;
  history.push({ role: "user", content: `El parte es para ${emp}.` });
  history.push({ role: "assistant", content: txt });
  store.history = history;
  addMessage("user", emp);
  addMessage("assistant", txt);
  conversa = true;
  speak(txt);
}

let parteSello = null;
function openParte(p) {
  releaseMic();
  parteActual = p;
  parteFotos = [];
  parteSello = null;
  const assa = p.plantilla === "ASSA ABLOY";
  $("parteTitulo").innerHTML = assa ? `📋 Parte <span class="assa-chip">ASSA ABLOY</span>` : "📋 Parte de trabajo";
  $("firmaTit").textContent = assa ? "2. V.º B.º del cliente (firma)" : "2. Firma del cliente";
  $("fotoTit").textContent = assa ? "1. Fotos (van como anexo)" : "1. Fotos";
  $("assaExtra").classList.toggle("hidden", !assa);
  $("selloPrev").classList.add("hidden"); $("selloPrev").innerHTML = "";
  if (assa) {
    const e = escapeHtml;
    $("parteResumen").innerHTML =
      `<b>${e(p.cliente)}</b> · ${e(p.direccion_servicio)}, ${e(p.localidad)}${p.provincia ? " (" + e(p.provincia) + ")" : ""}${p.contacto ? " · Resp.: " + e(p.contacto) : ""}<br>` +
      `Estado del producto: <b>${e(p.estado_producto)}</b> · Elevador: <b>${e(p.elevador)}</b>${p.numero_referencia ? ` · N.º ${e(p.tipo_numero || "")} ${e(p.numero_referencia)}` : ""}<br>` +
      `${[p.modelo && "Modelo " + e(p.modelo), p.ref_equipo && "Ref. " + e(p.ref_equipo), p.numero_serie && "N.º serie " + e(p.numero_serie), p.numero_pedido && "Pedido " + e(p.numero_pedido)].filter(Boolean).join(" · ")}${p.modelo || p.ref_equipo || p.numero_serie || p.numero_pedido ? "<br>" : ""}` +
      `${e(p.trabajo_realizado)}<br>` +
      `${(p.materiales || []).length ? "Material: " + p.materiales.map((m) => `${e(m.cantidad)} x ${e(m.descripcion)}${m.origen ? " (" + e(m.origen) + ")" : ""}`).join(", ") + "<br>" : ""}` +
      `Técnicos: ${e(p.tecnicos.join(", "))} · ${e(String(p.horas_por_tecnico))} h${p.tecnicos.length > 1 ? " cada uno" : ""}${p.desplazamiento ? " · Desplazamiento " + e(p.desplazamiento) : ""}` +
      `${p.observaciones ? "<br>Obs.: " + e(p.observaciones) : ""}`;
  }
  if (!assa) $("parteResumen").innerHTML =
    `<b>${escapeHtml(p.cliente)}</b> · ${escapeHtml(p.direccion_servicio)}, ${escapeHtml(p.localidad)}<br>` +
    `${escapeHtml(p.equipo)} · ${escapeHtml(p.tipo_servicio)} · <b>${escapeHtml(p.estado)}</b><br>` +
    `Técnicos: ${escapeHtml(p.tecnicos.join(", "))} · ${escapeHtml(String(p.horas_totales))} h totales`;
  $("firmaNombre").value = p.contacto || "";
  $("firmaMovil").value = p.telefono || "";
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

function updateEnviar() { $("btnParteEnviar").disabled = !(parteFotos.length >= 2 && firmaHecha && telWhatsApp($("firmaMovil").value)); }

$("btnSello").onclick = () => { releaseMic(); $("selloInput").click(); };
$("selloInput").onchange = async (ev) => {
  const file = ev.target.files?.[0]; ev.target.value = "";
  if (!file) return;
  try {
    parteSello = await resizeImage(file, 900, 0.8);
    $("selloPrev").innerHTML = `<img alt="Sello" src="${parteSello.url}"><button class="btn" type="button">Quitar</button>`;
    $("selloPrev").classList.remove("hidden");
    $("selloPrev").querySelector("button").onclick = () => { parteSello = null; $("selloPrev").classList.add("hidden"); $("selloPrev").innerHTML = ""; };
  } catch { $("parteError").textContent = "No he podido leer la foto del sello."; }
};
$("firmaMovil").addEventListener("input", () => updateEnviar());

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
  const movil = $("firmaMovil").value.trim();
  const body = {
    parte: { ...parteActual, telefono: movil || parteActual.telefono },
    fotos: parteFotos.map((f) => f.data),
    firma: { png: firmaPNG(), nombre: $("firmaNombre").value.trim() },
  };
  if (parteActual.plantilla === "ASSA ABLOY") {
    if (parteSello) body.sello = parteSello.data;
  }
  try {
    const data = await api("/api/parte", body);
    $("partePanel").classList.add("hidden");
    parteEnviado(data, body.parte, body.fotos.length);
  } catch (e) {
    if (e instanceof TypeError || !navigator.onLine) {
      // Sin cobertura: se guarda en el móvil y se envía solo al volver la conexión
      try {
        await colaGuardar(body);
        $("partePanel").classList.add("hidden");
        const txt = "📶 Sin cobertura. El parte, las fotos y la firma se han guardado en el móvil y se enviarán solos cuando vuelva la conexión. No cierres sesión.";
        history.push({ role: "assistant", content: txt }); store.history = history;
        addMessage("assistant", txt);
      } catch { $("parteError").textContent = "Sin conexión y no se ha podido guardar en el móvil. Prueba de nuevo con cobertura."; }
    } else $("parteError").textContent = e.message;
    setMode("idle");
  } finally {
    btn.textContent = "Enviar parte";
    updateEnviar();
  }
};

function parteEnviado(data, parte, nFotos, diferido = false) {
  const ok = /^Enviado/.test(data.correo || "");
  const txt = `${diferido ? "📶 Ya hay cobertura: " : ""}Parte ${data.numero} terminado. ${ok ? "Lo he enviado a la oficina." : "Ojo: " + data.correo}`;
  history.push({ role: "assistant", content: txt });
  store.history = history;
  const div = addMessage("assistant", txt);
  div.insertBefore(budgetCard({ numero: data.numero, empresa: parte.empresa, total: `${nFotos} fotos · firmado`, correo: data.correo, pdf: data.pdf, tipo: "Parte", driveUrl: data.drive }), div.querySelector(".replay"));
  if (data.encuesta) div.insertBefore(encuestaCard(data.encuesta, parte.telefono), div.querySelector(".replay"));
  setMode("idle");
  if (!diferido) speak(txt + (data.encuesta ? " Mándale al cliente la encuesta por WhatsApp." : ""));
}

// Encuesta de satisfacción: el técnico la manda por WhatsApp desde su móvil
function encuestaCard(enc, telefono) {
  const c = document.createElement("div");
  c.className = "budget encuesta";
  c.innerHTML = `<div class="b-title">⭐ Encuesta al cliente</div>
    <div class="enc-row">Móvil del cliente: <input class="enc-tel" type="tel" inputmode="tel" placeholder="600 000 000" value="${escapeHtml(telefono || "")}"></div>
    <button class="replay enc-btn">📲 Enviar por WhatsApp</button>`;
  const inp = c.querySelector(".enc-tel"), b = c.querySelector(".enc-btn");
  const upd = () => { b.disabled = !telWhatsApp(inp.value); };
  inp.oninput = upd; upd();
  b.onclick = () => {
    window.open(`https://wa.me/${telWhatsApp(inp.value)}?text=${encodeURIComponent(enc.texto)}`, "_blank");
    b.textContent = "✓ Abierto en WhatsApp";
  };
  return c;
}

// ---------- Cola de partes sin cobertura (IndexedDB) ----------
function colaDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("dan-cola", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("partes", { keyPath: "id", autoIncrement: true });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function colaOp(modo, fn) {
  const db = await colaDB();
  return new Promise((res, rej) => {
    const tx = db.transaction("partes", modo);
    const out = fn(tx.objectStore("partes"));
    tx.oncomplete = () => res(out?.result);
    tx.onerror = () => rej(tx.error);
  });
}
const colaGuardar = (body) => colaOp("readwrite", (st) => st.add({ body, ts: Date.now() }));
let colaEnviando = false;
async function colaEnviar() {
  if (colaEnviando || !store.token || !navigator.onLine || !("indexedDB" in window)) return;
  colaEnviando = true;
  try {
    const lista = await colaOp("readonly", (st) => st.getAll());
    for (const item of lista || []) {
      try {
        const data = await api("/api/parte", item.body);
        await colaOp("readwrite", (st) => st.delete(item.id));
        parteEnviado(data, item.body.parte, item.body.fotos.length, true);
      } catch (e) {
        if (e instanceof TypeError) break; // sigue sin conexión
        await colaOp("readwrite", (st) => st.delete(item.id));
        addMessage("assistant", `⚠️ Un parte guardado sin cobertura no se ha podido enviar: ${e.message}`, { error: true });
      }
    }
  } catch { /* sin IndexedDB */ } finally { colaEnviando = false; }
}
window.addEventListener("online", () => colaEnviar());

// ---------------- Cabecera ----------------
function paintVoice() { $("btnVoice").textContent = store.voice ? "🔊" : "🔇"; $("btnVoice").classList.toggle("off", !store.voice); }
$("btnVoice").onclick = () => { store.voice = !store.voice; if (!store.voice) stopSpeaking(); paintVoice(); };
$("btnNew").onclick = () => { stopSpeaking(); conversa = false; history = []; store.history = history; renderHistory(); };
$("btnLogout").onclick = () => logout();

// ---------------- Acceso ----------------
function logout() {
  store.token = null; barraUsuario = null; localStorage.removeItem("dan_barra"); localStorage.removeItem("dan_idioma");
  stopSpeaking();
  $("btnStats").classList.add("hidden");
  $("btnAverias").classList.add("hidden");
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
    colaEnviar();
    cargarAverias(new URLSearchParams(location.search).has("averias"));
    $("ceoSpotify").classList.toggle("hidden", !s.spotify);
    if (s.admin) api("/api/correo/estado", {}).then((st) => { if (st.cuentas?.length) $("ceoCorreoConectar").innerHTML = `✅ <span>Correo conectado (${escF(st.cuentas[0])})</span>`; }).catch(() => {});
    const qs = new URLSearchParams(location.search).get("spotify");
    if (qs) { window.history.replaceState(null, "", "/"); addMessage("assistant", qs === "ok" ? "🎵 Spotify conectado. Solo tú lo puedes usar. Prueba: «pon a Estopa» o «pon una lista de rock». Ten la app de Spotify abierta en el móvil." : qs === "cancelado" ? "🎵 Has cancelado la conexión de Spotify." : "⚠️ No se ha podido conectar Spotify (" + qs + "). Vuelve a probar desde 👑 → Mi Spotify.", { error: qs !== "ok" && qs !== "cancelado" }); }
    const qc = new URLSearchParams(location.search).get("correo");
    if (qc) {
      window.history.replaceState(null, "", "/");
      addMessage("assistant", qc === "ok" ? "📧 Correo conectado. Solo tú lo puedes consultar. Pregúntame cuando quieras: «¿hay algo importante en el correo?». Los avisos de Carolina los leeré de ahí, sin reenvíos." : qc === "cancelado" ? "📧 Has cancelado la conexión del correo." : "⚠️ No se ha podido conectar el correo (" + qc + "). Vuelve a probar desde 👑 → Conectar mi correo.", { error: qc !== "ok" && qc !== "cancelado" });
    }
    if (new URLSearchParams(location.search).has("leads") && s.carolina) { abrirLeads(); window.history.replaceState(null, "", "/"); }
    if (new URLSearchParams(location.search).has("averias")) { $("averiasPanel").classList.remove("hidden"); window.history.replaceState(null, "", "/"); }
    renovarPush();
    if (store.conduccion) arrancarConduccion(true);
    $("btnStats").classList.toggle("hidden", !s.admin);
    $("btnCarolina").classList.toggle("hidden", !s.carolina);
    fichRol = { ficha: !!s.ficha, oficina: !!s.fichajes_oficina };
    fichRol.dueno = !!s.admin && !s.ficha; // el dueño no es empleado: sin portal, supervisa desde 👑
    $("btnPortal").classList.toggle("hidden", fichRol.dueno);
    perfilRol = { admin: !!s.admin, carolina: !!s.carolina, puesto: s.puesto || "" };
    // Nombre y puesto arriba, p. ej. «Mireya / Planner»
    $("userName").innerHTML = `${escapeHtml(store.name || "")}${s.puesto_nombre ? `<span class="puesto"> / ${escapeHtml(s.puesto_nombre)}</span>` : ""}`;
    if (s.idioma && window.DAN_I18N && s.idioma !== window.DAN_I18N.idioma) window.DAN_I18N.poner(s.idioma, false);
    if ("barra" in s) { barraUsuario = s.barra; localStorage.setItem("dan_barra", JSON.stringify(s.barra)); }
    actualizarVolver(); pintarBarra();
    refrescarPortal();
    if (new URLSearchParams(location.search).has("cae") && fichRol.oficina) { window.history.replaceState(null, "", "/"); abrirCAE("resumen"); }
    if (new URLSearchParams(location.search).has("gastos")) { const eq = new URLSearchParams(location.search).get("gastos") === "equipo" && fichRol.oficina; window.history.replaceState(null, "", "/"); if (eq || !fichRol.dueno) abrirGastos(eq || fichRol.dueno ? "equipo" : "mio"); }
    if (new URLSearchParams(location.search).has("legal") && fichRol.oficina) { window.history.replaceState(null, "", "/"); abrirLegal(); }
    const qr = new URLSearchParams(location.search).get("rrhh");
    if (qr) { window.history.replaceState(null, "", "/"); abrirRRHH(qr === "pendientes" && fichRol.oficina ? "pendientes" : "mio"); }
    const qf = new URLSearchParams(location.search).get("fichar");
    if (qf && fichRol.ficha) { window.history.replaceState(null, "", "/"); abrirFichajes({ fichar: qf === "salida" ? "salida" : "entrada" }); }
    badgeCarolina();
  } catch {}
}

if (store.token) start(); else logout();
if ("speechSynthesis" in window) speechSynthesis.getVoices();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

// ---------------- Modo conducción (manos libres) ----------------
// Se activa con el botón 🚐 y se queda guardado: la próxima vez que se abra DAN (por ejemplo con
// "Ok Google, abre DAN") arranca ya en este modo, dice "Te escucho" y abre el micrófono solo.
// Después de cada respuesta el micrófono se vuelve a abrir; si nadie habla en 8 segundos, se cierra.
// Si el móvil no deja abrir audio/micrófono sin un toque (iPhone), el botón HABLAR ocupa media pantalla.
function pintarConduccion() {
  document.body.classList.toggle("conduccion", store.conduccion);
  $("btnConduccion").classList.toggle("on", store.conduccion);
}
async function arrancarConduccion(auto) {
  pintarConduccion();
  if (!store.conduccion) return;
  if (!store.voice) { store.voice = true; paintVoice(); }
  $("condTexto").textContent = "Te escucho. Di por ejemplo: «¿Qué averías hay pendientes?»";
  let arrancado = false;
  const marca = setTimeout(() => { if (!arrancado && mode === "idle") { $("condHablar").classList.add("pulso"); $("condTexto").textContent = "Toca HABLAR para empezar. A partir de ahí, todo por voz."; } }, 3500);
  const obs = new MutationObserver(() => { if (/speaking|listening/.test(stage.className)) { arrancado = true; clearTimeout(marca); $("condHablar").classList.remove("pulso"); obs.disconnect(); } });
  obs.observe(stage, { attributes: true, attributeFilter: ["class"] });
  speak("Modo conducción. Te escucho.");
}
$("btnConduccion").onclick = () => { store.conduccion = !store.conduccion; if (store.conduccion) arrancarConduccion(false); else { releaseMic(); pintarConduccion(); } };
$("condSalir").onclick = () => { store.conduccion = false; releaseMic(); pintarConduccion(); };
$("condHablar").onclick = () => {
  $("condHablar").classList.remove("pulso");
  if (mode === "speaking") { stopSpeaking(); startListening(true); return; }
  startListening(false);
};
$("condAverias").onclick = () => send("¿Qué averías hay pendientes?");
$("condAgenda").onclick = () => send("¿Qué tengo hoy?");
window.DAN_OK = true; document.getElementById("danArranque")?.remove();

// 🧠 Consulta difícil: la próxima pregunta la contesta el modelo potente (Sonnet)
$("btnDificil").onclick = () => { modoDificil = !modoDificil; $("btnDificil").classList.toggle("on", modoDificil); if (modoDificil) textInput.focus(); };
