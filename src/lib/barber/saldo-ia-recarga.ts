import "server-only";
// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — SALDO IA: recargas (ws6-t8, 17-nov-2026).
//
// Tres vías, como el dental (src/lib/ai-billing/recharge.ts,
// src/lib/ai-wallet/mercadopago.ts, /api/ai-wallet/spei/*), en archivos y
// tablas de barber:
//
//   · TARJETA — Stripe DE BARBER (getBarberStripe: llave propia o la
//     compartida, customer de la matriz). Checkout `mode: payment` con
//     metadata.dc_kind = "barber-ia-topup" y la tarjeta guardada para la
//     auto-recarga. Se ABONA en el webhook de barber
//     (/api/barber/stripe/webhook, checkout.session.completed) releyendo la
//     sesión, y también al volver a la pantalla (/confirmar): las dos entregas
//     van a abonarSaldoIa, idempotente por payment_intent.
//   · AUTO-RECARGA — PaymentIntent off-session con la tarjeta guardada,
//     reservado bajo el candado del monedero (una a la vez, espera entre
//     intentos, 3 fallos seguidos = se detiene), llave de idempotencia por
//     reserva. Si Stripe no contestó, el cron lo relee con la MISMA llave.
//   · MERCADO PAGO — token de PLATAFORMA (MERCADOPAGO_ACCESS_TOKEN, el mismo
//     que usa el dental; sin él la opción no se ofrece). Webhook propio
//     /api/barber/saldo-ia/mercadopago/webhook; se verifica el pago contra MP
//     (referencia, estado, monto y moneda) y se abona una vez por pago.
//   · SPEI — la barbería avisa que transfirió (monto + clave de rastreo);
//     DaleControl lo confirma en /admin/barberias y entonces se abona.
//
// Ninguna función de aquí acepta el barbershopId del navegador: las rutas
// pasan la RAÍZ resuelta desde la sesión.
// ═══════════════════════════════════════════════════════════════════════
import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import {
  BARBER_BILLING_SHOP_SELECT,
  BARBER_STRIPE_VERTICAL,
  BarberBillingError,
  barberIvaAutomatico,
  barberIvaLinea,
  barberIvaParaCobro,
  barberIvaVerificada,
  ensureBarberStripeCustomer,
  getBarberStripe,
  type BarberIva,
} from "@/lib/barber/billing";
import {
  desgloseRecargaSaldoIa,
  metadataIvaRecarga,
  saldoDeSesionPagada,
  totalACobrarDeRecarga,
} from "@/lib/barber/saldo-ia-iva-core";
import { depsReales as mpReal, urlBaseApp } from "@/lib/barber/mercadopago";
import {
  abonarSaldoIa,
  baseSaldoIa,
  leerMonederoIa,
  saldoIaListo,
  sondearSaldoIa,
  type SaldoSql,
} from "@/lib/barber/saldo-ia";
import { getBarberPlan } from "@/lib/barber/plans";
import { avisarFalloCron, avisoDeAutoRecargaSinIva } from "@/lib/barber/cron-avisos";
import { BARBER_ACTIVE_SUBSCRIPTION_STATUSES, barberPlanHasFeature } from "@/lib/barber/plan-shared";
import {
  RECARGA_MAX_CENTS,
  RECARGA_MIN_CENTS,
  tocaAutoRecarga,
} from "@/lib/barber/saldo-ia-core";

/** metadata.dc_kind de lo que es del Saldo IA de barber en Stripe. */
export const SALDO_IA_TOPUP_KIND = "barber-ia-topup";
export const SALDO_IA_SETUP_KIND = "barber-ia-setup";
/** external_reference de Mercado Pago: «barberia-ia:<topupId>». */
export const SALDO_IA_MP_PREFIX = "barberia-ia";
export const SALDO_IA_MP_WEBHOOK_PATH = "/api/barber/saldo-ia/mercadopago/webhook";
/** Avisos SPEI pendientes por barbería (anti-spam). */
export const SPEI_PENDIENTES_MAX = 5;

export class SaldoIaError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "SaldoIaError";
    this.status = status;
    this.code = code;
  }
}

async function exigirSql(): Promise<void> {
  if (!(await saldoIaListo())) {
    throw new SaldoIaError(503, "SIN_SQL", "El Saldo IA todavía no está activado. Escríbenos a soporte.");
  }
}

function exigirMonto(cents: unknown): number {
  const n = typeof cents === "string" ? Number(cents) : cents;
  if (typeof n !== "number" || !Number.isInteger(n) || n < RECARGA_MIN_CENTS || n > RECARGA_MAX_CENTS) {
    throw new SaldoIaError(
      400,
      "MONTO_INVALIDO",
      `El monto debe estar entre $${RECARGA_MIN_CENTS / 100} y $${(RECARGA_MAX_CENTS / 100).toLocaleString("es-MX")} MXN.`,
    );
  }
  return n;
}

function stripeOError(): Stripe {
  const s = getBarberStripe();
  if (!s) throw new SaldoIaError(503, "STRIPE_NOT_CONFIGURED", "El pago con tarjeta todavía no está disponible.");
  return s;
}

/**
 * IVA de un cobro con tarjeta (ws6-t5 · D2): la MISMA tasa y la misma regla
 * que el plan (barberIvaVerificada: tasa 16 % exclusiva y activa, o Stripe
 * Tax). Sin IVA configurado → 503 y no se crea nada: nunca se cobra sin IVA.
 */
export async function ivaDeTarjeta(stripe: Pick<Stripe, "taxRates">): Promise<BarberIva> {
  try {
    return await barberIvaVerificada(stripe);
  } catch (e) {
    if (e instanceof BarberBillingError) throw new SaldoIaError(e.status, e.code, e.message);
    throw e;
  }
}

async function customerDeLaRaiz(stripe: Stripe, rootId: string): Promise<string> {
  const shop = await prisma.barbershop.findUnique({ where: { id: rootId }, select: BARBER_BILLING_SHOP_SELECT });
  if (!shop) throw new SaldoIaError(404, "SHOP_NOT_FOUND", "Barbería no encontrada.");
  return ensureBarberStripeCustomer(stripe, shop);
}

