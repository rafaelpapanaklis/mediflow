// La cita «B» (ws6-t5, 15-nov-2026): el servidor nuevo de la cita abierta.
//
//   1. Cancelar con motivo (cancelReason; sin el SQL cancela igual).
//   2. «Ya llegó» (arrivedAt; solo pendientes/confirmadas del día).
//   3. Recordatorio ahora (mismo motor: plantilla, ventana, cupo, sin duplicar).
//   4. Productos al cobro desde la cita (nota «Por cobrar» ligada a la cita).
//   5. Anticipo desde la cita (mismo registro que Membresías → Anticipos).
//   6. DTO de la cita: arrivedAt, cancelReason, deposit, client {totalVisits, stars}.
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/cita-b-integration.test.ts
//
// Solo contra una base LOCAL (crea y borra barberías, y quita/pone las
// columnas de sql/barber_cita_b.sql para probar el «antes del SQL»).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import { Prisma } from "@prisma/client";
import type { BarberContext } from "@/lib/barber-auth";
import { BarberForbiddenError, hasBarberPermission } from "@/lib/barber/permissions";
import { FALLBACK_BARBER_PLAN_CONFIG } from "@/lib/barber/plan-shared";
import { CANCEL_REASON_MAX, AppointmentExtrasInputError, cleanCancelReason } from "../appointment-extras";
import { BASE_LOCAL as HAS_DB, skip } from "./_base-local";

// ═══════════════════════════════════════════════════════════════════════
// Puro
// ═══════════════════════════════════════════════════════════════════════

test("motivo de cancelación: opcional, recortado de espacios, hasta 200", () => {
  assert.equal(cleanCancelReason(undefined), null);
  assert.equal(cleanCancelReason("   "), null);
  assert.equal(cleanCancelReason("  Se  enfermó \n"), "Se enfermó");
  assert.equal(cleanCancelReason("x".repeat(CANCEL_REASON_MAX))?.length, 200);
  assert.throws(() => cleanCancelReason("x".repeat(201)), AppointmentExtrasInputError);
  assert.throws(() => cleanCancelReason(5), AppointmentExtrasInputError);
});

// ═══════════════════════════════════════════════════════════════════════
// Integración
// ═══════════════════════════════════════════════════════════════════════

const ROOT = path.resolve(__dirname, "../../../..");
const abs = (rel: string) => path.join(ROOT, rel);
const FEATURES = FALLBACK_BARBER_PLAN_CONFIG.PROFESIONAL.features;
let session: BarberContext | null = null;

const DOUBLES = new Map<string, unknown>([
  [
    abs("src/lib/barber-auth.ts"),
    {
      __esModule: true,
      getBarberContext: async () => session,
      assertBarberPermission: (ctx: Pick<BarberContext, "role" | "user">, key: Parameters<typeof hasBarberPermission>[1]) => {
        if (!hasBarberPermission({ role: ctx.role, permissionsOverride: ctx.user.permissionsOverride }, key)) {
          throw new BarberForbiddenError(key);
        }
      },
      getAccessibleBranchIds: async (ctx: BarberContext) => [ctx.barbershopId],
      BarberForbiddenError,
      hasBarberPermission,
    },
  ],
  [abs("src/lib/barber/plans.ts"), { __esModule: true, getBarberPlan: async () => ({ id: "PROFESIONAL", name: "Profesional", features: FEATURES }) }],
]);

const M = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown) => string;
};
const originalLoad = M._load;
M._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === "server-only" || request === "client-only") return {};
  try {
    const resolved = M._resolveFilename(request, parent);
    if (DOUBLES.has(resolved)) return DOUBLES.get(resolved);
  } catch {
    /* que lo resuelva el cargador original */
  }
  return originalLoad.call(this, request, parent, isMain);
};

let prisma: typeof import("@/lib/prisma")["prisma"];
let statusRoute: typeof import("@/app/api/barber/appointments/[id]/status/route");
let loyalty: typeof import("@/lib/barber/loyalty");

const RUN = `cb${Date.now().toString(36)}`;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
let seq = 0;

