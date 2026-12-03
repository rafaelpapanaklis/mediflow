// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — caja: turnos, tickets y cancelaciones.
//
// Reglas del contrato (todas se hacen valer AQUÍ, en el servidor):
//  · barbershopId sale SIEMPRE del BarberContext; jamás del request.
//  · Todo cobro entra a un turno abierto (BarberCashSession.closedAt = null).
//    Si no hay, createSale abre uno SOLO (turno-auto.ts, decisión de Rafael
//    del 2-dic-2026): nadie tiene que abrir caja para cobrar. Un turno
//    cerrado no se reabre: la corrección es un turno nuevo con nota.
//  · Precios: servicios desde BarberService (o el priceAtBooking congelado de
//    la cita), productos desde BarberProduct. El cliente NUNCA manda precios;
//    solo ids, cantidades, descuento y propina.
//  · Dinero en Decimal (helpers de commissions.ts); redondeo único al final.
//  · La propina (BarberSale.tip) es del barbero íntegra y NO entra a la base
//    de comisión. total = subtotal + tip; un ticket sin barbero no lleva
//    propina (no habría a quién atribuirla).
//  · Cobro + descuento de stock + entrada de comisión + lealtad/membresía
//    ocurren en UNA transacción: o pasa todo o no pasa nada.
//  · Cancelar = soft-cancel (ver CANCELLED_MARK en commissions.ts): ceros,
//    líneas fuera, stock devuelto con RETURN, comisión borrada, cupos
//    restituidos. Solo con el turno abierto y con la comisión sin pagar.
//  · Pago mixto (parte efectivo, parte tarjeta) NO cabe en el schema (un solo
//    paymentMethod por ticket): se reporta, no se improvisa.
//  · Lealtad: la caja lee los sellos RECONTADOS en el momento (no la
//    columna, que es caché) y aplica la regla de la barbería: su umbral, su
//    premio y si la tiene encendida. Cobrar y cancelar un ticket refrescan
//    el contador dentro de la misma transacción.
//  · TODO el dinero del mostrador pasa por un ticket del turno abierto,
//    también el que no es una visita: la venta o renovación de una membresía
//    y el anticipo de una cita entran como «ticket de mostrador»
//    (createCounterTicketTx): una línea sin servicio ni producto, sin barbero
//    y sin comisión, con un sello en `notes` (memberships-core.ts) que dice
//    de qué membresía o cita es. Cancelar ese ticket deshace lo que vendió.
//  · El anticipo PAGADO de una cita se descuenta solo al cobrarla: línea de
//    crédito negativa dentro de la MISMA transacción del cobro, con la cita
//    bloqueada (FOR UPDATE) para que no se aplique dos veces. No toca la
//    base de comisión: el barbero comisiona sobre el servicio completo.
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  assertBarberPermission,
  BarberForbiddenError,
  hasBarberPermission,
  type BarberContext,
} from "@/lib/barber-auth";
import { barberFeatureLabel } from "@/lib/barber/plan-shared";
import { clientsViewScope, scopeClientsWhere, scopeUserFromCtx } from "@/lib/barber/own-visits";
import type {
  BarberAppointmentStatus,
  BarberCommissionType,
  BarberPaymentMethod,
  BarberSaleItemDTO,
} from "@/lib/barber/types";
import {
  BarberCajaError,
  CANCELLED_MARK,
  D,
  DEFAULT_BARBER_TZ,
  ZERO,
  computeCommissionSplit,
  getCommissionPolicy,
  isSaleCancelled,
  lineTotal,
  money,
  parseMoneyInput,
  parseQty,
  periodKeyFor,
  periodRange,
  startOfDayInTz,
  zonedParts,
  sumMoney,
  toNum,
  type CommissionLine,
  type Money,
} from "@/lib/barber/commissions";
import { applyStockDelta, listProducts, type ProductRow } from "@/lib/barber/inventory";
import { cargarAjustes, listarAjustes } from "@/lib/barber/precio-barbero";
import { AJUSTES_VACIOS, precioConBarbero, type AjusteBarbero } from "@/lib/barber/precio-barbero-core";
import {
  LOYALTY_DEFAULT_THRESHOLD,
  LOYALTY_SUFFIX,
  loyaltyBonusLineDescription,
  loyaltyLineSuffix,
  refreshLoyalty,
  type LoyaltyRule,
} from "@/lib/barber/loyalty-core";
import {
  loadAppointmentDraftLines,
  markSaleDraftChargedTx,
  saleDraftStillOpenTx,
  reopenSaleDraftOfCancelledSaleTx,
  saleDraftsReady,
} from "@/lib/barber/sale-drafts-core";
import {
  checkOrderLines,
  isOpenOrderStatus,
  lockOrderForChargeTx,
  markOrderPickedUpTx,
  reopenOrderOfCancelledSaleTx,
  tiendaReady,
  type OrderForCharge,
} from "@/lib/barber/tienda-core";
import {
  activeBonuses,
  availableBonuses,
  legacyBonus,
  loadBonusCatalog,
  seededBonusId,
  type StarBonus,
} from "@/lib/barber/stars-core";
import {
  appendMethodChange,
  METHOD_CHANGE_MESSAGES,
  METHOD_CHANGE_PREFIX,
  methodChangeBlocker,
  parseMethodChanges,
  type MethodChange,
} from "@/lib/barber/method-change-core";
import {
  BARBER_DEPOSIT_LINE_PREFIX,
  BARBER_SALE_TAG_PREFIX,
  buildSaleTag,
  depositLineDescription,
  isCounterTicketLine,
  isDepositLine,
  isDepositRefundLine,
  parseSaleTag,
  membershipUseLine,
  MEMBERSHIP_USE_PREFIX,
  parseMembershipUse,
  pickCurrentPeriod,
  saleKindOf,
  stripSaleTag,
  upcomingPeriods,
  type BarberSaleKind,
  type BarberSaleTag,
} from "@/lib/barber/memberships-core";

import { loadProductPcts, productCommissionReady, saveEntryProductPart } from "@/lib/barber/comision-productos";
import { cajaResumen, discountFromItems, esperadoEnEfectivo, type CajaResumen, type ResumenTicket } from "@/lib/barber/caja-resumen";
import { parseCashCount, type CashCount } from "@/lib/barber/caja-movimientos-core";
import {
  cancelGiftCardOfSaleTx,
  giftCardsReady,
  giftCardUsesOfSale,
  parseGiftCardUse,
  restoreGiftCardUsesOfSaleTx,
  useGiftCardTx,
} from "@/lib/barber/regalo-tx";
import { giftCardPaidCents } from "@/lib/barber/regalo-core";
import {
  couponsReady,
  parseCouponCodeInput,
  planCouponForSaleTx,
  recordCouponUseTx,
  releaseCouponOfSaleTx,
  reservedCouponsOfAppointments,
  type CouponPublicRule,
  type SaleCouponPlan,
} from "@/lib/barber/cupones-tx";
import { couponLineDescription, isCouponLine } from "@/lib/barber/cupones-core";
import { discountLineDescription, parseDiscountCommissionMode, ticketDiscountModeOf } from "@/lib/barber/descuento-comision-core";
import { cargarFotos, eliminadoDeTickets } from "@/lib/barber/barberos-eliminados";
import {
  cashMovementsReady,
  forgetIfCajaSqlGone,
  retryIfCajaSqlGone,
  lastLeftForNext,
  lockOpenSessionShared,
  lockSessionIfOpen,
  loadMovements,
  loadSessionExtras,
  type CashMovementRow,
  type SessionExtras,
} from "@/lib/barber/cash-movements";
import {
  CORRECTION_MESSAGES,
  lineaDeCorreccion,
  puedeCorregirCerrados,
  turnoCorregible,
  unaLinea,
  type Correccion,
} from "@/lib/barber/correccion-core";
import { ticketShortId } from "@/lib/barber/ficha-core";
import { candadoDeApertura, cerradoSoloSql, insertarTurnoAuto, lockAutoDeOtroDia } from "@/lib/barber/turno-auto";
import { AUTO_CLOSED_NOTE, AUTO_SESSION_PREFIX, isAutoClosedSession, isAutoSession, stripAutoNotes } from "@/lib/barber/turno-auto-core";

type Tx = Prisma.TransactionClient;

// ── Constantes del módulo ───────────────────────────────────────────────

/** Sellos por defecto para el premio. La caja ya NO usa este número fijo:
 *  lee el umbral, el premio y el encendido que configuró cada barbería
 *  (getLoyaltyRule). Se conserva por compatibilidad con quien lo importaba. */
export const BARBER_LOYALTY_STAMPS_TARGET = LOYALTY_DEFAULT_THRESHOLD;

/** Métodos que acepta el mostrador. STRIPE es del pago en línea (T5/T6). */
export const POS_PAYMENT_METHODS: BarberPaymentMethod[] = ["CASH", "CARD", "SPEI"];

/** Sufijos que marcan una línea cubierta (canje). El de lealtad vive en
 *  loyalty-core.ts (dice además cuántos sellos costó: loyaltyLineSuffix);
 *  el de membresía lo lee cancelSale para restituir el cupo. */
export { LOYALTY_SUFFIX };
export const MEMBERSHIP_SUFFIX = " · Membresía";

// La línea «Descuento» lleva en su texto a quién le pega (ws6-t5 · M1):
// «Descuento · sobre el precio final» o «Descuento · no afecta al barbero».
// Ver descuento-comision-core.ts.

/**
 * ¿El descuento de un BONO de estrellas (en pesos o en %) baja la comisión
 * del barbero? false = no: igual que el servicio gratis por bono (decisión de
 * Rafael del 14-nov-2026), el premio lo paga la barbería y el barbero
 * comisiona como si no hubiera bono. Un descuento NORMAL del ticket sí la
 * baja, como siempre. DECISIÓN PARA RAFAEL (reporte ws6-t5): una constante.
 */
export const BONUS_DISCOUNT_REDUCES_COMMISSION = false;

/** Nota visible del turno automático que alguien hizo suyo poniendo su fondo. */
const AUTO_ADOPTED_NOTE = "Se abrió solo al cobrar; después se le puso este fondo.";

// ── Plan gate (servidor) ────────────────────────────────────────────────

export type FeatureResolver = (planId: string) => Promise<Record<string, boolean>>;

// Import dinámico a propósito: plans.ts es "server-only" y este módulo lo
// importan las pruebas con tsx (Node puro), donde ese paquete truena.
async function defaultFeatureResolver(planId: string): Promise<Record<string, boolean>> {
  const { getBarberPlan } = await import("@/lib/barber/plans");
  return (await getBarberPlan(planId)).features;
}

/**
 * Gate por plan EN EL SERVIDOR: lanza 403 FEATURE_NOT_IN_PLAN si el plan de
 * la barbería no incluye la feature (cash/tips en todos; commissions y
 * products solo AVANZADO+). Devuelve el mapa de features para reusarlo.
 */
export async function assertBarberFeature(
  ctx: Pick<BarberContext, "barbershop">,
  key: string,
  resolve: FeatureResolver = defaultFeatureResolver,
): Promise<Record<string, boolean>> {
  const features = await resolve(ctx.barbershop.plan);
  if (features[key] !== true) {
    throw new BarberCajaError(
      403,
      "FEATURE_NOT_IN_PLAN",
      `Tu plan no incluye "${barberFeatureLabel(key)}". Súbelo desde Suscripción.`,
      { feature: key },
    );
  }
  return features;
}

export async function resolveBarberFeatures(
  ctx: Pick<BarberContext, "barbershop">,
  resolve: FeatureResolver = defaultFeatureResolver,
): Promise<Record<string, boolean>> {
  return resolve(ctx.barbershop.plan);
}

// ── Mapeo de errores para las APIs ──────────────────────────────────────

export function moneyErrorResponse(e: unknown): NextResponse {
  if (e instanceof BarberForbiddenError) {
    return NextResponse.json(
      { error: "Sin permiso", code: "FORBIDDEN", permission: e.permission },
      { status: 403 },
    );
  }
  if (e instanceof BarberCajaError) {
    return NextResponse.json(
      { error: e.message, code: e.code, details: e.details ?? null },
      { status: e.status },
    );
  }
  // Revisión ws6-t8 (N4): se quitó (o falta) el SQL de caja completa a media
  // marcha. La caché ya se olvidó: la siguiente petición ve la caja de antes.
  if (forgetIfCajaSqlGone(e)) {
    return NextResponse.json(
      { error: "Falta aplicar sql/barber_caja_completa.sql (o se quitó). Recarga la página.", code: "CAJA_SQL_PENDING" },
      { status: 409 },
    );
  }
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
    return NextResponse.json(
      { error: "Ya existe un registro igual (conflicto)", code: "CONFLICT" },
      { status: 409 },
    );
  }
  console.error("[barber-caja]", e);
  return NextResponse.json({ error: "Error interno", code: "INTERNAL" }, { status: 500 });
}

// ── DTOs ────────────────────────────────────────────────────────────────

export interface SaleRow {
  id: string;
  createdAt: string;
  appointmentId: string | null;
  clientId: string | null;
  clientName: string | null;
  clientPhone: string | null;
  barberId: string | null;
  barberName: string | null;
  /**
   * Ticket de un barbero ELIMINADO (ws6-t1 M1): barberId null, el id de su
   * foto y su nombre. Lo llena conEliminados(); ausente = no lo es.
   */
  deletedBarberId?: string | null;
  deletedBarberName?: string | null;
  subtotal: number;
  tip: number;
  total: number;
  paymentMethod: BarberPaymentMethod;
  cashSessionId: string | null;
  soldByUserId: string;
  soldByName: string;
  /** Nota escrita a mano. El sello interno del ticket nunca viaja aquí. */
  notes: string | null;
  cancelled: boolean;
  /** "sale" = cobro normal; "membership" / "deposit" = ticket de mostrador. */
  kind: BarberSaleKind;
  items: BarberSaleItemDTO[];
  itemsSummary: string;
  /** Bitácora de «Cambiar método» (quién, cuándo, de qué a qué), en orden. */
  methodChanges: MethodChange[];
  /**
   * Lo pagado con tarjeta de regalo (ws6-t1 regalo): subtotal + propina −
   * total de un ticket de venta. `total` es solo lo que pagó `paymentMethod`.
   */
  giftCardPaid: number;
  /**
   * Solo en la respuesta del cobro: hoy ya se había hecho un corte (a esta hora)
   * y este cobro quedó en un turno nuevo que se abrió solo.
   */
  newSessionAfterCut?: string;
}

export interface SaleDetail extends SaleRow {
  shop: {
    name: string;
    address: string | null;
    city: string | null;
    state: string | null;
    phone: string | null;
    logoUrl: string | null;
    timezone: string;
  };
  /** Σ líneas positivas (antes de descuentos), para mostrar el descuento. */
  grossItems: number;
  /** Descuentos del ticket. El anticipo aplicado NO es un descuento. */
  discount: number;
  /** Anticipo de la cita descontado en este ticket (0 si no hubo). */
  depositApplied: number;
  /** Tarjetas de regalo con que se pagó (ws6-t1 regalo); [] si ninguna. */
  giftCardsUsed?: Array<{ code: string; amount: number }>;
  /** Si el ticket VENDIÓ una tarjeta de regalo: la tarjeta (para imprimir código y QR). */
  giftCardSold?: { id: string; code: string; amount: number; expiresAt: string | null; recipientName: string | null; message: string | null } | null;
}

export interface MethodTotals {
  count: number;
  subtotal: number;
  tip: number;
  total: number;
}

export type MethodBreakdown = Record<BarberPaymentMethod, MethodTotals>;

export interface CashSessionRow {
  id: string;
  openedAt: string;
  closedAt: string | null;
  openingAmount: number;
  countedAmount: number | null;
  expectedAmount: number | null;
  /** countedAmount − expectedAmount (null mientras está abierto). */
  difference: number | null;
  notes: string | null;
  openedByUserId: string;
  openedByName: string;
  closedByUserId: string | null;
  closedByName: string | null;
  ticketCount: number;
  cancelledCount: number;
  salesTotal: number;
  tipsTotal: number;
  cashTotal: number;
  /** Conteo del corte por denominación (sql/barber_caja_completa.sql); null = total directo o sin SQL. */
  countedBreakdown?: Record<string, number> | null;
  /** Fondo que se dejó para el siguiente turno; null = no se dijo o sin SQL. */
  leftForNext?: number | null;
  /** Lo abrió el sistema al cobrar sin turno (fondo $0). */
  auto?: boolean;
  /** Lo cerró el sistema al cambiar de día: nadie contó el efectivo. */
  autoClosed?: boolean;
}

export interface CashSessionSummary {
  session: CashSessionRow;
  byMethod: MethodBreakdown;
  /** Propinas cobradas en efectivo (están en el cajón; son del barbero). */
  cashTips: number;
  /**
   * Efectivo esperado en el cajón = resumen.esperado.expected (la fórmula
   * única de caja-resumen.ts). Sin movimientos: fondo + Σ tickets en efectivo.
   */
  expectedCash: number;
  sales: SaleRow[];
  /** Gastos, retiros, entradas y pagos del turno (vacío sin el SQL). Anulados incluidos, marcados. */
  movements: CashMovementRow[];
  /** sql/barber_caja_completa.sql ya está pegado. */
  movementsReady: boolean;
  /** El resumen completo del turno (ingresos, gastos, esperado desglosado…). */
  resumen: CajaResumen;
  /** Se cerró solo, está en sus 7 días y quien mira es el dueño: puede corregir sus tickets. */
  canCorrect?: boolean;
}

export interface ClientLookup {
  id: string;
  name: string;
  phone: string;
  /** Estrellas vivas, recontadas al leer (no la caché de la columna). */
  loyaltyCount: number;
  /** Tarjeta encendida en la barbería Y alcanza al menos un bono. */
  loyaltyEligible: boolean;
  /** Ids de los bonos que ya puede canjear (catálogo en CheckoutContext.bonuses). */
  availableBonusIds: string[];
  activeMembership: {
    id: string;
    name: string;
    includedCuts: number | null;
    cutsUsed: number;
    cutsLeft: number | null;
    endAt: string;
  } | null;
  /**
   * Próximo periodo YA PAGADO (renovación anticipada, D1): empieza cuando
   * termina el vigente y trae su propio cupo. No se gasta antes de tiempo.
   */
  nextMembershipPeriod?: { startAt: string; includedCuts: number | null; periods: number } | null;
}

