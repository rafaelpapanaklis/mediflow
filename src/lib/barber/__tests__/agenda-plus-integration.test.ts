// Precio por barbero, citas que se repiten y reserva en grupo (ws6-t8) con
// Postgres REAL: el SQL crudo de las tablas nuevas, el candado y la constraint
// EXCLUDE de la agenda.
//
// 🔴 Crea y borra barberías: solo corre con DATABASE_URL local
// (127.0.0.1 / localhost). Necesita pegados sql/barber_agenda.sql y los tres
// de esta tarea (barber_precio_barbero, barber_citas_repetidas,
// barber_reserva_grupo). Ver _wa-arnes.ts.
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/agenda-plus-integration.test.ts
//
// Lo que se demuestra (zona de México, sedes separadas):
//   · precio y minutos del barbero que ATIENDE se congelan en la cita, también
//     con «cualquiera»; los minutos propios hacen chocar lo que antes cabía;
//     el ajuste de una sede no toca a otra;
//   · grupo «juntos»: barberos distintos a la misma hora, acompañantes sin
//     teléfono; sin barberos para todos, «ocupado»; dos grupos A LA VEZ por los
//     mismos sillones: entra uno;
//   · grupo «seguidas»: el mismo barbero, una tras otra;
//   · Solicitudes: una sola solicitud por grupo y aceptar mueve a todos;
//     «Mi cuenta» cancela a los acompañantes con quien reservó;
//   · series: el SQL de la serie, en orden y por sede.
import { borrarTodo, crearTienda, prisma, skip, telefono, TZ, type Tienda } from "./_wa-arnes";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  createPublicBooking,
  isBookingError,
  listBookingRequests,
  resolveBookingGate,
  resolveBookingRequest,
  type BookingResult,
} from "../booking";
import { addIsoDays, barberTodayISO, barberTzLocalToUtc } from "../booking-core";
import { guardarAjustesDeServicio, listarAjustes } from "../precio-barbero";
import { cancelarAcompanantes, grupoDeCita, gruposDeCitas } from "../grupo";
import { anotarPiezaTx, crearSerieTx, serieDeCita } from "../repetir";
import { cancelPortalAppointment } from "../client-portal";

const HOY = barberTodayISO(TZ);
const dia = (n: number) => addIsoDays(HOY, n);
const local = (d: string, hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return barberTzLocalToUtc(d, h, m, TZ);
};

after(async () => {
  if (!skip) await borrarTodo();
});

async function shopRow(t: Tienda) {
  const s = await prisma.barbershop.findUnique({ where: { id: t.id }, select: { slug: true } });
  const gate = await resolveBookingGate(s!.slug);
  assert.ok(gate.ok);
  return (gate as { ok: true; shop: any }).shop;
}

async function otroBarbero(t: Tienda, name: string): Promise<string> {
  const b = await prisma.barber.create({ data: { barbershopId: t.id, name, isActive: true, sortOrder: 5 } });
  await prisma.barberSchedule.createMany({
    data: Array.from({ length: 7 }, (_, d) => ({
      barbershopId: t.id,
      barberId: b.id,
      dayOfWeek: d,
      startMinute: 10 * 60,
      endMinute: 20 * 60,
      isActive: true,
    })),
  });
  return b.id;
}

async function reservar(
  t: Tienda,
  a: { dateISO: string; time: string; barberId?: string; group?: unknown; phone?: string; name?: string },
): Promise<BookingResult> {
  return createPublicBooking({
    shop: await shopRow(t),
    serviceIds: [t.corteId],
    barberId: a.barberId ?? "any",
    dateISO: a.dateISO,
    time: a.time,
    clientName: a.name ?? "Luis Pérez",
    phone: a.phone ?? telefono(),
    notes: null,
    humanVerified: true,
    group: a.group,
  });
}

function ok(r: BookingResult) {
  assert.ok(!isBookingError(r), `esperaba reserva, salió ${JSON.stringify(r)}`);
  return r as Extract<BookingResult, { ok: true }>;
}

async function citasDe(t: Tienda, dateISO: string) {
  return prisma.barberAppointment.findMany({
    where: { barbershopId: t.id, startAt: { gte: local(dateISO, "00:00"), lt: local(addIsoDays(dateISO, 1), "00:00") } },
    include: { services: true },
    orderBy: [{ startAt: "asc" }, { id: "asc" }],
  });
}

