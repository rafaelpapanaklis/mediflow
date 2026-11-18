// Pruebas de DINERO del Saldo IA de barber (ws6-t8) sobre Postgres en memoria
// (PGlite) con sql/barber_saldo_ia.sql pegado DOS veces.
//
//   PGLITE_DIR=<carpeta con node_modules/@electric-sql/pglite> \
//     npx tsx --test src/lib/barber/__tests__/saldo-ia-dinero.test.ts
import { cargarPGlite, baseNueva, sembrarShop, saldoDe, asientos, cuadra, SIN_PGLITE } from "./_saldo-ia-pg";
import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import {
  __usarBaseSaldoIa,
  __ganchoTrasCobroSaldoIa,
  abonarSaldoIa,
  barberIaDisponible,
  cobrarIaBarber,
  darRegaloInicial,
  descontarSaldoIa,
  liberarReservaIaBarber,
  reservarIaBarber,
  asegurarMonederoIa,
} from "@/lib/barber/saldo-ia";
import { REGALO_INICIAL_CENTS } from "@/lib/barber/saldo-ia-core";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let PGlite: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let pg: any;

before(async () => {
  PGlite = await cargarPGlite();
  __ganchoTrasCobroSaldoIa(async () => {}); // sin Stripe en las pruebas
});
after(() => {
  __usarBaseSaldoIa(null);
  __ganchoTrasCobroSaldoIa(null);
});

function sinPg(t: { skip: (m?: string) => void }): boolean {
  if (PGlite) return false;
  t.skip(SIN_PGLITE);
  return true;
}

async function conSql(): Promise<void> {
  const b = await baseNueva(PGlite, true);
  pg = b.pg;
  __usarBaseSaldoIa(b.db);
}

describe("sin el SQL todo funciona como hoy", () => {
  test("disponible = sin_sql, cobrar y reservar no hacen nada", async (t) => {
    if (sinPg(t)) return;
    const b = await baseNueva(PGlite, false);
    __usarBaseSaldoIa(b.db);
    await sembrarShop(b.pg, { id: "s1" });
    assert.deepEqual(await barberIaDisponible("s1"), { ok: true, motivo: "sin_sql" });
    assert.deepEqual(await cobrarIaBarber({ barbershopId: "s1", costoMxn: 3, concepto: "bot_respuesta", referencia: "m1" }), { ok: true });
    const r = await reservarIaBarber({ barbershopId: "s1", costoEstimadoMxn: 1, concepto: "bot_respuesta" });
    assert.equal(r?.id, null);
    await liberarReservaIaBarber(r); // no lanza
    const tabla = await b.pg.query(`SELECT to_regclass('public.barber_ia_wallets') AS t`);
    assert.equal(tabla.rows[0].t, null, "nada creó tablas");
  });
});

