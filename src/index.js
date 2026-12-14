// D.A.N. - servidor (Cloudflare Worker)
// Rutas:  POST /api/login   POST /api/chat   POST /api/tts   GET /api/status
// El resto (la app) lo sirve Cloudflare desde /public.

import Anthropic from "@anthropic-ai/sdk";
import { SYSTEM_PROMPT } from "./prompt.js";
import { TOOL_PRESUPUESTO, crearPresupuesto } from "./presupuesto.js";
import { TOOL_PARTE, prepararParte, finalizarParte } from "./parte.js";
import { TOOL_SUBCONTRATA, convertirSubcontrata } from "./subcontrata.js";
import { TOOL_AGENDA, consultarAgenda, agendaHoy } from "./agenda.js";
import { TOOL_RECORDATORIOS, gestionarRecordatorios, recordatoriosHoy, marcarHecho } from "./recordatorios.js";
import { TOOL_ESTADISTICAS, estadisticasTool, registrar, usoModelo, resumen, enviarResumen } from "./estadisticas.js";
import { esAdmin } from "./recordatorios.js";
import { TOOL_EMPRESA, datosEmpresa, registrarPresupuesto, registrarParte, avisosAdmin, equipo, embudo, cambiarEstado, resumenSemanal, margenObras, informeMensualCEO, cronInformeMensual } from "./ceo.js";
import { registrarConsulta, informeConsultas } from "./consultas.js";
import { cronFacturasIA, procesarFacturasIA, facturadoIA } from "./factura-ia.js";
import { elegirModelo, SOLO_SONNET, SOLO_LECTURA, INSTRUCCION_HAIKU, ESCALAR, conCache, recortar, recortarHistorial } from "./enrutar.js";
import { clienteIA, resumenGasto, cronGastoDiario, correoGastoDiario } from "./gasto.js";
import { TOOL_HISTORIAL, historialTool, averiaRepetida, fichaDesdeParte } from "./servicio.js";
import { crearEncuesta, paginaEncuesta, redirigirResena, resumenEncuestas } from "./encuesta.js";
import { TOOL_MANUAL, manualesTool } from "./manuales.js";
import { copiaSeguridad } from "./backup.js";
import { anularAveria, resumenAverias } from "./trello.js";
import { TOOL_AVERIAS, averiasTool, averiasPendientes, aceptarAveria, vincularAveria, datosParteDesdeAveria, soltarAveria, averiaActiva, cerrarConParte, averiasNuevas, tituloAviso, textoDeCamino, trelloConfigurado, estructura } from "./trello.js";
import { clavePublica, altaPush, enviarPush } from "./push.js";
import { leadsNuevos, listaLeads, cambiarEstadoLead, statsCarolina, importarHistorico, esEquipoCarolina, avisosLeads, TOOL_CAROLINA, carolinaTool } from "./leads.js";
import { TOOL_CORREO, correoTool, correoConfigurado, cuentas as cuentasCorreo, urlConectar, callbackMs, desconectar, avisosCorreo, enviarBorrador, descartarBorrador } from "./correo.js";
import { avisoReclamar, marcarReclamado, textoReclamar } from "./ceo.js";
import { TOOL_FICHAJE, fichajeTool, fichar, ficharPorOficina, corregir as corregirFichaje, ausencia as ausenciaFichaje, misFichajes, panelHoy, panelMes, pdfMes, cronFichajes, avisosFichaje, ficha, gestionaFichajes, firmarMes, informeMensual } from "./fichajes.js";
import { TOOL_RRHH, rrhhTool, saldo as saldoRRHH, pedir as pedirRRHH, anadirJustificante, leerDoc as leerDocRRHH, resolver as resolverRRHH, cancelar as cancelarRRHH, mias as misRRHH, pendientes as pendientesRRHH, equipo as equipoRRHH, ajustes as ajustesRRHH, avisosRRHH, esEmpleado as esEmpleadoRRHH } from "./rrhh.js";
import { TOOL_MUSICA, musicaTool, puedeSpotify, spotifyConfigurado, conectado as spotifyConectado, urlConectar as urlSpotify, callbackSpotify, desconectar as desconectarSpotify, reanudar as reanudarSpotify } from "./spotify.js";
import { TOOL_GASTOS, gastosTool, misGastos, leerTicket, subirTicket, anularTicket, archivoTicket, equipoGastos, reembolsar as reembolsarGasto, informeGastos, cronGastos, pdfGastos } from "./gastos.js";
import { TOOL_CAE, caeTool, datosCAE, guardarDoc as guardarDocCAE, borrarDoc as borrarDocCAE, archivoDoc as archivoCAE, leerDocumento as leerDocCAE, guardarPlataforma, borrarPlataforma, marcarEstado as estadoCAE, ajustesCAE, puedeEntrar as puedeEntrarCAE, avisosCaducidad, resumenCAE, avisosCAE } from "./cae.js";
import { migrarColorLima, conPersonal, sesionValida, puestoDe, PUESTOS, verPersonal, cambiarPersonal, puedeGestionar as gestionaPersonal, TOOL_PERSONAL, personalTool } from "./personal.js";
import { IDIOMAS, idiomaDe, instruccionIdioma } from "./idioma.js";
import { consultar as consultaLegal, historial as historialLegal, guardarConfigLegal, novedadesSemanales } from "./legal.js";
import { TOOL_STELORDER, stelorderTool, stelConfigurado, crearEnStel } from "./stelorder.js";
import { TOOL_LOCALIZAR, TOOL_MIS_CONSULTAS, localizarTecnico, misConsultas, recibirUbicacion } from "./ubicacion.js";

const MAX_HISTORY = 20;
const MAX_TEXT = 8000;
const MAX_IMAGE_B64 = 6_000_000; // ~4.5 MB
const MAX_PDF_TOTAL_B64 = 9_000_000; // PDFs adjuntos en toda la conversación
const TOKEN_DAYS = 30;

