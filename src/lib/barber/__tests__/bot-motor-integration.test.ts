// El MOTOR SIN IA del bot de barber de punta a punta (ws6-t3): agendar,
// reagendar y cancelar con botones y listas, FAQ, fuera de horario, paso a una
// persona y la IA libre como último recurso. Entra por donde entra de verdad:
// el webhook (ingestBarberInbound). Postgres real; Meta, Claude y Whisper
// simulados (ver _wa-arnes.ts): NADA sale a la red.
//
// Lo que hay que demostrar:
//   · una cita se agenda, se mueve y se cancela SIN llamar al modelo;
//   · los horarios salen de la agenda real y la cita la decide Postgres;
//   · sin IA (apagada o sin saldo) el bot NO se calla: agenda y FAQ siguen y
//     lo demás pasa a una persona;
//   · la IA libre solo contesta lo demás y, si detecta una cita, cede al motor.
import {
  borrarTodo,
  crearCita,
  crearCliente,
  crearTienda,
  entrante,
  entranteToque,
  entranteVoz,
  enviados,
  instalarFetch,
  limpiar,
  mensajes,
  modelQueue,
  modelRequests,
  prisma,
  restaurarFetch,
  say,
  setWhisper,
  skip,
  telefono,
  useTool,
  whisperCalls,
  BASE_LOCAL,
  TZ,
  type Tienda,
} from "./_wa-arnes";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ingestBarberInbound } from "../whatsapp";
import { listBarberBotPauses, saveBarberBotSettings } from "../bot";
import { addIsoDays, barberTodayISO, barberTzLocalToUtc } from "../booking-core";
import { dayRowTitle, decodeId } from "../bot-motor-core";
import { saveBarberCancelHours } from "../cancelar-horas";

let P: Tienda;
const MANANA = addIsoDays(barberTodayISO(TZ), 1);
/** Cómo se titula la fila de mañana en la lista de días. */
const TITULO_MANANA = dayRowTitle(MANANA);
const BOT_ON = { enabled: true, aiDailyCapMxn: 50, hours: { mode: "always" } };

before(async () => {
  if (!BASE_LOCAL) return;
  process.env.BARBER_ANTHROPIC_API_KEY = "sk-prueba-guionada";
  process.env.OPENAI_API_KEY = "sk-prueba-whisper";
  delete process.env.BARBER_BOT_AI_MODEL;
  instalarFetch();
  P = await crearTienda({ name: "Barbería El Corte", plan: "PROFESIONAL" });
  await saveBarberBotSettings(P.id, BOT_ON);
});

after(async () => {
  restaurarFetch();
  if (!BASE_LOCAL) return;
  await borrarTodo();
});

beforeEach(async () => {
  limpiar();
  if (!BASE_LOCAL || !P) return;
  await saveBarberBotSettings(P.id, BOT_ON);
  // Cada prueba parte de una agenda vacía (si no, la cita de una ocupa el hueco de otra).
  await prisma.barberAppointmentService.deleteMany({ where: { appointment: { barbershopId: P.id } } });
  await prisma.barberAppointment.deleteMany({ where: { barbershopId: P.id } });
  await prisma.barberBotPause.deleteMany({ where: { barbershopId: P.id } });
});

/* ── Ayudas ─────────────────────────────────────────────────────────── */

interface Salida {
  texto: string;
  tipo: "texto" | "botones" | "lista";
  opciones: { id: string; title: string; description?: string }[];
}

/** Lo ÚLTIMO que el bot le mandó al cliente, tal como lo vio Meta. */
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

async function escribe(phone: string, texto: string): Promise<Salida> {
  const { value, msg } = entrante(P, phone, texto);
  await ingestBarberInbound(value, msg);
  return ultimo();
}