export interface PendingAppointment {
  id: string;
  startAt: string;
  endAt: string;
  status: BarberAppointmentStatus;
  barberId: string | null;
  barberName: string | null;
  clientId: string | null;
  clientName: string | null;
  clientPhone: string | null;
  client: ClientLookup | null;
  services: Array<{ serviceId: string; name: string; priceAtBooking: number }>;
  /** Anticipo PAGADO y todavía sin aplicar: se descuenta solo al cobrar. */
  deposit: { amount: number } | null;
  /**
   * Nota «Por cobrar» de la cita (cita «B»): los productos que se agregaron
   * desde la cita. El ticket los trae y, al cobrar, la nota queda saldada.
   * Solo productos activos del catálogo de hoy (con su precio de hoy).
   */
  draft?: {
    id: string;
    /** md5 del payload de la nota: el cobro la compara (r1, m4). */
    version?: string;
    items: Array<{ productId: string; name: string; qty: number; unitPrice: number }>;
  } | null;
  /** Cupón que el cliente apartó al reservar (ws6-t1 regalo): se aplica solo al cobrar. */
  coupon?: CouponPublicRule | null;
}

export interface CheckoutContext {
  services: Array<{ id: string; name: string; price: number; durationMin: number; category: string }>;
  products: ProductRow[];
  barbers: Array<{ id: string; name: string; nickname: string | null; commissionType: BarberCommissionType }>;
  pendingAppointments: PendingAppointment[];
  /** Umbral de sellos que configuró la barbería (antes: 10 fijo). */
  loyaltyTarget: number;
  /** La barbería tiene encendida la tarjeta de lealtad. */
  loyaltyEnabled: boolean;
  /** Etiqueta del premio que configuró la barbería. */
  loyaltyReward: string;
  /** Bonos ACTIVOS de la barbería (el premio de siempre si no ha creado otros). */
  bonuses: StarBonus[];
  /** Existe la tabla de notas «Por cobrar» (sql/barber_por_cobrar.sql). */
  draftsReady: boolean;
  /** Existen las tablas de tarjetas de regalo (sql/barber_tarjetas_regalo.sql): se puede cobrar con una. */
  giftCardsReady?: boolean;
  /** Existen las tablas de cupones (sql/barber_cupones.sql): Caja pide el código. */
  couponsReady?: boolean;
  features: { products: boolean; tips: boolean; commissions: boolean };
  /**
   * Precio por barbero (idea 9): el ticket enseña lo que cobra el barbero
   * elegido, que es lo mismo que cobra createSale(). Vacío = el del catálogo.
   */
  barberPrices?: AjusteBarbero[];
}

export interface CashState {
  open: CashSessionSummary | null;
  history: CashSessionRow[];
  timezone: string;
  /** sql/barber_caja_completa.sql ya está pegado (sin él, la caja se ve como antes). */
  movementsReady?: boolean;
  /** Fondo que se dejó en el último corte: se sugiere al abrir. null = no hay. */
  suggestedOpening?: number | null;
  /** El fondo del último corte SOLO, sin lo que quedó sin contar. */
  lastLeft?: number | null;
  /** Efectivo de turnos que se cerraron solos desde el último corte: nadie lo contó. null = nada. */
  uncounted?: SinContar | null;
  /** Lo abierto es un automático posterior a un corte de HOY (cobro tardío o en vuelo): hora de ese corte. */
  afterCutAt?: string | null;
  /** Cobrar sin turno lo abre solo. false en «Ver como barbería». */
  chargeOpens?: boolean;
}

// ── Helpers de lectura ──────────────────────────────────────────────────

const saleInclude = {
  items: { orderBy: { id: "asc" as const } },
  client: { select: { name: true, phone: true } },
  barber: { select: { name: true, nickname: true } },
  soldBy: { select: { firstName: true, lastName: true } },
  appointment: { select: { clientName: true, clientPhone: true } },
} satisfies Prisma.BarberSaleInclude;

type SaleWithRelations = Prisma.BarberSaleGetPayload<{ include: typeof saleInclude }>;

function fullName(u: { firstName: string; lastName: string } | null | undefined): string {
  if (!u) return "—";
  return `${u.firstName} ${u.lastName}`.trim() || "—";
}

function itemsSummaryOf(items: Array<{ description: string; qty: number }>): string {
  return items.map((it) => (it.qty > 1 ? `${it.qty}× ${it.description}` : it.description)).join(", ");
}

export function toSaleRow(s: SaleWithRelations): SaleRow {
  return {
    id: s.id,
    createdAt: s.createdAt.toISOString(),
    appointmentId: s.appointmentId,
    clientId: s.clientId,
    clientName: s.client?.name ?? s.appointment?.clientName ?? null,
    clientPhone: s.client?.phone ?? s.appointment?.clientPhone ?? null,
    barberId: s.barberId,
    barberName: s.barber ? s.barber.nickname || s.barber.name : null,
    subtotal: toNum(s.subtotal),
    tip: toNum(s.tip),
    total: toNum(s.total),
    paymentMethod: s.paymentMethod,
    cashSessionId: s.cashSessionId,
    soldByUserId: s.soldByUserId,
    soldByName: fullName(s.soldBy),
    notes: stripSaleTag(s.notes),
    cancelled: isSaleCancelled(s),
    kind: saleKindOf(s.notes),
    methodChanges: parseMethodChanges(s.notes),
    items: s.items.map((it) => ({
      id: it.id,
      serviceId: it.serviceId,
      productId: it.productId,
      description: it.description,
      qty: it.qty,
      unitPrice: toNum(it.unitPrice),
    })),
    itemsSummary: itemsSummaryOf(s.items),
    giftCardPaid:
      giftCardPaidCents({
        kind: saleKindOf(s.notes),
        cancelled: isSaleCancelled(s),
        subtotal: toNum(s.subtotal),
        tip: toNum(s.tip),
        total: toNum(s.total),
      }) / 100,
  };
}

function emptyBreakdown(): MethodBreakdown {
  const z = (): MethodTotals => ({ count: 0, subtotal: 0, tip: 0, total: 0 });
  return { CASH: z(), CARD: z(), SPEI: z(), STRIPE: z() };
}

export function breakdownOf(sales: Pick<SaleRow, "cancelled" | "paymentMethod" | "subtotal" | "tip" | "total">[]): { byMethod: MethodBreakdown; cashTips: Money; cashTotal: Money } {
  const acc: Record<BarberPaymentMethod, { count: number; subtotal: Money; tip: Money; total: Money }> = {
    CASH: { count: 0, subtotal: ZERO, tip: ZERO, total: ZERO },
    CARD: { count: 0, subtotal: ZERO, tip: ZERO, total: ZERO },
    SPEI: { count: 0, subtotal: ZERO, tip: ZERO, total: ZERO },
    STRIPE: { count: 0, subtotal: ZERO, tip: ZERO, total: ZERO },
  };
  for (const s of sales) {
    if (s.cancelled) continue; // ya vale 0, pero tampoco cuenta como ticket
    const a = acc[s.paymentMethod];
    a.count += 1;
    a.subtotal = a.subtotal.plus(s.subtotal);
    a.tip = a.tip.plus(s.tip);
    a.total = a.total.plus(s.total);
  }
  const byMethod = emptyBreakdown();
  for (const m of Object.keys(acc) as BarberPaymentMethod[]) {
    byMethod[m] = {
      count: acc[m].count,
      subtotal: toNum(acc[m].subtotal),
      tip: toNum(acc[m].tip),
      total: toNum(acc[m].total),
    };
  }
  return { byMethod, cashTips: acc.CASH.tip, cashTotal: acc.CASH.total };
}

/**
 * Esperado en efectivo SOLO con tickets = fondo + Σ total de tickets en
 * efectivo (sin cancelados). Es la fórmula única de caja-resumen.ts
 * (esperadoEnEfectivo) sin movimientos: el resumen de un turno con gastos,
 * retiros, entradas y pagos sale de cajaResumen().
 */
export function expectedCashFor(openingAmount: Money, cashSalesTotal: Money): Money {
  return money(esperadoEnEfectivo({ opening: openingAmount, cashCharged: cashSalesTotal }));
}

type SessionWithUsers = Prisma.BarberCashSessionGetPayload<{
  include: {
    openedBy: { select: { firstName: true; lastName: true } };
    closedBy: { select: { firstName: true; lastName: true } };
  };
}>;

const sessionInclude = {
  openedBy: { select: { firstName: true, lastName: true } },
  closedBy: { select: { firstName: true, lastName: true } },
} satisfies Prisma.BarberCashSessionInclude;

function toSessionRow(s: SessionWithUsers, sales: SaleRow[]): CashSessionRow {
  const live = sales.filter((x) => !x.cancelled);
  const { cashTotal } = breakdownOf(sales);
  const counted = s.countedAmount === null ? null : money(s.countedAmount);
  const expected = s.expectedAmount === null ? null : money(s.expectedAmount);
  return {
    id: s.id,
    openedAt: s.openedAt.toISOString(),
    closedAt: s.closedAt ? s.closedAt.toISOString() : null,
    openingAmount: toNum(s.openingAmount),
    countedAmount: counted === null ? null : counted.toNumber(),
    expectedAmount: expected === null ? null : expected.toNumber(),
    difference: counted !== null && expected !== null ? toNum(counted.minus(expected)) : null,
    notes: stripAutoNotes(s.notes),
    openedByUserId: s.openedByUserId,
    openedByName: fullName(s.openedBy),
    closedByUserId: s.closedByUserId,
    closedByName: s.closedBy ? fullName(s.closedBy) : null,
    ticketCount: live.length,
    cancelledCount: sales.length - live.length,
    salesTotal: toNum(sumMoney(live.map((x) => x.subtotal))),
    tipsTotal: toNum(sumMoney(live.map((x) => x.tip))),
    cashTotal: toNum(cashTotal),
    auto: isAutoSession(s.notes),
    autoClosed: isAutoClosedSession(s),
  };
}

async function salesOfSession(barbershopId: string, sessionId: string, db: Tx | typeof prisma = prisma): Promise<SaleRow[]> {
  const rows = await db.barberSale.findMany({
    where: { barbershopId, cashSessionId: sessionId },
    orderBy: { createdAt: "desc" },
    include: saleInclude,
  });
  return conEliminados(db, barbershopId, rows.map(toSaleRow));
}

/** Un ticket del turno → lo que pide cajaResumen (el descuento sale de sus líneas). */
export function resumenTicketOf(s: SaleRow): ResumenTicket {
  return {
    paymentMethod: s.paymentMethod,
    subtotal: s.subtotal,
    tip: s.tip,
    total: s.total,
    cancelled: s.cancelled,
    kind: s.kind,
    barberId: s.barberId,
    barberName: s.barberName,
    deletedBarberId: s.deletedBarberId ?? null,
    deletedBarberName: s.deletedBarberName ?? null,
    items: s.items,
  };
}

/**
 * ws6-t1 M1: a los tickets SIN barbero que eran de un barbero eliminado les
 * pone su foto (id y nombre), para que el corte y Caja los cuenten en SU
 * renglón. Sin el SQL de M1 o sin tickets así, no consulta nada.
 */
async function conEliminados(db: Tx | typeof prisma, barbershopId: string, rows: SaleRow[]): Promise<SaleRow[]> {
  const sin = rows.filter((r) => !r.barberId && r.kind === "sale").map((r) => r.id);
  if (sin.length === 0) return rows;
  const dueno = await eliminadoDeTickets(db, [barbershopId], sin);
  if (dueno.size === 0) return rows;
  const nombres = new Map((await cargarFotos(db, [barbershopId], Array.from(new Set(dueno.values())))).map((f) => [f.id, f.nickname || f.name]));
  for (const r of rows) {
    const id = dueno.get(r.id);
    if (!id) continue;
    r.deletedBarberId = id;
    r.deletedBarberName = nombres.get(id) ?? null;
  }
  return rows;
}

/**
 * Resumen de un turno: tickets + movimientos (si el SQL ya está pegado) por
 * la función única cajaResumen. Sin el SQL, movimientos vacíos = la cuenta de
 * antes, número por número.
 */
async function resumenOfSession(
  db: Tx | typeof prisma,
  barbershopId: string,
  session: { id: string; openingAmount: Prisma.Decimal },
  sales: SaleRow[],
): Promise<{ resumen: CajaResumen; movements: CashMovementRow[]; ready: boolean; extras: SessionExtras | null }> {
  const ready = await cashMovementsReady(db);
  const movements = ready ? await loadMovements(db, { barbershopId, sessionIds: [session.id] }) : [];
  const extras = ready ? (await loadSessionExtras(db, barbershopId, [session.id])).get(session.id) ?? null : null;
  const resumen = cajaResumen({
    openingAmount: session.openingAmount,
    tickets: sales.map(resumenTicketOf),
    movements,
  });
  return { resumen, movements, ready, extras };
}

// ── Turnos ──────────────────────────────────────────────────────────────

/** El turno abierto VIGENTE (el automático de otro día no lo es, ver turno-auto.ts). */
export async function getOpenCashSession(barbershopId: string, tz: string, now: Date = new Date()) {
  const open = await prisma.barberCashSession.findFirst({
    where: { barbershopId, closedAt: null },
    orderBy: { openedAt: "desc" },
    include: sessionInclude,
  });
  return open && isAutoOfAnotherDay(open, tz, now) ? null : open;
}

function isAutoOfAnotherDay(s: { notes: string | null; openedAt: Date }, tz: string, now: Date): boolean {
  return isAutoSession(s.notes) && s.openedAt.getTime() < startOfDayInTz(now, tz || DEFAULT_BARBER_TZ).getTime();
}

/**
 * Cierra, dentro de la transacción de quien llama, el turno AUTOMÁTICO de otro
 * día que se quedó abierto. Congela el esperado con la misma cuenta del corte
 * y NO inventa un conteo (countedAmount null): nadie contó el cajón. Queda
 * cerrado al final de SU día, sin persona. Un turno abierto a mano no se toca.
 */
async function closeStaleAutoSessionTx(tx: Tx, barbershopId: string, tz: string, now: Date): Promise<boolean> {
  const id = await lockAutoDeOtroDia(tx, barbershopId, startOfDayInTz(now, tz || DEFAULT_BARBER_TZ));
  if (!id) return false;
  const session = await tx.barberCashSession.findFirstOrThrow({ where: { id, barbershopId }, include: sessionInclude });
  const summary = await summarizeSession(barbershopId, session, tx);
  // Fin del día natural en que se abrió: 00:00 del día siguiente menos 1 ms
  // (36 h después de su medianoche siempre cae en el día siguiente, con o sin cambio de hora).
  const dayStart = startOfDayInTz(session.openedAt, tz);
  const nextDay = startOfDayInTz(new Date(dayStart.getTime() + 36 * 3_600_000), tz);
  const r = await tx.barberCashSession.updateMany({
    where: { id, barbershopId, closedAt: null },
    data: {
      closedAt: new Date(nextDay.getTime() - 1),
      closedByUserId: null,
      countedAmount: null,
      expectedAmount: money(summary.expectedCash),
      notes: [session.notes, AUTO_CLOSED_NOTE].filter(Boolean).join("\n"),
    },
  });
  return r.count > 0;
}

/**
 * Cierra, en su propia transacción, el automático de otro día que siga
 * abierto: al entrar a Caja y antes de corregir un ticket. Si fallara, todo lo
 * demás lo trata como cerrado igual. «Ver como» y quien no cobra no escriben.
 */
async function cerrarAutomaticoViejo(ctx: BarberContext, now: Date): Promise<void> {
  if (!puedeAbrirTurnoAlCobrar(ctx)) return;
  const tz = ctx.barbershop.timezone || DEFAULT_BARBER_TZ;
  const abierto = await prisma.barberCashSession.findFirst({
    where: { barbershopId: ctx.barbershopId, closedAt: null },
    orderBy: { openedAt: "desc" },
    select: { notes: true, openedAt: true },
  });
  if (!abierto || !isAutoOfAnotherDay(abierto, tz, now)) return;
  await prisma
    .$transaction(
      async (tx) => {
        await candadoDeApertura(tx, ctx.barbershopId);
        await closeStaleAutoSessionTx(tx, ctx.barbershopId, tz, now);
      },
      { maxWait: 5000, timeout: 20000 },
    )
    .catch((e: unknown) => console.error("[barber-caja] cerrar el turno automático de otro día:", e));
}

// ── El fondo del último corte y lo que quedó sin contar ─────────────────

/** Con el último corte más viejo que esto, la barbería no está llevando caja: no se le avisa de lo no contado. */
const DIAS_CORTE_VIGENTE = 31;

/** Efectivo de turnos que se cerraron solos DESPUÉS del último corte: nadie lo contó. */
export interface SinContar {
  amount: number;
  sessions: number;
}

export interface FondoPendiente {
  /** Fondo que se dejó en el último corte. null = no se anotó (o no hay corte). */
  left: number | null;
  /** null = nada sin contar. */
  uncounted: SinContar | null;
  /** Con cuánto debería empezar el cajón: left + lo no contado. null = no se sabe. */
  suggested: number | null;
  /** Salió más efectivo del que había: `suggested` se recortó a 0. */
  recortado: boolean;
  lastCutAt: Date | null;
  /** Su último corte es reciente: la barbería lleva caja. */
  vigente: boolean;
}

async function fondoPendiente(db: Tx | typeof prisma, barbershopId: string, now: Date): Promise<FondoPendiente> {
  const left = (await cashMovementsReady(db)) ? await lastLeftForNext(db, barbershopId) : null;
  // expectedAmount quedó congelado al cerrarse solo (fondo $0 + efectivo − salidas).
  const [r] = await db.$queryRaw<Array<{ at: Date | null; n: number; neto: Prisma.Decimal | null }>>`
    SELECT u."at", COUNT(s."id")::int AS "n", SUM(s."expectedAmount") AS "neto"
    FROM (
      SELECT MAX("closedAt") AS "at" FROM "barber_cash_sessions"
      WHERE "barbershopId" = ${barbershopId} AND "closedAt" IS NOT NULL AND NOT ${cerradoSoloSql()}
    ) u
    LEFT JOIN "barber_cash_sessions" s
      ON s."barbershopId" = ${barbershopId} AND s."closedAt" > u."at" AND ${cerradoSoloSql("s")}
    GROUP BY u."at"`;
  const lastCutAt = r?.at ?? null;
  const vigente = lastCutAt !== null && now.getTime() - lastCutAt.getTime() <= DIAS_CORTE_VIGENTE * 86_400_000;
  const neto = vigente && r.neto !== null ? money(r.neto) : ZERO;
  const fondo = { left, uncounted: neto.isZero() ? null : { amount: neto.toNumber(), sessions: Number(r.n) }, lastCutAt, vigente };
  return { ...fondo, ...conLoNoContado(left, neto) };
}

/** Con cuánto debería empezar el cajón. Nunca menos de $0 (y entonces se dice). */
function conLoNoContado(left: number | null, neto: Money): Pick<FondoPendiente, "suggested" | "recortado"> {
  if (left === null) return { suggested: null, recortado: false };
  const suma = money(D(left).plus(neto));
  return { suggested: suma.isNegative() ? 0 : suma.toNumber(), recortado: suma.isNegative() };
}

