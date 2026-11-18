// Ronda 2 del bot (ws6-t3, sobre la unión): contra Postgres REAL (PGlite sirve)
// con `sql/barber_saldo_ia.sql` aplicado. Meta, Claude y Whisper simulados
// (_wa-arnes.ts): NADA sale a la red.
//
//   · MAYOR 2 — nota de voz que no se pudo transcribir (sin saldo, sin tope,
//     IA caída): el cliente NO se queda sin respuesta.
//   · MAYOR 3 — escribir a media cita («mañana», «a las 5 pm», «con Beto», «el
//     corte») se entiende contra el selector que tenía delante; lo que no se
//     entiende repite el selector, sin persona y sin IA. Con y sin saldo, y con
//     la IA libre apagada.
//   · Menor 8 — anticipo: la cita NO se dice «confirmada» y se manda la liga.
//   · Menor 7 — asegurarMonederoIa lee primero.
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
  modelQueue,
  modelRequests,
  prisma,
  restaurarFetch,
  say,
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
import { listBarberBotPauses, saveBarberBotSettings } from "../bot";
import { addIsoDays, barberTodayISO } from "../booking-core";
import { dayRowTitle } from "../bot-motor-core";
import { asegurarMonederoIa } from "../saldo-ia";

let P: Tienda;
let slugP = "";
const MANANA = addIsoDays(barberTodayISO(TZ), 1);
const TITULO_MANANA = dayRowTitle(MANANA);
const BOT_ON = { enabled: true, aiDailyCapMxn: 50, hours: { mode: "always" } };
const PARA_LA_IA = "me recomiendas algo para el cabello rizado";

async function conSaldo(): Promise<void> {
  await asegurarMonederoIa({ rootId: P.id, rootActiva: true });
  await prisma.$executeRawUnsafe(`UPDATE "barber_ia_wallets" SET "balanceCents" = 50000 WHERE "barbershopId" = $1`, P.id);
}
async function sinSaldo(): Promise<void> {
  await asegurarMonederoIa({ rootId: P.id, rootActiva: true });
  await prisma.$executeRawUnsafe(`UPDATE "barber_ia_wallets" SET "balanceCents" = 0 WHERE "barbershopId" = $1`, P.id);
}

let hayMonedero = false;

before(async () => {
  if (!BASE_LOCAL) return;
  process.env.BARBER_ANTHROPIC_API_KEY = "sk-prueba-guionada";
  process.env.OPENAI_API_KEY = "sk-prueba-whisper";
  delete process.env.BARBER_BOT_AI_MODEL;
  instalarFetch();
  P = await crearTienda({ name: "Barbería El Corte", plan: "PROFESIONAL" });
  slugP = (await prisma.barbershop.findUniqueOrThrow({ where: { id: P.id }, select: { slug: true } })).slug;
  const reg = await prisma.$queryRawUnsafe<Array<{ r: string | null }>>(`SELECT to_regclass('barber_ia_wallets')::text AS r`);
  hayMonedero = !!reg[0]?.r;
});

after(async () => {
  restaurarFetch();
  if (!BASE_LOCAL) return;
  if (hayMonedero) {
    await prisma.$executeRawUnsafe(`DELETE FROM "barber_ia_wallets" WHERE "barbershopId" = $1`, P.id).catch(() => {});
  }
  await borrarTodo();
});

beforeEach(async () => {
  limpiar();
  if (!BASE_LOCAL || !P) return;
  await saveBarberBotSettings(P.id, BOT_ON);
  await prisma.barberAppointmentService.deleteMany({ where: { appointment: { barbershopId: P.id } } });
  await prisma.barberAppointment.deleteMany({ where: { barbershopId: P.id } });
  await prisma.barberBotPause.deleteMany({ where: { barbershopId: P.id } });
  await prisma.barberMessage.deleteMany({ where: { barbershopId: P.id } });
  if (hayMonedero) await conSaldo();
});

/* ── Ayudas ─────────────────────────────────────────────────────────── */

interface Salida {
  texto: string;
  tipo: "texto" | "botones" | "lista";
  opciones: { id: string; title: string }[];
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
    return { texto: i.body.text, tipo: "lista", opciones: i.action.sections[0].rows.map((r: any) => ({ id: r.id, title: r.title })) };
  }
  return { texto: body.text.body, tipo: "texto", opciones: [] };
}

