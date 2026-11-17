// ═══════════════════════════════════════════════════════════════════════
// CUPONES (ws6-t1 regalo, idea 16, 17-nov-2026). Sin base: núcleo puro, el
// cupón dentro de la caja (descuento, corte, Inicio, Reportes) junto con
// anticipo, propina, tarjeta de regalo y cancelación, y la parte
// transaccional (tope, 1 por cliente, apartar, cobrar, soltar) con un doble.
//
//   npx tsx --test src/lib/barber/__tests__/cupones.test.ts
// ═══════════════════════════════════════════════════════════════════════
import "./_sin-server-only";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import {
  couponBlocker,
  couponDiscountCents,
  couponLineDescription,
  couponReport,
  couponState,
  couponValueLabel,
  isCouponLine,
  normalizeCouponCode,
  validateCouponInput,
} from "@/lib/barber/cupones-core";
import { cajaResumen, discountFromItems, ingresosDelResumen, type ResumenTicket } from "@/lib/barber/caja-resumen";
import { dineroDe } from "@/lib/barber/caja-dinero";
import {
  countCouponUsesTx,
  phone10,
  planCouponForSaleTx,
  recordCouponUseTx,
  releaseCouponOfSaleTx,
  reserveCouponForBookingTx,
  resetCouponsReadyCache,
  type CouponDb,
} from "@/lib/barber/cupones-tx";
import { BarberCajaError } from "@/lib/barber/commissions";
import { hasBarberPermission } from "@/lib/barber/permissions";
import { couponCentsOf } from "@/components/barber/cash/ticket-cupon";

const NOW = new Date("2026-11-17T18:00:00Z");

// ── Núcleo ───────────────────────────────────────────────────────────────

test("código: mayúsculas, sin espacios, 3 a 20 de letras, números o guion", () => {
  assert.equal(normalizeCouponCode(" verano-10 "), "VERANO-10");
  assert.equal(normalizeCouponCode("BF 2026"), "BF2026");
  assert.equal(normalizeCouponCode("ab"), null);
  assert.equal(normalizeCouponCode("-ABC"), null);
  assert.equal(normalizeCouponCode("ÑANDU"), null);
  assert.equal(normalizeCouponCode("A".repeat(21)), null);
  assert.ok(isCouponLine(couponLineDescription("VERANO-10")));
});

test("descuento: % o $ solo sobre los servicios a los que aplica; nunca más que eso", () => {
  const lines = [
    { serviceId: "corte", cents: 20000 },
    { serviceId: "barba", cents: 10000 },
    { serviceId: null, cents: 15000 }, // producto
  ];
  assert.deepEqual(couponDiscountCents({ kind: "PERCENT", value: 10, serviceIds: [] }, lines), { eligibleCents: 30000, discountCents: 3000 });
  assert.deepEqual(couponDiscountCents({ kind: "PERCENT", value: 50, serviceIds: ["barba"] }, lines), { eligibleCents: 10000, discountCents: 5000 });
  assert.deepEqual(couponDiscountCents({ kind: "AMOUNT", value: 500, serviceIds: ["barba"] }, lines), { eligibleCents: 10000, discountCents: 10000 });
  assert.deepEqual(couponDiscountCents({ kind: "AMOUNT", value: 50, serviceIds: ["tinte"] }, lines), { eligibleCents: 0, discountCents: 0 });
  // Una línea cubierta (membresía, lealtad: $0) no da descuento.
  assert.equal(couponDiscountCents({ kind: "PERCENT", value: 100, serviceIds: [] }, [{ serviceId: "corte", cents: 0 }]).discountCents, 0);
  assert.equal(couponValueLabel("PERCENT", 15), "15%");
  assert.equal(couponValueLabel("AMOUNT", 50), "$50");
});