const turnosSolos = (n: number) => (n === 1 ? "1 turno que se cerró solo" : `${n} turnos que se cerraron solos`);

/** «$300.00 en efectivo sin contar de 1 turno…», o «$350.00 que salieron de 1 turno…» si salió más de lo que entró. */
function fraseSinContar(u: SinContar): string {
  const monto = `$${D(u.amount).abs().toFixed(2)}`;
  return u.amount < 0 ? `${monto} que salieron de ${turnosSolos(u.sessions)}` : `${monto} en efectivo sin contar de ${turnosSolos(u.sessions)}`;
}

/** «$1000.00», «$1000.00, más $300.00 en efectivo sin contar de 1 turno…» o «$1000.00, menos $350.00 que salieron de 1 turno…». */
function fraseDelFondo(p: FondoPendiente, deFondo = ""): string {
  const base = `$${D(p.left ?? 0).toFixed(2)}${deFondo}`;
  return p.uncounted ? `${base}, ${p.uncounted.amount < 0 ? "menos" : "más"} ${fraseSinContar(p.uncounted)}` : base;
}

/** «(suman $1300.00)», «(quedan $650.00)» o «(quedan $0.00: salió más efectivo del que había)». */
function cuentaDelFondo(p: FondoPendiente): string {
  if (!p.uncounted) return "";
  const monto = `$${D(p.suggested ?? 0).toFixed(2)}`;
  if (p.recortado) return ` (quedan ${monto}: salió más efectivo del que había)`;
  return ` (${p.uncounted.amount < 0 ? "quedan" : "suman"} ${monto})`;
}

/**
 * Revisión ws6-t8 (M3) y ws6-t3 (vuelta 2 del cobro sin turno): el fondo que se
 * dejó en el último corte tiene que ser el del turno. Si no lo es, se pide
 * confirmar (409 OPENING_DIFFERS) y la diferencia queda anotada en el turno (se
 * ve en su corte, impreso y en el CSV). Vale igual al ABRIR, al PONER FONDO y al
 * CORTAR un turno automático (nació en $0 sin pasar por aquí).
 * Devuelve la línea que hay que anotar, o null.
 */
function controlDelFondo(p: FondoPendiente, opening: Money, o: { confirmed: boolean; momento: "abrir" | "cortar" }): string | null {
  if (p.suggested === null) {
    if (!p.uncounted) return null;
    return p.uncounted.amount < 0
      ? `Desde el último corte, sin contar: ${fraseSinContar(p.uncounted)} (más de lo que entró en efectivo).`
      : `Desde el último corte quedaron ${fraseSinContar(p.uncounted)}.`;
  }
  const diff = money(opening.minus(p.suggested));
  if (diff.isZero()) {
    if (!p.uncounted) return null;
    return p.uncounted.amount < 0
      ? `El fondo ya descuenta ${fraseSinContar(p.uncounted)}: el último corte dejó $${D(p.left ?? 0).toFixed(2)}${cuentaDelFondo(p)}.`
      : `El fondo incluye ${fraseSinContar(p.uncounted)}.`;
  }
  if (!o.confirmed) {
    const suma = cuentaDelFondo(p);
    throw new BarberCajaError(
      409,
      "OPENING_DIFFERS",
      o.momento === "abrir"
        ? `En el último corte se dejaron ${fraseDelFondo(p, " de fondo")}${suma} y vas a abrir con $${opening.toFixed(2)}. Confirma para abrir así (queda anotado en el corte).`
        : `El último corte dejó ${fraseDelFondo(p, " de fondo")}${suma} en el cajón y este turno empezó en $${opening.toFixed(2)}. ¿Pones ese fondo antes de cortar?`,
      { suggested: p.suggested, difference: diff.toNumber(), ...(p.uncounted ? { uncounted: p.uncounted, left: p.left } : {}) },
    );
  }
  const como = o.momento === "abrir" ? "se abrió con" : "este turno se abrió solo con";
  return `Fondo distinto al del último corte: se dejaron ${fraseDelFondo(p)}${cuentaDelFondo(p)} y ${como} $${opening.toFixed(2)} (${diff.isNegative() ? "faltan" : "sobran"} $${diff.abs().toFixed(2)}).`;
}

/**
 * El turno donde entra un cobro, bloqueado FOR SHARE. Si no hay ninguno
 * vigente, abre uno automático en la MISMA transacción: si el cobro se deshace,
 * el turno también. Dos cobros a la vez → un solo turno (candado + índice).
 *
 * trasCorte: hoy ya se hizo un corte y este cobro —porque llegó después, o
 * porque estaba en vuelo mientras cortaban— cayó en un turno nuevo. Se le dice
 * a quien cobra: ese dinero no está en el corte que acaban de hacer.
 * «Ver como barbería» no abre turnos (a nombre del dueño): 409.
 */
async function ensureOpenSessionTx(
  tx: Tx,
  p: { barbershopId: string; userId: string; tz: string; now: Date; puedeAbrir: boolean },
): Promise<{ id: string; trasCorte: Date | null }> {
  const vigente = await lockOpenSessionShared(tx, p.barbershopId, p.now, p.tz);
  if (vigente) return { id: vigente.id, trasCorte: null };
  if (!p.puedeAbrir) {
    throw new BarberCajaError(409, "NO_OPEN_SESSION", "Estás en «Ver como barbería»: cobrar desde aquí no abre la caja. Tiene que abrirla la barbería.");
  }
  await candadoDeApertura(tx, p.barbershopId);
  let nuevo = await lockOpenSessionShared(tx, p.barbershopId, p.now, p.tz);
  if (!nuevo) {
    await closeStaleAutoSessionTx(tx, p.barbershopId, p.tz, p.now);
    await insertarTurnoAuto(tx, { barbershopId: p.barbershopId, userId: p.userId, now: p.now });
    nuevo = await lockOpenSessionShared(tx, p.barbershopId, p.now, p.tz);
  }
  if (!nuevo) throw new BarberCajaError(409, "SESSION_BUSY", "No se pudo registrar el cobro. Intenta de nuevo.");
  const [corte] = await tx.$queryRaw<Array<{ at: Date | null }>>`
    SELECT MAX("closedAt") AS "at" FROM "barber_cash_sessions"
    WHERE "barbershopId" = ${p.barbershopId} AND "closedAt" IS NOT NULL AND NOT ${cerradoSoloSql()}`;
  const trasCorte = corte?.at && corte.at.getTime() >= startOfDayInTz(p.now, p.tz).getTime() ? corte.at : null;
  return { id: nuevo.id, trasCorte };
}

export async function summarizeSession(
  barbershopId: string,
  session: SessionWithUsers,
  db: Tx | typeof prisma = prisma,
): Promise<CashSessionSummary> {
  const sales = await salesOfSession(barbershopId, session.id, db);
  const { byMethod, cashTips } = breakdownOf(sales);
  const { resumen, movements, ready, extras } = await resumenOfSession(db, barbershopId, session, sales);
  return {
    session: { ...toSessionRow(session, sales), countedBreakdown: extras?.countedBreakdown ?? null, leftForNext: extras?.leftForNext ?? null },
    byMethod,
    cashTips: toNum(cashTips),
    expectedCash: resumen.expectedCash,
    sales,
    movements,
    movementsReady: ready,
    resumen,
  };
}

export async function getCashSessionSummary(
  ctx: BarberContext,
  sessionId: string,
  now: Date = new Date(),
): Promise<CashSessionSummary> {
  return retryIfCajaSqlGone(() => getCashSessionSummaryOnce(ctx, sessionId, now));
}

async function getCashSessionSummaryOnce(
  ctx: BarberContext,
  sessionId: string,
  now: Date,
): Promise<CashSessionSummary> {
  assertBarberPermission(ctx, "cash.view");
  const session = await prisma.barberCashSession.findFirst({
    where: { id: sessionId, barbershopId: ctx.barbershopId },
    include: sessionInclude,
  });
  if (!session) throw new BarberCajaError(404, "SESSION_NOT_FOUND", "Turno no encontrado");
  const correccion = turnoCorregible(session, now);
  return {
    ...(await summarizeSession(ctx.barbershopId, session)),
    canCorrect: correccion === "si" && puedeCorregirCerrados({ role: ctx.role, verComo: ctx.verComo }),
  };
}

/**
 * Abre turno con fondo inicial. Solo puede haber UN turno abierto por
 * barbería (chequeo + índice único parcial en sql/barber_caja.sql).
 *
 * Si lo que está abierto es un turno AUTOMÁTICO de hoy (alguien cobró antes de
 * que se abriera la caja), no estorba: esa persona lo hace SUYO —le pone su
 * fondo y deja de ser automático— y los tickets ya cobrados quedan en su corte.
 * El automático de otro día se cierra solo y se abre uno nuevo.
 */
