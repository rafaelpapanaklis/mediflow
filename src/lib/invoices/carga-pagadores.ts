// «¿Quién paga?» mientras carga (QA en vivo de ws1-t11, nota 2): el selector tardaba 2–3 s
// en salir y, mientras, «Registrar pago» ya cobraba a nombre del paciente.
//
// Reglas (puras; las usan usePagadoresDeFactura y SelectorQuienPaga):
//   · Primera carga de una factura, con la función posiblemente activa → la fila «¿Quién paga?»
//     ya ocupa su sitio («Cargando…») y el botón de cobrar ESPERA.
//   · Falla (red, 5xx) o tarda más de ESPERA_MAXIMA_PAGADORES_MS → el botón se libera; el
//     selector queda en «El paciente» con aviso y «Reintentar». Nunca se bloquea el cobro.
//   · Función apagada (sin el SQL), ya sabido en esta pestaña → no se espera nada, como antes.
//   · Una RECARGA con datos ya pintados no vuelve a esperar; si falla, se quedan los datos.

/** Tras ~5 s sin respuesta, el cobro deja de esperar (va a nombre del paciente, con aviso). */
export const ESPERA_MAXIMA_PAGADORES_MS = 5000;

export type CargaPagadores = "cargando" | "listo" | "fallo";

/** ¿El botón de cobrar espera? Solo en la primera carga y si la función puede estar activa. */
export function cobroEsperaPagadores(carga: CargaPagadores, funcionSabida: boolean | null): boolean {
  return carga === "cargando" && funcionSabida !== false;
}

/** Al pedir: tras un fallo («Reintentar») se vuelve a cargar; con datos pintados, no. */
export function cargaAlPedir(previa: CargaPagadores): CargaPagadores {
  return previa === "fallo" ? "cargando" : previa;
}

/** Error de red, 5xx o tope de tiempo: solo cuenta si aún no había datos. */
export function cargaAlFallar(previa: CargaPagadores): CargaPagadores {
  return previa === "cargando" ? "fallo" : previa;
}

/**
 * Qué hacer con la respuesta del GET.
 *   · 2xx con cuerpo → datos (listo).
 *   · 4xx (sin permiso, factura de otra clínica…) → aquí no se elige quién paga: listo, sin datos.
 *     408/429 sí son fallos (se puede reintentar).
 *   · 5xx o cuerpo ilegible → fallo.
 */
export function clasificarRespuestaPagadores(status: number, cuerpo: unknown): "datos" | "sin-datos" | "fallo" {
  if (status >= 200 && status < 300) return cuerpo && typeof cuerpo === "object" ? "datos" : "fallo";
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return "sin-datos";
  return "fallo";
}

/** Qué pinta el selector. «oculto» = como antes de esta función (sin SQL, sin paciente, sin permiso). */
export function estadoDelSelector(args: { carga: CargaPagadores | undefined; funcionSabida: boolean | null | undefined; activo: boolean; patientId: string | null }): "oculto" | "cargando" | "fallo" | "listo" {
  if (args.activo && args.patientId) return "listo";
  if (args.funcionSabida === false) return "oculto";
  if (args.carga === "cargando") return "cargando";
  if (args.carga === "fallo") return "fallo";
  return "oculto";
}
