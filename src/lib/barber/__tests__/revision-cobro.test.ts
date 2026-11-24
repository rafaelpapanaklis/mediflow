/**
 * DaleControl BARBER — arreglos de la revisión independiente ws6-t3 sobre el cobro (23-nov-2026).
 *
 * Run: npx tsx --test src/lib/barber/__tests__/revision-cobro.test.ts
 *
 * Sin BD ni red: Stripe es el doble en memoria de _doble-stripe-cobro.ts (⛔ nada sale a Stripe) y la
 * pantalla se pinta con react-dom/server.
 *
 * Qué se fija (hallazgo → regla):
 *   · M2  cancelación programada → la simulación y el cambio (de plan o de ciclo) responden 409
 *         CANCEL_SCHEDULED sin tocar Stripe; la pantalla no ofrece el cambio y ofrece «Reanudar».
 *   · m3  solo `active` cambia: past_due/unpaid → 409 PAYMENT_PENDING con la liga de la factura abierta.
 *   · m2  doble cambio de ciclo: si justo antes del update la suscripción ya tiene el precio destino →
 *         SAME_PLAN sin segundo update; si cambió a otra cosa → SUBSCRIPTION_CHANGED.
 *   · m4  en un cambio de plan (mismo ciclo) la simulación fija `proration_date`, lo devuelve, y el cambio
 *         real prorratea con el mismo; una fecha vieja, del futuro o de otro periodo → 409 PREVIEW_EXPIRED.
 *         En el cambio de CICLO no va proration_date (ronda 2, idea 1: ancla «ahora»).
 *   · n1  falla de red/5xx al leer la tasa → 502 STRIPE_ERROR «intenta de nuevo» (no «tasa mal configurada»).
 *   · n2  «Reanudar» quita también un cancel_at suelto: la barbería no queda bloqueada sin salida.
 *   · r2 idea 2  la pantalla bloquea también trialing / otros no activos, como el servidor.
 *   · m1  «Tu plan» sin «+ IVA» si la suscripción no lleva tax_rates; con ellos sí.
 *   · idea 1  la tasa se revisa al cobrar (16 %, exclusiva, activa), cacheada: si no cuadra → 503 sin
 *         crear nada; una sola lectura de Stripe para varios cobros.
 *   · idea 4  «Pagar mi plan» al reactivar ofrece el ciclo que tenía (anual si pagaba anual).
 */
import "./_sin-server-only";
import "@/components/admin/portada/__tests__/_react-global";
import Module from "node:module";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  BarberBillingError,
  BARBER_PRORRATEO_VIGENCIA_S,
  barberIvaVerificada,
  changeBarberPlan,
  createBarberCheckoutSession,
  olvidarTasasIvaVerificadas,
  previewBarberPlanChange,
  setBarberSubscriptionCancel,
  subscriptionLlevaIva,
} from "@/lib/barber/billing";
import { barberCambioBloqueado, barberCicloParaReactivar } from "@/components/barber/billing/shared";
import type { BarberPlanId } from "@/lib/barber/plan-shared";
import { TASA, envIva, fakeDb, plan, sembrarPrecio, shop, stripeDoble, subVieja } from "./_doble-stripe-cobro";

// useRouter de Next sin app router montado (para pintar la pantalla).
const M = Module as unknown as { _load: (r: string, p: unknown, m: boolean) => unknown };
const original = M._load;
M._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === "next/navigation") return { useRouter: () => ({ replace() {}, refresh() {}, push() {} }) };
  return original.call(this, request, parent, isMain);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { BillingScreen } = require("@/components/barber/billing/billing-screen") as typeof import("@/components/barber/billing/billing-screen");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getBarberDict } = require("@/i18n/dictionaries/barber") as typeof import("@/i18n/dictionaries/barber");

const ANUAL: Record<BarberPlanId, number> = { BASICO: 1910.4, AVANZADO: 3158.4, PROFESIONAL: 7190.4 };
const planAnual = (id: BarberPlanId, over: Parameters<typeof plan>[1] = {}) => plan(id, { priceYearly: ANUAL[id], ...over });
const activa = (planId: string) => shop({ plan: planId, subscriptionStatus: "active", stripeSubscriptionId: "sub_vieja" });

