import { copiaDocumentos } from "./correo.js";
import { enviarEmail, hayCorreo } from "./correo.js";
// Partes de trabajo: DAN rellena los campos (herramienta), la app añade fotos y firma,
// y aquí se genera el PDF y se envía por correo a revisión.
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { EMPRESAS } from "./empresas.js";
import { guardarEnDrive } from "./drive.js";
import { generarParteAssaPDF } from "./parte-assa.js";

export const TOOL_PARTE = {
  name: "preparar_parte",
  description:
    "Prepara el parte de trabajo con los datos recogidos. Úsala cuando tengas todos los campos obligatorios y el técnico haya confirmado el resumen. " +
    "plantilla: 'ASSA ABLOY' si el parte es para ASSA ABLOY (su parte de servicio posventa); 'propia' para el parte de DOTICS o NANS. Los campos solo de ASSA ABLOY van vacíos en el parte propio. " +
    "Después la app pedirá las fotos (mínimo 2) y la firma del cliente, y enviará el parte. Las horas totales las calcula el sistema.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["plantilla", "empresa", "tipo_servicio", "estado", "cliente", "contacto", "telefono", "email", "direccion_servicio", "localidad",
      "equipo", "averia", "trabajo_realizado", "tecnicos", "horas_por_tecnico", "materiales", "observaciones", "presupuesto", "coste_material",
      "estado_producto", "elevador", "tipo_numero", "numero_referencia", "provincia", "ref_equipo", "modelo", "numero_pedido", "numero_serie", "desplazamiento"],
    properties: {
      plantilla: { type: "string", enum: ["propia", "ASSA ABLOY"], description: "Formato del parte: 'ASSA ABLOY' (parte de servicio posventa de ASSA ABLOY) o 'propia' (DOTICS/NANS)" },
      empresa: { type: "string", enum: ["DOTICS", "NANS"], description: "Empresa que hace el trabajo. En partes de ASSA ABLOY es la empresa instaladora (DOTICS salvo que digan NANS)." },
      tipo_servicio: { type: "string", enum: ["Mantenimiento", "Reparación", "Instalación", "Revisión", "Urgencia", "Otro"] },
      estado: { type: "string", enum: ["Finalizado", "Pendiente de material", "Pendiente de presupuesto", "Requiere nueva visita"] },
      cliente: { type: "string", description: "Cliente o empresa (obligatorio)" },
      contacto: { type: "string", description: "Persona de contacto, vacío si no se sabe" },
      telefono: { type: "string", description: "Vacío si no se sabe" },
      email: { type: "string", description: "Vacío si no se sabe" },
      direccion_servicio: { type: "string", description: "Dirección donde se hizo el trabajo (obligatorio)" },
      localidad: { type: "string", description: "Obligatorio" },
      equipo: { type: "string", description: "Equipo o instalación, con marca y modelo si se saben (obligatorio)" },
      averia: { type: "string", description: "Avería o incidencia, redactada de forma clara y profesional (obligatorio)" },
      trabajo_realizado: { type: "string", description: "Trabajo realizado o solución, redactado de forma clara y profesional (obligatorio)" },
      tecnicos: { type: "array", items: { type: "string" }, description: "Nombres de los técnicos que intervinieron (obligatorio, mínimo 1)" },
      horas_por_tecnico: { type: "number", description: "Horas trabajadas por cada técnico (obligatorio)" },
      materiales: {
        type: "array",
        description: "Materiales o repuestos usados. Vacío si no se usó ninguno.",
        items: {
          type: "object", additionalProperties: false, required: ["cantidad", "descripcion", "referencia", "origen"],
          properties: {
            cantidad: { type: "string", description: "Ej. '1', '2 m'" }, descripcion: { type: "string" },
            referencia: { type: "string", description: "Referencia del material si la dicen. Vacío si no." },
            origen: { type: "string", enum: ["Cliente", "Stock", "Otros", ""], description: "Solo ASSA ABLOY: de dónde sale el material. Vacío en el parte propio o si no se sabe." },
          },
        },
      },
      observaciones: { type: "string", description: "Observaciones y recomendaciones. Vacío si no hay." },
      presupuesto: { type: "string", description: "Número del presupuesto de DAN al que pertenece este trabajo (ej. DAN-DOT-0005), si el técnico lo dice. Vacío si no." },
      coste_material: { type: ["number", "null"], description: "Coste total del material usado en euros sin IVA, solo si el técnico lo sabe. null si no. Es interno: no sale en el parte." },
      estado_producto: { type: "string", enum: ["No usar", "Operativo", "En perfecto estado", ""], description: "Solo ASSA ABLOY (OBLIGATORIO allí): estado en que queda el producto. Vacío en el parte propio." },
      elevador: { type: "string", enum: ["Sí", "No", ""], description: "Solo ASSA ABLOY (OBLIGATORIO allí): si se ha usado elevador. Vacío en el parte propio." },
      tipo_numero: { type: "string", enum: ["Aviso", "Presupuesto", "Mantenimiento", ""], description: "Solo ASSA ABLOY: tipo del número de ASSA ABLOY (aviso, presupuesto o mantenimiento). Vacío si no hay." },
      numero_referencia: { type: "string", description: "Solo ASSA ABLOY: nº de aviso, presupuesto o mantenimiento de ASSA ABLOY. Vacío si no lo saben." },
      provincia: { type: "string", description: "Provincia. Vacío si no se sabe." },
      ref_equipo: { type: "string", description: "Solo ASSA ABLOY: referencia del equipo del cliente. Vacío si no." },
      modelo: { type: "string", description: "Solo ASSA ABLOY: modelo del equipo. Vacío si no." },
      numero_pedido: { type: "string", description: "Solo ASSA ABLOY: nº de pedido. Vacío si no." },
      numero_serie: { type: "string", description: "Solo ASSA ABLOY: nº de serie. Vacío si no." },
      desplazamiento: { type: "string", description: "Solo ASSA ABLOY: desplazamiento (lo que diga el técnico, normalmente horas, ej. '1'). Vacío si no." },
    },
  },
};

