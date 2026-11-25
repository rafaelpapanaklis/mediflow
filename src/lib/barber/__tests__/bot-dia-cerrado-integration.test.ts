// El bot y los días en que NO se agenda (ws6-t1, 25-nov-2026).
//
// El caso real: un domingo un cliente escribe «¿tienes citas para hoy?» a una
// barbería que no abre los domingos. El bot fijaba «domingo 22 de noviembre»,
// preguntaba servicio, luego barbero («Cualquiera / Barber Mr. Cuts / Barber
// Armstrong») y SOLO al final decía «ya no tiene lugar»; a la misma pregunta
// repetía el mismo mensaje. Ahora:
//   · día cerrado (semanal o puntual) o sin barberos → aviso DE ENTRADA + días con lugar;
//   · barbero elegido que no trabaja ese día → se dice con su nombre;
//   · barbero inactivo o sin horario → fuera de la lista «¿Con quién…?»;
//   · la misma pregunta repetida → nunca el mismo mensaje idéntico.
//
// Contra Postgres REAL (PGlite + pglite-socket sirve). Solo con base LOCAL
// (127.0.0.1 / localhost): crean y borran barberías. Sin ella se SALTAN.
import "./_sin-server-only";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";
import { runBarberBotTurn, saveBarberBotSettings, type BarberBotTurnResult } from "../bot";
import { addIsoDays, barberTodayISO, barberTzLocalToUtc } from "../booking-core";
import { dayRowTitle, decodeId, detectIntent } from "../bot-motor-core";
import { asegurarMonederoIa } from "../saldo-ia";
import { instalarFetch, modelQueue, modelRequests, limpiar, restaurarFetch, useTool } from "./_wa-arnes";

const URL_DB = process.env.DATABASE_URL ?? "";
const skip = /@(127\.0\.0\.1|localhost)[:/]/.test(URL_DB)
  ? false
  : "Sin DATABASE_URL local: estas pruebas crean y borran barberías, se saltan";
const RUN = `bdc${Date.now().toString(36)}`;
const TZ = "America/Mexico_City";

/** El primer domingo a 2 días o más de hoy (en la zona de la barbería). */
function proximoDomingo(): string {
  const hoy = barberTodayISO(TZ);
  for (let i = 2; i < 9; i++) {
    const d = addIsoDays(hoy, i);
    if (new Date(`${d}T12:00:00Z`).getUTCDay() === 0) return d;
  }
  throw new Error("sin domingo");
}
const DOMINGO = proximoDomingo();
const LUNES = addIsoDays(DOMINGO, 1);
const MARTES = addIsoDays(DOMINGO, 2);
const MIERCOLES = addIsoDays(DOMINGO, 3);
const JUEVES = addIsoDays(DOMINGO, 4);
/** El domingo a las 3:42 pm, como en la captura. */
const AHORA = barberTzLocalToUtc(DOMINGO, 15, 42, TZ);

let shopId = "";
let ownerId = "";
const ids: Record<string, string> = {};
let tel = 0;

async function barbero(nombre: string, dias: number[], desde: number, hasta: number, activo = true): Promise<string> {
  const b = await prisma.barber.create({ data: { barbershopId: shopId, name: nombre, isActive: activo } });
  for (const d of dias) {
    await prisma.barberSchedule.create({
      data: { barbershopId: shopId, barberId: b.id, dayOfWeek: d, startMinute: desde, endMinute: hasta, isActive: true },
    });
  }
  return b.id;
}

/** Un turno del bot: el cliente escribe `texto` a la hora `now`. Lo que contesta queda como «último mensaje del bot». */
async function turno(phone: string, texto: string, now: Date = AHORA): Promise<BarberBotTurnResult> {
  await prisma.barberMessage.create({
    data: { barbershopId: shopId, direction: "INBOUND", phone, body: texto, status: "DELIVERED", createdAt: now },
  });
  const r = await runBarberBotTurn({ barbershopId: shopId, phone, text: texto, now });
  if (r.reply) {
    // Como lo guarda whatsapp.ts: el texto y, abajo, «🔘 Opciones: …».
    const opciones = r.options.length > 0 ? `\n🔘 Opciones: ${r.options.map((o) => o.title).join(" · ")}` : "";
    await prisma.barberMessage.create({
      data: {
        barbershopId: shopId,
        direction: "OUTBOUND",
        phone,
        body: `${r.reply}${opciones}`,
        status: "SENT",
        createdAt: new Date(now.getTime() + 1000),
      },
    });
  }
  return r;
}

