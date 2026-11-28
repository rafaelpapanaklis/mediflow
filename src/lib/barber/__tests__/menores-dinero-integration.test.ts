// ws6-t5 · menores de dinero de la revisión completa (28-nov-2026):
//   m3 — el historial de campañas agrupa por el día de la BARBERÍA, no UTC;
//   m4 — «este mes» de /admin/barberías en hora de México, no del servidor;
//   m6 — cancelar un ticket con corte de membresía devuelve el corte a la
//        membresía que USÓ el ticket, no a «la más reciente».
//
// Las de m3/m4 son puras (corren siempre). La de m6 cobra y cancela de verdad
// contra Postgres LOCAL (sin DATABASE_URL local se salta):
//   DATABASE_URL=postgresql://…local… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/menores-dinero-integration.test.ts
import "./_sin-server-only";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { BarberContext } from "@/lib/barber-auth";
import { FALLBACK_BARBER_PLAN_CONFIG } from "@/lib/barber/plan-shared";
import { cancelSale, createSale, openCashSession } from "@/lib/barber/cash";
import { campaignHistoryDay } from "@/lib/barber/campaigns";
import { adminMonthRange } from "@/lib/barber/admin";
import { MEMBERSHIP_USE_PREFIX, parseMembershipUse, parseSaleTag, stripSaleTag } from "@/lib/barber/memberships-core";
import { BASE_LOCAL as HAS_DB, skip } from "./_base-local";

// ── m3 ──────────────────────────────────────────────────────────────────
test("m3 · campaña a las 19:00 de CDMX (01:00 UTC del día siguiente) sale con SU día", () => {
  const enviada = new Date("2026-11-28T01:00:00.000Z"); // 27-nov 19:00 en CDMX
  assert.equal(campaignHistoryDay(enviada, "America/Mexico_City"), "2026-11-27");
  // Contraprueba: lo de antes (toISOString) daba el día siguiente.
  assert.equal(enviada.toISOString().slice(0, 10), "2026-11-28");
  assert.equal(campaignHistoryDay(enviada, "America/Tijuana"), "2026-11-27");
  assert.equal(campaignHistoryDay(enviada, ""), "2026-11-27", "sin zona: la de México");
  const src = readFileSync(join(__dirname, "../campaigns.ts"), "utf8");
  assert.doesNotMatch(src, /msg\.createdAt\.toISOString\(\)\.slice\(0, 10\)/);
});

