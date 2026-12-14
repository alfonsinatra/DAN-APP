// STEL Order (ERP de DOTICS): consultar presupuestos y clientes, y crear en STEL los presupuestos de DAN.
// Secreto en Cloudflare: STEL_APIKEY_DOTICS (STEL → Funcionalidades → API → Nuevo). NANS de momento no.
// Variables opcionales:
//   STEL_CREAR="0"   no crear en STEL los presupuestos de DAN (solo consultar)
//   STEL_ITEM_ID     id del servicio de STEL que se usa en las líneas (si no, DAN usa/crea el servicio «Partida DAN»)
// Docs: https://app.stelorder.com/app/indexapi.html. Plan Business: 60 peticiones/min y 1000/día,
// por eso las listas se guardan en KV un rato y la búsqueda de texto se hace aquí (la API solo filtra por igualdad).

const BASE = "https://app.stelorder.com/app";
const norm = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const TTL_PRES = 10 * 60;
const TTL_CLIENTES = 12 * 3600;
const TTL_ESTADOS = 24 * 3600;

export const stelConfigurado = (env, empresa = "DOTICS") => empresa === "DOTICS" && !!env.STEL_APIKEY_DOTICS;

async function stel(env, path, { method = "GET", params, body } = {}) {
  const q = params ? "?" + new URLSearchParams(params).toString() : "";
  const r = await fetch(`${BASE}${path}${q}`, {
    method,
    headers: { APIKEY: env.STEL_APIKEY_DOTICS, Accept: "application/json", ...(body ? { "Content-Type": "application/json; charset=utf-8" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const txt = await r.text();
  if (!r.ok) {
    console.error("STEL", method, path, r.status, txt.slice(0, 300));
    if (r.status === 401 || r.status === 403) throw new Error("STEL no acepta la clave (revisa STEL_APIKEY_DOTICS en Cloudflare).");
    if (r.status === 429) throw new Error("STEL: se ha pasado el límite de peticiones (60 por minuto o 1000 al día). Prueba más tarde.");
    throw new Error(`STEL respondió ${r.status}: ${txt.slice(0, 200)}`);
  }
  try { return JSON.parse(txt); } catch { return txt; }
}

// Para saber en qué paso falla STEL
async function paso(nombre, fn) {
  try { return await fn(); } catch (e) { throw new Error(`STEL falló ${nombre}: ${e.message}`); }
}

async function cache(env, clave, ttl, cargar) {
  if (env.DAN_KV) {
    const c = await env.DAN_KV.get(clave, "json").catch(() => null);
    if (c) return c;
  }
  const v = await cargar();
  if (env.DAN_KV) await env.DAN_KV.put(clave, JSON.stringify(v), { expirationTtl: ttl }).catch(() => {});
  return v;
}

// Lista paginada (500 por página como máximo)
async function todos(env, path, params = {}, maxPaginas = 6) {
  const out = [];
  for (let p = 0; p < maxPaginas; p++) {
    const r = await stel(env, path, { params: { ...params, limit: 500, start: p * 500 } });
    const arr = Array.isArray(r) ? r : [];
    out.push(...arr);
    if (arr.length < 500) break;
  }
  return out;
}

const fecha = (s) => (s ? String(s).slice(0, 10).split("-").reverse().join("/") : "");
const eur = (n) => (typeof n === "number" ? n.toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €" : "");

// ---------- Clientes ----------

const cliCompacto = (c, potencial) => ({
  id: c.id, potencial: potencial || undefined, ref: c["full-reference"] || c.reference || "",
  nombre: c.name || "", razon: c["legal-name"] || "", cif: c["tax-identification-number"] || "",
  tel: [c.phone, c.phone2].filter(Boolean).join(" / "), email: c.email || "",
});

async function clientes(env) {
  return cache(env, "stel:clientes", TTL_CLIENTES, async () => {
    const [cli, pot] = await Promise.all([
      todos(env, "/clients", { sort: "id:asc" }),
      todos(env, "/potentialClients", { sort: "id:asc" }, 2).catch(() => []),
    ]);
    return [...cli.filter((c) => !c.deleted).map((c) => cliCompacto(c)), ...pot.filter((c) => !c.deleted).map((c) => cliCompacto(c, true))];
  });
}

const nombreCliente = (c) => c ? (c.razon && c.nombre && norm(c.razon) !== norm(c.nombre) ? `${c.nombre} (${c.razon})` : c.nombre || c.razon) : "";

// Todas las palabras del texto tienen que aparecer. Tolera fallos típicos del dictado:
// letras dobles ("Asa" = "Assa"), b/v, h muda y tildes.
const suave = (s) => norm(s).replace(/v/g, "b").replace(/h/g, "").replace(/(.)\1+/g, "$1");
function coincide(texto, ...campos) {
  const pal = suave(texto).split(" ").filter((w) => w.length > 1);
  if (!pal.length) return true;
  const h = suave(campos.join(" "));
  return pal.every((w) => h.includes(w));
}

// ---------- Presupuestos ----------

async function estados(env) {
  return cache(env, "stel:estados", TTL_ESTADOS, async () => {
    const r = await stel(env, "/documentStates", { params: { limit: 500 } }).catch(() => []);
    return Object.fromEntries((Array.isArray(r) ? r : []).map((s) => [s.id, s.name]));
  });
}

const presCompacto = (p, tipo) => ({
  id: p.id, tipo, ref: p["full-reference"] || p.reference || "", titulo: p.title || "", fecha: (p.date || "").slice(0, 10),
  cliente_id: p["account-id"], estado_id: p["document-state-id"], base: p["subtotal-amount"], total: p["total-amount"],
  lineas: (p.lines || []).filter((l) => !l.deleted).map((l) => l["line-type"] === "SECTION"
    ? { s: l["item-name"] || "" }
    : { n: l["item-name"] || "", d: String(l["item-description"] || "").slice(0, 150), r: l["item-reference"] || "", u: l.units, p: l["item-base-price"], dto: l["discount-percentage"] || 0, t: l["total-amount"] }),
});

// Los más recientes (presupuestos de trabajo = SAT, que es lo que usa DOTICS, y de venta)
async function presupuestosRecientes(env) {
  return cache(env, "stel:presupuestos", TTL_PRES, async () => {
    const [trab, venta] = await Promise.all([
      todos(env, "/workEstimates", { sort: "date:desc" }, 1),
      todos(env, "/salesEstimates", { sort: "date:desc" }, 1).catch(() => []),
    ]);
    return [...trab.filter((p) => !p.deleted).map((p) => presCompacto(p, "trabajo")), ...venta.filter((p) => !p.deleted).map((p) => presCompacto(p, "venta"))];
  });
}

// Todos los presupuestos de unos clientes concretos (toda la historia, no solo los recientes)
async function presupuestosDeClientes(env, ids) {
  const out = [];
  for (const id of ids) {
    const [trab, venta] = await Promise.all([
      todos(env, "/workEstimates", { "account-id": id, sort: "date:desc" }, 2),
      todos(env, "/salesEstimates", { "account-id": id, sort: "date:desc" }, 1).catch(() => []),
    ]);
    out.push(...trab.filter((p) => !p.deleted).map((p) => presCompacto(p, "trabajo")), ...venta.filter((p) => !p.deleted).map((p) => presCompacto(p, "venta")));
  }
  return out;
}

async function buscarPresupuestos(env, { texto = "", cliente = "", estado = "" }) {
  const [cli, est] = await Promise.all([clientes(env).catch(() => []), estados(env)]);
  const delCliente = cliente ? cli.filter((c) => coincide(cliente, c.nombre, c.razon, c.cif)) : [];
  const directo = delCliente.length > 0 && delCliente.length <= 4;
  const lista = directo ? await presupuestosDeClientes(env, delCliente.map((c) => c.id)) : await presupuestosRecientes(env);
  const porId = new Map(cli.filter((c) => !c.potencial).map((c) => [c.id, c]));
  const porIdPot = new Map(cli.filter((c) => c.potencial).map((c) => [c.id, c]));
  const nom = (id) => nombreCliente(porId.get(id) || porIdPot.get(id));
  const res = lista.filter((p) => {
    const n = nom(p.cliente_id);
    if (cliente && !coincide(cliente, n)) return false;
    if (estado && !coincide(estado, est[p.estado_id] || "")) return false;
    return coincide(texto, p.ref, p.titulo, n, ...p.lineas.map((l) => (l.s || `${l.n} ${l.d} ${l.r}`)));
  }).sort((a, b) => (b.fecha || "").localeCompare(a.fecha || ""));
  return {
    encontrados: res.length,
    nota: (directo ? `Busco en todos los presupuestos de ${delCliente.map(nombreCliente).join(", ")} en STEL (DOTICS).` : `Busco en los ${lista.length} presupuestos más recientes de STEL (DOTICS).`) + (res.length > 15 ? " Muestro los 15 más recientes; afina la búsqueda si no está." : ""),
    presupuestos: res.slice(0, 15).map((p) => ({ id: p.id, tipo: p.tipo, referencia: p.ref, titulo: p.titulo, fecha: fecha(p.fecha), cliente: nom(p.cliente_id), estado: est[p.estado_id] || "", base: eur(p.base), total_con_iva: eur(p.total) })),
  };
}

// Series de DOTICS en STEL: PRT presupuesto de trabajo, PDT pedido de trabajo, ABT albarán de trabajo, FAC factura
const TIPOS = {
  trabajo: { ruta: "/workEstimates", nombre: "presupuesto de trabajo", serie: "PRT" },
  venta: { ruta: "/salesEstimates", nombre: "presupuesto de venta" },
  pedido: { ruta: "/workOrders", nombre: "pedido de trabajo", serie: "PDT" },
  albaran: { ruta: "/workDeliveryNotes", nombre: "albarán de trabajo", serie: "ABT" },
  factura: { ruta: "/ordinaryInvoices", nombre: "factura", serie: "FAC" },
};
const tipoDeSerie = (ref) => Object.keys(TIPOS).find((k) => TIPOS[k].serie && norm(ref).replace(/[\s.-]/g, "").startsWith(TIPOS[k].serie.toLowerCase()));

// "PRT 2896" → "PRT02896" (y también tal cual)
function variantesRef(ref) {
  const r = String(ref || "").toUpperCase().replace(/[\s.-]/g, "");
  const m = r.match(/^([A-Z]+)(\d+)$/);
  const out = new Set([r]);
  if (m) for (const n of [5, 6, 4]) out.add(m[1] + m[2].padStart(n, "0"));
  return [...out];
}

// Documento crudo de STEL por id+tipo o por referencia
async function obtenerDoc(env, { id, tipo = "", referencia = "" }) {
  if (!id && referencia) {
    const tipos = tipo && TIPOS[tipo] ? [tipo] : tipoDeSerie(referencia) ? [tipoDeSerie(referencia)] : ["trabajo", "venta", "pedido", "albaran", "factura"];
    for (const t of tipos) {
      for (const v of variantesRef(referencia)) {
        const r = await stel(env, TIPOS[t].ruta, { params: { "full-reference": v, limit: 5 } }).catch(() => []);
        const m = Array.isArray(r) ? r.find((x) => !x.deleted) : null;
        if (m) { id = m.id; tipo = t; break; }
      }
      if (id) break;
    }
    if (!id) return { error: `No encuentro ${referencia} en STEL. Prueba a buscarlo por cliente o texto.` };
  }
  if (!id) return { error: "Falta el id o la referencia del documento." };
  if (!TIPOS[tipo]) tipo = "trabajo";
  const crudo = await stel(env, `${TIPOS[tipo].ruta}/${id}`);
  const obj = Array.isArray(crudo) ? crudo[0] : crudo;
  if (!obj || typeof obj !== "object" || !obj.id) return { error: "STEL no ha devuelto ese documento." };
  return { obj, tipo };
}

async function verDocumento(env, args) {
  const d = await obtenerDoc(env, args);
  if (d.error) return d;
  const { obj, tipo } = d;
  const p = presCompacto(obj, tipo);
  const [cli, est] = await Promise.all([clientes(env).catch(() => []), estados(env)]);
  const c = cli.find((x) => x.id === p.cliente_id);
  return {
    referencia: p.ref, tipo: TIPOS[tipo].nombre, titulo: p.titulo, fecha: fecha(p.fecha),
    cliente: c ? { nombre: nombreCliente(c), cif: c.cif, telefono: c.tel, email: c.email } : { id: p.cliente_id },
    estado: est[p.estado_id] || "", base: eur(p.base), total_con_iva: eur(p.total),
    ...(tipo === "factura" ? { cobrado: eur(obj["paid-total-amount"] || 0), pendiente: eur(Math.round(((obj["total-amount"] || 0) - (obj["paid-total-amount"] || 0)) * 100) / 100) } : {}),
    lineas: p.lineas.map((l) => (l.s !== undefined ? { capitulo: l.s } : { ref: l.r, concepto: l.n, descripcion: l.d, uds: l.u, precio: eur(l.p), dto: l.dto ? l.dto + " %" : "", importe: eur(l.t) })),
  };
}

// Pedidos (PDT), albaranes (ABT) y facturas (FAC): por cliente (todo su historial) o entre los 500 más recientes
async function buscarDocumentos(env, { tipo = "", texto = "", cliente = "" }) {
  if (!["pedido", "albaran", "factura"].includes(tipo)) return { error: "Tipo de documento: pedido, albaran o factura (para presupuestos usa buscar_presupuestos)." };
  const T = TIPOS[tipo];
  const [cli, est] = await Promise.all([clientes(env).catch(() => []), estados(env)]);
  const delCliente = cliente ? cli.filter((c) => !c.potencial && coincide(cliente, c.nombre, c.razon, c.cif)) : [];
  if (cliente && !delCliente.length) return { error: `No encuentro el cliente «${cliente}» en STEL.` };
  const directo = delCliente.length > 0 && delCliente.length <= 4;
  let lista = [];
  if (directo) for (const c of delCliente) lista.push(...(await todos(env, T.ruta, { "account-id": c.id, sort: "date:desc" }, 2)).filter((x) => !x.deleted).map((x) => presCompacto(x, tipo)));
  else lista = await cache(env, "stel:docs:" + tipo, TTL_PRES, async () => (await todos(env, T.ruta, { sort: "date:desc" }, 1)).filter((x) => !x.deleted).map((x) => presCompacto(x, tipo)));
  const porId = new Map(cli.filter((c) => !c.potencial).map((c) => [c.id, c]));
  const nom = (id) => nombreCliente(porId.get(id));
  const res = lista.filter((p) => (!cliente || directo || coincide(cliente, nom(p.cliente_id))) && coincide(texto, p.ref, p.titulo, nom(p.cliente_id), ...p.lineas.map((l) => l.s || `${l.n} ${l.d} ${l.r}`)))
    .sort((a, b) => (b.fecha || "").localeCompare(a.fecha || ""));
  return { resultado: {
    tipo: T.nombre, encontrados: res.length,
    nota: (directo ? `Todos los documentos (${T.nombre}) de ${delCliente.map(nombreCliente).join(", ")}.` : `Entre los ${lista.length} más recientes.`) + (res.length > 15 ? " Muestro los 15 más recientes." : ""),
    documentos: res.slice(0, 15).map((p) => ({ id: p.id, tipo, referencia: p.ref, titulo: p.titulo, fecha: fecha(p.fecha), cliente: nom(p.cliente_id), estado: est[p.estado_id] || "", base: eur(p.base), total_con_iva: eur(p.total) })),
  } };
}

async function buscarClientes(env, { texto = "" }) {
  const cli = await clientes(env);
  const t = norm(texto).replace(/[\s.-]/g, "");
  const res = cli.filter((c) => coincide(texto, c.nombre, c.razon, c.cif, c.email, c.tel, c.ref) || (t.length >= 6 && (norm(c.cif).replace(/[\s.-]/g, "") === t || norm(c.tel).replace(/[\s.-]/g, "").includes(t))));
  return {
    encontrados: res.length,
    clientes: res.slice(0, 15).map((c) => ({ nombre: nombreCliente(c), cif: c.cif, telefono: c.tel, email: c.email, referencia: c.ref, tipo: c.potencial ? "cliente potencial" : "cliente" })),
  };
}


// ---------- Facturas pendientes ----------

async function facturasPendientes(env, { cliente = "" }) {
  if (!cliente.trim()) return { error: "Dime de qué cliente quieres ver las facturas." };
  const cli = (await clientes(env)).filter((c) => !c.potencial && coincide(cliente, c.nombre, c.razon, c.cif));
  if (!cli.length) return { error: `No encuentro el cliente «${cliente}» en STEL. Prueba con otra forma del nombre o con el CIF.` };
  if (cli.length > 4) return { resultado: { aviso: "Hay varios clientes con ese nombre; pregunta cuál.", clientes: cli.slice(0, 10).map((c) => ({ nombre: nombreCliente(c), cif: c.cif })) } };
  const salida = [];
  for (const c of cli) {
    const f = await todos(env, "/ordinaryInvoices", { "account-id": c.id, sort: "date:desc" }, 2);
    const pend = f.filter((x) => !x.deleted && Math.round(((x["total-amount"] || 0) - (x["paid-total-amount"] || 0)) * 100) > 0);
    const total = pend.reduce((n, x) => n + (x["total-amount"] || 0) - (x["paid-total-amount"] || 0), 0);
    salida.push({
      cliente: nombreCliente(c), cif: c.cif, facturas_pendientes: pend.length, importe_pendiente: eur(Math.round(total * 100) / 100),
      facturas: pend.slice(0, 25).map((x) => ({ referencia: x["full-reference"] || x.reference, fecha: fecha(x.date), titulo: x.title || "", total: eur(x["total-amount"]), cobrado: eur(x["paid-total-amount"] || 0), pendiente: eur(Math.round(((x["total-amount"] || 0) - (x["paid-total-amount"] || 0)) * 100) / 100) })),
    });
  }
  return { resultado: { nota: "Facturas ordinarias de DOTICS en STEL con importe sin cobrar (total menos cobrado).", resultados: salida } };
}

// ---------- Catálogo (productos y servicios) ----------

async function catalogo(env) {
  return cache(env, "stel:catalogo2", TTL_CLIENTES, async () => {
    const [prod, serv] = await Promise.all([todos(env, "/products", { sort: "id:asc" }), todos(env, "/services", { sort: "id:asc" }, 2).catch(() => [])]);
    const c = (x, tipo) => ({ id: x.id, t: tipo, r: x["full-reference"] || x.reference || "", n: x.name || "", d: String(x.description || "").slice(0, 160), pv: x["sales-price"], pc: x["purchase-price"], iva: x["primary-tax-percentage"], st: x["real-stock"], dto: x["discount-percentage"] || 0, cb: x.barcode || "" });
    return [...prod.filter((x) => !x.deleted && !x.inactive).map((x) => c(x, "producto")), ...serv.filter((x) => !x.deleted && !x.inactive && x.name !== NOMBRE_ITEM).map((x) => c(x, "servicio"))];
  });
}

async function buscarCatalogo(env, { texto = "" }, { admin = false } = {}) {
  if (!texto.trim()) return { error: "Dime qué artículo buscas (marca, modelo o referencia)." };
  const cat = await catalogo(env);
  const res = cat.filter((x) => coincide(texto, x.r, x.n, x.d, x.cb));
  return { resultado: {
    encontrados: res.length,
    nota: "Precios de venta sin IVA de la ficha de STEL (DOTICS)." + (admin ? " El coste es interno: no lo digas delante del cliente." : ""),
    articulos: res.slice(0, 15).map((x) => ({ tipo: x.t, referencia: x.r, nombre: x.n, descripcion: x.d, precio_venta: eur(x.pv), dto: x.dto ? x.dto + " %" : "", iva: x.iva != null ? x.iva + " %" : "", stock: x.t === "producto" && x.st != null ? x.st : undefined, ...(admin ? { coste: eur(x.pc) } : {}) })),
  } };
}


// ---------- Convertir: PRT → PDT → ABT → FAC (factura solo en borrador y solo si STEL_FACTURAS="borrador") ----------

const SIGUIENTE = { trabajo: "pedido", pedido: "albaran", albaran: "factura" };

async function convertirDoc(env, { id, tipo = "", referencia = "", destino = "" }, tecnico) {
  const d = await obtenerDoc(env, { id, tipo, referencia });
  if (d.error) return d;
  const { obj } = d;
  const origen = d.tipo;
  destino = destino || SIGUIENTE[origen];
  if (SIGUIENTE[origen] !== destino) return { error: `Solo se puede pasar de PRT a PDT, de PDT a ABT y de ABT a FAC. ${obj["full-reference"] || ""} es un ${TIPOS[origen].nombre}.` };
  if (destino === "factura" && env.STEL_FACTURAS !== "borrador") return { error: "DAN no crea facturas: la factura se hace en STEL desde el albarán." };
  const refOrigen = obj["full-reference"] || obj.reference || "";
  const marca = `stel:conv:${origen}:${obj.id}`;
  const previa = env.DAN_KV ? await env.DAN_KV.get(marca).catch(() => null) : null;
  if (previa) return { error: `${refOrigen} ya se convirtió con DAN en ${previa}. No lo duplico; si hace falta otro, hazlo en STEL.` };
  const lines = [];
  for (const l of obj.lines || []) {
    if (l.deleted || l["line-type"] === "DOCUMENT") continue;
    if (l["line-type"] === "SECTION") { lines.push({ "line-type": "SECTION", "item-name": l["item-name"] || "", "item-description": l["item-description"] || "" }); continue; }
    if (!l["item-id"]) continue;
    lines.push({ "line-type": "ITEM", "item-id": l["item-id"], "item-name": l["item-name"] || "", "item-description": l["item-description"] || "",
      "item-base-price": l["item-base-price"] ?? 0, units: l.units ?? 1, "discount-percentage": l["discount-percentage"] || 0,
      ...(l["primary-tax-percentage"] != null ? { "primary-tax-percentage": l["primary-tax-percentage"] } : {}) });
  }
  if (!lines.some((l) => l["line-type"] === "ITEM")) return { error: `${refOrigen} no tiene líneas que pasar.` };
  const body = { "account-id": obj["account-id"], title: obj.title || "", "parent-document-id": obj.id,
    "private-comments": `Generado por DAN desde ${refOrigen} a petición de ${tecnico}.`, lines };
  if (destino === "factura") {
    const est = await stel(env, "/documentStates", { params: { limit: 500 } }).catch(() => []);
    const borr = (Array.isArray(est) ? est : []).find((e) => /borrador|draft/i.test(e.name || ""));
    if (!borr) return { error: "No encuentro el estado Borrador de facturas en STEL; no creo la factura." };
    body["document-state-id"] = borr.id;
    body["private-comments"] += " BORRADOR: revisar y emitir en STEL (DAN no emite ni envía a Verifactu).";
  }
  const nuevo = await stel(env, TIPOS[destino].ruta, { method: "POST", body });
  const ref = nuevo?.["full-reference"] || nuevo?.reference || `id ${nuevo?.id}`;
  if (env.DAN_KV) {
    await env.DAN_KV.put(marca, ref).catch(() => {});
    await env.DAN_KV.delete("stel:docs:" + destino).catch(() => {});
  }
  return { resultado: { creado: ref, tipo: TIPOS[destino].nombre, desde: refOrigen, total_con_iva: eur(nuevo?.["total-amount"]),
    nota: destino === "factura" ? "Factura creada en BORRADOR en STEL. No está emitida ni enviada: hay que revisarla y emitirla en STEL." : `Creado en STEL enlazado a ${refOrigen}. No se ha enviado nada al cliente.` } };
}

// ---------- Herramienta de DAN ----------

export const TOOL_STELORDER = {
  name: "stelorder",
  description:
    "Consulta STEL Order, el programa de gestión de DOTICS (solo DOTICS; NANS todavía no está conectado). " +
    "buscar_presupuestos: busca presupuestos por cliente, título, referencia o palabras de las partidas (ej. texto 'Zamudio', cliente 'Assa Abloy'). " +
    "Series de DOTICS: PRT = presupuesto de trabajo, PDT = pedido de trabajo, ABT = albarán de trabajo, FAC = factura. " +
    "ver_documento: detalle con todas las líneas de cualquier documento (con el id y tipo que devuelve una búsqueda, o con la referencia, ej. PRT02896, PDT00123, ABT00456, FAC00789). " +
    "buscar_documentos: pedidos (PDT), albaranes (ABT) o facturas (FAC) por cliente o texto (tipo = pedido, albaran o factura). " +
    "buscar_clientes: datos de un cliente (nombre, CIF, teléfono, correo). " +
    "facturas_pendientes: facturas sin cobrar de un cliente (cliente = nombre o CIF). " +
    "catalogo: precio de venta y stock de un producto o servicio del catálogo (texto = marca, modelo o referencia, ej. 'FAAC 391'). " +
    "convertir: pasa un documento al siguiente paso en STEL (PRT → PDT, PDT → ABT; facturas no) copiando sus líneas y enlazándolo; úsalo SOLO después de que el usuario lo confirme expresamente. " +
    "reintentar: vuelve a crear en STEL un presupuesto de DAN que falló al pasar a STEL (numero = número DAN, ej. DAN-DOT-0010), sin generar otro PDF ni otro correo. " +
    "El resto de acciones son de solo lectura.",
  input_schema: {
    type: "object",
    properties: {
      accion: { type: "string", enum: ["buscar_presupuestos", "ver_documento", "buscar_documentos", "buscar_clientes", "facturas_pendientes", "catalogo", "convertir", "reintentar"] },
      texto: { type: "string", description: "Palabras a buscar (título, referencia, partidas; o nombre/CIF/teléfono del cliente en buscar_clientes)." },
      cliente: { type: "string", description: "buscar_presupuestos, buscar_documentos y facturas_pendientes: nombre (o parte) o CIF del cliente." },
      estado: { type: "string", description: "buscar_presupuestos: estado en STEL (ej. Pendiente, Aceptado). Opcional." },
      id: { type: "integer", description: "ver_documento: id devuelto por la búsqueda." },
      tipo: { type: "string", enum: ["trabajo", "venta", "pedido", "albaran", "factura"], description: "ver_documento: tipo devuelto por la búsqueda. buscar_documentos: pedido, albaran o factura." },
      referencia: { type: "string", description: "ver_documento y convertir: referencia (PRT/PDT/ABT/FAC + número) si no hay id." },
      numero: { type: "string", description: "reintentar: número DAN del presupuesto (ej. DAN-DOT-0010)." },
      destino: { type: "string", enum: ["pedido", "albaran", "factura"], description: "convertir: documento que se crea (por defecto el siguiente paso)." },
    },
    required: ["accion"],
  },
};

export async function stelorderTool(env, input = {}, { admin = false, usuario = "" } = {}) {
  if (!stelConfigurado(env)) return { error: "STEL Order no está conectado: falta el secreto STEL_APIKEY_DOTICS en Cloudflare." };
  try {
    if (input.accion === "buscar_presupuestos") return { resultado: await buscarPresupuestos(env, input) };
    if (input.accion === "ver_presupuesto" || input.accion === "ver_documento") { const r = await verDocumento(env, input); return r.error ? r : { resultado: r }; }
    if (input.accion === "buscar_documentos") return await buscarDocumentos(env, input);
    if (input.accion === "convertir") return await convertirDoc(env, input, usuario);
    if (input.accion === "reintentar") return await reintentar(env, input, usuario);
    if (input.accion === "buscar_clientes") return { resultado: await buscarClientes(env, input) };
    if (input.accion === "facturas_pendientes") return await facturasPendientes(env, input);
    if (input.accion === "catalogo") return await buscarCatalogo(env, input, { admin });
    return { error: "Acción desconocida." };
  } catch (e) {
    return { error: e.message || "Error al consultar STEL." };
  }
}

// ---------- Crear en STEL el presupuesto que ha hecho DAN ----------

// Servicio genérico para las líneas (STEL exige un artículo en cada línea; nombre, descripción y precio se ponen en la línea).
// Sin referencia propia: STEL la pone con su serie (una referencia inventada da "formato no válido").
const NOMBRE_ITEM = "Partida DAN";
async function itemDAN(env) {
  if (env.STEL_ITEM_ID) return Number(env.STEL_ITEM_ID);
  const k = "stel:item_dan2";
  const c = env.DAN_KV ? await env.DAN_KV.get(k).catch(() => null) : null;
  if (c) return Number(c);
  const r = await stel(env, "/services", { params: { name: NOMBRE_ITEM } }).catch(() => []);
  let id = Array.isArray(r) ? r.find((s) => !s.deleted)?.id : null;
  if (!id) {
    const nuevo = await paso("al crear el servicio «Partida DAN»", () => stel(env, "/services", { method: "POST", body: { name: NOMBRE_ITEM, description: "", "private-comments": "Servicio genérico que usa DAN para las líneas de sus presupuestos. No borrar.", "sales-price": 0, "primary-tax-percentage": 21 } }));
    id = nuevo?.id;
  }
  if (!id) throw new Error("No he podido encontrar ni crear el servicio genérico «Partida DAN» en STEL.");
  if (env.DAN_KV) await env.DAN_KV.put(k, String(id)).catch(() => {});
  return id;
}

// Busca el cliente en STEL (por CIF y si no por nombre exacto); si no existe lo crea como cliente potencial
async function clienteParaPresupuesto(env, c = {}) {
  const cli = await clientes(env).catch(() => []);
  const cif = norm(c.cif).replace(/[\s.-]/g, "");
  let m = cif ? cli.find((x) => norm(x.cif).replace(/[\s.-]/g, "") === cif) : null;
  if (!m && c.nombre) {
    const n = norm(c.nombre);
    m = cli.find((x) => !x.potencial && (norm(x.nombre) === n || norm(x.razon) === n)) || cli.find((x) => norm(x.nombre) === n || norm(x.razon) === n);
  }
  if (m) return { id: m.id, nombre: nombreCliente(m), nuevo: false };
  const cp = (String(c.cp_poblacion || "").match(/\b\d{5}\b/) || [])[0] || null;
  const pob = String(c.cp_poblacion || "").replace(/\b\d{5}\b/, "").replace(/^[\s,.-]+|[\s,.-]+$/g, "") || null;
  const body = {
    "legal-name": c.nombre || "Cliente sin nombre", name: c.nombre || "Cliente sin nombre",
    ...(c.cif ? { "tax-identification-number": c.cif } : {}), ...(c.telefono ? { phone: c.telefono } : {}), ...(c.email ? { email: c.email } : {}),
    comments: "Dado de alta por DAN al crear un presupuesto. Revisar datos.",
    ...(c.direccion || cp || pob ? { "main-address": { "address-data": c.direccion || null, "postal-code": cp, "city-town": pob, "country-code": "ES" } } : {}),
  };
  const nuevo = await paso("al dar de alta el cliente potencial", () => stel(env, "/potentialClients", { method: "POST", body }));
  if (env.DAN_KV) await env.DAN_KV.delete("stel:clientes").catch(() => {});
  return { id: nuevo.id, nombre: c.nombre, nuevo: true };
}

const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

export async function crearEnStel(env, input, { numero, tecnico, notaInterna = "" }) {
  if (env.STEL_CREAR === "0" || !stelConfigurado(env, input.empresa)) return null;
  try {
    const [item, cli] = await Promise.all([itemDAN(env), clienteParaPresupuesto(env, input.cliente)]);
    // Partidas con referencia del catálogo (ej. DOT00000029): se usa ese artículo; si no, la partida genérica
    const cat = await catalogo(env).catch(() => []);
    const porRef = new Map(cat.filter((x) => x.r).map((x) => [norm(x.r).replace(/[\s.-]/g, ""), x]));
    const delCatalogo = (ref) => (ref ? porRef.get(norm(ref).replace(/[\s.-]/g, "")) : null);
    const lineas = (conSecciones) => {
      const out = [];
      for (const cap of input.capitulos || []) {
        if (conSecciones && cap.nombre) out.push({ "line-type": "SECTION", "item-name": cap.nombre.slice(0, 250), "item-description": "" });
        for (const p of cap.partidas || []) {
          const d = String(p.descripcion || "").trim();
          const art = delCatalogo(p.ref);
          const nombre = d || art?.n || "";
          out.push({
            "line-type": "ITEM", "item-id": art ? art.id : item,
            "item-name": nombre.slice(0, 250), "item-description": nombre.length > 250 ? d : "",
            "item-base-price": p.precio == null ? 0 : r2(p.precio), units: Number(p.uds) || 1,
            "discount-percentage": Number(p.dto) || 0, "primary-tax-percentage": 21,
          });
        }
      }
      return out;
    };
    const pendientes = (input.capitulos || []).some((c) => (c.partidas || []).some((p) => p.precio == null));
    const notas = [`Creado por DAN a petición de ${tecnico}.${String(numero).startsWith("STEL-") ? "" : ` Nº DAN ${numero}.`} PENDIENTE DE REVISIÓN: no enviar al cliente sin revisar.`,
      pendientes ? "Hay partidas SIN PRECIO (puestas a 0 €): completar." : "", notaInterna, input.observaciones ? "Observaciones: " + input.observaciones : "", input.plazo ? "Plazo: " + input.plazo : ""].filter(Boolean).join("\n");
    const cuerpo = (conSecciones) => ({ "account-id": cli.id, title: String(input.titulo || "").slice(0, 250), "private-comments": notas, lines: lineas(conSecciones) });
    let p;
    try {
      p = await paso("al crear el PRT", () => stel(env, "/workEstimates", { method: "POST", body: cuerpo(true) }));
    } catch (e) {
      // Por si STEL no acepta las líneas de capítulo: se repite sin ellas
      if (!(input.capitulos || []).some((c) => c.nombre)) throw e;
      p = await paso("al crear el PRT (sin capítulos)", () => stel(env, "/workEstimates", { method: "POST", body: cuerpo(false) }));
    }
    if (env.DAN_KV) await env.DAN_KV.delete("stel:presupuestos").catch(() => {});
    let ref = p?.["full-reference"] || p?.reference || "";
    // Si STEL no devuelve la referencia al crear, se lee del documento
    if (!ref && p?.id) {
      const leido = await stel(env, `/workEstimates/${p.id}`).catch(() => null);
      const o = Array.isArray(leido) ? leido[0] : leido;
      ref = o?.["full-reference"] || o?.reference || "";
      if (o?.["total-amount"] != null) p["total-amount"] = o["total-amount"];
    }
    const sinCat = (input.capitulos || []).flatMap((c) => c.partidas || []).filter((x) => x.ref && !delCatalogo(x.ref)).map((x) => x.ref);
    return { ok: true, id: p?.id, referencia: ref, cliente: cli.nombre, cliente_nuevo: cli.nuevo, total_stel: eur(p?.["total-amount"]),
      nota: `Creado en STEL como presupuesto de trabajo ${ref}${cli.nuevo ? `; el cliente no existía y se ha dado de alta como cliente potencial` : ""}. Queda en STEL para revisión; nadie lo ha enviado al cliente.` + (sinCat.length ? ` Referencias que no están en el catálogo de STEL (van como partida genérica): ${sinCat.join(", ")}.` : "") };
  } catch (e) {
    console.error("STEL crear", e?.message);
    // Se guarda para reintentar en STEL sin volver a generar el PDF ni el correo
    if (env.DAN_KV) await env.DAN_KV.put("stel:pend:" + numero, JSON.stringify({ input, tecnico, notaInterna }), { expirationTtl: 30 * 86400 }).catch(() => {});
    return { ok: false, motivo: (e.message || "error desconocido") + ` Se puede reintentar solo en STEL (acción reintentar con el número ${numero}); NO vuelvas a generar el presupuesto.` };
  }
}

async function reintentar(env, { numero = "" }, usuario) {
  const n = String(numero).trim().toUpperCase();
  const g = env.DAN_KV ? await env.DAN_KV.get("stel:pend:" + n, "json").catch(() => null) : null;
  if (!g) return { error: `No tengo pendiente de pasar a STEL el presupuesto ${n} (o ya se creó). Dime el número DAN exacto, ej. DAN-DOT-0010.` };
  const r = await crearEnStel(env, g.input, { numero: n, tecnico: g.tecnico || usuario, notaInterna: g.notaInterna || "" });
  if (r?.ok && env.DAN_KV) await env.DAN_KV.delete("stel:pend:" + n).catch(() => {});
  return r?.ok ? { resultado: r } : { error: "STEL ha vuelto a fallar: " + (r?.motivo || "") };
}
