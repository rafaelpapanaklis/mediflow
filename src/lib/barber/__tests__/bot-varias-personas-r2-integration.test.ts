// Bot de barber: varias personas, VUELTA 2 (ws6-t2, 1-dic-2026) de punta a
// punta: lo que encontró la revisión de ws6-t3 en el PR #436, cada cosa con su
// prueba y su contraprueba. Entra por el webhook (ingestBarberInbound) como un
// cliente de verdad. Postgres local (PGlite en las pruebas del servidor); Meta,
// Claude y Whisper simulados (_wa-arnes.ts): NADA sale a la red.
//
//   1. «Corte + Facial» (Fénix) se agenda; antes el bot volvía a pedir nombres.
//   2. «los dos» de servicios/barberos no vuelve grupo una cita; «no, solo yo»,
//      el botón «👤 Solo yo» y un «no» suelto sacan del grupo sin perder nada.
//   3. Quien YA tiene su cita a esa hora: se agregan los demás a ella; si no
//      caben, se dice claro que los demás NO quedaron.
//   4. Cambiar la cita de un grupo mueve a TODOS (solo donde caben todos).
//   5-7. carnal / «mañana a las 4» / «yo» con perfil raro, «De saul…», teléfono.
//   8. El «✅» de un resumen anterior no agenda.
//   9. Precio con ajuste por barbero en «juntos»: rango, y el final cae dentro.
//  10. Cancelar dice también los acompañantes.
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
import { guardarAjustesDeServicio } from "../precio-barbero";

/** Beto y Luis: caben «juntos». */
let DOS: Tienda;
let LUIS = "";
/** Solo Beto. */
let UNO: Tienda;
/** Beto y Luis, con «Corte + Facial» en el catálogo (como Fénix). */
let FENIX: Tienda;
let CORTE_FACIAL = "";
let P: Tienda;

const MANANA = addIsoDays(barberTodayISO(TZ), 1);
const TITULO_MANANA = dayRowTitle(MANANA);
const BOT_ON = { enabled: true, aiDailyCapMxn: 50, hours: { mode: "always" } };

async function conLuis(t: Tienda): Promise<string> {
  const luis = await prisma.barber.create({ data: { barbershopId: t.id, name: "Luis", isActive: true } });
  await prisma.barberSchedule.createMany({
    data: Array.from({ length: 7 }, (_, d) => ({
      barbershopId: t.id, barberId: luis.id, dayOfWeek: d, startMinute: 10 * 60, endMinute: 20 * 60, isActive: true,
    })),
  });
  return luis.id;
}

before(async () => {
  if (!BASE_LOCAL) return;
  process.env.BARBER_ANTHROPIC_API_KEY = "sk-prueba-guionada";
  process.env.OPENAI_API_KEY = "sk-prueba-whisper";
  delete process.env.BARBER_BOT_AI_MODEL;
  instalarFetch();
  DOS = await crearTienda({ name: "Barbería Dos Sillas R2", plan: "PROFESIONAL" });
  LUIS = await conLuis(DOS);
  UNO = await crearTienda({ name: "Barbería Una Silla R2", plan: "PROFESIONAL" });
  FENIX = await crearTienda({ name: "Barbería Combo R2", plan: "PROFESIONAL" });
  await conLuis(FENIX);
  const cf = await prisma.barberService.create({
    data: { barbershopId: FENIX.id, name: "Corte + Facial", durationMin: 45, price: 250, isActive: true },
  });
  CORTE_FACIAL = cf.id;
  for (const t of [DOS, UNO, FENIX]) await saveBarberBotSettings(t.id, BOT_ON);
});

after(async () => {
  restaurarFetch();
  if (!BASE_LOCAL) return;
  await borrarTodo();
});

