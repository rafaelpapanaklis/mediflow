// Solicitudes que no se quedan colgadas (ws6-t6, 28-nov-2026; grave 2 / t1-M1)
// con Postgres REAL.
//
// 🔴 Crea y borra barberías: solo corre con DATABASE_URL local
// (127.0.0.1 / localhost). Ver _wa-arnes.ts.
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/solicitudes-vencen-integration.test.ts
//
// Lo que se demuestra (decisión de Rafael):
//   · al llegar su hora, una solicitud PENDIENTE sale de Pendientes y sale en
//     Resueltas como vencida, y ya no se puede aceptar ni rechazar;
//   · Inicio (contarSolicitudesPorAtender) cuenta IGUAL que la pestaña;
//   · el cron avisa al dueño a los 15 min y 2 h antes, UNA vez cada uno (ni
//     con dos pasadas a la vez), y cuando tocan los dos sale uno solo;
//   · a la vencida le llega al cliente «no alcanzamos a confirmarte, elige
//     otra hora» solo con WhatsApp conectado y ventana abierta (también a un
//     número de otro país), nunca a una vencida vieja;
//   · sin sql/barber_solicitudes_avisos.sql no se manda nada y lo demás sigue.
import { borrarTodo, crearCita, crearTienda, prisma, skip, telefono, type Tienda } from "./_wa-arnes";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { contarSolicitudesPorAtender, listBookingRequests, resolveBookingRequest } from "../booking";
import { resetRequestNoticesReadyCache, runRequestNotices } from "../solicitudes-avisos";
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
}