describe("regalo de $5", () => {
  beforeEach(async () => {
    if (PGlite) await conSql();
  });

  test("se da una sola vez al crear el monedero (barbería activa)", async (t) => {
    if (sinPg(t)) return;
    await sembrarShop(pg, { id: "r1" });
    await barberIaDisponible("r1");
    await barberIaDisponible("r1");
    await asegurarMonederoIa({ rootId: "r1", rootActiva: true });
    assert.equal(await saldoDe(pg, "r1"), REGALO_INICIAL_CENTS);
    assert.equal(REGALO_INICIAL_CENTS, 500);
    assert.equal((await asientos(pg, "r1", "GIFT")).length, 1);
    assert.ok(await cuadra(pg, "r1"));
  });

  test("diez peticiones a la vez: un solo regalo", async (t) => {
    if (sinPg(t)) return;
    await sembrarShop(pg, { id: "r2" });
    await Promise.all(Array.from({ length: 10 }, () => barberIaDisponible("r2")));
    await Promise.all(Array.from({ length: 5 }, () => darRegaloInicial("r2")));
    assert.equal(await saldoDe(pg, "r2"), 500);
    assert.equal((await asientos(pg, "r2", "GIFT")).length, 1);
  });

  test("borrar y recrear el monedero NO vuelve a regalar (candado del índice)", async (t) => {
    if (sinPg(t)) return;
    await sembrarShop(pg, { id: "r3" });
    await barberIaDisponible("r3");
    await pg.query(`DELETE FROM "barber_ia_wallets" WHERE "barbershopId" = 'r3'`);
    await barberIaDisponible("r3");
    assert.equal(await saldoDe(pg, "r3"), 0);
    assert.equal((await asientos(pg, "r3", "GIFT")).length, 1);
  });

  test("la base rechaza un segundo GIFT aunque el código fallara", async (t) => {
    if (sinPg(t)) return;
    await sembrarShop(pg, { id: "r4" });
    await barberIaDisponible("r4");
    await assert.rejects(
      pg.query(`INSERT INTO "barber_ia_wallet_tx" ("id","barbershopId","type","source","amountCents","balanceAfterCents") VALUES ('x','r4','GIFT','GIFT',500,1000)`),
    );
  });

  test("sin suscripción pagada no hay regalo; al activarse sí, una vez", async (t) => {
    if (sinPg(t)) return;
    await sembrarShop(pg, { id: "r5", status: "pending_payment" });
    assert.deepEqual(await barberIaDisponible("r5"), { ok: false, motivo: "sin_saldo" });
    assert.equal(await saldoDe(pg, "r5"), 0);
    await pg.query(`UPDATE "barber_shops" SET "subscriptionStatus" = 'active' WHERE "id" = 'r5'`);
    await barberIaDisponible("r5");
    await barberIaDisponible("r5");
    assert.equal(await saldoDe(pg, "r5"), 500);
  });

  test("las sedes no reciben regalo propio: gastan del de la matriz", async (t) => {
    if (sinPg(t)) return;
    await sembrarShop(pg, { id: "m1" });
    await sembrarShop(pg, { id: "m1-norte", parentId: "m1", status: "pending_payment" });
    await sembrarShop(pg, { id: "m1-sur", parentId: "m1", status: "pending_payment" });
    await barberIaDisponible("m1-norte");
    await barberIaDisponible("m1-sur");
    assert.equal(await saldoDe(pg, "m1"), 500);
    assert.equal(await saldoDe(pg, "m1-norte"), null);
    assert.equal(await saldoDe(pg, "m1-sur"), null);
    const r = await cobrarIaBarber({ barbershopId: "m1-sur", costoMxn: 1.25, concepto: "bot_respuesta", referencia: "wamid.sur.1" });
    assert.deepEqual(r, { ok: true, saldoMxn: 3.75 });
    const [c] = await asientos(pg, "m1", "CHARGE");
    assert.equal(c.sedeId, "m1-sur");
  });
});

