import { NextResponse, type NextRequest } from "next/server";
import type Stripe from "stripe";
import { getBarberPlans } from "@/lib/barber/plans";
import {
  getBarberStripe,
  handleBarberStripeEvent,
  isBarberWebhookEventType,
  prismaBillingDb,
} from "@/lib/barber/billing";
import { revalidarWebPublicaBarber } from "@/lib/barber/cobros";
import { esSesionDeSaldoIa, procesarSesionSaldoIa } from "@/lib/barber/saldo-ia-recarga";
import { medirPrimerPagoBarber } from "@/lib/barber/medicion-servidor";

// Raw body para verificar la firma: sin body-parsing automático.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/barber/stripe/webhook — webhook de la SUSCRIPCIÓN de la barbería.
 *
 * Endpoint y secreto PROPIOS (BARBER_STRIPE_WEBHOOK_SECRET), distintos del
 * dental (/api/webhooks/stripe) y del de T4 (membresías/anticipos del
 * cliente final). La LLAVE del cliente sí cae a STRIPE_SECRET_KEY (ver
 * billing.ts: misma cuenta), pero este secreto NO tiene fallback a
 * propósito: Stripe firma cada endpoint con su propio whsec_, y el del
 * dental nunca validaría una firma dirigida a esta URL. Sin la variable el
 * endpoint responde 503 y Stripe reintenta.
 * Tipos de evento que se suscriben en Stripe para ESTE
 * endpoint — y solo estos:
 *   checkout.session.completed · checkout.session.async_payment_succeeded ·
 *   checkout.session.async_payment_failed · checkout.session.expired ·
 *   customer.subscription.created · customer.subscription.updated ·
 *   customer.subscription.deleted · customer.subscription.paused ·
 *   customer.subscription.resumed ·
 *   invoice.paid · invoice.payment_failed            ← NUEVOS (15-nov-2026)
 * Los dos de factura registran cada COBRO en barber_subscription_payments
 * (sql/barber_cobros.sql). invoice.payment_succeeded también se acepta (es
 * el mismo cobro, idempotente) pero no hace falta marcarlo.
 * T4 escucha payment_intent.* (y los de sus membresías): sin solape.
 *
 * VERSIÓN DE API DEL ENDPOINT: cualquiera (2025-02-24.acacia, 2026-05-27.
 * dahlia…). Del evento solo se usa el tipo, su id y el id del objeto; el
 * objeto se RELEE con el cliente de barber (versión fijada) antes de decidir.
 * Lo que no lleva la marca de barber (el DENTAL vive en la misma cuenta) se
 * ignora con 200 y sin escribir nada. Ver handleBarberStripeEvent.
 *
 * Idempotente por construcción: no cobra; relee la suscripción (o la
 * factura) viva y escribe su estado absoluto; un cobro se guarda una sola vez
 * por id de factura (ver handleBarberStripeEvent). Un evento
 * ajeno (dental, T4, otro kind) responde 200 sin tocar nada; un fallo
 * transitorio responde 500 para que Stripe reintente.
 */
export async function POST(req: NextRequest) {
  const stripe = getBarberStripe();
  const secret = process.env.BARBER_STRIPE_WEBHOOK_SECRET;
  if (!stripe || !secret) {
    return NextResponse.json(
      { error: "Webhook de DaleControl Barber sin configurar", code: "STRIPE_NOT_CONFIGURED" },
      { status: 503 },
    );
  }

  const sig = req.headers.get("stripe-signature");
  if (!sig) return NextResponse.json({ error: "Falta stripe-signature" }, { status: 400 });

  const rawBody = await req.text();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, sig, secret);
  } catch (err: any) {
    return NextResponse.json({ error: `Firma inválida: ${err?.message ?? ""}` }, { status: 400 });
  }

  if (!isBarberWebhookEventType(event.type)) {
    return NextResponse.json({ received: true, handled: false, action: "ignored-type" });
  }

  // Saldo IA (ws6-t8): las recargas y la tarjeta del monedero llegan como
  // checkout.session.* con metadata.dc_kind barber-ia-topup / barber-ia-setup.
  // Del payload solo se mira esa marca para desviarlas; la sesión se RELEE con
  // el cliente de barber y se abona idempotente por payment_intent.
  if (esSesionDeSaldoIa(event)) {
    try {
      const r = await procesarSesionSaldoIa(String((event.data.object as { id?: unknown }).id ?? ""), { stripe });
      console.log("[barber webhook]", JSON.stringify({ id: event.id, type: event.type, saldoIa: r }));
      return NextResponse.json({ received: true, handled: r.tipo !== "ajena", action: `saldo-ia:${r.tipo}` });
    } catch (err: any) {
      console.error("[barber webhook] saldo IA: error procesando", event.id, event.type, err?.message ?? err);
      return NextResponse.json({ error: err?.message ?? "Error procesando el evento" }, { status: 500 });
    }
  }

  try {
    const plans = await getBarberPlans();
    // medirPrimerPago (ws6-t2): Purchase de Meta del PRIMER pago, una vez por
    // barbería (barber_medicion_eventos). Solo espera el reclamo de la marca: el
    // envío a Meta sigue en segundo plano (waitUntil) y no retrasa el 200 (m1).
    const outcome = await handleBarberStripeEvent(stripe, prismaBillingDb(), event, {
      plans,
      medirPrimerPago: medirPrimerPagoBarber,
    });
    // Pagó (o dejó de pagar): su web /b/<slug> se oculta o vuelve AL MOMENTO
    // y no hasta que caduque el ISR de 5 min. Nunca lanza.
    if (outcome.handled && outcome.shopId) await revalidarWebPublicaBarber([outcome.shopId]);
    console.log(
      "[barber webhook]",
      JSON.stringify({ id: event.id, type: event.type, ...outcome }),
    );
    return NextResponse.json({ received: true, ...outcome });
  } catch (err: any) {
    console.error("[barber webhook] error procesando", event.id, event.type, err?.message ?? err);
    return NextResponse.json({ error: err?.message ?? "Error procesando el evento" }, { status: 500 });
  }
}
