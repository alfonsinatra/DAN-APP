// 💶 Tickets de gastos de los empleados.
// Cada empleado sube la foto (o PDF) del ticket; DAN lee importe, fecha, comercio y concepto, y la persona marca
// si lo pagó la EMPRESA (solo justificante, no suma) o con dinero PROPIO (suma a su monedero, a devolver).
// Sandra ve los tickets del equipo y los saldos y marca los reembolsos (el monedero baja).
// El día 1 a las 7:00 se manda a Sandra un correo con todos los tickets del mes anterior y un PDF resumen.
// KV: gasto:<AAAA-MM> = [ticket]   gasto:file:<id> = {nombre, mime, b64}   gasto:mov:<usuario> = [reembolsos]
//     ticket = { id, user, fecha, importe, comercio, concepto, categoria, pago: empresa|propio, subido, anulado, motivo_anulado }
import { clienteIA } from "./gasto.js";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { enviarEmail } from "./correo.js";
import { EMPRESAS } from "./empresas.js";
import { tecnicos, gestionaFichajes, madrid, nombreReal } from "./fichajes.js";
import { esEmpleado } from "./rrhh.js";

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
export const CATEGORIAS = { combustible: "Combustible", material: "Material", herramienta: "Herramienta", dietas: "Comidas y dietas", parking: "Parking y peajes", transporte: "Transporte", alojamiento: "Alojamiento", otros: "Otros" };
const fISO = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (n) => Math.round((+n || 0) * 100) / 100;
const eur = (n) => r2(n).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
const empleadosG = (env) => tecnicos(env).filter((n) => esEmpleado(env, n));
const oficina = (env, user) => gestionaFichajes(env, user);
const leerMes = async (env, mes) => (await env.DAN_KV.get(`gasto:${mes}`, "json")) || [];
const guardarMes = (env, mes, l) => env.DAN_KV.put(`gasto:${mes}`, JSON.stringify(l));
async function meses(env) { const l = await env.DAN_KV.list({ prefix: "gasto:2" }); return l.keys.map((k) => k.name.slice(6)).filter((m) => /^\d{4}-\d{2}$/.test(m)).sort(); }

// Monedero: lo pagado con dinero propio menos lo reembolsado
export async function monedero(env, user) {
  const n = nombreReal(env, user) || user;
  let propio = 0;
  for (const m of await meses(env)) for (const t of await leerMes(env, m)) if (t.user === n && t.pago === "propio" && !t.anulado) propio += t.importe;
  const movs = (await env.DAN_KV.get(`gasto:mov:${norm(n)}`, "json")) || [];
  const reemb = movs.reduce((a, x) => a + x.importe, 0);
  return { user: n, gastado: r2(propio), reembolsado: r2(reemb), saldo: r2(propio - reemb), reembolsos: movs.slice(-20).reverse() };
}

// Lee el ticket con IA
export async function leerTicket(env, user, { archivo } = {}) {
  if (!esEmpleado(env, user) && !oficina(env, user)) return { error: "No disponible." };
  if (!archivo?.b64) return { error: "Falta la foto." };
  if (!env.ANTHROPIC_API_KEY) return { resultado: {} };
  const mime = archivo.tipo || archivo.mime || "";
  const bloque = mime === "application/pdf" ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: archivo.b64 } }
    : { type: "image", source: { type: "base64", media_type: /^image\/(png|gif|webp)$/.test(mime) ? mime : "image/jpeg", data: archivo.b64 } };
  const client = clienteIA(env, { usuario: user, origen: "ticket" });
  const r = await client.messages.create({
    model: env.MODEL_DOCS || "claude-haiku-5-5", max_tokens: 600, output_config: { effort: "low" },
    messages: [{ role: "user", content: [bloque, { type: "text", text: `Es un ticket o factura de un gasto de un técnico de una empresa española. Hoy es ${madrid().fecha}. Responde SOLO con JSON {"importe": número total pagado (con IVA, punto decimal) o null, "fecha": "AAAA-MM-DD" o null, "comercio": nombre o null, "concepto": qué se compró en pocas palabras (en español), "categoria": una de ${Object.keys(CATEGORIAS).join(", ")}, "legible": true/false}. No inventes datos.` }] }],
  });
  await client.guardar();
  const txt = r.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  let j = {}; try { j = JSON.parse(txt.match(/\{[\s\S]*\}/)?.[0] || "{}"); } catch {}
  return { resultado: { importe: +j.importe > 0 ? r2(j.importe) : null, fecha: fISO.test(j.fecha || "") ? j.fecha : null, comercio: String(j.comercio || "").slice(0, 80) || null, concepto: String(j.concepto || "").slice(0, 120) || null, categoria: CATEGORIAS[j.categoria] ? j.categoria : "otros", legible: j.legible !== false } };
}

