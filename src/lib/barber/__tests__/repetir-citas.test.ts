/**
 * Citas que se repiten (idea 11, ws6-t8).
 *
 * Correr:
 *   npx tsx --test src/lib/barber/__tests__/repetir-citas.test.ts
 *
 * Lo que se afirma:
 *  · cada N semanas a la MISMA hora de reloj de la barbería (México sin
 *    horario de verano; Tijuana sí lo tiene y la cita no se corre una hora);
 *  · las fechas que chocan se SALTAN con su motivo (bloqueo, día que no
 *    trabaja, otra visita, ya pasó) y las demás se crean;
 *  · 1–8 semanas y 1–12 veces; fuera de eso, nada;
 *  · «esta y las siguientes» cancela la elegida y las vivas que vienen después.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { shopLocalToUtc } from "../agenda";
import {
  cualesCancelar,
  fechasDeRepeticion,
  leerRepetir,
  planRepeticiones,
} from "../repetir-core";

const MX = "America/Mexico_City";

function local(dateISO: string, hhmm: string, tz = MX): Date {
  const [h, m] = hhmm.split(":").map(Number);
  return shopLocalToUtc(dateISO, h * 60 + m, tz);
}

test("leerRepetir: 1–8 semanas, 1–12 veces", () => {
  assert.deepEqual(leerRepetir({ everyWeeks: 2, times: 12 }), { everyWeeks: 2, times: 12 });
  assert.deepEqual(leerRepetir({ everyWeeks: "8", times: "1" }), { everyWeeks: 8, times: 1 });
  for (const bad of [
    { everyWeeks: 0, times: 3 },
    { everyWeeks: 9, times: 3 },
    { everyWeeks: 2, times: 13 },
    { everyWeeks: 2, times: 0 },
    { everyWeeks: 1.5, times: 3 },
    { everyWeeks: "x", times: 3 },
  ]) {
    assert.equal(leerRepetir(bad), null, JSON.stringify(bad));
  }
});

test("México: cada 2 semanas a la misma hora, con la misma duración", () => {
  // Martes 17 de noviembre de 2026, 17:30 en CDMX (23:30 UTC).
  const start = local("2026-11-17", "17:30");
  assert.equal(start.toISOString(), "2026-11-17T23:30:00.000Z");
  const f = fechasDeRepeticion({ startAt: start, endAt: new Date(start.getTime() + 40 * 60_000), timezone: MX, everyWeeks: 2, times: 3 });
  assert.deepEqual(
    f.map((x) => [x.position, x.dateISO, x.startAt.toISOString(), (x.endAt.getTime() - x.startAt.getTime()) / 60_000]),
    [
      [1, "2026-12-01", "2026-12-01T23:30:00.000Z", 40],
      [2, "2026-12-15", "2026-12-15T23:30:00.000Z", 40],
      [3, "2026-12-29", "2026-12-29T23:30:00.000Z", 40],
    ],
  );
});

test("la noche de año nuevo cruza de año sin correrse de día", () => {
  const start = local("2026-12-22", "23:15");
  const [uno] = fechasDeRepeticion({ startAt: start, endAt: new Date(start.getTime() + 30 * 60_000), timezone: MX, everyWeeks: 2, times: 1 });
  assert.equal(uno.dateISO, "2027-01-05");
  assert.equal(uno.startAt.toISOString(), local("2027-01-05", "23:15").toISOString());
});

test("Tijuana (con horario de verano): la cita se queda a las 10:00 de reloj", () => {
  const TJ = "America/Tijuana";
  // 1 de marzo de 2027 (PST, UTC-8) → 15 de marzo (PDT, UTC-7: el cambio es el 14).
  const start = local("2027-03-01", "10:00", TJ);
  assert.equal(start.toISOString(), "2027-03-01T18:00:00.000Z");
  const [, dos] = fechasDeRepeticion({ startAt: start, endAt: new Date(start.getTime() + 30 * 60_000), timezone: TJ, everyWeeks: 1, times: 2 });
  assert.equal(dos.dateISO, "2027-03-15");
  assert.equal(dos.startAt.toISOString(), "2027-03-15T17:00:00.000Z", "10:00 PDT, no 11:00");
});

test("las que chocan se saltan con su motivo; las demás se crean", () => {
  // Lunes 23-nov-2026, 10:00–10:30 con b1; cada semana, 5 veces.
  const start = local("2026-11-23", "10:00");
  const end = new Date(start.getTime() + 30 * 60_000);
  const schedules = [{ id: "h1", barberId: "b1", dayOfWeek: 1, startMinute: 9 * 60, endMinute: 18 * 60, isActive: true }];
  const plan = planRepeticiones({
    origin: { startAt: start, endAt: end, barberId: "b1" },
    everyWeeks: 1,
    times: 5,
    timezone: MX,
    schedules: schedules as never,
    timeOff: [
      // 7-dic: el barbero de vacaciones todo el día.
      { id: "off1", barberId: "b1", startAt: local("2026-12-07", "00:00").toISOString(), endAt: local("2026-12-08", "00:00").toISOString() },
      // 21-dic: otro barbero de vacaciones (no estorba).
      { id: "off2", barberId: "b2", startAt: local("2026-12-21", "00:00").toISOString(), endAt: local("2026-12-22", "00:00").toISOString() },
    ],
    appointments: [
      // 30-nov: ya tiene a otro cliente a las 10:15 → choca.
      { id: "a1", barberId: "b1", startAt: local("2026-11-30", "10:15").toISOString(), endAt: local("2026-11-30", "10:45").toISOString(), status: "CONFIRMED" },
      // 14-dic: cita CANCELADA a la misma hora → no estorba.
      { id: "a2", barberId: "b1", startAt: local("2026-12-14", "10:00").toISOString(), endAt: local("2026-12-14", "10:30").toISOString(), status: "CANCELLED" },
      // 28-dic: la cita de otro barbero no estorba.
      { id: "a3", barberId: "b2", startAt: local("2026-12-28", "10:00").toISOString(), endAt: local("2026-12-28", "10:30").toISOString(), status: "PENDING" },
      // Termina justo cuando empieza la del 21-dic: medio abierto, no choca.
      { id: "a4", barberId: "b1", startAt: local("2026-12-21", "09:30").toISOString(), endAt: local("2026-12-21", "10:00").toISOString(), status: "PENDING" },
    ],
    now: new Date("2026-11-20T00:00:00Z"),
  });
  assert.deepEqual(plan.crear.map((f) => f.dateISO), ["2026-12-14", "2026-12-21", "2026-12-28"]);
  assert.deepEqual(
    plan.saltar.map((s) => [s.dateISO, s.issue, s.conflictId]),
    [
      ["2026-11-30", "OVERLAP", "a1"],
      ["2026-12-07", "TIME_OFF", "off1"],
    ],
  );
});

test("día que el barbero no trabaja y fechas ya pasadas también se saltan", () => {
  const start = local("2026-11-23", "10:00"); // lunes
  const end = new Date(start.getTime() + 30 * 60_000);
  const plan = planRepeticiones({
    origin: { startAt: start, endAt: end, barberId: "b1" },
    everyWeeks: 1,
    times: 2,
    timezone: MX,
    // Solo trabaja martes: los lunes quedan fuera de su horario.
    schedules: [{ id: "h1", barberId: "b1", dayOfWeek: 2, startMinute: 9 * 60, endMinute: 18 * 60, isActive: true }] as never,
    timeOff: [],
    appointments: [],
    now: new Date("2026-11-20T00:00:00Z"),
  });
  assert.deepEqual(plan.saltar.map((s) => s.issue), ["OUTSIDE_SCHEDULE", "OUTSIDE_SCHEDULE"]);

  const viejo = planRepeticiones({
    origin: { startAt: start, endAt: end, barberId: "b1" },
    everyWeeks: 1,
    times: 2,
    timezone: MX,
    schedules: [],
    timeOff: [],
    appointments: [],
    // «Ahora» es el 1-dic a mediodía: el 30-nov ya pasó, el 7-dic no.
    now: local("2026-12-01", "12:00"),
  });
  assert.deepEqual(viejo.saltar.map((s) => [s.dateISO, s.issue]), [["2026-11-30", "PAST"]]);
  assert.deepEqual(viejo.crear.map((f) => f.dateISO), ["2026-12-07"]);
});

test("«esta y las siguientes»: la elegida y las vivas de después", () => {
  const p = (id: string, d: string, status: string) => ({ appointmentId: id, startAt: local(d, "10:00"), status: status as never });
  const piezas = [
    p("o", "2026-11-23", "DONE"),
    p("r1", "2026-11-30", "CONFIRMED"),
    p("r2", "2026-12-07", "PENDING"),
    p("r3", "2026-12-14", "CANCELLED"),
    p("r4", "2026-12-21", "PENDING"),
  ];
  assert.deepEqual(cualesCancelar(piezas, "r2"), ["r2", "r4"], "no toca r1 (antes) ni r3 (ya cancelada)");
  assert.deepEqual(cualesCancelar(piezas, "o"), ["r1", "r2", "r4"], "la de origen ya completada no se cancela");
  assert.deepEqual(cualesCancelar(piezas, "nada"), []);
});
