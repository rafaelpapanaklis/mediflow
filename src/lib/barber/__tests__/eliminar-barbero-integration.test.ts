// ═══════════════════════════════════════════════════════════════════════
// ELIMINAR UN BARBERO (ws6-t1, 27-nov-2026) — la regla de Rafael, entera.
//
// «tengan que escribir "eliminar"… si un barbero que se elimina tiene una cita
// o clientes asignados, no se elimina la cita o los clientes, simplemente se
// desenlazan de él».
//
// Rutas REALES con el getBarberContext REAL (solo la sesión de Supabase está
// doblada, ver _permisos-arnes.ts) contra un Postgres LOCAL con el esquema y
// los sql/barber*.sql pegados. Datos inventados; nada sale a la red.
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     unshare -rn npx tsx --test src/lib/barber/__tests__/eliminar-barbero-integration.test.ts
//
// Sin base local corren solo las pruebas puras (la palabra, el plan, la tira).
// ═══════════════════════════════════════════════════════════════════════
import { sesion, llamar, fetchExternos, type Resp } from "./_permisos-arnes";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { BASE_LOCAL as HAS_DB, skip } from "./_base-local";
import { confirmaEliminar, PALABRA_ELIMINAR, PLAN_ELIMINAR_BARBERO } from "../eliminar-barbero-core";
import { citasSinBarbero } from "@/components/barber/agenda/sin-barbero";
import type { BarberAppointmentDTO } from "@/lib/barber/types";
import { addIsoDays, barberTodayISO, barberTzLocalToUtc } from "../booking-core";
import { pegarSqlEliminar } from "./_sql-eliminar-barbero";

const API = path.resolve(__dirname, "../../../app/api/barber");
const ruta = (rel: string) => import(path.join(API, rel, "route.ts")) as Promise<Record<string, Parameters<typeof llamar>[0]>>;

// ── 1. La palabra (lo que habilita el botón rojo y lo que exige el servidor) ──

test("escribir «eliminar» habilita; cualquier otra cosa no", () => {
  assert.equal(PALABRA_ELIMINAR, "eliminar");
  for (const ok of ["eliminar", "Eliminar", "ELIMINAR", "  eliminar  ", "\teLiMiNaR\n"]) {
    assert.equal(confirmaEliminar(ok), true, JSON.stringify(ok));
  }
  for (const no of ["", " ", "elimina", "eliminar barbero", "borrar", "e liminar", "eliminarr", "delete", "eliminár", null, undefined, 1, {}]) {
    assert.equal(confirmaEliminar(no), false, JSON.stringify(no));
  }
});

test("el plan: citas, clientes, ventas, caja, walk-ins, espera, comisiones y sueldos se DESENLAZAN; horario y días libres se BORRAN", () => {
  const accion = new Map(PLAN_ELIMINAR_BARBERO.map((p) => [p.tabla, p.accion]));
  // M1 (Rafael, 27-nov: «Guardarlas sin barbero»): comisiones y sueldos pagados ya no se borran.
  for (const t of ["barber_appointments", "barber_sales", "barber_walkins", "barber_users", "barber_cash_movements", "barber_sale_drafts", "barber_waitlist", "barber_reschedule_requests", "barber_commission_entries", "barber_salary_payments"]) {
    assert.equal(accion.get(t), "desenlazar", t);
  }
  for (const t of ["barber_schedules", "barber_time_off", "barber_service_barber_prices", "barber_time_punches", "barber_google_calendar_accounts", "barber_google_calendar_events"]) {
    assert.equal(accion.get(t), "borrar", t);
  }
  // Nada del cliente se borra: ni la tabla de clientes ni sus mensajes están en el plan.
  assert.ok(!accion.has("barber_clients") && !accion.has("barber_messages"));
  // Desenlazar va ANTES de borrar (sin el SQL de M1 la comisión es NoAction: tumbaría el DELETE).
  const ultimoDesenlace = PLAN_ELIMINAR_BARBERO.map((p) => p.accion).lastIndexOf("desenlazar");
  const primerBorrado = PLAN_ELIMINAR_BARBERO.map((p) => p.accion).indexOf("borrar");
  assert.ok(ultimoDesenlace < primerBorrado);
});

test("Agenda: la tira junta las citas sin barbero que AÚN se pueden asignar (r1 m7: ni completadas, ni «no llegó», ni canceladas)", () => {
  const citas = [
    { id: "b", barberId: null, status: "CONFIRMED", startAt: "2026-12-01T18:00:00.000Z" },
    { id: "a", barberId: null, status: "PENDING", startAt: "2026-12-01T16:00:00.000Z" },
    { id: "s", barberId: null, status: "IN_PROGRESS", startAt: "2026-12-01T19:00:00.000Z" },
    { id: "x", barberId: null, status: "CANCELLED", startAt: "2026-12-01T17:00:00.000Z" },
    { id: "d", barberId: null, status: "DONE", startAt: "2026-12-01T14:00:00.000Z" },
    { id: "n", barberId: null, status: "NO_SHOW", startAt: "2026-12-01T13:00:00.000Z" },
    { id: "y", barberId: "lalo", status: "PENDING", startAt: "2026-12-01T15:00:00.000Z" },
  ] as const;
  assert.deepEqual(citasSinBarbero(citas, null).map((c) => c.id), ["a", "b", "s"]);
  assert.deepEqual(citasSinBarbero(citas, "lalo"), []);
});