beforeEach(async () => {
  limpiar();
  if (!BASE_LOCAL || !DOS) return;
  for (const t of [DOS, UNO, FENIX]) {
    await saveBarberBotSettings(t.id, BOT_ON);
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

/** Toca un botón GUARDADO de un mensaje anterior (no el del último). */
async function tocaViejo(phone: string, op: { id: string; title: string }): Promise<Salida> {
  const { value, msg } = entranteToque(P, phone, op, "button_reply");
  await ingestBarberInbound(value, msg);
  return ultimo();
}

async function grupoDe(ids: string[]) {
  if (ids.length === 0) return [];
  return prisma.$queryRaw<{ appointmentId: string; groupId: string; position: number; mode: string }[]>`
    SELECT i."appointmentId", i."groupId", i."position", g."mode"
    FROM "barber_appointment_group_items" i JOIN "barber_appointment_groups" g ON g."id" = i."groupId"
    WHERE i."groupId" IN (SELECT x."groupId" FROM "barber_appointment_group_items" x WHERE x."appointmentId" = ANY(${ids}::text[]))
    ORDER BY i."position"`;
}

async function citasDe(t: Tienda) {
  return prisma.barberAppointment.findMany({
    where: { barbershopId: t.id },
    orderBy: [{ startAt: "asc" }, { clientName: "asc" }],
    include: { services: { include: { service: { select: { name: true } } } } },
  });
}

function hora(d: Date): string {
  const p = getBarberTzParts(d, TZ);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

function a(hh: number, mm = 0): Date {
  return barberTzLocalToUtc(MANANA, hh, mm, TZ);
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

/** Grupo Carlos + Juan, corte los dos, mañana a las 5 (juntos en DOS). */
async function grupoAgendado(tel: string): Promise<void> {
  await escribe(tel, "somos 2, ¿me apartas lugar mañana a las 5?");
  await escribe(tel, "Carlos, Juan");
  await toca(tel, "Corte de caballero");
  await toca(tel, "Lo mismo para todos");
  const s = await toca(tel, "Sí, agéndalas");
  assert.match(s.texto, /Sus citas|Su solicitud/);
}

const sinModelo = () => assert.equal(modelRequests.length, 0, "no debía llamar al modelo (es gratis)");

/* ── 1. «Corte + Facial» ────────────────────────────────────────────── */

test("1. Fénix con «Corte + Facial»: se agenda el grupo (antes volvía a pedir los nombres)", { skip }, async () => {
  P = FENIX;
  const tel = telefono();
  let s = await escribe(tel, "Me puedes apartar dos lugares a las 5");
  s = await escribe(tel, "Saúl y Diego");
  s = await toca(tel, "Corte + Facial");
  assert.match(s.texto, /• Saúl — Corte \+ Facial\n• Diego\n/);
  assert.match(s.texto, /¿Qué servicio para Diego\?/, "sigue con Diego (antes: «¿Cómo se llaman?» otra vez)");
  s = await toca(tel, "Corte de caballero");
  assert.match(s.texto, /¿Qué día les acomoda\?/);
  s = await toca(tel, TITULO_MANANA);
  assert.match(s.texto, /^Van sus citas así:/m);
  assert.match(s.texto, /• Saúl — Corte \+ Facial\n• Diego — Corte de caballero/);
  assert.match(s.texto, /\$430 en total/, "250 + 180: «Corte + Facial» es UN servicio");
  s = await toca(tel, "Sí, agéndalas");
  assert.match(s.texto, /• Saúl — 5 pm con \w+\n• Diego — 5 pm con \w+/);
  const citas = await citasDe(FENIX);
  assert.deepEqual(
    citas.map((c) => [c.clientName, hora(c.startAt), hora(c.endAt), c.services.map((x) => x.service?.name).join("|")]).sort(),
    [["Diego", "17:00", "17:30", "Corte de caballero"], ["Saúl", "17:00", "17:45", "Corte + Facial"]],
  );
  assert.ok(CORTE_FACIAL);
  sinModelo();
});

/* ── 2. «los dos» y la salida del grupo ─────────────────────────────── */

test("2. «corte y barba, los dos» y «cualquiera de los dos» NO vuelven grupo la cita", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  let s = await escribe(tel, "quiero corte de caballero y barba, los dos, mañana a las 5 pm");
  assert.doesNotMatch(s.texto, /👥|¿Cómo se llaman\?|¿Cuántas personas son\?/);
  const tel2 = telefono();
  s = await escribe(tel2, "quiero un corte de caballero mañana");
  assert.doesNotMatch(s.texto, /👥/);
  s = await escribe(tel2, "cualquiera de los dos");
  assert.doesNotMatch(s.texto, /👥|¿Cómo se llaman\?/, "a media cita, «cualquiera de los dos» no salta al grupo");
  sinModelo();
});

test("2. la salida: «no, solo yo» escrito, el botón «👤 Solo yo» y un «no» suelto", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  let s = await escribe(tel, "somos 2 para corte de caballero mañana a las 5 pm");
  assert.match(s.texto, /¿Cómo se llaman\?/);
  assert.ok(s.opciones.some((o) => o.title === "👤 Solo yo"), "siempre hay salida");
  s = await escribe(tel, "no, solo yo");
  assert.match(s.texto, /Va, solo para ti\./);
  assert.doesNotMatch(s.texto, /👥/);
  assert.match(s.texto, /Corte de caballero/, "lo que ya dijo no se pierde");

  const tel2 = telefono();
  s = await escribe(tel2, "somos 2 a las 5");
  s = await toca(tel2, "Solo yo");
  assert.doesNotMatch(s.texto, /👥/);
  assert.match(s.texto, /¿Qué servicio quieres\?/);

  const tel3 = telefono();
  s = await escribe(tel3, "somos 2 a las 5");
  s = await escribe(tel3, "no");
  assert.match(s.texto, /¿Entonces la cita es solo para ti\?/, "un «no» ya no tira todo");
  s = await toca(tel3, "Sí, solo para mí");
  assert.match(s.texto, /¿Qué servicio quieres\?/);
  assert.equal((await citasDe(DOS)).length, 0);
  sinModelo();
});

/* ── 3. Ya tenía su cita a esa hora ─────────────────────────────────── */

test("3. Fénix real: ya tiene su cita de las 5 → se agrega a Diego a ella (mismo folio, ligados)", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  const suya = await citaYa(DOS, { phone: tel, name: "Saúl", barberId: DOS.barberId, h: 17 });
  let s = await escribe(tel, "somos 2 a las 5");
  s = await escribe(tel, "Saúl y Diego");
  s = await toca(tel, "Corte de caballero");
  s = await toca(tel, "Lo mismo para todos");
  s = await toca(tel, TITULO_MANANA);
  assert.match(s.texto, /📌 Saúl ya tiene su cita .* a las 5 pm con Beto/);
  assert.match(s.texto, /➡️ Diego — 5 pm con Luis/);
  assert.match(s.texto, /¿Lo agrego\?/);
  s = await toca(tel, "Sí, agrégalo");
  assert.match(s.texto, /Listo, quedaron juntos/);
  assert.match(s.texto, /• Saúl — 5 pm con Beto \(ya la tenías\)\n• Diego — 5 pm con Luis/);
  const citas = await citasDe(DOS);
  assert.equal(citas.length, 2, "la suya + la de Diego, nada duplicado");
  const diego = citas.find((c) => c.clientName === "Diego");
  assert.ok(diego);
  assert.equal(diego.barberId, LUIS);
  assert.equal(diego.clientPhone, null);
  assert.equal(diego.status, "PENDING", "mismo estado que la suya: la barbería acepta el grupo entero");
  const g = await grupoDe([suya.id]);
  assert.deepEqual(g.map((x) => [x.appointmentId, x.position, x.mode]), [[suya.id, 0, "juntos"], [diego.id, 1, "juntos"]]);
  sinModelo();
});

test("3. contraprueba: su cita ya está ACEPTADA y la barbería aprueba a mano → se dice claro que Diego NO quedó", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  await citaYa(DOS, { phone: tel, name: "Saúl", barberId: DOS.barberId, h: 17, status: "CONFIRMED" });
  await escribe(tel, "somos 2 a las 5");
  await escribe(tel, "Saúl y Diego");
  await toca(tel, "Corte de caballero");
  await toca(tel, "Lo mismo para todos");
  const s = await toca(tel, TITULO_MANANA);
  assert.match(s.texto, /📌 Saúl ya tiene su cita/);
  assert.match(s.texto, /Diego todavía NO tiene lugar/);
  assert.ok(s.opciones.some((o) => /con una persona/i.test(o.title)));
  assert.equal((await citasDe(DOS)).length, 1, "no se creó nada");
  sinModelo();
});

test("3. un solo barbero: Diego va justo después; si tampoco cabe, se dice claro que NO quedó", { skip }, async () => {
  P = UNO;
  const tel = telefono();
  await citaYa(UNO, { phone: tel, name: "Saúl", barberId: UNO.barberId, h: 17 });
  let s = await escribe(tel, "somos 2 a las 5");
  s = await escribe(tel, "Saúl y Diego");
  s = await toca(tel, "Corte de caballero");
  s = await toca(tel, "Lo mismo para todos");
  s = await toca(tel, TITULO_MANANA);
  assert.match(s.texto, /➡️ Diego — 5:30 pm con Beto/);
  assert.match(s.texto, /Una tras otra/);

  // Contraprueba: a las 5:30 ya hay otro cliente → no cabe; se dice qué quedó y qué no.
  await prisma.barberAppointmentService.deleteMany({ where: { appointment: { barbershopId: UNO.id } } });
  await prisma.barberAppointment.deleteMany({ where: { barbershopId: UNO.id } });
  limpiar();
  const tel2 = telefono();
  await citaYa(UNO, { phone: tel2, name: "Saúl", barberId: UNO.barberId, h: 17 });
  await citaYa(UNO, { phone: telefono(), name: "Otro", barberId: UNO.barberId, h: 17, m: 30 });
  s = await escribe(tel2, "somos 2 a las 5");
  s = await escribe(tel2, "Saúl y Diego");
  s = await toca(tel2, "Corte de caballero");
  s = await toca(tel2, "Lo mismo para todos");
  s = await toca(tel2, TITULO_MANANA);
  assert.match(s.texto, /📌 Saúl ya tiene su cita/);
  assert.match(s.texto, /Diego todavía NO tiene lugar/);
  assert.doesNotMatch(s.texto, /Ya tenías apartada una cita/);
  assert.equal((await citasDe(UNO)).length, 2, "no se creó nada");
  sinModelo();
});

/* ── 4. Mover el grupo entero ───────────────────────────────────────── */

test("4. «quiero cambiar mi cita» de un grupo mueve a TODOS", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  await grupoAgendado(tel);
  let s = await escribe(tel, "quiero cambiar mi cita");
  assert.match(s.texto, /junto con Juan: los muevo a todos/);
  s = await toca(tel, TITULO_MANANA);
  assert.match(s.texto, /los 2 juntos/);
  s = await toca(tel, "Tarde");
  assert.match(s.texto, /Ahí caben los 2/);
  assert.ok(!s.opciones.some((o) => o.title === "5 pm"), "la hora en que ya están no se ofrece");
  assert.ok(s.opciones.some((o) => o.title === "4 pm"));
  s = await escribe(tel, "a las 6 pm");
  assert.match(s.texto, /Sus citas se movieron/);
  assert.match(s.texto, /• Carlos — 6 pm con \w+\n• Juan — 6 pm con \w+/);
  const citas = await citasDe(DOS);
  assert.deepEqual(citas.map((c) => hora(c.startAt)), ["18:00", "18:00"]);
  assert.notEqual(citas[0].barberId, citas[1].barberId);
  sinModelo();
});

