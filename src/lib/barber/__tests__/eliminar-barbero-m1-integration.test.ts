// ═══════════════════════════════════════════════════════════════════════
// ELIMINAR UN BARBERO — M1 de la revisión de ws6-t3 (ws6-t1, 27-nov-2026).
//
// Rafael: «Guardarlas sin barbero». Al eliminar a un barbero, sus comisiones
// y sueldos pagados NO se borran: se quedan sin barbero, con su dinero, como
// «Barbero eliminado». Los números de los meses pasados en Inicio, Caja,
// Reportes y Comisiones NO cambian, y su comisión pendiente se puede seguir
// viendo y marcar pagada después.
//
// Rutas REALES con el getBarberContext REAL contra un Postgres LOCAL con el
// esquema y los sql/barber*.sql. Esta suite DESPEGA y vuelve a PEGAR
// sql/barber_eliminar_barbero.sql en esa base local (prueba el «antes» y el
// «después» del SQL): no correrla a la vez que otra suite de barber.
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     unshare -rn npx tsx --test src/lib/barber/__tests__/eliminar-barbero-m1-integration.test.ts
// ═══════════════════════════════════════════════════════════════════════
import { sesion, llamar, type Resp } from "./_permisos-arnes";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { ALTA_ANTIGUA, BASE_LOCAL as HAS_DB, skip } from "./_base-local";
import { despegarSqlEliminar, pegarSqlEliminar } from "./_sql-eliminar-barbero";
import { PLAN_ELIMINAR_BARBERO, pideSqlEliminar } from "../eliminar-barbero-core";
import { addDayKey, rangeSince, salaryForRange, chairRentForRange } from "../sueldo-core";
import { costoBarberos } from "../caja-dinero";

const API = path.resolve(__dirname, "../../../app/api/barber");
const ruta = (rel: string) => import(path.join(API, rel, "route.ts")) as Promise<Record<string, Parameters<typeof llamar>[0]>>;

// ── 1. Puras ────────────────────────────────────────────────────────────

test("M1 plan: comisiones y sueldos pagados ya NO se borran; se desenlazan marcados con la foto", () => {
  const paso = new Map(PLAN_ELIMINAR_BARBERO.map((p) => [p.tabla, p]));
  for (const t of ["barber_commission_entries", "barber_salary_payments", "barber_cash_movements"]) {
    assert.equal(paso.get(t)?.accion, "desenlazar", t);
    assert.equal(paso.get(t)?.marca, true, `${t} lleva deletedBarberId`);
  }
  assert.ok(!PLAN_ELIMINAR_BARBERO.some((p) => p.accion === "borrar" && /commission|salary|cash|sales/.test(p.tabla)), "nada de dinero en «borrar»");
});

test("M1: sin el SQL, ¿a quién no se le puede eliminar? a quien tiene dinero, sueldo o renta", () => {
  const nada = { comisiones: 0, sueldos: 0, pagosCaja: 0, costoFijo: false };
  assert.equal(pideSqlEliminar(nada), false);
  assert.equal(pideSqlEliminar({ ...nada, comisiones: 1 }), true);
  assert.equal(pideSqlEliminar({ ...nada, sueldos: 1 }), true);
  assert.equal(pideSqlEliminar({ ...nada, pagosCaja: 1 }), true);
  assert.equal(pideSqlEliminar({ ...nada, costoFijo: true }), true);
});

test("M1 hasta: sueldo y renta de un eliminado cuentan de su alta al día en que se eliminó (incluido)", () => {
  assert.deepEqual(rangeSince("2026-11-01", "2026-12-01", "2026-09-01", "2026-11-11"), { from: "2026-11-01", to: "2026-11-11" });
  assert.deepEqual(rangeSince("2026-10-01", "2026-11-01", null, "2026-11-11"), { from: "2026-10-01", to: "2026-11-01" }, "un mes pasado completo");
  assert.equal(addDayKey("2026-11-30", 1), "2026-12-01");
  const sal = { amount: 9000, period: "MONTHLY" as const };
  const nov = salaryForRange(sal, "2026-11-01", "2026-11-11");
  assert.equal(nov.amount.toNumber(), 3000, "10 de 30 días");
  assert.equal(chairRentForRange(3000, "2026-12-01", "2027-01-01", "2026-01-01", "2026-11-11").amount.toNumber(), 0, "después de eliminarlo, nada");
  // Ganancia: el mismo costo antes (fila del barbero) y después (su foto) en un mes pasado.
  const vivo = costoBarberos({
    entries: new Map([["b", 500]]),
    barbers: [{ id: "s", commissionType: "SALARY", isActive: true, chairRent: null, salary: sal, since: "2020-01-01" }],
    fromDay: "2026-10-01",
    toDay: "2026-11-01",
  });
  const foto = costoBarberos({
    entries: new Map([["__eliminados", 500]]),
    barbers: [{ id: "s", commissionType: "SALARY", isActive: true, chairRent: null, salary: sal, since: "2020-01-01", until: "2026-11-11" }],
    fromDay: "2026-10-01",
    toDay: "2026-11-01",
  });
  assert.deepEqual(foto, vivo);
});