// ── Horas FIJAS (pase 11) ──────────────────────────────────────────────
// Antes cada visita era «Date.now() + algo» calculado al crearla: dos
// visitas del mismo barbero «a la misma hora» quedaban desfasadas unos
// milisegundos y se encimaban (barber_appt_no_overlap, 23P01). Ahora toda la
// suite cuenta desde UN instante, redondeado al minuto, y cada visita activa
// del barbero de A tiene su propia hora:
//   · relativas a «ahora»: prueba 3 en T0+3 h, prueba 4 en T0−40 min,
//     prueba 5 (ya cobrada) en T0−2 h → franja ocupada [T0−2 h, T0+3.5 h];
//   · «hoy» (prueba 2): a la 1:00 y 2:00 de México, o a las 21:00 y 22:00 si
//     «ahora» es antes del mediodía; así nunca cae dentro de esa franja;
//   · días por venir: cada prueba en su propia hora del día.
const T0 = Math.floor(Date.now() / MIN) * MIN;
const TZ_SEDE = "America/Mexico_City";
const horaEnSede = (ms: number) =>
  Number(new Intl.DateTimeFormat("en-US", { timeZone: TZ_SEDE, hour: "numeric", hourCycle: "h23" }).format(new Date(ms)));
/** Hora del día (en la sede) para las visitas de «hoy», lejos de las relativas a «ahora». */
const HORA_HOY = horaEnSede(T0) < 12 ? 21 : 1;

interface Shop {
  id: string;
  ctx: BarberContext;
  barberId: string;
  serviceId: string;
  productId: string;
}
let A: Shop;
let B: Shop;

async function makeShop(tag: string): Promise<Shop> {
  const shop = await prisma.barbershop.create({
    data: { name: `Barbería ${tag}`, slug: `${RUN}-${tag.toLowerCase()}`, plan: "PROFESIONAL", subscriptionStatus: "active", timezone: "America/Mexico_City" },
  });
  const user = await prisma.barberUser.create({
    data: { barbershopId: shop.id, supabaseId: `${RUN}-${tag}-owner`, email: `${RUN}-${tag}@test.local`, firstName: "Dueña", lastName: tag, role: "OWNER" },
  });
  const barber = await prisma.barber.create({
    data: { barbershopId: shop.id, name: `Beto ${tag}`, commissionType: "COMMISSION", commissionPct: new Prisma.Decimal(50) },
  });
  const service = await prisma.barberService.create({
    data: { barbershopId: shop.id, name: "Corte", durationMin: 30, price: new Prisma.Decimal(200) },
  });
  const product = await prisma.barberProduct.create({
    data: { barbershopId: shop.id, name: "Cera", price: new Prisma.Decimal(150), stock: 5 },
  });
  return {
    id: shop.id,
    ctx: { barberUserId: user.id, barbershopId: shop.id, barbershop: shop, user, barber: null, role: "OWNER" },
    barberId: barber.id,
    serviceId: service.id,
    productId: product.id,
  };
}

async function staff(shop: Shop, role: "RECEPTION" | "BARBER", barberId: string | null = null): Promise<BarberContext> {
  const user = await prisma.barberUser.create({
    data: {
      barbershopId: shop.id, supabaseId: `${RUN}-${role}-${seq++}`, email: `${RUN}-${role}-${seq}@test.local`,
      firstName: role === "RECEPTION" ? "Rita" : "Beto", lastName: "Staff", role, barberId,
    },
  });
  const barber = barberId ? await prisma.barber.findUnique({ where: { id: barberId } }) : null;
  return { barberUserId: user.id, barbershopId: shop.id, barbershop: shop.ctx.barbershop, user, barber, role };
}

async function newClient(shop: Shop, name: string): Promise<string> {
  const phone = `57${(Date.now() % 1e6).toString().padStart(6, "0")}${(seq++ % 100).toString().padStart(2, "0")}`;
  return (await prisma.barberClient.create({ data: { barbershopId: shop.id, name: `${name} ${RUN}`, phone } })).id;
}

async function appt(
  shop: Shop,
  clientId: string | null,
  status: "PENDING" | "CONFIRMED" | "IN_PROGRESS" | "DONE" | "CANCELLED" | "NO_SHOW",
  startInMs: number,
  extra: Record<string, unknown> = {},
) {
  const start = new Date(T0 + startInMs);
  return prisma.barberAppointment.create({
    data: {
      barbershopId: shop.id, clientId, barberId: shop.barberId, status, startAt: start, endAt: new Date(start.getTime() + 30 * MIN),
      services: { create: [{ serviceId: shop.serviceId, priceAtBooking: new Prisma.Decimal(200) }] },
      ...extra,
    },
  });
}

