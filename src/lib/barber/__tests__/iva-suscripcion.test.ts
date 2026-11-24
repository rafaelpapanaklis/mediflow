/**
 * DaleControl BARBER — IVA 16 % en la suscripción y «Preparar precios en Stripe» (ws6-t2, 23-nov-2026).
 *
 * Run: npx tsx --test src/lib/barber/__tests__/iva-suscripcion.test.ts
 *   (sin script de npm: package.json no es del vertical y el guardia barber no lo deja tocar)
 *
 * Sin BD ni red: Stripe es un DOBLE en memoria (⛔ nada sale a Stripe de verdad) y la base de la
 * barbería es el puerto `BarberBillingDb` falso. El `persist` de los precios se inyecta: ninguna prueba
 * escribe en barber_plan_configs.
 *
 * Qué se fija:
 *   · centavos exactos: 199 → 230.84, 329 → 381.64, 749 → 868.84 (mismo redondeo que Stripe);
 *   · sin tasa de IVA configurada → 503 IVA_NO_CONFIGURADO y CERO llamadas que crean algo en Stripe;
 *   · contratar, reactivar y primer mes con cupón: la tasa va en la LÍNEA (la hereda la suscripción y
 *     sus renovaciones); con Stripe Tax, automatic_tax y sin tasa (nunca las dos);
 *   · cambiar de plan: la tasa va en el concepto del update (prorrateo + renovaciones) y la vista previa
 *     simula con la MISMA tasa;
 *   · suscripción vieja intacta: cancelar/reanudar no lleva IVA ni toca precios;
 *   · «Preparar precios»: los 3 planes (mensual y anual si hay), idempotente (2 veces = 0 duplicados);
 *   · la ruta del admin exige sesión de admin.
 */
import "./_sin-server-only";
import Module from "node:module";
import path from "node:path";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  BarberBillingError,
  barberDesgloseIva,
  barberIvaParaCobro,
  buildBarberSubscriptionUpdateParams,
  changeBarberPlan,
  createBarberCheckoutSession,
  invoiceTaxCents,
  prepararPreciosBarberEnStripe,
  previewBarberPlanChange,
  revisarTasaIvaBarber,
  setBarberSubscriptionCancel,
  toCents,
  type BarberBillingDb,
  type BarberBillingShop,
} from "@/lib/barber/billing";
import { barberDesgloseConIva } from "@/components/barber/billing/shared";
import {
  FALLBACK_BARBER_PLAN_CONFIG,
  type BarberPlanId,
  type BarberResolvedPlan,
} from "@/lib/barber/plan-shared";

const TASA = "txr_1BarberIvaPrueba16";
const ENV_KEYS = [
  "STRIPE_IVA_TAX_RATE_ID",
  "STRIPE_AUTOMATIC_TAX",
  "BARBER_STRIPE_IVA_TAX_RATE_ID",
  "BARBER_STRIPE_AUTOMATIC_TAX",
] as const;

function envIva(vals: Partial<Record<(typeof ENV_KEYS)[number], string>>) {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, vals);
}

function plan(id: BarberPlanId, over: Partial<BarberResolvedPlan> = {}): BarberResolvedPlan {
  const fb = FALLBACK_BARBER_PLAN_CONFIG[id];
  return { id, ...fb, features: { ...fb.features }, ...over } as BarberResolvedPlan;
}

/* ═══════════════ Doble de Stripe ═══════════════ */

interface PrecioDoble {
  id: string;
  active: boolean;
  currency: string;
  unit_amount: number;
  recurring: { interval: string };
  lookup_key: string | null;
  metadata: Record<string, string>;
  product: string;
}