beforeEach(() => {
  envIva({ STRIPE_IVA_TAX_RATE_ID: TASA });
  olvidarTasasIvaVerificadas();
});

async function rechazo(p: Promise<unknown>): Promise<BarberBillingError> {
  try {
    await p;
  } catch (err) {
    assert.ok(err instanceof BarberBillingError, `se esperaba BarberBillingError, llegó ${String(err)}`);
    return err;
  }
  assert.fail("se esperaba un rechazo");
}

/** Mensual de Avanzado, viva, con la tasa ya en el concepto, lista para pasar a anual. */
function escenarioCiclo() {
  const d = stripeDoble();
  sembrarPrecio(d.precios, "price_av_y", "AVANZADO", 315840, "year");
  const s = subVieja("AVANZADO", 32900);
  (s.items.data[0] as any).current_period_start = Math.floor(Date.now() / 1000) - 10 * 86400;
  d.subs.set("sub_vieja", s);
  return { ...d, sub: s, destino: planAnual("AVANZADO", { stripePriceIdYearly: "price_av_y" }) };
}

/* ═══════════════ M2 · cancelación programada ═══════════════ */

test("M2: con la cancelación programada, simular y cambiar (plan o ciclo) → 409 CANCEL_SCHEDULED, Stripe intacto", async () => {
  for (const [nombre, destino, intervalo] of [
    ["ciclo", "AVANZADO", "year"],
    ["plan", "PROFESIONAL", null],
    ["plan y ciclo", "BASICO", "year"],
  ] as const) {
    const { stripe, llamadas, precios, subs } = stripeDoble();
    sembrarPrecio(precios, "price_dest", destino, 1, intervalo ?? "month");
    subs.set("sub_vieja", { ...subVieja("AVANZADO", 32900), cancel_at_period_end: true, cancel_at: Math.floor(Date.now() / 1000) + 9 * 86400 });
    const target = planAnual(destino, intervalo === "year" ? { stripePriceIdYearly: "price_dest" } : { stripePriceIdMonthly: "price_dest" });
    const pv = await rechazo(
      previewBarberPlanChange({ stripe, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: target, targetInterval: intervalo }),
    );
    assert.deepEqual([pv.code, pv.status], ["CANCEL_SCHEDULED", 409], nombre);
    assert.match(pv.message, /Tienes la cancelación programada: reanuda tu plan antes de cambiarlo/);
    const { db, writes } = fakeDb();
    const ch = await rechazo(
      changeBarberPlan({ stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: target, plans: [], targetInterval: intervalo }),
    );
    assert.deepEqual([ch.code, ch.status], ["CANCEL_SCHEDULED", 409], nombre);
    assert.equal(llamadas.previews.length, 0, `${nombre}: no se simula`);
    assert.equal(llamadas.updates.length, 0, `${nombre}: no se cobra ni se cambia nada`);
    assert.equal(writes.length, 0, nombre);
  }
});

/* ═══════════════ m3 · solo con la suscripción al corriente ═══════════════ */

test("m3: past_due/unpaid → 409 PAYMENT_PENDING con la factura abierta; otro estado no activo → SUBSCRIPTION_NOT_ACTIVE", async () => {
  for (const status of ["past_due", "unpaid", "trialing"]) {
    const { stripe, llamadas, sub, destino } = escenarioCiclo();
    sub.status = status;
    (sub as any).latest_invoice = { status: "open", hosted_invoice_url: "https://invoice.stripe.test/in_1" };
    const { db } = fakeDb();
    const err = await rechazo(
      changeBarberPlan({ stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, plans: [], targetInterval: "year" }),
    );
    const pv = await rechazo(
      previewBarberPlanChange({ stripe, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, targetInterval: "year" }),
    );
    const esperado = status === "trialing" ? "SUBSCRIPTION_NOT_ACTIVE" : "PAYMENT_PENDING";
    assert.deepEqual([err.code, err.status, pv.code], [esperado, 409, esperado], status);
    assert.equal(err.extra.openInvoiceUrl, "https://invoice.stripe.test/in_1", status);
    if (status !== "trialing") assert.match(err.message, /paga la factura abierta/);
    assert.equal(llamadas.updates.length + llamadas.previews.length, 0, `${status}: Stripe intacto`);
  }
});

