// Bot de barber: citas de VARIAS PERSONAS de punta a punta (ws6-t2, 1-dic-2026).
// Entra por el webhook (ingestBarberInbound), como un cliente de verdad.
// Postgres local (PGlite en las pruebas del servidor); Meta, Claude y Whisper
// simulados (_wa-arnes.ts): NADA sale a la red.
//
// Lo que hay que demostrar:
//   · el caso real de Fénix: «Me puedes apartar dos lugares a las 5» agenda DOS
//     citas ligadas (antes agendaba una), sin llamar al modelo;
//   · nombre y servicio de cada quien, con «Lo mismo para todos»;
//   · misma hora con barberos distintos si hay lugar; si no, una tras otra con
//     el mismo barbero; solo se ofrecen horarios donde caben TODOS;
//   · cada quien su servicio (duración y precio propios);
//   · la confirmación «Van sus citas así… ¿Las agendo?» con todas, y un folio;
//   · un «sí» escrito también agenda; una nota de voz entra igual;
//   · CONTRAPRUEBA: «dos cortes de pelo para mí» es una cita; con la duda se
//     pregunta y «1 persona» sigue la cita de siempre; más de 4, el tope.
import {
  borrarTodo,
  crearTienda,
  entrante,
  entranteToque,
  entranteVoz,
  enviados,
  instalarFetch,
  limpiar,
  modelRequests,
  prisma,
  restaurarFetch,
  setWhisper,
  skip,
  telefono,
  BASE_LOCAL,
  TZ,
  type Tienda,
} from "./_wa-arnes";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ingestBarberInbound } from "../whatsapp";
import { saveBarberBotSettings } from "../bot";
import { addIsoDays, barberTodayISO, barberTzLocalToUtc, getBarberTzParts } from "../booking-core";
import { dayRowTitle, decodeId } from "../bot-motor-core";

/** Dos barberos (Beto y Luis): caben «juntos». */
let DOS: Tienda;
let LUIS = "";
/** Un solo barbero (Beto): solo «una tras otra». */
let UNO: Tienda;
let P: Tienda;

const MANANA = addIsoDays(barberTodayISO(TZ), 1);
const TITULO_MANANA = dayRowTitle(MANANA);
const BOT_ON = { enabled: true, aiDailyCapMxn: 50, hours: { mode: "always" } };

before(async () => {
  if (!BASE_LOCAL) return;
  process.env.BARBER_ANTHROPIC_API_KEY = "sk-prueba-guionada";
  process.env.OPENAI_API_KEY = "sk-prueba-whisper";
  delete process.env.BARBER_BOT_AI_MODEL;
  instalarFetch();
  DOS = await crearTienda({ name: "Barbería Dos Sillas", plan: "PROFESIONAL" });
  const luis = await prisma.barber.create({ data: { barbershopId: DOS.id, name: "Luis", isActive: true } });
  LUIS = luis.id;
  await prisma.barberSchedule.createMany({
    data: Array.from({ length: 7 }, (_, d) => ({
      barbershopId: DOS.id, barberId: luis.id, dayOfWeek: d, startMinute: 10 * 60, endMinute: 20 * 60, isActive: true,
    })),
  });
  UNO = await crearTienda({ name: "Barbería Una Silla", plan: "PROFESIONAL" });
  await saveBarberBotSettings(DOS.id, BOT_ON);
  await saveBarberBotSettings(UNO.id, BOT_ON);
});

after(async () => {
  restaurarFetch();
  if (!BASE_LOCAL) return;
  await borrarTodo();
});

beforeEach(async () => {
  limpiar();
  if (!BASE_LOCAL || !DOS) return;
  for (const t of [DOS, UNO]) {
    await saveBarberBotSettings(t.id, BOT_ON);
    await prisma.barberAppointmentService.deleteMany({ where: { appointment: { barbershopId: t.id } } });
    await prisma.barberAppointment.deleteMany({ where: { barbershopId: t.id } });
    await prisma.barberBotPause.deleteMany({ where: { barbershopId: t.id } });
  }
});

/* ── Ayudas (las del motor) ─────────────────────────────────────────── */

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
      return { texto: i.body.text, tipo: "botones", opciones: i.action.buttons.map((b: any) => ({ id: b.reply.id, title: b.reply.title })) };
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

async function toca(phone: string, parte: string): Promise<Salida> {
  const prev = ultimo();
  const op = prev.opciones.find((o) => o.title.toLowerCase().includes(parte.toLowerCase()));
  assert.ok(op, `no hay opción «${parte}» en: ${prev.opciones.map((o) => o.title).join(" | ")}\n${prev.texto}`);
  const { value, msg } = entranteToque(P, phone, { id: op.id, title: op.title }, prev.tipo === "lista" ? "list_reply" : "button_reply");
  await ingestBarberInbound(value, msg);
  return ultimo();
}