describe("cobro del consumo", () => {
  beforeEach(async () => {
    if (PGlite) {
      await conSql();
      await sembrarShop(pg, { id: "c1" });
      await barberIaDisponible("c1"); // $5 de regalo
    }
  });

  test("el mismo mensaje no se cobra dos veces (ni a la vez)", async (t) => {
    if (sinPg(t)) return;
    const args = { barbershopId: "c1", costoMxn: 0.4, concepto: "bot_respuesta" as const, referencia: "wamid.A" };
    const rs = await Promise.all([cobrarIaBarber(args), cobrarIaBarber(args), cobrarIaBarber(args)]);
    assert.ok(rs.every((r) => r.ok));
    await cobrarIaBarber(args);
    assert.equal(await saldoDe(pg, "c1"), 460);
    assert.equal((await asientos(pg, "c1", "CHARGE")).length, 1);
    assert.ok(await cuadra(pg, "c1"));
  });

  test("la nota de voz y la respuesta al MISMO mensaje son dos cobros", async (t) => {
    if (sinPg(t)) return;
    await cobrarIaBarber({ barbershopId: "c1", costoMxn: 0.1, concepto: "bot_nota_voz", referencia: "wamid.V" });
    await cobrarIaBarber({ barbershopId: "c1", costoMxn: 0.3, concepto: "bot_respuesta", referencia: "wamid.V" });
    await cobrarIaBarber({ barbershopId: "c1", costoMxn: 0.3, concepto: "bot_respuesta", referencia: "wamid.V" });
    assert.equal(await saldoDe(pg, "c1"), 460);
  });

  test("si la base no contesta al sondear, la IA se FRENA (no sale gratis)", async (t) => {
    if (sinPg(t)) return;
    const real = (await import("@/lib/barber/saldo-ia")).baseSaldoIa();
    __usarBaseSaldoIa({
      ...real,
      $queryRaw: (async () => {
        throw new Error("timeout del pooler");
      }) as typeof real.$queryRaw,
    });
    assert.deepEqual(await barberIaDisponible("c1"), { ok: false, motivo: "sin_saldo" });
    assert.equal(await reservarIaBarber({ barbershopId: "c1", costoEstimadoMxn: 1, concepto: "bot_respuesta" }), null);
    assert.deepEqual(await cobrarIaBarber({ barbershopId: "c1", costoMxn: 1, concepto: "bot_respuesta", referencia: "z" }), { ok: false });
    __usarBaseSaldoIa(real);
    assert.deepEqual(await barberIaDisponible("c1"), { ok: true }, "al volver la base, todo sigue");
  });

  test("el saldo nunca queda negativo: cobra hasta donde alcanza y apunta lo que faltó", async (t) => {
    if (sinPg(t)) return;
    const r = await cobrarIaBarber({ barbershopId: "c1", costoMxn: 7.3, concepto: "bot_nota_voz", referencia: "voz.1" });
    assert.deepEqual(r, { ok: true, saldoMxn: 0 });
    assert.equal(await saldoDe(pg, "c1"), 0);
    const [c] = await asientos(pg, "c1", "CHARGE");
    assert.equal(Number(c.amountCents), -500);
    assert.deepEqual(c.metadata, { costoCents: 730, noCobradoCents: 230 });
    const r2 = await cobrarIaBarber({ barbershopId: "c1", costoMxn: 1, concepto: "bot_respuesta", referencia: "voz.2" });
    assert.equal(r2.saldoMxn, 0);
    assert.equal(await saldoDe(pg, "c1"), 0);
    assert.ok(await cuadra(pg, "c1"));
    assert.deepEqual(await barberIaDisponible("c1"), { ok: false, motivo: "sin_saldo" });
  });

  test("la base rechaza un saldo negativo aunque el código fallara", async (t) => {
    if (sinPg(t)) return;
    await assert.rejects(pg.query(`UPDATE "barber_ia_wallets" SET "balanceCents" = -1 WHERE "barbershopId" = 'c1'`));
  });

  test("costos raros (NaN, negativo, infinito) no cobran ni suman", async (t) => {
    if (sinPg(t)) return;
    for (const costoMxn of [Number.NaN, -5, Number.POSITIVE_INFINITY, 0]) {
      await cobrarIaBarber({ barbershopId: "c1", costoMxn, concepto: "bot_respuesta", referencia: `raro.${costoMxn}` });
    }
    assert.equal(await saldoDe(pg, "c1"), 500);
  });

  test("id vacío o de otra base: nunca toca el monedero de nadie", async (t) => {
    if (sinPg(t)) return;
    assert.deepEqual(await cobrarIaBarber({ barbershopId: "", costoMxn: 1, concepto: "bot_respuesta", referencia: "x" }), { ok: false });
    assert.deepEqual(await cobrarIaBarber({ barbershopId: "no-existe", costoMxn: 1, concepto: "bot_respuesta", referencia: "x" }), { ok: false });
    assert.deepEqual(await barberIaDisponible(""), { ok: false, motivo: "apagada" });
    assert.equal(await saldoDe(pg, "c1"), 500);
  });
});