/* ═══════════════ m2 · doble cambio de ciclo ═══════════════ */

test("m2: si justo antes del update la suscripción ya es anual con el precio destino → SAME_PLAN, sin segundo update", async () => {
  const { stripe, llamadas, sub, destino } = escenarioCiclo();
  // 1.ª lectura: mensual (lo que vio este clic). 2.ª lectura (justo antes del update): el otro clic ya ganó.
  const yaAnual = { ...sub, items: { data: [{ ...sub.items.data[0], price: { id: "price_av_y", recurring: { interval: "year" } } }] } };
  let lecturas = 0;
  stripe.subscriptions.retrieve = async () => (++lecturas === 1 ? sub : yaAnual);
  const { db, writes } = fakeDb();
  const err = await rechazo(
    changeBarberPlan({ stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, plans: [], targetInterval: "year" }),
  );
  assert.deepEqual([err.code, err.status], ["SAME_PLAN", 400]);
  assert.equal(lecturas, 2, "se volvió a leer la suscripción justo antes del update");
  assert.equal(llamadas.updates.length, 0, "no hay un segundo reinicio del periodo");
  assert.equal(writes.length, 0);
});

test("m2: si entre la lectura y el update la suscripción cambió a OTRO precio → 409 SUBSCRIPTION_CHANGED", async () => {
  const { stripe, llamadas, sub, destino } = escenarioCiclo();
  const otra = { ...sub, items: { data: [{ ...sub.items.data[0], price: { id: "price_otro", recurring: { interval: "month" } } }] } };
  let lecturas = 0;
  stripe.subscriptions.retrieve = async () => (++lecturas === 1 ? sub : otra);
  const { db } = fakeDb();
  const err = await rechazo(
    changeBarberPlan({ stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, plans: [], targetInterval: "year" }),
  );
  assert.deepEqual([err.code, err.status], ["SUBSCRIPTION_CHANGED", 409]);
  assert.equal(llamadas.updates.length, 0);
});

test("m2: un clic normal sigue pasando (las dos lecturas coinciden) y hace UN update", async () => {
  const { stripe, llamadas, destino } = escenarioCiclo();
  const { db } = fakeDb();
  const r = await changeBarberPlan({ stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, plans: [], targetInterval: "year" });
  assert.deepEqual([r.interval, r.chargedNow], ["year", true]);
  assert.equal(llamadas.updates.length, 1);
  // Y el segundo clic, ya en secuencia, choca con SAME_PLAN (la suscripción del doble ya es anual).
  const err = await rechazo(
    changeBarberPlan({ stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, plans: [], targetInterval: "year" }),
  );
  assert.equal(err.code, "SAME_PLAN");
  assert.equal(llamadas.updates.length, 1);
});

/* ═══════════════ m4 · proration_date (solo en el MISMO ciclo, revisión r2 idea 1) ═══════════════ */

/** La misma mensual de Avanzado, que sube a Profesional mensual (cambio de plan SIN cambio de ciclo). */
function escenarioPlan() {
  const d = escenarioCiclo();
  sembrarPrecio(d.precios, "price_pro_m", "PROFESIONAL", 74900);
  return { ...d, destino: plan("PROFESIONAL", { stripePriceIdMonthly: "price_pro_m" }) };
}

test("m4: en un cambio de plan la simulación fija proration_date y lo devuelve; el cambio real prorratea con el MISMO instante", async () => {
  const { stripe, llamadas, destino } = escenarioPlan();
  const ahora = Date.now();
  const pv = await previewBarberPlanChange({
    stripe, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, now: ahora,
  });
  const esperado = Math.floor(ahora / 1000);
  assert.equal(pv.intervalChange, false);
  assert.equal(pv.prorationDate, esperado);
  assert.equal(llamadas.previews[0].subscription_details.proration_date, esperado);
  assert.equal("billing_cycle_anchor" in llamadas.previews[0].subscription_details, false);

  const { db } = fakeDb();
  // El modal estuvo abierto 5 minutos: el cobro se calcula con el instante de la simulación.
  await changeBarberPlan({
    stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, plans: [],
    prorationDate: pv.prorationDate, now: ahora + 5 * 60_000,
  });
  assert.equal(llamadas.updates[0].p.proration_date, esperado);
  assert.equal("billing_cycle_anchor" in llamadas.updates[0].p, false);
});

