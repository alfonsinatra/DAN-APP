// Conversión de presupuestos de subcontrata: mismo presupuesto (capítulos, conceptos, descripciones,
// mediciones y orden) con el precio de venta = coste + margen, calculado SIEMPRE aquí en código.
// El PDF del cliente no muestra coste, margen ni proveedor. La oficina recibe además una hoja interna de control.
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { EMPRESAS } from "./empresas.js";
import { guardarEnDrive } from "./drive.js";
import { calcular, eur, num2, siguienteNumero, generarPDF, enviarRevision, toB64, clean, wrap } from "./presupuesto.js";

export const TOOL_SUBCONTRATA = {
  name: "convertir_subcontrata",
  description:
    "Convierte el presupuesto de un subcontratista (PDF o foto que ha enviado el técnico) en un presupuesto propio de DOTICS o NANS, " +
    "idéntico en capítulos, conceptos, descripciones, unidades, cantidades y orden, aplicando un margen a cada partida. " +
    "Copia las descripciones literalmente (puedes corregir solo faltas de ortografía evidentes). 'coste' es el precio unitario del subcontratista sin IVA. " +
    "Úsala SOLO cuando el técnico haya confirmado la empresa y el margen. Los precios de venta y totales los calcula el sistema: no los calcules tú. " +
    "Se envía a revisión a la oficina, nunca al cliente.",
  // Sin "strict": con tres herramientas estrictas el esquema puede ser demasiado complejo para la API.
  // La entrada se valida en código (validarEntrada).
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["empresa", "proveedor", "ref_proveedor", "total_proveedor", "tipo_margen", "titulo", "cliente", "capitulos", "observaciones", "plazo"],
    properties: {
      empresa: { type: "string", enum: ["DOTICS", "NANS"], description: "Empresa que emite el presupuesto (pregunta si no está claro)." },
      proveedor: { type: "string", description: "Nombre del subcontratista. Solo para la hoja interna; nunca sale en el PDF del cliente." },
      ref_proveedor: { type: "string", description: "Referencia o número del presupuesto del subcontratista. Vacío si no hay." },
      total_proveedor: { type: ["number", "null"], description: "Total sin IVA que figura en el documento del subcontratista, para comprobar la lectura. null si no aparece." },
      tipo_margen: {
        type: "string",
        enum: ["sobre_coste", "sobre_venta"],
        description: "sobre_coste (por defecto): venta = coste x (1 + margen/100). sobre_venta solo si el técnico dice que el margen es sobre el precio de venta.",
      },
      titulo: { type: "string", description: "Título de la obra o trabajo, tal como aparece en el documento." },
      cliente: {
        type: "object",
        additionalProperties: false,
        required: ["nombre", "cif", "direccion", "cp_poblacion", "telefono", "email"],
        properties: {
          nombre: { type: "string" },
          cif: { type: "string", description: "Vacío si no se sabe." },
          direccion: { type: "string", description: "Vacío si no se sabe." },
          cp_poblacion: { type: "string", description: "Vacío si no se sabe." },
          telefono: { type: "string", description: "Vacío si no se sabe." },
          email: { type: "string", description: "Vacío si no se sabe." },
        },
      },
      capitulos: {
        type: "array",
        description: "Capítulos en el mismo orden que el documento original.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["grupo", "nombre", "partidas"],
          properties: {
            grupo: { type: "string", description: "Obra o zona a la que pertenece el capítulo si el documento la indica (repítela en cada capítulo de esa obra). Vacío si no hay." },
            nombre: { type: "string", description: "Nombre del capítulo sin su número (ej. 'Demoliciones'). La numeración la pone el sistema." },
            partidas: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["ref", "descripcion", "unidad", "uds", "coste", "margen"],
                properties: {
                  ref: { type: "string", description: "Código de la partida tal como aparece (ej. '01.01'). Vacío si no hay." },
                  descripcion: { type: "string", description: "Descripción completa, literal." },
                  unidad: { type: "string", description: "ud, m2, ml, h..." },
                  uds: { type: "number", description: "Cantidad o medición." },
                  coste: { type: ["number", "null"], description: "Precio unitario del subcontratista sin IVA. null si no se lee bien." },
                  margen: { type: "number", description: "Margen en % para esta partida (el general, el de su capítulo o el suyo propio)." },
                },
              },
            },
          },
        },
      },
      observaciones: { type: "string", description: "Notas para el pie. Vacío si no hay. Nunca menciones al subcontratista." },
      plazo: { type: "string", description: "Plazo de ejecución si aparece o lo indica el técnico. Vacío si no." },
    },
  },
};

