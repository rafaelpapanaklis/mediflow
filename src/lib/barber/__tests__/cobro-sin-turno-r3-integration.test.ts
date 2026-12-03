// ═══════════════════════════════════════════════════════════════════════
// Cobrar SIN abrir caja, vuelta 3 (ws6-t2, 2-dic-2026) contra una base REAL y
// local. Las carreras piden Postgres (con PGlite, una sola sesión, no se ven).
//
//   D1 · el dueño corrige tickets de turnos que se cerraron solos (7 días);
//   D2 · membresía, tarjeta de regalo y anticipo también sin abrir caja;
//   R2-1 · cortar + abrir + cobrar a la vez no traba la base;
//   R2-2 · «sin contar» en negativo se entiende.
// ═══════════════════════════════════════════════════════════════════════
import "./_sin-server-only";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { BarberRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { BarberContext } from "@/lib/barber-auth";
import { BarberCajaError } from "@/lib/barber/commissions";
import { BARBER_PERMISSION_KEYS } from "@/lib/barber/permissions";
import {
  cancelSale,
  changeSalePaymentMethod,
  closeCashSession,
  createSale,
  getCashSessionSummary,
  getCashState,
  listCortes,
  openCashSession,
  puedeAbrirTurnoAlCobrar,
} from "@/lib/barber/cash";
import { createCashMovement } from "@/lib/barber/caja-movimientos";
import { cashMovementsReady } from "@/lib/barber/cash-movements";
import { listClientSales } from "@/lib/barber/client-sales";
import { FALLBACK_BARBER_PLAN_CONFIG } from "@/lib/barber/plan-shared";
import { AUTO_OPENED_NOTE } from "@/lib/barber/turno-auto-core";
import { giftCardsReady } from "@/lib/barber/regalo-tx";
import { sellGiftCard } from "../regalo";
import { BarberMembershipError, renewClientMembership, sellMembership } from "../memberships";
import { BarberPaymentsError, markDepositPaidManually, refundDeposit } from "../payments";
import { BASE_LOCAL as HAS_DB, skip } from "./_base-local";

const RUN = `cs3${Date.now().toString(36)}`;
const TZ = "America/Mexico_City";
const F = FALLBACK_BARBER_PLAN_CONFIG.PROFESIONAL.features;
const DIA = 86_400_000;
const SIN_CAJA_COMPLETA = "sql/barber_caja_completa.sql no está pegado en esta base local";
let n = 0;

interface Tienda {
  ctx: BarberContext;
  corte: string;
  barbero: string;
  cliente: string;
  plan: string;
  producto: string;
}

async function tienda(): Promise<Tienda> {
  n += 1;
  const s = await prisma.barbershop.create({
    data: { name: `Sin turno r3 ${n}`, slug: `${RUN}-${n}`, plan: "PROFESIONAL", subscriptionStatus: "active", timezone: TZ },
  });
  const user = await prisma.barberUser.create({
    data: { barbershopId: s.id, supabaseId: `${RUN}-${n}`, email: `${RUN}-${n}@test.local`, firstName: "Dueña", lastName: `D${n}`, role: "OWNER" },
  });
  const barbero = await prisma.barber.create({ data: { barbershopId: s.id, name: "Beto", commissionType: "COMMISSION", commissionPct: 50 } });
  const corte = await prisma.barberService.create({ data: { barbershopId: s.id, name: "Corte", durationMin: 30, price: 150 } });
  const cliente = await prisma.barberClient.create({ data: { barbershopId: s.id, name: "Cli", phone: `556${String(n).padStart(7, "0")}` } });
  const plan = await prisma.barberMembership.create({ data: { barbershopId: s.id, name: "4 cortes", price: 500, includedCuts: 4, periodDays: 30 } });
  const producto = await prisma.barberProduct.create({ data: { barbershopId: s.id, name: "Cera", price: 80, stock: 10 } });
  return {
    ctx: { barberUserId: user.id, barbershopId: s.id, barbershop: s, user, barber: null, role: "OWNER" } as BarberContext,
    corte: corte.id,
    barbero: barbero.id,
    cliente: cliente.id,
    plan: plan.id,
    producto: producto.id,
  };
}

async function usuario(t: Tienda, role: BarberRole, permissionsOverride: string[] = []): Promise<BarberContext> {
  n += 1;
  const user = await prisma.barberUser.create({
    data: { barbershopId: t.ctx.barbershopId, supabaseId: `${RUN}-u${n}`, email: `${RUN}-u${n}@test.local`, firstName: "Uso", lastName: `U${n}`, role, permissionsOverride },
  });
  return { ...t.ctx, barberUserId: user.id, user, role } as BarberContext;
}

const verComo = (ctx: BarberContext): BarberContext =>
  ({ ...ctx, verComo: { id: "insp", adminEmail: "a@a", expiresAt: new Date(Date.now() + 3_600_000).toISOString() } }) as BarberContext;

const cobrar = (t: Tienda, extra: Record<string, unknown> = {}, now?: Date, ctx: BarberContext = t.ctx) =>
  createSale(ctx, { items: [{ kind: "service", id: t.corte }], barberId: t.barbero, clientId: t.cliente, paymentMethod: "CASH", ...extra }, F, now);

const turnos = (t: Tienda) => prisma.barberCashSession.findMany({ where: { barbershopId: t.ctx.barbershopId }, orderBy: { openedAt: "asc" } });
const turno = (id: string | null) => prisma.barberCashSession.findUniqueOrThrow({ where: { id: id! } });
const conCodigo = (code: string, re?: RegExp) => (e: unknown) => e instanceof BarberCajaError && e.code === code && (!re || re.test(e.message));
const dias = (d: number) => new Date(Date.now() - d * DIA);
const espera = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** Un corte a mano hace `d` días que dejó `left` de fondo. */
async function corteAMano(t: Tienda, d: number, left: number) {
  await openCashSession(t.ctx, { openingAmount: left }, new Date(dias(d).getTime() - 3_600_000));
  return closeCashSession(t.ctx, { countedAmount: left, leftForNext: left }, dias(d));
}

/** Un automático de hace `d` días, cerrado solo, con estos tickets de $150 en efectivo. */
async function cerradoSolo(t: Tienda, d: number, tickets = 1) {
  const ventas = [];
  for (let i = 0; i < tickets; i += 1) ventas.push(await cobrar(t, {}, dias(d)));
  await getCashState(t.ctx);
  const s = await turno(ventas[0].cashSessionId);
  assert.ok(s.closedAt && s.countedAmount === null, "se cerró solo");
  return { ventas, id: s.id };
}

after(async () => {
  if (!HAS_DB) return;
  const ids = (await prisma.barbershop.findMany({ where: { slug: { startsWith: `${RUN}-` } }, select: { id: true } })).map((s) => s.id);
  for (const tabla of ["barber_cash_movements", "barber_gift_card_moves", "barber_gift_cards"]) {
    await prisma.$executeRawUnsafe(`DELETE FROM "${tabla}" WHERE "barbershopId" = ANY($1::text[])`, ids).catch(() => 0);
  }
  await prisma.barberCommissionEntry.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberStockMovement.deleteMany({ where: { barbershopId: { in: ids } } }).catch(() => 0);
  await prisma.barberSaleItem.deleteMany({ where: { sale: { barbershopId: { in: ids } } } });
  await prisma.barberSale.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberCashSession.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberAppointmentService.deleteMany({ where: { appointment: { barbershopId: { in: ids } } } });
  await prisma.barberAppointment.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberClientMembership.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberMembership.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barbershop.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

// ═══════════════════════════════════════════════════════════════════════
// D1 · Corregir tickets de un turno que se cerró solo
// ═══════════════════════════════════════════════════════════════════════

test("D1: el dueño cancela un ticket de un turno que se cerró solo → esperado recalculado y rastro en el corte", { skip }, async (tc) => {
  if (!(await cashMovementsReady(prisma))) return tc.skip(SIN_CAJA_COMPLETA);
  const t = await tienda();
  await corteAMano(t, 3, 1000);
  await createSale(t.ctx, { items: [{ kind: "product", id: t.producto, qty: 2 }], clientId: t.cliente, paymentMethod: "CASH" }, F, dias(1));
  const { ventas, id } = await cerradoSolo(t, 1, 2);
  const antes = await turno(id);
  assert.equal(Number(antes.expectedAmount), 460);
  assert.equal((await getCashState(t.ctx)).uncounted?.amount, 460);
  assert.equal((await getCashSessionSummary(t.ctx, id)).canCorrect, true);

  // Sin motivo, no.
  await assert.rejects(cancelSale(t.ctx, ventas[0].id, { reason: "  " }), conCodigo("INVALID_INPUT"));
  assert.equal(Number((await turno(id)).expectedAmount), 460);

  const r = await cancelSale(t.ctx, ventas[0].id, { reason: "Se cobró\ndos veces" });
  assert.equal(r.cancelled, true);
  const s = await turno(id);
  assert.equal(Number(s.expectedAmount), 310, "el esperado se recalcula");
  assert.equal(s.countedAmount, null, "sigue sin conteo");
  assert.equal(s.closedByUserId, null);
  assert.equal(s.closedAt?.getTime(), antes.closedAt?.getTime(), "no se reabre ni cambia de día");
  // La mercancía de un ticket cancelado vuelve, y su comisión desaparece.
  assert.equal(await prisma.barberCommissionEntry.count({ where: { saleId: ventas[0].id } }), 0);

  const ve = await getCashSessionSummary(t.ctx, id);
  assert.equal(ve.session.expectedAmount, 310);
  assert.equal(ve.expectedCash, 310, "esperado y tickets cuadran");
  assert.match(
    ve.session.notes ?? "",
    /^Corrección \d{2}\/\d{2}\/\d{4} \d{2}:\d{2} · Dueña D\d+ canceló el ticket [0-9A-Z]{6} \(Corte, \$150\.00, Efectivo\)\. Motivo: Se cobró dos veces\. Esperado: \$460\.00 → \$310\.00\.$/,
    "quién, cuándo, qué y por qué",
  );
  const fila = (await listCortes(t.ctx, `${s.openedAt.getFullYear()}-${String(s.openedAt.getMonth() + 1).padStart(2, "0")}`)).find((c) => c.id === id);
  if (fila) assert.match(fila.notes ?? "", /Corrección .* Motivo:/, "también en Cortes");
  // Lo «sin contar» baja solo.
  const st = await getCashState(t.ctx);
  assert.equal(st.uncounted?.amount, 310);
  assert.equal(st.suggestedOpening, 1310);
  // Otra vez el mismo: ya está cancelado. El otro ticket sí, y deja su propia línea.
  await assert.rejects(cancelSale(t.ctx, ventas[0].id, { reason: "x" }), conCodigo("ALREADY_CANCELLED"));
  await cancelSale(t.ctx, ventas[1].id, { reason: "Era de prueba" });
  const dos = await turno(id);
  assert.equal(Number(dos.expectedAmount), 160);
  assert.equal((dos.notes ?? "").split("\n").filter((l) => l.startsWith("Corrección ")).length, 2);
});

test("D1: cambiar el método pide motivo, recalcula el esperado y queda en el corte y en el ticket", { skip }, async () => {
  const t = await tienda();
  const { ventas, id } = await cerradoSolo(t, 2, 2);
  await assert.rejects(changeSalePaymentMethod(t.ctx, ventas[0].id, { paymentMethod: "CARD" }), conCodigo("REASON_REQUIRED"));
  await assert.rejects(changeSalePaymentMethod(t.ctx, ventas[0].id, { paymentMethod: "CARD", reason: "   " }), conCodigo("REASON_REQUIRED"));
  assert.equal((await prisma.barberSale.findUniqueOrThrow({ where: { id: ventas[0].id } })).paymentMethod, "CASH");
  const r = await changeSalePaymentMethod(t.ctx, ventas[0].id, { paymentMethod: "CARD", reason: "Pagó con tarjeta" });
  assert.equal(r.paymentMethod, "CARD");
  assert.equal(r.methodChanges?.[0].why, "Pagó con tarjeta");
  assert.equal(r.notes, null, "la bitácora no sale como nota del ticket");
  const s = await turno(id);
  assert.equal(Number(s.expectedAmount), 150);
  assert.match(s.notes ?? "", /cambió el ticket [0-9A-Z]{6} \(Corte, \$150\.00\) de Efectivo a Tarjeta\. Motivo: Pagó con tarjeta\. Esperado: \$300\.00 → \$150\.00\./);
  // Con el turno abierto, como siempre: sin motivo.
  const hoy = await cobrar(t);
  assert.equal((await changeSalePaymentMethod(t.ctx, hoy.id, { paymentMethod: "SPEI" })).paymentMethod, "SPEI");
});

test("D1: solo el rol Dueño — ni Recepción, ni un Encargado con todos los permisos, ni «Ver como»", { skip }, async () => {
  const t = await tienda();
  const { ventas, id } = await cerradoSolo(t, 1);
  const antes = await turno(id);
  const nadie = [
    await usuario(t, "RECEPTION"),
    await usuario(t, "MANAGER"),
    await usuario(t, "MANAGER", [...BARBER_PERMISSION_KEYS]),
    verComo(t.ctx),
  ];
  for (const ctx of nadie) {
    await assert.rejects(cancelSale(ctx, ventas[0].id, { reason: "quiero" }), conCodigo("SESSION_CLOSED", /Solo el dueño/));
    await assert.rejects(changeSalePaymentMethod(ctx, ventas[0].id, { paymentMethod: "CARD", reason: "quiero" }), conCodigo("SESSION_CLOSED", /Solo el dueño/));
    assert.equal((await getCashSessionSummary(ctx, id)).canCorrect, false);
  }
  const s = await turno(id);
  assert.equal(s.notes, antes.notes);
  assert.equal(Number(s.expectedAmount), 150);
  assert.equal((await prisma.barberSale.findUniqueOrThrow({ where: { id: ventas[0].id } })).paymentMethod, "CASH");
  // La dueña de OTRA barbería no lo encuentra.
  const otra = await tienda();
  await assert.rejects(cancelSale(otra.ctx, ventas[0].id, { reason: "x" }), conCodigo("SALE_NOT_FOUND"));
  // Y la ficha del cliente dice lo mismo que el servidor.
  const ficha = async (ctx: BarberContext) => (await listClientSales(ctx, t.cliente)).rows.find((r) => r.id === ventas[0].id)!;
  assert.equal((await ficha(t.ctx)).correctable, true);
  assert.equal((await ficha(nadie[0])).correctable, false);
  assert.equal((await ficha(verComo(t.ctx))).correctable, false);
});

test("D1: 7 días desde el cierre, ni uno más", { skip }, async () => {
  const t = await tienda();
  const { ventas, id } = await cerradoSolo(t, 3, 2);
  const cierre = (await turno(id)).closedAt!.getTime();
  await assert.rejects(cancelSale(t.ctx, ventas[0].id, { reason: "tarde" }, new Date(cierre + 7 * DIA + 1)), conCodigo("SESSION_CLOSED", /más de 7 días/));
  await assert.rejects(
    changeSalePaymentMethod(t.ctx, ventas[0].id, { paymentMethod: "CARD", reason: "tarde" }, new Date(cierre + 7 * DIA + 1)),
    conCodigo("SESSION_CLOSED", /más de 7 días/),
  );
  assert.equal((await getCashSessionSummary(t.ctx, id, new Date(cierre + 7 * DIA + 1))).canCorrect, false);
  assert.equal((await getCashSessionSummary(t.ctx, id, new Date(cierre + 7 * DIA))).canCorrect, true);
  await cancelSale(t.ctx, ventas[0].id, { reason: "a tiempo" }, new Date(cierre + 7 * DIA));
  assert.equal(Number((await turno(id)).expectedAmount), 150);
});

test("D1: los turnos a mano cerrados, y los automáticos que alguien CONTÓ, siguen sin corregirse", { skip }, async () => {
  const t = await tienda();
  await openCashSession(t.ctx, { openingAmount: 0 });
  const manual = await cobrar(t);
  await closeCashSession(t.ctx, { countedAmount: 150 });
  const auto = await cobrar(t);
  await closeCashSession(t.ctx, { countedAmount: 150 }); // automático, contado a mano
  const adoptado = await cobrar(t);
  await openCashSession(t.ctx, { openingAmount: 0, confirmDifference: true });
  await closeCashSession(t.ctx, { countedAmount: 150 });
  for (const v of [manual, auto, adoptado]) {
    const antes = await turno(v.cashSessionId);
    await assert.rejects(cancelSale(t.ctx, v.id, { reason: "x" }), conCodigo("SESSION_CLOSED", /Registra la corrección en un turno nuevo/));
    await assert.rejects(changeSalePaymentMethod(t.ctx, v.id, { paymentMethod: "CARD", reason: "x" }), conCodigo("SESSION_CLOSED", /ya se cerró/));
    assert.equal((await getCashSessionSummary(t.ctx, v.cashSessionId!)).canCorrect, false);
    const s = await turno(v.cashSessionId);
    assert.equal(s.notes, antes.notes);
    assert.equal(String(s.expectedAmount), String(antes.expectedAmount));
  }
});

test("D1: comisión ya pagada → tampoco el dueño lo cancela, y no queda rastro de una corrección que no fue", { skip }, async () => {
  const t = await tienda();
  const { ventas, id } = await cerradoSolo(t, 1);
  await prisma.barberCommissionEntry.updateMany({ where: { saleId: ventas[0].id }, data: { paidAt: new Date() } });
  const antes = await turno(id);
  await assert.rejects(cancelSale(t.ctx, ventas[0].id, { reason: "x" }), conCodigo("COMMISSION_PAID"));
  const s = await turno(id);
  assert.equal(s.notes, antes.notes);
  assert.equal(Number(s.expectedAmount), 150);
});

test("D1: un automático de ayer que sigue ABIERTO cuenta como cerrado: se cierra y solo el dueño lo corrige", { skip }, async () => {
  const t = await tienda();
  const recep = await usuario(t, "RECEPTION");
  const [a, b] = [await cobrar(t, {}, dias(1)), await cobrar(t, {}, dias(1))];
  assert.equal((await turno(a.cashSessionId)).closedAt, null);
  // «Ver como» ni lo cierra ni lo corrige.
  await assert.rejects(cancelSale(verComo(t.ctx), a.id, { reason: "x" }), conCodigo("SESSION_CLOSED", /Solo el dueño/));
  assert.equal((await turno(a.cashSessionId)).closedAt, null);
  assert.equal((await listClientSales(recep, t.cliente)).rows.find((r) => r.id === a.id)!.sessionOpen, false, "la ficha tampoco lo da por abierto");
  // Recepción: se cierra (como al entrar a Caja) y no se corrige.
  await assert.rejects(cancelSale(recep, a.id, { reason: "x" }), conCodigo("SESSION_CLOSED", /Solo el dueño/));
  const s = await turno(a.cashSessionId);
  assert.ok(s.closedAt);
  assert.equal(Number(s.expectedAmount), 300);
  await cancelSale(t.ctx, a.id, { reason: "Duplicado" });
  assert.equal(Number((await turno(a.cashSessionId)).expectedAmount), 150);
  // Directo el dueño, sin que nadie lo haya cerrado antes.
  const u = await tienda();
  const v = await cobrar(u, {}, dias(1));
  await cobrar(u, {}, dias(1));
  await changeSalePaymentMethod(u.ctx, v.id, { paymentMethod: "SPEI", reason: "Transfirió" });
  const su = await turno(v.cashSessionId);
  assert.ok(su.closedAt);
  assert.equal(Number(su.expectedAmount), 150);
  assert.match(su.notes ?? "", /de Efectivo a Transferencia\. Motivo: Transfirió\. Esperado: \$300\.00 → \$150\.00\./);
  assert.ok(b.id);
});

test("D1: una membresía cobrada en un turno que se cerró solo se cancela entera (y la de mostrador no deja canje suelto)", { skip }, async () => {
  const t = await tienda();
  const m = await sellMembership({ barbershopId: t.ctx.barbershopId, clientId: t.cliente, membershipId: t.plan, paymentMethod: "CASH", soldByUserId: t.ctx.barberUserId, puedeAbrirTurno: true, now: dias(1) });
  await getCashState(t.ctx);
  const venta = await prisma.barberSale.findUniqueOrThrow({ where: { id: m.saleId } });
  await cancelSale(t.ctx, m.saleId, { reason: "Se arrepintió" });
  assert.equal((await prisma.barberClientMembership.findUniqueOrThrow({ where: { id: m.id } })).status, "CANCELLED");
  const s = await turno(venta.cashSessionId);
  assert.equal(Number(s.expectedAmount), 0);
  assert.match(s.notes ?? "", /Venta de membresía · 4 cortes, \$500\.00, Efectivo\)\. Motivo: Se arrepintió\. Esperado: \$500\.00 → \$0\.00\./);
});

test("D1 CARRERA: varias correcciones del mismo turno a la vez → esperado exacto, una línea por corrección", { skip }, async () => {
  for (let i = 0; i < 6; i += 1) {
    const t = await tienda();
    const { ventas, id } = await cerradoSolo(t, 1, 5);
    const r = await Promise.allSettled([
      cancelSale(t.ctx, ventas[0].id, { reason: "a" }),
      cancelSale(t.ctx, ventas[1].id, { reason: "b" }),
      changeSalePaymentMethod(t.ctx, ventas[2].id, { paymentMethod: "CARD", reason: "c" }),
      cancelSale(t.ctx, ventas[0].id, { reason: "repetida" }),
      cobrar(t),
      openCashSession(t.ctx, { openingAmount: 0, confirmDifference: true }),
    ]);
    const malos = r.filter((x) => x.status === "rejected").map((x) => (x as PromiseRejectedResult).reason as unknown);
    assert.ok(malos.every((e) => e instanceof BarberCajaError && ["ALREADY_CANCELLED", "SESSION_ALREADY_OPEN"].includes(e.code)), malos.map(String).join(" | "));
    assert.equal(malos.filter((e) => e instanceof BarberCajaError && e.code === "ALREADY_CANCELLED").length, 1, "el mismo ticket, una sola vez");
    const s = await turno(id);
    assert.equal(Number(s.expectedAmount), 300, "5 × $150 − 2 cancelados − 1 a tarjeta");
    const lineas = (s.notes ?? "").split("\n").filter((l) => l.startsWith("Corrección "));
    assert.equal(lineas.length, 3, "no se pisan las líneas");
  }
});

// ═══════════════════════════════════════════════════════════════════════
// D2 · Membresía, tarjeta de regalo y anticipo sin abrir caja
// ═══════════════════════════════════════════════════════════════════════

let hueco = 0;
async function cita(t: Tienda): Promise<string> {
  const startAt = new Date(Date.now() + (24 * 60 + hueco++ * 45) * 60_000);
  const a = await prisma.barberAppointment.create({
    data: {
      barbershopId: t.ctx.barbershopId,
      clientId: t.cliente,
      barberId: t.barbero,
      status: "CONFIRMED",
      startAt,
      endAt: new Date(startAt.getTime() + 30 * 60_000),
      services: { create: [{ serviceId: t.corte, priceAtBooking: 150 }] },
    },
  });
  return a.id;
}

const vender = (t: Tienda, ctx: BarberContext = t.ctx, clientId = t.cliente) =>
  sellMembership({
    barbershopId: t.ctx.barbershopId,
    clientId,
    membershipId: t.plan,
    paymentMethod: "CASH",
    soldByUserId: ctx.barberUserId,
    puedeAbrirTurno: puedeAbrirTurnoAlCobrar(ctx),
  });
const anticipo = (t: Tienda, appointmentId: string, ctx: BarberContext = t.ctx) =>
  markDepositPaidManually({
    barbershopId: t.ctx.barbershopId,
    appointmentId,
    amount: 100,
    paymentMethod: "CASH",
    soldByUserId: ctx.barberUserId,
    puedeAbrirTurno: puedeAbrirTurnoAlCobrar(ctx),
  });
const regalo = (t: Tienda, ctx: BarberContext = t.ctx) => sellGiftCard(ctx, { amount: 200, paymentMethod: "CASH" });

test("D2: membresía, tarjeta de regalo y anticipo abren el turno automático y entran a su corte", { skip }, async () => {
  const conRegalo = await giftCardsReady(prisma);
  const casos: Array<[string, (t: Tienda) => Promise<{ saleId: string }>, number]> = [
    ["membresía", (t) => vender(t), 500],
    ["anticipo", async (t) => anticipo(t, await cita(t)), 100],
    ...(conRegalo ? ([["regalo", (t: Tienda) => regalo(t), 200]] as Array<[string, (t: Tienda) => Promise<{ saleId: string }>, number]>) : []),
  ];
  for (const [nombre, hacer, monto] of casos) {
    const t = await tienda();
    const r = await hacer(t);
    const ss = await turnos(t);
    assert.equal(ss.length, 1, nombre);
    assert.equal(ss[0].notes, AUTO_OPENED_NOTE, nombre);
    assert.equal(ss[0].openedByUserId, t.ctx.barberUserId, nombre);
    assert.equal(Number(ss[0].openingAmount), 0, nombre);
    const venta = await prisma.barberSale.findUniqueOrThrow({ where: { id: r.saleId } });
    assert.equal(venta.cashSessionId, ss[0].id, `${nombre}: entra al corte`);
    assert.equal((await getCashState(t.ctx)).open?.expectedCash, monto, nombre);
    // Renovar (membresía) y los demás caen al MISMO turno.
    await cobrar(t);
    assert.equal((await turnos(t)).length, 1, nombre);
  }
});

test("D2: renovar una membresía (vigente y vencida) también abre el turno", { skip }, async () => {
  for (const vencida of [false, true]) {
    const t = await tienda();
    const m = await prisma.barberClientMembership.create({
      data: {
        barbershopId: t.ctx.barbershopId, clientId: t.cliente, membershipId: t.plan, status: "ACTIVE",
        startAt: dias(vencida ? 60 : 10), endAt: vencida ? dias(30) : new Date(Date.now() + 20 * DIA), cutsUsed: 0, paymentMethod: "CASH",
      },
    });
    const r = await renewClientMembership({ barbershopId: t.ctx.barbershopId, clientMembershipId: m.id, paymentMethod: "CASH", soldByUserId: t.ctx.barberUserId, puedeAbrirTurno: true });
    const ss = await turnos(t);
    assert.equal(ss.length, 1);
    assert.equal((await prisma.barberSale.findUniqueOrThrow({ where: { id: r.saleId } })).cashSessionId, ss[0].id);
  }
});

test("D2(a): quien vende sin cash.manage cobra si ya hay turno; si no, 409 claro y no queda NADA (ni membresía, ni tarjeta, ni turno)", { skip }, async () => {
  const t = await tienda();
  const vendedor = await usuario(t, "BARBER", ["memberships.sell", "giftcards.sell"]);
  const conRegalo = await giftCardsReady(prisma);
  assert.equal(puedeAbrirTurnoAlCobrar(vendedor), false);
  assert.equal(puedeAbrirTurnoAlCobrar(t.ctx), true);
  assert.equal(puedeAbrirTurnoAlCobrar(verComo(t.ctx)), false);
  assert.equal(puedeAbrirTurnoAlCobrar(await usuario(t, "RECEPTION")), true);
  const sinTurno = (e: unknown) =>
    (e instanceof BarberMembershipError || e instanceof BarberCajaError || e instanceof BarberPaymentsError) && e.code === "NO_OPEN_SESSION" && /Pide a quien cobra en Caja/.test(e.message);
  for (const ctx of [vendedor, verComo(t.ctx)]) {
    await assert.rejects(vender(t, ctx), sinTurno);
    if (conRegalo) await assert.rejects(regalo(t, ctx), sinTurno);
  }
  await assert.rejects(anticipo(t, await cita(t), verComo(t.ctx)), sinTurno);
  assert.equal((await turnos(t)).length, 0);
  assert.equal(await prisma.barberSale.count({ where: { barbershopId: t.ctx.barbershopId } }), 0);
  assert.equal(await prisma.barberClientMembership.count({ where: { barbershopId: t.ctx.barbershopId } }), 0);
  if (conRegalo) {
    const [c] = await prisma.$queryRaw<Array<{ n: number }>>`SELECT COUNT(*)::int AS n FROM "barber_gift_cards" WHERE "barbershopId" = ${t.ctx.barbershopId}`;
    assert.equal(c.n, 0);
  }
  // El automático de AYER tampoco le sirve, y no lo cierra.
  const u = await tienda();
  const vendU = await usuario(u, "BARBER", ["memberships.sell"]);
  const ayer = await cobrar(u, {}, dias(1));
  await assert.rejects(vender(u, vendU), sinTurno);
  assert.equal((await turno(ayer.cashSessionId)).closedAt, null);
  // Con turno de hoy (automático, lo abrió quien cobra) sí vende, en ESE turno.
  const v = await cobrar(t);
  const m = await vender(t, vendedor);
  assert.equal((await prisma.barberSale.findUniqueOrThrow({ where: { id: m.saleId } })).cashSessionId, v.cashSessionId);
  assert.equal((await turnos(t)).length, 1);
});

test("D2(b): DEVOLVER un anticipo nunca abre un turno ni cierra el de ayer", { skip }, async () => {
  const t = await tienda();
  const a = await cita(t);
  await anticipo(t, a);
  await closeCashSession(t.ctx, { countedAmount: 100 });
  const devolver = () => refundDeposit({ barbershopId: t.ctx.barbershopId, appointmentId: a, actorName: "Dueña", actorUserId: t.ctx.barberUserId, paymentMethod: "CASH" });
  const sinTurno = (e: unknown) => e instanceof BarberPaymentsError && e.code === "NO_OPEN_SESSION" && /antes de devolver/.test(e.message);
  await assert.rejects(devolver(), sinTurno);
  assert.equal((await turnos(t)).length, 1, "solo el que ya se cortó");
  assert.equal((await prisma.barberAppointment.findUniqueOrThrow({ where: { id: a } })).depositStatus, "PAID", "sigue pagado");
  // Con el automático de AYER abierto: tampoco entra ahí, ni lo cierra.
  const u = await tienda();
  const b = await cita(u);
  await markDepositPaidManually({ barbershopId: u.ctx.barbershopId, appointmentId: b, amount: 100, paymentMethod: "CASH", soldByUserId: u.ctx.barberUserId, puedeAbrirTurno: true, now: dias(1) });
  await assert.rejects(
    refundDeposit({ barbershopId: u.ctx.barbershopId, appointmentId: b, actorName: "D", actorUserId: u.ctx.barberUserId, paymentMethod: "CASH" }),
    sinTurno,
  );
  const ss = await turnos(u);
  assert.equal(ss.length, 1);
  assert.equal(ss[0].closedAt, null);
});

test("D2: las tres pantallas piden abrir con el permiso de la sesión, no a ciegas; devolver no lo pide", () => {
  const leer = (rel: string) => readFileSync(path.resolve(__dirname, "../../../app/api/barber", rel), "utf8");
  assert.equal(leer("memberships/subscriptions/route.ts").match(/puedeAbrirTurno: puedeAbrirTurnoAlCobrar\(g\.ctx\)/g)?.length, 2);
  assert.equal(leer("deposits/actions/route.ts").match(/puedeAbrirTurno: puedeAbrirTurnoAlCobrar\(g\.ctx\)/g)?.length, 1);
  assert.equal(leer("appointments/[id]/deposit/route.ts").match(/puedeAbrirTurno: puedeAbrirTurnoAlCobrar\(o\.ctx\)/g)?.length, 1);
});

test("D2: una venta que falla (membresía ya vigente, cita cancelada) no deja un turno vacío", { skip }, async () => {
  const t = await tienda();
  await prisma.barberClientMembership.create({
    data: { barbershopId: t.ctx.barbershopId, clientId: t.cliente, membershipId: t.plan, status: "ACTIVE", startAt: dias(1), endAt: new Date(Date.now() + 20 * DIA), cutsUsed: 0, paymentMethod: "CASH" },
  });
  await assert.rejects(vender(t), (e: unknown) => e instanceof BarberMembershipError && e.code === "ALREADY_ACTIVE");
  const a = await cita(t);
  await prisma.barberAppointment.update({ where: { id: a }, data: { status: "CANCELLED" } });
  await assert.rejects(anticipo(t, a), (e: unknown) => e instanceof BarberPaymentsError && e.code === "APPOINTMENT_CLOSED");
  assert.equal((await turnos(t)).length, 0);
});

test("D2: tras un corte de HOY, quien vende sabe que quedó en un turno nuevo", { skip }, async () => {
  const t = await tienda();
  assert.equal((await vender(t)).newSessionAfterCut, null);
  const corte = await closeCashSession(t.ctx, { countedAmount: 500 });
  const r = await anticipo(t, await cita(t));
  assert.equal(r.newSessionAfterCut, corte.session.closedAt);
});

test("D2 CARRERA: los cuatro tipos de cobro a la vez sin turno → un solo turno y todo dentro", { skip }, async () => {
  const conRegalo = await giftCardsReady(prisma);
  for (let i = 0; i < 8; i += 1) {
    const t = await tienda();
    const [c1, c2] = [await cita(t), await cita(t)];
    const r = await Promise.allSettled([
      cobrar(t),
      vender(t),
      anticipo(t, c1),
      anticipo(t, c2),
      ...(conRegalo ? [regalo(t)] : []),
      cobrar(t),
    ]);
    assert.deepEqual(r.filter((x) => x.status === "rejected").map((x) => String((x as PromiseRejectedResult).reason)), [], "ninguno se cae");
    const ss = await turnos(t);
    assert.equal(ss.length, 1);
    assert.equal(await prisma.barberSale.count({ where: { barbershopId: t.ctx.barbershopId, cashSessionId: ss[0].id } }), r.length);
    assert.equal((await getCashState(t.ctx)).open?.expectedCash, 150 * 2 + 500 + 200 + (conRegalo ? 200 : 0));
  }
});

test("D2 CARRERA: renovar y cobrar con la MISMA membresía, los dos primeros del día → nadie se traba", { skip }, async () => {
  let juntos = 0;
  for (let i = 0; i < 10; i += 1) {
    const t = await tienda();
    const m = await prisma.barberClientMembership.create({
      data: { barbershopId: t.ctx.barbershopId, clientId: t.cliente, membershipId: t.plan, status: "ACTIVE", startAt: dias(10), endAt: new Date(Date.now() + 20 * DIA), cutsUsed: 0, paymentMethod: "CASH" },
    });
    // La fila de la membresía, tomada un momento: los dos llegan a pedirla.
    let soltar = () => {};
    const tope = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "barber_client_memberships" WHERE "id" = ${m.id} FOR UPDATE`;
        await new Promise<void>((ok) => (soltar = ok));
      },
      { maxWait: 5000, timeout: 20000 },
    );
    await espera(60);
    const renovar = renewClientMembership({ barbershopId: t.ctx.barbershopId, clientMembershipId: m.id, paymentMethod: "CASH", soldByUserId: t.ctx.barberUserId, puedeAbrirTurno: true });
    await espera(40);
    const usar = cobrar(t, { membershipItemIndex: 0 });
    const todos = Promise.allSettled([renovar, usar]);
    await espera(120);
    soltar();
    await tope;
    const r = await todos;
    assert.deepEqual(r.filter((x) => x.status === "rejected").map((x) => String((x as PromiseRejectedResult).reason)), []);
    assert.equal((await turnos(t)).length, 1);
    juntos += 1;
  }
  assert.equal(juntos, 10);
});

// ═══════════════════════════════════════════════════════════════════════
// R2-1 · Cortar + abrir + cobrar a la vez
// ═══════════════════════════════════════════════════════════════════════

/** Lo único que puede contestar «no» en estas carreras. */
const ESPERADOS = ["SESSION_ALREADY_OPEN", "SESSION_CLOSED", "NO_OPEN_SESSION", "OPENING_DIFFERS"];

async function carreraDeCorte(nombre: string, o: { auto: boolean; cobros: number; dosCortes?: boolean; extra?: (t: Tienda) => Array<Promise<unknown>> }) {
  let abrieron = 0;
  for (let i = 0; i < 12; i += 1) {
    const t = await tienda();
    const id = o.auto ? (await cobrar(t)).cashSessionId! : (await openCashSession(t.ctx, { openingAmount: 0 })).session.id;
    const forzar = i % 2 === 1;
    let soltar = () => {};
    const tope = forzar
      ? prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT "id" FROM "barber_cash_sessions" WHERE "id" = ${id} FOR UPDATE`;
            await new Promise<void>((ok) => (soltar = ok));
          },
          { maxWait: 5000, timeout: 20000 },
        )
      : Promise.resolve();
    if (forzar) await espera(60);
    const corte = closeCashSession(t.ctx, { countedAmount: 150, sessionId: id });
    if (forzar) await espera(60);
    const cobros = Array.from({ length: o.cobros }, () => cobrar(t));
    const extra = o.extra?.(t) ?? [];
    if (forzar) await espera(60);
    // La segunda pestaña que corta el MISMO turno (en vez de alguien que abre).
    const abrir = o.dosCortes ? closeCashSession(t.ctx, { countedAmount: 150, sessionId: id }) : openCashSession(t.ctx, { openingAmount: 0, confirmDifference: true });
    const todos = Promise.allSettled<unknown>([corte, abrir, ...cobros, ...extra]);
    if (forzar) await espera(120);
    soltar();
    await tope;
    const r = await todos;
    r.forEach((x, k) => {
      if (x.status === "fulfilled") return;
      const e = x.reason as unknown;
      assert.ok(k < 2, `${nombre} ${i}: el cobro no se cae — ${String(e)}`);
      assert.ok(e instanceof BarberCajaError && ESPERADOS.includes(e.code), `${nombre} ${i}: ${k === 0 ? "cortar" : "abrir"} → ${String(e)}`);
    });
    if (r[1].status === "fulfilled") abrieron += 1;
    // Nada perdido: un solo turno abierto y cada ticket en un turno.
    const ss = await turnos(t);
    assert.ok(ss.filter((s) => s.closedAt === null).length <= 1);
    const ventas = await prisma.barberSale.findMany({ where: { barbershopId: t.ctx.barbershopId } });
    assert.equal(ventas.length, (o.auto ? 1 : 0) + o.cobros + extra.length);
    assert.ok(ventas.every((v) => ss.some((s) => s.id === v.cashSessionId)));
    for (const s of ss.filter((x) => x.closedAt)) {
      const suyos = ventas.filter((v) => v.cashSessionId === s.id).reduce((a, v) => a + Number(v.total), 0);
      assert.equal(Number(s.expectedAmount), Number(s.openingAmount) + suyos, "el esperado del corte es el de sus tickets");
    }
  }
  if (!o.dosCortes) assert.ok(abrieron > 0, "alguna vez abrió");
}

test("R2-1 CARRERA: «Poner fondo» + cortar + 1 cobro → nadie se traba", { skip }, () => carreraDeCorte("fondo+1", { auto: true, cobros: 1 }));
test("R2-1 CARRERA: «Poner fondo» + cortar + 2 cobros → nadie se traba", { skip }, () => carreraDeCorte("fondo+2", { auto: true, cobros: 2 }));
test("R2-1 CARRERA: cortar a mano + abrir + 2 cobros → nadie se traba", { skip }, () => carreraDeCorte("mano+2", { auto: false, cobros: 2 }));
test("R2-1 CARRERA: DOS cortes del mismo turno (dos pestañas) + 2 cobros → nadie se traba", { skip }, async () => {
  await carreraDeCorte("dos cortes", { auto: false, cobros: 2, dosCortes: true });
  await carreraDeCorte("dos cortes, automático", { auto: true, cobros: 2, dosCortes: true });
});
test("R2-1 CARRERA: cortar + abrir + un cobro y una membresía (D2) → nadie se traba", { skip }, () =>
  carreraDeCorte("membresía", { auto: false, cobros: 1, extra: (t) => [vender(t)] }));

// ═══════════════════════════════════════════════════════════════════════
// R2-2 · «Sin contar» en negativo
// ═══════════════════════════════════════════════════════════════════════

/** Corte deja $1,000; al otro día un automático cobra $150 y salen `sale`. */
async function salioDeMas(sale: number): Promise<Tienda> {
  const t = await tienda();
  await corteAMano(t, 2, 1000);
  await cobrar(t, {}, dias(1));
  await createCashMovement(t.ctx, { type: "EXPENSE", amount: sale, category: "SUPPLIES" }, dias(1));
  await getCashState(t.ctx);
  return t;
}

test("R2-2: más salidas que efectivo → «menos $350.00 que salieron de…», sin signos raros, y el fondo del corte aparte", { skip }, async (tc) => {
  if (!(await cashMovementsReady(prisma))) return tc.skip(SIN_CAJA_COMPLETA);
  const t = await salioDeMas(500);
  const st = await getCashState(t.ctx);
  assert.deepEqual(st.uncounted, { amount: -350, sessions: 1 });
  assert.equal(st.suggestedOpening, 650);
  assert.equal(st.lastLeft, 1000, "lo que dejó el corte, sin restar nada en la pantalla");
  await assert.rejects(openCashSession(t.ctx, { openingAmount: 1000 }), (e: unknown) => {
    assert.ok(e instanceof BarberCajaError && e.code === "OPENING_DIFFERS");
    assert.match(e.message, /se dejaron \$1000\.00 de fondo, menos \$350\.00 que salieron de 1 turno que se cerró solo \(quedan \$650\.00\) y vas a abrir con \$1000\.00/);
    assert.doesNotMatch(e.message, /−|\$-|sin contar/);
    assert.deepEqual(e.details, { suggested: 650, difference: 350, uncounted: { amount: -350, sessions: 1 }, left: 1000 });
    return true;
  });
  await openCashSession(t.ctx, { openingAmount: 650 });
  const corte = await closeCashSession(t.ctx, { countedAmount: 650 });
  assert.equal(corte.session.notes, "El fondo ya descuenta $350.00 que salieron de 1 turno que se cerró solo: el último corte dejó $1000.00 (quedan $650.00).");
});

test("R2-2: si salió más de lo que había, el fondo es $0 y la nota lo dice", { skip }, async (tc) => {
  if (!(await cashMovementsReady(prisma))) return tc.skip(SIN_CAJA_COMPLETA);
  const t = await salioDeMas(1350); // el caso de ws6-t3: −1200 sobre $1,000
  const st = await getCashState(t.ctx);
  assert.equal(st.suggestedOpening, 0);
  assert.equal(st.lastLeft, 1000, "no $1,200");
  await openCashSession(t.ctx, { openingAmount: 0 });
  const corte = await closeCashSession(t.ctx, { countedAmount: 0 });
  assert.equal(
    corte.session.notes,
    "El fondo ya descuenta $1200.00 que salieron de 1 turno que se cerró solo: el último corte dejó $1000.00 (quedan $0.00: salió más efectivo del que había).",
  );
  // Al cortar un automático que empezó en otra cifra: mismo texto.
  const u = await salioDeMas(500);
  await cobrar(u);
  await assert.rejects(closeCashSession(u.ctx, { countedAmount: 150 }), (e: unknown) => {
    assert.ok(e instanceof BarberCajaError && e.code === "OPENING_DIFFERS");
    assert.match(e.message, /El último corte dejó \$1000\.00 de fondo, menos \$350\.00 que salieron de 1 turno que se cerró solo \(quedan \$650\.00\) en el cajón/);
    return true;
  });
  const c = await closeCashSession(u.ctx, { countedAmount: 150, confirmDifference: true });
  assert.match(c.session.notes ?? "", /se dejaron \$1000\.00, menos \$350\.00 que salieron de 1 turno que se cerró solo \(quedan \$650\.00\) y este turno se abrió solo con \$0\.00 \(faltan \$650\.00\)/);
});

test("R2-2: fondo no anotado y neto negativo → nota entendible", { skip }, async (tc) => {
  if (!(await cashMovementsReady(prisma))) return tc.skip(SIN_CAJA_COMPLETA);
  const t = await tienda();
  await openCashSession(t.ctx, { openingAmount: 0 }, new Date(dias(2).getTime() - 3_600_000));
  await closeCashSession(t.ctx, { countedAmount: 0 }, dias(2));
  await cobrar(t, {}, dias(1));
  await createCashMovement(t.ctx, { type: "EXPENSE", amount: 200, category: "SUPPLIES" }, dias(1));
  const st = await getCashState(t.ctx);
  assert.equal(st.suggestedOpening, null);
  assert.equal(st.lastLeft, null);
  await openCashSession(t.ctx, { openingAmount: 0 });
  const corte = await closeCashSession(t.ctx, { countedAmount: 0 });
  assert.equal(corte.session.notes, "Desde el último corte, sin contar: $50.00 que salieron de 1 turno que se cerró solo (más de lo que entró en efectivo).");
});
