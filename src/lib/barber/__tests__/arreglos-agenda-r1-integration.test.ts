// Arreglos r1 de la revisión de ws6-t1 a la agenda y solicitudes (ws6-t6,
// 28-nov-2026), con Postgres REAL y Meta simulado (nada sale a la red).
//
// 🔴 Crea y borra barberías: solo corre con DATABASE_URL local. Ver _wa-arnes.ts.
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/arreglos-agenda-r1-integration.test.ts
//
//   M1 · Solicitudes dice, por cada vencida, si al cliente le llegó el «elige
//        otra hora» o si el dueño le tiene que escribir.
//   m5 · una solicitud que entra con menos de 15 min para su hora avisa ya,
//        con el tiempo real en el asunto.
//   m6 · un aviso no sale si la solicitud se resolvió entre leerla y mandar
//        (ni al reclamarlo ni ya en la cola).
//   m7 · la pasada respeta su tope de tiempo.
//   m8 · a quien ya llegó no se le manda el recordatorio pagado.
//   m4 · una nota «Por cobrar» que cambió mientras se cobraba no se salda.
import {
  borrarTodo,
  crearCita,
  crearTienda,
  enviados,
  instalarFetch,
  limpiar,
  prisma,
  restaurarFetch,
  skip,
  telefono,
  type Tienda,
} from "./_wa-arnes";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { listBookingRequests } from "../booking";
import { resetRequestNoticesReadyCache, runRequestNotices } from "../solicitudes-avisos";
import { runBarberWaDispatch, scheduleBarberReminders } from "../whatsapp";
import { markSaleDraftChargedTx, saleDraftStillOpenTx, loadAppointmentDraftLines } from "../sale-drafts-core";
import { REQUEST_EXPIRED_ROW_MARK } from "../solicitudes-avisos-core";

const SQL = path.resolve(__dirname, "../../../../sql/barber_solicitudes_avisos.sql");
const MIN = 60_000;

