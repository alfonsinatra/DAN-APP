/**
 * D.A.N. -> Google Drive y Google Calendar
 * Guarda en tu Drive los partes de trabajo y presupuestos que genera DAN,
 * y le deja leer la agenda (citas y su color, que indica el técnico).
 * IMPORTANTE: crea este script estando dentro de la cuenta doticsautomatismos@gmail.com
 * (o en una cuenta con la que esté compartido el calendario).
 * Crea (si no existen) la carpeta "DAN" con las subcarpetas "Partes de trabajo", "Presupuestos",
 * "Manuales" (aquí se suben los PDF de FAAC, CLEMSA... para que DAN los consulte; se pueden hacer
 * subcarpetas por marca) y "Copias de seguridad" (copia semanal de los datos de DAN).
 *
 * 1) Cambia la CLAVE de abajo por una palabra secreta inventada (la misma que pondrás en Cloudflare como DRIVE_TOKEN).
 * 2) Implementar > Nueva implementación > Tipo: Aplicación web
 *    Ejecutar como: Yo   ·   Quién tiene acceso: Cualquier usuario
 * 3) Copia la URL de la aplicación web y ponla en Cloudflare como secreto DRIVE_WEBHOOK_URL.
 * Si ya lo tenías: pega este código entero encima del anterior (conserva tu CLAVE), ejecuta "probar"
 * para aceptar el permiso de Calendar, y haz Implementar > Gestionar implementaciones > editar (lápiz)
 * > Versión: Nueva versión > Implementar. La URL no cambia.
 */