test("4. contraprueba: a una hora donde no caben todos no se ofrece ni se mueve a nadie", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  await grupoAgendado(tel);
  // A las 7 pm: Luis ocupado de 7 a 7:30 y Beto de 7:30 a 8 → ni juntos ni una tras otra.
  await citaYa(DOS, { phone: telefono(), name: "Otro", barberId: LUIS, h: 19 });
  await citaYa(DOS, { phone: telefono(), name: "Otra", barberId: DOS.barberId, h: 19, m: 30 });
  let s = await escribe(tel, "quiero cambiar mi cita");
  s = await toca(tel, TITULO_MANANA);
  s = await toca(tel, "Noche");
  assert.match(s.texto, /Ahí caben los 2/);
  assert.ok(s.opciones.length > 0);
  assert.ok(!s.opciones.some((o) => o.title === "7 pm"), `no cabe el grupo a las 7: ${s.opciones.map((o) => o.title).join(" | ")}`);
  assert.ok(s.opciones.some((o) => o.title === "6 pm"), "a las 6 sí caben (no es que no haya nada)");
  s = await escribe(tel, "a las 7 pm");
  assert.match(s.texto, /Esa hora no la tengo libre/);
  const nuestras = (await citasDe(DOS)).filter((c) => c.clientName === "Carlos" || c.clientName === "Juan");
  assert.deepEqual(nuestras.map((c) => hora(c.startAt)), ["17:00", "17:00"], "nadie se movió");
  sinModelo();
});