async function escribe(t: Tienda, phone: string, texto: string): Promise<Salida> {
  const { value, msg } = entrante(t, phone, texto);
  await ingestBarberInbound(value, msg);
  return ultimo();
}

async function toca(t: Tienda, phone: string, parte: string): Promise<Salida> {
  const prev = ultimo();
  const op = prev.opciones.find((o) => o.title.toLowerCase().includes(parte.toLowerCase()));
  assert.ok(op, `no hay opción «${parte}» en: ${prev.opciones.map((o) => o.title).join(" | ")}\n${prev.texto}`);
  const { value, msg } = entranteToque(t, phone, { id: op.id, title: op.title }, prev.tipo === "lista" ? "list_reply" : "button_reply");
  await ingestBarberInbound(value, msg);
  return ultimo();
}

async function voz(t: Tienda, phone: string): Promise<void> {
  const v = entranteVoz(t, phone);
  assert.equal(await ingestBarberInbound(v.value, v.msg), true);
}

async function citasDe(phone: string) {
  return prisma.barberAppointment.findMany({ where: { barbershopId: P.id, clientPhone: phone }, orderBy: { startAt: "asc" } });
}

async function pausado(phone: string): Promise<boolean> {
  return (await listBarberBotPauses(P.id)).some((p) => p.phone === phone);
}

async function config(extra: Record<string, unknown>) {
  await saveBarberBotSettings(P.id, { ...BOT_ON, ...extra });
}

const sinModelo = () => assert.equal(modelRequests.length, 0, "no debía llamar al modelo (ni gastar saldo)");

/* ═══════════ MAYOR 2 — nota de voz que no se pudo transcribir ═══════════ */

const NO_PUDE = "No pude escuchar tu audio, ¿me lo escribes? 🙏";

for (const caso of [
  { nombre: "sin saldo", prep: async () => void (await sinSaldo()), necesitaMonedero: true },
  { nombre: "con el tope diario de IA agotado", prep: async () => config({ aiDailyCapMxn: 0 }), necesitaMonedero: false },
]) {
  test(`🔴 nota de voz ${caso.nombre}: el bot NO se calla, ofrece el menú, no transcribe ni gasta`, { skip }, async (ctx) => {
    if (caso.necesitaMonedero && !hayMonedero) return void ctx.skip("falta sql/barber_saldo_ia.sql");
    await caso.prep();
    const tel = telefono();
    await voz(P, tel);
    const s = ultimo();
    assert.match(s.texto, /No pude escuchar tu audio, ¿me lo escribes\?/);
    assert.deepEqual(s.opciones.map((o) => o.title), ["📅 Agendar cita", "🙋 Con una persona"]);
    assert.equal(whisperCalls, 0, "no se mandó a transcribir");
    sinModelo();
    assert.equal(await pausado(tel), false, "la primera vez no se pausa: se le pide que lo escriba");
    // El menú funciona: «Agendar cita» arranca la cita sin IA.
    const s2 = await toca(P, tel, "Agendar cita");
    assert.match(s2.texto, /servicio/i);
    sinModelo();
  });
}

test("🔴 nota de voz con la IA caída (sin llave del modelo): también contesta", { skip }, async () => {
  const llave = process.env.BARBER_ANTHROPIC_API_KEY;
  delete process.env.BARBER_ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    const tel = telefono();
    await voz(P, tel);
    assert.match(ultimo().texto, /No pude escuchar tu audio/);
    assert.equal(whisperCalls, 0);
  } finally {
    process.env.BARBER_ANTHROPIC_API_KEY = llave;
  }
});

test("🔴 si insiste con otro audio: aviso de que lo atiende una persona, pausa y hilo en la bandeja", { skip }, async () => {
  await config({ aiDailyCapMxn: 0 });
  const tel = telefono();
  await voz(P, tel);
  assert.match(ultimo().texto, /No pude escuchar tu audio/);
  await voz(P, tel);
  const s = ultimo();
  assert.match(s.texto, /alguien de la barbería/);
  assert.equal(await pausado(tel), true);
  // Un tercer audio ya no lo contesta el bot (el hilo es de una persona).
  const antes = enviados().length;
  await voz(P, tel);
  assert.equal(enviados().length, antes);
  sinModelo();
});