export async function openCashSession(
  ctx: BarberContext,
  input: { openingAmount?: unknown; notes?: unknown; confirmDifference?: unknown },
  now: Date = new Date(),
): Promise<CashSessionSummary> {
  assertBarberPermission(ctx, "cash.manage");
  const openingAmount = parseMoneyInput(input.openingAmount, { field: "openingAmount" });
  const notes = cleanNotes(input.notes);

  const tz = ctx.barbershop.timezone || DEFAULT_BARBER_TZ;
  const created = await prisma.$transaction(async (tx) => {
    await candadoDeApertura(tx, ctx.barbershopId);
    await closeStaleAutoSessionTx(tx, ctx.barbershopId, tz, now);
    // FOR UPDATE: un cobro o un cierre en curso sobre ese turno termina primero.
    const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "barber_cash_sessions"
      WHERE "barbershopId" = ${ctx.barbershopId} AND "closedAt" IS NULL
      ORDER BY "openedAt" DESC LIMIT 1 FOR UPDATE`;
    const existing = locked
      ? await tx.barberCashSession.findFirst({ where: { id: locked.id, barbershopId: ctx.barbershopId }, select: { id: true, notes: true } })
      : null;
    if (existing && !isAutoSession(existing.notes)) {
      throw new BarberCajaError(409, "SESSION_ALREADY_OPEN", "Ya hay un turno abierto. Ciérralo antes de abrir otro.");
    }
    // Dentro de la transacción: ya se cerró el automático viejo (su efectivo
    // cuenta como no contado) y nadie más puede abrir ni cortar mientras tanto.
    const notaFondo = controlDelFondo(await fondoPendiente(tx, ctx.barbershopId, now), openingAmount, {
      confirmed: input.confirmDifference === true,
      momento: "abrir",
    });
    if (existing) {
      return tx.barberCashSession.update({
        where: { id: existing.id },
        data: {
          openingAmount,
          openedByUserId: ctx.barberUserId,
          notes: [AUTO_ADOPTED_NOTE, stripAutoNotes(existing.notes), notaFondo, notes].filter(Boolean).join("\n"),
        },
        include: sessionInclude,
      });
    }
    try {
      return await tx.barberCashSession.create({
        data: {
          barbershopId: ctx.barbershopId,
          openingAmount,
          notes: [notaFondo, notes].filter(Boolean).join("\n") || null,
          openedByUserId: ctx.barberUserId,
          openedAt: now,
        },
        include: sessionInclude,
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        throw new BarberCajaError(409, "SESSION_ALREADY_OPEN", "Ya hay un turno abierto. Ciérralo antes de abrir otro.");
      }
      throw e;
    }
  }, { maxWait: 5000, timeout: 20000 });
  return summarizeSession(ctx.barbershopId, created);
}

/**
 * Cierra el turno abierto (el corte). Contado = el total escrito o, si llega
 * `countedBreakdown` (piezas por billete/moneda), la suma del conteo en
 * Decimal (un total escrito distinto → 400). Congela expectedAmount con la
 * fórmula única de caja-resumen.ts (fondo + efectivo + entradas − gastos −
 * retiros − pagos − devoluciones en efectivo) y registra quién cerró; con
 * el SQL de caja completa guarda también el conteo y el fondo para mañana
 * (≤ contado). La diferencia se deriva (contado − esperado). No se cierra
 * dos veces: el turno se bloquea FOR UPDATE; la segunda pestaña recibe 409
 * SESSION_CLOSED con { sessionId } para enseñar el corte ya hecho.
 *
 * Cortar un turno AUTOMÁTICO sin ponerle fondo pasa por el mismo control que
 * abrir (controlDelFondo): el fondo del último corte no se borra en silencio.
 */
export async function closeCashSession(
  ctx: BarberContext,
  input: { countedAmount?: unknown; countedBreakdown?: unknown; leftForNext?: unknown; notes?: unknown; sessionId?: unknown; confirmDifference?: unknown },
  now: Date = new Date(),
): Promise<CashSessionSummary> {
  assertBarberPermission(ctx, "cash.manage");
  const barbershopId = ctx.barbershopId;
  if (!barbershopId) throw new BarberCajaError(401, "NO_SHOP", "Sin barbería");

  // Conteo por billete/moneda (opcional): el total sale del conteo, en Decimal.
  const hasBreakdown =
    input.countedBreakdown !== undefined &&
    input.countedBreakdown !== null &&
    !(typeof input.countedBreakdown === "object" && Object.keys(input.countedBreakdown as object).length === 0);
  let breakdown: CashCount | null = null;
  let countedAmount: Money;
  if (hasBreakdown) {
    const parsed = parseCashCount(input.countedBreakdown);
    if (!parsed) throw new BarberCajaError(400, "INVALID_COUNT", "El conteo por billete y moneda no es válido (solo números enteros).");
    breakdown = parsed.count;
    countedAmount = money(new Prisma.Decimal(parsed.cents).dividedBy(100));
    if (input.countedAmount !== undefined && input.countedAmount !== null && input.countedAmount !== "") {
      const typed = parseMoneyInput(input.countedAmount, { field: "countedAmount" });
      if (!typed.equals(countedAmount)) {
        throw new BarberCajaError(400, "COUNT_MISMATCH", `El total escrito no coincide con el conteo (${countedAmount.toFixed(2)}).`);
      }
    }
  } else {
    countedAmount = parseMoneyInput(input.countedAmount, { field: "countedAmount", required: true });
  }
  let leftForNext: Money | null = null;
  if (input.leftForNext !== undefined && input.leftForNext !== null && input.leftForNext !== "") {
    leftForNext = parseMoneyInput(input.leftForNext, { field: "leftForNext" });
    if (leftForNext.gt(countedAmount)) {
      throw new BarberCajaError(400, "LEFT_TOO_BIG", "No puedes dejar de fondo más de lo que contaste.");
    }
  }
  // Revisión ws6-t8 (M3): llevarse efectivo al cerrar (fondo < contado) es
  // sacar efectivo: solo con cash.withdraw. Sin ella, todo lo contado se
  // queda de fondo para el siguiente turno.
  if (!hasBarberPermission({ role: ctx.role, permissionsOverride: ctx.user.permissionsOverride }, "cash.withdraw")) {
    // QA de cierre D (16-nov): si la llamada PIDE llevarse efectivo (fondo <
    // contado) sin la llave, es un 403 como «Sacar efectivo», y el turno NO
    // se cierra. Antes cerraba y descartaba el retiro en silencio: quien
    // tenía el diálogo abierto cuando le quitaron la llave leía «Te llevas
    // $X» y el corte guardaba otra cosa. La pantalla de quien no tiene la
    // llave no manda fondo (null): ese cierre sigue igual.
    if (leftForNext !== null && leftForNext.lt(countedAmount)) {
      throw new BarberForbiddenError("cash.withdraw");
    }
    leftForNext = countedAmount;
  }
  const notes = cleanNotes(input.notes);
  const wantedId = typeof input.sessionId === "string" && input.sessionId ? input.sessionId : null;

  // Una transacción con el turno bloqueado FOR UPDATE: dos pestañas que
  // cierran a la vez se forman; la segunda ya lo encuentra cerrado (409 con
  // el id para enseñar el corte hecho). Los gastos/retiros toman FOR SHARE,
  // así que uno que llega mientras se cierra espera y luego ya no entra.
  //
  // El candado de apertura va ANTES que la fila, como en quien abre: con el
  // orden al revés, un cobro en vuelo (que se queda con la fila ya cerrada y
  // pide el candado) y quien abre (con el candado, esperando la fila) se
  // trababan entre sí (revisión 2 de ws6-t3, R2-1).
  const closedId = await prisma.$transaction(
    async (tx) => {
      await candadoDeApertura(tx, barbershopId);
      const locked = wantedId
        ? await tx.$queryRaw<Array<{ id: string; closedAt: Date | null }>>`
            SELECT "id", "closedAt" FROM "barber_cash_sessions"
            WHERE "id" = ${wantedId} AND "barbershopId" = ${barbershopId} AND "closedAt" IS NULL FOR UPDATE`
        : await tx.$queryRaw<Array<{ id: string; closedAt: Date | null }>>`
            SELECT "id", "closedAt" FROM "barber_cash_sessions"
            WHERE "barbershopId" = ${barbershopId} AND "closedAt" IS NULL
            ORDER BY "openedAt" DESC LIMIT 1 FOR UPDATE`;
      // Uno ya cerrado NO se bloquea (un cobro en vuelo puede tener esa fila y
      // estar esperando este candado): solo se lee, para decir que ya se cerró.
      const row =
        locked[0] ??
        (wantedId ? await tx.barberCashSession.findFirst({ where: { id: wantedId, barbershopId }, select: { id: true, closedAt: true } }) : null);
      if (!row) {
        throw new BarberCajaError(wantedId ? 404 : 409, wantedId ? "SESSION_NOT_FOUND" : "NO_OPEN_SESSION", wantedId ? "Turno no encontrado" : "No hay un turno abierto");
      }
      if (row.closedAt) {
        throw new BarberCajaError(409, "SESSION_CLOSED", "Esta caja ya se cerró (otra persona o pestaña hizo el corte).", { sessionId: row.id });
      }
      const session = await tx.barberCashSession.findFirstOrThrow({ where: { id: row.id, barbershopId }, include: sessionInclude });
      const notaFondo = isAutoSession(session.notes)
        ? controlDelFondo(await fondoPendiente(tx, barbershopId, now), money(session.openingAmount), {
            confirmed: input.confirmDifference === true,
            momento: "cortar",
          })
        : null;
      const summary = await summarizeSession(barbershopId, session, tx);
      const r = await tx.barberCashSession.updateMany({
        where: { id: row.id, barbershopId, closedAt: null },
        data: {
          closedAt: now,
          closedByUserId: ctx.barberUserId,
          countedAmount,
          expectedAmount: money(summary.expectedCash),
          notes: [session.notes, notaFondo, notes].filter(Boolean).join("\n") || null,
        },
      });
      if (r.count === 0) throw new BarberCajaError(409, "SESSION_CLOSED", "Esta caja ya se cerró.", { sessionId: row.id });
      if (summary.movementsReady && (breakdown || leftForNext)) {
        await tx.$executeRaw`
          UPDATE "barber_cash_sessions"
          SET "countedBreakdown" = ${breakdown ? JSON.stringify(breakdown) : null}::jsonb,
              "leftForNext" = ${leftForNext ? leftForNext.toFixed(2) : null}::numeric
          WHERE "id" = ${row.id} AND "barbershopId" = ${barbershopId}
        `;
      }
      return row.id;
    },
    { maxWait: 5000, timeout: 20000 },
  );

  const closed = await prisma.barberCashSession.findFirstOrThrow({
    where: { id: closedId, barbershopId },
    include: sessionInclude,
  });
  return summarizeSession(barbershopId, closed);
}

export async function listCashSessions(
  ctx: BarberContext,
  opts: { limit?: number; onlyClosed?: boolean } = {},
): Promise<CashSessionRow[]> {
  assertBarberPermission(ctx, "cash.view");
  const limit = Math.min(Math.max(opts.limit ?? 15, 1), 100);
  const sessions = await prisma.barberCashSession.findMany({
    where: { barbershopId: ctx.barbershopId, ...(opts.onlyClosed ? { closedAt: { not: null } } : {}) },
    orderBy: { openedAt: "desc" },
    take: limit,
    include: sessionInclude,
  });
  if (sessions.length === 0) return [];
  const sales = await prisma.barberSale.findMany({
    where: { barbershopId: ctx.barbershopId, cashSessionId: { in: sessions.map((s) => s.id) } },
    include: saleInclude,
  });
  const bySession = new Map<string, SaleRow[]>();
  for (const s of sales) {
    const row = toSaleRow(s);
    const list = bySession.get(s.cashSessionId!) ?? [];
    list.push(row);
    bySession.set(s.cashSessionId!, list);
  }
  const extras = (await cashMovementsReady(prisma))
    ? await loadSessionExtras(prisma, ctx.barbershopId, sessions.map((s) => s.id))
    : new Map<string, SessionExtras>();
  return sessions.map((s) => {
    const e = extras.get(s.id);
    return { ...toSessionRow(s, bySession.get(s.id) ?? []), countedBreakdown: e?.countedBreakdown ?? null, leftForNext: e?.leftForNext ?? null };
  });
}

/** Un corte de la pestaña «Cortes»: el turno + su resumen (esperado desglosado e ingresos). */
export interface CorteRow extends CashSessionRow {
  resumen: CajaResumen;
}

/**
 * Pestaña «Cortes» (y su CSV): los turnos ABIERTOS en un mes («YYYY-MM» en
 * la zona de la barbería), del más reciente al más viejo, cada uno con su
 * resumen. Tickets y movimientos se leen EN LOTE (dos consultas para todo el
 * mes, no una por turno). cash.view.
 */
export async function listCortes(ctx: BarberContext, periodKey: string): Promise<CorteRow[]> {
  return retryIfCajaSqlGone(() => listCortesOnce(ctx, periodKey));
}

async function listCortesOnce(ctx: BarberContext, periodKey: string): Promise<CorteRow[]> {
  assertBarberPermission(ctx, "cash.view");
  const barbershopId = ctx.barbershopId;
  if (!barbershopId) throw new BarberCajaError(400, "NO_SHOP", "Sin barbería");
  const { start, end } = periodRange(periodKey, ctx.barbershop.timezone || DEFAULT_BARBER_TZ);
  const sessions = await prisma.barberCashSession.findMany({
    where: { barbershopId, openedAt: { gte: start, lt: end } },
    orderBy: { openedAt: "desc" },
    take: 200,
    include: sessionInclude,
  });
  if (sessions.length === 0) return [];
  const ids = sessions.map((s) => s.id);
  const sales = await prisma.barberSale.findMany({ where: { barbershopId, cashSessionId: { in: ids } }, include: saleInclude });
  const ready = await cashMovementsReady(prisma);
  const [movements, extras] = ready
    ? await Promise.all([loadMovements(prisma, { barbershopId, sessionIds: ids }), loadSessionExtras(prisma, barbershopId, ids)])
    : [[] as CashMovementRow[], new Map<string, SessionExtras>()];
  const salesBy = new Map<string, SaleRow[]>();
  for (const row of await conEliminados(prisma, barbershopId, sales.map(toSaleRow))) {
    const list = salesBy.get(row.cashSessionId!) ?? [];
    list.push(row);
    salesBy.set(row.cashSessionId!, list);
  }
  const movBy = new Map<string, CashMovementRow[]>();
  for (const m of movements) {
    const list = movBy.get(m.sessionId!) ?? [];
    list.push(m);
    movBy.set(m.sessionId!, list);
  }
  return sessions.map((s) => {
    const rows = salesBy.get(s.id) ?? [];
    const e = extras.get(s.id);
    return {
      ...toSessionRow(s, rows),
      countedBreakdown: e?.countedBreakdown ?? null,
      leftForNext: e?.leftForNext ?? null,
      resumen: cajaResumen({ openingAmount: s.openingAmount, tickets: rows.map(resumenTicketOf), movements: movBy.get(s.id) ?? [] }),
    };
  });
}

/** Estado completo de la caja para la página. */
export async function getCashState(ctx: BarberContext, now: Date = new Date()): Promise<CashState> {
  return retryIfCajaSqlGone(() => getCashStateOnce(ctx, now));
}

async function getCashStateOnce(ctx: BarberContext, now: Date): Promise<CashState> {
  assertBarberPermission(ctx, "cash.view");
  const tz = ctx.barbershop.timezone || DEFAULT_BARBER_TZ;
  const abierto = await prisma.barberCashSession.findFirst({
    where: { barbershopId: ctx.barbershopId, closedAt: null },
    orderBy: { openedAt: "desc" },
    include: sessionInclude,
  });
  const stale = abierto !== null && isAutoOfAnotherDay(abierto, tz, now);
  // Mirar no escribe: ni «Ver como barbería» ni quien solo tiene «Ver caja»
  // cierran nada (Caja lo trata como cerrado igual).
  const puedeCerrar = puedeAbrirTurnoAlCobrar(ctx);
  if (stale && puedeCerrar) await cerrarAutomaticoViejo(ctx, now);
  // Se vuelve a leer: mientras tanto pudo abrirse el de hoy.
  const open = stale ? await getOpenCashSession(ctx.barbershopId, tz, now) : abierto;
  const [openSummary, history] = await Promise.all([
    open ? summarizeSession(ctx.barbershopId, open) : Promise.resolve(null),
    listCashSessions(ctx, { limit: 15, onlyClosed: true }),
  ]);
  const movementsReady = await cashMovementsReady(prisma);
  const fondo = await fondoPendiente(prisma, ctx.barbershopId, now);
  if (stale && !puedeCerrar) {
    // Sigue abierto en la base porque quien mira no escribe: su efectivo también está sin contar.
    const viejo = await summarizeSession(ctx.barbershopId, abierto);
    const suma = money(D(fondo.uncounted?.amount ?? 0).plus(viejo.expectedCash));
    if (fondo.vigente && !suma.isZero()) {
      fondo.uncounted = { amount: suma.toNumber(), sessions: (fondo.uncounted?.sessions ?? 0) + 1 };
      Object.assign(fondo, conLoNoContado(fondo.left, suma));
    }
  }
  const auto = open !== null && isAutoSession(open.notes);
  const suggestedOpening = !open || auto ? fondo.suggested : null;
  // Un turno a mano ya pasó por el control del fondo al abrirse (o quedó anotado).
  const uncounted = fondo.uncounted && (!open || auto || fondo.left === null) ? fondo.uncounted : null;
  const cutToday = fondo.lastCutAt && fondo.lastCutAt.getTime() >= startOfDayInTz(now, tz).getTime() ? fondo.lastCutAt : null;
  return {
    open: openSummary,
    history,
    timezone: ctx.barbershop.timezone || DEFAULT_BARBER_TZ,
    movementsReady,
    suggestedOpening,
    lastLeft: suggestedOpening === null ? null : fondo.left,
    uncounted,
    afterCutAt: auto && cutToday ? cutToday.toISOString() : null,
    chargeOpens: !ctx.verComo,
  };
}

/**
 * Resumen de caja de un PERIODO [from, to) de la sede de la sesión: todos los
 * tickets registrados en el rango (de cualquier turno) y todos los
 * movimientos (también los gastos fuera de caja). Sin fondo: el «esperado»
 * aquí es el flujo neto de efectivo del periodo, no un cajón. Para Inicio y
 * Reportes (cash.view). Sin el SQL de caja completa, solo tickets.
 */
export async function getCajaResumenPeriodo(
  ctx: BarberContext,
  range: { from: Date; to: Date },
): Promise<{ resumen: CajaResumen; movementsReady: boolean }> {
  assertBarberPermission(ctx, "cash.view");
  const barbershopId = ctx.barbershopId;
  if (!barbershopId) throw new BarberCajaError(400, "NO_SHOP", "Sin barbería");
  const rows = await prisma.barberSale.findMany({
    where: { barbershopId, createdAt: { gte: range.from, lt: range.to } },
    orderBy: { createdAt: "asc" },
    include: saleInclude,
  });
  const ready = await cashMovementsReady(prisma);
  const movements = ready ? await loadMovements(prisma, { barbershopId, from: range.from, to: range.to }) : [];
  return {
    resumen: cajaResumen({ openingAmount: 0, tickets: rows.map((r) => resumenTicketOf(toSaleRow(r))), movements }),
    movementsReady: ready,
  };
}

// ── Contexto de cobro (catálogos + citas por cobrar) ────────────────────

function toClientLookup(c: {
  id: string;
  name: string;
  phone: string;
  loyaltyCount: number;
  memberships: Array<{
    id: string;
    status: string;
    startAt: Date;
    endAt: Date;
    cutsUsed: number;
    membershipId: string;
    membership: { name: string; includedCuts: number | null };
  }>;
}, now: Date, rule: LoyaltyRule, freshCount?: number, bonuses: StarBonus[] = [legacyBonus(rule)]): ClientLookup {
  // `freshCount` = recuento hecho ahora mismo (refreshLoyalty). Sin él se cae
  // a la columna, que quien llama acaba de refrescar o va a validar aparte.
  const loyaltyCount = freshCount ?? c.loyaltyCount;
  const ready = rule.enabled ? availableBonuses(loyaltyCount, bonuses) : [];
  // El periodo VIGENTE (D1): con renovaciones anticipadas hay varias filas
  // activas y solo la que ya empezó se gasta; las demás son «próximo periodo».
  const current = pickCurrentPeriod(c.memberships, now);
  const active =
    current && (current.membership.includedCuts === null || current.cutsUsed < current.membership.includedCuts)
      ? current
      : null;
  const upcoming = upcomingPeriods(c.memberships, now);
  return {
    id: c.id,
    name: c.name,
    phone: c.phone,
    loyaltyCount,
    loyaltyEligible: ready.length > 0,
    availableBonusIds: ready.map((b) => b.id),
    activeMembership: active
      ? {
          id: active.id,
          name: active.membership.name,
          includedCuts: active.membership.includedCuts,
          cutsUsed: active.cutsUsed,
          cutsLeft:
            active.membership.includedCuts === null
              ? null
              : Math.max(active.membership.includedCuts - active.cutsUsed, 0),
          endAt: active.endAt.toISOString(),
        }
      : null,
    nextMembershipPeriod: upcoming.length
      ? { startAt: upcoming[0].startAt.toISOString(), includedCuts: upcoming[0].membership.includedCuts, periods: upcoming.length }
      : null,
  };
}

const clientLookupSelect = {
  id: true,
  name: true,
  phone: true,
  loyaltyCount: true,
  memberships: {
    where: { status: { in: ["ACTIVE", "PAUSED"] as Array<"ACTIVE" | "PAUSED"> } },
    orderBy: { startAt: "asc" as const },
    select: {
      id: true,
      status: true,
      startAt: true,
      endAt: true,
      cutsUsed: true,
      membershipId: true,
      membership: { select: { name: true, includedCuts: true } },
    },
  },
} satisfies Prisma.BarberClientSelect;

export async function lookupClients(ctx: BarberContext, q: string, now: Date = new Date()): Promise<ClientLookup[]> {
  assertBarberPermission(ctx, "cash.view");
  const term = (q ?? "").trim();
  if (term.length < 2) return [];
  const digits = term.replace(/\D/g, "");
  // Rol Barbero (con caja por permiso personal): solo SUS clientes (G1).
  const scope = scopeClientsWhere(clientsViewScope(scopeUserFromCtx(ctx))) as Prisma.BarberClientWhereInput | null;
  const rows = await prisma.barberClient.findMany({
    where: {
      barbershopId: ctx.barbershopId,
      blockedAt: null,
      OR: [
        { name: { contains: term, mode: "insensitive" } },
        ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
      ],
      ...(scope ? { AND: [scope] } : {}),
    },
    orderBy: { name: "asc" },
    take: 8,
    select: clientLookupSelect,
  });
  // Sellos frescos y la regla de ESTA barbería: lo que diga la caja es lo
  // mismo que dice la ficha del cliente.
  const [catalog, fresh] = await Promise.all([
    loadBonusCatalog(prisma, ctx.barbershopId),
    refreshLoyalty(prisma, ctx.barbershopId, rows.map((c) => c.id)),
  ]);
  const bonuses = activeBonuses(catalog.bonuses);
  return rows.map((c) => toClientLookup(c, now, catalog.rule, fresh.get(c.id)?.count, bonuses));
}

/**
 * UN cliente para el cobro, por id (el «Nuevo cobro» de su ficha). Mismo
 * recorte que la búsqueda de Caja: de esta barbería/sede, no bloqueado y, para
 * el rol Barbero con caja por permiso personal, solo un cliente suyo. Sellos
 * y bonos frescos. null = no se puede cobrar a ese cliente desde aquí.
 */
export async function getClientLookup(ctx: BarberContext, clientId: string, now: Date = new Date()): Promise<ClientLookup | null> {
  assertBarberPermission(ctx, "cash.view");
  if (typeof clientId !== "string" || !clientId || clientId.length > 64) return null;
  const scope = scopeClientsWhere(clientsViewScope(scopeUserFromCtx(ctx))) as Prisma.BarberClientWhereInput | null;
  const row = await prisma.barberClient.findFirst({
    where: { id: clientId, barbershopId: ctx.barbershopId, blockedAt: null, ...(scope ? { AND: [scope] } : {}) },
    select: clientLookupSelect,
  });
  if (!row) return null;
  const [catalog, fresh] = await Promise.all([
    loadBonusCatalog(prisma, ctx.barbershopId),
    refreshLoyalty(prisma, ctx.barbershopId, [row.id]),
  ]);
  return toClientLookup(row, now, catalog.rule, fresh.get(row.id)?.count, activeBonuses(catalog.bonuses));
}

/** Días hacia atrás que «Citas por cobrar» sigue enseñando una visita terminada sin ticket. */
export const PENDING_LOOKBACK_DAYS = 7;

export async function getCheckoutContext(
  ctx: BarberContext,
  features: Record<string, boolean>,
  now: Date = new Date(),
): Promise<CheckoutContext> {
  assertBarberPermission(ctx, "cash.view");
  const tz = ctx.barbershop.timezone || DEFAULT_BARBER_TZ;
  const todayStart = startOfDayInTz(now, tz);
  // Citas TERMINADAS sin cobrar de los últimos días (lógica L2): con un día
  // nada más, la visita del viernes que no se cobró (se fue la luz, no traía
  // dinero) desaparecía el domingo de Caja y de Agenda y ya no había dónde
  // cobrarla. Caja enseña la fecha de las que no son de hoy.
  const windowStart = new Date(todayStart.getTime() - PENDING_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const windowEnd = new Date(todayStart.getTime() + 2 * 24 * 60 * 60 * 1000);

  // Primera tanda: los catálogos, las citas por cobrar, y lo que no depende de
  // ellas (precio por barbero y las dos comprobaciones de SQL). Ver abajo.
  const [services, products, barbers, appointments, barberPrices, readyFlags] = await Promise.all([
    prisma.barberService.findMany({
      where: { barbershopId: ctx.barbershopId, isActive: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true, price: true, durationMin: true, category: true },
    }),
    features.products === true ? listProducts(ctx, { forSale: true }) : Promise.resolve([] as ProductRow[]),
    prisma.barber.findMany({
      where: { barbershopId: ctx.barbershopId, isActive: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true, nickname: true, commissionType: true },
    }),
    prisma.barberAppointment.findMany({
      where: {
        barbershopId: ctx.barbershopId,
        status: "DONE",
        startAt: { gte: windowStart, lt: windowEnd },
      },
      orderBy: { startAt: "asc" },
      include: {
        barber: { select: { name: true, nickname: true } },
        client: { select: clientLookupSelect },
        services: { include: { service: { select: { name: true } } } },
        sales: { select: { notes: true } },
      },
    }),
    listarAjustes(prisma, ctx.barbershopId),
    // Las dos comprobaciones de SQL, una tras otra: así la tanda no pasa de 6.
    (async () => [await saleDraftsReady(prisma), await giftCardsReady(prisma)] as const)(),
  ]);

  const pendingRows = appointments.filter((a) => a.sales.every((s) => isSaleCancelled(s)));
  const pendingIds = pendingRows.map((a) => a.id);
  // Segunda tanda: lo que sí depende de las citas por cobrar, junto. Antes
  // todo iba una lectura tras otra: medido el 28-nov (ws6-t6, t1-m13) eran 9
  // viajes en serie en caliente al abrir el ticket tras «Completar y cobrar»
  // (1.7 s con 190 ms por viaje); así son 4.
  const [[catalog, fresh], apptDrafts, couponInfo] = await Promise.all([
    Promise.all([
      loadBonusCatalog(prisma, ctx.barbershopId),
      refreshLoyalty(prisma, ctx.barbershopId, pendingRows.map((a) => a.clientId)),
    ]),
    // Productos agregados desde la cita (nota «Por cobrar» ligada a ella).
    features.products === true
      ? loadAppointmentDraftLines(prisma, ctx.barbershopId, pendingIds)
      : Promise.resolve(new Map<string, { draftId: string; version: string; items: Array<{ kind: "service" | "product"; id: string; qty: number }> }>()),
    // Cupones apartados al reservar (ws6-t1 regalo): una sola lectura.
    (async () => {
      const ready = await couponsReady(prisma);
      return {
        ready,
        byAppt: ready
          ? await reservedCouponsOfAppointments(prisma, ctx.barbershopId, pendingIds)
          : new Map<string, CouponPublicRule>(),
      };
    })(),
  ]);
  const rule = catalog.rule;
  const bonuses = activeBonuses(catalog.bonuses);
  const productById = new Map(products.map((p) => [p.id, p]));
  const draftOf = (appointmentId: string): PendingAppointment["draft"] => {
    const d = apptDrafts.get(appointmentId);
    if (!d) return null;
    const items = d.items
      .filter((i) => i.kind === "product" && productById.has(i.id))
      .map((i) => {
        const p = productById.get(i.id)!;
        return { productId: p.id, name: p.name, qty: i.qty, unitPrice: p.price };
      });
    return { id: d.draftId, version: d.version, items };
  };

  const withCoupons = couponInfo.ready;
  const couponOfAppt = couponInfo.byAppt;

  const pending: PendingAppointment[] = pendingRows
    .map((a) => ({
      id: a.id,
      startAt: a.startAt.toISOString(),
      endAt: a.endAt.toISOString(),
      status: a.status,
      barberId: a.barberId,
      barberName: a.barber ? a.barber.nickname || a.barber.name : null,
      clientId: a.clientId,
      clientName: a.client?.name ?? a.clientName,
      clientPhone: a.client?.phone ?? a.clientPhone,
      client: a.client ? toClientLookup(a.client, now, rule, fresh.get(a.client.id)?.count, bonuses) : null,
      services: a.services.map((s) => ({
        serviceId: s.serviceId,
        name: s.service.name,
        priceAtBooking: toNum(s.priceAtBooking),
      })),
      // Sin ticket vivo (filtro de arriba) el anticipo pagado está sin aplicar.
      deposit: paidDepositOf(a) ? { amount: toNum(paidDepositOf(a)) } : null,
      draft: draftOf(a.id),
      coupon: couponOfAppt.get(a.id) ?? null,
    }));

  return {
    services: services.map((s) => ({
      id: s.id,
      name: s.name,
      price: toNum(s.price),
      durationMin: s.durationMin,
      category: s.category,
    })),
    products,
    barbers,
    pendingAppointments: pending,
    loyaltyTarget: rule.threshold,
    loyaltyEnabled: rule.enabled,
    loyaltyReward: rule.reward,
    bonuses,
    draftsReady: readyFlags[0],
    giftCardsReady: readyFlags[1],
    couponsReady: withCoupons,
    barberPrices,
    features: {
      products: features.products === true,
      tips: features.tips === true,
      commissions: features.commissions === true,
    },
  };
}

// ── Anticipo de la cita ─────────────────────────────────────────────────

/** Monto del anticipo PAGADO de una cita (null si no hay o no está pagado). */
function paidDepositOf(appt: {
  depositAmount: Prisma.Decimal | string | number | null;
  depositStatus: string | null;
}): Money | null {
  if (appt.depositStatus !== "PAID") return null;
  const amount = money(appt.depositAmount);
  return amount.gt(0) ? amount : null;
}

function depositLabel(startAt: Date, tz: string): string {
  try {
    return new Intl.DateTimeFormat("es-MX", { day: "2-digit", month: "short", timeZone: tz }).format(startAt);
  } catch {
    return startAt.toISOString().slice(0, 10);
  }
}

/**
 * Candado de fila sobre la cita. Serializa a todo el que cobre, registre un
 * anticipo o cancele un ticket de ESA cita a la vez: el segundo espera y ve
 * lo que dejó el primero. Devuelve false si la cita no es de esta barbería.
 */
export async function lockAppointmentTx(tx: Tx, barbershopId: string, appointmentId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "barber_appointments"
    WHERE "id" = ${appointmentId} AND "barbershopId" = ${barbershopId}
    FOR UPDATE
  `;
  return rows.length > 0;
}

// ── Ticket de mostrador (membresía vendida / anticipo recibido) ─────────

export interface CounterTicketInput {
  barbershopId: string;
  soldByUserId: string;
  clientId: string | null;
  /** Descripción de la única línea (ver los prefijos de memberships-core.ts). */
  description: string;
  amount: Money;
  paymentMethod: unknown;
  tag: BarberSaleTag;
  now: Date;
  /** Qué decirle a la persona si no hay turno abierto. */
  noSessionMessage: string;
  /**
   * El turno donde entra el cobro (turnoDeMostradorTx), pedido al PRINCIPIO de
   * la transacción. Sin él se busca el que esté abierto. Una devolución no lo
   * usa: nunca entra a un turno que se abrió para ella.
   */
  turno?: TurnoDelCobro | null;
}

export interface TurnoDelCobro {
  id: string;
  /** Ver ensureOpenSessionTx. */
  trasCorte: Date | null;
}

/**
 * ¿Su cobro puede abrir un turno solo? Quien cobra en Caja (cash.manage) y no
 * está en «Ver como». Vender membresías o tarjetas de regalo no basta: esa
 * persona cobra si ya hay turno; si no, se le pide a quien cobra en Caja.
 */
export function puedeAbrirTurnoAlCobrar(ctx: Pick<BarberContext, "role" | "user" | "verComo">): boolean {
  return !ctx.verComo && hasBarberPermission({ role: ctx.role, permissionsOverride: ctx.user.permissionsOverride }, "cash.manage");
}

/**
 * El turno de un cobro de mostrador (membresía, tarjeta de regalo, anticipo),
 * bloqueado FOR SHARE. Va PRIMERO en la transacción, como en createSale: turno
 * → cita/membresía/cliente. Así nadie espera el candado de apertura con algo
 * bloqueado que el que abre también necesita. null = no hay y no se abre.
 */
export async function turnoDeMostradorTx(
  tx: Tx,
  p: { barbershopId: string; userId: string; now: Date; puedeAbrir: boolean },
): Promise<TurnoDelCobro | null> {
  if (!p.puedeAbrir) {
    const abierto = await lockOpenSessionShared(tx, p.barbershopId, p.now);
    return abierto ? { id: abierto.id, trasCorte: null } : null;
  }
  const shop = await tx.barbershop.findFirst({ where: { id: p.barbershopId }, select: { timezone: true } });
  return ensureOpenSessionTx(tx, { ...p, tz: shop?.timezone || DEFAULT_BARBER_TZ });
}

/**
 * Crea, DENTRO de la transacción de quien llama, el ticket de un cobro de
 * mostrador que no es una visita. Exige turno —el abierto, o el automático que
 * abrió turnoDeMostradorTx— (si no, 409
 * NO_OPEN_SESSION y la transacción entera se deshace: no queda membresía ni
 * anticipo sin dinero en el corte). Sin barbero → sin comisión y sin propina.
 */
export async function createCounterTicketTx(tx: Tx, input: CounterTicketInput): Promise<{ id: string; cashSessionId: string }> {
  const paymentMethod = input.paymentMethod as BarberPaymentMethod;
  if (!POS_PAYMENT_METHODS.includes(paymentMethod)) {
    throw new BarberCajaError(400, "INVALID_PAYMENT_METHOD", "Elige cómo pagó: efectivo, transferencia o tarjeta en mostrador");
  }
  const amount = money(input.amount);
  // El ÚNICO ticket negativo que existe es la devolución de un anticipo: el
  // dinero sale del cajón (o de la cuenta) el día que se devuelve, así que
  // resta en el corte de ESE turno y en el ingreso de ese día. Todo lo demás
  // es estrictamente positivo.
  const isRefund = input.tag.k === "refund";
  if (isRefund ? !amount.lt(0) : !amount.gt(0)) {
    throw new BarberCajaError(400, "INVALID_AMOUNT", isRefund ? "La devolución debe ser un monto negativo" : "El monto debe ser mayor a cero");
  }
  if (!isCounterTicketLine(input.description) || isDepositRefundLine(input.description) !== isRefund) {
    throw new BarberCajaError(500, "INVALID_COUNTER_TICKET", "Línea de ticket de mostrador inválida");
  }

  // FOR SHARE: igual que un cobro, no se cuela en un corte que se está cerrando.
  // Devolver dinero NUNCA abre un turno (quedaría con el esperado en negativo).
  const session = isRefund || input.turno === undefined ? await lockOpenSessionShared(tx, input.barbershopId, input.now) : input.turno;
  if (!session) throw new BarberCajaError(409, "NO_OPEN_SESSION", input.noSessionMessage);

  // Tarjeta de regalo (ws6-t1 regalo): el dinero ENTRA (total, en su método)
  // pero no es venta: subtotal y línea en 0. La venta cuenta cuando se usa.
  const notRevenue = input.tag.k === "giftcard";
  const created = await tx.barberSale.create({
    data: {
      barbershopId: input.barbershopId,
      appointmentId: null,
      clientId: input.clientId,
      barberId: null,
      subtotal: notRevenue ? ZERO : amount,
      tip: ZERO,
      total: amount,
      paymentMethod,
      cashSessionId: session.id,
      soldByUserId: input.soldByUserId,
      notes: buildSaleTag(input.tag),
      createdAt: input.now,
      items: {
        create: [{ serviceId: null, productId: null, description: input.description, qty: 1, unitPrice: notRevenue ? ZERO : amount }],
      },
    },
    select: { id: true },
  });
  return { id: created.id, cashSessionId: session.id };
}

/** Ticket de anticipo VIVO de una cita (el que la caja cobró en mostrador). */
export async function findLiveDepositTicketTx(
  tx: Tx,
  barbershopId: string,
  appointmentId: string,
): Promise<{ id: string; sessionClosed: boolean; paymentMethod: BarberPaymentMethod } | null> {
  const rows = await tx.barberSale.findMany({
    where: { barbershopId, notes: { contains: `"appt":"${appointmentId}"` } },
    select: { id: true, notes: true, paymentMethod: true, cashSession: { select: { closedAt: true } } },
    orderBy: { createdAt: "desc" },
  });
  for (const r of rows) {
    if (isSaleCancelled(r)) continue;
    const tag = parseSaleTag(r.notes);
    if (tag && tag.k === "deposit" && tag.appt === appointmentId) {
      return { id: r.id, sessionClosed: Boolean(r.cashSession?.closedAt), paymentMethod: r.paymentMethod };
    }
  }
  return null;
}

// ── Cobro ───────────────────────────────────────────────────────────────

export interface SaleLineInput {
  kind: "service" | "product";
  id: string;
  qty?: number;
}

export interface CreateSaleInput {
  appointmentId?: string | null;
  clientId?: string | null;
  barberId?: string | null;
  items?: SaleLineInput[];
  discount?: unknown;
  /**
   * Descuento en PORCENTAJE (0 < % ≤ 100, hasta dos decimales). Excluye a
   * `discount`: es uno u otro. Se calcula sobre lo que queda del ticket tras
   * los canjes y el bono, y termina en la MISMA línea «Descuento» que el de
   * pesos (mismo tope, misma comisión, mismo corte).
   */
  discountPct?: unknown;
  /**
   * ¿A quién le pega el descuento del ticket? (ws6-t5 · M1, decisión de Rafael)
   *   "FINAL_PRICE" (por defecto) — «Sobre el precio final»: la comisión va
   *     sobre lo cobrado; con servicio y producto se reparte por peso.
   *   "SHOP_ABSORBS" — «No afecta al barbero»: la comisión va sobre el precio
   *     sin descuento; lo absorbe la barbería.
   * Queda escrito en el texto de la línea «Descuento». El cupón no cambia.
   */
  discountCommission?: unknown;
  tip?: unknown;
  paymentMethod?: unknown;
  /** Índice (en `items`) de la línea de servicio que se canjea por lealtad. */
  redeemLoyaltyItemIndex?: number | null;
  /**
   * Bono de estrellas que se aplica (id del catálogo de la barbería). Sin él,
   * `redeemLoyaltyItemIndex` canjea el premio de siempre (compatibilidad).
   * Un bono de servicio gratis usa `redeemLoyaltyItemIndex` para la línea;
   * los de descuento y «otro» no la necesitan.
   */
  redeemBonusId?: string | null;
  /** Índice (en `items`) de la línea de servicio cubierta por la membresía. */
  membershipItemIndex?: number | null;
  /**
   * Nota «Por cobrar» que este cobro salda. Se marca COBRADA en esta misma
   * transacción, una sola vez: si ya se cobró o descartó, el ticket no se crea.
   */
  draftId?: string | null;
  /**
   * Versión de esa nota que cargó el ticket (md5 del payload). Si cambió
   * mientras se cobraba (alguien quitó o agregó un producto desde la
   * visita), el cobro se deshace con 409 DRAFT_CHANGED (ws6-t6 r1, m4).
   */
  draftVersion?: string | null;
  /**
   * Pedido de la tienda que este cobro ENTREGA (ws6-t1). Sus productos van a
   * su precio CONGELADO al apartar; el pedido queda PICKED_UP con el id del
   * ticket en esta misma transacción, una sola vez. Si se pagó en línea, el
   * ticket va con paymentMethod STRIPE («Pago en línea»: fuera del efectivo
   * del turno, dentro de los reportes) y tal cual se pagó.
   */
  productOrderId?: string | null;
  /**
   * Parte del ticket pagada con TARJETA DE REGALO (ws6-t1 regalo):
   * { code, amount } en pesos. El ticket conserva su subtotal (es venta) y su
   * total baja en ese monto: el resto lo paga `paymentMethod`. Se valida y
   * se gasta DENTRO de la transacción (candado de la tarjeta).
   */
  giftCard?: unknown;
  /**
   * Código de CUPÓN escrito en Caja (ws6-t1 regalo, idea 16). Sin él, si la
   * cita apartó uno al reservar, se aplica ese. Es un descuento sobre los
   * servicios a los que aplica: línea «Cupón · CÓDIGO» negativa.
   */
  couponCode?: unknown;
  notes?: unknown;
}

interface BuiltLine {
  /**
   * "deposit" = crédito del anticipo: resta del total, NO de la base de comisión.
   * "bonus"   = descuento (o regalo en $0) de un bono de estrellas: resta del
   *             total; de la comisión solo si BONUS_DISCOUNT_REDUCES_COMMISSION.
   */
  kind: "service" | "product" | "adjustment" | "deposit" | "bonus";
  /**
   * Precio NORMAL del servicio cuando la línea va cubierta (membresía o
   * premio de lealtad) y por eso se cobra en $0. Solo lo usa la comisión: el
   * barbero hizo el corte y comisiona sobre lo que vale, aunque el cliente
   * no pague nada en este ticket. El ingreso de la barbería no lo ve.
   */
  commissionUnitPrice?: Money;
  serviceId: string | null;
  productId: string | null;
  description: string;
  qty: number;
  unitPrice: Money;
}

function cleanNotes(raw: unknown, max = 500): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") throw new BarberCajaError(400, "INVALID_INPUT", "notes: inválido");
  const s = raw.trim();
  if (!s) return null;
  if (s.length > max) throw new BarberCajaError(400, "INVALID_INPUT", "notes: demasiado largo");
  if (s.startsWith(CANCELLED_MARK)) {
    throw new BarberCajaError(400, "INVALID_INPUT", "La nota no puede empezar con la marca de cancelación");
  }
  // El sello interno de los tickets de mostrador solo lo escribe el servidor.
  if (s.includes(BARBER_SALE_TAG_PREFIX)) {
    throw new BarberCajaError(400, "INVALID_INPUT", `La nota no puede contener "${BARBER_SALE_TAG_PREFIX.trim()}"`);
  }
  // Ni la marca del turno automático (turno-auto-core.ts).
  if (s.includes(AUTO_SESSION_PREFIX)) {
    throw new BarberCajaError(400, "INVALID_INPUT", `La nota no puede contener "${AUTO_SESSION_PREFIX}"`);
  }
  // Ni la bitácora de cambios de método (la escribe solo changeSalePaymentMethod).
  if (s.includes(METHOD_CHANGE_PREFIX)) {
    throw new BarberCajaError(400, "INVALID_INPUT", `La nota no puede contener "${METHOD_CHANGE_PREFIX.trim()}"`);
  }
  // Ni la marca de la membresía que cubrió el corte (r1 m1: escrita a mano,
  // movía el corte a otra membresía al cancelar y se escondía del ticket).
  if (s.includes(MEMBERSHIP_USE_PREFIX)) {
    throw new BarberCajaError(400, "INVALID_INPUT", `La nota no puede contener "${MEMBERSHIP_USE_PREFIX.trim()}"`);
  }
  return s;
}

function optionalId(v: unknown, field: string): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || v.length > 64) throw new BarberCajaError(400, "INVALID_INPUT", `${field}: inválido`);
  return v;
}

