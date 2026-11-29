/**
 * DaleControl BARBER — PLAN ANUAL, de punta a punta con el IVA (ws6-t2, 23-nov-2026).
 * Precios anuales REDONDOS que decidió Rafael el 24-nov (no «×12 −20 %»): 1908 / 3108 / 7188 + IVA.
 *
 * Run: npx tsx --test src/lib/barber/__tests__/plan-anual.test.ts
 *   (sin script de npm: package.json no es del vertical y el guardia barber no lo deja tocar)
 *
 * Sin BD ni red: Stripe es el doble en memoria de _doble-stripe-cobro.ts (⛔ nada sale a Stripe).
 *
 * Qué se fija:
 *   · sql/barber_plan_anual.sql: los precios fijos de Rafael, solo "priceYearly", sin DROP, idempotente,
 *     verificados contra esos valores (no contra una fórmula);
 *   · centavos con IVA: 1908.00 → 2,213.28 · 3108.00 → 3,605.28 · 7188.00 → 8,338.08; ahorro 20 / 21 / 20 %;
 *   · contratar y reactivar en anual: precio anual con la tasa en la línea, sin cupón de primer mes;
 *   · cambiar mensual ↔ anual: reinicio del periodo, cobro al momento con IVA, misma tasa en la simulación;
 *   · mismo plan y mismo ciclo = SAME_PLAN; plan sin anual = INTERVAL_UNAVAILABLE;
 *   · sin priceYearly no aparece el anual (ni interruptor, ni tarjeta, ni precio en Stripe);
 *   · «Preparar precios» también deja los 3 anuales, idempotente.
 */
import "./_sin-server-only";
import fs from "node:fs";
import path from "node:path";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  BarberBillingError,
  barberDesgloseIva,
  buildBarberSubscriptionUpdateParams,
  changeBarberPlan,
  createBarberCheckoutSession,
  prepararPreciosBarberEnStripe,
  previewBarberPlanChange,
  toCents,
} from "@/lib/barber/billing";
import {
  barberAhorroAnual,
  barberDesgloseConIva,
  barberInsigniaAnual,
  type BarberPlanCardDTO,
} from "@/components/barber/billing/shared";
import { ahorroAnualPct, buildBarberPlanCards } from "@/lib/barber/marketing";
import type { BarberPlanId } from "@/lib/barber/plan-shared";
import { TASA, envIva, fakeDb, plan, sembrarPrecio, shop, stripeDoble, subVieja } from "./_doble-stripe-cobro";

/** Anual de la tabla tras pegar sql/barber_plan_anual.sql. */
const ANUAL: Record<BarberPlanId, number> = { BASICO: 1908, AVANZADO: 3108, PROFESIONAL: 7188 };

function planAnual(id: BarberPlanId, over: Parameters<typeof plan>[1] = {}) {
  return plan(id, { priceYearly: ANUAL[id], ...over });
}

/** Suscripción ANUAL viva con IVA (todas las anuales nacen con la tasa). */
function subAnual(planId: string, cents: number) {
  const s = subVieja(planId, cents);
  s.items.data[0].price.recurring = { interval: "year" };
  (s.items.data[0] as any).tax_rates = [{ id: TASA }];
  s.items.data[0].current_period_end = Math.floor(Date.now() / 1000) + 200 * 86400;
  return s;
}

beforeEach(() => envIva({ STRIPE_IVA_TAX_RATE_ID: TASA }));

/* ═══════════════ El SQL ═══════════════ */

