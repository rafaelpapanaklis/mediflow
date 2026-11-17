// ═══════════════════════════════════════════════════════════════════════
// TARJETAS DE REGALO (ws6-t1 regalo, 17-nov-2026). Sin base: núcleo puro, la
// fórmula de caja con tarjetas (corte, Inicio, Reportes) junto con anticipos,
// propina y cancelación, y la parte transaccional con un doble de SQL.
//
//   npx tsx --test src/lib/barber/__tests__/regalo.test.ts
// ═══════════════════════════════════════════════════════════════════════
import "./_sin-server-only";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import {
  cleanPresets,
  formatGiftCardCode,
  generateGiftCardCode,
  giftAmountCents,
  giftCardMaxUse,
  giftCardMessage,
  giftCardPaidCents,
  giftCardReport,
  giftCardState,
  normalizeGiftCardCode,
  GIFT_CARD_CODE_ALPHABET,
} from "@/lib/barber/regalo-core";
import { cajaResumen, ingresosDelResumen, type ResumenTicket } from "@/lib/barber/caja-resumen";
import { dineroDe } from "@/lib/barber/caja-dinero";
import {
  buildSaleTag,
  giftCardSaleLineDescription,
  giftCardTagNeedle,
  isCounterTicketLine,
  parseSaleTag,
  saleKindOf,
} from "@/lib/barber/memberships-core";
import { BARBER_ROLE_DEFAULT_PERMISSIONS, hasBarberPermission, resolveBarberPermissions } from "@/lib/barber/permissions";
import {
  cancelGiftCardOfSaleTx,
  parseGiftCardUse,
  resetGiftCardsReadyCache,
  restoreGiftCardUsesOfSaleTx,
  useGiftCardTx,
  type GiftDb,
} from "@/lib/barber/regalo-tx";
import { BarberCajaError } from "@/lib/barber/commissions";
import { dayOfExpiry, expiresAtFromDay } from "@/lib/barber/regalo";
import { BARBER_WA_TEMPLATES, checkBarberWaTemplate } from "@/lib/barber/whatsapp-core";
import { closeExpectedView } from "@/components/barber/cash/close-expected";

// ── Núcleo ───────────────────────────────────────────────────────────────