describe("reserva antes de llamar", () => {
  beforeEach(async () => {
    if (PGlite) {
      await conSql();
      await sembrarShop(pg, { id: "h1" });
      await barberIaDisponible("h1"); // $5
    }
  });

  test("veinte llamadas a la vez con saldo para dos dejan pasar dos", async (t) => {
    if (sinPg(t)) return;
    const rs = await Promise.all(
      Array.from({ length: 20 }, () => reservarIaBarber({ barbershopId: "h1", costoEstimadoMxn: 2.5, concepto: "bot_respuesta" })),
    );
    assert.equal(rs.filter(Boolean).length, 2);
    for (const r of rs) await liberarReservaIaBarber(r);
    const otra = await reservarIaBarber({ barbershopId: "h1", costoEstimadoMxn: 2.5, concepto: "bot_respuesta" });
    assert.ok(otra, "al soltarlas vuelve a alcanzar");
  });

  test("una reserva vencida no bloquea saldo", async (t) => {
    if (sinPg(t)) return;
    const r = await reservarIaBarber({ barbershopId: "h1", costoEstimadoMxn: 5, concepto: "bot_respuesta" });
    assert.ok(r?.id);
    assert.equal(await reservarIaBarber({ barbershopId: "h1", costoEstimadoMxn: 0.1, concepto: "bot_respuesta" }), null);
    await pg.query(`UPDATE "barber_ia_holds" SET "expiresAt" = now() - interval '1 second'`);
    assert.ok(await reservarIaBarber({ barbershopId: "h1", costoEstimadoMxn: 0.1, concepto: "bot_respuesta" }));
  });

  test("con el saldo reservado entero, disponible dice sin_saldo", async (t) => {
    if (sinPg(t)) return;
    await reservarIaBarber({ barbershopId: "h1", costoEstimadoMxn: 5, concepto: "bot_respuesta" });
    assert.deepEqual(await barberIaDisponible("h1"), { ok: false, motivo: "sin_saldo" });
  });
});

describe("tope diario y monedero suspendido", () => {
  beforeEach(async () => {
    if (PGlite) {
      await conSql();
      await sembrarShop(pg, { id: "t1" });
    }
  });

  test("tope diario alcanzado → tope_diario (además del saldo)", async (t) => {
    if (sinPg(t)) return;
    await pg.query(`INSERT INTO "barber_bot_settings" VALUES ('t1', '{"aiDailyCapMxn": 2}')`);
    assert.deepEqual(await barberIaDisponible("t1"), { ok: true });
    const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City" }).format(new Date());
    await pg.query(`INSERT INTO "barber_bot_usage" ("barbershopId","day","spentMicros") VALUES ('t1', $1, 2000000)`, [hoy]);
    assert.deepEqual(await barberIaDisponible("t1"), { ok: false, motivo: "tope_diario" });
  });

  test("suspendido por DaleControl → apagada, y no reserva", async (t) => {
    if (sinPg(t)) return;
    await barberIaDisponible("t1");
    await pg.query(`UPDATE "barber_ia_wallets" SET "status" = 'SUSPENDED' WHERE "barbershopId" = 't1'`);
    assert.deepEqual(await barberIaDisponible("t1"), { ok: false, motivo: "apagada" });
    assert.equal(await reservarIaBarber({ barbershopId: "t1", costoEstimadoMxn: 0.1, concepto: "bot_respuesta" }), null);
  });
});