test("sql/barber_plan_anual.sql: los anuales redondos de Rafael, solo priceYearly, sin DROP y con verificación", () => {
  const sql = fs.readFileSync(path.resolve(__dirname, "../../../../sql/barber_plan_anual.sql"), "utf8");
  // Revisión ws6-t3 (M1): pegado ANTES del deploy, el código viejo vende el anual SIN IVA. El aviso va
  // en las primeras líneas, donde lo ve quien abre el archivo para copiarlo.
  assert.match(sql.split("\n").slice(0, 4).join("\n"), /DEPLOY PRIMERO, SQL DESPUÉS/);
  const sinComentarios = sql.replace(/--.*$/gm, "");
  assert.doesNotMatch(sinComentarios, /\bDROP\b|\bDELETE\b|\bTRUNCATE\b|\bALTER\b|\bINSERT\b/i);
  const updates = [...sinComentarios.matchAll(/UPDATE\s+"barber_plan_configs"\s+SET\s+([\s\S]*?)\s+WHERE\s+([\s\S]*?);/g)];
  assert.equal(updates.length, 3);
  const vistos = new Map<string, string>();
  for (const [, set, where] of updates) {
    // Solo "priceYearly" (y la marca de tiempo): nunca el id del precio de Stripe ni el mensual.
    assert.deepEqual(
      [...set.matchAll(/"(\w+)"\s*=/g)].map((m) => m[1]).sort(),
      ["priceYearly", "updatedAt"],
    );
    assert.doesNotMatch(set, /stripePriceId/);
    const planId = /"planId"\s*=\s*'(\w+)'/.exec(where)![1];
    const mensual = Number(/"priceMonthly"\s*=\s*([\d.]+)/.exec(where)![1]);
    const anual = /"priceYearly"\s*=\s*([\d.]+)/.exec(set)![1];
    // Idempotente: no reescribe si ya está, y no toca una fila cuyo mensual cambió.
    assert.match(where, new RegExp(`"priceYearly" IS DISTINCT FROM ${anual.replace(".", "\\.")}`));
    // El precio fijo de Rafael (24-nov), sin centavos: ya NO es 12 × mensual × 0.80.
    assert.equal(toCents(anual), toCents(ANUAL[planId as BarberPlanId]), planId);
    assert.equal(toCents(anual) % 100, 0, `número redondo (${planId})`);
    assert.equal(mensual, plan(planId as BarberPlanId).priceMonthly, `el mensual del WHERE es el de hoy (${planId})`);
    vistos.set(planId, anual);
  }
  assert.deepEqual(Object.fromEntries(vistos), { BASICO: "1908.00", AVANZADO: "3108.00", PROFESIONAL: "7188.00" });
  assert.match(sinComentarios, /SELECT[\s\S]+FROM "barber_plan_configs"/);
  // La verificación compara contra los valores fijos, no contra ×12×0.8.
  assert.doesNotMatch(sinComentarios, /0\.8/);
  for (const [id, mensual, anual] of [["BASICO", 199, "1908.00"], ["AVANZADO", 329, "3108.00"], ["PROFESIONAL", 749, "7188.00"]] as const) {
    assert.match(sinComentarios, new RegExp(`\\('${id}',\\s+${mensual}::numeric, ${anual.replace(".", "\\.")}::numeric\\)`), id);
  }
  assert.match(sinComentarios, /AS cuadra/);
  assert.match(sinComentarios, /AS ahorro_pct/);
});

/* ═══════════════ Centavos ═══════════════ */

test("anual con IVA: 2,213.28 · 3,605.28 · 8,338.08 (servidor y pantalla iguales), ahorro 20 / 21 / 20 %", () => {
  const casos: Array<[BarberPlanId, number, number, number, number, number]> = [
    ["BASICO", 190800, 30528, 221328, 48000, 20],
    ["AVANZADO", 310800, 49728, 360528, 84000, 21],
    ["PROFESIONAL", 718800, 115008, 833808, 180000, 20],
  ];
  for (const [id, sub, iva, total, ahorro, pct] of casos) {
    const cents = toCents(ANUAL[id]);
    assert.equal(cents, sub, id);
    assert.deepEqual(barberDesgloseIva(cents), { subtotalCents: sub, ivaCents: iva, totalCents: total }, id);
    assert.deepEqual(barberDesgloseConIva(cents), barberDesgloseIva(cents), `pantalla = servidor (${id})`);
    const mensual = toCents(plan(id).priceMonthly);
    const a = barberAhorroAnual(mensual, cents);
    assert.equal(a.pct, pct, id);
    assert.equal(a.ahorroCents, ahorro, id);
    assert.equal(a.ahorroCents, mensual * 12 - sub, id);
    assert.equal(ahorroAnualPct(plan(id).priceMonthly, ANUAL[id]), pct, `landing (${id})`);
    // Al mes pagando el año: exacto, sin centavos ($159 / $259 / $599).
    assert.equal(sub % 12, 0, id);
  }
  assert.equal(barberAhorroAnual(19900, 190800).ahorroCents, 48000, "Básico: ahorras $480");
});