function optionalIndex(v: unknown, field: string): number | null {
  if (v === undefined || v === null || v === "") return null;
  if (!Number.isInteger(v) || (v as number) < 0) throw new BarberCajaError(400, "INVALID_INPUT", `${field}: inválido`);
  return v as number;
}

/** % de descuento: null si no viene; 400 si no es un número de (0, 100] con hasta 2 decimales. */
export function parseDiscountPct(raw: unknown): Money | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) {
    throw new BarberCajaError(400, "INVALID_INPUT", "discountPct: porcentaje inválido");
  }
  const pct = D(text);
  if (pct.lte(0) || pct.gt(100)) {
    throw new BarberCajaError(400, "INVALID_INPUT", "El descuento en % va de 0.01 a 100");
  }
  return pct;
}

/**
 * Cobra un ticket. Ver cabecera del módulo para las reglas. `features` es el
 * mapa del plan (assertBarberFeature/resolveBarberFeatures): los productos
 * solo se venden con features.products; la propina exige features.tips.
 */
export async function createSale(
  ctx: BarberContext,
  input: CreateSaleInput,
  features: Record<string, boolean>,
  now: Date = new Date(),
): Promise<SaleRow> {
  assertBarberPermission(ctx, "cash.manage");
  const barbershopId = ctx.barbershopId;
  const tz = ctx.barbershop.timezone || DEFAULT_BARBER_TZ;

  // ── Validación de forma (sin tocar la BD) ──
  const appointmentId = optionalId(input.appointmentId, "appointmentId");
  let clientId = optionalId(input.clientId, "clientId");
  let barberId = optionalId(input.barberId, "barberId");
  const rawItems = Array.isArray(input.items) ? input.items : [];
  if (rawItems.length === 0 || rawItems.length > 50) {
    throw new BarberCajaError(400, "EMPTY_TICKET", "El ticket necesita al menos una línea");
  }
  const lines: Array<{ kind: "service" | "product"; id: string; qty: number }> = rawItems.map((it, i) => {
    if (!it || (it.kind !== "service" && it.kind !== "product") || typeof it.id !== "string" || !it.id) {
      throw new BarberCajaError(400, "INVALID_INPUT", `items[${i}]: línea inválida`);
    }
    return { kind: it.kind, id: it.id, qty: parseQty(it.qty ?? 1, `items[${i}].qty`) };
  });
  const productOrderId = optionalId(input.productOrderId, "productOrderId");
  const paymentMethod = input.paymentMethod as BarberPaymentMethod;
  // «Pago en línea» (STRIPE) solo existe para entregar un pedido de la tienda
  // ya pagado: dentro de la transacción se exige que lo esté.
  const onlinePaidDelivery = productOrderId !== null && paymentMethod === "STRIPE";
  if (!POS_PAYMENT_METHODS.includes(paymentMethod) && !onlinePaidDelivery) {
    throw new BarberCajaError(400, "INVALID_PAYMENT_METHOD", "Método de pago inválido (efectivo, tarjeta o SPEI)");
  }
  const discountAmount = parseMoneyInput(input.discount, { field: "discount" });
  const discountPct = parseDiscountPct(input.discountPct);
  if (discountPct !== null && !discountAmount.isZero()) {
    throw new BarberCajaError(400, "DISCOUNT_BOTH", "El descuento va en pesos o en porcentaje, no los dos");
  }
  const discountCommission = parseDiscountCommissionMode(input.discountCommission);
  if (discountCommission === null) {
    throw new BarberCajaError(400, "INVALID_INPUT", "discountCommission: usa FINAL_PRICE o SHOP_ABSORBS");
  }
  const tip = parseMoneyInput(input.tip, { field: "tip" });
  const notes = cleanNotes(input.notes);
  let loyaltyIdx = optionalIndex(input.redeemLoyaltyItemIndex, "redeemLoyaltyItemIndex");
  const bonusId = optionalId(input.redeemBonusId, "redeemBonusId");
  const draftId = optionalId(input.draftId, "draftId");
  const draftVersion =
    typeof input.draftVersion === "string" && /^[0-9a-f]{32}$/.test(input.draftVersion) ? input.draftVersion : null;
  const membershipIdx = optionalIndex(input.membershipItemIndex, "membershipItemIndex");
  if (loyaltyIdx !== null && membershipIdx !== null && loyaltyIdx === membershipIdx) {
    throw new BarberCajaError(400, "INVALID_INPUT", "Una misma línea no puede canjearse por lealtad y membresía");
  }
  if (lines.some((l) => l.kind === "product") && features.products !== true) {
    throw new BarberCajaError(403, "FEATURE_NOT_IN_PLAN", `Tu plan no incluye "${barberFeatureLabel("products")}"`, { feature: "products" });
  }
  if (!tip.isZero() && features.tips !== true) {
    throw new BarberCajaError(403, "FEATURE_NOT_IN_PLAN", `Tu plan no incluye "${barberFeatureLabel("tips")}"`, { feature: "tips" });
  }
  const giftUse = parseGiftCardUse(input.giftCard);
  const couponCode = parseCouponCodeInput(input.couponCode);
  if (couponCode && onlinePaidDelivery) {
    throw new BarberCajaError(400, "ORDER_PAID_AS_IS", "Un pedido pagado en línea se entrega tal cual: sin cupón");
  }
  if (giftUse && onlinePaidDelivery) {
    throw new BarberCajaError(400, "ORDER_PAID_AS_IS", "Un pedido pagado en línea se entrega tal cual: sin tarjeta de regalo");
  }
  if (onlinePaidDelivery) {
    // Lo pagado en línea se registra tal cual se pagó: ni descuento, ni
    // propina, ni canjes, ni otra cosa que se cobre aparte.
    if (!discountAmount.isZero() || discountPct !== null || !tip.isZero() || loyaltyIdx !== null || bonusId !== null || membershipIdx !== null || draftId !== null || appointmentId !== null) {
      throw new BarberCajaError(400, "ORDER_PAID_AS_IS", "Un pedido pagado en línea se entrega tal cual: sin descuento, propina ni canjes");
    }
  }

  let trasCorte: Date | null = null;
  const sale = await prisma.$transaction(
    async (tx) => {
      // 1. Turno abierto (se re-verifica DENTRO de la transacción) y
      //    bloqueado FOR SHARE: un cierre en curso (FOR UPDATE) espera a que
      //    este cobro termine, y un cobro que llega durante el cierre ya no
      //    encuentra ese turno abierto (no se cuela en un corte congelado).
      //    Sin turno vigente se abre uno automático aquí mismo: cobrar nunca
      //    pide abrir caja (el permiso de cobrar ya se exigió arriba).
      const session = await ensureOpenSessionTx(tx, { barbershopId, userId: ctx.barberUserId, tz, now, puedeAbrir: !ctx.verComo });
      trasCorte = session.trasCorte;

      // 2. Cita (opcional): de esta barbería, COMPLETADA y sin ticket vivo.
      //    Se BLOQUEA la fila: dos cobros simultáneos de la misma cita se
      //    ponen en fila y el segundo ya ve el ticket del primero (y el
      //    anticipo, si lo hay, se aplica una sola vez).
      let frozen = new Map<string, Money>();
      let depositToApply: { amount: Money; label: string } | null = null;
      let apptPhone: string | null = null;
      if (appointmentId) {
        if (!(await lockAppointmentTx(tx, barbershopId, appointmentId))) {
          throw new BarberCajaError(404, "APPOINTMENT_NOT_FOUND", "Cita no encontrada");
        }
        const appt = await tx.barberAppointment.findFirst({
          where: { id: appointmentId, barbershopId },
          include: { services: true, sales: { select: { notes: true } } },
        });
        if (!appt) throw new BarberCajaError(404, "APPOINTMENT_NOT_FOUND", "Cita no encontrada");
        if (appt.status === "CANCELLED" || appt.status === "NO_SHOW") {
          throw new BarberCajaError(409, "APPOINTMENT_NOT_CHARGEABLE", "Esa cita está cancelada o no llegó");
        }
        // Una cita solo se cobra cuando está COMPLETADA. Es lo que hace la
        // pantalla (cobrar aparece al terminar, y «Completar y cobrar»
        // primero la completa); sin esta guardia la API dejaba un ticket
        // cobrado sobre una cita que seguía «Pendiente».
        if (appt.status !== "DONE") {
          throw new BarberCajaError(
            409,
            "APPOINTMENT_NOT_DONE",
            "Marca la visita como completada antes de cobrarla",
            { status: appt.status },
          );
        }
        if (appt.sales.some((s) => !isSaleCancelled(s))) {
          throw new BarberCajaError(409, "ALREADY_CHARGED", "Esa cita ya tiene un ticket cobrado");
        }
        frozen = new Map(appt.services.map((s) => [s.serviceId, D(s.priceAtBooking)]));
        apptPhone = appt.clientPhone ?? null;
        if (!barberId && appt.barberId) barberId = appt.barberId;
        if (!clientId && appt.clientId) clientId = appt.clientId;
        // Anticipo PAGADO: sin ticket vivo (se acaba de comprobar) no está
        // aplicado en ningún lado, así que le toca a este cobro.
        const paid = paidDepositOf(appt);
        if (paid) depositToApply = { amount: paid, label: depositLabel(appt.startAt, tz) };
      }

      // 2b. Pedido de la tienda (opcional): de esta barbería, sin entregar,
      //     BLOQUEADO (dos entregas del mismo pedido se ponen en fila) y con
      //     sus piezas exactas en el ticket. Pagado en línea ⇔ STRIPE.
      let order: OrderForCharge | null = null;
      const frozenProducts = new Map<string, Money>();
      if (productOrderId) {
        if (!(await tiendaReady(tx)).orders) {
          throw new BarberCajaError(409, "ORDERS_SQL_PENDING", "Falta aplicar sql/barber_tienda.sql");
        }
        order = await lockOrderForChargeTx(tx, { orderId: productOrderId, barbershopId });
        if (!order) throw new BarberCajaError(404, "ORDER_NOT_FOUND", "Pedido no encontrado");
        if (!isOpenOrderStatus(order.status)) {
          throw new BarberCajaError(409, "ORDER_NOT_OPEN", "Ese pedido ya se entregó, se canceló o venció");
        }
        const paid = order.paidAt !== null;
        if (paid !== (paymentMethod === "STRIPE")) {
          throw new BarberCajaError(
            409,
            "ORDER_PAYMENT_MISMATCH",
            paid ? "Ese pedido ya se pagó en línea: entrégalo sin volver a cobrar" : "Ese pedido no se ha pagado en línea: cóbralo en efectivo, tarjeta o transferencia",
          );
        }
        const mismatch = checkOrderLines(order, lines, { exact: paid });
        if (mismatch) throw new BarberCajaError(400, "ORDER_LINES_MISMATCH", mismatch);
        for (const it of order.items) frozenProducts.set(it.productId, D(it.unitPrice));
        if (!clientId && order.clientId) clientId = order.clientId;
      }

      // 3. Barbero y cliente de ESTA barbería.
      const barber = barberId
        ? await tx.barber.findFirst({
            where: { id: barberId, barbershopId },
            select: { id: true, isActive: true, commissionType: true, commissionPct: true, chairRent: true },
          })
        : null;
      if (barberId && !barber) throw new BarberCajaError(404, "BARBER_NOT_FOUND", "Barbero no encontrado");
      if (barber && !barber.isActive) throw new BarberCajaError(409, "BARBER_INACTIVE", "Ese barbero está inactivo");
      if (!barber && !tip.isZero()) {
        throw new BarberCajaError(400, "TIP_NEEDS_BARBER", "La propina necesita un barbero al que atribuirla");
      }
      const client = clientId
        ? await tx.barberClient.findFirst({ where: { id: clientId, barbershopId }, select: clientLookupSelect })
        : null;
      if (clientId && !client) throw new BarberCajaError(404, "CLIENT_NOT_FOUND", "Cliente no encontrado");

      // 4. Líneas con precio del catálogo (o congelado de la cita).
      const serviceIds = Array.from(new Set(lines.filter((l) => l.kind === "service").map((l) => l.id)));
      const productIds = Array.from(new Set(lines.filter((l) => l.kind === "product").map((l) => l.id)));
      const [services, products] = await Promise.all([
        serviceIds.length
          ? tx.barberService.findMany({ where: { id: { in: serviceIds }, barbershopId }, select: { id: true, name: true, price: true, isActive: true } })
          : Promise.resolve([]),
        productIds.length
          ? tx.barberProduct.findMany({ where: { id: { in: productIds }, barbershopId }, select: { id: true, name: true, price: true, isActive: true } })
          : Promise.resolve([]),
      ]);
      const serviceById = new Map(services.map((s) => [s.id, s]));
      const productById = new Map(products.map((p) => [p.id, p]));
      // Precio por barbero (idea 9): un servicio que no viene congelado de la
      // cita se cobra a lo que cobra el barbero que atiende. Sin barbero, sin
      // ajustes o sin la tabla: el del catálogo, como siempre.
      const ajustes =
        barber && serviceIds.length
          ? await cargarAjustes(tx, barbershopId, { serviceIds, barberIds: [barber.id] })
          : AJUSTES_VACIOS;

      const built: BuiltLine[] = lines.map((l, i) => {
        if (l.kind === "service") {
          const s = serviceById.get(l.id);
          if (!s) throw new BarberCajaError(404, "SERVICE_NOT_FOUND", `items[${i}]: servicio no encontrado`);
          const price = frozen.get(s.id);
          if (!price && !s.isActive) {
            throw new BarberCajaError(409, "SERVICE_INACTIVE", `"${s.name}" ya no está en el catálogo`);
          }
          return {
            kind: "service",
            serviceId: s.id,
            productId: null,
            description: s.name,
            qty: l.qty,
            unitPrice: price ?? D(precioConBarbero(s, barber?.id ?? null, ajustes) as Money | number),
          };
        }
        const p = productById.get(l.id);
        if (!p) throw new BarberCajaError(404, "PRODUCT_NOT_FOUND", `items[${i}]: producto no encontrado`);
        // Lo apartado se entrega a su precio congelado aunque el producto ya
        // se haya retirado del catálogo después.
        const frozenPrice = frozenProducts.get(p.id);
        if (!p.isActive && !frozenPrice) throw new BarberCajaError(409, "PRODUCT_INACTIVE", `"${p.name}" está retirado del catálogo`);
        return { kind: "product", serviceId: null, productId: p.id, description: p.name, qty: l.qty, unitPrice: frozenPrice ?? D(p.price) };
      });

      // 5. Canjes: lealtad y membresía cubren UNA línea de servicio cada uno.
      let membershipUsed: { id: string } | null = null;
      // Bono de estrellas: se decide AQUÍ, dentro de la transacción. El navegador
      // solo dice cuál; si alcanza, qué da y cuántas estrellas cuesta lo dice
      // el catálogo de la barbería.
      let bonus: StarBonus | null = null;
      if (bonusId !== null || loyaltyIdx !== null) {
        if (!client) throw new BarberCajaError(400, "LOYALTY_NEEDS_CLIENT", "Elige al cliente para canjear su bono");
        const catalog = await loadBonusCatalog(tx, barbershopId);
        if (!catalog.rule.enabled) {
          throw new BarberCajaError(409, "LOYALTY_DISABLED", "La tarjeta de estrellas está apagada en esta barbería");
        }
        // Sin id (pestaña de Caja de antes del despliegue): SOLO el premio de
        // siempre. Sin bonos propios es el de las columnas de la barbería; con
        // bonos (ronda 2, M1), la fila que nació de él y solo si sigue ACTIVA y
        // es un servicio gratis — nunca «el más barato» de otro tipo.
        if (bonusId !== null) {
          bonus = activeBonuses(catalog.bonuses).find((b) => b.id === bonusId) ?? null;
          if (!bonus) throw new BarberCajaError(404, "BONUS_NOT_FOUND", "Ese bono no existe o está inactivo");
        } else {
          bonus = catalog.legacy
            ? legacyBonus(catalog.rule)
            : activeBonuses(catalog.bonuses).find((b) => b.id === seededBonusId(barbershopId) && b.kind === "service") ?? null;
          if (!bonus) throw new BarberCajaError(400, "BONUS_REQUIRED", "Elige qué bono se aplica (vuelve a abrir Caja)");
        }
        // Candado sobre el cliente + recuento DENTRO de la transacción: dos
        // canjes simultáneos se ponen en fila y el segundo ya ve las estrellas
        // que consumió el primero.
        await tx.$queryRaw`
          SELECT "id" FROM "barber_clients"
          WHERE "id" = ${client.id} AND "barbershopId" = ${barbershopId}
          FOR UPDATE
        `;
        const stamps = (await refreshLoyalty(tx, barbershopId, [client.id])).get(client.id)?.count ?? 0;
        if (stamps < bonus.cost) {
          throw new BarberCajaError(409, "LOYALTY_NOT_ELIGIBLE", `El cliente tiene ${stamps} de ${bonus.cost} estrellas para «${bonus.name}»`, { stamps, threshold: bonus.cost });
        }
        if (bonus.kind === "service") {
          // Servicio fijo: si no dijeron qué línea, la primera de ese servicio.
          if (loyaltyIdx === null && bonus.serviceId) {
            const found = built.findIndex((b, i) => b.kind === "service" && b.serviceId === bonus!.serviceId && b.qty === 1 && i !== membershipIdx);
            loyaltyIdx = found >= 0 ? found : null;
          }
          if (loyaltyIdx === null) {
            throw new BarberCajaError(400, "BONUS_NEEDS_SERVICE", bonus.serviceName ? `Agrega «${bonus.serviceName}» al ticket para usar el bono` : "Elige el servicio que va gratis");
          }
          if (loyaltyIdx === membershipIdx) {
            throw new BarberCajaError(400, "INVALID_INPUT", "Una misma línea no puede canjearse por lealtad y membresía");
          }
          const target = built[loyaltyIdx];
          if (!target || target.kind !== "service") {
            throw new BarberCajaError(400, "INVALID_INPUT", "El canje de lealtad debe apuntar a un servicio del ticket");
          }
          if (bonus.serviceId && target.serviceId !== bonus.serviceId) {
            throw new BarberCajaError(400, "BONUS_WRONG_SERVICE", `El bono «${bonus.name}» es para «${bonus.serviceName ?? "otro servicio"}»`);
          }
          if (target.qty !== 1) throw new BarberCajaError(400, "INVALID_INPUT", "El premio de lealtad aplica a una línea de cantidad 1");
          target.commissionUnitPrice = target.unitPrice;
          target.unitPrice = ZERO;
          // El sufijo guarda cuántas estrellas costó ESTE canje: es lo que se
          // resta al recontar (y lo que vuelve si el ticket se cancela).
          target.description = `${target.description}${loyaltyLineSuffix(bonus.cost)}`;
        } else if (loyaltyIdx !== null) {
          throw new BarberCajaError(400, "INVALID_INPUT", "Ese bono no es un servicio gratis");
        }
      }
      if (membershipIdx !== null) {
        const target = built[membershipIdx];
        if (!target || target.kind !== "service") {
          throw new BarberCajaError(400, "INVALID_INPUT", "La membresía debe aplicarse a un servicio del ticket");
        }
        if (!client) throw new BarberCajaError(400, "MEMBERSHIP_NEEDS_CLIENT", "Elige al cliente para usar su membresía");
        // Aquí solo interesa la membresía; la regla de lealtad no decide nada.
        const lookup = toClientLookup(client, now, { enabled: false, threshold: LOYALTY_DEFAULT_THRESHOLD, reward: "" });
        if (!lookup.activeMembership) {
          throw new BarberCajaError(409, "MEMBERSHIP_NOT_ACTIVE", "El cliente no tiene una membresía activa con cupo");
        }
        if (target.qty !== 1) throw new BarberCajaError(400, "INVALID_INPUT", "La membresía cubre una línea de cantidad 1");
        target.commissionUnitPrice = target.unitPrice;
        target.unitPrice = ZERO;
        target.description = `${target.description}${MEMBERSHIP_SUFFIX}`;
        membershipUsed = { id: lookup.activeMembership.id };
      }

      // 5b. Bono de descuento (pesos o %) o de regalo: una línea propia con la
      //     marca de canje (nombre del bono + estrellas que costó). Va ANTES
      //     del descuento normal y nunca deja el ticket en negativo.
      if (bonus && bonus.kind !== "service") {
        const before = money(sumMoney(built.map(lineTotal)));
        let off = ZERO;
        if (bonus.kind === "amount") off = Prisma.Decimal.min(D(bonus.amount ?? 0), before);
        else if (bonus.kind === "percent") off = money(before.times(bonus.percent ?? 0).dividedBy(100));
        if (bonus.kind !== "other" && !off.gt(0)) {
          throw new BarberCajaError(400, "BONUS_NOTHING_TO_DISCOUNT", "No hay nada que descontar con ese bono");
        }
        built.push({
          kind: "bonus",
          serviceId: null,
          productId: null,
          description: loyaltyBonusLineDescription(bonus.kind === "other" ? "gift" : "discount", bonus.name, bonus.cost),
          qty: 1,
          unitPrice: off.negated(),
        });
      }

      // 5c. Cupón (ws6-t1 regalo, idea 16): el escrito en Caja o el que la
      //     cita apartó al reservar. Descuenta SOLO los servicios a los que
      //     aplica, va ANTES del descuento a mano y nunca deja el ticket en
      //     negativo. El cupón queda bloqueado: dos cobros no rebasan su tope.
      let couponPlan: SaleCouponPlan | null = null;
      if (couponCode || appointmentId) {
        if (await couponsReady(tx)) {
          couponPlan = await planCouponForSaleTx(tx, {
            barbershopId,
            manualCode: couponCode,
            appointmentId,
            clientId: client?.id ?? null,
            clientPhone: client?.phone ?? apptPhone,
            lines: built
              .filter((b) => b.kind === "service")
              .map((b) => ({ serviceId: b.serviceId, cents: Math.round(lineTotal(b).times(100).toNumber()) })),
            now,
          });
          if (couponPlan) {
            const left = money(sumMoney(built.map(lineTotal)));
            const off = Prisma.Decimal.min(couponPlan.discount, Prisma.Decimal.max(left, ZERO));
            couponPlan = { ...couponPlan, discount: money(off) };
            if (off.gt(0)) {
              built.push({ kind: "adjustment", serviceId: null, productId: null, description: couponLineDescription(couponPlan.code), qty: 1, unitPrice: off.negated() });
            } else if (couponCode) {
              throw new BarberCajaError(400, "COUPON_NOT_APPLICABLE", "Ese cupón no aplica a los servicios elegidos");
            } else {
              couponPlan = null;
            }
          }
        } else if (couponCode) {
          throw new BarberCajaError(409, "COUPONS_SQL_PENDING", "Falta activar los cupones (sql/barber_cupones.sql)");
        }
      }

      // 6. Descuento del ticket como línea de ajuste (negativa). En % se
      //    convierte a pesos AQUÍ, con el mismo redondeo único del módulo.
      const gross = sumMoney(built.map(lineTotal));
      const discount = discountPct !== null ? money(gross.times(discountPct).dividedBy(100)) : discountAmount;
      if (discount.gt(gross)) {
        throw new BarberCajaError(400, "DISCOUNT_TOO_BIG", "El descuento no puede superar el total de las líneas");
      }
      if (!discount.isZero()) {
        built.push({ kind: "adjustment", serviceId: null, productId: null, description: discountLineDescription(discountCommission), qty: 1, unitPrice: discount.negated() });
      }

      // 6b. Anticipo de la cita: crédito por lo ya cobrado al apartarla. Va
      //     DESPUÉS del descuento y nunca deja el ticket en negativo: si el
      //     anticipo es mayor que lo que queda por cobrar, se aplica hasta
      //     ese tope (y con $0 por cobrar no se aplica: sigue «sin aplicar»
      //     para que la barbería lo devuelva o lo retenga desde Anticipos).
      if (depositToApply) {
        const due = money(sumMoney(built.map(lineTotal)));
        const credit = Prisma.Decimal.min(depositToApply.amount, due);
        if (credit.gt(0)) {
          built.push({
            kind: "deposit",
            serviceId: null,
            productId: null,
            description: depositLineDescription(depositToApply.label),
            qty: 1,
            unitPrice: credit.negated(),
          });
        }
      }

      // 7. Totales — redondeo ÚNICO al final.
      const subtotal = money(sumMoney(built.map(lineTotal)));
      if (subtotal.isNegative()) throw new BarberCajaError(400, "INVALID_INPUT", "El subtotal no puede ser negativo");
      // 7b. Tarjeta de regalo (ws6-t1 regalo): paga una parte (o todo) de lo
      //     que se debe. El subtotal NO cambia (la venta cuenta hoy); el total
      //     es lo que paga el método: subtotal + propina − tarjeta.
      const due = money(subtotal.plus(tip));
      if (giftUse) {
        if (!(await giftCardsReady(tx))) {
          throw new BarberCajaError(409, "GIFT_CARDS_SQL_PENDING", "Falta activar las tarjetas de regalo (sql/barber_tarjetas_regalo.sql)");
        }
        if (giftUse.amount.gt(due)) {
          throw new BarberCajaError(400, "GIFT_CARD_TOO_MUCH", "La tarjeta de regalo no puede pagar más de lo que se cobra");
        }
      }
      const total = giftUse ? money(due.minus(giftUse.amount)) : due;

      // 8. Ticket + líneas.
      const created = await tx.barberSale.create({
        data: {
          barbershopId,
          appointmentId,
          clientId: client?.id ?? null,
          barberId: barber?.id ?? null,
          subtotal,
          tip: money(tip),
          total,
          paymentMethod,
          cashSessionId: session.id,
          soldByUserId: ctx.barberUserId,
          // m6 (ws6-t5): la membresía que cubrió el corte queda marcada en el
          // ticket; al cancelarlo, el corte vuelve a ESA y no a otra.
          notes: membershipUsed ? [notes, membershipUseLine(membershipUsed.id)].filter(Boolean).join("\n") : notes,
          createdAt: now,
          items: {
            create: built.map((b) => ({
              serviceId: b.serviceId,
              productId: b.productId,
              description: b.description,
              qty: b.qty,
              unitPrice: money(b.unitPrice),
            })),
          },
        },
        select: { id: true },
      });

      // 8b. Saldo de la tarjeta de regalo: candado, vigencia y saldo; si algo
      //     falla, el ticket de arriba se deshace con todo lo demás.
      if (giftUse) {
        await useGiftCardTx(tx, { barbershopId, code: giftUse.code, amount: giftUse.amount, saleId: created.id, userId: ctx.barberUserId, now });
      }

      // 8c. Uso del cupón, ligado al ticket (o la reserva de la cita que pasa a cobrada).
      if (couponPlan) {
        await recordCouponUseTx(tx, {
          barbershopId,
          plan: couponPlan,
          saleId: created.id,
          clientId: client?.id ?? null,
          clientPhone: client?.phone ?? apptPhone,
          appointmentId,
          now,
        });
      }

      // 9. Stock: cada producto vendido descuenta (guarda anti-negativo) y
      //    deja su movimiento SALE en esta misma transacción.
      for (const b of built) {
        if (b.kind !== "product" || !b.productId) continue;
        await applyStockDelta(tx, {
          barbershopId,
          productId: b.productId,
          delta: -b.qty,
          type: "SALE",
          reason: order ? `Venta · pedido ${order.folio}` : "Venta",
          saleId: created.id,
          userId: ctx.barberUserId,
          requireActive: !frozenProducts.has(b.productId),
        });
      }

      // 10. Comisión: una entrada por venta con barbero, base SIN propina.
      if (barber) {
        const policy = await getCommissionPolicy(barbershopId);
        // El crédito del anticipo NO entra: el barbero hizo el servicio
        // completo y comisiona sobre él, se haya apartado con anticipo o no.
        const commissionLines: CommissionLine[] = built
          .filter((b) => b.kind !== "deposit" && (b.kind !== "bonus" || BONUS_DISCOUNT_REDUCES_COMMISSION))
          .map((b) => ({ ...b, kind: (b.kind === "bonus" ? "adjustment" : b.kind) as CommissionLine["kind"] }))
          // Corte cubierto por membresía o gratis por lealtad (decisión de
          // Rafael, 14-nov-2026): SÍ comisiona, sobre el precio normal del
          // servicio. Solo cambia la base de comisión; la línea del ticket y
          // el ingreso de la barbería siguen en $0.
          // El cupón (idea 16) solo descuenta servicios: con % de productos
          // (idea 25) baja solo la base de servicios.
          // El descuento del ticket (M1): «Sobre el precio final» se reparte por
          // el peso de lo COBRADO (un corte cubierto, cobrado en $0, no absorbe
          // descuento); «No afecta al barbero» no baja ninguna base.
          .map((b) => ({
            kind: b.kind,
            qty: b.qty,
            unitPrice: b.commissionUnitPrice ?? b.unitPrice,
            chargedUnitPrice: b.unitPrice,
            servicesOnly: b.kind === "adjustment" && isCouponLine(b.description),
            shopAbsorbs: b.kind === "adjustment" && ticketDiscountModeOf(b.description) === "SHOP_ABSORBS",
          }));
        // % de productos aparte (ws6-t5 · idea 25): solo con su SQL pegado y
        // cobrando por Comisión. Vacío (null) = como hoy.
        const productCommissionPct =
          barber.commissionType === "COMMISSION" && (await productCommissionReady(tx))
            ? (await loadProductPcts(tx, [barber.id])).get(barber.id) ?? null
            : null;
        const result = computeCommissionSplit({ ...barber, productCommissionPct }, commissionLines, policy);
        const entry = await tx.barberCommissionEntry.create({
          data: {
            barbershopId,
            barberId: barber.id,
            saleId: created.id,
            appointmentId,
            base: result.base,
            pct: result.pct,
            amount: result.amount,
            periodKey: periodKeyFor(now, tz),
            createdAt: now,
          },
          select: { id: true },
        });
        // amount ya es el TOTAL; esto solo guarda el desglose para enseñarlo.
        if (result.product) await saveEntryProductPart(tx, entry.id, result.product);
      }

      // 11. Canjes: cupo de la membresía.
      if (membershipUsed) {
        await tx.barberClientMembership.updateMany({
          where: { id: membershipUsed.id, barbershopId },
          data: { cutsUsed: { increment: 1 } },
        });
      }

      // 11b. Nota «Por cobrar»: queda cobrada por ESTE ticket, en la misma
      //      transacción. Dos cobros de la misma nota: el segundo espera la
      //      fila, ya no la ve abierta y se deshace entero (ticket incluido).
      if (draftId) {
        if (!(await saleDraftsReady(tx))) {
          throw new BarberCajaError(409, "DRAFTS_SQL_PENDING", "Falta aplicar sql/barber_por_cobrar.sql");
        }
        const marked = await markSaleDraftChargedTx(tx, {
          draftId,
          barbershopId,
          clientId: client?.id ?? null,
          saleId: created.id,
          userId: ctx.barberUserId,
          appointmentId,
          version: draftVersion,
        });
        if (!marked) {
          // Sigue abierta pero ya no es la que se cargó: cambió mientras se cobraba.
          if (draftVersion && (await saleDraftStillOpenTx(tx, { draftId, barbershopId }))) {
            throw new BarberCajaError(
              409,
              "DRAFT_CHANGED",
              "Mientras cobrabas cambiaron los productos de la visita. Cierra el cobro y vuelve a abrirlo.",
            );
          }
          throw new BarberCajaError(409, "DRAFT_NOT_OPEN", "Esa nota ya se cobró o se descartó");
        }
      }

      // 11c. Pedido de la tienda: entregado por ESTE ticket, en la misma
      //      transacción (el candado de arriba ya lo tiene en fila).
      if (order) {
        const picked = await markOrderPickedUpTx(tx, { orderId: order.id, barbershopId, saleId: created.id });
        if (!picked) throw new BarberCajaError(409, "ORDER_NOT_OPEN", "Ese pedido ya se entregó, se canceló o venció");
      }

      // 12. Lealtad: se RECUENTAN los sellos del cliente con este ticket ya
      //     escrito (suma la visita de mostrador, resta lo canjeado) y se
      //     refresca la caché en esta misma transacción. La caja, la ficha y
      //     «mi cuenta» ven el dato nuevo en cuanto el cobro termina.
      if (client) await refreshLoyalty(tx, barbershopId, [client.id]);

      return tx.barberSale.findUniqueOrThrow({ where: { id: created.id }, include: saleInclude });
    },
    { maxWait: 5000, timeout: 15000 },
  );

  return trasCorte ? { ...toSaleRow(sale), newSessionAfterCut: (trasCorte as Date).toISOString() } : toSaleRow(sale);
}

