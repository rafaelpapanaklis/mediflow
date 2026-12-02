import "server-only";
import Stripe from "stripe";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { BarberContext } from "@/lib/barber-auth";
import { clearBarberPlanConfigCache, getBarberPlans } from "@/lib/barber/plans";
import {
  barberPlanRank,
  isBarberPlanId,
  isBarbershopSubscriptionActive,
  type BarberPlanId,
  type BarberResolvedPlan,
} from "@/lib/barber/plan-shared";
import {
  barberiaVencida,
  esFacturaBarber,
  estadoEfectivo,
  planPermitidoParaReactivar,
  suspendidaTrasPagar,
  facturaCustomerId,
  facturaShopIdDeclarado,
  facturaSubscriptionId,
  leerCobroDeFactura,
  terminosDeSuscripcion,
  type BarberCobro,
  type BarberLedger,
  type BarberSuscripcionTerminos,
  type InvoiceLike,
} from "@/lib/barber/cobros-core";
import {
  CODIGO_IVA_NO_CONFIGURADO,
  IVA_TASA_PCT,
  desgloseConIva,
  ivaParaCobro,
  type DesgloseIva,
} from "@/lib/billing/iva-cobro";
import {
  guardarCobroBarber,
  guardarTerminosBarber,
  leerRegistroBarber,
  type ResultadoCobro,
} from "@/lib/barber/cobros";
// Medición de anuncios (ws6-t2): marca de primera contratación, señales del
// navegador para el Purchase de Meta y el primer pago que mide el navegador.
import { sha256 } from "@/lib/analytics/meta-capi";
import { normalizarCorreoGoogle } from "@/lib/gtag";
import {
  BARBER_PRIMERA_METADATA,
  compraParaNavegador,
  decidirCompraBarber,
  type CompraBarberNavegador,
  type SesionCompraBarber,
} from "@/lib/barber/medicion-core";
import { metadataMedicionDeLaPeticion, navegadorPuedeMedirCompra } from "@/lib/barber/medicion-servidor";

/**
 * DaleControl BARBER — cobro de la suscripción de la BARBERÍA a DaleControl.
 *
 * Frontera: aquí se cobra a la barbería por usar el producto. Las membresías
 * y anticipos del cliente final son de src/lib/barber/payments.ts (T4) y NO
 * pasan por aquí. Dos webhooks, dos secretos, tipos de evento disjuntos:
 *   · ESTE módulo escucha  checkout.session.*  y  customer.subscription.*
 *   · T4 escucha            payment_intent.*   y los de sus membresías
 * y además todo objeto nuestro lleva metadata.dc_vertical = "barber" y las
 * sesiones metadata.dc_kind = "barber-subscription": aunque el mismo evento
 * llegue a otro endpoint, nadie procesa lo ajeno.
 *
 * AISLAMIENTO DEL DENTAL (Stripe LIVE, sin entorno de prueba):
 *   · Cliente Stripe PROPIO: nunca se importa src/lib/stripe.ts. La LLAVE
 *     cae en cascada, con la misma regla que payments.ts:
 *       BARBER_STRIPE_SECRET_KEY || STRIPE_SECRET_KEY
 *     Hoy es la misma cuenta de Stripe que el dental, así que compartir la
 *     llave no mezcla nada: el aislamiento lo dan la marca dc_vertical, el
 *     lookup_key propio y el portal propio (abajo), no el nombre de la
 *     variable. La propia gana si existe, por si el vertical algún día vive
 *     en su propia cuenta.
 *   · El SECRETO del webhook (BARBER_STRIPE_WEBHOOK_SECRET) NO cae a nada:
 *     Stripe firma cada endpoint con un whsec_ distinto y el del dental
 *     jamás validaría una firma dirigida a /api/barber/stripe/webhook.
 *   · Productos y precios PROPIOS, etiquetados metadata.dc_vertical="barber"
 *     y con lookup_key "dcbarber_<plan>_<intervalo>_<centavos>". Un precio
 *     guardado en la tabla que NO tenga esa marca se descarta y se crea el
 *     nuestro: jamás se reutiliza un precio del dental.
 *   · Portal de facturación con configuración PROPIA (sin cambio de plan ni
 *     cancelación dentro de Stripe): un cliente barber nunca ve los planes
 *     dentales desde el portal.
 *
 * PRECIOS: la ÚNICA fuente es barber_plan_configs (getBarberPlans). Los ids
 * de precio de Stripe (stripePriceIdMonthly/Yearly) son una CACHÉ que se
 * auto-cura: si Rafael edita priceMonthly en la fila, el precio guardado deja
 * de coincidir (unit_amount ≠ tabla) y el siguiente checkout/cambio de plan
 * crea un precio nuevo y lo persiste. Un cambio de precio toca una fila, no
 * un deploy. Las suscripciones existentes conservan su precio hasta que
 * cambien de plan (comportamiento SaaS estándar).
 *
 * DINERO: la tabla guarda Decimal; a Stripe van CENTAVOS enteros calculados
 * con Prisma.Decimal (toCents). Nunca se multiplica un float.
 *
 * IDEMPOTENCIA DEL WEBHOOK (sin tabla de eventos): los handlers NO cobran
 * nada. Cada evento de suscripción se resuelve RELEYENDO la suscripción viva
 * en Stripe y escribiendo su estado ABSOLUTO sobre Barbershop (matriz +
 * sucursales). Un evento repetido o fuera de orden converge al mismo estado;
 * una suscripción vieja que ya no es la vigente se ignora (stale-subscription).
 *
 * COBROS (15-nov-2026, decisión #5 de Rafael): el webhook escucha además
 * invoice.paid / invoice.payment_failed y guarda cada factura en
 * barber_subscription_payments (idempotente por id de factura), y en cada
 * evento de la suscripción guarda lo que Stripe cobra HOY (importe y ciclo)
 * en barber_subscriptions. Ver cobros-core.ts / cobros.ts.
 *
 * CORTE SIN DÍAS DE GRACIA (decisión #10): el estado que se escribe en la
 * barbería es el de Stripe, salvo que Stripe siga «al corriente» con el
 * periodo pagado ya vencido: entonces past_due (estadoEfectivo). Así ni un
 * evento tardío de Stripe reabre una barbería que dejó de pagar.
 */

// ── Constantes del contrato ──────────────────────────────────────────────

export const BARBER_STRIPE_VERTICAL = "barber";
/** metadata.dc_kind de las sesiones de Checkout de ESTA suscripción. */
export const BARBER_STRIPE_KIND = "barber-subscription";
/** Familias de evento que procesa el webhook de barber (disjuntas de T4). */
export const BARBER_WEBHOOK_EVENT_PREFIXES = ["checkout.session.", "customer.subscription.", "invoice."] as const;
/** Eventos de factura que se registran como cobro (los demás invoice.* se ignoran). */
export const BARBER_INVOICE_EVENTS = ["invoice.paid", "invoice.payment_succeeded", "invoice.payment_failed"] as const;
export const BARBER_LIVE_SUBSCRIPTION_STATUSES = ["active", "trialing", "past_due", "unpaid"] as const;
/** Misma versión pineada que el resto del repo (lo verificado en LIVE). */
export const BARBER_STRIPE_API_VERSION = "2024-06-20";
export const BARBER_CURRENCY = "mxn";

export type BarberBillingInterval = "month" | "year";
export type BarberChangeDirection = "upgrade" | "downgrade" | "same";

export function isBarberBillingInterval(v: unknown): v is BarberBillingInterval {
  return v === "month" || v === "year";
}

/** Error de negocio del cobro; las rutas lo mapean con barberBillingErrorPayload. */
export class BarberBillingError extends Error {
  readonly code: string;
  readonly status: number;
  readonly extra: Record<string, unknown>;
  constructor(code: string, status: number, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.name = "BarberBillingError";
    this.code = code;
    this.status = status;
    this.extra = extra ?? {};
  }
}

export function barberBillingErrorPayload(
  err: unknown,
): { status: number; body: Record<string, unknown> } | null {
  if (err instanceof BarberBillingError) {
    return { status: err.status, body: { error: err.message, code: err.code, ...err.extra } };
  }
  return null;
}

// ── Cliente Stripe PROPIO del vertical ───────────────────────────────────

let _stripe: Stripe | null = null;

/**
 * Llave del cliente propio, en cascada (misma regla que payments.ts):
 *   BARBER_STRIPE_SECRET_KEY || STRIPE_SECRET_KEY
 * Así activar el cobro no exige duplicar en Vercel una variable Sensitive
 * cuyo valor ya nadie puede leer. No se exporta: la llave no sale de aquí.
 * El secreto del webhook NO cascadea (ver /api/barber/stripe/webhook).
 */
function resolveBarberStripeKey(): string | null {
  const key = process.env.BARBER_STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY;
  return key ? key : null;
}

export function isBarberStripeConfigured(): boolean {
  return resolveBarberStripeKey() !== null;
}

/** null si no hay llave, ni propia ni compartida (la app nunca crashea por Stripe). */
export function getBarberStripe(): Stripe | null {
  const key = resolveBarberStripeKey();
  if (!key) return null;
  if (!_stripe) {
    _stripe = new Stripe(key, {
      apiVersion: BARBER_STRIPE_API_VERSION as never,
      timeout: 15000,
      maxNetworkRetries: 2,
    });
  }
  return _stripe;
}

export function barberStripeUnavailable() {
  return {
    error: "El cobro en línea aún no está configurado. Escríbenos a soporte para activar tu plan.",
    code: "STRIPE_NOT_CONFIGURED",
  };
}

// ── Dinero: Decimal → centavos enteros ───────────────────────────────────

export function toCents(amount: number | string | Prisma.Decimal | null | undefined): number {
  if (amount === null || amount === undefined) return 0;
  return new Prisma.Decimal(amount)
    .mul(100)
    .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();
}

/** Importe del plan en centavos para el intervalo; null si el plan no ofrece ese ciclo. */
export function planAmountCents(
  plan: Pick<BarberResolvedPlan, "priceMonthly" | "priceYearly">,
  interval: BarberBillingInterval,
): number | null {
  if (interval === "year") {
    return plan.priceYearly === null || plan.priceYearly === undefined ? null : toCents(plan.priceYearly);
  }
  return toCents(plan.priceMonthly);
}

/** Descuento del primer mes (centavos) si firstMonthPrice < priceMonthly; 0 si no aplica. */
export function planFirstMonthDiscountCents(
  plan: Pick<BarberResolvedPlan, "priceMonthly" | "firstMonthPrice">,
): number {
  if (plan.firstMonthPrice === null || plan.firstMonthPrice === undefined) return 0;
  const diff = toCents(plan.priceMonthly) - toCents(plan.firstMonthPrice);
  return diff > 0 ? diff : 0;
}

// ── IVA 16 % de los pagos NUEVOS del plan (ws6-t2, 23-nov-2026) ─────────

/**
 * Encargo de Rafael (23-nov): «los 3 planes tienen que tener precio y aplicar
 * IVA al pagar en Stripe». Mismo mecanismo que el dental (por IMPORT de
 * src/lib/billing/iva-cobro.ts, sin tocarlo):
 *   · tasa de impuesto MANUAL de Stripe («IVA 16 %», exclusiva) en la LÍNEA
 *     del plan → STRIPE_IVA_TAX_RATE_ID (la misma que ya usa el dental: es la
 *     misma cuenta de Stripe), o Stripe Tax si STRIPE_AUTOMATIC_TAX="true"
 *     (nunca las dos: Stripe rechaza ambas y el IVA se sumaría doble);
 *   · si el vertical algún día vive en su propia cuenta (BARBER_STRIPE_SECRET_KEY),
 *     BARBER_STRIPE_IVA_TAX_RATE_ID / BARBER_STRIPE_AUTOMATIC_TAX ganan, con la
 *     misma cascada que la llave;
 *   · sin ninguna → BarberBillingError 503 IVA_NO_CONFIGURADO: NO se cobra sin
 *     IVA en silencio.
 *
 * QUÉ LLEVA IVA: todo pago NUEVO — contratar, reactivar (es otro Checkout) y
 * cambiar de plan (el prorrateo de hoy y, como la tasa queda en el concepto de
 * la suscripción, también cada renovación). El primer mes con cupón paga IVA
 * sobre lo que se cobra (el cupón es amount_off y la tasa es exclusiva: Stripe
 * calcula el IVA después del descuento).
 *
 * QUÉ NO SE TOCA: las suscripciones que ya existen (ni update, ni migración).
 * Cancelar/reanudar y el webhook siguen igual; solo si cambian de plan entra el
 * IVA, igual que el dental («las ya creadas no cambian»).
 */
export const BARBER_IVA_PCT = IVA_TASA_PCT;

export const BARBER_MENSAJE_IVA_NO_CONFIGURADO =
  "El cobro con tarjeta no está disponible por ahora (falta configurar el IVA). Escríbenos a soporte y lo activamos.";

/** Cómo va el IVA de un cobro barber. `taxRateId` solo en modo "tasa". */
export type BarberIva = { modo: "tasa"; taxRateId: string } | { modo: "automatico"; taxRateId: null };