test("r2 idea 1: en el cambio de CICLO no va proration_date ni en la simulación ni en el update (ancla «ahora»), aunque el navegador mande uno viejo", async () => {
  const { stripe, llamadas, destino } = escenarioCiclo();
  const ahora = Date.now();
  const pv = await previewBarberPlanChange({
    stripe, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, targetInterval: "year", now: ahora,
  });
  assert.equal(pv.intervalChange, true);
  assert.equal(pv.prorationDate, null, "la pantalla no tiene instante que reenviar");
  const sd = llamadas.previews[0].subscription_details;
  assert.equal(sd.billing_cycle_anchor, "now");
  assert.equal("proration_date" in sd, false);

  const { db } = fakeDb();
  // Un instante viejo (de un cliente con la pantalla anterior) ni se valida ni se manda: no da PREVIEW_EXPIRED.
  await changeBarberPlan({
    stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, plans: [],
    targetInterval: "year", prorationDate: Math.floor(ahora / 1000) - 3600, now: ahora,
  });
  const p = llamadas.updates[0].p;
  assert.equal(p.billing_cycle_anchor, "now");
  assert.equal("proration_date" in p, false);
});

test("m4: el respaldo /v1/invoices/upcoming lleva el mismo instante en el cambio de plan, y ninguno en el de ciclo", async () => {
  for (const [nombre, esc, intervalo] of [
    ["plan", escenarioPlan(), null],
    ["ciclo", escenarioCiclo(), "year"],
  ] as const) {
    const { stripe, destino } = esc;
    stripe.invoices.createPreview = async () => {
      throw new Error("createPreview no existe en esta versión");
    };
    let pedido: any = null;
    stripe.rawRequest = async (_m: string, _u: string, p: any) => {
      pedido = p;
      return { currency: "mxn", amount_due: 100, tax: 14, lines: { data: [{ proration: true, amount: 86 }] } };
    };
    const pv = await previewBarberPlanChange({
      stripe, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, targetInterval: intervalo,
    });
    if (nombre === "plan") assert.equal(pedido.subscription_proration_date, pv.prorationDate);
    else {
      assert.equal("subscription_proration_date" in pedido, false);
      assert.equal(pedido.subscription_billing_cycle_anchor, "now");
    }
  }
});

test("m4: una fecha vieja (> 15 min), del futuro o anterior al periodo → 409 PREVIEW_EXPIRED sin update; sin fecha, como antes", async () => {
  const ahora = Date.now();
  const s = Math.floor(ahora / 1000);
  for (const [nombre, fecha] of [
    ["vieja", s - BARBER_PRORRATEO_VIGENCIA_S - 1],
    ["futura", s + 3600],
    ["no entera", s + 0.5],
    ["antes del periodo (acreditaría días ya usados)", s - 11 * 86400],
  ] as const) {
    const { stripe, llamadas, destino } = escenarioPlan();
    const { db } = fakeDb();
    const err = await rechazo(
      changeBarberPlan({
        stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, plans: [],
        prorationDate: fecha, now: ahora,
      }),
    );
    assert.deepEqual([err.code, err.status], ["PREVIEW_EXPIRED", 409], nombre);
    assert.equal(llamadas.updates.length, 0, nombre);
  }
  // Justo en el borde de la vigencia todavía vale.
  {
    const { stripe, llamadas, destino } = escenarioPlan();
    const { db } = fakeDb();
    await changeBarberPlan({
      stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, plans: [],
      prorationDate: s - BARBER_PRORRATEO_VIGENCIA_S, now: ahora,
    });
    assert.equal(llamadas.updates[0].p.proration_date, s - BARBER_PRORRATEO_VIGENCIA_S);
  }
  // Sin fecha (cliente viejo): Stripe prorratea con «ahora», sin el campo.
  {
    const { stripe, llamadas, destino } = escenarioPlan();
    const { db } = fakeDb();
    await changeBarberPlan({ stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, plans: [] });
    assert.equal("proration_date" in llamadas.updates[0].p, false);
  }
});