test("estado y bloqueo: pausado, programado, vencido (fin exclusivo), agotado, 1 por cliente, no aplica", () => {
  const base = { isActive: true, startsAt: null, endsAt: null, maxUses: null, onePerClient: true };
  const b = (p: Partial<typeof base>, extra: Partial<{ uses: number; clientUses: number; hasClient: boolean; eligibleCents: number }> = {}) =>
    couponBlocker({ coupon: { ...base, ...p }, uses: 0, clientUses: 0, hasClient: true, eligibleCents: 100, now: NOW, ...extra });
  assert.equal(b({}), null);
  assert.equal(couponBlocker({ coupon: null, uses: 0, clientUses: 0, hasClient: true, eligibleCents: 100 }), "COUPON_NOT_FOUND");
  assert.equal(b({ isActive: false }), "COUPON_INACTIVE");
  assert.equal(b({ startsAt: "2026-11-18T06:00:00Z" } as never), "COUPON_NOT_STARTED");
  assert.equal(b({ endsAt: NOW } as never), "COUPON_EXPIRED");
  assert.equal(b({ maxUses: 3 } as never, { uses: 3 }), "COUPON_EXHAUSTED");
  assert.equal(b({ maxUses: 3 } as never, { uses: 2 }), null);
  assert.equal(b({}, { clientUses: 1 }), "COUPON_ALREADY_USED");
  assert.equal(b({ onePerClient: false }, { clientUses: 4 }), null);
  assert.equal(b({}, { hasClient: false }), "COUPON_NEEDS_CLIENT");
  assert.equal(b({}, { eligibleCents: 0 }), "COUPON_NOT_APPLICABLE");
  assert.equal(couponState({ ...base, maxUses: 1 }, 1, NOW), "exhausted");
});

test("formulario: valida % ≤ 100, $ ≤ 50,000, fechas en orden y usos enteros", () => {
  const ok = validateCouponInput({ code: "buen-fin", kind: "PERCENT", value: "15", startsOn: "2026-11-13", endsOn: "2026-11-17", maxUses: "100", serviceIds: ["a", "a", "b"] });
  assert.equal(ok.ok, true);
  assert.equal(ok.value!.code, "BUEN-FIN");
  assert.deepEqual(ok.value!.serviceIds, ["a", "b"]);
  assert.equal(ok.value!.onePerClient, true, "por defecto, 1 por cliente");
  assert.equal(validateCouponInput({ code: "X1X", kind: "PERCENT", value: "101" }).ok, false);
  assert.equal(validateCouponInput({ code: "X1X", kind: "AMOUNT", value: "50000.01" }).ok, false);
  assert.equal(validateCouponInput({ code: "X1X", kind: "AMOUNT", value: "50", startsOn: "2026-12-02", endsOn: "2026-12-01" }).ok, false);
  assert.equal(validateCouponInput({ code: "X1X", kind: "AMOUNT", value: "50", maxUses: "1.5" }).ok, false);
  assert.equal(validateCouponInput({ code: "X1X", kind: "OTRO", value: "50" }).ok, false);
});

test("permisos: crear cupones es del dueño y el encargado; Recepción solo los aplica al cobrar", () => {
  assert.equal(hasBarberPermission({ role: "OWNER" }, "coupons.manage"), true);
  assert.equal(hasBarberPermission({ role: "MANAGER" }, "coupons.manage"), true);
  assert.equal(hasBarberPermission({ role: "RECEPTION" }, "coupons.manage"), false);
  assert.equal(hasBarberPermission({ role: "RECEPTION" }, "cash.manage"), true);
  assert.equal(hasBarberPermission({ role: "BARBER" }, "coupons.manage"), false);
});

test("Caja calcula el mismo descuento que el servidor (con tope en lo que queda tras canjes)", () => {
  const pick = { code: "X", kind: "PERCENT" as const, value: 20, serviceIds: ["corte"], onePerClient: false, reserved: false };
  const lines = [
    { kind: "service" as const, id: "corte", cents: 25000 },
    { kind: "product" as const, id: "corte", cents: 9999 }, // un producto nunca entra aunque el id coincida
  ];
  assert.equal(couponCentsOf(pick, lines, 34999), 5000);
  assert.equal(couponCentsOf({ ...pick, kind: "AMOUNT", value: 500 }, lines, 1000), 1000, "topado en lo que queda");
  assert.equal(couponCentsOf(null, lines, 1000), 0);
});

// ── El dinero ───────────────────────────────────────────────────────────

const tk = (p: Partial<ResumenTicket>): ResumenTicket => ({
  paymentMethod: "CASH",
  subtotal: 0,
  tip: 0,
  total: 0,
  cancelled: false,
  kind: "sale",
  barberId: "b1",
  barberName: "Juan",
  ...p,
});

