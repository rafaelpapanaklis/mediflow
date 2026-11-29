// ¿Se puede agendar ese día? — núcleo puro del bot (ws6-t1, 25-nov-2026).
//   npx tsx --tsconfig tsconfig.test.json --test src/lib/barber/__tests__/bot-dia-core.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  avisoBarbero,
  avisoDelDia,
  avisoDiaLleno,
  barberosParaOfrecer,
  diaDeLaBarberia,
  duracionMinimaPorBarbero,
  fechaHumana,
  sinEco,
} from "../bot-dia-core";
import { barberTzLocalToUtc } from "../booking-core";
import type { ScheduleLike } from "../agenda";
import { indexarAjustes } from "../precio-barbero-core";

const TZ = "America/Mexico_City";
const DOMINGO = "2026-11-22";
const LUNES = "2026-11-23";
const MARTES = "2026-11-24";

const turno = (barberId: string, dayOfWeek: number, desde = 14 * 60, hasta = 20 * 60 + 30): ScheduleLike => ({
  barberId,
  dayOfWeek,
  startMinute: desde,
  endMinute: hasta,
  isActive: true,
});
// Carlos lunes a sábado; Alexis sin turnos.
const SCHEDULES = [1, 2, 3, 4, 5, 6].map((d) => turno("carlos", d));
const diaEntero = (barberId: string | null, dateISO: string) => ({
  barberId,
  startAt: barberTzLocalToUtc(dateISO, 0, 0, TZ),
  endAt: barberTzLocalToUtc("2026-11-25", 0, 0, TZ),
});

test("domingo sin turnos de nadie = cierre semanal; «Los domingos no abrimos.» (es) / «We're closed on Sundays.» (en)", () => {
  const dia = diaDeLaBarberia({ barberIds: ["carlos", "alexis"], schedules: SCHEDULES, timeOff: [], dateISO: DOMINGO, timezone: TZ });
  assert.equal(dia, "cierraSemanal");
  assert.equal(avisoDelDia(dia, DOMINGO, "es"), "Los domingos no abrimos.");
  assert.equal(avisoDelDia(dia, DOMINGO, "en"), "We're closed on Sundays.");
});

test("un turno de un barbero que NO está en la lista de activos no abre el día", () => {
  const conViejo = [...SCHEDULES, turno("viejo", 0, 8 * 60, 22 * 60)];
  assert.equal(diaDeLaBarberia({ barberIds: ["carlos"], schedules: conViejo, timeOff: [], dateISO: DOMINGO, timezone: TZ }), "cierraSemanal");
  assert.equal(diaDeLaBarberia({ barberIds: ["carlos", "viejo"], schedules: conViejo, timeOff: [], dateISO: DOMINGO, timezone: TZ }), "abre");
});

test("lunes con Carlos = abre (sin aviso)", () => {
  const dia = diaDeLaBarberia({ barberIds: ["carlos"], schedules: SCHEDULES, timeOff: [], dateISO: LUNES, timezone: TZ });
  assert.equal(dia, "abre");
  assert.equal(avisoDelDia(dia, LUNES, "es"), null);
});

test("bloqueo de TODA la barbería = cierre puntual: «El martes 24 de noviembre no abrimos.»", () => {
  const dia = diaDeLaBarberia({ barberIds: ["carlos"], schedules: SCHEDULES, timeOff: [diaEntero(null, MARTES)], dateISO: MARTES, timezone: TZ });
  assert.equal(dia, "cierraPuntual");
  assert.equal(avisoDelDia(dia, MARTES, "es"), "El martes 24 de noviembre no abrimos.");
  assert.equal(avisoDelDia(dia, MARTES, "en"), "We're closed on Tuesday, November 24.");
});

test("todos los que trabajan con bloqueo propio = sin barberos: «El martes 24 de noviembre no hay barberos con lugar.»", () => {
  const dia = diaDeLaBarberia({ barberIds: ["carlos"], schedules: SCHEDULES, timeOff: [diaEntero("carlos", MARTES)], dateISO: MARTES, timezone: TZ });
  assert.equal(dia, "sinBarberos");
  assert.equal(avisoDelDia(dia, MARTES, "es"), "El martes 24 de noviembre no hay barberos con lugar.");
});

test("«hoy» en la zona de la barbería: un bloqueo de 0:00 a 0:00 en CDMX tapa ESE día y no el siguiente", () => {
  const timeOff = [{ barberId: "carlos", startAt: barberTzLocalToUtc(MARTES, 0, 0, TZ), endAt: barberTzLocalToUtc("2026-11-25", 0, 0, TZ) }];
  assert.equal(diaDeLaBarberia({ barberIds: ["carlos"], schedules: SCHEDULES, timeOff, dateISO: MARTES, timezone: TZ }), "sinBarberos");
  assert.equal(diaDeLaBarberia({ barberIds: ["carlos"], schedules: SCHEDULES, timeOff, dateISO: "2026-11-25", timezone: TZ }), "abre");
});

test("un bloqueo de media tarde no cierra el día (sigue habiendo turno libre)", () => {
  const timeOff = [{ barberId: "carlos", startAt: barberTzLocalToUtc(MARTES, 14, 0, TZ), endAt: barberTzLocalToUtc(MARTES, 16, 0, TZ) }];
  assert.equal(diaDeLaBarberia({ barberIds: ["carlos"], schedules: SCHEDULES, timeOff, dateISO: MARTES, timezone: TZ }), "abre");
});