test("r1 m2: «Ver como barbería» no puede eliminar barberos (lista de bloqueos + 403)", async () => {
  const { BLOQUEOS_VER_COMO, VER_COMO_BLOQUEADO_CODE } = await import("../ver-como-core");
  const fila = BLOQUEOS_VER_COMO.find((b) => b.ruta === "src/app/api/barber/team/barbers/[id]/route.ts");
  assert.ok(fila, "la ruta está en la lista");
  assert.deepEqual(fila!.metodos, ["DELETE"]);
  const { respuestaSiVerComo } = await import("../ver-como");
  const r = respuestaSiVerComo({ verComo: { id: "insp-1" }, barbershop: { locale: "es" } });
  assert.equal(r?.status, 403);
  assert.equal(((await r!.json()) as { code: string }).code, VER_COMO_BLOQUEADO_CODE);
  assert.equal(respuestaSiVerComo({ verComo: null }), null, "sin inspección, pasa");
  // Y la ruta lo llama ANTES de borrar.
  const fuente = (await import("node:fs")).readFileSync(path.join(API, "team/barbers/[id]/route.ts"), "utf8");
  const del = fuente.slice(fuente.indexOf("export async function DELETE"));
  assert.ok(del.indexOf("respuestaSiVerComo(ctx)") > 0 && del.indexOf("respuestaSiVerComo(ctx)") < del.indexOf("eliminarBarbero("));
});

// ── 2. Integración ──────────────────────────────────────────────────────

const RUN = `elim${Date.now().toString(36)}`;
const TZ = "America/Mexico_City";
let prisma: typeof import("@/lib/prisma")["prisma"];
const sb: Record<string, string> = {};
const uid: Record<string, string> = {};
let shopA: string;
let shopB: string;
let beto: string; // el que se elimina
let lalo: string; // se queda
let zeta: string; // de OTRA barbería
let corte: string;
let c1: string; // tiene a Beto como «Su barbero»
let c2: string; // tiene a Lalo
let citaFutura: string;
let citaPasada: string;
let venta: string;
let walkIn: string;
let memo: string; // sin dinero: para la carrera de «Por cobrar» (r1 m5)
let nico: string; // sin dinero: lo elimina un Encargado sin permiso de comisiones (r1 m6)
/** Hora del pago de comisión en caja (= settledAt del adelanto que descontó). */
const HORA_PAGO = new Date(Date.now() - 3 * 86_400_000);
const MANANA = addIsoDays(barberTodayISO(TZ), 1);

async function persona(shop: string, tag: string, role: "OWNER" | "MANAGER" | "RECEPTION" | "BARBER", barberId: string | null = null) {
  const supabaseId = `${RUN}-${tag}`;
  const u = await prisma.barberUser.create({
    data: { barbershopId: shop, supabaseId, email: `${supabaseId}@test.local`, firstName: tag, lastName: "Prueba", role, barberId },
  });
  sb[tag] = supabaseId;
  uid[tag] = u.id;
  return u.id;
}

async function como(
  tag: string | null,
  rel: string,
  metodo: string,
  opts: { body?: unknown; params?: Record<string, string>; query?: string; sede?: string } = {},
): Promise<Resp> {
  sesion.supabaseId = tag ? sb[tag] : null;
  sesion.pinSede = metodo === "GET" ? null : opts.sede ?? shopA;
  const mod = await ruta(rel);
  return llamar(mod[metodo], {
    method: metodo,
    url: `http://localhost/api/barber/${rel}${opts.query ? `?${opts.query}` : ""}`,
    body: opts.body,
    params: opts.params,
  });
}

const ex = (sql: string, ...v: unknown[]) => prisma.$executeRawUnsafe(sql, ...v);
const n = async (sql: string, ...v: unknown[]) => Number(((await prisma.$queryRawUnsafe(sql, ...v)) as Array<{ n: number }>)[0].n);