export async function subirTicket(env, user, b = {}) {
  const n = nombreReal(env, b.para && oficina(env, user) ? b.para : user);
  if (!n || (!esEmpleado(env, n))) return { error: "Los tickets son de los empleados." };
  const importe = r2(String(b.importe ?? "").replace(",", "."));
  if (!(importe > 0) || importe > 20000) return { error: "Pon el importe del ticket." };
  if (!["empresa", "propio"].includes(b.pago)) return { error: "¿Lo pagaste con dinero de la empresa o con el tuyo?" };
  const fecha = fISO.test(b.fecha || "") ? b.fecha : madrid().fecha;
  if (fecha > madrid().fecha) return { error: "La fecha no puede ser futura." };
  if (!b.archivo?.b64) return { error: "Falta la foto del ticket." };
  if (b.archivo.b64.length > 7e6) return { error: "La foto es demasiado grande." };
  const id = crypto.randomUUID().slice(0, 10);
  const t = { id, user: n, fecha, importe, comercio: String(b.comercio || "").slice(0, 80), concepto: String(b.concepto || "").slice(0, 160), categoria: CATEGORIAS[b.categoria] ? b.categoria : "otros", pago: b.pago, subido: new Date().toISOString(), por: user, archivo: { nombre: String(b.archivo.nombre || "ticket.jpg").slice(0, 80), mime: b.archivo.tipo || b.archivo.mime || "image/jpeg" } };
  await env.DAN_KV.put(`gasto:file:${id}`, JSON.stringify({ ...t.archivo, b64: b.archivo.b64 }));
  const mes = fecha.slice(0, 7); const l = await leerMes(env, mes); l.push(t); await guardarMes(env, mes, l);
  const m = await monedero(env, n);
  return { resultado: { ticket: t, monedero: m, texto: b.pago === "propio" ? `Ticket de ${eur(importe)} guardado. Te debemos ${eur(m.saldo)} en total.` : `Ticket de ${eur(importe)} pagado por la empresa guardado como justificante.` } };
}

export async function misGastos(env, user, { mes } = {}) {
  const n = nombreReal(env, user) || user;
  const ms = (await meses(env)).slice(-6).reverse();
  if (mes && !ms.includes(mes)) ms.unshift(mes);
  const tickets = [];
  for (const m of ms) for (const t of await leerMes(env, m)) if (t.user === n) tickets.push(t);
  tickets.sort((a, b) => b.fecha.localeCompare(a.fecha) || b.subido.localeCompare(a.subido));
  return { monedero: await monedero(env, n), tickets: tickets.slice(0, 80), categorias: CATEGORIAS, empleado: esEmpleado(env, n) };
}

// Anular un ticket (el propio, el mismo día; o la oficina con motivo). No se borra: queda marcado.
export async function anularTicket(env, user, { id, mes, motivo } = {}) {
  const l = await leerMes(env, mes); const t = l.find((x) => x.id === id);
  if (!t) return { error: "No encontrado." };
  const of = oficina(env, user);
  if (!of && (t.user !== nombreReal(env, user) || madrid(new Date(t.subido)).fecha !== madrid().fecha)) return { error: "Solo puedes anular un ticket tuyo el mismo día. Si no, díselo a Sandra." };
  if (t.anulado) return { error: "Ya está anulado." };
  if (of && !String(motivo || "").trim() && t.user !== nombreReal(env, user)) return { error: "Pon el motivo." };
  Object.assign(t, { anulado: new Date().toISOString(), anulado_por: user, motivo_anulado: String(motivo || "").slice(0, 200) });
  await guardarMes(env, mes, l);
  return { resultado: { ok: true } };
}