async function nuevaRecarga(
  db: SaldoSql,
  r: { rootId: string; provider: "STRIPE" | "STRIPE_AUTO" | "MERCADOPAGO" | "SPEI"; cents: number; userId?: string | null; speiReference?: string | null; metadata?: Record<string, unknown> },
): Promise<string> {
  const id = randomUUID();
  await db.$executeRaw`
    INSERT INTO "barber_ia_topups" ("id", "barbershopId", "provider", "amountCents", "status", "createdByUserId", "speiReference", "metadata")
    VALUES (${id}, ${r.rootId}, ${r.provider}, ${r.cents}, 'PENDING', ${r.userId ?? null}, ${r.speiReference ?? null},
            ${JSON.stringify(r.metadata ?? {})}::jsonb)`;
  return id;
}

/* ═══════════════════════════════ TARJETA ═══════════════════════════════ */

/**
 * La sesión de Checkout de una recarga (puro, para la prueba): el monto es el
 * SALDO, sin IVA; el IVA 16 % va encima con la misma tasa del plan (o Stripe
 * Tax), así Stripe lo desglosa en el recibo (ws6-t5 · D2).
 */
export function paramsCheckoutRecarga(a: {
  customer: string;
  amount: number;
  iva: BarberIva;
  metadata: Record<string, string>;
  baseUrl: string;
}): Stripe.Checkout.SessionCreateParams {
  return {
    mode: "payment",
    customer: a.customer,
    payment_method_types: ["card"],
    line_items: [
      {
        price_data: {
          currency: "mxn",
          unit_amount: a.amount, // ya en centavos MXN (unidad mínima de Stripe), SIN IVA
          // r1 M1 (revisión ws6-t3): el monto es SIN IVA, siempre. Con Stripe
          // Tax (modo automático) un precio sin tax_behavior toma el de la
          // cuenta, que en MXN se infiere INCLUIDO: cobraría $200 con el IVA
          // dentro y se abonarían $172.41. Igual que el plan (billing.ts).
          tax_behavior: "exclusive",
          product_data: { name: "Recarga de Saldo IA — DaleControl Barber" },
        },
        quantity: 1,
        ...barberIvaLinea(a.iva),
      },
    ],
    ...barberIvaAutomatico(a.iva),
    // Stripe Tax necesita la dirección del cliente para calcular el impuesto.
    ...(a.iva.modo === "automatico" ? { customer_update: { address: "auto" as const } } : {}),
    // Guarda la tarjeta para la auto-recarga (no cambia la de la suscripción).
    payment_intent_data: { setup_future_usage: "off_session", metadata: a.metadata },
    metadata: a.metadata,
    success_url: `${a.baseUrl}/barber/saldo-ia?recarga=ok&sesion={CHECKOUT_SESSION_ID}`,
    cancel_url: `${a.baseUrl}/barber/saldo-ia?recarga=cancelada`,
  };
}

/** Checkout de Stripe (hosted, MXN) para recargar. Devuelve la URL a la que ir. */
export async function crearCheckoutRecarga(args: {
  rootId: string;
  amountCents: unknown;
  userId: string | null;
  baseUrl: string;
}): Promise<{ url: string }> {
  await exigirSql();
  const amount = exigirMonto(args.amountCents);
  const stripe = stripeOError();
  // ANTES de crear nada: sin IVA configurado no hay cobro (ws6-t5 · D2).
  const iva = await ivaDeTarjeta(stripe);
  const customer = await customerDeLaRaiz(stripe, args.rootId);
  const db = baseSaldoIa();
  const desglose = desgloseRecargaSaldoIa(amount);
  const topupId = await nuevaRecarga(db, {
    rootId: args.rootId,
    provider: "STRIPE",
    cents: amount,
    userId: args.userId,
    metadata: { ...metadataIvaRecarga(desglose), ivaModo: iva.modo },
  });
  const metadata = {
    dc_vertical: BARBER_STRIPE_VERTICAL,
    dc_kind: SALDO_IA_TOPUP_KIND,
    barbershopId: args.rootId,
    topupId,
    // El SALDO que se abona; Stripe suma el IVA encima (tasa exclusiva).
    amountCents: String(amount),
    dc_iva: iva.modo,
  };
  try {
    const session = await stripe.checkout.sessions.create(
      paramsCheckoutRecarga({ customer, amount, iva, metadata, baseUrl: args.baseUrl }),
      { idempotencyKey: `barber-ia-topup:${topupId}` },
    );
    await db.$executeRaw`
      UPDATE "barber_ia_topups" SET "externalId" = ${session.id}, "updatedAt" = now() WHERE "id" = ${topupId}`;
    if (!session.url) throw new Error("Stripe no devolvió la URL del pago");
    return { url: session.url };
  } catch (e) {
    await db.$executeRaw`
      UPDATE "barber_ia_topups" SET "status" = 'FAILED', "failureReason" = ${String((e as Error)?.message ?? e).slice(0, 300)},
             "updatedAt" = now()
       WHERE "id" = ${topupId} AND "status" = 'PENDING'`;
    throw e;
  }
}

/** Checkout `mode: setup`: guardar (o cambiar) la tarjeta sin cobrar. */
export async function crearCheckoutTarjeta(args: { rootId: string; baseUrl: string }): Promise<{ url: string }> {
  await exigirSql();
  const stripe = stripeOError();
  const customer = await customerDeLaRaiz(stripe, args.rootId);
  const metadata = { dc_vertical: BARBER_STRIPE_VERTICAL, dc_kind: SALDO_IA_SETUP_KIND, barbershopId: args.rootId };
  const session = await stripe.checkout.sessions.create({
    mode: "setup",
    customer,
    currency: "mxn",
    payment_method_types: ["card"],
    setup_intent_data: { metadata },
    metadata,
    success_url: `${args.baseUrl}/barber/saldo-ia?tarjeta=ok&sesion={CHECKOUT_SESSION_ID}`,
    cancel_url: `${args.baseUrl}/barber/saldo-ia?tarjeta=cancelada`,
  });
  if (!session.url) throw new Error("Stripe no devolvió la URL");
  return { url: session.url };
}

/**
 * ¿Este evento del webhook de barber es una sesión de Checkout del Saldo IA?
 * Solo mira el tipo y la marca del payload (firmado por Stripe) para
 * DESVIARLO; quien lo procesa relee la sesión. Puro.
 */