/**
 * Variables de IVA de barber: las propias ganan, si no las del dental (misma cuenta).
 * Una tasa PROPIA de barber manda también sobre el Stripe Tax heredado del dental:
 * si el dental pasa a STRIPE_AUTOMATIC_TAX=true y barber declaró su tasa, barber sigue
 * con su tasa (solo BARBER_STRIPE_AUTOMATIC_TAX la cambiaría a Stripe Tax).
 */
export function barberIvaEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const tasaPropia = env.BARBER_STRIPE_IVA_TAX_RATE_ID?.trim();
  const autoPropio = env.BARBER_STRIPE_AUTOMATIC_TAX?.trim();
  return {
    STRIPE_AUTOMATIC_TAX: autoPropio ? autoPropio : tasaPropia ? undefined : env.STRIPE_AUTOMATIC_TAX,
    STRIPE_IVA_TAX_RATE_ID: tasaPropia || env.STRIPE_IVA_TAX_RATE_ID,
  };
}

/** IVA del cobro, o 503 IVA_NO_CONFIGURADO. Se llama ANTES de crear nada en Stripe. */
export function barberIvaParaCobro(env: Record<string, string | undefined> = process.env): BarberIva {
  const r = ivaParaCobro(barberIvaEnv(env));
  if (r.ok === true && r.modo === "automatico") return { modo: "automatico", taxRateId: null };
  if (r.ok === true && r.modo === "tasa" && r.linea.tax_rates?.[0]) return { modo: "tasa", taxRateId: r.linea.tax_rates[0] };
  throw new BarberBillingError(CODIGO_IVA_NO_CONFIGURADO, 503, BARBER_MENSAJE_IVA_NO_CONFIGURADO);
}

/** Lo que va en la línea del plan (Checkout) o en el concepto de la suscripción (update). */
export function barberIvaLinea(iva: BarberIva): { tax_rates?: string[] } {
  return iva.modo === "tasa" ? { tax_rates: [iva.taxRateId] } : {};
}

/** Lo que va en la sesión / suscripción / simulación (solo Stripe Tax). */
export function barberIvaAutomatico(iva: BarberIva): { automatic_tax?: { enabled: true } } {
  return iva.modo === "automatico" ? { automatic_tax: { enabled: true } } : {};
}

/** Subtotal + IVA 16 % + total en centavos (mismo redondeo que Stripe con tasa exclusiva). */
export function barberDesgloseIva(subtotalCents: number): DesgloseIva {
  return desgloseConIva(subtotalCents);
}

/** IVA que Stripe puso en una factura (simulada o real); null si no lo trae. */
export function invoiceTaxCents(invoice: unknown): number | null {
  const inv = invoice as {
    tax?: number | null;
    total_tax_amounts?: Array<{ amount?: number | null }> | null;
    total_taxes?: Array<{ amount?: number | null }> | null;
    total?: number | null;
    total_excluding_tax?: number | null;
  } | null;
  if (!inv) return null;
  if (typeof inv.tax === "number") return inv.tax;
  const arr = inv.total_tax_amounts ?? inv.total_taxes;
  if (Array.isArray(arr)) return arr.reduce((s, t) => s + (t?.amount ?? 0), 0);
  if (typeof inv.total === "number" && typeof inv.total_excluding_tax === "number") return inv.total - inv.total_excluding_tax;
  return null;
}

// ── La fila que paga (matriz) ────────────────────────────────────────────

export interface BarberBillingShop {
  id: string;
  name: string;
  email: string | null;
  locale: string;
  plan: string;
  subscriptionStatus: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
}

export const BARBER_BILLING_SHOP_SELECT = {
  id: true,
  name: true,
  email: true,
  locale: true,
  plan: true,
  subscriptionStatus: true,
  stripeCustomerId: true,
  stripeSubscriptionId: true,
} as const;

/**
 * Barbería que PAGA: la matriz de la familia. barbershopId sale del contexto
 * de sesión, nunca del request. Una sucursal opera la suscripción de su matriz.
 */
export async function getBarberBillingShop(ctx: BarberContext): Promise<BarberBillingShop> {
  const rootId = ctx.barbershop.parentId ?? ctx.barbershopId;
  const shop = await prisma.barbershop.findUnique({
    where: { id: rootId },
    select: BARBER_BILLING_SHOP_SELECT,
  });
  if (!shop) throw new BarberBillingError("SHOP_NOT_FOUND", 404, "Barbería no encontrada.");
  return shop;
}

// ── Catálogo en Stripe (productos, precios, cupón) ───────────────────────

export function barberPriceLookupKey(
  planId: BarberPlanId,
  interval: BarberBillingInterval,
  cents: number,
): string {
  return `dcbarber_${planId}_${interval}_${cents}`;
}

type PriceLike = {
  id: string;
  active?: boolean;
  currency?: string;
  unit_amount?: number | null;
  recurring?: { interval?: string | null } | null;
  metadata?: Record<string, string> | null;
  product?: string | { metadata?: Record<string, string> | null; deleted?: boolean } | null;
};

/**
 * ¿Un precio de Stripe sirve para cobrar ESTE plan en ESTE ciclo hoy?
 * Exige: activo, MXN, unit_amount == tabla, intervalo correcto y la marca
 * dc_vertical="barber" (en el precio o en su producto). Sin la marca se
 * rechaza aunque coincida el importe: nunca se reutiliza un precio ajeno.
 */
export function isBarberPriceUsable(
  price: PriceLike | null | undefined,
  expect: { cents: number; interval: BarberBillingInterval },
): boolean {
  if (!price || price.active === false) return false;
  if ((price.currency ?? "").toLowerCase() !== BARBER_CURRENCY) return false;
  if (price.unit_amount !== expect.cents) return false;
  if (price.recurring?.interval !== expect.interval) return false;
  const productMeta =
    price.product && typeof price.product === "object" ? price.product.metadata ?? null : null;
  const marked =
    price.metadata?.dc_vertical === BARBER_STRIPE_VERTICAL ||
    productMeta?.dc_vertical === BARBER_STRIPE_VERTICAL;
  return marked;
}

function planProductName(plan: Pick<BarberResolvedPlan, "name">): string {
  return `DaleControl Barber — ${plan.name}`;
}

/** Producto de Stripe del plan (uno por plan, buscado por metadata; creado si falta). */
export async function ensureBarberStripeProduct(
  stripe: Stripe,
  plan: Pick<BarberResolvedPlan, "id" | "name">,
): Promise<string> {
  try {
    const found = await stripe.products.search({
      query: `active:'true' AND metadata['dc_vertical']:'${BARBER_STRIPE_VERTICAL}' AND metadata['dc_plan']:'${plan.id}'`,
      limit: 1,
    });
    if (found.data[0]) return found.data[0].id;
  } catch (err) {
    // El search es best-effort (índice con retraso): si falla, la clave de
    // idempotencia de abajo evita duplicar el producto dentro de 24h.
    console.warn("[barber billing] products.search falló; se crea/idempotente:", (err as Error)?.message);
  }
  const product = await stripe.products.create(
    {
      name: planProductName(plan),
      metadata: { dc_vertical: BARBER_STRIPE_VERTICAL, dc_plan: plan.id },
    },
    { idempotencyKey: `dcbarber-product-${plan.id}-v1` },
  );
  return product.id;
}

async function persistPlanPriceId(
  planId: BarberPlanId,
  interval: BarberBillingInterval,
  priceId: string,
): Promise<void> {
  try {
    await prisma.barberPlanConfig.update({
      where: { planId },
      data: interval === "year" ? { stripePriceIdYearly: priceId } : { stripePriceIdMonthly: priceId },
    });
  } catch (err) {
    // Fila ausente (tabla sin sembrar) → se sigue con el precio ya creado;
    // la próxima vez se vuelve a resolver por lookup_key, no se duplica.
    console.warn("[barber billing] no se pudo persistir el price id:", (err as Error)?.message);
  }
  clearBarberPlanConfigCache();
}

/**
 * Precio de Stripe VIGENTE del plan para el ciclo dado. Orden:
 *  1. el id guardado en la tabla, si sigue coincidiendo con ella;
 *  2. un precio nuestro ya creado con el mismo lookup_key (tabla recién
 *     sembrada o id borrado);
 *  3. crear uno (idempotente por lookup_key) y persistirlo en la tabla.
 */
export async function ensureBarberStripePrice(
  stripe: Stripe,
  plan: BarberResolvedPlan,
  interval: BarberBillingInterval,
  deps: { persist?: (planId: BarberPlanId, interval: BarberBillingInterval, priceId: string) => Promise<void> } = {},
): Promise<string> {
  // Las pruebas pasan su propio `persist`: así ninguna escribe en barber_plan_configs.
  const persist = deps.persist ?? persistPlanPriceId;
  const cents = planAmountCents(plan, interval);
  if (cents === null) {
    throw new BarberBillingError(
      "INTERVAL_UNAVAILABLE",
      400,
      interval === "year"
        ? `El plan ${plan.name} no tiene precio anual configurado.`
        : `El plan ${plan.name} no tiene precio configurado.`,
    );
  }
  if (cents <= 0) {
    throw new BarberBillingError("PLAN_WITHOUT_PRICE", 409, `El plan ${plan.name} no tiene un precio cobrable.`);
  }
  const expect = { cents, interval };

  const stored = interval === "year" ? plan.stripePriceIdYearly : plan.stripePriceIdMonthly;
  if (stored) {
    try {
      const price = await stripe.prices.retrieve(stored, { expand: ["product"] });
      if (isBarberPriceUsable(price as unknown as PriceLike, expect)) return price.id;
      console.warn(
        `[barber billing] price ${stored} de ${plan.id}/${interval} ya no coincide con la tabla; se reemplaza`,
      );
    } catch (err) {
      console.warn("[barber billing] price guardado no recuperable:", (err as Error)?.message);
    }
  }

  const lookupKey = barberPriceLookupKey(plan.id, interval, cents);
  const existing = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  const candidate = existing.data[0];
  if (candidate && isBarberPriceUsable(candidate as unknown as PriceLike, expect)) {
    await persist(plan.id, interval, candidate.id);
    return candidate.id;
  }

  const productId = await ensureBarberStripeProduct(stripe, plan);
  const created = await stripe.prices.create(
    {
      product: productId,
      currency: BARBER_CURRENCY,
      unit_amount: cents,
      recurring: { interval },
      lookup_key: lookupKey,
      transfer_lookup_key: true,
      // Precio de la tabla = SIN IVA (ws6-t2). Con tasa manual lo decide la tasa
      // (exclusiva); con Stripe Tax, esto evita que la cuenta lo trate como incluido.
      tax_behavior: "exclusive",
      nickname: `${plan.name} · ${interval === "year" ? "anual" : "mensual"}`,
      metadata: { dc_vertical: BARBER_STRIPE_VERTICAL, dc_plan: plan.id, dc_interval: interval },
    },
    { idempotencyKey: `${lookupKey}-v1` },
  );
  await persist(plan.id, interval, created.id);
  return created.id;
}

// ── «Preparar precios en Stripe» (/admin/barberias, ws6-t2) ─────────────

/**
 * Una fila por plan y ciclo. Interfaz plana (no unión discriminada): con
 * `strict: false` TypeScript no estrecha por `ok`, así que los campos de cada
 * caso son null en el otro.
 */
export interface BarberPrecioPreparado {
  ok: boolean;
  planId: BarberPlanId;
  planName: string;
  interval: BarberBillingInterval;
  /** null si falló. */
  priceId: string | null;
  /** Lo que Stripe tiene en el precio (centavos, sin IVA). */
  unitAmountCents: number | null;
  currency: string | null;
  active: boolean | null;
  /** true = el id no era el que ya estaba guardado en la tabla (se creó o se reemplazó). */
  nuevo: boolean;
  /** Motivo, solo si `ok` es false. */
  error: string | null;
}

/**
 * Deja en Stripe el precio VIGENTE de cada plan (mensual, y anual si la fila
 * trae priceYearly) SIN esperar a la primera compra. Es exactamente
 * ensureBarberStripePrice, así que es idempotente: el id guardado que sigue
 * coincidiendo se reutiliza, si no se busca por lookup_key, y solo si no hay
 * ninguno se crea (con clave de idempotencia). Correrlo dos veces no duplica.
 * Un plan que falla no frena a los demás: su fila sale con `error`.
 */
export async function prepararPreciosBarberEnStripe(
  stripe: Stripe,
  plans: BarberResolvedPlan[],
  deps: { persist?: (planId: BarberPlanId, interval: BarberBillingInterval, priceId: string) => Promise<void> } = {},
): Promise<BarberPrecioPreparado[]> {
  const out: BarberPrecioPreparado[] = [];
  for (const plan of plans) {
    const intervals: BarberBillingInterval[] = ["month"];
    if (plan.priceYearly !== null && plan.priceYearly !== undefined) intervals.push("year");
    for (const interval of intervals) {
      const stored = interval === "year" ? plan.stripePriceIdYearly : plan.stripePriceIdMonthly;
      try {
        const priceId = await ensureBarberStripePrice(stripe, plan, interval, deps);
        let price: { unit_amount?: number | null; currency?: string | null; active?: boolean | null } | null = null;
        try {
          price = (await stripe.prices.retrieve(priceId)) as unknown as typeof price;
        } catch (err) {
          console.warn("[barber billing] no se pudo releer el precio preparado:", (err as Error)?.message);
        }
        out.push({
          ok: true,
          planId: plan.id,
          planName: plan.name,
          interval,
          priceId,
          unitAmountCents: price?.unit_amount ?? null,
          currency: price?.currency ? price.currency.toUpperCase() : null,
          active: typeof price?.active === "boolean" ? price.active : null,
          nuevo: priceId !== stored,
          error: null,
        });
      } catch (err) {
        out.push({
          ok: false,
          planId: plan.id,
          planName: plan.name,
          interval,
          priceId: null,
          unitAmountCents: null,
          currency: null,
          active: null,
          nuevo: false,
          error: (err as Error)?.message ?? "Stripe no respondió.",
        });
      }
    }
  }
  return out;
}

