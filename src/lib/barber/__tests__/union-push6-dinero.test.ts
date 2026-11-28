// ═══════════════════════════════════════════════════════════════════════
// UNIÓN push6 (ws6-t5, 17-nov-2026): comisión por producto (idea 25) +
// tarjeta de regalo (idea 15) + cupón (idea 16) en el MISMO ticket.
//
// Un ticket con servicio + producto + cupón + descuento a mano + propina,
// pagado en parte con tarjeta de regalo. Se arma en el orden de createSale
// (cash.ts: 5c cupón → 6 descuento → 7 totales → 7b tarjeta → 10 comisión)
// y se comprueba: la comisión, Ingresos = Σ subtotal y el efectivo esperado.
//
//   npx tsx --test src/lib/barber/__tests__/union-push6-dinero.test.ts
// ═══════════════════════════════════════════════════════════════════════
import "./_sin-server-only";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Prisma } from "@prisma/client";
import {
  commissionBaseFor,
  computeCommission,
  computeCommissionSplit,
  DEFAULT_COMMISSION_POLICY,
  lineTotal,
  type CommissionLine,
} from "@/lib/barber/commissions";
import { couponDiscountCents, couponLineDescription, isCouponLine } from "@/lib/barber/cupones-core";
import { giftCardPaidCents } from "@/lib/barber/regalo-core";
import { cajaResumen, discountFromItems, ingresosDelResumen, type ResumenTicket } from "@/lib/barber/caja-resumen";
import { costoBarberos, dineroDe } from "@/lib/barber/caja-dinero";
import { indexarAjustes, precioConBarbero } from "@/lib/barber/precio-barbero-core";

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const money = (v: Prisma.Decimal) => v.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
const POLICY = DEFAULT_COMMISSION_POLICY;

type Linea = { kind: "service" | "product" | "adjustment"; serviceId: string | null; description: string; qty: number; unitPrice: Prisma.Decimal };

/**
 * El ticket de la prueba, armado como createSale:
 *   Corte $200 (svc-corte) + Barba $100 (svc-barba) + Cera $150 (producto);
 *   cupón VERANO 20 % SOLO al corte → −$40;
 *   descuento a mano 10 % sobre lo que queda (410) → −$41;
 *   subtotal 369, propina $30 → se debe 399;
 *   tarjeta de regalo paga $250 → el efectivo paga 149.
 */
function cobrar() {
  const built: Linea[] = [
    { kind: "service", serviceId: "svc-corte", description: "Corte", qty: 1, unitPrice: D(200) },
    { kind: "service", serviceId: "svc-barba", description: "Barba", qty: 1, unitPrice: D(100) },
    { kind: "product", serviceId: null, description: "Cera", qty: 1, unitPrice: D(150) },
  ];
  // 5c. Cupón: solo servicios elegibles, antes del descuento a mano.
  const { discountCents } = couponDiscountCents(
    { kind: "PERCENT", value: 20, serviceIds: ["svc-corte"] },
    built.filter((b) => b.kind === "service").map((b) => ({ serviceId: b.serviceId, cents: Math.round(lineTotal(b).times(100).toNumber()) })),
  );
  const coupon = D(discountCents).div(100);
  built.push({ kind: "adjustment", serviceId: null, description: couponLineDescription("VERANO"), qty: 1, unitPrice: coupon.negated() });
  // 6. Descuento a mano en % sobre lo que queda.
  const gross = built.reduce((a, b) => a.plus(lineTotal(b)), D(0));
  const manual = money(gross.times(10).div(100));
  built.push({ kind: "adjustment", serviceId: null, description: "Descuento", qty: 1, unitPrice: manual.negated() });
  // 7 / 7b. Totales y tarjeta de regalo.
  const subtotal = money(built.reduce((a, b) => a.plus(lineTotal(b)), D(0)));
  const tip = D(30);
  const due = money(subtotal.plus(tip));
  const gift = D(250);
  const total = money(due.minus(gift));
  // 10. Comisión: las mismas líneas que arma cash.ts (cupón marcado servicesOnly).
  const commissionLines: CommissionLine[] = built.map((b) => ({
    kind: b.kind,
    qty: b.qty,
    unitPrice: b.unitPrice,
    servicesOnly: b.kind === "adjustment" && isCouponLine(b.description),
  }));
  return { built, coupon, manual, subtotal, tip, total, gift, commissionLines };
}

const barbero = (productCommissionPct: number | null) => ({
  commissionType: "COMMISSION" as const,
  commissionPct: D(40),
  chairRent: null,
  productCommissionPct,
});

