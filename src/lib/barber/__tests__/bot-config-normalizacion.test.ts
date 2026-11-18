/**
 * DaleControl BARBER — normalización de los ajustes del bot (ws6-t6).
 *
 *   npx tsx --test src/lib/barber/__tests__/bot-config-normalizacion.test.ts
 *
 * Lo que fija: un ajuste VIEJO de producción (sin greeting, faqs,
 * instructions…) sale con el mismo comportamiento de hoy, y lo nuevo nace
 * con valores por omisión que no cambian nada.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BARBER_BOT_FAQ_MAX,
  BARBER_BOT_INSTRUCTIONS_MAX,
  DEFAULT_BARBER_BOT_SETTINGS,
  normalizeBotSettings,
} from "../bot-core";

// Un blob tal cual lo guardaba la versión anterior.
const VIEJO = {
  enabled: true,
  tone: "formal",
  botName: "Beto",
  notes: "Hay estacionamiento en la esquina.",
  abilities: {
    agendar: true, cancelar: false, reagendar: true,
    precios: true, horarios: false, ubicacion: true, productos: false,
  },
  hours: { mode: "custom", startMinute: 600, endMinute: 1080, days: [1, 2, 3, 4, 5] },
  aiDailyCapMxn: 35,
};

test("ajuste viejo: lo de hoy pasa igual", () => {
  const s = normalizeBotSettings(VIEJO);
  assert.equal(s.enabled, true);
  assert.equal(s.tone, "formal");
  assert.equal(s.botName, "Beto");
  assert.equal(s.notes, "Hay estacionamiento en la esquina.");
  assert.equal(s.aiDailyCapMxn, 35);
  assert.deepEqual(s.hours, VIEJO.hours);
  assert.equal(s.abilities.cancelar, false);
  assert.equal(s.abilities.horarios, false);
  assert.equal(s.abilities.productos, false);
  assert.equal(s.abilities.agendar, true);
});

test("ajuste viejo: lo nuevo toma omisiones que no cambian el comportamiento", () => {
  const s = normalizeBotSettings(VIEJO);
  assert.equal(s.instructions, "Hay estacionamiento en la esquina."); // notes → instructions
  assert.equal(s.greeting, "");
  assert.deepEqual(s.faqs, []);
  assert.equal(s.useShopHours, false); // las horas propias siguen mandando
  assert.equal(s.offHoursMessage, "");
  assert.equal(s.abilities.faq, true);
  assert.equal(s.abilities.handoff, true);
  assert.equal(s.abilities.iaLibre, true); // el bot de hoy ya contestaba con IA
});

test("ajuste viejo apagado sigue apagado; basura cae al default apagado", () => {
  assert.equal(normalizeBotSettings({ ...VIEJO, enabled: false }).enabled, false);
  for (const raw of [null, undefined, 5, "x", [], {}]) {
    const s = normalizeBotSettings(raw);
    assert.equal(s.enabled, false);
    assert.deepEqual(s.faqs, []);
    assert.equal(s.abilities.iaLibre, true);
  }
});

test("normalizar es idempotente", () => {
  const a = normalizeBotSettings({
    ...VIEJO,
    greeting: "Hola",
    faqs: [{ id: "a", question: "¿Aceptan tarjeta?", answer: "Sí", enabled: true, order: 0 }],
  });
  assert.deepEqual(normalizeBotSettings(a), a);
  assert.deepEqual(normalizeBotSettings(JSON.parse(JSON.stringify(a))), a);
});

test("instructions: hasta 12 000, manda sobre notes, notes queda de espejo corto", () => {
  const largo = "x".repeat(BARBER_BOT_INSTRUCTIONS_MAX + 500);
  const s = normalizeBotSettings({ instructions: largo, notes: "vieja" });
  assert.equal(s.instructions.length, BARBER_BOT_INSTRUCTIONS_MAX);
  assert.equal(s.notes.length, 1200);
  assert.equal(normalizeBotSettings({ instructions: "", notes: "vieja" }).instructions, "");
});

test("faqs: limpia vacías, ordena, reasigna order, ids únicos, tope 50", () => {
  const s = normalizeBotSettings({
    faqs: [
      { id: "b", question: "B?", answer: "b", order: 5 },
      { id: "b", question: "A?", answer: "a", order: 1, enabled: false },
      { question: "", answer: "sin pregunta" },
      { question: "sin respuesta", answer: "  " },
      "basura",
      null,
    ],
  });
  assert.deepEqual(s.faqs.map((f) => f.question), ["A?", "B?"]);
  assert.deepEqual(s.faqs.map((f) => f.order), [0, 1]);
  assert.equal(new Set(s.faqs.map((f) => f.id)).size, 2);
  assert.equal(s.faqs[0].enabled, false);
  assert.equal(s.faqs[1].enabled, true);

  const muchas = Array.from({ length: 80 }, (_, i) => ({ id: `f${i}`, question: `q${i}`, answer: `a${i}` }));
  assert.equal(normalizeBotSettings({ faqs: muchas }).faqs.length, BARBER_BOT_FAQ_MAX);
});

test("reagendar sigue ligado a agendar; el default exportado no se muta", () => {
  const s = normalizeBotSettings({ abilities: { agendar: false, reagendar: true } });
  assert.equal(s.abilities.reagendar, false);
  s.faqs.push({ id: "z", question: "q", answer: "a", enabled: true, order: 0 });
  assert.deepEqual(DEFAULT_BARBER_BOT_SETTINGS.faqs, []);
});