test("código: 8 caracteres del alfabeto sin confusiones, con guion", () => {
  for (let i = 0; i < 200; i++) {
    const c = generateGiftCardCode();
    assert.match(c, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    for (const ch of c.replace("-", "")) assert.ok(GIFT_CARD_CODE_ALPHABET.includes(ch), ch);
    assert.equal(normalizeGiftCardCode(c), c);
  }
  for (const bad of ["0", "O", "1", "I", "L"]) assert.ok(!GIFT_CARD_CODE_ALPHABET.includes(bad));
  // El mismo alfabeto que el CHECK de sql/barber_tarjetas_regalo.sql.
  assert.ok(/^[A-HJKMNP-Z2-9]+$/.test(GIFT_CARD_CODE_ALPHABET));
  assert.equal(GIFT_CARD_CODE_ALPHABET.length, "ABCDEFGHJKMNPQRSTUVWXYZ".length + 8);
});

test("código tecleado: minúsculas, espacios, sin guion o desde el QR; lo inválido es null", () => {
  assert.equal(normalizeGiftCardCode(" abcd efgh "), "ABCD-EFGH");
  assert.equal(normalizeGiftCardCode("abcdefgh"), "ABCD-EFGH");
  assert.equal(normalizeGiftCardCode("https://x.mx/regalo/ABCD-EFGH"), "ABCD-EFGH");
  assert.equal(normalizeGiftCardCode("ABCD-EFG"), null);
  assert.equal(normalizeGiftCardCode("ABCD-EFG0"), null, "el cero no existe");
  assert.equal(normalizeGiftCardCode("ABCD-EFGI"), null, "la I no existe");
  assert.equal(normalizeGiftCardCode(42), null);
  assert.equal(formatGiftCardCode("wxyz2345"), "WXYZ-2345");
});

test("monto de tarjeta: $1 a $50,000 con dos decimales; montos fijos sin repetir y ordenados", () => {
  assert.equal(giftAmountCents("500"), 50000);
  assert.equal(giftAmountCents("$1,250.50"), 125050);
  assert.equal(giftAmountCents(0.5), null);
  assert.equal(giftAmountCents("50000.01"), null);
  assert.equal(giftAmountCents("abc"), null);
  assert.equal(giftAmountCents("10.123"), null);
  assert.deepEqual(cleanPresets(["500", 300, "300", "1000"]), [300, 500, 1000]);
  assert.equal(cleanPresets([1, 2, 3, 4, 5, 6, 7]), null, "hasta 6");
  assert.equal(cleanPresets(["0"]), null);
  assert.deepEqual(cleanPresets([]), []);
});

test("estado: cancelada > agotada > vencida > activa; el vencimiento es exclusivo", () => {
  const now = new Date("2026-11-17T18:00:00Z");
  assert.equal(giftCardState({ status: "ACTIVE", balanceCents: 100, expiresAt: null }, now), "active");
  assert.equal(giftCardState({ status: "ACTIVE", balanceCents: 0, expiresAt: null }, now), "spent");
  assert.equal(giftCardState({ status: "ACTIVE", balanceCents: 100, expiresAt: "2026-11-17T18:00:00Z" }, now), "expired");
  assert.equal(giftCardState({ status: "ACTIVE", balanceCents: 100, expiresAt: "2026-11-17T18:00:01Z" }, now), "active");
  assert.equal(giftCardState({ status: "CANCELLED", balanceCents: 0, expiresAt: null }, now), "cancelled");
  assert.equal(giftCardMaxUse(30000, 50000), 30000);
  assert.equal(giftCardMaxUse(30000, 12000), 12000);
});

test("vencimiento: «vale hasta el 31-dic» = hasta la medianoche local del 1-ene, y de vuelta", () => {
  const tz = "America/Mexico_City";
  const at = expiresAtFromDay("2026-12-31", tz)!;
  assert.equal(at.toISOString(), "2027-01-01T06:00:00.000Z");
  assert.equal(dayOfExpiry(at, tz), "2026-12-31");
  assert.equal(expiresAtFromDay("2026-02-30", tz), null);
  assert.equal(expiresAtFromDay("31/12/2026", tz), null);
});

test("lo pagado con tarjeta: solo tickets de venta vivos y nunca negativo", () => {
  assert.equal(giftCardPaidCents({ kind: "sale", subtotal: 300, tip: 50, total: 150 }), 20000);
  assert.equal(giftCardPaidCents({ kind: "sale", subtotal: 300, tip: 50, total: 350 }), 0);
  assert.equal(giftCardPaidCents({ kind: "giftcard", subtotal: 0, tip: 0, total: 500 }), 0);
  assert.equal(giftCardPaidCents({ kind: "sale", cancelled: true, subtotal: 0, tip: 0, total: 0 }), 0);
  assert.equal(giftCardPaidCents({ kind: "refund", subtotal: -100, tip: 0, total: -100 }), 0);
});

test("mensaje de WhatsApp: código, monto y vencimiento; en inglés también", () => {
  const es = giftCardMessage({ locale: "es", shopName: "El Corte", code: "ABCD-EFGH", amountCents: 125000, recipientName: "Luis", expiresOn: "2026-12-31" });
  assert.match(es, /Luis/);
  assert.match(es, /\$1,250\.00/);
  assert.match(es, /ABCD-EFGH/);
  assert.match(es, /2026-12-31/);
  const en = giftCardMessage({ locale: "en", shopName: "El Corte", code: "ABCD-EFGH", amountCents: 50000 });
  assert.match(en, /gift card for \$500\.00 at El Corte/);
});

test("plantilla de WhatsApp definida y válida (no se manda: liga wa.me)", () => {
  const tpl = BARBER_WA_TEMPLATES.find((x) => x.kind === "giftCard");
  assert.ok(tpl);
  assert.equal(checkBarberWaTemplate(tpl!), null);
  assert.equal(BARBER_WA_TEMPLATES[BARBER_WA_TEMPLATES.length - 1].kind, "ownerOrder", "la del dueño sigue al final");
});

test("sello del ticket de venta de tarjeta: ida y vuelta, tipo y línea de mostrador", () => {
  const notes = buildSaleTag({ k: "giftcard", gc: "card-1" });
  assert.deepEqual(parseSaleTag(notes), { k: "giftcard", gc: "card-1" });
  assert.equal(saleKindOf(notes), "giftcard");
  assert.ok(notes.includes(giftCardTagNeedle("card-1")));
  assert.ok(isCounterTicketLine(giftCardSaleLineDescription("ABCD-EFGH")));
  // El sello de antes sigue igual.
  assert.deepEqual(parseSaleTag(buildSaleTag({ k: "deposit", appt: "a1" })), { k: "deposit", appt: "a1" });
});

test("permisos: Recepción vende, no administra; el Barbero nada; administrar incluye vender", () => {
  const rec = { role: "RECEPTION" as const };
  assert.equal(hasBarberPermission(rec, "giftcards.sell"), true);
  assert.equal(hasBarberPermission(rec, "giftcards.manage"), false);
  assert.equal(hasBarberPermission({ role: "BARBER" }, "giftcards.sell"), false);
  assert.equal(hasBarberPermission({ role: "MANAGER" }, "giftcards.manage"), true);
  assert.equal(hasBarberPermission({ role: "OWNER" }, "giftcards.manage"), true);
  assert.ok(resolveBarberPermissions("RECEPTION", ["giftcards.manage"]).has("giftcards.sell"));
  assert.ok(!BARBER_ROLE_DEFAULT_PERMISSIONS.BARBER.includes("giftcards.sell"));
});

// ── El dinero: caja, Inicio, Reportes y corte ───────────────────────────

const tk = (p: Partial<ResumenTicket>): ResumenTicket => ({
  paymentMethod: "CASH",
  subtotal: 0,
  tip: 0,
  total: 0,
  cancelled: false,
  kind: "sale",
  barberId: null,
  ...p,
});

/**
 * Un turno con todo junto (fondo $500):
 *   1. Tarjeta de $500 vendida en efectivo.
 *   2. Tarjeta de $300 vendida con tarjeta bancaria.
 *   3. Anticipo de $100 en efectivo.
 *   4. Corte de $400 con ese anticipo (−100), propina $50 y $200 con tarjeta de regalo → paga $150 en efectivo.
 *   5. Corte de $250 pagado TODO con tarjeta de regalo (total 0).
 *   6. Ticket que usó tarjeta y se canceló (ceros).
 */
const TURNO: ResumenTicket[] = [
  tk({ kind: "giftcard", total: 500 }),
  tk({ kind: "giftcard", total: 300, paymentMethod: "CARD" }),
  tk({ kind: "deposit", subtotal: 100, total: 100 }),
  tk({ kind: "sale", subtotal: 300, tip: 50, total: 150, barberId: "b1", barberName: "Juan", items: [
    { description: "Corte", qty: 1, unitPrice: 400 },
    { description: "Anticipo aplicado · 17 nov", qty: 1, unitPrice: -100 },
  ] }),
  tk({ kind: "sale", subtotal: 250, total: 0, barberId: "b1", barberName: "Juan" }),
  tk({ kind: "sale", cancelled: true }),
];

test("corte: el cajón espera las tarjetas vendidas en efectivo y SOLO lo cobrado en efectivo del resto", () => {
  const r = cajaResumen({ openingAmount: 500, tickets: TURNO, movements: [] });
  // 500 fondo + 500 tarjeta + 100 anticipo + 150 corte + 0 corte con tarjeta.
  assert.equal(r.expectedCash, 1250);
  assert.equal(r.esperado.cashCharged, 750);
  assert.equal(r.esperado.cashGiftCardsIncluded, 500);
  assert.equal(r.esperado.cashTipsIncluded, 50);
  // Lo cobrado por método = dinero que entró; Σ por método = cobrado.
  assert.equal(r.income.total, 1050);
  assert.equal(r.income.byMethod.CASH.total + r.income.byMethod.CARD.total + r.income.byMethod.SPEI.total + r.income.byMethod.ONLINE.total, 1050);
  assert.equal(r.income.byMethod.CARD.total, 300);
  // Tarjetas: vendidas 800 (2), pagado con ellas 450 (2 tickets).
  assert.deepEqual(r.giftCards, { sold: { count: 2, total: 800 }, redeemed: { count: 2, total: 450 } });
  assert.deepEqual(r.income.byKind.giftcard, { count: 2, total: 800 });
  // Ventas (para el promedio): solo los 2 cortes vivos, a su subtotal COMPLETO.
  assert.equal(r.tickets.count, 2);
  assert.equal(r.income.sales, 550);
  assert.equal(r.tickets.cancelled, 1);
  // El barbero produjo sus servicios completos (la tarjeta es forma de pago).
  assert.equal(r.byBarber[0].produced, 550);
  // La línea del anticipo no es descuento.
  assert.equal(r.discounts, 0);
});

test("Inicio y Reportes: Ingresos = Σ subtotal (tarjeta vendida fuera, tarjeta usada dentro)", () => {
  const r = cajaResumen({ openingAmount: 0, tickets: TURNO, movements: [] });
  const sumaSubtotal = TURNO.filter((t) => !t.cancelled).reduce((a, t) => a + Number(t.subtotal), 0);
  assert.equal(sumaSubtotal, 650);
  assert.equal(ingresosDelResumen(r), 650);
  assert.equal(ingresosDelResumen(r, false), 700, "con propinas");
  const d = dineroDe(r);
  assert.equal(d.income, 650);
  assert.equal(d.charged, 1050);
  assert.equal(d.tips, 50);
  assert.deepEqual(d.giftCards, r.giftCards);
});

test("Ingresos = Σ subtotal en cualquier mezcla de tickets (sorteo)", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const methods = ["CASH", "CARD", "SPEI"] as const;
  for (let round = 0; round < 300; round++) {
    const tickets: ResumenTicket[] = [];
    let expectedSub = 0;
    for (let i = 0; i < 1 + Math.floor(rnd() * 8); i++) {
      const pm = methods[Math.floor(rnd() * 3)];
      const r = rnd();
      if (r < 0.2) {
        const amt = Math.round(rnd() * 100000) / 100 + 1;
        tickets.push(tk({ kind: "giftcard", total: amt, paymentMethod: pm }));
      } else if (r < 0.3) {
        tickets.push(tk({ kind: "sale", cancelled: true }));
      } else if (r < 0.4) {
        const amt = Math.round(rnd() * 50000) / 100;
        tickets.push(tk({ kind: "refund", subtotal: -amt, total: -amt, paymentMethod: pm }));
        expectedSub -= amt;
      } else {
        const sub = Math.round(rnd() * 100000) / 100;
        const tip = rnd() < 0.5 ? Math.round(rnd() * 10000) / 100 : 0;
        const gift = rnd() < 0.4 ? Math.round(rnd() * (sub + tip) * 100) / 100 : 0;
        tickets.push(tk({ kind: "sale", subtotal: sub, tip, total: Math.round((sub + tip - gift) * 100) / 100, paymentMethod: pm, barberId: tip > 0 ? "b" : null }));
        expectedSub += sub;
      }
    }
    const res = cajaResumen({ openingAmount: 0, tickets, movements: [] });
    assert.equal(ingresosDelResumen(res), Math.round(expectedSub * 100) / 100, `ronda ${round}`);
  }
});

