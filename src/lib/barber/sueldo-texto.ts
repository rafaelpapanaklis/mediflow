// «$3,000 semanal»: cómo se nombra un sueldo en Barberos, Comisiones y el recibo
// (ws6-t6). Puro y client-safe. El adjetivo sale del diccionario de cada
// pantalla con la clave «salaryAdj_<PERIODO>» (es: semanal / quincenal /
// mensual; en: weekly / biweekly / monthly).
import type { BarberSalaryPeriod } from "@/lib/barber/sueldo-core";

import { formatoPesos } from "@/lib/barber/pesos";

/** $3,000 · $4,500.50 (sin centavos cuando son cero): el formateador único (m9). */
export function salaryMoney(amount: number): string {
  return formatoPesos(amount);
}

export function salaryLabel(
  amount: number,
  period: BarberSalaryPeriod,
  t: (key: string, vars?: Record<string, string | number>) => string,
  prefix = "barbers",
): string {
  return `${salaryMoney(amount)} ${t(`${prefix}.salaryAdj_${period}`)}`;
}
