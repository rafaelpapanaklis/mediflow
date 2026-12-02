// Horas mínimas para que el cliente cancele o cambie (ws6-t3, 1-dic-2026):
// la regla pura, sin base. La integración (bot + «Mi cuenta» contra Postgres,
// con y sin la columna) está en cancelar-horas-integration.test.ts.
//
//   npx tsx --test src/lib/barber/__tests__/cancelar-horas-core.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BARBER_CANCEL_HOURS_DEFAULT,
  BARBER_CANCEL_HOURS_MAX,
  BARBER_CANCEL_HOURS_MIN,
  barberCanChangeInTime,
  barberHoursLabel,
  barberLateChangeReply,
  barberTooLateToChange,
  isBarberCancelHours,
  normalizeBarberCancelHours,
} from "../cancelar-horas-core";
import { barberTooLateToChange as desdeWhatsappCore } from "../whatsapp-core";
import { canClientCancel } from "../portal-core";
import { canClientReschedule } from "../reagendar-core";

const now = new Date("2026-12-01T19:00:00.000Z");
const en = (min: number) => new Date(now.getTime() + min * 60_000);

test("el defecto es 0 y el rango 0–72, como pidió Rafael", () => {
  assert.equal(BARBER_CANCEL_HOURS_DEFAULT, 0);
  assert.equal(BARBER_CANCEL_HOURS_MIN, 0);
  assert.equal(BARBER_CANCEL_HOURS_MAX, 72);
});

test("N = 0: cancela a 5 min de la cita; no cuando ya empezó", () => {
  assert.equal(barberCanChangeInTime(en(5), now, 0), true);
  assert.equal(barberCanChangeInTime(en(1), now, 0), true);
  assert.equal(barberCanChangeInTime(en(0), now, 0), false, "empieza justo ahora");
  assert.equal(barberCanChangeInTime(en(-10), now, 0), false, "ya empezó");
});

test("N = 2: cancela a 2 h 01 y NO a 1 h 59 (ni justo a las 2 h)", () => {
  assert.equal(barberCanChangeInTime(en(121), now, 2), true, "2 h 01");
  assert.equal(barberCanChangeInTime(en(120), now, 2), false, "justo 2 h: una cita de las 4:00 a las 2:00 ya no");
  assert.equal(barberCanChangeInTime(en(119), now, 2), false, "1 h 59");
  assert.equal(barberTooLateToChange(en(119), now, 2), true);
  assert.equal(barberTooLateToChange(en(121), now, 2), false);
});

test("el ejemplo de Configuración: con 2, una cita de las 4:00 se cancela hasta la 1:59", () => {
  const cita = new Date("2026-12-01T16:00:00");
  assert.equal(barberCanChangeInTime(cita, new Date("2026-12-01T13:59:00"), 2), true);
  assert.equal(barberCanChangeInTime(cita, new Date("2026-12-01T13:59:59"), 2), true);
  assert.equal(barberCanChangeInTime(cita, new Date("2026-12-01T14:00:00"), 2), false);
});

test("un valor raro de la base vale 0 (nunca deja al cliente sin poder cancelar por un dato malo)", () => {
  assert.equal(normalizeBarberCancelHours(null), 0);
  assert.equal(normalizeBarberCancelHours(undefined), 0);
  assert.equal(normalizeBarberCancelHours(-1), 0);
  assert.equal(normalizeBarberCancelHours(73), 0);
  assert.equal(normalizeBarberCancelHours(2.5), 0);
  assert.equal(normalizeBarberCancelHours("abc"), 0);
  assert.equal(normalizeBarberCancelHours(""), 0);
  assert.equal(normalizeBarberCancelHours("24"), 24);
  assert.equal(normalizeBarberCancelHours(BigInt(12)), 12);
  assert.equal(normalizeBarberCancelHours(72), 72);
  // …y la regla con un dato malo se porta como con 0.
  assert.equal(barberCanChangeInTime(en(5), now, Number.NaN), true);
});

test("solo se guardan enteros de 0 a 72", () => {
  for (const ok of [0, 1, 2, 24, 72]) assert.equal(isBarberCancelHours(ok), true, String(ok));
  for (const mal of [-1, 73, 1.5, "2", null, undefined, Number.NaN, Infinity]) {
    assert.equal(isBarberCancelHours(mal), false, String(mal));
  }
});

test("el aviso usa la N real; con N = 0 o la cita ya empezada no habla de horas", () => {
  const tel = "55 1234 5678";
  assert.equal(
    barberLateChangeReply(tel, 2, en(60), now),
    "⏰ Faltan menos de 2 horas para tu visita. Para cambios de última hora llama a la barbería: 55 1234 5678.",
  );
  assert.match(barberLateChangeReply(tel, 24, en(600), now), /^⏰ Faltan menos de 24 horas para tu visita\./);
  assert.match(barberLateChangeReply(tel, 1, en(30), now), /^⏰ Falta menos de 1 hora para tu visita\./);
  // N = 0: el único «tarde» es que ya empezó. Nunca «menos de 0 horas».
  const cero = barberLateChangeReply(tel, 0, en(-5), now);
  assert.doesNotMatch(cero, /menos de 0|horas/);
  assert.match(cero, /ya empezó.*llama a la barbería: 55 1234 5678\./);
  // Con N > 0 y la cita ya empezada, tampoco «faltan».
  assert.match(barberLateChangeReply(tel, 2, en(-5), now), /ya empezó/);
  // Sin teléfono, la frase cierra bien.
  assert.match(barberLateChangeReply(null, 2, en(60), now), /llama a la barbería\.$/);
  assert.match(barberLateChangeReply("  ", 0, en(-5), now), /llama a la barbería\.$/);
  assert.equal(barberHoursLabel(1), "1 hora");
  assert.equal(barberHoursLabel(3), "3 horas");
});

test("🔴 bot y «Mi cuenta» dan lo mismo: una sola regla para cada N y cada minuto", () => {
  // whatsapp-core re-exporta la MISMA función (antes eran dos constantes).
  assert.equal(desdeWhatsappCore, barberTooLateToChange);
  for (const n of [0, 1, 2, 5, 24, 72]) {
    for (const min of [-60, -1, 0, 1, 5, 59, 60, 61, 119, 120, 121, 299, 300, 301, 1439, 1440, 1441, 4320, 4321]) {
      const bot = !barberTooLateToChange(en(min), now, n);
      assert.equal(canClientCancel("CONFIRMED", en(min), now, n), bot, `cancelar N=${n} a ${min} min`);
      assert.equal(canClientReschedule("CONFIRMED", en(min), now, n), bot, `cambiar N=${n} a ${min} min`);
    }
  }
});
