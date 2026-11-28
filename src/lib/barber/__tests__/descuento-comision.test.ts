// ws6-t5 · M1 (Grave 4 de la revisión completa, decisión de Rafael 28-nov-2026):
// ¿a quién le pega el descuento del ticket?
//
//   · «Sobre el precio final» (por defecto): comisión sobre lo cobrado; con
//     servicio y producto el descuento se reparte por el peso de lo cobrado.
//     Corte $200 + cera $300 con −$100 → base del corte $160.
//   · «No afecta al barbero»: comisión sobre el precio sin descuento.
//   · El cupón (servicesOnly) sigue cayendo entero sobre servicios.
//   · Con y sin % de productos, la MISMA base de servicios.
//
// Antes (contraprueba): sin % de productos, todo el descuento caía en el
// corte (base $100); con % de productos, por peso (base $160). Dos reglas.
//
//   npx tsx --test src/lib/barber/__tests__/descuento-comision.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import {
  commissionBaseFor,
  computeCommissionSplit,
  DEFAULT_COMMISSION_POLICY,
  ticketDiscountFromItems,
  type CommissionLine,
} from "../commissions";
import {
  discountLineDescription,
  parseDiscountCommissionMode,
  ticketDiscountModeOf,
  clientFacingLine,
} from "../descuento-comision-core";
import { normalizeSaleDraftPayload } from "../sale-drafts-core";
import { getBarberDict } from "@/i18n/dictionaries/barber";
import { makeBarberT } from "../i18n";
import { depositLineDescription } from "../memberships-core";
import type { Dictionary } from "@/i18n/t";
import { entryDiscountText } from "@/components/barber/commissions/entry-discount-text";

const D = (v: number) => new Prisma.Decimal(v);
const POLICY = DEFAULT_COMMISSION_POLICY;
const barber = (productCommissionPct: number | null) => ({
  commissionType: "COMMISSION" as const,
  commissionPct: D(50),
  chairRent: null,
  productCommissionPct,
});

const corte = (p = 200): CommissionLine => ({ kind: "service", qty: 1, unitPrice: D(p) });
const cera = (p = 300): CommissionLine => ({ kind: "product", qty: 1, unitPrice: D(p) });
const final = (n: number): CommissionLine => ({ kind: "adjustment", qty: 1, unitPrice: D(-n) });
const absorbe = (n: number): CommissionLine => ({ kind: "adjustment", qty: 1, unitPrice: D(-n), shopAbsorbs: true });
const cupon = (n: number): CommissionLine => ({ kind: "adjustment", qty: 1, unitPrice: D(-n), servicesOnly: true });

test("«Sobre el precio final»: corte $200 + cera $300 con −$100 → base del corte $160, comisión $80", () => {
  const lines = [corte(), cera(), final(100)];
  assert.equal(commissionBaseFor(lines, POLICY).toFixed(2), "160.00");
  const r = computeCommissionSplit(barber(null), lines, POLICY);
  assert.equal(r.product, null);
  assert.equal(r.amount.toFixed(2), "80.00");
  // Contraprueba: la regla vieja (todo el descuento al corte) daba base 100 / $50.
  assert.notEqual(r.base.toFixed(2), "100.00");
});

test("ticket solo de corte $100 − $50 sigue dando base $50", () => {
  const lines = [corte(100), final(50)];
  assert.equal(commissionBaseFor(lines, POLICY).toFixed(2), "50.00");
  assert.equal(computeCommissionSplit(barber(null), lines, POLICY).amount.toFixed(2), "25.00");
  assert.equal(computeCommissionSplit(barber(10), lines, POLICY).base.toFixed(2), "50.00");
});

test("con y sin % de productos: la MISMA base de servicios con la misma opción", () => {
  const casos: CommissionLine[][] = [
    [corte(), cera(), final(100)],
    [corte(), cera(), absorbe(100)],
    [corte(), cera(), cupon(50), final(100)],
    [corte(180), corte(140), cera(150), final(20)],
    [corte(), cera(), final(250)],
  ];
  for (const lines of casos) {
    const sin = computeCommissionSplit(barber(null), lines, POLICY);
    for (const pct of [0, 10, 50]) {
      const con = computeCommissionSplit(barber(pct), lines, POLICY);
      assert.ok(con.product);
      const servicios = con.base.minus(con.product.base);
      assert.equal(servicios.toFixed(2), sin.base.toFixed(2), `servicios iguales con ${pct}% de productos`);
      assert.equal(con.amount.minus(con.product.amount).toFixed(2), sin.amount.toFixed(2));
    }
  }
});