async function citasDelChat(phone: string) {
  const cabeza = await prisma.barberAppointment.findMany({
    where: { barbershopId: P.id, clientPhone: phone },
    select: { id: true },
  });
  const grupos = cabeza.length
    ? await prisma.$queryRaw<{ appointmentId: string; groupId: string; position: number; mode: string }[]>`
        SELECT i."appointmentId", i."groupId", i."position", g."mode"
        FROM "barber_appointment_group_items" i JOIN "barber_appointment_groups" g ON g."id" = i."groupId"
        WHERE i."groupId" IN (SELECT x."groupId" FROM "barber_appointment_group_items" x WHERE x."appointmentId" = ANY(${cabeza.map((c) => c.id)}::text[]))
        ORDER BY i."position"`
    : [];
  const ids = Array.from(new Set([...cabeza.map((c) => c.id), ...grupos.map((g) => g.appointmentId)]));
  const citas = await prisma.barberAppointment.findMany({
    where: { id: { in: ids }, barbershopId: P.id },
    orderBy: [{ startAt: "asc" }, { clientName: "asc" }],
    include: { services: { include: { service: { select: { name: true } } } } },
  });
  return { citas, grupos };
}

function hora(d: Date): string {
  const p = getBarberTzParts(d, TZ);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

const sinModelo = () => assert.equal(modelRequests.length, 0, "no debía llamar al modelo (es gratis)");

/* ── El caso de Fénix ───────────────────────────────────────────────── */

test("Fénix: «Me puedes apartar dos lugares a las 5» → nombres, servicio, día → DOS citas a las 5 con barberos distintos", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  let s = await escribe(tel, "Me puedes apartar dos lugares a las 5");
  assert.match(s.texto, /👥 2 personas/);
  assert.match(s.texto, /¿Cómo se llaman\?/);
  assert.match(s.texto, /🕒 5 pm/, "la hora que dijo no se pierde");

  s = await escribe(tel, "Carlos y Juan");
  assert.match(s.texto, /• Carlos\n• Juan/);
  assert.match(s.texto, /¿Qué servicio para Carlos\?/);
  assert.ok(!s.opciones.some((o) => /Lo mismo/.test(o.title)), "a la primera persona no se le ofrece «lo mismo»");

  s = await toca(tel, "Corte de caballero");
  assert.match(s.texto, /• Carlos — Corte de caballero\n• Juan\n/);
  assert.match(s.texto, /¿Qué servicio para Juan\?/);
  assert.equal(s.opciones[0].title, "🟰 Lo mismo para todos");

  s = await toca(tel, "Lo mismo para todos");
  assert.match(s.texto, /¿Qué día les acomoda\?/);
  s = await toca(tel, TITULO_MANANA);
  // Las 5 pm caben con los dos barberos: directo a confirmar.
  assert.match(s.texto, /^Van sus citas así:/m);
  assert.match(s.texto, /• Carlos — Corte de caballero\n• Juan — Corte de caballero/);
  assert.match(s.texto, /, 5 pm/);
  assert.match(s.texto, /A la misma hora, cada quien con un barbero distinto/);
  assert.match(s.texto, /\$360 en total/);
  assert.match(s.texto, /¿Las agendo\?/);
  assert.deepEqual(s.opciones.map((o) => o.title), ["✅ Sí, agéndalas", "🕒 Otro horario", "✖️ Mejor no"]);

  s = await toca(tel, "Sí, agéndalas");
  assert.match(s.texto, /Sus citas|Su solicitud/);
  assert.match(s.texto, /• Carlos — 5 pm con (Beto|Luis)\n• Juan — 5 pm con (Beto|Luis)/);
  assert.match(s.texto, /Su folio es [A-Z0-9-]+\./);

  const { citas, grupos } = await citasDelChat(tel);
  assert.equal(citas.length, 2, "DOS citas, no una");
  assert.deepEqual(citas.map((c) => hora(c.startAt)), ["17:00", "17:00"]);
  assert.notEqual(citas[0].barberId, citas[1].barberId, "barberos distintos");
  assert.ok(citas.every((c) => c.source === "WHATSAPP"));
  const carlos = citas.find((c) => c.clientName === "Carlos");
  const juan = citas.find((c) => c.clientName === "Juan");
  assert.equal(carlos?.clientPhone, tel, "el teléfono es de quien reserva");
  assert.equal(juan?.clientPhone, null, "el acompañante no lleva teléfono (un solo aviso)");
  assert.equal(grupos.length, 2);
  assert.equal(grupos[0].mode, "juntos");
  assert.equal(grupos[0].appointmentId, carlos?.id, "la cabeza del grupo es quien reserva");
  assert.ok(citas.every((c) => c.services.length === 1 && c.services[0].service?.name === "Corte de caballero"));
  sinModelo();
});

