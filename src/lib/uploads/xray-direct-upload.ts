/**
 * Contrato de la subida de RADIOGRAFÍAS y archivos clínicos 2D (imágenes, TIFF
 * de sensor, PDFs). Módulo PURO: lo importan el navegador
 * (xray-upload-client.ts) y las rutas /api/xrays/{sign,confirm,abort}.
 *
 * POR QUÉ: POST /api/xrays recibe el archivo en multipart, y Vercel corta el
 * cuerpo de una función en ~4.5 MB. Una panorámica o un TIFF sin comprimir de
 * 8–40 MB nunca llegaba («Error al subir»), aunque el perfil RADIOGRAFIA admite
 * 50 MB. Por encima de XRAY_MULTIPART_MAX_BYTES el navegador sube directo al
 * bucket con una signed upload URL y el servidor valida los BYTES después
 * (/api/xrays/confirm), con el mismo validarArchivo, los mismos permisos y los
 * mismos Movimientos que el multipart.
 */

/** Hasta aquí, multipart de siempre (deja margen al tope de ~4.5 MB de Vercel). */
export const XRAY_MULTIPART_MAX_BYTES = 4 * 1024 * 1024;

/** Tope de un archivo: el de PERFILES.RADIOGRAFIA (una prueba lo amarra). */
export const XRAY_MAX_BYTES = 50 * 1024 * 1024;

/** Extensión declarada → extensión del path (la que guarda validarArchivo por MIME). */
const EXT_NORMALIZADA: Record<string, string> = {
  jpg: "jpg",
  jpeg: "jpg",
  png: "png",
  gif: "gif",
  webp: "webp",
  bmp: "bmp",
  tif: "tiff",
  tiff: "tiff",
  pdf: "pdf",
};

const MIME_DE_EXT: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  tiff: "image/tiff",
  pdf: "application/pdf",
};

/** `accept` del <input> del visor de radiografías: lo mismo que acepta el servidor. */
export const XRAY_ACCEPT = "image/*,.tif,.tiff,.pdf";

/**
 * DICOM no va aquí: el visor de radiografías no lo lista (GET /api/xrays lo
 * excluye) y el que lo abre es el visor 2D/CBCT de Modelos 3D. Mismo texto en
 * el navegador y en el servidor.
 */
export const MENSAJE_DICOM =
  "Los DICOM (.dcm) y los CBCT (.zip) se suben en la ficha del paciente → Archivos · Modelos 3D, donde se abren en el visor DICOM.";

export function extDeNombre(nombre: string): string {
  return (String(nombre).split(".").pop() ?? "").toLowerCase().trim();
}

/** null si la extensión no es de radiografía/foto/PDF. */
export function extensionDeRadiografia(nombre: string): string | null {
  return EXT_NORMALIZADA[extDeNombre(nombre)] ?? null;
}

export function esDicomPorNombre(nombre: string): boolean {
  return /\.(dcm|dicom|zip)$/i.test(String(nombre).trim());
}

export function mimeDeExtension(ext: string): string {
  return MIME_DE_EXT[ext] ?? "application/octet-stream";
}

/** ¿Va por subida directa (sign → PUT → confirm) en vez de multipart? */
export function vaPorSubidaDirecta(size: number): boolean {
  return size > XRAY_MULTIPART_MAX_BYTES;
}

function segmentoLimpio(s: string): string {
  // El mismo saneo que generarLlaveAlmacenamiento (validar-archivo.ts).
  return String(s).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 60);
}

/**
 * ¿`path` es una llave que el SERVIDOR generó para esta clínica y paciente?
 * Forma exacta: `<clinicId>/<patientId>/<epoch>_<uuid>.<ext>`. Cierra `../`, la
 * carpeta de otra clínica y cualquier path inventado por el cliente.
 */
export function esPathDeRadiografia(path: string, clinicId: string, patientId: string): boolean {
  const c = segmentoLimpio(clinicId);
  const p = segmentoLimpio(patientId);
  if (!c || !p) return false;
  const exts = Array.from(new Set(Object.values(EXT_NORMALIZADA))).join("|");
  const re = new RegExp(`^${c}/${p}/\\d{10,16}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(${exts})$`);
  return re.test(String(path));
}
