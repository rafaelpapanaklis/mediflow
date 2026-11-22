// Imagen de una radiografía lista para el análisis con IA (/api/xrays/[id]/analyze).
//
// La API de visión solo acepta JPEG, PNG, GIF y WebP, y hasta ~5 MB por imagen.
// Antes se mandaba el archivo tal cual con su mimeType: una radiografía TIFF de
// sensor (formato habitual), una panorámica de más de 5 MB o un archivo sin
// mimeType hacían que «Analizar con IA» terminara en un error de la API.
//
// Aquí: si ya es un formato aceptado y cabe, se manda igual (sin recomprimir);
// si no, sharp la convierte a JPEG de como máximo 1568 px por lado (el tamaño
// que la API usa de todos modos). Los TIFF/PNG de 16 bits de los sensores suelen
// traer 12 bits útiles y se ven casi negros: a esos se les estira el contraste.
// Si sharp no la puede leer (BMP, HEIC…) devuelve null y la ruta responde con
// un mensaje claro. El ORIGINAL guardado no se toca.

import sharp from "sharp";

const NATIVOS = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
/** Bytes crudos máximos para mandar sin convertir (en base64 crecen ~4/3 → ~5 MB). */
export const VISION_MAX_BYTES = 3_750_000;
/** Lado máximo de la imagen convertida. */
export const VISION_MAX_LADO = 1568;
/** Mismo tope de megapíxeles que la subida (validar-archivo), contra bombas. */
const MAX_PIXELES = 100_000_000;

export async function imagenParaVision(
  buf: Buffer,
  mime: string | null | undefined,
): Promise<{ data: Buffer; mediaType: string } | null> {
  const m = (mime ?? "").toLowerCase();
  if (NATIVOS.has(m) && buf.length <= VISION_MAX_BYTES) return { data: buf, mediaType: m };
  try {
    const meta = await sharp(buf, { limitInputPixels: MAX_PIXELES }).metadata();
    let img = sharp(buf, { limitInputPixels: MAX_PIXELES })
      .rotate()
      .resize(VISION_MAX_LADO, VISION_MAX_LADO, { fit: "inside", withoutEnlargement: true });
    if (meta.depth === "ushort" || meta.depth === "short") img = img.normalise();
    const data = await img.jpeg({ quality: 88 }).toBuffer();
    return { data, mediaType: "image/jpeg" };
  } catch {
    return null;
  }
}