export interface BarberTasaIvaEstado {
  /** "tasa" | "automatico" | "sin_configurar". */
  modo: "tasa" | "automatico" | "sin_configurar";
  taxRateId: string | null;
  /** Lectura de la tasa en Stripe (solo modo "tasa"). */
  percentage: number | null;
  inclusive: boolean | null;
  active: boolean | null;
  /** true = lista para cobrar IVA 16 % exclusivo. */
  listo: boolean;
  aviso: string | null;
}

/** Solo LEE la configuración del IVA (y la tasa en Stripe). No crea nada. */
export async function revisarTasaIvaBarber(
  stripe: Stripe,
  env: Record<string, string | undefined> = process.env,
): Promise<BarberTasaIvaEstado> {
  let iva: BarberIva;
  try {
    iva = barberIvaParaCobro(env);
  } catch {
    return {
      modo: "sin_configurar", taxRateId: null, percentage: null, inclusive: null, active: null, listo: false,
      aviso: "Falta STRIPE_IVA_TAX_RATE_ID (o STRIPE_AUTOMATIC_TAX=true) en Vercel: hoy NINGÚN plan barber se puede cobrar.",
    };
  }
  if (iva.modo === "automatico") {
    return { modo: "automatico", taxRateId: null, percentage: null, inclusive: null, active: null, listo: true, aviso: null };
  }
  try {
    const rate = (await stripe.taxRates.retrieve(iva.taxRateId)) as unknown as {
      percentage?: number | null; inclusive?: boolean | null; active?: boolean | null;
    };
    const percentage = typeof rate.percentage === "number" ? rate.percentage : null;
    const inclusive = typeof rate.inclusive === "boolean" ? rate.inclusive : null;
    const active = typeof rate.active === "boolean" ? rate.active : null;
    const listo = tasaIvaCuadra(rate);
    return {
      modo: "tasa", taxRateId: iva.taxRateId, percentage, inclusive, active, listo,
      aviso: listo ? null : `La tasa ${iva.taxRateId} no es «${BARBER_IVA_PCT} % exclusiva y activa»: revísala en Stripe antes de cobrar.`,
    };
  } catch (err) {
    return {
      modo: "tasa", taxRateId: iva.taxRateId, percentage: null, inclusive: null, active: null, listo: false,
      aviso: `Stripe no encontró la tasa ${iva.taxRateId}: ${(err as Error)?.message ?? "error"}`,
    };
  }
}

/** ¿La tasa de Stripe es la que el código promete en pantalla? 16 %, EXCLUSIVA y activa. */
export function tasaIvaCuadra(rate: { percentage?: number | null; inclusive?: boolean | null; active?: boolean | null }): boolean {
  return rate.percentage === BARBER_IVA_PCT && rate.inclusive === false && rate.active === true;
}

export const BARBER_MENSAJE_IVA_TASA_INVALIDA =
  "El cobro con tarjeta no está disponible por ahora (la tasa de IVA no está bien configurada). Escríbenos a soporte y lo arreglamos.";

/**
 * Tasas ya revisadas con éxito: id → instante (ms). En Stripe el porcentaje y
 * «inclusiva/exclusiva» de una tasa NO se pueden editar (habría que crear otra,
 * con otro id); lo único que cambia es `active`. Por eso basta revisar cada id
 * una vez por hora y por proceso: el cobro normal no hace ninguna llamada extra
 * a Stripe. Los fallos NO se guardan: se reintenta en el siguiente cobro.
 */
const TASA_IVA_VERIFICADA_TTL_MS = 60 * 60 * 1000;
const _tasasIvaVerificadas = new Map<string, number>();

export const BARBER_MENSAJE_STRIPE_REINTENTA =
  "No pudimos comunicarnos con el sistema de cobro. Intenta de nuevo en un momento; no se te cobró nada.";

/** ¿Stripe dijo que el recurso no existe? (resource_missing / 404). */
function stripeRecursoNoExiste(err: unknown): boolean {
  const e = err as { code?: string; statusCode?: number; raw?: { code?: string } } | null;
  return e?.code === "resource_missing" || e?.raw?.code === "resource_missing" || e?.statusCode === 404;
}

/** Solo para pruebas: olvida las tasas revisadas. */
export function olvidarTasasIvaVerificadas(): void {
  _tasasIvaVerificadas.clear();
}

/**
 * IVA del cobro con la tasa REVISADA en Stripe (revisión ws6-t3, idea 1). Si
 * alguien pusiera en STRIPE_IVA_TAX_RATE_ID una tasa inclusiva, de otro % o
 * archivada, Stripe cobraría algo distinto de lo que enseña el modal: aquí se
 * corta con 503 IVA_TASA_INVALIDA antes de crear nada. Stripe Tax (modo
 * automático) no lleva tasa que revisar.
 */
export async function barberIvaVerificada(
  stripe: Pick<Stripe, "taxRates">,
  env: Record<string, string | undefined> = process.env,
  now: number = Date.now(),
): Promise<BarberIva> {
  const iva = barberIvaParaCobro(env);
  if (iva.modo !== "tasa") return iva;
  const revisada = _tasasIvaVerificadas.get(iva.taxRateId);
  if (revisada !== undefined && now - revisada >= 0 && now - revisada < TASA_IVA_VERIFICADA_TTL_MS) return iva;
  let rate: { percentage?: number | null; inclusive?: boolean | null; active?: boolean | null };
  try {
    rate = (await stripe.taxRates.retrieve(iva.taxRateId)) as unknown as typeof rate;
  } catch (err) {
    // Revisión ws6-t3 r2 (n1): solo «la tasa no existe» es configuración. Una falla
    // de red o un 5xx de Stripe no dice nada de la tasa: 502 «intenta de nuevo»
    // (tampoco se cobra), para no mandar a soporte a revisar algo que está bien.
    if (stripeRecursoNoExiste(err)) {
      console.error("[barber billing] Stripe no encontró la tasa de IVA", iva.taxRateId);
      throw new BarberBillingError("IVA_TASA_INVALIDA", 503, BARBER_MENSAJE_IVA_TASA_INVALIDA);
    }
    console.warn("[barber billing] Stripe no respondió al leer la tasa de IVA", iva.taxRateId, (err as Error)?.message ?? err);
    throw new BarberBillingError("STRIPE_ERROR", 502, BARBER_MENSAJE_STRIPE_REINTENTA);
  }
  if (!tasaIvaCuadra(rate)) {
    console.error("[barber billing] la tasa de IVA no es 16 % exclusiva y activa:", iva.taxRateId, {
      percentage: rate.percentage, inclusive: rate.inclusive, active: rate.active,
    });
    throw new BarberBillingError("IVA_TASA_INVALIDA", 503, BARBER_MENSAJE_IVA_TASA_INVALIDA);
  }
  _tasasIvaVerificadas.set(iva.taxRateId, now);
  return iva;
}

/**
 * Cupón "once" que deja la PRIMERA factura mensual en firstMonthPrice. El id
 * embebe el descuento: si la tabla cambia, nace otro cupón (son inmutables).
 * null si el plan no configura primer mes o el descuento no es > 0.
 */
export async function ensureBarberFirstMonthCoupon(
  stripe: Stripe,
  plan: BarberResolvedPlan,
): Promise<string | null> {
  const off = planFirstMonthDiscountCents(plan);
  if (off <= 0) return null;
  const id = `dcbarber-first-month-${plan.id.toLowerCase()}-${off}`;
  try {
    await stripe.coupons.retrieve(id);
    return id;
  } catch (err: any) {
    if (err?.statusCode !== 404 && err?.code !== "resource_missing") throw err;
  }
  try {
    await stripe.coupons.create({
      id,
      amount_off: off,
      currency: BARBER_CURRENCY,
      duration: "once",
      name: `DaleControl Barber · primer mes ${plan.name}`,
      metadata: { dc_vertical: BARBER_STRIPE_VERTICAL, dc_plan: plan.id },
    });
  } catch (err: any) {
    if (err?.code !== "resource_already_exists") throw err;
  }
  return id;
}

/** Customer de Stripe de la matriz (creado y persistido si falta). */
export async function ensureBarberStripeCustomer(
  stripe: Stripe,
  shop: BarberBillingShop,
  fallbackEmail?: string | null,
): Promise<string> {
  if (shop.stripeCustomerId) return shop.stripeCustomerId;
  const customer = await stripe.customers.create({
    email: shop.email ?? fallbackEmail ?? undefined,
    name: shop.name,
    metadata: { dc_vertical: BARBER_STRIPE_VERTICAL, barbershopId: shop.id },
  });
  await prisma.barbershop.update({
    where: { id: shop.id },
    data: { stripeCustomerId: customer.id },
  });
  shop.stripeCustomerId = customer.id;
  return customer.id;
}

// ── Lecturas puras de una suscripción de Stripe ──────────────────────────

type SubscriptionLike = {
  id: string;
  status: string;
  customer?: string | { id: string } | null;
  metadata?: Record<string, string> | null;
  cancel_at_period_end?: boolean;
  cancel_at?: number | null;
  canceled_at?: number | null;
  current_period_start?: number | null;
  current_period_end?: number | null;
  items?: {
    data?: Array<{
      id?: string;
      current_period_start?: number | null;
      current_period_end?: number | null;
      tax_rates?: Array<string | { id?: string }> | null;
      price?: {
        id?: string;
        unit_amount?: number | null;
        recurring?: { interval?: string | null } | null;
        metadata?: Record<string, string> | null;
        product?: string | { metadata?: Record<string, string> | null } | null;
      } | null;
    }>;
  } | null;
};

export function subscriptionCustomerId(sub: SubscriptionLike): string | null {
  if (!sub.customer) return null;
  return typeof sub.customer === "string" ? sub.customer : sub.customer.id ?? null;
}

/** Ciclo real de la suscripción (default defensivo: mensual). */
export function subscriptionInterval(sub: SubscriptionLike): BarberBillingInterval {
  return sub.items?.data?.[0]?.price?.recurring?.interval === "year" ? "year" : "month";
}

/** Fin del periodo en curso (epoch s): en el item (API nueva) o en la suscripción (API pineada). */
export function subscriptionPeriodEndSeconds(sub: SubscriptionLike): number | null {
  return sub.items?.data?.[0]?.current_period_end ?? sub.current_period_end ?? null;
}

/** Inicio del periodo en curso (epoch s), mismo criterio que el fin. */
export function subscriptionPeriodStartSeconds(sub: SubscriptionLike): number | null {
  return sub.items?.data?.[0]?.current_period_start ?? sub.current_period_start ?? null;
}

/**
 * ¿La suscripción cobra IVA hoy? Por lo que de verdad lleva en Stripe: tasa en
 * el concepto, tasa por defecto de la suscripción o Stripe Tax. Las de antes
 * del IVA (p. ej. Barba Negra) dan false: su «Tu plan» no dice «+ IVA».
 */
export function subscriptionLlevaIva(
  sub: SubscriptionLike & {
    default_tax_rates?: unknown[] | null;
    automatic_tax?: { enabled?: boolean | null } | null;
  },
): boolean {
  const item = sub.items?.data?.[0];
  if (Array.isArray(item?.tax_rates) && item.tax_rates.length > 0) return true;
  if (Array.isArray(sub.default_tax_rates) && sub.default_tax_rates.length > 0) return true;
  return sub.automatic_tax?.enabled === true;
}

/** ¿Es una suscripción de DaleControl Barber? (marca nuestra en metadata / precio). */
export function isBarberSubscription(sub: SubscriptionLike): boolean {
  if (sub.metadata?.dc_vertical === BARBER_STRIPE_VERTICAL) return true;
  const price = sub.items?.data?.[0]?.price;
  if (price?.metadata?.dc_vertical === BARBER_STRIPE_VERTICAL) return true;
  const productMeta = price?.product && typeof price.product === "object" ? price.product.metadata : null;
  return productMeta?.dc_vertical === BARBER_STRIPE_VERTICAL;
}

