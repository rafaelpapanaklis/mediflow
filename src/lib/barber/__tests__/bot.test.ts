/**
 * DaleControl BARBER — pruebas OFFLINE del bot que agenda.
 *
 * Run (sin BD, sin red, sin Anthropic):
 *   npx tsx --test src/lib/barber/__tests__/bot.test.ts
 *
 * Qué fijan estas pruebas — todas salen de algo que, si se rompe, le cuesta
 * dinero o clientes a una barbería de verdad:
 *
 *  1. El bot NACE APAGADO y una configuración corrupta lo deja apagado. Un
 *     bot que se enciende solo contesta en nombre de alguien que no lo pidió.
 *  2. El tope de gasto de IA no se puede burlar desde el navegador ni se
 *     regala por redondeo, y un modelo desconocido se cobra al precio más
 *     caro (frenar de más es mejor que gastar de más).
 *  3. "Quiero hablar con una persona" se detecta ANTES de gastar en IA, y
 *     "quiero un corte con Pedro" NO se confunde con eso.
 *  4. 🔴 ARQUITECTURA: el bot no tiene forma de inventar disponibilidad ni
 *     de crear una cita por su cuenta. Se verifica leyendo el código: los
 *     huecos solo salen del motor de agenda y la cita solo la crea
 *     createPublicBooking (candado + recálculo dentro de la transacción).
 *  5. El bot jamás manda plantillas de marketing: dentro de la ventana de
 *     24 h todo va como texto de servicio, que es gratis.
 *  6. Terminología del vertical: cero "paciente", "doctor", "clínica"…
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BARBER_BOT_AI_CAP_DEFAULT,
  BARBER_BOT_AI_CAP_MAX,
  BARBER_BOT_PAUSE_MS,
  BARBER_BOT_DEFAULT_MODEL,
  BARBER_BOT_MODEL_PRICES,
  BARBER_BOT_OPTIONS_MAX,
  BARBER_BOT_PAUSE_OFF_HOURS,
  DEFAULT_BARBER_BOT_SETTINGS,
  MICROS_PER_MXN,
  asksForHuman,
  autoPauseReason,
  botAnswersNow,
  botModelPrice,
  botModelRequestExtras,
  botPauseExpired,
  botTurnCostMicros,
  botVoiceCostMicros,
  isAutoBotPause,
  isBarberBotOptionId,
  normalizeBotOptions,
  normalizeBotSettings,
  quotaIsTight,
} from "../bot-core";

const ROOT = join(__dirname, "..", "..", "..", "..");
const BOT_TS = readFileSync(join(ROOT, "src", "lib", "barber", "bot.ts"), "utf8");
const BOT_CORE_TS = readFileSync(join(ROOT, "src", "lib", "barber", "bot-core.ts"), "utf8");

/* ═══════════════ 1. Nace apagado y aguanta basura ═══════════════ */

test("el bot nace APAGADO", () => {
  assert.equal(DEFAULT_BARBER_BOT_SETTINGS.enabled, false);
  assert.equal(normalizeBotSettings(null).enabled, false);
  assert.equal(normalizeBotSettings({}).enabled, false);
  // Solo un true explícito lo enciende: ni "true", ni 1, ni "on".
  assert.equal(normalizeBotSettings({ enabled: "true" }).enabled, false);
  assert.equal(normalizeBotSettings({ enabled: 1 }).enabled, false);
  assert.equal(normalizeBotSettings({ enabled: true }).enabled, true);
});

test("una configuración corrupta cae a los defaults sin lanzar", () => {
  for (const raw of [undefined, null, 0, "", "texto", [], [1, 2], true, NaN]) {
    const s = normalizeBotSettings(raw);
    assert.equal(s.enabled, false);
    assert.equal(s.tone, "relajado");
    assert.equal(s.aiDailyCapMxn, BARBER_BOT_AI_CAP_DEFAULT);
  }
});

test("un tono inventado no llega a la base", () => {
  assert.equal(normalizeBotSettings({ tone: "pirata" }).tone, "relajado");
  assert.equal(normalizeBotSettings({ tone: "formal" }).tone, "formal");
});

