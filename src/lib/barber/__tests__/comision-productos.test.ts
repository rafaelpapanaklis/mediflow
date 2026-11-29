// Comisión por producto (ws6-t5 · idea 25): motor puro + validación del %.
//   npx tsx --test src/lib/barber/__tests__/comision-productos.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import {
  commissionBaseFor,
  computeCommission,
  computeCommissionSplit,
  DEFAULT_COMMISSION_POLICY,
  type CommissionLine,
} from "../commissions";
import { parseProductPctInput } from "../comision-productos-core";
import { costoBarberos } from "../caja-dinero";

const D = (v: number | string) => new Prisma.Decimal(v);
const POLICY = DEFAULT_COMMISSION_POLICY;

// Corte $180 + Barba $140 + Cera $150 (producto), descuento $20. La propina no es línea.
const TICKET: CommissionLine[] = [
  { kind: "service", qty: 1, unitPrice: D(180) },
  { kind: "service", qty: 1, unitPrice: D(140) },
  { kind: "product", qty: 1, unitPrice: D(150) },
  { kind: "adjustment", qty: 1, unitPrice: D(-20) },
];

const barber = (productCommissionPct: number | null | undefined) => ({
  commissionType: "COMMISSION" as const,
  commissionPct: D(40),
  chairRent: null,
  productCommissionPct,
});

test("sin % de productos (null/ausente) = EXACTAMENTE lo de hoy", () => {
  const hoy = computeCommission(barber(null), commissionBaseFor(TICKET, POLICY));
  for (const p of [null, undefined]) {
    const r = computeCommissionSplit(barber(p), TICKET, POLICY);
    assert.equal(r.product, null);
    assert.equal(r.base.toString(), hoy.base.toString());
    assert.equal(r.amount.toString(), hoy.amount.toString());
    assert.equal(r.pct?.toString(), "40");
  }
  // ws6-t5 · M1: 320 − 13.62 (su parte de los 20) = 306.38 × 40% = 122.55; la cera no comisiona.
  // La MISMA parte de servicios que con % de productos (antes: 300 × 40% = 120).
  assert.equal(hoy.amount.toNumber(), 122.55);
});

test("con % de productos: cada parte con su %; el descuento se reparte por peso", () => {
  const r = computeCommissionSplit(barber(10), TICKET, POLICY);
  // Bruto 470: servicios 320, productos 150. Descuento 20 → productos 20×150/470 = 6.38, servicios 13.62.
  assert.ok(r.product);
  assert.equal(r.product.base.toNumber(), 143.62);
  assert.equal(r.product.pct.toNumber(), 10);
  assert.equal(r.product.amount.toNumber(), 14.36);
  // Servicios: 306.38 × 40% = 122.55.
  assert.equal(r.base.toNumber(), 450);
  assert.equal(r.amount.toNumber(), 122.55 + 14.36);
  assert.equal(r.pct?.toNumber(), 40);
});

test("productos al mismo % que servicios = la política «Servicios y productos» (salvo centavos)", () => {
  const r = computeCommissionSplit(barber(40), TICKET, POLICY);
  const todo = computeCommission(barber(null), commissionBaseFor(TICKET, { base: "SERVICES_AND_PRODUCTS" }));
  assert.ok(Math.abs(r.amount.toNumber() - todo.amount.toNumber()) <= 0.01);
  assert.equal(todo.amount.toNumber(), 180);
});

test("% de productos 0: guarda el desglose pero no gana por productos", () => {
  const r = computeCommissionSplit(barber(0), TICKET, POLICY);
  assert.ok(r.product);
  assert.equal(r.product.amount.toNumber(), 0);
});

test("ticket de puro producto con descuento: el descuento ya no se come la base de servicios", () => {
  const lines: CommissionLine[] = [
    { kind: "product", qty: 2, unitPrice: D(100) },
    { kind: "adjustment", qty: 1, unitPrice: D(-50) },
  ];
  const r = computeCommissionSplit(barber(10), lines, POLICY);
  assert.equal(r.product?.base.toNumber(), 150);
  assert.equal(r.product?.amount.toNumber(), 15);
  assert.equal(r.amount.toNumber(), 15);
});

test("descuento mayor que todo el ticket: ninguna base negativa", () => {
  const lines: CommissionLine[] = [
    { kind: "service", qty: 1, unitPrice: D(100) },
    { kind: "product", qty: 1, unitPrice: D(100) },
    { kind: "adjustment", qty: 1, unitPrice: D(-300) },
  ];
  const r = computeCommissionSplit(barber(10), lines, POLICY);
  assert.equal(r.amount.toNumber(), 0);
  assert.equal(r.base.toNumber(), 0);
});

test("renta de silla y sueldo ignoran el % de productos (como hoy)", () => {
  for (const commissionType of ["CHAIR_RENT", "SALARY"] as const) {
    const b = { commissionType, commissionPct: null, chairRent: D(3000), productCommissionPct: 10 };
    const r = computeCommissionSplit(b, TICKET, POLICY);
    assert.equal(r.product, null);
    assert.equal(r.amount.toString(), computeCommission(b, commissionBaseFor(TICKET, POLICY)).amount.toString());
  }
});

test("la MISMA cifra: lo devengado de Inicio/Reportes (costoBarberos) = Σ amount con productos", () => {
  const e1 = computeCommissionSplit(barber(10), TICKET, POLICY).amount;
  const e2 = computeCommissionSplit(barber(10), [{ kind: "product", qty: 1, unitPrice: D(99.99) }], POLICY).amount;
  const total = e1.plus(e2);
  const c = costoBarberos({
    entries: new Map([["b1", total]]),
    barbers: [{ id: "b1", commissionType: "COMMISSION", isActive: true, chairRent: null, salary: null }],
    fromDay: "2026-11-01",
    toDay: "2026-12-01",
  });
  assert.equal(c.commission, total.toNumber());
  assert.equal(e2.toNumber(), 10);
});

test("parseProductPctInput: vacío = como hoy; rango 0..100; coma y % aceptados", () => {
  assert.deepEqual(parseProductPctInput(undefined), { ok: true, value: undefined });
  assert.deepEqual(parseProductPctInput(null), { ok: true, value: null });
  assert.deepEqual(parseProductPctInput("  "), { ok: true, value: null });
  assert.deepEqual(parseProductPctInput("10"), { ok: true, value: 10 });
  assert.deepEqual(parseProductPctInput("12,5"), { ok: true, value: 12.5 });
  assert.deepEqual(parseProductPctInput("15 %"), { ok: true, value: 15 });
  assert.deepEqual(parseProductPctInput(0), { ok: true, value: 0 });
  assert.deepEqual(parseProductPctInput("101"), { ok: false, error: "range" });
  assert.deepEqual(parseProductPctInput("-5"), { ok: false, error: "bad" });
  assert.deepEqual(parseProductPctInput("diez"), { ok: false, error: "bad" });
  assert.deepEqual(parseProductPctInput("1.234"), { ok: false, error: "bad" });
  assert.deepEqual(parseProductPctInput({}), { ok: false, error: "bad" });
});
