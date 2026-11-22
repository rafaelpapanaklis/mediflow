/**
 * Foto de perfil del paciente (ws1-t5) — la parte PURA: dónde vive el archivo y
 * cuándo un path guardado se puede firmar. Sin Prisma ni Supabase, para que las
 * pruebas corran estos filtros de verdad.
 *
 * El archivo vive en el bucket PRIVADO `patient-files`, dentro de la carpeta de
 * la clínica DUEÑA del paciente: `<clinicId>/<patientId>/foto-perfil/<archivo>`.
 * `Patient.photoUrl` guarda ese path (nunca una URL pública) y se muestra con
 * URL firmada. Solo lo escribe POST /api/patients/[id]/foto, que arma el path
 * con el `clinicId` de la sesión; aun así, al firmar se vuelve a comprobar que
 * el path cae bajo la carpeta de ESE paciente en SU clínica: una fila plantada
 * con el path de otra clínica no sale firmada.
 */
import { randomUUID } from "node:crypto";
import { esPathBajo } from "@/lib/storage-paths";

/** Carpeta de las fotos de perfil, dentro de la del paciente. */
export const CARPETA_FOTO_PERFIL = "foto-perfil";

/** Extensiones que puede llevar la foto guardada (las de PERFILES.LOGO_AVATAR, detectadas por bytes). */
const EXTENSIONES_FOTO = new Set(["jpg", "png", "webp"]);

/**
 * Un id que puede ir tal cual en el path. Los ids de la base no son todos uuid/cuid (hay siembras), pero
 * ninguno lleva `/`, `.` ni `%`; si alguno los llevara, no se sanea (el path dejaría de cuadrar con el
 * prefijo que se comprueba al firmar): se rechaza.
 */
function idSeguro(id: string | null | undefined): id is string {
  return !!id && /^[A-Za-z0-9_-]{1,100}$/.test(id);
}

/** Prefijo bajo el que tiene que vivir la foto de ESTE paciente. "" si falta un id o no es seguro. */
export function prefijoFotoDelPaciente(clinicId: string | null | undefined, patientId: string | null | undefined): string {
  if (!idSeguro(clinicId) || !idSeguro(patientId)) return "";
  return `${clinicId}/${patientId}/${CARPETA_FOTO_PERFIL}/`;
}

/** ¿`path` es una foto de perfil de este paciente, en la carpeta de su clínica, y firmable? */
export function esFotoDelPaciente(
  path: string | null | undefined,
  clinicId: string | null | undefined,
  patientId: string | null | undefined,
): boolean {
  const prefijo = prefijoFotoDelPaciente(clinicId, patientId);
  if (!prefijo || !esPathBajo(path, prefijo)) return false;
  // Un solo nivel bajo la carpeta: `<prefijo><archivo>`, sin subcarpetas.
  return !(path as string).slice(prefijo.length).includes("/");
}

/**
 * Path NUEVO para una foto: lo compone el servidor con ids de confianza (de la sesión y de la fila ya
 * comprobada) y la extensión REAL (detectada por bytes). `null` si algo no cuadra: la ruta corta antes
 * de subir.
 */
export function pathDeFotoNueva(clinicId: string, patientId: string, extensionReal: string, ahora = Date.now()): string | null {
  const prefijo = prefijoFotoDelPaciente(clinicId, patientId);
  if (!prefijo || !EXTENSIONES_FOTO.has(extensionReal)) return null;
  return `${prefijo}${ahora}_${randomUUID()}.${extensionReal}`;
}
