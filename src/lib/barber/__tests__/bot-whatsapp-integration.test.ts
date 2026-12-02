// El BOT de barber de punta a punta, entrando por donde entra de verdad:
// el webhook (ingestBarberInbound). Postgres real; Meta, Claude y Whisper
// simulados (ver _wa-arnes.ts).
//
// Lo que hay que demostrar aquí, porque es lo que se le prometió a una
// barbería que ya pagó:
//   · el cliente escribe (o manda una nota de voz, o toca un botón) y sale
//     con cita — creada por el MOTOR sin IA (bot-motor.ts), no por el modelo;
//   · lo que el bot ofrece con botones cierra el ciclo cuando se toca;
//   · el bot no se apaga solo cliente por cliente (pausas que caducan), no
//     le pisa la respuesta a una persona y no deja al cliente callado cuando
//     la IA falla.
//
// Qué llega al modelo: solo lo que el motor no reconoce («me recomiendas algo
// para el cabello rizado»). «hola», «quiero una cita», «cancelar mi cita»,
// «¿dónde están?»… los contesta el motor gratis (ver
// bot-motor-integration.test.ts). Por eso aquí los mensajes que deben llegar
// al modelo usan LIBRE; la agenda se maneja con mensajes y toques.
import {
  borrarTodo,
  crearCita,
  crearCliente,
  crearTienda,
  entrante,
  entranteToque,
  ecoDelCelular,
  entranteVoz,
  enviados,
  instalarFetch,
  limpiar,
  mensajes,
  modelMaxConcurrent,
  modelQueue,
  modelRequests,
  oggDe,
  onGraph,
  prisma,
  restaurarFetch,
  say,
  setAudio,
  setModelDelay,
  setWhisper,
  skip,
  telefono,
  toolResults,
  useTool,
  whisperCalls,
  BASE_LOCAL,
  TOKENS_POR_LLAMADA,
  TZ,
  type Tienda,
} from "./_wa-arnes";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  applyBarberDeliveryStatuses,
  ingestBarberEchoes,
  ingestBarberInbound,
  listBarberThreadMessages,
  listBarberThreads,
  sendBarberManualMessage,
} from "../whatsapp";
import { extraerEventosDelWebhook } from "@/lib/whatsapp/webhook-eventos";
import { readFileSync } from "node:fs";
import {
  BARBER_WA_VOICE_FAILED_REPLY,
  BARBER_WA_VOICE_TOO_LONG_REPLY,
  barberWaTemplate,
} from "../whatsapp-core";
import {
  barberBotGate,
  listBarberBotPauses,
  runBarberBotTurn,
  saveBarberBotSettings,
} from "../bot";
import {
  botTurnCostMicros,
  botVoiceCostMicros,
  isAutoBotPause,
} from "../bot-core";
import { addIsoDays, barberTodayISO } from "../booking-core";
import { dayRowTitle, decodeId } from "../bot-motor-core";
import { saveBarberCancelHours } from "../cancelar-horas";

let P: Tienda;
const MANANA = addIsoDays(barberTodayISO(TZ), 1);
/** Un mensaje que el motor NO reconoce: llega al modelo (IA libre). */
const LIBRE = "me recomiendas algo para el cabello rizado";
const BOT_ON = { enabled: true, aiDailyCapMxn: 50, hours: { mode: "always" } };

/** Lo que cuesta UNA llamada al modelo simulado con la tarifa de Sonnet 5. */
const COSTO_LLAMADA = botTurnCostMicros({
  model: "claude-sonnet-5",
  inputTokens: TOKENS_POR_LLAMADA.input_tokens,
  outputTokens: TOKENS_POR_LLAMADA.output_tokens,
  usdMxn: 18,
});

before(async () => {
  if (!BASE_LOCAL) return;
  process.env.BARBER_ANTHROPIC_API_KEY = "sk-prueba-guionada";
  process.env.OPENAI_API_KEY = "sk-prueba-whisper";
  delete process.env.BARBER_BOT_AI_MODEL;
  delete process.env.BARBER_BOT_AI_THINKING;
  delete process.env.BARBER_BOT_USD_MXN;
  instalarFetch();
  P = await crearTienda({ name: "Barbería El Corte", plan: "PROFESIONAL" });
  await saveBarberBotSettings(P.id, BOT_ON);
});

after(async () => {
  restaurarFetch();
  if (!BASE_LOCAL) return;
  await borrarTodo();
});

beforeEach(() => limpiar());

async function escribe(t: Tienda, phone: string, texto: string) {
  const { value, msg } = entrante(t, phone, texto);
  return ingestBarberInbound(value, msg);
}
async function gastoDeHoy(t: Tienda): Promise<number> {
  const row = await prisma.barberBotUsage.findUnique({
    where: { barbershopId_day: { barbershopId: t.id, day: barberTodayISO(TZ) } },
  });
  return Number(row?.spentMicros ?? 0);
}
const ultimoEnvio = () => enviados()[enviados().length - 1];

/** Lo ÚLTIMO que el bot le mandó al cliente, tal como lo vio Meta. */
interface Salida {
  texto: string;
  tipo: "texto" | "botones" | "lista";
  opciones: { id: string; title: string; description?: string }[];
}
function ultimo(): Salida {
  const env = enviados();
  assert.ok(env.length > 0, "el bot no mandó nada");
  const body = env[env.length - 1].body;
  if (body.type === "interactive") {
    const i = body.interactive;
    if (i.type === "button") {
      return {
        texto: i.body.text,
        tipo: "botones",
        opciones: i.action.buttons.map((b: any) => ({ id: b.reply.id, title: b.reply.title })),
      };
    }
    return {
      texto: i.body.text,
      tipo: "lista",
      opciones: i.action.sections[0].rows.map((r: any) => ({ id: r.id, title: r.title, description: r.description })),
    };
  }
  return { texto: body.text.body, tipo: "texto", opciones: [] };
}
/** Escribe y devuelve lo que el bot contestó (el motor, sin IA). */
async function dice(t: Tienda, phone: string, texto: string): Promise<Salida> {
  await escribe(t, phone, texto);
  return ultimo();
}
/** Toca la opción cuyo título contiene `parte` en lo último que mandó el bot. */
async function toca(t: Tienda, phone: string, parte: string): Promise<Salida> {
  const prev = ultimo();
  const op = prev.opciones.find((o) => o.title.toLowerCase().includes(parte.toLowerCase()));
  assert.ok(op, `no hay opción «${parte}» en: ${prev.opciones.map((o) => o.title).join(" | ")}\n${prev.texto}`);
  const { value, msg } = entranteToque(t, phone, { id: op.id, title: op.title }, prev.tipo === "lista" ? "list_reply" : "button_reply");
  await ingestBarberInbound(value, msg);
  return ultimo();
}
/**
 * Agenda con el motor: servicio → día → franja → PRIMERA hora que ofrezca →
 * confirmar (sin tocar «Sí, agéndala»: devuelve la pantalla de confirmación).
 */
async function hastaConfirmar(t: Tienda, phone: string, servicio: string, diaISO: string, franja = "Tarde"): Promise<Salida> {
  await dice(t, phone, "quiero una cita");
  await toca(t, phone, servicio);
  await toca(t, phone, dayRowTitle(diaISO));
  let s = await toca(t, phone, franja);
  const esHora = (o: { title: string }) => /^\d{1,2}(:\d{2})? ?(am|pm)$/i.test(o.title);
  if (!s.opciones.some(esHora)) s = await toca(t, phone, "Ver más horarios");
  const hora = s.opciones.find(esHora);
  assert.ok(hora, `no hay horas en: ${s.opciones.map((o) => o.title).join(" | ")}`);
  return toca(t, phone, hora.title);
}

