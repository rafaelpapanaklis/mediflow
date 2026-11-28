// Arreglos de la QA en vivo de push10 (ws6-t6, 28-nov-2026), contra Postgres REAL.
//
//   F1 · la reserva pública para 2 o más personas decía «No hay lugares
//        libres»: la petición de días salía con `modo=juntos` (el grupo pisaba
//        el `modo=dias`) y la ruta contestaba 400 «Fecha inválida».
//        Ahora el grupo va en `grupo=juntos|seguidas`. La forma vieja se
//        sigue entendiendo y nunca da 500.
//   r1 M2 de punta a punta · reserva en grupo por la ruta pública (en «Las
//        apruebo yo») → «Ya llegó» en quien reservó → confirma a todos.
//   f2 · la agenda recibe las líneas del ticket de una visita cobrada.
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/qa-push10-integration.test.ts
//
// Solo contra una base LOCAL: crea y borra barberías.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import type { BarberContext } from "@/lib/barber-auth";
import { BarberForbiddenError, hasBarberPermission } from "@/lib/barber/permissions";
import { FALLBACK_BARBER_PLAN_CONFIG } from "@/lib/barber/plan-shared";
import { BASE_LOCAL as HAS_DB, skip } from "./_base-local";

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
const RUN = `qa10${Date.now().toString(36)}`;
const TZ = "America/Mexico_City";
const creadas: string[] = [];

interface Tienda {
  id: string;
  slug: string;
  ctx: BarberContext;
  barberIds: string[];
  corteId: string;
}

/** Una barbería con 3 barberos que trabajan TODO el día, todos los días. */
async function crearTienda(tag: string): Promise<Tienda> {
  const shop = await prisma.barbershop.create({
    data: { name: `QA10 ${tag}`, slug: `${RUN}-${tag}`, plan: "PROFESIONAL", subscriptionStatus: "active", timezone: TZ, address: "Av. Juárez 120" },
  });
  creadas.push(shop.id);
  // «Las apruebo yo»: la reserva nace como solicitud (lo que vio la QA).
  await prisma.barbershop.update({ where: { id: shop.id }, data: { bookingPolicy: "manual" } as never });
  const user = await prisma.barberUser.create({
    data: { barbershopId: shop.id, supabaseId: `${RUN}-${tag}-owner`, email: `${RUN}-${tag}@test.local`, firstName: "Dueña", lastName: tag, role: "OWNER" },
  });
  const barberIds: string[] = [];
  for (const n of ["Uno", "Dos", "Tres"]) {
    const b = await prisma.barber.create({ data: { barbershopId: shop.id, name: `${n} ${tag}`, isActive: true } });
    barberIds.push(b.id);
    await prisma.barberSchedule.createMany({
      data: Array.from({ length: 7 }, (_, d) => ({ barbershopId: shop.id, barberId: b.id, dayOfWeek: d, startMinute: 0, endMinute: 24 * 60, isActive: true })),
    });
  }
  const corte = await prisma.barberService.create({
    data: { barbershopId: shop.id, name: "Corte", durationMin: 30, price: new Prisma.Decimal(200), isActive: true },
  });
  return {
    id: shop.id,
    slug: shop.slug,
    ctx: { barberUserId: user.id, barbershopId: shop.id, barbershop: shop, user, barber: null, role: "OWNER" } as BarberContext,
    barberIds,
    corteId: corte.id,
  };
}

let ipSeq = 0;
const ip = () => `10.77.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;

async function slots(t: Tienda, qs: Record<string, string>) {
  const mod = await import("@/app/api/barber/public/booking/[slug]/slots/route");
  const url = `http://localhost/api/barber/public/booking/${t.slug}/slots?${new URLSearchParams({ servicios: t.corteId, barbero: "any", ...qs })}`;
  const res = await mod.GET(new NextRequest(url, { headers: { "x-forwarded-for": ip() } }), { params: Promise.resolve({ slug: t.slug }) });
  return { status: res.status, body: (await res.json()) as { days?: string[]; slots?: Array<{ time: string; available: number }>; error?: string } };
}

let A: Tienda;

before(async () => {
  if (!HAS_DB) return;
  ({ prisma } = await import("@/lib/prisma"));
  const grupoSql = fs.readFileSync(abs("sql/barber_reserva_grupo.sql"), "utf8").replace(/^\s*--.*$/gm, "");
  for (const stmt of grupoSql.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean)) await prisma.$executeRawUnsafe(stmt);
  (await import("@/lib/barber/grupo")).resetGruposReadyCache();
  A = await crearTienda("a");
});

after(async () => {
  if (!HAS_DB) return;
  for (const id of creadas) {
    await prisma.$executeRaw`DELETE FROM "barber_appointment_group_items" WHERE "barbershopId" = ${id}`.catch(() => 0);
    await prisma.$executeRaw`DELETE FROM "barber_appointment_groups" WHERE "barbershopId" = ${id}`.catch(() => 0);
    await prisma.barbershop.delete({ where: { id } }).catch(() => undefined);
  }
  await prisma.$disconnect();
  M._load = originalLoad;
});