/* ── 5-7. Frases y nombres ──────────────────────────────────────────── */

test("5. «yo y mi carnal a las 5» y «hay chance pa 2 mañana?» son dos personas", { skip }, async () => {
  P = DOS;
  let s = await escribe(telefono(), "yo y mi carnal a las 5");
  assert.match(s.texto, /👥 2 personas/);
  s = await escribe(telefono(), "hay chance pa 2 mañana?");
  assert.match(s.texto, /👥 2 personas/);
  sinModelo();
});

test("6. «¿Cuántas personas son?» → «mañana a las 4» se anota y se vuelve a preguntar (no son 4)", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  let s = await escribe(tel, "quiero agendar 2 cortes");
  assert.match(s.texto, /¿Cuántas personas son\?/);
  s = await escribe(tel, "mañana a las 4");
  assert.match(s.texto, /¿Cuántas personas son\?/);
  assert.match(s.texto, /, 4 pm/, "el día y la hora quedan anotados");
  assert.doesNotMatch(s.texto, /4 nombres|hasta 4 lugares/);
  s = await toca(tel, "2 personas");
  assert.match(s.texto, /¿Cómo se llaman\?/);
  assert.match(s.texto, /, 4 pm/);
  sinModelo();
});

test("7. «yo» con perfil «📱» → se le pregunta su nombre; «Juan23» → «Juan»", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  await prisma.barberClient.create({ data: { barbershopId: DOS.id, name: "📱", phone: tel } });
  let s = await escribe(tel, "somos 2 a las 5");
  s = await escribe(tel, "yo y Diego");
  assert.match(s.texto, /¿Y tú cómo te llamas\?/);
  assert.match(s.texto, /📝 Diego/);
  s = await escribe(tel, "Me llamo Saúl");
  assert.match(s.texto, /• Saúl\n• Diego/);
  assert.match(s.texto, /¿Qué servicio para Saúl\?/);

  const tel2 = telefono();
  await prisma.barberClient.create({ data: { barbershopId: DOS.id, name: "Juan23", phone: tel2 } });
  s = await escribe(tel2, "somos 2 a las 5");
  s = await escribe(tel2, "yo y Diego");
  assert.match(s.texto, /• Juan\n• Diego/);
  sinModelo();
});