/** Toca la opción cuyo título contiene `parte` en lo último que mandó el bot. */
async function toca(phone: string, parte: string): Promise<Salida> {
  const prev = ultimo();
  const op = prev.opciones.find((o) => o.title.toLowerCase().includes(parte.toLowerCase()));
  assert.ok(op, `no hay opción «${parte}» en: ${prev.opciones.map((o) => o.title).join(" | ")}\n${prev.texto}`);
  const { value, msg } = entranteToque(P, phone, { id: op.id, title: op.title }, prev.tipo === "lista" ? "list_reply" : "button_reply");
  await ingestBarberInbound(value, msg);
  return ultimo();
}

/** Toca el id tal cual (un toque viejo, por ejemplo). */
async function tocaId(phone: string, id: string, title = "x"): Promise<Salida> {
  const { value, msg } = entranteToque(P, phone, { id, title }, "button_reply");
  await ingestBarberInbound(value, msg);
  return ultimo();
}

async function citasDe(phone: string) {
  return prisma.barberAppointment.findMany({
    where: { barbershopId: P.id, clientPhone: phone },
    orderBy: { startAt: "asc" },
    include: { services: true },
  });
}

async function config(extra: Record<string, unknown>) {
  await saveBarberBotSettings(P.id, { ...BOT_ON, ...extra });
}

const sinModelo = () => assert.equal(modelRequests.length, 0, "no debía llamar al modelo (es gratis)");

/**
 * Corre `fn` con la barbería en N horas mínimas para cancelar o cambiar
 * (ws6-t3; el defecto es 0) y la deja otra vez en 0 pase lo que pase.
 */
async function conHorasParaCancelar(shopId: string, horas: number, fn: () => Promise<void>): Promise<void> {
  const r = await saveBarberCancelHours(shopId, horas);
  assert.ok(r.ok, `no se pudo poner ${horas} h (¿falta sql/barber_cancelar_horas.sql en la base de pruebas?)`);
  try {
    await fn();
  } finally {
    await saveBarberCancelHours(shopId, 0);
  }
}

/* ── Agendar ────────────────────────────────────────────────────────── */

test("agendar por completo con botones y listas, SIN llamar al modelo", { skip }, async () => {
  const tel = telefono();
  let s = await escribe(tel, "quiero una cita");
  assert.match(s.texto, /servicio/i);
  assert.deepEqual(s.opciones.map((o) => o.title).sort(), ["Barba", "Corte de caballero"]);
  assert.ok(s.opciones.every((o) => decodeId(o.id)), "cada opción lleva su paso en el id");

  s = await toca(tel, "Corte"); // un solo barbero → no se pregunta con quién
  assert.match(s.texto, /día/i);
  assert.equal(s.tipo, "lista");
  assert.ok(s.opciones.length >= 3, "días reales de la agenda");

  s = await toca(tel, TITULO_MANANA);
  // Con huecos cada 15 min hay más de 9: primero mañana / tarde / noche.
  assert.match(s.texto, /¿a qué hora del día/);
  assert.deepEqual(s.opciones.map((o) => o.title), ["🌅 Mañana", "☀️ Tarde", "🌙 Noche"]);
  s = await toca(tel, "Tarde");
  assert.match(s.texto, /Horarios libres/);
  s = await toca(tel, "Ver más horarios");
  assert.ok(s.opciones.some((o) => o.title === "5 pm"), "Beto trabaja de 10 a 20");

  s = await toca(tel, "5 pm");
  assert.match(s.texto, /Va tu cita así/);
  assert.match(s.texto, /Corte de caballero/);
  assert.match(s.texto, /\$180/, "el precio sale del catálogo");
  assert.equal(s.tipo, "botones");

  s = await toca(tel, "Sí, agéndala");
  // Política de fábrica = manual: es una SOLICITUD y se dice así.
  assert.match(s.texto, /solicitud quedó enviada|quedó confirmada/);
  const citas = await citasDe(tel);
  assert.equal(citas.length, 1);
  assert.equal(citas[0].source, "WHATSAPP");
  assert.equal(citas[0].services.length, 1);
  sinModelo();
});

