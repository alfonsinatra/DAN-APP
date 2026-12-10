/**
 * D.A.N. -> Google Drive
 * Guarda en tu Drive los partes de trabajo y presupuestos que genera DAN.
 * Crea (si no existen) la carpeta "DAN" con las subcarpetas "Partes de trabajo" y "Presupuestos".
 *
 * 1) Cambia la CLAVE de abajo por una palabra secreta inventada (la misma que pondrás en Cloudflare como DRIVE_TOKEN).
 * 2) Implementar > Nueva implementación > Tipo: Aplicación web
 *    Ejecutar como: Yo   ·   Quién tiene acceso: Cualquier usuario
 * 3) Copia la URL de la aplicación web y ponla en Cloudflare como secreto DRIVE_WEBHOOK_URL.
 */
const CLAVE = 'CAMBIA-ESTO-POR-TU-CLAVE-SECRETA';
const CARPETA_RAIZ = 'DAN';
const CARPETAS = { parte: 'Partes de trabajo', presupuesto: 'Presupuestos' };

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.token !== CLAVE) return out({ ok: false, error: 'Clave incorrecta' });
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
}
