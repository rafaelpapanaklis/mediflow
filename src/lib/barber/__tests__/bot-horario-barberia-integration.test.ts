// Unión del bot (ws6-t6): «usar el horario de la barbería» (`useShopHours`)
// usa DE VERDAD los turnos de la barbería, y los de ESA sede.
//
//   · fuera de los turnos de sus barberos → aviso fuera de horario;
//   · un barbero dado de baja no abre la barbería (como el motor de huecos);
//   · cada sede con su horario (la raíz no presta el suyo);
//   · un día cerrado entero (bloqueo sin barbero: festivo) = fuera de horario.
//
// Contra Postgres REAL (PGlite + pglite-socket sirve). Sin DATABASE_URL se
// SALTAN. JAMÁS apuntarlas a producción: crean y borran barberías.
import "./_sin-server-only";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";
import { runBarberBotTurn, saveBarberBotSettings } from "../bot";
import { addIsoDays, barberTodayISO, barberTzLocalToUtc } from "../booking-core";

const HAS_DB = Boolean(process.env.DATABASE_URL);
const skip = HAS_DB ? false : "DATABASE_URL no definido: se salta la integración";
const RUN = `bhb${Date.now().toString(36)}`;
const TZ = "America/Mexico_City";
const CERRADO = "CERRADO: abrimos a las 4 pm.";
/** Algo que el motor sin IA no reconoce (con la IA apagada pasa a una persona). */
const DUDA = "una duda sobre mi barba";
/** Un día cualquiera de la semana que viene, en la zona de la barbería. */
const DIA = addIsoDays(barberTodayISO(TZ), 3);

let raizId = "";
let sedeId = "";
let ownerId = "";
let tel = 0;

async function barberoCon(shopId: string, nombre: string, desde: number, hasta: number, activo = true) {
  const b = await prisma.barber.create({ data: { barbershopId: shopId, name: nombre, isActive: activo } });
  for (let d = 0; d < 7; d++) {
    await prisma.barberSchedule.create({
      data: { barbershopId: shopId, barberId: b.id, dayOfWeek: d, startMinute: desde * 60, endMinute: hasta * 60, isActive: true },
    });
  }
  return b.id;
}

/** El turno a la hora local `hora` de DIA. */
async function aLas(shopId: string, hora: number) {
  const phone = `55666600${String(++tel).padStart(2, "0")}`;
  const now = barberTzLocalToUtc(DIA, hora, 0, TZ);
  await prisma.barberMessage.create({
    data: { barbershopId: shopId, direction: "INBOUND", phone, body: DUDA, status: "DELIVERED", createdAt: now },
  });
  return runBarberBotTurn({ barbershopId: shopId, phone, text: DUDA, now });
}

before(async () => {
  if (!HAS_DB) return;
  const raiz = await prisma.barbershop.create({
    data: { name: "Barbería Horario", slug: `${RUN}-raiz`, plan: "PROFESIONAL" as never, subscriptionStatus: "active", timezone: TZ },
  });
  const sede = await prisma.barbershop.create({
    data: {
      name: "Barbería Horario Sur",
      slug: `${RUN}-sur`,
      plan: "PROFESIONAL" as never,
      subscriptionStatus: "active",
      timezone: TZ,
      parentId: raiz.id,
    },
  });
  raizId = raiz.id;
  sedeId = sede.id;
  const owner = await prisma.barberUser.create({
    data: { barbershopId: raizId, supabaseId: `${RUN}-o`, email: `${RUN}@test.local`, firstName: "Dueña", lastName: "Prueba", role: "OWNER" },
  });
  ownerId = owner.id;
  // Raíz: Beto de 16 a 20. Lalo (dado de baja) de 8 a 22: NO debe contar.
  await barberoCon(raizId, "Beto", 16, 20);
  await barberoCon(raizId, "Lalo", 8, 22, false);
  // Sede: Rita de 10 a 14.
  await barberoCon(sedeId, "Rita", 10, 14);
  for (const id of [raizId, sedeId]) {
    await saveBarberBotSettings(id, {
      enabled: true,
      aiDailyCapMxn: 50,
      // Las horas propias del bot dicen «siempre»: si saliera «fuera de
      // horario», es que de verdad mandó el horario de la barbería.
      hours: { mode: "always" },
      useShopHours: true,
      offHoursMessage: CERRADO,
      abilities: { iaLibre: false },
    });
  }
});

after(async () => {
  if (!HAS_DB) return;
  for (const id of [sedeId, raizId]) {
    if (!id) continue;
    await prisma.barberMessage.deleteMany({ where: { barbershopId: id } });
    await prisma.barberTimeOff.deleteMany({ where: { barbershopId: id } });
    await prisma.barberSchedule.deleteMany({ where: { barbershopId: id } });
    await prisma.barber.deleteMany({ where: { barbershopId: id } });
    for (const t of ["barber_bot_settings", "barber_bot_usage", "barber_bot_pauses"]) {
      await prisma.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "barbershopId" = $1`, id);
    }
  }
  if (ownerId) await prisma.barberUser.delete({ where: { id: ownerId } });
  for (const id of [sedeId, raizId]) if (id) await prisma.barbershop.delete({ where: { id } });
  await prisma.$disconnect();
});

test("con «el de la barbería», fuera de los turnos de sus barberos sale el aviso (aunque el bot diga «siempre»)", { skip }, async () => {
  const r = await aLas(raizId, 12);
  assert.equal(r.skipped, "offHours");
  assert.equal(r.reply, CERRADO);
});

test("dentro del turno de Beto NO hay aviso: sigue el orden de día (sin IA → una persona)", { skip }, async () => {
  const r = await aLas(raizId, 17);
  assert.notEqual(r.skipped, "offHours");
  assert.notEqual(r.reply, CERRADO);
});

test("🔴 un barbero dado de baja no abre la barbería (Lalo, de 8 a 22, inactivo)", { skip }, async () => {
  const r = await aLas(raizId, 9);
  assert.equal(r.skipped, "offHours", "a las 9 solo «trabajaba» Lalo, que ya no está");
});

test("cada sede con SU horario: a las 12 la sede (Rita 10–14) atiende y la raíz (Beto 16–20) no", { skip }, async () => {
  const sede = await aLas(sedeId, 12);
  assert.notEqual(sede.skipped, "offHours");
  const raiz = await aLas(raizId, 12);
  assert.equal(raiz.skipped, "offHours");
  // Y a las 17 al revés.
  assert.equal((await aLas(sedeId, 17)).skipped, "offHours");
  assert.notEqual((await aLas(raizId, 17)).skipped, "offHours");
});

test("🔴 día cerrado entero (bloqueo sin barbero, festivo): fuera de horario aunque sea turno de Beto", { skip }, async () => {
  const off = await prisma.barberTimeOff.create({
    data: {
      barbershopId: raizId,
      barberId: null,
      startAt: barberTzLocalToUtc(DIA, 0, 0, TZ),
      endAt: barberTzLocalToUtc(addIsoDays(DIA, 1), 0, 0, TZ),
      reason: "Festivo",
      createdByUserId: ownerId,
    },
  });
  try {
    assert.equal((await aLas(raizId, 17)).skipped, "offHours");
    // El festivo de la raíz no cierra la sede.
    assert.notEqual((await aLas(sedeId, 12)).skipped, "offHours");
  } finally {
    await prisma.barberTimeOff.delete({ where: { id: off.id } });
  }
});