test("«quiero un corte mañana a las 5 pm»: día, hora y servicio ya dichos → directo a confirmar", { skip }, async () => {
  const tel = telefono();
  let s = await escribe(tel, "quiero un corte de caballero mañana a las 5 pm");
  assert.match(s.texto, /Va tu cita así/);
  assert.match(s.texto, /5 pm/);
  s = await toca(tel, "Sí, agéndala");
  assert.match(s.texto, /folio/i);
  const citas = await citasDe(tel);
  assert.equal(citas.length, 1);
  assert.equal(barberTodayISO(TZ, citas[0].startAt), MANANA);
  sinModelo();
});

test("🔴 el hueco se ocupa entre la lista y la confirmación: lo decide Postgres y se ofrecen horas reales", { skip }, async () => {
  const tel = telefono();
  await escribe(tel, "quiero un corte de caballero mañana a las 5 pm");
  // Alguien más (el panel) toma ese hueco mientras el cliente decide.
  const startAt = barberTzLocalToUtc(MANANA, 17, 0, TZ);
  await prisma.barberAppointment.create({
    data: {
      barbershopId: P.id,
      source: "PANEL" as never,
      clientName: "Otro",
      clientPhone: telefono(),
      barberId: P.barberId,
      startAt,
      endAt: new Date(startAt.getTime() + 30 * 60_000),
      status: "CONFIRMED" as never,
      services: { create: [{ serviceId: P.corteId, priceAtBooking: 180 }] },
    },
  });
  let s = await toca(tel, "Sí, agéndala");
  assert.match(s.texto, /se acaba de ocupar/);
  s = await toca(tel, "Tarde");
  s = await toca(tel, "Ver más horarios");
  assert.ok(s.opciones.length > 0);
  assert.ok(!s.opciones.some((o) => o.title === "5 pm"), "no vuelve a ofrecer el hueco ocupado");
  assert.equal((await citasDe(tel)).length, 0, "no se creó nada");
  sinModelo();
});

test("un toque viejo o inventado no agenda nada: se reinicia con el menú", { skip }, async () => {
  const tel = telefono();
  // Mal formado: se reinicia con el menú.
  const s = await tocaId(tel, "bot:bk:ok:a b:-:2020-01-01:0900:-:0", "Sí");
  assert.match(s.texto, /ya no aplica|qué necesitas/i);
  assert.equal((await citasDe(tel)).length, 0);
  // Bien formado pero con un servicio que no existe y un día pasado: no agenda, vuelve a preguntar.
  const s2 = await tocaId(tel, "bot:bk:ok:zz:-:2020-01-01:0900:-:0", "Sí");
  assert.match(s2.texto, /servicio/i);
  assert.equal((await citasDe(tel)).length, 0);
  // Con un servicio real pero un día pasado tampoco: lo recalcula contra la agenda.
  const s3 = await tocaId(tel, `bot:bk:ok:${P.corteId}:any:2020-01-01:0900:-:0`, "Sí");
  assert.match(s3.texto, /ya pasó|día/i);
  assert.equal((await citasDe(tel)).length, 0);
  sinModelo();
});

test("con «agendar» apagado el motor no agenda por un toque aunque el id sea válido", { skip }, async () => {
  const tel = telefono();
  await config({ abilities: { agendar: false } });
  const { value, msg } = entranteToque(P, tel, { id: `bot:bk:ok:${P.corteId}:any:${MANANA}:1700:-:0`, title: "Sí" });
  await ingestBarberInbound(value, msg);
  assert.equal((await citasDe(tel)).length, 0);
  sinModelo();
});