/* ═══════════════ Sin priceYearly no hay anual ═══════════════ */

function tarjeta(id: BarberPlanId, yearly: number | null): BarberPlanCardDTO {
  const p = plan(id);
  return {
    id,
    name: p.name,
    priceMonthlyCents: toCents(p.priceMonthly),
    priceYearlyCents: yearly === null ? null : toCents(yearly),
    firstMonthCents: null,
    maxBarbers: p.maxBarbers,
    maxBranches: p.maxBranches,
    messageQuota: p.messageQuota,
    features: [],
    isActive: true,
  };
}

test("sin priceYearly no aparece el anual: sin insignia, sin anual en la landing ni en Stripe", async () => {
  const hoy = (["BASICO", "AVANZADO", "PROFESIONAL"] as const).map((id) => tarjeta(id, null));
  assert.equal(barberInsigniaAnual(hoy), null, "sin anual en la tabla: no hay interruptor ni insignia");
  const conAnual = (["BASICO", "AVANZADO", "PROFESIONAL"] as const).map((id) => tarjeta(id, ANUAL[id]));
  // Ahorros 20 / 21 / 20: la píldora dice «hasta 21 %» (igual: false). Es lo correcto (Rafael, 24-nov).
  assert.deepEqual(barberInsigniaAnual(conAnual), { pct: 21, igual: false });
  // Todos iguales → «Ahorra N %».
  assert.deepEqual(barberInsigniaAnual([tarjeta("BASICO", 1910.4), tarjeta("AVANZADO", 3158.4)]), { pct: 20, igual: true });
  // Uno distinto → «Ahorra hasta N %».
  assert.deepEqual(barberInsigniaAnual([...conAnual.slice(0, 2), tarjeta("PROFESIONAL", 749 * 12 * 0.7)]), { pct: 30, igual: false });

  const sinAnual = buildBarberPlanCards([plan("BASICO"), plan("AVANZADO"), plan("PROFESIONAL")]);
  assert.ok(sinAnual.every((c) => c.yearlyLabel === null && c.yearlyWithTaxLabel === null && c.yearlySavingsPct === null));
  const landing = buildBarberPlanCards([planAnual("BASICO"), planAnual("AVANZADO"), planAnual("PROFESIONAL")]);
  assert.deepEqual(
    landing.map((c) => [c.yearlyLabel, c.yearlyPerMonthLabel, c.yearlyWithTaxLabel, c.yearlySavingsPct]),
    [
      ["$1,908", "$159", "$2,213.28", 20],
      ["$3,108", "$259", "$3,605.28", 21],
      ["$7,188", "$599", "$8,338.08", 20],
    ],
  );

  const { stripe, llamadas } = stripeDoble();
  const filas = await prepararPreciosBarberEnStripe(stripe, [plan("BASICO"), plan("AVANZADO")], { persist: async () => {} });
  assert.ok(filas.every((f) => f.interval === "month"), "sin anual no se prepara precio anual");
  assert.ok(llamadas.pricesCreate.every((c) => c.p.recurring.interval === "month"));
  await assert.rejects(
    createBarberCheckoutSession({ stripe, shop: shop(), plan: plan("BASICO"), interval: "year", baseUrl: "https://x.test" }),
    (e: unknown) => e instanceof BarberBillingError && e.code === "INTERVAL_UNAVAILABLE",
  );
  assert.equal(llamadas.sessions.length, 0);
});

/* ═══════════════ Contratar / reactivar en anual ═══════════════ */