export function isLiveBarberSubscriptionStatus(status: string | null | undefined): boolean {
  return !!status && (BARBER_LIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(status);
}

/**
 * Plan que cobra la suscripción: metadata del precio (lo escribimos al
 * crearlo) → metadata de la suscripción → id de precio guardado en la tabla.
 * null = no se puede saber (no se toca el plan de la barbería).
 */
export function subscriptionPlanId(
  sub: SubscriptionLike,
  plans?: ReadonlyArray<Pick<BarberResolvedPlan, "id" | "stripePriceIdMonthly" | "stripePriceIdYearly">>,
): BarberPlanId | null {
  const price = sub.items?.data?.[0]?.price;
  const fromPrice = price?.metadata?.dc_plan;
  if (isBarberPlanId(fromPrice)) return fromPrice;
  const fromSub = sub.metadata?.dc_plan;
  if (isBarberPlanId(fromSub)) return fromSub;
  if (price?.id && plans) {
    const hit = plans.find((p) => p.stripePriceIdMonthly === price.id || p.stripePriceIdYearly === price.id);
    if (hit) return hit.id;
  }
  return null;
}

export interface BarberSubscriptionPatch {
  /** Estado de Stripe tal cual (active | trialing | past_due | unpaid | canceled | incomplete | …). */
  subscriptionStatus: string;
  stripeSubscriptionId: string;
  plan?: BarberPlanId;
}

/** Estado ABSOLUTO a escribir en Barbershop a partir de la suscripción viva. Determinista. */
export function subscriptionPatchFromStripe(
  sub: SubscriptionLike,
  plans?: ReadonlyArray<Pick<BarberResolvedPlan, "id" | "stripePriceIdMonthly" | "stripePriceIdYearly">>,
): BarberSubscriptionPatch {
  const plan = subscriptionPlanId(sub, plans);
  return {
    subscriptionStatus: sub.status,
    stripeSubscriptionId: sub.id,
    ...(plan ? { plan } : {}),
  };
}

// ── Aplicar la suscripción a la barbería (matriz + sucursales) ───────────

export interface BarberShopRef {
  id: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
}

/** El registro de cobros (cobros.ts), inyectable para probarlo sin BD. */
export interface BarberCobrosPort {
  leerRegistro(barbershopId: string): Promise<BarberLedger | null>;
  guardarCobro(barbershopId: string, cobro: BarberCobro): Promise<ResultadoCobro>;
  guardarTerminos(barbershopId: string, terminos: BarberSuscripcionTerminos): Promise<ResultadoCobro>;
}

/** Subconjunto de Prisma que usa el webhook; inyectable para probarlo sin BD. */
export interface BarberBillingDb {
  barbershop: {
    findFirst(args: unknown): Promise<BarberShopRef | null>;
    update(args: unknown): Promise<unknown>;
    updateMany(args: unknown): Promise<unknown>;
  };
  /** Sin él (pruebas viejas) no se registra nada y no hay corte por fecha. */
  cobros?: BarberCobrosPort;
}

export const prismaCobrosPort: BarberCobrosPort = {
  leerRegistro: leerRegistroBarber,
  guardarCobro: guardarCobroBarber,
  guardarTerminos: guardarTerminosBarber,
};

export function prismaBillingDb(): BarberBillingDb {
  return {
    barbershop: prisma.barbershop as unknown as BarberBillingDb["barbershop"],
    cobros: prismaCobrosPort,
  };
}

const SHOP_REF_SELECT = { id: true, stripeCustomerId: true, stripeSubscriptionId: true } as const;

/**
 * Matriz dueña de la suscripción: metadata.barbershopId (que escribimos en
 * el checkout) verificada contra el customer; si no cuadra, por customer.
 */
export async function resolveBarbershopForSubscription(
  db: BarberBillingDb,
  sub: SubscriptionLike,
): Promise<BarberShopRef | null> {
  const customerId = subscriptionCustomerId(sub);
  const metaId = sub.metadata?.barbershopId;
  if (metaId) {
    const byMeta = await db.barbershop.findFirst({
      where: { id: metaId, parentId: null },
      select: SHOP_REF_SELECT,
    });
    if (byMeta && (!byMeta.stripeCustomerId || byMeta.stripeCustomerId === customerId)) return byMeta;
  }
  if (!customerId) return null;
  return db.barbershop.findFirst({
    where: { stripeCustomerId: customerId, parentId: null },
    select: SHOP_REF_SELECT,
  });
}

export interface ApplyBarberSubscriptionResult {
  applied: boolean;
  reason: "ok" | "not-barber" | "shop-not-found" | "stale-subscription";
  shopId?: string;
  patch?: BarberSubscriptionPatch;
}

/**
 * Escribe el estado de la suscripción en la matriz y lo PROPAGA a las
 * sucursales (plan + subscriptionStatus; los ids de Stripe viven solo en la
 * matriz). Idempotente: mismo input → mismas escrituras, cero inserts.
 */
export async function applyBarberSubscription(
  db: BarberBillingDb,
  sub: SubscriptionLike,
  opts?: {
    plans?: ReadonlyArray<Pick<BarberResolvedPlan, "id" | "stripePriceIdMonthly" | "stripePriceIdYearly">>;
    /** Reloj del corte por fecha (pruebas). */
    now?: Date;
  },
): Promise<ApplyBarberSubscriptionResult> {
  if (!isBarberSubscription(sub)) return { applied: false, reason: "not-barber" };
  const shop = await resolveBarbershopForSubscription(db, sub);
  if (!shop) return { applied: false, reason: "shop-not-found" };

  // Otra suscripción distinta de la vigente: solo se adopta si está VIVA
  // (nueva contratación tras cancelar). Un eco de una suscripción vieja y
  // cancelada no puede pisar a la que hoy paga.
  if (
    shop.stripeSubscriptionId &&
    shop.stripeSubscriptionId !== sub.id &&
    !isLiveBarberSubscriptionStatus(sub.status)
  ) {
    return { applied: false, reason: "stale-subscription", shopId: shop.id };
  }

  const patch = subscriptionPatchFromStripe(sub, opts?.plans);
  const customerId = subscriptionCustomerId(sub);
  // Lo que Stripe le cobra HOY (importe y ciclo reales) para el MRR del admin.
  if (db.cobros) await db.cobros.guardarTerminos(shop.id, terminosDeSuscripcion(sub));
  // Corte sin días de gracia (decisión #10): si Stripe sigue «al corriente»
  // pero el periodo PAGADO ya venció, se escribe past_due. Sin registro de
  // cobros no se corta nada (estadoEfectivo devuelve el de Stripe).
  const ledger = db.cobros ? await db.cobros.leerRegistro(shop.id) : null;
  const status = estadoEfectivo(patch.subscriptionStatus, ledger, opts?.now ?? new Date());
  await db.barbershop.update({
    where: { id: shop.id },
    data: {
      subscriptionStatus: status,
      stripeSubscriptionId: patch.stripeSubscriptionId,
      ...(patch.plan ? { plan: patch.plan } : {}),
      ...(!shop.stripeCustomerId && customerId ? { stripeCustomerId: customerId } : {}),
    },
  });
  await db.barbershop.updateMany({
    where: { parentId: shop.id },
    data: {
      subscriptionStatus: status,
      ...(patch.plan ? { plan: patch.plan } : {}),
    },
  });
  return { applied: true, reason: "ok", shopId: shop.id, patch: { ...patch, subscriptionStatus: status } };
}

// ── Webhook: despacho de eventos (checkout.session.*, customer.subscription.*, invoice.*) ──
//
// NO DEPENDE DE LA FORMA DEL EVENTO (15-nov-2026). El endpoint de barber se
// crea en Stripe con una versión de API NUEVA (2025-02-24.acacia o
// 2026-05-27.dahlia: Stripe ya no ofrece 2024-06-20 para endpoints nuevos).
// En esas versiones el payload cambia de forma: invoice.subscription pasó a
// invoice.parent.subscription_details, current_period_end a los items de la
// suscripción, la línea de factura ya no trae `price`, la factura ya no trae
// `payment_intent`… Por eso del evento se usa SOLO el tipo, el id del evento
// y el id del objeto (sesión, suscripción o factura), y el objeto se RELEE
// por la API con el cliente de barber (versión fijada en
// BARBER_STRIPE_API_VERSION) antes de decidir nada. Las lecturas de
// cobros-core.ts y de aquí aceptan además las dos formas, por si algún día se
// sube la versión fijada. Si la relectura falla (red), se lanza → 500 y
// Stripe reintenta; si el objeto ya no existe, se ignora con 200.

/** Lo mínimo de Stripe que usa el despachador (inyectable en pruebas). */
export interface BarberStripeReader {
  subscriptions: {
    retrieve(id: string, params?: Record<string, unknown>): Promise<unknown>;
  };
  invoices: {
    retrieve(id: string, params?: Record<string, unknown>): Promise<unknown>;
  };
  checkout: {
    sessions: {
      retrieve(id: string, params?: Record<string, unknown>): Promise<unknown>;
    };
  };
}

export interface BarberWebhookOutcome {
  handled: boolean;
  action: string;
  shopId?: string;
}

export function isBarberWebhookEventType(type: string): boolean {
  return BARBER_WEBHOOK_EVENT_PREFIXES.some((p) => type.startsWith(p));
}

const SUB_EXPAND = { expand: ["items.data.price"] };

/** El id del objeto del evento: lo ÚNICO que se toma del payload. */
export function eventObjectId(event: { data?: { object?: unknown } | null }): string | null {
  const obj = event?.data?.object;
  if (!obj || typeof obj !== "object") return null;
  const id = (obj as { id?: unknown }).id;
  return typeof id === "string" && id ? id : null;
}

function isResourceMissing(err: unknown): boolean {
  const e = err as { code?: string; raw?: { code?: string }; statusCode?: number } | null;
  return e?.code === "resource_missing" || e?.raw?.code === "resource_missing" || e?.statusCode === 404;
}

/** Relee un objeto; null si ya no existe en Stripe. Cualquier otro error se lanza (Stripe reintenta). */
async function releer<T>(qué: string, id: string, leer: () => Promise<unknown>): Promise<T | null> {
  try {
    return (await leer()) as T;
  } catch (err) {
    if (isResourceMissing(err)) return null;
    throw new Error(`No se pudo releer ${qué} ${id} en Stripe: ${(err as Error)?.message ?? err}`);
  }
}

async function retrieveLiveSubscription(stripe: BarberStripeReader, id: string): Promise<SubscriptionLike | null> {
  return releer<SubscriptionLike>("la suscripción", id, () => stripe.subscriptions.retrieve(id, SUB_EXPAND));
}

/**
 * La factura VIVA. Con la versión fijada se pide además el payment_intent
 * (motivo del rechazo); en versiones nuevas ese campo ya no existe en la
 * factura y expandirlo da error: entonces se relee sin expandir.
 */
async function retrieveLiveInvoice(stripe: BarberStripeReader, id: string): Promise<InvoiceLike | null> {
  try {
    return (await stripe.invoices.retrieve(id, { expand: ["payment_intent"] })) as InvoiceLike;
  } catch (err) {
    if (isResourceMissing(err)) return null;
    return releer<InvoiceLike>("la factura", id, () => stripe.invoices.retrieve(id));
  }
}

type SessionLike = {
  id: string;
  mode?: string | null;
  metadata?: Record<string, string> | null;
  subscription?: string | { id: string } | null;
};

/**
 * Procesa UN evento ya verificado. Nunca cobra; relee el objeto y escribe el
 * estado absoluto. Los eventos ajenos (dental, T4, otros kinds) se ignoran
 * con handled=false. Lanza solo ante fallos transitorios (BD/red) para que
 * Stripe reintente.
 */
export async function handleBarberStripeEvent(
  stripe: BarberStripeReader,
  db: BarberBillingDb,
  event: { id: string; type: string; data: { object: unknown } },
  opts?: {
    plans?: ReadonlyArray<Pick<BarberResolvedPlan, "id" | "stripePriceIdMonthly" | "stripePriceIdYearly">>;
    /**
     * Medición de anuncios (ws6-t2): Purchase de Meta del PRIMER pago, con la
     * sesión releída y la matriz ya resuelta. La ruta pasa medirPrimerPagoBarber
     * (medicion-servidor.ts); sin él (pruebas) no se mide nada. Solo espera el
     * reclamo de la marca (un INSERT); el envío a Meta va en segundo plano y no
     * retrasa la respuesta (vuelta 2, m1). Nunca debe lanzar, y aun así va en try:
     * medir jamás cambia la respuesta a Stripe.
     */
    medirPrimerPago?: (sesion: unknown, barbershopId: string) => Promise<unknown>;
  },
): Promise<BarberWebhookOutcome> {
  if (!isBarberWebhookEventType(event.type)) return { handled: false, action: "ignored-type" };
  const objectId = eventObjectId(event);
  if (!objectId) return { handled: false, action: "no-object-id" };

  if (event.type.startsWith("invoice.")) {
    return handleBarberInvoiceEvent(stripe, db, event.type, objectId, opts);
  }

  if (event.type.startsWith("checkout.session.")) {
    if (event.type !== "checkout.session.completed" && event.type !== "checkout.session.async_payment_succeeded") {
      // expired / async_payment_failed: nada que activar; la barbería sigue
      // en pending_payment y puede reintentar desde /barber/suscripcion.
      return { handled: false, action: "noop" };
    }
    const session = await releer<SessionLike>("la sesión de pago", objectId, () =>
      stripe.checkout.sessions.retrieve(objectId),
    );
    if (!session) return { handled: false, action: "checkout:not-found" };
    if (session.metadata?.dc_kind !== BARBER_STRIPE_KIND) return { handled: false, action: "not-barber" };
    const subId = typeof session.subscription === "string" ? session.subscription : session.subscription?.id ?? null;
    if (!subId) return { handled: true, action: "no-subscription" };
    const sub = await retrieveLiveSubscription(stripe, subId);
    if (!sub) throw new Error(`Suscripción ${subId} no recuperable`);
    const result = await applyBarberSubscription(db, sub, { plans: opts?.plans });
    // ── Medición (ws6-t2): primer pago → Purchase de Meta, una vez por barbería ──
    if (result.applied && result.shopId && opts?.medirPrimerPago) {
      try {
        await opts.medirPrimerPago(session, result.shopId);
      } catch {
        /* medir nunca cambia la respuesta del webhook */
      }
    }
    return { handled: result.applied, action: `checkout:${result.reason}`, shopId: result.shopId };
  }

  // customer.subscription.created | updated | deleted | paused | resumed | …
  const live = await retrieveLiveSubscription(stripe, objectId);
  if (!live) return { handled: false, action: "subscription:not-found" };
  if (!isBarberSubscription(live)) return { handled: false, action: "not-barber" };
  const result = await applyBarberSubscription(db, live, { plans: opts?.plans });
  return { handled: result.applied, action: `subscription:${result.reason}`, shopId: result.shopId };
}

/**
 * invoice.paid / invoice.payment_succeeded / invoice.payment_failed de la
 * suscripción de la barbería: guarda el COBRO (idempotente por id de factura)
 * y vuelve a aplicar la suscripción, porque el pago es justo lo que reabre
 * una barbería suspendida (y el rechazo, lo que la deja past_due). Las
 * facturas del dental y de las membresías de T4 se ignoran por su marca.
 * Todo sale de la factura RELEÍDA (importe, periodo, suscripción, barbería).
 */
async function handleBarberInvoiceEvent(
  stripe: BarberStripeReader,
  db: BarberBillingDb,
  eventType: string,
  invoiceId: string,
  opts?: { plans?: ReadonlyArray<Pick<BarberResolvedPlan, "id" | "stripePriceIdMonthly" | "stripePriceIdYearly">> },
): Promise<BarberWebhookOutcome> {
  if (!(BARBER_INVOICE_EVENTS as readonly string[]).includes(eventType)) {
    return { handled: false, action: "ignored-type" };
  }
  // La factura VIVA manda (un rechazo que llega después del pago no lo deshace).
  const invoice = await retrieveLiveInvoice(stripe, invoiceId);
  if (!invoice) return { handled: false, action: "invoice:not-found" };
  if (!esFacturaBarber(invoice)) return { handled: false, action: "not-barber" };

  const shop = await resolveBarbershopForSubscription(db, {
    id: facturaSubscriptionId(invoice) ?? "",
    status: "",
    customer: facturaCustomerId(invoice),
    metadata: facturaShopIdDeclarado(invoice) ? { barbershopId: facturaShopIdDeclarado(invoice) as string } : null,
  });
  if (!shop) {
    // Es NUESTRA (lleva la marca de barber) y no sabemos de quién: no se
    // contesta 200 en silencio (ronda 2 de la revisión). Se lanza → la ruta
    // responde 500, queda en el log con el id de la factura y Stripe
    // reintenta (hasta ~3 días): si la barbería aparece (orden de eventos,
    // customer recién guardado), el cobro se registra solo.
    throw new Error(
      `Factura de barber sin barbería: invoice=${invoice.id} customer=${facturaCustomerId(invoice) ?? "—"} ` +
        `barbershopId=${facturaShopIdDeclarado(invoice) ?? "—"}`,
    );
  }

  const cobro = leerCobroDeFactura(invoice, eventType);
  const saved = cobro && db.cobros ? await db.cobros.guardarCobro(shop.id, cobro) : "sin-registro";

  const subId = facturaSubscriptionId(invoice);
  if (subId) {
    const sub = await retrieveLiveSubscription(stripe, subId);
    if (sub) await applyBarberSubscription(db, sub, { plans: opts?.plans });
  }
  return { handled: true, action: `invoice:${cobro?.status ?? "noop"}:${saved}`, shopId: shop.id };
}

// ── Reactivar = pagar el MISMO plan (o uno mayor) ────────────────────────

/**
 * Decisión #10 de Rafael (15-nov-2026): una barbería SUSPENDIDA después de
 * haber pagado solo se reactiva pagando el plan que tenía o uno mayor; no
 * puede bajar de plan para volver a abrir. null = no aplica (al corriente, o
 * alta nueva que nunca pagó): elige el plan que quiera, como hoy.
 */
export interface BarberReactivacion {
  /** El plan que tenía: el mínimo para reactivar. */
  planId: BarberPlanId;
  /** Fin de su último periodo pagado (ISO), si hay registro de cobros. */
  paidThroughAt: string | null;
}

export async function resolverReactivacionBarber(
  shop: Pick<BarberBillingShop, "id" | "plan" | "subscriptionStatus" | "stripeSubscriptionId">,
  now: Date = new Date(),
): Promise<BarberReactivacion | null> {
  let ledger: Awaited<ReturnType<typeof leerRegistroBarber>> = null;
  try {
    ledger = await leerRegistroBarber(shop.id);
  } catch (err) {
    // Sin registro se decide por la suscripción de Stripe (ver suspendidaTrasPagar).
    console.error("[barber billing] registro de cobros no disponible:", (err as Error)?.message ?? err);
  }
  const tieneAcceso = isBarbershopSubscriptionActive(shop) && !barberiaVencida(ledger, now);
  if (!suspendidaTrasPagar({ tieneAcceso, subscriptionStatus: shop.subscriptionStatus, stripeSubscriptionId: shop.stripeSubscriptionId, ledger })) {
    return null;
  }
  if (!isBarberPlanId(shop.plan)) return null;
  return { planId: shop.plan, paidThroughAt: ledger?.paidThroughAt ? ledger.paidThroughAt.toISOString() : null };
}

/**
 * Candado del SERVIDOR (checkout y cambio de plan): con la barbería
 * suspendida, un plan menor que el que tenía responde 409
 * REACTIVATE_SAME_PLAN con `requiredPlan`. `message` llega ya traducido.
 */
export function assertPlanParaReactivar(
  reactivacion: BarberReactivacion | null,
  targetPlanId: BarberPlanId,
  message: string,
): void {
  if (!reactivacion) return;
  if (planPermitidoParaReactivar(reactivacion.planId, targetPlanId)) return;
  throw new BarberBillingError("REACTIVATE_SAME_PLAN", 409, message, { requiredPlan: reactivacion.planId });
}

// ── Checkout ─────────────────────────────────────────────────────────────

/** Primera contratación = nunca tuvo suscripción (el id no se limpia al cancelar). */
export function isFirstBarberContract(shop: Pick<BarberBillingShop, "stripeSubscriptionId">): boolean {
  return !shop.stripeSubscriptionId;
}

export async function createBarberCheckoutSession(args: {
  stripe: Stripe;
  shop: BarberBillingShop;
  plan: BarberResolvedPlan;
  interval: BarberBillingInterval;
  baseUrl: string;
  fallbackEmail?: string | null;
}): Promise<{ url: string; sessionId: string }> {
  const { stripe, shop, plan, interval, baseUrl } = args;
  if (!plan.isActive) {
    throw new BarberBillingError("PLAN_INACTIVE", 400, `El plan ${plan.name} ya no está disponible.`);
  }

  // Ya hay una suscripción VIVA → jamás una segunda (doble cobro recurrente).
  if (shop.stripeSubscriptionId) {
    let existing: (SubscriptionLike & { latest_invoice?: unknown }) | null = null;
    try {
      existing = (await stripe.subscriptions.retrieve(shop.stripeSubscriptionId, {
        expand: ["latest_invoice"],
      })) as unknown as SubscriptionLike & { latest_invoice?: unknown };
    } catch {
      existing = null; // ya no existe en Stripe → contratación normal
    }
    if (existing && isLiveBarberSubscriptionStatus(existing.status)) {
      const inv = existing.latest_invoice as { status?: string; hosted_invoice_url?: string | null } | null;
      throw new BarberBillingError(
        "ALREADY_SUBSCRIBED",
        409,
        "Ya tienes una suscripción activa. Cambia de plan desde esta pantalla o actualiza tu tarjeta.",
        {
          status: existing.status,
          openInvoiceUrl: inv && inv.status === "open" ? inv.hosted_invoice_url ?? null : null,
        },
      );
    }
  }

  // IVA 16 % (contratar y reactivar): sin IVA configurado se corta AQUÍ, antes
  // de crear cliente o precio en Stripe. Nunca se cobra sin IVA en silencio, ni
  // con una tasa que no sea 16 % exclusiva y activa (revisada y cacheada).
  const iva = await barberIvaVerificada(stripe);

  const customerId = await ensureBarberStripeCustomer(stripe, shop, args.fallbackEmail);
  const priceId = await ensureBarberStripePrice(stripe, plan, interval);
  const coupon =
    interval === "month" && isFirstBarberContract(shop)
      ? await ensureBarberFirstMonthCoupon(stripe, plan)
      : null;

  const meta: Record<string, string> = {
    dc_vertical: BARBER_STRIPE_VERTICAL,
    dc_kind: BARBER_STRIPE_KIND,
    barbershopId: shop.id,
    dc_plan: plan.id,
    dc_interval: interval,
    firstMonthCoupon: coupon ?? "",
    dc_iva: iva.modo,
    // Medición (ws6-t2): "1" = primera contratación → su pago es el Purchase.
    [BARBER_PRIMERA_METADATA]: isFirstBarberContract(shop) ? "1" : "0",
  };
  // Medición (ws6-t2): IP, user agent, fbp y fbc de quien abre el checkout, SOLO
  // en la sesión (no en la suscripción): el webhook no tiene navegador y con
  // ellas el Purchase de Meta casa con la persona. Fuera de una petición, {}.
  const senalesMedicion = await metadataMedicionDeLaPeticion();

  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: customerId,
    customer_update: { address: "auto", name: "auto" },
    payment_method_types: ["card"],
    // La tasa va en la LÍNEA: Stripe la deja en el concepto de la suscripción,
    // así que también la llevan todas las renovaciones (no solo esta sesión).
    line_items: [{ price: priceId, quantity: 1, ...barberIvaLinea(iva) }],
    ...barberIvaAutomatico(iva),
    locale: shop.locale === "en" ? "en" : "es",
    metadata: { ...senalesMedicion, ...meta },
    subscription_data: { metadata: meta },
    ...(coupon ? { discounts: [{ coupon }] } : {}),
    // Vuelve a /barber/suscripcion, que confirma la sesión contra Stripe
    // (confirmBarberCheckoutSession) sin esperar al webhook: así nadie cree
    // que el pago falló y paga dos veces.
    success_url: `${baseUrl}/barber/suscripcion?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${baseUrl}/barber/suscripcion?checkout=cancel`,
  });

  if (!session.url) throw new BarberBillingError("CHECKOUT_NO_URL", 502, "Stripe no devolvió la URL de pago.");
  return { url: session.url, sessionId: session.id };
}