test("un solo barbero: una tras otra (5:00 y 5:30), con un «sí» ESCRITO", { skip }, async () => {
  P = UNO;
  const tel = telefono();
  let s = await escribe(tel, `quiero cita para mí y mi hijo, corte de caballero mañana a las 5 pm`);
  assert.match(s.texto, /👥 2 personas/);
  s = await escribe(tel, "Rafa, Mateo");
  // El servicio que dijo es el de la primera persona; a la segunda se le pregunta.
  assert.match(s.texto, /• Rafa — Corte de caballero\n• Mateo/);
  s = await escribe(tel, "lo mismo");
  assert.match(s.texto, /Van sus citas así:/);
  assert.match(s.texto, /Una tras otra, con el mismo barbero/);
  s = await escribe(tel, "sí");
  assert.match(s.texto, /• Rafa — 5 pm con Beto\n• Mateo — 5:30 pm con Beto/);
  const { citas, grupos } = await citasDelChat(tel);
  assert.deepEqual(citas.map((c) => [c.clientName, hora(c.startAt), hora(c.endAt)]), [
    ["Rafa", "17:00", "17:30"],
    ["Mateo", "17:30", "18:00"],
  ]);
  assert.equal(grupos[0].mode, "seguidas");
  sinModelo();
});

test("cada quien su servicio: corte (30 min) y barba (20 min), seguidas y con su precio", { skip }, async () => {
  P = UNO;
  const tel = telefono();
  let s = await escribe(tel, "somos 2, ¿me apartas lugar mañana a las 5 pm?");
  s = await escribe(tel, "Carlos, Juan");
  s = await toca(tel, "Corte de caballero");
  s = await toca(tel, "Barba");
  assert.match(s.texto, /• Carlos — Corte de caballero\n• Juan — Barba/);
  assert.match(s.texto, /\$300 en total/);
  s = await toca(tel, "Sí, agéndalas");
  const { citas } = await citasDelChat(tel);
  assert.deepEqual(citas.map((c) => [c.clientName, hora(c.startAt), hora(c.endAt), c.services.map((x) => x.service?.name).join("+"), Number(c.services[0].priceAtBooking)]), [
    ["Carlos", "17:00", "17:30", "Corte de caballero", 180],
    ["Juan", "17:30", "17:50", "Barba", 120],
  ]);
  assert.match(s.texto, /Total: \$300\./);
  sinModelo();
});

test("cada quien su servicio A LA MISMA HORA: dos barberos, cada cita con su duración", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  let s = await escribe(tel, "somos 2, ¿me apartas lugar mañana a las 5 pm?");
  s = await escribe(tel, "Carlos, Juan");
  s = await toca(tel, "Corte de caballero");
  s = await toca(tel, "Barba");
  assert.match(s.texto, /A la misma hora, cada quien con un barbero distinto/);
  s = await toca(tel, "Sí, agéndalas");
  const { citas, grupos } = await citasDelChat(tel);
  assert.deepEqual(citas.map((c) => [c.clientName, hora(c.startAt), hora(c.endAt), c.services.map((x) => x.service?.name).join("+")]), [
    ["Carlos", "17:00", "17:30", "Corte de caballero"],
    ["Juan", "17:00", "17:20", "Barba"],
  ]);
  assert.notEqual(citas[0].barberId, citas[1].barberId);
  assert.equal(grupos[0].mode, "juntos");
  sinModelo();
});

