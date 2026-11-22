// Errores de malla con código estable, SIN dependencias (ni three): lo importan
// las rutas de subida de forma estática sin arrastrar three a su bundle inicial.
// El parser vive en src/lib/mesh-parse.ts.

/**
 * Por qué un archivo no se puede mostrar. Estable: la UI lo traduce
 * (patients.models3d.fileError_<code>).
 *  - empty        → 0 bytes o sin un solo triángulo legible
 *  - damaged      → truncado o con datos incoherentes (índices fuera de rango…)
 *  - unsupported  → no es STL/PLY/OBJ, o es una variante que no leemos
 *  - point_cloud  → solo puntos (o líneas), sin superficie que pintar
 */
export type MeshProblem = "empty" | "damaged" | "unsupported" | "point_cloud";

export class MeshFileError extends Error {
  readonly code: MeshProblem;
  constructor(code: MeshProblem, message: string) {
    super(message);
    this.name = "MeshFileError";
    this.code = code;
  }
}

export function isMeshFileError(e: unknown): e is MeshFileError {
  return e instanceof MeshFileError || (typeof e === "object" && e !== null && (e as { name?: unknown }).name === "MeshFileError");
}
