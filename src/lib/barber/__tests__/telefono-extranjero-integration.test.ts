// Teléfonos de otros países en la reserva pública, la lista de espera, el
// bot y los recordatorios (Rafael, 28-nov-2026; revisión t1-m5), con
// Postgres REAL y Meta simulado (nada sale a la red).
//
// 🔴 Crea y borra barberías: solo corre con DATABASE_URL local. Ver _wa-arnes.ts.
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/telefono-extranjero-integration.test.ts
import {
  borrarTodo,
  ecoDelCelular,
  crearCita,
  crearTienda,
  instalarFetch,
  limpiar,
  prisma,
  restaurarFetch,
  skip,
  telefono,
  TZ,
  type Tienda,
} from "./_wa-arnes";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createPublicBooking, resolveBookingGate } from "../booking";
import { addIsoDays, barberTodayISO } from "../booking-core";
import { ingestBarberEchoes, ingestBarberInbound, scheduleBarberReminders } from "../whatsapp";
import { isWaitlistJoinError, joinWaitlist } from "../lista-espera";

const HOY = barberTodayISO(TZ);
const dia = (n: number) => addIsoDays(HOY, n);
let A: Tienda;

before(async () => {
  if (skip) return;
  instalarFetch();
  A = await crearTienda({ name: "Barbería Turistas" });
});
after(async () => {
  if (skip) return;
  restaurarFetch();
  await prisma.$executeRawUnsafe(`DELETE FROM "barber_waitlist" WHERE "barbershopId" = $1`, A.id).catch(() => undefined);
  await borrarTodo();
});

async function shop() {
  const s = await prisma.barbershop.findUniqueOrThrow({ where: { id: A.id }, select: { slug: true } });
  const gate = await resolveBookingGate(s.slug);
  assert.ok(gate.ok);
  return (gate as { ok: true; shop: any }).shop;
}

const reservar = async (phone: string, phoneCountry: string | null, n: number, time = "10:00", name = "John Smith") =>
  createPublicBooking({
    shop: await shop(),
    serviceIds: [A.corteId],
    barberId: "any",
    dateISO: dia(n),
    time,
    clientName: name,
    phone,
    phoneCountry,
    notes: null,
    humanVerified: true,
  });

test("reserva pública: un número de EE. UU. con su país entra en +E.164 (y México sigue igual)", { skip }, async () => {
  limpiar();
  const r = await reservar("(202) 555-0123", "US", 2);
  assert.ok(r.ok, JSON.stringify(r));
  const cita = await prisma.barberAppointment.findFirstOrThrow({ where: { barbershopId: A.id, clientName: "John Smith" } });
  assert.equal(cita.clientPhone, "+12025550123");
  const cliente = await prisma.barberClient.findFirstOrThrow({ where: { barbershopId: A.id, phone: "+12025550123" } });
  assert.equal(cliente.name, "John Smith");

  // Sin país: 10 dígitos siguen siendo de México, como siempre.
  const mx = telefono();
  assert.ok((await reservar(mx, null, 3, "10:00", "Luis Pérez")).ok);
  assert.ok(await prisma.barberClient.findFirst({ where: { barbershopId: A.id, phone: mx } }));
  // México sigue sin aceptar números inventados.
  assert.deepEqual(await reservar("1000000008", "MX", 4), { ok: false, code: "badPhone" });
});

test("anti-spam por teléfono: el tope de citas vivas cuenta igual a un número de fuera", { skip }, async () => {
  const tel = "+34612345678";
  for (const n of [5, 6]) assert.ok((await reservar("612 345 678", "ES", n, "11:00", "Pau García")).ok);
  // Ya tiene 2 + la del primero no; una tercera entra y la cuarta no (BARBER_MAX_OPEN_PER_PHONE = 3).
  assert.ok((await reservar("612345678", "ES", 7, "11:00", "Pau García")).ok);
  assert.deepEqual(await reservar("+34 612 345 678", null, 8, "11:00", "Pau García"), { ok: false, code: "tooManyOpen" }, "el mismo número, escrito con su +lada, es la misma persona");
  assert.equal(await prisma.barberAppointment.count({ where: { barbershopId: A.id, clientPhone: tel } }), 3);
});

