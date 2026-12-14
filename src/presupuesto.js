import { copiaDocumentos } from "./correo.js";
import { enviarEmail, hayCorreo } from "./correo.js";
// Presupuestos: cálculo (siempre en código, en céntimos), PDF y envío a revisión por correo.
import { PDFDocument, StandardFonts, rgb, degrees } from "pdf-lib";
import { EMPRESAS } from "./empresas.js";
import { guardarEnDrive } from "./drive.js";

const IVA = 21;

// ---------- Herramienta que usa DAN ----------

export const TOOL_PRESUPUESTO = {
  name: "crear_presupuesto",
  description:
    "Genera el PDF de un presupuesto de DOTICS o NANS y lo envía por correo a la oficina para su revisión (nunca al cliente). " +
    "Úsala SOLO cuando el técnico haya confirmado expresamente el resumen de partidas, cantidades, precios y descuentos. " +
    "Los totales los calcula el sistema: no los calcules tú.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["empresa", "titulo", "cliente", "capitulos", "observaciones", "plazo", "solo_stel"],
    properties: {
      solo_stel: { type: "boolean", description: "true SOLO si piden un PRT (presupuesto de trabajo de STEL) de DOTICS: se crea únicamente en STEL, sin PDF ni correo de DAN. false para un presupuesto normal de DAN." },
      empresa: { type: "string", enum: ["DOTICS", "NANS"], description: "Empresa que emite el presupuesto. Pregunta al técnico si no está claro." },
      titulo: { type: "string", description: "Título breve del trabajo, ej. 'ITV ZAMUDIO - GUILLOTINA'." },
      cliente: {
        type: "object",
        additionalProperties: false,
        required: ["nombre", "cif", "direccion", "cp_poblacion", "telefono", "email"],
        properties: {
          nombre: { type: "string" },
          cif: { type: "string", description: "Vacío si no se sabe." },
          direccion: { type: "string", description: "Vacío si no se sabe." },
          cp_poblacion: { type: "string", description: "Código postal, población y provincia. Vacío si no se sabe." },
          telefono: { type: "string", description: "Vacío si no se sabe." },
          email: { type: "string", description: "Vacío si no se sabe." },
        },
      },
      capitulos: {
        type: "array",
        description: "Grupos de partidas (ej. 'GUILLOTINA ENTRADA'). Si no hay grupos, un único capítulo con nombre vacío.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["grupo", "nombre", "partidas"],
          properties: {
            grupo: { type: "string", description: "Solo NANS: obra o zona a la que pertenece el capítulo (ej. 'Obra de impermeabilización de la entrada principal'). Vacío si no hay." },
            nombre: { type: "string" },
            partidas: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["ref", "descripcion", "unidad", "precio", "dto", "uds"],
                properties: {
                  ref: { type: "string", description: "Referencia/código del artículo si el técnico la da; vacío si no." },
                  descripcion: { type: "string" },
                  unidad: { type: "string", description: "Unidad de medida: ud, m, m2, ml, h... ('ud' si no se indica)." },
                  precio: { type: ["number", "null"], description: "Precio unitario sin IVA en euros, tal cual lo dio el técnico. null si no lo ha dado (saldrá como pendiente)." },
                  dto: { type: "number", description: "Descuento en %, 0 si no hay." },
                  uds: { type: "number", description: "Unidades (pueden ser horas o metros)." },
                },
              },
            },
          },
        },
      },
      observaciones: { type: "string", description: "Notas para el pie del presupuesto. Vacío si no hay." },
      plazo: { type: "string", description: "Plazo de ejecución si el técnico lo indica (ej. 'aproximadamente 3 semanas'). Vacío si no." },
    },
  },
};

// ---------- Cálculo ----------

const cents = (n) => Math.round(Number(n) * 100);

export function calcular(input) {
  let baseC = 0;
  let pendientes = 0;
  const capitulos = (input.capitulos || []).map((cap) => {
    let capC = 0;
    const partidas = (cap.partidas || []).map((p) => {
      const uds = Number(p.uds) || 0;
      const dto = Math.min(100, Math.max(0, Number(p.dto) || 0));
      if (p.precio === null || p.precio === undefined || p.precio === "" || isNaN(Number(p.precio))) {
        pendientes++;
        return { ...p, uds, dto, precio: null, subtotalC: null };
      }
      const subtotalC = Math.round((cents(p.precio) * uds * (100 - dto)) / 100);
      capC += subtotalC;
      return { ...p, uds, dto, precio: Number(p.precio), subtotalC };
    });
    baseC += capC;
    return { grupo: cap.grupo || "", nombre: cap.nombre || "", partidas, subtotalC: capC };
  });
  const ivaC = Math.round((baseC * IVA) / 100);
  return { capitulos, baseC, ivaC, totalC: baseC + ivaC, pendientes, iva: IVA };
}