export function esSesionDeSaldoIa(event: { type: string; data?: { object?: unknown } | null }): boolean {
  if (
    event.type !== "checkout.session.completed" &&
    event.type !== "checkout.session.async_payment_succeeded" &&
    event.type !== "checkout.session.expired"
  ) {
    return false;
  }
  const obj = event.data?.object as { id?: unknown; metadata?: Record<string, string> | null } | undefined;
  if (!obj || typeof obj.id !== "string" || !obj.id) return false;
  const kind = obj.metadata?.dc_kind;
  return obj.metadata?.dc_vertical === BARBER_STRIPE_VERTICAL && (kind === SALDO_IA_TOPUP_KIND || kind === SALDO_IA_SETUP_KIND);
}

type SesionLeida = Pick<Stripe.Checkout.Session, "id" | "mode" | "status" | "metadata" | "payment_status" | "payment_intent" | "amount_total" | "currency" | "setup_intent" | "customer"> & {
  total_details?: { amount_tax?: number | null } | null;
};

/**
 * Lo que una sesión de Checkout dice de una RECARGA, o null si no es una
 * recarga de Saldo IA de barber ya pagada. El candado del abono es el id del
 * PaymentIntent, NUNCA el de la sesión: el mismo pago llega por varios eventos.
 * Puro (sin red): lo prueban las pruebas.
 */
export function recargaDeSesion(s: SesionLeida): { rootId: string; cents: number; paymentIntentId: string; topupId: string | null } | null {
  if (s.metadata?.dc_kind !== SALDO_IA_TOPUP_KIND || s.metadata?.dc_vertical !== BARBER_STRIPE_VERTICAL) return null;
  const rootId = s.metadata?.barbershopId;
  if (!rootId) return null;
  if (s.mode !== "payment" || s.payment_status !== "paid") return null;
  if ((s.currency ?? "").toLowerCase() !== "mxn") return null;
  const pi = typeof s.payment_intent === "string" ? s.payment_intent : s.payment_intent?.id ?? null;
  if (!pi) return null;
  // Se abona lo cobrado SIN el IVA (ws6-t5 · D2): amount_total − amount_tax.
  // Una sesión de antes, sin impuesto, abona su total como siempre.
  const total = Number(s.amount_total);
  if (!Number.isInteger(total) || total <= 0) return null;
  const cents = saldoDeSesionPagada(total, s.total_details?.amount_tax);
  if (!Number.isInteger(cents) || cents <= 0) return null;
  return { rootId, cents, paymentIntentId: pi, topupId: s.metadata?.topupId || null };
}

export type ResultadoSesion =
  | { tipo: "recarga"; abonado: boolean; rootId: string }
  | { tipo: "tarjeta"; guardada: boolean; rootId: string }
  | { tipo: "ajena" }
  | { tipo: "pendiente"; rootId: string };

/**
 * Procesa una sesión de Checkout de Saldo IA (recarga o tarjeta), RELEÍDA de
 * Stripe con el cliente de barber. La llaman el webhook de barber y la vuelta
 * a la pantalla. `rootEsperado` (la vuelta) impide que una barbería confirme
 * la sesión de otra. Idempotente.
 */
export async function procesarSesionSaldoIa(
  sessionId: string,
  opts: { rootEsperado?: string; stripe?: Stripe } = {},
): Promise<ResultadoSesion> {
  const stripe = opts.stripe ?? stripeOError();
  const s = (await stripe.checkout.sessions.retrieve(sessionId)) as unknown as SesionLeida;
  const kind = s.metadata?.dc_kind;
  if (s.metadata?.dc_vertical !== BARBER_STRIPE_VERTICAL || (kind !== SALDO_IA_TOPUP_KIND && kind !== SALDO_IA_SETUP_KIND)) {
    return { tipo: "ajena" };
  }
  const rootId = s.metadata?.barbershopId ?? "";
  if (!rootId || (opts.rootEsperado && opts.rootEsperado !== rootId)) return { tipo: "ajena" };
  await exigirSql();

  if (kind === SALDO_IA_SETUP_KIND) {
    if (s.mode !== "setup" || !s.setup_intent) return { tipo: "pendiente", rootId };
    const siId = typeof s.setup_intent === "string" ? s.setup_intent : s.setup_intent.id;
    const si = await stripe.setupIntents.retrieve(siId, { expand: ["payment_method"] });
    if (si.status !== "succeeded") return { tipo: "pendiente", rootId };
    if (si.metadata?.barbershopId && si.metadata.barbershopId !== rootId) return { tipo: "ajena" };
    const pm = si.payment_method as Stripe.PaymentMethod | string | null;
    const customer = typeof s.customer === "string" ? s.customer : s.customer?.id ?? null;
    const guardada = await guardarTarjeta(rootId, pm, customer, { reemplazar: true });
    return { tipo: "tarjeta", guardada, rootId };
  }

  if (s.status === "expired") {
    // Checkout abandonado: la recarga en curso se cierra (no hubo cobro).
    await baseSaldoIa().$executeRaw`
      UPDATE "barber_ia_topups" SET "status" = 'CANCELED', "failureReason" = 'checkout_expirado', "updatedAt" = now()
       WHERE "externalId" = ${s.id} AND "barbershopId" = ${rootId} AND "status" = 'PENDING'`;
    return { tipo: "pendiente", rootId };
  }
  const r = recargaDeSesion(s);
  if (!r) return { tipo: "pendiente", rootId };
  const ab = await abonarSaldoIa({
    rootId: r.rootId,
    cents: r.cents,
    fuente: "STRIPE",
    referencia: r.paymentIntentId,
    topupId: r.topupId,
    metadata: { sessionId: s.id },
  });
  // La tarjeta usada queda para la auto-recarga, si aún no había una.
  try {
    const pi = await stripe.paymentIntents.retrieve(r.paymentIntentId, { expand: ["payment_method"] });
    if (pi.setup_future_usage && (!pi.metadata?.barbershopId || pi.metadata.barbershopId === r.rootId)) {
      const customer = typeof pi.customer === "string" ? pi.customer : pi.customer?.id ?? null;
      await guardarTarjeta(r.rootId, pi.payment_method as Stripe.PaymentMethod | string | null, customer, { reemplazar: false });
    }
  } catch (e) {
    console.error("[barber/saldo-ia] no se pudo leer la tarjeta de la recarga:", (e as Error)?.message);
  }
  return { tipo: "recarga", abonado: ab.abonado, rootId: r.rootId };
}