test("con «pasar a una persona» apagado: si insiste manda el teléfono y NO pausa; sin menú que ofrecer también", { skip }, async () => {
  await config({ aiDailyCapMxn: 0, abilities: { handoff: false } });
  const tel = telefono();
  await voz(P, tel);
  assert.deepEqual(ultimo().opciones.map((o) => o.title), ["📅 Agendar cita"]);
  await voz(P, tel);
  assert.match(ultimo().texto, /55 1234 5678/);
  assert.equal(await pausado(tel), false);

  await config({ aiDailyCapMxn: 0, abilities: { handoff: false, agendar: false } });
  const tel2 = telefono();
  await voz(P, tel2);
  assert.match(ultimo().texto, /55 1234 5678/, "sin menú que ofrecer: el teléfono de la barbería");
  assert.equal(await pausado(tel2), false);
});

test("bot apagado o hilo en pausa: el audio sigue sin contestarse (queda para el equipo)", { skip }, async () => {
  await config({ enabled: false });
  await voz(P, telefono());
  assert.equal(enviados().length, 0);
  await config({ aiDailyCapMxn: 0 });
  const tel = telefono();
  await prisma.barberBotPause.create({ data: { barbershopId: P.id, phone: tel, reason: "La barbería tomó la conversación" } });
  await voz(P, tel);
  assert.equal(enviados().length, 0);
});

/* ═══════ MAYOR 3 — escribir a media cita, con y sin saldo / IA libre ═══════ */

const VARIANTES: Array<{ nombre: string; prep: () => Promise<void>; monedero: boolean }> = [
  { nombre: "con saldo", prep: async () => void (await config({})), monedero: false },
  { nombre: "sin saldo", prep: async () => { await config({}); await sinSaldo(); }, monedero: true },
  { nombre: "con la IA libre apagada", prep: async () => config({ abilities: { iaLibre: false } }), monedero: false },
];

/** Deja al cliente delante de la lista de días (servicio ya elegido). */
async function hastaDias(tel: string): Promise<Salida> {
  await escribe(P, tel, "quiero una cita");
  const s = await toca(P, tel, "Corte");
  assert.match(s.texto, /Qué día te acomoda/);
  assert.match(s.texto, /✂️ Corte de caballero/, "el selector dice lo ya elegido");
  return s;
}

