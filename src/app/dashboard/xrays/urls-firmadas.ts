/**
 * Renovación de las URLs firmadas del visor de radiografías. Módulo PURO.
 *
 * Las URLs firmadas de Storage viven 5 min (SIGNED_URL_TTL_SECONDS). El visor
 * firmaba una sola vez al abrir el paciente: pasados 5 min, las miniaturas que
 * aún no se habían cargado, el «comparar» y el «abrir en pestaña nueva» del
 * PDF daban el XML de error de Supabase o salían en blanco. Ahora el visor
 * vuelve a pedir la lista (GET /api/xrays) cuando:
 *   · llevan URL_REFRESCO_MS firmadas y la pestaña está visible (antes de caducar),
 *   · la pestaña vuelve a estar visible y ya caducaron,
 *   · un <img> falla al cargar (con un tope, para no entrar en bucle).
 */

/** Se renuevan un minuto ANTES de que caduquen (TTL de 5 min). */
export const URL_REFRESCO_MS = 4 * 60 * 1000;
/** Tras un error de carga, no volver a pedir la lista antes de esto. */
export const REFRESCO_POR_ERROR_MIN_MS = 20 * 1000;

export function urlsPorCaducar(firmadasEn: number, ahora: number): boolean {
  return ahora - firmadasEn >= URL_REFRESCO_MS;
}

export function puedeRefrescarPorError(ultimoPorError: number, ahora: number): boolean {
  return ahora - ultimoPorError >= REFRESCO_POR_ERROR_MIN_MS;
}

interface ConPaciente {
  id: string;
  patient?: { id: string } | null;
  xrayAnalysis?: unknown;
}

/**
 * Mezcla la lista fresca de UN paciente con lo que ya había: conserva los
 * archivos de otros pacientes, el `patient` (el GET no lo trae) y el análisis
 * de IA ya cargado (el GET tampoco lo trae: antes, al refrescar, los hallazgos
 * del primer pintado desaparecían del visor).
 */
export function fusionarArchivosFrescos<T extends ConPaciente>(prev: T[], frescos: T[], patientId: string): T[] {
  const porId = new Map(prev.map((f) => [f.id, f] as const));
  const otros = prev.filter((f) => f.patient?.id !== patientId);
  const enriquecidos = frescos.map((f) => {
    const antes = porId.get(f.id);
    return {
      ...f,
      patient: f.patient ?? antes?.patient,
      xrayAnalysis: f.xrayAnalysis ?? antes?.xrayAnalysis ?? null,
    } as T;
  });
  return [...enriquecidos, ...otros];
}