// ── 2. Integración ──────────────────────────────────────────────────────

const RUN = `m1${Date.now().toString(36)}`;
const TZ = "America/Mexico_City";
const OCT = "2026-10";
let prisma: typeof import("@/lib/prisma")["prisma"];
const sb: Record<string, string> = {};
const uid: Record<string, string> = {};
let shopA: string; // S1: Beto a comisión
let shopB: string; // sueldo y renta de silla
let beto: string;
let lalo: string;
let nico: string; // sin dinero: se puede eliminar aun sin el SQL
let sara: string; // sueldo mensual
let rita: string; // renta de silla
let corte: string;
let entradaBeto: string;
let rangoOct: { start: Date; end: Date };
let rangoDic: { start: Date; end: Date };

async function persona(shop: string, tag: string, role: "OWNER" | "MANAGER" | "RECEPTION" | "BARBER", barberId: string | null = null) {
  const supabaseId = `${RUN}-${tag}`;
  const u = await prisma.barberUser.create({
    data: { barbershopId: shop, supabaseId, email: `${supabaseId}@test.local`, firstName: tag, lastName: "Prueba", role, barberId },
  });
  sb[tag] = supabaseId;
  uid[tag] = u.id;
}

async function como(
  tag: string,
  rel: string,
  metodo: string,
  opts: { body?: unknown; params?: Record<string, string>; query?: string; sede: string },
): Promise<Resp> {
  sesion.supabaseId = sb[tag];
  sesion.pinSede = metodo === "GET" ? null : opts.sede;
  const mod = await ruta(rel);
  return llamar(mod[metodo], {
    method: metodo,
    url: `http://localhost/api/barber/${rel}${opts.query ? `?${opts.query}` : ""}`,
    body: opts.body,
    params: opts.params,
  });
}

const ex = (sql: string, ...v: unknown[]) => prisma.$executeRawUnsafe(sql, ...v);
const n = async (sql: string, ...v: unknown[]) => Number(((await prisma.$queryRawUnsafe(sql, ...v)) as Array<{ n: number }>)[0].n);

async function ganancia(shop: string, r: { start: Date; end: Date }): Promise<{ profit: number; commission: number; salary: number; chairRent: number }> {
  const { cargarDineroDeSedes } = await import("../caja-dinero");
  const d = await cargarDineroDeSedes([shop], { from: r.start, to: r.end }, { tz: TZ });
  assert.ok(d, "hay dinero (sql de caja completa)");
  const c = d!.dinero.barberCost!;
  return { profit: d!.dinero.profit!, commission: c.commission, salary: c.salary, chairRent: c.chairRent };
}

interface FilaComision {
  barberId: string;
  deleted?: boolean;
  barberName: string;
  commissionTotal: number;
  commissionPending: number;
  totalToPay: number;
  paidTotal: number;
  salaryPending: number | null;
  chairRent: number | null;
}
interface Comisiones {
  rows: FilaComision[];
  totals: { produced: number; tips: number; commissionTotal: number; commissionPending: number; totalToPay: number; paidTotal: number };
}
async function comisiones(tag: string, sede: string, periodo = OCT): Promise<Comisiones> {
  const r = await como(tag, "commissions", "GET", { query: `period=${periodo}`, sede });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  return r.body as Comisiones;
}

interface FilaReporte { barberId: string; deleted?: boolean; name: string; tickets: number; produced: number; commission: number | null }
async function porBarbero(tag: string, sede: string): Promise<{ filas: FilaReporte[]; revenue: number }> {
  const r = await como(tag, "stats/reports", "GET", { query: `range=custom&from=${OCT}-01&to=${OCT}-31&branchId=${sede}`, sede });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const b = r.body as { byBarber: FilaReporte[]; totals: { revenue: number } };
  return { filas: b.byBarber, revenue: b.totals.revenue };
}
const suma = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