// ── m4 ──────────────────────────────────────────────────────────────────
test("m4 · el 30-nov a las 20:00 de CDMX (1-dic 02:00 UTC) sigue siendo noviembre", () => {
  const r = adminMonthRange(new Date("2026-12-01T02:00:00.000Z"));
  assert.equal(r.start.toISOString(), "2026-11-01T06:00:00.000Z");
  assert.equal(r.end.toISOString(), "2026-12-01T06:00:00.000Z");
  // Y el 1-dic a las 00:30 de CDMX ya es diciembre.
  assert.equal(adminMonthRange(new Date("2026-12-01T06:30:00.000Z")).start.toISOString(), "2026-12-01T06:00:00.000Z");
  const src = readFileSync(join(__dirname, "../admin.ts"), "utf8");
  assert.doesNotMatch(src, /new Date\(ref\.getFullYear\(\), ref\.getMonth\(\)/, "ya no usa la hora del servidor");
});

// ── m6 (marca) ──────────────────────────────────────────────────────────
test("m6 · la marca de la membresía no convierte el ticket en especial y no se enseña", () => {
  const notas = `Cliente pidió factura\n${MEMBERSHIP_USE_PREFIX}cm_123`;
  assert.equal(parseMembershipUse(notas), "cm_123");
  assert.equal(parseSaleTag(notas), null, "sigue siendo un ticket normal");
  assert.equal(stripSaleTag(notas), "Cliente pidió factura");
  assert.equal(stripSaleTag(`${MEMBERSHIP_USE_PREFIX}cm_123`), null);
  assert.equal(parseMembershipUse("Descuento"), null);
});

// ── m6 (cobro y cancelación de verdad) ──────────────────────────────────
const RUN = `m6${Date.now().toString(36)}`;
const FEATURES = FALLBACK_BARBER_PLAN_CONFIG.PROFESIONAL.features;
const DAY = 86_400_000;
let ctx: BarberContext;
let shopId: string;
let barbero: string;
let corte: string;
let cliente: string;
let cortes: string; // la que cubre el corte (empezó antes)
let barba: string; // otra membresía del mismo cliente, tocada después

before(async () => {
  if (!HAS_DB) return;
  const shop = await prisma.barbershop.create({
    data: { name: "Barbería m6", slug: `${RUN}-a`, plan: "PROFESIONAL", subscriptionStatus: "active", timezone: "America/Mexico_City" },
  });
  const user = await prisma.barberUser.create({
    data: { barbershopId: shop.id, supabaseId: `${RUN}-owner`, email: `${RUN}@test.local`, firstName: "Dueña", lastName: "M6", role: "OWNER" },
  });
  shopId = shop.id;
  ctx = { barberUserId: user.id, barbershopId: shop.id, barbershop: shop, user, barber: null, role: "OWNER" };
  barbero = (await prisma.barber.create({ data: { barbershopId: shopId, name: "Uno", commissionType: "COMMISSION", commissionPct: new Prisma.Decimal(50) } })).id;
  corte = (await prisma.barberService.create({ data: { barbershopId: shopId, name: "Corte", durationMin: 30, price: new Prisma.Decimal(180) } })).id;
  cliente = (await prisma.barberClient.create({ data: { barbershopId: shopId, name: "Socio Doble", phone: `556${Date.now().toString().slice(-7)}` } })).id;
  const planCortes = await prisma.barberMembership.create({ data: { barbershopId: shopId, name: "4 cortes", price: new Prisma.Decimal(600), includedCuts: 4, periodDays: 30 } });
  const planBarba = await prisma.barberMembership.create({ data: { barbershopId: shopId, name: "Barba", price: new Prisma.Decimal(300), includedCuts: 4, periodDays: 30 } });
  cortes = (
    await prisma.barberClientMembership.create({
      data: { barbershopId: shopId, clientId: cliente, membershipId: planCortes.id, status: "ACTIVE", startAt: new Date(Date.now() - 5 * DAY), endAt: new Date(Date.now() + 25 * DAY), cutsUsed: 0 },
    })
  ).id;
  // La de barba: ya con un corte usado y que empieza DESPUÉS (no es el periodo vigente).
  barba = (
    await prisma.barberClientMembership.create({
      data: { barbershopId: shopId, clientId: cliente, membershipId: planBarba.id, status: "ACTIVE", startAt: new Date(Date.now() - 1 * DAY), endAt: new Date(Date.now() + 29 * DAY), cutsUsed: 1 },
    })
  ).id;
  await openCashSession(ctx, { openingAmount: 0 });
});

after(async () => {
  if (!HAS_DB) return;
  await prisma.$executeRawUnsafe(`DELETE FROM "barber_commission_entries" WHERE "barbershopId" = $1`, shopId);
  await prisma.barberSaleItem.deleteMany({ where: { sale: { barbershopId: shopId } } });
  await prisma.barberSale.deleteMany({ where: { barbershopId: shopId } });
  await prisma.barberCashSession.deleteMany({ where: { barbershopId: shopId } });
  await prisma.barberClientMembership.deleteMany({ where: { barbershopId: shopId } });
  await prisma.barberMembership.deleteMany({ where: { barbershopId: shopId } });
  await prisma.barberClient.deleteMany({ where: { barbershopId: shopId } });
  await prisma.barbershop.deleteMany({ where: { id: shopId } });
  await prisma.$disconnect();
});

const usados = async () =>
  Object.fromEntries(
    (await prisma.barberClientMembership.findMany({ where: { barbershopId: shopId }, select: { id: true, cutsUsed: true } })).map((m) => [m.id, m.cutsUsed]),
  );

test("m6 · dos membresías: cancelar devuelve el corte a la que lo cubrió, aunque la otra se haya tocado después", { skip }, async () => {
  const sale = await createSale(
    ctx,
    { clientId: cliente, barberId: barbero, items: [{ kind: "service", id: corte }], membershipItemIndex: 0, paymentMethod: "CASH", notes: "Nota del cajero" },
    FEATURES,
  );
  const antes = await usados();
  const cubrio = antes[cortes] === 1 ? cortes : barba;
  const otra = cubrio === cortes ? barba : cortes;
  const row = await prisma.barberSale.findUniqueOrThrow({ where: { id: sale.id }, select: { notes: true } });
  assert.equal(parseMembershipUse(row.notes), cubrio, "el ticket guarda qué membresía usó");
  assert.equal(sale.notes, "Nota del cajero", "la marca no se le enseña a nadie");

  // La OTRA se toca después (p. ej. el dueño la editó): con la regla vieja
  // («la más reciente con cortes usados») el corte volvía a ésa.
  await prisma.barberClientMembership.update({ where: { id: otra }, data: { updatedAt: new Date(Date.now() + 60_000), cutsUsed: { increment: 1 } } });
  const tocada = await usados();

  await cancelSale(ctx, sale.id, { reason: "prueba m6" });
  const despues = await usados();
  assert.equal(despues[cubrio], tocada[cubrio] - 1, "vuelve a la que lo cubrió");
  assert.equal(despues[otra], tocada[otra], "la otra no se toca");
});

// ── r1 m1 (revisión ws6-t3): la marca no se puede escribir a mano ──────────
test("r1 m1 · si una nota trae dos marcas, gana la ÚLTIMA (la que pega el servidor)", () => {
  const notas = `${MEMBERSHIP_USE_PREFIX}cm_escrita\nNota\n${MEMBERSHIP_USE_PREFIX}cm_servidor`;
  assert.equal(parseMembershipUse(notas), "cm_servidor");
  // Contraprueba: la regla anterior (la primera) devolvía la escrita.
  assert.equal(notas.split("\n").find((l) => l.startsWith(MEMBERSHIP_USE_PREFIX))?.slice(MEMBERSHIP_USE_PREFIX.length), "cm_escrita");
});

test("r1 m1 · cobrar con la marca escrita en la nota: 400 y nada se cobra; la membresía queda igual", { skip }, async () => {
  const antes = await usados();
  const ventas = await prisma.barberSale.count({ where: { barbershopId: shopId } });
  for (const nota of [`${MEMBERSHIP_USE_PREFIX}${barba}`, `Hola\n${MEMBERSHIP_USE_PREFIX}${barba}`, `ojo ${MEMBERSHIP_USE_PREFIX}x`]) {
    await assert.rejects(
      createSale(
        ctx,
        { clientId: cliente, barberId: barbero, items: [{ kind: "service", id: corte }], membershipItemIndex: 0, paymentMethod: "CASH", notes: nota },
        FEATURES,
      ),
      (e: unknown) => (e as { status?: number; code?: string }).status === 400 && (e as { code?: string }).code === "INVALID_INPUT",
    );
  }
  assert.equal(await prisma.barberSale.count({ where: { barbershopId: shopId } }), ventas);
  assert.deepEqual(await usados(), antes);
  // El motivo de cancelación pasa por la misma limpieza.
  const src = readFileSync(join(__dirname, "../cash.ts"), "utf8");
  assert.match(src, /if \(s\.includes\(MEMBERSHIP_USE_PREFIX\)\)/);
});
