// Ronda 3 del bot (ws6-t3, sobre la unión): contra Postgres REAL (PGlite sirve)
// con `sql/barber_saldo_ia.sql` aplicado. Meta, Claude y Whisper simulados
// (_wa-arnes.ts): NADA sale a la red.
//
//   1. Las reservas del Saldo IA NO se apilan por ronda de herramientas.
//   2. «no el viernes» / «no, mejor a las 6» no cancelan la cita: cambian el día / la hora.
//   3. Preguntas de horario / dirección / precio a media cita se contestan y se
//      repite el selector donde iba; no se toman como elección.
import {
  borrarTodo,
  crearTienda,
  entrante,
  entranteToque,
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
  useTool,
  BASE_LOCAL,
  TZ,
  type Tienda,
} from "./_wa-arnes";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ingestBarberInbound } from "../whatsapp";
import { runBarberBotTurn, saveBarberBotSettings } from "../bot";
import { addIsoDays, barberTodayISO } from "../booking-core";
import { dayRowTitle, yesNo } from "../bot-motor-core";
import { asegurarMonederoIa } from "../saldo-ia";

let P: Tienda;
let hayMonedero = false;
const MANANA = addIsoDays(barberTodayISO(TZ), 1);
const TITULO_MANANA = dayRowTitle(MANANA);
const BOT_ON = { enabled: true, aiDailyCapMxn: 500, hours: { mode: "always" } };
const PARA_LA_IA = "me recomiendas algo para el cabello rizado";

before(async () => {
  if (!BASE_LOCAL) return;
  process.env.BARBER_ANTHROPIC_API_KEY = "sk-prueba-guionada";
  process.env.OPENAI_API_KEY = "sk-prueba-whisper";
  delete process.env.BARBER_BOT_AI_MODEL;
  instalarFetch();
  P = await crearTienda({ name: "Barbería El Corte", plan: "PROFESIONAL" });
  const reg = await prisma.$queryRawUnsafe<Array<{ r: string | null }>>(`SELECT to_regclass('barber_ia_holds')::text AS r`);
  hayMonedero = !!reg[0]?.r;
});

