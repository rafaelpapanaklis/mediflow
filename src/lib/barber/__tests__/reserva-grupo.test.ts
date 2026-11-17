/**
 * Reserva en grupo (idea 12, ws6-t8) — la parte que decide, sin base.
 *
 * Correr:
 *   npx tsx --test src/lib/barber/__tests__/reserva-grupo.test.ts
 *
 * Lo que se afirma:
 *  · hasta 4 personas; nombres de acompañantes con la MISMA regla que quien
 *    reserva (nada de ligas ni teléfonos); un grupo mal formado se rechaza;
 *  · «juntos»: solo horarios con tantos barberos libres como personas (y el
 *    elegido entre ellos); cada persona con un barbero DISTINTO;
 *  · «seguidas»: el mismo barbero tiene que tener libre N veces lo que él
 *    tarda, y las citas quedan una tras otra;
 *  · choques reales en la zona de México.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  barberTzLocalToUtc,
  computeFreeBarbersForDay,
  type AvailabilityData,
} from "../booking-core";
import {
  duracionesSeguidas,
  filtrarJuntos,
  horariosSeguidas,
  leerGrupo,
  leerPersonas,
  repartirJuntos,
} from "../grupo-core";

const TZ = "America/Mexico_City";
const SABADO = "2026-11-28"; // dayOfWeek 6
const ANTES = new Date("2026-11-20T12:00:00Z");

function at(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return barberTzLocalToUtc(SABADO, h, m, TZ).getTime();
}

function tienda(ids: string[], busy: Record<string, [string, string][]> = {}): AvailabilityData {
  return {
    barberIds: ids,
    schedules: ids.map((id) => ({ barberId: id, dayOfWeek: 6, startMinute: 10 * 60, endMinute: 12 * 60 })),
    busyByBarber: new Map(ids.map((id) => [id, (busy[id] ?? []).map(([a, b]) => ({ startMs: at(a), endMs: at(b) }))])),
  };
}

test("personas: 1 a 4; basura = 1", () => {
  assert.equal(leerPersonas(3), 3);
  assert.equal(leerPersonas("4"), 4);
  for (const x of [0, 5, "x", null, 2.5]) assert.equal(leerPersonas(x), 1, String(x));
});

test("leerGrupo: sin grupo, grupo válido y grupo mal formado", () => {
  assert.equal(leerGrupo(undefined, { web: true }), null);
  assert.equal(leerGrupo({ mode: "juntos", companions: [] }, { web: true }), null);
  assert.deepEqual(leerGrupo({ mode: "juntos", companions: ["  Ana   María ", "Luis"] }, { web: true }), {
    modo: "juntos",
    companions: ["Ana María", "Luis"],
  });
  assert.equal(leerGrupo({ mode: "raro", companions: ["Ana"] }, { web: true }), "bad");
  assert.equal(leerGrupo({ mode: "juntos", companions: ["Ana", "Luis", "Eva", "Max"] }, { web: true }), "bad", "5 personas no");
  assert.equal(leerGrupo({ mode: "seguidas", companions: ["bit.ly/promo"] }, { web: true }), "bad");
  assert.equal(leerGrupo({ mode: "seguidas", companions: ["5512345678"] }, { web: true }), "bad");
  assert.equal(leerGrupo("juntos", { web: true }), "bad");
});

test("juntos: solo horarios con tantos barberos libres como personas", () => {
  // b3 ocupado de 10:30 a 11:00. Corte de 30 min.
  const data = tienda(["b1", "b2", "b3"], { b3: [["10:30", "11:00"]] });
  const free = computeFreeBarbersForDay(data, SABADO, 30, TZ, ANTES);
  const tres = filtrarJuntos(free, 3, null);
  assert.equal(tres.has("10:00"), true);
  assert.equal(tres.has("10:30"), false, "a las 10:30 solo hay 2 libres");
  assert.equal(tres.has("10:15"), false, "10:15–10:45 pisa a b3");
  const dos = filtrarJuntos(free, 2, null);
  assert.equal(dos.has("10:30"), true);
  // Con barbero elegido: tiene que estar entre los libres.
  const conB3 = filtrarJuntos(free, 2, "b3");
  assert.equal(conB3.has("10:30"), false, "b3 no está libre a las 10:30");
  assert.equal(conB3.has("11:00"), true);
});

test("juntos: cada persona con un barbero distinto; el elegido para quien reserva", () => {
  const load = new Map([["b1", 5], ["b2", 1], ["b3", 0]]);
  assert.deepEqual(repartirJuntos(["b1", "b2", "b3"], 3, null, load), ["b3", "b2", "b1"]);
  assert.deepEqual(repartirJuntos(["b1", "b2", "b3"], 2, "b1", load), ["b1", "b3"]);
  assert.equal(repartirJuntos(["b1", "b2"], 3, null, load), null, "no alcanzan los barberos");
  assert.equal(repartirJuntos(["b2", "b3"], 2, "b1", load), null, "el elegido no está libre");
});

test("seguidas: el mismo barbero, N veces lo que él tarda", () => {
  const s = duracionesSeguidas(30, new Map([["b2", 45]]), 3);
  assert.equal(s.durationMin, 90);
  assert.deepEqual(Object.fromEntries(s.durationByBarber), { b2: 135 });
  // Turno de 10:00 a 12:00 (120 min): 3 personas de 30 caben (90 min) hasta las 10:30;
  // b2 tarda 45 cada una (135 min) y NO cabe en ningún horario.
  const free = computeFreeBarbersForDay(tienda(["b1", "b2"]), SABADO, s.durationMin, TZ, ANTES, s.durationByBarber);
  assert.deepEqual(free.get("10:30"), ["b1"]);
  assert.equal(free.has("10:45"), false);
  assert.equal(Array.from(free.values()).some((ids) => ids.includes("b2")), false);
});

test("seguidas: una cita a media mañana parte el bloque", () => {
  // b1 ocupado 11:00–11:15: 2 personas de 30 (60 min) caben a las 10:00 pero no a las 10:15.
  const free = computeFreeBarbersForDay(tienda(["b1"], { b1: [["11:00", "11:15"]] }), SABADO, 60, TZ, ANTES);
  assert.equal(free.has("10:00"), true);
  assert.equal(free.has("10:15"), false);
  assert.equal(free.has("11:15"), false, "11:15–12:15 se sale del turno");
});

test("seguidas: los horarios quedan pegados, en la zona de México", () => {
  const start = new Date(at("10:00"));
  const h = horariosSeguidas(start, 40, 3);
  assert.deepEqual(
    h.map((x) => [x.startAt.toISOString(), x.endAt.toISOString()]),
    [
      ["2026-11-28T16:00:00.000Z", "2026-11-28T16:40:00.000Z"],
      ["2026-11-28T16:40:00.000Z", "2026-11-28T17:20:00.000Z"],
      ["2026-11-28T17:20:00.000Z", "2026-11-28T18:00:00.000Z"],
    ],
  );
});