const OBLIGATORIOS = { cliente: "cliente", direccion_servicio: "dirección del servicio", localidad: "localidad", equipo: "equipo", averia: "avería", trabajo_realizado: "trabajo realizado" };

const OBLIGATORIOS_ASSA = { cliente: "cliente", direccion_servicio: "dirección", localidad: "localidad", trabajo_realizado: "descripción de los trabajos realizados", estado_producto: "estado del producto (no usar, operativo o en perfecto estado)", elevador: "elevador (sí o no)" };
export const esAssa = (p) => p?.plantilla === "ASSA ABLOY";

export function prepararParte(input, tecnico) {
  const faltan = Object.entries(esAssa(input) ? OBLIGATORIOS_ASSA : OBLIGATORIOS).filter(([k]) => !String(input[k] || "").trim()).map(([, v]) => v);
  const tecnicos = (input.tecnicos || []).map((t) => String(t).trim()).filter(Boolean);
  if (!tecnicos.length) faltan.push("técnicos");
  if (!(Number(input.horas_por_tecnico) > 0)) faltan.push("horas por técnico");
  if (!EMPRESAS[input.empresa]) faltan.push("empresa (DOTICS o NANS)");
  if (faltan.length) return { error: `Faltan campos obligatorios: ${faltan.join(", ")}. Pídeselos al técnico.` };
  const horas = Number(input.horas_por_tecnico);
  const parte = {
    ...input,
    tecnicos,
    num_tecnicos: tecnicos.length,
    horas_por_tecnico: horas,
    horas_totales: Math.round(horas * tecnicos.length * 100) / 100,
    tecnico_responsable: tecnico,
  };
  if (esAssa(parte)) {
    parte.plantilla = "ASSA ABLOY";
    // Para el registro, las fichas y el correo: el equipo y la avería salen de los datos de ASSA
    if (!String(parte.equipo || "").trim()) parte.equipo = ["Equipo ASSA ABLOY", parte.modelo, parte.numero_serie && `n.º serie ${parte.numero_serie}`].filter(Boolean).join(" ");
    if (!String(parte.averia || "").trim()) parte.averia = parte.trabajo_realizado;
  } else parte.plantilla = "propia";
  return { parte };
}

// ---------- PDF ----------