export default {
  // Cron de Cloudflare (wrangler.toml [triggers]): resumen semanal al administrador cada lunes
  // Lunes: resumen semanal + copia de seguridad en Drive. Cada día: aviso de presupuestos para reclamar.
  async scheduled(event, env, ctx) {
    env = await conPersonal(env).catch(() => env);
    if (event.cron === "*/5 * * * *") {
      // Averías nuevas en Trello -> aviso push a todos los técnicos
      ctx.waitUntil((async () => {
        const nuevas = await averiasNuevas(env);
        for (const a of nuevas.slice(0, 5)) await enviarPush(env, "todos", { title: tituloAviso(a), body: [a.descripcion, a.cliente].filter(Boolean).join(" · ").slice(0, 160), url: "/?averias=1", tag: "averia-" + a.id });
      })().catch((e) => console.error("Averías", e?.message)));
      // Clientes del chatbot telefónico (correos) -> Trello o lead comercial
      ctx.waitUntil(leadsNuevos(env).catch((e) => console.error("Leads", e?.message)));
      // Fichajes: recordatorio a la hora de entrada/salida y salida automática si no se fichó
      ctx.waitUntil(cronFichajes(env).catch((e) => console.error("Fichajes", e?.message)));
      // Gastos: el día 1 por la mañana, informe del mes anterior a Sandra
      ctx.waitUntil(cronGastos(env).catch((e) => console.error("Gastos", e?.message)));
      // Informe mensual al CEO: el día 1 desde las 07:00, una sola vez
      ctx.waitUntil(cronInformeMensual(env).catch((e) => console.error("Informe mensual", e?.message)));
      // Recibos de Anthropic (los reenvía el Gmail de Alfonso a su correo de Microsoft) -> a Sandra y a estadísticas, cada hora
      ctx.waitUntil(cronFacturasIA(env).catch((e) => console.error("Facturas IA", e?.message)));
      ctx.waitUntil(migrarColorLima(env).catch((e) => console.error("Color lima", e?.message)));
      ctx.waitUntil(cronGastoDiario(env).catch((e) => console.error("Gasto diario", e?.message)));
    } else if (event.cron === "0 7 * * 1") {
      ctx.waitUntil(resumenSemanal(env).catch((e) => console.error("Resumen semanal", e?.message)));
      ctx.waitUntil(copiaSeguridad(env).catch((e) => console.error("Copia de seguridad", e?.message)));
      ctx.waitUntil(novedadesSemanales(env).catch((e) => console.error("Novedades laborales", e?.message)));
      ctx.waitUntil(resumenCAE(env).catch((e) => console.error("Resumen CAE", e?.message)));
    } else {
      ctx.waitUntil(avisoReclamar(env).catch((e) => console.error("Reclamar", e?.message)));
      ctx.waitUntil(avisosCaducidad(env).catch((e) => console.error("Caducidades CAE", e?.message)));
    }
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // La plantilla (altas/bajas) vive en KV; si aún no se ha tocado, se usa TECNICOS tal cual
    if (url.pathname.startsWith("/api/")) env = await conPersonal(env).catch(() => env);
    // Verificación de la app Android (pantalla completa sin barra del navegador)
    if (url.pathname === "/.well-known/assetlinks.json") return assetLinks(env);
    // Vuelta del inicio de sesión de Microsoft (conectar el correo del administrador)
    if (url.pathname === "/oauth/ms") return callbackMs(request, env);
    // Vuelta de Spotify (solo Alfonso conecta su cuenta)
    if (url.pathname === "/oauth/spotify") return callbackSpotify(request, env);
    // Encuesta de satisfacción (pública, para el cliente) y enlace corto a las reseñas de Google
    const mEnc = url.pathname.match(/^\/e\/([a-f0-9]{12})\/?$/);
    if (mEnc) return paginaEncuesta(request, env, ctx, mEnc[1]);
    const mRes = url.pathname.match(/^\/r\/(dotics|nans)\/?$/i);
    if (mRes) return redirigirResena(env, mRes[1]);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      if (url.pathname === "/api/login" && request.method === "POST") return await login(request, env);
      const user = await checkToken(request, env);
      if (!user) return json({ error: "Sesión caducada. Vuelve a introducir tu código." }, 401);
      if (url.pathname === "/api/status") {
        const pref = env.DAN_KV ? await env.DAN_KV.get(`pref:${user.toLowerCase()}`, "json").catch(() => null) : null;
        return json({ user, voz: !!env.AZURE_SPEECH_KEY, admin: esAdmin(env, user), carolina: esEquipoCarolina(env, user), ficha: ficha(env, user), fichajes_oficina: gestionaFichajes(env, user), puesto: puestoDe(env, user), puesto_nombre: PUESTOS[puestoDe(env, user)], spotify: puedeSpotify(env, user), barra: pref?.barra || null, idioma: IDIOMAS[pref?.idioma] ? pref.idioma : "es" });
      }
      // Preferencias de la persona (su barra de accesos), guardadas en su perfil para todos sus dispositivos
      if (url.pathname === "/api/prefs") {
        if (!env.DAN_KV) return json({ error: "No disponible (falta KV)" }, 501);
        const b = await request.json().catch(() => ({}));
        const k = `pref:${user.toLowerCase()}`; const pref = (await env.DAN_KV.get(k, "json")) || {};
        if ("idioma" in b) { pref.idioma = IDIOMAS[b.idioma] ? b.idioma : "es"; await env.DAN_KV.put(k, JSON.stringify(pref)); }
        if ("barra" in b) {
          pref.barra = Array.isArray(b.barra) ? [...new Set(b.barra.map((x) => String(x).replace(/[^\w]/g, "").slice(0, 20)).filter(Boolean))].slice(0, 12) : null;
          await env.DAN_KV.put(k, JSON.stringify(pref));
        }
        return json(pref);
      }
      if (url.pathname.startsWith("/api/ceo/")) {
        if (!esAdmin(env, user)) return json({ error: "Solo para el administrador" }, 403);
        if (!env.DAN_KV) return json({ error: "No disponible (falta KV)" }, 501);
        const b = await request.json().catch(() => ({}));
        if (url.pathname === "/api/ceo/equipo") return json(await equipo(env));
        if (url.pathname === "/api/ceo/estado") return json(await cambiarEstado(env, b.numero, b.estado));
        if (url.pathname === "/api/ceo/presupuestos") {
          const hoy = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" });
          const desde = new Date(Date.now() - (Math.min(365, parseInt(b.dias, 10) || 90) - 1) * 86400000).toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" });
          const [e, m] = await Promise.all([embudo(env, desde, hoy), margenObras(env, desde, hoy)]);
          const real = new Map(m.obras.filter((o) => o.partes.length || o.subcontrata).map((o) => [o.numero, o]));
          e.lista = e.lista.map((p) => ({ ...(real.has(p.numero) ? { ...p, real: real.get(p.numero) } : p), ...(p.estado === "pendiente" ? { texto_reclamar: textoReclamar(p) } : {}) }));
          e.coste_hora = m.coste_hora;
          return json(e);
        }
        if (url.pathname === "/api/ceo/resumen-semanal") return json(await resumenSemanal(env));
        if (url.pathname === "/api/ceo/consultas") return json(await informeConsultas(env, b.mes));
        if (url.pathname === "/api/ceo/facturas-ia") return json(await procesarFacturasIA(env, { horas: 24 * 45 }));
        if (url.pathname === "/api/ceo/informe-mensual") return json(await informeMensualCEO(env, { mes: b.mes, forzar: true }));
        if (url.pathname === "/api/ceo/gasto-diario") return json(await correoGastoDiario(env, b.dia));
        if (url.pathname === "/api/ceo/gasto") return json(await resumenGasto(env, b.hasta));
        if (url.pathname === "/api/ceo/reclamado") return json(await marcarReclamado(env, b.numero));
        if (url.pathname === "/api/ceo/encuestas") return json(await resumenEncuestas(env, 6));
        if (url.pathname === "/api/ceo/copia") return json(await copiaSeguridad(env));
        return json({ error: "Ruta no encontrada" }, 404);
      }
      if (url.pathname === "/api/stats" || url.pathname === "/api/stats-email") {
        if (!esAdmin(env, user)) return json({ error: "Solo para el administrador" }, 403);
        if (!env.DAN_KV) return json({ error: "Estadísticas no disponibles (falta KV)" }, 501);
        const b = await request.json().catch(() => ({}));
        const dias = Math.min(90, Math.max(1, parseInt(b.dias, 10) || 1));
        return json(url.pathname === "/api/stats" ? { ...(await resumen(env, dias)), ia_facturado: await facturadoIA(env).catch(() => null), gasto_real: await resumenGasto(env).catch(() => null) } : await enviarResumen(env, dias, user));
      }
      if (url.pathname === "/api/agenda") {
        const admin = esAdmin(env, user);
        const [ag, recordatorios, avisos] = await Promise.all([agendaHoy(env, user), recordatoriosHoy(env, user).catch(() => []), admin ? avisosAdmin(env).catch(() => []) : []]);
        if (admin) avisos.push(...(await avisosCorreo(env, user).catch(() => [])));
        if (esEquipoCarolina(env, user)) avisos.push(...(await avisosLeads(env).catch(() => [])));
        if (gestionaFichajes(env, user)) avisos.push(...(await avisosFichaje(env).catch(() => [])), ...(await avisosRRHH(env).catch(() => [])), ...(await avisosCAE(env).catch(() => [])));
        return json({ ...ag, recordatorios, avisos });
      }
      if (url.pathname === "/api/averias") {
        const [p, activa] = await Promise.all([averiasPendientes(env).catch((e) => ({ ok: false, motivo: e.message })), averiaActiva(env, user)]);
        return json({ ...p, activa });
      }
      if (url.pathname === "/api/averias/vincular" && request.method === "POST") {
        const b = await request.json().catch(() => ({}));
        const out = await vincularAveria(env, b.id, user).catch((e) => ({ error: e.message }));
        return out.error ? json({ error: out.error }, 409) : json(out.resultado);
      }
      if (url.pathname === "/api/averias/aceptar" && request.method === "POST") {
        const b = await request.json().catch(() => ({}));
        const out = await aceptarAveria(env, b.id, user, parseInt(b.minutos, 10) || null).catch((e) => ({ error: e.message }));
        if (out.error) return json({ error: out.error }, 409);
        const tel = telWhatsApp(out.resultado.telefono);
        return json({ ...out.resultado, whatsapp: tel ? `https://wa.me/${tel}?text=${encodeURIComponent(textoDeCamino(user, out.resultado, parseInt(b.minutos, 10) || null))}` : "" });
      }
      if (url.pathname === "/api/averias/soltar" && request.method === "POST") return json(await soltarAveria(env, user));
      if (url.pathname === "/api/averias/anular" && request.method === "POST") {
        const b = await request.json().catch(() => ({}));
        const out = await anularAveria(env, String(b.id || ""), b.motivo, user).catch((e) => ({ error: e.message }));
        return json(out.error ? { error: out.error } : out.resultado, out.error ? 400 : 200);
      }
      // 🎵 Spotify: solo los usuarios de SPOTIFY_USUARIOS (por defecto, Alfonso), cada uno su cuenta
      if (url.pathname.startsWith("/api/spotify/")) {
        if (!env.DAN_KV || !puedeSpotify(env, user)) return json({ error: "No disponible para tu usuario" }, 403);
        if (url.pathname === "/api/spotify/estado") return json({ configurado: spotifyConfigurado(env), conectado: await spotifyConectado(env, user) });
        if (url.pathname === "/api/spotify/conectar") { const r = await urlSpotify(env, user, url.origin); return json(r, r.error ? 400 : 200); }
        if (url.pathname === "/api/spotify/desconectar") return json(await desconectarSpotify(env, user));
        if (url.pathname === "/api/spotify/reanudar") return json(await reanudarSpotify(env, user));
        return json({ error: "Ruta no encontrada" }, 404);
      }
      // Correo de Microsoft 365: solo el administrador y solo sus propias cuentas
      if (url.pathname.startsWith("/api/correo/")) {
        if (!esAdmin(env, user)) return json({ error: "Solo para el administrador" }, 403);
        if (url.pathname === "/api/correo/estado") return json({ configurado: correoConfigurado(env), cuentas: (await cuentasCorreo(env, user)).map((c) => c.email), extra: env.CORREO_BUZONES || "" });
        if (url.pathname === "/api/correo/conectar") { const r = await urlConectar(env, user, url.origin); return json(r, r.error ? 400 : 200); }
        if (url.pathname === "/api/correo/enviar" && request.method === "POST") { const out = await enviarBorrador(env, user, (await request.json().catch(() => ({}))).id).catch((e) => ({ error: e.message })); return json(out.error ? { error: out.error } : out.resultado, out.error ? 400 : 200); }
        if (url.pathname === "/api/correo/descartar" && request.method === "POST") return json(await descartarBorrador(env, user, (await request.json().catch(() => ({}))).id));
        if (url.pathname === "/api/correo/desconectar") return json(await desconectar(env, user, (await request.json().catch(() => ({}))).email));
      }
      // Carolina: el equipo (Julián, Mireya, Cristina) gestiona los avisos; el administrador ve las estadísticas
      if (url.pathname === "/api/leads/stats") {
        if (!esAdmin(env, user)) return json({ error: "Solo para el administrador" }, 403);
        return json(await statsCarolina(env, (await request.json().catch(() => ({}))).periodo));
      }
      if (url.pathname === "/api/leads/importar" && request.method === "POST") {
        if (!esAdmin(env, user)) return json({ error: "Solo para el administrador" }, 403);
        return json(await importarHistorico(env, 365).catch((e) => ({ ok: false, motivo: e.message })));
      }
      if (url.pathname === "/api/leads") {
        if (!esEquipoCarolina(env, user)) return json({ error: "Los avisos de Carolina los gestiona su equipo" }, 403);
        const b = await request.json().catch(() => ({}));
        return json(await listaLeads(env, 3, { archivadas: !!b.archivadas, buscar: b.buscar }));
      }
      if (url.pathname === "/api/leads/estado" && request.method === "POST") {
        if (!esEquipoCarolina(env, user)) return json({ error: "Los avisos de Carolina los gestiona su equipo" }, 403);
        const b = await request.json().catch(() => ({}));
        const out = await cambiarEstadoLead(env, String(b.id || ""), b.estado, user, b.nota);
        return json(out.error ? { error: out.error } : out.resultado, out.error ? 400 : 200);
      }
      if (url.pathname === "/api/averias/config") {
        if (!esAdmin(env, user)) return json({ error: "Solo para el administrador" }, 403);
        return json(trelloConfigurado(env) ? await estructura(env, true).catch((e) => ({ ok: false, motivo: e.message })) : { ok: false, motivo: "Faltan TRELLO_KEY y TRELLO_TOKEN en Cloudflare." });
      }
      // Registro de jornada (fichajes)
      if (url.pathname.startsWith("/api/fichaje/")) {
        if (!env.DAN_KV) return json({ error: "Fichaje no disponible (falta KV)" }, 501);
        const b = url.pathname === "/api/fichaje/pdf" ? Object.fromEntries(url.searchParams) : await request.json().catch(() => ({}));
        const res = (out) => json(out.error ? { error: out.error } : out.resultado, out.error ? 400 : 200);
        if (url.pathname === "/api/fichaje/fichar") return res(await fichar(env, user, b));
        if (url.pathname === "/api/fichaje/mio") return json(await misFichajes(env, user, b.mes));
        if (url.pathname === "/api/fichaje/pdf") {
          const quien = b.user || user, mes = /^\d{4}-\d{2}$/.test(b.mes || "") ? b.mes : new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" }).slice(0, 7);
          if (quien.toLowerCase() !== user.toLowerCase() && !gestionaFichajes(env, user)) return json({ error: "Solo puedes ver tus propios fichajes" }, 403);
          const bytes = await pdfMes(env, quien, mes);
          if (!bytes) return json({ error: "Persona desconocida" }, 404);
          return new Response(bytes, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="registro-jornada-${quien}-${mes}.pdf"`, "Cache-Control": "no-store" } });
        }
        if (url.pathname === "/api/fichaje/firmar") return res(await firmarMes(env, user, b));
        if (!gestionaFichajes(env, user)) return json({ error: "Solo para oficina" }, 403);
        if (url.pathname === "/api/fichaje/hoy") return json(await panelHoy(env));
        if (url.pathname === "/api/fichaje/mes") { const out = await panelMes(env, b.mes, b.user); return json(out, out.error ? 400 : 200); }
        if (url.pathname === "/api/fichaje/oficina") return res(await ficharPorOficina(env, user, b));
        if (url.pathname === "/api/fichaje/corregir") return res(await corregirFichaje(env, user, b));
        if (url.pathname === "/api/fichaje/ausencia") return res(await ausenciaFichaje(env, user, b));
        if (url.pathname === "/api/fichaje/enviar-informe") return json(await informeMensual(env, { mes: /^\d{4}-\d{2}$/.test(b.mes || "") ? b.mes : undefined, forzar: true }));
        return json({ error: "Ruta no encontrada" }, 404);
      }
      // 👥 Personal: altas, bajas y cambios (dirección y RR. HH.)
      if (url.pathname.startsWith("/api/personal/")) {
        if (!env.DAN_KV) return json({ error: "No disponible (falta KV)" }, 501);
        if (!gestionaPersonal(env, user)) return json({ error: "Solo para la dirección y RR. HH." }, 403);
        const b = await request.json().catch(() => ({}));
        const res = (out) => json(out.error ? { error: out.error } : out.resultado, out.error ? 400 : 200);
        if (url.pathname === "/api/personal/ver") return res(await verPersonal(env, user));
        if (url.pathname === "/api/personal/cambiar") return res(await cambiarPersonal(env, user, b));
        return json({ error: "Ruta no encontrada" }, 404);
      }
      // 💶 Tickets de gastos — cada empleado los suyos; Sandra y dirección, el equipo
      if (url.pathname.startsWith("/api/gastos/")) {
        if (!env.DAN_KV) return json({ error: "No disponible (falta KV)" }, 501);
        const of = gestionaFichajes(env, user);
        if (!of && !esEmpleadoRRHH(env, user)) return json({ error: "No disponible para tu usuario" }, 403);
        if (url.pathname === "/api/gastos/archivo") {
          const f = await archivoTicket(env, user, url.searchParams.get("id"));
          if (!f) return json({ error: "No encontrado" }, 404);
          return new Response(Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)), { headers: { "Content-Type": f.mime, "Content-Disposition": `inline; filename="${encodeURIComponent(f.nombre)}"`, "Cache-Control": "no-store" } });
        }
        if (url.pathname === "/api/gastos/pdf") {
          if (!of) return json({ error: "Solo para Sandra y la dirección" }, 403);
          const mes = /^\d{4}-\d{2}$/.test(url.searchParams.get("mes") || "") ? url.searchParams.get("mes") : undefined;
          const bytes = await pdfGastos(env, mes);
          return new Response(bytes, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="Gastos-${mes || "mes"}.pdf"`, "Cache-Control": "no-store" } });
        }
        const b = await request.json().catch(() => ({}));
        const res = (out) => json(out.error ? { error: out.error } : out.resultado, out.error ? 400 : 200);
        if (url.pathname === "/api/gastos/mio") return esEmpleadoRRHH(env, user) ? json(await misGastos(env, user, b)) : json({ error: "No tienes monedero de gastos." }, 403);
        if (url.pathname === "/api/gastos/leer") return res(await leerTicket(env, user, b));
        if (url.pathname === "/api/gastos/subir") return res(await subirTicket(env, user, b));
        if (url.pathname === "/api/gastos/anular") return res(await anularTicket(env, user, b));
        if (!of) return json({ error: "Solo para Sandra y la dirección" }, 403);
        if (url.pathname === "/api/gastos/equipo") return res(await equipoGastos(env, user, b));
        if (url.pathname === "/api/gastos/reembolsar") return res(await reembolsarGasto(env, user, b));
        if (url.pathname === "/api/gastos/informe") { const r = await informeGastos(env, { mes: b.mes, forzar: true }); return json(r, r.ok ? 200 : 502); }
        return json({ error: "Ruta no encontrada" }, 404);
      }
      // 📁 Plataformas documentales (CAE) — Sandra y dirección
      if (url.pathname.startsWith("/api/cae/")) {
        if (!env.DAN_KV) return json({ error: "No disponible (falta KV)" }, 501);
        if (!gestionaFichajes(env, user)) return json({ error: "Solo para Sandra y la dirección" }, 403);
        if (url.pathname === "/api/cae/archivo") {
          const f = await archivoCAE(env, user, url.searchParams.get("id"));
          if (!f) return json({ error: "No encontrado" }, 404);
          return new Response(Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)), { headers: { "Content-Type": f.mime, "Content-Disposition": `inline; filename="${encodeURIComponent(f.nombre)}"`, "Cache-Control": "no-store" } });
        }
        const b = await request.json().catch(() => ({}));
        const res = (out) => json(out.error ? { error: out.error } : out.resultado, out.error ? 400 : 200);
        if (url.pathname === "/api/cae/datos") return json(await datosCAE(env));
        if (url.pathname === "/api/cae/doc") return res(await guardarDocCAE(env, user, b));
        if (url.pathname === "/api/cae/doc-borrar") return res(await borrarDocCAE(env, user, b));
        if (url.pathname === "/api/cae/leer") return res(await leerDocCAE(env, user, b));
        if (url.pathname === "/api/cae/plataforma") return res(await guardarPlataforma(env, user, b));
        if (url.pathname === "/api/cae/plataforma-borrar") return res(await borrarPlataforma(env, user, b));
        if (url.pathname === "/api/cae/estado") return res(await estadoCAE(env, user, b));
        if (url.pathname === "/api/cae/ajustes") return res(await ajustesCAE(env, user, b));
        if (url.pathname === "/api/cae/puede") return res(await puedeEntrarCAE(env, b));
        if (url.pathname === "/api/cae/resumen") { await resumenCAE(env); return json({ ok: true }); }
        return json({ error: "Ruta no encontrada" }, 404);
      }
      // ⚖️ Consultas legales de RR. HH. (Sandra y dirección)
      if (url.pathname.startsWith("/api/legal/")) {
        if (!env.DAN_KV) return json({ error: "No disponible (falta KV)" }, 501);
        if (!gestionaFichajes(env, user)) return json({ error: "Solo para Sandra (RR. HH.) y la dirección" }, 403);
        const b = await request.json().catch(() => ({}));
        const res = (out) => json(out.error ? { error: out.error } : out.resultado, out.error ? 400 : 200);
        if (url.pathname === "/api/legal/preguntar") return res(await consultaLegal(env, user, b));
        if (url.pathname === "/api/legal/historial") return res(await historialLegal(env, user));
        if (url.pathname === "/api/legal/config") return res(await guardarConfigLegal(env, user, b));
        if (url.pathname === "/api/legal/novedades") { await novedadesSemanales(env); return res(await historialLegal(env, user)); }
        return json({ error: "Ruta no encontrada" }, 404);
      }
      // Vacaciones, permisos y ausencias
      if (url.pathname.startsWith("/api/rrhh/")) {
        if (!env.DAN_KV) return json({ error: "No disponible (falta KV)" }, 501);
        const b = url.pathname === "/api/rrhh/doc" ? Object.fromEntries(url.searchParams) : await request.json().catch(() => ({}));
        const res = (out) => json(out.error ? { error: out.error } : out.resultado, out.error ? 400 : 200);
        if (url.pathname === "/api/rrhh/mio") { const m = await misRRHH(env, user); return json(m.saldo?.error ? { error: m.saldo.error } : m, m.saldo?.error ? 400 : 200); }
        if (url.pathname === "/api/rrhh/pedir") return res(await pedirRRHH(env, user, b));
        if (url.pathname === "/api/rrhh/justificante") return res(await anadirJustificante(env, user, b));
        if (url.pathname === "/api/rrhh/cancelar") return res(await cancelarRRHH(env, user, b));
        if (url.pathname === "/api/rrhh/ajustes") return res(await ajustesRRHH(env, user, b));
        if (!gestionaFichajes(env, user)) return json({ error: "Solo para Sandra (RR. HH.)" }, 403);
        if (url.pathname === "/api/rrhh/pendientes") return json(await pendientesRRHH(env));
        if (url.pathname === "/api/rrhh/resolver") return res(await resolverRRHH(env, user, b));
        if (url.pathname === "/api/rrhh/equipo") return json(await equipoRRHH(env, b.mes));
        if (url.pathname === "/api/rrhh/saldo") return json(await saldoRRHH(env, b.user, b.anio));
        if (url.pathname === "/api/rrhh/doc") {
          const d = await leerDocRRHH(env, user, String(b.doc || ""));
          if (!d) return json({ error: "No encontrado" }, 404);
          return new Response(Uint8Array.from(atob(d.b64), (c) => c.charCodeAt(0)), { headers: { "Content-Type": d.tipo, "Content-Disposition": `inline; filename="${encodeURIComponent(d.nombre)}"`, "Cache-Control": "no-store" } });
        }
        return json({ error: "Ruta no encontrada" }, 404);
      }
      if (url.pathname === "/api/push/clave") return json({ clave: env.DAN_KV ? await clavePublica(env) : "" });
      if (url.pathname === "/api/push/alta" && request.method === "POST") return json(await altaPush(env, user, (await request.json().catch(() => ({}))).sub));
      if (url.pathname === "/api/push/prueba" && request.method === "POST") return json(await enviarPush(env, [user], { title: "🔔 Avisos de DAN activados", body: "Así te llegarán las averías nuevas.", url: "/" }));
      if (url.pathname === "/api/recordatorio-hecho" && request.method === "POST") {
        const b = await request.json().catch(() => ({}));
        return json({ ok: await marcarHecho(env, user, String(b.id || "")) });
      }
      if (url.pathname === "/api/chat" && request.method === "POST") return await chat(request, env, user, ctx);
      if (url.pathname === "/api/tts" && request.method === "POST") return await tts(request, env, user, ctx);
      if (url.pathname === "/api/stt" && request.method === "POST") {
        registrar(env, ctx, user, { dictados: 1, usuarios: { [user]: { dictados: 1 } } });
        return await stt(request, env, await idiomaDe(env, user));
      }
      if (url.pathname === "/api/ubicacion" && request.method === "POST") {
        const out = await recibirUbicacion(request, env, user);
        return json(out.body, out.status);
      }
      if (url.pathname === "/api/parte" && request.method === "POST") {
        const out = await finalizarParte(env, await request.json().catch(() => null), user);
        if (out.status === 200) {
          const emp = /-NAN-/.test(out.numero || "") ? "NANS" : "DOTICS";
          registrar(env, ctx, user, { partes: { [emp]: 1 }, usuarios: { [user]: { partes: 1 } } });
          const fecha = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" });
          ctx?.waitUntil?.(registrarParte(env, out.registro).catch((e) => console.error("Registro parte", e?.message)));
          ctx?.waitUntil?.(fichaDesdeParte(env, { ...out.registro, fecha }).catch((e) => console.error("Ficha", e?.message)));
          ctx?.waitUntil?.(cerrarConParte(env, user, { numero: out.numero, estado: out.registro.estado, drive: out.drive }).catch((e) => console.error("Trello parte", e?.message)));
          out.encuesta = await crearEncuesta(env, url.origin, { numero: out.numero, empresa: out.registro.empresa, cliente: out.registro.cliente, tecnico: user }).catch(() => null);
          delete out.registro;
        }
        return json(out.status === 200 ? out : { error: out.error }, out.status);
      }
      return json({ error: "Ruta no encontrada" }, 404);
    } catch (err) {
      console.error("Error", err?.status, err?.message, JSON.stringify(err?.error || "").slice(0, 500), err?.stack);
      registrar(env, ctx, null, { errores: 1 });
      return json({ error: friendlyError(err) }, 500);
    }
  },
};

