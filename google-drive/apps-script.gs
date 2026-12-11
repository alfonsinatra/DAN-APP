/**
 * D.A.N. -> Google Drive y Google Calendar
 * Guarda en tu Drive los partes de trabajo y presupuestos que genera DAN,
 * y le deja leer la agenda (citas y su color, que indica el técnico).
 * IMPORTANTE: crea este script estando dentro de la cuenta doticsautomatismos@gmail.com
 * (o en una cuenta con la que esté compartido el calendario).
 * Crea (si no existen) la carpeta "DAN" con las subcarpetas "Partes de trabajo" y "Presupuestos".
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
const CARPETAS = { parte: 'Partes de trabajo', presupuesto: 'Presupuestos' };
// Calendarios que lee DAN
const CALENDARIOS = ['doticsautomatismos@gmail.com'];

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.token !== CLAVE) return out({ ok: false, error: 'Clave incorrecta' });
    if (d.tipo === 'agenda') return out(agenda(d.desde, d.hasta));
    const sub = CARPETAS[d.tipo];
    if (!sub) return out({ ok: false, error: 'Tipo desconocido' });
    const raiz = carpeta(DriveApp.getRootFolder(), CARPETA_RAIZ);
    let destino = carpeta(raiz, sub);
    if (d.empresa) destino = carpeta(destino, d.empresa);   // DOTICS / NANS
    const nombre = String(d.nombre || 'documento.pdf').replace(/[\\/:*?"<>|]/g, '-');
    const blob = Utilities.newBlob(Utilities.base64Decode(d.pdf), 'application/pdf', nombre);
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

function carpeta(padre, nombre) {
  const it = padre.getFoldersByName(nombre);
  return it.hasNext() ? it.next() : padre.createFolder(nombre);
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// Para dar permisos la primera vez: selecciona esta función y pulsa Ejecutar
function probar() {
  const raiz = carpeta(DriveApp.getRootFolder(), CARPETA_RAIZ);
  carpeta(raiz, CARPETAS.parte);
  carpeta(raiz, CARPETAS.presupuesto);
  Logger.log('Carpetas listas: ' + raiz.getUrl());
  const hoy = Utilities.formatDate(new Date(), 'Europe/Madrid', 'yyyy-MM-dd');
  const man = Utilities.formatDate(new Date(Date.now() + 86400000), 'Europe/Madrid', 'yyyy-MM-dd');
  Logger.log('Citas de hoy: ' + agenda(hoy, man).citas.length);
}
