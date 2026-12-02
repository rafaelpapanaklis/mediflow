// ═══════════════════════════════════════════════════════════════════════
// Cobrar SIN abrir caja (ws6-t2, 2-dic-2026) contra una base REAL y local.
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/cobro-sin-turno-integration.test.ts
//
//   · sin turno, cobrar abre uno automático ($0, lo abre quien cobra);
//   · muchos cobros A LA VEZ sin turno → UN solo turno (conexiones distintas);
//   · el automático de AYER no recibe cobros de hoy; se cierra solo, sin conteo;
//   · un turno abierto A MANO —también el de ayer— no se toca;
//   · quien lleva su caja le pone su fondo al automático y sigue como siempre;
//   · sin permiso de cobrar → 403 y no se abre nada;
//   · un cobro que falla no deja turno vacío.
// Con PGlite (una sola sesión) la carrera no se ve: córrelo con Postgres.
// ═══════════════════════════════════════════════════════════════════════
import "./_sin-server-only";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";
import type { BarberContext } from "@/lib/barber-auth";
import { BarberCajaError } from "@/lib/barber/commissions";
import { BarberForbiddenError } from "@/lib/barber/permissions";
import {
  cancelSale,
  closeCashSession,
  createSale,
  getCashSessionSummary,
  getCashState,
  getOpenCashSession,
  listCortes,
  moneyErrorResponse,
  openCashSession,
} from "@/lib/barber/cash";
import { createCashMovement } from "@/lib/barber/caja-movimientos";
import { cortesCsv, type CortesCsvLabels } from "@/lib/barber/caja-csv";
import { cashMovementsReady, lockOpenSessionShared } from "@/lib/barber/cash-movements";
import { FALLBACK_BARBER_PLAN_CONFIG } from "@/lib/barber/plan-shared";
import { AUTO_CLOSED_NOTE, AUTO_OPENED_NOTE } from "@/lib/barber/turno-auto-core";
import { BASE_LOCAL as HAS_DB, skip } from "./_base-local";

const RUN = `cst${Date.now().toString(36)}`;
const TZ = "America/Mexico_City";
const F = FALLBACK_BARBER_PLAN_CONFIG.PROFESIONAL.features;
const DIA = 86_400_000;
/** Estas usan gastos o el fondo del último corte: sin ese SQL no existen. */
const SIN_CAJA_COMPLETA = "sql/barber_caja_completa.sql no está pegado en esta base local";
let n = 0;

interface Tienda {
  ctx: BarberContext;
  corte: string;
  barbero: string;
  cliente: string;
}

async function tienda(): Promise<Tienda> {
  n += 1;
  const s = await prisma.barbershop.create({
    data: { name: `Sin turno ${n}`, slug: `${RUN}-${n}`, plan: "PROFESIONAL", subscriptionStatus: "active", timezone: TZ },
  });
  const user = await prisma.barberUser.create({
    data: { barbershopId: s.id, supabaseId: `${RUN}-${n}`, email: `${RUN}-${n}@test.local`, firstName: "Dueña", lastName: `D${n}`, role: "OWNER" },
  });
  const barbero = await prisma.barber.create({ data: { barbershopId: s.id, name: "Beto", commissionType: "COMMISSION", commissionPct: 50 } });
  const corte = await prisma.barberService.create({ data: { barbershopId: s.id, name: "Corte", durationMin: 30, price: 150 } });
  const cliente = await prisma.barberClient.create({ data: { barbershopId: s.id, name: "Cli", phone: `555${String(n).padStart(7, "0")}` } });
  return {
    ctx: { barberUserId: user.id, barbershopId: s.id, barbershop: s, user, barber: null, role: "OWNER" } as BarberContext,
    corte: corte.id,
    barbero: barbero.id,
    cliente: cliente.id,
  };
}

async function usuario(t: Tienda, role: "RECEPTION" | "BARBER", permissionsOverride: string[] = []): Promise<BarberContext> {
  n += 1;
  const user = await prisma.barberUser.create({
    data: { barbershopId: t.ctx.barbershopId, supabaseId: `${RUN}-u${n}`, email: `${RUN}-u${n}@test.local`, firstName: "Uso", lastName: `U${n}`, role, permissionsOverride },
  });
  return { ...t.ctx, barberUserId: user.id, user, role } as BarberContext;
}