/* ═══════════════ Ronda 2 · n1 y n2 ═══════════════ */

test("n1: falla de red o 5xx al leer la tasa → 502 STRIPE_ERROR «intenta de nuevo», sin cobrar; no es «tasa mal configurada»", async () => {
  for (const [nombre, error] of [
    ["sin conexión", Object.assign(new Error("An error occurred with our connection to Stripe."), { type: "StripeConnectionError" })],
    ["5xx", Object.assign(new Error("Internal error"), { type: "StripeAPIError", statusCode: 500 })],
  ] as const) {
    olvidarTasasIvaVerificadas();
    const { stripe, llamadas, precios } = stripeDoble();
    sembrarPrecio(precios, "price_av", "AVANZADO", 32900);
    stripe.taxRates.retrieve = async () => {
      throw error;
    };
    const err = await rechazo(
      createBarberCheckoutSession({ stripe, shop: shop(), plan: plan("AVANZADO", { stripePriceIdMonthly: "price_av" }), interval: "month", baseUrl: "https://x.test" }),
    );
    assert.deepEqual([err.code, err.status], ["STRIPE_ERROR", 502], nombre);
    assert.match(err.message, /Intenta de nuevo/);
    assert.doesNotMatch(err.message, /tasa de IVA/);
    assert.equal(llamadas.sessions.length + llamadas.customersCreate.length, 0, nombre);
  }
  // La tasa que no existe sigue siendo configuración: 503 IVA_TASA_INVALIDA (por code o por 404).
  for (const error of [
    Object.assign(new Error("No such tax_rate"), { code: "resource_missing" }),
    Object.assign(new Error("No such tax_rate"), { statusCode: 404 }),
  ]) {
    olvidarTasasIvaVerificadas();
    const { stripe } = stripeDoble();
    stripe.taxRates.retrieve = async () => {
      throw error;
    };
    const err = await rechazo(barberIvaVerificada(stripe));
    assert.deepEqual([err.code, err.status], ["IVA_TASA_INVALIDA", 503]);
  }
});

test("n2: «Reanudar» quita también un cancel_at suelto (puesto desde Stripe) y después ya se puede cambiar de plan", async () => {
  const { stripe, llamadas, sub, destino } = escenarioPlan();
  sub.cancel_at_period_end = false;
  (sub as any).cancel_at = Math.floor(Date.now() / 1000) + 5 * 86400;
  const { db } = fakeDb();
  const bloqueado = await rechazo(
    changeBarberPlan({ stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, plans: [] }),
  );
  assert.equal(bloqueado.code, "CANCEL_SCHEDULED");

  await setBarberSubscriptionCancel(stripe, db, activa("AVANZADO"), false, []);
  assert.deepEqual(llamadas.updates[0].p, { cancel_at: "", expand: ["items.data.price"] }, "solo cancel_at vacío, sin cancel_at_period_end junto");
  await changeBarberPlan({ stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: destino, plans: [] });
  assert.equal(llamadas.updates.length, 2, "ya no queda bloqueada sin salida");

  // La cancelación de barber (al fin del periodo) se reanuda como siempre: solo cancel_at_period_end=false.
  const otro = escenarioPlan();
  otro.sub.cancel_at_period_end = true;
  (otro.sub as any).cancel_at = Math.floor(Date.now() / 1000) + 20 * 86400;
  await setBarberSubscriptionCancel(otro.stripe, fakeDb().db, activa("AVANZADO"), false, []);
  assert.deepEqual(otro.llamadas.updates[0].p, { cancel_at_period_end: false, expand: ["items.data.price"] });
});

/* ═══════════════ Idea 1 · la tasa se revisa al cobrar ═══════════════ */

