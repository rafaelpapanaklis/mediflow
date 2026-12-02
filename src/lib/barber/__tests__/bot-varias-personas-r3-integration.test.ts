// Bot de barber: varias personas, VUELTA 3 (ws6-t2, 1-dic-2026) de punta a
// punta: la «Revisión 2» de ws6-t3 sobre el PR #436, cada cosa con su prueba y
// su contraprueba. Entra por el webhook (ingestBarberInbound) y por «Mi cuenta»
// (reagendar.ts) como un cliente de verdad. Meta, Claude y Whisper simulados
// (_wa-arnes.ts): NADA sale a la red.
//
// 🔴 R2-1 se ve SOLO en Postgres de verdad: PGlite no trae btree_gist y sin él
// sql/barber_agenda.sql no crea barber_appt_no_overlap. Este archivo se corre
// también contra un Postgres 17 local con btree_gist y TODOS los sql/barber*
// aplicados (BARBER_PG_REAL=1, kit correr-pg17.sh del reporte), y ahí la
// primera prueba exige que la constraint exista y NO sea diferible, como en
// producción. Sobre PGlite esas pruebas siguen sirviendo para la lógica.
//
//   R2-1 mover un grupo «una tras otra» 15 min adelante / atrás, y «juntos» de día.
//   R2-2 «Sí, cancelar» del recordatorio y «CANCELAR» + «sí» se llevan a los acompañantes.
//   R2-3 agregar «justo después» de una cita de 35 o 40 min (fuera de la rejilla).
//   R2-4 «Mi cuenta» → Cambiar mueve al grupo entero (o lo dice).
//   R2-5 «2 a las 5» en «¿Cuántas personas?».
//   R2-6 pasado, «otro horario», «Del Río».
import {
  borrarTodo,
  crearTienda,
  entrante,
  entranteToque,
  enviados,
  instalarFetch,
  limpiar,
  modelRequests,
  prisma,
  restaurarFetch,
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
import { dayRowTitle } from "../bot-motor-core";
import { barberCancelAskButtons, barberReminderButtons, barberWaTemplate } from "../whatsapp-core";
import { getRescheduleOptions, rescheduleFromPortal } from "../reagendar";

/** Beto y Luis: caben «juntos». */
let DOS: Tienda;
let LUIS = "";
/** Solo Beto: los grupos van «una tras otra». */
let UNO: Tienda;
let P: Tienda;

const MANANA = addIsoDays(barberTodayISO(TZ), 1);
const PASADO = addIsoDays(MANANA, 1);
const TITULO_MANANA = dayRowTitle(MANANA);
const TITULO_PASADO = dayRowTitle(PASADO);
const BOT_ON = { enabled: true, aiDailyCapMxn: 50, hours: { mode: "always" } };
const REMINDER = barberWaTemplate("reminder").name;
const PG_REAL = process.env.BARBER_PG_REAL === "1";

before(async () => {
  if (!BASE_LOCAL) return;
  process.env.BARBER_ANTHROPIC_API_KEY = "sk-prueba-guionada";
  process.env.OPENAI_API_KEY = "sk-prueba-whisper";
  delete process.env.BARBER_BOT_AI_MODEL;
  instalarFetch();
  DOS = await crearTienda({ name: "Barbería Dos Sillas R3", plan: "PROFESIONAL" });
  const luis = await prisma.barber.create({ data: { barbershopId: DOS.id, name: "Luis", isActive: true } });
  await prisma.barberSchedule.createMany({
    data: Array.from({ length: 7 }, (_, d) => ({
      barbershopId: DOS.id, barberId: luis.id, dayOfWeek: d, startMinute: 10 * 60, endMinute: 20 * 60, isActive: true,
    })),
  });
  LUIS = luis.id;
  UNO = await crearTienda({ name: "Barbería Una Silla R3", plan: "PROFESIONAL" });
  for (const t of [DOS, UNO]) await saveBarberBotSettings(t.id, BOT_ON);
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
    await prisma.barberMessage.deleteMany({ where: { barbershopId: t.id } });
    await prisma.barberAppointmentService.deleteMany({ where: { appointment: { barbershopId: t.id } } });
    await prisma.barberAppointment.deleteMany({ where: { barbershopId: t.id } });
    await prisma.barberBotPause.deleteMany({ where: { barbershopId: t.id } });
    await prisma.barberClient.deleteMany({ where: { barbershopId: t.id } });
  }
});