test("mover una cita sin poder agendar no significa nada: se apaga solo", () => {
  const s = normalizeBotSettings({
    abilities: { agendar: false, reagendar: true, cancelar: true },
  });
  assert.equal(s.abilities.agendar, false);
  assert.equal(s.abilities.reagendar, false);
  // Cancelar SÍ sobrevive: no depende de agendar.
  assert.equal(s.abilities.cancelar, true);
});

test("una ventana invertida no deja al bot mudo todo el día", () => {
  // 21:00 → 09:00 no es "de noche": es una ventana vacía. Se corrige a
  // "hasta el final del día" en vez de dejar un bot que no contesta nunca.
  const s = normalizeBotSettings({
    hours: { mode: "custom", startMinute: 21 * 60, endMinute: 9 * 60, days: [1] },
  });
  assert.equal(s.hours.startMinute, 21 * 60);
  assert.equal(s.hours.endMinute, 1440);
  assert.ok(botAnswersNow(s.hours, 1, 22 * 60));
});

test("los días se limpian: nada de 9 ni de duplicados", () => {
  const s = normalizeBotSettings({
    hours: { mode: "custom", days: [1, 1, 9, -3, 6, "2"] },
  });
  assert.deepEqual(s.hours.days, [1, 2, 6]);
});

/* ═══════════════ 2. Horario en el que contesta ═══════════════ */

test("modo 'always' contesta cualquier día y a cualquier hora", () => {
  const hours = { mode: "always" as const, startMinute: 600, endMinute: 700, days: [] };
  assert.ok(botAnswersNow(hours, 0, 0));
  assert.ok(botAnswersNow(hours, 3, 23 * 60 + 59));
});

test("modo 'custom' respeta la ventana y los días", () => {
  const hours = {
    mode: "custom" as const,
    startMinute: 10 * 60,
    endMinute: 20 * 60,
    days: [1, 2, 3, 4, 5],
  };
  assert.ok(botAnswersNow(hours, 3, 10 * 60), "el inicio SÍ entra");
  assert.ok(botAnswersNow(hours, 3, 19 * 60 + 59));
  assert.ok(!botAnswersNow(hours, 3, 20 * 60), "el fin NO entra");
  assert.ok(!botAnswersNow(hours, 3, 9 * 60 + 59));
  assert.ok(!botAnswersNow(hours, 0, 12 * 60), "domingo no está en la lista");
});

test("sin días marcados el bot no contesta nunca (y la pantalla avisa)", () => {
  const hours = { mode: "custom" as const, startMinute: 0, endMinute: 1440, days: [] };
  for (let d = 0; d < 7; d++) assert.ok(!botAnswersNow(hours, d, 12 * 60));
});

/* ═══════════════ 3. Pasar con una persona ═══════════════ */

test("se detecta a quien pide una persona", () => {
  const si = [
    "quiero hablar con una persona",
    "Me pueden comunicar con un humano?",
    "pasame con alguien",
    "quiero hablar con el barbero",
    "pásame con el barbero",
    "comunícame con la barbería por favor",
    "necesito hablar con mi barbero",
    "quiero un humano",
    "necesito al encargado, pásame con el encargado",
    "necesito una persona real",
    "no quiero hablar con un bot",
    "eres un robot?",
    "quiero hablar con el dueño",
    "atención a clientes por favor",
  ];
  for (const t of si) assert.ok(asksForHuman(t), `debió detectarse: ${t}`);
});

test("pedir una cita NO se confunde con pedir una persona", () => {
  // Este es el falso positivo caro: cada uno de estos mandaría a un cliente
  // que solo quería cortarse el pelo a una cola de espera humana.
  const no = [
    "quiero un corte",
    "quiero corte el sábado en la tarde",
    "cuánto cuesta el corte con Pedro",
    "me agendas con Luis el barbero mañana",
    // 🔴 M1 de la revisión: pedir un barbero es pedir CITA, no una persona.
    "quiero con el barbero Luis mañana a las 5",
    "necesito barbero para hoy",
    "quiero mi barbero de siempre",
    "quiero el barbero que me atendió la otra vez",
    "necesito un barbero que sepa hacer fade",
    "hola buenas tardes",
    "a qué hora abren",
    "quiero cita para barba",
    "",
    "   ",
  ];
  for (const t of no) assert.ok(!asksForHuman(t), `NO debió detectarse: ${t}`);
});

/* ═══════════════ 4. El tope de gasto de IA ═══════════════ */