/**
 * Al volver de Stripe: verifica que la sesión sea NUESTRA y de ESTA barbería
 * y aplica la suscripción (misma ruta que el webhook → idempotente). Cierra
 * el hueco entre el pago y la llegada del webhook.
 */
export async function confirmBarberCheckoutSession(
  stripe: Stripe,
  db: BarberBillingDb,
  shop: BarberBillingShop,
  sessionId: string,
): Promise<{
  applied: boolean;
  status: string | null;
  paymentStatus: string | null;
  /** Medición (ws6-t2): solo en el PRIMER pago ya acreditado y aplicado; el navegador lo mide una vez. */
  medicion?: CompraBarberNavegador | null;
}> {
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ["subscription.items.data.price"] });
  } catch {
    throw new BarberBillingError("SESSION_NOT_FOUND", 404, "No encontramos esa sesión de pago.");
  }
  if (session.metadata?.dc_kind !== BARBER_STRIPE_KIND || session.metadata?.barbershopId !== shop.id) {
    throw new BarberBillingError("SESSION_NOT_OURS", 403, "Esa sesión de pago no pertenece a esta barbería.");
  }
  const sub = session.subscription as unknown as SubscriptionLike | string | null;
  if (!sub || typeof sub === "string") {
    return { applied: false, status: null, paymentStatus: session.payment_status ?? null };
  }
  const plans = await getBarberPlans();
  const result = await applyBarberSubscription(db, sub, { plans });
  return {
    applied: result.applied,
    status: sub.status,
    paymentStatus: session.payment_status ?? null,
    medicion: result.applied && isLiveBarberSubscriptionStatus(sub.status) ? await medicionDelPrimerPago(session, shop, plans) : null,
  };
}

/**
 * Medición (ws6-t2): lo que el navegador manda a GA4 (purchase), Google Ads
 * («Pago completado») y el píxel (Purchase, mismo event_id que el webhook) al
 * volver de Stripe. null salvo que sea el PRIMER pago de ESTA barbería ya
 * acreditado (decidirCompraBarber). El nombre del plan sale de la tabla y el
 * correo viaja solo en SHA-256. Nunca lanza: medir no cambia la confirmación.
 */