const cents = (n) => Math.round(Number(n) * 100);

// Precio unitario de venta en céntimos a partir del coste y el margen
export function precioVenta(coste, margen, tipo) {
  const c = cents(coste);
  const m = Number(margen) || 0;
  if (tipo === "sobre_venta") return m >= 100 ? null : Math.round((c * 100) / (100 - m));
  return Math.round((c * (100 + m)) / 100);
}

export function convertir(input) {
  const tipo = input.tipo_margen === "sobre_venta" ? "sobre_venta" : "sobre_coste";
  const control = [];
  let costeTotC = 0;
  let sinCoste = 0;
  let grupoPrevio = "";
  const capitulos = (input.capitulos || []).map((cap) => ({
    // un capítulo sin obra/zona pertenece a la misma que el anterior
    grupo: (grupoPrevio = (cap.grupo || "").trim() || grupoPrevio),
    // el número del capítulo lo pone el formato de la empresa
    nombre: (cap.nombre || "").replace(/^\s*\d+(\.\d+)*\s*[-.)]?\s+/, ""),
    partidas: (cap.partidas || []).map((p) => {
      const uds = Number(p.uds) || 0;
      const margen = Number(p.margen) || 0;
      const valido = p.coste !== null && p.coste !== undefined && p.coste !== "" && !isNaN(Number(p.coste));
      const ventaU = valido ? precioVenta(p.coste, margen, tipo) : null;
      const costeLinC = valido ? Math.round(cents(p.coste) * uds) : null;
      if (valido) costeTotC += costeLinC; else sinCoste++;
      control.push({ capitulo: cap.nombre || "", ref: p.ref || "", descripcion: p.descripcion || "", unidad: p.unidad || "ud", uds, costeU: valido ? cents(p.coste) : null, margen, ventaU, costeLinC });
      return { ref: p.ref || "", descripcion: p.descripcion || "", unidad: p.unidad || "ud", uds, dto: 0, precio: ventaU === null ? null : ventaU / 100 };
    }),
  }));
  const presupuesto = { empresa: input.empresa, titulo: input.titulo, cliente: input.cliente, capitulos, observaciones: input.observaciones || "", plazo: input.plazo || "" };
  const calc = calcular(presupuesto);
  // venta por línea igual a la que sale en el PDF del cliente
  let k = 0;
  for (const cap of calc.capitulos) for (const p of cap.partidas) control[k++].ventaLinC = p.subtotalC;
  return { presupuesto, calc, control, costeTotC, sinCoste, tipo };
}

// ---------- Hoja interna de control (solo oficina) ----------