test("contratar anual: precio anual de la tabla, tasa en la línea (renovación anual con IVA) y sin cupón de primer mes", async () => {
  const { stripe, llamadas, precios } = stripeDoble();
  // El anual ya preparado (3108.00 → 310800, el redondo de Rafael) y guardado en la tabla. La creación
  // del precio anual la cubre «Preparar precios» con su `persist` inyectado (nada se escribe en la base).
  sembrarPrecio(precios, "price_av_y", "AVANZADO", 310800, "year");
  const p = planAnual("AVANZADO", { firstMonthPrice: 99, stripePriceIdYearly: "price_av_y" });
  await createBarberCheckoutSession({
    stripe,
    shop: shop(),
    plan: p,
    interval: "year",
    baseUrl: "https://x.test",
  });
  const s = llamadas.sessions[0];
  assert.equal(llamadas.pricesCreate.length, 0);
  assert.deepEqual(s.line_items, [{ price: "price_av_y", quantity: 1, tax_rates: [TASA] }]);
  assert.equal("discounts" in s, false, "el primer mes con precio especial es solo mensual");
  assert.equal(s.metadata.dc_interval, "year");
});

test("reactivar en anual (suscripción vieja cancelada): Checkout anual con IVA", async () => {
  const { stripe, llamadas, precios, subs } = stripeDoble();
  sembrarPrecio(precios, "price_pro_y", "PROFESIONAL", 718800, "year");
  subs.set("sub_cancelada", { ...subVieja("PROFESIONAL", 74900), id: "sub_cancelada", status: "canceled" });
  await createBarberCheckoutSession({
    stripe,
    shop: shop({ plan: "PROFESIONAL", subscriptionStatus: "canceled", stripeSubscriptionId: "sub_cancelada" }),
    plan: planAnual("PROFESIONAL", { stripePriceIdYearly: "price_pro_y" }),
    interval: "year",
    baseUrl: "https://x.test",
  });
  assert.deepEqual(llamadas.sessions[0].line_items, [{ price: "price_pro_y", quantity: 1, tax_rates: [TASA] }]);
  assert.equal(llamadas.pricesCreate.length, 0, "el anual guardado y vigente se reutiliza");
});

/* ═══════════════ Cambio de ciclo ═══════════════ */

const activa = (planId: string) => shop({ plan: planId, subscriptionStatus: "active", stripeSubscriptionId: "sub_vieja" });

test("mensual → anual (mismo plan): se reinicia el periodo, se cobra hoy con IVA y la tasa queda para las renovaciones", async () => {
  const { stripe, llamadas, precios, subs } = stripeDoble();
  sembrarPrecio(precios, "price_av_y", "AVANZADO", 310800, "year");
  subs.set("sub_vieja", subVieja("AVANZADO", 32900));
  const { db } = fakeDb();
  const r = await changeBarberPlan({
    stripe,
    db,
    shop: activa("AVANZADO"),
    currentPlan: planAnual("AVANZADO"),
    targetPlan: planAnual("AVANZADO", { stripePriceIdYearly: "price_av_y" }),
    plans: [],
    targetInterval: "year",
  });
  const p = llamadas.updates[0].p;
  assert.deepEqual(p.items, [{ id: "si_1", price: "price_av_y", tax_rates: [TASA] }]);
  assert.equal(p.billing_cycle_anchor, "now");
  assert.equal(p.proration_behavior, "always_invoice");
  assert.equal(p.payment_behavior, "error_if_incomplete", "si la tarjeta rechaza, nada cambia");
  assert.equal(p.metadata.dc_interval, "year");
  assert.equal(p.metadata.dc_iva, "tasa");
  assert.deepEqual([r.interval, r.direction, r.chargedNow], ["year", "upgrade", true]);
});