test("7. «De saul y diego 963 347 4730»: sin el «de», y se dice que el teléfono no hace falta", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  let s = await escribe(tel, "somos 2 a las 5");
  s = await escribe(tel, "De saul y diego 963 347 4730");
  assert.match(s.texto, /No necesito sus teléfonos/);
  assert.match(s.texto, /• Saul\n• Diego/);
  // Contraprueba: sin teléfono, no se dice nada de teléfonos.
  const tel2 = telefono();
  await escribe(tel2, "somos 2 a las 5");
  s = await escribe(tel2, "Saúl y Diego");
  assert.doesNotMatch(s.texto, /teléfono/);
  sinModelo();
});

/* ── 8. Botón viejo ─────────────────────────────────────────────────── */

test("8. el «✅» de un resumen anterior no agenda (otra hora u otras personas); el de ahora sí", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  await escribe(tel, "somos 2, ¿me apartas lugar mañana a las 5?");
  await escribe(tel, "Carlos, Juan");
  await toca(tel, "Corte de caballero");
  let s = await toca(tel, "Lo mismo para todos");
  const viejo = opcion(s, "Sí, agéndalas");

  // Otra hora, mismas personas.
  s = await escribe(tel, "a las 6");
  assert.match(s.texto, /, 6 pm/);
  s = await tocaViejo(tel, viejo);
  assert.match(s.texto, /Ese botón era de un mensaje anterior/);
  assert.equal((await citasDe(DOS)).length, 0);

  // Otras personas, la misma hora del botón viejo.
  await escribe(tel, "hola");
  await escribe(tel, "somos 2, ¿me apartas lugar mañana a las 5?");
  await escribe(tel, "Pedro, Raúl");
  await toca(tel, "Corte de caballero");
  s = await toca(tel, "Barba");
  assert.match(s.texto, /• Pedro — Corte de caballero\n• Raúl — Barba/);
  s = await tocaViejo(tel, viejo);
  assert.match(s.texto, /Ese botón era de un mensaje anterior/);
  assert.equal((await citasDe(DOS)).length, 0, "nada con Carlos ni con Pedro mezclados");

  s = await toca(tel, "Sí, agéndalas");
  assert.match(s.texto, /Sus citas|Su solicitud/);
  assert.deepEqual((await citasDe(DOS)).map((c) => c.clientName).sort(), ["Pedro", "Raúl"]);
  sinModelo();
});