async function generarControlPDF({ numero, fecha, input, conv, tecnico }) {
  const doc = await PDFDocument.create();
  const f = await doc.embedFont(StandardFonts.Helvetica);
  const b = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 841.89, H = 595.28, M = 28; // A4 apaisado
  let page, y;
  const cols = [
    { t: "Ref.", w: 42 }, { t: "Concepto", w: 300 }, { t: "Ud", w: 28 }, { t: "Cant.", w: 44, r: 1 },
    { t: "Coste u.", w: 56, r: 1 }, { t: "Margen", w: 44, r: 1 }, { t: "Venta u.", w: 56, r: 1 },
    { t: "Coste total", w: 66, r: 1 }, { t: "Venta total", w: 66, r: 1 }, { t: "Diferencia", w: 84, r: 1 },
  ];
  const txt = (s, x, yy, size = 8, font = f, color = rgb(0, 0, 0)) => page.drawText(clean(s), { x, y: yy, size, font, color });
  const row = (vals, font = f, size = 8) => {
    let x = M;
    vals.forEach((v, i) => {
      const c = cols[i];
      const s = clean(v);
      txt(s, c.r ? x + c.w - 4 - font.widthOfTextAtSize(s, size) : x + 2, y, size, font);
      x += c.w;
    });
  };
  const nueva = () => {
    page = doc.addPage([W, H]);
    y = H - M;
    txt("HOJA INTERNA DE CONTROL - NO ENVIAR AL CLIENTE", M, y - 4, 13, b, rgb(0.75, 0, 0));
    y -= 22;
    txt(`Presupuesto ${numero} (${input.empresa}) · ${fecha} · Técnico: ${tecnico}`, M, y, 9, b);
    y -= 13;
    txt(`Subcontrata: ${input.proveedor || "-"}${input.ref_proveedor ? " · Ref. " + input.ref_proveedor : ""} · Cliente: ${input.cliente?.nombre || "-"} · Margen ${conv.tipo === "sobre_venta" ? "sobre venta" : "sobre coste"}`, M, y, 9);
    y -= 18;
    page.drawRectangle({ x: M, y: y - 3, width: W - 2 * M, height: 13, color: rgb(0.9, 0.9, 0.9) });
    row(cols.map((c) => c.t), b);
    y -= 14;
  };
  nueva();
  let capActual = null;
  for (const l of conv.control) {
    const desc = wrap(l.descripcion, f, 8, cols[1].w - 4);
    const need = (l.capitulo !== capActual ? 14 : 0) + Math.min(desc.length, 3) * 10 + 4;
    if (y - need < M + 70) nueva();
    if (l.capitulo !== capActual) {
      capActual = l.capitulo;
      txt(capActual, M + 2, y, 8.5, b);
      y -= 13;
    }
    const dif = l.costeLinC === null || l.ventaLinC === null ? null : l.ventaLinC - l.costeLinC;
    row([l.ref, desc[0] || "", l.unidad, num2(l.uds),
      l.costeU === null ? "SIN COSTE" : eur(l.costeU), num2(l.margen) + "%", l.ventaU === null ? "-" : eur(l.ventaU),
      l.costeLinC === null ? "-" : eur(l.costeLinC), l.ventaLinC === null ? "-" : eur(l.ventaLinC), dif === null ? "-" : eur(dif)]);
    y -= 10;
    for (const d of desc.slice(1, 3)) { txt(d + (desc.length > 3 && d === desc[2] ? " ..." : ""), M + cols[0].w + 2, y, 8); y -= 10; }
    y -= 3;
  }
  const ventaC = conv.calc.baseC;
  const difC = ventaC - conv.costeTotC;
  y -= 18;
  page.drawLine({ start: { x: M, y: y + 14 }, end: { x: W - M, y: y + 8 }, thickness: 0.6 });
  const res = [
    ["Coste total subcontrata (sin IVA)", eur(conv.costeTotC) + " €"],
    ["Venta total (base sin IVA)", eur(ventaC) + " €"],
    ["Diferencia (beneficio bruto)", eur(difC) + " €"],
    ["Margen medio sobre coste / sobre venta", conv.costeTotC ? `${num2((difC / conv.costeTotC) * 100)}% / ${ventaC ? num2((difC / ventaC) * 100) : "0,00"}%` : "-"],
  ];
  if (input.total_proveedor !== null && input.total_proveedor !== undefined) {
    const ok = cents(input.total_proveedor) === conv.costeTotC;
    res.push([`Total del documento del proveedor: ${eur(cents(input.total_proveedor))} €`, ok ? "CUADRA" : "NO CUADRA: revisar lectura"]);
  }
  if (conv.sinCoste) res.push([`Partidas sin coste legible`, String(conv.sinCoste)]);
  for (const [k, v] of res) { txt(k, M + 340, y, 9.5, b); txt(v, M + 600, y, 9.5, b, /NO CUADRA/.test(v) ? rgb(0.75, 0, 0) : rgb(0, 0, 0)); y -= 14; }
  return doc.save();
}

function htmlControl(input, conv) {
  const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const ventaC = conv.calc.baseC;
  const difC = ventaC - conv.costeTotC;
  const cuadra = input.total_proveedor === null || input.total_proveedor === undefined ? "" :
    cents(input.total_proveedor) === conv.costeTotC ? " (cuadra con el documento del proveedor)" : ` <b style="color:#c00">NO cuadra con el total del proveedor (${eur(cents(input.total_proveedor))} €): revisar</b>`;
  return `<hr><p><b style="color:#c00">CONTROL INTERNO (no reenviar al cliente)</b><br>
Subcontrata: <b>${esc(input.proveedor || "-")}</b>${input.ref_proveedor ? ` · Ref. ${esc(input.ref_proveedor)}` : ""}<br>
Coste: <b>${eur(conv.costeTotC)} €</b>${cuadra}<br>
Venta: <b>${eur(ventaC)} €</b> (sin IVA)<br>
Diferencia: <b>${eur(difC)} €</b>${conv.costeTotC ? ` · ${num2((difC / conv.costeTotC) * 100)}% sobre coste` : ""}<br>
Detalle por partida en el PDF adjunto "Control".</p>`;
}