for (const v of VARIANTES) {
  test(`MAYOR 3 [${v.nombre}] en la lista de días teclea «mañana» → paso de hora (periodo), sin persona ni IA`, { skip }, async (ctx) => {
    if (v.monedero && !hayMonedero) return void ctx.skip("falta sql/barber_saldo_ia.sql");
    await v.prep();
    const tel = telefono();
    await hastaDias(tel);
    const s = await escribe(P, tel, "mañana");
    assert.match(s.texto, /¿a qué hora del día/);
    assert.match(s.texto, /✂️ Corte de caballero/);
    assert.deepEqual(s.opciones.map((o) => o.title), ["🌅 Mañana", "☀️ Tarde", "🌙 Noche"]);
    sinModelo();
    assert.equal(await pausado(tel), false);
  });

  test(`MAYOR 3 [${v.nombre}] «mañana a las 5 pm» en la lista de días → confirmar; en la de horas, «a las 5 pm» → confirmar`, { skip }, async (ctx) => {
    if (v.monedero && !hayMonedero) return void ctx.skip("falta sql/barber_saldo_ia.sql");
    await v.prep();
    const tel = telefono();
    await hastaDias(tel);
    let s = await escribe(P, tel, "mañana a las 5 pm");
    assert.match(s.texto, /Va tu cita así/);
    assert.match(s.texto, /5 pm/);

    // Ahora por el camino largo: día por botón, hora escrita.
    const tel2 = telefono();
    await hastaDias(tel2);
    s = await toca(P, tel2, TITULO_MANANA);
    assert.match(s.texto, /¿a qué hora del día/);
    s = await toca(P, tel2, "Tarde");
    assert.match(s.texto, /Horarios libres/);
    s = await escribe(P, tel2, "a las 5 pm");
    assert.match(s.texto, /Va tu cita así/);
    assert.match(s.texto, /5 pm/);
    s = await escribe(P, tel2, "sí");
    assert.match(s.texto, /folio/i);
    assert.equal((await citasDe(tel2)).length, 1);
    sinModelo();
    assert.equal(await pausado(tel2), false);
  });

  test(`MAYOR 3 [${v.nombre}] «por la tarde» → horas de la tarde; una hora sin lugar → mismas horas con aviso`, { skip }, async (ctx) => {
    if (v.monedero && !hayMonedero) return void ctx.skip("falta sql/barber_saldo_ia.sql");
    await v.prep();
    const tel = telefono();
    await hastaDias(tel);
    await escribe(P, tel, "mañana");
    let s = await escribe(P, tel, "mejor por la tarde");
    assert.match(s.texto, /Horarios libres/);
    assert.ok(s.opciones.some((o) => o.title === "12 pm"), "horas de la tarde");
    assert.ok(!s.opciones.some((o) => o.title === "10 am"), "ninguna de la mañana");
    // Beto cierra a las 8 pm: las 9 pm no existe.
    s = await escribe(P, tel, "a las 9 pm");
    assert.match(s.texto, /no la tengo libre/);
    assert.match(s.texto, /Horarios libres|hora del día/);
    sinModelo();
    assert.equal(await pausado(tel), false);
  });

  test(`MAYOR 3 [${v.nombre}] lo que NADIE entiende repite el MISMO selector con «No te entendí», sin persona ni IA`, { skip }, async (ctx) => {
    if (v.monedero && !hayMonedero) return void ctx.skip("falta sql/barber_saldo_ia.sql");
    await v.prep();
    const tel = telefono();
    const dias = await hastaDias(tel);
    let s = await escribe(P, tel, "asdf");
    assert.match(s.texto, /No te entendí, elige una opción/);
    assert.match(s.texto, /Qué día te acomoda/);
    assert.deepEqual(s.opciones.map((o) => o.title), dias.opciones.map((o) => o.title));
    // En la lista de horas también.
    await toca(P, tel, TITULO_MANANA);
    s = await toca(P, tel, "Tarde");
    s = await escribe(P, tel, "mmm");
    assert.match(s.texto, /No te entendí/);
    assert.match(s.texto, /Horarios libres/);
    // Y en la confirmación.
    s = await toca(P, tel, "5 pm").catch(async () => {
      const mas = await toca(P, tel, "Ver más horarios");
      return mas;
    });
    s = ultimo().opciones.some((o) => /Sí, agéndala/.test(o.title)) ? ultimo() : await toca(P, tel, "5 pm");
    s = await escribe(P, tel, "emm");
    assert.match(s.texto, /No te entendí/);
    assert.match(s.texto, /Va tu cita así/);
    sinModelo();
    assert.equal(await pausado(tel), false, "nunca pasa a una persona por eso");
    assert.equal((await citasDe(tel)).length, 0);
  });
}

test("MAYOR 3: servicio por nombre («el corte», «una barba») y barbero por nombre («con Beto») continúan el flujo", { skip }, async () => {
  const dos = await crearTienda({ name: "Barbería Dos", plan: "PROFESIONAL" });
  await prisma.barber.create({ data: { barbershopId: dos.id, name: "Luis", isActive: true } });
  const lu = await prisma.barber.findFirstOrThrow({ where: { barbershopId: dos.id, name: "Luis" } });
  await prisma.barberSchedule.createMany({
    data: Array.from({ length: 7 }, (_, d) => ({ barbershopId: dos.id, barberId: lu.id, dayOfWeek: d, startMinute: 600, endMinute: 1200, isActive: true })),
  });
  await saveBarberBotSettings(dos.id, { ...BOT_ON, abilities: { iaLibre: false } });
  try {
    // Selector de servicio: «una barba» → siguiente paso (barbero).
    const tel = telefono();
    let s = await escribe(dos, tel, "quiero una cita");
    assert.match(s.texto, /¿Qué servicio quieres\?/);
    s = await escribe(dos, tel, "una barba por favor");
    assert.match(s.texto, /¿Con quién quieres tu cita\?/);
    assert.match(s.texto, /✂️ Barba/);
    // Selector de barbero: «con Beto» → siguiente paso (día), con lo ya elegido.
    s = await escribe(dos, tel, "con Beto");
    assert.match(s.texto, /Qué día te acomoda/);
    assert.match(s.texto, /✂️ Barba/);
    assert.match(s.texto, /👤 con Beto/);
    // «cualquiera» también vale en el barbero.
    const tel2 = telefono();
    await escribe(dos, tel2, "quiero una cita");
    await escribe(dos, tel2, "el corte de caballero");
    s = await escribe(dos, tel2, "cualquiera");
    assert.match(s.texto, /Qué día te acomoda/);
    assert.match(s.texto, /primer barbero libre/);
    // «el corte» con varios cortes pregunta cuál.
    sinModelo();
    assert.equal(await prisma.barberBotPause.count({ where: { barbershopId: dos.id } }), 0);
  } finally {
    await prisma.barberSchedule.deleteMany({ where: { barberId: lu.id } });
  }
});