const WINANSI_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
const clean = (s) => String(s ?? "").replace(/[\r\t]/g, " ").replace(/[^\n\x20-\x7E\xA0-\xFF]/g, (ch) => (WINANSI_EXTRA.includes(ch) ? ch : "?"));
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
const b64bytes = (b64) => Uint8Array.from(atob(String(b64).replace(/^data:[^,]+,/, "")), (c) => c.charCodeAt(0));
const fmtNum = (n) => String(n).replace(".", ",");

export async function generarPartePDF({ parte, numero, fecha, fotos, firma }) {
  const E = EMPRESAS[parte.empresa];
  const doc = await PDFDocument.create();
  doc.setTitle(`Parte de trabajo ${numero}`);
  doc.setAuthor(E.razonSocial);
  doc.setCreator("D.A.N.");
  const F = await doc.embedFont(StandardFonts.Helvetica);
  const B = await doc.embedFont(StandardFonts.HelveticaBold);
  const RED = rgb(...(E.colorParte || E.color));
  const GREYBG = rgb(0.93, 0.93, 0.93);
  const BORDER = rgb(0.7, 0.7, 0.7);
  const W = 595.28, H = 841.89, ML = 50, MR = W - 50, CW = MR - ML;
  let pg = doc.addPage([W, H]);
  const pages = [pg];
  const text = (s, x, y, o = {}) => {
    const f = o.bold ? B : F, size = o.size || 8;
    s = clean(s);
    if (o.align === "center") x -= f.widthOfTextAtSize(s, size) / 2;
    pg.drawText(s, { x, y, size, font: f, color: o.color || rgb(0, 0, 0) });
  };

  // Cabecera
  let y = H - 40;
  let logo = null;
  if (E.logoParteJpg) logo = await doc.embedJpg(b64bytes(E.logoParteJpg));
  else if (E.logoPng) logo = await doc.embedPng(b64bytes(E.logoPng));
  if (logo) {
    const h = 55, w = Math.min(200, (logo.width / logo.height) * h);
    pg.drawImage(logo, { x: W / 2 - w / 2, y: y - h, width: w, height: (logo.height / logo.width) * w });
    y -= h + 12;
  }
  pg.drawLine({ start: { x: ML, y }, end: { x: MR, y }, thickness: 1.5, color: RED });
  y -= 22;
  text("PARTE DE TRABAJO", W / 2, y, { bold: true, size: 16, align: "center" }); y -= 12;
  text("MANTENIMIENTO · REPARACIÓN · AUTOMATISMOS", W / 2, y, { bold: true, size: 6.5, align: "center", color: rgb(0.4, 0.4, 0.4) }); y -= 14;

  // Tabla de 4 columnas: etiqueta | valor | etiqueta | valor
  const rowH = (vals, widths, size) => Math.max(...vals.map((v, i) => wrap(v, F, size, widths[i] - 8).length)) * (size + 2.5) + 6;
  function grid4(rows, boldVals = false) {
    const w = [CW * 0.2, CW * 0.3, CW * 0.2, CW * 0.3];
    for (const r of rows) {
      const h = rowH(r.map((v) => v || ""), w, 7.5);
      let x = ML;
      r.forEach((v, i) => {
        const isLabel = i % 2 === 0;
        pg.drawRectangle({ x, y: y - h, width: w[i], height: h, color: isLabel ? GREYBG : undefined, borderColor: BORDER, borderWidth: 0.5 });
        wrap(v || "", isLabel || boldVals ? B : F, 7.5, w[i] - 8).forEach((l, k) => text(l, x + 4, y - 10 - k * 10, { size: 7.5, bold: isLabel || boldVals }));
        x += w[i];
      });
      y -= h;
    }
    y -= 10;
  }
  function grid2(rows) {
    const w = [CW * 0.4, CW * 0.6];
    for (const [k, v] of rows) {
      const h = rowH([k, v || ""], w, 7.5);
      pg.drawRectangle({ x: ML, y: y - h, width: w[0], height: h, color: GREYBG, borderColor: BORDER, borderWidth: 0.5 });
      pg.drawRectangle({ x: ML + w[0], y: y - h, width: w[1], height: h, borderColor: BORDER, borderWidth: 0.5 });
      wrap(k, B, 7.5, w[0] - 8).forEach((l, i) => text(l, ML + 4, y - 10 - i * 10, { size: 7.5, bold: true }));
      wrap(v || "", F, 7.5, w[1] - 8).forEach((l, i) => text(l, ML + w[0] + 4, y - 10 - i * 10, { size: 7.5 }));
      y -= h;
    }
    y -= 10;
  }
  function section(t) {
    text(t, ML, y, { bold: true, size: 8.5 }); y -= 5;
    pg.drawLine({ start: { x: ML, y }, end: { x: MR, y }, thickness: 1, color: RED }); y -= 4;
  }

  grid4([["N.º DE PARTE", numero, "FECHA", fecha], ["TIPO DE SERVICIO", parte.tipo_servicio, "ESTADO", parte.estado]], false);
  section("DATOS DEL CLIENTE Y UBICACIÓN");
  grid4([["CLIENTE / EMPRESA", parte.cliente, "PERSONA DE CONTACTO", parte.contacto], ["TELÉFONO", parte.telefono, "CORREO ELECTRÓNICO", parte.email], ["DIRECCIÓN DEL SERVICIO", parte.direccion_servicio, "LOCALIDAD", parte.localidad]]);
  section("EQUIPO E INTERVENCIÓN");
  grid2([["EQUIPO / INSTALACIÓN", parte.equipo], ["AVERÍA / INCIDENCIA", parte.averia], ["TRABAJO REALIZADO / SOLUCIÓN", parte.trabajo_realizado]]);
  section("PERSONAL Y TIEMPOS");
  grid4([["TÉCNICOS", parte.tecnicos.join(", "), "HORAS POR TÉCNICO", fmtNum(parte.horas_por_tecnico)], ["N.º DE TÉCNICOS", String(parte.num_tecnicos), "HORAS TOTALES", fmtNum(parte.horas_totales)]]);
  section("MATERIALES UTILIZADOS");
  grid2([["MATERIALES / REPUESTOS", (parte.materiales || []).length ? parte.materiales.map((m) => `${m.cantidad} x ${m.descripcion}`).join("\n") : "Ninguno"]]);
  section("OBSERVACIONES Y RECOMENDACIONES");
  grid2([["OBSERVACIONES", parte.observaciones || "-"]]);

  // Conformidad + firmas
  if (y < 170) { pg = doc.addPage([W, H]); pages.push(pg); y = H - 60; }
  section("CONFORMIDAD DEL SERVICIO");
  text("El cliente confirma la realización de los trabajos descritos, sin perjuicio de las observaciones indicadas en este parte.", ML, y - 6, { size: 7 });
  y -= 18;
  const boxH = 90, half = CW / 2;
  pg.drawRectangle({ x: ML, y: y - boxH, width: half, height: boxH, borderColor: BORDER, borderWidth: 0.5 });
  pg.drawRectangle({ x: ML + half, y: y - boxH, width: half, height: boxH, borderColor: BORDER, borderWidth: 0.5 });
  if (firma?.png) {
    const img = await doc.embedPng(b64bytes(firma.png));
    const maxW = half - 20, maxH = boxH - 34;
    const k = Math.min(maxW / img.width, maxH / img.height);
    pg.drawImage(img, { x: ML + half + 10 + (maxW - img.width * k) / 2, y: y - 8 - img.height * k, width: img.width * k, height: img.height * k });
  }
  pg.drawLine({ start: { x: ML, y: y - boxH + 22 }, end: { x: MR, y: y - boxH + 22 }, thickness: 0.4, color: BORDER });
  text("Firma del técnico", ML + 4, y - boxH + 13, { size: 7 });
  text("Firma y sello del cliente", ML + half + 4, y - boxH + 13, { size: 7 });
  text(`Nombre: ${parte.tecnico_responsable}`, ML + 4, y - boxH + 4, { size: 7 });
  text(`Nombre: ${firma?.nombre || ""}${firma?.fecha ? " · " + firma.fecha : ""}`, ML + half + 4, y - boxH + 4, { size: 7 });
  y -= boxH + 10;

  // Fotos: 2 por página
  const fotosOk = [];
  for (const f of fotos || []) {
    try { fotosOk.push(await doc.embedJpg(b64bytes(f))); } catch { /* foto no válida: se omite */ }
  }
  for (let i = 0; i < fotosOk.length; i += 2) {
    pg = doc.addPage([W, H]); pages.push(pg);
    let fy = H - 50;
    text(`FOTOS DEL SERVICIO · Parte ${numero}`, ML, fy, { bold: true, size: 9 }); fy -= 6;
    pg.drawLine({ start: { x: ML, y: fy }, end: { x: MR, y: fy }, thickness: 1, color: RED }); fy -= 12;
    for (const img of fotosOk.slice(i, i + 2)) {
      const maxW = CW, maxH = 330;
      const k = Math.min(maxW / img.width, maxH / img.height);
      const w = img.width * k, h = img.height * k;
      pg.drawImage(img, { x: ML + (CW - w) / 2, y: fy - h, width: w, height: h });
      fy -= maxH + 20;
    }
  }

  pages.forEach((p, i) => {
    const s = clean(`${E.nombreComercial}  ·  PARTE DE TRABAJO ${numero}  ·  Página ${i + 1} de ${pages.length}  ·  Generado por D.A.N.`);
    p.drawText(s, { x: W / 2 - F.widthOfTextAtSize(s, 6) / 2, y: 25, size: 6, font: F, color: rgb(0.5, 0.5, 0.5) });
  });
  return await doc.save();
}

