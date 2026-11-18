// Unión del bot (ws6-t6): el turno de IA RESERVA saldo antes de llamar a
// Claude y lo cobra con la tarifa del dental, a la sede y por wamid.
//
// Contra Postgres REAL (PGlite + pglite-socket sirve) con `sql/barber_saldo_ia.sql`
// aplicado: la reserva es un FOR UPDATE sobre la fila del monedero y eso no se
// puede fingir con un doble. Sin DATABASE_URL se SALTAN. Sin las tablas del
// Saldo IA también (el bot funciona como hoy y no hay nada que medir).
// JAMÁS apuntarlas a producción: crean y borran barberías.
import "./_sin-server-only";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";
import { runBarberBotTurn, saveBarberBotSettings, techoDeLlamadaMxn } from "../bot";
import { tarifaRespuestaCentavos, mxnACentavos } from "../saldo-ia-core";

const HAS_DB = Boolean(process.env.DATABASE_URL);
const RUN = `bsr${Date.now().toString(36)}`;
const TZ = "America/Mexico_City";
/** Lo que el motor sin IA no reconoce: llega al modelo. */
const PARA_LA_IA = "me recomiendas algo para el cabello rizado";
const ENTRADA = 900;
const SALIDA = 90;

let tablas = false;
let shopId = "";
let sedeId = "";
let modelCalls = 0;
let lastModel = "";
let lastChars = 0;
/** Mientras no se suelte, el «modelo» no contesta: así las 20 reservas se encuentran a la vez. */
let barrera: Promise<void> | null = null;

const realFetch = globalThis.fetch;