describe("recargas: cada pago se abona UNA vez", () => {
  beforeEach(async () => {
    if (PGlite) {
      await conSql();
      await sembrarShop(pg, { id: "p1" });
      await sembrarShop(pg, { id: "p2" });
      await barberIaDisponible("p1");
    }
  });

  test("doble webhook (y webhook + vuelta del navegador, a la vez) abona una sola vez", async (t) => {
    if (sinPg(t)) return;
    const a = { rootId: "p1", cents: 20_000, fuente: "STRIPE" as const, referencia: "pi_123" };
    const rs = await Promise.all([abonarSaldoIa(a), abonarSaldoIa(a), abonarSaldoIa(a)]);
    assert.equal(rs.filter((r) => r.abonado).length, 1);
    assert.equal((await abonarSaldoIa(a)).abonado, false);
    assert.equal(await saldoDe(pg, "p1"), 20_500);
    assert.ok(await cuadra(pg, "p1"));
  });

  test("el mismo payment_intent no se abona a OTRA barbería", async (t) => {
    if (sinPg(t)) return;
    await abonarSaldoIa({ rootId: "p1", cents: 10_000, fuente: "STRIPE", referencia: "pi_X" });
    const r = await abonarSaldoIa({ rootId: "p2", cents: 10_000, fuente: "STRIPE", referencia: "pi_X" });
    assert.equal(r.abonado, false);
    assert.equal(await saldoDe(pg, "p2"), 0);
  });

  test("Mercado Pago y Stripe con la misma referencia son pagos distintos", async (t) => {
    if (sinPg(t)) return;
    await abonarSaldoIa({ rootId: "p1", cents: 10_000, fuente: "STRIPE", referencia: "123" });
    const r = await abonarSaldoIa({ rootId: "p1", cents: 10_000, fuente: "MERCADOPAGO", referencia: "123" });
    assert.equal(r.abonado, true);
    assert.equal(await saldoDe(pg, "p1"), 20_500);
  });

  test("la recarga en curso pasa a PAID solo si es de esa barbería", async (t) => {
    if (sinPg(t)) return;
    await pg.query(`INSERT INTO "barber_ia_topups" ("id","barbershopId","provider","amountCents") VALUES ('tp1','p2','STRIPE',10000)`);
    await abonarSaldoIa({ rootId: "p1", cents: 10_000, fuente: "STRIPE", referencia: "pi_tp1", topupId: "tp1" });
    const r = await pg.query(`SELECT "status" FROM "barber_ia_topups" WHERE "id" = 'tp1'`);
    assert.equal(r.rows[0].status, "PENDING");
  });

  test("abonar rearma la auto-recarga y el aviso de saldo bajo", async (t) => {
    if (sinPg(t)) return;
    await pg.query(
      `UPDATE "barber_ia_wallets" SET "autoRechargeFailures" = 3, "lowBalanceNotifiedAt" = now() WHERE "barbershopId" = 'p1'`,
    );
    await abonarSaldoIa({ rootId: "p1", cents: 10_000, fuente: "SPEI", referencia: "spei:1" });
    const r = await pg.query(`SELECT "autoRechargeFailures", "lowBalanceNotifiedAt" FROM "barber_ia_wallets" WHERE "barbershopId" = 'p1'`);
    assert.equal(Number(r.rows[0].autoRechargeFailures), 0);
    assert.equal(r.rows[0].lowBalanceNotifiedAt, null);
  });

  test("montos raros no abonan", async (t) => {
    if (sinPg(t)) return;
    for (const cents of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal((await abonarSaldoIa({ rootId: "p1", cents, fuente: "STRIPE", referencia: `pi_${cents}` })).abonado, false);
    }
    assert.equal((await abonarSaldoIa({ rootId: "p1", cents: 100, fuente: "STRIPE", referencia: "" })).abonado, false);
    assert.equal(await saldoDe(pg, "p1"), 500);
  });
});

describe("ajustes del admin", () => {
  beforeEach(async () => {
    if (PGlite) {
      await conSql();
      await sembrarShop(pg, { id: "a1" });
      await barberIaDisponible("a1");
    }
  });

  test("doble clic no ajusta dos veces; un descuento mayor al saldo se rechaza", async (t) => {
    if (sinPg(t)) return;
    const r1 = await abonarSaldoIa({ rootId: "a1", cents: 1_000, fuente: "ADMIN", referencia: "aj-1" });
    const r2 = await abonarSaldoIa({ rootId: "a1", cents: 1_000, fuente: "ADMIN", referencia: "aj-1" });
    assert.deepEqual([r1.abonado, r2.abonado], [true, false]);
    assert.equal(await saldoDe(pg, "a1"), 1_500);
    assert.deepEqual(await descontarSaldoIa({ rootId: "a1", cents: 9_999, referencia: "aj-2" }), {
      ok: false,
      motivo: "insuficiente",
      saldoCents: 1_500,
    });
    assert.equal((await descontarSaldoIa({ rootId: "a1", cents: 500, referencia: "aj-3" })).ok, true);
    assert.equal((await descontarSaldoIa({ rootId: "a1", cents: 500, referencia: "aj-3" })).motivo, "repetido");
    assert.equal(await saldoDe(pg, "a1"), 1_000);
    assert.ok(await cuadra(pg, "a1"));
  });
});