test("MAYOR 3: mover una cita — «mañana» en la lista de días y «a las 7 pm» en la de horas", { skip }, async () => {
  await config({ abilities: { iaLibre: false } });
  const tel = telefono();
  const cli = await crearCliente(P, tel);
  const cita = await crearCita(P, { phone: tel, enMinutos: 3 * 24 * 60, clientId: cli.id, status: "CONFIRMED", conBarbero: true });
  let s = await escribe(P, tel, "necesito cambiar mi cita");
  assert.match(s.texto, /¿A qué día la movemos\?/);
  assert.match(s.texto, /🔁 Cita del/);
  s = await escribe(P, tel, "mañana");
  assert.match(s.texto, /¿a qué hora del día la movemos\?/);
  s = await escribe(P, tel, "en la noche");
  assert.match(s.texto, /¿A qué hora la movemos\?/);
  s = await escribe(P, tel, "a las 7 pm");
  assert.match(s.texto, /se movió|Pedí el cambio/);
  const despues = await prisma.barberAppointment.findUnique({ where: { id: cita.id } });
  assert.ok(despues);
  sinModelo();
  assert.equal(await pausado(tel), false);
});

test("MAYOR 3: elegir cuál cita escribiendo el día («la del jueves»); lo ininteligible repite la lista", { skip }, async () => {
  await config({ abilities: { iaLibre: false } });
  const tel = telefono();
  const cli = await crearCliente(P, tel);
  await crearCita(P, { phone: tel, enMinutos: 2 * 24 * 60, clientId: cli.id, status: "CONFIRMED" });
  await crearCita(P, { phone: tel, enMinutos: 4 * 24 * 60, clientId: cli.id, status: "CONFIRMED" });
  let s = await escribe(P, tel, "quiero cancelar mi cita");
  assert.match(s.texto, /¿Cuál cita quieres cancelar\?/);
  s = await escribe(P, tel, "no sé");
  assert.match(s.texto, /No te entendí/);
  assert.match(s.texto, /¿Cuál cita quieres cancelar\?/);
  sinModelo();
  assert.equal(await pausado(tel), false);
});

test("una pregunta LARGA de verdad a media cita no se atrapa: sigue su camino (con saldo, la IA contesta)", { skip }, async (ctx) => {
  if (!hayMonedero) return void ctx.skip("falta sql/barber_saldo_ia.sql");
  const tel = telefono();
  await hastaDias(tel);
  modelQueue.push(say("Aceptamos todas las tarjetas. 💳"));
  const s = await escribe(P, tel, "oye una duda, ¿aceptan tarjeta de crédito o solo efectivo aquí?");
  assert.equal(modelRequests.length, 1);
  assert.match(s.texto, /tarjetas/);
});

/* ═══════════════════ Menor 8 — anticipos ═══════════════════ */