before(async () => {
  if (!HAS_DB) return;
  ({ prisma } = await import("@/lib/prisma"));
  const { periodRange } = await import("../commissions");
  rangoOct = periodRange(OCT, TZ);
  rangoDic = periodRange("2026-12", TZ);

  shopA = (await prisma.barbershop.create({ data: { name: "M1 Comisión", slug: `${RUN}-a`, plan: "PROFESIONAL", subscriptionStatus: "active", timezone: TZ } })).id;
  shopB = (await prisma.barbershop.create({ data: { name: "M1 Sueldo", slug: `${RUN}-b`, plan: "PROFESIONAL", subscriptionStatus: "active", timezone: TZ } })).id;
  const pct = new Prisma.Decimal(50);
  beto = (await prisma.barber.create({ data: { barbershopId: shopA, name: "Beto", commissionType: "COMMISSION", commissionPct: pct, createdAt: ALTA_ANTIGUA } })).id;
  lalo = (await prisma.barber.create({ data: { barbershopId: shopA, name: "Lalo", commissionType: "COMMISSION", commissionPct: pct, createdAt: ALTA_ANTIGUA } })).id;
  nico = (await prisma.barber.create({ data: { barbershopId: shopA, name: "Nico", commissionType: "COMMISSION", commissionPct: pct } })).id;
  sara = (await prisma.barber.create({ data: { barbershopId: shopB, name: "Sara", commissionType: "SALARY", createdAt: ALTA_ANTIGUA } })).id;
  rita = (await prisma.barber.create({ data: { barbershopId: shopB, name: "Rita", commissionType: "CHAIR_RENT", chairRent: 3000, createdAt: ALTA_ANTIGUA } })).id;
  await ex(`UPDATE "barber_barbers" SET "salaryAmount" = 9000, "salaryPeriod" = 'MONTHLY' WHERE "id" = $1`, sara);
  corte = (await prisma.barberService.create({ data: { barbershopId: shopA, name: "Corte", durationMin: 30, price: 1000, isActive: true } })).id;

  await persona(shopA, "dueno", "OWNER");
  await persona(shopB, "duenoB", "OWNER");

  // Sonda S1 de t3: al 50 %, venta de $1,000 el 15-oct y su comisión de $500 SIN pagar.
  const el15 = new Date("2026-10-15T18:00:00.000Z");
  const venta = (await prisma.barberSale.create({
    data: {
      barbershopId: shopA, barberId: beto, subtotal: 1000, total: 1000, soldByUserId: uid.dueno, createdAt: el15,
      items: { create: [{ serviceId: corte, description: "Corte", qty: 1, unitPrice: 1000 }] },
    },
  })).id;
  entradaBeto = (await prisma.barberCommissionEntry.create({
    data: { barbershopId: shopA, barberId: beto, saleId: venta, base: 1000, pct: 50, amount: 500, periodKey: OCT, createdAt: el15 },
  })).id;
  // Y una de Lalo, para ver que la tabla sigue cuadrando con dos renglones.
  const ventaL = (await prisma.barberSale.create({
    data: {
      barbershopId: shopA, barberId: lalo, subtotal: 400, total: 400, soldByUserId: uid.dueno, createdAt: el15,
      items: { create: [{ serviceId: corte, description: "Corte", qty: 1, unitPrice: 400 }] },
    },
  })).id;
  await prisma.barberCommissionEntry.create({
    data: { barbershopId: shopA, barberId: lalo, saleId: ventaL, base: 400, pct: 50, amount: 200, periodKey: OCT, createdAt: el15 },
  });

  // Empieza SIN el SQL de M1 (como en producción antes de pegarlo).
  await despegarSqlEliminar(prisma);
});

after(async () => {
  if (!HAS_DB) return;
  // La base local se queda CON el SQL de M1 (como la dejaría Rafael).
  await pegarSqlEliminar(prisma).catch(() => undefined);
  for (const id of [shopA, shopB].filter(Boolean)) {
    await ex(`DELETE FROM "barber_cash_movements" WHERE "barbershopId" = $1`, id);
    await ex(`DELETE FROM "barber_salary_payments" WHERE "barbershopId" = $1`, id);
    await prisma.barberCommissionEntry.deleteMany({ where: { barbershopId: id } });
    await prisma.barberSale.deleteMany({ where: { barbershopId: id } });
    await prisma.barberUser.updateMany({ where: { barbershopId: id }, data: { barberId: null } });
  }
  await prisma.barbershop.deleteMany({ where: { id: { in: [shopA, shopB].filter(Boolean) } } }).catch(() => undefined);
  await prisma.$disconnect();
});