test("el ticket: cupón $40 solo al corte, descuento $41, subtotal $369, la tarjeta paga $250 y el efectivo $149", () => {
  const t = cobrar();
  assert.equal(t.coupon.toNumber(), 40);
  assert.equal(t.manual.toNumber(), 41);
  assert.equal(t.subtotal.toNumber(), 369);
  assert.equal(t.total.toNumber(), 149);
  // La fórmula de regalo-core lee la tarjeta del ticket ya guardado: subtotal + propina − total.
  assert.equal(
    giftCardPaidCents({ kind: "sale", cancelled: false, subtotal: t.subtotal.toNumber(), tip: t.tip.toNumber(), total: t.total.toNumber() }),
    25000,
  );
  // Descuentos del ticket (corte, Inicio, Reportes) = cupón + a mano.
  assert.equal(discountFromItems(t.built).toNumber(), 81);
});

test("comisión con % de productos: el cupón baja SOLO servicios; el descuento a mano se reparte por peso; la tarjeta no cambia nada", () => {
  const t = cobrar();
  const r = computeCommissionSplit(barbero(10), t.commissionLines, POLICY);
  // Servicios 300 − cupón 40 = 260; productos 150. Descuento 41 por peso (260:150 de 410):
  // productos 41 × 150/410 = 15 → base 135; servicios 260 − 26 = 234.
  assert.ok(r.product);
  assert.equal(r.product.base.toNumber(), 135);
  assert.equal(r.product.amount.toNumber(), 13.5);
  assert.equal(r.amount.toNumber(), 93.6 + 13.5); // 234 × 40 % + 135 × 10 %
  // Las dos bases juntas = el subtotal: ni la propina ni la tarjeta entran.
  assert.equal(r.base.toNumber(), t.subtotal.toNumber());
  // Sin la marca del cupón el reparto por peso le quitaría $27 a la base de productos (se le cobraría al cupón).
  const sinMarca = computeCommissionSplit(barbero(10), t.commissionLines.map((l) => ({ ...l, servicesOnly: false })), POLICY);
  assert.equal(sinMarca.product?.base.toNumber(), 123);
  assert.notEqual(sinMarca.amount.toNumber(), r.amount.toNumber());
});

test("comisión sin % de productos: el cupón sale de servicios y el descuento a mano se reparte por peso, igual que con % (ws6-t5 · M1)", () => {
  const t = cobrar();
  const hoy = computeCommission(barbero(null), commissionBaseFor(t.commissionLines, POLICY));
  const r = computeCommissionSplit(barbero(null), t.commissionLines, POLICY);
  assert.equal(r.product, null);
  // Decisión de Rafael (28-nov): la misma base de servicios que con % de productos.
  // 300 − 40 − 26 (su parte de los 41) = 234 × 40 % = 93.60; la cera no comisiona.
  // Antes: 300 − 40 − 41 = 219 (todo el descuento al barbero).
  assert.equal(r.base.toNumber(), 234);
  assert.equal(r.amount.toNumber(), 93.6);
  assert.equal(r.amount.toString(), hoy.amount.toString());
});

test("caja: Ingresos = Σ subtotal, efectivo esperado y lo devengado cuadran con la tarjeta vendida y usada en el mismo turno", () => {
  const t = cobrar();
  const tickets: ResumenTicket[] = [
    // La tarjeta de $250 se vendió en efectivo en el turno: entra al cajón, no es venta.
    { paymentMethod: "CASH", subtotal: 0, tip: 0, total: 250, cancelled: false, kind: "giftcard", barberId: null },
    {
      paymentMethod: "CASH",
      subtotal: t.subtotal.toNumber(),
      tip: t.tip.toNumber(),
      total: t.total.toNumber(),
      cancelled: false,
      kind: "sale",
      barberId: "b1",
      barberName: "Juan",
      items: t.built.map((b) => ({ description: b.description, qty: b.qty, unitPrice: b.unitPrice.toNumber() })),
    },
  ];
  const r = cajaResumen({ openingAmount: 500, tickets, movements: [] });
  // Cajón: fondo 500 + tarjeta vendida 250 + lo que pagó el efectivo 149.
  assert.equal(r.expectedCash, 899);
  assert.equal(r.esperado.cashGiftCardsIncluded, 250);
  assert.equal(r.esperado.cashTipsIncluded, 30);
  // Ingresos = Σ subtotal = 369 (la tarjeta vendida fuera, la usada dentro).
  assert.equal(ingresosDelResumen(r), 369);
  assert.deepEqual(r.giftCards, { sold: { count: 1, total: 250 }, redeemed: { count: 1, total: 250 } });
  assert.equal(r.discounts, 81);
  // Lo devengado (Inicio/Reportes) = Σ amount de la entrada de comisión, con productos.
  const entrada = computeCommissionSplit(barbero(10), t.commissionLines, POLICY).amount;
  const costo = costoBarberos({
    entries: new Map([["b1", entrada]]),
    barbers: [{ id: "b1", commissionType: "COMMISSION", isActive: true, chairRent: null, salary: null }],
    fromDay: "2026-11-01",
    toDay: "2026-12-01",
  });
  assert.equal(costo.commission, 107.1);
  const d = dineroDe(r, new Map(), costo);
  assert.equal(d.income, 369);
  assert.equal(d.charged, 399); // 250 + 149: el dinero que entró
  assert.equal(d.profit, 369 - 107.1);
});