test("el cupón es DESCUENTO en el corte, Inicio y Reportes; el anticipo y la tarjeta no", () => {
  // Corte $300 con cupón 10% (−30), anticipo −100 ya cobrado, propina 20, y $50 con tarjeta de regalo.
  const items = [
    { description: "Corte", qty: 1, unitPrice: 300 },
    { description: couponLineDescription("VERANO-10"), qty: 1, unitPrice: -30 },
    { description: "Anticipo aplicado · 17 nov", qty: 1, unitPrice: -100 },
  ];
  assert.equal(discountFromItems(items).toNumber(), 30);
  const tickets = [
    tk({ kind: "deposit", subtotal: 100, total: 100, barberId: null }),
    tk({ subtotal: 170, tip: 20, total: 140, items }),
  ];
  const r = cajaResumen({ openingAmount: 0, tickets, movements: [] });
  assert.equal(r.discounts, 30);
  assert.equal(r.expectedCash, 240, "100 anticipo + 140 en efectivo");
  assert.equal(ingresosDelResumen(r), 270, "Σ subtotal: 100 + 170");
  assert.equal(dineroDe(r).income, 270);
  // Cancelar el ticket del cupón: ni descuento, ni ingreso, ni efectivo.
  const r2 = cajaResumen({ openingAmount: 0, tickets: [tickets[0], tk({ cancelled: true })], movements: [] });
  assert.equal(r2.discounts, 0);
  assert.equal(r2.expectedCash, 100);
});

test("reporte: usos y descuento total de lo cobrado; lo apartado se cuenta aparte", () => {
  const rep = couponReport([
    { code: "A", status: "USED", discount: 30 },
    { code: "A", status: "USED", discount: 12.5 },
    { code: "B", status: "USED", discount: 100 },
    { code: "B", status: "RESERVED", discount: 50 },
    { code: "A", status: "RELEASED", discount: 30 },
  ]);
  assert.equal(rep.uses, 3);
  assert.equal(rep.discount, 142.5);
  assert.equal(rep.reserved, 1);
  assert.deepEqual(rep.byCoupon, [
    { code: "B", uses: 1, discount: 100 },
    { code: "A", uses: 2, discount: 42.5 },
  ]);
});

// ── Transacción (doble de SQL) ──────────────────────────────────────────

interface Coupon { id: string; barbershopId: string; code: string; kind: string; value: number; startsAt: Date | null; endsAt: Date | null; maxUses: number | null; onePerClient: boolean; serviceIds: string[]; isActive: boolean }
interface Use { id: string; couponId: string; barbershopId: string; clientId: string | null; phone: string | null; appointmentId: string | null; saleId: string | null; status: string; discount: number }

function fakeDb(coupons: Coupon[], appts: Record<string, string> = {}): CouponDb & { uses: Use[] } {
  const uses: Use[] = [];
  let seq = 0;
  const sqlOf = (q: TemplateStringsArray | Prisma.Sql, values: unknown[]) =>
    Array.isArray(q) ? { text: (q as TemplateStringsArray).join("?"), vals: values } : { text: (q as Prisma.Sql).sql, vals: (q as Prisma.Sql).values };
  const counts = (u: Use) => u.status === "USED" || (u.status === "RESERVED" && (!u.appointmentId || !["CANCELLED", "NO_SHOW"].includes(appts[u.appointmentId] ?? "PENDING")));
  return {
    uses,
    $queryRaw: ((q: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
      const { text, vals } = sqlOf(q, values);
      if (text.includes("to_regclass")) return Promise.resolve([{ ok: true }]);
      if (text.includes('FROM "barber_coupons"') && text.includes("FOR UPDATE")) {
        const [shop, key] = vals as string[];
        const byCode = text.includes('"code" = ');
        const c = coupons.find((x) => x.barbershopId === shop && (byCode ? x.code === key : x.id === key));
        return Promise.resolve(c ? [{ ...c }] : []);
      }
      if (text.includes('COUNT(*)::int AS "uses"')) {
        const [clientId, , phone, , couponId, exclude] = vals as Array<string | null>;
        const live = uses.filter((u) => u.couponId === couponId && u.id !== exclude && counts(u));
        const mine = live.filter((u) => (clientId !== null && u.clientId === clientId) || (phone !== null && u.phone === phone));
        return Promise.resolve([{ uses: live.length, mine: mine.length }]);
      }
      if (text.includes("u.\"status\" = 'RESERVED'") && text.includes("LIMIT 1")) {
        const [shop, apptId] = vals as string[];
        const u = [...uses].reverse().find((x) => x.barbershopId === shop && x.appointmentId === apptId && x.status === "RESERVED");
        return Promise.resolve(u ? [{ id: u.id, couponId: u.couponId, code: coupons.find((c) => c.id === u.couponId)!.code }] : []);
      }
      throw new Error(`consulta no esperada: ${text}`);
    }) as CouponDb["$queryRaw"],
    $executeRaw: ((q: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
      const { text, vals } = sqlOf(q, values);
      if (text.includes('INSERT INTO "barber_coupon_uses"') && text.includes("'RESERVED'")) {
        const [, couponId, barbershopId, clientId, phone, appointmentId, discount] = vals as string[];
        uses.push({ id: `u${++seq}`, couponId, barbershopId, clientId, phone, appointmentId, saleId: null, status: "RESERVED", discount: Number(discount) });
        return Promise.resolve(1);
      }
      if (text.includes('INSERT INTO "barber_coupon_uses"') && text.includes("'USED'")) {
        const [, couponId, barbershopId, clientId, phone, appointmentId, saleId, discount] = vals as string[];
        uses.push({ id: `u${++seq}`, couponId, barbershopId, clientId, phone, appointmentId, saleId, status: "USED", discount: Number(discount) });
        return Promise.resolve(1);
      }
      if (text.includes("SET \"status\" = 'RELEASED'")) {
        const [id] = vals as string[];
        const u = uses.find((x) => x.id === id);
        if (u) u.status = "RELEASED";
        return Promise.resolve(u ? 1 : 0);
      }
      if (text.includes("SET \"status\" = 'USED'")) {
        const [saleId, discount, , clientId, phone, id] = vals as string[];
        const u = uses.find((x) => x.id === id);
        if (u) Object.assign(u, { status: "USED", saleId, discount: Number(discount), clientId: clientId ?? u.clientId, phone: phone ?? u.phone });
        return Promise.resolve(u ? 1 : 0);
      }
      if (text.includes("CASE WHEN \"appointmentId\" IS NOT NULL")) {
        const [shop, saleId] = vals as string[];
        let n = 0;
        for (const u of uses) {
          if (u.barbershopId === shop && u.saleId === saleId && u.status === "USED") {
            u.status = u.appointmentId ? "RESERVED" : "RELEASED";
            u.saleId = null;
            n++;
          }
        }
        return Promise.resolve(n);
      }
      throw new Error(`sentencia no esperada: ${text}`);
    }) as CouponDb["$executeRaw"],
  };
}