function nuevoTel(): string {
  return `55777700${String(++tel).padStart(2, "0")}`;
}

/** Los días que ofrece (filas `dy`). */
function diasOfrecidos(r: BarberBotTurnResult): string[] {
  return r.options
    .map((o) => (o.id ? decodeId(o.id) : null))
    .filter((x) => x?.step === "dy")
    .map((x) => x!.ctx.d as string);
}

async function bloqueo(barberId: string | null, dateISO: string): Promise<void> {
  await prisma.barberTimeOff.create({
    data: {
      barbershopId: shopId,
      barberId,
      startAt: barberTzLocalToUtc(dateISO, 0, 0, TZ),
      endAt: barberTzLocalToUtc(addIsoDays(dateISO, 1), 0, 0, TZ),
      reason: barberId ? "Vacaciones" : "Día festivo",
      createdByUserId: ownerId,
    },
  });
}

before(async () => {
  if (skip) return;
  const shop = await prisma.barbershop.create({
    data: { name: "Barbería Domingo", slug: `${RUN}-dom`, plan: "PROFESIONAL" as never, subscriptionStatus: "active", timezone: TZ },
  });
  shopId = shop.id;
  const owner = await prisma.barberUser.create({
    data: { barbershopId: shopId, supabaseId: `${RUN}-o`, email: `${RUN}@test.local`, firstName: "Dueño", lastName: "Prueba", role: "OWNER" },
  });
  ownerId = owner.id;
  await prisma.barberService.create({ data: { barbershopId: shopId, name: "Corte Insignia", durationMin: 80, price: 399, isActive: true } });
  await prisma.barberService.create({ data: { barbershopId: shopId, name: "Barba", durationMin: 20, price: 150, isActive: true } });
  // Como la barbería del caso: lunes a sábado de 14:00 a 20:30; NADIE el domingo.
  ids.carlos = await barbero("Carlos", [1, 2, 3, 4, 5, 6], 14 * 60, 20 * 60 + 30);
  // Lalo no trabaja martes ni jueves.
  ids.lalo = await barbero("Lalo", [1, 3, 5, 6], 10 * 60, 18 * 60);
  // Alexis: activo pero SIN ningún turno (nunca tiene hora).
  ids.alexis = await barbero("Alexis", [], 0, 0);
  // Viejo: dado de baja («Puede recibir citas» apagado) y con turno TODOS los días, domingo incluido.
  ids.viejo = await barbero("Viejo", [0, 1, 2, 3, 4, 5, 6], 8 * 60, 22 * 60, false);
  await saveBarberBotSettings(shopId, { enabled: true, aiDailyCapMxn: 50, hours: { mode: "always" }, abilities: { iaLibre: false } });
});