test("cliente bloqueado: no se agenda y pasa a una persona sin decir que está bloqueado", { skip }, async () => {
  const tel = telefono();
  const c = await crearCliente(P, tel, "Bloqueado Uno");
  await prisma.barberClient.update({ where: { id: c.id }, data: { blockedAt: new Date() } });
  await escribe(tel, "quiero un corte de caballero mañana a las 5 pm");
  const s = await toca(tel, "Sí, agéndala");
  assert.match(s.texto, /atiende alguien de la barbería/);
  assert.doesNotMatch(s.texto, /bloquead/i);
  assert.equal((await citasDe(tel)).length, 0);
  const pausas = await listBarberBotPauses(P.id);
  assert.ok(pausas.some((p) => p.phone === tel));
});

test("sin ficha de cliente se usa el nombre del perfil de WhatsApp", { skip }, async () => {
  const tel = telefono();
  const contacts = [{ wa_id: `521${tel}`, profile: { name: "Toño Ramírez" } }];
  const { value, msg } = entrante(P, tel, "quiero un corte de caballero mañana a las 5 pm");
  (value as any).contacts = contacts;
  await ingestBarberInbound(value, msg);
  // Meta manda el perfil en cada mensaje, también en los toques.
  const prev = ultimo();
  const ok = prev.opciones.find((o) => /Sí, agéndala/.test(o.title))!;
  const toque = entranteToque(P, tel, { id: ok.id, title: ok.title });
  (toque.value as any).contacts = contacts;
  await ingestBarberInbound(toque.value, toque.msg);
  const citas = await citasDe(tel);
  assert.equal(citas.length, 1);
  assert.equal(citas[0].clientName, "Toño Ramírez");
});

test("un «sí» ESCRITO a «Va tu cita así» también agenda (sin tocar el botón); un «no» no agenda", { skip }, async () => {
  const tel = telefono();
  await escribe(tel, "quiero un corte de caballero mañana a las 5 pm");
  let s = await escribe(tel, "sí");
  assert.match(s.texto, /folio/i);
  const citas = await citasDe(tel);
  assert.equal(citas.length, 1);
  assert.equal(barberTodayISO(TZ, citas[0].startAt), MANANA);
  sinModelo();

  const tel2 = telefono();
  await escribe(tel2, "quiero un corte de caballero mañana a las 6 pm");
  s = await escribe(tel2, "mejor no");
  assert.match(s.texto, /no agendé nada/);
  assert.equal((await citasDe(tel2)).length, 0);
});

test("un «sí» escrito a «¿Cancelo tu cita…?» cancela", { skip }, async () => {
  const tel = telefono();
  const cli = await crearCliente(P, tel);
  const cita = await crearCita(P, { phone: tel, enMinutos: 24 * 60, clientId: cli.id, status: "CONFIRMED" });
  await escribe(tel, "quiero cancelar mi cita");
  const s = await escribe(tel, "sí");
  assert.match(s.texto, /quedó cancelada/);
  assert.equal((await prisma.barberAppointment.findUnique({ where: { id: cita.id } }))?.status, "CANCELLED");
  sinModelo();
});

test("cita del panel SIN ficha de cliente: se cancela por el teléfono (no se degrada a persona)", { skip }, async () => {
  const tel = telefono();
  const cita = await crearCita(P, { phone: tel, enMinutos: 24 * 60, clientId: null, status: "CONFIRMED" });
  await escribe(tel, "mejor cancélala porfa");
  const s = await toca(tel, "Sí, cancelar");
  assert.match(s.texto, /quedó cancelada/);
  assert.equal((await prisma.barberAppointment.findUnique({ where: { id: cita.id } }))?.status, "CANCELLED");
  sinModelo();
});

/* ── Cancelar y reagendar ───────────────────────────────────────────── */

test("cancelar: pregunta, cancela y NO llama al modelo", { skip }, async () => {
  const tel = telefono();
  const cli = await crearCliente(P, tel);
  const cita = await crearCita(P, { phone: tel, enMinutos: 24 * 60, clientId: cli.id, status: "CONFIRMED" });
  let s = await escribe(tel, "quiero cancelar mi cita");
  assert.match(s.texto, /¿Cancelo tu cita/);
  s = await toca(tel, "Sí, cancelar");
  assert.match(s.texto, /quedó cancelada/);
  const despues = await prisma.barberAppointment.findUnique({ where: { id: cita.id } });
  assert.equal(despues?.status, "CANCELLED");
  sinModelo();
});