function validarEntrada(input) {
  if (!input || typeof input !== "object") return "Faltan los datos.";
  if (!Array.isArray(input.capitulos)) return "Falta la lista de capítulos (capitulos).";
  for (const c of input.capitulos) {
    if (!c || !Array.isArray(c.partidas)) return "Cada capítulo debe tener su lista de partidas.";
    for (const p of c.partidas) {
      if (!p || typeof p.descripcion !== "string") return "Cada partida necesita su descripción.";
      if (isNaN(Number(p.uds))) return `La cantidad de la partida ${p.ref || p.descripcion.slice(0, 30)} no es un número.`;
      if (isNaN(Number(p.margen))) return `Falta el margen (número) de la partida ${p.ref || p.descripcion.slice(0, 30)}.`;
    }
  }
  if (!input.cliente || typeof input.cliente !== "object") input.cliente = { nombre: "" };
  return null;
}

export async function convertirSubcontrata(env, input, tecnico) {
  const fallo = validarEntrada(input);
  if (fallo) return { error: fallo + " Revisa los datos y vuelve a llamar a la herramienta." };
  const E = EMPRESAS[input.empresa];
  if (!E) return { error: "Empresa desconocida. Debe ser DOTICS o NANS." };
  const lineas = (input.capitulos || []).reduce((n, c) => n + (c.partidas || []).length, 0);
  if (!lineas) return { error: "No hay partidas. Lee el documento del subcontratista entero y vuelve a intentarlo." };
  const conv = convertir(input);
  const { presupuesto, calc } = conv;
  const sinIva = E.formato === "obra";
  if (sinIva) { calc.ivaC = 0; calc.totalC = calc.baseC; }
  const numero = await siguienteNumero(env, input.empresa);
  const fecha = new Date().toLocaleDateString("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric" });
  const pdfBytes = await generarPDF({ empresa: input.empresa, numero, fecha, input: presupuesto, calc });
  const pdfB64 = toB64(pdfBytes);
  const controlB64 = toB64(await generarControlPDF({ numero, fecha, input, conv, tecnico }));
  const cli = input.cliente?.nombre || "cliente";
  const drive = await guardarEnDrive(env, { tipo: "presupuesto", empresa: input.empresa, nombre: `Presupuesto-${numero}-${cli}.pdf`, pdfB64 });
  await guardarEnDrive(env, { tipo: "presupuesto", empresa: input.empresa, nombre: `CONTROL-INTERNO-${numero}-${cli}.pdf`, pdfB64: controlB64 });
  const envio = await enviarRevision(env, {
    numero, empresa: input.empresa, input: presupuesto, calc, pdfBytes, tecnico, driveUrl: drive.ok ? drive.url : null,
    extra: { asunto: "Presupuesto (subcontrata)", html: htmlControl(input, conv), attachments: [{ filename: `Control-interno-${numero}.pdf`, content: controlB64 }] },
  });
  const difC = calc.baseC - conv.costeTotC;
  const cuadra = input.total_proveedor === null || input.total_proveedor === undefined ? "no consta en el documento" :
    cents(input.total_proveedor) === conv.costeTotC ? "sí" : `NO: el documento dice ${eur(cents(input.total_proveedor))} € y la suma leída da ${eur(conv.costeTotC)} €. Avisa al técnico de que revise la lectura.`;
  return {
    resultado: {
      numero,
      empresa: input.empresa,
      coste_subcontrata: eur(conv.costeTotC) + " €",
      cuadra_con_total_proveedor: cuadra,
      venta_base: eur(calc.baseC) + " €",
      iva: sinIva ? "no incluido (formato obra NANS)" : eur(calc.ivaC) + " €",
      total: eur(calc.totalC) + " €" + (sinIva ? " sin IVA" : ""),
      diferencia: eur(difC) + " €",
      partidas_sin_coste: conv.sinCoste,
      correo: envio.ok ? `Enviado a revisión a ${envio.destino} con la hoja interna de control` : `NO enviado: ${envio.motivo}`,
      drive: drive.ok ? "Guardado en Google Drive (presupuesto y hoja de control)" : `No guardado en Drive (${drive.motivo})`,
    },
    pdfB64,
    // Para STEL: el presupuesto ya con precios de venta y una nota interna con proveedor y coste
    presupuesto,
    notaInterna: `Subcontrata de ${input.proveedor || "proveedor"}${input.ref_proveedor ? " (ref. " + input.ref_proveedor + ")" : ""}. Coste ${eur(conv.costeTotC)} €, venta ${eur(calc.baseC)} €, diferencia ${eur(difC)} €.`,
  };
}