// ── Cancelación ─────────────────────────────────────────────────────────

/** Quién cancela (para la marca del ticket y el movimiento de stock). */
export interface CancelActor {
  barbershopId: string;
  userId: string;
  userName: string;
  /** Zona de la barbería (hora de la corrección, y qué automático es «de otro día»). */
  tz: string;
  /** Puede corregir tickets de turnos que se cerraron solos (correccion-core.ts). Por omisión, no. */
  puedeCorregir?: boolean;
}

function actorDe(ctx: BarberContext): CancelActor {
  return {
    barbershopId: ctx.barbershopId,
    userId: ctx.barberUserId,
    userName: `${ctx.user.firstName} ${ctx.user.lastName}`.trim(),
    tz: ctx.barbershop.timezone || DEFAULT_BARBER_TZ,
    puedeCorregir: puedeCorregirCerrados({ role: ctx.role, verComo: ctx.verComo }),
  };
}

type TurnoDelTicket =
  | { estado: "abierto"; mensaje?: undefined; session?: undefined }
  | { estado: "cerrado"; mensaje?: string; session?: undefined }
  | { estado: "corregir"; mensaje?: undefined; session: SessionWithUsers };

/**
 * El turno de un ticket que se va a cancelar o cambiar, ya bloqueado:
 *   abierto  → FOR SHARE (un cierre en curso espera), como siempre;
 *   corregir → se cerró SOLO, hace ≤ 7 días, y lo pide el dueño: FOR UPDATE,
 *              porque su «esperado» se va a recalcular (dos correcciones a la
 *              vez se forman);
 *   cerrado  → no se toca. Un automático de otro día que siga abierto cuenta
 *              como cerrado: corregirlo es cosa del dueño.
 */