test("cancelar «No, déjala»: la cita sigue", { skip }, async () => {
  const tel = telefono();
  const cli = await crearCliente(P, tel);
  const cita = await crearCita(P, { phone: tel, enMinutos: 24 * 60, clientId: cli.id, status: "CONFIRMED" });
  await escribe(tel, "cancelar mi cita");
  const s = await toca(tel, "No, déjala");
  assert.match(s.texto, /no hice ningún cambio/i);
  assert.equal((await prisma.barberAppointment.findUnique({ where: { id: cita.id } }))?.status, "CONFIRMED");
});

test("🔴 con 2 h configuradas, a menos de 2 horas no se cancela por el bot: se manda el teléfono de la barbería", { skip }, async () => {
  await conHorasParaCancelar(P.id, 2, async () => {
    const tel = telefono();
    const cli = await crearCliente(P, tel);
    const cita = await crearCita(P, { phone: tel, enMinutos: 60, clientId: cli.id, status: "CONFIRMED" });
    const s = await escribe(tel, "quiero cancelar mi cita");
    assert.match(s.texto, /menos de 2 horas/);
    assert.match(s.texto, /55 1234 5678/);
    assert.equal((await prisma.barberAppointment.findUnique({ where: { id: cita.id } }))?.status, "CONFIRMED");
    sinModelo();
  });
});

test("sin citas: «cancelar» dice la verdad y ofrece agendar", { skip }, async () => {
  const tel = telefono();
  const s = await escribe(tel, "quiero cancelar mi cita");
  assert.match(s.texto, /No encontré citas/);
  assert.ok(s.opciones.some((o) => /Agendar/.test(o.title)));
});

test("con dos citas pregunta cuál; no toca la de otro teléfono", { skip }, async () => {
  const tel = telefono();
  const otro = telefono();
  const cli = await crearCliente(P, tel);
  const cliOtro = await crearCliente(P, otro, "Otro Cliente");
  const a = await crearCita(P, { phone: tel, enMinutos: 24 * 60, clientId: cli.id, status: "CONFIRMED" });
  await crearCita(P, { phone: tel, enMinutos: 48 * 60, clientId: cli.id, status: "CONFIRMED" });
  const ajena = await crearCita(P, { phone: otro, enMinutos: 30 * 60, clientId: cliOtro.id, status: "CONFIRMED" });
  let s = await escribe(tel, "cancelar mi cita");
  assert.equal(s.opciones.length, 2, "solo las suyas");
  // Un id de la cita AJENA, fabricado a mano, no hace nada.
  s = await tocaId(tel, `bot:bk:cy:-:-:-:-:${ajena.id}:0`, "Sí");
  assert.match(s.texto, /No encontré esa cita/);
  assert.equal((await prisma.barberAppointment.findUnique({ where: { id: ajena.id } }))?.status, "CONFIRMED");
  s = await escribe(tel, "cancelar mi cita");
  s = await toca(tel, " · ");
  s = await toca(tel, "Sí, cancelar");
  assert.match(s.texto, /quedó cancelada/);
  const vivas = (await citasDe(tel)).filter((c) => c.status !== "CANCELLED");
  assert.equal(vivas.length, 1);
  assert.ok(a.id);
});

