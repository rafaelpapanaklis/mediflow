import getStripe from "./stripe";
import { getResolvedPlan } from "@/lib/plans";
import { applyClinicOverrides, type ClinicOverrideFields } from "@/lib/billing/plan-overrides";
import { ivaParaPagoDeClinica, type ClinicaParaIva } from "@/lib/billing/iva-cobro";
import { exencionIvaDeClinica } from "@/lib/billing/iva-clinica";
import { metadataMedicionEnlaceAdmin } from "@/lib/analytics/meta-capi.server";

export async function createCustomer(email: string, clinicName: string): Promise<string> {
  const stripe = getStripe();
  const customer = await stripe.customers.create({
    email,
    name: clinicName,
    metadata: { source: "mediflow" },
  });
  return customer.id;
}

export async function createCheckoutForSubscription(params: {
  customerId: string;
  plan: string;
  clinicId: string;
  successUrl: string;
  cancelUrl: string;
  /**
   * La clínica con sus campos de condiciones conservadas (CLINIC_OVERRIDE_SELECT).
   * Si contrata el mismo plan que tiene, el importe es el que conserva; si es
   * otro plan, el vigente de ese plan. Sin esto se cobraría el precio de lista.
   *
   * También lo que decide la exención de IVA (`createdAt`, `plan`, `stripeSubscriptionId`,
   * `subscriptionId`; ver iva-cobro.ts): la MISMA regla que el checkout de la clínica y el SPEI directo.
   * Sin `createdAt` la clínica cuenta como nueva (con IVA): nunca se regala el IVA por un dato ausente.
   */
  clinic?: ClinicOverrideFields & ClinicaParaIva & { id?: string | null; nextBillingDate?: Date | null };
}): Promise<string> {
  const stripe = getStripe();
  const amount = applyClinicOverrides(await getResolvedPlan(params.plan), params.clinic).priceMxn;
  // Suscripción NUEVA de tarjeta: lleva el IVA 16 % como el checkout de la clínica, con SU regla de exención
  // (clínica creada antes del 26-sep-2026 y este es su mismo plan → sin IVA, y sin exigir el env; si ya tuvo
  // tarjeta y la canceló, o es otro plan, con IVA). Sin IVA configurado, y cuando toca IVA, no se genera el
  // enlace (no se cobra sin IVA en silencio). No toca ninguna suscripción existente.
  const exencion = await exencionIvaDeClinica(params.clinic ? { ...params.clinic, id: params.clinic.id ?? params.clinicId } : null);
  const iva = ivaParaPagoDeClinica(process.env, { metodo: "card", plan: params.plan, exencion });
  if (iva.ok === false) throw new Error(iva.error);

  const session = await stripe.checkout.sessions.create({
    customer: params.customerId,
    mode: "subscription",
    ...iva.sesion,
    payment_method_types: ["card"],
    line_items: [{
      price_data: {
        currency: "mxn",
        unit_amount: amount * 100,
        recurring: { interval: "month" },
        product_data: { name: `DaleControl Plan ${params.plan}` },
      },
      quantity: 1,
      ...iva.linea,
    }],
    // MEDICIÓN, no cobro: kind + firstContract como el checkout propio, para que el webhook avise a Meta de la
    // primera contratación (metadataMedicionEnlaceAdmin; sin `nextBillingDate` en `clinic` no se afirma nada).
    metadata: { clinicId: params.clinicId, plan: params.plan, ...metadataMedicionEnlaceAdmin(params.clinic) },
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
  });

  return session.url!;
}

export async function cancelSubscription(subscriptionId: string): Promise<void> {
  const stripe = getStripe();
  await stripe.subscriptions.cancel(subscriptionId);
}

export async function getCustomerPortalUrl(customerId: string, returnUrl: string): Promise<string> {
  const stripe = getStripe();
  const session = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: returnUrl,
  });
  return session.url;
}

/** Pausa el cobro de la suscripción (no la cancela): Stripe deja de cobrar y
 *  anula las facturas generadas mientras esté pausada. */
export async function pauseSubscription(subscriptionId: string): Promise<void> {
  const stripe = getStripe();
  await stripe.subscriptions.update(subscriptionId, {
    pause_collection: { behavior: "void" },
  });
}

/** Reanuda el cobro de una suscripción previamente pausada (limpia pause_collection). */
export async function resumeSubscription(subscriptionId: string): Promise<void> {
  const stripe = getStripe();
  await stripe.subscriptions.update(subscriptionId, {
    pause_collection: null as any,
  });
}

/**
 * Reembolsa un cobro de Stripe a partir de una referencia (pi_… / ch_… / py_… / in_…).
 * `amountMxn` opcional para reembolso parcial; el motivo libre va a metadata
 * (Stripe.reason solo acepta un enum cerrado, no texto libre).
 */
export async function refundPayment(
  reference: string,
  amountMxn?: number,
  reason?: string,
): Promise<void> {
  const stripe = getStripe();
  const params: any = {
    reason: "requested_by_customer",
    metadata: { adminReason: (reason ?? "").slice(0, 200) },
  };
  if (amountMxn && amountMxn > 0) params.amount = Math.round(amountMxn * 100);

  if (reference.startsWith("pi_")) {
    params.payment_intent = reference;
  } else if (reference.startsWith("ch_") || reference.startsWith("py_")) {
    params.charge = reference;
  } else if (reference.startsWith("in_")) {
    const invoice = await stripe.invoices.retrieve(reference);
    const pi = (invoice as any).payment_intent;
    if (!pi) throw new Error("La factura de Stripe no tiene un pago asociado para reembolsar");
    params.payment_intent = typeof pi === "string" ? pi : pi.id;
  } else {
    throw new Error("Referencia de Stripe no reconocida para reembolso");
  }

  await stripe.refunds.create(params);
}
