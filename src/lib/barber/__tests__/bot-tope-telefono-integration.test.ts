// Revisión de seguridad 28-nov-2026, m1: un solo número que le escribe sin
// parar al bot (texto o notas de voz) se acababa el tope diario de IA de la
// barbería. Ahora hay un tope POR TELÉFONO y por día
// (BARBER_BOT_AI_TURNS_PER_PHONE_DAY): pasado, ese hilo pasa a una persona
// y no se llama ni al modelo ni a Whisper.
//
// De punta a punta por el webhook (ingestBarberInbound) con Postgres real;
// Meta, Claude y Whisper simulados (ver _wa-arnes.ts). Sin base local, se salta.
import {
  borrarTodo,
  crearTienda,
  entrante,
  entranteVoz,
  enviados,
  instalarFetch,
  limpiar,
  modelQueue,
  modelRequests,
  prisma,
  restaurarFetch,
  say,
  setWhisper,
  skip,
  telefono,
  whisperCalls,
  BASE_LOCAL,
  TZ,
  type Tienda,
} from "./_wa-arnes";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ingestBarberInbound } from "../whatsapp";
import { BARBER_BOT_AI_TURNS_PER_PHONE_DAY, barberBotGate, listBarberBotPauses, saveBarberBotSettings } from "../bot";
import { MOTOR_TEXT } from "../bot-motor-core";
import { BARBER_BOT_SKIP_LABELS } from "../bot-core";
import { barberTodayISO, barberTzLocalToUtc } from "../booking-core";

let P: Tienda;
/** Un mensaje que el motor NO reconoce: llega al modelo (IA libre). */
const LIBRE = "me recomiendas algo para el cabello rizado";
// Tope de la sede alto a propósito: lo que frena aquí es el del número.
const BOT_ON = { enabled: true, aiDailyCapMxn: 500, hours: { mode: "always" } };
const TOPE = BARBER_BOT_AI_TURNS_PER_PHONE_DAY;

before(async () => {
  if (!BASE_LOCAL) return;
  process.env.BARBER_ANTHROPIC_API_KEY = "sk-prueba-guionada";
  process.env.OPENAI_API_KEY = "sk-prueba-whisper";
  delete process.env.BARBER_BOT_AI_MODEL;
  delete process.env.BARBER_BOT_AI_THINKING;
  delete process.env.BARBER_BOT_USD_MXN;
  instalarFetch();
  P = await crearTienda({ name: "Barbería Tope", plan: "PROFESIONAL" });
  await saveBarberBotSettings(P.id, BOT_ON);
});

after(async () => {
  restaurarFetch();
  if (!BASE_LOCAL) return;
  await borrarTodo();
});

beforeEach(() => limpiar());

/** `n` mensajes que ese número ya mandó (hoy, o en el día que se diga). */
async function yaEscribio(phone: string, n: number, cuando?: Date) {
  const at = cuando ?? new Date();
  await prisma.barberMessage.createMany({
    data: Array.from({ length: n }, (_, i) => ({
      barbershopId: P.id,
      direction: "INBOUND" as const,
      phone,
      body: `mensaje ${i + 1}`,
      status: "DELIVERED" as const,
      createdAt: new Date(at.getTime() - (n - i) * 1000),
    })),
  });
}
async function escribe(phone: string, texto: string) {
  const { value, msg } = entrante(P, phone, texto);
  return ingestBarberInbound(value, msg);
}
const ultimoTexto = () => {
  const env = enviados();
  assert.ok(env.length > 0, "el bot no mandó nada");
  const b = env[env.length - 1].body;
  return String(b.text?.body ?? b.interactive?.body?.text ?? "");
};
async function pausaDe(phone: string) {
  return (await listBarberBotPauses(P.id)).find((p) => p.phone === phone) ?? null;
}

test("el tope tiene nombre, es 30 y la bandeja lo explica", () => {
  assert.equal(TOPE, 30);
  assert.match(BARBER_BOT_SKIP_LABELS.phoneCapReached, /tope de mensajes con IA/);
});