// ── F1 ─────────────────────────────────────────────────────────────────

test("F1 · 2 y 3 personas, juntos y seguidas: la petición de días da días (y la de horas, horas)", { skip }, async () => {
  const solo = await slots(A, { modo: "dias", dias: "28" });
  assert.equal(solo.status, 200);
  assert.ok((solo.body.days ?? []).length >= 27, "una persona: casi todo el mes con lugar");

  for (const [personas, grupo] of [["2", "juntos"], ["3", "juntos"], ["2", "seguidas"], ["3", "seguidas"]] as const) {
    const r = await slots(A, { modo: "dias", dias: "28", personas, grupo });
    assert.equal(r.status, 200, `${personas} ${grupo}: ${JSON.stringify(r.body)}`);
    assert.ok((r.body.days ?? []).length > 0, `${personas} ${grupo}: tiene que haber días`);
    const dia = r.body.days![r.body.days!.length - 1];
    const h = await slots(A, { modo: "horas", fecha: dia, personas, grupo });
    assert.equal(h.status, 200);
    assert.ok((h.body.slots ?? []).length > 0, `${personas} ${grupo}: horas el ${dia}`);
    if (grupo === "juntos") {
      for (const s of h.body.slots!) assert.ok(s.available >= Number(personas), `juntos: ${s.time} con ${s.available} libres`);
    }
  }
});

test("F1 · el grupo SÍ se aplica: 4 juntos con 3 barberos no tiene lugar; 4 seguidas sí", { skip }, async () => {
  const juntos4 = await slots(A, { modo: "dias", dias: "28", personas: "4", grupo: "juntos" });
  assert.equal(juntos4.status, 200);
  assert.deepEqual(juntos4.body.days, [], "con 3 barberos no caben 4 a la misma hora");
  const seguidas4 = await slots(A, { modo: "dias", dias: "28", personas: "4", grupo: "seguidas" });
  assert.ok((seguidas4.body.days ?? []).length > 0);
});

test("F1 · con 1 persona, todo igual que antes (con o sin `personas=1`)", { skip }, async () => {
  const antes = await slots(A, { modo: "dias", dias: "28" });
  const uno = await slots(A, { modo: "dias", dias: "28", personas: "1", grupo: "juntos" });
  assert.deepEqual(uno.body.days, antes.body.days);
  const dia = antes.body.days![1];
  const h0 = await slots(A, { fecha: dia });
  const h1 = await slots(A, { modo: "horas", fecha: dia });
  assert.equal(h0.status, 200);
  assert.deepEqual(h1.body.slots, h0.body.slots);
});

test("F1 · un enlace o caché viejo (`modo=juntos`) se entiende y nunca da 500", { skip }, async () => {
  const nuevo = await slots(A, { modo: "dias", dias: "28", personas: "2", grupo: "juntos" });
  // La petición EXACTA que mandaba la página rota.
  const viejo = await slots(A, { modo: "juntos", dias: "28", personas: "2" });
  assert.equal(viejo.status, 200, JSON.stringify(viejo.body));
  assert.deepEqual(viejo.body.days, nuevo.body.days);
  const dia = nuevo.body.days![0];
  const horasViejo = await slots(A, { modo: "seguidas", fecha: dia, personas: "3" });
  const horasNuevo = await slots(A, { modo: "horas", fecha: dia, personas: "3", grupo: "seguidas" });
  assert.equal(horasViejo.status, 200);
  assert.deepEqual(horasViejo.body.slots, horasNuevo.body.slots);
  // Sin fecha ni días: 400 como siempre, no 500.
  const raro = await slots(A, { modo: "juntos", personas: "2" });
  assert.equal(raro.status, 400);
  const basura = await slots(A, { modo: "dias", dias: "28", personas: "2", grupo: "raro" });
  assert.equal(basura.status, 200, "un grupo que no se entiende se calcula para una persona");
  assert.deepEqual(basura.body.days, (await slots(A, { modo: "dias", dias: "28" })).body.days);
});

// ── r1 M2 de punta a punta ─────────────────────────────────────────────