const coupon = (p: Partial<Coupon> = {}): Coupon => ({
  id: "k1", barbershopId: "s1", code: "VERANO-10", kind: "PERCENT", value: 10, startsAt: null, endsAt: null,
  maxUses: null, onePerClient: true, serviceIds: [], isActive: true, ...p,
});
const LINES = [{ serviceId: "corte", cents: 20000 }];
const errCode = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "OK";
  } catch (e) {
    assert.ok(e instanceof BarberCajaError, String(e));
    return (e as BarberCajaError).code;
  }
};

test("teléfono a 10 dígitos para «1 por cliente»", () => {
  assert.equal(phone10("55 1234 5678"), "5512345678");
  assert.equal(phone10("+52 1 55 1234 5678"), "5512345678");
  assert.equal(phone10("525512345678"), "5512345678");
  assert.equal(phone10("123"), null);
});

test("reserva pública: aparta el cupón; el mismo teléfono no lo aparta dos veces; el tope cuenta reservas vivas", async () => {
  resetCouponsReadyCache();
  const appts: Record<string, string> = { a1: "PENDING", a2: "PENDING", a3: "PENDING" };
  const db = fakeDb([coupon({ maxUses: 2 })], appts);
  const reserve = (clientId: string, phone: string, appointmentId: string) =>
    reserveCouponForBookingTx(db, { barbershopId: "s1", code: "VERANO-10", clientId, phone, appointmentId, lines: LINES, now: NOW });
  assert.deepEqual(await reserve("c1", "5511111111", "a1"), { code: "VERANO-10", discountCents: 2000 });
  assert.equal(await errCode(reserve("c9", "5511111111", "a2")), "COUPON_ALREADY_USED", "mismo teléfono, otra ficha");
  await reserve("c2", "5522222222", "a2");
  assert.equal(await errCode(reserve("c3", "5533333333", "a3")), "COUPON_EXHAUSTED");
  // Se cancela una cita: su reserva deja de contar sola.
  appts.a1 = "CANCELLED";
  assert.deepEqual(await reserve("c3", "5533333333", "a3"), { code: "VERANO-10", discountCents: 2000 });
  // Y el primero puede volver a usarlo (su reserva ya no cuenta).
  assert.deepEqual(await countCouponUsesTx(db, { couponId: "k1", clientId: "c1", phone: "5511111111" }), { uses: 2, clientUses: 0 });
});