// ── PARTE 2: + precio por barbero (idea 9) ──────────────────────────────

/**
 * Lalo cobra el Corte a $250 (catálogo $200); la Barba no tiene ajuste ($100).
 * Ticket como createSale con Lalo atendiendo:
 *   Corte $250 (precio de Lalo) + Barba $100 + Cera $150 (producto);
 *   cupón VERANO 20 % solo al corte → −$50 (sobre el precio de Lalo, no −$40);
 *   descuento a mano 10 % sobre lo que queda (450) → −$45;
 *   subtotal 405, propina $30 → se debe 435; tarjeta de regalo paga $250; efectivo $185.
 */
function cobrarConLalo() {
  const ajustes = indexarAjustes([{ serviceId: "svc-corte", barberId: "lalo", price: 250, durationMin: null }]);
  const catalogo = [
    { id: "svc-corte", name: "Corte", price: D(200) },
    { id: "svc-barba", name: "Barba", price: D(100) },
  ];
  // Las líneas de servicio que no vienen congeladas se cobran a lo que cobra quien atiende (createSale).
  const built: Linea[] = catalogo.map((s) => ({
    kind: "service" as const,
    serviceId: s.id,
    description: s.name,
    qty: 1,
    unitPrice: D(precioConBarbero(s, "lalo", ajustes) as Prisma.Decimal | number),
  }));
  built.push({ kind: "product", serviceId: null, description: "Cera", qty: 1, unitPrice: D(150) });
  const { discountCents } = couponDiscountCents(
    { kind: "PERCENT", value: 20, serviceIds: ["svc-corte"] },
    built.filter((b) => b.kind === "service").map((b) => ({ serviceId: b.serviceId, cents: Math.round(lineTotal(b).times(100).toNumber()) })),
  );
  const coupon = D(discountCents).div(100);
  built.push({ kind: "adjustment", serviceId: null, description: couponLineDescription("VERANO"), qty: 1, unitPrice: coupon.negated() });
  const gross = built.reduce((a, b) => a.plus(lineTotal(b)), D(0));
  const manual = money(gross.times(10).div(100));
  built.push({ kind: "adjustment", serviceId: null, description: "Descuento", qty: 1, unitPrice: manual.negated() });
  const subtotal = money(built.reduce((a, b) => a.plus(lineTotal(b)), D(0)));
  const tip = D(30);
  const total = money(subtotal.plus(tip).minus(D(250)));
  const commissionLines: CommissionLine[] = built.map((b) => ({
    kind: b.kind,
    qty: b.qty,
    unitPrice: b.unitPrice,
    servicesOnly: b.kind === "adjustment" && isCouponLine(b.description),
  }));
  return { ajustes, catalogo, built, coupon, manual, subtotal, tip, total, commissionLines };
}

test("parte 2 · precio de barbero: el corte se cobra a $250 y el cupón descuenta sobre ESE precio ($50, no $40)", () => {
  const t = cobrarConLalo();
  assert.equal(t.built[0].unitPrice.toNumber(), 250);
  assert.equal(t.built[1].unitPrice.toNumber(), 100, "sin ajuste: el del catálogo");
  assert.equal(t.coupon.toNumber(), 50);
  assert.equal(t.manual.toNumber(), 45);
  assert.equal(t.subtotal.toNumber(), 405);
  assert.equal(t.total.toNumber(), 185);
  // Con «cualquiera» (o sin ajustes) sigue siendo el catálogo: nadie ve cambio sin el SQL.
  assert.equal(Number(precioConBarbero(t.catalogo[0], null, t.ajustes)), 200);
  assert.equal(Number(precioConBarbero(t.catalogo[0], "lalo", indexarAjustes([]))), 200);
});