after(async () => {
  if (skip || !shopId) return;
  await prisma.barberMessage.deleteMany({ where: { barbershopId: shopId } });
  await prisma.barberTimeOff.deleteMany({ where: { barbershopId: shopId } });
  await prisma.barberSchedule.deleteMany({ where: { barbershopId: shopId } });
  await prisma.barberService.deleteMany({ where: { barbershopId: shopId } });
  await prisma.barber.deleteMany({ where: { barbershopId: shopId } });
  for (const t of ["barber_bot_settings", "barber_bot_usage", "barber_bot_pauses"]) {
    await prisma.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "barbershopId" = $1`, shopId);
  }
  if (ownerId) await prisma.barberUser.delete({ where: { id: ownerId } });
  await prisma.barbershop.delete({ where: { id: shopId } });
  await prisma.$disconnect();
});

test("🔴 domingo cerrado: «¿tienes citas para hoy?» → «Los domingos no abrimos.» de entrada y los próximos días", { skip }, async () => {
  const r = await turno(nuevoTel(), "Hola buenas tardes tienes citas para hoy?");
  assert.ok(r.reply, "contesta");
  assert.match(r.reply!, /^Los domingos no abrimos\. Estos días sí tienen lugar:/);
  // Nada de servicio ni barbero antes del aviso (era el bug).
  assert.doesNotMatch(r.reply!, /¿Qué servicio|¿Con quién|ya no tiene lugar/);
  const dias = diasOfrecidos(r);
  assert.ok(dias.length > 0, "ofrece días");
  assert.equal(dias[0], LUNES, "el primero es el lunes");
  assert.ok(!dias.includes(DOMINGO), "nunca el domingo");
  assert.equal(r.options[0].title, dayRowTitle(LUNES));
  assert.equal(r.effects.booked.length, 0);
});

test("🔴 el barbero dado de baja no abre el domingo aunque tenga turno ese día (Viejo, inactivo, 8 a 22)", { skip }, async () => {
  const r = await turno(nuevoTel(), "quiero una barba el domingo");
  // Lo ya elegido (✂️ Barba) va arriba para seguir donde iba; el aviso, antes de cualquier pregunta.
  assert.match(r.reply!, /^✂️ Barba\n\nLos domingos no abrimos\. Estos días sí tienen lugar:$/);
});

test("🔴 la misma pregunta repetida no recibe el mismo mensaje idéntico (y a la tercera, una persona)", { skip }, async () => {
  const phone = nuevoTel();
  const uno = await turno(phone, "Tienes citas para hoy?");
  const dos = await turno(phone, "Tienes citas para hoy?", new Date(AHORA.getTime() + 60_000));
  const tres = await turno(phone, "Tienes citas para hoy?", new Date(AHORA.getTime() + 120_000));
  assert.match(uno.reply!, /^Los domingos no abrimos\./);
  assert.notEqual(dos.reply, uno.reply);
  assert.match(dos.reply!, /^Como te decía:\n\nLos domingos no abrimos\./);
  assert.notEqual(tres.reply, dos.reply);
  assert.match(tres.reply!, /^Te lo dejo de nuevo:\n\nLos domingos no abrimos\./);
  assert.ok(tres.options.some((o) => o.title === "🙋 Con una persona"), "a la tercera ofrece una persona");
  // Sigue ofreciendo los mismos días.
  assert.deepEqual(diasOfrecidos(dos), diasOfrecidos(uno));
});

test("después del aviso, escribir otro día sigue agendando (pregunta el servicio de ese día)", { skip }, async () => {
  const phone = nuevoTel();
  await turno(phone, "tienes citas para hoy?");
  const r = await turno(phone, "el lunes", new Date(AHORA.getTime() + 60_000));
  assert.match(r.reply!, /¿Qué servicio quieres\?/);
  assert.ok(r.options.some((o) => o.title === "Barba"));
});

test("🔴 día abierto sin barberos (todos con bloqueo propio) → aviso de entrada", { skip }, async () => {
  await bloqueo(ids.carlos, MIERCOLES);
  await bloqueo(ids.lalo, MIERCOLES);
  try {
    const r = await turno(nuevoTel(), "tienes citas para el miércoles?");
    assert.match(r.reply!, /^El miércoles \d+ de \S+ no hay barberos disponibles\. Estos días sí tienen lugar:/);
    assert.doesNotMatch(r.reply!, /¿Qué servicio|¿Con quién/);
    const dias = diasOfrecidos(r);
    assert.ok(dias.length > 0 && !dias.includes(MIERCOLES));
  } finally {
    await prisma.barberTimeOff.deleteMany({ where: { barbershopId: shopId } });
  }
});

test("🔴 cierre puntual de la barbería (bloqueo sin barbero, festivo) → «El jueves … no abrimos.»", { skip }, async () => {
  await bloqueo(null, JUEVES);
  try {
    const r = await turno(nuevoTel(), "tienes citas para el jueves?");
    assert.match(r.reply!, /^El jueves \d+ de \S+ no abrimos\. Estos días sí tienen lugar:/);
    assert.ok(!diasOfrecidos(r).includes(JUEVES));
    // El motivo del bloqueo es una nota interna: no sale al cliente.
    assert.doesNotMatch(r.reply!, /festivo/i);
  } finally {
    await prisma.barberTimeOff.deleteMany({ where: { barbershopId: shopId } });
  }
});

test("🔴 barbero que no trabaja ese día: se dice con su nombre y se ofrecen los que sí (y otro día con él)", { skip }, async () => {
  const r = await turno(nuevoTel(), "quiero una barba el martes con Lalo");
  assert.match(r.reply!, /Lalo no trabaja el martes \d+ de \S+\./);
  assert.match(r.reply!, /¿Con quién quieres tu cita\?/);
  const titulos = r.options.map((o) => o.title);
  assert.deepEqual(titulos, ["Cualquiera", "Carlos", "Otro día con Lalo"]);
  // «Otro día con Lalo» lleva a SUS días (sin martes ni jueves).
  const otro = r.options.find((o) => o.title === "Otro día con Lalo")!;
  const dec = decodeId(otro.id)!;
  assert.equal(dec.ctx.b, ids.lalo);
  assert.equal(dec.ctx.d, null);
  void MARTES;
});

test("🔴 barbero inactivo y barbero sin horario NO salen en «¿Con quién quieres tu cita?»", { skip }, async () => {
  const conDia = await turno(nuevoTel(), "quiero una barba el lunes");
  assert.match(conDia.reply!, /¿Con quién quieres tu cita\?/);
  assert.deepEqual(conDia.options.map((o) => o.title), ["Cualquiera", "Carlos", "Lalo"]);
  const sinDia = await turno(nuevoTel(), "quiero agendar una barba");
  assert.match(sinDia.reply!, /¿Con quién quieres tu cita\?/);
  const titulos = sinDia.options.map((o) => o.title);
  assert.ok(!titulos.includes("Viejo"), "el dado de baja no sale");
  assert.ok(!titulos.includes("Alexis"), "el que no tiene ningún turno no sale");
});

test("pedir por nombre a un barbero sin ningún turno: se dice que no tiene horario, sin «otro día con él»", { skip }, async () => {
  const r = await turno(nuevoTel(), "quiero una barba el lunes con Alexis");
  assert.match(r.reply!, /Alexis no tiene horario para citas por aquí\./);
  assert.deepEqual(r.options.map((o) => o.title), ["Cualquiera", "Carlos", "Lalo"]);
});

test("🔴 por la IA (el camino del 22-nov): el modelo cede al motor con «iniciar_flujo» y sale el aviso, no servicio ni barbero", { skip }, async () => {
  // Una frase que las reglas no leen como cita: la contesta la IA libre.
  const texto = "oye bro hoy ando por la zona, me echas la mano?";
  assert.equal(detectIntent(texto), null);
  process.env.BARBER_ANTHROPIC_API_KEY = "sk-prueba-guionada";
  delete process.env.BARBER_BOT_AI_MODEL;
  instalarFetch();
  limpiar();
  try {
    await asegurarMonederoIa({ rootId: shopId, rootActiva: true });
    await prisma.$executeRawUnsafe(`UPDATE "barber_ia_wallets" SET "balanceCents" = 50000 WHERE "barbershopId" = $1`, shopId);
    await saveBarberBotSettings(shopId, { enabled: true, aiDailyCapMxn: 50, hours: { mode: "always" } });
    modelQueue.push(useTool("iniciar_flujo", { flujo: "agendar" }));
    const r = await turno(nuevoTel(), texto);
    assert.equal(modelRequests.length, 1, "una sola llamada al modelo");
    assert.match(r.reply!, /^Los domingos no abrimos\. Estos días sí tienen lugar:/);
    assert.doesNotMatch(r.reply!, /¿Qué servicio|¿Con quién/);
    assert.equal(diasOfrecidos(r)[0], LUNES);
  } finally {
    await saveBarberBotSettings(shopId, { enabled: true, aiDailyCapMxn: 50, hours: { mode: "always" }, abilities: { iaLibre: false } });
    await prisma.$executeRawUnsafe(`DELETE FROM "barber_ia_wallets" WHERE "barbershopId" = $1`, shopId).catch(() => {});
    restaurarFetch();
  }
});

test("día abierto pero ya sin ningún hueco (lunes 8:25 pm; ni la barba de 20 min cabe) → «ya no tiene lugar» ANTES del servicio", { skip }, async () => {
  const tarde = barberTzLocalToUtc(LUNES, 20, 25, TZ);
  const r = await turno(nuevoTel(), "tienes citas para hoy?", tarde);
  assert.match(r.reply!, /^El lunes \d+ de \S+ ya no tiene lugar\. Estos días sí tienen lugar:/);
  assert.doesNotMatch(r.reply!, /¿Qué servicio|¿Con quién/);
  const dias = diasOfrecidos(r);
  assert.ok(dias.length > 0 && !dias.includes(LUNES));
});