test("idea 1: tasa inclusiva, de otro % o archivada → 503 IVA_TASA_INVALIDA antes de crear nada (contratar y cambiar)", async () => {
  for (const [nombre, tasa] of [
    ["inclusiva", { percentage: 16, inclusive: true, active: true }],
    ["8 %", { percentage: 8, inclusive: false, active: true }],
    ["archivada", { percentage: 16, inclusive: false, active: false }],
  ] as const) {
    olvidarTasasIvaVerificadas();
    const { stripe, llamadas, precios } = stripeDoble();
    sembrarPrecio(precios, "price_av", "AVANZADO", 32900);
    stripe.taxRates.retrieve = async () => tasa;
    const err = await rechazo(
      createBarberCheckoutSession({ stripe, shop: shop(), plan: plan("AVANZADO", { stripePriceIdMonthly: "price_av" }), interval: "month", baseUrl: "https://x.test" }),
    );
    assert.deepEqual([err.code, err.status], ["IVA_TASA_INVALIDA", 503], nombre);
    assert.equal(llamadas.sessions.length + llamadas.customersCreate.length + llamadas.pricesCreate.length, 0, nombre);

    const c = escenarioCiclo();
    c.stripe.taxRates.retrieve = async () => tasa;
    const { db } = fakeDb();
    const ch = await rechazo(
      changeBarberPlan({ stripe: c.stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: c.destino, plans: [], targetInterval: "year" }),
    );
    assert.equal(ch.code, "IVA_TASA_INVALIDA", nombre);
    assert.equal(c.llamadas.updates.length, 0, nombre);
  }
});

test("idea 1: Stripe no encuentra la tasa → 503 (no se cobra); el fallo no se cachea: al arreglarla, cobra", async () => {
  const { stripe, llamadas, precios } = stripeDoble();
  sembrarPrecio(precios, "price_av", "AVANZADO", 32900);
  const p = plan("AVANZADO", { stripePriceIdMonthly: "price_av" });
  stripe.taxRates.retrieve = async () => {
    throw Object.assign(new Error("No such tax_rate"), { code: "resource_missing" });
  };
  const err = await rechazo(createBarberCheckoutSession({ stripe, shop: shop(), plan: p, interval: "month", baseUrl: "https://x.test" }));
  assert.equal(err.code, "IVA_TASA_INVALIDA");
  assert.equal(llamadas.sessions.length, 0);
  stripe.taxRates.retrieve = async (id: string) => ({ id, percentage: 16, inclusive: false, active: true });
  await createBarberCheckoutSession({ stripe, shop: shop(), plan: p, interval: "month", baseUrl: "https://x.test" });
  assert.equal(llamadas.sessions.length, 1);
});

test("idea 1: cacheada — varios cobros = una sola lectura de la tasa; pasada una hora se vuelve a revisar", async () => {
  const { stripe } = stripeDoble();
  let lecturas = 0;
  stripe.taxRates.retrieve = async (id: string) => {
    lecturas++;
    return { id, percentage: 16, inclusive: false, active: true };
  };
  const t0 = 1_800_000_000_000;
  for (let i = 0; i < 5; i++) await barberIvaVerificada(stripe, process.env, t0 + i * 60_000);
  assert.equal(lecturas, 1, "sin una llamada extra a Stripe por cobro");
  await barberIvaVerificada(stripe, process.env, t0 + 61 * 60_000);
  assert.equal(lecturas, 2, "pasada la hora (por si la archivan) se revisa otra vez");
  // Otra tasa (otro id en el env) se revisa aparte.
  await barberIvaVerificada(stripe, { STRIPE_IVA_TAX_RATE_ID: "txr_1OtraTasaPrueba16" }, t0 + 62 * 60_000);
  assert.equal(lecturas, 3);
  // Stripe Tax no tiene tasa que revisar.
  await barberIvaVerificada(stripe, { STRIPE_AUTOMATIC_TAX: "true" }, t0);
  assert.equal(lecturas, 3);
});

/* ═══════════════ Pantalla: M2, m3, m1 e idea 4 ═══════════════ */

const tarjeta = (id: BarberPlanId, name: string, cents: number, yearly: number | null = null) => ({
  id, name, priceMonthlyCents: cents, priceYearlyCents: yearly, firstMonthCents: null,
  maxBarbers: 5, maxBranches: 1, messageQuota: 100, features: [], isActive: true,
});
const PLANES = [tarjeta("BASICO", "Básico", 19900, 191040), tarjeta("AVANZADO", "Avanzado", 32900, 315840), tarjeta("PROFESIONAL", "Profesional", 74900, 719040)];