test("reagendar: días y horas reales; la cita se mueve (o queda solicitud) sin llamar al modelo", { skip }, async () => {
  const tel = telefono();
  const cli = await crearCliente(P, tel);
  const cita = await crearCita(P, { phone: tel, enMinutos: 24 * 60, clientId: cli.id, status: "CONFIRMED", conBarbero: true });
  let s = await escribe(tel, "necesito cambiar mi cita");
  assert.match(s.texto, /¿A qué día/);
  assert.equal(s.tipo, "lista");
  s = await toca(tel, TITULO_MANANA);
  assert.match(s.texto, /¿a qué hora del día/);
  s = await toca(tel, "Noche");
  assert.match(s.texto, /¿A qué hora/);
  const hora = s.opciones.find((o) => o.title === "7 pm");
  assert.ok(hora, "hay lugar a las 7 pm");
  s = await toca(tel, "7 pm");
  assert.match(s.texto, /se movió|Pedí el cambio/);
  const despues = await prisma.barberAppointment.findUnique({ where: { id: cita.id } });
  assert.ok(despues);
  sinModelo();
});

test("🔴 con 2 h configuradas, reagendar a menos de 2 horas: teléfono de la barbería y la cita no se mueve", { skip }, async () => {
  await conHorasParaCancelar(P.id, 2, async () => {
    const tel = telefono();
    const cli = await crearCliente(P, tel);
    const cita = await crearCita(P, { phone: tel, enMinutos: 45, clientId: cli.id, status: "CONFIRMED" });
    const antes = cita.startAt.getTime();
    const s = await escribe(tel, "quiero reagendar");
    assert.match(s.texto, /menos de 2 horas/);
    assert.equal((await prisma.barberAppointment.findUnique({ where: { id: cita.id } }))?.startAt.getTime(), antes);
  });
});

test("«mis citas» las lista con su estado", { skip }, async () => {
  const tel = telefono();
  const cli = await crearCliente(P, tel);
  await crearCita(P, { phone: tel, enMinutos: 24 * 60, clientId: cli.id, status: "CONFIRMED" });
  const s = await escribe(tel, "¿cuándo es mi cita?");
  assert.match(s.texto, /Tus próximas citas/);
  assert.match(s.texto, /Corte de caballero/);
  assert.match(s.texto, /confirmada/);
  sinModelo();
});

/* ── FAQ, saludo, info, fuera de horario ────────────────────────────── */

test("FAQ: contesta la respuesta de la barbería, gratis", { skip }, async () => {
  await config({ faqs: [{ id: "f1", question: "¿Aceptan tarjeta?", answer: "Sí, todas las tarjetas. 💳", enabled: true }] });
  const s = await escribe(telefono(), "aceptan tarjeta?");
  assert.equal(s.texto, "Sí, todas las tarjetas. 💳");
  sinModelo();
});

test("con el interruptor «faq» apagado no contesta la FAQ (pasa al resto del orden)", { skip }, async () => {
  await config({
    faqs: [{ id: "f1", question: "¿Aceptan tarjeta?", answer: "Sí, todas las tarjetas.", enabled: true }],
    abilities: { faq: false, iaLibre: false },
  });
  const s = await escribe(telefono(), "aceptan tarjeta?");
  assert.doesNotMatch(s.texto, /todas las tarjetas/);
});

test("saludo: el de la barbería + botones de menú", { skip }, async () => {
  await config({ greeting: "¡Qué onda! Soy el Beto bot." });
  const s = await escribe(telefono(), "hola");
  assert.match(s.texto, /Beto bot/);
  assert.equal(s.tipo, "botones");
  assert.deepEqual(s.opciones.map((o) => o.title), ["📅 Agendar cita", "🗓️ Mis citas", "🙋 Con una persona"]);
  sinModelo();
});

test("info gratis: dirección, horario y servicios con precio (si «precios» está encendido)", { skip }, async () => {
  let s = await escribe(telefono(), "¿dónde están?");
  assert.match(s.texto, /Av\. Juárez 120/);
  s = await escribe(telefono(), "¿cuánto cuesta un corte?");
  assert.match(s.texto, /Corte de caballero — \$180/);
  await config({ abilities: { precios: false } });
  s = await escribe(telefono(), "¿cuánto cuesta un corte?");
  assert.doesNotMatch(s.texto, /\$180/);
  sinModelo();
});