// ---------- Acceso por técnico ----------

// TECNICOS = "Alfonso:1234, Mireya:5678"
// También vale  Alfonso=1234  o  Alfonso 1234, y separar con , ; o saltos de línea
function parseTecnicos(env) {
  const out = new Map();
  const raw = String(env.TECNICOS || "").replace(/^["']|["']$/g, "");
  for (const part of raw.split(/[,;\n]+/)) {
    const m = part.trim().match(/^(.+?)\s*[:=\s-]\s*([^\s:=-]+)$/);
    if (!m) continue;
    const name = m[1].trim();
    const code = m[2].trim();
    if (name && code) out.set(code, name);
  }
  return out;
}

async function hmac(env, data) {
  // La clave depende de la lista de técnicos: si se cambia un código, sus sesiones caducan.
  // (con la plantilla en KV se sigue usando el TECNICOS original, para no cerrar las sesiones de todos al migrar)
  const secret = `${env._TECNICOS_SEMILLA ?? env.TECNICOS ?? ""}|${env.ANTHROPIC_API_KEY || ""}`;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return b64url(new Uint8Array(sig));
}

function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function login(request, env) {
  const { codigo } = await request.json().catch(() => ({}));
  const tecnicos = parseTecnicos(env);
  if (!tecnicos.size) {
    const msg = env.TECNICOS
      ? "TECNICOS está en Cloudflare pero no entiendo el formato. Usa: Alfonso:1234, Mireya:5678"
      : "No hay técnicos configurados (falta TECNICOS en Cloudflare).";
    return json({ error: msg }, 500);
  }
  const name = tecnicos.get(String(codigo || "").trim());
  if (!name) {
    await new Promise((r) => setTimeout(r, 800)); // frena intentos a ciegas
    return json({ error: "Código incorrecto" }, 401);
  }
  const exp = Date.now() + TOKEN_DAYS * 86400_000;
  const payload = `${b64url(new TextEncoder().encode(name))}.${exp}`;
  return json({ token: `${payload}.${await hmac(env, payload)}`, nombre: name });
}

async function checkToken(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  const [n, exp, sig] = token.split(".");
  if (!n || !exp || !sig || Number(exp) < Date.now()) return null;
  if ((await hmac(env, `${n}.${exp}`)) !== sig) return null;
  const name = new TextDecoder().decode(Uint8Array.from(atob(n.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));
  // Si el técnico ya no está en la lista, se le cierra la sesión
  if (!sesionValida(env, name, Number(exp) - TOKEN_DAYS * 86400_000)) return null; // le cambiaron el código
  return [...parseTecnicos(env).values()].includes(name) ? name : null;
}

// ---------- Chat con Claude ----------

// Solo saludos al empezar una conversación van al modelo rápido. "Vale", "ok", "sí"... pueden ser
// confirmaciones (ej. de un presupuesto), así que siempre van al modelo principal con herramientas.
const SIMPLE = /^\s*(hola|buenas|buenos d[ií]as|buenas tardes|buenas noches|qu[eé] tal)\b[\s!.,¡¿?]*$/i;

async function chat(request, env, user, ctx) {
  if (!env.ANTHROPIC_API_KEY) return json({ error: "Falta la clave ANTHROPIC_API_KEY en Cloudflare." }, 500);
  const inicio = Date.now();
  const body = await request.json().catch(() => null);
  if (!body || !Array.isArray(body.messages) || !body.messages.length) return json({ error: "Mensaje vacío" }, 400);

  // Historial: solo texto, alternando usuario/DAN, terminando en el técnico
  // Los PDF (ej. presupuestos de subcontrata) viajan con su mensaje en cada turno para que DAN los siga viendo
  let pdfBytes = 0;
  let hayPdf = false;
  const history = [];
  for (const m of body.messages.slice(-MAX_HISTORY)) {
    const role = m.role === "assistant" ? "assistant" : "user";
    const text = String(m.content || "").slice(0, MAX_TEXT) || "(sin texto)";
    const f = m.file;
    if (role === "user" && f && f.media_type === "application/pdf" && typeof f.data === "string") {
      pdfBytes += f.data.length;
      if (pdfBytes > MAX_PDF_TOTAL_B64) return json({ error: "El PDF es demasiado grande." }, 400);
      hayPdf = true;
      history.push({ role, content: [
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: f.data } },
        { type: "text", text },
      ] });
    } else history.push({ role, content: text });
  }
  while (history.length && history[0].role !== "user") history.shift();
  // Ahorro: solo los últimos 4 mensajes enteros; lo anterior, resumido (ver enrutar.js)
  const hist = recortarHistorial(history, Number(env.HISTORIAL_MENSAJES || 4));
  history.length = 0; history.push(...hist);
  const last = history[history.length - 1];
  if (!last || last.role !== "user") return json({ error: "El último mensaje debe ser del técnico" }, 400);

  const img = body.image;
  if (img) {
    if (!/^image\/(jpeg|png|webp|gif)$/.test(img.media_type || "") || typeof img.data !== "string" || img.data.length > MAX_IMAGE_B64)
      return json({ error: "La foto no es válida o es demasiado grande" }, 400);
    last.content = [
      { type: "image", source: { type: "base64", media_type: img.media_type, data: img.data } },
      { type: "text", text: last.content === "(sin texto)" ? "Analiza esta foto." : last.content },
    ];
  }

  const activa = await averiaActiva(env, user).catch(() => null);
  const simple = !img && history.length === 1 && typeof last.content === "string" && SIMPLE.test(last.content);
  // Modelo: Haiku por defecto; Sonnet para presupuestos, PDF, «consulta difícil» o si Haiku no puede
  const ruta = simple ? { modelo: "haiku", motivo: "saludo" } : elegirModelo(history, { pdf: hayPdf, dificil: !!body.dificil, partesSonnet: env.PARTES_SONNET === "1" });
  const client = clienteIA(env, { usuario: user, origen: "chat", ruta: ruta.motivo });
  const idiomaU = await idiomaDe(env, user);
  // System en dos partes: la fija (se guarda en caché y abarata cada consulta) y la del momento.
  // La hora va sin minutos para que la caché dure toda la hora.
  const ahora = new Date();
  const fechaTxt = ahora.toLocaleDateString("es-ES", { timeZone: "Europe/Madrid", weekday: "long", year: "numeric", month: "2-digit", day: "2-digit" });
  const horaTxt = ahora.toLocaleTimeString("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", hour12: false });
  const dinamico = `Estás hablando con el técnico ${user}. Hoy es ${fechaTxt}; son las ${horaTxt} y pico (Madrid).` +
    (activa ? `\n\nAvería en curso de este técnico (de Trello): ${JSON.stringify({ titulo: activa.titulo, cliente: activa.cliente, telefono: activa.telefono, direccion: activa.direccion, equipo: activa.equipo, descripcion: activa.descripcion, otra_informacion: activa.otra, contrato: activa.contrato, urgente: activa.urgente })}. ` +
      `Datos del parte ya sacados de la tarjeta: ${JSON.stringify(datosParteDesdeAveria(activa))}. ` +
      `Si pide hacer el parte: si en esos datos la plantilla viene vacía, pregunta primero si el parte es de ASSA ABLOY, DOTICS o NANS (una sola pregunta corta); si viene, NO preguntes la empresa y usa esa plantilla. Rellena con estos datos (cliente, dirección, teléfono, equipo, ref. equipo, n.º de aviso, avería) sin volver a preguntarlos; pregunta solo lo que falte (en ASSA ABLOY: qué se ha hecho, estado del producto, elevador, técnicos, horas y desplazamiento). ` +
      `Si la tarjeta es de ASSA ABLOY, en el parte el cliente es el sitio donde está la puerta (p. ej. de «OBRAMAT LEGANES»: cliente OBRAMAT, localidad Leganés), no ASSA ABLOY; la dirección exacta pregúntala solo si no se deduce.` : "") + instruccionIdioma(idiomaU);
  const system = [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral", ttl: "1h" } }, { type: "text", text: dinamico }];
  // Mismas herramientas para todos (así la caché es la misma para todo el equipo); los permisos los comprueba
  // el código de cada herramienta. Solo cambian si algo no está configurado en Cloudflare.
  const tools = [
    { type: "web_search_20260318", name: "web_search", max_uses: Number(env.BUSQUEDAS_MAX || 2), user_location: { type: "approximate", country: "ES", timezone: "Europe/Madrid" } },
    TOOL_PRESUPUESTO,
    TOOL_PARTE,
    TOOL_SUBCONTRATA,
    TOOL_AGENDA,
    TOOL_RECORDATORIOS,
    TOOL_LOCALIZAR,
    TOOL_HISTORIAL,
    TOOL_MANUAL,
    ...(env.DAN_KV ? [TOOL_FICHAJE, TOOL_RRHH, TOOL_CAE, TOOL_GASTOS, TOOL_PERSONAL] : []),
    ...(env.DAN_KV && spotifyConfigurado(env) ? [TOOL_MUSICA] : []),
    ...(trelloConfigurado(env) ? [TOOL_AVERIAS] : []),
    ...(stelConfigurado(env) ? [TOOL_STELORDER] : []),
    TOOL_ESTADISTICAS, TOOL_EMPRESA,
    TOOL_CAROLINA,
    ...(correoConfigurado(env) ? [TOOL_CORREO] : []),
  ];
  // Qué herramientas NO puede usar esta persona (va en la parte del momento, sin romper la caché)
  const noPuede = [
    !(env.DAN_KV && (ficha(env, user) || gestionaFichajes(env, user))) && "fichaje",
    !(esEmpleadoRRHH(env, user) || gestionaFichajes(env, user)) && "vacaciones",
    !gestionaFichajes(env, user) && "documentacion",
    !(esEmpleadoRRHH(env, user) || gestionaFichajes(env, user)) && "gastos",
    !(puedeSpotify(env, user) && spotifyConfigurado(env)) && "musica",
    !gestionaPersonal(env, user) && "personal",
    !esAdmin(env, user) && "estadisticas", !esAdmin(env, user) && "datos_empresa",
    !esEquipoCarolina(env, user) && "carolina",
    !(esAdmin(env, user) && correoConfigurado(env) && (await cuentasCorreo(env, user)).length) && "correo",
  ].filter(Boolean);
  if (noPuede.length) system[1].text += `\n\n${user} NO puede usar estas herramientas (no las llames; si las pide, dile que no las tiene): ${noPuede.join(", ")}.`;
  const rapida = ruta.modelo === "haiku" && !simple;
  // max_tokens: 800 normal; 2000 presupuestos y consultas difíciles; con PDF (subcontrata) más, porque
  // DAN tiene que copiar todas las partidas. Si se corta a medias, se repite una vez con más margen.
  const paramsSonnet = () => ({
      model: env.MODEL_MAIN || "claude-sonnet-5-5",
      max_tokens: hayPdf ? 16000 : 2000,
      system,
      output_config: { effort: img || hayPdf || ruta.motivo === "dificil" ? "medium" : "low" },
      tools,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: history,
  });
  let params;
  if (simple) {
    params = {
      model: env.MODEL_FAST || "claude-haiku-5-5",
      max_tokens: 400,
      system,
      output_config: { effort: "low" },
      messages: history,
    };
  } else if (rapida) {
    params = {
      model: env.MODEL_FAST || "claude-haiku-5-5",
      max_tokens: Number(env.MAX_TOKENS || 800),
      system: [system[0], { type: "text", text: system[1].text + INSTRUCCION_HAIKU }],
      output_config: { effort: img ? "medium" : "low" },
      tools: tools.filter((t) => !SOLO_SONNET.has(t.name)),
      messages: history,
    };
  } else params = paramsSonnet();

  const texts = [];
  const cited = new Map();
  const found = new Map();
  const presupuestos = [];
  const acciones = [];
  let parte = null;
  let container;
  let resp;
  // Contadores de uso de esta consulta (para las estadísticas del administrador)
  const uso = { consultas: 1, fotos: img ? 1 : 0, pdfs: hayPdf ? 1 : 0, usuarios: { [user]: { consultas: 1, fotos: img ? 1 : 0, pdfs: hayPdf ? 1 : 0 } }, herramientas: {}, rutas: { [ruta.motivo]: 1 } };
  let ampliado = false;
  try {
  // Si Haiku no puede (marca ESCALAR) y no ha tocado nada, se repite la consulta con Sonnet
  for (let intento = 0; intento < 2; intento++) {
    for (let i = 0; i < 8; i++) {
      resp = await crearConReintento(client, conCache(container ? { ...params, container } : params));
      // Cortada por max_tokens: se repite una vez con 4 veces más margen (lo normal es que no haga falta)
      if (resp.stop_reason === "max_tokens" && !ampliado) {
        ampliado = true;
        registrarUso(uso, usoModelo(resp));
        params = { ...params, max_tokens: params.max_tokens * 4 };
        resp = await crearConReintento(client, conCache(container ? { ...params, container } : params));
        uso.ampliadas = (uso.ampliadas || 0) + 1;
      }
      registrarUso(uso, usoModelo(resp));
      for (const b of resp.content) if (b.type === "tool_use") uso.herramientas[b.name] = (uso.herramientas[b.name] || 0) + 1;
      for (const block of resp.content) {
        if (block.type === "text") {
          texts.push(block.text);
          for (const c of block.citations || []) if (c.url) cited.set(c.url, c.title || c.url);
        } else if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
          for (const r of block.content) if (r.url) found.set(r.url, r.title || r.url);
        }
      }
      container = resp.container?.id || container;
      if (resp.stop_reason === "pause_turn") {
        params = { ...params, messages: [...params.messages, { role: "assistant", content: resp.content }] };
        continue;
      }
      if (resp.stop_reason !== "tool_use") break;
      // DAN ha pedido crear un presupuesto: lo hace el código (cálculos, PDF y correo)
      const results = [];
      for (const block of resp.content) {
        if (block.type !== "tool_use") continue;
        if (block.name === TOOL_PARTE.name) {
          const out = prepararParte(block.input, user);
          if (out.error) results.push({ type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error });
          else {
            parte = out.parte;
            const previos = await averiaRepetida(env, out.parte).catch(() => []);
            const aviso = previos.length ? ` AVISO AVERÍA REPETIDA: en esta dirección/cliente ya hubo ${previos.length} parte(s) en los últimos 90 días: ` +
              previos.map((p) => `${p.numero} hace ${p.hace_dias} días (${p.equipo}: ${p.averia || p.tipo})`).join("; ") + ". Díselo al técnico en una frase para que lo tenga en cuenta." : "";
            results.push({ type: "tool_result", tool_use_id: block.id, content: "Parte preparado. La app ya está mostrando al técnico la pantalla para hacer las fotos (mínimo 2) y recoger la firma del cliente. Díselo en una frase corta." + aviso });
          }
          continue;
        }
        if ([TOOL_AGENDA.name, TOOL_RECORDATORIOS.name, TOOL_ESTADISTICAS.name, TOOL_EMPRESA.name].includes(block.name)) {
          const out = block.name === TOOL_AGENDA.name ? await consultarAgenda(env, block.input, user)
            : block.name === TOOL_ESTADISTICAS.name ? await estadisticasTool(env, block.input, user)
            : block.name === TOOL_EMPRESA.name ? await datosEmpresa(env, block.input, user)
            : await gestionarRecordatorios(env, block.input, user);
          results.push(out.error
            ? { type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error }
            : { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out.resultado) });
          continue;
        }
        if (block.name === TOOL_PERSONAL.name) {
          const out = await personalTool(env, block.input, user).catch((e) => ({ error: e?.message }));
          results.push(out.error ? { type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error } : { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out.resultado) });
          continue;
        }
        if (block.name === TOOL_MUSICA.name) {
          const out = await musicaTool(env, block.input, user).catch((e) => ({ error: e?.message }));
          if (out.accion) acciones.push(out.accion);
          results.push(out.error ? { type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error } : { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out.resultado) });
          continue;
        }
        if (block.name === TOOL_GASTOS.name) {
          const out = await gastosTool(env, block.input, user).catch((e) => ({ error: e?.message }));
          results.push(out.error ? { type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error } : { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out.resultado) });
          continue;
        }
        if (block.name === TOOL_CAE.name) {
          const out = await caeTool(env, block.input, user).catch((e) => ({ error: e?.message }));
          results.push(out.error ? { type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error } : { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out.resultado) });
          continue;
        }
        if (block.name === TOOL_RRHH.name) {
          const out = await rrhhTool(env, block.input, user).catch((e) => ({ error: e?.message }));
          if (!out.error && block.input?.accion === "pedir") acciones.push({ tipo: "rrhh" });
          results.push(out.error ? { type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error } : { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out.resultado) });
          continue;
        }
        if (block.name === TOOL_FICHAJE.name) {
          const out = await fichajeTool(env, block.input, user).catch((e) => ({ error: e?.message }));
          if (out.accion) acciones.push(out.accion);
          results.push(out.error ? { type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error } : { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out.resultado) });
          continue;
        }
        if (block.name === TOOL_CAROLINA.name) {
          const out = await carolinaTool(env, block.input, user).catch((e) => ({ error: e?.message }));
          results.push(out.error ? { type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error } : { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out.resultado) });
          continue;
        }
        if (block.name === TOOL_CORREO.name) {
          const ultimo = [...body.messages].reverse().find((m) => m.role === "user");
          const ultimoMensaje = typeof ultimo?.content === "string" ? ultimo.content : (ultimo?.content || []).filter((b) => b.type === "text").map((b) => b.text).join(" ");
          const out = esAdmin(env, user) ? await correoTool(env, block.input, user, { inicio, ultimoMensaje }).catch((e) => ({ error: "No he podido usar el correo: " + e?.message })) : { error: "El correo solo lo puede usar el administrador." };
          if (!out.error && block.input?.accion === "borrador") acciones.push({ tipo: "borrador_correo", borrador: out.resultado.borrador });
          if (!out.error && block.input?.accion === "enviar") acciones.push({ tipo: "correo_enviado", ...out.resultado });
          results.push(out.error ? { type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error } : { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out.resultado) });
          continue;
        }
        if (block.name === TOOL_STELORDER.name) {
          const out = await stelorderTool(env, block.input, { admin: esAdmin(env, user), usuario: user });
          results.push(out.error ? { type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error } : { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out.resultado) });
          continue;
        }
        if (block.name === TOOL_HISTORIAL.name) {
          const out = await historialTool(env, block.input, user).catch((e) => ({ error: "Error al leer el historial: " + e?.message }));
          results.push(out.error ? { type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error }
            : { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out.resultado) });
          continue;
        }
        if (block.name === TOOL_AVERIAS.name) {
          const out = await averiasTool(env, block.input, user).catch((e) => ({ error: e.message }));
          if (!out.error && block.input?.accion === "crear") {
            const a = out.resultado;
            const r = await enviarPush(env, "todos", { title: tituloAviso(a), body: [a.descripcion, a.cliente].filter(Boolean).join(" · ").slice(0, 160), url: "/?averias=1", tag: "averia-" + a.id }).catch(() => ({ enviados: 0 }));
            out.resultado.avisados = r.enviados;
            out.resultado.nota = `Aviso enviado a ${r.enviados} móvil(es) con los avisos activados. Los demás la verán al abrir DAN.`;
            acciones.push({ tipo: "averia_creada", titulo: a.titulo });
          }
          if (!out.error && block.input?.accion === "avisar_cliente") {
            const tel = telWhatsApp(out.resultado.telefono);
            if (tel) acciones.push({ tipo: "whatsapp", abrir: true, whatsapp: `https://wa.me/${tel}?text=${encodeURIComponent(textoDeCamino(user, out.resultado, block.input.minutos))}` });
          }
          if (!out.error && block.input?.accion === "aceptar") {
            const tel = telWhatsApp(out.resultado.telefono);
            acciones.push({ tipo: "averia", titulo: out.resultado.titulo, whatsapp: tel ? `https://wa.me/${tel}?text=${encodeURIComponent(textoDeCamino(user, out.resultado, block.input.minutos))}` : "" });
            out.resultado.boton_whatsapp = tel ? "La app muestra un botón para avisar al cliente por WhatsApp." : "No hay teléfono del cliente en la tarjeta: no se puede avisar por WhatsApp.";
          }
          results.push(out.error ? { type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error }
            : { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out.resultado) });
          continue;
        }
        if (block.name === TOOL_MANUAL.name) {
          const out = await manualesTool(env, block.input).catch((e) => ({ error: "Error al leer los manuales: " + e?.message }));
          if (out.manual) uso.herramientas.manual_abierto = (uso.herramientas.manual_abierto || 0) + 1;
          results.push(out.error ? { type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error }
            : { type: "tool_result", tool_use_id: block.id, content: out.contenido });
          continue;
        }
        if (block.name === TOOL_LOCALIZAR.name || block.name === TOOL_MIS_CONSULTAS.name) {
          const out = block.name === TOOL_LOCALIZAR.name ? await localizarTecnico(env, block.input, user) : await misConsultas(env, user);
          if (out.error) results.push({ type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error });
          else {
            const u = out.resultado.ultima_ubicacion;
            if (u) cited.set(u.google_maps, `Ubicación de ${out.resultado.tecnico} en Google Maps (${u.hora})`);
            results.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out.resultado) });
          }
          continue;
        }
        if (block.name !== TOOL_PRESUPUESTO.name && block.name !== TOOL_SUBCONTRATA.name) {
          results.push({ type: "tool_result", tool_use_id: block.id, is_error: true, content: "Herramienta desconocida" });
          continue;
        }
        // «Crea un PRT»: solo en STEL, sin PDF ni correo de DAN
        if (block.name === TOOL_PRESUPUESTO.name && block.input?.solo_stel) {
          if (block.input.empresa !== "DOTICS" || !stelConfigurado(env)) {
            results.push({ type: "tool_result", tool_use_id: block.id, is_error: true, content: "Solo se pueden crear PRT de DOTICS y STEL tiene que estar conectado. Ofrece hacer el presupuesto normal de DAN (solo_stel false)." });
            continue;
          }
          const st = await crearEnStel(env, block.input, { numero: "STEL-" + Date.now().toString(36).toUpperCase(), tecnico: user });
          registrarUso(uso, { usuarios: { [user]: { prt_stel: 1 } } });
          results.push(st?.ok ? { type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ creado_en_stel: st.referencia, total_con_iva: st.total_stel, cliente: st.cliente, nota: st.nota + " No se ha generado presupuesto de DAN (ni PDF ni correo)." }) }
            : { type: "tool_result", tool_use_id: block.id, is_error: true, content: "No se pudo crear el PRT en STEL: " + (st?.motivo || "") });
          continue;
        }
        try {
          const out = block.name === TOOL_SUBCONTRATA.name
            ? await convertirSubcontrata(env, block.input, user)
            : await crearPresupuesto(env, block.input, user);
          if (out.error) {
            results.push({ type: "tool_result", tool_use_id: block.id, is_error: true, content: out.error });
          } else {
            // DOTICS: además se crea en STEL Order como presupuesto de trabajo pendiente (nunca se envía al cliente)
            {
              const sub = block.name === TOOL_SUBCONTRATA.name;
              const st = await crearEnStel(env, sub ? out.presupuesto : block.input, { numero: out.resultado.numero, tecnico: user, notaInterna: sub ? out.notaInterna : "" });
              if (st) out.resultado.stelorder = st.ok ? st.nota : `NO creado en STEL: ${st.motivo}`;
            }
            presupuestos.push({ ...out.resultado, pdf: out.pdfB64 });
            const empresa = out.resultado.empresa;
            const aC = (s) => Math.round(parseFloat(String(s || "0").replace(/[^\d,.-]/g, "").replace(/\./g, "").replace(",", ".")) * 100) || 0;
            if (block.name === TOOL_SUBCONTRATA.name) registrarUso(uso, { subcontratas: { n: 1, coste_c: aC(out.resultado.coste_subcontrata), venta_c: aC(out.resultado.venta_base) } });
            ctx?.waitUntil?.(registrarPresupuesto(env, { ...out.resultado, cliente: block.input?.cliente?.nombre, titulo: block.input?.titulo, email: block.input?.cliente?.email, telefono: block.input?.cliente?.telefono }, user, block.name === TOOL_SUBCONTRATA.name).catch((e) => console.error("Registro presupuesto", e?.message)));
            registrarUso(uso, { presupuestos: { [empresa]: { n: 1, base_c: aC(out.resultado.venta_base || out.resultado.base) } }, usuarios: { [user]: { presupuestos: 1 } } });
            results.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out.resultado) });
          }
        } catch (e) {
          console.error("Presupuesto", e?.stack || e);
          results.push({ type: "tool_result", tool_use_id: block.id, is_error: true, content: "Error interno al generar el presupuesto." });
        }
      }
      texts.push("\n\n");
      params = { ...params, messages: [...params.messages, { role: "assistant", content: resp.content }, { role: "user", content: results.map((r) => (typeof r.content === "string" ? { ...r, content: recortar(r.content) } : r)) }] };
    }
    const escribio = Object.keys(uso.herramientas).some((h) => !SOLO_LECTURA.has(h) && h !== "manual_abierto");
    if (params.model === (env.MODEL_FAST || "claude-haiku-5-5") && rapida && texts.join("").includes(ESCALAR) && !escribio && intento === 0) {
      texts.length = 0; cited.clear(); found.clear(); container = undefined;
      params = paramsSonnet();
      uso.escaladas = 1;
      continue;
    }
    break;
  }
  } finally {
    await client.guardar(ctx); // gasto real de todas las llamadas de esta consulta (también si algo falla)
  }
  if (/haiku/.test(params.model)) uso.rapidas = 1;
  uso.modelos = { [/haiku/.test(params.model) ? "haiku" : "sonnet"]: 1 };
  if (resp.stop_reason === "refusal") return json({ text: "No puedo ayudar con esa petición. Prueba a reformularla.", sources: [], model: params.model });
  let text = texts.join("").split(ESCALAR).join("").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) text = "No he podido generar una respuesta. Prueba de nuevo.";
  if (resp.stop_reason === "max_tokens") text += "\n\n(Respuesta cortada por longitud. Pídeme que continúe.)";

  registrar(env, ctx, user, uso);
  // Registro de la consulta para el informe de Dirección (texto, tema y coste; 12 meses)
  ctx?.waitUntil?.(registrarConsulta(env, user, { texto: String(body.messages.at(-1)?.content || ""), uso, modelo: resp.model || params.model, foto: !!img, pdf: hayPdf, coste: client.coste() }).catch((e) => console.error("Registro consulta", e?.message)));
  const sources = [...(cited.size ? cited : new Map([...found].slice(0, 3)))].map(([url, title]) => ({ url, title }));
  return json({ text, sources, presupuestos, parte, acciones, model: resp.model || params.model });
}