function resumenSub(over: Record<string, unknown> = {}) {
  return {
    id: "sub_1", status: "active", live: true, interval: "month", planId: "AVANZADO",
    currentPeriodEndAt: "2026-12-14T12:00:00.000Z", cancelAtPeriodEnd: false, cancelAt: null, canceledAt: null,
    paymentMethod: null, openInvoiceUrl: null, taxed: true, ...over,
  };
}

function pinta(opts: { sub: Record<string, unknown> | null; status?: string; reactivacion?: unknown; locale?: "es" | "en" }) {
  const locale = opts.locale ?? "es";
  return renderToStaticMarkup(
    createElement(BillingScreen, {
      locale,
      dict: getBarberDict(locale),
      canManage: true,
      plans: PLANES,
      gate: {
        planId: "AVANZADO", planName: "Avanzado", subscriptionStatus: opts.status ?? "active", subscriptionActive: true,
        limits: { barbers: { max: 5, used: 1, overLimit: false }, branches: { max: 1, used: 1, overLimit: false } },
      },
      summary: { configured: true, stripeError: null, subscription: opts.sub, invoices: [], failedAttempts: [] },
      checkout: { result: null, sessionId: null },
      support: { path: "/barber/soporte", whatsappUrl: "https://wa.me/0", whatsappNumber: "+52 000" },
      reactivacion: opts.reactivacion ?? null,
      firstContract: false,
    } as any),
  );
}

/** [nombre del plan, ¿botón deshabilitado?, texto del botón] en el orden de las tarjetas. */
function tarjetas(html: string): Array<[string, boolean, string]> {
  return [...html.matchAll(/dcbb-plan__name">([^<]+)<[\s\S]*?<button([^>]*)>([\s\S]*?)<\/button>/g)].map((m) => [
    m[1],
    /disabled/.test(m[2]),
    m[3].replace(/<[^>]+>/g, ""),
  ]);
}