test("sin tarjetas, la cuenta es exactamente la de antes (charged − tips)", () => {
  const tickets = [tk({ subtotal: 200, tip: 20, total: 220 }), tk({ kind: "deposit", subtotal: 100, total: 100, paymentMethod: "CARD" })];
  const r = cajaResumen({ openingAmount: 100, tickets, movements: [] });
  assert.equal(ingresosDelResumen(r), r.income.total - r.tips.total);
  assert.equal(r.expectedCash, 320);
  assert.equal(r.esperado.cashGiftCardsIncluded, 0);
});

test("cancelar la venta de la tarjeta la saca del cajón; cancelar el ticket que la usó deja de contar la venta", () => {
  const conTodo = cajaResumen({ openingAmount: 0, tickets: TURNO, movements: [] });
  // Cancelar = ceros + cancelled (cash.ts).
  const sinVenta = TURNO.map((t, i) => (i === 0 ? tk({ kind: "giftcard", cancelled: true }) : t));
  const r1 = cajaResumen({ openingAmount: 0, tickets: sinVenta, movements: [] });
  assert.equal(r1.expectedCash, conTodo.expectedCash - 500);
  assert.equal(ingresosDelResumen(r1), ingresosDelResumen(conTodo), "la venta de tarjeta nunca fue ingreso");
  const sinUso = TURNO.map((t, i) => (i === 4 ? tk({ kind: "sale", cancelled: true }) : t));
  const r2 = cajaResumen({ openingAmount: 0, tickets: sinUso, movements: [] });
  assert.equal(r2.expectedCash, conTodo.expectedCash, "no había entrado efectivo");
  assert.equal(ingresosDelResumen(r2), ingresosDelResumen(conTodo) - 250);
  assert.equal(r2.giftCards!.redeemed.total, 200);
});

