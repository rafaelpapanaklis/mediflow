// ═══════════════════════════════════════════════════════════════════════
// Arreglos de textos y pantallas (ws6-t4, 28-nov-2026) contra una base REAL.
// Fuente: REPORTE-ws6-t1-uso.md, tabla MENORES.
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/textos-pantallas-integration.test.ts
//
//   · m1  — el alta de un barbero devuelve la fila leída DESPUÉS de heredar el
//           horario (sin «no tiene horario» falso) y dice de dónde lo heredó;
//   · m7  — Reportes de «Hoy» cuenta las horas muertas solo hasta ahora;
//   · m11 — Comisiones: la base de productos sale aparte, sin tocar el cálculo.
//   · r1 m1 — el contador «soporte te contestó» pasa al menú lateral;
//   · r1 m2 — «Mi cuenta» decide «sin portal» con la regla del envío del código.
// Sin base local se salta (crea y borra barberías).
// ═══════════════════════════════════════════════════════════════════════
import "./_sin-server-only";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { BarberContext } from "@/lib/barber-auth";
import { FALLBACK_BARBER_PLAN_CONFIG } from "@/lib/barber/plan-shared";
import { createBarberProfile, listBarbers } from "@/lib/barber/team";
import { getReportsSummary } from "@/lib/barber/stats";
import { currentPeriodKey } from "@/lib/barber/commissions";
import { productCommissionReady, resetProductCommissionReadyCache } from "@/lib/barber/comision-productos";
import { basesDeProductos, partirBase } from "@/lib/barber/comisiones-bases";
import { shopDateISO, shopLocalToUtc } from "@/lib/barber/agenda";
import { resolveBarberNav } from "@/lib/barber/nav";
import { barberiaPuedeMandarCodigoPortal } from "@/lib/barber/whatsapp";
import { barberiaTieneWhatsApp } from "@/lib/barber/wa-conectado";
import { skip as skipDb } from "./_base-local";

const RUN = `tp${Date.now().toString(36)}`;
const TZ = "America/Mexico_City";
const PRO = FALLBACK_BARBER_PLAN_CONFIG.PROFESIONAL.features;

let ctxA: BarberContext; // sin Mi web ni barberos: nada que heredar
let ctxB: BarberContext; // con horario publicado en Mi web
let shopA: string;
let shopB: string;

async function nuevaSede(sufijo: string): Promise<BarberContext> {
  const shop = await prisma.barbershop.create({
    data: { name: `Textos ${sufijo}`, slug: `${RUN}-${sufijo}`, plan: "PROFESIONAL", subscriptionStatus: "active", timezone: TZ },
  });
  const user = await prisma.barberUser.create({
    data: { barbershopId: shop.id, supabaseId: `${RUN}-${sufijo}`, email: `${RUN}-${sufijo}@test.local`, firstName: "Dueño", lastName: "T", role: "OWNER" },
  });
  return { barberUserId: user.id, barbershopId: shop.id, barbershop: shop, user, barber: null, role: "OWNER" };
}

before(async () => {
  if (skipDb) return;
  ctxA = await nuevaSede("a");
  ctxB = await nuevaSede("b");
  shopA = ctxA.barbershopId;
  shopB = ctxB.barbershopId;
  // Mi web de B: lunes a sábado de 10 a 20 (dia 0 = lunes en el editor).
  await prisma.barberLandingConfig.create({
    data: {
      barbershopId: shopB,
      template: "clasica",
      config: { horario: [0, 1, 2, 3, 4, 5].map((dia) => ({ dia, abierto: true, desde: "10:00", hasta: "20:00" })) },
    },
  });
});

