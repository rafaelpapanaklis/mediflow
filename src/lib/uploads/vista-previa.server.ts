// Copia de vista JPEG de un archivo que el navegador no sabe pintar (TIFF).
// Ver src/lib/uploads/tipo-archivo-visual.ts para el porqué.
//
// Se genera al subir (POST /api/xrays y /api/xrays/confirm) y BAJO DEMANDA
// (POST /api/xrays/[id]/vista-previa) para lo que llegó por otro camino — la
// importación masiva de «Importar mi clínica» o un TIFF anterior a esto (hoy no
// hay ninguno en producción). El ORIGINAL no se toca nunca: «Descargar» lo sigue
// entregando tal cual.
//
// Como toda subida derivada: la cuota del plan se revisa ANTES de subir y el
// objeto se anota en clinic_storage_objects. kind "CBCT_LITE" (categoría
// «radiografías» en el desglose): es el kind de «versión ligera para el visor
// de un estudio radiológico»; uno propio (XRAY_WEB) pediría tocar
// storage-usage-core.ts y su prueba, fuera del alcance de ws1-t4.

import type { SupabaseClient } from "@supabase/supabase-js";
import { BUCKETS, SIGNED_URL_TTL_SECONDS, extractStoragePath } from "@/lib/storage";
import { storageQuotaError } from "@/lib/storage-quota";
import { registrarObjetoAlmacen } from "@/lib/storage-usage";
import { jpegVisible } from "@/lib/xray-vision-image";
import { SUFIJO_VISTA_PREVIA, necesitaVistaPrevia } from "@/lib/uploads/tipo-archivo-visual";

/** Lado máximo de la copia de vista (una panorámica de sensor cabe sin perder lectura). */
export const VISTA_PREVIA_MAX_LADO = 3000;

/**
 * Genera y sube `<path>.web.jpg`. Best-effort: devuelve el path de la copia o
 * null (formato que no aplica, sharp no la lee, sin cupo, fallo de Storage). Un
 * null nunca debe tumbar la subida del original.
 */
export async function subirVistaPrevia(args: {
  supabase: SupabaseClient;
  clinicId: string;
  path: string;
  bytes: Buffer;
  mimeType: string | null;
}): Promise<string | null> {
  if (!args.clinicId) return null;
  if (!necesitaVistaPrevia({ mimeType: args.mimeType, url: args.path })) return null;
  const jpg = await jpegVisible(args.bytes, { maxLado: VISTA_PREVIA_MAX_LADO, calidad: 85 });
  if (!jpg) return null;
  const vistaPath = `${args.path}${SUFIJO_VISTA_PREVIA}`;
  try {
    // La copia también ocupa: si no cabe en el plan se omite (el visor ofrece Descargar).
    const sinCupo = await storageQuotaError(args.clinicId, jpg.length);
    if (sinCupo) return null;
    const { error } = await args.supabase.storage
      .from(BUCKETS.PATIENT_FILES)
      .upload(vistaPath, jpg, { contentType: "image/jpeg", upsert: true });
    if (error) {
      console.error("[vista-previa] no se subió:", error.message);
      return null;
    }
    await registrarObjetoAlmacen({
      clinicId: args.clinicId,
      kind: "CBCT_LITE",
      bucket: BUCKETS.PATIENT_FILES,
      path: vistaPath,
      sizeBytes: jpg.length,
    });
    return vistaPath;
  } catch (e) {
    console.error("[vista-previa] falló:", (e as Error)?.message ?? e);
    return null;
  }
}

/**
 * Firma en UN batch las copias de vista de los archivos que la necesitan.
 * `paths[i]` es el path YA filtrado por clínica (soloDeSuClinica) o null.
 * Devuelve "" donde no aplica o la copia no existe.
 */
export async function firmarVistasPrevias(
  /** Perezoso: si ningún archivo necesita copia, no se crea el cliente. */
  obtenerSupabase: () => SupabaseClient,
  archivos: Array<{ path: string | null; mimeType: string | null; name: string | null }>,
): Promise<string[]> {
  const out: string[] = new Array(archivos.length).fill("");
  const idx: number[] = [];
  const paths: string[] = [];
  archivos.forEach((a, i) => {
    // Path interno del bucket (las filas viejas guardaban la URL completa).
    const p = a.path ? extractStoragePath(a.path) : null;
    if (!p) return;
    if (!necesitaVistaPrevia({ mimeType: a.mimeType, name: a.name, url: p })) return;
    idx.push(i);
    paths.push(`${p}${SUFIJO_VISTA_PREVIA}`);
  });
  if (paths.length === 0) return out;
  try {
    const { data, error } = await obtenerSupabase()
      .storage.from(BUCKETS.PATIENT_FILES)
      .createSignedUrls(paths, SIGNED_URL_TTL_SECONDS);
    if (error || !data) return out;
    data.forEach((row, k) => {
      if (!row.error && row.signedUrl) out[idx[k]] = row.signedUrl;
    });
  } catch {
    // best-effort: sin copia, el visor ofrece Descargar.
  }
  return out;
}
