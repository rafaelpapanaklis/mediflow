/**
 * Foto de perfil (ws1-t5) — lo que pasa en el NAVEGADOR antes de subir:
 * abrir la imagen (incluida la HEIC del iPhone, donde el navegador la sabe
 * leer), recortar el cuadro elegido y comprimirlo a ~512×512 en WebP (o JPEG
 * si el navegador no sabe escribir WebP). El original no sale del dispositivo.
 */
import { LADO_SALIDA } from "./recorte";

export type ErrorAlAbrir = "heic" | "no-imagen";

export class ImagenNoLegible extends Error {
  constructor(readonly motivo: ErrorAlAbrir) {
    super(motivo);
  }
}

/** ¿Es una HEIC/HEIF de iPhone? (por tipo o por nombre: algunos navegadores la entregan sin tipo). */
export function esHeic(archivo: { type?: string; name?: string }): boolean {
  const t = (archivo.type || "").toLowerCase();
  if (t === "image/heic" || t === "image/heif" || t === "image/heic-sequence" || t === "image/heif-sequence") return true;
  return /\.(heic|heif)$/i.test(archivo.name || "");
}

export interface ImagenAbierta {
  img: HTMLImageElement;
  url: string;
  ancho: number;
  alto: number;
  liberar: () => void;
}

/**
 * Abre un archivo como <img> (respeta la orientación EXIF). Safari (iPhone, iPad y Mac) decodifica HEIC de
 * forma nativa, así que una HEIC ahí se abre igual que una JPG y al guardar sale convertida a WebP/JPEG. Un
 * navegador que no la sabe leer (Chrome/Edge en Windows) lanza `ImagenNoLegible("heic")` para dar un
 * mensaje claro en vez de un «archivo inválido».
 */
export function abrirImagen(archivo: Blob & { name?: string }): Promise<ImagenAbierta> {
  const url = URL.createObjectURL(archivo);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) {
        URL.revokeObjectURL(url);
        reject(new ImagenNoLegible(esHeic(archivo) ? "heic" : "no-imagen"));
        return;
      }
      resolve({ img, url, ancho: img.naturalWidth, alto: img.naturalHeight, liberar: () => URL.revokeObjectURL(url) });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new ImagenNoLegible(esHeic(archivo) ? "heic" : "no-imagen"));
    };
    img.src = url;
  });
}

function aBlob(canvas: HTMLCanvasElement, tipo: string, calidad: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), tipo, calidad));
}

/**
 * Pinta el recorte en un lienzo de `LADO_SALIDA`² y lo comprime. WebP primero; si el navegador no lo sabe
 * escribir (Safari viejo devuelve PNG en silencio), JPEG. Siempre cuadrado: el redondo es solo cómo se ve.
 */
export async function exportarRecorte(
  img: CanvasImageSource,
  r: { sx: number; sy: number; sw: number; sh: number },
  lado = LADO_SALIDA,
): Promise<Blob> {
  const salida = Math.max(1, Math.min(lado, Math.round(r.sw)) || lado);
  const canvas = document.createElement("canvas");
  canvas.width = salida;
  canvas.height = salida;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  // Fondo blanco: una PNG con transparencia no sale negra al pasar a JPEG.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, salida, salida);
  ctx.drawImage(img, r.sx, r.sy, r.sw, r.sh, 0, 0, salida, salida);
  const webp = await aBlob(canvas, "image/webp", 0.85);
  if (webp && webp.type === "image/webp") return webp;
  const jpeg = await aBlob(canvas, "image/jpeg", 0.88);
  if (!jpeg) throw new Error("toBlob");
  return jpeg;
}

/** Un cuadro del <video> de la cámara, a su resolución real, como JPEG (luego pasa por el recorte). */
export async function capturarCuadro(video: HTMLVideoElement): Promise<Blob> {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) throw new Error("sin-video");
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  ctx.drawImage(video, 0, 0, w, h);
  const b = await aBlob(canvas, "image/jpeg", 0.92);
  if (!b) throw new Error("toBlob");
  return b;
}

export type ErrorDeCamara = "permiso" | "sin-camara" | "ocupada" | "no-disponible";

/** Traduce el error de getUserMedia a uno de los cuatro mensajes que se enseñan. */
export function motivoDeCamara(e: unknown): ErrorDeCamara {
  const n = (e as { name?: string } | null)?.name ?? "";
  if (n === "NotAllowedError" || n === "SecurityError" || n === "PermissionDeniedError") return "permiso";
  if (n === "NotFoundError" || n === "DevicesNotFoundError" || n === "OverconstrainedError") return "sin-camara";
  if (n === "NotReadableError" || n === "TrackStartError" || n === "AbortError") return "ocupada";
  return "no-disponible";
}

/** ¿Este dispositivo es de dedo (celular / tablet)? Ahí se usa la cámara del sistema. */
export function esDispositivoTactil(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(pointer: coarse)").matches || window.matchMedia("(hover: none)").matches;
}