async function medicionDelPrimerPago(
  session: Stripe.Checkout.Session,
  shop: Pick<BarberBillingShop, "id" | "email">,
  plans: ReadonlyArray<Pick<BarberResolvedPlan, "id" | "name">>,
): Promise<CompraBarberNavegador | null> {
  try {
    const compra = decidirCompraBarber(session as unknown as SesionCompraBarber, shop.id);
    if (!compra) return null;
    // Una vez por barbería también en el navegador: si su primer pago ya quedó
    // marcado con OTRA sesión (dos pestañas pagadas), esta no se mide.
    if (!(await navegadorPuedeMedirCompra(shop.id, compra.transactionId))) return null;
    const correo = normalizarCorreoGoogle(shop.email);
    const planName = plans.find((p) => p.id === compra.planId)?.name ?? null;
    return compraParaNavegador(compra, planName, correo ? sha256(correo) : null);
  } catch {
    return null;
  }
}

// ── Cambio de plan con prorrateo (espejo del enfoque del dental) ─────────

/**
 * Dirección del cambio: manda el importe (es lo que Stripe prorratea), con el
 * TIER como veto — bajar de plan nunca se cobra hoy aunque el precio
 * congelado en la suscripción sea menor que el del plan destino.
 */
export function resolveBarberChangeDirection(args: {
  currentCents: number;
  targetCents: number;
  currentPlanId?: string | null;
  targetPlanId?: string | null;
}): BarberChangeDirection {
  const byAmount: BarberChangeDirection =
    args.targetCents > args.currentCents ? "upgrade" : args.targetCents < args.currentCents ? "downgrade" : "same";
  if (byAmount !== "upgrade") return byAmount;
  if (isBarberPlanId(args.currentPlanId) && isBarberPlanId(args.targetPlanId)) {
    if (barberPlanRank(args.targetPlanId) < barberPlanRank(args.currentPlanId)) return "downgrade";
  }
  return "upgrade";
}

/**
 * Parámetros del subscriptions.update. INVARIANTE (mismo ciclo): sin
 * billing_cycle_anchor — la fecha de renovación NO se mueve y en ella se cobra
 * el periodo completo del plan nuevo. UPGRADE: always_invoice (cobra el
 * diferencial AHORA) + error_if_incomplete (si la tarjeta rechaza, el plan NO
 * cambia). DOWNGRADE: create_prorations (crédito a la próxima factura).
 *
 * CAMBIO DE CICLO (mensual ↔ anual, ws6-t2): Stripe reinicia el periodo en
 * cuanto cambia el intervalo, así que se pide explícito (`billing_cycle_anchor:
 * "now"`, también en la simulación) y se factura AL MOMENTO: el periodo nuevo
 * completo menos el crédito de lo no usado, con IVA. Siempre always_invoice +
 * error_if_incomplete: si hay algo que cobrar y la tarjeta rechaza, nada cambia;
 * si el crédito es mayor (anual → mensual), Stripe deja el sobrante como saldo a
 * favor que se gasta en las mensualidades siguientes.
 */
export function buildBarberSubscriptionUpdateParams(args: {
  itemId: string;
  priceId: string;
  direction: BarberChangeDirection;
  metadata: Record<string, string>;
  /**
   * IVA del plan nuevo (ws6-t2). Con tasa, va en el CONCEPTO (items[].tax_rates):
   * lo llevan el prorrateo de hoy y todas las renovaciones. Sin `iva` el update
   * sale como siempre (solo lo omiten las pruebas viejas del contrato).
   */
  iva?: BarberIva | null;
  /** ¿Cambia el ciclo (mensual ↔ anual)? Ver arriba. */
  cicloCambia?: boolean;
  /**
   * Instante (epoch s) con el que la VISTA PREVIA calculó el prorrateo (revisión
   * ws6-t3, m4): el update usa el mismo, así se cobra lo que el modal enseñó y
   * no unos centavos más por el tiempo que estuvo abierto.
   */
  prorationDate?: number | null;
}): {
  items: Array<{ id: string; price: string; tax_rates?: string[] }>;
  proration_behavior: "always_invoice" | "create_prorations";
  metadata: Record<string, string>;
  payment_behavior?: "error_if_incomplete";
  automatic_tax?: { enabled: true };
  billing_cycle_anchor?: "now";
  proration_date?: number;
} {
  const cobraHoy = args.direction === "upgrade" || args.cicloCambia === true;
  return {
    items: [{ id: args.itemId, price: args.priceId, ...(args.iva ? barberIvaLinea(args.iva) : {}) }],
    proration_behavior: cobraHoy ? "always_invoice" : "create_prorations",
    metadata: args.metadata,
    ...(cobraHoy ? { payment_behavior: "error_if_incomplete" as const } : {}),
    ...(args.cicloCambia ? { billing_cycle_anchor: "now" as const } : {}),
    ...(typeof args.prorationDate === "number" ? { proration_date: args.prorationDate } : {}),
    ...(args.iva ? barberIvaAutomatico(args.iva) : {}),
  };
}

/**
 * Dirección cuando cambia el ciclo: manda el TIER (subir/bajar de plan); con el
 * mismo plan, mensual → anual cuenta como «upgrade» y anual → mensual como
 * «downgrade». Solo es para textos y avisos: el cobro de un cambio de ciclo
 * siempre se calcula y factura al momento (ver arriba).
 */
export function barberCycleChangeDirection(args: {
  currentPlanId: string | null | undefined;
  targetPlanId: BarberPlanId;
  toInterval: BarberBillingInterval;
}): BarberChangeDirection {
  if (isBarberPlanId(args.currentPlanId) && args.currentPlanId !== args.targetPlanId) {
    return barberPlanRank(args.targetPlanId) > barberPlanRank(args.currentPlanId) ? "upgrade" : "downgrade";
  }
  return args.toInterval === "year" ? "upgrade" : "downgrade";
}

/** Fin del periodo NUEVO según la simulación (la línea no-prorrateo del plan nuevo). */
export function previewNewPeriodEndSeconds(lines: PreviewLineRaw[]): number | null {
  const linea = lines.find((l) => !l.proration && typeof l.period?.end === "number");
  return linea?.period?.end ?? null;
}

export interface PreviewLineRaw {
  proration?: boolean;
  amount?: number | null;
  description?: string | null;
  period?: { start?: number | null; end?: number | null } | null;
}

/** Una factura de prorrateo SIEMPRE trae líneas proration:true. */
export function hasProrationLines(lines: PreviewLineRaw[]): boolean {
  return lines.some((l) => l.proration);
}

/** ¿La simulación trae además la RENOVACIÓN del próximo ciclo? (inflaría el "hoy"). */
export function hasRenewalLine(lines: PreviewLineRaw[], currentPeriodEndSeconds: number | null | undefined): boolean {
  if (!currentPeriodEndSeconds) return false;
  const threshold = currentPeriodEndSeconds - 60;
  return lines.some((l) => !l.proration && (l.period?.start ?? 0) >= threshold);
}

/** Centavos a cobrar HOY según la simulación; null = la simulación no es la del cobro inmediato. */
export function previewAmountDueCents(
  invoice: { amount_due?: number | null; lines?: { data?: PreviewLineRaw[] } | null } | null | undefined,
  currentPeriodEndSeconds?: number | null,
): number | null {
  const lines = invoice?.lines?.data ?? [];
  if (!hasProrationLines(lines)) return null;
  if (hasRenewalLine(lines, currentPeriodEndSeconds)) return null;
  return Math.max(0, invoice?.amount_due ?? 0);
}

export interface BarberPreviewLine {
  kind: "credit" | "charge" | "other";
  amountCents: number;
  description: string | null;
}

export function mapPreviewLines(lines: PreviewLineRaw[]): BarberPreviewLine[] {
  return lines.map((l) => {
    const amountCents = l.amount ?? 0;
    if (l.proration) return { kind: amountCents < 0 ? "credit" : "charge", amountCents, description: null };
    return { kind: "other", amountCents, description: l.description ?? null };
  });
}

const CHARGE_ERROR_CODES = new Set([
  "card_declined",
  "expired_card",
  "incorrect_cvc",
  "incorrect_number",
  "insufficient_funds",
  "processing_error",
  "authentication_required",
  "payment_intent_authentication_failure",
  "subscription_payment_intent_requires_action",
  "invoice_payment_intent_requires_action",
]);

export type BarberChargeFailureReason =
  | "insufficient_funds"
  | "expired_card"
  | "incorrect_cvc"
  | "authentication_required"
  | "declined";

/** ¿El error de Stripe es un FALLO DE COBRO (y no un request inválido nuestro)? */
export function isStripeChargeFailure(err: unknown): boolean {
  const e = err as { type?: string; code?: string; raw?: { code?: string; payment_intent?: unknown } } | null;
  if (!e) return false;
  if (e.type === "StripeCardError") return true;
  const code = e.code ?? e.raw?.code;
  if (code && CHARGE_ERROR_CODES.has(code)) return true;
  return !!e.raw?.payment_intent;
}

export function chargeFailureReason(err: unknown): BarberChargeFailureReason {
  const e = err as { code?: string; decline_code?: string; raw?: { code?: string; decline_code?: string } } | null;
  const code = e?.code ?? e?.raw?.code;
  const decline = e?.decline_code ?? e?.raw?.decline_code;
  if (decline === "insufficient_funds" || code === "insufficient_funds") return "insufficient_funds";
  if (code === "expired_card") return "expired_card";
  if (code === "incorrect_cvc") return "incorrect_cvc";
  if (
    code === "authentication_required" ||
    code === "payment_intent_authentication_failure" ||
    code === "subscription_payment_intent_requires_action" ||
    code === "invoice_payment_intent_requires_action"
  ) {
    return "authentication_required";
  }
  return "declined";
}

type LiveSubscription = Stripe.Subscription & SubscriptionLike;

async function loadLiveSubscription(
  stripe: Stripe,
  shop: BarberBillingShop,
  expand: { expand: string[] } = SUB_EXPAND,
): Promise<LiveSubscription> {
  if (!shop.stripeSubscriptionId) {
    throw new BarberBillingError("NO_SUBSCRIPTION", 409, "Aún no tienes una suscripción: contrata un plan primero.");
  }
  let sub: Stripe.Subscription;
  try {
    sub = await stripe.subscriptions.retrieve(shop.stripeSubscriptionId, expand as never);
  } catch (err: any) {
    const code = err?.code ?? err?.raw?.code;
    if (code === "resource_missing") {
      throw new BarberBillingError(
        "SUBSCRIPTION_MISSING",
        409,
        "Tu suscripción ya no existe en Stripe. Vuelve a contratar el plan que quieras.",
      );
    }
    throw new BarberBillingError("STRIPE_ERROR", 502, err?.message ?? "Stripe no respondió.");
  }
  if (!isLiveBarberSubscriptionStatus(sub.status)) {
    throw new BarberBillingError(
      "SUBSCRIPTION_NOT_LIVE",
      409,
      `Tu suscripción no está activa (${sub.status}). Vuelve a contratar el plan que quieras.`,
      { status: sub.status },
    );
  }
  return sub as LiveSubscription;
}

/** Para cambiar de plan o de ciclo: la suscripción con su última factura (para mandar a pagarla). */
const SUB_EXPAND_CAMBIO = { expand: ["items.data.price", "latest_invoice"] };

export const BARBER_MENSAJE_CANCELACION_PROGRAMADA =
  "Tienes la cancelación programada: reanuda tu plan antes de cambiarlo.";
export const BARBER_MENSAJE_PAGO_PENDIENTE =
  "Tienes un pago pendiente: paga la factura abierta y después cambia de plan.";

/**
 * Candado del cambio de plan o de ciclo (revisión ws6-t3), en la simulación y en
 * el cambio real:
 *  · M2 — con la cancelación programada (cancel_at_period_end / cancel_at) → 409
 *    CANCEL_SCHEDULED. Cambiar de ciclo cobra el año y la suscripción seguiría
 *    «por cancelarse» (según Stripe, al fin del periodo nuevo o incluso del
 *    viejo): primero se reanuda, después se cambia.
 *  · m3 — solo con la suscripción `active`. past_due/unpaid → 409 PAYMENT_PENDING
 *    (con la liga de la factura abierta): el prorrateo acreditaría tiempo de un
 *    periodo que no se pagó. Cualquier otro estado → 409 SUBSCRIPTION_NOT_ACTIVE.
 * El pago pendiente va primero: reanudar no resuelve una factura sin pagar.
 */
export function assertSuscripcionCambiable(sub: SubscriptionLike & { latest_invoice?: unknown }): void {
  if (sub.status !== "active") {
    const inv = sub.latest_invoice && typeof sub.latest_invoice === "object"
      ? (sub.latest_invoice as { status?: string; hosted_invoice_url?: string | null })
      : null;
    const openInvoiceUrl = inv && inv.status === "open" ? inv.hosted_invoice_url ?? null : null;
    if (sub.status === "past_due" || sub.status === "unpaid") {
      throw new BarberBillingError("PAYMENT_PENDING", 409, BARBER_MENSAJE_PAGO_PENDIENTE, {
        status: sub.status,
        openInvoiceUrl,
      });
    }
    throw new BarberBillingError(
      "SUBSCRIPTION_NOT_ACTIVE",
      409,
      `Tu suscripción no está al corriente (${sub.status}): por ahora no se puede cambiar de plan. Escríbenos a soporte.`,
      { status: sub.status, openInvoiceUrl },
    );
  }
  if (sub.cancel_at_period_end === true || (typeof sub.cancel_at === "number" && sub.cancel_at > 0)) {
    throw new BarberBillingError("CANCEL_SCHEDULED", 409, BARBER_MENSAJE_CANCELACION_PROGRAMADA, {
      cancelAt: sub.cancel_at ? new Date(sub.cancel_at * 1000).toISOString() : null,
    });
  }
}