function stripeDoble() {
  const llamadas = {
    sessions: [] as any[],
    updates: [] as Array<{ id: string; p: any }>,
    previews: [] as any[],
    pricesCreate: [] as any[],
    productsCreate: [] as any[],
    customersCreate: [] as any[],
    couponsCreate: [] as any[],
  };
  const precios = new Map<string, PrecioDoble>();
  const idem = new Map<string, string>();
  const subs = new Map<string, any>();
  let n = 0;

  const stripe: any = {
    customers: {
      create: async (p: any) => {
        llamadas.customersCreate.push(p);
        return { id: "cus_nuevo" };
      },
    },
    products: {
      search: async () => ({ data: [] }),
      create: async (p: any, o: any) => {
        llamadas.productsCreate.push({ p, o });
        return { id: `prod_${p.metadata.dc_plan}` };
      },
    },
    prices: {
      retrieve: async (id: string) => {
        const pr = precios.get(id);
        if (!pr) throw Object.assign(new Error(`No such price: ${id}`), { code: "resource_missing", statusCode: 404 });
        return { ...pr, product: { id: pr.product, metadata: { dc_vertical: "barber" } } };
      },
      list: async (q: any) => ({
        data: [...precios.values()].filter((p) => p.active && q.lookup_keys.includes(p.lookup_key)),
      }),
      create: async (p: any, o: any) => {
        llamadas.pricesCreate.push({ p, o });
        const key = o?.idempotencyKey;
        if (key && idem.has(key)) return precios.get(idem.get(key)!)!;
        // transfer_lookup_key: el lookup_key se mueve al precio nuevo.
        for (const viejo of precios.values()) if (viejo.lookup_key === p.lookup_key) viejo.lookup_key = null;
        const pr: PrecioDoble = {
          id: `price_${++n}`,
          active: true,
          currency: p.currency,
          unit_amount: p.unit_amount,
          recurring: { interval: p.recurring.interval },
          lookup_key: p.lookup_key,
          metadata: p.metadata,
          product: p.product,
        };
        precios.set(pr.id, pr);
        if (key) idem.set(key, pr.id);
        return pr;
      },
    },
    coupons: {
      retrieve: async (id: string) => ({ id }),
      create: async (p: any) => {
        llamadas.couponsCreate.push(p);
        return p;
      },
    },
    checkout: {
      sessions: {
        create: async (p: any) => {
          llamadas.sessions.push(p);
          return { id: "cs_prueba", url: "https://checkout.stripe.test/cs_prueba" };
        },
      },
    },
    subscriptions: {
      retrieve: async (id: string) => {
        const s = subs.get(id);
        if (!s) throw Object.assign(new Error("No such subscription"), { code: "resource_missing" });
        return s;
      },
      update: async (id: string, p: any) => {
        llamadas.updates.push({ id, p });
        const s = subs.get(id);
        const priceId = p.items?.[0]?.price;
        const pr = priceId ? precios.get(priceId) : null;
        const nuevo = {
          ...s,
          ...(p.cancel_at_period_end !== undefined ? { cancel_at_period_end: p.cancel_at_period_end } : {}),
          metadata: p.metadata ?? s.metadata,
          items: pr ? { data: [{ ...s.items.data[0], price: pr, tax_rates: p.items[0].tax_rates ?? [] }] } : s.items,
        };
        subs.set(id, nuevo);
        return nuevo;
      },
    },
    invoices: {
      createPreview: async (p: any) => {
        llamadas.previews.push(p);
        // Prorrateo simulado: −100.00 de crédito (sin IVA, el concepto viejo no lo llevaba) y +300.00
        // del plan nuevo, con su IVA 16 % = 48.00.
        return {
          currency: "mxn",
          amount_due: 24800,
          tax: 4800,
          lines: { data: [{ proration: true, amount: -10000 }, { proration: true, amount: 30000 }] },
        };
      },
    },
    taxRates: {
      retrieve: async (id: string) => ({ id, percentage: 16, inclusive: false, active: true }),
    },
  };
  return { stripe, llamadas, precios, subs };
}