// ---------- Envío ----------

function toB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function siguienteNumeroParte(env, empresa, assa = false) {
  const pref = assa ? "DAN-PT-AAB-" : EMPRESAS[empresa].prefijoParte;
  if (assa) empresa = "ASSA";
  if (!env.DAN_KV) return pref + new Date().toISOString().slice(2, 16).replace(/[-T:]/g, "");
  const key = `contador-parte:${empresa}`;
  const n = (parseInt(await env.DAN_KV.get(key), 10) || 0) + 1;
  await env.DAN_KV.put(key, String(n));
  return pref + String(n).padStart(4, "0");
}

export async function finalizarParte(env, body, tecnico) {
  const { parte, fotos, firma } = body || {};
  if (!parte || !EMPRESAS[parte.empresa]) return { status: 400, error: "Parte no válido" };
  const check = prepararParte(parte, tecnico);
  if (check.error) return { status: 400, error: check.error };
  const p = check.parte;
  if (!Array.isArray(fotos) || fotos.length < 2) return { status: 400, error: "Hacen falta al menos 2 fotos" };
  if (fotos.length > 8) return { status: 400, error: "Máximo 8 fotos" };
  if (!firma?.png) return { status: 400, error: "Falta la firma del cliente" };
  const assa = esAssa(p);
  let firmasTecnicos = [];
  if (assa) {
    // Firma de cada técnico: la guardada en DAN o la que se dibuja ahora (y se guarda para la próxima)
    const nuevas = body.firmas_tecnicos || {};
    // Se guarda si es la del propio usuario o si ese técnico aún no tenía (no se pisa la firma de otro)
    for (const [nombre, png] of Object.entries(nuevas)) {
      if (png && (nombre.toLowerCase() === String(tecnico).toLowerCase() || !(await leerFirmaTecnico(env, nombre)))) await guardarFirmaTecnico(env, nombre, png);
    }
    firmasTecnicos = await Promise.all(p.tecnicos.slice(0, 2).map(async (t) => nuevas[t] || (await leerFirmaTecnico(env, t))));
    if (!firmasTecnicos[0]) return { status: 400, error: `Falta la firma de ${p.tecnicos[0]}` };
  }

  const numero = await siguienteNumeroParte(env, p.empresa, assa);
  const now = new Date();
  const fecha = now.toLocaleString("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const pdf = assa
    ? await generarParteAssaPDF({ parte: p, numero, fecha, fotos, firma: { ...firma, fecha }, firmasTecnicos, sello: body.sello || null })
    : await generarPartePDF({ parte: p, numero, fecha, fotos, firma: { ...firma, fecha } });

  const pdfB64 = toB64(pdf);
  const drive = await guardarEnDrive(env, { tipo: "parte", empresa: p.empresa, nombre: `Parte-${assa ? "ASSA-ABLOY-" : ""}${numero}-${p.cliente}.pdf`, pdfB64 });
  const to = (env.REVIEW_EMAIL || "").split(",").map((s) => s.trim()).filter(Boolean);
  let correo;
  if (!hayCorreo(env) || !to.length) correo = "NO enviado: correo no configurado (falta RESEND_API_KEY)";
  else {
    const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
    const html = `<p><b>${assa ? "Parte de servicio posventa ASSA ABLOY" : "Parte de trabajo"} ${esc(numero)}</b> (${esc(assa ? `ASSA ABLOY, instalador ${p.empresa}` : p.empresa)}) enviado por <b>${esc(tecnico)}</b> desde D.A.N.</p>
<p>Cliente: <b>${esc(p.cliente)}</b><br>Dirección: ${esc(p.direccion_servicio)}, ${esc(p.localidad)}<br>Equipo: ${esc(p.equipo)}<br>
Tipo: ${esc(p.tipo_servicio)} · Estado: <b>${esc(p.estado)}</b><br>Técnicos: ${esc(p.tecnicos.join(", "))} · Horas totales: ${esc(fmtNum(p.horas_totales))}${assa ? `<br>Estado del producto: <b>${esc(p.estado_producto)}</b> · Elevador: <b>${esc(p.elevador)}</b>${p.numero_referencia ? ` · N.º ${esc(p.tipo_numero || "")} ASSA: ${esc(p.numero_referencia)}` : ""}` : ""}</p>
<p><b>Avería:</b> ${esc(p.averia)}<br><b>Trabajo realizado:</b> ${esc(p.trabajo_realizado)}</p>
<p>Firmado por el cliente: ${esc(firma.nombre || "(sin nombre)")} · ${esc(fecha)}. Fotos: ${fotos.length}. PDF adjunto.</p>
${drive.ok ? `<p>Guardado en Drive: <a href="${esc(drive.url)}">${esc(drive.url)}</a></p>` : ""}`;
    const r = await enviarEmail(env, {
      microsoft: true,
      cc: copiaDocumentos(env).filter((c) => !to.map((x) => String(x).toLowerCase()).includes(c.toLowerCase())),
        from: env.MAIL_FROM || "DAN <onboarding@resend.dev>",
        to,
        subject: `[PARTE${assa ? " ASSA ABLOY" : ""}] ${numero} · ${p.cliente} · ${p.estado}`,
        html,
        attachments: [{ filename: `Parte-${numero}.pdf`, content: pdfB64 }],
      });
    if (r.ok) correo = `Enviado a ${to.join(", ")}`;
    else { console.error("Resend parte", r.status, await r.text().catch(() => "")); correo = `NO enviado: el servicio de correo respondió ${r.status}`; }
  }
  const registro = { numero, empresa: p.empresa, plantilla: p.plantilla, cliente: p.cliente, localidad: p.localidad, equipo: p.equipo, estado: p.estado, tipo: p.tipo_servicio,
    direccion: p.direccion_servicio, averia: String(p.averia || "").slice(0, 300), trabajo: String(p.trabajo_realizado || "").slice(0, 300),
    tecnicos: p.tecnicos, horas_por_tecnico: p.horas_por_tecnico, horas_totales: p.horas_totales, enviado_por: tecnico,
    presupuesto: String(p.presupuesto || "").trim().toUpperCase(), coste_material: Number.isFinite(Number(p.coste_material)) && p.coste_material !== null && p.coste_material !== "" ? Number(p.coste_material) : null };
  return { status: 200, numero, correo, drive: drive.ok ? drive.url : null, pdf: pdfB64, registro };
}

// ---------- Firma guardada de cada técnico (partes de ASSA ABLOY) ----------
const claveFirma = (nombre) => `firma-tecnico:${String(nombre || "").trim().toLowerCase()}`;
export async function leerFirmaTecnico(env, nombre) {
  if (!env.DAN_KV || !String(nombre || "").trim()) return null;
  return await env.DAN_KV.get(claveFirma(nombre));
}
export async function guardarFirmaTecnico(env, nombre, png) {
  if (!env.DAN_KV || !String(nombre || "").trim()) return;
  const b = String(png || "").replace(/^data:[^,]+,/, "");
  if (!b || b.length > 400000) return;
  await env.DAN_KV.put(claveFirma(nombre), b);
}