/**
 * Cuánto vale la fecha de prorrateo de una vista previa (m4). La pone el
 * NAVEGADOR al confirmar, así que se acota: una fecha vieja acreditaría tiempo
 * ya usado. Fuera de [ahora − 15 min, ahora + 1 min] o antes del inicio del
 * periodo en curso → 409 PREVIEW_EXPIRED (la pantalla vuelve a simular).
 */
export const BARBER_PRORRATEO_VIGENCIA_S = 15 * 60;

export function fechaDeProrrateoVigente(
  prorationDate: number | null | undefined,
  periodStartSeconds: number | null,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): number | null {
  if (prorationDate === null || prorationDate === undefined) return null;
  const vigente =
    Number.isInteger(prorationDate) &&
    prorationDate <= nowSeconds + 60 &&
    nowSeconds - prorationDate <= BARBER_PRORRATEO_VIGENCIA_S &&
    (periodStartSeconds === null || prorationDate >= periodStartSeconds);
  if (!vigente) {
    throw new BarberBillingError(
      "PREVIEW_EXPIRED",
      409,
      "Los importes que viste ya no están vigentes: revisa el cálculo otra vez antes de confirmar.",
    );
  }
  return prorationDate;
}

export interface BarberPlanChangePreview {
  direction: BarberChangeDirection;
  /** Ciclo DESTINO (el de la suscripción si no cambia). */
  interval: BarberBillingInterval;
  /** Ciclo de HOY de la suscripción. */
  fromInterval: BarberBillingInterval;
  /** true = mensual ↔ anual: se factura al momento y la fecha de renovación pasa a ser hoy + 1 periodo. */
  intervalChange: boolean;
  /** true = hay un cobro (o crédito) que se calcula HOY: upgrade o cambio de ciclo. */
  chargesNow: boolean;
  currency: string;
  /** Centavos a cobrar HOY (0 en downgrade, o si el crédito lo cubre). */
  amountDueNowCents: number;
  /** Crédito que sobra y queda a favor para las siguientes facturas (anual → mensual). */
  creditLeftCents: number;
  /** Centavos del periodo completo del plan destino en la renovación (SIN IVA: precio de la tabla). */
  nextAmountCents: number;
  /** IVA 16 % de la renovación y total con IVA (ws6-t2): el plan nuevo ya lleva la tasa. */
  nextTaxCents: number;
  nextTotalCents: number;
  /** IVA incluido en el cobro de HOY según la simulación de Stripe; null si no lo reporta. */
  taxNowCents: number | null;
  /** Tasa que se pinta («IVA 16 %»). */
  ivaPct: number;
  nextBillingDate: string | null;
  lines: BarberPreviewLine[];
  /** true = no se pudo simular; el importe exacto no está disponible. */
  unavailable: boolean;
  /**
   * Instante (epoch s) con el que se calculó el prorrateo (m4). La pantalla lo
   * reenvía al confirmar y el cambio real prorratea con el mismo. null en el
   * cambio de CICLO (ver abajo): ahí no se fija.
   */
  prorationDate: number | null;
}

interface PlanDelCambio {
  item: LiveSubscription["items"]["data"][number];
  fromInterval: BarberBillingInterval;
  toInterval: BarberBillingInterval;
  cicloCambia: boolean;
  targetCents: number;
  direction: BarberChangeDirection;
}

/**
 * Lo que tienen en común la simulación y el cambio real: el concepto, el ciclo
 * de hoy y el de destino (por defecto el mismo), el importe del plan destino y
 * la dirección. Mismo plan y mismo ciclo → 400 SAME_PLAN.
 */
function planearCambio(
  sub: LiveSubscription,
  shop: BarberBillingShop,
  currentPlan: BarberResolvedPlan,
  targetPlan: BarberResolvedPlan,
  targetInterval: BarberBillingInterval | null | undefined,
): PlanDelCambio {
  const item = sub.items.data[0];
  if (!item) throw new BarberBillingError("NO_ITEMS", 409, "Suscripción sin conceptos en Stripe.");
  const fromInterval = subscriptionInterval(sub);
  const toInterval = targetInterval ?? fromInterval;
  const cicloCambia = toInterval !== fromInterval;
  if (!cicloCambia && targetPlan.id === shop.plan) {
    throw new BarberBillingError("SAME_PLAN", 400, "Ya estás en este plan.");
  }
  const targetCents = planAmountCents(targetPlan, toInterval);
  if (targetCents === null) {
    throw new BarberBillingError(
      "INTERVAL_UNAVAILABLE",
      400,
      `El plan ${targetPlan.name} no tiene precio ${toInterval === "year" ? "anual" : "mensual"} configurado.`,
    );
  }
  const direction = cicloCambia
    ? barberCycleChangeDirection({ currentPlanId: shop.plan, targetPlanId: targetPlan.id, toInterval })
    : resolveBarberChangeDirection({
        currentCents: item.price.unit_amount ?? planAmountCents(currentPlan, fromInterval) ?? 0,
        targetCents,
        currentPlanId: shop.plan,
        targetPlanId: targetPlan.id,
      });
  return { item, fromInterval, toInterval, cicloCambia, targetCents, direction };
}

/** Fin aproximado de un periodo que empieza hoy (solo si Stripe no lo dice). */
function finDePeriodoDesdeHoy(interval: BarberBillingInterval, now: Date = new Date()): string {
  const d = new Date(now);
  if (interval === "year") d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString();
}

/** Simula el cambio de plan (o de ciclo) sin ningún efecto (no toca la suscripción ni la BD). */
export async function previewBarberPlanChange(args: {
  stripe: Stripe;
  shop: BarberBillingShop;
  currentPlan: BarberResolvedPlan;
  targetPlan: BarberResolvedPlan;
  /** Ciclo destino; sin él se conserva el de la suscripción. */
  targetInterval?: BarberBillingInterval | null;
  /** Reloj (ms) para las pruebas. */
  now?: number;
}): Promise<BarberPlanChangePreview> {
  const { stripe, shop, currentPlan, targetPlan } = args;
  // Mismo candado de IVA que el cambio real: el modal no promete un cobro que no se puede hacer.
  const iva = await barberIvaVerificada(stripe);
  const sub = await loadLiveSubscription(stripe, shop, SUB_EXPAND_CAMBIO);
  assertSuscripcionCambiable(sub);
  const prorationDate = Math.floor((args.now ?? Date.now()) / 1000);
  const { item, fromInterval, toInterval, cicloCambia, targetCents, direction } = planearCambio(
    sub as LiveSubscription,
    shop,
    currentPlan,
    targetPlan,
    args.targetInterval,
  );
  const chargesNow = direction === "upgrade" || cicloCambia;
  const periodEnd = subscriptionPeriodEndSeconds(sub);
  const next = barberDesgloseIva(targetCents);
  const baseline: BarberPlanChangePreview = {
    direction,
    interval: toInterval,
    fromInterval,
    intervalChange: cicloCambia,
    chargesNow,
    currency: (item.price.currency ?? BARBER_CURRENCY).toUpperCase(),
    amountDueNowCents: 0,
    creditLeftCents: 0,
    nextAmountCents: targetCents,
    nextTaxCents: next.ivaCents,
    nextTotalCents: next.totalCents,
    taxNowCents: chargesNow ? null : 0,
    ivaPct: BARBER_IVA_PCT,
    nextBillingDate: cicloCambia
      ? finDePeriodoDesdeHoy(toInterval)
      : periodEnd
        ? new Date(periodEnd * 1000).toISOString()
        : null,
    lines: [],
    unavailable: false,
    prorationDate: cicloCambia ? null : prorationDate,
  };
  if (!chargesNow) return baseline;

  const priceId = await ensureBarberStripePrice(stripe, targetPlan, toInterval);
  // La simulación lleva la MISMA tasa (y, si cambia el ciclo, el mismo reinicio
  // del periodo) que el update real. En el mismo ciclo además fija el instante del
  // prorrateo (m4), que el update reusa. En el cambio de CICLO no (revisión r2,
  // idea 1): no está probado que Stripe acepte proration_date junto con
  // billing_cycle_anchor "now", y si no lo aceptara TODO cambio de ciclo fallaría;
  // con el ancla en «ahora» la diferencia entre simular y cobrar es de centavos.
  const fijaInstante = !cicloCambia;
  let invoice: any = null;
  try {
    invoice = await (stripe.invoices as any).createPreview({
      customer: shop.stripeCustomerId ?? undefined,
      subscription: sub.id,
      subscription_details: {
        items: [{ id: item.id, price: priceId, quantity: item.quantity ?? 1, ...barberIvaLinea(iva) }],
        proration_behavior: "always_invoice",
        ...(fijaInstante ? { proration_date: prorationDate } : {}),
        ...(cicloCambia ? { billing_cycle_anchor: "now" } : {}),
      },
      ...barberIvaAutomatico(iva),
    });
  } catch (err: any) {
    try {
      invoice = await stripe.rawRequest("GET", "/v1/invoices/upcoming", {
        subscription: sub.id,
        subscription_items: [{ id: item.id, price: priceId, quantity: item.quantity ?? 1, ...barberIvaLinea(iva) }],
        subscription_proration_behavior: "always_invoice",
        ...(fijaInstante ? { subscription_proration_date: prorationDate } : {}),
        ...(cicloCambia ? { subscription_billing_cycle_anchor: "now" } : {}),
        ...barberIvaAutomatico(iva),
      } as any);
    } catch (err2: any) {
      console.warn("[barber billing] preview no disponible:", err?.message, "/", err2?.message);
    }
  }
  if (!invoice) return { ...baseline, unavailable: true };
  const lines: PreviewLineRaw[] = invoice.lines?.data ?? [];
  const amountDueNowCents = previewAmountDueCents(invoice, periodEnd);
  if (amountDueNowCents === null) return { ...baseline, unavailable: true };
  const nuevoFin = cicloCambia ? previewNewPeriodEndSeconds(lines) : null;
  const total = typeof invoice.total === "number" ? invoice.total : null;
  return {
    ...baseline,
    currency: (invoice.currency ?? item.price.currency ?? BARBER_CURRENCY).toUpperCase(),
    amountDueNowCents,
    creditLeftCents: total !== null && total < 0 ? -total : 0,
    taxNowCents: invoiceTaxCents(invoice),
    lines: mapPreviewLines(lines),
    ...(nuevoFin ? { nextBillingDate: new Date(nuevoFin * 1000).toISOString() } : {}),
  };
}

export interface BarberPlanChangeResult {
  plan: BarberPlanId;
  interval: BarberBillingInterval;
  status: string;
  direction: BarberChangeDirection;
  chargedNow: boolean;
}

/**
 * Ejecuta el cambio de plan (o de ciclo mensual ↔ anual) sobre la suscripción
 * viva y aplica el resultado a la barbería (matriz + sucursales). Sin
 * idempotencyKey a propósito: una clave estable haría que Stripe repitiera el
 * error cacheado cuando el usuario corrige su tarjeta.
 *
 * DOBLE CLIC (revisión ws6-t3, m2): en el MISMO ciclo un segundo update con el
 * precio ya puesto no prorratea nada. En un cambio de CICLO sí importaba: con
 * `billing_cycle_anchor: "now"` un segundo update reiniciaba otra vez el periodo
 * y Stripe facturaba unos centavos de prorrateo. Por eso, justo antes del
 * update, se vuelve a leer la suscripción: si ya tiene el precio destino (otra
 * pestaña o un clic doble ganó) → 400 SAME_PLAN sin tocar nada; si cambió a
 * otra cosa → 409 SUBSCRIPTION_CHANGED. La ventana que queda entre esa lectura
 * y el update es de un viaje a Stripe; el modal además deshabilita el botón.
 */