async function lockTurnoDelTicketTx(tx: Tx, actor: CancelActor, sessionId: string, now: Date): Promise<TurnoDelTicket> {
  const { barbershopId } = actor;
  const read = () => tx.barberCashSession.findFirst({ where: { id: sessionId, barbershopId }, include: sessionInclude });
  const visto = await read();
  if (!visto) return { estado: "cerrado" };
  if (visto.closedAt === null) {
    if (isAutoOfAnotherDay(visto, actor.tz, now)) return { estado: "cerrado", mensaje: CORRECTION_MESSAGES.soloDueno };
    return (await lockSessionIfOpen(tx, barbershopId, sessionId)) ? { estado: "abierto" } : { estado: "cerrado" };
  }
  const corregible = turnoCorregible(visto, now);
  if (corregible === "no") return { estado: "cerrado" };
  if (corregible === "vencido") return { estado: "cerrado", mensaje: CORRECTION_MESSAGES.vencido };
  if (actor.puedeCorregir !== true) return { estado: "cerrado", mensaje: CORRECTION_MESSAGES.soloDueno };
  // Ya está cerrado y un turno no se reabre: el candado directo basta (sin
  // pasar por FOR SHARE, para que dos correcciones no se traben al subirlo).
  await tx.$queryRaw`
    SELECT "id" FROM "barber_cash_sessions"
    WHERE "id" = ${sessionId} AND "barbershopId" = ${barbershopId} FOR UPDATE`;
  const session = await read();
  return session ? { estado: "corregir", session } : { estado: "cerrado" };
}

/** Recalcula el «esperado» del turno corregido y deja escrito quién, cuándo, qué y por qué. */
async function anotarCorreccionTx(
  tx: Tx,
  actor: CancelActor,
  session: SessionWithUsers,
  now: Date,
  c: Pick<Correccion, "ticket" | "accion" | "motivo">,
): Promise<void> {
  const { barbershopId } = actor;
  const esperado = money((await summarizeSession(barbershopId, session, tx)).expectedCash);
  const p = zonedParts(now, actor.tz);
  const dos = (n: number) => String(n).padStart(2, "0");
  const linea = lineaDeCorreccion({
    ...c,
    cuando: `${dos(p.d)}/${dos(p.m)}/${p.y} ${dos(p.h)}:${dos(p.min)}`,
    quien: actor.userName || "Dueño",
    esperadoAntes: money(session.expectedAmount ?? ZERO).toFixed(2),
    esperadoDespues: esperado.toFixed(2),
  });
  await tx.barberCashSession.updateMany({
    where: { id: session.id, barbershopId },
    data: { expectedAmount: esperado, notes: [session.notes, linea].filter(Boolean).join("\n") },
  });
}

/**
 * Deshace lo que vendió un ticket de MEMBRESÍA. Solo si la membresía sigue
 * exactamente como la dejó ese ticket: sin cortes usados y sin otra
 * renovación encima. Si no, se niega con un mensaje que dice qué cancelar
 * primero — jamás se deja una membresía activa sin su dinero en el corte.
 */
async function revertMembershipTicketTx(
  tx: Tx,
  barbershopId: string,
  tag: Extract<BarberSaleTag, { k: "membership" }>,
): Promise<void> {
  // Candado de fila: nadie consume un corte ni renueva mientras se revierte.
  await tx.$queryRaw`
    SELECT "id" FROM "barber_client_memberships"
    WHERE "id" = ${tag.cm} AND "barbershopId" = ${barbershopId}
    FOR UPDATE
  `;
  const row = await tx.barberClientMembership.findFirst({
    where: { id: tag.cm, barbershopId },
    select: { id: true, endAt: true, cutsUsed: true, stripeSubscriptionId: true },
  });
  if (!row) return; // la membresía ya no existe: solo queda cancelar el dinero
  if (row.stripeSubscriptionId) {
    throw new BarberCajaError(
      409,
      "MEMBERSHIP_CHANGED",
      "Esta membresía ya se cobra sola con tarjeta; este ticket ya no se puede cancelar.",
    );
  }
  if (row.endAt.toISOString() !== tag.end) {
    throw new BarberCajaError(
      409,
      "MEMBERSHIP_CHANGED",
      "Esta membresía se renovó o cambió después de este ticket. Cancela primero el ticket más reciente de esa membresía.",
    );
  }
  if (row.cutsUsed > 0) {
    throw new BarberCajaError(
      409,
      "MEMBERSHIP_IN_USE",
      `Con esta membresía ya se ${row.cutsUsed === 1 ? "cubrió 1 corte" : `cubrieron ${row.cutsUsed} cortes`}. Cancela primero ${row.cutsUsed === 1 ? "ese ticket" : "esos tickets"}.`,
      { cutsUsed: row.cutsUsed },
    );
  }

  // Venta, o renovación anticipada que agregó un periodo propio (D1): se
  // cancela ESA fila; el periodo vigente queda como estaba.
  if (tag.op === "sell" || tag.op === "extend") {
    await tx.barberClientMembership.updateMany({
      where: { id: row.id, barbershopId },
      data: { status: "CANCELLED" },
    });
    return;
  }
  // Renovación: vuelve a como estaba antes de renovar.
  const prev = tag.prev!;
  await tx.barberClientMembership.updateMany({
    where: { id: row.id, barbershopId },
    data: {
      startAt: new Date(prev.start),
      endAt: new Date(prev.end),
      cutsUsed: prev.cuts,
      status: prev.status as Prisma.BarberClientMembershipUpdateManyMutationInput["status"],
      paymentMethod: prev.method as BarberPaymentMethod,
    },
  });
}