async function aplicarSql(): Promise<void> {
  const text = fs.readFileSync(SQL, "utf8");
  const sentencias = text
    .split(/;\s*\n/)
    .map((s) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").trim())
    .filter(Boolean);
  for (const s of sentencias) await prisma.$executeRawUnsafe(s);
  resetRequestNoticesReadyCache();
}

async function escribio(t: Tienda, phone: string, haceMin: number) {
  await prisma.barberMessage.create({
    data: { barbershopId: t.id, direction: "INBOUND", phone, body: "hola", status: "DELIVERED" as never, createdAt: new Date(Date.now() - haceMin * MIN) },
  });
}

const correos: Array<{ to: string; subject: string; text?: string }> = [];
const deps = {
  siteUrl: "https://dalecontrol.test",
  sendEmail: async (p: { to: string; subject: string; html: string; text?: string }) => {
    correos.push({ to: p.to, subject: p.subject, text: p.text });
    return { delivered: true };
  },
};

let A: Tienda; // con WhatsApp conectado
let B: Tienda; // sin WhatsApp

/** Que las solicitudes de otras pruebas no se metan en la pasada. */
async function soloEstas() {
  await prisma.barberAppointment.updateMany({ where: { barbershopId: { in: [A.id, B.id] }, status: "PENDING" }, data: { status: "CANCELLED" } });
}

before(async () => {
  if (skip) return;
  instalarFetch();
  A = await crearTienda({ name: "Barbería Erre Uno" });
  B = await crearTienda({ name: "Barbería Sin WA", conectada: false });
  await prisma.barbershop.updateMany({ where: { id: { in: [A.id, B.id] } }, data: { email: "dueno@prueba.test" } });
  await aplicarSql();
});

after(async () => {
  if (skip) return;
  restaurarFetch();
  await borrarTodo();
});

test("M1 · cada vencida dice si al cliente le llegó el aviso o si le escribe el dueño", { skip }, async () => {
  await soloEstas();
  const telVentana = telefono();
  const telWeb = telefono();
  const conVentana = await crearCita(A, { phone: telVentana, enMinutos: -20, source: "WHATSAPP", name: "Con Ventana" });
  const deLaWeb = await crearCita(A, { phone: telWeb, enMinutos: -25, source: "PUBLIC", name: "De La Web" });
  const sinWa = await crearCita(B, { phone: telefono(), enMinutos: -20, source: "PUBLIC", name: "Sin WA" });
  const vieja = await crearCita(A, { phone: telefono(), enMinutos: -8 * 60, source: "PUBLIC", name: "Vieja" });
  await escribio(A, telVentana, 30);

  // Antes de la pasada del cron: «en unos minutos sabrás».
  const antes = await listBookingRequests({ barbershopIds: [A.id], scope: "resueltas" });
  assert.deepEqual(antes.find((r) => r.id === deLaWeb.id)?.expiredNotice, { state: "checking", reason: null });
  assert.deepEqual(antes.find((r) => r.id === vieja.id)?.expiredNotice, { state: "not_sent", reason: "too_old" });

  await runRequestNotices({}, deps);
  const res = await listBookingRequests({ barbershopIds: [A.id], scope: "resueltas" });
  const de = (id: string) => res.find((r) => r.id === id)?.expiredNotice;
  assert.deepEqual(de(conVentana.id), { state: "sending", reason: null }, "en la cola");
  assert.deepEqual(de(deLaWeb.id), { state: "not_sent", reason: "no_window" }, "reservó por la página: le escribe el dueño");
  assert.deepEqual(
    (await listBookingRequests({ barbershopIds: [B.id], scope: "resueltas" })).find((r) => r.id === sinWa.id)?.expiredNotice,
    { state: "not_sent", reason: "no_whatsapp" },
  );
  // Una que no venció no trae nada.
  assert.ok(res.filter((r) => !r.expired).every((r) => r.expiredNotice == null));

  // La fila de la cola lleva su marca y la cita.
  const fila = await prisma.barberMessage.findFirstOrThrow({ where: { barbershopId: A.id, phone: telVentana, direction: "OUTBOUND" } });
  assert.equal(fila.templateName, REQUEST_EXPIRED_ROW_MARK);
  assert.equal(fila.appointmentId, conVentana.id);

  // Salió → «le pedimos que elija otra hora»; si Meta la rechazó → «no le llegó».
  await prisma.barberMessage.update({ where: { id: fila.id }, data: { status: "SENT" as never } });
  assert.deepEqual(
    (await listBookingRequests({ barbershopIds: [A.id], scope: "resueltas" })).find((r) => r.id === conVentana.id)?.expiredNotice,
    { state: "sent", reason: null },
  );
  await prisma.barberMessage.update({ where: { id: fila.id }, data: { status: "FAILED" as never } });
  assert.deepEqual(
    (await listBookingRequests({ barbershopIds: [A.id], scope: "resueltas" })).find((r) => r.id === conVentana.id)?.expiredNotice,
    { state: "not_sent", reason: "failed" },
  );
});

test("M1 · sin el SQL de avisos, la vencida dice que no se le avisó", { skip }, async () => {
  await soloEstas();
  const v = await crearCita(A, { phone: telefono(), enMinutos: -10, source: "PUBLIC" });
  await prisma.$executeRawUnsafe(`ALTER TABLE "barber_request_notices" RENAME TO "barber_request_notices_x"`);
  resetRequestNoticesReadyCache();
  try {
    const res = await listBookingRequests({ barbershopIds: [A.id], scope: "resueltas" });
    assert.deepEqual(res.find((r) => r.id === v.id)?.expiredNotice, { state: "not_sent", reason: "no_sql" });
  } finally {
    await prisma.$executeRawUnsafe(`ALTER TABLE "barber_request_notices_x" RENAME TO "barber_request_notices"`);
    resetRequestNoticesReadyCache();
  }
});

test("m5 · entra con menos de 15 min para su hora: el aviso sale ya, con el tiempo real", { skip }, async () => {
  await soloEstas();
  correos.length = 0;
  const urgente = await crearCita(A, { phone: telefono(), enMinutos: 12, source: "PUBLIC", creadaHaceMin: 1, name: "Uri Gente" });
  const r = await runRequestNotices({}, deps);
  const mios = r.outcomes.filter((o) => o.appointmentId === urgente.id);
  assert.deepEqual(mios.filter((o) => o.status === "SENT").map((o) => o.kind), ["OWNER_2H"]);
  const correo = correos.find((c) => /Uri Gente/.test(c.subject));
  assert.ok(correo, "le llegó al dueño");
  assert.match(correo!.subject, /^En 10 min: /, correo!.subject);
  assert.match(correo!.text ?? "", /últimas 24 h/, "el correo no promete el aviso al cliente");
});

test("m6 · si la aceptan (o llega) entre leerla y mandar, el «elige otra hora» no sale", { skip }, async () => {
  await soloEstas();
  limpiar();
  // a) Se resuelve entre leer y reclamar: la dependencia «¿tiene WhatsApp?»
  //    corre justo antes del reclamo.
  const tel1 = telefono();
  const c1 = await crearCita(A, { phone: tel1, enMinutos: -15, source: "WHATSAPP" });
  await escribio(A, tel1, 10);
  const r = await runRequestNotices({}, {
    ...deps,
    whatsappConnected: async () => {
      await prisma.barberAppointment.update({ where: { id: c1.id }, data: { status: "CONFIRMED" } });
      return true;
    },
  });
  assert.equal(r.outcomes.filter((o) => o.appointmentId === c1.id).length, 0, "no se reclamó");
  assert.equal(await prisma.barberMessage.count({ where: { barbershopId: A.id, phone: tel1, direction: "OUTBOUND" } }), 0);

  // b) Ya en la cola y LUEGO marcan «Ya llegó» (la confirma): la cola no lo manda.
  const tel2 = telefono();
  const c2 = await crearCita(A, { phone: tel2, enMinutos: -15, source: "WHATSAPP" });
  await escribio(A, tel2, 10);
  await runRequestNotices({}, deps);
  const fila = await prisma.barberMessage.findFirstOrThrow({ where: { barbershopId: A.id, phone: tel2, direction: "OUTBOUND" } });
  await prisma.barberAppointment.update({ where: { id: c2.id }, data: { status: "CONFIRMED" } });
  await runBarberWaDispatch(A.id);
  const despues = await prisma.barberMessage.findUniqueOrThrow({ where: { id: fila.id } });
  assert.equal(despues.status, "FAILED");
  assert.match(despues.errorMessage ?? "", /ya se resolvió/);
  assert.equal(enviados().filter((g) => JSON.stringify(g.body ?? g).includes(tel2)).length, 0, "nada salió a Meta");
});

test("m7 · la pasada respeta su tope de tiempo (lo demás sigue en la siguiente)", { skip }, async () => {
  await soloEstas();
  const c = await crearCita(A, { phone: telefono(), enMinutos: 300, source: "PUBLIC", creadaHaceMin: 30 });
  const r = await runRequestNotices({ budgetMs: -1 }, deps);
  assert.equal(r.ran, true);
  assert.equal(r.partial, true);
  assert.equal(r.outcomes.filter((o) => o.appointmentId === c.id).length, 0);
  const r2 = await runRequestNotices({}, deps);
  assert.ok(r2.outcomes.some((o) => o.appointmentId === c.id && o.kind === "OWNER_15M" && o.status === "SENT"));
});

test("m8 · a quien ya llegó no se le programa el recordatorio", { skip }, async () => {
  await prisma.barberAppointment.updateMany({ where: { barbershopId: A.id }, data: { status: "CANCELLED" } });
  await prisma.barberMessage.deleteMany({ where: { barbershopId: A.id, direction: "OUTBOUND" } });
  const llego = await crearCita(A, { phone: telefono(), enMinutos: 60, status: "CONFIRMED", source: "PUBLIC", conBarbero: true });
  await prisma.$executeRaw`UPDATE "barber_appointments" SET "arrivedAt" = NOW() WHERE "id" = ${llego.id}`;
  const r = await scheduleBarberReminders(A.id);
  assert.equal(r.queued, 0, "ya está en la sala");
  // La contraprueba: sin «Ya llegó», sí se programa.
  await prisma.$executeRaw`UPDATE "barber_appointments" SET "arrivedAt" = NULL WHERE "id" = ${llego.id}`;
  assert.equal((await scheduleBarberReminders(A.id)).queued, 1);
});

test("m4 · la nota cambió mientras se cobraba: no se salda con la versión vieja", { skip }, async () => {
  const cita = await crearCita(A, { phone: telefono(), enMinutos: 30, status: "IN_PROGRESS" });
  const id = `dr-${Date.now().toString(36)}`;
  const payload = { appointmentId: cita.id, items: [{ kind: "product", id: "cera", qty: 1 }, { kind: "product", id: "gel", qty: 1 }] };
  await prisma.$executeRaw`
    INSERT INTO "barber_sale_drafts" ("id", "barbershopId", "payload", "status", "createdByUserId")
    VALUES (${id}, ${A.id}, ${JSON.stringify(payload)}::jsonb, 'OPEN', 'u-prueba')`;
  const leida = (await loadAppointmentDraftLines(prisma, A.id, [cita.id])).get(cita.id)!;
  assert.match(leida.version, /^[0-9a-f]{32}$/);

  // Desde el teléfono del barbero se quita la cera.
  const sinCera = { appointmentId: cita.id, items: [{ kind: "product", id: "gel", qty: 1 }] };
  await prisma.$executeRaw`UPDATE "barber_sale_drafts" SET "payload" = ${JSON.stringify(sinCera)}::jsonb WHERE "id" = ${id}`;

  const args = { draftId: id, barbershopId: A.id, clientId: null, saleId: "venta-x", userId: "u-prueba", appointmentId: cita.id };
  await prisma.$transaction(async (tx) => {
    assert.equal(await markSaleDraftChargedTx(tx, { ...args, version: leida.version }), false, "la versión vieja no la salda");
    assert.equal(await saleDraftStillOpenTx(tx, { draftId: id, barbershopId: A.id }), true, "sigue abierta: cambió, no se cobró");
  });
  // Con la versión de ahora, sí (y sin versión, como antes). Se deshace para no dejar una nota cobrada sin ticket.
  const nueva = (await loadAppointmentDraftLines(prisma, A.id, [cita.id])).get(cita.id)!;
  assert.notEqual(nueva.version, leida.version);
  await prisma
    .$transaction(async (tx) => {
      assert.equal(await markSaleDraftChargedTx(tx, { ...args, version: nueva.version }), true);
      throw new Error("deshacer");
    })
    .catch((e) => assert.equal((e as Error).message, "deshacer"));
  await prisma.$executeRaw`DELETE FROM "barber_sale_drafts" WHERE "id" = ${id}`;
});
