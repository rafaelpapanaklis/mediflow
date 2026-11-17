// Checador (ws6-t5 · idea 26): turnos, horas, retardos, zona y permisos. Puro.
//   npx tsx --test src/lib/barber/__tests__/checador.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  buildReport,
  isDayKey,
  lastLivePunch,
  lateMinutes,
  localParts,
  localToUtc,
  nextKind,
  parseHHMM,
  parseTolerance,
  scheduledStart,
  shiftsOf,
  weekStartOf,
  type PunchLike,
} from "../checador-core";
import { canOpenTimeclock, timeclockAccess, BARBER_NO_PERMISSIONS } from "../permissions";

const TZ = "America/Mexico_City"; // UTC−6 todo el año (sin horario de verano)
const at = (day: string, hhmm: string) => localToUtc(day, parseHHMM(hhmm)!, TZ);
let n = 0;
const p = (barberId: string, kind: "IN" | "OUT", day: string, hhmm: string, voided = false): PunchLike => ({
  id: `p${++n}`,
  barberId,
  kind,
  at: at(day, hhmm),
  voidedAt: voided ? new Date() : null,
});

test("zona: 09:00 en CDMX = 15:00 UTC, y de regreso", () => {
  const d = localToUtc("2026-11-17", 9 * 60, TZ);
  assert.equal(d.toISOString(), "2026-11-17T15:00:00.000Z");
  assert.deepEqual(localParts(d, TZ), { day: "2026-11-17", minute: 540, dow: 2 });
  // 23:30 locales ya es el día siguiente en UTC, pero el día local no cambia.
  assert.equal(localParts(localToUtc("2026-11-17", 23 * 60 + 30, TZ), TZ).day, "2026-11-17");
});

test("semana de lunes a domingo; días y horas válidas", () => {
  assert.equal(weekStartOf("2026-11-17"), "2026-11-16"); // martes → lunes
  assert.equal(weekStartOf("2026-11-22"), "2026-11-16"); // domingo → lunes anterior
  assert.equal(weekStartOf("2026-11-16"), "2026-11-16");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(isDayKey("2026-02-30"), false);
  assert.equal(isDayKey("2026-02-28"), true);
  assert.equal(parseHHMM("9:05"), 545);
  assert.equal(parseHHMM("24:00"), null);
  assert.equal(parseHHMM("aa"), null);
});

test("qué marca toca: salida solo con entrada viva de hace menos de 16 h", () => {
  const now = at("2026-11-17", "18:00");
  assert.equal(nextKind(null, now), "IN");
  assert.equal(nextKind({ kind: "IN", at: at("2026-11-17", "09:00") }, now), "OUT");
  assert.equal(nextKind({ kind: "OUT", at: at("2026-11-17", "17:00") }, now), "IN");
  // Entrada de ayer en la mañana (más de 16 h): se olvidó la salida; hoy toca entrada.
  assert.equal(nextKind({ kind: "IN", at: at("2026-11-16", "09:00") }, now), "IN");
  // Una anulada no cuenta como la última.
  const last = lastLivePunch([p("b", "IN", "2026-11-17", "09:00"), p("b", "OUT", "2026-11-17", "10:00", true)]);
  assert.equal(last?.kind, "IN");
});

test("turnos: horas por pares; turno partido; incompletos no suman", () => {
  const now = at("2026-11-17", "22:00");
  const s = shiftsOf(
    [
      p("b", "IN", "2026-11-17", "09:00"),
      p("b", "OUT", "2026-11-17", "14:00"),
      p("b", "IN", "2026-11-17", "15:00"),
      p("b", "OUT", "2026-11-17", "19:30"),
    ],
    TZ,
    now,
  );
  assert.equal(s.length, 2);
  assert.equal(s[0].minutes + s[1].minutes, 5 * 60 + 270);

  const inc = shiftsOf([p("b", "IN", "2026-11-16", "09:00"), p("b", "IN", "2026-11-17", "09:00"), p("b", "OUT", "2026-11-17", "18:00")], TZ, now);
  assert.equal(inc.length, 2);
  assert.equal(inc[0].incomplete, true);
  assert.equal(inc[0].minutes, 0);
  assert.equal(inc[1].minutes, 9 * 60);

  const orphan = shiftsOf([p("b", "OUT", "2026-11-17", "18:00")], TZ, now);
  assert.equal(orphan[0].incomplete, true);
  assert.equal(orphan[0].inId, null);

  const open = shiftsOf([p("b", "IN", "2026-11-17", "21:00")], TZ, now);
  assert.equal(open[0].open, true);
  assert.equal(open[0].incomplete, false);
});

test("turno que cruza la medianoche es del día de su entrada", () => {
  const s = shiftsOf([p("b", "IN", "2026-11-17", "20:00"), p("b", "OUT", "2026-11-18", "01:00")], TZ, at("2026-11-18", "12:00"));
  assert.equal(s.length, 1);
  assert.equal(s[0].day, "2026-11-17");
  assert.equal(s[0].minutes, 300);
});