async function guardarTarjeta(
  rootId: string,
  pm: Stripe.PaymentMethod | string | null,
  customer: string | null,
  opts: { reemplazar: boolean },
): Promise<boolean> {
  const pmId = typeof pm === "string" ? pm : pm?.id ?? null;
  if (!pmId) return false;
  const card = pm && typeof pm === "object" ? pm.card : null;
  const db = baseSaldoIa();
  await db.$executeRaw`
    INSERT INTO "barber_ia_wallets" ("barbershopId") VALUES (${rootId}) ON CONFLICT ("barbershopId") DO NOTHING`;
  const n = opts.reemplazar
    ? await db.$executeRaw`
        UPDATE "barber_ia_wallets"
           SET "stripePaymentMethodId" = ${pmId}, "stripeCustomerId" = COALESCE(${customer}, "stripeCustomerId"),
               "cardBrand" = ${card?.brand ?? null}, "cardLast4" = ${card?.last4 ?? null},
               "autoRechargeFailures" = 0, "autoRechargeLastError" = NULL, "updatedAt" = now()
         WHERE "barbershopId" = ${rootId}`
    : await db.$executeRaw`
        UPDATE "barber_ia_wallets"
           SET "stripePaymentMethodId" = ${pmId}, "stripeCustomerId" = COALESCE(${customer}, "stripeCustomerId"),
               "cardBrand" = ${card?.brand ?? null}, "cardLast4" = ${card?.last4 ?? null}, "updatedAt" = now()
         WHERE "barbershopId" = ${rootId} AND "stripePaymentMethodId" IS NULL`;
  return Number(n) > 0;
}

/** Quita la tarjeta guardada (y con ella la auto-recarga). No toca Stripe. */
export async function quitarTarjeta(rootId: string): Promise<void> {
  await exigirSql();
  await baseSaldoIa().$executeRaw`
    UPDATE "barber_ia_wallets"
       SET "stripePaymentMethodId" = NULL, "cardBrand" = NULL, "cardLast4" = NULL, "autoRecharge" = false, "updatedAt" = now()
     WHERE "barbershopId" = ${rootId}`;
}

/* ════════════════════════════ AUTO-RECARGA ════════════════════════════ */

/** Solo pruebas: el Stripe con el que cobra la auto-recarga. */
let stripeDePrueba: Stripe | null = null;
export function __stripeSaldoIa(s: Stripe | null): void {
  stripeDePrueba = s;
}
const stripeAuto = (): Stripe | null => stripeDePrueba ?? getBarberStripe();

/**
 * RESERVA la auto-recarga bajo el candado del monedero: comprueba que toque
 * (activada, tarjeta, bajo el umbral, sin 3 fallos, fuera de la espera) y
 * que no haya otra en curso, marca el intento y deja la recarga PENDING.
 * Dos disparos a la vez (dos mensajes del bot, o el bot y el cron) pasan aquí
 * de uno en uno: el segundo ve el intento del primero y no cobra.
 */