test("lista de espera: acepta el número de fuera con su país", { skip }, async () => {
  const r = await joinWaitlist({
    shop: { id: A.id, timezone: TZ },
    dateISO: dia(9),
    barberId: null,
    serviceIds: [A.corteId],
    clientName: "Marie Dubois",
    phone: "5512345678",
    phoneCountry: "CO",
    source: "PUBLIC",
    humanVerified: true,
    ignoreSwitch: true,
  });
  assert.ok(!isWaitlistJoinError(r), JSON.stringify(r));
  const rows = await prisma.$queryRawUnsafe<Array<{ clientPhone: string }>>(
    `SELECT "clientPhone" FROM "barber_waitlist" WHERE "barbershopId" = $1 AND "clientName" = 'Marie Dubois'`,
    A.id,
  );
  assert.deepEqual(rows.map((x) => x.clientPhone), ["+575512345678"]);
});

test("bot: un mensaje de un número de fuera ya no se descarta", { skip }, async () => {
  limpiar();
  const value = { messaging_product: "whatsapp", metadata: { phone_number_id: A.phoneNumberId }, contacts: [{ wa_id: "12025550188", profile: { name: "Kim" } }] };
  const msg = { from: "12025550188", id: `wamid.US.${Date.now()}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "hola" } };
  assert.equal(await ingestBarberInbound(value, msg), true);
  const entrantes = await prisma.barberMessage.findMany({ where: { barbershopId: A.id, direction: "INBOUND", phone: "+12025550188" } });
  assert.equal(entrantes.length, 1, "antes: mxTenDigits lo volvía null y el mensaje se tiraba");
});

test("recordatorios: la visita de un turista se programa a su número", { skip }, async () => {
  await prisma.barberMessage.deleteMany({ where: { barbershopId: A.id, direction: "OUTBOUND" } });
  // Solo esta visita dentro de la ventana del recordatorio.
  await prisma.barberAppointment.updateMany({ where: { barbershopId: A.id }, data: { status: "CANCELLED" } });
  const c = await crearCita(A, { phone: "+447700900123", enMinutos: 20 * 60, status: "CONFIRMED", source: "PANEL", conBarbero: true });
  const r = await scheduleBarberReminders(A.id);
  assert.equal(r.queued, 1);
  const fila = await prisma.barberMessage.findFirstOrThrow({ where: { barbershopId: A.id, appointmentId: c.id, direction: "OUTBOUND" } });
  assert.equal(fila.phone, "+447700900123");
});

test("r2-m1 · bot: lada + número de 10 dígitos (Noruega) se guarda con su lada, y el eco también", { skip }, async () => {
  limpiar();
  const value = { messaging_product: "whatsapp", metadata: { phone_number_id: A.phoneNumberId }, contacts: [{ wa_id: "4741234567", profile: { name: "Ola" } }] };
  const msg = { from: "4741234567", id: `wamid.NO.${Date.now()}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "hei" } };
  assert.equal(await ingestBarberInbound(value, msg), true);
  const entrantes = await prisma.barberMessage.findMany({ where: { barbershopId: A.id, direction: "INBOUND", phone: { in: ["+4741234567", "4741234567"] } } });
  assert.deepEqual(entrantes.map((m) => m.phone), ["+4741234567"], "antes: «4741234567», un número de Jalisco");
  // Lo que el bot le conteste sale a ese hilo, nunca a 52 474…
  const salientes = await prisma.barberMessage.findMany({ where: { barbershopId: A.id, direction: "OUTBOUND", phone: "4741234567" } });
  assert.equal(salientes.length, 0);

  // Eco del celular (la barbería le escribe desde la app): mismo número.
  const eco = ecoDelCelular(A, "0", { texto: "Hola Ola" }) as any;
  eco.entry[0].changes[0].value.message_echoes[0].to = "4741234567";
  assert.equal(await ingestBarberEchoes(eco.entry[0].changes[0].value), true);
  const ecos = await prisma.barberMessage.findMany({ where: { barbershopId: A.id, direction: "OUTBOUND", body: "Hola Ola" } });
  assert.deepEqual(ecos.map((m) => m.phone), ["+4741234567"]);
});
