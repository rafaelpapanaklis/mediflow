/**
 * Foto de perfil del paciente (ws1-t5) — firmar para mostrar.
 *
 * `Patient.photoUrl` guarda un PATH del bucket privado; aquí se convierte en
 * URL firmada (TTL corto, el de todos los archivos clínicos). Antes de firmar
 * se comprueba que el path es la foto de ESE paciente en la carpeta de SU
 * clínica (`esFotoDelPaciente`); lo que no cuadra sale `null` y la pantalla
 * pinta las iniciales.
 *
 * La clínica que manda es la de la FILA del paciente, no la de la sesión: con
 * sedes vinculadas la lista y la ficha enseñan pacientes prestados, y su foto
 * vive en la carpeta de la sede dueña. Las filas ya llegan filtradas por las
 * sedes que la sesión puede ver; esto no amplía nada.
 *
 * Para listas: UNA sola llamada a Storage (`createSignedUrls`) con las filas
 * que de verdad tienen foto. Falla suave: si Storage no contesta, todas `null`.
 */
import { signMaybeUrls } from "@/lib/storage";
import { esFotoDelPaciente } from "./foto-perfil-core";

export interface FilaConFoto {
  id: string;
  clinicId: string;
  photoUrl?: string | null;
}

export async function firmarFotosDePacientes(filas: readonly FilaConFoto[]): Promise<Array<string | null>> {
  const paths = filas.map((f) => (esFotoDelPaciente(f.photoUrl, f.clinicId, f.id) ? (f.photoUrl as string) : null));
  if (!paths.some(Boolean)) return filas.map(() => null);
  try {
    const firmadas = await signMaybeUrls(paths);
    return firmadas.map((u, i) => (paths[i] && u ? u : null));
  } catch (e) {
    console.warn("[foto-perfil] no se pudieron firmar las fotos:", (e as Error).message);
    return filas.map(() => null);
  }
}

export async function firmarFotoDelPaciente(fila: FilaConFoto | null | undefined): Promise<string | null> {
  if (!fila) return null;
  const [u] = await firmarFotosDePacientes([fila]);
  return u ?? null;
}
