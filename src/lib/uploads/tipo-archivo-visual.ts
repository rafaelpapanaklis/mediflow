/**
 * ¿Cómo se PINTA un archivo del expediente? Módulo PURO (lo importan el
 * navegador, los route handlers y las pruebas).
 *
 * Dos fallas que arregla:
 *  - `mimeType` nulo (filas migradas/importadas): el visor de radiografías hacía
 *    `mime.startsWith("image/")` y se caía la pantalla entera. Aquí, si no hay
 *    mimeType útil, se decide por la extensión del nombre o del path firmado.
 *  - TIFF: Chrome, Edge y Firefox no lo pintan en <img> (sale el icono roto).
 *    Al subirlo se genera una copia de vista JPEG hermana
 *    (`<path>.web.jpg`, SUFIJO_VISTA_PREVIA) y el GET la firma como `previewUrl`.
 *    Los visores pintan `urlParaVer()` y «Descargar» sigue entregando el original.
 */

export type TipoVisual = "imagen" | "pdf" | "otro";

/** Copia de vista hermana del original (mismo folder por clinicId). */
export const SUFIJO_VISTA_PREVIA = ".web.jpg";

const EXT_IMAGEN = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp", "tif", "tiff", "avif"]);
const EXT_TIFF = new Set(["tif", "tiff"]);

/**
 * Extensión de un nombre o URL, sin query ni hash. Acepta también el sufijo
 * «_jpg» que dejó el saneador viejo en algunos nombres («Pérez_jpg»).
 */
export function extensionDe(nombreOUrl: string | null | undefined): string {
  const limpio = String(nombreOUrl ?? "").split("?")[0].split("#")[0];
  const m = /[._]([a-z0-9]{2,5})$/i.exec(limpio);
  return m ? m[1].toLowerCase() : "";
}

interface ArchivoVisual {
  mimeType?: string | null;
  name?: string | null;
  url?: string | null;
}

export function tipoVisual(f: ArchivoVisual): TipoVisual {
  const mime = String(f.mimeType ?? "").toLowerCase().trim();
  if (mime.startsWith("image/")) return "imagen";
  if (mime === "application/pdf") return "pdf";
  if (mime && mime !== "application/octet-stream" && mime !== "binary/octet-stream") return "otro";
  for (const fuente of [f.name, f.url]) {
    const ext = extensionDe(fuente);
    if (EXT_IMAGEN.has(ext)) return "imagen";
    if (ext === "pdf") return "pdf";
  }
  return "otro";
}

/** ¿El navegador necesita la copia de vista JPEG para pintar este archivo? */
export function necesitaVistaPrevia(f: ArchivoVisual): boolean {
  const mime = String(f.mimeType ?? "").toLowerCase();
  if (mime === "image/tiff" || mime === "image/tif") return true;
  if (mime && mime !== "application/octet-stream") return false;
  return EXT_TIFF.has(extensionDe(f.name)) || EXT_TIFF.has(extensionDe(f.url));
}

/** Lo que pinta un <img>: la copia de vista si existe, si no el original. */
export function urlParaVer(f: { url: string; previewUrl?: string | null }): string {
  return f.previewUrl || f.url;
}
