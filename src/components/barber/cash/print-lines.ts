/**
 * Líneas del ticket IMPRESO. Módulo puro (client-safe).
 *
 * QA B (15-nov): con descuento, el ticket salía con «Descuento -$18.00» entre
 * los conceptos Y otra vez en los totales («Descuento −$18.00»): parecían
 * dos descuentos. Cuando el ticket pinta el resumen del descuento (bruto,
 * descuento, subtotal), las líneas negativas que ya suma ese resumen no se
 * repiten en los conceptos: solo la línea «Descuento» del ticket (la que
 * escribe createSale en cash.ts). Un bono con nombre se queda (dice QUÉ bono
 * fue) y las del anticipo también: no son descuento.
 *
 * ws6-t5 · M1: la línea lleva en su texto a quién le pega («Descuento · no
 * afecta al barbero»). Es cosa de la barbería y el barbero, no del cliente:
 * en el impreso solo queda el «Descuento» de los totales.
 */
import { isTicketDiscountLine, LEGACY_DISCOUNT_LINE } from "@/lib/barber/descuento-comision-core";

/** El texto de la línea de los tickets de antes («Descuento»). */
export const TICKET_DISCOUNT_LINE = LEGACY_DISCOUNT_LINE;

export function ticketPrintLines<T extends { unitPrice: number; description: string }>(
  items: T[],
  discountShownInTotals: boolean,
): T[] {
  if (!discountShownInTotals) return items;
  return items.filter((it) => !(it.unitPrice < 0 && isTicketDiscountLine(it.description)));
}