test("barberos para ofrecer: sin día, los que tienen algún turno; con día, los que trabajan ESE día", () => {
  const barbers = [{ id: "carlos", name: "Carlos" }, { id: "alexis", name: "Alexis" }, { id: "lalo", name: "Lalo" }];
  const schedules = [...SCHEDULES, turno("lalo", 1), turno("lalo", 3)];
  assert.deepEqual(barberosParaOfrecer(barbers, schedules, [], null, TZ).map((b) => b.id), ["carlos", "lalo"]);
  assert.deepEqual(barberosParaOfrecer(barbers, schedules, [], MARTES, TZ).map((b) => b.id), ["carlos"]);
  assert.deepEqual(barberosParaOfrecer(barbers, schedules, [], DOMINGO, TZ).map((b) => b.id), []);
});

test("avisos de barbero y de día lleno, en es y en", () => {
  assert.equal(avisoBarbero("Lalo", "off", MARTES, "es"), "Lalo no trabaja el martes 24 de noviembre.");
  assert.equal(avisoBarbero("Lalo", "off", MARTES, "en"), "Lalo doesn't work on Tuesday, November 24.");
  assert.equal(avisoBarbero("Alexis", "unknown", MARTES, "es"), "Alexis no tiene horario para citas por aquí.");
  assert.equal(avisoDiaLleno(LUNES, "es"), "El lunes 23 de noviembre ya no tiene lugar.");
  assert.equal(avisoDiaLleno(LUNES, "en"), "Monday, November 23 is fully booked.");
  assert.equal(fechaHumana(DOMINGO, "es"), "domingo 22 de noviembre");
});

test("sinEco: la misma respuesta seguida nunca sale idéntica (alterna dos entradas) y marca la tercera", () => {
  const aviso = "Los domingos no abrimos. Estos días sí tienen lugar:";
  // Lo guardado trae la línea de opciones al final (whatsapp.ts).
  const guardado = `${aviso}\n🔘 Opciones: Lun 23 nov · Mar 24 nov`;
  const dos = sinEco(aviso, guardado, "es");
  assert.equal(dos.reply, `Como te decía:\n\n${aviso}`);
  assert.equal(dos.tercera, false);
  const tres = sinEco(aviso, `${dos.reply}\n🔘 Opciones: Lun 23 nov`, "es");
  assert.equal(tres.reply, `Te lo dejo de nuevo:\n\n${aviso}`);
  assert.equal(tres.tercera, true);
  const cuatro = sinEco(aviso, tres.reply, "es");
  assert.equal(cuatro.reply, `Como te decía:\n\n${aviso}`);
  assert.notEqual(cuatro.reply, tres.reply);
  // Algo distinto a lo último: tal cual.
  assert.deepEqual(sinEco(aviso, "¿Qué servicio quieres?", "es"), { reply: aviso, tercera: false });
  assert.deepEqual(sinEco(aviso, null, "es"), { reply: aviso, tercera: false });
  assert.equal(sinEco("We're closed on Sundays.", "We're closed on Sundays.", "en").reply, "As I mentioned:\n\nWe're closed on Sundays.");
});

test("revisión m2: si ningún barbero activo tiene NINGÚN turno no se inventa un cierre (sin aviso)", () => {
  for (const d of [DOMINGO, LUNES, MARTES]) {
    const dia = diaDeLaBarberia({ barberIds: ["carlos", "alexis"], schedules: [], timeOff: [], dateISO: d, timezone: TZ });
    assert.equal(dia, "sinHorarios");
    assert.equal(avisoDelDia(dia, d, "es"), null);
  }
  // Con UN turno en cualquier día, el resto de los días sí son cierre semanal.
  assert.equal(diaDeLaBarberia({ barberIds: ["carlos"], schedules: [turno("carlos", 3)], timeOff: [], dateISO: LUNES, timezone: TZ }), "cierraSemanal");
});

test("revisión M1: la duración mínima es la de CADA barbero (sus duraciones propias), no la del catálogo", () => {
  const services = [{ id: "barba", durationMin: 20 }, { id: "corte", durationMin: 30 }];
  // Carlos tarda 40 en la barba (más que el corte); Lalo, 15 en el corte.
  const ajustes = indexarAjustes([
    { serviceId: "barba", barberId: "carlos", price: null, durationMin: 40 },
    { serviceId: "corte", barberId: "lalo", price: null, durationMin: 15 },
    { serviceId: "corte", barberId: "beto", price: 300, durationMin: null },
  ]);
  const r = duracionMinimaPorBarbero(services, ajustes);
  assert.equal(r.durationMin, 20, "los que no tienen duraciones propias: el más corto del catálogo");
  assert.equal(r.durationByBarber.get("carlos"), 30, "Carlos: su corte (30) es lo más corto que hace, no la barba (40)");
  assert.equal(r.durationByBarber.get("lalo"), 15);
  assert.equal(r.durationByBarber.has("beto"), false, "solo precio propio: tarda lo del catálogo");
  assert.deepEqual([...duracionMinimaPorBarbero(services, indexarAjustes([])).durationByBarber], []);
});