export async function archivoTicket(env, user, id) {
  const f = await env.DAN_KV.get(`gasto:file:${String(id || "").replace(/[^\w-]/g, "")}`, "json");
  if (!f) return null;
  if (oficina(env, user)) return f;
  // un empleado solo ve los suyos
  for (const m of (await meses(env)).slice(-24)) if ((await leerMes(env, m)).some((t) => t.id === id && t.user === nombreReal(env, user))) return f;
  return null;
}

// Vista de Sandra: tickets del mes por empleado y saldos
export async function equipoGastos(env, user, { mes } = {}) {
  if (!oficina(env, user)) return { error: "Solo RR. HH. y dirección." };
  return { resultado: await datosEquipo(env, mes) };
}
export async function datosEquipo(env, mes) {
  mes = /^\d{4}-\d{2}$/.test(mes || "") ? mes : madrid().mes;
  const l = (await leerMes(env, mes)).sort((a, b) => a.fecha.localeCompare(b.fecha));
  const personas = [];
  for (const n of empleadosG(env)) {
    const ts = l.filter((t) => t.user === n);
    const vivos = ts.filter((t) => !t.anulado);
    personas.push({ user: n, tickets: ts, empresa: r2(vivos.filter((t) => t.pago === "empresa").reduce((a, t) => a + t.importe, 0)), propio: r2(vivos.filter((t) => t.pago === "propio").reduce((a, t) => a + t.importe, 0)), monedero: await monedero(env, n) });
  }
  const tot = { empresa: r2(personas.reduce((a, p) => a + p.empresa, 0)), propio: r2(personas.reduce((a, p) => a + p.propio, 0)), a_devolver: r2(personas.reduce((a, p) => a + p.monedero.saldo, 0)) };
  return { mes, personas, total: tot, categorias: CATEGORIAS };
}

export async function reembolsar(env, user, { para, importe, nota } = {}) {
  if (!oficina(env, user)) return { error: "Solo RR. HH. y dirección." };
  const n = nombreReal(env, para); if (!n) return { error: "¿A quién?" };
  const m = await monedero(env, n);
  const imp = importe == null || importe === "" ? m.saldo : r2(String(importe).replace(",", "."));
  if (!(imp > 0)) return { error: "No hay nada que devolver." };
  if (imp > m.saldo + 0.001) return { error: `Solo se le deben ${eur(m.saldo)}.` };
  const k = `gasto:mov:${norm(n)}`; const movs = (await env.DAN_KV.get(k, "json")) || [];
  movs.push({ fecha: madrid().fecha, importe: imp, por: user, nota: String(nota || "").slice(0, 120) });
  await env.DAN_KV.put(k, JSON.stringify(movs));
  return { resultado: { texto: `Reembolso de ${eur(imp)} a ${n} anotado. Le quedan ${eur(m.saldo - imp)} pendientes.`, monedero: await monedero(env, n) } };
}