test("el tope se recorta a un rango sensato venga de donde venga", () => {
  assert.equal(normalizeBotSettings({ aiDailyCapMxn: -50 }).aiDailyCapMxn, 0);
  assert.equal(normalizeBotSettings({ aiDailyCapMxn: 999999 }).aiDailyCapMxn, BARBER_BOT_AI_CAP_MAX);
  assert.equal(normalizeBotSettings({ aiDailyCapMxn: "31" }).aiDailyCapMxn, 31);
  assert.equal(normalizeBotSettings({ aiDailyCapMxn: NaN }).aiDailyCapMxn, BARBER_BOT_AI_CAP_DEFAULT);
});

test("un modelo desconocido se cobra al precio MÁS CARO", () => {
  const caro = botModelPrice("modelo-que-no-existe");
  const opus = botModelPrice("claude-opus-5");
  assert.equal(caro.inputPerMTokUsd, opus.inputPerMTokUsd);
  assert.equal(caro.outputPerMTokUsd, opus.outputPerMTokUsd);
});

test("el costo se redondea HACIA ARRIBA: mil turnos no regalan el tope", () => {
  // Un turno diminuto no puede costar 0: si costara, un cliente insistente
  // haría infinitos turnos gratis y el tope no protegería de nada.
  const micros = botTurnCostMicros({
    model: "claude-sonnet-4-6",
    inputTokens: 1,
    outputTokens: 0,
    usdMxn: 18,
  });
  assert.ok(micros >= 1, "un turno con tokens SIEMPRE cuesta al menos 1 micro");
});

test("el costo crece con los tokens y usa la tarifa del modelo", () => {
  const base = { inputTokens: 100_000, outputTokens: 10_000, usdMxn: 18 };
  const haiku = botTurnCostMicros({ ...base, model: "claude-haiku-4-5" });
  const sonnet = botTurnCostMicros({ ...base, model: "claude-sonnet-4-6" });
  const opus = botTurnCostMicros({ ...base, model: "claude-opus-5" });
  assert.ok(haiku < sonnet && sonnet < opus, "más caro el modelo, más caro el turno");

  // 1M de entrada en sonnet ($3/MTok) a 18 MXN/USD = 54 pesos.
  const unMillon = botTurnCostMicros({
    model: "claude-sonnet-4-6",
    inputTokens: 1_000_000,
    outputTokens: 0,
    usdMxn: 18,
  });
  assert.equal(unMillon, 54 * MICROS_PER_MXN);
});

test("un tipo de cambio inválido cae al de referencia en vez de cobrar 0", () => {
  const malo = botTurnCostMicros({
    model: "claude-sonnet-4-6",
    inputTokens: 1_000_000,
    outputTokens: 0,
    usdMxn: 0,
  });
  assert.ok(malo > 0, "un usdMxn de 0 no puede volver la IA gratis");
});

/* ═══════════════ 5. Cupo de mensajes ═══════════════ */

test("el cupo ilimitado (-1) nunca se marca como apretado", () => {
  assert.equal(quotaIsTight(999_999, -1), false);
});

test("el cupo avisa ANTES de acabarse, no cuando ya se acabó", () => {
  assert.equal(quotaIsTight(0, 200), false);
  assert.equal(quotaIsTight(169, 200), false);
  assert.equal(quotaIsTight(170, 200), true, "al 85% ya se avisa");
  assert.equal(quotaIsTight(200, 200), true);
  // Un plan con cupo 0 está apretado por definición.
  assert.equal(quotaIsTight(0, 0), true);
});

/* ═══════════════ 6. 🔴 El bot NO puede inventar disponibilidad ═══════════════ */

test("los huecos SOLO salen del motor de agenda", () => {
  // Si alguien mete aquí un cálculo de horarios propio, esta prueba truena.
  assert.ok(
    BOT_TS.includes("getPublicSlots"),
    "el bot tiene que preguntarle los huecos a booking.ts",
  );
  assert.ok(BOT_TS.includes("getOpenDays"), "y los días abiertos también");
  assert.ok(
    !/barberSchedule\.findMany[\s\S]{0,400}slot/i.test(BOT_TS),
    "el bot no arma su propia rejilla de huecos",
  );
});