test("precio por barbero: se congela lo del que atiende, también con «cualquiera»", { skip }, async () => {
  const t = await crearTienda();
  await guardarAjustesDeServicio(prisma, {
    barbershopId: t.id,
    serviceId: t.corteId,
    userId: null,
    filas: [{ barberId: t.barberId, price: 250, durationMin: 45 }],
  });
  const r = ok(await reservar(t, { dateISO: dia(3), time: "11:00" }));
  assert.equal(r.total, 250);
  assert.deepEqual(r.services, [{ name: "Corte de caballero", price: 250 }]);
  const [cita] = await citasDe(t, dia(3));
  assert.equal(Number(cita.services[0].priceAtBooking), 250);
  assert.equal((cita.endAt.getTime() - cita.startAt.getTime()) / 60_000, 45, "minutos del barbero");
  assert.equal(cita.startAt.toISOString(), local(dia(3), "11:00").toISOString(), "11:00 hora de México");

  // Con 45 min, las 10:30 ya chocan con la de las 11:00 (con 30 habrían cabido).
  const choca = await reservar(t, { dateISO: dia(3), time: "10:30" });
  assert.ok(isBookingError(choca) && choca.code === "slotTaken");

  // Quitar el ajuste (todo vacío) borra el renglón: vuelve el del catálogo.
  await guardarAjustesDeServicio(prisma, {
    barbershopId: t.id,
    serviceId: t.corteId,
    userId: null,
    filas: [{ barberId: t.barberId, price: null, durationMin: null }],
  });
  assert.deepEqual(await listarAjustes(prisma, t.id), []);
  const r2 = ok(await reservar(t, { dateISO: dia(4), time: "11:00" }));
  assert.equal(r2.total, 180);
});

test("sedes: el precio propio de una sede no toca a la otra", { skip }, async () => {
  const a = await crearTienda({ name: "Sede Centro" });
  const b = await crearTienda({ name: "Sede Norte" });
  await guardarAjustesDeServicio(prisma, {
    barbershopId: a.id,
    serviceId: a.corteId,
    userId: null,
    filas: [{ barberId: a.barberId, price: 300, durationMin: null }],
  });
  // Un renglón «de A» no se lee desde B aunque se pregunte por sus ids.
  assert.deepEqual(await listarAjustes(prisma, b.id, { serviceIds: [a.corteId] }), []);
  assert.equal(ok(await reservar(b, { dateISO: dia(3), time: "12:00" })).total, 180);
  assert.equal(ok(await reservar(a, { dateISO: dia(3), time: "12:00" })).total, 300);
});

test("grupo «juntos»: barberos distintos a la misma hora; acompañantes sin teléfono", { skip }, async () => {
  const t = await crearTienda();
  const lalo = await otroBarbero(t, "Lalo");
  const phone = telefono();
  const r = ok(
    await reservar(t, {
      dateISO: dia(5),
      time: "12:00",
      phone,
      name: "Ana López",
      group: { mode: "juntos", companions: ["Luis López"] },
    }),
  );
  assert.equal(r.total, 360, "dos cortes de $180");
  assert.equal(r.group?.people.length, 1);
  const citas = await citasDe(t, dia(5));
  assert.equal(citas.length, 2);
  assert.deepEqual(new Set(citas.map((c) => c.barberId)), new Set([t.barberId, lalo]));
  assert.ok(citas.every((c) => c.startAt.getTime() === local(dia(5), "12:00").getTime()));
  const acompanante = citas.find((c) => c.clientName === "Luis López")!;
  assert.equal(acompanante.clientPhone, null, "el teléfono es solo de quien reserva");
  assert.equal(acompanante.clientId, null);
  const grupo = await grupoDeCita(prisma, t.id, acompanante.id);
  assert.equal(grupo?.mode, "juntos");
  assert.equal(grupo?.items[0].clientName, "Ana López", "position 0 = quien reservó");

  // Solicitudes: UNA por grupo, con su acompañante; aceptar desde la tarjeta
  // del acompañante acepta a los dos.
  const pend = await listBookingRequests({ barbershopIds: [t.id], scope: "pendientes" });
  assert.equal(pend.length, 1);
  assert.deepEqual(pend[0].group?.companions.map((c) => c.name), ["Luis López"]);
  const res = await resolveBookingRequest({ barbershopIds: [t.id], appointmentId: acompanante.id, action: "aceptar" });
  assert.ok(res.ok);
  const despues = await citasDe(t, dia(5));
  assert.deepEqual(despues.map((c) => c.status), ["CONFIRMED", "CONFIRMED"]);

  // «Mi cuenta»: quien reservó cancela y su acompañante se cancela con ella.
  const cabeza = despues.find((c) => c.clientName === "Ana López")!;
  const c = await cancelPortalAppointment({ barbershopId: t.id, clientId: cabeza.clientId!, appointmentId: cabeza.id });
  assert.ok(c.ok);
  const fin = await citasDe(t, dia(5));
  assert.deepEqual(fin.map((x) => x.status), ["CANCELLED", "CANCELLED"]);
});

test("grupo «juntos» sin barberos para todos: ocupado, y no se crea nada", { skip }, async () => {
  const t = await crearTienda();
  const r = await reservar(t, { dateISO: dia(6), time: "12:00", group: { mode: "juntos", companions: ["Luis López"] } });
  assert.ok(isBookingError(r) && r.code === "slotTaken");
  assert.equal((await citasDe(t, dia(6))).length, 0);
  const malo = await reservar(t, { dateISO: dia(6), time: "12:00", group: { mode: "juntos", companions: ["www.spam.com"] } });
  assert.ok(isBookingError(malo) && malo.code === "badGroup");
});