async function reservarAutoRecarga(rootId: string): Promise<null | { topupId: string; cents: number; pm: string; customer: string | null }> {
  return baseSaldoIa().$transaction(async (tx) => {
    const w = await leerMonederoIa(rootId, tx, true);
    if (!w || !tocaAutoRecarga(w)) return null;
    // Una auto-recarga PENDING (sin saber aún si Stripe cobró) bloquea la
    // siguiente SIN límite de tiempo: hasta que la conciliación la resuelva
    // (abonada o fallida) no se vuelve a tocar la tarjeta. Así una respuesta
    // perdida de Stripe nunca se convierte en dos cobros.
    const enCurso = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "barber_ia_topups"
       WHERE "barbershopId" = ${rootId} AND "provider" = 'STRIPE_AUTO' AND "status" = 'PENDING'
       LIMIT 1`;
    if (enCurso.length > 0) return null;
    const cents = w.autoRechargeAmountCents;
    if (!(cents >= RECARGA_MIN_CENTS && cents <= RECARGA_MAX_CENTS) || !w.stripePaymentMethodId) return null;
    await tx.$executeRaw`
      UPDATE "barber_ia_wallets" SET "autoRechargeLastAttemptAt" = now(), "updatedAt" = now() WHERE "barbershopId" = ${rootId}`;
    const topupId = await nuevaRecarga(tx, {
      rootId,
      provider: "STRIPE_AUTO",
      cents,
      metadata: { pm: w.stripePaymentMethodId, customer: w.stripeCustomerId, ...metadataIvaRecarga(desgloseRecargaSaldoIa(cents)) },
    });
    return { topupId, cents, pm: w.stripePaymentMethodId, customer: w.stripeCustomerId };
  });
}

/**
 * El cobro de la auto-recarga (ws6-t5 · D2): saldo + IVA 16 %. Un
 * PaymentIntent no acepta tasas de Stripe: el total sale de la misma cuenta
 * que hace Stripe con la tasa exclusiva del plan (desgloseRecargaSaldoIa), y
 * solo se llega aquí con esa tasa configurada y revisada.
 */
export function paramsAuto(rootId: string, r: { topupId: string; cents: number; pm: string; customer: string }): Stripe.PaymentIntentCreateParams {
  const d = desgloseRecargaSaldoIa(r.cents);
  return {
    amount: d.totalCents,
    currency: "mxn",
    customer: r.customer,
    payment_method: r.pm,
    off_session: true,
    confirm: true,
    description: `Auto-recarga de Saldo IA — DaleControl Barber (saldo ${(d.saldoCents / 100).toFixed(2)} + IVA ${(d.ivaCents / 100).toFixed(2)} MXN)`,
    metadata: {
      dc_vertical: BARBER_STRIPE_VERTICAL,
      dc_kind: SALDO_IA_TOPUP_KIND,
      barbershopId: rootId,
      topupId: r.topupId,
      // El SALDO que se abona; el PaymentIntent cobra amountCents + ivaCents.
      amountCents: String(r.cents),
      ivaCents: String(d.ivaCents),
      totalCents: String(d.totalCents),
      trigger: "auto",
    },
  };
}

async function marcarFallo(rootId: string, topupId: string, motivo: string, piId: string | null): Promise<void> {
  const db = baseSaldoIa();
  await db.$transaction(async (tx) => {
    const n = await tx.$executeRaw`
      UPDATE "barber_ia_topups"
         SET "status" = 'FAILED', "failureReason" = ${motivo.slice(0, 300)}, "externalId" = COALESCE(${piId}, "externalId"),
             "updatedAt" = now()
       WHERE "id" = ${topupId} AND "barbershopId" = ${rootId} AND "status" = 'PENDING'`;
    if (Number(n) === 0) return;
    await tx.$executeRaw`
      UPDATE "barber_ia_wallets"
         SET "autoRechargeFailures" = "autoRechargeFailures" + 1, "autoRechargeLastError" = ${motivo.slice(0, 300)},
             "updatedAt" = now()
       WHERE "barbershopId" = ${rootId}`;
  });
}

/** Lo que ve el Dueño en «Último intento» cuando la auto-recarga no cobra por el IVA (r1 m4). */
export const AUTO_RECARGA_SIN_IVA_ERROR = "No pudimos cobrar: falta configurar el IVA. Ya avisamos a soporte.";

/** IVA_NO_CONFIGURADO / IVA_TASA_INVALIDA = configuración; STRIPE_ERROR = parpadeo. */
export function esIvaDeConfiguracion(code: string | null): boolean {
  return code === "IVA_NO_CONFIGURADO" || code === "IVA_TASA_INVALIDA";
}

/**
 * ¿Hay configuración de IVA para cobrar con tarjeta? (solo variables, sin ir a
 * Stripe). La pantalla esconde la tarjeta sin ella, en vez de enseñarla y dar
 * 503 al pulsar (r1 m4).
 */
export function ivaParaTarjetaConfigurado(env: Record<string, string | undefined> = process.env): boolean {
  try {
    barberIvaParaCobro(env);
    return true;
  } catch {
    return false;
  }
}

async function avisarAutoRecargaSinIva(rootId: string, code: string | null): Promise<void> {
  try {
    // Sin escribir si ya lo dice (el bot la llama en cada cobro con saldo bajo).
    await baseSaldoIa().$executeRaw`
      UPDATE "barber_ia_wallets" SET "autoRechargeLastError" = ${AUTO_RECARGA_SIN_IVA_ERROR}, "updatedAt" = now()
       WHERE "barbershopId" = ${rootId} AND "autoRechargeLastError" IS DISTINCT FROM ${AUTO_RECARGA_SIN_IVA_ERROR}`;
  } catch (e) {
    console.error("[barber/saldo-ia] no se pudo guardar el aviso de IVA de la auto-recarga", { rootId, error: (e as Error)?.message ?? e });
  }
  await avisarFalloCron(avisoDeAutoRecargaSinIva(code));
}

/** Resuelve un PaymentIntent de auto-recarga: abona si se cobró, marca fallo si no. */
async function resolverPiAuto(rootId: string, topupId: string, cents: number, pi: Stripe.PaymentIntent): Promise<"abonada" | "fallida" | "pendiente"> {
  if (pi.status === "succeeded") {
    // Se abona el SALDO de la recarga, no lo cobrado (que trae el IVA encima).
    await abonarSaldoIa({
      rootId,
      cents,
      fuente: "STRIPE",
      referencia: pi.id,
      topupId,
      metadata: { trigger: "auto" },
    });
    return "abonada";
  }
  if (pi.status === "processing") return "pendiente";
  await marcarFallo(rootId, topupId, `requires_action:${pi.status}`, pi.id);
  return "fallida";
}

/**
 * Cobra la auto-recarga si toca. Nunca lanza (la llama el cobro del bot y el
 * cron). Un rechazo de la tarjeta suma un fallo; tras 3 seguidos se detiene
 * hasta que entre una recarga o se cambie la tarjeta. Un error de red deja la
 * recarga PENDING: el cron la relee con la misma llave de idempotencia.
 */
export async function dispararAutoRecargaSiToca(rootId: string): Promise<"abonada" | "fallida" | "pendiente" | "no_toca"> {
  try {
    if (!rootId || !(await saldoIaListo())) return "no_toca";
    const stripe = stripeAuto();
    if (!stripe) return "no_toca";
    // Primero se resuelve lo que haya quedado a medias de esta barbería.
    await reconciliarAutoRecargas(rootId);
    const w = await leerMonederoIa(rootId);
    if (!w || !tocaAutoRecarga(w)) return "no_toca";
    // Solo a quien sigue pagando y tiene el bot: una barbería impaga o que bajó
    // de plan no puede ni abrir la pantalla para apagarla.
    if (!(await barberiaPuedeAutoRecargar(rootId))) return "no_toca";
    // Sin IVA configurado (o con la tasa mal) NO se toca la tarjeta: nunca se
    // cobra sin IVA (ws6-t5 · D2). No cuenta como fallo de la tarjeta.
    try {
      await barberIvaVerificada(stripe);
    } catch (e) {
      const code = (e as { code?: string })?.code ?? null;
      console.error("[barber/saldo-ia] AUTORECARGA_SIN_IVA: no se cobra la auto-recarga sin IVA configurado", { rootId, code });
      // r1 m4: ya no en silencio. Si es CONFIGURACIÓN (no un parpadeo de
      // Stripe, que se reintenta solo), el Dueño lo ve en su pantalla y
      // DaleControl recibe el aviso de crons.
      if (esIvaDeConfiguracion(code)) await avisarAutoRecargaSinIva(rootId, code);
      return "no_toca";
    }
    const r = await reservarAutoRecarga(rootId);
    if (!r) return "no_toca";
    let customer = r.customer;
    if (!customer) {
      try {
        customer = await customerDeLaRaiz(stripe, rootId);
      } catch (e) {
        await marcarFallo(rootId, r.topupId, `sin_customer:${(e as Error)?.message ?? ""}`, null);
        return "fallida";
      }
      await baseSaldoIa().$executeRaw`
        UPDATE "barber_ia_topups" SET "metadata" = jsonb_set(COALESCE("metadata", '{}'::jsonb), '{customer}', to_jsonb(${customer}::text))
         WHERE "id" = ${r.topupId}`;
    }
    let pi: Stripe.PaymentIntent;
    try {
      pi = await stripe.paymentIntents.create(paramsAuto(rootId, { ...r, customer }), {
        idempotencyKey: `barber-ia-auto:${r.topupId}`,
      });
    } catch (err) {
      const e = err as { code?: string; type?: string; message?: string; raw?: { code?: string; payment_intent?: { id?: string } }; payment_intent?: { id?: string } };
      const code = e?.code ?? e?.raw?.code;
      if (code === "idempotency_key_in_use") return "pendiente";
      // Sin código de Stripe = red / timeout: no sabemos si cobró. Se queda PENDING.
      if (!code && e?.type !== "StripeCardError") return "pendiente";
      await marcarFallo(rootId, r.topupId, code ?? e?.message ?? "cobro rechazado", e?.raw?.payment_intent?.id ?? e?.payment_intent?.id ?? null);
      return "fallida";
    }
    await baseSaldoIa().$executeRaw`
      UPDATE "barber_ia_topups" SET "externalId" = ${pi.id}, "updatedAt" = now() WHERE "id" = ${r.topupId}`;
    return await resolverPiAuto(rootId, r.topupId, r.cents, pi);
  } catch (e) {
    console.error("[barber/saldo-ia] auto-recarga falló:", (e as Error)?.message ?? e, { rootId });
    return "pendiente";
  }
}

/**
 * Una barbería puede auto-recargar si la raíz está activa, con la suscripción
 * al corriente y con un plan que trae el bot. Si no, no se toca su tarjeta.
 */
export async function barberiaPuedeAutoRecargar(rootId: string): Promise<boolean> {
  const filas = await baseSaldoIa().$queryRaw<Array<{ isActive: boolean | null; subscriptionStatus: string | null; plan: string | null }>>`
    SELECT "isActive", "subscriptionStatus", "plan"::text AS "plan" FROM "barber_shops" WHERE "id" = ${rootId}`;
  const f = filas[0];
  if (!f || f.isActive === false || !BARBER_ACTIVE_SUBSCRIPTION_STATUSES.has(String(f.subscriptionStatus))) return false;
  try {
    return await planTraeBot(String(f.plan ?? ""));
  } catch {
    return false;
  }
}

/** Solo pruebas: cómo se decide si el plan trae el bot (sin leer plan_configs). */
let planDePrueba: ((plan: string) => Promise<boolean>) | null = null;
export function __planSaldoIa(fn: ((plan: string) => Promise<boolean>) | null): void {
  planDePrueba = fn;
}
async function planTraeBot(plan: string): Promise<boolean> {
  if (planDePrueba) return planDePrueba(plan);
  return barberPlanHasFeature(await getBarberPlan(plan as never), "whatsappBot");
}

/**
 * Pasado esto sin rastro en Stripe, la auto-recarga nunca llegó: se cierra
 * sin cobrar. Holgado a propósito (la búsqueda de Stripe tarda ~1 min en ver
 * un PaymentIntent nuevo, pero en un incidente puede tardar más): mientras
 * siga PENDING solo se retrasa la siguiente auto-recarga, nunca se cobra dos veces.
 */
const SIN_RASTRO_MS = 6 * 60 * 60 * 1000;
/** Una PENDING que Stripe no deja resolver (PI de otra llave, borrado…) sale a las 24 h con alerta. */
const ATASCADA_MS = 24 * 60 * 60 * 1000;

type FilaPendiente = { id: string; barbershopId: string; amountCents: number; externalId: string | null; createdAt: Date };

/**
 * Auto-recargas que se quedaron PENDING (Stripe no contestó, el proceso se
 * congeló, o `processing`). NUNCA crea un cobro: con el PaymentIntent
 * conocido lo relee; sin él lo BUSCA en Stripe por metadata.topupId. Si lo
 * encuentra, abona o marca fallo según su estado; si tras 30 min no hay
 * rastro, la petición nunca llegó a Stripe y se cierra sin cobrar. Si Stripe
 * no contesta, se deja PENDING (y sigue bloqueando la siguiente).
 * Con `rootId`, solo las de esa barbería.
 */
export async function reconciliarAutoRecargas(rootId?: string): Promise<{ revisadas: number; abonadas: number; fallidas: number }> {
  const out = { revisadas: 0, abonadas: 0, fallidas: 0 };
  if (!(await saldoIaListo())) return out;
  const stripe = stripeAuto();
  if (!stripe) return out;
  const db = baseSaldoIa();
  const filas = rootId
    ? await db.$queryRaw<FilaPendiente[]>`
        SELECT "id", "barbershopId", "amountCents", "externalId", "createdAt" FROM "barber_ia_topups"
         WHERE "barbershopId" = ${rootId} AND "provider" = 'STRIPE_AUTO' AND "status" = 'PENDING'
           AND "createdAt" < now() - interval '2 minutes'
         ORDER BY "updatedAt" LIMIT 5`
    : await db.$queryRaw<FilaPendiente[]>`
        SELECT "id", "barbershopId", "amountCents", "externalId", "createdAt" FROM "barber_ia_topups"
         WHERE "provider" = 'STRIPE_AUTO' AND "status" = 'PENDING' AND "createdAt" < now() - interval '2 minutes'
         ORDER BY "updatedAt" LIMIT 50`;
  // Por "updatedAt": cada vuelta toca las que revisa, así 50 atascadas no
  // tapan a las demás para siempre.
  for (const f of filas) {
    out.revisadas++;
    try {
      let pi: Stripe.PaymentIntent | null = null;
      if (f.externalId?.startsWith("pi_")) {
        pi = await stripe.paymentIntents.retrieve(f.externalId);
      } else {
        const r = await stripe.paymentIntents.search({ query: `metadata['topupId']:'${f.id}'`, limit: 5 });
        pi =
          (r.data ?? []).find(
            (x) => x.metadata?.topupId === f.id && x.metadata?.barbershopId === f.barbershopId && x.metadata?.dc_kind === SALDO_IA_TOPUP_KIND,
          ) ?? null;
      }
      if (!pi) {
        if (Date.now() - new Date(f.createdAt).getTime() > SIN_RASTRO_MS) {
          await marcarFallo(f.barbershopId, f.id, "no_llego_a_stripe", null);
          out.fallidas++;
        }
        continue;
      }
      await db.$executeRaw`
        UPDATE "barber_ia_topups" SET "externalId" = ${pi.id}, "updatedAt" = now() WHERE "id" = ${f.id} AND "externalId" IS NULL`;
      const r = await resolverPiAuto(f.barbershopId, f.id, Number(f.amountCents), pi);
      if (r === "abonada") out.abonadas++;
      if (r === "fallida") out.fallidas++;
    } catch (e) {
      console.error("[barber/saldo-ia] reconciliar auto-recarga:", (e as Error)?.message, { topupId: f.id });
      try {
        if (Date.now() - new Date(f.createdAt).getTime() > ATASCADA_MS) {
          // No se pudo resolver en 24 h: se libera la auto-recarga y queda la
          // alerta para revisarla a mano en Stripe (la fila FAILED lo dice).
          console.error("[barber/saldo-ia] ALERTA_AUTORECARGA_SIN_RESOLVER: revisar en Stripe", {
            topupId: f.id,
            barbershopId: f.barbershopId,
            externalId: f.externalId,
          });
          await marcarFallo(f.barbershopId, f.id, "sin_resolver_24h_revisar_en_stripe", null);
          out.fallidas++;
        } else {
          await db.$executeRaw`UPDATE "barber_ia_topups" SET "updatedAt" = now() WHERE "id" = ${f.id}`;
        }
      } catch {
        // la siguiente vuelta lo intenta otra vez
      }
    }
  }
  return out;
}

/* ════════════════════════════ MERCADO PAGO ════════════════════════════ */

/** ¿Se puede ofrecer Mercado Pago? Mismo criterio que el dental: hay token de plataforma. */
export function mercadoPagoSaldoDisponible(): boolean {
  return Boolean(process.env.MERCADOPAGO_ACCESS_TOKEN?.trim()) && Boolean(urlBaseApp());
}

export const refMpRecarga = (topupId: string) => `${SALDO_IA_MP_PREFIX}:${topupId}`;

/** Solo pruebas: red de Mercado Pago. */
let mpDePrueba: Partial<typeof mpReal> | null = null;
export function __mpSaldoIa(d: Partial<typeof mpReal> | null): void {
  mpDePrueba = d;
}
const mp = () => ({ ...mpReal, ...(mpDePrueba ?? {}) });

export async function crearPreferenciaRecarga(args: { rootId: string; amountCents: unknown; userId: string | null }): Promise<{ initPoint: string }> {
  await exigirSql();
  const amount = exigirMonto(args.amountCents);
  const token = process.env.MERCADOPAGO_ACCESS_TOKEN?.trim();
  const base = urlBaseApp();
  if (!token || !base) throw new SaldoIaError(503, "MP_NO_DISPONIBLE", "Mercado Pago no está disponible por ahora.");
  const db = baseSaldoIa();
  // Saldo + IVA 16 % (ws6-t5 · D2): MP cobra el total; se abona el saldo.
  const desglose = desgloseRecargaSaldoIa(amount);
  const topupId = await nuevaRecarga(db, {
    rootId: args.rootId,
    provider: "MERCADOPAGO",
    cents: amount,
    userId: args.userId,
    metadata: metadataIvaRecarga(desglose),
  });
  const ref = refMpRecarga(topupId);
  try {
    const pref = await mp().crearPreferencia(token, {
      items: [{ title: "Recarga de Saldo IA — DaleControl Barber (incluye IVA 16 %)", quantity: 1, unit_price: desglose.totalCents / 100 }],
      externalReference: ref,
      notificationUrl: `${base}${SALDO_IA_MP_WEBHOOK_PATH}?recarga=${encodeURIComponent(topupId)}`,
      backUrls: {
        success: `${base}/barber/saldo-ia?recarga=ok`,
        failure: `${base}/barber/saldo-ia?recarga=error`,
        pending: `${base}/barber/saldo-ia?recarga=pendiente`,
      },
      binaryMode: true,
    });
    await db.$executeRaw`UPDATE "barber_ia_topups" SET "externalId" = ${pref.id}, "updatedAt" = now() WHERE "id" = ${topupId}`;
    return { initPoint: pref.initPoint };
  } catch (e) {
    await db.$executeRaw`
      UPDATE "barber_ia_topups" SET "status" = 'FAILED', "failureReason" = 'preferencia', "updatedAt" = now()
       WHERE "id" = ${topupId} AND "status" = 'PENDING'`;
    console.error("[barber/saldo-ia] preferencia de MP falló:", (e as Error)?.message);
    throw new SaldoIaError(502, "MP_ERROR", "No se pudo iniciar el pago con Mercado Pago.");
  }
}

/**
 * Aviso de Mercado Pago de una recarga. Verifica el pago contra la cuenta de
 * plataforma: referencia EXACTA a este topup (anti-suplantación), aprobado,
 * en MXN y por al menos el monto de la recarga. Se abona el monto de la
 * RECARGA (no el float de MP), una vez por pago. Lanza si MP no contesta
 * (el webhook responde 500 y MP reintenta); lo determinista devuelve sin abonar.
 */
export async function aplicarPagoMpRecarga(topupId: string, paymentId: string): Promise<{ abonado: boolean; motivo?: string }> {
  if (!topupId || !paymentId) return { abonado: false, motivo: "sin_ids" };
  // Un parpadeo de la base NO puede contestar 200 a MP (dejaría de reintentar
  // y el pago aprobado se perdería): se lanza → 500 → MP reintenta.
  const sondeo = await sondearSaldoIa();
  if (sondeo === "error") throw new Error("La base no contestó al sondear el Saldo IA");
  if (sondeo === "no") return { abonado: false, motivo: "sin_sql" };
  const token = process.env.MERCADOPAGO_ACCESS_TOKEN?.trim();
  if (!token) throw new Error("MERCADOPAGO_ACCESS_TOKEN no configurado");
  const filas = await baseSaldoIa().$queryRaw<Array<{ barbershopId: string; amountCents: number; provider: string; metadata: unknown }>>`
    SELECT "barbershopId", "amountCents", "provider", "metadata" FROM "barber_ia_topups" WHERE "id" = ${topupId}`;
  const t = filas[0];
  if (!t || t.provider !== "MERCADOPAGO") return { abonado: false, motivo: "no_es_recarga" };
  const pago = await mp().consultarPago(token, paymentId);
  if (!pago || pago.externalReference !== refMpRecarga(topupId)) return { abonado: false, motivo: "referencia" };
  if (pago.status !== "approved") return { abonado: false, motivo: `estado:${pago.status}` };
  const pagado = pago.transactionAmount != null ? Math.round(pago.transactionAmount * 100) : null;
  // Lo pagado tiene que cubrir el TOTAL con IVA (las de antes: el monto pelado).
  if (pagado == null || pagado < totalACobrarDeRecarga(Number(t.amountCents), t.metadata) || pago.currencyId !== "MXN") {
    console.error("[barber/saldo-ia] pago de MP que no cubre la recarga; no se abona", { topupId, paymentId, pagado, moneda: pago.currencyId });
    return { abonado: false, motivo: "monto" };
  }
  const r = await abonarSaldoIa({
    rootId: t.barbershopId,
    cents: Number(t.amountCents),
    fuente: "MERCADOPAGO",
    referencia: String(pago.id ?? paymentId),
    // SIN exigirPendiente: cada pago APROBADO es dinero real y se abona una
    // vez por su id de pago, aunque la recarga ya esté PAID (alguien reabrió el
    // link y pagó otra vez: ese segundo pago también entró).
    topupId,
  });
  return { abonado: r.abonado };
}

/* ═══════════════════════════════ SPEI ═══════════════════════════════ */

/**
 * Datos de la cuenta para transferir: las MISMAS variables SPEI_* que usa el
 * dental (src/lib/spei/config.ts), leídas aquí sin importar ese archivo. Sin
 * CLABE no se ofrece SPEI (nunca se enseñan datos falsos).
 */
export function cuentaSpei(): { disponible: boolean; beneficiario: string; banco: string; clabe: string; referencia: string } {
  const clabe = (process.env.SPEI_CLABE ?? "").trim();
  return {
    disponible: /^\d{18}$/.test(clabe),
    beneficiario: process.env.SPEI_BENEFICIARY_NAME || "DaleControl",
    banco: process.env.SPEI_BANK || "",
    clabe,
    referencia: process.env.SPEI_REFERENCE || "",
  };
}

/** La barbería avisa que ya transfirió. Queda PENDING hasta que DaleControl lo confirma. */
export async function registrarAvisoSpei(args: {
  rootId: string;
  amountCents: unknown;
  referencia: unknown;
  userId: string | null;
}): Promise<{ id: string; totalCents: number }> {
  await exigirSql();
  const amount = exigirMonto(args.amountCents);
  const ref = typeof args.referencia === "string" ? args.referencia.trim().slice(0, 60) : "";
  if (ref.length < 4) throw new SaldoIaError(400, "REFERENCIA", "Escribe la clave de rastreo o la referencia de tu transferencia.");
  const db = baseSaldoIa();
  const pend = await db.$queryRaw<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS "n" FROM "barber_ia_topups"
     WHERE "barbershopId" = ${args.rootId} AND "provider" = 'SPEI' AND "status" = 'PENDING'`;
  if (Number(pend[0]?.n) >= SPEI_PENDIENTES_MAX) {
    throw new SaldoIaError(429, "MUCHOS_PENDIENTES", "Ya tienes avisos de transferencia en revisión. Espera a que los confirmemos.");
  }
  // La misma transferencia no se avisa dos veces (en revisión o ya abonada).
  const repetida = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "barber_ia_topups"
     WHERE "barbershopId" = ${args.rootId} AND "provider" = 'SPEI' AND "status" IN ('PENDING', 'PAID')
       AND lower(btrim("speiReference")) = lower(${ref})
     LIMIT 1`;
  if (repetida.length > 0) {
    throw new SaldoIaError(409, "SPEI_REPETIDO", "Ya nos avisaste de esa transferencia. Si es otra, revisa la clave de rastreo.");
  }
  // Se transfiere saldo + IVA 16 % (ws6-t5 · D2); se abona el saldo. El total
  // queda en la recarga para que DaleControl compare el depósito al confirmar.
  const desglose = desgloseRecargaSaldoIa(amount);
  const id = await nuevaRecarga(db, {
    rootId: args.rootId,
    provider: "SPEI",
    cents: amount,
    userId: args.userId,
    speiReference: ref,
    metadata: metadataIvaRecarga(desglose),
  });
  return { id, totalCents: desglose.totalCents };
}

/** DaleControl confirma un aviso SPEI: se abona UNA vez (referencia = el aviso). */
export async function confirmarSpei(args: { topupId: string; rootId: string; adminId: string }): Promise<{ abonado: boolean }> {
  await exigirSql();
  const db = baseSaldoIa();
  const filas = await db.$queryRaw<Array<{ amountCents: number; status: string }>>`
    SELECT "amountCents", "status" FROM "barber_ia_topups"
     WHERE "id" = ${args.topupId} AND "barbershopId" = ${args.rootId} AND "provider" = 'SPEI'`;
  const t = filas[0];
  if (!t) throw new SaldoIaError(404, "NO_EXISTE", "Aviso no encontrado.");
  if (t.status !== "PENDING") return { abonado: false };
  const r = await abonarSaldoIa({
    rootId: args.rootId,
    cents: Number(t.amountCents),
    fuente: "SPEI",
    referencia: `spei:${args.topupId}`,
    topupId: args.topupId,
    createdByUserId: args.adminId,
    exigirPendiente: true,
  });
  await db.$executeRaw`UPDATE "barber_ia_topups" SET "reviewedBy" = ${args.adminId} WHERE "id" = ${args.topupId}`;
  return { abonado: r.abonado };
}

export async function rechazarSpei(args: { topupId: string; rootId: string; adminId: string; motivo: string }): Promise<boolean> {
  await exigirSql();
  const n = await baseSaldoIa().$executeRaw`
    UPDATE "barber_ia_topups"
       SET "status" = 'CANCELED', "reviewedBy" = ${args.adminId}, "failureReason" = ${args.motivo.slice(0, 300) || "rechazado"},
           "updatedAt" = now()
     WHERE "id" = ${args.topupId} AND "barbershopId" = ${args.rootId} AND "provider" = 'SPEI' AND "status" = 'PENDING'`;
  return Number(n) > 0;
}