before(async () => {
  if (!HAS_DB) return;
  ({ prisma } = await import("@/lib/prisma"));
  // M1: con sql/barber_eliminar_barbero.sql pegado (el «sin SQL» lo prueba eliminar-barbero-m1-integration).
  await pegarSqlEliminar(prisma);
  shopA = (await prisma.barbershop.create({
    data: { name: "Barbería Eliminar", slug: `${RUN}-a`, plan: "PROFESIONAL", subscriptionStatus: "active", timezone: TZ },
  })).id;
  shopB = (await prisma.barbershop.create({
    data: { name: "Otra Barbería", slug: `${RUN}-b`, plan: "PROFESIONAL", subscriptionStatus: "active", timezone: TZ },
  })).id;
  const pct = new Prisma.Decimal(50);
  beto = (await prisma.barber.create({ data: { barbershopId: shopA, name: "Beto", commissionType: "COMMISSION", commissionPct: pct, photoUrl: `https://storage.test/clinic-public/barber/${shopA}/barberos/x/f.webp` } })).id;
  lalo = (await prisma.barber.create({ data: { barbershopId: shopA, name: "Lalo", commissionType: "COMMISSION", commissionPct: pct } })).id;
  zeta = (await prisma.barber.create({ data: { barbershopId: shopB, name: "Zeta", commissionType: "COMMISSION", commissionPct: pct } })).id;
  corte = (await prisma.barberService.create({ data: { barbershopId: shopA, name: "Corte", durationMin: 30, price: 200, isActive: true } })).id;
  await prisma.barberService.create({ data: { barbershopId: shopB, name: "Corte B", durationMin: 30, price: 200, isActive: true } });

  await persona(shopA, "dueno", "OWNER");
  await persona(shopA, "encargado", "MANAGER");
  await persona(shopA, "recepcion", "RECEPTION");
  await persona(shopA, "beto", "BARBER", beto);
  await persona(shopB, "duenoB", "OWNER");

  // Horarios: los dos barberos de A trabajan toda la semana; Zeta también.
  for (const b of [beto, lalo]) {
    await prisma.barberSchedule.createMany({
      data: Array.from({ length: 7 }, (_, d) => ({ barbershopId: shopA, barberId: b, dayOfWeek: d, startMinute: 9 * 60, endMinute: 21 * 60, isActive: true })),
    });
  }
  await prisma.barberSchedule.createMany({
    data: Array.from({ length: 7 }, (_, d) => ({ barbershopId: shopB, barberId: zeta, dayOfWeek: d, startMinute: 9 * 60, endMinute: 21 * 60, isActive: true })),
  });
  await prisma.barberTimeOff.create({
    data: { barbershopId: shopA, barberId: beto, startAt: new Date(Date.now() + 5 * 86_400_000), endAt: new Date(Date.now() + 6 * 86_400_000), createdByUserId: uid.dueno },
  });
  // Un bloqueo de TODA la barbería (barberId null) no es de Beto: se queda.
  await prisma.barberTimeOff.create({
    data: { barbershopId: shopA, barberId: null, startAt: new Date(Date.now() + 20 * 86_400_000), endAt: new Date(Date.now() + 21 * 86_400_000), createdByUserId: uid.dueno },
  });

  c1 = (await prisma.barberClient.create({ data: { barbershopId: shopA, name: "Cliente Uno", phone: "5511110001", preferences: { favoriteBarberId: beto, raya: "izquierda" } } })).id;
  c2 = (await prisma.barberClient.create({ data: { barbershopId: shopA, name: "Cliente Dos", phone: "5511110002", preferences: { favoriteBarberId: lalo } } })).id;

  const inicio = barberTzLocalToUtc(MANANA, 12, 0, TZ);
  citaFutura = (await prisma.barberAppointment.create({
    data: {
      barbershopId: shopA, barberId: beto, clientId: c1, clientName: "Cliente Uno", clientPhone: "5511110001",
      startAt: inicio, endAt: new Date(inicio.getTime() + 30 * 60_000), status: "CONFIRMED", source: "PANEL",
      services: { create: [{ serviceId: corte, priceAtBooking: 200 }] },
    },
  })).id;
  const ayer = new Date(Date.now() - 2 * 86_400_000);
  citaPasada = (await prisma.barberAppointment.create({
    data: {
      barbershopId: shopA, barberId: beto, clientId: c1, clientName: "Cliente Uno", clientPhone: "5511110001",
      startAt: ayer, endAt: new Date(ayer.getTime() + 30 * 60_000), status: "DONE", source: "PANEL",
      services: { create: [{ serviceId: corte, priceAtBooking: 200 }] },
    },
  })).id;
  venta = (await prisma.barberSale.create({
    data: { barbershopId: shopA, barberId: beto, clientId: c1, appointmentId: citaPasada, subtotal: 200, total: 200, soldByUserId: uid.dueno },
  })).id;
  await prisma.barberCommissionEntry.create({
    data: { barbershopId: shopA, barberId: beto, saleId: venta, appointmentId: citaPasada, base: 200, pct: 50, amount: 100, periodKey: MANANA.slice(0, 7) },
  });
  walkIn = (await prisma.barberWalkIn.create({ data: { barbershopId: shopA, clientName: "Sin cita", barberId: beto, position: 1 } })).id;

  // Tablas de SQL a mano (las crea sql/barber_*.sql en la base local).
  // Pago de comisión en caja y un adelanto que ESE pago descontó (settledAt = hora del pago).
  await ex(`INSERT INTO "barber_cash_movements" ("id","barbershopId","type","method","amount","barberId","payoutKind","periodKey","createdByUserId","createdAt") VALUES ($1,$2,'BARBER_PAYOUT','CASH',100,$3,'COMMISSION',$4,$5,$6)`, `${RUN}-mov`, shopA, beto, MANANA.slice(0, 7), uid.dueno, HORA_PAGO);
  await ex(`INSERT INTO "barber_cash_movements" ("id","barbershopId","type","method","amount","barberId","payoutKind","periodKey","createdByUserId","createdAt","settledAt") VALUES ($1,$2,'BARBER_PAYOUT','CASH',50,$3,'ADVANCE',$4,$5,$6,$7)`, `${RUN}-adel`, shopA, beto, MANANA.slice(0, 7), uid.dueno, new Date(HORA_PAGO.getTime() - 86_400_000), HORA_PAGO);
  await ex(`INSERT INTO "barber_salary_payments" ("id","barbershopId","barberId","periodKey","amount","salaryAmount","salaryPeriod") VALUES ($1,$2,$3,'2026-10',3000,3000,'MONTHLY')`, `${RUN}-sal`, shopA, beto);
  // «Por cobrar»: el barbero en la columna Y en el JSON; otra con el id SOLO en el JSON (r1 m5).
  await ex(`INSERT INTO "barber_sale_drafts" ("id","barbershopId","barberId","payload","createdByUserId") VALUES ($1,$2,$3,$4::jsonb,$5)`, `${RUN}-dr`, shopA, beto, JSON.stringify({ barberId: beto, items: [{ kind: "service", id: corte, qty: 1 }], notas: "x" }), uid.dueno);
  await ex(`INSERT INTO "barber_sale_drafts" ("id","barbershopId","barberId","payload","createdByUserId") VALUES ($1,$2,NULL,$3::jsonb,$4)`, `${RUN}-dr2`, shopA, JSON.stringify({ barberId: beto, items: [] }), uid.dueno);
  await ex(`INSERT INTO "barber_sale_drafts" ("id","barbershopId","barberId","payload","createdByUserId") VALUES ($1,$2,$3,$4::jsonb,$5)`, `${RUN}-dr3`, shopA, lalo, JSON.stringify({ barberId: lalo, items: [] }), uid.dueno);
  await ex(`INSERT INTO "barber_waitlist" ("id","barbershopId","clientName","clientPhone","date","durationMin","source","token","barberId") VALUES ($1,$2,'Espera','5511110009',$3,30,'PANEL',$4,$5)`, `${RUN}-wl`, shopA, MANANA, `${RUN}-tok`, beto);
  await ex(`INSERT INTO "barber_reschedule_requests" ("id","barbershopId","appointmentId","fromStartAt","toStartAt","toEndAt","barberId") VALUES ($1,$2,$3,now(),now() + interval '1 day',now() + interval '1 day 30 minutes',$4)`, `${RUN}-rr`, shopA, citaFutura, beto);
  await ex(`INSERT INTO "barber_service_barber_prices" ("id","barbershopId","serviceId","barberId","price","durationMin") VALUES ($1,$2,$3,$4,250,45)`, `${RUN}-pr`, shopA, corte, beto);
  await ex(`INSERT INTO "barber_time_punches" ("id","barbershopId","barberId","kind","at") VALUES ($1,$2,$3,'IN',now())`, `${RUN}-pu`, shopA, beto);
  await ex(`INSERT INTO "barber_time_punch_edits" ("id","barbershopId","punchId","barberId","action","note") VALUES ($1,$2,$3,$4,'ADD','a mano')`, `${RUN}-pe`, shopA, `${RUN}-pu`, beto);
  // Google conectado (tokens en claro: decryptField los deja pasar) con un evento de la cita
  // FUTURA (g-1, se quita de su calendario) y otro de la PASADA (g-0, se queda) — r1 m4.
  await ex(`INSERT INTO "barber_google_calendar_accounts" ("barber_id","barbershop_id","access_token","refresh_token","token_expires_at") VALUES ($1,$2,'acceso-prueba','refresco-prueba',now() + interval '1 hour')`, beto, shopA);
  await ex(`INSERT INTO "barber_google_calendar_events" ("appointment_id","barbershop_id","barber_id","google_event_id") VALUES ($1,$2,$3,'g-1')`, citaFutura, shopA, beto);
  await ex(`INSERT INTO "barber_google_calendar_events" ("appointment_id","barbershop_id","barber_id","google_event_id") VALUES ($1,$2,$3,'g-0')`, citaPasada, shopA, beto);

  // r1 m5 / m6: barberos sin dinero y un Encargado que NO puede tocar comisiones.
  memo = (await prisma.barber.create({ data: { barbershopId: shopA, name: "Memo", commissionType: "COMMISSION", commissionPct: pct } })).id;
  nico = (await prisma.barber.create({ data: { barbershopId: shopA, name: "Nico", commissionType: "COMMISSION", commissionPct: pct } })).id;
  await persona(shopA, "encargadoSinComisiones", "MANAGER");
  await prisma.barberUser.update({ where: { id: uid.encargadoSinComisiones }, data: { permissionsOverride: ["barbers.manage"] } });
});