after(async () => {
  if (skipDb) return;
  const ids = (await prisma.barbershop.findMany({ where: { slug: { startsWith: `${RUN}-` } }, select: { id: true } })).map((s) => s.id);
  await prisma.barberCommissionEntry.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barberSupportTicket.deleteMany({ where: { barbershopId: { in: ids } } });
  await prisma.barbershop.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

// ── m1 ──────────────────────────────────────────────────────────────────

test("m1: sin nada que heredar, el alta avisa «no tiene horario» y no promete nada", { skip: skipDb }, async () => {
  const b = await createBarberProfile(ctxA, { name: "Primero A", commissionType: "COMMISSION", commissionPct: 50 });
  assert.equal(b.noSchedule, true, "de verdad no tiene horario");
  assert.equal(b.inheritedSchedule, null);
});

test("m1: hereda el horario del local → la fila ya NO dice «no tiene horario» y dice de dónde salió", { skip: skipDb }, async () => {
  const b = await createBarberProfile(ctxB, { name: "Nuevo B", commissionType: "COMMISSION", commissionPct: 50 });
  // Contraprueba: antes la fila se leía ANTES de heredar y salía en true.
  assert.equal(b.noSchedule, false, "la respuesta del alta coincide con lo que se ve al recargar");
  assert.equal(b.inheritedSchedule, "local");
  const turnos = await prisma.barberSchedule.count({ where: { barberId: b.id, isActive: true } });
  assert.equal(turnos, 6);
  const recargado = (await listBarbers(ctxB, [shopB])).find((x) => x.id === b.id)!;
  assert.equal(recargado.noSchedule, b.noSchedule, "alta y recarga dicen lo mismo");
});

test("m1: sin Mi web pero con un barbero que ya trabaja → copia el suyo y lo dice («barber»)", { skip: skipDb }, async () => {
  const viejo = await prisma.barber.create({ data: { barbershopId: shopA, name: "Antiguo A", commissionType: "COMMISSION", commissionPct: new Prisma.Decimal(40) } });
  await prisma.barberSchedule.createMany({
    data: [1, 2].map((dayOfWeek) => ({ barbershopId: shopA, barberId: viejo.id, dayOfWeek, startMinute: 600, endMinute: 840 })),
  });
  const b = await createBarberProfile(ctxA, { name: "Segundo A", commissionType: "COMMISSION", commissionPct: 50 });
  assert.equal(b.inheritedSchedule, "barber");
  assert.equal(b.noSchedule, false);
});

test("m1: dado de alta apagado («no recibe citas») no hereda ni avisa", { skip: skipDb }, async () => {
  const b = await createBarberProfile(ctxB, { name: "Apagado B", isActive: false, commissionType: "COMMISSION", commissionPct: 50 });
  assert.equal(b.inheritedSchedule, null);
  assert.equal(await prisma.barberSchedule.count({ where: { barberId: b.id } }), 0);
});

// ── m7 ──────────────────────────────────────────────────────────────────

test("m7: «Hoy» a la 1:40 a. m. no tiene horas muertas; a las 3:40 p. m. solo las ya pasadas", { skip: skipDb }, async () => {
  // Shop A ya tiene a «Antiguo A» lunes y martes 10–14 y a «Segundo A» con lo mismo.
  // Se le pone horario TODOS los días de 7 a 20 a un barbero más (13 horas abiertas).
  const todo = await prisma.barber.create({ data: { barbershopId: shopA, name: "Diario A", commissionType: "COMMISSION", commissionPct: new Prisma.Decimal(40) } });
  await prisma.barberSchedule.createMany({
    data: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ barbershopId: shopA, barberId: todo.id, dayOfWeek, startMinute: 7 * 60, endMinute: 20 * 60 })),
  });
  const hoy = shopDateISO(new Date(), TZ);
  const madrugada = shopLocalToUtc(hoy, 1 * 60 + 40, TZ);
  const tarde = shopLocalToUtc(hoy, 15 * 60 + 40, TZ);

  const r1 = await getReportsSummary(ctxA, { range: "today", features: PRO, now: madrugada });
  assert.equal(r1.occupancy.openSlots, 0, "a la 1:40 todavía no pasa ninguna hora abierta");
  assert.equal(r1.occupancy.deadSlots.length, 0, "antes decía «12 horas abiertas sin visitas, de 13»");

  const r2 = await getReportsSummary(ctxA, { range: "today", features: PRO, now: tarde });
  // De 7 a 15 (exclusivo): 7, 8, …, 14 = 8 horas ya cerradas.
  assert.equal(r2.occupancy.openSlots, 8);
  assert.equal(r2.occupancy.deadSlots.length, 8);
  assert.ok(r2.occupancy.deadSlots.every((d) => d.hour < 15), "ninguna hora que todavía no ocurre");
});

test("m7: el mes completo que ya pasó cuenta el día entero", { skip: skipDb }, async () => {
  const ayer = new Date(Date.now() - 86_400_000);
  const ayerISO = shopDateISO(ayer, TZ);
  const r = await getReportsSummary(ctxA, { range: "custom", from: ayerISO, to: ayerISO, features: PRO, now: new Date() });
  assert.equal(r.occupancy.openSlots >= 13, true, `ayer estuvo abierto completo (${r.occupancy.openSlots})`);
});

// ── m11 ─────────────────────────────────────────────────────────────────