test("parte 2 · comisión 40 % / 10 % con precio de barbero + producto + cupón + descuento + tarjeta", () => {
  const t = cobrarConLalo();
  const r = computeCommissionSplit(barbero(10), t.commissionLines, POLICY);
  // Servicios 350 − cupón 50 = 300; productos 150. Descuento 45 por peso (300:150): productos −15, servicios −30.
  assert.ok(r.product);
  assert.equal(r.product.base.toNumber(), 135);
  assert.equal(r.product.amount.toNumber(), 13.5);
  assert.equal(r.amount.toNumber(), 108 + 13.5); // 270 × 40 % + 135 × 10 %
  assert.equal(r.base.toNumber(), t.subtotal.toNumber(), "las dos bases = el subtotal; ni propina ni tarjeta");
  // Sin % de productos, la misma base de servicios (ws6-t5 · M1): 270 × 40 % = 108 (antes 255 → 102).
  assert.equal(computeCommissionSplit(barbero(null), t.commissionLines, POLICY).amount.toNumber(), 108);
});

test("parte 2 · caja: Ingresos = Σ subtotal y efectivo esperado con precio de barbero, tarjeta vendida y usada", () => {
  const t = cobrarConLalo();
  const tickets: ResumenTicket[] = [
    { paymentMethod: "CASH", subtotal: 0, tip: 0, total: 250, cancelled: false, kind: "giftcard", barberId: null },
    {
      paymentMethod: "CASH",
      subtotal: t.subtotal.toNumber(),
      tip: t.tip.toNumber(),
      total: t.total.toNumber(),
      cancelled: false,
      kind: "sale",
      barberId: "lalo",
      barberName: "Lalo",
      items: t.built.map((b) => ({ description: b.description, qty: b.qty, unitPrice: b.unitPrice.toNumber() })),
    },
  ];
  const r = cajaResumen({ openingAmount: 500, tickets, movements: [] });
  assert.equal(r.expectedCash, 935); // 500 + 250 + 185
  assert.equal(r.esperado.cashGiftCardsIncluded, 250);
  assert.equal(r.esperado.cashTipsIncluded, 30);
  assert.equal(ingresosDelResumen(r), 405);
  const sumaSubtotal = tickets.filter((x) => !x.cancelled).reduce((a, x) => a + Number(x.subtotal), 0);
  assert.equal(ingresosDelResumen(r), sumaSubtotal);
  assert.equal(r.discounts, 95);
  assert.deepEqual(r.giftCards, { sold: { count: 1, total: 250 }, redeemed: { count: 1, total: 250 } });
  const entrada = computeCommissionSplit(barbero(10), t.commissionLines, POLICY).amount;
  const costo = costoBarberos({
    entries: new Map([["lalo", entrada]]),
    barbers: [{ id: "lalo", commissionType: "COMMISSION", isActive: true, chairRent: null, salary: null }],
    fromDay: "2026-11-01",
    toDay: "2026-12-01",
  });
  assert.equal(costo.commission, 121.5);
  const d = dineroDe(r, new Map(), costo);
  assert.equal(d.income, 405);
  assert.equal(d.charged, 435);
  assert.equal(d.profit, 405 - 121.5);
});

test("parte 2 · la reserva y la vista previa del cupón usan el precio del barbero; la respuesta descuenta del total con grupo", () => {
  const booking = readFileSync(path.join(__dirname, "..", "booking.ts"), "utf8");
  assert.match(booking, /cents: Math\.round\(Number\(precioConBarbero\(s, assignedBarberId, ajustes\)\) \* 100\)/);
  assert.match(booking, /totalAfter: Math\.round\(\(totalConGrupo - created\.coupon\.discount\) \* 100\) \/ 100/);
  const cupones = readFileSync(path.join(__dirname, "..", "cupones.ts"), "utf8");
  assert.match(cupones, /cents: Math\.round\(toNum\(precioConBarbero\(s, barberId, ajustes\)\) \* 100\)/);
  assert.match(cupones, /cargarAjustes\(prisma, barbershopId, \{ serviceIds: ids, barberIds: \[barberId\] \}\)/);
});

test("cash.ts marca el cupón como servicesOnly al armar las líneas de comisión", () => {
  const src = readFileSync(path.join(__dirname, "..", "cash.ts"), "utf8");
  assert.match(src, /servicesOnly: b\.kind === "adjustment" && isCouponLine\(b\.description\)/);
});
