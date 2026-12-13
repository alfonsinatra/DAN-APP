// Facturas de Anthropic (el coste real de la IA de DAN).
// Alfonso reenvía desde su Gmail los recibos de Anthropic a su correo de Microsoft (que DAN ya lee).
// Cada hora DAN los busca, los reenvía a Sandra con el PDF para contabilizarlos y apunta el importe
// (KV iafact:AAAA-MM) para las estadísticas y el informe mensual. Nunca reenvía dos veces el mismo.
import { correosFacturaIA, reenviarCorreo } from "./correo.js";

const TZ = "Europe/Madrid";
const mesDe = (iso) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: TZ }).slice(0, 7);
const TTL = 60 * 60 * 24 * 800;

// Importe, moneda y número a partir del texto del recibo (Stripe en inglés o español)
export function leerImporte(texto, asunto = "") {
  const t = String(texto).replace(/ /g, " ");
  const num = (s) => { s = s.replace(/\s/g, ""); if (/,\d{2}$/.test(s)) s = s.replace(/\./g, "").replace(",", "."); else s = s.replace(/,/g, ""); return Math.round(parseFloat(s) * 100) / 100; };
  const pats = [
    /(amount paid|amount charged|total paid|importe pagado|total pagado|amount due|total)\s*[:\-]?\s*(US\$|\$|€|EUR|USD)\s?([\d.,]+)/i,
    /(amount paid|amount charged|total paid|importe pagado|total pagado|amount due|total)\s*[:\-]?\s*([\d.,]+)\s?(€|EUR|USD|\$)/i,
  ];
  for (const [i, re] of pats.entries()) {
    const m = t.match(re);
    if (m) { const [mon, n] = i === 0 ? [m[2], m[3]] : [m[3], m[2]]; const v = num(n); if (v > 0) return { importe: v, moneda: /€|EUR/i.test(mon) ? "EUR" : "USD", numero: numero(t, asunto) }; }
  }
  const m = t.match(/(US\$|\$|€)\s?(\d{1,3}(?:[.,]\d{3})*[.,]\d{2})/);
  if (m) return { importe: num(m[2]), moneda: m[1] === "€" ? "EUR" : "USD", numero: numero(t, asunto) };
  return { importe: null, moneda: null, numero: numero(t, asunto) };
}
function numero(t, asunto) {
  const m = (asunto + " " + t).match(/(?:#|n[ºo°]\.?\s*|number\s*:?\s*)\s*([A-Z0-9-]*\d[A-Z0-9-]{2,})/i);
  return m ? m[1] : "";
}

export async function leerFacturas(env, meses = 13) {
  const out = []; const d = new Date();
  for (let i = 0; i < meses; i++) {
    const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 15)).toISOString().slice(0, 7);
    out.push(...((await env.DAN_KV.get(`iafact:${m}`, "json").catch(() => null)) || []));
  }
  return out.sort((a, b) => b.fecha.localeCompare(a.fecha));
}

// Resumen para 📊 e informe: lo facturado en el mes y en el año (por moneda)
export async function facturadoIA(env, mes) {
  const todas = await leerFacturas(env, 13);
  const suma = (l) => { const r = {}; for (const f of l) if (f.importe) r[f.moneda || "USD"] = Math.round(((r[f.moneda || "USD"] || 0) + f.importe) * 100) / 100; return r; };
  mes = mes || new Date().toLocaleDateString("sv-SE", { timeZone: TZ }).slice(0, 7);
  const delMes = todas.filter((f) => f.mes === mes), delAnio = todas.filter((f) => f.mes.slice(0, 4) === mes.slice(0, 4));
  return { mes, n_mes: delMes.length, mes_total: suma(delMes), anio_total: suma(delAnio), ultimas: todas.slice(0, 6).map(({ fecha, importe, moneda, numero }) => ({ fecha, importe, moneda, numero })) };
}
export const fmtImportes = (o) => Object.entries(o || {}).map(([m, v]) => `${v.toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${m === "EUR" ? "€" : "$"}`).join(" + ") || "0,00 $";

export async function procesarFacturasIA(env, { horas = 72 } = {}) {
  if (!env.DAN_KV) return { ok: false };
  const correos = await correosFacturaIA(env, { horas });
  const to = env.FACTURAS_IA_EMAIL || env.GASTOS_EMAIL || env.RRHH_EMAIL || "s.alvira@dotics.es";
  let nuevas = 0;
  for (const f of correos) {
    const h = [...new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(f.clave)))].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 24);
    const kv = `iafact:visto:${h}`;
    if (await env.DAN_KV.get(kv)) continue;
    await env.DAN_KV.put(kv, "enviando", { expirationTtl: 3600 });
    const d = leerImporte(f.texto, f.asunto);
    const imp = d.importe ? ` por ${d.importe.toLocaleString("es-ES", { minimumFractionDigits: 2 })} ${d.moneda === "EUR" ? "€" : "$"}` : "";
    try {
      await reenviarCorreo(env, f, to, `Hola, Sandra: te reenvío el recibo/factura de Anthropic (la IA de DAN)${imp}${d.numero ? `, nº ${d.numero}` : ""}, para contabilizarlo. Va adjunto en PDF${f.adjuntos ? "" : " (si no viene adjunto, se descarga en la consola de Anthropic → Billing → Invoices)"}. — DAN`);
    } catch (e) { await env.DAN_KV.delete(kv); console.error("Reenviar factura IA", e.message); continue; }
    const mes = mesDe(f.fecha);
    const l = (await env.DAN_KV.get(`iafact:${mes}`, "json").catch(() => null)) || [];
    l.push({ fecha: f.fecha, mes, asunto: f.asunto.slice(0, 140), importe: d.importe, moneda: d.moneda || "USD", numero: d.numero, enviado_a: to });
    await env.DAN_KV.put(`iafact:${mes}`, JSON.stringify(l), { expirationTtl: TTL });
    await env.DAN_KV.put(kv, new Date().toISOString(), { expirationTtl: TTL });
    nuevas++;
  }
  return { ok: true, revisados: correos.length, nuevas };
}

// Desde el cron de cada 5 min: como mucho una vez por hora
export async function cronFacturasIA(env) {
  const ult = +(await env.DAN_KV.get("iafact:ultima")) || 0;
  if (Date.now() - ult < 55 * 60000) return;
  await env.DAN_KV.put("iafact:ultima", String(Date.now()), { expirationTtl: 7200 });
  return procesarFacturasIA(env);
}