test("🔴 reserva con ANTICIPO: no se dice «confirmada», se manda la liga de la página de reservas y el monto", { skip }, async () => {
  // Simula lo que escribiría resolveDepositForBooking (T4): un anticipo por pagar en la cita.
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION r2_anticipo() RETURNS trigger AS $$
    BEGIN
      IF NEW."barbershopId" = '${P.id}' THEN
        NEW."depositAmount" := 100;
        NEW."depositStatus" := 'PENDING';
      END IF;
      RETURN NEW;
    END; $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER r2_anticipo_t BEFORE INSERT ON "barber_appointments" FOR EACH ROW EXECUTE FUNCTION r2_anticipo()`);
  try {
    await config({ abilities: { iaLibre: false } });
    // El modo de política da igual: aun «automática», con anticipo NO es confirmada.
    const tel = telefono();
    await escribe(P, tel, "quiero un corte de caballero mañana a las 5 pm");
    const s = await escribe(P, tel, "sí");
    assert.match(s.texto, /NO está confirmada/);
    assert.match(s.texto, /falta el anticipo de \$100/);
    assert.match(s.texto, new RegExp(`/b/${slugP}`), "la liga de la página de reservas de la barbería");
    assert.doesNotMatch(s.texto, /✅|quedó confirmada/);
    assert.match(s.texto, /folio/i);
    const citas = await citasDe(tel);
    assert.equal(citas.length, 1);
    assert.equal(Number((citas[0] as any).depositAmount), 100);
    sinModelo();
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS r2_anticipo_t ON "barber_appointments"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS r2_anticipo()`);
  }
});

test("sin anticipo todo sigue igual: «solicitud» o «confirmada» según la política", { skip }, async () => {
  const tel = telefono();
  await escribe(P, tel, "quiero un corte de caballero mañana a las 5 pm");
  const s = await escribe(P, tel, "sí");
  assert.match(s.texto, /solicitud quedó enviada|quedó confirmada/);
  assert.doesNotMatch(s.texto, /anticipo/);
});

/* ═══════════════════ Menor 7 — asegurarMonederoIa lee primero ═══════════════════ */

test("asegurarMonederoIa: lee primero y solo inserta si NO existe (una escritura por mensaje menos)", { skip }, async (ctx) => {
  if (!hayMonedero) return void ctx.skip("falta sql/barber_saldo_ia.sql");
  const dos = await crearTienda({ name: "Monedero Uno", plan: "PROFESIONAL" });
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS r2_wallet_log (n SERIAL, shop TEXT)`);
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION r2_wallet_log() RETURNS trigger AS $$
    BEGIN INSERT INTO r2_wallet_log (shop) VALUES (NEW."barbershopId"); RETURN NEW; END; $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER r2_wallet_log_t BEFORE INSERT ON "barber_ia_wallets" FOR EACH ROW EXECUTE FUNCTION r2_wallet_log()`);
  try {
    const cuenta = async () =>
      Number((await prisma.$queryRawUnsafe<Array<{ c: bigint }>>(`SELECT COUNT(*) AS c FROM r2_wallet_log WHERE shop = $1`, dos.id))[0].c);
    const w1 = await asegurarMonederoIa({ rootId: dos.id, rootActiva: false });
    assert.ok(w1);
    assert.equal(await cuenta(), 1, "la primera vez crea el monedero");
    const w2 = await asegurarMonederoIa({ rootId: dos.id, rootActiva: false });
    const w3 = await asegurarMonederoIa({ rootId: dos.id, rootActiva: false });
    assert.equal(await cuenta(), 1, "las siguientes SOLO leen: ni un INSERT más");
    assert.equal(w2?.balanceCents, w1?.balanceCents);
    assert.equal(w3?.giftGrantedAt ?? null, w1?.giftGrantedAt ?? null);
    // El regalo sigue siendo una sola vez cuando la barbería se activa, sin cambiar nada de sus candados.
    const a = await asegurarMonederoIa({ rootId: dos.id, rootActiva: true });
    const b = await asegurarMonederoIa({ rootId: dos.id, rootActiva: true });
    assert.ok(a?.giftGrantedAt);
    assert.equal(b?.balanceCents, a?.balanceCents, "sin regalo doble");
    assert.equal(await cuenta(), 1);
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS r2_wallet_log_t ON "barber_ia_wallets"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS r2_wallet_log()`);
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS r2_wallet_log`);
    await prisma.$executeRawUnsafe(`DELETE FROM "barber_ia_ledger" WHERE "barbershopId" = $1`, dos.id).catch(() => {});
    await prisma.$executeRawUnsafe(`DELETE FROM "barber_ia_wallets" WHERE "barbershopId" = $1`, dos.id).catch(() => {});
  }
});