/* ═══════════════ Agendar tocando botones, de punta a punta ═══════════════ */

test("🔴 agenda por WhatsApp de punta a punta: servicios → día → hora → cita REAL, sin llamar al modelo", { skip }, async () => {
  const phone = telefono();
  await crearCliente(P, phone, "Rafa Méndez");

  // ── Turno 1: «quiero cita» → el bot ofrece los servicios con botones ──
  let s = await dice(P, phone, "hola, quiero una cita");
  assert.equal(s.tipo, "botones", "sale con botones, no solo texto (dos servicios caben en 3 botones)");
  assert.deepEqual(
    s.opciones.map((o) => o.title),
    ["Barba", "Corte de caballero"],
    "los servicios salen del catálogo real de la barbería, en su orden",
  );
  assert.ok(s.opciones.every((o) => decodeId(o.id)), "cada opción lleva su paso en el id");
  const filas1 = await mensajes(P, phone);
  assert.match(filas1[filas1.length - 1].body ?? "", /🔘 Opciones: Barba · Corte de caballero/);

  // ── Turno 2: TOCA «Corte de caballero» → días con lugar, en lista ──
  s = await toca(P, phone, "Corte");
  assert.equal(s.tipo, "lista");
  assert.ok(s.opciones.length >= 3 && s.opciones.length <= 10, "días reales, nunca más de 10 filas (límite de Meta)");

  // ── Turno 3: el día → franja → horas de la agenda real ──
  s = await toca(P, phone, dayRowTitle(MANANA));
  s = await toca(P, phone, "Tarde");
  s = await toca(P, phone, "Ver más horarios");
  assert.ok(s.opciones.length <= 10);
  assert.ok(s.opciones.some((o) => o.title === "5 pm"), "Beto trabaja de 10 a 20: hay lugar a las 5 pm");
  assert.ok(!s.opciones.some((o) => o.title === "8 pm"), "y a las 8 pm ya no (cierra a las 20:00)");

  // ── Turno 4: TOCA la hora → confirmar → la cita existe ──
  s = await toca(P, phone, "5 pm");
  assert.match(s.texto, /Va tu cita así/);
  assert.match(s.texto, /\$180/, "el precio sale del catálogo");
  s = await toca(P, phone, "Sí, agéndala");
  assert.match(s.texto, /solicitud quedó enviada|quedó confirmada/);

  const cita = await prisma.barberAppointment.findFirst({
    where: { barbershopId: P.id, clientPhone: phone },
    include: { services: true },
  });
  assert.ok(cita, "la cita existe en la agenda");
  assert.equal(cita.source, "WHATSAPP");
  assert.equal(cita.clientName, "Rafa Méndez", "con el nombre de la ficha");
  assert.equal(cita.barberId, P.barberId, "con un barbero concreto, no «cualquiera»");
  assert.equal(Number(cita.services[0].priceAtBooking), 180);
  assert.equal(modelRequests.length, 0, "agendar no gasta IA");

  // Cada mensaje del bot contó contra el cupo del plan… que aquí es ilimitado,
  // pero el contador se mueve igual.
  const shop = await prisma.barbershop.findUniqueOrThrow({ where: { id: P.id } });
  assert.ok(shop.messagesUsedPeriod >= 3);
});

test("🔴 tocar «Sí» en una pregunta del bot NO confirma la visita del recordatorio", { skip }, async () => {
  const phone = telefono();
  const cita = await crearCita(P, { phone, enMinutos: 6 * 60 });
  // El recordatorio es LO ÚLTIMO que le dijimos: un «Sí» escrito lo confirmaría.
  await prisma.barberMessage.create({
    data: {
      barbershopId: P.id,
      direction: "OUTBOUND",
      phone,
      body: "Hola Luis, te recordamos tu visita…",
      templateName: barberWaTemplate("reminder").name,
      status: "DELIVERED",
      appointmentId: cita.id,
    },
  });
  modelQueue.push(say("¡Va! ¿Para qué día la quieres?"));
  const toque = entranteToque(P, phone, { id: "bot:1", title: "Sí" });
  await ingestBarberInbound(toque.value, toque.msg);

  assert.equal(
    (await prisma.barberAppointment.findUniqueOrThrow({ where: { id: cita.id } })).status,
    "PENDING",
    "el toque llevaba el id del bot: no es una respuesta al recordatorio",
  );
  assert.equal(modelRequests.length, 1, "lo atendió el bot");
  assert.match(ultimoEnvio().body.text.body, /¿Para qué día/);
});

test("si Meta rechaza los botones, el MISMO mensaje sale como texto con las opciones numeradas", { skip }, async () => {
  const phone = telefono();
  onGraph((call) =>
    call.body?.type === "interactive"
      ? { status: 400, json: { error: { code: 131009, message: "(#131009) Parameter value is not valid" } } }
      : null,
  );
  await escribe(P, phone, "quiero una cita");

  const salidas = enviados();
  assert.equal(salidas.length, 2, "un intento con botones y el respaldo");
  assert.equal(salidas[0].body.type, "interactive");
  assert.equal(salidas[1].body.type, "text");
  const preguntaDelMotor = salidas[0].body.interactive.body.text;
  assert.match(preguntaDelMotor, /servicio/i);
  // Cada opción lleva su descripción (precio y duración) tal como salía en el botón.
  const esperado = `${preguntaDelMotor}\n\n1. Barba — $120 · 20 min\n2. Corte de caballero — $180 · 30 min`;
  assert.equal(salidas[1].body.text.body, esperado);
  assert.equal(modelRequests.length, 0, "lo armó el motor: sin IA");

  const filas = (await mensajes(P, phone)).filter((r) => r.direction === "OUTBOUND");
  assert.equal(filas.length, 1, "en la bandeja queda UN mensaje");
  assert.equal(filas[0].status, "SENT");
  assert.equal(filas[0].body, esperado, "y es lo que el cliente leyó");
});

/* ═══════════════ El modelo ═══════════════ */

test("🔴 el bot llama a Sonnet 5 (el del dental), con razonamiento al mínimo, y se cobra a su tarifa", { skip }, async () => {
  const antes = await gastoDeHoy(P);
  modelQueue.push(say("¡Qué onda! ¿En qué te ayudo?"));
  await escribe(P, telefono(), LIBRE);

  const [req] = modelRequests;
  assert.equal(req.model, "claude-sonnet-5");
  assert.deepEqual(req.raw.thinking, { type: "adaptive" });
  assert.deepEqual(req.raw.output_config, { effort: "low" });
  assert.equal(req.raw.temperature, undefined, "Sonnet 5 rechaza temperature");
  assert.ok(req.raw.max_tokens >= 1500, "con margen para el razonamiento y el tokenizador nuevo");
  assert.ok(
    req.raw.tools.some((t: any) => t.name === "iniciar_flujo"),
    "tiene la herramienta que le cede la cita al motor",
  );
  assert.equal((await gastoDeHoy(P)) - antes, COSTO_LLAMADA, "2 / 10 USD por millón, no 3 / 15");

  // Sigue siendo configurable por env, sin redeploy.
  process.env.BARBER_BOT_AI_MODEL = "claude-sonnet-4-6";
  try {
    limpiar();
    modelQueue.push(say("Hola."));
    await escribe(P, telefono(), LIBRE);
    assert.equal(modelRequests[0].model, "claude-sonnet-4-6");
    assert.equal(modelRequests[0].raw.thinking, undefined, "a un 4.x no se le manda thinking");
    assert.equal(modelRequests[0].raw.output_config, undefined);
  } finally {
    delete process.env.BARBER_BOT_AI_MODEL;
  }
});

