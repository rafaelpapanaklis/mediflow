/**
 * Anclas dentro de una pantalla del panel: el MISMO nombre para quien pinta el
 * renglón (`id`) y para quien enlaza a él (`#…`).
 */
export function eduAnclaNota(recordId: string): string {
  return `nota-${recordId}`;
}

export function eduAnclaCaso(caseId: string): string {
  return `caso-${caseId}`;
}
