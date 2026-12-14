// Parte de servicio posventa de ASSA ABLOY: se rellena sobre su PDF original (fondo blanco)
// con las mismas posiciones que el papel. Las fotos van como anexo en páginas aparte.
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { PLANTILLA_ASSA_ABLOY } from "./plantillas/assa-abloy.js";

const WINANSI_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
const clean = (s) => String(s ?? "").replace(/[\r\t]/g, " ").replace(/[^\n\x20-\x7E\xA0-\xFF]/g, (ch) => (WINANSI_EXTRA.includes(ch) ? ch : "?"));
const b64bytes = (b64) => Uint8Array.from(atob(String(b64).replace(/^data:[^,]+,/, "")), (c) => c.charCodeAt(0));
const fmtNum = (n) => String(n).replace(".", ",");
function wrap(text, font, size, maxW) {
  const out = [];
  for (const para of clean(text).split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/)) {
      const t = line ? line + " " + word : word;
      if (font.widthOfTextAtSize(t, size) <= maxW) line = t;
      else { if (line) out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}
async function imagen(doc, b64) {
  const bytes = b64bytes(b64);
  try { return await doc.embedPng(bytes); } catch { /* no es PNG */ }
  try { return await doc.embedJpg(bytes); } catch { return null; }
}
function encajar(pg, img, x, y, maxW, maxH) {
  const k = Math.min(maxW / img.width, maxH / img.height);
  const w = img.width * k, h = img.height * k;
  pg.drawImage(img, { x: x + (maxW - w) / 2, y: y + (maxH - h) / 2, width: w, height: h });
}

// Posiciones en puntos medidas desde ARRIBA de la página (H - top = y de pdf-lib)
export async function generarParteAssaPDF({ parte, numero, fecha, fotos, firma, firmasTecnicos = [], sello }) {
  const doc = await PDFDocument.load(b64bytes(PLANTILLA_ASSA_ABLOY));
  doc.setTitle(`Parte de servicio posventa ASSA ABLOY ${numero}`);
  doc.setCreator("D.A.N.");
  const F = await doc.embedFont(StandardFonts.Helvetica);
  const INK = rgb(0.1, 0.18, 0.56);
  const pg = doc.getPages()[0];
  const { width: W, height: H } = pg.getSize();
  const v = (s, x, top, size = 9.5, maxW = 0) => {
    s = clean(s);
    while (maxW && size > 6 && F.widthOfTextAtSize(s, size) > maxW) size -= 0.5;
    pg.drawText(s, { x, y: H - top, size, font: F, color: INK });
  };
  const aspa = (x, topCentro) => {
    const y = H - topCentro;
    pg.drawLine({ start: { x: x, y: y - 3.6 }, end: { x: x + 7.2, y: y + 3.6 }, thickness: 1.4, color: INK });
    pg.drawLine({ start: { x: x, y: y + 3.6 }, end: { x: x + 7.2, y: y - 3.6 }, thickness: 1.4, color: INK });
  };

  // Cabecera
  v(parte.fecha_intervencion || fecha.slice(0, 10), 165, 131.5);
  const ref = String(parte.numero_referencia || "").trim();
  if (ref) v(`${ref}${parte.tipo_numero ? ` (${String(parte.tipo_numero).toLowerCase()})` : ""}`, 212, 162.5, 10, 160);
  const estados = { "No usar": 149.5, "Operativo": 162.5, "En perfecto estado": 175.5 };
  if (estados[parte.estado_producto]) aspa(430.5, estados[parte.estado_producto]);

  // Cliente
  v(parte.cliente, 120, 207.5, 9.5, 270);
  v(parte.direccion_servicio, 120, 223, 9.5, 270);
  v(parte.localidad, 120, 238.5, 9.5, 140);
  v(parte.contacto, 126, 254, 9.5, 134);
  v(parte.provincia, 318, 238.5, 9.5, 72);
  v(parte.telefono, 318, 254, 9.5, 72);

  // Equipo
  v(parte.ref_equipo, 165, 276.5, 9, 165); v(parte.modelo, 165, 290, 9, 165);
  v(parte.numero_pedido, 398, 276.5, 9, 135); v(parte.numero_serie, 398, 290, 9, 135);

  // Descripción de los trabajos (5 líneas; si no cabe, letra más pequeña)
  const desc = [parte.averia && parte.averia !== parte.trabajo_realizado ? parte.averia : "", parte.trabajo_realizado].filter(Boolean).join(" ");
  let size = 9.5, lineas = wrap(desc, F, size, 468);
  while (lineas.length > 5 && size > 6.5) { size -= 0.5; lineas = wrap(desc, F, size, 468); }
  lineas.slice(0, Math.floor(60 / (size + 3))).forEach((l, i) => v(l, 64, 331 + i * (size + 3), size));

  // Material (6 filas)
  const filas = [445, 461, 477.5, 493.5, 509.5, 525.5];
  const origenX = { Cliente: 410, Stock: 459, Otros: 509 };
  (parte.materiales || []).slice(0, 6).forEach((m, i) => {
    const t = filas[i];
    v(m.referencia || "", 61, t, 8, 96);
    v(m.cantidad || "", 164, t, 8, 50);
    v(m.descripcion || "", 220, t, 8, 168);
    if (origenX[m.origen]) aspa(origenX[m.origen], t - 3);
  });
  if ((parte.materiales || []).length > 6) v(`(+${parte.materiales.length - 6} materiales más: ver observaciones)`, 220, 541, 7);

  // Elevador, horas, desplazamiento, técnicos
  if (parte.elevador === "Sí") aspa(178, 561);
  if (parte.elevador === "No") aspa(239, 561);
  v(fmtNum(parte.horas_por_tecnico) + (parte.tecnicos.length > 1 ? " h por técnico" : ""), 165, 580.5, 9.5, 85);
  v(parte.desplazamiento || "", 165, 596.5, 9.5, 85);
  const t1 = parte.tecnicos[0] || "", t2 = parte.tecnicos.slice(1).join(", ");
  const filasTec = [[t1, 580.5], [t2, 596.5]];
  for (let i = 0; i < 2; i++) {
    const [nombre, top] = filasTec[i];
    if (!nombre) continue;
    v(nombre, 392, top, 9.5, 80);
    const firmaT = firmasTecnicos[i];
    if (firmaT) {
      const img = await imagen(doc, firmaT);
      if (img) {
        const x0 = Math.min(392 + F.widthOfTextAtSize(clean(nombre), 9.5) + 6, 480);
        encajar(pg, img, x0, H - top - 6, 536 - x0, 17);
      }
    }
  }

  // Observaciones del técnico
  let obs = String(parte.observaciones || "");
  if ((parte.materiales || []).length > 6) obs += (obs ? "\n" : "") + "Material adicional: " + parte.materiales.slice(6).map((m) => `${m.cantidad} x ${m.descripcion}${m.referencia ? ` (${m.referencia})` : ""}`).join("; ");
  wrap(obs, F, 9, 470).slice(0, 5).forEach((l, i) => v(l, 64, 637 + i * 12, 9));

  // VºBº cliente y sello
  if (firma?.png) { const img = await imagen(doc, firma.png); if (img) encajar(pg, img, 62, H - 772, 150, 48); }
  if (sello) { const img = await imagen(doc, sello); if (img) encajar(pg, img, 218, H - 775, 105, 58); }
  pg.drawText(clean(`${firma?.nombre || ""}${firma?.fecha ? " · " + firma.fecha : ""}`), { x: 60, y: H - 776.5, size: 6.5, font: F, color: INK });
  // Referencia interna, pequeña, fuera de las casillas
  pg.drawText(clean(`Ref. DAN ${numero}`), { x: W - 40 - F.widthOfTextAtSize(clean(`Ref. DAN ${numero}`), 6), y: H - 92, size: 6, font: F, color: rgb(0.45, 0.45, 0.45) });

  // Anexo fotográfico: 2 fotos por página
  const fotosOk = [];
  for (const f of fotos || []) { const img = await imagen(doc, f); if (img) fotosOk.push(img); }
  const total = Math.ceil(fotosOk.length / 2);
  for (let i = 0; i < fotosOk.length; i += 2) {
    const p = doc.addPage([W, H]);
    p.drawText(clean("ASSA ABLOY · Parte de servicio posventa · Anexo fotográfico"), { x: 50, y: H - 50, size: 11, font: F });
    p.drawText(clean(`${parte.cliente} (${parte.localidad}) · ${parte.fecha_intervencion || fecha.slice(0, 10)} · Técnicos: ${parte.tecnicos.join(", ")} · Ref. DAN ${numero} · ${i / 2 + 1}/${total}`), { x: 50, y: H - 66, size: 8, font: F, color: rgb(0.3, 0.3, 0.3) });
    let top = 85;
    for (const img of fotosOk.slice(i, i + 2)) {
      const k = Math.min((W - 100) / img.width, 340 / img.height);
      const w = img.width * k, h = img.height * k;
      p.drawImage(img, { x: (W - w) / 2, y: H - top - h, width: w, height: h });
      top += 360;
    }
  }
  return await doc.save();
}