// ---------- PDF resumen del mes ----------
export async function pdfGastos(env, mes) {
  const datos = await datosEquipo(env, mes); mes = datos.mes;
  const emp = EMPRESAS.DOTICS;
  const pdf = await PDFDocument.create(); pdf.setTitle(`Gastos ${mes}`); pdf.setAuthor(emp.razonSocial);
  const F = await pdf.embedFont(StandardFonts.Helvetica), B = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logo = emp.logoPng ? await pdf.embedPng(Uint8Array.from(atob(emp.logoPng), (c) => c.charCodeAt(0))).catch(() => null) : null;
  const [cr, cg, cb] = emp.color || [0.24, 0.22, 0.55];
  const MORADO = rgb(cr, cg, cb), CLARO = rgb(0.93, 0.92, 0.97), NARANJA = rgb(0.96, 0.55, 0.15), GRIS = rgb(0.45, 0.45, 0.5), ZEBRA = rgb(0.97, 0.97, 0.98), BLANCO = rgb(1, 1, 1), VERDE = rgb(0.13, 0.55, 0.35);
  const W = 595, H = 842, M = 36;
  const limpia = (s) => String(s ?? "").replace(/[–—]/g, "-").replace(/[^\x20-\xFF€]/g, "");
  let page, y, nPag = 0;
  const t = (s, x, yy, size = 9, font = F, color = rgb(0.1, 0.1, 0.15)) => page.drawText(limpia(s), { x, y: yy, size, font, color });
  const tDer = (s, x, yy, size = 9, font = F, color) => t(s, x - font.widthOfTextAtSize(limpia(s), size), yy, size, font, color);
  const corta = (s, w, size = 8.5, font = F) => { s = limpia(s); while (s && font.widthOfTextAtSize(s, size) > w) s = s.slice(0, -2); return s; };
  const [yy, mm] = mes.split("-"); const nomMes = new Date(+yy, +mm - 1, 15).toLocaleDateString("es-ES", { month: "long", year: "numeric" }); const NomMes = nomMes[0].toUpperCase() + nomMes.slice(1);
  const nueva = () => {
    page = pdf.addPage([W, H]); nPag++;
    page.drawRectangle({ x: 0, y: H - 6, width: W, height: 6, color: MORADO }); page.drawRectangle({ x: 0, y: H - 8, width: W, height: 2, color: NARANJA });
    if (logo) { const k = 46 / logo.height; page.drawImage(logo, { x: M, y: H - 66, width: logo.width * k, height: 46 }); }
    tDer("GASTOS Y TICKETS", W - M, H - 36, 17, B, MORADO); tDer(NomMes, W - M, H - 54, 12, B, NARANJA);
    page.drawRectangle({ x: 0, y: 0, width: W, height: 22, color: MORADO });
    t(`${emp.razonSocial} · CIF ${emp.cif}`, M, 8, 7, F, BLANCO); tDer(`Gastos ${NomMes} · pág. ${nPag}`, W - M, 8, 7, F, BLANCO);
    y = H - 92;
  };
  const sitio = (h) => { if (y - h < 40) nueva(); };
  nueva();
  // KPIs
  const kpis = [["Pagado por la empresa", eur(datos.total.empresa)], ["Pagado por empleados", eur(datos.total.propio)], ["Pendiente de devolver", eur(datos.total.a_devolver)], ["Tickets", String(datos.personas.reduce((a, p) => a + p.tickets.filter((x) => !x.anulado).length, 0))]];
  const kw = (W - 2 * M - 18) / 4;
  kpis.forEach(([lab, v], i) => { const x = M + i * (kw + 6); page.drawRectangle({ x, y: y - 46, width: kw, height: 46, color: CLARO, borderColor: MORADO, borderWidth: 0.6 }); t(v, x + 8, y - 22, 13, B, i === 2 ? NARANJA : MORADO); t(lab, x + 8, y - 37, 7.5, F, GRIS); });
  y -= 64;
  // Resumen por empleado
  t("RESUMEN POR EMPLEADO", M, y, 10, B, MORADO); y -= 6;
  const cols = [[M, "Empleado"], [M + 170, "Empresa"], [M + 270, "Propio (mes)"], [M + 380, "Pendiente total a devolver"]];
  page.drawRectangle({ x: M, y: y - 16, width: W - 2 * M, height: 16, color: MORADO }); cols.forEach(([x, h]) => t(h, x + 4, y - 11, 8, B, BLANCO)); y -= 16;
  datos.personas.forEach((p, i) => { if (i % 2) page.drawRectangle({ x: M, y: y - 15, width: W - 2 * M, height: 15, color: ZEBRA }); t(p.user, M + 4, y - 11, 9, B); t(eur(p.empresa), M + 174, y - 11); t(eur(p.propio), M + 274, y - 11); t(eur(p.monedero.saldo), M + 384, y - 11, 9, B, p.monedero.saldo > 0 ? NARANJA : VERDE); y -= 15; });
  y -= 18;
  // Detalle de tickets por empleado
  for (const p of datos.personas.filter((x) => x.tickets.length)) {
    sitio(60); t(p.user.toUpperCase(), M, y, 10, B, MORADO); y -= 6;
    const c = [[M, "Fecha"], [M + 55, "Comercio"], [M + 175, "Concepto"], [M + 335, "Categoría"], [M + 420, "Pago"], [W - M - 4, "Importe"]];
    page.drawRectangle({ x: M, y: y - 15, width: W - 2 * M, height: 15, color: CLARO }); c.forEach(([x, h], k) => (k === 5 ? tDer(h, x, y - 10.5, 8, B, MORADO) : t(h, x + 4, y - 10.5, 8, B, MORADO))); y -= 15;
    p.tickets.forEach((x, i) => {
      sitio(16); if (i % 2) page.drawRectangle({ x: M, y: y - 14, width: W - 2 * M, height: 14, color: ZEBRA });
      const col = x.anulado ? GRIS : rgb(0.1, 0.1, 0.15);
      t(x.fecha.slice(8, 10) + "/" + x.fecha.slice(5, 7), M + 4, y - 10, 8.5, F, col); t(corta(x.comercio || "-", 115), M + 59, y - 10, 8.5, F, col); t(corta((x.anulado ? "ANULADO · " : "") + (x.concepto || "-"), 155), M + 179, y - 10, 8.5, F, col);
      t(CATEGORIAS[x.categoria] || "-", M + 339, y - 10, 8.5, F, col); t(x.pago === "propio" ? "Empleado" : "Empresa", M + 424, y - 10, 8.5, x.pago === "propio" ? B : F, x.pago === "propio" ? NARANJA : col); tDer(eur(x.importe), W - M - 4, y - 10, 8.5, B, col); y -= 14;
    });
    sitio(16); tDer(`Empresa ${eur(p.empresa)} · Empleado ${eur(p.propio)}`, W - M - 4, y - 11, 8.5, B, MORADO); y -= 26;
  }
  sitio(40); t("Los tickets pagados por la empresa solo se guardan como justificante. Los pagados por el empleado suman a su saldo hasta que se le reembolsan.", M, y, 7.5, F, GRIS);
  return await pdf.save();
}