function instalarModelo() {
  globalThis.fetch = (async (url: any, init: any) => {
    if (!String(url).includes("api.anthropic.com")) return realFetch(url, init);
    modelCalls++;
    const body = JSON.parse(String(init?.body ?? "{}"));
    lastModel = String(body.model);
    lastChars =
      String(body.system ?? "").length +
      JSON.stringify(body.messages ?? []).length +
      JSON.stringify(body.tools ?? []).length;
    if (barrera) await barrera;
    return new Response(
      JSON.stringify({
        content: [{ type: "text", text: "Para rizado, un corte en capas." }],
        stop_reason: "end_turn",
        usage: { input_tokens: ENTRADA, output_tokens: SALIDA },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
}

async function saldo(rootId: string): Promise<number> {
  const r = await prisma.$queryRawUnsafe<Array<{ b: number }>>(
    `SELECT "balanceCents" AS b FROM "barber_ia_wallets" WHERE "barbershopId" = $1`,
    rootId,
  );
  return Number(r[0]?.b ?? NaN);
}

async function fijarSaldo(rootId: string, cents: number) {
  // giftGrantedAt puesto: el regalo de $5 no se mete en la cuenta de la prueba.
  await prisma.$executeRawUnsafe(
    `INSERT INTO "barber_ia_wallets" ("barbershopId", "balanceCents", "giftGrantedAt")
     VALUES ($1, $2, now())
     ON CONFLICT ("barbershopId") DO UPDATE SET "balanceCents" = $2, "giftGrantedAt" = now()`,
    rootId,
    cents,
  );
}

async function cargos(rootId: string) {
  return prisma.$queryRawUnsafe<Array<{ amountCents: number; sedeId: string; reference: string; metadata: any }>>(
    `SELECT "amountCents", "sedeId", "reference", "metadata" FROM "barber_ia_wallet_tx"
      WHERE "barbershopId" = $1 AND "type" = 'CHARGE' ORDER BY "createdAt"`,
    rootId,
  );
}

async function reservasVivas(rootId: string): Promise<number> {
  const r = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT count(*)::int AS n FROM "barber_ia_holds" WHERE "barbershopId" = $1`,
    rootId,
  );
  return Number(r[0]?.n ?? 0);
}

async function turno(shop: string, phone: string, wamid: string) {
  await prisma.barberMessage.create({
    data: { barbershopId: shop, direction: "INBOUND", phone, body: PARA_LA_IA, status: "DELIVERED", waMessageId: wamid },
  });
  return runBarberBotTurn({ barbershopId: shop, phone, text: PARA_LA_IA, inboundWamid: wamid, inboundId: `fila-${wamid}` });
}

before(async () => {
  if (!HAS_DB) return;
  const t = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT (to_regclass('public.barber_ia_wallets') IS NOT NULL
         AND to_regclass('public.barber_ia_holds') IS NOT NULL)::int AS n`,
  );
  tablas = Number(t[0]?.n) === 1;
  if (!tablas) return;
  process.env.BARBER_ANTHROPIC_API_KEY = "sk-test-guionado";
  instalarModelo();
  const raiz = await prisma.barbershop.create({
    data: { name: "Barbería Saldo", slug: `${RUN}-raiz`, plan: "PROFESIONAL" as never, subscriptionStatus: "active", timezone: TZ },
  });
  const sede = await prisma.barbershop.create({
    data: {
      name: "Barbería Saldo Sur",
      slug: `${RUN}-sur`,
      plan: "PROFESIONAL" as never,
      subscriptionStatus: "active",
      timezone: TZ,
      parentId: raiz.id,
    },
  });
  shopId = raiz.id;
  sedeId = sede.id;
  for (const id of [shopId, sedeId]) {
    await prisma.barberService.create({
      data: { barbershopId: id, name: "Corte de caballero", durationMin: 30, price: 180, isActive: true },
    });
    await saveBarberBotSettings(id, { enabled: true, aiDailyCapMxn: 500, hours: { mode: "always" } });
  }
});

after(async () => {
  globalThis.fetch = realFetch;
  if (!HAS_DB) return;
  for (const id of [sedeId, shopId]) {
    if (!id) continue;
    await prisma.barberMessage.deleteMany({ where: { barbershopId: id } });
    await prisma.barberService.deleteMany({ where: { barbershopId: id } });
    for (const t of ["barber_bot_settings", "barber_bot_usage", "barber_bot_pauses", "barber_ia_holds", "barber_ia_wallet_tx", "barber_ia_wallets"]) {
      await prisma.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "barbershopId" = $1`, id);
    }
    await prisma.barbershop.delete({ where: { id } });
  }
  await prisma.$disconnect();
});

const skipSinDb = HAS_DB ? false : "DATABASE_URL no definido: se salta la integración";

test("una respuesta de IA cobra la TARIFA DEL DENTAL, con el wamid como referencia, y suelta la reserva", { skip: skipSinDb }, async (t) => {
  if (!tablas) return t.skip("sin sql/barber_saldo_ia.sql en la base");
  await fijarSaldo(shopId, 10_000);
  modelCalls = 0;
  const r = await turno(shopId, "5533330001", "wamid.UNO");
  assert.equal(r.reply, "Para rizado, un corte en capas.");
  assert.equal(modelCalls, 1);
  const esperado = tarifaRespuestaCentavos({ model: lastModel, entrada: ENTRADA, salida: SALIDA });
  assert.ok(esperado > 0);
  const c = await cargos(shopId);
  assert.equal(c.length, 1);
  assert.equal(Number(c[0].amountCents), -esperado, "la tarifa del dental (fx 19.5 + 8 %), no la de micros de barber");
  assert.equal(c[0].reference, "bot_respuesta:wamid.UNO", "la referencia es el wamid, no Date.now()");
  assert.equal(await saldo(shopId), 10_000 - esperado);
  assert.equal(await reservasVivas(shopId), 0, "la reserva se suelta después de cobrar");

  // El mismo wamid otra vez (Meta reintenta): no se cobra dos veces.
  await turno(shopId, "5533330001", "wamid.UNO");
  assert.equal((await cargos(shopId)).length, 1);
  assert.equal(await saldo(shopId), 10_000 - esperado);
});

test("una SEDE gasta del monedero de la raíz y el cargo apunta la sede", { skip: skipSinDb }, async (t) => {
  if (!tablas) return t.skip("sin sql/barber_saldo_ia.sql en la base");
  await fijarSaldo(shopId, 10_000);
  const antes = (await cargos(shopId)).length;
  const r = await turno(sedeId, "5533330002", "wamid.SEDE");
  assert.ok(r.reply);
  const c = await cargos(shopId);
  assert.equal(c.length, antes + 1);
  assert.equal(c[c.length - 1].sedeId, sedeId, "el desglose sabe de qué sede salió");
  const enLaSede = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT count(*)::int AS n FROM "barber_ia_wallets" WHERE "barbershopId" = $1`,
    sedeId,
  );
  assert.equal(Number(enLaSede[0].n), 0, "la sede no tiene monedero propio");
});

test("sin saldo el bot NO llama a Claude: pasa a una persona con el motivo «sinSaldo»", { skip: skipSinDb }, async (t) => {
  if (!tablas) return t.skip("sin sql/barber_saldo_ia.sql en la base");
  await fijarSaldo(shopId, 0);
  modelCalls = 0;
  const r = await turno(shopId, "5533330003", "wamid.CERO");
  assert.equal(modelCalls, 0);
  assert.equal(r.skipped, "sinSaldo", "aiCapReached queda solo para el tope diario");
  assert.ok(r.reply, "el cliente sí recibe respuesta");
  assert.equal(r.effects.handoff, true);
  assert.equal(await saldo(shopId), 0);
});

test("20 mensajes a la vez con saldo para 2: 2 por IA, 18 a una persona, saldo ≥ 0 y nada sin cobrar", { skip: skipSinDb }, async (t) => {
  if (!tablas) return t.skip("sin sql/barber_saldo_ia.sql en la base");
  // Calibración: el techo que reserva un mensaje de esta forma (mismo largo de
  // teléfono y de texto) con saldo de sobra.
  await fijarSaldo(shopId, 1_000_000);
  await turno(shopId, "5544440000", "wamid.CAL");
  const techo = Math.max(1, mxnACentavos(techoDeLlamadaMxn(lastModel, lastChars)));
  const tarifa = tarifaRespuestaCentavos({ model: lastModel, entrada: ENTRADA, salida: SALIDA });
  assert.ok(techo > tarifa, `el techo (${techo}) cubre la llamada real (${tarifa})`);

  // Saldo para DOS techos y medio: caben 2 reservas, la 3.ª no.
  const inicial = Math.floor(techo * 2.5);
  await fijarSaldo(shopId, inicial);
  const cargosAntes = (await cargos(shopId)).length;

  // El modelo no contesta hasta que los 20 hayan reservado (o desistido).
  let soltar!: () => void;
  barrera = new Promise<void>((res) => (soltar = res));
  modelCalls = 0;
  let terminados = 0;
  const vigia = setInterval(() => {
    if (modelCalls + terminados >= 20) soltar();
  }, 20);

  const salidas = await Promise.all(
    Array.from({ length: 20 }, (_, i) => {
      const phone = `55444400${String(i + 10).padStart(2, "0")}`;
      return turno(shopId, phone, `wamid.R${i}`).finally(() => {
        terminados++;
      });
    }),
  );
  clearInterval(vigia);
  barrera = null;

  const porIa = salidas.filter((s) => s.reply === "Para rizado, un corte en capas.");
  const aPersona = salidas.filter((s) => s.skipped === "sinSaldo");
  assert.equal(modelCalls, 2, "solo 2 llamadas a Claude");
  assert.equal(porIa.length, 2, "2 contestados por IA");
  assert.equal(aPersona.length, 18, "el resto pasa a una persona con «sinSaldo»");
  for (const s of aPersona) {
    assert.ok(s.reply, "nadie se queda sin respuesta");
    assert.equal(s.effects.handoff, true);
  }

  const nuevos = (await cargos(shopId)).slice(cargosAntes);
  assert.equal(nuevos.length, 2, "un cargo por respuesta de IA");
  for (const c of nuevos) {
    assert.equal(Number(c.amountCents), -tarifa, "cobrado completo");
    const meta = typeof c.metadata === "string" ? JSON.parse(c.metadata) : c.metadata;
    assert.equal(Number(meta?.noCobradoCents ?? 0), 0, "nada sin cobrar");
  }
  const final = await saldo(shopId);
  assert.equal(final, inicial - 2 * tarifa);
  assert.ok(final >= 0, "el saldo nunca queda negativo");
  assert.equal(await reservasVivas(shopId), 0, "todas las reservas se soltaron");
});