function registrarUso(a, b) {
  for (const [k, v] of Object.entries(b)) {
    if (typeof v === "number") a[k] = (a[k] || 0) + v;
    else if (v && typeof v === "object") registrarUso((a[k] = a[k] || {}), v);
  }
}

// Un reintento si la API falla por saturación o error interno suyo
let haikuSinWeb = false; // si el API no acepta la búsqueda web en Haiku, se quita (y se recuerda)
async function crearConReintento(client, p) {
  const sinWeb = (x) => ({ ...x, tools: x.tools.filter((t) => t.name !== "web_search") });
  if (haikuSinWeb && /haiku/.test(p.model) && p.tools?.some((t) => t.name === "web_search")) p = sinWeb(p);
  try {
    return await client.beta.messages.create(p);
  } catch (e) {
    if (e?.status === 400 && /haiku/.test(p.model) && /web_search|tool/i.test(e?.message || "") && p.tools?.some((t) => t.name === "web_search")) {
      console.error("Haiku no acepta web_search, sigo sin ella:", e?.message);
      haikuSinWeb = true;
      return crearConReintento(client, sinWeb(p));
    }
    if (![500, 502, 503, 529].includes(e?.status)) throw e;
    await new Promise((r) => setTimeout(r, 1500));
    return client.beta.messages.create(p);
  }
}