const cobrar = (t: Tienda, extra: Record<string, unknown> = {}, now?: Date, ctx: BarberContext = t.ctx) =>
  createSale(ctx, { items: [{ kind: "service", id: t.corte }], barberId: t.barbero, clientId: t.cliente, paymentMethod: "CASH", ...extra }, F, now);

const turnos = (t: Tienda) => prisma.barberCashSession.findMany({ where: { barbershopId: t.ctx.barbershopId }, orderBy: { openedAt: "asc" } });

const conCodigo = (code: string) => (e: unknown) => e instanceof BarberCajaError && e.code === code;

after(async () => {
  if (!HAS_DB) return;
  const ids = (await prisma.barbershop.findMany({ where: { slug: { startsWith: `${RUN}-` } }, select: { id: true } })).map((s) => s.id);
  await prisma.$executeRaw`DELETE FROM "barber_cash_movements" WHERE "barbershopId" = ANY(${ids}::text[])`.catch(() => 0);
  await prisma.barberCommissionEntry.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberSaleItem.deleteMany({ where: { sale: { barbershopId: { in: ids } } } });
  await prisma.barberSale.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberCashSession.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barbershop.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

test("sin turno: cobrar abre uno automático con $0, lo abre quien cobra y el ticket entra a su corte", { skip }, async (tc) => {
  if (!(await cashMovementsReady(prisma))) return tc.skip(SIN_CAJA_COMPLETA);
  const t = await tienda();
  const recep = await usuario(t, "RECEPTION");
  const sale = await cobrar(t, { tip: 20 }, undefined, recep);
  const [s, ...mas] = await turnos(t);
  assert.equal(mas.length, 0);
  assert.equal(s.closedAt, null);
  assert.equal(Number(s.openingAmount), 0);
  assert.equal(s.openedByUserId, recep.barberUserId);
  assert.equal(s.notes, AUTO_OPENED_NOTE);
  assert.equal(sale.cashSessionId, s.id, "el ticket entra al turno");

  const state = await getCashState(t.ctx);
  assert.equal(state.open?.session.auto, true, "Caja lo ve con su etiqueta");
  assert.equal(state.open?.session.notes, null, "la marca interna no viaja a la pantalla");
  assert.equal(state.open?.expectedCash, 170, "efectivo + propina, sin fondo");
  // Comisión y propina como cualquier otro cobro.
  const com = await prisma.barberCommissionEntry.findMany({ where: { saleId: sale.id } });
  assert.equal(com.length, 1);
  assert.equal(Number(com[0].base), 150);
  assert.equal(sale.tip, 20);

  // Su corte a mano, normal.
  const corte = await closeCashSession(t.ctx, { countedAmount: 170, leftForNext: 100 });
  assert.equal(corte.session.difference, 0);
  assert.equal(corte.session.auto, true);
  assert.equal(corte.session.autoClosed, false);
  assert.equal((await getCashState(t.ctx)).suggestedOpening, 100);
  // Y cobrar DESPUÉS del corte vuelve a abrir otro, sin pedir nada.
  const otro = await cobrar(t);
  assert.notEqual(otro.cashSessionId, sale.cashSessionId);
  assert.equal((await turnos(t)).length, 2);
});

test("CARRERA: muchos cobros a la vez sin turno → un solo turno automático y todos los tickets dentro", { skip }, async () => {
  for (let vuelta = 0; vuelta < 5; vuelta++) {
    const t = await tienda();
    const r = await Promise.allSettled(Array.from({ length: 5 }, () => cobrar(t)));
    const fallos = r.filter((x) => x.status === "rejected").map((x) => String((x as PromiseRejectedResult).reason));
    assert.deepEqual(fallos, [], "ningún cobro se cae");
    const ss = await turnos(t);
    assert.equal(ss.length, 1, "un solo turno");
    const enTurno = await prisma.barberSale.count({ where: { barbershopId: t.ctx.barbershopId, cashSessionId: ss[0].id } });
    assert.equal(enTurno, 5);
  }
});

test("CARRERA: cobrar y abrir caja a mano a la vez → un solo turno, y con su fondo", { skip }, async () => {
  for (let vuelta = 0; vuelta < 5; vuelta++) {
    const t = await tienda();
    const [venta, abrir] = await Promise.allSettled([cobrar(t), openCashSession(t.ctx, { openingAmount: 1000 })]);
    assert.equal(venta.status, "fulfilled", String((venta as PromiseRejectedResult).reason ?? ""));
    assert.equal(abrir.status, "fulfilled", String((abrir as PromiseRejectedResult).reason ?? ""));
    const ss = await turnos(t);
    assert.equal(ss.length, 1);
    assert.equal(Number(ss[0].openingAmount), 1000);
    assert.equal((await getCashState(t.ctx)).open?.session.auto, false);
    assert.equal((await getCashState(t.ctx)).open?.expectedCash, 1150);
  }
});

test("AYER: el automático de ayer no recibe cobros de hoy; se cierra solo sin inventar conteo y hoy se abre otro", { skip }, async (tc) => {
  if (!(await cashMovementsReady(prisma))) return tc.skip(SIN_CAJA_COMPLETA);
  const t = await tienda();
  const ahora = new Date();
  const ayer = new Date(ahora.getTime() - DIA);
  const deAyer = await cobrar(t, {}, ayer);
  await createCashMovement(t.ctx, { type: "EXPENSE", amount: 30, category: "SUPPLIES" }, ayer);
  // Cinco cobros a la vez al día siguiente: uno solo cierra el de ayer y uno solo abre el de hoy.
  const r = await Promise.allSettled(Array.from({ length: 5 }, () => cobrar(t, {}, ahora)));
  assert.deepEqual(r.filter((x) => x.status === "rejected").map((x) => String((x as PromiseRejectedResult).reason)), []);
  const ss = await turnos(t);
  assert.equal(ss.length, 2);
  const [viejo, nuevo] = ss;
  assert.equal(viejo.id, deAyer.cashSessionId);
  assert.ok(viejo.closedAt && viejo.closedAt.getTime() >= ayer.getTime() && viejo.closedAt.getTime() < nuevo.openedAt.getTime(), "cerrado al final de SU día");
  assert.equal(viejo.countedAmount, null, "nadie contó");
  assert.equal(viejo.closedByUserId, null);
  assert.equal(Number(viejo.expectedAmount), 120, "150 − 30 del gasto, congelado");
  assert.equal(viejo.notes, `${AUTO_OPENED_NOTE}\n${AUTO_CLOSED_NOTE}`);
  assert.equal(nuevo.closedAt, null);
  assert.equal(await prisma.barberSale.count({ where: { cashSessionId: viejo.id } }), 1);
  assert.equal(await prisma.barberSale.count({ where: { cashSessionId: nuevo.id } }), 5);
  const resumen = await getCashSessionSummary(t.ctx, viejo.id);
  assert.equal(resumen.session.autoClosed, true);
  assert.equal(resumen.session.difference, null);
  assert.equal(resumen.session.notes, null);
  // Como cualquier turno cerrado: su ticket ya no se cancela.
  await assert.rejects(cancelSale(t.ctx, deAyer.id, { reason: "x" }), conCodigo("SESSION_CLOSED"));
});

test("AYER sin cobros hoy: entrar a Caja cierra el automático viejo y no lo enseña; tampoco entran gastos de hoy", { skip }, async (tc) => {
  if (!(await cashMovementsReady(prisma))) return tc.skip(SIN_CAJA_COMPLETA);
  const t = await tienda();
  const ayer = new Date(Date.now() - DIA);
  const v = await cobrar(t, {}, ayer);
  // Antes de que nadie entre a Caja: un gasto de hoy va «fuera de caja», no al corte de ayer.
  const g = await createCashMovement(t.ctx, { type: "EXPENSE", amount: 10, category: "SUPPLIES" });
  assert.equal(g.outsideSession, true);
  await assert.rejects(createCashMovement(t.ctx, { type: "WITHDRAWAL", amount: 10 }), conCodigo("NO_OPEN_SESSION"));
  assert.equal(await getOpenCashSession(t.ctx.barbershopId, TZ), null);
  const state = await getCashState(t.ctx);
  assert.equal(state.open, null);
  assert.equal(state.history[0].id, v.cashSessionId);
  assert.equal(state.history[0].autoClosed, true);
  assert.equal((await turnos(t)).length, 1, "entrar a Caja no abre nada");
  assert.equal((await getCashState(t.ctx)).history.length, 1, "otra vez: no pasa nada");
});

test("el MISMO día en la zona de la barbería (aunque en UTC ya sea otro) sigue siendo el mismo turno", { skip }, async () => {
  const t = await tienda();
  // 1-dic 17:30 y 23:59 en Ciudad de México = 23:30 del 1 y 05:59 del 2 en UTC.
  const tarde = new Date("2026-12-01T23:30:00Z");
  const noche = new Date("2026-12-02T05:59:00Z");
  const despues = new Date("2026-12-02T06:01:00Z"); // 00:01 del 2 en CDMX
  const a = await cobrar(t, {}, tarde);
  const b = await cobrar(t, {}, noche);
  assert.equal(a.cashSessionId, b.cashSessionId);
  const c = await cobrar(t, {}, despues);
  assert.notEqual(c.cashSessionId, a.cashSessionId, "pasada la medianoche local es otro turno");
  const [viejo] = await turnos(t);
  assert.equal(viejo.closedAt?.toISOString(), "2026-12-02T05:59:59.999Z");
});

test("MANUAL intacto: un turno a mano recibe el cobro y conserva fondo, notas y quién lo abrió; el de ayer tampoco se cierra", { skip }, async () => {
  const t = await tienda();
  const recep = await usuario(t, "RECEPTION");
  const ayer = new Date(Date.now() - 2 * DIA);
  const manual = await openCashSession(recep, { openingAmount: 1000, notes: "mañana" }, ayer);
  // Otro sin nota (lo normal en Barba Negra): con NULL también se respeta.
  const t2 = await tienda();
  const sinNota = await openCashSession(t2.ctx, { openingAmount: 350 }, ayer);
  const v = await cobrar(t);
  const v2 = await cobrar(t2);
  assert.equal(v.cashSessionId, manual.session.id);
  assert.equal(v2.cashSessionId, sinNota.session.id);
  for (const [x, m] of [[t, manual], [t2, sinNota]] as const) {
    const st = await getCashState(x.ctx);
    assert.equal(st.open?.session.id, m.session.id, "sigue abierto: los manuales no se cierran solos");
    assert.equal(st.open?.session.auto, false);
    assert.equal(st.open?.session.openedByUserId, m.session.openedByUserId);
    assert.equal(st.open?.session.notes, m.session.notes);
    assert.equal(st.open?.expectedCash, m.session.openingAmount + 150);
    assert.equal((await turnos(x)).length, 1);
    await assert.rejects(openCashSession(x.ctx, { openingAmount: 0 }), conCodigo("SESSION_ALREADY_OPEN"));
  }
});

test("poner fondo a un turno automático de hoy: deja de ser automático, conserva los tickets y solo se puede una vez", { skip }, async (tc) => {
  if (!(await cashMovementsReady(prisma))) return tc.skip(SIN_CAJA_COMPLETA);
  const t = await tienda();
  const recep = await usuario(t, "RECEPTION");
  // Último corte dejó $1,000: el turno automático de en medio no borra ese fondo.
  await openCashSession(t.ctx, { openingAmount: 1000 }, new Date(Date.now() - 3 * DIA));
  await closeCashSession(t.ctx, { countedAmount: 1000, leftForNext: 1000 }, new Date(Date.now() - 3 * DIA + 1000));
  await cobrar(t, {}, new Date(Date.now() - DIA)); // automático de ayer
  const v = await cobrar(t, {}); // hoy: cierra el de ayer y abre otro
  const st = await getCashState(t.ctx);
  assert.equal(st.open?.session.auto, true);
  assert.equal(st.suggestedOpening, 1000, "se sigue sugiriendo el fondo del último corte de verdad");
  await assert.rejects(openCashSession(recep, { openingAmount: 500 }), conCodigo("OPENING_DIFFERS"));
  const mio = await openCashSession(recep, { openingAmount: 1000, notes: "turno tarde" });
  assert.equal(mio.session.id, v.cashSessionId);
  assert.equal(mio.session.auto, false);
  assert.equal(mio.session.openingAmount, 1000);
  assert.equal(mio.session.openedByUserId, recep.barberUserId);
  assert.match(mio.session.notes ?? "", /Se abrió solo al cobrar; después se le puso este fondo\.\nturno tarde/);
  assert.equal(mio.expectedCash, 1150);
  await assert.rejects(openCashSession(recep, { openingAmount: 0, confirmDifference: true }), conCodigo("SESSION_ALREADY_OPEN"));
  const corte = await closeCashSession(t.ctx, { countedAmount: 1150 });
  assert.equal(corte.session.difference, 0);
});

test("abrir caja a mano con un automático de AYER abierto: se cierra el de ayer y se abre el suyo", { skip }, async () => {
  const t = await tienda();
  const v = await cobrar(t, {}, new Date(Date.now() - DIA));
  const mio = await openCashSession(t.ctx, { openingAmount: 200 });
  assert.notEqual(mio.session.id, v.cashSessionId);
  assert.equal(mio.session.openingAmount, 200);
  const ss = await turnos(t);
  assert.equal(ss.length, 2);
  assert.ok(ss[0].closedAt && ss[0].countedAmount === null);
});

test("PERMISOS: sin cash.manage → 403 y no se abre ningún turno; con permiso de cobrar (barbero) sí", { skip }, async () => {
  const t = await tienda();
  const sin = await usuario(t, "BARBER", ["agenda.view", "cash.view"]);
  await assert.rejects(cobrar(t, {}, undefined, sin), (e: unknown) => {
    assert.ok(e instanceof BarberForbiddenError && e.permission === "cash.manage");
    assert.equal(moneyErrorResponse(e).status, 403, "la API contesta 403");
    return true;
  });
  assert.equal((await turnos(t)).length, 0);
  const con = await usuario(t, "BARBER", ["agenda.view", "cash.view", "cash.manage"]);
  const v = await cobrar(t, {}, undefined, con);
  assert.ok(v.cashSessionId);
});

test("un cobro que falla no deja un turno vacío abierto", { skip }, async () => {
  const t = await tienda();
  await assert.rejects(createSale(t.ctx, { items: [{ kind: "service", id: "no-existe" }], paymentMethod: "CASH" }, F));
  await assert.rejects(cobrar(t, { appointmentId: "no-existe" }), conCodigo("APPOINTMENT_NOT_FOUND"));
  assert.equal((await turnos(t)).length, 0);
});

test("AISLAMIENTO: el turno abierto de otra barbería no sirve; cada una abre el suyo", { skip }, async () => {
  const a = await tienda();
  const b = await tienda();
  await openCashSession(a.ctx, { openingAmount: 500 });
  const v = await cobrar(b);
  const [s] = await turnos(b);
  assert.equal(v.cashSessionId, s.id);
  assert.equal(s.barbershopId, b.ctx.barbershopId);
  assert.equal((await turnos(a)).length, 1);
  assert.equal(await prisma.barberSale.count({ where: { cashSessionId: (await turnos(a))[0].id } }), 0);
});

test("nadie puede escribir la marca a mano en la nota del turno", { skip }, async () => {
  const t = await tienda();
  await assert.rejects(openCashSession(t.ctx, { openingAmount: 0, notes: AUTO_OPENED_NOTE }), conCodigo("INVALID_INPUT"));
  await openCashSession(t.ctx, { openingAmount: 0 });
  await assert.rejects(closeCashSession(t.ctx, { countedAmount: 0, notes: `ok\n${AUTO_CLOSED_NOTE}` }), conCodigo("INVALID_INPUT"));
});

test("Cortes y su CSV: la fila del automático dice que se abrió y se cerró solo, sin la marca interna", { skip }, async () => {
  const t = await tienda();
  const ahora = new Date("2026-11-20T18:00:00Z");
  await cobrar(t, {}, new Date(ahora.getTime() - DIA));
  await cobrar(t, {}, ahora);
  const rows = await listCortes(t.ctx, "2026-11");
  const vieja = rows.find((r) => r.closedAt)!;
  assert.equal(vieja.auto, true);
  assert.equal(vieja.autoClosed, true);
  const L = new Proxy({}, { get: (_o, k) => `<${String(k)}>` }) as unknown as CortesCsvLabels;
  const csv = cortesCsv(rows, L, TZ);
  assert.match(csv, /<auto>/);
  assert.match(csv, /<autoClosed>/);
  assert.ok(!csv.includes("[turno-auto]"));
});

test("lockOpenSessionShared: manual de ayer sí, automático de ayer no, automático de hoy sí", { skip }, async () => {
  const ayer = new Date(Date.now() - DIA);
  const casos: Array<[string | null, Date, boolean]> = [
    [null, ayer, true],
    ["nota cualquiera", ayer, true],
    [AUTO_OPENED_NOTE, ayer, false],
    [AUTO_OPENED_NOTE, new Date(), true],
  ];
  for (const [notes, openedAt, vigente] of casos) {
    const t = await tienda();
    await prisma.barberCashSession.create({ data: { barbershopId: t.ctx.barbershopId, openedByUserId: t.ctx.barberUserId, notes, openedAt } });
    const r = await prisma.$transaction((tx) => lockOpenSessionShared(tx, t.ctx.barbershopId));
    assert.equal(r !== null, vigente, `${notes} / ${openedAt.toISOString()}`);
  }
});