test("«No afecta al barbero»: comisión sobre el precio sin descuento (corte $200 → $100)", () => {
  const lines = [corte(), cera(), absorbe(100)];
  assert.equal(commissionBaseFor(lines, POLICY).toFixed(2), "200.00");
  const sin = computeCommissionSplit(barber(null), lines, POLICY);
  assert.equal(sin.amount.toFixed(2), "100.00");
  const con = computeCommissionSplit(barber(10), lines, POLICY);
  assert.equal(con.product?.base.toFixed(2), "300.00", "la cera tampoco baja");
  assert.equal(con.amount.toFixed(2), "130.00");
  // Solo corte: tampoco baja.
  assert.equal(commissionBaseFor([corte(100), absorbe(50)], POLICY).toFixed(2), "100.00");
  // «Servicios y productos»: todo lo vendido sin el descuento.
  assert.equal(commissionBaseFor(lines, { base: "SERVICES_AND_PRODUCTS" }).toFixed(2), "500.00");
});

test("el cupón sigue cayendo entero en servicios; el descuento se reparte sobre lo que queda", () => {
  assert.equal(commissionBaseFor([corte(), cera(), cupon(50)], POLICY).toFixed(2), "150.00");
  // Cobrado: servicios 150, productos 300 → del −$90, 30 al corte y 60 a la cera.
  assert.equal(commissionBaseFor([corte(), cera(), cupon(50), final(90)], POLICY).toFixed(2), "120.00");
});

test("un corte cubierto (cobrado en $0) no absorbe descuento: sigue comisionando su precio normal", () => {
  const cubierto: CommissionLine = { kind: "service", qty: 1, unitPrice: D(200), chargedUnitPrice: 0 };
  assert.equal(commissionBaseFor([cubierto, cera(), final(100)], POLICY).toFixed(2), "200.00");
  const con = computeCommissionSplit(barber(10), [cubierto, cera(), final(100)], POLICY);
  assert.equal(con.product?.base.toFixed(2), "200.00", "todo el descuento cae en la cera, lo único cobrado");
});

test("nunca negativa y sin productos el descuento cae completo en el servicio", () => {
  assert.equal(commissionBaseFor([corte(100), final(150)], POLICY).toFixed(2), "0.00");
  assert.equal(commissionBaseFor([corte(), cera(), final(500)], POLICY).toFixed(2), "0.00");
});

test("la opción vive en el texto de la línea; «Descuento» de antes = LEGACY", () => {
  assert.equal(discountLineDescription("FINAL_PRICE"), "Descuento · sobre el precio final");
  assert.equal(discountLineDescription("SHOP_ABSORBS"), "Descuento · no afecta al barbero");
  assert.equal(ticketDiscountModeOf("Descuento"), "LEGACY");
  assert.equal(ticketDiscountModeOf("Descuento · sobre el precio final"), "FINAL_PRICE");
  assert.equal(ticketDiscountModeOf("Descuento · no afecta al barbero"), "SHOP_ABSORBS");
  assert.equal(ticketDiscountModeOf("Cupón · VERANO"), null);
  assert.equal(ticketDiscountModeOf("Corte · Descuento (lealtad · 5 estrellas)"), null);
  assert.equal(parseDiscountCommissionMode(undefined), "FINAL_PRICE");
  assert.equal(parseDiscountCommissionMode(null), "FINAL_PRICE");
  assert.equal(parseDiscountCommissionMode("SHOP_ABSORBS"), "SHOP_ABSORBS");
  assert.equal(parseDiscountCommissionMode("otra"), null);
});

const item = (description: string, unitPrice: number, kind: "service" | "product" | null = null) => ({
  description,
  qty: 1,
  unitPrice,
  serviceId: kind === "service" ? "s1" : null,
  productId: kind === "product" ? "p1" : null,
});

