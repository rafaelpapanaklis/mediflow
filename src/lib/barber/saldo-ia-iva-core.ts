// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — IVA de las recargas de Saldo IA (ws6-t5 · D2).
//
// Decisión de Rafael (28-nov-2026): las recargas, manuales y automáticas, se
// cobran MÁS IVA 16 %, igual que el plan (push9). El saldo que se abona es el
// monto elegido; lo que se cobra es ese monto + IVA:
//   recargar $200 → saldo $200, IVA $32, se cobran $232.
//
//   · Tarjeta (Checkout): la MISMA tasa manual de Stripe que el plan
//     (STRIPE_IVA_TAX_RATE_ID, revisada 16 % exclusiva y activa) en la línea,
//     o Stripe Tax si así está configurado. Sin ninguna → 503, no se cobra.
//   · Auto-recarga (PaymentIntent off-session, que no acepta tasas): se exige
//     la misma configuración y se cobra el total calculado con el MISMO
//     redondeo que Stripe aplica a una tasa exclusiva (ivaDeSubtotalCents).
//   · Mercado Pago y SPEI: el total con IVA calculado aquí (no dependen de
//     Stripe; nunca se cobra sin IVA).
//
// Puro (sin prisma ni Stripe): lo usan el servidor y la pantalla.
// ═══════════════════════════════════════════════════════════════════════
import { desgloseConIva, IVA_TASA_PCT } from "@/lib/billing/iva-cobro";

export const SALDO_IA_IVA_PCT = IVA_TASA_PCT;

export interface DesgloseRecargaIa {
  /** Lo que se abona al Saldo IA (el monto elegido). */
  saldoCents: number;
  ivaCents: number;
  /** Lo que se cobra: saldo + IVA. */
  totalCents: number;
}

export function desgloseRecargaSaldoIa(saldoCents: number): DesgloseRecargaIa {
  const d = desgloseConIva(saldoCents);
  return { saldoCents: d.subtotalCents, ivaCents: d.ivaCents, totalCents: d.totalCents };
}

/** Lo que va en barber_ia_topups.metadata (y en la metadata de Stripe). */
export function metadataIvaRecarga(d: DesgloseRecargaIa): { ivaPct: number; ivaCents: number; totalCents: number } {
  return { ivaPct: SALDO_IA_IVA_PCT, ivaCents: d.ivaCents, totalCents: d.totalCents };
}

/**
 * Lo que hay que cobrar (o esperar que llegue) por una recarga ya creada. Las
 * de ANTES de esta regla no traen totalCents: se cobraban sin IVA, su total es
 * el monto pelado.
 */
export function totalACobrarDeRecarga(amountCents: number, metadata: unknown): number {
  const m = metadata && typeof metadata === "object" ? (metadata as Record<string, unknown>) : {};
  const total = Number(m.totalCents);
  return Number.isInteger(total) && total >= amountCents ? total : amountCents;
}

/**
 * Saldo que abona una sesión de Checkout pagada: lo cobrado SIN el IVA
 * (amount_total − amount_tax). Una sesión de antes (sin impuesto) abona su
 * total, como siempre.
 */
export function saldoDeSesionPagada(amountTotal: number, amountTax: number | null | undefined): number {
  const tax = Number.isInteger(amountTax) && (amountTax as number) > 0 ? (amountTax as number) : 0;
  return amountTotal - tax;
}