test("m11: la base de productos sale aparte (servicios $200 + productos $100 = base $300)", { skip: skipDb }, async (t) => {
  resetProductCommissionReadyCache();
  if (!(await productCommissionReady(prisma as never))) return t.skip("sql/barber_comision_productos.sql no está pegado en esta base local");
  const periodKey = currentPeriodKey(TZ);
  const pt = await prisma.barber.create({ data: { barbershopId: shopB, name: "PT B", commissionType: "COMMISSION", commissionPct: new Prisma.Decimal(50) } });
  const e = await prisma.barberCommissionEntry.create({
    data: { barbershopId: shopB, barberId: pt.id, base: new Prisma.Decimal(300), pct: new Prisma.Decimal(50), amount: new Prisma.Decimal(110), periodKey },
  });
  await prisma.$executeRaw`UPDATE "barber_commission_entries" SET "productBase" = 100, "productPct" = 10, "productAmount" = 10 WHERE "id" = ${e.id}`;
  // Otra de solo servicios: no suma a la base de productos.
  await prisma.barberCommissionEntry.create({
    data: { barbershopId: shopB, barberId: pt.id, base: new Prisma.Decimal(180), pct: new Prisma.Decimal(50), amount: new Prisma.Decimal(90), periodKey },
  });
  const bases = await basesDeProductos({ barbershopId: shopB, periodKey, barberIds: [pt.id] });
  assert.deepEqual(bases, { [pt.id]: 100 });
  assert.deepEqual(partirBase(480, bases[pt.id]), { servicios: 380, productos: 100 });
  // Aislada por barbería: la misma consulta con la otra sede no ve nada.
  assert.deepEqual(await basesDeProductos({ barbershopId: shopA, periodKey, barberIds: [pt.id] }), {});
});

// ── r1 m1: «soporte te contestó» en el menú lateral ─────────────────────

test("r1 m1: el menú lleva en Soporte cuántos tickets esperan a la barbería (solo WAITING_REPLY, solo los suyos)", { skip: skipDb }, async () => {
  const soporte = async (ctx: BarberContext) =>
    (await resolveBarberNav(ctx, { features: PRO, paid: true })).find((i) => i.key === "soporte");
  assert.ok(await soporte(ctxA), "el dueño ve Soporte");
  assert.equal((await soporte(ctxA))?.count, undefined, "sin tickets, sin número");
  const ticket = (barbershopId: string, createdByUserId: string, status: "OPEN" | "WAITING_REPLY") =>
    prisma.barberSupportTicket.create({ data: { barbershopId, createdByUserId, subject: `${RUN} ${status}`, status } });
  await ticket(shopA, ctxA.barberUserId, "WAITING_REPLY");
  await ticket(shopA, ctxA.barberUserId, "WAITING_REPLY");
  await ticket(shopA, ctxA.barberUserId, "OPEN"); // la pelota es de soporte: no cuenta
  await ticket(shopB, ctxB.barberUserId, "WAITING_REPLY"); // otra barbería
  assert.equal((await soporte(ctxA))?.count, 2);
  assert.equal((await soporte(ctxB))?.count, 1);
  const otras = (await resolveBarberNav(ctxA, { features: PRO, paid: true })).filter((i) => i.key !== "soporte");
  assert.ok(otras.every((i) => i.count === undefined), "ninguna otra entrada trae contador del servidor");
});

// ── r1 m2: «sin portal» con la misma regla que el envío del código ──────

test("r1 m2: con el emisor de plataforma encendido, una sede sin número propio SÍ tiene portal", { skip: skipDb }, async () => {
  const antes = { ...process.env };
  try {
    delete process.env.BARBER_WA_PLATFORM_SENDER;
    assert.equal(await barberiaPuedeMandarCodigoPortal(shopA), false, "hoy (bandera apagada): sin número no sale el código");
    process.env.BARBER_WA_PLATFORM_SENDER = "1";
    process.env.BARBER_WA_PLATFORM_PHONE_NUMBER_ID = "123";
    process.env.BARBER_WA_PLATFORM_TOKEN = "token-plataforma";
    assert.equal(await barberiaPuedeMandarCodigoPortal(shopA), true, "con plataforma el código sale: «Mi cuenta» no dice «sin portal»");
    // Contraprueba: el criterio de antes (número + token propios) decía que no.
    assert.equal(await barberiaTieneWhatsApp(shopA), false);
    // Una sede que eligió su propio número y no lo tiene: no sale, ni con plataforma.
    await prisma.barbershop.update({ where: { id: shopB }, data: { whatsappSenderMode: "OWN_WABA" } });
    assert.equal(await barberiaPuedeMandarCodigoPortal(shopB), false);
    assert.equal(await barberiaPuedeMandarCodigoPortal("no-existe"), false);
  } finally {
    for (const k of ["BARBER_WA_PLATFORM_SENDER", "BARBER_WA_PLATFORM_PHONE_NUMBER_ID", "BARBER_WA_PLATFORM_TOKEN"]) {
      if (antes[k] === undefined) delete process.env[k];
      else process.env[k] = antes[k];
    }
  }
});

test("r1 m2: con número y token propios, portal (como antes)", { skip: skipDb }, async () => {
  await prisma.barbershop.update({ where: { id: shopB }, data: { phoneNumberId: `${RUN}-pn`, whatsappToken: "token-propio" } });
  assert.equal(await barberiaPuedeMandarCodigoPortal(shopB), true);
  assert.equal(await barberiaTieneWhatsApp(shopB), true, "los dos criterios coinciden con la bandera apagada");
});