/* ── 9. Precio por barbero en «juntos» ──────────────────────────────── */

test("9. Beto cobra el corte a $200: «juntos» confirma un rango y el total final cae dentro", { skip }, async () => {
  P = DOS;
  await guardarAjustesDeServicio(prisma, {
    barbershopId: DOS.id, serviceId: DOS.corteId, userId: null,
    filas: [{ barberId: DOS.barberId, price: 200, durationMin: null }],
  });
  try {
    const tel = telefono();
    await escribe(tel, "somos 2, ¿me apartas lugar mañana a las 5?");
    await escribe(tel, "Carlos, Juan");
    await toca(tel, "Corte de caballero");
    let s = await toca(tel, "Lo mismo para todos");
    assert.match(s.texto, /💵 Entre \$360 y \$400 en total/);
    s = await toca(tel, "Sí, agéndalas");
    assert.match(s.texto, /Total: \$380\./, "uno con Beto ($200) y otro con Luis ($180)");
  } finally {
    await guardarAjustesDeServicio(prisma, {
      barbershopId: DOS.id, serviceId: DOS.corteId, userId: null,
      filas: [{ barberId: DOS.barberId, price: null, durationMin: null }],
    });
  }
});

/* ── 10. Cancelar dice a los acompañantes ───────────────────────────── */

test("10. cancelar la cita de un grupo dice «(y la de Juan)»; una cita sola, como siempre", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  await grupoAgendado(tel);
  let s = await escribe(tel, "cancela mi cita");
  s = await toca(tel, "Sí, cancelar");
  assert.match(s.texto, /❌ Tu cita [A-Z0-9-]+ quedó cancelada \(y la de Juan\)\./);
  const citas = await citasDe(DOS);
  assert.ok(citas.every((c) => c.status === "CANCELLED"));

  const tel2 = telefono();
  await citaYa(DOS, { phone: tel2, name: "Solo", barberId: DOS.barberId, h: 12 });
  s = await escribe(tel2, "cancela mi cita");
  s = await toca(tel2, "Sí, cancelar");
  assert.match(s.texto, /^❌ Tu cita [A-Z0-9-]+ quedó cancelada\.$/);
  sinModelo();
});

test("4. contraprueba: grupo ya ACEPTADO y la barbería aprueba a mano → se pasa a una persona, nadie se mueve", { skip }, async () => {
  P = DOS;
  const tel = telefono();
  await grupoAgendado(tel);
  await prisma.barberAppointment.updateMany({ where: { barbershopId: DOS.id }, data: { status: "CONFIRMED" } });
  const s = await escribe(tel, "quiero cambiar mi cita");
  assert.match(s.texto, /Tu cita va junto con Juan\. Para moverlos a todos te paso con alguien de la barbería/);
  const citas = await citasDe(DOS);
  assert.deepEqual(citas.map((c) => hora(c.startAt)), ["17:00", "17:00"]);
  sinModelo();
});
