// ═══════════════════════════════════════════════════════════════════════
// ELIMINAR UN BARBERO — arreglos r2 de la revisión de ws6-t3 (ws6-t1, 28-nov-2026).
//
//   R2-M1  Inicio/Reportes: nada de subconsulta por ticket (200 mil comisiones
//          de OTRA barbería y la consulta de Inicio por debajo de 300 ms, sin
//          depender del índice en "saleId").
//   R2-m1  "paidAt" (sin zona) en UTC aunque la sesión de la base no lo esté.
//   R2-m2  pagos de un eliminado con su nombre; en Reportes, su «Pagado».
//   R2-m4  el SQL: lock_timeout y requisito de caja al principio.
//   R2-m5  Google solo DESPUÉS del commit.
//   R2-m6  la foto se arma con la ficha releída YA bloqueada.
//
// Rutas REALES con getBarberContext REAL contra un Postgres LOCAL (como las
// otras eliminar-barbero*). DESPEGA y vuelve a PEGAR sql/barber_eliminar_barbero.sql
// y cambia la zona de la base local un rato: no correrla a la vez que otra suite.
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     unshare -rn npx tsx --test src/lib/barber/__tests__/eliminar-barbero-r2-integration.test.ts
// ═══════════════════════════════════════════════════════════════════════
import { sesion, llamar, fetchExternos, type Resp } from "./_permisos-arnes";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import { Prisma } from "@prisma/client";
import { ALTA_ANTIGUA, BASE_LOCAL as HAS_DB, skip } from "./_base-local";
import { despegarSqlEliminar, pegarSqlEliminar } from "./_sql-eliminar-barbero";
import { movementTitle } from "@/components/barber/cash/movement-labels";

const API = path.resolve(__dirname, "../../../app/api/barber");
const ruta = (rel: string) => import(path.join(API, rel, "route.ts")) as Promise<Record<string, Parameters<typeof llamar>[0]>>;

// ── Puras ───────────────────────────────────────────────────────────────

test("R2-m2: el título del pago de un eliminado dice de quién era (antes «· —»)", () => {
  const t = (k: string, v?: Record<string, string | number>) => (v ? `${k}(${Object.values(v).join(",")})` : k);
  const base = { type: "BARBER_PAYOUT" as const, category: null, payoutKind: "COMMISSION" as const, barberName: null };
  assert.equal(movementTitle(t, { ...base, deletedBarberId: "x", deletedBarberName: "Memo" }), "mov.payout.COMMISSION · common.deletedBarber(Memo)");
  assert.equal(movementTitle(t, { ...base, barberName: "Lalo" }), "mov.payout.COMMISSION · Lalo");
  assert.equal(movementTitle(t, base), "mov.payout.COMMISSION · —");
});

test("R2-m4: el SQL empieza con lock_timeout y el requisito de caja, y lo suelta al final", () => {
  const sql = readFileSync(path.resolve(__dirname, "../../../../sql/barber_eliminar_barbero.sql"), "utf8");
  const codigo = sql.split(/\r?\n/).filter((l) => !l.trim().startsWith("--")).join("\n");
  const primerAlter = codigo.indexOf("ALTER TABLE");
  assert.ok(codigo.indexOf("SET lock_timeout = '5s'") >= 0 && codigo.indexOf("SET lock_timeout = '5s'") < primerAlter);
  assert.ok(codigo.indexOf("barber_caja_completa.sql") >= 0 && codigo.indexOf("barber_caja_completa.sql") < primerAlter, "requisito antes de tocar nada");
  assert.ok(codigo.indexOf("RESET lock_timeout") > codigo.lastIndexOf("ALTER TABLE"));
});

// ── Integración ─────────────────────────────────────────────────────────

const RUN = `r2${Date.now().toString(36)}`;
const TZ = "America/Mexico_City";
const OCT = "2026-10";
let prisma: typeof import("@/lib/prisma")["prisma"];
const sb: Record<string, string> = {};
const uid: Record<string, string> = {};
let shopP: string; // la de rendimiento
let shopX: string; // la OTRA barbería, con 200 mil comisiones
let shopT: string; // zona, nombres, Google, foto
let lalo: string;
let beto: string;
let memo: string;
let gus: string;
let rui: string;
let rangoOct: { start: Date; end: Date };