// Lo que se mide ANTES de eliminar (con el barbero vivo).
const antes: {
  gananciaA?: Awaited<ReturnType<typeof ganancia>>;
  gananciaB?: Awaited<ReturnType<typeof ganancia>>;
  gananciaBDic?: Awaited<ReturnType<typeof ganancia>>;
  comA?: Comisiones;
  comB?: Comisiones;
  repA?: { filas: FilaReporte[]; revenue: number };
} = {};

test("ANTES: la ganancia de octubre (S1) es $500; sueldo y renta cuentan; Comisiones y Reportes cuadran", { skip }, async () => {
  antes.gananciaA = await ganancia(shopA, rangoOct);
  assert.equal(antes.gananciaA.profit, 700, "1,400 de ventas − 500 (Beto) − 200 (Lalo)");
  assert.equal(antes.gananciaA.commission, 700);
  antes.gananciaB = await ganancia(shopB, rangoOct);
  assert.equal(antes.gananciaB.salary, 9000);
  assert.equal(antes.gananciaB.chairRent, 3000);
  assert.equal(antes.gananciaB.profit, -6000);
  antes.gananciaBDic = await ganancia(shopB, rangoDic);
  assert.equal(antes.gananciaBDic.profit, -6000, "vivos, en diciembre siguen costando");

  antes.comA = await comisiones("dueno", shopA);
  const b = antes.comA.rows.find((r) => r.barberId === beto)!;
  assert.equal(b.commissionPending, 500);
  assert.equal(b.totalToPay, 500);
  antes.comB = await comisiones("duenoB", shopB);
  assert.equal(antes.comB.rows.find((r) => r.barberId === sara)!.salaryPending, 9000);
  assert.equal(antes.comB.rows.find((r) => r.barberId === rita)!.chairRent, 3000);

  antes.repA = await porBarbero("dueno", shopA);
  assert.equal(suma(antes.repA.filas.map((f) => f.produced)), 1400);
  assert.equal(antes.repA.revenue, 1400);
});

test("SIN el SQL de M1: el diálogo lo dice y el servidor NO elimina a quien tiene dinero (409); nada cambia", { skip }, async () => {
  const g = await como("dueno", "team/barbers/[id]", "GET", { params: { id: beto }, sede: shopA });
  assert.equal(g.status, 200, JSON.stringify(g.body));
  const imp = (g.body as { impacto: { sqlListo: boolean; necesitaSql: boolean; comisionPendiente: number } }).impacto;
  assert.equal(imp.sqlListo, false);
  assert.equal(imp.necesitaSql, true);
  assert.equal(imp.comisionPendiente, 500, "el monto sin pagar, para el aviso rojo");
  const d = await como("dueno", "team/barbers/[id]", "DELETE", { params: { id: beto }, body: { confirmacion: "eliminar" }, sede: shopA });
  assert.equal(d.status, 409, JSON.stringify(d.body));
  assert.match((d.body as { error: string }).error, /soporte de DaleControl/, "r2 m8: el dueño lee «soporte», no un archivo");
  assert.equal(await prisma.barber.count({ where: { id: beto } }), 1);
  assert.equal(await prisma.barberCommissionEntry.count({ where: { id: entradaBeto, barberId: beto } }), 1, "su comisión sigue con él");
  // Sueldo y renta (sin comisiones) también piden el SQL: si no, su costo se iría de meses pasados.
  for (const id of [sara, rita]) {
    const s = await como("duenoB", "team/barbers/[id]", "DELETE", { params: { id }, body: { confirmacion: "eliminar" }, sede: shopB });
    assert.equal(s.status, 409, JSON.stringify(s.body));
  }
  assert.deepEqual(await ganancia(shopA, rangoOct), antes.gananciaA);
});

test("SIN el SQL de M1: a un barbero SIN dinero sí se le elimina", { skip }, async () => {
  const d = await como("dueno", "team/barbers/[id]", "DELETE", { params: { id: nico }, body: { confirmacion: "eliminar" }, sede: shopA });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(await prisma.barber.count({ where: { id: nico } }), 0);
});