async function quitarSql(): Promise<void> {
  await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "barber_request_notices"`);
  resetRequestNoticesReadyCache();
}

/** Un mensaje del cliente hace `haceMin` minutos: abre (o no) la ventana de 24 h. */
async function escribio(t: Tienda, phone: string, haceMin: number) {
  await prisma.barberMessage.create({
    data: {
      barbershopId: t.id,
      direction: "INBOUND",
      phone,
      body: "hola",
      status: "DELIVERED" as never,
      createdAt: new Date(Date.now() - haceMin * MIN),
    },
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

before(async () => {
  if (skip) return;
  A = await crearTienda({ name: "Barbería Vence" });
  B = await crearTienda({ name: "Barbería Sin WA", conectada: false });
  await prisma.barbershop.updateMany({ where: { id: { in: [A.id, B.id] } }, data: { email: "dueno@prueba.test" } });
});

after(async () => {
  if (skip) return;
  await aplicarSql(); // se deja como la encontró (pegada)
  await borrarTodo();
});

test("vencida: sale de Pendientes, va a Resueltas, no se acepta; Inicio cuenta igual", { skip }, async () => {
  const futura = await crearCita(A, { phone: telefono(), enMinutos: 180, source: "PUBLIC" });
  const pasada = await crearCita(A, { phone: telefono(), enMinutos: -30, source: "WHATSAPP" });
  const aceptada = await crearCita(A, { phone: telefono(), enMinutos: 240, source: "PUBLIC", status: "CONFIRMED" });
  await crearCita(A, { phone: telefono(), enMinutos: 300, source: "PANEL" }); // del panel: no es solicitud

  const pend = await listBookingRequests({ barbershopIds: [A.id], scope: "pendientes" });
  assert.deepEqual(pend.map((r) => r.id), [futura.id], "solo la que todavía no llega a su hora");
  assert.equal(pend[0].expired, false);

  const res = await listBookingRequests({ barbershopIds: [A.id], scope: "resueltas" });
  const v = res.find((r) => r.id === pasada.id);
  assert.ok(v, "la vencida sale en Resueltas");
  assert.equal(v!.expired, true);
  assert.equal(v!.status, "PENDING");
  assert.equal(res.find((r) => r.id === aceptada.id)?.expired, false);

  assert.equal(await contarSolicitudesPorAtender([A.id]), pend.length, "Inicio = pestaña Pendientes");

  // Ya no se acepta ni se rechaza; y no cambia.
  assert.deepEqual(
    await resolveBookingRequest({ barbershopIds: [A.id], appointmentId: pasada.id, action: "aceptar" }),
    { ok: false, code: "expired" },
  );
  assert.deepEqual(
    await resolveBookingRequest({ barbershopIds: [A.id], appointmentId: pasada.id, action: "rechazar" }),
    { ok: false, code: "expired" },
  );
  assert.equal((await prisma.barberAppointment.findUniqueOrThrow({ where: { id: pasada.id } })).status, "PENDING");

  // La que sigue a tiempo, sí.
  const ok = await resolveBookingRequest({ barbershopIds: [A.id], appointmentId: futura.id, action: "aceptar" });
  assert.equal(ok.ok, true);
  assert.equal(await contarSolicitudesPorAtender([A.id]), 0);
});

test("la hora que llega entre leer y escribir: el corte va también en la escritura", { skip }, async () => {
  const c = await crearCita(A, { phone: telefono(), enMinutos: 2, source: "PUBLIC" });
  // «Ahora» = 5 min en el futuro: para el servidor, ya venció.
  const r = await resolveBookingRequest({
    barbershopIds: [A.id],
    appointmentId: c.id,
    action: "aceptar",
    now: new Date(Date.now() + 5 * MIN),
  });
  assert.deepEqual(r, { ok: false, code: "expired" });
});

test("sin el SQL no se manda nada (y no truena)", { skip }, async () => {
  await quitarSql();
  correos.length = 0;
  await crearCita(A, { phone: telefono(), enMinutos: 300, source: "PUBLIC", creadaHaceMin: 30 });
  const r = await runRequestNotices({}, deps);
  assert.deepEqual(r, { ran: false, reason: "sql_pendiente", outcomes: [] });
  assert.equal(correos.length, 0);
});

test("avisos al dueño: 15 min, 2 h, uno solo si tocan los dos, y nunca dos veces", { skip }, async () => {
  await aplicarSql();
  await aplicarSql(); // idempotente
  resetRequestNoticesReadyCache();
  await prisma.$executeRawUnsafe(`DELETE FROM "barber_request_notices"`);
  await prisma.barberAppointment.updateMany({ where: { barbershopId: { in: [A.id, B.id] }, status: "PENDING" }, data: { status: "CANCELLED" } });
  correos.length = 0;

  const a15 = await crearCita(A, { phone: telefono(), enMinutos: 300, source: "PUBLIC", creadaHaceMin: 20, name: "Ana Quince" });
  const ambos = await crearCita(A, { phone: telefono(), enMinutos: 60, source: "PUBLIC", creadaHaceMin: 20, name: "Beto Ambos" });
  const reciente = await crearCita(A, { phone: telefono(), enMinutos: 300, source: "PUBLIC", creadaHaceMin: 5 });
  const dosHoras = await crearCita(A, { phone: telefono(), enMinutos: 90, source: "WHATSAPP", creadaHaceMin: 180, name: "Caro Dos" });
  // A «Caro» ya le llegó el de 15 min hace 2 h.
  await prisma.$executeRawUnsafe(
    `INSERT INTO "barber_request_notices" ("appointment_id","kind","channel","barbershop_id","status","created_at")
     VALUES ($1,'OWNER_15M','EMAIL',$2,'SENT', now() - interval '2 hours')`,
    dosHoras.id,
    A.id,
  );

  const mias = new Set([a15.id, ambos.id, reciente.id, dosHoras.id]);
  // Dos pasadas A LA VEZ (cron encimado): cada aviso sale una vez.
  const [r1, r2] = await Promise.all([runRequestNotices({}, deps), runRequestNotices({}, deps)]);
  const outs = [...r1.outcomes, ...r2.outcomes].filter((o) => mias.has(o.appointmentId));
  const enviados = outs.filter((o) => o.status === "SENT").map((o) => `${o.appointmentId}:${o.kind}`).sort();
  assert.deepEqual(
    enviados,
    [`${a15.id}:OWNER_15M`, `${ambos.id}:OWNER_2H`, `${dosHoras.id}:OWNER_2H`].sort(),
  );
  assert.ok(outs.some((o) => o.appointmentId === ambos.id && o.kind === "OWNER_15M" && o.status === "SKIPPED"), "el de 15 min se salta: salió junto con el de 2 h");
  assert.equal(outs.filter((o) => o.appointmentId === reciente.id).length, 0, "con 5 min todavía no se avisa");

  const mios = correos.filter((c) => /Ana Quince|Beto Ambos|Caro Dos/.test(c.subject));
  assert.equal(mios.length, 3, "un correo por aviso");
  assert.ok(mios.every((c) => c.to === "dueno@prueba.test"), "sin dueños con cuenta: al correo de la barbería");
  // Con el tiempo real que falta (r1, m5): Beto tiene su cita en 1 h.
  assert.ok(mios.find((c) => /Beto Ambos/.test(c.subject))!.subject.startsWith("En 1 hora"));
  assert.ok(mios.every((c) => (c.text ?? "").includes("https://dalecontrol.test/barber/solicitudes")));

  // Una pasada más: nada nuevo.
  correos.length = 0;
  const r3 = await runRequestNotices({}, deps);
  assert.equal(r3.outcomes.filter((o) => mias.has(o.appointmentId)).length, 0);
  assert.equal(correos.length, 0);
});

test("vencida: «elige otra hora» al cliente solo con WhatsApp y ventana abierta; nunca a una vieja", { skip }, async () => {
  const telConVentana = telefono();
  const telSinVentana = telefono();
  const telFuera = "+12025550199"; // turista de EE. UU. (t1-m5)
  const conVentana = await crearCita(A, { phone: telConVentana, enMinutos: -20, source: "WHATSAPP" });
  const sinVentana = await crearCita(A, { phone: telSinVentana, enMinutos: -20, source: "PUBLIC" });
  const vieja = await crearCita(A, { phone: telefono(), enMinutos: -8 * 60, source: "PUBLIC" });
  const sinWa = await crearCita(B, { phone: telefono(), enMinutos: -20, source: "PUBLIC" });
  const deFuera = await crearCita(A, { phone: telFuera, enMinutos: -25, source: "WHATSAPP" });
  await escribio(A, telConVentana, 60);
  await escribio(A, telSinVentana, 30 * 60); // hace 30 h: ventana cerrada
  await escribio(A, telFuera, 90);

  const mias = new Set([conVentana.id, sinVentana.id, vieja.id, sinWa.id, deFuera.id]);
  const r = await runRequestNotices({}, deps);
  const outs = r.outcomes.filter((o) => mias.has(o.appointmentId));
  const de = (id: string) => outs.find((o) => o.appointmentId === id);

  assert.equal(de(conVentana.id)?.status, "SENT");
  assert.equal(de(deFuera.id)?.status, "SENT", "también a un número de otro país");
  assert.equal(de(sinVentana.id)?.status, "SKIPPED");
  assert.match(de(sinVentana.id)!.detail ?? "", /24 h/);
  assert.match(de(sinVentana.id)!.detail ?? "", /plantilla/);
  assert.equal(de(sinWa.id)?.status, "SKIPPED");
  assert.match(de(sinWa.id)!.detail ?? "", /WhatsApp conectado/);
  assert.equal(de(vieja.id), undefined, "una vencida de hace 8 h no recibe nada");

  const slug = (await prisma.barbershop.findUniqueOrThrow({ where: { id: A.id }, select: { slug: true } })).slug;
  for (const [tel, id] of [[telConVentana, conVentana.id], [telFuera, deFuera.id]] as const) {
    const cola = await prisma.barberMessage.findMany({ where: { barbershopId: A.id, phone: tel, direction: "OUTBOUND" } });
    assert.equal(cola.length, 1, `un mensaje en la cola para ${tel}`);
    assert.equal(cola[0].appointmentId, id);
    // Texto libre dentro de la ventana, con la marca de su aviso (r1: la cola lo vuelve a mirar al mandar).
    assert.equal(cola[0].templateName, REQUEST_EXPIRED_ROW_MARK);
    assert.match(cola[0].body ?? "", /no alcanzamos a confirmarte/);
    assert.ok((cola[0].body ?? "").includes(`https://dalecontrol.test/b/${slug}/reservar`));
  }

  // Otra pasada: nada nuevo, ni para las saltadas.
  const r2 = await runRequestNotices({}, deps);
  assert.equal(r2.outcomes.filter((o) => mias.has(o.appointmentId)).length, 0);
});