const CLAVE = 'CAMBIA-ESTO-POR-TU-CLAVE-SECRETA';
const CARPETA_RAIZ = 'DAN';
const CARPETAS = { parte: 'Partes de trabajo', presupuesto: 'Presupuestos', fichaje: 'Fichajes', rrhh: 'RRHH' };
const CARPETA_MANUALES = 'Manuales';
const CARPETA_COPIAS = 'Copias de seguridad';
const COPIAS_A_GUARDAR = 12;
// Calendarios que lee DAN
const CALENDARIOS = ['doticsautomatismos@gmail.com'];

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.token !== CLAVE) return out({ ok: false, error: 'Clave incorrecta' });
    if (d.tipo === 'agenda') return out(agenda(d.desde, d.hasta));
    if (d.tipo === 'manuales') return out(listarManuales());
    if (d.tipo === 'manual') return out(leerManual(d.id));
    if (d.tipo === 'backup') return out(guardarCopia(d.nombre, d.datos));
    if (d.tipo === 'leads') return out(leerLeads(d.remitente, d.asunto));
    if (d.tipo === 'leads_ok') return out(marcarLeads(d.ids || []));
    const sub = CARPETAS[d.tipo];
    if (!sub) return out({ ok: false, error: 'Tipo desconocido' });
    const raiz = carpeta(DriveApp.getRootFolder(), CARPETA_RAIZ);
    let destino = carpeta(raiz, sub);
    if (d.empresa) destino = carpeta(destino, d.empresa);   // DOTICS / NANS
    for (const s of (d.subcarpetas || [])) destino = carpeta(destino, String(s));   // Fichajes: año / mes
    const nombre = String(d.nombre || 'documento.pdf').replace(/[\\/:*?"<>|]/g, '-');
    const blob = Utilities.newBlob(Utilities.base64Decode(d.pdf), d.mime || 'application/pdf', nombre);
    const f = destino.createFile(blob);
    return out({ ok: true, url: f.getUrl() });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

// Citas entre dos fechas (AAAA-MM-DD, "hasta" no incluido)
function agenda(desde, hasta) {
  const ini = new Date(desde + 'T00:00:00');
  const fin = new Date(hasta + 'T00:00:00');
  const citas = [];
  for (const id of CALENDARIOS) {
    const cal = CalendarApp.getCalendarById(id);
    if (!cal) continue;
    for (const ev of cal.getEvents(ini, fin)) {
      const todoElDia = ev.isAllDayEvent();
      citas.push({
        id: ev.getId(),
        calendario: cal.getName(),
        titulo: ev.getTitle(),
        descripcion: String(ev.getDescription() || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(td|tr|p|div|li)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').slice(0, 1500),
        lugar: ev.getLocation() || '',
        color: String(ev.getColor() || ''),
        todo_el_dia: todoElDia,
        inicio: Utilities.formatDate(todoElDia ? ev.getAllDayStartDate() : ev.getStartTime(), 'Europe/Madrid', todoElDia ? 'yyyy-MM-dd' : "yyyy-MM-dd'T'HH:mm"),
        fin: Utilities.formatDate(todoElDia ? ev.getAllDayEndDate() : ev.getEndTime(), 'Europe/Madrid', todoElDia ? 'yyyy-MM-dd' : "yyyy-MM-dd'T'HH:mm"),
      });
    }
  }
  return { ok: true, citas: citas };
}

// Lista de PDF de la carpeta DAN/Manuales (y sus subcarpetas, un nivel)
function listarManuales() {
  const raiz = carpeta(carpeta(DriveApp.getRootFolder(), CARPETA_RAIZ), CARPETA_MANUALES);
  const lista = [];
  const meter = function (dir, nombreCarpeta) {
    const fs = dir.getFiles();
    while (fs.hasNext()) {
      const f = fs.next();
      if (f.getMimeType() !== 'application/pdf') continue;
      lista.push({ id: f.getId(), nombre: f.getName().replace(/\.pdf$/i, ''), carpeta: nombreCarpeta, mb: Math.round(f.getSize() / 104857.6) / 10 });
    }
  };
  meter(raiz, '');
  const subs = raiz.getFolders();
  while (subs.hasNext()) { const s = subs.next(); meter(s, s.getName()); }
  return { ok: true, manuales: lista };
}

// Devuelve un manual en base64, solo si está dentro de DAN/Manuales
function leerManual(id) {
  const raiz = carpeta(carpeta(DriveApp.getRootFolder(), CARPETA_RAIZ), CARPETA_MANUALES);
  const f = DriveApp.getFileById(id);
  let dentro = false;
  const padres = f.getParents();
  while (padres.hasNext()) {
    const p = padres.next();
    if (p.getId() === raiz.getId()) dentro = true;
    const abuelos = p.getParents();
    while (abuelos.hasNext()) if (abuelos.next().getId() === raiz.getId()) dentro = true;
  }
  if (!dentro) return { ok: false, error: 'Ese archivo no está en la carpeta de manuales' };
  if (f.getSize() > 7 * 1024 * 1024) return { ok: false, error: 'Manual demasiado grande (más de 7 MB)' };
  return { ok: true, nombre: f.getName(), pdf: Utilities.base64Encode(f.getBlob().getBytes()) };
}

// Copia de seguridad semanal (JSON). Guarda las últimas COPIAS_A_GUARDAR y manda las viejas a la papelera.
function guardarCopia(nombre, datosB64) {
  const dir = carpeta(carpeta(DriveApp.getRootFolder(), CARPETA_RAIZ), CARPETA_COPIAS);
  const f = dir.createFile(Utilities.newBlob(Utilities.base64Decode(datosB64), 'application/json', String(nombre || 'DAN-copia.json')));
  const todos = [];
  const it = dir.getFiles();
  while (it.hasNext()) todos.push(it.next());
  todos.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
  todos.slice(COPIAS_A_GUARDAR).forEach(function (x) { x.setTrashed(true); });
  return { ok: true, url: f.getUrl() };
}

function carpeta(padre, nombre) {
  const it = padre.getFoldersByName(nombre);
  return it.hasNext() ? it.next() : padre.createFolder(nombre);
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- Clientes del chatbot telefónico ----------
// Los correos "Aviso de Mensaje ..." tienen que llegar a este Gmail (reenvío desde adm@dotics.es
// o añadiendo este correo como destinatario en el chatbot). DAN los recoge cada 5 minutos.
const ETIQUETA_LEADS = 'DAN-leido';
function leerLeads(remitente, asunto) {
  const q = 'from:(' + (remitente || 'uaeup2019@gmail.com') + ') subject:("' + (asunto || 'Aviso de Mensaje') + '") newer_than:2d -label:' + ETIQUETA_LEADS;
  const mensajes = [];
  GmailApp.search(q, 0, 20).forEach(function (th) {
    th.getMessages().forEach(function (m) {
      mensajes.push({ id: m.getId(), asunto: m.getSubject(), fecha: m.getDate().toISOString(), texto: m.getPlainBody().slice(0, 4000) });
    });
  });
  return { ok: true, mensajes: mensajes };
}
function marcarLeads(ids) {
  const et = GmailApp.getUserLabelByName(ETIQUETA_LEADS) || GmailApp.createLabel(ETIQUETA_LEADS);
  ids.forEach(function (id) { try { GmailApp.getMessageById(id).getThread().addLabel(et); } catch (e) {} });
  return { ok: true };
}

// Para dar permisos la primera vez: selecciona esta función y pulsa Ejecutar
function probar() {
  const raiz = carpeta(DriveApp.getRootFolder(), CARPETA_RAIZ);
  carpeta(raiz, CARPETAS.parte);
  carpeta(raiz, CARPETAS.presupuesto);
  carpeta(raiz, CARPETA_MANUALES);
  carpeta(raiz, CARPETA_COPIAS);
  Logger.log('Manuales en la biblioteca: ' + listarManuales().manuales.length);
  Logger.log('Carpetas listas: ' + raiz.getUrl());
  const hoy = Utilities.formatDate(new Date(), 'Europe/Madrid', 'yyyy-MM-dd');
  const man = Utilities.formatDate(new Date(Date.now() + 86400000), 'Europe/Madrid', 'yyyy-MM-dd');
  Logger.log('Citas de hoy: ' + agenda(hoy, man).citas.length);
  Logger.log('Correos del chatbot sin leer por DAN: ' + leerLeads().mensajes.length);
}