test("desglose del ticket cobrado: «descuento −$100 (parte del servicio −$40)»", () => {
  const f = ticketDiscountFromItems([item("Corte", 200, "service"), item("Cera", 300, "product"), item("Descuento · sobre el precio final", -100)], { productPct: false });
  assert.deepEqual(f, { mode: "FINAL_PRICE", amount: 100, serviceShare: 40 });
  const s = ticketDiscountFromItems([item("Corte", 200, "service"), item("Cera", 300, "product"), item("Descuento · no afecta al barbero", -100)], { productPct: false });
  assert.deepEqual(s, { mode: "SHOP_ABSORBS", amount: 100, serviceShare: 0 });
  assert.equal(ticketDiscountFromItems([item("Corte", 200, "service")], { productPct: false }), null);
  // El anticipo no es descuento ni pesa.
  const dep = ticketDiscountFromItems([item("Corte", 200, "service"), item("Descuento · sobre el precio final", -20), item(depositLineDescription("16-nov"), -50)], { productPct: false });
  assert.equal(dep?.amount, 20);
});

test("r1 m5 · «Servicios y productos» sin % de productos: el desglose dice lo que bajó la base (−$100, no −$40)", () => {
  const SP = { base: "SERVICES_AND_PRODUCTS" as const };
  const lineas = [item("Corte", 200, "service"), item("Cera", 300, "product"), item("Descuento · sobre el precio final", -100)];
  const d = ticketDiscountFromItems(lineas, { productPct: false, policy: SP });
  assert.deepEqual(d, { mode: "FINAL_PRICE", amount: 100, serviceShare: 100 });
  // Cuadra con la base real del cobro: 200 + 300 − 100 = 400 = 500 − serviceShare.
  const base = commissionBaseFor(
    [
      { kind: "service", qty: 1, unitPrice: D(200) },
      { kind: "product", qty: 1, unitPrice: D(300) },
      { kind: "adjustment", qty: 1, unitPrice: D(-100) },
    ],
    SP,
  );
  assert.equal(base.toNumber(), 500 - d!.serviceShare);
  // Contraprueba: sin pasar la política (lo de antes) decía −$40.
  assert.equal(ticketDiscountFromItems(lineas, { productPct: false })?.serviceShare, 40);
  // Con «Solo servicios» sigue por peso, y con % de productos también.
  assert.equal(ticketDiscountFromItems(lineas, { productPct: false, policy: POLICY })?.serviceShare, 40);
  assert.equal(ticketDiscountFromItems(lineas, { productPct: true, policy: SP })?.serviceShare, 40);
  // «No afecta al barbero» no baja nada con ninguna política.
  const shop = [item("Corte", 200, "service"), item("Cera", 300, "product"), item("Descuento · no afecta al barbero", -100)];
  assert.equal(ticketDiscountFromItems(shop, { productPct: false, policy: SP })?.serviceShare, 0);
  // Y el detalle se lo pasa: getCommissionEntries lee la política.
  const src = readFileSync(join(__dirname, "../commissions.ts"), "utf8");
  assert.match(src, /ticketDiscountFromItems\(e\.sale\.items, \{ productPct: productPcts\.has\(e\.id\), policy \}\)/);
});