test("el SQL de M1 se pega DOS veces sin error y la verificación dice «ok»", { skip }, async () => {
  await pegarSqlEliminar(prisma, 2);
  const filas = (await prisma.$queryRawUnsafe(
    `SELECT is_nullable AS v FROM information_schema.columns WHERE table_name = 'barber_commission_entries' AND column_name = 'barberId'
     UNION ALL SELECT is_nullable FROM information_schema.columns WHERE table_name = 'barber_salary_payments' AND column_name = 'barberId'
     UNION ALL SELECT (SELECT confdeltype::text FROM pg_constraint WHERE conname = 'barber_commission_entries_barberId_fkey')
     UNION ALL SELECT (SELECT confdeltype::text FROM pg_constraint WHERE conname = 'barber_salary_payments_barber_fkey')`,
  )) as Array<{ v: string }>;
  assert.deepEqual(filas.map((f) => f.v), ["YES", "YES", "n", "n"]);
  const { eliminadosListo } = await import("../barberos-eliminados");
  assert.equal(await eliminadosListo(prisma), true);
});

test("CON el SQL: S1 — eliminar a Beto NO cambia la ganancia de octubre ($500 de su comisión sigue restando)", { skip }, async () => {
  const g = await como("dueno", "team/barbers/[id]", "GET", { params: { id: beto }, sede: shopA });
  const imp = (g.body as { impacto: { sqlListo: boolean; necesitaSql: boolean; comisionPendiente: number } }).impacto;
  assert.equal(imp.sqlListo, true);
  assert.equal(imp.necesitaSql, false);
  assert.equal(imp.comisionPendiente, 500);
  const d = await como("dueno", "team/barbers/[id]", "DELETE", { params: { id: beto }, body: { confirmacion: "eliminar" }, sede: shopA });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(await prisma.barber.count({ where: { id: beto } }), 0);

  // La comisión se QUEDA: sin barbero, con su dinero, marcada con su foto.
  const e = (await prisma.$queryRawUnsafe(
    `SELECT "barberId", "deletedBarberId", "amount", "paidAt" FROM "barber_commission_entries" WHERE "id" = $1`,
    entradaBeto,
  )) as Array<{ barberId: string | null; deletedBarberId: string | null; amount: Prisma.Decimal; paidAt: Date | null }>;
  assert.equal(e.length, 1, "no se borró");
  assert.equal(e[0].barberId, null);
  assert.equal(e[0].deletedBarberId, beto);
  assert.equal(Number(e[0].amount), 500);
  assert.equal(e[0].paidAt, null, "sigue pendiente");
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_deleted_barbers" WHERE "id" = $1 AND "name" = 'Beto'`, beto), 1, "su foto");

  const despues = await ganancia(shopA, rangoOct);
  assert.deepEqual(despues, antes.gananciaA, "octubre: lo mismo, número por número");
  assert.equal(despues.profit, 700);
});

test("CON el SQL: Reportes «Por barbero» — renglón «Barbero eliminado» y la tabla sigue cuadrando con el total", { skip }, async () => {
  const rep = await porBarbero("dueno", shopA);
  const del = rep.filas.find((f) => f.deleted);
  assert.ok(del, JSON.stringify(rep.filas));
  assert.equal(del!.barberId, beto);
  assert.equal(del!.name, "Beto");
  assert.equal(del!.tickets, 1);
  assert.equal(del!.produced, 1000);
  assert.equal(del!.commission, 500);
  assert.equal(rep.revenue, antes.repA!.revenue);
  assert.equal(suma(rep.filas.map((f) => f.produced)), suma(antes.repA!.filas.map((f) => f.produced)), "Σ por barbero = la de antes");
});