test("el corte impreso enseña la nota de tarjetas vendidas sin sumarla otra vez", () => {
  const r = cajaResumen({ openingAmount: 500, tickets: TURNO, movements: [] });
  const v = closeExpectedView({
    byMethod: { CASH: { count: 0, subtotal: 0, tip: 0, total: 0 }, CARD: { count: 0, subtotal: 0, tip: 0, total: 0 }, SPEI: { count: 0, subtotal: 0, tip: 0, total: 0 }, STRIPE: { count: 0, subtotal: 0, tip: 0, total: 0 } },
    cashTips: new Prisma.Decimal(0),
    expectedCash: r.expectedCash,
    session: { openingAmount: 500 },
    resumen: r,
  } as never);
  assert.equal(v.cashGiftCardsIncluded, 500);
  assert.equal(v.opening + v.cashCharged, v.expected, "fondo + efectivo cobrado = esperado (sin movimientos)");
});

test("reporte: vendidas de los tickets, usadas de los movimientos (USE − RESTORE), saldo de las activas", () => {
  const now = new Date("2026-11-17T18:00:00Z");
  const rep = giftCardReport({
    soldTickets: [{ total: 500, cancelled: false }, { total: 300, cancelled: false }, { total: 0, cancelled: true }],
    moves: [
      { kind: "USE", amount: 200 },
      { kind: "USE", amount: 250 },
      { kind: "USE", amount: 100 },
      { kind: "RESTORE", amount: 100 },
    ],
    cards: [
      { status: "ACTIVE", balance: 100, expiresAt: null },
      { status: "ACTIVE", balance: 250, expiresAt: "2027-01-01T06:00:00Z" },
      { status: "ACTIVE", balance: 40, expiresAt: "2026-11-01T06:00:00Z" },
      { status: "CANCELLED", balance: 0, expiresAt: null },
    ],
    now,
  });
  assert.deepEqual(rep.sold, { count: 2, total: 800 });
  assert.deepEqual(rep.used, { count: 2, total: 450 });
  assert.deepEqual(rep.outstanding, { count: 2, total: 350 });
  assert.deepEqual(rep.expired, { count: 1, total: 40 });
  // Cuadra con la caja del mismo turno: lo vendido es lo mismo y lo usado también.
  const r = cajaResumen({ openingAmount: 0, tickets: TURNO, movements: [] });
  assert.equal(rep.sold.total, r.giftCards!.sold.total);
  assert.equal(rep.used.total, r.giftCards!.redeemed.total);
  // Saldo pendiente = vendido − usado (sin vencidas en este caso de prueba).
  assert.equal(rep.sold.total - rep.used.total, 350);
});