const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
// Informe mensual a Sandra: PDF resumen + todos los tickets (en varios correos si pesan mucho)
export async function informeGastos(env, { mes, forzar = false } = {}) {
  if (!mes) { const d = new Date(); d.setUTCDate(1); d.setUTCHours(12); d.setUTCDate(0); mes = madrid(d).mes; }
  const k = `gasto:informe:${mes}`;
  if (!forzar && await env.DAN_KV.get(k)) return { ok: true, ya: true };
  if (!forzar) await env.DAN_KV.put(k, "enviando", { expirationTtl: 3 * 3600 });
  const tickets = (await leerMes(env, mes)).filter((x) => !x.anulado).sort((a, b) => a.user.localeCompare(b.user) || a.fecha.localeCompare(b.fecha));
  if (!tickets.length && !forzar) { await env.DAN_KV.put(k, "sin tickets"); return { ok: true, vacio: true }; }
  const pdf = b64(await pdfGastos(env, mes));
  const adj = [];
  for (const x of tickets) {
    const f = await env.DAN_KV.get(`gasto:file:${x.id}`, "json"); if (!f) continue;
    const ext = f.mime === "application/pdf" ? "pdf" : f.mime === "image/png" ? "png" : "jpg";
    adj.push({ filename: `${x.fecha}_${x.user}_${(x.comercio || "ticket").replace(/[^\wÀ-ÿ]+/g, "-").slice(0, 25)}_${String(x.importe).replace(".", ",")}EUR_${x.pago}.${ext}`, content: f.b64 });
  }
  // Graph acepta unos 3 MB por correo: se reparten los tickets en lotes
  const lotes = [[]]; let peso = pdf.length;
  for (const a of adj) { if (peso + a.content.length > 2.8e6 && lotes.at(-1).length) { lotes.push([]); peso = 0; } lotes.at(-1).push(a); peso += a.content.length; }
  const [y, m] = mes.split("-"); const nomMes = new Date(+y, +m - 1, 15).toLocaleDateString("es-ES", { month: "long", year: "numeric" });
  const to = env.GASTOS_EMAIL || env.RRHH_EMAIL || env.FICHAJE_EMAIL || "s.alvira@dotics.es";
  for (let i = 0; i < lotes.length; i++) {
    const r = await enviarEmail(env, { microsoft: true, to, subject: `Gastos y tickets de ${nomMes}${lotes.length > 1 ? ` (${i + 1}/${lotes.length})` : ""}`,
      html: i === 0 ? `<p>Hola, Sandra:</p><p>Te adjunto el resumen de gastos de <b>${nomMes}</b> (PDF) y ${tickets.length ? `los ${tickets.length} tickets` : "ningún ticket"}${lotes.length > 1 ? `, repartidos en ${lotes.length} correos` : ""}. En el nombre de cada archivo va la fecha, el empleado, el comercio, el importe y quién lo pagó.</p><p>Los reembolsos se marcan en DAN (💶 Gastos → Equipo).</p><p>— DAN</p>` : `<p>Más tickets de ${nomMes} (${i + 1}/${lotes.length}).</p><p>— DAN</p>`,
      attachments: i === 0 ? [{ filename: `Gastos-${mes}.pdf`, content: pdf }, ...lotes[i]] : lotes[i] });
    if (!r.ok) { if (!forzar) await env.DAN_KV.delete(k); return { ok: false, motivo: await r.text().catch(() => "") }; }
  }
  if (!forzar) await env.DAN_KV.put(k, new Date().toISOString());
  return { ok: true, to, mes, tickets: tickets.length, correos: lotes.length };
}
export async function cronGastos(env) {
  const hoy = madrid();
  if (hoy.fecha.endsWith("-01") && hoy.min >= 7 * 60) await informeGastos(env).catch((e) => console.error("Informe gastos", e?.message));
}