test("CON el SQL: Comisiones — su pendiente se ve y se MARCA PAGADO después; anularlo en Caja lo deshace", { skip }, async () => {
  const c = await comisiones("dueno", shopA);
  const fila = c.rows.find((r) => r.deleted)!;
  assert.ok(fila, JSON.stringify(c.rows.map((r) => r.barberName)));
  assert.equal(fila.barberId, beto);
  assert.equal(fila.commissionPending, 500);
  assert.equal(fila.totalToPay, 500);
  assert.deepEqual(c.totals, antes.comA!.totals, "los totales del periodo, iguales");

  // El detalle (la lista de tickets) también sale.
  const ent = await como("dueno", "commissions/entries", "GET", { query: `period=${OCT}&barberId=${beto}`, sede: shopA });
  assert.equal(ent.status, 200, JSON.stringify(ent.body).slice(0, 300));
  assert.equal(JSON.stringify(ent.body).includes(entradaBeto), true);

  const pago = await como("dueno", "commissions/pay", "POST", { body: { barberId: beto, periodKey: OCT, expectedTotal: 500 }, sede: shopA });
  assert.equal(pago.status, 200, JSON.stringify(pago.body));
  assert.equal((pago.body as { paidAmount: number }).paidAmount, 500);
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_commission_entries" WHERE "id" = $1 AND "paidAt" IS NOT NULL`, entradaBeto), 1);
  const mov = (await prisma.$queryRawUnsafe(
    `SELECT "id", "barberId", "deletedBarberId", "amount" FROM "barber_cash_movements" WHERE "barbershopId" = $1 AND "type" = 'BARBER_PAYOUT' AND "voidedAt" IS NULL`,
    shopA,
  )) as Array<{ id: string; barberId: string | null; deletedBarberId: string | null; amount: Prisma.Decimal }>;
  assert.equal(mov.length, 1, "el pago queda registrado (fuera de caja)");
  assert.equal(mov[0].barberId, null);
  assert.equal(mov[0].deletedBarberId, beto);
  assert.equal(Number(mov[0].amount), 500);

  const c2 = await comisiones("dueno", shopA);
  const f2 = c2.rows.find((r) => r.deleted)!;
  assert.equal(f2.totalToPay, 0);
  assert.equal(f2.paidTotal, 500);
  // Segundo clic: nada que pagar.
  const otra = await como("dueno", "commissions/pay", "POST", { body: { barberId: beto, periodKey: OCT }, sede: shopA });
  assert.equal((otra.body as { marked: number }).marked, 0);
  // Reportes: lo pagado va en SU renglón.
  const rep = await como("dueno", "stats/reports", "GET", { query: `range=custom&from=${OCT}-01&to=${OCT}-31&branchId=${shopA}`, sede: shopA });
  void rep; // el pago es de hoy (noviembre): en octubre no hay pagado; basta con que responda
  assert.equal(rep.status, 200);

  // Caja: anular ese pago lo DESHACE (vuelve a pendiente), igual que con un barbero vivo.
  const v = await como("dueno", "cash-movements/[id]/void", "POST", { params: { id: mov[0].id }, body: { reason: "prueba M1" }, sede: shopA });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_commission_entries" WHERE "id" = $1 AND "paidAt" IS NULL`, entradaBeto), 1, "pendiente otra vez");
  const c3 = await comisiones("dueno", shopA);
  assert.equal(c3.rows.find((r) => r.deleted)!.totalToPay, 500);
  // La ganancia de octubre nunca se movió.
  assert.deepEqual(await ganancia(shopA, rangoOct), antes.gananciaA);
});

test("CON el SQL: sueldo y renta de silla — eliminarlos NO cambia octubre; después de eliminarlos ya no devengan", { skip }, async () => {
  for (const id of [sara, rita]) {
    const d = await como("duenoB", "team/barbers/[id]", "DELETE", { params: { id }, body: { confirmacion: "eliminar" }, sede: shopB });
    assert.equal(d.status, 200, JSON.stringify(d.body));
  }
  assert.equal(await prisma.barber.count({ where: { id: { in: [sara, rita] } } }), 0);
  assert.deepEqual(await ganancia(shopB, rangoOct), antes.gananciaB, "octubre: −9,000 de sueldo + 3,000 de renta, igual");
  assert.equal((await ganancia(shopB, rangoDic)).profit, 0, "diciembre: ya no estaban");

  const c = await comisiones("duenoB", shopB);
  assert.deepEqual(c.totals, antes.comB!.totals, "Comisiones de octubre: mismos totales");
  const s = c.rows.find((r) => r.barberId === sara)!;
  assert.equal(s.deleted, true);
  assert.equal(s.salaryPending, 9000, "su sueldo de octubre sigue por pagar");
  assert.equal(c.rows.find((r) => r.barberId === rita)!.chairRent, 3000);

  // Su sueldo de octubre se paga después, una sola vez.
  const p = await como("duenoB", "commissions/pay", "POST", { body: { barberId: sara, periodKey: OCT, expectedTotal: 9000 }, sede: shopB });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_salary_payments" WHERE "barberId" IS NULL AND "deletedBarberId" = $1 AND "periodKey" = $2`, sara, OCT), 1);
  const p2 = await como("duenoB", "commissions/pay", "POST", { body: { barberId: sara, periodKey: OCT }, sede: shopB });
  assert.equal((p2.body as { marked: number }).marked, 0, "no se paga dos veces");
  assert.deepEqual(await ganancia(shopB, rangoOct), antes.gananciaB, "pagar no mueve la ganancia (es lo devengado)");
});