test("reserva pública: otra sede, vencido o sin servicios elegibles no aparta nada", async () => {
  const run = (c: Coupon) =>
    reserveCouponForBookingTx(fakeDb([c]), { barbershopId: "s1", code: "VERANO-10", clientId: "c1", phone: "5511111111", appointmentId: "a1", lines: LINES, now: NOW });
  assert.equal(await errCode(run(coupon({ barbershopId: "OTRA" }))), "COUPON_NOT_FOUND");
  assert.equal(await errCode(run(coupon({ endsAt: NOW }))), "COUPON_EXPIRED");
  assert.equal(await errCode(run(coupon({ serviceIds: ["tinte"] }))), "COUPON_NOT_APPLICABLE");
});

test("Caja: la cita con cupón apartado lo cobra (aunque haya vencido) y cancelar el ticket lo vuelve a apartar", async () => {
  resetCouponsReadyCache();
  const cs = [coupon()];
  const db = fakeDb(cs, { a1: "DONE" });
  await reserveCouponForBookingTx(db, { barbershopId: "s1", code: "VERANO-10", clientId: "c1", phone: "5511111111", appointmentId: "a1", lines: LINES, now: NOW });
  cs[0].endsAt = NOW; // venció después de reservar: se respeta lo prometido
  const plan = await planCouponForSaleTx(db, { barbershopId: "s1", manualCode: null, appointmentId: "a1", clientId: "c1", clientPhone: "5511111111", lines: [{ serviceId: "corte", cents: 30000 }], now: NOW });
  assert.ok(plan);
  assert.equal(plan!.discount.toNumber(), 30, "se recalcula sobre el ticket real");
  assert.equal(plan!.reservedUseId, "u1");
  await recordCouponUseTx(db, { barbershopId: "s1", plan: plan!, saleId: "t1", clientId: "c1", clientPhone: null, appointmentId: "a1", now: NOW });
  assert.equal(db.uses[0].status, "USED");
  assert.equal(db.uses[0].discount, 30);
  await releaseCouponOfSaleTx(db, { barbershopId: "s1", saleId: "t1" });
  assert.equal(db.uses[0].status, "RESERVED", "de una reserva: vuelve a apartado");
  assert.equal(db.uses.length, 1, "no se duplica");
});

test("Caja: cupón escrito a mano — 1 por cliente pide cliente, no se repite y cancelar lo suelta", async () => {
  resetCouponsReadyCache();
  const db = fakeDb([coupon()]);
  const plan = (clientId: string | null, phone: string | null) =>
    planCouponForSaleTx(db, { barbershopId: "s1", manualCode: "VERANO-10", appointmentId: null, clientId, clientPhone: phone, lines: LINES, now: NOW });
  assert.equal(await errCode(plan(null, null)), "COUPON_NEEDS_CLIENT");
  const p = (await plan("c1", "5511111111"))!;
  assert.equal(p.discount.toNumber(), 20);
  await recordCouponUseTx(db, { barbershopId: "s1", plan: p, saleId: "t1", clientId: "c1", clientPhone: "5511111111", appointmentId: null, now: NOW });
  assert.equal(await errCode(plan("c1", null)), "COUPON_ALREADY_USED");
  await releaseCouponOfSaleTx(db, { barbershopId: "s1", saleId: "t1" });
  assert.equal(db.uses[0].status, "RELEASED");
  assert.equal((await plan("c1", null))!.discount.toNumber(), 20, "con el ticket cancelado se puede volver a usar");
});

test("Caja: otro cupón escrito sobre una cita que apartó uno suelta el apartado", async () => {
  resetCouponsReadyCache();
  const db = fakeDb([coupon(), coupon({ id: "k2", code: "OTRO", kind: "AMOUNT", value: 50, onePerClient: false })], { a1: "DONE" });
  await reserveCouponForBookingTx(db, { barbershopId: "s1", code: "VERANO-10", clientId: "c1", phone: "5511111111", appointmentId: "a1", lines: LINES, now: NOW });
  const p = (await planCouponForSaleTx(db, { barbershopId: "s1", manualCode: "OTRO", appointmentId: "a1", clientId: "c1", clientPhone: null, lines: LINES, now: NOW }))!;
  assert.equal(p.code, "OTRO");
  assert.equal(p.releaseUseId, "u1");
  await recordCouponUseTx(db, { barbershopId: "s1", plan: p, saleId: "t1", clientId: "c1", clientPhone: null, appointmentId: "a1", now: NOW });
  assert.deepEqual(db.uses.map((u) => [u.couponId, u.status]), [["k1", "RELEASED"], ["k2", "USED"]]);
});