export async function changeBarberPlan(args: {
  stripe: Stripe;
  db: BarberBillingDb;
  shop: BarberBillingShop;
  currentPlan: BarberResolvedPlan;
  targetPlan: BarberResolvedPlan;
  plans: BarberResolvedPlan[];
  /** Ciclo destino; sin él se conserva el de la suscripción. */
  targetInterval?: BarberBillingInterval | null;
  /**
   * `prorationDate` de la vista previa (m4); sin él, Stripe prorratea con «ahora».
   * Se ignora en el cambio de ciclo (revisión r2, idea 1).
   */
  prorationDate?: number | null;
  /** Reloj (ms) para las pruebas. */
  now?: number;
}): Promise<BarberPlanChangeResult> {
  const { stripe, db, shop, currentPlan, targetPlan } = args;
  if (!targetPlan.isActive) {
    throw new BarberBillingError("PLAN_INACTIVE", 400, `El plan ${targetPlan.name} ya no está disponible.`);
  }
  // Cambiar de plan o de ciclo = condiciones NUEVAS → con IVA (prorrateo y
  // renovaciones). Sin IVA configurado (o con una tasa que no es 16 % exclusiva
  // y activa) se corta antes de tocar la suscripción.
  const iva = await barberIvaVerificada(stripe);
  const sub = await loadLiveSubscription(stripe, shop, SUB_EXPAND_CAMBIO);
  assertSuscripcionCambiable(sub);
  const { item, toInterval, cicloCambia, direction } = planearCambio(
    sub,
    shop,
    currentPlan,
    targetPlan,
    args.targetInterval,
  );
  // Cambio de CICLO: sin proration_date aunque el navegador lo mande (ver la simulación).
  const prorationDate = cicloCambia
    ? null
    : fechaDeProrrateoVigente(
        args.prorationDate,
        subscriptionPeriodStartSeconds(sub),
        Math.floor((args.now ?? Date.now()) / 1000),
      );
  const priceId = await ensureBarberStripePrice(stripe, targetPlan, toInterval);

  // m2: la foto de la suscripción justo antes del update.
  const fresca = await loadLiveSubscription(stripe, shop, SUB_EXPAND_CAMBIO);
  assertSuscripcionCambiable(fresca);
  const precioFresco = fresca.items?.data?.[0]?.price?.id ?? null;
  if (precioFresco === priceId) {
    throw new BarberBillingError("SAME_PLAN", 400, "Tu plan ya tiene este cambio: no se cobró nada más.");
  }
  if (fresca.items?.data?.[0]?.id !== item.id || precioFresco !== (item.price?.id ?? null)) {
    throw new BarberBillingError(
      "SUBSCRIPTION_CHANGED",
      409,
      "Tu suscripción acaba de cambiar. Recarga la página para ver tu plan antes de cambiarlo otra vez.",
    );
  }

  let updated: Stripe.Subscription;
  try {
    updated = await stripe.subscriptions.update(
      sub.id,
      {
        ...buildBarberSubscriptionUpdateParams({
          itemId: item.id,
          priceId,
          direction,
          cicloCambia,
          prorationDate,
          metadata: {
            ...(sub.metadata ?? {}),
            dc_vertical: BARBER_STRIPE_VERTICAL,
            dc_kind: BARBER_STRIPE_KIND,
            barbershopId: shop.id,
            dc_plan: targetPlan.id,
            dc_interval: toInterval,
            dc_iva: iva.modo,
          },
          iva,
        }),
        expand: ["items.data.price"],
      } as Stripe.SubscriptionUpdateParams,
    );
  } catch (err: any) {
    if (isStripeChargeFailure(err)) {
      throw new BarberBillingError(
        "UPGRADE_PAYMENT_FAILED",
        402,
        "No se pudo cobrar la diferencia del cambio de plan. Tu plan NO cambió.",
        { reason: chargeFailureReason(err) },
      );
    }
    throw new BarberBillingError("STRIPE_ERROR", 502, err?.message ?? "Stripe rechazó el cambio de plan.");
  }

  // La suscripción actualizada ya trae el precio nuevo (con dc_plan) → la
  // misma aplicación que usa el webhook, para no divergir.
  await applyBarberSubscription(db, updated as unknown as SubscriptionLike, { plans: args.plans });
  return {
    plan: targetPlan.id,
    interval: toInterval,
    status: updated.status,
    direction,
    chargedNow: direction === "upgrade" || cicloCambia,
  };
}

// ── Cancelar / reanudar ──────────────────────────────────────────────────

/**
 * cancel=true → cancel_at_period_end (el plan sigue hasta el fin del periodo
 * pagado; Stripe manda customer.subscription.deleted al terminar). cancel=false
 * → reanuda antes de que termine.
 */
export async function setBarberSubscriptionCancel(
  stripe: Stripe,
  db: BarberBillingDb,
  shop: BarberBillingShop,
  cancel: boolean,
  plans: BarberResolvedPlan[],
): Promise<{ status: string; cancelAtPeriodEnd: boolean; currentPeriodEndAt: string | null }> {
  const sub = await loadLiveSubscription(stripe, shop);
  // Reanudar (revisión ws6-t3 r2, n2): una cancelación «en una fecha» puesta desde
  // el dashboard de Stripe deja `cancel_at` con cancel_at_period_end=false; el
  // candado del cambio de plan mira los dos, así que reanudar tiene que quitar el
  // que haya. Se manda UNO solo (nunca cancel_at y cancel_at_period_end juntos):
  // con cancel_at_period_end=true basta apagarlo (Stripe borra su cancel_at); con
  // un cancel_at suelto se borra mandándolo vacío.
  const quitarFecha = !cancel && sub.cancel_at_period_end !== true && typeof sub.cancel_at === "number" && sub.cancel_at > 0;
  const updated = await stripe.subscriptions.update(sub.id, {
    ...(quitarFecha ? { cancel_at: "" } : { cancel_at_period_end: cancel }),
    expand: ["items.data.price"],
  } as unknown as Stripe.SubscriptionUpdateParams);
  await applyBarberSubscription(db, updated as unknown as SubscriptionLike, { plans });
  const periodEnd = subscriptionPeriodEndSeconds(updated as unknown as SubscriptionLike);
  return {
    status: updated.status,
    cancelAtPeriodEnd: updated.cancel_at_period_end,
    currentPeriodEndAt: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
  };
}

// ── Portal de facturación (configuración PROPIA de barber) ───────────────

let _portalConfigId: string | null = null;

/**
 * Configuración del portal SOLO para barber: actualizar tarjeta, ver
 * facturas y datos de contacto. SIN cambio de plan ni cancelación dentro de
 * Stripe (eso vive en /barber/suscripcion, con prorrateo y límites propios),
 * así un cliente barber jamás ve el catálogo del dental desde el portal.
 */
export async function ensureBarberPortalConfiguration(stripe: Stripe): Promise<string> {
  if (_portalConfigId) return _portalConfigId;
  const existing = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
  const ours = existing.data.find((c) => c.metadata?.dc_vertical === BARBER_STRIPE_VERTICAL);
  if (ours) {
    _portalConfigId = ours.id;
    return ours.id;
  }
  const created = await stripe.billingPortal.configurations.create(
    {
      business_profile: { headline: "DaleControl Barber" },
      features: {
        customer_update: { enabled: true, allowed_updates: ["email", "address", "phone", "name"] },
        invoice_history: { enabled: true },
        payment_method_update: { enabled: true },
        subscription_cancel: { enabled: false },
        subscription_update: { enabled: false },
      },
      metadata: { dc_vertical: BARBER_STRIPE_VERTICAL },
    },
    { idempotencyKey: "dcbarber-portal-config-v1" },
  );
  _portalConfigId = created.id;
  return created.id;
}

export async function createBarberPortalSession(
  stripe: Stripe,
  shop: BarberBillingShop,
  returnUrl: string,
): Promise<string> {
  if (!shop.stripeCustomerId) {
    throw new BarberBillingError("NO_CUSTOMER", 400, "Aún no hay un método de pago: contrata un plan primero.");
  }
  const configuration = await ensureBarberPortalConfiguration(stripe);
  const session = await stripe.billingPortal.sessions.create({
    customer: shop.stripeCustomerId,
    configuration,
    return_url: returnUrl,
  });
  return session.url;
}

// ── Resumen para el panel (suscripción, tarjeta, facturas, cobros fallidos) ──

export interface BarberInvoiceSummary {
  id: string;
  number: string | null;
  status: string;
  amountDueCents: number;
  amountPaidCents: number;
  currency: string;
  createdAt: string;
  hostedInvoiceUrl: string | null;
  invoicePdf: string | null;
  attemptCount: number;
  nextPaymentAttemptAt: string | null;
  /** true = Stripe intentó cobrarla y la tarjeta rechazó (sigue abierta) o quedó incobrable. */
  failed: boolean;
  failureMessage: string | null;
}

export interface BarberSubscriptionSummary {
  id: string;
  status: string;
  live: boolean;
  interval: BarberBillingInterval;
  planId: BarberPlanId | null;
  currentPeriodEndAt: string | null;
  cancelAtPeriodEnd: boolean;
  cancelAt: string | null;
  canceledAt: string | null;
  paymentMethod: { brand: string; last4: string; expMonth: number; expYear: number } | null;
  openInvoiceUrl: string | null;
  /**
   * ¿Cobra IVA hoy? (tasa en el concepto, tasa por defecto o Stripe Tax; ver
   * subscriptionLlevaIva). false en las de antes del IVA: su «Tu plan» no dice
   * «+ IVA» (revisión ws6-t3, m1). Opcional para resúmenes viejos en caché.
   */
  taxed?: boolean;
}

export interface BarberBillingSummary {
  configured: boolean;
  /** Mensaje si Stripe no respondió (el panel sigue mostrando los planes). */
  stripeError: string | null;
  subscription: BarberSubscriptionSummary | null;
  invoices: BarberInvoiceSummary[];
  failedAttempts: BarberInvoiceSummary[];
}

function iso(seconds: number | null | undefined): string | null {
  return seconds ? new Date(seconds * 1000).toISOString() : null;
}

function summarizeInvoice(inv: any): BarberInvoiceSummary {
  const pi = inv.payment_intent && typeof inv.payment_intent === "object" ? inv.payment_intent : null;
  const lastError = pi?.last_payment_error ?? null;
  const finalizationError = inv.last_finalization_error ?? null;
  const attemptCount = Number(inv.attempt_count ?? 0);
  const failed =
    (inv.status === "open" && attemptCount > 0) ||
    inv.status === "uncollectible" ||
    Boolean(lastError);
  const failureMessage =
    lastError?.decline_code ?? lastError?.code ?? lastError?.message ?? finalizationError?.message ?? null;
  return {
    id: inv.id,
    number: inv.number ?? null,
    status: inv.status ?? "unknown",
    amountDueCents: Number(inv.amount_due ?? 0),
    amountPaidCents: Number(inv.amount_paid ?? 0),
    currency: String(inv.currency ?? BARBER_CURRENCY).toUpperCase(),
    createdAt: iso(inv.created) ?? new Date(0).toISOString(),
    hostedInvoiceUrl: inv.hosted_invoice_url ?? null,
    invoicePdf: inv.invoice_pdf ?? null,
    attemptCount,
    nextPaymentAttemptAt: iso(inv.next_payment_attempt),
    failed,
    failureMessage: failed ? failureMessage : null,
  };
}

export async function getBarberBillingSummary(
  stripe: Stripe | null,
  shop: BarberBillingShop,
  plans: BarberResolvedPlan[],
): Promise<BarberBillingSummary> {
  const empty: BarberBillingSummary = {
    configured: Boolean(stripe),
    stripeError: null,
    subscription: null,
    invoices: [],
    failedAttempts: [],
  };
  if (!stripe || !shop.stripeCustomerId) return empty;

  try {
    let subscription: BarberSubscriptionSummary | null = null;
    if (shop.stripeSubscriptionId) {
      try {
        const sub = (await stripe.subscriptions.retrieve(shop.stripeSubscriptionId, {
          expand: ["items.data.price", "default_payment_method", "latest_invoice"],
        })) as unknown as LiveSubscription & {
          default_payment_method?: any;
          latest_invoice?: any;
        };
        const pm = sub.default_payment_method && typeof sub.default_payment_method === "object"
          ? sub.default_payment_method
          : null;
        const card = pm?.card ?? null;
        const latest = sub.latest_invoice && typeof sub.latest_invoice === "object" ? sub.latest_invoice : null;
        subscription = {
          id: sub.id,
          status: sub.status,
          live: isLiveBarberSubscriptionStatus(sub.status),
          interval: subscriptionInterval(sub),
          planId: subscriptionPlanId(sub, plans),
          currentPeriodEndAt: iso(subscriptionPeriodEndSeconds(sub)),
          cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
          cancelAt: iso(sub.cancel_at),
          canceledAt: iso(sub.canceled_at),
          paymentMethod: card
            ? { brand: String(card.brand ?? "card"), last4: String(card.last4 ?? ""), expMonth: Number(card.exp_month ?? 0), expYear: Number(card.exp_year ?? 0) }
            : null,
          openInvoiceUrl: latest && latest.status === "open" ? latest.hosted_invoice_url ?? null : null,
          taxed: subscriptionLlevaIva(sub),
        };
      } catch (err: any) {
        const code = err?.code ?? err?.raw?.code;
        if (code !== "resource_missing") throw err;
        subscription = null; // borrada en Stripe: se muestra como sin suscripción
      }
    }

    // Facturas de la barbería (últimas 12). El expand del payment_intent trae
    // el motivo del rechazo; si la versión de API no lo admite, se reintenta
    // sin él (la visibilidad del fallo se conserva vía attempt_count/status).
    let invoicesRaw: any[] = [];
    try {
      const res = await stripe.invoices.list({
        customer: shop.stripeCustomerId,
        limit: 12,
        expand: ["data.payment_intent"],
      } as any);
      invoicesRaw = res.data;
    } catch {
      const res = await stripe.invoices.list({ customer: shop.stripeCustomerId, limit: 12 });
      invoicesRaw = res.data;
    }
    const invoices = invoicesRaw.map(summarizeInvoice);
    return {
      configured: true,
      stripeError: null,
      subscription,
      invoices,
      failedAttempts: invoices.filter((i) => i.failed),
    };
  } catch (err: any) {
    console.error("[barber billing] resumen no disponible:", err?.message ?? err);
    return { ...empty, stripeError: err?.message ?? "Stripe no respondió." };
  }
}

/** Base pública para success/cancel/return URLs (mismo criterio que el dental). */
export function resolveBarberBaseUrl(requestUrl: string): string {
  return process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? new URL(requestUrl).origin;
}