test("anual → mensual: también al momento; el crédito de lo no usado queda a favor", async () => {
  const { stripe, llamadas, precios, subs, respuestas } = stripeDoble();
  sembrarPrecio(precios, "price_b_m", "BASICO", 19900);
  subs.set("sub_vieja", subAnual("BASICO", 190800));
  // Stripe: crédito por ~200 días del anual (con su IVA) + el mes nuevo (con IVA) → total negativo.
  respuestas.preview = {
    currency: "mxn",
    amount_due: 0,
    total: -94017,
    tax: -12968,
    lines: {
      data: [
        { proration: true, amount: -104950, period: { start: 1, end: 2 } },
        { proration: false, amount: 19900, period: { start: 1, end: 1_800_000_000 } },
      ],
    },
  };
  const pv = await previewBarberPlanChange({
    stripe,
    shop: activa("BASICO"),
    currentPlan: planAnual("BASICO"),
    targetPlan: planAnual("BASICO", { stripePriceIdMonthly: "price_b_m" }),
    targetInterval: "month",
  });
  const sd = llamadas.previews[0].subscription_details;
  assert.equal(sd.billing_cycle_anchor, "now", "la simulación reinicia el periodo igual que el cambio real");
  assert.deepEqual(sd.items, [{ id: "si_1", price: "price_b_m", quantity: 1, tax_rates: [TASA] }]);
  assert.equal(pv.intervalChange, true);
  assert.equal(pv.chargesNow, true);
  assert.deepEqual([pv.fromInterval, pv.interval, pv.direction], ["year", "month", "downgrade"]);
  assert.equal(pv.amountDueNowCents, 0);
  assert.equal(pv.creditLeftCents, 94017);
  assert.equal(pv.nextAmountCents, 19900);
  assert.equal(pv.nextTotalCents, 23084);
  assert.equal(pv.nextBillingDate, new Date(1_800_000_000 * 1000).toISOString(), "la renovación es la del periodo nuevo");

  const { db } = fakeDb();
  await changeBarberPlan({
    stripe,
    db,
    shop: activa("BASICO"),
    currentPlan: planAnual("BASICO"),
    targetPlan: planAnual("BASICO", { stripePriceIdMonthly: "price_b_m" }),
    plans: [],
    targetInterval: "month",
  });
  const p = llamadas.updates[0].p;
  assert.equal(p.billing_cycle_anchor, "now");
  assert.equal(p.proration_behavior, "always_invoice");
  assert.deepEqual(p.items[0].tax_rates, [TASA]);
});

test("mensual → anual simulado: enseña el año completo con IVA y la nueva renovación", async () => {
  const { stripe, precios, subs } = stripeDoble();
  sembrarPrecio(precios, "price_pro_y", "PROFESIONAL", 718800, "year");
  subs.set("sub_vieja", subVieja("AVANZADO", 32900));
  const pv = await previewBarberPlanChange({
    stripe,
    shop: activa("AVANZADO"),
    currentPlan: planAnual("AVANZADO"),
    targetPlan: planAnual("PROFESIONAL", { stripePriceIdYearly: "price_pro_y" }),
    targetInterval: "year",
  });
  assert.deepEqual([pv.interval, pv.intervalChange, pv.direction, pv.chargesNow], ["year", true, "upgrade", true]);
  assert.equal(pv.nextAmountCents, 718800);
  assert.equal(pv.nextTaxCents, 115008);
  assert.equal(pv.nextTotalCents, 833808);
  assert.ok(pv.amountDueNowCents > 0);
});

test("mismo plan y mismo ciclo = SAME_PLAN; ciclo sin precio = INTERVAL_UNAVAILABLE; mismo ciclo no mueve la renovación", async () => {
  const { stripe, llamadas, subs } = stripeDoble();
  subs.set("sub_vieja", subVieja("AVANZADO", 32900));
  const { db } = fakeDb();
  await assert.rejects(
    changeBarberPlan({
      stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"), targetPlan: planAnual("AVANZADO"),
      plans: [], targetInterval: "month",
    }),
    (e: unknown) => e instanceof BarberBillingError && e.code === "SAME_PLAN",
  );
  await assert.rejects(
    changeBarberPlan({
      stripe, db, shop: activa("AVANZADO"), currentPlan: plan("AVANZADO"), targetPlan: plan("AVANZADO"),
      plans: [], targetInterval: "year",
    }),
    (e: unknown) => e instanceof BarberBillingError && e.code === "INTERVAL_UNAVAILABLE",
  );
  assert.equal(llamadas.updates.length, 0);

  const mismoCiclo = buildBarberSubscriptionUpdateParams({
    itemId: "si_1", priceId: "p", direction: "upgrade", metadata: {}, iva: { modo: "tasa", taxRateId: TASA },
  });
  assert.equal("billing_cycle_anchor" in mismoCiclo, false);
  const bajaMismoCiclo = buildBarberSubscriptionUpdateParams({
    itemId: "si_1", priceId: "p", direction: "downgrade", metadata: {}, iva: { modo: "tasa", taxRateId: TASA },
  });
  assert.equal(bajaMismoCiclo.proration_behavior, "create_prorations", "bajar en el mismo ciclo sigue sin cobrar hoy");
  const bajaCambiandoCiclo = buildBarberSubscriptionUpdateParams({
    itemId: "si_1", priceId: "p", direction: "downgrade", metadata: {}, iva: { modo: "tasa", taxRateId: TASA }, cicloCambia: true,
  });
  assert.equal(bajaCambiandoCiclo.proration_behavior, "always_invoice", "un cambio de ciclo se factura al momento");
  assert.equal(bajaCambiandoCiclo.payment_behavior, "error_if_incomplete");
});