function friendlyError(err) {
  const s = err?.status;
  if (s === 401) return "La clave del API de Anthropic no es válida.";
  if (s === 402 || /credit|billing/i.test(err?.message || "")) return "No queda crédito en la cuenta de Anthropic.";
  if (s === 429) return "Demasiadas peticiones seguidas. Espera unos segundos.";
  if (s === 529 || s === 503) return "El servicio de IA está saturado. Prueba en un momento.";
  // Cualquier otro error: decimos qué ha pasado para poder arreglarlo
  const msg = String(err?.error?.error?.message || err?.message || err || "").replace(/\s+/g, " ").slice(0, 160);
  if (s === 400 && /too complex/i.test(msg)) return "Error de configuración de DAN (herramientas demasiado complejas). Avisa para que lo arreglen.";
  if (s === 400 && /pdf|document/i.test(msg)) return `No he podido leer ese PDF (${msg}). Prueba con una foto de cada página.`;
  if (s === 413) return "El archivo es demasiado grande. Prueba con un PDF más pequeño o con fotos.";
  if (/timed? ?out|timeout/i.test(msg)) return "La IA ha tardado demasiado en responder. Prueba de nuevo.";
  return `Error del servidor${s ? " " + s : ""}: ${msg || "desconocido"}. Prueba de nuevo y, si se repite, manda captura.`;
}

