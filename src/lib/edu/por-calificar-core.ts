/**
 * «POR CALIFICAR» · la parte PURA (sin base, sin Next).
 *
 * El filtro de Evaluación que enseña SOLO los casos terminados sin
 * calificar. Vive en la URL (?filtro=por-calificar) para poder enlazarlo:
 * lo abren el contador «Evaluación N» del menú, el «Ver todo» del Inicio del
 * docente y los avisos de la campana.
 */

export const EDU_EVALUACION_FILTRO_PARAM = "filtro";
export const EDU_EVALUACION_FILTRO_POR_CALIFICAR = "por-calificar";
export const EDU_EVALUACION_PAGINA_PARAM = "pagina";

/** Casos por página en la lista. */
export const EDU_POR_CALIFICAR_POR_PAGINA = 50;

export const EDU_HREF_POR_CALIFICAR = `/instituto/evaluacion?${EDU_EVALUACION_FILTRO_PARAM}=${EDU_EVALUACION_FILTRO_POR_CALIFICAR}`;

/** La URL de una página de la lista; la primera no lleva el parámetro. */
export function eduPorCalificarHref(pagina = 1): string {
  return pagina > 1
    ? `${EDU_HREF_POR_CALIFICAR}&${EDU_EVALUACION_PAGINA_PARAM}=${Math.trunc(pagina)}`
    : EDU_HREF_POR_CALIFICAR;
}

/** El número de página de la URL: lo que no sea un entero positivo es la 1. */
export function eduPorCalificarPagina(raw: string | null | undefined): number {
  const t = (raw ?? "").trim();
  if (!/^\d{1,6}$/.test(t)) return 1;
  return Math.max(1, Number(t));
}

/**
 * A dónde lleva una opción del menú. Con su contador encendido, Evaluación
 * entra con el filtro puesto (solo el docente recibe ese contador); las demás
 * opciones, y Evaluación sin contador, a su pantalla de siempre.
 */
export function eduNavDestino(item: { key: string; href: string; count?: number }): string {
  if (item.key === "evaluacion" && typeof item.count === "number" && item.count > 0) {
    return EDU_HREF_POR_CALIFICAR;
  }
  return item.href;
}

export interface EduPorCalificarFila {
  caseId: string;
  studentId: string;
  studentName: string;
  matricula: string;
  patientId: string;
  patientName: string;
  patientFolio: string;
  /** null = el caso no tiene procedimiento capturado. */
  procedimiento: string | null;
  programName: string;
  /** Día en que se terminó, en el calendario del instituto. */
  terminadoLabel: string | null;
}

export interface EduPorCalificarPagina {
  /** TODOS los casos sin calificar del alcance: el número del menú. */
  total: number;
  pagina: number;
  paginas: number;
  filas: EduPorCalificarFila[];
}