test("r1 M2 · reserva en grupo por la ruta pública → «Ya llegó» en quien reservó confirma a todo el grupo", { skip }, async () => {
  const booking = await import("@/app/api/barber/public/booking/[slug]/route");
  const arrived = await import("@/app/api/barber/appointments/[id]/arrived/route");
  const { barberTodayISO } = await import("@/lib/barber/booking-core");
  const hoy = barberTodayISO(TZ);

  // Lo que hace la página: días → horas → reservar. Hoy, porque «Ya llegó» es solo del día.
  const dias = await slots(A, { modo: "dias", dias: "28", personas: "3", grupo: "juntos" });
  assert.ok(dias.body.days!.includes(hoy), "los barberos trabajan todo el día: hoy hay lugar");
  const horas = await slots(A, { modo: "horas", fecha: hoy, personas: "3", grupo: "juntos" });
  const hora = horas.body.slots![0]?.time;
  assert.ok(hora, "hay una hora libre para los 3 hoy");

  const req = new NextRequest(`http://localhost/api/barber/public/booking/${A.slug}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip() },
    body: JSON.stringify({
      serviceIds: [A.corteId],
      barberId: "any",
      date: hoy,
      time: hora,
      name: "Luis Pérez",
      phone: `55${String(Date.now() % 1e8).padStart(8, "0")}`,
      group: { mode: "juntos", companions: ["Ana López", "Eva Ruiz"] },
    }),
  });
  const res = await booking.POST(req, { params: Promise.resolve({ slug: A.slug }) });
  const body = (await res.json()) as { ok?: boolean; status?: string; group?: { people: unknown[] } | null; error?: string };
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.status, "PENDING", "«Las apruebo yo»: entra como solicitud");
  assert.equal(body.group?.people.length, 2, "la respuesta lista a los 2 acompañantes");

  const citas = await prisma.barberAppointment.findMany({ where: { barbershopId: A.id }, orderBy: { createdAt: "asc" }, select: { id: true, status: true, barberId: true } });
  assert.equal(citas.length, 3);
  assert.ok(citas.every((c) => c.status === "PENDING"));
  assert.equal(new Set(citas.map((c) => c.barberId)).size, 3, "juntos: cada quien con su barbero");
  const items = await prisma.$queryRaw<Array<{ appointmentId: string; position: number }>>`
    SELECT "appointmentId", "position" FROM "barber_appointment_group_items" WHERE "barbershopId" = ${A.id} ORDER BY "position"`;
  const head = items[0].appointmentId;

  session = A.ctx;
  const r = await arrived.POST(new NextRequest("http://localhost/x", { method: "POST" }), { params: Promise.resolve({ id: head }) });
  const rb = (await r.json()) as { confirmed?: boolean; groupConfirmed?: number };
  session = null;
  assert.equal(r.status, 200, JSON.stringify(rb));
  assert.equal(rb.confirmed, true);
  assert.equal(rb.groupConfirmed, 2);
  const despues = await prisma.barberAppointment.findMany({ where: { barbershopId: A.id }, select: { status: true } });
  assert.deepEqual(despues.map((c) => c.status), ["CONFIRMED", "CONFIRMED", "CONFIRMED"]);
});

// ── f2: la agenda trae las líneas del ticket ───────────────────────────

test("f2 · loadChargedSales trae las líneas, la propina y el total del ticket (no los de la reserva)", { skip }, async () => {
  const { loadChargedSales } = await import("@/app/api/barber/appointments/_server");
  const start = new Date(Date.now() + 40 * 24 * 3600_000);
  const cita = await prisma.barberAppointment.create({
    data: {
      barbershopId: A.id, barberId: A.barberIds[0], status: "DONE", startAt: start, endAt: new Date(start.getTime() + 30 * 60_000),
      services: { create: [{ serviceId: A.corteId, priceAtBooking: new Prisma.Decimal(200) }] },
    },
  });
  const cera = await prisma.barberProduct.create({ data: { barbershopId: A.id, name: "Cera", price: new Prisma.Decimal(100), stock: 3 } });
  const sale = await prisma.barberSale.create({
    data: {
      barbershopId: A.id, appointmentId: cita.id, barberId: A.barberIds[0], soldByUserId: A.ctx.barberUserId,
      subtotal: new Prisma.Decimal(270), tip: new Prisma.Decimal(20), total: new Prisma.Decimal(290),
      items: {
        create: [
          { serviceId: A.corteId, description: "Corte", qty: 1, unitPrice: new Prisma.Decimal(200) },
          { productId: cera.id, description: "Cera", qty: 1, unitPrice: new Prisma.Decimal(100) },
          { description: "Descuento", qty: 1, unitPrice: new Prisma.Decimal(-30) },
        ],
      },
    },
  });
  const charged = (await loadChargedSales(A.id, [cita.id]))[cita.id];
  assert.equal(charged.saleId, sale.id);
  assert.equal(charged.total, 290);
  assert.equal(charged.tip, 20);
  const porNombre = (x: { description: string }, y: { description: string }) => x.description.localeCompare(y.description);
  assert.deepEqual([...charged.items].sort(porNombre), [
    { description: "Cera", qty: 1, amount: 100, kind: "product" },
    { description: "Corte", qty: 1, amount: 200, kind: "service" },
    { description: "Descuento", qty: 1, amount: -30, kind: "other" },
  ]);
});