test("🔴 el mensaje 30 del día todavía va a la IA; el 31 pasa a una persona sin llamar al modelo", { skip }, async () => {
  const phone = telefono();
  await yaEscribio(phone, TOPE - 1);

  modelQueue.push(say("Para rizado, una crema ligera."));
  await escribe(phone, LIBRE); // el 30
  assert.equal(modelRequests.length, 1, "dentro del tope la IA contesta");
  assert.match(ultimoTexto(), /crema ligera/);
  assert.equal(await pausaDe(phone), null);

  limpiar();
  await escribe(phone, LIBRE); // el 31
  assert.equal(modelRequests.length, 0, "pasado el tope NO se llama al modelo");
  assert.equal(ultimoTexto(), MOTOR_TEXT.handoffAuto, "pasa a una persona (fallbackToPerson)");
  const pausa = await pausaDe(phone);
  assert.ok(pausa, "el hilo queda en la bandeja, pausado");
  assert.match(String(pausa.reason), new RegExp(`${TOPE} mensajes con IA`));
});

test("el tope es POR NÚMERO: otro cliente de la misma barbería sigue con IA", { skip }, async () => {
  const lleno = telefono();
  await yaEscribio(lleno, TOPE + 5);
  const otro = telefono();
  modelQueue.push(say("Claro, te cuento."));
  await escribe(otro, LIBRE);
  assert.equal(modelRequests.length, 1);
  assert.equal(await pausaDe(otro), null);
});

test("lo de AYER no cuenta: el tope es por día de la barbería", { skip }, async () => {
  const phone = telefono();
  const hoy = barberTodayISO(TZ);
  const inicioDeHoy = barberTzLocalToUtc(hoy, 0, 0, TZ);
  await yaEscribio(phone, TOPE + 20, new Date(inicioDeHoy.getTime() - 60_000));
  modelQueue.push(say("Va."));
  await escribe(phone, LIBRE);
  assert.equal(modelRequests.length, 1);
});

test("🔴 notas de voz: pasado el tope no se transcribe (Whisper también cuesta) y pasa a una persona", { skip }, async () => {
  const phone = telefono();
  await yaEscribio(phone, TOPE);
  setWhisper({ text: LIBRE, duration: 6 });
  const { value, msg } = entranteVoz(P, phone);
  await ingestBarberInbound(value, msg);
  assert.equal(whisperCalls, 0, "no se pagó la transcripción");
  assert.equal(modelRequests.length, 0);
  assert.equal(ultimoTexto(), MOTOR_TEXT.handoffAuto);
  assert.ok(await pausaDe(phone));

  // La puerta que consulta la ingesta lo dice con su motivo.
  const otra = telefono();
  await yaEscribio(otra, TOPE + 1);
  assert.deepEqual(await barberBotGate(P.id, otra), { open: false, reason: "phoneCapReached" });
});

test("las notas de voz CUENTAN para el tope: 30 audios y el siguiente texto ya no va a la IA", { skip }, async () => {
  const phone = telefono();
  for (let i = 0; i < TOPE; i++) {
    await prisma.barberMessage.create({
      data: { barbershopId: P.id, direction: "INBOUND", phone, body: `🎤 Nota de voz: audio ${i}`, status: "DELIVERED" },
    });
  }
  await escribe(phone, LIBRE);
  assert.equal(modelRequests.length, 0);
  assert.equal(ultimoTexto(), MOTOR_TEXT.handoffAuto);
});

test("pasado el tope, el motor sin IA sigue agendando (no se le quita la cita a nadie)", { skip }, async () => {
  const phone = telefono();
  await yaEscribio(phone, TOPE + 3);
  await escribe(phone, "quiero una cita");
  assert.equal(modelRequests.length, 0);
  assert.match(ultimoTexto(), /servicio/i, "el motor le pregunta el servicio");
  assert.equal(await pausaDe(phone), null, "agendar no lo pausa");
});