test("fuera de horario: el aviso sale UNA vez por chat y día, y agenda/FAQ siguen funcionando", { skip }, async () => {
  await config({
    hours: { mode: "custom", startMinute: 600, endMinute: 1200, days: [] }, // nunca en horario
    offHoursMessage: "Cerrados por hoy. Mañana abrimos a las 10. 🕙",
    faqs: [{ id: "f1", question: "¿Aceptan tarjeta?", answer: "Sí, todas.", enabled: true }],
    abilities: { iaLibre: false },
  });
  const tel = telefono();
  let s = await escribe(tel, "una duda sobre mi barba");
  assert.equal(s.texto, "Cerrados por hoy. Mañana abrimos a las 10. 🕙");
  const antes = enviados().length;
  // El segundo mensaje del día ya no repite el aviso: sigue como de día (sin IA → persona).
  s = await escribe(tel, "otra duda sobre mi barba");
  assert.ok(enviados().length > antes);
  assert.notEqual(s.texto, "Cerrados por hoy. Mañana abrimos a las 10. 🕙");
  // FAQ y agenda funcionan fuera de horario.
  s = await escribe(telefono(), "aceptan tarjeta?");
  assert.equal(s.texto, "Sí, todas.");
  s = await escribe(telefono(), "quiero una cita");
  assert.match(s.texto, /servicio/i);
  sinModelo();
  // Fuera de horario NO se pausa el hilo por el aviso.
  assert.equal((await listBarberBotPauses(P.id)).some((p) => p.phone === tel && /fuera del horario/.test(p.reason ?? "")), false);
});

test("«usar el horario de la barbería»: dentro del turno de Beto contesta con normalidad", { skip }, async () => {
  await config({ useShopHours: true });
  const s = await escribe(telefono(), "hola");
  assert.match(s.texto, /Hola|Soy/);
});

/* ── Paso a una persona ─────────────────────────────────────────────── */

test("«quiero hablar con una persona»: aviso, pausa y el hilo queda en la bandeja", { skip }, async () => {
  const tel = telefono();
  const s = await escribe(tel, "quiero hablar con una persona");
  assert.match(s.texto, /le avisé a alguien de la barbería/);
  assert.ok((await listBarberBotPauses(P.id)).some((p) => p.phone === tel));
  sinModelo();
  // Con el bot pausado, el siguiente mensaje no lo contesta el bot.
  const antes = enviados().length;
  const { value, msg } = entrante(P, tel, "quiero una cita");
  await ingestBarberInbound(value, msg);
  assert.equal(enviados().length, antes);
});

test("con «pasar a una persona» apagado el bot no pausa y manda el teléfono", { skip }, async () => {
  await config({ abilities: { handoff: false } });
  const tel = telefono();
  const s = await escribe(tel, "quiero hablar con una persona");
  assert.match(s.texto, /55 1234 5678/);
  assert.equal((await listBarberBotPauses(P.id)).some((p) => p.phone === tel), false);
});

/* ── La IA libre: solo para lo demás ────────────────────────────────── */

test("IA apagada: agenda y FAQ siguen; lo demás pasa a una persona (el bot NO se calla)", { skip }, async () => {
  await config({ abilities: { iaLibre: false } });
  const tel = telefono();
  let s = await escribe(tel, "quiero una cita");
  assert.match(s.texto, /servicio/i);
  s = await escribe(tel, "me recomiendas un producto para el cabello rizado");
  assert.match(s.texto, /alguien de la barbería/);
  assert.ok((await listBarberBotPauses(P.id)).some((p) => p.phone === tel));
  sinModelo();
});