async function persona(shop: string, tag: string, role: "OWNER" | "MANAGER") {
  const supabaseId = `${RUN}-${tag}`;
  const u = await prisma.barberUser.create({
    data: { barbershopId: shop, supabaseId, email: `${supabaseId}@test.local`, firstName: tag, lastName: "Prueba", role },
  });
  sb[tag] = supabaseId;
  uid[tag] = u.id;
}

async function como(tag: string, rel: string, metodo: string, opts: { body?: unknown; params?: Record<string, string>; query?: string; sede: string }): Promise<Resp> {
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

/** Cambia la zona de la base local y reconecta (las conexiones nuevas la toman). */
async function zonaDeLaBase(tz: string | null): Promise<void> {
  await ex(tz ? `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), '${tz}'); END $$` : `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I RESET timezone', current_database()); END $$`);
  await prisma.$disconnect();
}

/**
 * Mediana de `veces` mediciones (después de una para calentar) de:
 *   · ms: LA CONSULTA de tickets de Inicio con su eliminado resuelto en lote
 *     (ticketsDelRango: lo que r2 M1 cambió). Tope: 300 ms (r3 n1: con
 *     100 ms fallaba a veces en una máquina cargada; la subconsulta por
 *     ticket tardaba 45 s, así que 300 ms la sigue atrapando).
 *   · msInicio: Inicio entero (cargarDineroDeSedes). Con 3,300 tickets el código
 *     de la base 3b6c95aa9 ya tardaba ~110 ms aquí (procesarlos en JS); con la
 *     subconsulta, ~25 s. Tope holgado: 1 s.
 */
async function msInicio(veces = 5): Promise<{ ms: number; msInicio: number; dinero: NonNullable<Awaited<ReturnType<typeof import("../caja-dinero")["cargarDineroDeSedes"]>>> }> {
  const { cargarDineroDeSedes, ticketsDelRango } = await import("../caja-dinero");
  const rango = { from: rangoOct.start, to: rangoOct.end };
  const carga = () => cargarDineroDeSedes([shopP], rango, { tz: TZ });
  let d = await carga();
  await ticketsDelRango([shopP], rango);
  const consulta: number[] = [];
  const entero: number[] = [];
  for (let i = 0; i < veces; i++) {
    let t0 = performance.now();
    await ticketsDelRango([shopP], rango);
    consulta.push(performance.now() - t0);
    t0 = performance.now();
    d = await carga();
    entero.push(performance.now() - t0);
  }
  const mediana = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  assert.ok(d, "hay dinero (sql de caja completa)");
  return { ms: mediana(consulta), msInicio: mediana(entero), dinero: d! };
}

before(async () => {
  if (!HAS_DB) return;
  ({ prisma } = await import("@/lib/prisma"));
  const { periodRange } = await import("../commissions");
  rangoOct = periodRange(OCT, TZ);
  const pct = new Prisma.Decimal(50);
  const tienda = (name: string, slug: string) =>
    prisma.barbershop.create({ data: { name, slug: `${RUN}-${slug}`, plan: "PROFESIONAL", subscriptionStatus: "active", timezone: TZ } }).then((s) => s.id);
  shopP = await tienda("R2 Rendimiento", "p");
  shopX = await tienda("R2 Otra", "x");
  shopT = await tienda("R2 Resto", "t");
  const barbero = (shop: string, name: string, extra: Partial<Prisma.BarberUncheckedCreateInput> = {}) =>
    prisma.barber.create({ data: { barbershopId: shop, name, commissionType: "COMMISSION", commissionPct: pct, createdAt: ALTA_ANTIGUA, ...extra } }).then((b) => b.id);
  lalo = await barbero(shopP, "Lalo");
  beto = await barbero(shopP, "Beto");
  const ajeno = await barbero(shopX, "Ajeno");
  memo = await barbero(shopT, "Memo");
  gus = await barbero(shopT, "Gus");
  rui = await barbero(shopT, "Rui");
  await persona(shopP, "duenoP", "OWNER");
  await persona(shopX, "duenoX", "OWNER");
  await persona(shopT, "duenoT", "OWNER");

  // R2-M1: 1,500 tickets SIN barbero (mostrador), 1,500 de Lalo y 300 de Beto en octubre,
  // cada uno con su comisión; y 200,000 comisiones de OTRA barbería.
  const el15 = "2026-10-15 18:00:00";
  const ventas = async (cuantas: number, barberId: string | null, tag: string) =>
    ex(
      `INSERT INTO "barber_sales" ("id","barbershopId","barberId","subtotal","tip","total","soldByUserId","createdAt","updatedAt")
       SELECT $1 || g, $2, $3, 100, 0, 100, $4, $5::timestamp + (g || ' seconds')::interval, now() FROM generate_series(1, $6::int) g`,
      `${RUN}-${tag}-`, shopP, barberId, uid.duenoP, el15, cuantas,
    );
  await ventas(1500, null, "m");
  await ventas(1500, lalo, "l");
  await ventas(300, beto, "b");
  await ex(
    `INSERT INTO "barber_commission_entries" ("id","barbershopId","barberId","saleId","base","pct","amount","periodKey","createdAt")
     SELECT 'e' || s."id", s."barbershopId", s."barberId", s."id", 100, 50, 50, $2, s."createdAt"
     FROM "barber_sales" s WHERE s."barbershopId" = $1 AND s."barberId" IS NOT NULL`,
    shopP, OCT,
  );
  await ex(
    `INSERT INTO "barber_commission_entries" ("id","barbershopId","barberId","base","pct","amount","periodKey","createdAt")
     SELECT $1 || g, $2, $3, 100, 50, 50, $4, $5::timestamp FROM generate_series(1, 200000) g`,
    `${RUN}-x-`, shopX, ajeno, OCT, el15,
  );
  await ex(`ANALYZE "barber_commission_entries"`);
  await ex(`ANALYZE "barber_sales"`);
});

after(async () => {
  if (!HAS_DB) return;
  await zonaDeLaBase(null).catch(() => undefined);
  await pegarSqlEliminar(prisma).catch(() => undefined);
  for (const id of [shopP, shopX, shopT].filter(Boolean)) {
    await ex(`DELETE FROM "barber_cash_movements" WHERE "barbershopId" = $1`, id);
    await ex(`DELETE FROM "barber_commission_entries" WHERE "barbershopId" = $1`, id);
    await ex(`DELETE FROM "barber_sales" WHERE "barbershopId" = $1`, id);
    await prisma.barberUser.updateMany({ where: { barbershopId: id }, data: { barberId: null } });
  }
  await prisma.barbershop.deleteMany({ where: { id: { in: [shopP, shopX, shopT].filter(Boolean) } } }).catch(() => undefined);
  await prisma.$disconnect();
});

test("R2-M1: con 200 mil comisiones ajenas, Inicio carga en < 300 ms sin el SQL, con él y con un eliminado (sin índice en saleId)", { skip }, async () => {
  // a) SIN el SQL de M1 (como producción hoy).
  await despegarSqlEliminar(prisma);
  const sinSql = await msInicio();
  assert.ok(sinSql.ms < 300, `sin el SQL, consulta: ${sinSql.ms.toFixed(1)} ms`);
  assert.ok(sinSql.msInicio < 1000, `sin el SQL, Inicio entero: ${sinSql.msInicio.toFixed(1)} ms`);
  assert.equal(sinSql.dinero.resumen.tickets.count, 3300);

  // b) CON el SQL, sin nadie eliminado, y SIN el índice opcional de "saleId".
  await pegarSqlEliminar(prisma);
  await ex(`DROP INDEX IF EXISTS "barber_commission_entries_sale_idx"`);
  const conSql = await msInicio();
  assert.ok(conSql.ms < 300, `con el SQL, consulta: ${conSql.ms.toFixed(1)} ms`);
  assert.ok(conSql.msInicio < 1000, `con el SQL, Inicio entero: ${conSql.msInicio.toFixed(1)} ms`);

  // c) Se elimina a Beto: 1,800 tickets sin barbero, 300 de ellos SUYOS.
  const d = await como("duenoP", "team/barbers/[id]", "DELETE", { params: { id: beto }, body: { confirmacion: "eliminar" }, sede: shopP });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  await ex(`DROP INDEX IF EXISTS "barber_commission_entries_sale_idx"`);
  const conEliminado = await msInicio();
  assert.ok(conEliminado.ms < 300, `con un eliminado, consulta: ${conEliminado.ms.toFixed(1)} ms`);
  assert.ok(conEliminado.msInicio < 1000, `con un eliminado, Inicio entero: ${conEliminado.msInicio.toFixed(1)} ms`);
  const r = (x: { ms: number; msInicio: number }) => `consulta ${x.ms.toFixed(1)} ms · Inicio ${x.msInicio.toFixed(1)} ms`;
  console.log(`[r2 M1] sin SQL: ${r(sinSql)} | con SQL: ${r(conSql)} | con eliminado: ${r(conEliminado)}`);
  // Y sigue sabiendo de quién es cada ticket: el renglón de Beto con sus 300.
  const delBeto = conEliminado.dinero.resumen.byBarber.find((b) => b.barberId === beto);
  assert.ok(delBeto, JSON.stringify(conEliminado.dinero.resumen.byBarber.map((b) => b.barberName)));
  assert.equal(delBeto!.deleted, true);
  assert.equal(delBeto!.barberName, "Beto");
  assert.equal(delBeto!.tickets, 300);
  assert.equal(conEliminado.dinero.dinero.profit, sinSql.dinero.dinero.profit, "la ganancia de octubre, igual");
  assert.equal(typeof conEliminado.dinero.dinero.profit, "number");
  await pegarSqlEliminar(prisma); // el índice opcional, de vuelta
});

test("R2-m1: con la base en otra zona, pagar EN VIDA y anular YA ELIMINADO vuelve a pendiente; pagar ya eliminado guarda la hora en UTC", { skip }, async () => {
  await pegarSqlEliminar(prisma);
  await zonaDeLaBase("Asia/Tokyo");
  try {
    assert.equal(((await prisma.$queryRawUnsafe(`SHOW timezone`)) as Array<{ TimeZone: string }>)[0].TimeZone, "Asia/Tokyo");
    const venta = (await prisma.barberSale.create({
      data: { barbershopId: shopT, barberId: memo, subtotal: 600, total: 600, soldByUserId: uid.duenoT, createdAt: new Date("2026-10-10T18:00:00Z") },
    })).id;
    const entrada = (await prisma.barberCommissionEntry.create({
      data: { barbershopId: shopT, barberId: memo, saleId: venta, base: 600, pct: 50, amount: 300, periodKey: OCT, createdAt: new Date("2026-10-10T18:00:00Z") },
    })).id;
    // En vida: Prisma escribe la hora.
    const p1 = await como("duenoT", "commissions/pay", "POST", { body: { barberId: memo, periodKey: OCT, expectedTotal: 300 }, sede: shopT });
    assert.equal(p1.status, 200, JSON.stringify(p1.body));
    const mov1 = (p1.body as { outsideMovementId: string }).outsideMovementId;
    assert.ok(mov1);
    const d = await como("duenoT", "team/barbers/[id]", "DELETE", { params: { id: memo }, body: { confirmacion: "eliminar" }, sede: shopT });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    // Ya eliminado: anular ese pago lo encuentra (SQL crudo, en UTC).
    const v1 = await como("duenoT", "cash-movements/[id]/void", "POST", { params: { id: mov1 }, body: { reason: "r2 m1" }, sede: shopT });
    assert.equal(v1.status, 200, JSON.stringify(v1.body));
    assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_commission_entries" WHERE "id" = $1 AND "paidAt" IS NULL`, entrada), 1, "pendiente otra vez");
    // Ya eliminado: pagar escribe la MISMA hora (UTC) que su movimiento…
    const p2 = await como("duenoT", "commissions/pay", "POST", { body: { barberId: memo, periodKey: OCT, expectedTotal: 300 }, sede: shopT });
    assert.equal(p2.status, 200, JSON.stringify(p2.body));
    const mov2 = (p2.body as { outsideMovementId: string }).outsideMovementId;
    assert.equal(
      await n(
        `SELECT COUNT(*)::int AS n FROM "barber_commission_entries" e, "barber_cash_movements" m
         WHERE e."id" = $1 AND m."id" = $2 AND e."paidAt" = timezone('UTC', m."createdAt")`,
        entrada, mov2,
      ),
      1,
      "paidAt = hora del pago en UTC",
    );
    // …y anularlo también la encuentra.
    const v2 = await como("duenoT", "cash-movements/[id]/void", "POST", { params: { id: mov2 }, body: { reason: "r2 m1" }, sede: shopT });
    assert.equal(v2.status, 200, JSON.stringify(v2.body));
    assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_commission_entries" WHERE "id" = $1 AND "paidAt" IS NULL`, entrada), 1);
  } finally {
    await zonaDeLaBase(null);
  }
});

test("R2-m2: el pago de un eliminado sale con su nombre en Caja e Inicio, y en Reportes cuenta su «Pagado» aunque no tenga tickets", { skip }, async () => {
  // Memo (eliminado en la prueba anterior) se cobra hoy su octubre: un pago en noviembre, sin tickets.
  const p = await como("duenoT", "commissions/pay", "POST", { body: { barberId: memo, periodKey: OCT, expectedTotal: 300 }, sede: shopT });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  const { loadMovements } = await import("../cash-movements");
  const movs = (await loadMovements(prisma, { barbershopId: shopT })).filter((m) => !m.voidedAt && m.type === "BARBER_PAYOUT");
  assert.equal(movs.length, 1);
  assert.equal(movs[0].deletedBarberId, memo);
  assert.equal(movs[0].deletedBarberName, "Memo", "antes: «—»");

  const { cargarDineroDeSedes } = await import("../caja-dinero");
  const ahora = new Date();
  const desde = new Date(ahora.getTime() - 3 * 86_400_000);
  const hasta = new Date(ahora.getTime() + 86_400_000);
  const inicio = await cargarDineroDeSedes([shopT], { from: desde, to: hasta }, { tz: TZ });
  const fila = inicio!.dinero.byBarber.find((b) => b.barberId === memo);
  assert.ok(fila, JSON.stringify(inicio!.dinero.byBarber));
  assert.equal(fila!.barberName, "Memo");
  assert.equal(fila!.paidOut, 300);

  const dia = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const r = await como("duenoT", "stats/reports", "GET", { query: `range=custom&from=${dia(desde)}&to=${dia(ahora)}&branchId=${shopT}`, sede: shopT });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const rep = r.body as { byBarber: Array<{ barberId: string; deleted?: boolean; paidOut?: number; tickets: number }>; cashFlow: { current: { payouts: { total: number } } } };
  const del = rep.byBarber.find((b) => b.barberId === memo);
  assert.ok(del, "el renglón del eliminado sale aunque no tenga tickets");
  assert.equal(del!.deleted, true);
  assert.equal(del!.tickets, 0);
  assert.equal(del!.paidOut, 300);
  const sumaPagado = rep.byBarber.reduce((a, b) => a + (b.paidOut ?? 0), 0);
  assert.equal(sumaPagado, rep.cashFlow.current.payouts.total, "Σ «Pagado» por barbero = lo pagado del periodo");
});

test("R2-m5: si el borrado FALLA dentro de la transacción, no se le habla a Google (ni se le quitan citas ni se revoca)", { skip }, async () => {
  await pegarSqlEliminar(prisma);
  const futura = new Date(Date.now() + 3 * 86_400_000);
  const cita = (await prisma.barberAppointment.create({
    data: { barbershopId: shopT, barberId: gus, clientName: "Cliente G", clientPhone: "5511119999", startAt: futura, endAt: new Date(futura.getTime() + 1_800_000), status: "CONFIRMED", source: "PANEL" },
  })).id;
  await ex(`INSERT INTO "barber_google_calendar_accounts" ("barber_id","barbershop_id","access_token","refresh_token","token_expires_at") VALUES ($1,$2,'acceso-gus','refresco-gus',now() + interval '1 hour')`, gus, shopT);
  await ex(`INSERT INTO "barber_google_calendar_events" ("appointment_id","barbershop_id","barber_id","google_event_id") VALUES ($1,$2,$3,$4)`, cita, shopT, gus, `${RUN}-g`);
  const antes = fetchExternos.length;
  let respuesta: Promise<Resp> | null = null;
  await prisma.$transaction(
    async (tx) => {
      await tx.$queryRawUnsafe(`SELECT "id" FROM "barber_barbers" WHERE "id" = $1 FOR UPDATE`, gus);
      respuesta = como("duenoT", "team/barbers/[id]", "DELETE", { params: { id: gus }, body: { confirmacion: "eliminar" }, sede: shopT });
      await new Promise((r) => setTimeout(r, 800));
      // Otro lo elimina primero: la transacción del borrado verá 404.
      await tx.$executeRawUnsafe(`DELETE FROM "barber_google_calendar_events" WHERE "barber_id" = $1`, gus);
      await tx.$executeRawUnsafe(`DELETE FROM "barber_google_calendar_accounts" WHERE "barber_id" = $1`, gus);
      await tx.$executeRawUnsafe(`UPDATE "barber_appointments" SET "barberId" = NULL WHERE "barberId" = $1`, gus);
      await tx.$executeRawUnsafe(`DELETE FROM "barber_barbers" WHERE "id" = $1`, gus);
    },
    { timeout: 15000 },
  );
  const r = await respuesta!;
  assert.equal(r.status, 404, JSON.stringify(r.body));
  const nuevas = fetchExternos.slice(antes);
  assert.deepEqual(nuevas, [], `ninguna llamada a Google: ${nuevas.join(" | ")}`);
});

test("R2-m6: la foto se arma con la ficha releída YA bloqueada (un cambio de esquema de pago a la vez no deja una foto vieja)", { skip }, async () => {
  await pegarSqlEliminar(prisma);
  let respuesta: Promise<Resp> | null = null;
  await prisma.$transaction(
    async (tx) => {
      await tx.$queryRawUnsafe(`SELECT "id" FROM "barber_barbers" WHERE "id" = $1 FOR UPDATE`, rui);
      respuesta = como("duenoT", "team/barbers/[id]", "DELETE", { params: { id: rui }, body: { confirmacion: "eliminar" }, sede: shopT });
      await new Promise((r) => setTimeout(r, 800));
      // Mientras el borrado espera el candado, alguien lo pasa a renta de silla.
      await tx.$executeRawUnsafe(`UPDATE "barber_barbers" SET "commissionType" = 'CHAIR_RENT', "chairRent" = 2500, "commissionPct" = NULL WHERE "id" = $1`, rui);
    },
    { timeout: 15000 },
  );
  const r = await respuesta!;
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const foto = (await prisma.$queryRawUnsafe(`SELECT "commissionType", "chairRent", "commissionPct" FROM "barber_deleted_barbers" WHERE "id" = $1`, rui)) as Array<{
    commissionType: string;
    chairRent: Prisma.Decimal | null;
    commissionPct: Prisma.Decimal | null;
  }>;
  assert.equal(foto.length, 1);
  assert.equal(foto[0].commissionType, "CHAIR_RENT", "la foto es la de DESPUÉS del cambio");
  assert.equal(Number(foto[0].chairRent), 2500);
  assert.equal(foto[0].commissionPct, null);
});

test("r3 n2: un «no» guardado justo antes de pegar el SQL NO niega el borrado (la ruta de borrado pregunta al esquema)", { skip }, async () => {
  const { eliminadosListo } = await import("../barberos-eliminados");
  await despegarSqlEliminar(prisma);
  assert.equal(await eliminadosListo(prisma), false, "guarda el «no» 60 s");
  await pegarSqlEliminar(prisma, 1, { sinOlvidar: true });
  assert.equal(await eliminadosListo(prisma), false, "las pantallas siguen con el «no» guardado (hasta 60 s)");
  // (Sin preguntar aquí con { fresco: true }: un «sí» se guarda y taparía la prueba.)
  const tito = (await prisma.barber.create({ data: { barbershopId: shopT, name: "Tito", commissionType: "COMMISSION", commissionPct: 50, createdAt: ALTA_ANTIGUA } })).id;
  const venta = (await prisma.barberSale.create({ data: { barbershopId: shopT, barberId: tito, subtotal: 200, total: 200, soldByUserId: uid.duenoT } })).id;
  await prisma.barberCommissionEntry.create({ data: { barbershopId: shopT, barberId: tito, saleId: venta, base: 200, pct: 50, amount: 100, periodKey: OCT } });
  const g = await como("duenoT", "team/barbers/[id]", "GET", { params: { id: tito }, sede: shopT });
  assert.equal((g.body as { impacto: { necesitaSql: boolean } }).impacto.necesitaSql, false, "el diálogo no pide el SQL");
  const d = await como("duenoT", "team/barbers/[id]", "DELETE", { params: { id: tito }, body: { confirmacion: "eliminar" }, sede: shopT });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_commission_entries" WHERE "barberId" IS NULL AND "deletedBarberId" = $1`, tito), 1, "su comisión se quedó, marcada");
  assert.equal(await eliminadosListo(prisma), true, "y tras el borrado, el «sí» ya quedó guardado");
  await pegarSqlEliminar(prisma);
});