test("solo se ofrecen horarios donde caben TODOS: 5 pm ocupado a medias → no se ofrece", { skip }, async () => {
  P = UNO;
  // Beto tiene a alguien de 5:30 a 6: dos cortes seguidos desde las 5 ya no caben.
  const ini = barberTzLocalToUtc(MANANA, 17, 30, TZ);
  await prisma.barberAppointment.create({
    data: {
      barbershopId: UNO.id, clientName: "Ocupado", clientPhone: "5599999999", barberId: UNO.barberId,
      startAt: ini, endAt: new Date(ini.getTime() + 30 * 60_000), status: "CONFIRMED", source: "PANEL",
      services: { create: [{ serviceId: UNO.corteId, priceAtBooking: 180 }] },
    },
  });
  const tel = telefono();
  let s = await escribe(tel, "dos lugares mañana a las 5 pm para corte de caballero");
  s = await escribe(tel, "Ana, Sofía");
  s = await toca(tel, "Lo mismo para todos");
  assert.match(s.texto, /A las 5 pm no caben los 2\./);
  const horas = s.opciones.map((o) => o.title);
  const todas: string[] = [];
  let x = s;
  // Recorre periodos / páginas: 5 pm nunca aparece; 4 pm (16:00-17:00) y 6 pm sí.
  if (x.opciones.some((o) => o.title.includes("Tarde"))) x = await toca(tel, "Tarde");
  for (let i = 0; i < 4; i++) {
    todas.push(...x.opciones.map((o) => o.title));
    if (!x.opciones.some((o) => o.title === "Ver más horarios")) break;
    x = await toca(tel, "Ver más horarios");
  }
  void horas;
  assert.ok(!todas.includes("5 pm"), `5 pm no debía ofrecerse: ${todas.join(", ")}`);
  assert.ok(todas.includes("4 pm"), `4 pm sí cabe: ${todas.join(", ")}`);
  sinModelo();
});

test("nota de voz: «me apartas dos lugares para mañana a las 5» entra al grupo", { skip }, async () => {
  P = DOS;
  setWhisper({ text: "me apartas dos lugares para mañana a las 5", duration: 4 });
  const tel = telefono();
  const { value, msg } = entranteVoz(P, tel);
  await ingestBarberInbound(value, msg);
  const s = ultimo();
  assert.match(s.texto, /👥 2 personas/);
  assert.match(s.texto, /¿Cómo se llaman\?/);
  sinModelo();
});

/* ── Contraprueba ───────────────────────────────────────────────────── */

test("CONTRAPRUEBA: «dos cortes de pelo para mí» es UNA cita, la de siempre", { skip }, async () => {
  P = UNO;
  const tel = telefono();
  const s = await escribe(tel, "quiero dos cortes de caballero para mí mañana a las 5 pm");
  assert.match(s.texto, /^Va tu cita así:/m);
  assert.ok(!/👥/.test(s.texto));
  const ok = s.opciones.find((o) => o.title.includes("Sí, agéndala"));
  assert.ok(ok && !ok.id.includes(":g"), "el id de una persona no cambia");
  sinModelo();
});

test("con la duda se pregunta: «2 cortes» → ¿Cuántas personas son? → «1 persona» sigue la cita de siempre", { skip }, async () => {
  P = UNO;
  const tel = telefono();
  let s = await escribe(tel, "quiero agendar 2 cortes de caballero mañana");
  assert.match(s.texto, /¿Cuántas personas son\?/);
  assert.deepEqual(s.opciones.map((o) => o.title), ["1 persona", "2 personas", "3 personas", "4 personas"]);
  assert.ok(s.opciones.every((o) => decodeId(o.id)?.step === "gp"));
  s = await toca(tel, "1 persona");
  assert.ok(!/👥/.test(s.texto), "una persona: sin bloque de grupo");
  assert.match(s.texto, /✂️ Corte de caballero/);
  sinModelo();
});

test("con la duda, escribir el número también sirve: «para mí y mis hijos» → «3»", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  let s = await escribe(tel, "quiero agendar para mí y mis hijos");
  assert.match(s.texto, /¿Cuántas personas son\?/);
  s = await escribe(tel, "3");
  assert.match(s.texto, /👥 3 personas/);
  assert.match(s.texto, /los 3 nombres/);
  s = await escribe(tel, "Juan");
  assert.match(s.texto, /Necesito el nombre de cada una de las 3 personas/);
  // Un saludo a media pregunta no es un nombre: sigue su camino normal.
  s = await escribe(tel, "hola");
  assert.match(s.texto, /¿En qué te ayudo\?/);
  sinModelo();
});

test("más de 4: se dice el tope y se vuelve a preguntar", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  const s = await escribe(tel, "somos 6, ¿nos pueden atender mañana?");
  assert.match(s.texto, /hasta 4 lugares/);
  assert.match(s.texto, /¿Cuántas personas son\?/);
  sinModelo();
});

test("«✖️ Mejor no» en la confirmación no agenda nada", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  let s = await escribe(tel, "dos lugares mañana a las 5 pm para corte de caballero");
  s = await escribe(tel, "Carlos, Juan");
  s = await toca(tel, "Lo mismo para todos");
  assert.match(s.texto, /Van sus citas así:/);
  s = await toca(tel, "Mejor no");
  const { citas } = await citasDelChat(tel);
  assert.equal(citas.length, 0);
  void LUIS;
});