// ── Dentro de la transacción (doble de SQL) ─────────────────────────────

interface Card { id: string; barbershopId: string; code: string; amount: number; balance: number; status: string; expiresAt: Date | null }
interface Move { giftCardId: string; barbershopId: string; saleId: string | null; kind: string; amount: number }

/** Doble mínimo: entiende las sentencias de regalo-tx.ts por su texto. */
function fakeDb(cards: Card[], moves: Move[] = []): GiftDb & { moves: Move[] } {
  const sqlOf = (q: TemplateStringsArray | Prisma.Sql, values: unknown[]): { text: string; vals: unknown[] } =>
    Array.isArray(q) ? { text: (q as TemplateStringsArray).join("?"), vals: values } : { text: (q as Prisma.Sql).sql, vals: (q as Prisma.Sql).values };
  const db = {
    moves,
    $queryRaw: ((q: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
      const { text, vals } = sqlOf(q, values);
      if (text.includes("to_regclass")) return Promise.resolve([{ ok: true }]);
      if (text.includes('FROM "barber_gift_cards"') && text.includes("FOR UPDATE")) {
        const [shop, key] = vals as string[];
        const byCode = text.includes('"code" = ');
        const c = cards.find((x) => x.barbershopId === shop && (byCode ? x.code === key : x.id === key));
        return Promise.resolve(c ? [{ ...c, amount: new Prisma.Decimal(c.amount), balance: new Prisma.Decimal(c.balance) }] : []);
      }
      if (text.includes("SUM(CASE WHEN")) {
        const [shop, saleId] = vals as string[];
        const net = new Map<string, number>();
        for (const m of moves) {
          if (m.barbershopId !== shop || m.saleId !== saleId) continue;
          net.set(m.giftCardId, (net.get(m.giftCardId) ?? 0) + (m.kind === "USE" ? m.amount : -m.amount));
        }
        return Promise.resolve([...net.entries()].map(([giftCardId, n]) => ({ giftCardId, code: cards.find((c) => c.id === giftCardId)!.code, net: n })));
      }
      if (text.includes("COUNT(*)")) {
        const [cardId, shop] = vals as string[];
        return Promise.resolve([{ n: moves.filter((m) => m.giftCardId === cardId && m.barbershopId === shop && m.kind === "USE").length }]);
      }
      throw new Error(`consulta no esperada: ${text}`);
    }) as GiftDb["$queryRaw"],
    $executeRaw: ((q: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
      const { text, vals } = sqlOf(q, values);
      if (text.includes('INSERT INTO "barber_gift_card_moves"')) {
        const [, giftCardId, barbershopId, saleId, amount] = vals as string[];
        moves.push({ giftCardId, barbershopId, saleId, kind: text.includes("'USE'") ? "USE" : "RESTORE", amount: Number(amount) });
        return Promise.resolve(1);
      }
      if (text.includes('SET "balance"')) {
        const [balance, id, shop] = vals as string[];
        const c = cards.find((x) => x.id === id && x.barbershopId === shop);
        if (c) c.balance = Number(balance);
        return Promise.resolve(c ? 1 : 0);
      }
      if (text.includes("'CANCELLED'")) {
        const id = vals[2] as string;
        const shop = vals[3] as string;
        const c = cards.find((x) => x.id === id && x.barbershopId === shop);
        if (c) {
          c.status = "CANCELLED";
          c.balance = 0;
        }
        return Promise.resolve(c ? 1 : 0);
      }
      throw new Error(`sentencia no esperada: ${text}`);
    }) as GiftDb["$executeRaw"],
  };
  return db;
}