after(async () => {
  if (!HAS_DB) return;
  // Limpieza de lo que esta corrida creó (base local).
  for (const id of [shopA, shopB].filter(Boolean)) {
    await ex(`DELETE FROM "barber_cash_movements" WHERE "barbershopId" = $1`, id);
    await ex(`DELETE FROM "barber_sale_drafts" WHERE "barbershopId" = $1`, id);
    await ex(`DELETE FROM "barber_salary_payments" WHERE "barbershopId" = $1`, id);
    await prisma.barberCommissionEntry.deleteMany({ where: { barbershopId: id } });
    await prisma.barberSale.deleteMany({ where: { barbershopId: id } });
    await prisma.barberTimeOff.deleteMany({ where: { barbershopId: id } });
    await prisma.barberAppointment.deleteMany({ where: { barbershopId: id } });
    await prisma.barberUser.updateMany({ where: { barbershopId: id }, data: { barberId: null } });
  }
  await prisma.barbershop.deleteMany({ where: { id: { in: [shopA, shopB].filter(Boolean) } } }).catch(() => undefined);
  await prisma.$disconnect();
});

test("GET de los conteos: lo que tiene Beto, tal cual", { skip }, async () => {
  const r = await como("dueno", "team/barbers/[id]", "GET", { params: { id: beto } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const imp = (r.body as { impacto: Record<string, unknown> }).impacto as {
    citasProximas: number; citasPasadas: number; clientes: number; ventas: number; comisiones: number; accesos: Array<{ email: string }>;
  };
  assert.equal(imp.citasProximas, 1);
  assert.equal(imp.citasPasadas, 1);
  assert.equal(imp.clientes, 1, "solo Cliente Uno lo tiene como «Su barbero»");
  assert.equal(imp.ventas, 1);
  assert.equal(imp.comisiones, 1);
  assert.equal((imp as unknown as { comisionPendiente: number }).comisionPendiente, 100, "M1: lo que se le debe, con monto");
  assert.deepEqual(imp.accesos.map((a) => a.email), [`${RUN}-beto@test.local`]);
});

test("t1-m4 (28-nov): una visita COMPLETADA o «no llegó» con hora futura NO cuenta como próxima", { skip }, async () => {
  const pepe = (await prisma.barber.create({ data: { barbershopId: shopA, name: "Pepe", commissionType: "COMMISSION", commissionPct: new Prisma.Decimal(50) } })).id;
  const base = barberTzLocalToUtc(MANANA, 15, 0, TZ).getTime();
  const cita = (status: string, h: number) =>
    prisma.barberAppointment.create({
      data: {
        barbershopId: shopA, barberId: pepe, clientName: "Llegó antes", clientPhone: "5511110007",
        startAt: new Date(base + h * 3_600_000), endAt: new Date(base + h * 3_600_000 + 30 * 60_000),
        status: status as never, source: "PANEL",
      },
    });
  await cita("DONE", 0); // cobrada: el cliente llegó antes de su hora
  await cita("NO_SHOW", 1);
  await cita("CANCELLED", 2);
  await cita("IN_PROGRESS", 3);
  await cita("PENDING", 4);
  const r = await como("dueno", "team/barbers/[id]", "GET", { params: { id: pepe } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((r.body as { impacto: { citasProximas: number } }).impacto.citasProximas, 2, "solo la que está en la silla y la pendiente");
  await prisma.barberAppointment.deleteMany({ where: { barberId: pepe } });
  await prisma.barber.delete({ where: { id: pepe } });
});

test("un rol SIN permiso de barberos (Recepción, el propio Barbero) da 403 y no toca nada", { skip }, async () => {
  for (const tag of ["recepcion", "beto"]) {
    const g = await como(tag, "team/barbers/[id]", "GET", { params: { id: beto } });
    assert.equal(g.status, 403, `${tag} GET: ${JSON.stringify(g.body)}`);
    const d = await como(tag, "team/barbers/[id]", "DELETE", { params: { id: beto }, body: { confirmacion: "eliminar" } });
    assert.equal(d.status, 403, `${tag} DELETE: ${JSON.stringify(d.body)}`);
  }
  assert.equal(await prisma.barber.count({ where: { id: beto } }), 1);
  assert.equal(await prisma.barberSchedule.count({ where: { barberId: beto } }), 7);
});

test("sin sesión da 401", { skip }, async () => {
  const d = await como(null, "team/barbers/[id]", "DELETE", { params: { id: beto }, body: { confirmacion: "eliminar" } });
  assert.equal(d.status, 401);
});

test("un barbero de OTRA barbería da 404 (y sigue ahí)", { skip }, async () => {
  const g = await como("dueno", "team/barbers/[id]", "GET", { params: { id: zeta } });
  assert.equal(g.status, 404, JSON.stringify(g.body));
  const d = await como("dueno", "team/barbers/[id]", "DELETE", { params: { id: zeta }, body: { confirmacion: "eliminar" } });
  assert.equal(d.status, 404, JSON.stringify(d.body));
  // Y al revés: el dueño de B no alcanza a Beto.
  const d2 = await como("duenoB", "team/barbers/[id]", "DELETE", { params: { id: beto }, body: { confirmacion: "eliminar" }, sede: shopB });
  assert.equal(d2.status, 404, JSON.stringify(d2.body));
  assert.equal(await prisma.barber.count({ where: { id: { in: [zeta, beto] } } }), 2);
  assert.equal(await prisma.barberSchedule.count({ where: { barberId: zeta } }), 7);
});

test("sin escribir «eliminar» el servidor no borra (400)", { skip }, async () => {
  for (const confirmacion of [undefined, "", "borrar", "eliminar barbero"]) {
    const d = await como("dueno", "team/barbers/[id]", "DELETE", { params: { id: beto }, body: { confirmacion } });
    assert.equal(d.status, 400, `${JSON.stringify(confirmacion)}: ${JSON.stringify(d.body)}`);
  }
  assert.equal(await prisma.barber.count({ where: { id: beto } }), 1);
});

test("r1 m6: con comisiones o sueldos, un Encargado sin permiso de comisiones NO puede (403) y no se toca nada", { skip }, async () => {
  const g = await como("encargadoSinComisiones", "team/barbers/[id]", "GET", { params: { id: beto } });
  assert.equal(g.status, 200, JSON.stringify(g.body));
  const imp = (g.body as { impacto: { sueldos: number; requierePermisoComisiones: boolean; puedeComisiones: boolean } }).impacto;
  assert.equal(imp.sueldos, 1);
  assert.equal(imp.requierePermisoComisiones, true);
  assert.equal(imp.puedeComisiones, false, "el diálogo no le activa el botón final");
  const d = await como("encargadoSinComisiones", "team/barbers/[id]", "DELETE", { params: { id: beto }, body: { confirmacion: "eliminar" } });
  assert.equal(d.status, 403, JSON.stringify(d.body));
  assert.match((d.body as { error: string }).error, /Administrar comisiones/);
  assert.equal(await prisma.barber.count({ where: { id: beto } }), 1);
  assert.equal(await prisma.barberCommissionEntry.count({ where: { barberId: beto } }), 1);
  // Ni siquiera se habló con Google (eso no se deshace).
  assert.ok(!fetchExternos.some((u) => u.includes("googleapis")), fetchExternos.join(" | "));
  // El Encargado completo (con comisiones) sí lo ve permitido.
  const g2 = await como("encargado", "team/barbers/[id]", "GET", { params: { id: beto } });
  assert.equal((g2.body as { impacto: { puedeComisiones: boolean } }).impacto.puedeComisiones, true);
});

test("r1 m6: a un barbero SIN comisiones ni sueldos lo puede eliminar quien solo tiene barbers.manage", { skip }, async () => {
  const g = await como("encargadoSinComisiones", "team/barbers/[id]", "GET", { params: { id: nico } });
  assert.equal((g.body as { impacto: { requierePermisoComisiones: boolean } }).impacto.requierePermisoComisiones, false);
  const d = await como("encargadoSinComisiones", "team/barbers/[id]", "DELETE", { params: { id: nico }, body: { confirmacion: "eliminar" } });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(await prisma.barber.count({ where: { id: nico } }), 0);
});

test("r1 m5: una nota «Por cobrar» que se guarda MIENTRAS se elimina al barbero espera y no queda con el id muerto", { skip }, async () => {
  let guardada: Promise<Resp> | null = null;
  let termino = false;
  await prisma.$transaction(
    async (tx) => {
      // Lo mismo que hace eliminarBarbero: la fila del barbero FOR UPDATE.
      await tx.$queryRawUnsafe(`SELECT "id" FROM "barber_barbers" WHERE "id" = $1 FOR UPDATE`, memo);
      guardada = como("dueno", "sales/drafts", "POST", {
        body: { payload: { barberId: memo, items: [{ kind: "service", id: corte, qty: 1 }] } },
      }).finally(() => {
        termino = true;
      });
      await new Promise((r) => setTimeout(r, 600));
      assert.equal(termino, false, "el guardado espera al candado (FOR KEY SHARE)");
      await tx.$executeRawUnsafe(`DELETE FROM "barber_barbers" WHERE "id" = $1`, memo);
    },
    { timeout: 15000 },
  );
  const r = await guardada!;
  assert.equal(r.status, 404, `al soltarse el candado el barbero ya no existe: ${JSON.stringify(r.body)}`);
  assert.equal(
    await n(`SELECT COUNT(*)::int AS n FROM "barber_sale_drafts" WHERE "barberId" = $1 OR "payload"->>'barberId' = $1`, memo),
    0,
    "ninguna nota apunta al id muerto",
  );
  // Y con el barbero vivo se guarda como siempre.
  const ok = await como("dueno", "sales/drafts", "POST", { body: { payload: { barberId: lalo, items: [{ kind: "service", id: corte, qty: 1 }] } } });
  assert.ok(ok.status === 200 || ok.status === 201, JSON.stringify(ok.body));
});

test("ELIMINAR: citas, clientes, ventas, caja, comisiones y sueldos quedan con barberId null; horario y días libres se borran", { skip }, async () => {
  const d = await como("dueno", "team/barbers/[id]", "DELETE", { params: { id: beto }, body: { confirmacion: "  Eliminar " } });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(await prisma.barber.count({ where: { id: beto } }), 0, "la ficha ya no existe");

  // ── NO se borra: se desenlaza ──
  const citas = await prisma.barberAppointment.findMany({ where: { id: { in: [citaFutura, citaPasada] } }, include: { services: true } });
  assert.equal(citas.length, 2, "las dos citas siguen");
  for (const c of citas) {
    assert.equal(c.barberId, null, `cita ${c.id} sin barbero`);
    assert.equal(c.clientId, c1, "y con su cliente");
    assert.equal(c.services.length, 1, "con sus servicios");
  }
  assert.equal(citas.find((c) => c.id === citaPasada)!.status, "DONE", "el estado no cambia");

  const clientes = await prisma.barberClient.findMany({ where: { id: { in: [c1, c2] } } });
  assert.equal(clientes.length, 2, "los clientes siguen");
  const p1 = clientes.find((c) => c.id === c1)!.preferences as Record<string, unknown>;
  assert.equal(p1.favoriteBarberId, undefined, "Cliente Uno ya no apunta a un id muerto");
  assert.equal(p1.raya, "izquierda", "el resto de sus preferencias se queda");
  assert.equal((clientes.find((c) => c.id === c2)!.preferences as Record<string, unknown>).favoriteBarberId, lalo, "Cliente Dos sigue con Lalo");

  const v = await prisma.barberSale.findUnique({ where: { id: venta } });
  assert.ok(v, "la venta sigue");
  assert.equal(v!.barberId, null);
  assert.equal(Number(v!.total), 200, "con su dinero");
  assert.equal((await prisma.barberWalkIn.findUnique({ where: { id: walkIn } }))!.barberId, null);
  const u = await prisma.barberUser.findUnique({ where: { id: uid.beto } });
  assert.ok(u, "su cuenta del panel NO se borra");
  assert.equal(u!.barberId, null, "solo se desenlaza");
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_cash_movements" WHERE "id" = $1 AND "barberId" IS NULL AND "deletedBarberId" = $2 AND "voidedAt" IS NULL`, `${RUN}-mov`, beto), 1, "el pago en caja sigue, marcado con su foto");
  // M1: su dinero se queda, sin barbero y con su monto.
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_commission_entries" WHERE "barberId" IS NULL AND "deletedBarberId" = $1 AND "amount" = 100`, beto), 1, "su comisión sigue");
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_salary_payments" WHERE "id" = $1 AND "barberId" IS NULL AND "deletedBarberId" = $2 AND "amount" = 3000`, `${RUN}-sal`, beto), 1, "su sueldo pagado sigue");
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_deleted_barbers" WHERE "id" = $1 AND "barbershopId" = $2`, beto, shopA), 1, "su foto");
  // «Por cobrar» (r1 m5): fuera de la columna Y del JSON; lo demás del JSON se queda; la de Lalo, intacta.
  const drafts = (await prisma.$queryRawUnsafe(
    `SELECT "id", "barberId", "payload" FROM "barber_sale_drafts" WHERE "id" = ANY($1::text[]) ORDER BY "id"`,
    [`${RUN}-dr`, `${RUN}-dr2`, `${RUN}-dr3`],
  )) as Array<{ id: string; barberId: string | null; payload: Record<string, unknown> }>;
  const dr = Object.fromEntries(drafts.map((x) => [x.id.slice(RUN.length + 1), x]));
  assert.equal(dr.dr.barberId, null);
  assert.equal(dr.dr.payload.barberId, null, "payload.barberId en null");
  assert.equal((dr.dr.payload.items as unknown[]).length, 1, "las líneas de la nota se quedan");
  assert.equal(dr.dr.payload.notas, "x");
  assert.equal(dr.dr2.payload.barberId, null, "también la que solo lo tenía en el JSON");
  assert.equal(dr.dr3.barberId, lalo);
  assert.equal(dr.dr3.payload.barberId, lalo);

  // Google (r1 m4): se quitó de SU calendario la cita FUTURA (g-1), no la pasada (g-0), y se
  // revocó el acceso. El arnés corta toda red (falla), y aun así se eliminó: Google no estorba.
  const g1 = fetchExternos.filter((u) => u.startsWith("https://www.googleapis.com/calendar/v3/calendars/primary/events/g-1"));
  assert.equal(g1.length, 1, fetchExternos.join(" | "));
  assert.ok(!fetchExternos.some((u) => u.includes("/events/g-0")), "la cita pasada se queda en su calendario");
  assert.ok(fetchExternos.includes("https://oauth2.googleapis.com/revoke"), "se revocó el acceso");
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_waitlist" WHERE "id" = $1 AND "barberId" IS NULL`, `${RUN}-wl`), 1);
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_reschedule_requests" WHERE "id" = $1 AND "barberId" IS NULL`, `${RUN}-rr`), 1);

  // ── SÍ se borra: lo que solo era suyo ──
  assert.equal(await prisma.barberSchedule.count({ where: { barberId: beto } }), 0, "horario");
  assert.equal(await prisma.barberTimeOff.count({ where: { barberId: beto } }), 0, "días libres");
  for (const [tabla, col] of [
    ["barber_service_barber_prices", "barberId"],
    ["barber_time_punches", "barberId"],
    ["barber_time_punch_edits", "barberId"],
    ["barber_google_calendar_accounts", "barber_id"],
    ["barber_google_calendar_events", "barber_id"],
  ]) {
    assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "${tabla}" WHERE "${col}" = $1`, beto), 0, tabla);
  }

  // ── Lo de los demás, intacto ──
  assert.equal(await prisma.barberSchedule.count({ where: { barberId: lalo } }), 7, "el horario de Lalo");
  assert.equal(await prisma.barberSchedule.count({ where: { barberId: zeta } }), 7, "el de la otra barbería");
  assert.equal(await prisma.barberTimeOff.count({ where: { barbershopId: shopA, barberId: null } }), 1, "el cierre de toda la barbería");
  assert.equal(await prisma.barber.count({ where: { id: { in: [lalo, zeta] } } }), 2);

  // Ya no existe: otra vez da 404.
  const otra = await como("dueno", "team/barbers/[id]", "DELETE", { params: { id: beto }, body: { confirmacion: "eliminar" } });
  assert.equal(otra.status, 404);
});

test("Agenda: la cita sin barbero llega a la vista y se puede reasignar", { skip }, async () => {
  const g = await como("dueno", "appointments", "GET", { query: `branchId=${shopA}&date=${MANANA}&days=1` });
  assert.equal(g.status, 200, JSON.stringify(g.body));
  const body = g.body as { appointments: BarberAppointmentDTO[]; barbers: Array<{ id: string }> };
  assert.ok(!body.barbers.some((b) => b.id === beto), "Beto ya no sale como columna");
  const tira = citasSinBarbero(body.appointments, null);
  assert.deepEqual(tira.map((c) => c.id), [citaFutura], "la cita de mañana sale en «Sin barbero»");

  const p = await como("dueno", "appointments/[id]", "PATCH", { params: { id: citaFutura }, body: { barberId: lalo } });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal((await prisma.barberAppointment.findUnique({ where: { id: citaFutura } }))!.barberId, lalo, "ya es de Lalo");
  // La dejamos otra vez sin barbero para las pruebas que siguen.
  await prisma.barberAppointment.update({ where: { id: citaFutura }, data: { barberId: null } });
});

test("disponibilidad pública: el barbero eliminado da 404 claro (no 500) y «cualquiera» sigue dando horas", { skip }, async () => {
  const mod = await import(path.join(API, "public/booking/[slug]/slots/route.ts"));
  const slug = `${RUN}-a`;
  const conBeto = await llamar(mod.GET, { url: `http://localhost/api/barber/public/booking/${slug}/slots?servicios=${corte}&barbero=${beto}&fecha=${addIsoDays(MANANA, 1)}`, params: { slug } });
  assert.equal(conBeto.status, 404, JSON.stringify(conBeto.body));
  const cualquiera = await llamar(mod.GET, { url: `http://localhost/api/barber/public/booking/${slug}/slots?servicios=${corte}&barbero=any&fecha=${addIsoDays(MANANA, 1)}`, params: { slug } });
  assert.equal(cualquiera.status, 200, JSON.stringify(cualquiera.body));
  assert.ok(((cualquiera.body as { slots: unknown[] }).slots ?? []).length > 0, "Lalo sigue teniendo horas");
  const dias = await llamar(mod.GET, { url: `http://localhost/api/barber/public/booking/${slug}/slots?servicios=${corte}&modo=dias&dias=7`, params: { slug } });
  assert.equal(dias.status, 200, JSON.stringify(dias.body));
});

test("reportes, caja, comisiones, ventas, walk-ins, espera y la ficha del cliente responden sin tronar", { skip }, async () => {
  const mes = MANANA.slice(0, 7);
  const casos: Array<[string, string]> = [
    ["stats/reports", `branchId=${shopA}`],
    ["commissions", `period=${mes}`],
    ["sales", `branchId=${shopA}`],
    ["walkins", `branchId=${shopA}`],
    ["waitlist", `branchId=${shopA}&date=${MANANA}`],
    ["cash-sessions", `branchId=${shopA}`],
    ["clients/[id]", ""],
  ];
  for (const [rel, query] of casos) {
    const r = await como("dueno", rel, "GET", { query, params: rel === "clients/[id]" ? { id: c1 } : undefined });
    assert.equal(r.status, 200, `${rel}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  }
  // La ficha del cliente lista la visita con su barbero en null.
  const ficha = await como("dueno", "clients/[id]", "GET", { params: { id: c1 } });
  assert.equal(ficha.status, 200, JSON.stringify(ficha.body).slice(0, 300));
  assert.ok(JSON.stringify(ficha.body).includes(citaPasada), "la visita pasada sigue en su historial");
});

test("Caja: el pago de comisión del barbero eliminado se puede anular (y deshace el pago, como con uno vivo)", { skip }, async () => {
  const r = await como("dueno", "cash-movements/[id]/void", "POST", { params: { id: `${RUN}-mov` }, body: { reason: "prueba" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_cash_movements" WHERE "id" = $1 AND "voidedAt" IS NOT NULL`, `${RUN}-mov`), 1, "quedó anulado");
  // r1 m1: el adelanto que ese pago había descontado vuelve a quedar sin descontar…
  assert.equal(await n(`SELECT COUNT(*)::int AS n FROM "barber_cash_movements" WHERE "id" = $1 AND "settledAt" IS NULL`, `${RUN}-adel`), 1, "adelanto sin descontar");
  // …y por lo tanto también se puede anular (antes: 409 ADVANCE_SETTLED para siempre).
  const a = await como("dueno", "cash-movements/[id]/void", "POST", { params: { id: `${RUN}-adel` }, body: { reason: "prueba" } });
  assert.equal(a.status, 200, JSON.stringify(a.body));
});

test("a la red solo se intentó ir a Google (y el arnés lo cortó)", () => {
  for (const u of fetchExternos) {
    assert.ok(u.startsWith("https://www.googleapis.com/") || u.startsWith("https://oauth2.googleapis.com/"), u);
  }
});
