// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — ¿a quién le pega el descuento del ticket? (ws6-t5 · M1)
//
// Decisión de Rafael (28-nov-2026): al crear un descuento en el ticket, la
// barbería elige:
//   · «Sobre el precio final» (por defecto): la comisión se calcula sobre lo
//     cobrado. Con servicio y producto, el descuento se reparte por el peso
//     de lo cobrado (corte $200 + cera $300 con −$100 → base del corte $160).
//   · «No afecta al barbero»: la comisión va sobre el precio sin descuento y
//     el descuento lo absorbe la barbería.
//
// La opción vive EN EL TEXTO de la línea del ticket, sin SQL (como ya hacen el
// cupón, la membresía y la lealtad). Las líneas de antes dicen solo
// «Descuento» (LEGACY): sus comisiones ya están guardadas y no se recalculan.
//
// Módulo puro (sin prisma ni server-only): lo usan el servidor, la pantalla
// del ticket y el ticket impreso.
// ═══════════════════════════════════════════════════════════════════════

export type DiscountCommissionMode = "FINAL_PRICE" | "SHOP_ABSORBS";

export const DEFAULT_DISCOUNT_COMMISSION_MODE: DiscountCommissionMode = "FINAL_PRICE";

/** La línea de los tickets de ANTES (comisión ya guardada con la regla vieja). */
export const LEGACY_DISCOUNT_LINE = "Descuento";

export const DISCOUNT_LINE_BY_MODE: Record<DiscountCommissionMode, string> = {
  FINAL_PRICE: "Descuento · sobre el precio final",
  SHOP_ABSORBS: "Descuento · no afecta al barbero",
};

export function discountLineDescription(mode: DiscountCommissionMode): string {
  return DISCOUNT_LINE_BY_MODE[mode];
}

/** Lo que manda la pantalla → opción. Ausente = por defecto; otra cosa = null (inválido). */
export function parseDiscountCommissionMode(v: unknown): DiscountCommissionMode | null {
  if (v === undefined || v === null || v === "") return DEFAULT_DISCOUNT_COMMISSION_MODE;
  return v === "FINAL_PRICE" || v === "SHOP_ABSORBS" ? v : null;
}

/** Opción de una línea del ticket; LEGACY = «Descuento» de antes; null = no es el descuento del ticket. */
export function ticketDiscountModeOf(description: string | null | undefined): DiscountCommissionMode | "LEGACY" | null {
  if (typeof description !== "string") return null;
  const d = description.trim();
  if (d === LEGACY_DISCOUNT_LINE) return "LEGACY";
  if (d === DISCOUNT_LINE_BY_MODE.FINAL_PRICE) return "FINAL_PRICE";
  if (d === DISCOUNT_LINE_BY_MODE.SHOP_ABSORBS) return "SHOP_ABSORBS";
  return null;
}

export function isTicketDiscountLine(description: string | null | undefined): boolean {
  return ticketDiscountModeOf(description) !== null;
}

/**
 * Una línea del ticket tal como la ve el CLIENTE (portal «Mis pagos»), r1 m2:
 * el descuento sale como «descuento» a secas, nunca con la opción de comisión
 * («no afecta al barbero» es cosa de la barbería). `discount: true` para que
 * la pantalla lo traduzca; la línea se guarda en español.
 */
export function clientFacingLine<T extends { description: string }>(item: T): T & { discount?: true } {
  return isTicketDiscountLine(item.description) ? { ...item, description: LEGACY_DISCOUNT_LINE, discount: true } : item;
}

/**
 * Desglose del descuento del ticket para el detalle de la comisión y el recibo
 * del barbero («descuento del ticket: −$X (parte del servicio −$Y)»).
 * amount y serviceShare en pesos, positivos.
 */
export interface TicketDiscountInfo {
  mode: DiscountCommissionMode | "LEGACY";
  amount: number;
  /** Lo que bajó la base de servicios del barbero (0 con «No afecta al barbero»). */
  serviceShare: number;
}
