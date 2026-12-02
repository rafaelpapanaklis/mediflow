/**
 * Reagendar desde «Mi cuenta» (ws6-t4) — reglas puras + contrato del motor.
 *
 *   npx tsx --test src/lib/barber/__tests__/reagendar.test.ts
 *
 * Qué fija:
 *   · la regla de las 2 h es la MISMA que cancelar;
 *   · automática → se mueve; manual → queda como solicitud;
 *   · el horario nuevo sigue las reglas de la reserva (no pasado, 30 min de
 *     colchón hoy, 60 días, no la misma hora);
 *   · choques de horario: la propia cita no estorba al moverla, otra sí;
 *   · la nota de la cita conserva lo que escribió el personal;
 *   · el movimiento usa el MISMO candado que la reserva pública y no pisa una
 *     cita que alguien movió en medio.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  RESCHEDULE_NOTE_LINES_MAX,
  appendRescheduleNote,
  canClientReschedule,
  rescheduleModeFor,
  rescheduleNoteText,
  rescheduleTargetError,
  shortWhen,
} from "../reagendar-core";
import { canClientCancel } from "../portal-core";
import { barberTzLocalToUtc, computeFreeBarbersForDay, type AvailabilityData } from "../booking-core";
import { isBarberUnacceptedRequest } from "../whatsapp-core";

const TZ = "America/Mexico_City";
const H = 3_600_000;

// ── La regla de las horas (las de la barbería; aquí 2) ──────────────────

test("con 2 h: se puede cambiar hasta 2 h antes, igual que cancelar", () => {
  const now = new Date("2026-11-20T15:00:00Z");
  const en3h = new Date(now.getTime() + 3 * H);
  const en2h = new Date(now.getTime() + 2 * H);
  const en1h = new Date(now.getTime() + 1 * H);
  for (const [cuando, esperado] of [[en3h, true], [en2h, false], [en1h, false]] as const) {
    assert.equal(canClientReschedule("CONFIRMED", cuando, now, 2), esperado);
    assert.equal(canClientReschedule("CONFIRMED", cuando, now, 2), canClientCancel("CONFIRMED", cuando, now, 2));
  }
  assert.equal(canClientReschedule("PENDING", en3h, now, 2), true);
  // Con 0 (el defecto): también a 1 h.
  assert.equal(canClientReschedule("CONFIRMED", en1h, now, 0), true);
});

test("solo citas vivas: ni en silla, ni terminada, ni cancelada, ni no-llegó", () => {
  const now = new Date("2026-11-20T15:00:00Z");
  const luego = new Date(now.getTime() + 24 * H);
  for (const s of ["IN_PROGRESS", "DONE", "CANCELLED", "NO_SHOW"] as const) {
    assert.equal(canClientReschedule(s, luego, now, 0), false, s);
  }
});

test("automática → se mueve; manual → solicitud", () => {
  assert.equal(rescheduleModeFor("auto"), "move");
  assert.equal(rescheduleModeFor("manual"), "request");
});

test("una solicitud de reserva aún sin aceptar se mueve (sigue por aprobar); una cita firme con política manual, no", () => {
  const src = readFileSync(join(__dirname, "..", "reagendar.ts"), "utf8");
  assert.match(src, /isBarberUnacceptedRequest\(appt\)\s*\?\s*"move"\s*:\s*rescheduleModeFor\(/);
  assert.equal(isBarberUnacceptedRequest({ status: "PENDING", source: "PUBLIC" }), true);
  assert.equal(isBarberUnacceptedRequest({ status: "PENDING", source: "WHATSAPP" }), true);
  assert.equal(isBarberUnacceptedRequest({ status: "CONFIRMED", source: "PUBLIC" }), false);
  assert.equal(isBarberUnacceptedRequest({ status: "PENDING", source: "PANEL" }), false);
});

// ── El horario nuevo ────────────────────────────────────────────────────

test("el horario nuevo sigue las reglas de la reserva", () => {
  const base = { todayISO: "2026-11-20", nowMinutes: 10 * 60, current: "2026-11-21 10:00" };
  assert.equal(rescheduleTargetError({ ...base, dateISO: "2026-11-22", time: "12:30" }), null);
  assert.equal(rescheduleTargetError({ ...base, dateISO: "2026-02-30", time: "12:30" }), "badRequest");
  assert.equal(rescheduleTargetError({ ...base, dateISO: "2026-11-22", time: "25:00" }), "badRequest");
  assert.equal(rescheduleTargetError({ ...base, dateISO: 20261122, time: "12:30" }), "badRequest");
  assert.equal(rescheduleTargetError({ ...base, dateISO: "2026-11-19", time: "12:30" }), "pastDate");
  // Hoy, con 30 min de colchón: 10:30 no, 10:45 sí.
  assert.equal(rescheduleTargetError({ ...base, dateISO: "2026-11-20", time: "10:30" }), "pastDate");
  assert.equal(rescheduleTargetError({ ...base, dateISO: "2026-11-20", time: "10:45" }), null);
  assert.equal(rescheduleTargetError({ ...base, dateISO: "2027-01-20", time: "12:30" }), "tooFar");
  assert.equal(rescheduleTargetError({ ...base, dateISO: "2026-11-21", time: "10:00" }), "same");
});

// ── Choques de horario ──────────────────────────────────────────────────

const DIA = "2026-11-21"; // sábado
function memoConCitas(citas: Array<[number, number]>): AvailabilityData {
  return {
    barberIds: ["memo"],
    schedules: [{ barberId: "memo", dayOfWeek: 6, startMinute: 9 * 60, endMinute: 14 * 60 }],
    busyByBarber: new Map([
      [
        "memo",
        citas.map(([a, b]) => ({
          startMs: barberTzLocalToUtc(DIA, Math.floor(a / 60), a % 60, TZ).getTime(),
          endMs: barberTzLocalToUtc(DIA, Math.floor(b / 60), b % 60, TZ).getTime(),
        })),
      ],
    ]),
  };
}
const ANTES = new Date("2026-11-19T12:00:00Z");
const libre = (data: AvailabilityData, hhmm: string) =>
  computeFreeBarbersForDay(data, DIA, 60, TZ, ANTES).has(hhmm);

test("moverla media hora: con la propia cita contada se ve ocupada; sin ella (excludeAppointmentId), libre", () => {
  // La cita que se mueve es 10:00–11:00.
  assert.equal(libre(memoConCitas([[600, 660]]), "10:30"), false, "la propia cita estorbaría");
  assert.equal(libre(memoConCitas([]), "10:30"), true, "sin contarla, el hueco existe");
});

test("otra cita sí estorba: no se puede mover encima de otro cliente", () => {
  // Se mueve la de 10:00 (excluida); otro cliente tiene 11:00–12:00.
  const data = memoConCitas([[660, 720]]);
  assert.equal(libre(data, "10:30"), false, "10:30–11:30 pisa la de las 11");
  assert.equal(libre(data, "10:00"), true);
  assert.equal(libre(data, "12:00"), true);
});

test("el motor descuenta SOLO la cita que se mueve (excludeAppointmentId en la consulta de citas)", () => {
  const src = readFileSync(join(__dirname, "..", "booking.ts"), "utf8");
  assert.match(src, /excludeAppointmentId \? \{ id: \{ not: args\.excludeAppointmentId \} \} : \{\}/);
});

test("mover usa el MISMO candado que la reserva pública y no pisa una cita movida en medio", () => {
  const reagendar = readFileSync(join(__dirname, "..", "reagendar.ts"), "utf8");
  const booking = readFileSync(join(__dirname, "..", "booking.ts"), "utf8");
  assert.match(booking, /advisoryLockKey\(`barber:booking:\$\{shop\.id\}:\$\{dateISO\}`\)/);
  assert.match(reagendar, /advisoryLockKey\(`barber:booking:\$\{shop\.id\}:\$\{dateISO\}`\)/);
  // El UPDATE va condicionado a que siga viva y EN SU HORA DE ANTES.
  assert.match(reagendar, /status: \{ in: \["PENDING", "CONFIRMED"\] \},\s*startAt: appt\.startAt,/);
  // Y los recordatorios encolados con la hora vieja se invalidan.
  assert.match(reagendar, /reminderInvalidationData\("MOVED"\)/);
});

// ── La nota en la cita ──────────────────────────────────────────────────

test("la nota conserva lo del personal y guarda solo las últimas líneas del cliente", () => {
  const t0 = new Date("2026-11-20T15:00:00Z");
  let notes: string | null = "Trae su propia navaja.\nAlérgico a la loción X.";
  for (let i = 0; i < 5; i++) {
    notes = appendRescheduleNote(notes, rescheduleNoteText("moved", `sáb ${i}`, `dom ${i}`), new Date(t0.getTime() + i * 60_000));
  }
  const lines = (notes ?? "").split("\n");
  assert.equal(lines[0], "Trae su propia navaja.");
  assert.equal(lines[1], "Alérgico a la loción X.");
  assert.equal(lines.length, 2 + RESCHEDULE_NOTE_LINES_MAX);
  assert.match(lines[lines.length - 1], /El cliente movió su cita del sáb 4 al dom 4 desde «Mi cuenta»\./);
});

test("reconoce también la línea vieja «pidió reagendar» como del cliente", () => {
  const vieja = "[2026-11-01 10:00] El cliente pidió reagendar: el jueves mejor";
  const out = appendRescheduleNote(`Nota del personal\n${vieja}`, rescheduleNoteText("requested", "a", "b"), new Date("2026-11-20T15:00:00Z"));
  const lines = out.split("\n");
  assert.equal(lines[0], "Nota del personal");
  assert.equal(lines[1], vieja);
  assert.match(lines[2], /pidió cambiar su cita del a al b .*por aprobar en Solicitudes/);
});

test("un texto con saltos no puede fabricar una línea del personal", () => {
  const out = appendRescheduleNote(null, "uno\nNota falsa del personal", new Date("2026-11-20T15:00:00Z"));
  assert.equal(out.split("\n").length, 1);
});

test("la fecha corta sale en la hora de la barbería", () => {
  const at = barberTzLocalToUtc(DIA, 17, 30, TZ);
  assert.match(shortWhen(at, TZ), /^sáb 21 (de )?nov 17:30$/);
});