test("la cita SOLO la crea createPublicBooking (candado + recálculo)", () => {
  assert.ok(BOT_TS.includes("createPublicBooking"), "tiene que usar el creador del contrato");
  assert.ok(
    !BOT_TS.includes("barberAppointment.create"),
    "el bot NUNCA inserta una cita por su cuenta: se saltaría el candado por día " +
      "y el recálculo dentro de la transacción, que es lo único que impide un empalme",
  );
});

test("reagendar toma el mismo candado por día que la reserva pública", () => {
  // Desde el motor sin IA el bot ya no mueve citas por su cuenta: lo hace
  // rescheduleFromPortal (reagendar.ts), el mismo camino que «Mi cita».
  const BOT_MOTOR_TS = readFileSync(join(ROOT, "src", "lib", "barber", "bot-motor.ts"), "utf8");
  const REAGENDAR_TS = readFileSync(join(ROOT, "src", "lib", "barber", "reagendar.ts"), "utf8");
  const BOOKING_TS = readFileSync(join(ROOT, "src", "lib", "barber", "booking.ts"), "utf8");
  assert.ok(
    BOT_MOTOR_TS.includes("rescheduleFromPortal"),
    "el bot mueve la cita por el camino compartido, no con un UPDATE propio",
  );
  assert.ok(
    !/barberAppointment\.update(Many)?\([\s\S]{0,400}?startAt/.test(BOT_MOTOR_TS) && !/barberAppointment\.update(Many)?\([\s\S]{0,400}?startAt/.test(BOT_TS),
    "el bot no cambia el HORARIO de una cita por su cuenta (cancelar una cita sin ficha sí actualiza su estado): se saltaría el candado",
  );
  assert.ok(
    REAGENDAR_TS.includes("pg_advisory_xact_lock"),
    "mover una cita compite por el hueco igual que crearla",
  );
  const LLAVE = "advisoryLockKey(`barber:booking:${shop.id}:${dateISO}`)";
  assert.ok(
    REAGENDAR_TS.includes(LLAVE),
    "y tiene que ser LA MISMA llave que usa createPublicBooking, o no se serializan entre sí",
  );
  assert.ok(BOOKING_TS.includes(LLAVE), "la reserva pública toma esa misma llave");
});

test("la cita del bot queda marcada como del canal WHATSAPP", () => {
  assert.ok(/source:\s*"WHATSAPP"/.test(BOT_TS));
});

/* ═══════════════ 7. Nada de plantillas de marketing ═══════════════ */

test("el bot no manda plantillas: dentro de las 24 h todo es texto gratis", () => {
  for (const prohibido of ["sendTemplate", "MARKETING", "provisionBarberTemplates"]) {
    assert.ok(
      !BOT_TS.includes(prohibido),
      `el bot no puede usar ${prohibido}: conversar se hace con texto de servicio`,
    );
  }
});

test("el bot no manda nada por su cuenta: devuelve el texto y lo manda whatsapp.ts", () => {
  assert.ok(
    !BOT_TS.includes("api.whatsapp.com") && !BOT_TS.includes("/messages`"),
    "el transporte es de whatsapp.ts; el bot solo decide QUÉ decir",
  );
});

/* ═══════════════ 8. Aislamiento e inquilino ═══════════════ */

test("toda consulta del bot filtra por barbershopId", () => {
  // Un `barbershopId: undefined` en Prisma BORRA el filtro de inquilino y
  // deja leer la agenda de otra barbería. requireShop corta antes.
  assert.ok(BOT_TS.includes("function requireShop"));

  const re = /prisma\.(\w+)\.(?:findMany|findFirst|findUnique|count)\(/g;
  const fugas: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(BOT_TS)) !== null) {
    const modelo = m[1];
    const cabeza = BOT_TS.slice(m.index + m[0].length, m.index + m[0].length + 320);
    // En barber_shops el inquilino ES el id de la fila; en todo lo demás
    // hace falta barbershopId explícito (un undefined ahí borra el filtro).
    const ok = modelo === "barbershop" ? /where:\s*\{\s*id:/.test(cabeza) : cabeza.includes("barbershopId");
    if (!ok) fugas.push(`${modelo} (car. ${m.index})`);
  }
  assert.ok(re.lastIndex === 0, "el regex global queda limpio");
  assert.deepEqual(fugas, [], "hay consultas sin filtro de inquilino");
});

test("el bot es del plan Profesional y el candado está en el servidor", () => {
  assert.ok(BOT_TS.includes('barberPlanHasFeature(plan, "whatsappBot")'));
  const api = readFileSync(join(ROOT, "src", "app", "api", "barber", "bot", "route.ts"), "utf8");
  assert.ok(api.includes('"whatsappBot"'), "la API también valida el plan");
  assert.ok(api.includes("openWaGate"), "y pasa por la puerta común del vertical");
});

/* ═══════════════ 9. Terminología del vertical ═══════════════ */

test("cero vocabulario del dental en el bot", () => {
  const prohibidas = [
    /\bpacientes?\b/i,
    /\bdoctor(a|es)?\b/i,
    /\bDr\./,
    /\bcl[ií]nicas?\b/i,
    /\bexpedientes?\b/i,
    /\bodont[oó]log/i,
    /\bconsultorio/i,
  ];
  const archivos: [string, string][] = [
    ["bot.ts", BOT_TS],
    ["bot-core.ts", BOT_CORE_TS],
    [
      "bot-screen.tsx",
      readFileSync(join(ROOT, "src", "components", "barber", "bot", "bot-screen.tsx"), "utf8"),
    ],
    [
      "bot.es.json",
      readFileSync(join(ROOT, "src", "i18n", "dictionaries", "barber", "bot.es.json"), "utf8"),
    ],
    [
      "bot.en.json",
      readFileSync(join(ROOT, "src", "i18n", "dictionaries", "barber", "bot.en.json"), "utf8"),
    ],
    ["barber_bot.sql", readFileSync(join(ROOT, "sql", "barber_bot.sql"), "utf8")],
  ];

  for (const [nombre, contenido] of archivos) {
    for (const re of prohibidas) {
      const hit = contenido.match(re);
      assert.equal(hit ? hit[0] : null, null, `${nombre} usa vocabulario del dental`);
    }
  }
});

test("el bot habla de tú y nunca vosea", () => {
  // El voseo argentino en un WhatsApp mexicano suena a estafa. La ÚNICA
  // línea donde pueden aparecer esas formas es la que se las prohíbe al
  // modelo; se quita antes de buscar, o la regla se delataría a sí misma.
  const sinLaRegla = BOT_TS.split(/\r?\n/)
    .filter((l) => !/nada de voseo/i.test(l))
    .join("\n");
  for (const re of [/\btenés\b/i, /\bpodés\b/i, /\bquerés\b/i, /\bsos\b/i, /\bvos\b/i]) {
    const hit = sinLaRegla.match(re);
    // Se afirma sobre el texto encontrado, no sobre el match: si truena,
    // el mensaje cabe en la pantalla en vez de volcar el archivo entero.
    assert.equal(hit ? hit[0] : null, null, `el prompt no puede vosear: ${re}`);
  }
  assert.ok(BOT_TS.includes("tuteando"), "el prompt lo dice explícitamente");
  assert.ok(/nada de voseo/i.test(BOT_TS), "y se lo prohíbe al modelo con ejemplos");
});

/* ═══════════════ 10. El modelo vigente y lo que se le manda ═══════════════ */

test("🔴 el modelo por defecto es el Sonnet que usa hoy el bot del dental, con SU tarifa", () => {
  const dental = readFileSync(join(ROOT, "src", "lib", "whatsapp", "bot", "ai.ts"), "utf8");
  const m = dental.match(/export const CHAT_MODEL = "([^"]+)"/);
  assert.ok(m, "el bot del dental declara CHAT_MODEL");
  assert.equal(BARBER_BOT_DEFAULT_MODEL, m[1], "barber va con el mismo modelo que el dental");

  // La tarifa tiene que existir en la tabla, o el tope lo cobraría con la más cara.
  const precio = BARBER_BOT_MODEL_PRICES[BARBER_BOT_DEFAULT_MODEL];
  assert.ok(precio, "el modelo por defecto está en la tabla de precios");

  // …y ser la misma que la del dental (pricing-core.ts es la referencia de la casa).
  const tabla = readFileSync(join(ROOT, "src", "lib", "ai-billing", "pricing-core.ts"), "utf8");
  const fila = tabla.match(
    new RegExp(`"${BARBER_BOT_DEFAULT_MODEL}":\\s*\\{\\s*inputUsdPerMtok:\\s*([\\d.]+),\\s*outputUsdPerMtok:\\s*([\\d.]+)`),
  );
  assert.ok(fila, "el modelo está en la tabla de precios del dental");
  assert.equal(precio.inputPerMTokUsd, Number(fila[1]));
  assert.equal(precio.outputPerMTokUsd, Number(fila[2]));

  assert.ok(!BOT_TS.includes('"claude-sonnet-4-6"'), "bot.ts ya no lleva el modelo viejo escrito a mano");
  assert.ok(BOT_TS.includes("BARBER_BOT_AI_MODEL"), "y sigue siendo configurable por env");
});

test("un modelo que no está en la tabla se cobra con la tarifa más cara (frena de más)", () => {
  const caro = botModelPrice("claude-modelo-que-no-existe");
  for (const precio of Object.values(BARBER_BOT_MODEL_PRICES)) {
    assert.ok(caro.inputPerMTokUsd >= precio.inputPerMTokUsd);
    assert.ok(caro.outputPerMTokUsd >= precio.outputPerMTokUsd);
  }
});

test("a la familia 5 se le baja el razonamiento; a los 4.x no se les manda nada", () => {
  assert.deepEqual(botModelRequestExtras("claude-sonnet-5"), {
    thinking: { type: "adaptive" },
    output_config: { effort: "low" },
  });
  assert.deepEqual(botModelRequestExtras("claude-sonnet-5-5"), {
    thinking: { type: "adaptive" },
    output_config: { effort: "low" },
  });
  assert.deepEqual(botModelRequestExtras("claude-sonnet-4-6"), {});
  assert.deepEqual(botModelRequestExtras("claude-haiku-4-5"), {});
  assert.deepEqual(botModelRequestExtras(""), {});

  // Apagarlo del todo solo donde el modelo acepta `disabled`.
  assert.deepEqual(botModelRequestExtras("claude-sonnet-5", "off"), { thinking: { type: "disabled" } });
  assert.deepEqual(
    botModelRequestExtras("claude-sonnet-5-5", "off"),
    { thinking: { type: "adaptive" }, output_config: { effort: "low" } },
    "Sonnet 5.5 rechaza `disabled` con un 400: se queda en adaptativo",
  );
  // Nunca se manda temperature / top_p: la familia 5 los rechaza.
  for (const extra of [botModelRequestExtras("claude-sonnet-5"), botModelRequestExtras("claude-sonnet-5", "off")]) {
    assert.ok(!("temperature" in extra) && !("top_p" in extra) && !("budget_tokens" in extra));
  }
  assert.ok(!/temperature|budget_tokens|top_p/.test(BOT_TS), "bot.ts tampoco los manda");
});

/* ═══════════════ 11. Pausas que caducan ═══════════════ */

test("🔴 toda pausa dura 12 h: la del bot y también la de una persona (decisión de Rafael, igual que el dental)", () => {
  const now = new Date("2026-11-14T18:00:00.000Z");
  const hace = (h: number) => new Date(now.getTime() - h * 3_600_000);
  const delBot = autoPauseReason("El cliente pidió hablar con una persona");
  assert.equal(isAutoBotPause(delBot), true);
  assert.equal(isAutoBotPause("La barbería tomó la conversación"), false);
  assert.equal(isAutoBotPause(null), false);
  assert.equal(BARBER_BOT_PAUSE_MS, 12 * 3_600_000);

  const motivos = [
    delBot,
    "La barbería tomó la conversación",
    "Alguien de la barbería respondió desde el panel",
    "Alguien de la barbería respondió desde su celular",
    null,
  ];
  for (const reason of motivos) {
    assert.equal(botPauseExpired({ reason, pausedAt: hace(11.9) }, now, true), false, `${reason} a las 11.9 h`);
    assert.equal(botPauseExpired({ reason, pausedAt: hace(12) }, now, true), true, `${reason} a las 12 h`);
    // Antes las de una persona eran eternas: con el dueño contestando desde
    // su celular, en dos semanas el bot quedaba apagado para casi todos.
    assert.equal(botPauseExpired({ reason, pausedAt: hace(24 * 30) }, now, false), true, `${reason} al mes`);
  }
});

test("la pausa por fuera de horario se acaba cuando vuelve el horario, no a las 12 h", () => {
  const now = new Date("2026-11-14T18:00:00.000Z");
  const pausa = { reason: BARBER_BOT_PAUSE_OFF_HOURS, pausedAt: new Date(now.getTime() - 60_000) };
  assert.equal(botPauseExpired(pausa, now, false), false, "sigue fuera de horario");
  assert.equal(botPauseExpired(pausa, now, true), true, "ya abrió: el bot vuelve");
  // Y aunque pasen días, mientras siga fuera de horario no se reanuda.
  const vieja = { ...pausa, pausedAt: new Date(now.getTime() - 72 * 3_600_000) };
  assert.equal(botPauseExpired(vieja, now, false), false);
});

test("el motivo de una pausa del bot lleva la marca una sola vez", () => {
  assert.equal(autoPauseReason(BARBER_BOT_PAUSE_OFF_HOURS), BARBER_BOT_PAUSE_OFF_HOURS);
  assert.equal(autoPauseReason("  Se alcanzó   el tope "), "🤖 Se alcanzó el tope");
  assert.equal(autoPauseReason(""), "🤖 El bot pasó la conversación");
  assert.ok(autoPauseReason("x".repeat(500)).length <= 180, "cabe en la columna del motivo");
});

/* ═══════════════ 12. Opciones con botones y notas de voz ═══════════════ */

test("las opciones del bot se limpian: sin vacías, sin repetidas, máximo 10 y mínimo 2", () => {
  assert.deepEqual(
    normalizeBotOptions([{ titulo: " Corte " }, { titulo: "corte" }, { titulo: "" }, { titulo: "Barba", descripcion: "$120" }]),
    [{ title: "Corte" }, { title: "Barba", description: "$120" }],
  );
  assert.deepEqual(normalizeBotOptions(["4 pm", "5 pm"]), [{ title: "4 pm" }, { title: "5 pm" }]);
  assert.deepEqual(normalizeBotOptions([{ titulo: "Solo una" }]), [], "con una sola no hay entre qué elegir");
  assert.deepEqual(normalizeBotOptions("no es lista"), []);
  assert.deepEqual(normalizeBotOptions(null), []);
  const muchas = normalizeBotOptions(Array.from({ length: 25 }, (_, i) => ({ titulo: `Hora ${i}` })));
  assert.equal(muchas.length, BARBER_BOT_OPTIONS_MAX);
  assert.equal(BARBER_BOT_OPTIONS_MAX, 10, "el límite de filas de una lista de Meta");
});

test("el id de una opción del bot se reconoce por su prefijo", () => {
  assert.equal(isBarberBotOptionId("bot:1"), true);
  assert.equal(isBarberBotOptionId("rec.confirmar:abc"), false);
  assert.equal(isBarberBotOptionId(undefined), false);
  assert.equal(isBarberBotOptionId(7), false);
});

test("transcribir una nota de voz cuesta 0.006 USD por minuto, contra el mismo tope", () => {
  // 60 s a 18 pesos por dólar = 0.108 pesos = 108,000 micros.
  assert.equal(botVoiceCostMicros(60, 18), 108_000);
  assert.equal(botVoiceCostMicros(6, 18), 10_800);
  assert.equal(botVoiceCostMicros(0, 18), 1, "ningún audio sale gratis del contador");
  assert.equal(botVoiceCostMicros(Number.NaN, 18), 1);
  // Tres minutos (el máximo que se transcribe) no llegan ni a 35 centavos.
  assert.ok(botVoiceCostMicros(180, 18) < 0.35 * MICROS_PER_MXN);
});

test("el transporte de la voz y de los botones NO vive en el bot: lo importa whatsapp.ts del dental sin editarlo", () => {
  const wa = readFileSync(join(ROOT, "src", "lib", "barber", "whatsapp.ts"), "utf8");
  assert.ok(wa.includes('from "@/lib/whatsapp/bot/nota-de-voz-core"'));
  assert.ok(wa.includes('from "@/lib/whatsapp/interactivo"'));
  // El costo de la voz va al contador del bot de barber, no a un saldo.
  assert.ok(wa.includes("chargeBarberBotVoice"));
  for (const prohibido of ["addAiTokens", "ai-billing", "canSpend", "aiTokenLimitError"]) {
    assert.ok(!wa.includes(prohibido), `barber no toca el Saldo IA del dental (${prohibido})`);
    assert.ok(!BOT_TS.includes(prohibido), `ni desde el bot (${prohibido})`);
  }
});