after(async () => {
  restaurarFetch();
  if (!BASE_LOCAL) return;
  if (hayMonedero && P) {
    for (const t of ["barber_ia_holds", "barber_ia_wallet_tx", "barber_ia_wallets"]) {
      await prisma.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "barbershopId" = $1`, P.id).catch(() => {});
    }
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

async function citasDe(phone: string) {
  return prisma.barberAppointment.findMany({ where: { barbershopId: P.id, clientPhone: phone } });
}

async function pausado(phone: string): Promise<boolean> {
  return (await prisma.barberBotPause.count({ where: { barbershopId: P.id, phone } })) > 0;
}

const sinModelo = () => assert.equal(modelRequests.length, 0, "no debía llamar al modelo");

/* ═══════════════ 2. yesNo: «no» solo si es la frase ═══════════════ */

test("yesNo: «no» y «sí» solo si son LA frase; lo demás es otra petición", () => {
  for (const t of ["no", "No.", "no gracias", "mejor no", "nel", "ya no", "no, gracias", "No porfa"]) assert.equal(yesNo(t), "no", t);
  for (const t of ["sí", "Sí, agéndala", "si gracias", "claro que sí", "ok", "sí por favor"]) assert.equal(yesNo(t), "si", t);
  for (const t of ["no el viernes", "no, mejor a las 6", "no mejor el jueves", "sí pero a las 6", "sí el viernes", "no sé qué corte quiero", "no a las 5"]) {
    assert.equal(yesNo(t), null, t);
  }
});

test("🔴 «no el viernes» en la confirmación NO cancela: cambia el día y sigue la cita", { skip }, async () => {
  const tel = telefono();
  let s = await escribe(tel, "quiero un corte de caballero mañana a las 5 pm");
  assert.match(s.texto, /Va tu cita así/);
  s = await escribe(tel, "no el viernes");
  assert.doesNotMatch(s.texto, /no agendé nada/);
  assert.match(s.texto, /¿a qué hora del día|Horarios libres/);
  assert.match(s.texto, /viernes/);
  assert.match(s.texto, /✂️ Corte de caballero/);
  assert.equal((await citasDe(tel)).length, 0);
  sinModelo();
  assert.equal(await pausado(tel), false);
});

test("🔴 «no, mejor a las 6 pm» en la confirmación cambia la hora (no cancela); un «no» solo sí cancela", { skip }, async () => {
  const tel = telefono();
  await escribe(tel, "quiero un corte de caballero mañana a las 5 pm");
  let s = await escribe(tel, "no, mejor a las 6 pm");
  assert.doesNotMatch(s.texto, /no agendé nada/);
  assert.match(s.texto, /Va tu cita así/);
  assert.match(s.texto, /6 pm/);
  s = await escribe(tel, "sí");
  assert.match(s.texto, /folio/i);
  assert.equal((await citasDe(tel)).length, 1);

  const tel2 = telefono();
  await escribe(tel2, "quiero un corte de caballero mañana a las 7 pm");
  s = await escribe(tel2, "no");
  assert.match(s.texto, /no agendé nada/);
  assert.equal((await citasDe(tel2)).length, 0);
  sinModelo();
});

/* ═══════ 3. Preguntas de información a media cita ═══════ */

for (const iaLibre of [true, false]) {
  test(`3 [IA libre ${iaLibre ? "encendida" : "apagada"}] «¿abren mañana?» a media cita se contesta y se repite el selector (no se toma como elección)`, { skip }, async () => {
    await saveBarberBotSettings(P.id, { ...BOT_ON, abilities: { iaLibre } });
    const tel = telefono();
    await escribe(tel, "quiero una cita");
    const dias = await toca(tel, "Corte");
    assert.match(dias.texto, /Qué día te acomoda/);

    let s = await escribe(tel, "¿abren mañana?");
    assert.match(s.texto, /Nuestro horario/, "primero la respuesta");
    assert.match(s.texto, /Qué día te acomoda/, "y luego el selector donde iba");
    assert.match(s.texto, /✂️ Corte de caballero/);
    assert.deepEqual(s.opciones.map((o) => o.title), dias.opciones.map((o) => o.title), "las mismas opciones de días, no las horas de mañana");
    assert.doesNotMatch(s.texto, /¿a qué hora del día/);

    s = await escribe(tel, "¿cuánto cuesta el corte?");
    assert.match(s.texto, /Corte de caballero — \$180/);
    assert.match(s.texto, /Qué día te acomoda/);

    s = await escribe(tel, "¿dónde están?");
    assert.match(s.texto, /Av\. Juárez 120/);
    assert.match(s.texto, /Qué día te acomoda/);

    // El flujo sigue: se puede elegir un día del selector repetido.
    s = await toca(tel, TITULO_MANANA);
    assert.match(s.texto, /¿a qué hora del día/);
    sinModelo();
    assert.equal(await pausado(tel), false);
    assert.equal((await citasDe(tel)).length, 0);
  });
}

test("3: en la lista de horas, «¿dónde están?» se contesta y se repite ESA lista de horas (con su periodo)", { skip }, async () => {
  const tel = telefono();
  await escribe(tel, "quiero una cita");
  await toca(tel, "Corte");
  await toca(tel, TITULO_MANANA);
  const horas = await toca(tel, "Tarde");
  assert.match(horas.texto, /Horarios libres/);
  const s = await escribe(tel, "¿dónde están?");
  assert.match(s.texto, /Av\. Juárez 120/);
  assert.match(s.texto, /Horarios libres/);
  assert.match(s.texto, /\(tarde\)/);
  assert.deepEqual(s.opciones.map((o) => o.title), horas.opciones.map((o) => o.title));
  sinModelo();
});

test("3: en la confirmación, «¿a qué hora cierran?» se contesta y se vuelve a mostrar la confirmación", { skip }, async () => {
  const tel = telefono();
  await escribe(tel, "quiero un corte de caballero mañana a las 5 pm");
  const s = await escribe(tel, "¿a qué hora cierran?");
  assert.match(s.texto, /Nuestro horario/);
  assert.match(s.texto, /Va tu cita así/);
  assert.ok(s.opciones.some((o) => /Sí, agéndala/.test(o.title)));
  assert.equal((await citasDe(tel)).length, 0);
});

test("3: sin cita a medias, esas preguntas siguen contestándose igual (sin selector)", { skip }, async () => {
  const s = await escribe(telefono(), "¿dónde están?");
  assert.match(s.texto, /Av\. Juárez 120/);
  assert.doesNotMatch(s.texto, /Qué día|servicio/);
});

/* ═══════ 1. Reservas del Saldo IA: no se apilan por ronda ═══════ */

test("🔴 reservas NO apiladas: con saldo para ~2,5 techos, un turno de 3 rondas de herramientas llega al final (antes se quedaba sin saldo en la 3.ª)", { skip }, async (ctx) => {
  if (!hayMonedero) return void ctx.skip("falta sql/barber_saldo_ia.sql");
  const phone = telefono();
  const wamidCount = { n: 0 };
  const holds: number[] = [];
  const base = globalThis.fetch;
  // Antes de cada llamada al modelo, cuánto hay reservado vivo en el monedero.
  globalThis.fetch = (async (url: any, init: any) => {
    if (String(url).includes("api.anthropic.com")) {
      const r = await prisma.$queryRawUnsafe<Array<{ s: number }>>(
        `SELECT COALESCE(SUM("amountCents"), 0)::int AS s FROM "barber_ia_holds" WHERE "barbershopId" = $1`,
        P.id,
      );
      holds.push(Number(r[0].s));
    }
    return base(url, init);
  }) as typeof fetch;

  const fijar = async (cents: number) => {
    await asegurarMonederoIa({ rootId: P.id, rootActiva: true });
    await prisma.$executeRawUnsafe(`UPDATE "barber_ia_wallets" SET "balanceCents" = $2, "giftGrantedAt" = now() WHERE "barbershopId" = $1`, P.id, cents);
    await prisma.$executeRawUnsafe(`DELETE FROM "barber_ia_wallet_tx" WHERE "barbershopId" = $1`, P.id);
  };
  const turno = async () => {
    const wamid = `wamid.R3.${++wamidCount.n}`;
    await prisma.barberMessage.create({
      data: { barbershopId: P.id, direction: "INBOUND", phone, body: PARA_LA_IA, status: "DELIVERED", waMessageId: wamid },
    });
    modelQueue.length = 0;
    modelQueue.push(useTool("listar_servicios", {}), useTool("listar_servicios", {}), say("Listo, un corte en capas. 💈"));
    return runBarberBotTurn({ barbershopId: P.id, phone, text: PARA_LA_IA, inboundWamid: wamid, inboundId: `fila-${wamid}` });
  };
  const cargos = async () =>
    (await prisma.$queryRawUnsafe<Array<{ c: number }>>(
      `SELECT "amountCents" AS c FROM "barber_ia_wallet_tx" WHERE "barbershopId" = $1 AND "type" = 'CHARGE' ORDER BY "createdAt"`,
      P.id,
    )).map((r) => Number(r.c));
  const reservasVivas = async () =>
    Number((await prisma.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "barber_ia_holds" WHERE "barbershopId" = $1`, P.id))[0].n);

  try {
    // 1) Saldo de sobra: se mide el techo de la 1.ª llamada y cuánto reserva la 2.ª y la 3.ª.
    await fijar(100_000);
    const r1 = await turno();
    assert.equal(r1.reply, "Listo, un corte en capas. 💈");
    assert.equal(holds.length, 3, "tres llamadas al modelo");
    const [h1, h2, h3] = holds;
    assert.ok(h1 > 0, "se reserva el techo ANTES de llamar");
    // Apiladas valdrían ~2 × h1 y ~3 × h1. Sin apilar: un techo + lo ya gastado (centavos).
    assert.ok(h2 >= h1 && h2 < h1 * 1.5, `la 2.ª ronda no apila: reservado ${h2} vs techo ${h1}`);
    assert.ok(h3 >= h1 && h3 < h1 * 1.5, `la 3.ª ronda no apila: reservado ${h3} vs techo ${h1}`);
    const cobro1 = await cargos();
    assert.equal(cobro1.length, 1, "UN solo cobro al final");
    assert.equal(await reservasVivas(), 0, "al final no queda ninguna reserva");

    // 2) Saldo para ~2,5 techos: apiladas la 3.ª ronda se quedaba sin saldo (sinSaldo → persona).
    holds.length = 0;
    await fijar(Math.ceil(h1 * 2.5));
    const r2 = await turno();
    assert.equal(holds.length, 3, "las 3 rondas llegan a llamarse");
    assert.equal(r2.reply, "Listo, un corte en capas. 💈", "contesta el modelo, no «te paso con una persona»");
    assert.notEqual(r2.skipped, "sinSaldo");
    const cobro2 = await cargos();
    assert.deepEqual(cobro2, cobro1, "el cobro final no cambia: mismas llamadas, mismo cargo");
    assert.equal(await reservasVivas(), 0);

    // 3) Con saldo para UNA sola llamada la 1.ª ronda sí se frena (el techo sigue protegiendo).
    holds.length = 0;
    await fijar(Math.floor(h1 * 0.5));
    const r3 = await turno();
    assert.equal(holds.length, 0, "sin saldo para el techo no se llama al modelo");
    assert.equal(r3.skipped, "sinSaldo");
  } finally {
    globalThis.fetch = base;
  }
});