export const TOOL_GASTOS = {
  name: "gastos",
  description: "Tickets de gastos. accion 'mi_saldo' (lo que la empresa le debe al empleado por gastos pagados con su dinero) y 'mis_tickets'. Para SUBIR un ticket hace falta la foto: dile que pulse 💶 Gastos (o 👤 → Gastos) y haga la foto. Solo Sandra/dirección: 'equipo' (mes AAAA-MM: totales y saldos), 'reembolsar' (para, importe opcional: si no, todo el saldo; pregunta antes de anotarlo).",
  input_schema: { type: "object", properties: { accion: { type: "string", enum: ["mi_saldo", "mis_tickets", "equipo", "reembolsar"] }, mes: { type: "string" }, para: { type: "string" }, importe: { type: "number" } }, required: ["accion"] },
};
export async function gastosTool(env, input = {}, user) {
  if (!env.DAN_KV) return { error: "No disponible." };
  const a = input.accion;
  if (a === "mi_saldo") { if (!esEmpleado(env, user)) return { error: "No tienes monedero de gastos." }; return { resultado: await monedero(env, user) }; }
  if (a === "mis_tickets") { const g = await misGastos(env, user); return { resultado: g.tickets.slice(0, 15).map((t) => ({ fecha: t.fecha, importe: t.importe, comercio: t.comercio, pago: t.pago, anulado: !!t.anulado })) }; }
  if (!oficina(env, user)) return { error: "Eso solo lo ve Sandra." };
  if (a === "equipo") { const e = await equipoGastos(env, user, input); return e.error ? e : { resultado: { mes: e.resultado.mes, total: e.resultado.total, personas: e.resultado.personas.map((p) => ({ user: p.user, empresa: p.empresa, propio: p.propio, pendiente: p.monedero.saldo })) } }; }
  if (a === "reembolsar") return await reembolsar(env, user, input);
  return { error: "Acción desconocida." };
}