test("las comisiones guardadas NO se recalculan: el «Descuento» de antes se explica con la regla con que se guardó", () => {
  const legacy = [item("Corte", 200, "service"), item("Cera", 300, "product"), item("Descuento", -100)];
  assert.deepEqual(ticketDiscountFromItems(legacy, { productPct: false }), { mode: "LEGACY", amount: 100, serviceShare: 100 });
  assert.deepEqual(ticketDiscountFromItems(legacy, { productPct: true }), { mode: "LEGACY", amount: 100, serviceShare: 40 });
  // Y nada en commissions.ts relee o reescribe base/amount de entradas guardadas.
  const src = readFileSync(join(__dirname, "../commissions.ts"), "utf8");
  assert.doesNotMatch(src, /barberCommissionEntry\.update(Many)?\(\{[^}]*data: \{[^}]*(base|amount):/s);
});

test("textos del detalle y del recibo (es/en) y del ticket", () => {
  for (const locale of ["es", "en"]) {
    const t = makeBarberT((getBarberDict(locale).barber as Dictionary).caja as Dictionary);
    const a = entryDiscountText({ mode: "FINAL_PRICE", amount: 100, serviceShare: 40 }, t);
    assert.match(a, /100\.00/);
    assert.match(a, /40\.00/);
    const b = entryDiscountText({ mode: "SHOP_ABSORBS", amount: 100, serviceShare: 0 }, t);
    assert.match(b, locale === "es" ? /no afecta al barbero/ : /doesn't affect the barber/);
    for (const k of ["discountCommission", "discountCommissionFINAL_PRICE", "discountCommissionSHOP_ABSORBS", "discountCommissionHintFINAL_PRICE", "discountCommissionHintSHOP_ABSORBS"]) {
      assert.notEqual(t(`ticket.${k}`), `ticket.${k}`, `${locale}: falta ticket.${k}`);
    }
  }
  assert.equal(entryDiscountText({ mode: "FINAL_PRICE", amount: 100, serviceShare: 40 }, makeBarberT((getBarberDict("es").barber as Dictionary).caja as Dictionary)), "Descuento del ticket: −$100.00 (parte del servicio −$40.00)");
});

test("la nota «Por cobrar» recuerda «No afecta al barbero» (y nada más)", () => {
  const base = { items: [{ kind: "service", id: "s1", qty: 1 }], discount: "50" };
  assert.equal(normalizeSaleDraftPayload({ ...base, discountCommission: "SHOP_ABSORBS" }).discountCommission, "SHOP_ABSORBS");
  assert.equal("discountCommission" in normalizeSaleDraftPayload(base), false, "por defecto no se escribe");
  assert.equal("discountCommission" in normalizeSaleDraftPayload({ items: base.items, discountCommission: "SHOP_ABSORBS" }), false, "sin descuento no aplica");
  assert.equal("discountCommission" in normalizeSaleDraftPayload({ ...base, discountCommission: "x" }), false);
});

test("el ticket pregunta la opción y la manda al cobrar y a la nota", () => {
  const src = readFileSync(join(__dirname, "../../../components/barber/cash/ticket-modal.tsx"), "utf8");
  assert.match(src, /data-descuento-comision/);
  assert.match(src, /discountCommission: totals\.discount > 0 && checkout\.features\.commissions \? discountCommission : null/);
  assert.match(src, /discountCommission: totals\.discount > 0 && discountCommission === "SHOP_ABSORBS"/);
});

test("r1 m2 · el cliente (portal «Mis pagos») ve «Descuento» a secas, traducido; nunca la opción de comisión", () => {
  for (const d of ["Descuento · no afecta al barbero", "Descuento · sobre el precio final", "Descuento"]) {
    assert.deepEqual(clientFacingLine({ description: d, qty: 1, unitPrice: -100 }), { description: "Descuento", qty: 1, unitPrice: -100, discount: true });
  }
  const corte = { description: "Corte", qty: 1, unitPrice: 200 };
  assert.equal(clientFacingLine(corte), corte, "las demás líneas, iguales");
  assert.equal(clientFacingLine({ description: "Cupón · VERANO", qty: 1, unitPrice: -20 }).description, "Cupón · VERANO");
  const es = getBarberDict("es").barber as Dictionary;
  const en = getBarberDict("en").barber as Dictionary;
  const pagos = (d: Dictionary) => ((d.reserva as Dictionary).portal as Dictionary).pagos as Dictionary;
  assert.equal(pagos(es).descuento, "Descuento");
  assert.equal(pagos(en).descuento, "Discount");
  const raiz = join(__dirname, "../../../..");
  const portal = readFileSync(join(raiz, "src/lib/barber/client-portal.ts"), "utf8");
  assert.match(portal, /clientFacingLine\(\{/);
  const pantalla = readFileSync(join(raiz, "src/components/barber/portal/portal-client.tsx"), "utf8");
  assert.match(pantalla, /it\.discount \? t\("barber\.reserva\.portal\.pagos\.descuento"\) : it\.description/);
});