/** El precio que pinta cada tarjeta, p. ej. «$329/ mes + IVA». */
function precios(html: string): string[] {
  return [...html.matchAll(/dcbb-plan__amount">([^<]+)<\/span><span class="dcbb-plan__per">([^<]+)</g)].map((m) => `${m[1]}${m[2]}`);
}

test("M2 en pantalla: con la cancelación programada ninguna tarjeta ofrece el cambio y sale «Reanudar mi plan»", () => {
  const html = pinta({ sub: resumenSub({ cancelAtPeriodEnd: true, cancelAt: "2026-12-14T12:00:00.000Z" }) });
  assert.ok(tarjetas(html).every(([, off]) => off), JSON.stringify(tarjetas(html)));
  assert.match(html, /Tienes la cancelación programada: reanuda tu plan para poder cambiar de plan o de ciclo\./);
  assert.match(html, /Reanudar mi plan/);
  // Sin cancelación: las otras tarjetas sí ofrecen el cambio.
  const normal = tarjetas(pinta({ sub: resumenSub() }));
  assert.deepEqual(normal.map(([n, off]) => [n, off]), [["Básico", false], ["Avanzado", true], ["Profesional", false]]);
  assert.doesNotMatch(pinta({ sub: resumenSub() }), /Reanudar mi plan/);
  // En inglés también.
  assert.match(pinta({ sub: resumenSub({ cancelAtPeriodEnd: true }), locale: "en" }), /Resume my plan/);
});

test("m3 en pantalla: con pago pendiente ninguna tarjeta ofrece el cambio y se manda a pagar la factura", () => {
  const html = pinta({ sub: resumenSub({ status: "past_due", openInvoiceUrl: "https://invoice.stripe.test/in_1" }), status: "past_due" });
  assert.ok(tarjetas(html).every(([, off]) => off));
  assert.match(html, /Tienes un pago pendiente: paga la factura abierta y después podrás cambiar de plan o de ciclo\./);
  assert.deepEqual(
    [barberCambioBloqueado(resumenSub({ status: "unpaid" }) as any), barberCambioBloqueado(resumenSub() as any), barberCambioBloqueado(null)],
    ["payment", null, null],
  );
});

test("m1: «Tu plan» sin «+ IVA» si la suscripción no lleva tax_rates; con ellos, sí; las demás siempre + IVA", () => {
  const sinIva = precios(pinta({ sub: resumenSub({ taxed: false }) }));
  assert.equal(sinIva[1], "$329/ mes", "la suscripción vieja (Barba Negra) no paga IVA");
  assert.match(sinIva[0], /\+ IVA$/);
  assert.match(sinIva[2], /\+ IVA$/);
  assert.doesNotMatch(pinta({ sub: resumenSub({ taxed: false }) }), /Total con IVA: \$381\.64/);
  const conIva = precios(pinta({ sub: resumenSub({ taxed: true }) }));
  assert.equal(conIva[1], "$329/ mes + IVA");
  assert.match(pinta({ sub: resumenSub({ taxed: true }) }), /Total con IVA: \$381\.64/);
  // Y la regla del servidor: por lo que de verdad lleva la suscripción en Stripe.
  const vieja = subVieja("AVANZADO", 32900);
  assert.equal(subscriptionLlevaIva(vieja as any), false);
  (vieja.items.data[0] as any).tax_rates = [{ id: TASA }];
  assert.equal(subscriptionLlevaIva(vieja as any), true);
  assert.equal(subscriptionLlevaIva({ ...subVieja("AVANZADO", 32900), default_tax_rates: [{ id: TASA }] } as any), true);
  assert.equal(subscriptionLlevaIva({ ...subVieja("AVANZADO", 32900), automatic_tax: { enabled: true } } as any), true);
});

test("idea 4: reactivar ofrece el ciclo que tenía — anual si pagaba anual (y el plan lo tiene), si no mensual", () => {
  const SUSPENDIDA = { planId: "AVANZADO", planName: "Avanzado", paidThroughDay: "2026-12-14" };
  const anual = pinta({ sub: resumenSub({ status: "canceled", live: false, interval: "year" }), status: "canceled", reactivacion: SUSPENDIDA });
  assert.match(anual, /Pagar mi plan Avanzado anual/);
  const mensual = pinta({ sub: resumenSub({ status: "canceled", live: false, interval: "month" }), status: "canceled", reactivacion: SUSPENDIDA });
  assert.match(mensual, /Pagar mi plan Avanzado</);
  assert.doesNotMatch(mensual, /Pagar mi plan Avanzado anual/);
  assert.equal(barberCicloParaReactivar({ interval: "year" }, { priceYearlyCents: 315840 }), "year");
  assert.equal(barberCicloParaReactivar({ interval: "year" }, { priceYearlyCents: null }), "month", "sin anual en la tabla, mensual");
  assert.equal(barberCicloParaReactivar(null, { priceYearlyCents: 315840 }), "month");
});

test("r2 idea 2: trialing (u otro no activo) también se bloquea en pantalla, como el servidor (SUBSCRIPTION_NOT_ACTIVE)", () => {
  assert.equal(barberCambioBloqueado(resumenSub({ status: "trialing" }) as any), "inactive");
  const html = pinta({ sub: resumenSub({ status: "trialing" }), status: "trialing" });
  assert.ok(tarjetas(html).every(([, off]) => off), JSON.stringify(tarjetas(html)));
  assert.match(html, /Tu suscripción no está al corriente: por ahora no se puede cambiar de plan ni de ciclo/);
  assert.match(pinta({ sub: resumenSub({ status: "trialing" }), status: "trialing", locale: "en" }), /Your subscription is not active/);
});

test("n2 en pantalla: con un cancel_at suelto el panel ofrece «Reanudar suscripción» (no «Cancelar») y dice la fecha de corte", () => {
  const html = pinta({ sub: resumenSub({ cancelAtPeriodEnd: false, cancelAt: "2026-12-05T12:00:00.000Z" }) });
  assert.match(html, /Reanudar suscripción/);
  assert.doesNotMatch(html, /Cancelar suscripción/);
  assert.match(html, /el plan sigue activo hasta el 5 de diciembre de 2026/);
  assert.equal(barberCambioBloqueado(resumenSub({ cancelAt: "2026-12-05T12:00:00.000Z" }) as any), "cancel");
});