export function eur(c) {
  const neg = c < 0;
  const abs = Math.abs(c);
  const ent = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${neg ? "-" : ""}${ent},${String(abs % 100).padStart(2, "0")}`;
}
export const num2 = (n) => eur(Math.round(Number(n) * 100));

// ---------- Numeración ----------

export async function siguienteNumero(env, empresa) {
  const pref = EMPRESAS[empresa].prefijo;
  if (!env.DAN_KV) {
    const d = new Date();
    return pref + d.toISOString().slice(2, 16).replace(/[-T:]/g, "");
  }
  const key = `contador:${empresa}`;
  const n = (parseInt(await env.DAN_KV.get(key), 10) || 0) + 1;
  await env.DAN_KV.put(key, String(n));
  return pref + String(n).padStart(4, "0");
}

// ---------- PDF ----------

// Helvetica estándar solo tiene caracteres europeos (WinAnsi): limpiamos el resto
const WINANSI_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
export function clean(s) {
  return String(s ?? "")
    .replace(/[\r\t]/g, " ")
    .replace(/[^\n\x20-\x7E\xA0-\xFF]/g, (ch) => (WINANSI_EXTRA.includes(ch) ? ch : ch === "→" ? "->" : "?"));
}

export function wrap(text, font, size, maxW) {
  const out = [];
  for (const para of clean(text).split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/)) {
      const t = line ? line + " " + word : word;
      if (font.widthOfTextAtSize(t, size) <= maxW) line = t;
      else {
        if (line) out.push(line);
        line = word;
        while (font.widthOfTextAtSize(line, size) > maxW && line.length > 1) {
          let k = line.length - 1;
          while (k > 1 && font.widthOfTextAtSize(line.slice(0, k), size) > maxW) k--;
          out.push(line.slice(0, k));
          line = line.slice(k);
        }
      }
    }
    out.push(line);
  }
  return out;
}

export async function generarPDF(args) {
  return EMPRESAS[args.empresa].formato === "obra" ? generarPDFObra(args) : generarPDFStelorder(args);
}

async function generarPDFStelorder({ empresa, numero, fecha, input, calc }) {
  const E = EMPRESAS[empresa];
  const doc = await PDFDocument.create();
  doc.setTitle(`Presupuesto ${numero}`);
  doc.setAuthor(E.razonSocial);
  doc.setCreator("D.A.N.");
  const F = await doc.embedFont(StandardFonts.Helvetica);
  const B = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = E.logoPng ? await doc.embedPng(Uint8Array.from(atob(E.logoPng), (c) => c.charCodeAt(0))) : null;
  const C = rgb(...E.color);
  const GREY = rgb(0.35, 0.35, 0.35);
  const LINE = rgb(0.8, 0.8, 0.8);
  const W = 595.28, H = 841.89, ML = 50, MR = W - 40;
  const pages = [];

  const text = (pg, s, x, y, o = {}) => {
    const f = o.bold ? B : F, size = o.size || 8;
    s = clean(s);
    if (o.align === "right") x -= f.widthOfTextAtSize(s, size);
    pg.drawText(s, { x, y, size, font: f, color: o.color || rgb(0, 0, 0) });
  };

  function header(pg) {
    let y = H - 40;
    if (logo) {
      const w = 140, h = (logo.height / logo.width) * w;
      pg.drawImage(logo, { x: ML, y: y - h + 6, width: w, height: h });
    } else text(pg, E.nombreComercial, ML, y - 20, { bold: true, size: 20, color: C });
    const x1 = 260, x2 = 430;
    pg.drawLine({ start: { x: x1 - 8, y: y + 6 }, end: { x: x1 - 8, y: y - 50 }, thickness: 1, color: C });
    pg.drawLine({ start: { x: x2 - 8, y: y + 6 }, end: { x: x2 - 8, y: y - 50 }, thickness: 1, color: C });
    let yy = y;
    for (const l of [...wrap(`${E.razonSocial} (${E.nombreComercial})`, F, 6.5, 160), E.direccion, E.cpPoblacion, E.cif]) {
      text(pg, l, x1, yy, { size: 6.5 }); yy -= 9;
    }
    yy = y;
    for (const l of [E.email, E.web, `Telf.: ${E.telefono}`]) { text(pg, l, x2, yy, { size: 6.5 }); yy -= 9; }
    // Registro mercantil en vertical, margen izquierdo
    if (E.registro) pg.drawText(clean(E.registro), { x: 22, y: 250, size: 5.5, font: F, color: GREY, rotate: degrees(90) });
  }

  function footer(pg, i, total) {
    const lines = wrap(E.rgpd, F, 5.5, MR - ML - 10);
    let y = 70;
    pg.drawRectangle({ x: ML, y: 32, width: MR - ML, height: 46, borderColor: GREY, borderWidth: 0.5 });
    for (const l of lines) { text(pg, l, ML + 5, y, { size: 5.5 }); y -= 7; }
    pg.drawLine({ start: { x: ML, y: 28 }, end: { x: MR, y: 28 }, thickness: 1, color: C });
    text(pg, `${numero} (${fecha})`, MR, 20, { size: 6, align: "right", color: GREY });
    text(pg, `${i} / ${total}`, MR, 12, { size: 7, align: "right" });
  }

  const COLS = { ref: ML, nom: ML + 62, precio: 395, dto: 432, uds: 462, sub: 510, imp: MR };
  function tableHead(pg, y) {
    const o = { bold: true, size: 7.5, color: C };
    text(pg, "REF.", COLS.ref, y, o);
    text(pg, "NOMBRE", COLS.nom, y, o);
    text(pg, "PRECIO", COLS.precio, y, { ...o, align: "right" });
    text(pg, "DTO.", COLS.dto, y, { ...o, align: "right" });
    text(pg, "UDS.", COLS.uds, y, { ...o, align: "right" });
    text(pg, "SUBTOTAL", COLS.sub, y, { ...o, align: "right" });
    text(pg, "IMP.", COLS.imp, y, { ...o, align: "right" });
    pg.drawLine({ start: { x: ML, y: y - 5 }, end: { x: MR, y: y - 5 }, thickness: 0.8, color: C });
    return y - 18;
  }

  const BOTTOM = 100;
  let pg = doc.addPage([W, H]);
  pages.push(pg);
  header(pg);
  let y = H - 130;
  text(pg, "PRESUPUESTO DE TRABAJO", W / 2 + 10, y, { bold: true, size: 15 });
  // centrar título
  pg = pages[0];
  y -= 16;
  for (const l of wrap(input.titulo || "", F, 9, 300)) { text(pg, l, W / 2 + 10, y, { size: 9 }); y -= 11; }

  // Recentrar: dibujamos de nuevo centrado (pdf-lib no centra solo)
  // (sencillo: el bloque de título se alinea a la derecha del logo como en Stelorder)

  y -= 14;
  const xc = 300;
  text(pg, "DATOS DE PRESUPUESTO DE TRABAJO", ML, y, { bold: true, size: 7.5, color: C });
  text(pg, "DATOS DEL CLIENTE", xc, y, { bold: true, size: 7.5, color: C });
  pg.drawLine({ start: { x: ML, y: y - 4 }, end: { x: ML + 180, y: y - 4 }, thickness: 0.5, color: LINE });
  pg.drawLine({ start: { x: xc, y: y - 4 }, end: { x: xc + 180, y: y - 4 }, thickness: 0.5, color: LINE });
  pg.drawLine({ start: { x: xc - 12, y: y + 6 }, end: { x: xc - 12, y: y - 70 }, thickness: 1, color: C });
  let yl = y - 16, yr = y - 16;
  const kv = (k, v, bold = true) => { text(pg, k, ML, yl, { size: 8 }); text(pg, v, ML + F.widthOfTextAtSize(k, 8) + 3, yl, { size: 8, bold }); yl -= 10; };
  kv("Número:", numero);
  kv("Fecha:", fecha);
  kv("Forma de pago:", E.formaPago);
  if (E.iban) { text(pg, E.iban, ML, yl, { size: 8, bold: true }); yl -= 10; }
  if (E.bic) kv("Bic:", E.bic);
  const cl = input.cliente || {};
  for (const l of wrap(cl.nombre || "[CLIENTE PENDIENTE]", B, 8, 250)) { text(pg, l, xc, yr, { size: 8, bold: true }); yr -= 10; }
  for (const v of [cl.cif, cl.direccion, cl.cp_poblacion, cl.telefono && `Telf.: ${cl.telefono}`, cl.email]) {
    if (v) for (const l of wrap(v, F, 8, 250)) { text(pg, l, xc, yr, { size: 8 }); yr -= 10; }
  }
  y = Math.min(yl, yr) - 18;
  y = tableHead(pg, y);

  const newPage = () => {
    pg = doc.addPage([W, H]);
    pages.push(pg);
    header(pg);
    y = tableHead(pg, H - 120);
  };

  for (const cap of calc.capitulos) {
    if (cap.nombre) {
      if (y < BOTTOM + 40) newPage();
      text(pg, cap.nombre, ML, y, { bold: true, size: 8.5, color: C }); y -= 10;
      text(pg, `Subtotal: ${eur(cap.subtotalC)}`, ML, y, { bold: true, size: 7.5 }); y -= 14;
    }
    for (const p of cap.partidas) {
      const nameLines = wrap(p.descripcion, F, 8, COLS.precio - 40 - COLS.nom);
      const refLines = wrap(p.ref || "", F, 7.5, 60);
      const h = Math.max(nameLines.length, refLines.length, 1) * 9.5 + 6;
      if (y - h < BOTTOM) newPage();
      refLines.forEach((l, i) => text(pg, l, COLS.ref, y - i * 9.5, { size: 7.5 }));
      nameLines.forEach((l, i) => text(pg, l, COLS.nom, y - i * 9.5, { size: 8 }));
      const pend = p.precio === null;
      text(pg, pend ? "[PENDIENTE]" : num2(p.precio), COLS.precio, y, { size: 8, align: "right", bold: pend, color: pend ? rgb(0.8, 0, 0) : undefined });
      text(pg, `${num2(p.dto)}%`, COLS.dto, y, { size: 8, align: "right" });
      text(pg, num2(p.uds), COLS.uds, y, { size: 8, align: "right" });
      text(pg, pend ? "-" : eur(p.subtotalC), COLS.sub, y, { size: 8, align: "right" });
      text(pg, `IVA ${num2(calc.iva)}%`, COLS.imp, y, { size: 7.5, align: "right" });
      y -= h - 6;
      pg.drawLine({ start: { x: ML, y: y }, end: { x: MR, y: y }, thickness: 0.4, color: LINE });
      y -= 10;
    }
  }

  // Observaciones
  if (input.observaciones) {
    const lines = wrap(input.observaciones, F, 8, MR - ML);
    if (y - lines.length * 10 - 20 < BOTTOM) newPage();
    y -= 4;
    text(pg, "OBSERVACIONES", ML, y, { bold: true, size: 7.5, color: C }); y -= 11;
    for (const l of lines) { text(pg, l, ML, y, { size: 8 }); y -= 10; }
    y -= 6;
  }

  // Totales
  if (y < BOTTOM + 80) newPage();
  const tx = 360;
  y -= 6;
  text(pg, "BASE", tx, y, { bold: true, size: 8, color: C });
  text(pg, `${eur(calc.baseC)} €`, MR, y, { size: 8, align: "right", color: C });
  pg.drawLine({ start: { x: tx, y: y - 5 }, end: { x: MR, y: y - 5 }, thickness: 0.5, color: LINE });
  y -= 17;
  text(pg, eur(calc.baseC), tx, y, { size: 8 });
  text(pg, `IVA ${num2(calc.iva)}%`, tx + 80, y, { size: 8 });
  text(pg, eur(calc.ivaC), MR, y, { size: 8, align: "right" });
  pg.drawLine({ start: { x: tx, y: y - 5 }, end: { x: MR, y: y - 5 }, thickness: 0.5, color: LINE });
  y -= 17;
  text(pg, "TOTAL", tx, y, { bold: true, size: 9, color: C });
  text(pg, `${eur(calc.totalC)} €`, MR, y, { bold: true, size: 10, align: "right" });
  if (calc.pendientes) {
    y -= 16;
    text(pg, `PROVISIONAL: faltan ${calc.pendientes} precio(s) por completar`, MR, y, { bold: true, size: 8, align: "right", color: rgb(0.8, 0, 0) });
  }

  pages.forEach((p, i) => footer(p, i + 1, pages.length));
  return await doc.save();
}

// Formato de obra (NANS): código jerárquico, Ud, Cantidad, Precio, Total, resumen y condiciones. Sin IVA.
async function generarPDFObra({ empresa, numero, fecha, input, calc }) {
  const E = EMPRESAS[empresa];
  const doc = await PDFDocument.create();
  doc.setTitle(`Presupuesto ${numero}`);
  doc.setAuthor(E.razonSocial);
  doc.setCreator("D.A.N.");
  const F = await doc.embedFont(StandardFonts.Helvetica);
  const B = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = E.logoPng ? await doc.embedPng(Uint8Array.from(atob(E.logoPng), (c) => c.charCodeAt(0))) : null;
  const GOLD = rgb(...E.color);
  const LIGHT = rgb(0.98, 0.95, 0.88);
  const BLACK = rgb(0, 0, 0);
  const W = 595.28, H = 841.89, ML = 40, MR = W - 40, BOTTOM = 70;
  const pages = [];
  const text = (pg, s, x, y, o = {}) => {
    const f = o.bold ? B : F, size = o.size || 8;
    s = clean(s);
    if (o.align === "right") x -= f.widthOfTextAtSize(s, size);
    if (o.align === "center") x -= f.widthOfTextAtSize(s, size) / 2;
    pg.drawText(s, { x, y, size, font: f, color: o.color || BLACK });
  };
  const band = (pg) => {
    pg.drawRectangle({ x: 0, y: H - 10, width: W, height: 10, color: GOLD });
    pg.drawRectangle({ x: 0, y: H - 16, width: W, height: 6, color: BLACK });
  };
  const footer = (pg, i) => {
    pg.drawLine({ start: { x: ML, y: 40 }, end: { x: MR, y: 40 }, thickness: 0.5, color: rgb(0.6, 0.6, 0.6) });
    text(pg, `${E.razonSocial} · CIF ${E.cif}${E.email ? " · " + E.email : ""}`, ML, 30, { size: 6.5 });
    text(pg, `Página ${i}`, MR, 30, { size: 6.5, align: "right" });
  };
  const smallHeader = (pg) => {
    band(pg);
    if (logo) pg.drawImage(logo, { x: ML, y: H - 70, width: 40, height: 40 });
    text(pg, `PRESUPUESTO · ${input.titulo || ""}`.slice(0, 90), MR, H - 40, { bold: true, size: 7.5, align: "right" });
    pg.drawLine({ start: { x: ML, y: H - 76 }, end: { x: MR, y: H - 76 }, thickness: 0.5, color: rgb(0.6, 0.6, 0.6) });
  };

  // --- Página 1: cabecera grande
  let pg = doc.addPage([W, H]);
  pages.push(pg);
  band(pg);
  if (logo) pg.drawImage(logo, { x: ML + 10, y: H - 150, width: 120, height: 120 });
  let y = H - 55;
  text(pg, "PRESUPUESTO", MR, y, { bold: true, size: 18, align: "right" }); y -= 14;
  text(pg, E.razonSocial, MR, y, { bold: true, size: 8, align: "right" }); y -= 10;
  for (const l of [`CIF: ${E.cif}`, E.direccion, E.cpPoblacion, E.email, E.telefono && `Tel.: ${E.telefono}`].filter(Boolean)) {
    text(pg, l, MR, y, { size: 7.5, align: "right" }); y -= 10;
  }

  // Caja de datos del cliente
  const cl = input.cliente || {};
  y = H - 175;
  const boxH = 70;
  pg.drawRectangle({ x: ML, y: y - boxH, width: MR - ML, height: boxH, color: LIGHT, borderColor: GOLD, borderWidth: 0.8 });
  const rows = [
    ["CLIENTE", cl.nombre || "[Cliente pendiente]", "FECHA", fecha],
    ["NIF", cl.cif || "", "REFERENCIA", numero],
    ["DIRECCIÓN", cl.direccion || "", "CONTACTO", cl.telefono || cl.email || "[Persona de contacto]"],
    ["POBLACIÓN", cl.cp_poblacion || "", "", ""],
  ];
  let ry = y - 14;
  for (const [k1, v1, k2, v2] of rows) {
    text(pg, k1, ML + 6, ry, { bold: true, size: 7.5 });
    text(pg, wrap(v1, F, 7.5, 210)[0] || "", ML + 70, ry, { size: 7.5 });
    if (k2) { text(pg, k2, ML + 300, ry, { bold: true, size: 7.5 }); text(pg, v2, ML + 370, ry, { size: 7.5 }); }
    pg.drawLine({ start: { x: ML, y: ry - 5 }, end: { x: MR, y: ry - 5 }, thickness: 0.3, color: GOLD });
    ry -= 16;
  }
  y = y - boxH - 22;
  text(pg, E.tituloTabla || "PRESUPUESTO", ML, y, { bold: true, size: 9 });
  y -= 14;

  const X = { cod: ML + 4, desc: ML + 50, ud: 345, cant: 400, precio: 470, total: MR - 4 };
  const DESC_W = X.ud - X.desc - 10;
  const tableHead = () => {
    pg.drawRectangle({ x: ML, y: y - 6, width: MR - ML, height: 16, color: BLACK });
    const o = { bold: true, size: 7, color: rgb(1, 1, 1) };
    text(pg, "Código", X.cod, y, o); text(pg, "Descripción", X.desc, y, o); text(pg, "Ud", X.ud, y, o);
    text(pg, "Cantidad", X.cant, y, { ...o, align: "right" }); text(pg, "Precio (€)", X.precio, y, { ...o, align: "right" });
    text(pg, "Total (€)", X.total, y, { ...o, align: "right" });
    y -= 20;
  };
  const newPage = () => {
    pg = doc.addPage([W, H]); pages.push(pg); smallHeader(pg); y = H - 100; tableHead();
  };
  tableHead();

  // Agrupar por "grupo" (A, B...) y numerar capítulos 01, 02... dentro de cada grupo
  const grupos = [];
  for (const cap of calc.capitulos) {
    let g = grupos.find((x) => x.nombre === cap.grupo);
    if (!g) { g = { nombre: cap.grupo, caps: [], totalC: 0 }; grupos.push(g); }
    g.caps.push(cap); g.totalC += cap.subtotalC;
  }
  const hayGrupos = grupos.some((g) => g.nombre);
  grupos.forEach((g, gi) => {
    g.letra = hayGrupos ? String.fromCharCode(65 + gi) : "";
    if (hayGrupos) {
      if (y < BOTTOM + 60) newPage();
      pg.drawRectangle({ x: ML, y: y - 5, width: MR - ML, height: 15, color: GOLD });
      text(pg, g.letra, X.cod, y, { bold: true, size: 7.5, color: rgb(1, 1, 1) });
      text(pg, wrap(g.nombre || "", B, 7.5, 400)[0], X.desc, y, { bold: true, size: 7.5, color: rgb(1, 1, 1) });
      y -= 19;
    }
    g.caps.forEach((cap, ci) => {
      cap.codigo = String(ci + 1).padStart(2, "0");
      if (y < BOTTOM + 50) newPage();
      pg.drawRectangle({ x: ML, y: y - 5, width: MR - ML, height: 15, color: LIGHT });
      text(pg, cap.codigo, X.cod, y, { bold: true, size: 7.5 });
      text(pg, cap.nombre || "Partidas", X.desc, y, { bold: true, size: 7.5 });
      text(pg, eur(cap.subtotalC), X.total, y, { bold: true, size: 7.5, align: "right" });
      y -= 18;
      cap.partidas.forEach((p, pi) => {
        const cod = `${cap.codigo}.${String(pi + 1).padStart(2, "0")}`;
        const lines = wrap(p.descripcion, F, 7.5, DESC_W);
        const h = lines.length * 9 + 8;
        if (y - h < BOTTOM) newPage();
        const pend = p.precio === null;
        text(pg, cod, X.cod, y, { size: 7.5 });
        lines.forEach((l, i) => text(pg, l, X.desc, y - i * 9, { size: 7.5 }));
        text(pg, p.unidad || "ud", X.ud, y, { size: 7.5 });
        text(pg, num2(p.uds), X.cant, y, { size: 7.5, align: "right" });
        text(pg, pend ? "[PENDIENTE]" : num2(p.precio) + (p.dto ? ` (-${num2(p.dto)}%)` : ""), X.precio, y, { size: 7.5, align: "right", bold: pend, color: pend ? rgb(0.8, 0, 0) : BLACK });
        text(pg, pend ? "-" : eur(p.subtotalC), X.total, y, { bold: true, size: 7.5, align: "right" });
        y -= h;
        pg.drawLine({ start: { x: ML, y: y + 4 }, end: { x: MR, y: y + 4 }, thickness: 0.3, color: GOLD });
        y -= 4;
      });
    });
  });

  // Resumen
  const resumenH = 20 + grupos.reduce((n, g) => n + (g.letra ? 1 : 0) + g.caps.length, 0) * 13 + 24;
  if (y - resumenH < BOTTOM) newPage();
  y -= 14;
  pg.drawRectangle({ x: ML, y: y - 5, width: MR - ML, height: 15, color: BLACK });
  text(pg, "RESUMEN DEL PRESUPUESTO", X.cod, y, { bold: true, size: 7.5, color: rgb(1, 1, 1) });
  y -= 17;
  for (const g of grupos) {
    if (g.letra) {
      pg.drawRectangle({ x: ML, y: y - 4, width: MR - ML, height: 13, color: LIGHT });
      text(pg, `${g.letra} ${g.nombre}`.slice(0, 95), X.cod, y, { bold: true, size: 7.5 });
      text(pg, eur(g.totalC), X.total, y, { bold: true, size: 7.5, align: "right" });
      y -= 13;
    }
    for (const cap of g.caps) {
      text(pg, `${cap.codigo} ${cap.nombre || "Partidas"}`.slice(0, 95), X.cod + 14, y, { size: 7.5 });
      text(pg, eur(cap.subtotalC), X.total, y, { size: 7.5, align: "right" });
      y -= 13;
    }
  }
  y -= 4;
  pg.drawRectangle({ x: ML, y: y - 7, width: MR - ML, height: 18, color: GOLD });
  text(pg, "PRESUPUESTO TOTAL SIN IVA", X.cod, y, { bold: true, size: 9, color: rgb(1, 1, 1) });
  text(pg, `${eur(calc.baseC)} €`, X.total, y, { bold: true, size: 9, align: "right", color: rgb(1, 1, 1) });
  y -= 22;
  if (calc.pendientes) {
    text(pg, `PROVISIONAL: faltan ${calc.pendientes} precio(s) por completar`, MR, y, { bold: true, size: 8, align: "right", color: rgb(0.8, 0, 0) });
    y -= 14;
  }

  // Condiciones generales + firmas
  const conds = (E.condiciones || []).map((c) => c
    .replace("{IBAN}", E.iban || "[IBAN pendiente de facilitar]")
    .replace("{PLAZO}", input.plazo || "[a determinar]"));
  const condLines = conds.map((c, i) => wrap(`${i + 1}.- ${c}`, F, 7, MR - ML - 10));
  const needed = condLines.reduce((n, l) => n + l.length * 9 + 3, 0) + 30 + 90 + (input.observaciones ? 40 : 0);
  if (y - needed < BOTTOM) { pg = doc.addPage([W, H]); pages.push(pg); smallHeader(pg); y = H - 100; } else y -= 10;
  if (input.observaciones) {
    text(pg, "OBSERVACIONES", ML, y, { bold: true, size: 8.5 }); y -= 12;
    for (const l of wrap(input.observaciones, F, 7.5, MR - ML)) { text(pg, l, ML, y, { size: 7.5 }); y -= 9.5; }
    y -= 10;
  }
  text(pg, "CONDICIONES GENERALES DE CONTRATACIÓN", ML, y, { bold: true, size: 8.5 }); y -= 14;
  for (const lines of condLines) {
    lines.forEach((l, i) => text(pg, l, ML + (i ? 10 : 0), y - i * 9, { size: 7 }));
    y -= lines.length * 9 + 3;
  }
  y -= 30;
  text(pg, `Por ${E.nombreComercial}`, ML + 110, y, { bold: true, size: 7.5, align: "center" });
  text(pg, "Conforme del cliente", MR - 110, y, { bold: true, size: 7.5, align: "center" });
  y -= 45;
  pg.drawLine({ start: { x: ML + 20, y }, end: { x: ML + 200, y }, thickness: 0.6, color: BLACK });
  pg.drawLine({ start: { x: MR - 200, y }, end: { x: MR - 20, y }, thickness: 0.6, color: BLACK });
  y -= 10;
  text(pg, "Fdo.: [Nombre]", ML + 110, y, { size: 7, align: "center" });
  text(pg, "Fdo.: [Nombre] · Fecha: [ / / ]", MR - 110, y, { size: 7, align: "center" });

  pages.forEach((p, i) => footer(p, i + 1));
  return await doc.save();
}

// ---------- Correo de revisión (Resend) ----------

export function toB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function enviarRevision(env, { numero, empresa, input, calc, pdfBytes, tecnico, driveUrl, extra }) {
  const to = (env.REVIEW_EMAIL || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!hayCorreo(env) || !to.length) return { ok: false, motivo: "Correo no configurado (faltan RESEND_API_KEY o REVIEW_EMAIL en Cloudflare)" };
  const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const filas = calc.capitulos.flatMap((c) => c.partidas.map((p) =>
    `<tr><td>${esc(p.ref)}</td><td>${esc(p.descripcion)}</td><td align="right">${p.precio === null ? "<b style='color:#c00'>PENDIENTE</b>" : num2(p.precio)}</td><td align="right">${num2(p.dto)}%</td><td align="right">${num2(p.uds)}</td><td align="right">${p.subtotalC === null ? "-" : eur(p.subtotalC)}</td></tr>`)).join("");
  const html = `<p><b>Presupuesto para REVISIÓN</b> generado por D.A.N. a petición de <b>${esc(tecnico)}</b>. No se ha enviado al cliente.</p>
<p>Empresa: <b>${esc(empresa)}</b><br>Número (borrador): <b>${esc(numero)}</b><br>Cliente: <b>${esc(input.cliente?.nombre || "PENDIENTE")}</b><br>Trabajo: ${esc(input.titulo)}</p>
<table border="1" cellpadding="4" cellspacing="0" style="border-collapse:collapse;font-size:13px"><tr><th>Ref.</th><th>Nombre</th><th>Precio</th><th>Dto.</th><th>Uds.</th><th>Subtotal</th></tr>${filas}</table>
<p>Base: ${eur(calc.baseC)} € · ${calc.ivaC ? `IVA ${calc.iva}%: ${eur(calc.ivaC)} €` : "IVA no incluido"} · <b>Total: ${eur(calc.totalC)} €</b></p>
${calc.pendientes ? `<p style="color:#c00"><b>Atención: faltan ${calc.pendientes} precio(s). El total es provisional.</b></p>` : ""}
${driveUrl ? `<p>Guardado en Drive: <a href="${esc(driveUrl)}">${esc(driveUrl)}</a></p>` : ""}${extra?.html || ""}`;
  const r = await enviarEmail(env, {
      microsoft: true,
      cc: copiaDocumentos(env).filter((c) => !to.map((x) => String(x).toLowerCase()).includes(c.toLowerCase())),
      from: env.MAIL_FROM || "DAN <onboarding@resend.dev>",
      to,
      subject: `[REVISIÓN] ${extra?.asunto || "Presupuesto"} ${numero} · ${empresa} · ${input.cliente?.nombre || "cliente pendiente"}`,
      html,
      attachments: [{ filename: `Presupuesto-${numero}.pdf`, content: toB64(pdfBytes) }, ...(extra?.attachments || [])],
    });
  if (!r.ok) {
    const t = await r.text().catch(() => "");
    console.error("Resend", r.status, t);
    return { ok: false, motivo: `El servicio de correo respondió ${r.status}` };
  }
  return { ok: true, destino: to.join(", ") };
}

// ---------- Ejecutar la herramienta ----------

export async function crearPresupuesto(env, input, tecnico) {
  const E = EMPRESAS[input.empresa];
  if (!E) return { error: "Empresa desconocida. Debe ser DOTICS o NANS." };
  if (!E.activa) return { error: `Todavía no están configurados los datos de ${input.empresa} para presupuestar. Avisa al técnico de que de momento solo se puede presupuestar con DOTICS.` };
  const lineas = (input.capitulos || []).reduce((n, c) => n + (c.partidas || []).length, 0);
  if (!lineas) return { error: "El presupuesto no tiene partidas." };
  const calc = calcular(input);
  const sinIva = E.formato === "obra";
  if (sinIva) { calc.ivaC = 0; calc.totalC = calc.baseC; }
  const numero = await siguienteNumero(env, input.empresa);
  const fecha = new Date().toLocaleDateString("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric" });
  const pdfBytes = await generarPDF({ empresa: input.empresa, numero, fecha, input, calc });
  const pdfB64 = toB64(pdfBytes);
  const drive = await guardarEnDrive(env, { tipo: "presupuesto", empresa: input.empresa, nombre: `Presupuesto-${numero}-${input.cliente?.nombre || "cliente"}.pdf`, pdfB64 });
  const envio = await enviarRevision(env, { numero, empresa: input.empresa, input, calc, pdfBytes, tecnico, driveUrl: drive.ok ? drive.url : null });
  return {
    resultado: {
      numero,
      empresa: input.empresa,
      base: eur(calc.baseC) + " €",
      iva: sinIva ? "no incluido (formato obra NANS)" : eur(calc.ivaC) + " €",
      total: eur(calc.totalC) + " €" + (sinIva ? " sin IVA" : ""),
      precios_pendientes: calc.pendientes,
      correo: envio.ok ? `Enviado a revisión a ${envio.destino}` : `NO enviado: ${envio.motivo}`,
      drive: drive.ok ? "Guardado en Google Drive" : `No guardado en Drive (${drive.motivo})`,
    },
    pdfB64,
  };
}