/**
 * Deshace el anticipo que cobró un ticket de ANTICIPO. Si ese anticipo ya
 * se descontó en el ticket de la cita, se niega: primero hay que cancelar
 * ese ticket (así el dinero nunca queda contado dos veces ni cero veces).
 */
async function revertDepositTicketTx(
  tx: Tx,
  barbershopId: string,
  tag: Extract<BarberSaleTag, { k: "deposit" }>,
): Promise<void> {
  if (!(await lockAppointmentTx(tx, barbershopId, tag.appt))) return; // la cita ya no existe
  const appt = await tx.barberAppointment.findFirst({
    where: { id: tag.appt, barbershopId },
    select: {
      id: true,
      depositStatus: true,
      sales: { select: { notes: true, items: { select: { description: true } } } },
    },
  });
  if (!appt) return;
  const applied = appt.sales.some(
    (x) => !isSaleCancelled(x) && x.items.some((it) => it.description.startsWith(BARBER_DEPOSIT_LINE_PREFIX)),
  );
  if (applied) {
    throw new BarberCajaError(
      409,
      "DEPOSIT_APPLIED",
      "Ese anticipo ya se descontó al cobrar la cita. Cancela primero el ticket de la cita.",
    );
  }
  if (appt.depositStatus === "FORFEITED" || appt.depositStatus === "REFUNDED") {
    throw new BarberCajaError(
      409,
      "DEPOSIT_CLOSED",
      appt.depositStatus === "FORFEITED"
        ? "Ese anticipo ya se retuvo (el cliente no llegó): su ticket se queda como está."
        : "Ese anticipo ya se devolvió (la devolución tiene su propio ticket): este ticket se queda como está.",
    );
  }
  await tx.barberAppointment.updateMany({
    where: { id: appt.id, barbershopId },
    data: { depositAmount: null, depositStatus: null },
  });
}

/**
 * Deshace una DEVOLUCIÓN de anticipo (se canceló su ticket negativo, con el
 * turno aún abierto): el dinero vuelve a contar en el corte y el anticipo de
 * la cita vuelve a «pagado», como estaba antes de devolverlo.
 */
async function revertRefundTicketTx(
  tx: Tx,
  barbershopId: string,
  tag: Extract<BarberSaleTag, { k: "refund" }>,
): Promise<void> {
  if (!(await lockAppointmentTx(tx, barbershopId, tag.appt))) return; // la cita ya no existe
  await tx.barberAppointment.updateMany({
    where: { id: tag.appt, barbershopId, depositStatus: "REFUNDED" },
    data: { depositStatus: "PAID" },
  });
}

/**
 * Cancelación DENTRO de una transacción ajena (la usa cancelSale y la
 * devolución de un anticipo). No revisa permisos: eso es de quien llama.
 */
export async function cancelSaleTx(
  tx: Tx,
  actor: CancelActor,
  saleId: string,
  reason: string,
  now: Date,
): Promise<void> {
  const barbershopId = actor.barbershopId;
  // Candado del ticket: dos cancelaciones simultáneas no devuelven el stock
  // (ni revierten la membresía) dos veces — la segunda ya lo ve cancelado.
  await tx.$queryRaw`
    SELECT "id" FROM "barber_sales"
    WHERE "id" = ${saleId} AND "barbershopId" = ${barbershopId}
    FOR UPDATE
  `;
  const s = await tx.barberSale.findFirst({
    where: { id: saleId, barbershopId },
    include: {
      items: true,
      cashSession: { select: { closedAt: true } },
      commissionEntries: { select: { id: true, paidAt: true } },
    },
  });
  if (!s) throw new BarberCajaError(404, "SALE_NOT_FOUND", "Ticket no encontrado");
  if (isSaleCancelled(s)) throw new BarberCajaError(409, "ALREADY_CANCELLED", "Ese ticket ya está cancelado");
  // El turno, bloqueado (revisión ws6-t8, M2): si un cierre está en curso (FOR
  // UPDATE), esta cancelación espera y luego ya lo ve cerrado; así no se cuela
  // en un corte que congeló el esperado con el ticket dentro.
  const turno = s.cashSessionId ? await lockTurnoDelTicketTx(tx, actor, s.cashSessionId, now) : null;
  if (turno && turno.estado === "cerrado") {
    throw new BarberCajaError(
      409,
      "SESSION_CLOSED",
      turno.mensaje ?? "El turno de ese ticket ya se cerró. Registra la corrección en un turno nuevo con una nota.",
    );
  }
  if (s.commissionEntries.some((e) => e.paidAt)) {
    throw new BarberCajaError(409, "COMMISSION_PAID", "La comisión de ese ticket ya se pagó; ajústala en el siguiente periodo");
  }

  // Ticket de mostrador: deshace la membresía o el anticipo que vendió.
  const tag = parseSaleTag(s.notes);
  if (tag?.k === "membership") await revertMembershipTicketTx(tx, barbershopId, tag);
  if (tag?.k === "deposit") await revertDepositTicketTx(tx, barbershopId, tag);
  if (tag?.k === "refund") await revertRefundTicketTx(tx, barbershopId, tag);
  // Venta de tarjeta de regalo: solo si nunca se usó (y la tarjeta queda cancelada).
  if (tag?.k === "giftcard") await cancelGiftCardOfSaleTx(tx, { barbershopId, giftCardId: tag.gc, userId: actor.userId, now });
  // Ticket que pagó con tarjeta de regalo: el saldo vuelve a la tarjeta.
  if (!tag) await restoreGiftCardUsesOfSaleTx(tx, { barbershopId, saleId: s.id, userId: actor.userId, now });
  // Ticket con cupón (ws6-t1 regalo): el uso deja de contar (vuelve a apartado si era de una reserva).
  if (!tag) await releaseCouponOfSaleTx(tx, { barbershopId, saleId: s.id });

  // Ticket de una cita: se bloquea la cita para que el anticipo que este
  // ticket traía aplicado no lo tome otro cobro a medias. Al borrarse las
  // líneas, el anticipo vuelve solo a «sin aplicar».
  if (s.appointmentId) await lockAppointmentTx(tx, barbershopId, s.appointmentId);

  // Stock de vuelta, con su RETURN ligado al ticket.
  for (const it of s.items) {
    if (!it.productId) continue;
    await applyStockDelta(tx, {
      barbershopId,
      productId: it.productId,
      delta: it.qty,
      type: "RETURN",
      reason: "Cancelación de ticket",
      saleId: s.id,
      userId: actor.userId,
    });
  }

  // Canjes restituidos (un ticket de mostrador nunca trae canjes). Los
  // sellos de lealtad no se «devuelven» a mano: al borrarse las líneas el
  // canje deja de existir y el recuento de abajo los regresa solos.
  if (s.clientId && !tag) {
    if (s.items.some((it) => it.description.endsWith(MEMBERSHIP_SUFFIX))) {
      // m6 (ws6-t5): el corte vuelve a la membresía que USÓ el ticket (marca
      // en las notas). Sin marca (tickets de antes), la regla de siempre: la
      // del cliente con cortes usados que se tocó más recientemente.
      const usada = parseMembershipUse(s.notes);
      const m = usada
        ? await tx.barberClientMembership.findFirst({
            where: { id: usada, clientId: s.clientId, barbershopId, cutsUsed: { gt: 0 } },
            select: { id: true },
          })
        : await tx.barberClientMembership.findFirst({
            where: { clientId: s.clientId, barbershopId, cutsUsed: { gt: 0 } },
            orderBy: { updatedAt: "desc" },
            select: { id: true },
          });
      if (m) {
        await tx.barberClientMembership.updateMany({ where: { id: m.id, barbershopId }, data: { cutsUsed: { decrement: 1 } } });
      }
    }
  }

  await tx.barberCommissionEntry.deleteMany({ where: { saleId: s.id, barbershopId } });
  await tx.barberSaleItem.deleteMany({ where: { saleId: s.id } });

  const original = `${itemsSummaryOf(s.items)} · subtotal ${money(s.subtotal).toFixed(2)} · propina ${money(s.tip).toFixed(2)} · total ${money(s.total).toFixed(2)} (${s.paymentMethod})`;
  const marker = `${CANCELLED_MARK} ${now.toISOString()} · ${actor.userName} · ${reason} · Original: ${original}`;

  await tx.barberSale.update({
    where: { id: s.id },
    data: {
      subtotal: ZERO,
      tip: ZERO,
      total: ZERO,
      notes: s.notes ? `${marker}\n${s.notes}` : marker,
    },
  });

  // Nota «Por cobrar» (ronda 2, M1): si este ticket la saldó, vuelve a quedar
  // pendiente —para cobrarse otra vez o descartarse—, como todo lo demás que
  // el ticket se llevó. Misma transacción que la cancelación.
  await reopenSaleDraftOfCancelledSaleTx(tx, { saleId: s.id, barbershopId, userId: actor.userId });

  // Pedido de la tienda que este ticket entregó: vuelve a «Listo para
  // recoger» (o a «Pagado en línea»). Las piezas regresan arriba con RETURN.
  await reopenOrderOfCancelledSaleTx(tx, { saleId: s.id, barbershopId });

  // Lealtad: con el ticket ya cancelado se recuentan los sellos del cliente
  // (deja de contar la visita de mostrador y vuelve lo que se había canjeado).
  if (s.clientId) await refreshLoyalty(tx, barbershopId, [s.clientId]);

  if (turno?.estado === "corregir") {
    await anotarCorreccionTx(tx, actor, turno.session, now, {
      ticket: { folio: ticketShortId(s.id), que: itemsSummaryOf(s.items), total: money(s.total).toFixed(2), metodo: s.paymentMethod },
      accion: { k: "cancelar" },
      motivo: reason,
    });
  }
}

/**
 * Soft-cancel del ticket (ver cabecera). Requisitos: cash.manage, ticket de
 * ESTA barbería, aún no cancelado, su turno sigue ABIERTO (o se cerró solo y lo
 * corrige el dueño: ver correccion-core.ts) y ninguna entrada
 * de comisión del ticket está pagada. Devuelve stock (RETURN), borra líneas
 * y comisión, restituye sellos/cupo y deja la marca con quién/cuándo/motivo.
 * Si es un ticket de mostrador, además revierte la membresía (venta →
 * cancelada; renovación → como estaba) o el anticipo (vuelve a «sin
 * anticipo»). Si es el ticket de una cita con anticipo aplicado, el anticipo
 * vuelve a «sin aplicar».
 */
export async function cancelSale(
  ctx: BarberContext,
  saleId: string,
  input: { reason?: unknown } = {},
  now: Date = new Date(),
): Promise<SaleRow> {
  assertBarberPermission(ctx, "cash.manage");
  const barbershopId = ctx.barbershopId;
  const reason = cleanNotes(input.reason, 300);
  if (!reason) throw new BarberCajaError(400, "INVALID_INPUT", "Indica el motivo de la cancelación");

  await cerrarAutomaticoViejo(ctx, now);
  const sale = await prisma.$transaction(
    async (tx) => {
      await cancelSaleTx(
        tx,
        actorDe(ctx),
        saleId,
        reason,
        now,
      );
      return tx.barberSale.findUniqueOrThrow({ where: { id: saleId }, include: saleInclude });
    },
    { maxWait: 5000, timeout: 15000 },
  );
  return toSaleRow(sale);
}

/**
 * «Cambiar método de pago» de un ticket YA COBRADO (lógica L2, ronda 2).
 * Requisitos: cash.manage, ticket de ESTA barbería, no cancelado, cobrado en
 * el mostrador (no STRIPE) y su turno sigue ABIERTO (o se cerró solo y lo
 * corrige el dueño, con motivo: ver correccion-core.ts). Deja la bitácora (quién, cuándo, de qué a qué) al final de las
 * notas; el corte por método y el esperado en efectivo se recalculan solos
 * porque salen de `paymentMethod`. Si el ticket vendió/renovó una membresía,
 * el periodo que pagó se corrige igual (la tarjeta enseña ese método).
 */
export async function changeSalePaymentMethod(
  ctx: BarberContext,
  saleId: string,
  input: { paymentMethod?: unknown; reason?: unknown } = {},
  now: Date = new Date(),
): Promise<SaleRow> {
  assertBarberPermission(ctx, "cash.manage");
  const barbershopId = ctx.barbershopId;
  const reason = cleanNotes(input.reason, 300);
  const actor = actorDe(ctx);
  await cerrarAutomaticoViejo(ctx, now);
  const sale = await prisma.$transaction(
    async (tx) => {
      // Candado del ticket: no se cruza con una cancelación ni con otro cambio.
      await tx.$queryRaw`
        SELECT "id" FROM "barber_sales"
        WHERE "id" = ${saleId} AND "barbershopId" = ${barbershopId}
        FOR UPDATE
      `;
      const s = await tx.barberSale.findFirst({
        where: { id: saleId, barbershopId },
        select: {
          id: true,
          notes: true,
          paymentMethod: true,
          total: true,
          cashSessionId: true,
          cashSession: { select: { closedAt: true } },
          items: { orderBy: { id: "asc" }, select: { description: true, qty: true } },
        },
      });
      if (!s) throw new BarberCajaError(404, "SALE_NOT_FOUND", "Ticket no encontrado");
      // Mismo candado del turno que el cobro (M2): un cierre en curso espera a
      // este cambio, o este cambio espera al cierre y lo encuentra cerrado.
      const turno = s.cashSessionId ? await lockTurnoDelTicketTx(tx, actor, s.cashSessionId, now) : null;
      const blocker = methodChangeBlocker({
        current: s.paymentMethod,
        next: input.paymentMethod,
        cancelled: isSaleCancelled(s),
        hasSession: Boolean(s.cashSessionId && s.cashSession),
        sessionClosed: turno?.estado === "cerrado",
      });
      if (blocker) {
        const m = METHOD_CHANGE_MESSAGES[blocker];
        throw new BarberCajaError(m.status, blocker, (blocker === "SESSION_CLOSED" && turno?.estado === "cerrado" && turno.mensaje) || m.message);
      }
      if (turno?.estado === "corregir" && !reason) {
        throw new BarberCajaError(400, "REASON_REQUIRED", "Escribe el motivo de la corrección: queda en el corte de ese turno.");
      }
      const next = input.paymentMethod as BarberPaymentMethod;
      await tx.barberSale.update({
        where: { id: s.id },
        data: {
          paymentMethod: next,
          notes: appendMethodChange(s.notes, { at: now.toISOString(), by: actor.userName, from: s.paymentMethod, to: next, ...(reason ? { why: unaLinea(reason) } : {}) }),
        },
      });
      const tag = parseSaleTag(s.notes);
      if (tag?.k === "membership") {
        await tx.barberClientMembership.updateMany({ where: { id: tag.cm, barbershopId }, data: { paymentMethod: next } });
      }
      if (turno?.estado === "corregir") {
        await anotarCorreccionTx(tx, actor, turno.session, now, {
          ticket: { folio: ticketShortId(s.id), que: itemsSummaryOf(s.items), total: money(s.total).toFixed(2), metodo: s.paymentMethod },
          accion: { k: "metodo", a: next },
          motivo: reason ?? "",
        });
      }
      return tx.barberSale.findUniqueOrThrow({ where: { id: s.id }, include: saleInclude });
    },
    { maxWait: 5000, timeout: 15000 },
  );
  return toSaleRow(sale);
}

// ── Lectura de tickets ──────────────────────────────────────────────────

export async function getSaleDetail(ctx: BarberContext, saleId: string): Promise<SaleDetail | null> {
  assertBarberPermission(ctx, "cash.view");
  const s = await prisma.barberSale.findFirst({ where: { id: saleId, barbershopId: ctx.barbershopId }, include: saleInclude });
  if (!s) return null;
  const row = toSaleRow(s);
  const gross = sumMoney(row.items.filter((it) => it.unitPrice >= 0).map((it) => D(it.unitPrice).times(it.qty)));
  const negative = row.items.filter((it) => it.unitPrice < 0);
  // Ni el anticipo aplicado ni la devolución de un anticipo son un descuento
  // (la misma regla que usa el resumen de caja).
  const discount = discountFromItems(row.items);
  const depositApplied = sumMoney(negative.filter((it) => isDepositLine(it.description)).map((it) => D(it.unitPrice).times(it.qty))).abs();
  const shop = ctx.barbershop;
  // Tarjetas de regalo (ws6-t1 regalo): con cuál se pagó, o cuál se vendió.
  const tag = parseSaleTag(s.notes);
  const giftCardsUsed = row.giftCardPaid > 0 ? (await giftCardUsesOfSale(prisma, ctx.barbershopId, s.id)).map((u) => ({ code: u.code, amount: toNum(u.net) })) : [];
  let giftCardSold: SaleDetail["giftCardSold"] = null;
  if (tag?.k === "giftcard" && (await giftCardsReady(prisma))) {
    const rows = await prisma.$queryRaw<Array<{ id: string; code: string; amount: Prisma.Decimal; expiresAt: Date | null; recipientName: string | null; message: string | null }>>`
      SELECT "id", "code", "amount", "expiresAt", "recipientName", "message" FROM "barber_gift_cards"
      WHERE "id" = ${tag.gc} AND "barbershopId" = ${ctx.barbershopId}
    `;
    const g = rows[0];
    if (g) {
      giftCardSold = { id: g.id, code: g.code, amount: toNum(g.amount), expiresAt: g.expiresAt ? g.expiresAt.toISOString() : null, recipientName: g.recipientName, message: g.message };
    }
  }
  return {
    ...row,
    shop: {
      name: shop.name,
      address: shop.address,
      city: shop.city,
      state: shop.state,
      phone: shop.phone,
      logoUrl: shop.logoUrl,
      timezone: shop.timezone || DEFAULT_BARBER_TZ,
    },
    grossItems: toNum(gross),
    discount: toNum(discount),
    depositApplied: toNum(depositApplied),
    giftCardsUsed,
    giftCardSold,
  };
}

export async function listSales(
  ctx: BarberContext,
  opts: { sessionId?: string | null; limit?: number } = {},
): Promise<SaleRow[]> {
  assertBarberPermission(ctx, "cash.view");
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const rows = await prisma.barberSale.findMany({
    where: { barbershopId: ctx.barbershopId, ...(opts.sessionId ? { cashSessionId: opts.sessionId } : {}) },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: saleInclude,
  });
  return conEliminados(prisma, ctx.barbershopId, rows.map(toSaleRow));
}