test("sin ciclo pedido se conserva el de la suscripción (las anuales cambian de plan en anual)", async () => {
  const { stripe, llamadas, precios, subs } = stripeDoble();
  sembrarPrecio(precios, "price_pro_y", "PROFESIONAL", 718800, "year");
  subs.set("sub_vieja", subAnual("AVANZADO", 310800));
  const { db } = fakeDb();
  await changeBarberPlan({
    stripe, db, shop: activa("AVANZADO"), currentPlan: planAnual("AVANZADO"),
    targetPlan: planAnual("PROFESIONAL", { stripePriceIdYearly: "price_pro_y" }), plans: [],
  });
  const p = llamadas.updates[0].p;
  assert.equal(p.items[0].price, "price_pro_y");
  assert.equal("billing_cycle_anchor" in p, false);
  assert.equal(p.metadata.dc_interval, "year");
});

/* ═══════════════ «Preparar precios en Stripe» con anual ═══════════════ */

test("preparar precios: los 3 mensuales y los 3 anuales; la 2.ª vez no crea nada", async () => {
  const { stripe, llamadas } = stripeDoble();
  const tabla = new Map<string, string>();
  const persist = async (id: BarberPlanId, interval: string, priceId: string) => {
    tabla.set(`${id}/${interval}`, priceId);
  };
  const planes = () =>
    (["BASICO", "AVANZADO", "PROFESIONAL"] as const).map((id) =>
      planAnual(id, {
        stripePriceIdMonthly: tabla.get(`${id}/month`) ?? null,
        stripePriceIdYearly: tabla.get(`${id}/year`) ?? null,
      }),
    );
  const r1 = await prepararPreciosBarberEnStripe(stripe, planes(), { persist });
  assert.deepEqual(
    r1.map((r) => [r.planId, r.interval, r.unitAmountCents, r.currency, r.active]),
    [
      ["BASICO", "month", 19900, "MXN", true],
      ["BASICO", "year", 190800, "MXN", true],
      ["AVANZADO", "month", 32900, "MXN", true],
      ["AVANZADO", "year", 310800, "MXN", true],
      ["PROFESIONAL", "month", 74900, "MXN", true],
      ["PROFESIONAL", "year", 718800, "MXN", true],
    ],
  );
  assert.equal(llamadas.pricesCreate.length, 6);
  assert.ok(llamadas.pricesCreate.every((c) => c.p.tax_behavior === "exclusive"));
  assert.deepEqual(
    llamadas.pricesCreate.filter((c) => c.p.recurring.interval === "year").map((c) => c.p.lookup_key),
    ["dcbarber_BASICO_year_190800", "dcbarber_AVANZADO_year_310800", "dcbarber_PROFESIONAL_year_718800"],
  );
  const r2 = await prepararPreciosBarberEnStripe(stripe, planes(), { persist });
  assert.equal(llamadas.pricesCreate.length, 6, "segunda corrida: 0 precios nuevos");
  assert.deepEqual(r2.map((r) => r.priceId), r1.map((r) => r.priceId));
});