test("dos grupos A LA VEZ por los mismos sillones: entra uno", { skip }, async () => {
  const t = await crearTienda();
  await otroBarbero(t, "Lalo");
  await otroBarbero(t, "Memo");
  // 3 barberos; cada grupo pide 2 a las 13:00 → solo cabe uno.
  const [x, y] = await Promise.all([
    reservar(t, { dateISO: dia(7), time: "13:00", group: { mode: "juntos", companions: ["Pedro Ruiz"] } }),
    reservar(t, { dateISO: dia(7), time: "13:00", group: { mode: "juntos", companions: ["Juan Ruiz"] } }),
  ]);
  const buenas = [x, y].filter((r) => !isBookingError(r));
  assert.equal(buenas.length, 1, "uno entra");
  const mala = [x, y].find((r) => isBookingError(r));
  assert.ok(mala && isBookingError(mala) && mala.code === "slotTaken");
  const citas = await citasDe(t, dia(7));
  assert.equal(citas.length, 2);
  assert.equal(new Set(citas.map((c) => c.barberId)).size, 2, "nunca dos en el mismo sillón");
});

test("grupo «seguidas»: el mismo barbero, una tras otra", { skip }, async () => {
  const t = await crearTienda();
  await otroBarbero(t, "Lalo");
  const r = ok(
    await reservar(t, {
      dateISO: dia(8),
      time: "15:00",
      barberId: t.barberId,
      group: { mode: "seguidas", companions: ["Luis López", "Eva López"] },
    }),
  );
  assert.equal(r.total, 540);
  const citas = await citasDe(t, dia(8));
  assert.deepEqual(
    citas.map((c) => [c.barberId, c.startAt.toISOString(), c.endAt.toISOString()]),
    [
      [t.barberId, local(dia(8), "15:00").toISOString(), local(dia(8), "15:30").toISOString()],
      [t.barberId, local(dia(8), "15:30").toISOString(), local(dia(8), "16:00").toISOString()],
      [t.barberId, local(dia(8), "16:00").toISOString(), local(dia(8), "16:30").toISOString()],
    ],
  );
  // A las 19:15 no caben 3 de 30 (cierran a las 20:00).
  const tarde = await reservar(t, {
    dateISO: dia(8),
    time: "19:15",
    barberId: t.barberId,
    group: { mode: "seguidas", companions: ["Luis López", "Eva López"] },
  });
  assert.ok(isBookingError(tarde) && tarde.code === "slotTaken");
});

test("cancelarAcompanantes: solo desde la cabeza y solo los vivos; por sede", { skip }, async () => {
  const t = await crearTienda();
  await otroBarbero(t, "Lalo");
  ok(await reservar(t, { dateISO: dia(9), time: "12:00", name: "Ana López", group: { mode: "juntos", companions: ["Luis López"] } }));
  const citas = await citasDe(t, dia(9));
  const cabeza = citas.find((c) => c.clientName === "Ana López")!;
  const acomp = citas.find((c) => c.clientName === "Luis López")!;
  assert.deepEqual(await cancelarAcompanantes(prisma, t.id, acomp.id), [], "desde un acompañante no cancela a nadie");
  const otra = await crearTienda();
  assert.deepEqual(await cancelarAcompanantes(prisma, otra.id, cabeza.id), [], "otra sede no toca nada");
  assert.equal((await gruposDeCitas(prisma, [otra.id], [cabeza.id])).size, 0);
  assert.deepEqual(await cancelarAcompanantes(prisma, t.id, cabeza.id), [acomp.id]);
});

test("serie: el SQL crudo guarda y lee en orden, por sede", { skip }, async () => {
  const t = await crearTienda();
  const mk = (d: string) =>
    prisma.barberAppointment.create({
      data: {
        barbershopId: t.id,
        barberId: t.barberId,
        clientName: "Ana López",
        startAt: local(d, "10:00"),
        endAt: local(d, "10:30"),
        status: "PENDING",
        source: "PANEL",
      },
    });
  const o = await mk(dia(10));
  const r1 = await mk(dia(24));
  const r2 = await mk(dia(17));
  const serieId = await prisma.$transaction((tx) =>
    crearSerieTx(tx, { barbershopId: t.id, originId: o.id, everyWeeks: 1, times: 2, userId: null }),
  );
  await prisma.$transaction(async (tx) => {
    await anotarPiezaTx(tx, { seriesId: serieId, barbershopId: t.id, appointmentId: r2.id, position: 1 });
    await anotarPiezaTx(tx, { seriesId: serieId, barbershopId: t.id, appointmentId: r1.id, position: 2 });
  });
  const s = await serieDeCita(prisma, t.id, r1.id);
  assert.equal(s?.everyWeeks, 1);
  assert.deepEqual(s?.items.map((i) => i.appointmentId), [o.id, r2.id, r1.id], "ordenadas por fecha");
  assert.equal(s?.items[0].status, "PENDING");
  const otra = await crearTienda();
  assert.equal(await serieDeCita(prisma, otra.id, r1.id), null, "otra sede no la ve");
});
