/**
 * Números de la pantalla del bot con el separador de miles de México.
 * El idioma del panel llega como «es» a secas, y `toLocaleString("es")` escribe
 * «12.000» (España); aquí se fija la región: «12,000» en español y en inglés.
 */
export function botNumero(n: number, locale: string): string {
  return new Intl.NumberFormat(locale === "en" ? "en-US" : "es-MX").format(n);
}