/* ── Ayudas ─────────────────────────────────────────────────────────── */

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

function opcion(prev: Salida, parte: string): { id: string; title: string } {
  const op = prev.opciones.find((o) => o.title.toLowerCase().includes(parte.toLowerCase()));
  assert.ok(op, `no hay opción «${parte}» en: ${prev.opciones.map((o) => o.title).join(" | ")}\n${prev.texto}`);
  return op;
}

async function toca(phone: string, parte: string): Promise<Salida> {
  const prev = ultimo();
  const op = opcion(prev, parte);
  const { value, msg } = entranteToque(P, phone, { id: op.id, title: op.title }, prev.tipo === "lista" ? "list_reply" : "button_reply");
  await ingestBarberInbound(value, msg);
  return ultimo();
}

/** Un botón del recordatorio (id propio, no del bot). */
async function tocaBoton(phone: string, b: { id: string; title: string }): Promise<Salida> {
  const { value, msg } = entranteToque(P, phone, b, "button_reply");
  await ingestBarberInbound(value, msg);
  return ultimo();
}

async function citasDe(t: Tienda) {
  return prisma.barberAppointment.findMany({
    where: { barbershopId: t.id },
    orderBy: [{ startAt: "asc" }, { clientName: "asc" }],
  });
}

function hora(d: Date): string {
  const p = getBarberTzParts(d, TZ);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

function diaDe(d: Date): string {
  const p = getBarberTzParts(d, TZ);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

function a(hh: number, mm = 0, dia = MANANA): Date {
  return barberTzLocalToUtc(dia, hh, mm, TZ);
}

/** Una cita ya agendada (de otro cliente o del mismo teléfono). */
async function citaYa(
  t: Tienda,
  o: { phone: string; name: string; barberId: string; h: number; m?: number; min?: number; status?: "PENDING" | "CONFIRMED" },
) {
  const start = a(o.h, o.m ?? 0);
  return prisma.barberAppointment.create({
    data: {
      barbershopId: t.id, clientName: o.name, clientPhone: o.phone, barberId: o.barberId,
      startAt: start, endAt: new Date(start.getTime() + (o.min ?? 30) * 60_000),
      status: o.status ?? "PENDING", source: "WHATSAPP",
      services: { create: [{ serviceId: t.corteId, priceAtBooking: 180 }] },
    },
  });
}

/** Grupo Carlos + Juan, corte los dos, mañana a las 5 (DOS: juntos; UNO: una tras otra). */
async function grupoAgendado(tel: string): Promise<void> {
  await escribe(tel, "somos 2, ¿me apartas lugar mañana a las 5?");
  await escribe(tel, "Carlos, Juan");
  await toca(tel, "Corte de caballero");
  await toca(tel, "Lo mismo para todos");
  const s = await toca(tel, "Sí, agéndalas");
  assert.match(s.texto, /Sus citas|Su solicitud/);
}

const fila = (c: { clientName: string | null; startAt: Date; endAt: Date }) => `${c.clientName} ${hora(c.startAt)}-${hora(c.endAt)}`;
const sinModelo = () => assert.equal(modelRequests.length, 0, "no debía llamar al modelo (es gratis)");

/* ── R2-1: la constraint de producción ──────────────────────────────── */

test("R2-1. contra Postgres de verdad: barber_appt_no_overlap existe y NO es diferible (como en producción)", { skip: skip || (!PG_REAL && "solo con BARBER_PG_REAL=1 (Postgres 17 con btree_gist)") }, async () => {
  const rows = await prisma.$queryRaw<{ condeferrable: boolean }[]>`
    SELECT condeferrable FROM pg_constraint WHERE conname = 'barber_appt_no_overlap'`;
  assert.equal(rows.length, 1, "la constraint tiene que existir: si no, estas pruebas no prueban R2-1");
  assert.equal(rows[0].condeferrable, false);
  // Y de verdad muerde: dos citas vivas encimadas del mismo barbero.
  await citaYa(UNO, { phone: telefono(), name: "Uno", barberId: UNO.barberId, h: 12 });
  await assert.rejects(citaYa(UNO, { phone: telefono(), name: "Dos", barberId: UNO.barberId, h: 12, m: 15 }), /23P01|exclusion|conflict/i);
});

test("R2-1. «una tras otra» 15 min ADELANTE: se mueven los dos (antes 23P01 → «ya no caben»)", { skip }, async () => {
  P = UNO;
  const tel = telefono();
  await grupoAgendado(tel);
  assert.deepEqual((await citasDe(UNO)).map(fila), ["Carlos 17:00-17:30", "Juan 17:30-18:00"]);
  let s = await escribe(tel, "quiero cambiar mi cita");
  assert.match(s.texto, /los muevo a todos/);
  s = await toca(tel, TITULO_MANANA);
  s = await toca(tel, "Tarde");
  assert.match(s.texto, /Ahí caben los 2/);
  // Escrita, como el pedido real («me puedes mover la cita alas 5:40»).
  s = await escribe(tel, "a las 5:15 pm");
  assert.match(s.texto, /Sus citas se movieron/);
  assert.deepEqual((await citasDe(UNO)).map(fila), ["Carlos 17:15-17:45", "Juan 17:45-18:15"]);
  assert.ok((await citasDe(UNO)).every((c) => c.barberId === UNO.barberId), "nadie quedó sin barbero");
  sinModelo();
});

test("R2-1. contraprueba: 15 min ATRÁS y «juntos» a otro día también; y con otro cliente en medio, nadie se mueve", { skip }, async () => {
  P = UNO;
  const tel = telefono();
  await grupoAgendado(tel);
  await escribe(tel, "quiero cambiar mi cita");
  await toca(tel, TITULO_MANANA);
  let s = await toca(tel, "Tarde");
  s = await escribe(tel, "a las 4:45 pm");
  assert.match(s.texto, /Sus citas se movieron/);
  assert.deepEqual((await citasDe(UNO)).map(fila), ["Carlos 16:45-17:15", "Juan 17:15-17:45"]);

  // «juntos» (DOS) a otro día: cada quien con su barbero.
  P = DOS;
  limpiar();
  const tel2 = telefono();
  await grupoAgendado(tel2);
  const antes = await citasDe(DOS);
  await escribe(tel2, "quiero cambiar mi cita");
  s = await toca(tel2, TITULO_PASADO);
  s = await toca(tel2, "Tarde");
  s = await escribe(tel2, "a las 5 pm");
  assert.match(s.texto, /Sus citas se movieron/);
  const despues = await citasDe(DOS);
  assert.deepEqual(despues.map((c) => `${diaDe(c.startAt)} ${hora(c.startAt)}`), [`${PASADO} 17:00`, `${PASADO} 17:00`]);
  assert.deepEqual(
    despues.map((c) => [c.clientName, c.barberId]).sort(),
    antes.map((c) => [c.clientName, c.barberId]).sort(),
    "cada quien con el mismo barbero",
  );

  // Y un empalme de verdad (otro cliente) sigue sin dejar mover a nadie.
  P = UNO;
  limpiar();
  await prisma.barberAppointment.deleteMany({ where: { barbershopId: UNO.id } });
  const tel3 = telefono();
  await grupoAgendado(tel3);
  await citaYa(UNO, { phone: telefono(), name: "Otro", barberId: UNO.barberId, h: 18 });
  await escribe(tel3, "quiero cambiar mi cita");
  await toca(tel3, TITULO_MANANA);
  s = await toca(tel3, "Tarde");
  s = await escribe(tel3, "a las 5:45 pm");
  assert.match(s.texto, /no la tengo libre/);
  assert.deepEqual(
    (await citasDe(UNO)).filter((c) => c.clientName !== "Otro").map(fila),
    ["Carlos 17:00-17:30", "Juan 17:30-18:00"],
    "nadie se movió",
  );
  sinModelo();
});

/* ── R2-2: el recordatorio también cancela a los acompañantes ───────── */

async function grupoAceptadoConRecordatorio(tel: string) {
  P = DOS;
  await grupoAgendado(tel);
  await prisma.barberAppointment.updateMany({ where: { barbershopId: DOS.id }, data: { status: "CONFIRMED" } });
  const head = (await citasDe(DOS)).find((c) => c.clientName === "Carlos");
  assert.ok(head);
  await prisma.barberMessage.create({
    data: {
      barbershopId: DOS.id, direction: "OUTBOUND", phone: tel, body: "Hola Carlos, te recordamos tu visita…",
      templateName: REMINDER, status: "DELIVERED", waMessageId: `wamid.REC.${head.id}`, appointmentId: head.id,
    },
  });
  limpiar();
  return head;
}

test("R2-2. «❌ Cancelar» → «Sí, cancelar» del recordatorio cancela también a Juan y lo dice", { skip }, async () => {
  const tel = telefono();
  const head = await grupoAceptadoConRecordatorio(tel);
  let s = await tocaBoton(tel, barberReminderButtons(head.id)[2]);
  assert.match(s.texto, /^¿Cancelo tu visita/);
  assert.equal((await citasDe(DOS)).filter((c) => c.status === "CANCELLED").length, 0, "preguntar no cancela");
  s = await tocaBoton(tel, barberCancelAskButtons(head.id)[0]);
  assert.match(s.texto, /^❌ Tu visita del .* quedó cancelada \(y la de Juan\)\./);
  assert.deepEqual((await citasDe(DOS)).map((c) => [c.clientName, c.status]).sort(), [["Carlos", "CANCELLED"], ["Juan", "CANCELLED"]]);
});

test("R2-2. «CANCELAR» escrito + «sí» hace lo mismo; una cita sola queda igual que siempre", { skip }, async () => {
  const tel = telefono();
  await grupoAceptadoConRecordatorio(tel);
  let s = await escribe(tel, "CANCELAR");
  assert.match(s.texto, /^¿Cancelo tu visita/);
  s = await escribe(tel, "sí");
  assert.match(s.texto, /quedó cancelada \(y la de Juan\)\./);
  assert.ok((await citasDe(DOS)).every((c) => c.status === "CANCELLED"));

  // Contraprueba: una cita SOLA (y otro grupo ajeno vivo que no se toca).
  limpiar();
  const ajeno = telefono();
  await grupoAgendado(ajeno);
  const sola = await citaYa(DOS, { phone: telefono(), name: "Solo", barberId: DOS.barberId, h: 12, status: "CONFIRMED" });
  await prisma.barberMessage.create({
    data: {
      barbershopId: DOS.id, direction: "OUTBOUND", phone: sola.clientPhone!, body: "Hola, te recordamos tu visita…",
      templateName: REMINDER, status: "DELIVERED", waMessageId: `wamid.REC.${sola.id}`, appointmentId: sola.id,
    },
  });
  limpiar();
  await tocaBoton(sola.clientPhone!, barberReminderButtons(sola.id)[2]);
  s = await tocaBoton(sola.clientPhone!, barberCancelAskButtons(sola.id)[0]);
  assert.match(s.texto, /^❌ Tu visita del .* quedó cancelada\. Cuando quieras/, "sin «(y la de…)»");
  const vivas = (await citasDe(DOS)).filter((c) => c.status !== "CANCELLED").map((c) => c.clientName).sort();
  assert.deepEqual(vivas, ["Carlos", "Juan"], "el grupo ajeno sigue vivo");
});

test("R2-2. por el bot, una cita SIN ficha con acompañantes agregados: «(y la de Diego)» y los dos cancelados", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  await citaYa(DOS, { phone: tel, name: "Saúl", barberId: DOS.barberId, h: 17 });
  await escribe(tel, "somos 2 a las 5");
  await escribe(tel, "Saúl y Diego");
  await toca(tel, "Corte de caballero");
  await toca(tel, "Lo mismo para todos");
  await toca(tel, TITULO_MANANA);
  await toca(tel, "Sí, agrégalo");
  assert.equal((await citasDe(DOS)).length, 2);
  await escribe(tel, "cancela mi cita");
  const s = await toca(tel, "Sí, cancelar");
  assert.match(s.texto, /❌ Tu cita [A-Z0-9-]+ quedó cancelada \(y la de Diego\)\./);
  assert.ok((await citasDe(DOS)).every((c) => c.status === "CANCELLED"), "antes Diego se quedaba vivo por este camino");
  sinModelo();
});

/* ── R2-3: justo después de una cita de 35 o 40 min ─────────────────── */

test("R2-3. su cita dura 35 min (5:00–5:35): Diego entra a las 5:35, fuera de la rejilla", { skip }, async () => {
  P = UNO;
  const tel = telefono();
  await citaYa(UNO, { phone: tel, name: "Saúl", barberId: UNO.barberId, h: 17, min: 35 });
  await escribe(tel, "somos 2 a las 5");
  await escribe(tel, "Saúl y Diego");
  await toca(tel, "Corte de caballero");
  await toca(tel, "Lo mismo para todos");
  let s = await toca(tel, TITULO_MANANA);
  assert.match(s.texto, /➡️ Diego — 5:35 pm con Beto/, "antes: «no hay lugar… ni justo después»");
  s = await toca(tel, "Sí, agrégalo");
  assert.match(s.texto, /Listo, quedaron juntos/);
  assert.deepEqual((await citasDe(UNO)).map(fila), ["Saúl 17:00-17:35", "Diego 17:35-18:05"]);
  sinModelo();
});

test("R2-3. contraprueba: 40 min y otro cliente a las 6 → Diego NO cabe (5:40–6:10) y se dice claro", { skip }, async () => {
  P = UNO;
  const tel = telefono();
  await citaYa(UNO, { phone: tel, name: "Saúl", barberId: UNO.barberId, h: 17, min: 40 });
  await citaYa(UNO, { phone: telefono(), name: "Otro", barberId: UNO.barberId, h: 18 });
  await escribe(tel, "somos 2 a las 5");
  await escribe(tel, "Saúl y Diego");
  await toca(tel, "Corte de caballero");
  await toca(tel, "Lo mismo para todos");
  const s = await toca(tel, TITULO_MANANA);
  assert.match(s.texto, /Diego todavía NO tiene lugar/);
  assert.equal((await citasDe(UNO)).length, 2, "no se creó nada");
  sinModelo();
});

/* ── R2-4: «Mi cuenta» → Cambiar ────────────────────────────────────── */

test("R2-4. «Mi cuenta» sobre la cita de quien reservó: solo horas donde caben todos, y mueve a TODOS", { skip }, async () => {
  P = UNO;
  const tel = telefono();
  await grupoAgendado(tel);
  const head = (await citasDe(UNO)).find((c) => c.clientName === "Carlos");
  assert.ok(head?.clientId, "quien reservó por el bot tiene ficha");
  const shop = { id: UNO.id, timezone: TZ };
  const dias = await getRescheduleOptions({ shop, clientId: head.clientId, appointmentId: head.id, mode: "dias" });
  assert.equal(dias.ok, true);
  assert.deepEqual(dias.grupo, ["Juan"]);
  // Otro cliente a las 6: a las 5:30 Juan (6:00–6:30) lo pisaría.
  await citaYa(UNO, { phone: telefono(), name: "Otro", barberId: UNO.barberId, h: 18 });
  const horas = await getRescheduleOptions({ shop, clientId: head.clientId, appointmentId: head.id, mode: "horas", dateISO: MANANA });
  const ts = (horas.slots ?? []).map((x) => x.time);
  assert.ok(ts.includes("16:00") && !ts.includes("17:30") && !ts.includes("17:00"), ts.join(" "));
  // Si no caben (5:30), lo dice y no mueve a nadie.
  const no = await rescheduleFromPortal({ shop, clientId: head.clientId, appointmentId: head.id, dateISO: MANANA, time: "17:30" });
  assert.equal(no.code, "grupoTaken");
  assert.deepEqual((await citasDe(UNO)).filter((c) => c.clientName !== "Otro").map(fila), ["Carlos 17:00-17:30", "Juan 17:30-18:00"]);
  // A las 4 sí: los dos.
  const si = await rescheduleFromPortal({ shop, clientId: head.clientId, appointmentId: head.id, dateISO: MANANA, time: "16:00" });
  assert.equal(si.ok, true);
  assert.equal(si.mode, "moved");
  assert.deepEqual((await citasDe(UNO)).filter((c) => c.clientName !== "Otro").map(fila), ["Carlos 16:00-16:30", "Juan 16:30-17:00"]);
  const nota = (await prisma.barberAppointment.findUniqueOrThrow({ where: { id: head.id } })).notes ?? "";
  assert.match(nota, /Con su grupo \(2 personas\)/);
});

test("R2-4. contraprueba: una cita SOLA se reagenda igual que siempre; el grupo ya aceptado con aprobación a mano lo dice", { skip }, async () => {
  P = UNO;
  const tel = telefono();
  await escribe(tel, "quiero un corte de caballero mañana a las 12");
  // (cita sola por el bot, para tener ficha)
  let s = ultimo();
  for (let i = 0; i < 4 && !/Tu cita|Tu solicitud/.test(s.texto); i++) {
    const op = s.opciones.find((o) => /Sí|agend|confirm/i.test(o.title));
    if (!op) break;
    s = await toca(tel, op.title);
  }
  const sola = (await citasDe(UNO)).find((c) => c.clientPhone === tel);
  assert.ok(sola?.clientId, `cita sola con ficha (${s.texto})`);
  const shop = { id: UNO.id, timezone: TZ };
  const dias = await getRescheduleOptions({ shop, clientId: sola.clientId, appointmentId: sola.id, mode: "dias" });
  assert.equal(dias.ok, true);
  assert.equal(dias.grupo, undefined, "una cita sola no trae grupo");
  const r = await rescheduleFromPortal({ shop, clientId: sola.clientId, appointmentId: sola.id, dateISO: MANANA, time: "13:00" });
  assert.equal(r.ok, true);
  assert.equal(hora((await prisma.barberAppointment.findUniqueOrThrow({ where: { id: sola.id } })).startAt), "13:00");

  // Grupo ya aceptado y la barbería aprueba a mano: «Mi cuenta» lo dice y no crea una solicitud solo para uno.
  limpiar();
  const tel2 = telefono();
  await grupoAgendado(tel2);
  await prisma.barberAppointment.updateMany({ where: { barbershopId: UNO.id, clientPhone: { not: tel } }, data: { status: "CONFIRMED" } });
  const head = (await citasDe(UNO)).find((c) => c.clientName === "Carlos");
  assert.ok(head?.clientId);
  const op = await getRescheduleOptions({ shop, clientId: head.clientId, appointmentId: head.id, mode: "dias" });
  assert.equal(op.code, "grupoManual");
  const mv = await rescheduleFromPortal({ shop, clientId: head.clientId, appointmentId: head.id, dateISO: MANANA, time: "16:00" });
  assert.equal(mv.code, "grupoManual");
  assert.deepEqual(
    (await citasDe(UNO)).filter((c) => c.clientName === "Carlos" || c.clientName === "Juan").map(fila),
    ["Carlos 17:00-17:30", "Juan 17:30-18:00"],
  );
});

/* ── R2-5 y R2-6 ────────────────────────────────────────────────────── */

test("R2-5. «¿Cuántas personas son?» → «2 a las 5» toma el 2 y anota la hora (sin volver a preguntar)", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  let s = await escribe(tel, "quiero agendar 2 cortes");
  assert.match(s.texto, /¿Cuántas personas son\?/);
  s = await escribe(tel, "2 a las 5");
  assert.match(s.texto, /¿Cómo se llaman\?/);
  assert.match(s.texto, /👥 2 personas/);
  assert.match(s.texto, /🕒 5 pm/, "la hora quedó anotada");
  // Contraprueba: «mañana a las 4» sigue sin ser 4 personas.
  const tel2 = telefono();
  await escribe(tel2, "quiero agendar 2 cortes");
  s = await escribe(tel2, "mañana a las 4");
  assert.match(s.texto, /¿Cuántas personas son\?/);
  sinModelo();
});

test("R2-6. «Del Río, Ana» son dos nombres con su apellido; «De saul y diego» sigue sin el «de»", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  await escribe(tel, "somos 2 a las 5");
  let s = await escribe(tel, "Del Río, Ana");
  assert.match(s.texto, /• Del Río\n• Ana/);
  const tel2 = telefono();
  await escribe(tel2, "somos 2 a las 5");
  s = await escribe(tel2, "De saul y diego");
  assert.match(s.texto, /• Saul\n• Diego/);
  sinModelo();
});

test("R2-6. a media cita de UNA persona, «la otra vez fui yo y mi hijo…» no la vuelve grupo", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  let s = await escribe(tel, "quiero un corte de caballero mañana");
  assert.doesNotMatch(s.texto, /👥/);
  s = await escribe(tel, "la otra vez fui yo y mi hijo y nos atendió Beto");
  assert.doesNotMatch(s.texto, /👥|¿Cómo se llaman\?|Escríbeme los 2 nombres/);
  // Contraprueba: dicho en presente sí es grupo.
  s = await escribe(telefono(), "quiero cita para mí y mi hijo mañana a las 5");
  assert.match(s.texto, /👥 2 personas/);
});