test("en la última vuelta el modelo ya no puede pedir herramientas (tool_choice none)", { skip }, async () => {
  const phone = telefono();
  // Cuatro vueltas pidiendo herramientas: la quinta tiene que contestar.
  for (let i = 0; i < 4; i++) modelQueue.push(useTool("listar_servicios", {}));
  modelQueue.push(say("Tenemos corte y barba."));
  await escribe(P, phone, LIBRE);

  assert.equal(modelRequests.length, 5);
  assert.equal(modelRequests[3].raw.tool_choice, undefined);
  assert.deepEqual(modelRequests[4].raw.tool_choice, { type: "none" });
  assert.ok(modelRequests[4].raw.tools.length > 0, "las herramientas siguen declaradas (el hilo las nombra)");
  assert.match(ultimoEnvio().body.text.body, /corte y barba/);
});

/* ═══════════════ Cuando la IA falla a media tarea ═══════════════ */

test("🔴 la IA se cae: se reintenta UNA vez y, si sigue caída, el cliente no se queda callado", { skip }, async () => {
  const original = globalThis.fetch;
  const caer = (hastaLaLlamada: number) => {
    let llamadas = 0;
    globalThis.fetch = (async (url: any, init: any) => {
      if (String(url).includes("api.anthropic.com") && ++llamadas <= hastaLaLlamada) {
        return new Response(JSON.stringify({ error: { type: "overloaded_error" } }), { status: 529 });
      }
      return original(url, init);
    }) as typeof fetch;
    return () => llamadas;
  };

  // Una caída momentánea: el reintento contesta y el cliente recibe la respuesta del modelo.
  const p1 = telefono();
  let llamadas = caer(1);
  try {
    modelQueue.push(say("Un buen tip: lávalo con agua tibia. 💈"));
    await escribe(P, p1, LIBRE);
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(llamadas(), 2, "la llamada caída se reintentó UNA vez");
  assert.equal(ultimoEnvio().body.text.body, "Un buen tip: lávalo con agua tibia. 💈");
  assert.equal((await listBarberBotPauses(P.id)).some((p) => p.phone === p1), false, "y el hilo no se pausa");

  // Sigue caída: UN reintento y no más; el cliente se entera y el hilo pasa a una persona.
  limpiar();
  const p2 = telefono();
  llamadas = caer(99);
  try {
    await escribe(P, p2, LIBRE);
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(llamadas(), 2, "un solo reintento");
  assert.match(ultimoEnvio().body.text.body, /paso esto con alguien de la barbería/);
  const [pausa] = (await listBarberBotPauses(P.id)).filter((p) => p.phone === p2);
  assert.ok(pausa, "el hilo queda para una persona");
  assert.equal(isAutoBotPause(pausa.reason), true, "pausa del bot: si nadie la toma, caduca a las 12 h");
});

/* ═══════════════ Pausas: el bot no se apaga solo para siempre ═══════════════ */

test("🔴 fuera de horario avisa UNA vez (gratis y sin pausar), y al volver el horario el bot sigue normal", { skip }, async () => {
  const phone = telefono();
  // Ningún día activo: siempre fuera de horario.
  await saveBarberBotSettings(P.id, { ...BOT_ON, hours: { mode: "custom", days: [] } });
  try {
    await escribe(P, phone, "una duda sobre mi barba");
    assert.equal(enviados().length, 1);
    assert.match(ultimoEnvio().body.text.body, /Ahorita no estamos en línea/);
    assert.equal(modelRequests.length, 0, "sin gastar IA");
    // El aviso ya NO pausa el hilo ni calla al bot.
    assert.equal((await listBarberBotPauses(P.id)).some((p) => p.phone === phone), false);

    // Segundo mensaje del día, todavía fuera de horario: no se repite el aviso
    // y el bot sigue como de día (aquí, la IA libre).
    limpiar();
    modelQueue.push(say("Cuéntame, ¿qué tanto te quieres dejar la barba?"));
    await escribe(P, phone, "otra duda sobre mi barba");
    assert.equal(modelRequests.length, 1);
    assert.equal(enviados().length, 1);
    assert.equal(ultimoEnvio().body.text.body, "Cuéntame, ¿qué tanto te quieres dejar la barba?");
  } finally {
    await saveBarberBotSettings(P.id, BOT_ON);
  }

  // Ya en horario: el siguiente mensaje lo atiende el bot, sin aviso ni pausa.
  limpiar();
  modelQueue.push(say("¡Buenos días! Para la barba te sirve un aceite ligero."));
  await escribe(P, phone, "una duda más sobre mi barba");
  assert.equal(modelRequests.length, 1);
  assert.match(ultimoEnvio().body.text.body, /aceite ligero/);
  assert.equal((await listBarberBotPauses(P.id)).some((p) => p.phone === phone), false);
});

test("🔴 toda pausa caduca a las 12 h —del bot o de una persona— y la lista solo enseña las vigentes", { skip }, async () => {
  const horas = (n: number) => new Date(Date.now() - n * 3_600_000);
  const reciente = telefono();
  const vieja = telefono();
  const dePersonaReciente = telefono();
  const dePersonaVieja = telefono();
  await prisma.barberBotPause.createMany({
    data: [
      { barbershopId: P.id, phone: reciente, reason: "🤖 El cliente pidió hablar con una persona", pausedAt: horas(2) },
      { barbershopId: P.id, phone: vieja, reason: "🤖 El bot no pudo responder", pausedAt: horas(13) },
      { barbershopId: P.id, phone: dePersonaReciente, reason: "La barbería tomó la conversación", pausedAt: horas(3) },
      { barbershopId: P.id, phone: dePersonaVieja, reason: "Alguien de la barbería respondió desde su celular", pausedAt: horas(72) },
    ],
  });

  assert.deepEqual(await barberBotGate(P.id, reciente), { open: false, reason: "paused" });
  assert.deepEqual(await barberBotGate(P.id, vieja), { open: true, reason: null });
  assert.deepEqual(await barberBotGate(P.id, dePersonaReciente), { open: false, reason: "paused" });
  assert.deepEqual(
    await barberBotGate(P.id, dePersonaVieja),
    { open: true, reason: null },
    "una persona lo tomó hace 3 días y no volvió a escribir: el bot regresa solo",
  );

  // La pantalla «Conversaciones que atiendes tú» no arrastra las caducadas.
  const lista = (await listBarberBotPauses(P.id)).map((p) => p.phone);
  assert.ok(lista.includes(reciente) && lista.includes(dePersonaReciente));
  assert.ok(!lista.includes(vieja) && !lista.includes(dePersonaVieja), "las de más de 12 h ya no se listan");

  modelQueue.push(say("Aquí sigo, ¿qué necesitas?"));
  modelQueue.push(say("¡Hola de nuevo!"));
  await escribe(P, vieja, "oigan");
  await escribe(P, dePersonaVieja, "oigan");
  assert.equal(modelRequests.length, 2, "nadie atendió en 12 h: el bot vuelve en los dos");
  await escribe(P, reciente, "oigan");
  await escribe(P, dePersonaReciente, "oigan");
  assert.equal(modelRequests.length, 2, "las recientes siguen en manos de una persona");
});

test("🔴 si alguien de la barbería contesta a mano, el bot se calla en ese hilo", { skip }, async () => {
  const phone = telefono();
  modelQueue.push(say("¡Hola! ¿En qué te ayudo?"));
  await escribe(P, phone, LIBRE);
  assert.equal(modelRequests.length, 1);

  const r = await sendBarberManualMessage({ barbershopId: P.id, phone, body: "Soy Beto, yo te atiendo." });
  assert.equal(r.ok, true);
  const [pausa] = (await listBarberBotPauses(P.id)).filter((p) => p.phone === phone);
  assert.ok(pausa, "el hilo queda en pausa");
  assert.equal(isAutoBotPause(pausa.reason), false, "es una pausa de PERSONA (dura 12 h desde su última respuesta)");

  // Ni el modelo ni el motor (que contestaría «quiero una cita» gratis) le pisan la respuesta.
  limpiar();
  await escribe(P, phone, "va, ¿a qué hora?");
  await escribe(P, phone, "quiero una cita");
  assert.equal(modelRequests.length, 0, "el bot no le pisa la respuesta");
  assert.equal(enviados().length, 0);
});

test("pedir una persona pausa el hilo sin gastar IA; y el bot no lee lo que nunca llegó", { skip }, async () => {
  const phone = telefono();
  // Un recordatorio en cola (PENDING) y una respuesta que Meta rechazó (FAILED):
  // ninguna de las dos la leyó el cliente.
  await prisma.barberMessage.createMany({
    data: [
      { barbershopId: P.id, direction: "OUTBOUND", phone, body: "RECORDATORIO EN COLA", status: "PENDING" },
      { barbershopId: P.id, direction: "OUTBOUND", phone, body: "RESPUESTA RECHAZADA", status: "FAILED" },
    ],
  });
  modelQueue.push(say("¡Hola!"));
  await escribe(P, phone, LIBRE);
  const hilo = JSON.stringify(modelRequests[0].messages);
  assert.ok(!hilo.includes("RECORDATORIO EN COLA") && !hilo.includes("RESPUESTA RECHAZADA"));

  limpiar();
  await escribe(P, phone, "quiero hablar con una persona");
  assert.equal(modelRequests.length, 0);
  assert.match(ultimoEnvio().body.text.body, /Ya le avisé a alguien de la barbería/);
  const [pausa] = (await listBarberBotPauses(P.id)).filter((p) => p.phone === phone);
  assert.equal(isAutoBotPause(pausa.reason), true, "pausa del bot: si nadie la toma, caduca a las 12 h");
});

/* ═══════════════ Notas de voz ═══════════════ */

test("🔴 una nota de voz se transcribe, el bot la atiende como texto y el costo va al tope de IA", { skip }, async () => {
  const phone = telefono();
  const antes = await gastoDeHoy(P);
  setWhisper({ text: "  Oye, me recomiendas algo   para el cabello rizado ", duration: 6 });
  modelQueue.push(say("¡Va! Para el cabello rizado, una crema ligera y sin lavarlo diario."));

  const { value, msg } = entranteVoz(P, phone);
  assert.equal(await ingestBarberInbound(value, msg), true);

  assert.equal(whisperCalls, 1);
  const [entrada] = (await mensajes(P, phone)).filter((r) => r.direction === "INBOUND");
  assert.equal(entrada.body, "🎤 Nota de voz: Oye, me recomiendas algo para el cabello rizado");
  assert.ok(entrada.templateName?.startsWith("attach:"), "el audio se conserva en la bandeja (por media id)");

  // El modelo leyó la transcripción como mensaje del cliente.
  const ultimoUsuario = modelRequests[0].messages.filter((m: any) => m.role === "user").pop();
  assert.match(ultimoUsuario.content, /me recomiendas algo para el cabello rizado/);
  assert.match(ultimoEnvio().body.text.body, /crema ligera/);

  // El costo: transcripción (6 s) + una llamada al modelo, en barber_bot_usage.
  assert.equal((await gastoDeHoy(P)) - antes, botVoiceCostMicros(6, 18) + COSTO_LLAMADA);

  // Si lo que dijo lo entiende el motor («quiero una cita») no hay llamada al
  // modelo: solo se cobra la transcripción.
  limpiar();
  const antes2 = await gastoDeHoy(P);
  setWhisper({ text: "quiero una cita", duration: 4 });
  const v2 = entranteVoz(P, telefono());
  await ingestBarberInbound(v2.value, v2.msg);
  assert.equal(whisperCalls, 1);
  assert.equal(modelRequests.length, 0);
  assert.match(ultimo().texto, /servicio/i);
  assert.equal((await gastoDeHoy(P)) - antes2, botVoiceCostMicros(4, 18));
});

test("🔴 G1 — lo que dice una nota de voz NUNCA decide sobre el recordatorio: va al bot", { skip }, async () => {
  const recordada = async (phone: string) => {
    const cita = await crearCita(P, { phone, enMinutos: 7 * 60 });
    await prisma.barberMessage.create({
      data: {
        barbershopId: P.id,
        direction: "OUTBOUND",
        phone,
        body: "Hola Luis, te recordamos tu visita…",
        templateName: barberWaTemplate("reminder").name,
        status: "READ",
        appointmentId: cita.id,
      },
    });
    return cita;
  };
  const estado = async (id: string) =>
    (await prisma.barberAppointment.findUniqueOrThrow({ where: { id } })).status;

  // Aunque el transcriptor devuelva EXACTAMENTE la palabra que, escrita,
  // confirmaría o pediría cancelar el recordatorio: por voz no cuenta. Lo oído
  // va al bot: «Cancelar» / «cancela» lo entiende el motor, que PREGUNTA con
  // botones (no cancela); lo demás se lo contesta el modelo.
  const casos = [
    { oido: "Cancelar", motor: true },
    { oido: "confirmar", motor: false },
    { oido: "Sí", motor: false },
    { oido: "No puedo ir, cancela", motor: true },
  ];
  for (const { oido, motor } of casos) {
    limpiar();
    const phone = telefono();
    const cita = await recordada(phone);
    setWhisper({ text: oido, duration: 2 });
    if (!motor) modelQueue.push(say("Te escuché. ¿Quieres que revise tu visita?"));
    const { value, msg } = entranteVoz(P, phone);
    await ingestBarberInbound(value, msg);

    assert.equal(await estado(cita.id), "PENDING", `oír «${oido}» no toca la visita`);
    const texto = ultimo().texto;
    if (motor) {
      assert.equal(modelRequests.length, 0, "lo atendió el motor");
      assert.match(texto, /¿Cancelo tu cita/, "pregunta; cancelar exige un toque");
    } else {
      assert.equal(modelRequests.length, 1, "lo atendió el bot");
      assert.match(texto, /Te escuché/);
    }
    assert.ok(!/¿Cancelo tu visita|está confirmada|quedó cancelada/.test(texto), "no es la respuesta del recordatorio");
  }
});

test("🔴 con 2 h configuradas, el bot tampoco cancela ni mueve a menos de 2 horas: contesta con el teléfono de la barbería", { skip }, async () => {
  const r = await saveBarberCancelHours(P.id, 2);
  assert.ok(r.ok, "falta sql/barber_cancelar_horas.sql en la base de pruebas");
  try {
    const aviso = /menos de 2 horas.*55 1234 5678/s;
    const estado = async (id: string) =>
      (await prisma.barberAppointment.findUniqueOrThrow({ where: { id } })).status;

    // Cancelar una visita que empieza en 90 minutos.
    const p1 = telefono();
    const c1 = await crearCita(P, { phone: p1, enMinutos: 90 });
    await escribe(P, p1, "cancela mi cita de al rato");
    assert.equal(await estado(c1.id), "PENDING", "la cita sigue en pie");
    assert.match(ultimo().texto, aviso);
    assert.equal(modelRequests.length, 0, "el aviso lo da el motor: sin IA");

    // Moverla, igual.
    limpiar();
    const p2 = telefono();
    const c2 = await crearCita(P, { phone: p2, enMinutos: 100 });
    const antes = (await prisma.barberAppointment.findUniqueOrThrow({ where: { id: c2.id } })).startAt;
    await escribe(P, p2, "necesito cambiar mi cita");
    const despues = (await prisma.barberAppointment.findUniqueOrThrow({ where: { id: c2.id } })).startAt;
    assert.equal(despues.getTime(), antes.getTime(), "no se movió");
    assert.match(ultimo().texto, aviso);

    // Con más de 2 horas, cancelar funciona como siempre.
    limpiar();
    const p3 = telefono();
    const cli3 = await crearCliente(P, p3);
    const c3 = await crearCita(P, { phone: p3, enMinutos: 5 * 60, clientId: cli3.id });
    let s = await dice(P, p3, "cancela mi cita");
    assert.match(s.texto, /¿Cancelo tu cita/);
    s = await toca(P, p3, "Sí, cancelar");
    assert.match(s.texto, /quedó cancelada/);
    assert.equal(await estado(c3.id), "CANCELLED");
  } finally {
    await saveBarberCancelHours(P.id, 0);
  }
});

test("audio demasiado largo o que no se pudo escuchar: se le pide que lo escriba", { skip }, async () => {
  // 4 minutos: ni se manda a transcribir.
  const p1 = telefono();
  setAudio(oggDe(240));
  let v = entranteVoz(P, p1);
  await ingestBarberInbound(v.value, v.msg);
  assert.equal(whisperCalls, 0, "no se paga por un audio que no se va a usar");
  assert.equal(ultimoEnvio().body.text.body, BARBER_WA_VOICE_TOO_LONG_REPLY);
  assert.match((await mensajes(P, p1))[0].body ?? "", /el bot no la transcribió/);
  assert.equal(modelRequests.length, 0);

  // El transcriptor falla.
  limpiar();
  const p2 = telefono();
  setWhisper(null);
  v = entranteVoz(P, p2);
  await ingestBarberInbound(v.value, v.msg);
  assert.equal(ultimoEnvio().body.text.body, BARBER_WA_VOICE_FAILED_REPLY);
  assert.equal(modelRequests.length, 0);
  for (const texto of [BARBER_WA_VOICE_TOO_LONG_REPLY, BARBER_WA_VOICE_FAILED_REPLY]) {
    assert.ok(!/cl[ií]nica/i.test(texto), "los avisos hablan de la barbería, no del dental");
  }
});

test("🔴 con el bot apagado o en pausa el audio NO se transcribe y queda para el equipo; sin tope de IA tampoco se transcribe (no se gasta) pero el cliente SÍ recibe respuesta", { skip }, async () => {
  // Bot apagado.
  const apagada = await crearTienda({ plan: "PROFESIONAL" });
  let v = entranteVoz(apagada, telefono());
  assert.equal(await ingestBarberInbound(v.value, v.msg), true);

  // Plan sin bot (Avanzado), aunque lo tenga "encendido".
  const avanzado = await crearTienda({ plan: "AVANZADO" });
  await saveBarberBotSettings(avanzado.id, BOT_ON);
  v = entranteVoz(avanzado, telefono());
  await ingestBarberInbound(v.value, v.msg);

  // Hilo en manos de una persona.
  const enPausa = telefono();
  await prisma.barberBotPause.create({
    data: { barbershopId: P.id, phone: enPausa, reason: "La barbería tomó la conversación" },
  });
  v = entranteVoz(P, enPausa);
  await ingestBarberInbound(v.value, v.msg);

  // Tope diario de IA en cero.
  const sinTope = await crearTienda({ plan: "PROFESIONAL" });
  await saveBarberBotSettings(sinTope.id, { ...BOT_ON, aiDailyCapMxn: 0 });
  v = entranteVoz(sinTope, telefono());
  await ingestBarberInbound(v.value, v.msg);

  assert.equal(whisperCalls, 0, "ninguno se mandó a transcribir");
  assert.equal(modelRequests.length, 0);
  // Apagado, plan sin bot y en pausa: no se le promete nada, el audio queda para el equipo.
  // Sin tope de IA: el bot NO se calla («No pude escuchar tu audio, ¿me lo escribes?»).
  const salidas = enviados();
  assert.equal(salidas.length, 1, "solo el que no tuvo con qué transcribir recibe respuesta");
  assert.equal(salidas[0].body.interactive?.body?.text ?? salidas[0].body.text?.body, "No pude escuchar tu audio, ¿me lo escribes? 🙏");
  const fila = (await mensajes(P, enPausa))[0];
  assert.equal(fila.body, "🎤 Te mandaron una nota de voz");
  assert.equal(await gastoDeHoy(sinTope), 0);
});

test("sin OPENAI_API_KEY no se rompe nada: el audio queda en la bandeja y el cliente recibe «No pude escuchar tu audio»", { skip }, async () => {
  const guardada = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    const phone = telefono();
    const v = entranteVoz(P, phone);
    assert.equal(await ingestBarberInbound(v.value, v.msg), true);
    assert.equal(whisperCalls, 0);
    assert.equal(enviados().length, 1);
    assert.match(JSON.stringify(enviados()[0].body), /No pude escuchar tu audio/);
    assert.equal((await mensajes(P, phone))[0].body, "🎤 Te mandaron una nota de voz");
  } finally {
    process.env.OPENAI_API_KEY = guardada;
  }
});

test("nota de voz fuera del horario del bot: no se transcribe, pero recibe el aviso de horario", { skip }, async () => {
  const phone = telefono();
  await saveBarberBotSettings(P.id, { ...BOT_ON, hours: { mode: "custom", days: [] } });
  try {
    const v = entranteVoz(P, phone);
    await ingestBarberInbound(v.value, v.msg);
    assert.equal(whisperCalls, 0);
    assert.match(ultimoEnvio().body.text.body, /Ahorita no estamos en línea/);
  } finally {
    await saveBarberBotSettings(P.id, BOT_ON);
  }
});

/* ═══════════════ Las herramientas contra la agenda real ═══════════════ */

test("«mis citas» y «cancelar» encuentran la cita por la FICHA aunque el teléfono de la cita sea otro", { skip }, async () => {
  const phone = telefono();
  const cliente = await crearCliente(P, phone, "Paco Díaz");
  // Cita creada en el panel cuando la ficha tenía otro número.
  const cita = await crearCita(P, { phone: telefono(), enMinutos: 30 * 60, clientId: cliente.id });

  let s = await dice(P, phone, "¿cuándo es mi cita?");
  assert.match(s.texto, /Tus próximas citas/, "el bot ve la cita del cliente");
  assert.match(s.texto, /Corte de caballero/);

  s = await dice(P, phone, "cancela mi cita porfa");
  assert.match(s.texto, /¿Cancelo tu cita/);
  s = await toca(P, phone, "Sí, cancelar");
  assert.match(s.texto, /quedó cancelada/);
  assert.equal(
    (await prisma.barberAppointment.findUniqueOrThrow({ where: { id: cita.id } })).status,
    "CANCELLED",
  );
  assert.equal(modelRequests.length, 0);
});

test("una sucursal hereda el plan de su matriz: el bot contesta", { skip }, async () => {
  const matriz = await crearTienda({ plan: "PROFESIONAL", conectada: false });
  const sucursal = await crearTienda({ plan: "BASICO" });
  await prisma.barbershop.update({ where: { id: sucursal.id }, data: { parentId: matriz.id } });
  await saveBarberBotSettings(sucursal.id, BOT_ON);

  modelQueue.push(say("¡Hola! Aquí la sucursal."));
  const phone = telefono();
  await prisma.barberMessage.create({
    data: { barbershopId: sucursal.id, direction: "INBOUND", phone, body: LIBRE, status: "DELIVERED" },
  });
  const turno = await runBarberBotTurn({ barbershopId: sucursal.id, phone, text: LIBRE });
  assert.equal(turno.skipped, null);
  assert.match(turno.reply ?? "", /Aquí la sucursal/);

  // …y si la matriz deja de pagar, la sucursal tampoco tiene bot (ni el motor ni la IA).
  await prisma.barbershop.update({ where: { id: matriz.id }, data: { subscriptionStatus: "canceled" } });
  for (const texto of [LIBRE, "hola"]) {
    const sinPago = await runBarberBotTurn({ barbershopId: sucursal.id, phone, text: texto });
    assert.equal(sinPago.reply, null, texto);
    assert.equal(sinPago.skipped, "subscriptionInactive", texto);
  }
});

/* ═══════ G2 — lo que el dueño contesta desde SU celular (coexistence) ═══════ */

/** Pasa el webhook de Meta por el mismo extractor que usa la ruta y lo ingiere. */
async function llegaEco(body: unknown): Promise<boolean[]> {
  const out: boolean[] = [];
  for (const evento of extraerEventosDelWebhook(body)) {
    assert.equal(evento.tipo, "ecos", "Meta lo manda en el campo smb_message_echoes");
    out.push(await ingestBarberEchoes((evento as any).value));
  }
  return out;
}

test("🔴 G2 — la respuesta del dueño desde su celular entra a la bandeja, baja los «sin leer» y pausa el bot", { skip }, async () => {
  const phone = telefono();
  // El mensaje del cliente ya está en la bandeja, sin contestar («sin leer»):
  // así lo ve el dueño cuando decide responder desde su celular.
  await prisma.barberMessage.create({
    data: { barbershopId: P.id, direction: "INBOUND", phone, body: "¿tienes lugar hoy?", status: "DELIVERED" },
  });
  let hilo = (await listBarberThreads(P.id)).find((t) => t.phone === phone);
  assert.equal(hilo?.unread, 1);

  // El barbero contesta desde la app de WhatsApp Business de su celular.
  const eco = ecoDelCelular(P, phone, { texto: "sí, vente a las 5" });
  assert.deepEqual(await llegaEco(eco), [true]);

  const filas = await mensajes(P, phone);
  const saliente = filas.find((r) => r.direction === "OUTBOUND");
  assert.ok(saliente, "el eco quedó guardado");
  assert.equal(saliente.body, "sí, vente a las 5");
  assert.equal(saliente.status, "SENT", "nace ENVIADO: no entra a la cola ni se reenvía");
  assert.ok(saliente.waMessageId?.startsWith("wamid.ECO"));
  assert.equal(enviados().length, 0, "nosotros no mandamos nada: ya lo mandó él");

  // Aparece en la conversación del panel y el hilo deja de estar «sin leer».
  const conversacion = await listBarberThreadMessages(P.id, phone);
  assert.deepEqual(
    conversacion.messages.map((m) => [m.direction, m.body]),
    [
      ["INBOUND", "¿tienes lugar hoy?"],
      ["OUTBOUND", "sí, vente a las 5"],
    ],
  );
  hilo = (await listBarberThreads(P.id)).find((t) => t.phone === phone);
  assert.equal(hilo?.unread, 0);
  assert.equal(hilo?.lastDirection, "OUTBOUND");

  // El bot de ese hilo queda en pausa, a nombre de una persona.
  const [pausa] = (await listBarberBotPauses(P.id)).filter((p) => p.phone === phone);
  assert.equal(pausa?.reason, "Alguien de la barbería respondió desde su celular");
  assert.equal(isAutoBotPause(pausa.reason), false);

  // 🔴 El cliente sigue la plática: el bot NO contesta encima del barbero.
  await escribe(P, phone, "va, a las 5");
  assert.equal(modelRequests.length, 0, "el bot no se mete");
  assert.equal(enviados().length, 0);

  // Y el estado de entrega de Meta le llega a ese mensaje, como a cualquiera.
  await applyBarberDeliveryStatuses(P.phoneNumberId, [{ id: saliente.waMessageId, status: "read" }]);
  assert.equal((await mensajes(P, phone)).find((r) => r.id === saliente.id)?.status, "READ");
});

test("🔴 G2 — sin el eco, el bot SÍ habría contestado encima (control)", { skip }, async () => {
  const phone = telefono();
  await prisma.barberMessage.create({
    data: { barbershopId: P.id, direction: "INBOUND", phone, body: "¿tienes lugar hoy?", status: "DELIVERED" },
  });
  modelQueue.push(say("¡Claro! ¿Qué servicio quieres?"));
  await escribe(P, phone, "va, a las 5");
  assert.equal(modelRequests.length, 1, "esto es lo que pasaba antes de G2");
});

test("G2 — el eco no se duplica (reintentos de Meta), ni cuenta como «persona» un mensaje que mandamos nosotros", { skip }, async () => {
  const phone = telefono();
  const eco = ecoDelCelular(P, phone, { texto: "ahorita te atiendo", id: `wamid.ECO.DUP.${phone}` });
  await Promise.all([llegaEco(eco), llegaEco(eco), llegaEco(eco)]);
  assert.equal(
    (await mensajes(P, phone)).filter((r) => r.direction === "OUTBOUND").length,
    1,
    "tres entregas del mismo eco, una sola fila",
  );

  // Un mensaje que salió por NUESTRA API (el bot) y que Meta devolviera como
  // eco: ya tiene su fila con ese wamid. No se duplica y NO pausa al bot.
  const p2 = telefono();
  await escribe(P, p2, "hola"); // lo contesta el motor (saludo), por nuestra API
  const delBot = (await mensajes(P, p2)).find((r) => r.direction === "OUTBOUND");
  assert.ok(delBot?.waMessageId);
  await llegaEco(ecoDelCelular(P, p2, { texto: "¡Hola! ¿En qué te ayudo?", id: delBot.waMessageId }));
  assert.equal((await mensajes(P, p2)).filter((r) => r.direction === "OUTBOUND").length, 1);
  assert.equal((await listBarberBotPauses(P.id)).some((p) => p.phone === p2), false, "el bot no se pausa a sí mismo");
});

test("G2 — una foto desde el celular también cuenta; un eco sin contenido o de otro número, no", { skip }, async () => {
  const phone = telefono();
  await llegaEco(ecoDelCelular(P, phone, { tipo: "image" }));
  const [foto] = await mensajes(P, phone);
  assert.equal(foto.body, "📷 Foto enviada desde el celular de la barbería");
  assert.equal((await listBarberBotPauses(P.id)).some((p) => p.phone === phone), true);

  // «Borrar para todos» / editar: no trae contenido. No se inventa una fila.
  const p2 = telefono();
  await llegaEco(ecoDelCelular(P, p2, { tipo: "revoke" }));
  await llegaEco(ecoDelCelular(P, p2, { texto: "   " }));
  assert.equal((await mensajes(P, p2)).length, 0);
  assert.equal((await listBarberBotPauses(P.id)).some((p) => p.phone === p2), false);

  // Un número que no es de ninguna barbería: no es nuestro.
  const ajeno = ecoDelCelular({ ...P, phoneNumberId: "numero-de-nadie" }, telefono(), { texto: "hola" });
  assert.deepEqual(await llegaEco(ajeno), [false]);
  assert.equal(await ingestBarberEchoes({}), false);
  assert.equal(await ingestBarberEchoes(null), false);
});

test("🔴 G2 — la pausa «la tomó una persona» dura 12 h desde su ÚLTIMA respuesta, y luego el bot vuelve solo", { skip }, async () => {
  const phone = telefono();
  await llegaEco(ecoDelCelular(P, phone, { texto: "te veo a las 5" }));

  // 11 horas después sigue en pausa…
  await prisma.barberBotPause.updateMany({
    where: { barbershopId: P.id, phone },
    data: { pausedAt: new Date(Date.now() - 11 * 3_600_000) },
  });
  assert.deepEqual(await barberBotGate(P.id, phone), { open: false, reason: "paused" });

  // …el barbero vuelve a contestar desde el celular: las 12 h cuentan de nuevo.
  await llegaEco(ecoDelCelular(P, phone, { texto: "ya voy saliendo" }));
  const [pausa] = (await listBarberBotPauses(P.id)).filter((p) => p.phone === phone);
  assert.ok(Date.now() - new Date(pausa.pausedAt).getTime() < 60_000, "la pausa se renovó con la respuesta nueva");

  // 13 horas sin que nadie de la barbería escriba: el bot atiende otra vez.
  await prisma.barberBotPause.updateMany({
    where: { barbershopId: P.id, phone },
    data: { pausedAt: new Date(Date.now() - 13 * 3_600_000) },
  });
  modelQueue.push(say("¡Hola! ¿Te agendo algo?"));
  await escribe(P, phone, LIBRE);
  assert.equal(modelRequests.length, 1, "pasadas las 12 h el bot vuelve solo");
  assert.equal((await listBarberBotPauses(P.id)).some((p) => p.phone === phone), false);
});

test("G2 — con el bot apagado el eco igual entra a la bandeja (y no deja pausas sueltas)", { skip }, async () => {
  const sinBot = await crearTienda({ plan: "AVANZADO" });
  const phone = telefono();
  await llegaEco(ecoDelCelular(sinBot, phone, { texto: "sí hay lugar" }));
  assert.equal((await mensajes(sinBot, phone))[0].body, "sí hay lugar");
  assert.equal((await listBarberBotPauses(sinBot.id)).length, 0);
});

test("G2 — el webhook compartido deriva los ecos a barber SOLO cuando el número no es de una clínica", () => {
  const ruta = readFileSync("src/app/api/whatsapp/webhook/route.ts", "utf8");
  const inicio = ruta.indexOf("async function ingestBusinessAppEchoes");
  assert.ok(inicio > 0);
  const funcion = ruta.slice(inicio, ruta.indexOf("\nasync function ", inicio + 10) > 0 ? ruta.indexOf("\nasync function ", inicio + 10) : undefined);
  const rama = funcion.slice(funcion.indexOf("if (!clinic) {"), funcion.indexOf("for (let i = 0; i < echoes.length; i++)"));
  assert.ok(rama.includes('await import("@/lib/barber/whatsapp")'), "import dinámico");
  assert.ok(rama.includes("ingestBarberEchoes(value)"));
  assert.ok(rama.includes("try {") && rama.includes("} catch (e) {"), "dentro de try/catch");
  assert.ok(rama.trimEnd().endsWith("return;\n  }"), "y la rama termina en return, como antes");
  // Nada de barber fuera de esa rama dentro de la función de ecos.
  assert.equal(funcion.split("barber").length - 1, rama.split("barber").length - 1);
});

/* ═══════ G3 — el bot dice la verdad cuando la cita nace PENDIENTE ═══════ */

test("🔴 G3 — política manual: el bot dice «solicitud», no «agendada», y no promete un aviso", { skip }, async () => {
  const phone = telefono();
  let s = await hastaConfirmar(P, phone, "Corte", addIsoDays(MANANA, 3));
  s = await toca(P, phone, "Sí, agéndala");
  assert.match(s.texto, /📝 Tu solicitud quedó enviada para el .+\. Falta que la barbería la confirme\./);
  assert.match(s.texto, /Tu folio es /);
  assert.doesNotMatch(s.texto, /quedó confirmada|agendada/i);
  assert.ok(!/te la confirma en un momento/.test(s.texto), "no promete un aviso que no existe");
  const cita = await prisma.barberAppointment.findFirst({ where: { barbershopId: P.id, clientPhone: phone } });
  assert.equal(cita?.status, "PENDING");
  assert.equal(modelRequests.length, 0);

  // Con política «auto» la cita nace confirmada y así se dice.
  const auto = await crearTienda({ plan: "PROFESIONAL" });
  await prisma.barbershop.update({ where: { id: auto.id }, data: { bookingPolicy: "auto" } });
  await saveBarberBotSettings(auto.id, BOT_ON);
  limpiar();
  const p2 = telefono();
  s = await hastaConfirmar(auto, p2, "Corte", MANANA);
  s = await toca(auto, p2, "Sí, agéndala");
  assert.match(s.texto, /✅ Tu cita quedó confirmada para el /);
  assert.doesNotMatch(s.texto, /solicitud/i);
  const cita2 = await prisma.barberAppointment.findFirst({ where: { barbershopId: auto.id, clientPhone: p2 } });
  assert.equal(cita2?.status, "CONFIRMED");
});

/* ═══════ G4 — un solo turno del bot por conversación ═══════ */

const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Espera a que el primer turno ya esté hablando con el modelo (así el orden no depende del reloj). */
async function conElPrimerTurnoEnCurso(): Promise<void> {
  for (let i = 0; i < 400 && modelRequests.length === 0; i++) await pausa(10);
  assert.ok(modelRequests.length >= 1, "el primer turno nunca llegó al modelo");
}
/** Lo que el bot le MANDÓ a ese teléfono (texto o botones), en orden. */
const respuestasA = (phone: string) =>
  enviados()
    .filter((c) => c.body?.to === `52${phone}`)
    .map((c) => c.body.text?.body ?? c.body.interactive?.body?.text ?? "");
const marcasDeTurno = async (t: Tienda, phone: string) =>
  (await prisma.barberMessage.findMany({
    where: { barbershopId: t.id, phone, direction: "INBOUND" },
    orderBy: { createdAt: "asc" },
    select: { body: true, errorMessage: true },
  })) as { body: string; errorMessage: string | null }[];

test("🔴 G4 — tres mensajes seguidos: un turno a la vez y UNA respuesta que los vio todos", { skip }, async () => {
  const phone = telefono();
  setModelDelay(1200);
  // Si los turnos se encimaran, cada uno se llevaría una de éstas.
  modelQueue.push(say("Respuesta al primer mensaje (ya nació vieja)."));
  modelQueue.push(say("Para el cabello rizado y la barba te sirve una crema ligera. ¿Algo más?"));
  modelQueue.push(say("Tercera respuesta, que no debe existir."));

  // Mensajes que el motor NO reconoce: llegan al modelo.
  const uno = escribe(P, phone, LIBRE);
  await conElPrimerTurnoEnCurso();
  const dos = escribe(P, phone, "y para la barba qué me recomiendas");
  await pausa(120);
  const tres = escribe(P, phone, "que no sea muy caro");
  await Promise.all([uno, dos, tres]);

  assert.equal(modelMaxConcurrent, 1, "nunca hubo dos turnos hablando con el modelo a la vez");
  assert.deepEqual(
    respuestasA(phone),
    ["Para el cabello rizado y la barba te sirve una crema ligera. ¿Algo más?"],
    "una sola respuesta, la del turno que vio los tres mensajes",
  );
  assert.equal(modelRequests.length, 2, "el segundo mensaje cedió sin gastar; el tercero contestó por todos");
  const loQueVio = modelRequests[modelRequests.length - 1].messages;
  const delCliente = loQueVio[loQueVio.length - 1];
  assert.equal(delCliente.role, "user");
  for (const frase of [LIBRE, "y para la barba qué me recomiendas", "que no sea muy caro"]) {
    assert.ok(String(delCliente.content).includes(frase), `el turno que contestó vio «${frase}»`);
  }
  // En la bandeja hay una sola respuesta del bot y los tres entrantes, sin "errores".
  const hilo = await listBarberThreadMessages(P.id, phone);
  assert.equal(hilo.messages.filter((m) => m.direction === "OUTBOUND").length, 1);
  assert.ok(hilo.messages.every((m) => m.error === null), "las marcas del turno no se enseñan como fallo");
  // No queda nadie "atendiendo" ni "esperando": el siguiente mensaje no se atora.
  const marcas = await marcasDeTurno(P, phone);
  assert.ok(marcas.every((m) => !/\[bot:(atendiendo|espera)\]/.test(m.errorMessage ?? "")), JSON.stringify(marcas));

  // …y el siguiente mensaje se atiende normal, a la primera.
  limpiar();
  modelQueue.push(say("Va, ahí te va el dato."));
  await escribe(P, phone, "va, dime más");
  assert.deepEqual(respuestasA(phone), ["Va, ahí te va el dato."]);
  assert.equal(modelRequests.length, 1);
});

test("🔴 G4 — una ráfaga no rebasa el tope diario de IA", { skip }, async () => {
  const tienda = await crearTienda({ plan: "PROFESIONAL" });
  await saveBarberBotSettings(tienda.id, { ...BOT_ON, aiDailyCapMxn: 1 });
  // Queda saldo para UNA llamada: el tope es de $1 y ya se gastó casi todo.
  await prisma.barberBotUsage.create({
    data: { barbershopId: tienda.id, day: barberTodayISO(TZ), spentMicros: BigInt(1_000_000 - 10), turns: 9 },
  });
  const phone = telefono();
  setModelDelay(1200);

  // Mensajes que el motor NO reconoce (los que sí, los contesta gratis): llegan al modelo.
  const uno = escribe(tienda, phone, LIBRE);
  await conElPrimerTurnoEnCurso();
  const dos = escribe(tienda, phone, "y para la barba qué me recomiendas");
  await pausa(100);
  const tres = escribe(tienda, phone, "que no sea muy caro");
  await Promise.all([uno, dos, tres]);

  // Con los tres turnos a la vez, los tres leían «queda saldo» y los tres gastaban.
  assert.equal(modelRequests.length, 1, "solo el turno que encontró saldo llamó al modelo");
  assert.equal(await gastoDeHoy(tienda), 1_000_000 - 10 + COSTO_LLAMADA);
  // Y el cliente no se queda sin respuesta: el turno siguiente ve el tope y avisa.
  const dichas = respuestasA(phone);
  assert.equal(dichas.length, 1);
  assert.ok((await listBarberBotPauses(tienda.id)).some((p) => p.phone === phone), "el hilo queda para una persona");
});

test("G4 — lo que el turno YA HIZO se dice aunque el cliente siga escribiendo", { skip }, async () => {
  // Hoy lo que el modelo puede HACER es pasar la conversación a una persona
  // (agendar, mover y cancelar son del motor, que no espera al modelo).
  const phone = telefono();
  setModelDelay(400);
  modelQueue.push(useTool("pasar_con_persona", { motivo: "Algo raro con su último corte" }));
  modelQueue.push(say("Va, ya le avisé a alguien de la barbería."));
  modelQueue.push(say("Esta no debe salir: el hilo ya es de una persona."));

  const uno = escribe(P, phone, "oye, pasó algo raro con mi último corte");
  await conElPrimerTurnoEnCurso();
  const dos = escribe(P, phone, "gracias");
  await Promise.all([uno, dos]);

  assert.equal(modelMaxConcurrent, 1);
  const dichas = respuestasA(phone);
  assert.deepEqual(
    dichas,
    ["Va, ya le avisé a alguien de la barbería."],
    "el aviso del pase se manda aunque el cliente siguiera escribiendo; el «gracias» ya no lo contesta el bot",
  );
  assert.equal(modelRequests.length, 2, "dos vueltas del primer turno; el «gracias» encontró el hilo pausado");
  const [pausa] = (await listBarberBotPauses(P.id)).filter((p) => p.phone === phone);
  assert.ok(pausa, "el hilo quedó en manos de una persona");
});

test("G4 — un turno que murió a medias no deja muda la conversación; con el bot apagado no hay marcas", { skip }, async () => {
  // Un proceso que se cayó dejó su marca; ya caducó.
  const phone = telefono();
  await prisma.barberMessage.create({
    data: {
      barbershopId: P.id,
      direction: "INBOUND",
      phone,
      body: "hola",
      status: "DELIVERED",
      errorMessage: `[bot:atendiendo] ${new Date(Date.now() - 1_000).toISOString()}`,
      createdAt: new Date(Date.now() - 120_000),
    },
  });
  modelQueue.push(say("¡Hola! ¿En qué te ayudo?"));
  await escribe(P, phone, "¿sigues ahí?");
  assert.deepEqual(respuestasA(phone), ["¡Hola! ¿En qué te ayudo?"]);

  // Bot apagado: ni candado ni marcas en los mensajes de una barbería sin bot.
  const sinBot = await crearTienda({ plan: "PROFESIONAL" });
  const p2 = telefono();
  limpiar();
  await escribe(sinBot, p2, "hola");
  assert.equal(modelRequests.length, 0);
  assert.deepEqual((await marcasDeTurno(sinBot, p2)).map((m) => m.errorMessage), [null]);
});

/* ═══════ Menores de la revisión (M2) ═══════ */

test("M2 — con «precios» apagado el bot SÍ puede agendar, y no dice precios", { skip }, async () => {
  const tienda = await crearTienda({ plan: "PROFESIONAL" });
  await saveBarberBotSettings(tienda.id, {
    ...BOT_ON,
    abilities: { precios: false, horarios: true, agendar: true, cancelar: true },
  });
  const phone = telefono();

  // El motor agenda de punta a punta y en NINGÚN mensaje sale un precio.
  let s = await hastaConfirmar(tienda, phone, "Corte", MANANA);
  assert.match(s.texto, /Va tu cita así/);
  s = await toca(tienda, phone, "Sí, agéndala");
  assert.match(s.texto, /solicitud quedó enviada|quedó confirmada/);
  assert.equal(await prisma.barberAppointment.count({ where: { barbershopId: tienda.id, clientPhone: phone } }), 1);
  assert.equal(modelRequests.length, 0);
  assert.ok(!/\$\s?\d/.test(JSON.stringify(enviados().map((c) => c.body))), "ningún mensaje del bot trae un precio");

  // Lo que el modelo puede consultar tampoco trae precios.
  limpiar();
  modelQueue.push(() => useTool("listar_servicios", {}));
  modelQueue.push(say("Tenemos corte y barba."));
  await escribe(tienda, telefono(), LIBRE);

  const herramientas = modelRequests[0].raw.tools as { name: string; description: string }[];
  const listar = herramientas.find((h) => h.name === "listar_servicios");
  assert.ok(listar, "con «agendar» encendido el modelo sigue pudiendo listar los servicios");
  assert.match(listar.description, /sin precios/);
  const servicios = toolResults.find((r) => r && r.servicios);
  assert.ok(servicios.servicios.length > 0);
  for (const s of servicios.servicios) {
    assert.ok(s.nombre && s.duracionMin, JSON.stringify(s));
    assert.ok(!("precio" in s), "el dueño apagó «precios»: no viajan al modelo");
  }
  assert.ok(!/\$\s?\d/.test(JSON.stringify(toolResults)), "ningún resultado de herramienta trae un precio");

  // Con «precios» encendido todo sigue igual: precio real en el catálogo.
  limpiar();
  modelQueue.push(() => useTool("listar_servicios", {}));
  modelQueue.push(say("El corte cuesta $180."));
  await escribe(P, telefono(), LIBRE);
  assert.match(toolResults.find((r) => r && r.servicios).servicios[0].precio, /^\$\d/);
});

