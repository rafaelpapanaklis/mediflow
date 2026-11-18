// La tarifa del Saldo IA de barber ES la del dental (decisión de Rafael,
// 17-nov-2026). Barber la lleva COPIADA en saldo-ia-core.ts; esta prueba la
// compara contra src/lib/ai-billing/pricing-core.ts (solo lectura, módulo
// puro) para que no se desincronicen en silencio.
//
//   npx tsx --test src/lib/barber/__tests__/saldo-ia-tarifa.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ANTHROPIC_MODEL_PRICES,
  FALLBACK_PRICE_MODEL,
  computeCostUsdMicros,
  pricingConfigFromRows,
  usdMicrosToBilledCents,
} from "@/lib/ai-billing/pricing-core";
import {
  FEE_PCT_IA,
  MODELO_DE_RESPALDO_IA,
  PRECIOS_MODELO_IA,
  USD_A_MXN_IA,
  centavosAMxn,
  decidirDisponible,
  decidirGasto,
  montoDeRecarga,
  mxnACentavos,
  repartirCobro,
  tarifaNotaVozCentavos,
  tarifaRespuestaCentavos,
  tarifaRespuestaMxn,
  tocaAutoRecarga,
  tocaAvisoSaldoBajo,
} from "@/lib/barber/saldo-ia-core";

const cfgDental = pricingConfigFromRows([]);

test("precios por modelo, respaldo, fx y fee: idénticos a los del dental", () => {
  assert.deepEqual(PRECIOS_MODELO_IA, ANTHROPIC_MODEL_PRICES);
  assert.equal(MODELO_DE_RESPALDO_IA, FALLBACK_PRICE_MODEL);
  assert.equal(USD_A_MXN_IA, cfgDental.usdToMxnRate);
  assert.equal(FEE_PCT_IA, cfgDental.feePct);
});

test("una respuesta del bot cuesta lo mismo que en el dental, modelo por modelo", () => {
  const casos = [
    { model: "claude-sonnet-5", entrada: 3_000, salida: 400 },
    { model: "claude-haiku-4-5-20251001", entrada: 12_000, salida: 900, cacheLectura: 4_000 },
    { model: "claude-opus-5", entrada: 1, salida: 1 },
    { model: "modelo-que-no-existe", entrada: 2_000, salida: 300 },
    { model: "claude-sonnet-4-6", entrada: 5_000, salida: 500, cacheLectura: 100, cacheEscritura: 2_000 },
  ];
  for (const c of casos) {
    const dental = usdMicrosToBilledCents(
      computeCostUsdMicros(c.model, c.entrada, c.salida, c.cacheLectura ?? 0, cfgDental, c.cacheEscritura ?? 0),
      cfgDental,
    );
    assert.equal(tarifaRespuestaCentavos(c), dental, c.model);
  }
});

test("cifra a mano: Sonnet 5, 3 000 de entrada y 400 de salida = 21 centavos", () => {
  // 3000×2 + 400×10 = 10 000 µUSD = $0.01 USD × 19.5 × 1.08 = $0.2106 → 21 centavos.
  assert.equal(tarifaRespuestaCentavos({ model: "claude-sonnet-5", entrada: 3_000, salida: 400 }), 21);
  assert.equal(tarifaRespuestaMxn({ model: "claude-sonnet-5", entrada: 3_000, salida: 400 }), 0.21);
});

test("nota de voz: Whisper 0.006 USD/min con el mismo fx y fee, mínimo 1 centavo", () => {
  // 60 s = 0.006 USD × 19.5 × 1.08 = 0.12636 → 13 centavos.
  assert.equal(tarifaNotaVozCentavos(60), 13);
  assert.equal(tarifaNotaVozCentavos(0), 1);
  assert.equal(tarifaNotaVozCentavos(Number.NaN), 1);
});

test("pesos ↔ centavos: basura no cobra ni suma", () => {
  assert.equal(mxnACentavos(0.215), 22);
  for (const v of [Number.NaN, -1, Number.POSITIVE_INFINITY, "3", null, undefined]) assert.equal(mxnACentavos(v), 0);
  assert.equal(centavosAMxn(1234), 12.34);
});

test("reparto del cobro: nunca más de lo que hay", () => {
  assert.deepEqual(repartirCobro(500, 730), { cobradoCents: 500, noCobradoCents: 230, saldoDespuesCents: 0 });
  assert.deepEqual(repartirCobro(500, 40), { cobradoCents: 40, noCobradoCents: 0, saldoDespuesCents: 460 });
  assert.deepEqual(repartirCobro(-10, 40), { cobradoCents: 0, noCobradoCents: 40, saldoDespuesCents: 0 });
});

test("decidir gasto: sin sobregiro, con reservas y suspendido", () => {
  const w = { status: "ACTIVE", balanceCents: 500 };
  assert.equal(decidirGasto(w, 0, 500).puede, true);
  assert.equal(decidirGasto(w, 1, 500).puede, false);
  assert.equal(decidirGasto({ ...w, status: "SUSPENDED" }, 0, 1).puede, false);
  assert.deepEqual(decidirDisponible({ monedero: { status: "ACTIVE", balanceCents: 0 }, reservadoCents: 0, topeAlcanzado: true }), {
    ok: false,
    motivo: "sin_saldo",
  });
  assert.deepEqual(decidirDisponible({ monedero: w, reservadoCents: 0, topeAlcanzado: true }), { ok: false, motivo: "tope_diario" });
  assert.deepEqual(decidirDisponible({ monedero: w, reservadoCents: 0, topeAlcanzado: false }), { ok: true });
});

test("auto-recarga y aviso de saldo bajo", () => {
  const base = {
    autoRecharge: true,
    stripePaymentMethodId: "pm_1",
    balanceCents: 100,
    autoRechargeThresholdCents: 5_000,
    status: "ACTIVE",
    autoRechargeFailures: 0,
    autoRechargeLastAttemptAt: null,
  };
  assert.equal(tocaAutoRecarga(base), true);
  assert.equal(tocaAutoRecarga({ ...base, stripePaymentMethodId: null }), false);
  assert.equal(tocaAutoRecarga({ ...base, autoRechargeFailures: 3 }), false);
  assert.equal(tocaAutoRecarga({ ...base, autoRechargeLastAttemptAt: new Date() }), false);
  assert.equal(tocaAutoRecarga({ ...base, balanceCents: 5_000 }), false);
  assert.equal(tocaAvisoSaldoBajo({ balanceCents: 100, lowBalanceCents: 5_000, lowBalanceNotifiedAt: null }), true);
  assert.equal(tocaAvisoSaldoBajo({ balanceCents: 100, lowBalanceCents: 5_000, lowBalanceNotifiedAt: new Date() }), false);
  assert.equal(tocaAvisoSaldoBajo({ balanceCents: 100, lowBalanceCents: 0, lowBalanceNotifiedAt: null }), false);
});

test("montos de recarga: enteros en centavos dentro de los topes del dental", () => {
  assert.equal(montoDeRecarga(5_000), 5_000);
  assert.equal(montoDeRecarga("20000"), 20_000);
  assert.equal(montoDeRecarga(4_999), null);
  assert.equal(montoDeRecarga(2_000_001), null);
  assert.equal(montoDeRecarga(10_000.5), null);
  assert.equal(montoDeRecarga("abc"), null);
});