test("retardo: tolerancia 10 min, se cuenta desde el inicio del horario", () => {
  assert.equal(lateMinutes(10 * 60 + 10, 10 * 60, 10), 0);
  assert.equal(lateMinutes(10 * 60 + 11, 10 * 60, 10), 11);
  assert.equal(lateMinutes(9 * 60 + 50, 10 * 60, 10), 0);
  assert.equal(lateMinutes(10 * 60 + 5, 10 * 60, 0), 5);
  // Turno partido: cuenta el bloque más temprano del día.
  const sch = [
    { barberId: "b", dayOfWeek: 2, startMinute: 16 * 60, endMinute: 20 * 60 },
    { barberId: "b", dayOfWeek: 2, startMinute: 10 * 60, endMinute: 14 * 60 },
    { barberId: "b", dayOfWeek: 3, startMinute: 9 * 60, endMinute: 14 * 60, isActive: false },
  ];
  assert.equal(scheduledStart(sch, "b", 2), 600);
  assert.equal(scheduledStart(sch, "b", 3), null);
  assert.equal(scheduledStart(sch, "otro", 2), null);
});

test("tolerancia: enteros de 0 a 120", () => {
  assert.equal(parseTolerance("10"), 10);
  assert.equal(parseTolerance(0), 0);
  assert.equal(parseTolerance("121"), null);
  assert.equal(parseTolerance("5.5"), null);
  assert.equal(parseTolerance(""), null);
  assert.equal(parseTolerance("-1"), null);
});

test("reporte de la semana: horas, retardos, días sin marcar y anuladas fuera", () => {
  const schedules = [
    { barberId: "ana", dayOfWeek: 1, startMinute: 600, endMinute: 1200 }, // lunes 10:00
    { barberId: "ana", dayOfWeek: 2, startMinute: 600, endMinute: 1200 }, // martes 10:00
    { barberId: "ana", dayOfWeek: 3, startMinute: 600, endMinute: 1200 }, // miércoles (futuro)
  ];
  const punches = [
    p("ana", "IN", "2026-11-16", "10:25"), // lunes: 25 min tarde
    p("ana", "OUT", "2026-11-16", "19:00"),
    p("ana", "IN", "2026-11-16", "08:00", true), // anulada: no cuenta
    // martes: no marcó → «sin marcas» (le tocaba)
    p("beto", "IN", "2026-11-17", "11:00"), // Beto sin horario: nunca retardo
    p("beto", "OUT", "2026-11-17", "12:30"),
    p("beto", "IN", "2026-11-09", "11:00"), // semana pasada: fuera
    p("beto", "OUT", "2026-11-09", "12:00"),
  ];
  const r = buildReport({
    barberIds: ["ana", "beto"],
    punches,
    schedules,
    fromDay: "2026-11-16",
    toDay: "2026-11-23",
    tz: TZ,
    toleranceMin: 10,
    now: at("2026-11-17", "20:00"),
  });
  const ana = r.find((w) => w.barberId === "ana")!;
  assert.deepEqual(
    ana.days.map((d) => [d.day, d.firstIn, d.minutes, d.lateMin]),
    [
      ["2026-11-16", 625, 515, 25],
      ["2026-11-17", null, 0, 0],
    ],
  );
  assert.equal(ana.lateCount, 1);
  assert.equal(ana.lateMinutes, 25);
  assert.equal(ana.minutes, 515);
  const beto = r.find((w) => w.barberId === "beto")!;
  assert.equal(beto.days.length, 1);
  assert.equal(beto.minutes, 90);
  assert.equal(beto.lateCount, 0);
});

test("permisos: Barbero solo lo suyo; Recepción marca por otros; corregir solo Dueño/Encargado", () => {
  const barber = timeclockAccess({ role: "BARBER", ownBarberId: "b1" });
  assert.deepEqual(barber, { punchAll: false, ownBarberId: "b1", viewAll: false, correct: false });
  assert.equal(canOpenTimeclock(barber), true);
  // Barbero sin ficha ligada: no tiene «lo suyo».
  assert.equal(timeclockAccess({ role: "BARBER", ownBarberId: null }).ownBarberId, null);

  const recep = timeclockAccess({ role: "RECEPTION", ownBarberId: null });
  assert.deepEqual(recep, { punchAll: true, ownBarberId: null, viewAll: false, correct: false });

  for (const role of ["OWNER", "MANAGER"] as const) {
    const a = timeclockAccess({ role, ownBarberId: null });
    assert.equal(a.viewAll && a.correct && a.punchAll, true, role);
  }
  // Recepción a la que le dieron «Corregir» a mano: ve el reporte pero NO corrige (solo Dueño/Encargado).
  const recepEdit = timeclockAccess({ role: "RECEPTION", permissionsOverride: ["timeclock.edit"], ownBarberId: null });
  assert.equal(recepEdit.correct, false);
  assert.equal(recepEdit.viewAll, true);
  // A quien le apagaron todo: nada.
  const nada = timeclockAccess({ role: "MANAGER", permissionsOverride: [BARBER_NO_PERMISSIONS], ownBarberId: "b9" });
  assert.equal(canOpenTimeclock(nada), false);
});