const SQL_FILE = path.join(ROOT, "sql/barber_cita_b.sql");
async function applySql() {
  const sql = fs.readFileSync(SQL_FILE, "utf8").replace(/^\s*--.*$/gm, "");
  for (const stmt of sql.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean)) await prisma.$executeRawUnsafe(stmt);
}
async function dropColumns() {
  await prisma.$executeRawUnsafe(`ALTER TABLE "barber_appointments" DROP COLUMN IF EXISTS "cancelReason"`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "barber_appointments" DROP COLUMN IF EXISTS "arrivedAt"`);
}

const req = (url: string, method: string, body?: unknown) =>
  new Request(`http://localhost${url}`, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

before(async () => {
  if (!HAS_DB) return;
  ({ prisma } = await import("@/lib/prisma"));
  statusRoute = await import("@/app/api/barber/appointments/[id]/status/route");
  loyalty = await import("@/lib/barber/loyalty");
  await dropColumns(); // empieza como producción ANTES de pegar el SQL
  A = await makeShop("A");
  B = await makeShop("B");
});

after(async () => {
  if (!HAS_DB) return;
  const shops = await prisma.barbershop.findMany({ where: { slug: { startsWith: `${RUN}-` } }, select: { id: true } });
  const ids = shops.map((x) => x.id);
  try {
    await prisma.$executeRawUnsafe(`DELETE FROM "barber_sale_drafts" WHERE "barbershopId" = ANY($1::text[])`, ids);
  } catch {
    /* sin la tabla de notas */
  }
  await prisma.barberMessage.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberStockMovement.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberCommissionEntry.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberSaleItem.deleteMany({ where: { sale: { barbershopId: { in: ids } } } });
  await prisma.barberSale.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberCashSession.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberAppointmentService.deleteMany({ where: { appointment: { barbershopId: { in: ids } } } });
  await prisma.barberAppointment.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barbershop.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

const readReason = async (id: string) =>
  (await prisma.$queryRaw<Array<{ cancelReason: string | null }>>`SELECT "cancelReason" FROM "barber_appointments" WHERE "id" = ${id}`)[0]?.cancelReason ?? null;

// ── 1. Cancelar con motivo ─────────────────────────────────────────────

test("1 · cancelar con motivo: sin el SQL cancela igual; con el SQL lo guarda; se ve en el historial del cliente", { skip }, async () => {
  const ana = await newClient(A, "Ana");
  session = A.ctx;

  // ANTES del SQL: cancela como hoy y avisa que el motivo no se guardó.
  const a1 = await appt(A, ana, "CONFIRMED", 2 * DAY);
  const r1 = await statusRoute.POST(req(`/x`, "POST", { to: "CANCELLED", reason: "Se enfermó" }), params(a1.id));
  assert.equal(r1.status, 200);
  const b1 = (await r1.json()) as { appointment: { status: string }; reasonSaved: boolean };
  assert.equal(b1.appointment.status, "CANCELLED");
  assert.equal(b1.reasonSaved, false);

  await applySql();
  await applySql(); // idempotente

  // CON el SQL, y por PATCH (como la llama la cita «B»).
  const a2 = await appt(A, ana, "PENDING", 3 * DAY);
  const r2 = await statusRoute.PATCH(req(`/x`, "PATCH", { to: "CANCELLED", reason: "  Se le cruzó el trabajo  " }), params(a2.id));
  assert.equal(r2.status, 200);
  assert.equal(((await r2.json()) as { reasonSaved: boolean }).reasonSaved, true);
  assert.equal(await readReason(a2.id), "Se le cruzó el trabajo");

  // Sin motivo también se cancela (es opcional).
  const a3 = await appt(A, ana, "PENDING", 4 * DAY);
  assert.equal((await statusRoute.POST(req(`/x`, "POST", { to: "CANCELLED" }), params(a3.id))).status, 200);
  assert.equal(await readReason(a3.id), null);

  // Más de 200 caracteres: 400 y la cita NO se cancela.
  const a4 = await appt(A, ana, "PENDING", 5 * DAY);
  const r4 = await statusRoute.POST(req(`/x`, "POST", { to: "CANCELLED", reason: "x".repeat(201) }), params(a4.id));
  assert.equal(r4.status, 400);
  assert.equal((await prisma.barberAppointment.findUniqueOrThrow({ where: { id: a4.id } })).status, "PENDING");

  // El motivo solo viaja al cancelar: en otro estado se ignora.
  await statusRoute.POST(req(`/x`, "POST", { to: "CONFIRMED", reason: "no aplica" }), params(a4.id));
  assert.equal(await readReason(a4.id), null);

  // Otra barbería no cancela una cita ajena.
  session = B.ctx;
  assert.equal((await statusRoute.POST(req(`/x`, "POST", { to: "CANCELLED", reason: "ajena" }), params(a4.id))).status, 404);

  // El historial del cliente dice el motivo.
  const history = await loyalty.getBarberVisitHistory(A.ctx, ana);
  assert.equal(history.entries.find((e) => e.id === a2.id)?.cancelReason, "Se le cruzó el trabajo");
  assert.equal(history.entries.find((e) => e.id === a3.id)?.cancelReason, null);
  session = null;
});

// ── 2. Ya llegó ────────────────────────────────────────────────────────

test("2 · «Ya llegó»: solo pendiente/confirmada de hoy; se quita; Barbero solo en lo suyo; sin el SQL, 409", { skip }, async () => {
  const arrived = await import("@/app/api/barber/appointments/[id]/arrived/route");
  const { startOfDayInTz } = await import("@/lib/barber/commissions");
  const todayStart = startOfDayInTz(new Date(T0), TZ_SEDE).getTime();
  const todayMs = todayStart + HORA_HOY * HOUR - T0; // hoy, lejos de las visitas relativas a «ahora»
  const readArrived = async (id: string) =>
    (await prisma.$queryRaw<Array<{ arrivedAt: Date | null }>>`SELECT "arrivedAt" FROM "barber_appointments" WHERE "id" = ${id}`)[0]?.arrivedAt ?? null;
  const leo = await newClient(A, "Leo");
  const hoy = await appt(A, leo, "CONFIRMED", todayMs);
  session = A.ctx;

  // Sin la columna: 409 y no toca nada.
  await prisma.$executeRawUnsafe(`ALTER TABLE "barber_appointments" DROP COLUMN IF EXISTS "arrivedAt"`);
  const sinSql = await arrived.POST(req("/x", "POST"), params(hoy.id));
  assert.equal(sinSql.status, 409);
  assert.equal(((await sinSql.json()) as { code: string }).code, "SQL_PENDING");
  await applySql();

  const ok = await arrived.POST(req("/x", "POST"), params(hoy.id));
  assert.equal(ok.status, 200);
  assert.ok(((await ok.json()) as { arrivedAt: string }).arrivedAt);
  assert.ok(await readArrived(hoy.id));
  assert.equal((await prisma.barberAppointment.findUniqueOrThrow({ where: { id: hoy.id } })).status, "CONFIRMED", "no cambia el estado");

  assert.equal((await arrived.DELETE(req("/x", "DELETE"), params(hoy.id))).status, 200);
  assert.equal(await readArrived(hoy.id), null, "se quita");

  // LLEGAR CONFIRMA (Rafael, 28-nov; t1-m3): una visita PENDIENTE pasa a
  // CONFIRMADA en el mismo paso; quitar «Ya llegó» no la regresa.
  const pendiente = await appt(A, leo, "PENDING", todayMs + 2 * HOUR);
  const llego = await arrived.POST(req("/x", "POST"), params(pendiente.id));
  assert.equal(llego.status, 200);
  assert.equal(((await llego.json()) as { confirmed: boolean }).confirmed, true);
  assert.equal((await prisma.barberAppointment.findUniqueOrThrow({ where: { id: pendiente.id } })).status, "CONFIRMED", "llegar confirma");
  assert.equal((await arrived.DELETE(req("/x", "DELETE"), params(pendiente.id))).status, 200);
  assert.equal((await prisma.barberAppointment.findUniqueOrThrow({ where: { id: pendiente.id } })).status, "CONFIRMED", "quitarlo no la regresa");
  // Una confirmada no cambia y lo dice.
  const otraVez = await arrived.POST(req("/x", "POST"), params(hoy.id));
  assert.equal(((await otraVez.json()) as { confirmed: boolean }).confirmed, false);
  assert.equal((await arrived.DELETE(req("/x", "DELETE"), params(hoy.id))).status, 200);

  const manana = await appt(A, leo, "CONFIRMED", 2 * DAY + 2 * HOUR);
  assert.equal(((await (await arrived.POST(req("/x", "POST"), params(manana.id))).json()) as { code: string }).code, "NOT_TODAY");
  const enSilla = await appt(A, leo, "IN_PROGRESS", todayMs + HOUR); // misma mañana/noche, otra hora
  assert.equal(((await (await arrived.POST(req("/x", "POST"), params(enSilla.id))).json()) as { code: string }).code, "BAD_STATUS");

  // Barbero: en su visita sí; en la de otro barbero, no.
  session = await staff(A, "BARBER", A.barberId);
  assert.equal((await arrived.POST(req("/x", "POST"), params(hoy.id))).status, 200);
  const otro = await prisma.barber.create({ data: { barbershopId: A.id, name: `Otro ${RUN}`, commissionType: "COMMISSION", commissionPct: new Prisma.Decimal(40) } });
  const ajena = await appt(A, leo, "PENDING", todayMs, { barberId: otro.id });
  assert.equal((await arrived.POST(req("/x", "POST"), params(ajena.id))).status, 403);

  // Otra barbería: 404.
  session = B.ctx;
  assert.equal((await arrived.POST(req("/x", "POST"), params(hoy.id))).status, 404);
  session = null;
});

// ── 2b. Ya llegó en un GRUPO (revisión r1, M2) ─────────────────────────

test("2b · «Ya llegó» de quien reservó un grupo confirma también a sus acompañantes; el de un acompañante, solo a él", { skip }, async () => {
  const arrived = await import("@/app/api/barber/appointments/[id]/arrived/route");
  const { startOfDayInTz } = await import("@/lib/barber/commissions");
  const { resetGruposReadyCache } = await import("@/lib/barber/grupo");
  const grupoSql = fs.readFileSync(abs("sql/barber_reserva_grupo.sql"), "utf8").replace(/^\s*--.*$/gm, "");
  for (const stmt of grupoSql.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean)) await prisma.$executeRawUnsafe(stmt);
  resetGruposReadyCache();
  const todayMs = startOfDayInTz(new Date(T0), TZ_SEDE).getTime() + HORA_HOY * HOUR - T0;
  // Cada pieza con su barbero (en «juntos» van a la misma hora).
  const mkBarber = async (n: string) =>
    (await prisma.barber.create({ data: { barbershopId: A.id, name: `${n} ${RUN}`, commissionType: "COMMISSION", commissionPct: new Prisma.Decimal(40) } })).id;
  const [g1, g2] = [await mkBarber("Grupo1"), await mkBarber("Grupo2")];
  const grupo = async (offset: number) => {
    const head = await appt(A, null, "PENDING", todayMs + offset, { barberId: g1, source: "PUBLIC", clientName: "Quien reservó" });
    const comp = await appt(A, null, "PENDING", todayMs + offset, { barberId: g2, source: "PUBLIC", clientName: "Acompañante" });
    const gid = `g-${RUN}-${seq++}`;
    await prisma.$executeRaw`INSERT INTO "barber_appointment_groups" ("id","barbershopId","mode","size") VALUES (${gid}, ${A.id}, 'juntos', 2)`;
    await prisma.$executeRaw`INSERT INTO "barber_appointment_group_items" ("appointmentId","groupId","barbershopId","position") VALUES (${head.id}, ${gid}, ${A.id}, 0), (${comp.id}, ${gid}, ${A.id}, 1)`;
    return { head, comp };
  };
  const status = async (id: string) => (await prisma.barberAppointment.findUniqueOrThrow({ where: { id } })).status;
  session = A.ctx;

  const uno = await grupo(0);
  const res = await arrived.POST(req("/x", "POST"), params(uno.head.id));
  assert.equal(res.status, 200);
  const body = (await res.json()) as { confirmed: boolean; groupConfirmed: number };
  assert.equal(body.confirmed, true);
  assert.equal(body.groupConfirmed, 1);
  assert.equal(await status(uno.head.id), "CONFIRMED");
  assert.equal(await status(uno.comp.id), "CONFIRMED", "el acompañante ya no queda como solicitud colgada");

  // Marcar al acompañante: solo él; quien reservó sigue esperando su respuesta.
  const dos = await grupo(HOUR);
  const r2 = (await (await arrived.POST(req("/x", "POST"), params(dos.comp.id))).json()) as { confirmed: boolean; groupConfirmed: number };
  assert.equal(r2.confirmed, true);
  assert.equal(r2.groupConfirmed, 0);
  assert.equal(await status(dos.comp.id), "CONFIRMED");
  assert.equal(await status(dos.head.id), "PENDING");
  session = null;
});

// ── 3. Recordatorio ahora — la ruta (el motor se prueba en cita-b-recordatorio) ─

test("3 · ruta del recordatorio: Recepción recibe {status, reason}; el Barbero no manda WhatsApp; otra barbería, 404", { skip }, async () => {
  const remind = await import("@/app/api/barber/appointments/[id]/remind/route");
  const cli = await newClient(A, "Rec");
  const cita = await appt(A, cli, "CONFIRMED", 3 * HOUR);

  session = await staff(A, "RECEPTION");
  const res = await remind.POST(req("/x", "POST"), params(cita.id));
  assert.equal(res.status, 200);
  const body = (await res.json()) as { status: string; reason: string | null; code: string };
  assert.equal(body.status, "skipped", "esta barbería de prueba no tiene WhatsApp conectado");
  assert.equal(body.code, "NOT_CONNECTED");
  assert.ok(body.reason);

  session = await staff(A, "BARBER", A.barberId);
  assert.equal((await remind.POST(req("/x", "POST"), params(cita.id))).status, 403, "sin whatsapp.send");

  session = B.ctx;
  assert.equal((await remind.POST(req("/x", "POST"), params(cita.id))).status, 404);
  session = null;
});

// ── 4. Productos al cobro desde la cita ────────────────────────────────

async function applyDraftsSql() {
  const sql = fs.readFileSync(path.join(ROOT, "sql/barber_por_cobrar.sql"), "utf8").replace(/^\s*--.*$/gm, "");
  for (const stmt of sql.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean)) await prisma.$executeRawUnsafe(stmt);
}
const draftRow = async (id: string) =>
  (await prisma.$queryRaw<Array<{ status: string; saleId: string | null }>>`SELECT "status", "saleId" FROM "barber_sale_drafts" WHERE "id" = ${id}`)[0];

test("4 · productos desde la cita: van a su nota, no tocan existencias; el ticket de la cita los trae y la salda una vez", { skip }, async () => {
  await applyDraftsSql();
  const items = await import("@/app/api/barber/appointments/[id]/draft-items/route");
  const cash = await import("@/lib/barber/cash");
  const drafts = await import("@/lib/barber/sale-drafts");
  const caja = await import("@/lib/barber/commissions");
  await cash.openCashSession(A.ctx, { openingAmount: 0 });

  const eva = await newClient(A, "EvaProd");
  const cita = await appt(A, eva, "IN_PROGRESS", -40 * MIN);
  session = A.ctx;
  const post = (body: unknown, id = cita.id) => items.POST(req("/x", "POST", body), params(id));

  const r1 = await post({ productId: A.productId });
  assert.equal(r1.status, 201);
  await post({ productId: A.productId, qty: 2 });
  const view = (await (await items.GET(req("/x", "GET"), params(cita.id))).json()) as { draftId: string; items: Array<{ productId: string; qty: number; unitPrice: number }> };
  assert.deepEqual(view.items.map((i) => [i.productId, i.qty, i.unitPrice]), [[A.productId, 3, 150]], "suma en el mismo renglón");
  assert.equal((await prisma.barberProduct.findUniqueOrThrow({ where: { id: A.productId } })).stock, 5, "no aparta existencias");
  assert.equal((await drafts.listSaleDrafts(A.ctx)).drafts.some((d) => d.id === view.draftId), false, "no sale en «Por cobrar» general");

  // Validaciones.
  assert.equal((await post({ productId: B.productId })).status, 404, "un producto de otra barbería");
  assert.equal((await post({ productId: A.productId, qty: 0 })).status, 400);
  session = await staff(A, "BARBER", A.barberId);
  assert.equal((await post({ productId: A.productId })).status, 201, "el Barbero en SU visita");
  await items.DELETE(req("/x", "DELETE", { productId: A.productId }), params(cita.id)); // quita el renglón (y la nota)
  session = A.ctx;
  await post({ productId: A.productId, qty: 3 });
  session = B.ctx;
  assert.equal((await post({ productId: A.productId })).status, 404, "otra barbería no la ve");
  session = A.ctx;

  // Completar y cobrar: Caja ve los productos de la cita…
  await prisma.barberAppointment.update({ where: { id: cita.id }, data: { status: "DONE" } });
  const ctxCaja = await cash.getCheckoutContext(A.ctx, FEATURES);
  const pend = ctxCaja.pendingAppointments.find((p) => p.id === cita.id);
  assert.ok(pend?.draft, "la cita trae su nota");
  assert.deepEqual(pend!.draft!.items.map((i) => [i.productId, i.qty]), [[A.productId, 3]]);

  // …y una nota de cita no la salda un cobro sin esa cita.
  await assert.rejects(
    cash.createSale(A.ctx, { clientId: eva, items: [{ kind: "product", id: A.productId }], paymentMethod: "CASH", draftId: pend!.draft!.id }, FEATURES),
    (e: unknown) => e instanceof caja.BarberCajaError && e.code === "DRAFT_NOT_OPEN",
  );

  const sale = await cash.createSale(
    A.ctx,
    {
      appointmentId: cita.id,
      items: [{ kind: "service", id: A.serviceId }, { kind: "product", id: A.productId, qty: 3 }],
      paymentMethod: "CASH",
      draftId: pend!.draft!.id,
    },
    FEATURES,
  );
  assert.equal(sale.total, 200 + 450);
  assert.deepEqual(await draftRow(pend!.draft!.id), { status: "CHARGED", saleId: sale.id });
  assert.equal((await prisma.barberProduct.findUniqueOrThrow({ where: { id: A.productId } })).stock, 2, "existencias bajan al COBRAR");

  // Ya cobrada: no se agregan más desde la cita.
  assert.equal((await post({ productId: A.productId })).status, 409);

  // Una cita cancelada tampoco.
  const cancelada = await appt(A, eva, "CANCELLED", 2 * DAY);
  assert.equal((await post({ productId: A.productId }, cancelada.id)).status, 409);
  session = null;
});

// ── 5. Anticipo desde la cita ──────────────────────────────────────────

test("5 · anticipo desde la cita: mismo registro que Anticipos (turno, ticket al corte), una vez, y el cobro lo descuenta", { skip }, async () => {
  const deposit = await import("@/app/api/barber/appointments/[id]/deposit/route");
  const cash = await import("@/lib/barber/cash");
  try {
    await cash.openCashSession(A.ctx, { openingAmount: 0 });
  } catch {
    /* ya abierto por la prueba anterior */
  }
  const cli = await newClient(A, "Anticipo");
  const cita = await appt(A, cli, "CONFIRMED", 2 * DAY + 4 * HOUR);
  const get = async () => (await deposit.GET(req("/x", "GET"), params(cita.id))).json() as Promise<{ status: string | null; amount: number | null; canRegister: boolean }>;
  const post = (body: unknown, id = cita.id) => deposit.POST(req("/x", "POST", body), params(id));

  session = await staff(A, "RECEPTION");
  assert.deepEqual(await get(), { status: null, amount: null, totalOfServices: 200, canRegister: true });

  const before = await cash.getCashState(A.ctx);
  const r = await post({ amount: 100, paymentMethod: "SPEI" });
  assert.equal(r.status, 201, await r.clone().text());
  const after = await cash.getCashState(A.ctx);
  assert.equal(after.open!.byMethod.SPEI.total - before.open!.byMethod.SPEI.total, 100, "el anticipo entra al corte del día");
  assert.deepEqual(await get(), { status: "PAID", amount: 100, totalOfServices: 200, canRegister: false });

  assert.equal((await post({ amount: 50, paymentMethod: "CASH" })).status, 409, "una sola vez");
  const otra = await appt(A, cli, "CONFIRMED", 3 * DAY + 4 * HOUR);
  assert.equal((await post({ amount: 500, paymentMethod: "CASH" }, otra.id)).status, 400, "no más que el total de la cita");
  assert.equal((await post({ amount: 50, paymentMethod: "BITCOIN" }, otra.id)).status, 400);

  // Sin turno abierto (otra barbería): «Ver como» no abre uno y lo dice; quien
  // cobra en Caja sí cobra, con un turno automático en SU barbería (ws6-t2).
  const deB = await appt(B, await newClient(B, "SinTurno"), "CONFIRMED", 2 * DAY);
  const turnosDeB = () => prisma.barberCashSession.count({ where: { barbershopId: B.ctx.barbershopId } });
  const antesDeB = await turnosDeB();
  session = { ...B.ctx, verComo: { adminId: "qa" } } as unknown as BarberContext;
  const sinTurno = await post({ amount: 50, paymentMethod: "CASH" }, deB.id);
  assert.equal(sinTurno.status, 409, await sinTurno.clone().text());
  assert.equal(await turnosDeB(), antesDeB, "y no abrió nada");
  session = B.ctx;
  assert.equal((await post({ amount: 50, paymentMethod: "CASH" }, deB.id)).status, 201);
  assert.equal(await turnosDeB(), antesDeB + 1, "un turno automático");
  assert.equal((await post({ amount: 50, paymentMethod: "CASH" }, cita.id)).status, 404, "cita de otra barbería");

  session = await staff(A, "BARBER", A.barberId);
  assert.equal((await post({ amount: 50, paymentMethod: "CASH" }, otra.id)).status, 403, "el Barbero no cobra");

  // Al cobrar la cita, el anticipo se descuenta solo (lo de siempre).
  await prisma.barberAppointment.update({ where: { id: cita.id }, data: { status: "DONE", startAt: new Date(T0 - 2 * HOUR), endAt: new Date(T0 - 90 * MIN) } });
  const sale = await cash.createSale(A.ctx, { appointmentId: cita.id, items: [{ kind: "service", id: A.serviceId }], paymentMethod: "CASH" }, FEATURES);
  assert.equal(sale.total, 100, "200 − 100 de anticipo");
  session = null;
});

// ── 6. DTO de la cita ──────────────────────────────────────────────────

test("6 · DTO: arrivedAt, cancelReason, deposit y client {totalVisits, stars}, en lote (2 lecturas para toda la agenda)", { skip }, async () => {
  const server = await import("@/app/api/barber/appointments/_server");
  const detail = await import("@/app/api/barber/appointments/[id]/route");
  const { startOfDayInTz } = await import("@/lib/barber/commissions");
  const dayStart = startOfDayInTz(new Date(T0), TZ_SEDE);
  const at = (h: number) => dayStart.getTime() + h * HOUR - T0;

  // Una barbería limpia para contar exacto.
  const C = await makeShop("C");
  const diego = (await prisma.barberClient.create({
    data: { barbershopId: C.id, name: `Diego ${RUN}`, phone: `58${String(Date.now()).slice(-8)}`, totalVisits: 18, loyaltyCount: 7 },
  })).id;
  const nuevo = await newClient(C, "Nuevo");
  const a1 = await appt(C, diego, "CONFIRMED", at(1), { depositAmount: new Prisma.Decimal(100), depositStatus: "PAID" });
  const a2 = await appt(C, nuevo, "CANCELLED", at(2));
  const a3 = await appt(C, null, "PENDING", at(3), { clientName: "Sin ficha" });
  await prisma.$executeRaw`UPDATE "barber_appointments" SET "arrivedAt" = NOW() WHERE "id" = ${a1.id}`;
  await prisma.$executeRaw`UPDATE "barber_appointments" SET "cancelReason" = ${"Se le cruzó el trabajo"} WHERE "id" = ${a2.id}`;

  // Contar las lecturas de clientes: UNA para toda la agenda.
  let clientReads = 0;
  const original = prisma.barberClient.findMany.bind(prisma.barberClient);
  (prisma.barberClient as unknown as { findMany: unknown }).findMany = (...a: unknown[]) => {
    clientReads++;
    return (original as (...x: unknown[]) => unknown)(...a);
  };
  let agenda: Awaited<ReturnType<typeof server.loadAgendaWindow>>;
  try {
    agenda = await server.loadAgendaWindow(C.id, new Date(dayStart.getTime()), new Date(dayStart.getTime() + DAY));
  } finally {
    (prisma.barberClient as unknown as { findMany: unknown }).findMany = original;
  }
  assert.equal(clientReads, 1, "una sola lectura de clientes para las tres citas");

  const byId = new Map(agenda.appointments.map((x) => [x.id, x] as const));
  const d1 = byId.get(a1.id)!;
  assert.ok(d1.arrivedAt, "Ya llegó");
  assert.deepEqual(d1.deposit, { status: "PAID", amount: 100 });
  assert.deepEqual(d1.client, { totalVisits: 18, stars: 7 });
  assert.equal(d1.cancelReason, null);
  const d2 = byId.get(a2.id)!;
  assert.equal(d2.cancelReason, "Se le cruzó el trabajo");
  assert.deepEqual(d2.client, { totalVisits: 0, stars: 0 }, "cliente nuevo");
  assert.equal(d2.deposit, null);
  const d3 = byId.get(a3.id)!;
  assert.equal(d3.client, null, "sin ficha ligada");
  assert.equal(d3.arrivedAt, null);

  // El detalle (GET /appointments/[id]) trae lo mismo.
  session = C.ctx;
  const res = await detail.GET(req("/x", "GET"), params(a1.id));
  const one = ((await res.json()) as { appointment: { arrivedAt: string | null; client: unknown; deposit: unknown } }).appointment;
  assert.ok(one.arrivedAt);
  assert.deepEqual(one.client, { totalVisits: 18, stars: 7 });
  assert.deepEqual(one.deposit, { status: "PAID", amount: 100 });
  session = null;

  // Sin las columnas del SQL, la agenda sigue (sin esos dos campos).
  await dropColumns();
  try {
    const sinSql = await server.loadAgendaWindow(C.id, new Date(dayStart.getTime()), new Date(dayStart.getTime() + DAY));
    assert.equal(sinSql.appointments.length, 3);
    assert.equal(sinSql.appointments.find((x) => x.id === a1.id)!.arrivedAt, null);
    assert.deepEqual(sinSql.appointments.find((x) => x.id === a1.id)!.client, { totalVisits: 18, stars: 7 });
  } finally {
    await applySql();
  }
});