// ---------- Dictado (Whisper en Cloudflare Workers AI) ----------

// Frases que Whisper a veces "inventa" con silencio o ruido
const ALUCINACIONES = [/amara\.org/i, /subt[ií]tulos/i, /^gracias por ver/i, /suscr[ií]bete/i, /^\W*$/];

async function stt(request, env, idioma = "es") {
  if (!env.AI) return json({ error: "Dictado no disponible" }, 501);
  const { audio } = await request.json().catch(() => ({}));
  if (typeof audio !== "string" || audio.length < 1000 || audio.length > 4_000_000) return json({ error: "Audio no válido" }, 400);
  const out = await env.AI.run("@cf/openai/whisper-large-v3-turbo", {
    audio,
    language: IDIOMAS[idioma]?.whisper || "es",
    vad_filter: true,
    condition_on_previous_text: false,
    initial_prompt: idioma === "es" ? "Técnico de puertas automáticas hablando con DAN: FAAC, CLEMSA, cuadro de maniobra, fotocélulas, cremallera, presupuesto, parte de trabajo, DOTICS, NANS." : "DAN, FAAC, CLEMSA, DOTICS, NANS.",
  });
  let text = String(out?.text || "").trim();
  if (ALUCINACIONES.some((r) => r.test(text))) text = "";
  return json({ text });
}