const NOW = new Date("2026-11-17T18:00:00Z");
const card = (p: Partial<Card> = {}): Card => ({ id: "c1", barbershopId: "s1", code: "ABCD-EFGH", amount: 500, balance: 500, status: "ACTIVE", expiresAt: null, ...p });
const errCode = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "OK";
  } catch (e) {
    assert.ok(e instanceof BarberCajaError, String(e));
    return (e as BarberCajaError).code;
  }
};

test("forma del pago con tarjeta: código válido y monto > 0", () => {
  assert.equal(parseGiftCardUse(null), null);
  assert.deepEqual(
    (() => {
      const g = parseGiftCardUse({ code: "abcd efgh", amount: "120.5" })!;
      return { code: g.code, amount: g.amount.toFixed(2) };
    })(),
    { code: "ABCD-EFGH", amount: "120.50" },
  );
  assert.throws(() => parseGiftCardUse({ code: "nope", amount: 10 }), (e: BarberCajaError) => e.code === "GIFT_CARD_BAD_CODE");
  assert.throws(() => parseGiftCardUse({ code: "ABCD-EFGH", amount: 0 }), (e: BarberCajaError) => e.code === "GIFT_CARD_BAD_AMOUNT");
  assert.throws(() => parseGiftCardUse({ code: "ABCD-EFGH", amount: "-5" }), (e: BarberCajaError) => e.code === "GIFT_CARD_BAD_AMOUNT");
});