test("IA libre: contesta lo demás con el modelo y cobra el gasto del día", { skip }, async () => {
  const tel = telefono();
  modelQueue.push(say("Un buen tip: lávalo con agua tibia. 💈"));
  const s = await escribe(tel, "me recomiendas algo para el cabello rizado");
  assert.equal(s.texto, "Un buen tip: lávalo con agua tibia. 💈");
  assert.equal(modelRequests.length, 1);
  // Sin herramientas de agenda: el modelo ya no agenda.
  const nombres = (modelRequests[0].raw.tools ?? []).map((t: any) => t.name);
  assert.ok(!nombres.includes("agendar") && !nombres.includes("buscar_horarios"));
  assert.ok(nombres.includes("iniciar_flujo"));
  const uso = await prisma.barberBotUsage.findMany({ where: { barbershopId: P.id } });
  assert.ok(uso.length > 0 && Number(uso[0].spentMicros) > 0);
});

test("las instrucciones del dueño (hasta 12 000 caracteres) llegan completas al modelo", { skip }, async () => {
  const largo = `Estacionamiento gratis atrás. ${"x".repeat(5000)} FIN-DE-INSTRUCCIONES`;
  await config({ instructions: largo });
  modelQueue.push(say("ok"));
  await escribe(telefono(), "me recomiendas algo para el cabello rizado");
  assert.match(modelRequests[0].system, /Estacionamiento gratis atrás/);
  assert.match(modelRequests[0].system, /FIN-DE-INSTRUCCIONES/);
});

test("🔴 si el modelo detecta una cita cede al motor: salen las opciones reales, no texto del modelo", { skip }, async () => {
  modelQueue.push(useTool("iniciar_flujo", { flujo: "agendar" }));
  const s = await escribe(telefono(), "oye y si me pongo guapo para una boda del sábado, ¿me ayudas?");
  assert.equal(modelRequests.length, 1, "una sola llamada: no gasta otra para repetirlo");
  assert.match(s.texto, /servicio/i);
  assert.ok(s.opciones.every((o) => decodeId(o.id)));
});

test("el modelo ya no puede agendar aunque lo intente: la herramienta no existe", { skip }, async () => {
  modelQueue.push(useTool("agendar", { fecha: MANANA, hora: "17:00", servicioIds: [P.corteId], nombre: "Beto" }));
  modelQueue.push(say("No pude, te paso con alguien."));
  const tel = telefono();
  await escribe(tel, "me recomiendas algo para el cabello rizado");
  assert.equal((await citasDe(tel)).length, 0);
});

test("con el tope diario de IA agotado: agenda sigue y lo demás pasa a una persona", { skip }, async () => {
  await config({ aiDailyCapMxn: 0 });
  const tel = telefono();
  let s = await escribe(tel, "quiero una cita");
  assert.match(s.texto, /servicio/i);
  s = await escribe(tel, "me recomiendas algo para el cabello rizado");
  assert.match(s.texto, /alguien de la barbería/);
  sinModelo();
});

/* ── Nota de voz ────────────────────────────────────────────────────── */

test("nota de voz «quiero una cita»: se transcribe y el motor contesta sin IA", { skip }, async () => {
  setWhisper({ text: "quiero una cita", duration: 4 });
  const tel = telefono();
  const { value, msg } = entranteVoz(P, tel);
  await ingestBarberInbound(value, msg);
  assert.equal(whisperCalls, 1);
  const s = ultimo();
  assert.match(s.texto, /servicio/i);
  sinModelo();
  const hilo = await mensajes(P, tel);
  assert.ok(hilo.some((m) => m.direction === "INBOUND" && /Nota de voz/.test(m.body ?? "")));
});

/* ── Nada de dinero ni de Meta fuera de lugar ───────────────────────── */

test("solo salen mensajes de texto/interactivos del hilo: ninguna plantilla ni llamada rara a Meta", { skip }, async () => {
  const tel = telefono();
  await escribe(tel, "quiero una cita");
  await toca(tel, "Corte");
  for (const c of enviados()) {
    assert.ok(c.body.type === "text" || c.body.type === "interactive", `tipo inesperado ${c.body.type}`);
  }
});