// ---------- Voz (Azure Speech) ----------

async function tts(request, env, user, ctx) {
  if (!env.AZURE_SPEECH_KEY) return json({ error: "Voz de Azure no configurada" }, 501);
  const { text } = await request.json().catch(() => ({}));
  const clean = String(text || "").slice(0, 2500).trim();
  if (!clean) return json({ error: "Texto vacío" }, 400);
  registrar(env, ctx, null, { voz_caracteres: clean.length });
  const esc = clean.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const idioma = await idiomaDe(env, user);
  const voice = idioma === "es" ? (env.DAN_VOICE || "es-MX-JorgeNeural") : IDIOMAS[idioma].voz;
  const ssml = `<speak version="1.0" xml:lang="${IDIOMAS[idioma].xml}" xmlns="http://www.w3.org/2001/10/synthesis"><voice name="${voice}"><prosody pitch="${env.DAN_PITCH || "-8Hz"}">${esc}</prosody></voice></speak>`;
  const region = env.AZURE_SPEECH_REGION || "westeurope";
  const r = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": env.AZURE_SPEECH_KEY,
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
      "User-Agent": "dan-app",
    },
    body: ssml,
  });
  if (!r.ok) {
    console.error("Azure TTS", r.status, await r.text().catch(() => ""));
    return json({ error: `Error de voz (${r.status})` }, 502);
  }
  return new Response(r.body, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
}

// Huella del certificado con el que se firma la app Android (variable ANDROID_SHA256, varias separadas por comas)
function assetLinks(env) {
  const fps = String(env.ANDROID_SHA256 || "").split(/[,\s]+/).filter(Boolean);
  const body = fps.length
    ? [{ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: env.ANDROID_PACKAGE || "es.dotics.dan", sha256_cert_fingerprints: fps } }]
    : [];
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" } });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}

function telWhatsApp(t) {
  let d = String(t || "").replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1); else if (d.startsWith("00")) d = d.slice(2); else if (/^[6789]\d{8}$/.test(d)) d = "34" + d;
  return /^\d{10,15}$/.test(d) ? d : "";
}