/** Siembra un precio barber «usable» (como si ya estuviera en Stripe y guardado en la tabla). */
function sembrarPrecio(precios: Map<string, PrecioDoble>, id: string, planId: string, cents: number, interval = "month") {
  precios.set(id, {
    id,
    active: true,
    currency: "mxn",
    unit_amount: cents,
    recurring: { interval },
    lookup_key: `dcbarber_${planId}_${interval}_${cents}`,
    metadata: { dc_vertical: "barber", dc_plan: planId, dc_interval: interval },
    product: `prod_${planId}`,
  });
}

function shop(over: Partial<BarberBillingShop> = {}): BarberBillingShop {
  return {
    id: "shop_1",
    name: "Barba Prueba",
    email: "dueno@prueba.local",
    locale: "es",
    plan: "BASICO",
    subscriptionStatus: "pending_payment",
    stripeCustomerId: "cus_1",
    stripeSubscriptionId: null,
    ...over,
  };
}

function fakeDb(): { db: BarberBillingDb; writes: any[] } {
  const writes: any[] = [];
  const db: BarberBillingDb = {
    barbershop: {
      async findFirst() {
        return { id: "shop_1", stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_vieja" };
      },
      async update(a: unknown) {
        writes.push(a);
        return {};
      },
      async updateMany(a: unknown) {
        writes.push(a);
        return { count: 0 };
      },
    },
  };
  return { db, writes };
}

/** Suscripción barber VIVA de antes del IVA (como Barba Negra): concepto sin tasas. */
function subVieja(planId: string, cents: number) {
  return {
    id: "sub_vieja",
    status: "active",
    customer: "cus_1",
    cancel_at_period_end: false,
    metadata: { dc_vertical: "barber", dc_kind: "barber-subscription", barbershopId: "shop_1", dc_plan: planId },
    items: {
      data: [
        {
          id: "si_1",
          quantity: 1,
          current_period_end: Math.floor(Date.now() / 1000) + 20 * 86400,
          tax_rates: [],
          price: {
            id: `price_viejo_${planId}`,
            unit_amount: cents,
            currency: "mxn",
            recurring: { interval: "month" },
            metadata: { dc_vertical: "barber", dc_plan: planId },
          },
        },
      ],
    },
  };
}

beforeEach(() => envIva({ STRIPE_IVA_TAX_RATE_ID: TASA }));

/* ═══════════════ Centavos ═══════════════ */

test("centavos exactos: 199 → 230.84, 329 → 381.64, 749 → 868.84 (servidor y pantalla dan lo mismo)", () => {
  const casos: Array<[number, number, number]> = [
    [199, 3184, 23084],
    [329, 5264, 38164],
    [749, 11984, 86884],
  ];
  for (const [pesos, iva, total] of casos) {
    const d = barberDesgloseIva(toCents(pesos));
    assert.deepEqual(d, { subtotalCents: pesos * 100, ivaCents: iva, totalCents: total }, `${pesos}`);
    assert.deepEqual(barberDesgloseConIva(toCents(pesos)), d, `la pantalla usa el mismo cálculo (${pesos})`);
  }
  // Los planes de respaldo del código son los de la tabla de hoy.
  assert.deepEqual(
    (["BASICO", "AVANZADO", "PROFESIONAL"] as const).map((id) => barberDesgloseIva(toCents(plan(id).priceMonthly)).totalCents),
    [23084, 38164, 86884],
  );
});

/* ═══════════════ Configuración del IVA ═══════════════ */

test("IVA: tasa manual, Stripe Tax, la variable propia de barber gana y sin nada → 503 IVA_NO_CONFIGURADO", () => {
  assert.deepEqual(barberIvaParaCobro({ STRIPE_IVA_TAX_RATE_ID: TASA }), { modo: "tasa", taxRateId: TASA });
  assert.deepEqual(barberIvaParaCobro({ STRIPE_AUTOMATIC_TAX: "true", STRIPE_IVA_TAX_RATE_ID: TASA }), {
    modo: "automatico",
    taxRateId: null,
  });
  const propia = "txr_1PropiaDeBarber0001";
  assert.deepEqual(barberIvaParaCobro({ STRIPE_IVA_TAX_RATE_ID: TASA, BARBER_STRIPE_IVA_TAX_RATE_ID: propia }), {
    modo: "tasa",
    taxRateId: propia,
  });
  // Si el dental pasara a Stripe Tax, la tasa PROPIA de barber sigue mandando.
  assert.deepEqual(
    barberIvaParaCobro({ STRIPE_AUTOMATIC_TAX: "true", STRIPE_IVA_TAX_RATE_ID: TASA, BARBER_STRIPE_IVA_TAX_RATE_ID: propia }),
    { modo: "tasa", taxRateId: propia },
  );
  assert.deepEqual(
    barberIvaParaCobro({ BARBER_STRIPE_AUTOMATIC_TAX: "true", BARBER_STRIPE_IVA_TAX_RATE_ID: propia }),
    { modo: "automatico", taxRateId: null },
  );
  for (const env of [{}, { STRIPE_IVA_TAX_RATE_ID: "" }, { STRIPE_IVA_TAX_RATE_ID: "price_123" }, { STRIPE_AUTOMATIC_TAX: "false" }]) {
    assert.throws(
      () => barberIvaParaCobro(env),
      (e: unknown) => e instanceof BarberBillingError && e.code === "IVA_NO_CONFIGURADO" && e.status === 503,
      JSON.stringify(env),
    );
  }
});

/* ═══════════════ Contratar / reactivar ═══════════════ */

test("contratar: la tasa va en la línea del plan (la heredan las renovaciones) y la sesión queda marcada", async () => {
  const { stripe, llamadas, precios } = stripeDoble();
  sembrarPrecio(precios, "price_av", "AVANZADO", 32900);
  const p = plan("AVANZADO", { stripePriceIdMonthly: "price_av", firstMonthPrice: null });
  await createBarberCheckoutSession({ stripe, shop: shop(), plan: p, interval: "month", baseUrl: "https://x.test" });
  assert.equal(llamadas.sessions.length, 1);
  const s = llamadas.sessions[0];
  assert.deepEqual(s.line_items, [{ price: "price_av", quantity: 1, tax_rates: [TASA] }]);
  assert.equal("automatic_tax" in s, false, "nunca tasa manual Y Stripe Tax a la vez");
  assert.equal(s.metadata.dc_iva, "tasa");
  assert.equal(s.subscription_data.metadata.dc_iva, "tasa");
  assert.equal(llamadas.pricesCreate.length, 0, "precio guardado y vigente: no se crea otro");
});

test("primer mes con cupón: el cupón y la tasa van juntos → IVA sobre lo que se cobra", async () => {
  const { stripe, llamadas, precios } = stripeDoble();
  sembrarPrecio(precios, "price_pro", "PROFESIONAL", 74900);
  const p = plan("PROFESIONAL", { stripePriceIdMonthly: "price_pro", firstMonthPrice: 99 });
  await createBarberCheckoutSession({ stripe, shop: shop(), plan: p, interval: "month", baseUrl: "https://x.test" });
  const s = llamadas.sessions[0];
  assert.deepEqual(s.discounts, [{ coupon: "dcbarber-first-month-profesional-65000" }]);
  assert.deepEqual(s.line_items[0].tax_rates, [TASA]);
  // Lo que Stripe cobra con un cupón amount_off y una tasa exclusiva: (precio − descuento) + 16 %.
  const cobrado = 74900 - 65000;
  assert.deepEqual(barberDesgloseIva(cobrado), { subtotalCents: 9900, ivaCents: 1584, totalCents: 11484 });
});

test("reactivar (suscripción vieja cancelada): nuevo Checkout CON IVA y sin cupón de primer mes", async () => {
  const { stripe, llamadas, precios, subs } = stripeDoble();
  sembrarPrecio(precios, "price_pro", "PROFESIONAL", 74900);
  subs.set("sub_cancelada", { ...subVieja("PROFESIONAL", 74900), id: "sub_cancelada", status: "canceled" });
  const p = plan("PROFESIONAL", { stripePriceIdMonthly: "price_pro", firstMonthPrice: 99 });
  await createBarberCheckoutSession({
    stripe,
    shop: shop({ plan: "PROFESIONAL", subscriptionStatus: "canceled", stripeSubscriptionId: "sub_cancelada" }),
    plan: p,
    interval: "month",
    baseUrl: "https://x.test",
  });
  const s = llamadas.sessions[0];
  assert.deepEqual(s.line_items, [{ price: "price_pro", quantity: 1, tax_rates: [TASA] }]);
  assert.equal("discounts" in s, false);
});

test("con Stripe Tax: automatic_tax en la sesión y SIN tasa manual en la línea", async () => {
  envIva({ STRIPE_AUTOMATIC_TAX: "true", STRIPE_IVA_TAX_RATE_ID: TASA });
  const { stripe, llamadas, precios } = stripeDoble();
  sembrarPrecio(precios, "price_b", "BASICO", 19900);
  await createBarberCheckoutSession({
    stripe,
    shop: shop(),
    plan: plan("BASICO", { stripePriceIdMonthly: "price_b" }),
    interval: "month",
    baseUrl: "https://x.test",
  });
  const s = llamadas.sessions[0];
  assert.deepEqual(s.automatic_tax, { enabled: true });
  assert.deepEqual(s.line_items, [{ price: "price_b", quantity: 1 }]);
  assert.deepEqual(s.customer_update, { address: "auto", name: "auto" });
});

test("sin tasa configurada: 503 IVA_NO_CONFIGURADO y NADA se crea en Stripe (ni cliente, ni precio, ni sesión)", async () => {
  envIva({});
  const { stripe, llamadas } = stripeDoble();
  await assert.rejects(
    createBarberCheckoutSession({
      stripe,
      shop: shop({ stripeCustomerId: null }),
      plan: plan("BASICO"),
      interval: "month",
      baseUrl: "https://x.test",
    }),
    (e: unknown) => e instanceof BarberBillingError && e.code === "IVA_NO_CONFIGURADO" && e.status === 503,
  );
  assert.equal(llamadas.customersCreate.length, 0);
  assert.equal(llamadas.pricesCreate.length, 0);
  assert.equal(llamadas.productsCreate.length, 0);
  assert.equal(llamadas.sessions.length, 0);
});

/* ═══════════════ Cambio de plan ═══════════════ */

test("cambiar de plan: la tasa entra en el concepto (prorrateo de hoy + renovaciones) y se marca dc_iva", async () => {
  const { stripe, llamadas, precios, subs } = stripeDoble();
  sembrarPrecio(precios, "price_pro", "PROFESIONAL", 74900);
  subs.set("sub_vieja", subVieja("AVANZADO", 32900));
  const { db } = fakeDb();
  const r = await changeBarberPlan({
    stripe,
    db,
    shop: shop({ plan: "AVANZADO", subscriptionStatus: "active", stripeSubscriptionId: "sub_vieja" }),
    currentPlan: plan("AVANZADO"),
    targetPlan: plan("PROFESIONAL", { stripePriceIdMonthly: "price_pro" }),
    plans: [plan("BASICO"), plan("AVANZADO"), plan("PROFESIONAL", { stripePriceIdMonthly: "price_pro" })],
  });
  assert.equal(r.direction, "upgrade");
  assert.equal(llamadas.updates.length, 1);
  const p = llamadas.updates[0].p;
  assert.deepEqual(p.items, [{ id: "si_1", price: "price_pro", tax_rates: [TASA] }]);
  assert.equal(p.proration_behavior, "always_invoice");
  assert.equal(p.payment_behavior, "error_if_incomplete");
  assert.equal(p.metadata.dc_iva, "tasa");
  assert.equal("billing_cycle_anchor" in p, false, "la fecha de renovación no se mueve");
});

test("bajar de plan también deja la tasa (desde la renovación se paga el plan nuevo + IVA)", () => {
  const down = buildBarberSubscriptionUpdateParams({
    itemId: "si_1",
    priceId: "price_b",
    direction: "downgrade",
    metadata: {},
    iva: { modo: "tasa", taxRateId: TASA },
  });
  assert.deepEqual(down.items, [{ id: "si_1", price: "price_b", tax_rates: [TASA] }]);
  assert.equal(down.proration_behavior, "create_prorations");
  const auto = buildBarberSubscriptionUpdateParams({
    itemId: "si_1",
    priceId: "price_b",
    direction: "upgrade",
    metadata: {},
    iva: { modo: "automatico", taxRateId: null },
  });
  assert.deepEqual(auto.items, [{ id: "si_1", price: "price_b" }]);
  assert.deepEqual(auto.automatic_tax, { enabled: true });
});

test("cambiar de plan sin tasa configurada: 503 y la suscripción NO se toca", async () => {
  envIva({});
  const { stripe, llamadas, subs } = stripeDoble();
  subs.set("sub_vieja", subVieja("AVANZADO", 32900));
  const { db, writes } = fakeDb();
  await assert.rejects(
    changeBarberPlan({
      stripe,
      db,
      shop: shop({ plan: "AVANZADO", subscriptionStatus: "active", stripeSubscriptionId: "sub_vieja" }),
      currentPlan: plan("AVANZADO"),
      targetPlan: plan("PROFESIONAL"),
      plans: [],
    }),
    (e: unknown) => e instanceof BarberBillingError && e.code === "IVA_NO_CONFIGURADO",
  );
  assert.equal(llamadas.updates.length, 0);
  assert.equal(llamadas.pricesCreate.length, 0);
  assert.equal(writes.length, 0);
});

test("vista previa: simula con la MISMA tasa, enseña el IVA de hoy y la renovación con IVA", async () => {
  const { stripe, llamadas, precios, subs } = stripeDoble();
  sembrarPrecio(precios, "price_pro", "PROFESIONAL", 74900);
  subs.set("sub_vieja", subVieja("AVANZADO", 32900));
  const pv = await previewBarberPlanChange({
    stripe,
    shop: shop({ plan: "AVANZADO", subscriptionStatus: "active", stripeSubscriptionId: "sub_vieja" }),
    currentPlan: plan("AVANZADO"),
    targetPlan: plan("PROFESIONAL", { stripePriceIdMonthly: "price_pro" }),
  });
  assert.deepEqual(llamadas.previews[0].subscription_details.items, [
    { id: "si_1", price: "price_pro", quantity: 1, tax_rates: [TASA] },
  ]);
  assert.equal(pv.amountDueNowCents, 24800);
  assert.equal(pv.taxNowCents, 4800);
  assert.equal(pv.nextAmountCents, 74900);
  assert.equal(pv.nextTaxCents, 11984);
  assert.equal(pv.nextTotalCents, 86884);
  assert.equal(pv.ivaPct, 16);
  assert.equal(llamadas.updates.length, 0, "simular no cambia nada");
});

test("IVA de una factura de Stripe: tax, total_tax_amounts o total − total_excluding_tax", () => {
  assert.equal(invoiceTaxCents({ tax: 123 }), 123);
  assert.equal(invoiceTaxCents({ total_tax_amounts: [{ amount: 100 }, { amount: 20 }] }), 120);
  assert.equal(invoiceTaxCents({ total: 11600, total_excluding_tax: 10000 }), 1600);
  assert.equal(invoiceTaxCents({}), null);
  assert.equal(invoiceTaxCents(null), null);
});

/* ═══════════════ Suscripción vieja intacta ═══════════════ */

test("suscripción vieja (sin IVA) intacta: cancelar y reanudar no le meten tasa ni cambian su precio", async () => {
  const { stripe, llamadas, subs } = stripeDoble();
  subs.set("sub_vieja", subVieja("AVANZADO", 32900));
  const { db } = fakeDb();
  const s = shop({ plan: "AVANZADO", subscriptionStatus: "active", stripeSubscriptionId: "sub_vieja" });
  await setBarberSubscriptionCancel(stripe, db, s, true, []);
  await setBarberSubscriptionCancel(stripe, db, s, false, []);
  assert.equal(llamadas.updates.length, 2);
  for (const { p } of llamadas.updates) {
    assert.deepEqual(Object.keys(p).sort(), ["cancel_at_period_end", "expand"]);
  }
  const final = subs.get("sub_vieja");
  assert.deepEqual(final.items.data[0].tax_rates, []);
  assert.equal(final.items.data[0].price.unit_amount, 32900);
});

test("ningún otro camino del cobro barber llama subscriptions.update (sin migraciones escondidas)", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(path.resolve(__dirname, "../billing.ts"), "utf8");
  const updates = src.match(/subscriptions\.update\(/g) ?? [];
  assert.equal(updates.length, 2, "solo changeBarberPlan y setBarberSubscriptionCancel");
});

/* ═══════════════ «Preparar precios en Stripe» ═══════════════ */

test("preparar precios: los 3 planes (anual solo si hay priceYearly), 2 veces = 0 duplicados", async () => {
  const { stripe, llamadas, precios } = stripeDoble();
  // Hoy: Avanzado y Profesional ya tienen su precio guardado; Básico no.
  sembrarPrecio(precios, "price_av_hoy", "AVANZADO", 32900);
  sembrarPrecio(precios, "price_pro_hoy", "PROFESIONAL", 74900);
  const tabla = new Map<string, string>();
  const persist = async (planId: BarberPlanId, interval: string, priceId: string) => {
    tabla.set(`${planId}/${interval}`, priceId);
  };
  const planes = () => [
    plan("BASICO", { stripePriceIdMonthly: tabla.get("BASICO/month") ?? null }),
    plan("AVANZADO", { stripePriceIdMonthly: tabla.get("AVANZADO/month") ?? "price_av_hoy" }),
    plan("PROFESIONAL", {
      priceYearly: 7490,
      stripePriceIdMonthly: tabla.get("PROFESIONAL/month") ?? "price_pro_hoy",
      stripePriceIdYearly: tabla.get("PROFESIONAL/year") ?? null,
    }),
  ];

  const primera = await prepararPreciosBarberEnStripe(stripe, planes(), { persist });
  assert.deepEqual(
    primera.map((r) => [r.planId, r.interval, r.ok]),
    [
      ["BASICO", "month", true],
      ["AVANZADO", "month", true],
      ["PROFESIONAL", "month", true],
      ["PROFESIONAL", "year", true],
    ],
  );
  const ok = primera.filter((r) => r.ok);
  assert.equal(ok.length, 4);
  assert.deepEqual(
    ok.map((r) => [r.unitAmountCents, r.currency, r.active]),
    [
      [19900, "MXN", true],
      [32900, "MXN", true],
      [74900, "MXN", true],
      [749000, "MXN", true],
    ],
  );
  assert.equal(ok[1].priceId, "price_av_hoy", "el precio vigente se reutiliza");
  assert.equal(ok[1].nuevo, false);
  assert.equal(ok[0].nuevo, true, "Básico se creó");
  assert.equal(llamadas.pricesCreate.length, 2, "solo Básico mensual y Profesional anual");
  assert.ok(llamadas.pricesCreate.every((c) => c.p.metadata.dc_vertical === "barber" && c.o.idempotencyKey));
  assert.ok(llamadas.pricesCreate.every((c) => c.p.tax_behavior === "exclusive"), "precio de la tabla = sin IVA");

  // 2.ª vez con la tabla ya guardada: nada nuevo.
  const segunda = await prepararPreciosBarberEnStripe(stripe, planes(), { persist });
  assert.equal(llamadas.pricesCreate.length, 2, "segunda corrida: 0 precios nuevos");
  assert.deepEqual(
    segunda.map((r) => (r.ok ? r.priceId : r.error)),
    ok.map((r) => r.priceId),
  );
  assert.ok(segunda.every((r) => r.ok && !r.nuevo));

  // Y aunque la tabla NO se hubiera guardado (fila ausente), el lookup_key lo encuentra: tampoco duplica.
  tabla.clear();
  await prepararPreciosBarberEnStripe(stripe, planes(), { persist: async () => {} });
  assert.equal(llamadas.pricesCreate.length, 2, "sin ids guardados: se encuentran por lookup_key");
});

test("preparar precios: un precio guardado que ya no cuadra con la tabla se reemplaza; un plan que falla no frena a los demás", async () => {
  const { stripe, precios } = stripeDoble();
  sembrarPrecio(precios, "price_av_viejo", "AVANZADO", 29900); // la tabla dice 329
  const r = await prepararPreciosBarberEnStripe(
    stripe,
    [plan("BASICO", { priceMonthly: 0 }), plan("AVANZADO", { stripePriceIdMonthly: "price_av_viejo" })],
    { persist: async () => {} },
  );
  assert.equal(r[0].ok, false, "precio 0 = no cobrable");
  assert.equal(r[1].ok, true);
  if (r[1].ok) {
    assert.notEqual(r[1].priceId, "price_av_viejo");
    assert.equal(r[1].unitAmountCents, 32900);
    assert.equal(r[1].nuevo, true);
  }
});

test("revisar la tasa: lista si es 16 % exclusiva y activa; avisa si es incluida o no existe; sin env = sin configurar", async () => {
  const { stripe } = stripeDoble();
  assert.equal((await revisarTasaIvaBarber(stripe, { STRIPE_IVA_TAX_RATE_ID: TASA })).listo, true);
  stripe.taxRates.retrieve = async () => ({ percentage: 16, inclusive: true, active: true });
  const incl = await revisarTasaIvaBarber(stripe, { STRIPE_IVA_TAX_RATE_ID: TASA });
  assert.equal(incl.listo, false);
  assert.match(incl.aviso ?? "", /exclusiva/);
  stripe.taxRates.retrieve = async () => {
    throw new Error("No such tax rate");
  };
  assert.equal((await revisarTasaIvaBarber(stripe, { STRIPE_IVA_TAX_RATE_ID: TASA })).listo, false);
  const sin = await revisarTasaIvaBarber(stripe, {});
  assert.equal(sin.modo, "sin_configurar");
  assert.equal(sin.listo, false);
});

/* ═══════════════ Candado de la ruta del admin ═══════════════ */

test("POST /api/admin/barberias/precios-stripe sin sesión de admin → 401 (antes de Stripe y de la tabla)", async () => {
  const SRC = path.resolve(__dirname, "../../..");
  const adminAuth = path.join(SRC, "lib/admin-auth.ts");
  const M = Module as unknown as {
    _load: (r: string, p: unknown, m: boolean) => unknown;
    _resolveFilename: (r: string, p: unknown, m: boolean) => string;
  };
  const original = M._load;
  M._load = function (request: string, parent: unknown, isMain: boolean) {
    try {
      if (M._resolveFilename(request, parent, isMain) === adminAuth) return { getAdminSession: async () => null };
    } catch {
      /* que lo resuelva el cargador normal */
    }
    return original.call(this, request, parent, isMain);
  };
  try {
    const { POST } = await import("@/app/api/admin/barberias/precios-stripe/route");
    const res = await POST();
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: "Unauthorized" });
  } finally {
    M._load = original;
  }
});