test("usar en partes: el saldo baja con cada ticket y no pasa de lo que queda", async () => {
  resetGiftCardsReadyCache();
  const cards = [card()];
  const db = fakeDb(cards);
  const use = (amount: number, saleId: string) =>
    useGiftCardTx(db, { barbershopId: "s1", code: "ABCD-EFGH", amount: new Prisma.Decimal(amount), saleId, userId: "u1", now: NOW });
  assert.equal((await use(200, "t1")).balanceAfter.toNumber(), 300);
  assert.equal((await use(300, "t2")).balanceAfter.toNumber(), 0);
  assert.equal(await errCode(use(1, "t3")), "GIFT_CARD_NO_BALANCE");
  assert.equal(db.moves.filter((m) => m.kind === "USE").length, 2);
});

test("no se usa: de otra sede, vencida, cancelada o inexistente", async () => {
  const use = (cards: Card[]) =>
    useGiftCardTx(fakeDb(cards), { barbershopId: "s1", code: "ABCD-EFGH", amount: new Prisma.Decimal(10), saleId: "t1", userId: "u1", now: NOW });
  assert.equal(await errCode(use([card({ barbershopId: "OTRA" })])), "GIFT_CARD_NOT_FOUND");
  assert.equal(await errCode(use([card({ expiresAt: NOW })])), "GIFT_CARD_EXPIRED");
  assert.equal(await errCode(use([card({ status: "CANCELLED", balance: 0 })])), "GIFT_CARD_CANCELLED");
  assert.equal(await errCode(use([])), "GIFT_CARD_NOT_FOUND");
});

test("cancelar el ticket que la usó devuelve el saldo (una vez) y queda en su historia", async () => {
  resetGiftCardsReadyCache();
  const cards = [card()];
  const db = fakeDb(cards);
  await useGiftCardTx(db, { barbershopId: "s1", code: "ABCD-EFGH", amount: new Prisma.Decimal(180), saleId: "t1", userId: "u1", now: NOW });
  assert.equal(cards[0].balance, 320);
  assert.equal(await restoreGiftCardUsesOfSaleTx(db, { barbershopId: "s1", saleId: "t1", userId: "u1", now: NOW }), 1);
  assert.equal(cards[0].balance, 500);
  // Otra vez: ya no hay nada neto que devolver.
  assert.equal(await restoreGiftCardUsesOfSaleTx(db, { barbershopId: "s1", saleId: "t1", userId: "u1", now: NOW }), 0);
  assert.equal(cards[0].balance, 500);
  assert.deepEqual(db.moves.map((m) => m.kind), ["USE", "RESTORE"]);
  // Un ticket que no la usó no toca nada.
  assert.equal(await restoreGiftCardUsesOfSaleTx(db, { barbershopId: "s1", saleId: "otro", userId: "u1", now: NOW }), 0);
});

test("cancelar la VENTA de la tarjeta: solo si nunca se usó", async () => {
  resetGiftCardsReadyCache();
  const intacta = [card()];
  await cancelGiftCardOfSaleTx(fakeDb(intacta), { barbershopId: "s1", giftCardId: "c1", userId: "u1", now: NOW });
  assert.equal(intacta[0].status, "CANCELLED");
  assert.equal(intacta[0].balance, 0);

  const usada = [card()];
  const db = fakeDb(usada);
  await useGiftCardTx(db, { barbershopId: "s1", code: "ABCD-EFGH", amount: new Prisma.Decimal(50), saleId: "t1", userId: "u1", now: NOW });
  assert.equal(await errCode(cancelGiftCardOfSaleTx(db, { barbershopId: "s1", giftCardId: "c1", userId: "u1", now: NOW })), "GIFT_CARD_USED");
  // Aunque se devuelva el uso, ya tuvo historia: tampoco.
  await restoreGiftCardUsesOfSaleTx(db, { barbershopId: "s1", saleId: "t1", userId: "u1", now: NOW });
  assert.equal(await errCode(cancelGiftCardOfSaleTx(db, { barbershopId: "s1", giftCardId: "c1", userId: "u1", now: NOW })), "GIFT_CARD_USED");
  assert.equal(usada[0].status, "ACTIVE");
});
