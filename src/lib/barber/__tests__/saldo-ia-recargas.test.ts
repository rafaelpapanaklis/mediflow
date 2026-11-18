// Recargas del Saldo IA de barber (ws6-t8): Stripe (webhook + vuelta),
// auto-recarga y Mercado Pago, con Stripe y MP SIMULADOS (nada sale a la red)
// sobre PGlite con sql/barber_saldo_ia.sql.
//
//   PGLITE_DIR=<carpeta con node_modules/@electric-sql/pglite> \
//     npx tsx --test src/lib/barber/__tests__/saldo-ia-recargas.test.ts
import { cargarPGlite, baseNueva, sembrarShop, saldoDe, asientos, cuadra, SIN_PGLITE } from "./_saldo-ia-pg";
import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import type Stripe from "stripe";
import { __usarBaseSaldoIa, __ganchoTrasCobroSaldoIa, barberIaDisponible, cobrarIaBarber } from "@/lib/barber/saldo-ia";
import {
  __mpSaldoIa,
  __stripeSaldoIa,
  aplicarPagoMpRecarga,
  dispararAutoRecargaSiToca,
  esSesionDeSaldoIa,
  procesarSesionSaldoIa,
  reconciliarAutoRecargas,
  recargaDeSesion,
  refMpRecarga,
} from "@/lib/barber/saldo-ia-recarga";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let PGlite: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let pg: any;

before(async () => {
  PGlite = await cargarPGlite();
  __ganchoTrasCobroSaldoIa(async () => {});
});
after(() => {
  __usarBaseSaldoIa(null);
  __ganchoTrasCobroSaldoIa(null);
  __stripeSaldoIa(null);
  __mpSaldoIa(null);
});

function sinPg(t: { skip: (m?: string) => void }): boolean {
  if (PGlite) return false;
  t.skip(SIN_PGLITE);
  return true;
}

async function preparar(): Promise<void> {
  const b = await baseNueva(PGlite, true);
  pg = b.pg;
  __usarBaseSaldoIa(b.db);
  await sembrarShop(pg, { id: "b1" });
  await sembrarShop(pg, { id: "b2" });
  await barberIaDisponible("b1"); // $5 de regalo
}

const sesion = (o: Partial<Record<string, unknown>> = {}) => ({
  id: "cs_1",
  mode: "payment",
  status: "complete",
  payment_status: "paid",
  payment_intent: "pi_1",
  amount_total: 20_000,
  currency: "mxn",
  customer: "cus_1",
  setup_intent: null,
  metadata: { dc_vertical: "barber", dc_kind: "barber-ia-topup", barbershopId: "b1", topupId: "", amountCents: "20000" },
  ...o,
});

/** Stripe falso: solo lo que usa el Saldo IA. */
function stripeFalso(s: {
  sesiones?: Record<string, unknown>;
  crear?: (params: Stripe.PaymentIntentCreateParams, key: string) => Promise<unknown>;
  pis?: Record<string, unknown>;
}) {
  const llamadas = { crear: 0, keys: [] as string[] };
  const f = {
    checkout: { sessions: { retrieve: async (id: string) => s.sesiones?.[id] ?? Promise.reject(new Error("no existe")) } },
    paymentIntents: {
      retrieve: async (id: string) => s.pis?.[id] ?? { id, setup_future_usage: null, metadata: {} },
      create: async (params: Stripe.PaymentIntentCreateParams, opts: { idempotencyKey: string }) => {
        llamadas.crear++;
        llamadas.keys.push(opts.idempotencyKey);
        return s.crear ? s.crear(params, opts.idempotencyKey) : { id: "pi_auto", status: "succeeded", amount_received: params.amount };
      },
    },
    setupIntents: { retrieve: async () => ({ status: "succeeded", metadata: {}, payment_method: { id: "pm_9", card: { brand: "visa", last4: "4242" } } }) },
  };
  return { stripe: f as unknown as Stripe, llamadas };
}

describe("webhook de Stripe de barber", () => {
  beforeEach(async () => {
    if (PGlite) await preparar();
  });

  test("solo desvía las sesiones del Saldo IA", (t) => {
    const ev = (metadata: Record<string, string>, type = "checkout.session.completed") => ({ type, data: { object: { id: "cs", metadata } } });
    assert.equal(esSesionDeSaldoIa(ev({ dc_vertical: "barber", dc_kind: "barber-ia-topup" })), true);
    assert.equal(esSesionDeSaldoIa(ev({ dc_vertical: "barber", dc_kind: "barber-ia-setup" })), true);
    assert.equal(esSesionDeSaldoIa(ev({ dc_vertical: "barber", dc_kind: "barber-subscription" })), false);
    assert.equal(esSesionDeSaldoIa(ev({ kind: "ai-topup", clinicId: "c" })), false, "la recarga del DENTAL no es nuestra");
    assert.equal(esSesionDeSaldoIa(ev({ dc_vertical: "barber", dc_kind: "barber-ia-topup" }, "invoice.paid")), false);
    void t;
  });

  test("doble webhook + vuelta del navegador, a la vez: abona UNA vez (por payment_intent)", async (t) => {
    if (sinPg(t)) return;
    const { stripe } = stripeFalso({ sesiones: { cs_1: sesion(), cs_1b: sesion({ id: "cs_1b" }) } });
    const rs = await Promise.all([
      procesarSesionSaldoIa("cs_1", { stripe }),
      procesarSesionSaldoIa("cs_1", { stripe }),
      procesarSesionSaldoIa("cs_1", { stripe, rootEsperado: "b1" }),
      // el mismo pago leído por otra sesión (completed + async_payment_succeeded)
      procesarSesionSaldoIa("cs_1b", { stripe }),
    ]);
    assert.equal(rs.filter((r) => r.tipo === "recarga" && r.abonado).length, 1);
    assert.equal(await saldoDe(pg, "b1"), 20_500);
    assert.equal((await asientos(pg, "b1", "TOPUP")).length, 1);
    assert.ok(await cuadra(pg, "b1"));
  });

  test("una barbería no puede confirmar la sesión de otra", async (t) => {
    if (sinPg(t)) return;
    const { stripe } = stripeFalso({ sesiones: { cs_1: sesion() } });
    const r = await procesarSesionSaldoIa("cs_1", { stripe, rootEsperado: "b2" });
    assert.equal(r.tipo, "ajena");
    assert.equal(await saldoDe(pg, "b1"), 500);
    assert.equal(await saldoDe(pg, "b2"), null);
  });

  test("sin pagar, en otra moneda o de otro vertical: no abona", async (t) => {
    if (sinPg(t)) return;
    assert.equal(recargaDeSesion(sesion({ payment_status: "unpaid" }) as never), null);
    assert.equal(recargaDeSesion(sesion({ currency: "usd" }) as never), null);
    assert.equal(recargaDeSesion(sesion({ amount_total: 0 }) as never), null);
    assert.equal(recargaDeSesion(sesion({ payment_intent: null }) as never), null);
    assert.equal(recargaDeSesion(sesion({ metadata: { dc_kind: "barber-ia-topup", barbershopId: "b1" } }) as never), null);
    const { stripe } = stripeFalso({ sesiones: { cs_x: sesion({ id: "cs_x", payment_status: "unpaid" }) } });
    assert.equal((await procesarSesionSaldoIa("cs_x", { stripe })).tipo, "pendiente");
    assert.equal(await saldoDe(pg, "b1"), 500);
  });

  test("la recarga en curso pasa a PAID y la tarjeta usada queda guardada si no había", async (t) => {
    if (sinPg(t)) return;
    await pg.query(`INSERT INTO "barber_ia_topups" ("id","barbershopId","provider","amountCents","externalId") VALUES ('tp','b1','STRIPE',20000,'cs_1')`);
    const { stripe } = stripeFalso({
      sesiones: { cs_1: sesion({ metadata: { ...sesion().metadata, topupId: "tp" } }) },
      pis: { pi_1: { id: "pi_1", setup_future_usage: "off_session", customer: "cus_1", metadata: { barbershopId: "b1" }, payment_method: { id: "pm_1", card: { brand: "visa", last4: "1111" } } } },
    });
    await procesarSesionSaldoIa("cs_1", { stripe });
    const tp = await pg.query(`SELECT "status", "paymentRef" FROM "barber_ia_topups" WHERE "id" = 'tp'`);
    assert.deepEqual(tp.rows[0], { status: "PAID", paymentRef: "pi_1" });
    const w = await pg.query(`SELECT "stripePaymentMethodId", "cardLast4", "stripeCustomerId" FROM "barber_ia_wallets" WHERE "barbershopId" = 'b1'`);
    assert.deepEqual(w.rows[0], { stripePaymentMethodId: "pm_1", cardLast4: "1111", stripeCustomerId: "cus_1" });
  });

  test("checkout vencido: la recarga se cierra sin abonar", async (t) => {
    if (sinPg(t)) return;
    await pg.query(`INSERT INTO "barber_ia_topups" ("id","barbershopId","provider","amountCents","externalId") VALUES ('tp2','b1','STRIPE',20000,'cs_v')`);
    const { stripe } = stripeFalso({ sesiones: { cs_v: sesion({ id: "cs_v", status: "expired", payment_status: "unpaid" }) } });
    await procesarSesionSaldoIa("cs_v", { stripe });
    const tp = await pg.query(`SELECT "status" FROM "barber_ia_topups" WHERE "id" = 'tp2'`);
    assert.equal(tp.rows[0].status, "CANCELED");
    assert.equal(await saldoDe(pg, "b1"), 500);
  });
});

describe("auto-recarga", () => {
  beforeEach(async () => {
    if (!PGlite) return;
    await preparar();
    await pg.query(
      `UPDATE "barber_ia_wallets" SET "autoRecharge" = true, "stripePaymentMethodId" = 'pm_1', "stripeCustomerId" = 'cus_1',
              "autoRechargeAmountCents" = 20000, "autoRechargeThresholdCents" = 5000 WHERE "barbershopId" = 'b1'`,
    );
  });

  test("diez disparos a la vez: UN cobro a la tarjeta y un abono", async (t) => {
    if (sinPg(t)) return;
    const { stripe, llamadas } = stripeFalso({});
    __stripeSaldoIa(stripe);
    const rs = await Promise.all(Array.from({ length: 10 }, () => dispararAutoRecargaSiToca("b1")));
    assert.equal(llamadas.crear, 1);
    assert.equal(rs.filter((r) => r === "abonada").length, 1);
    assert.equal(await saldoDe(pg, "b1"), 20_500);
    assert.ok(await cuadra(pg, "b1"));
    // Ya arriba del umbral: no toca más.
    assert.equal(await dispararAutoRecargaSiToca("b1"), "no_toca");
  });

  test("tarjeta rechazada: no abona, suma fallos y a los 3 se detiene", async (t) => {
    if (sinPg(t)) return;
    const { stripe, llamadas } = stripeFalso({
      crear: async () => {
        throw Object.assign(new Error("Your card was declined."), { code: "card_declined", type: "StripeCardError" });
      },
    });
    __stripeSaldoIa(stripe);
    for (let i = 0; i < 5; i++) {
      await dispararAutoRecargaSiToca("b1");
      await pg.query(`UPDATE "barber_ia_wallets" SET "autoRechargeLastAttemptAt" = now() - interval '1 hour'`);
    }
    assert.equal(llamadas.crear, 3, "tras 3 fallos ya no se intenta");
    assert.equal(await saldoDe(pg, "b1"), 500);
    const w = await pg.query(`SELECT "autoRechargeFailures" FROM "barber_ia_wallets" WHERE "barbershopId" = 'b1'`);
    assert.equal(Number(w.rows[0].autoRechargeFailures), 3);
  });

  test("Stripe no contesta: queda PENDING y el cron lo relee con la MISMA llave sin cobrar dos veces", async (t) => {
    if (sinPg(t)) return;
    let cobrado: unknown = null;
    const { stripe, llamadas } = stripeFalso({
      crear: async (params) => {
        // La primera vez Stripe SÍ cobró pero la respuesta se perdió.
        if (!cobrado) {
          cobrado = { id: "pi_perdido", status: "succeeded", amount_received: params.amount };
          throw new Error("socket hang up");
        }
        return cobrado; // misma llave → Stripe devuelve el original
      },
    });
    __stripeSaldoIa(stripe);
    assert.equal(await dispararAutoRecargaSiToca("b1"), "pendiente");
    assert.equal(await saldoDe(pg, "b1"), 500);
    await pg.query(`UPDATE "barber_ia_topups" SET "createdAt" = now() - interval '5 minutes'`);
    const r = await reconciliarAutoRecargas();
    assert.deepEqual(r, { revisadas: 1, abonadas: 1, fallidas: 0 });
    assert.equal(llamadas.keys[0], llamadas.keys[1], "misma llave de idempotencia");
    assert.equal(await saldoDe(pg, "b1"), 20_500);
    assert.deepEqual(await reconciliarAutoRecargas(), { revisadas: 0, abonadas: 0, fallidas: 0 });
    assert.equal(await saldoDe(pg, "b1"), 20_500);
  });

  test("el cobro del bot que deja el saldo bajo dispara la auto-recarga", async (t) => {
    if (sinPg(t)) return;
    const { stripe } = stripeFalso({});
    __stripeSaldoIa(stripe);
    let disparos = 0;
    __ganchoTrasCobroSaldoIa(async (root) => {
      disparos++;
      await dispararAutoRecargaSiToca(root);
    });
    await cobrarIaBarber({ barbershopId: "b1", costoMxn: 0.5, concepto: "bot_respuesta", referencia: "m1" });
    await new Promise((r) => setTimeout(r, 300));
    __ganchoTrasCobroSaldoIa(async () => {});
    assert.equal(disparos, 1);
    assert.equal(await saldoDe(pg, "b1"), 20_450);
  });
});

describe("Mercado Pago", () => {
  beforeEach(async () => {
    if (!PGlite) return;
    await preparar();
    process.env.MERCADOPAGO_ACCESS_TOKEN = "TEST-token";
    await pg.query(`INSERT INTO "barber_ia_topups" ("id","barbershopId","provider","amountCents") VALUES ('mp1','b1','MERCADOPAGO',10000)`);
  });
  after(() => {
    delete process.env.MERCADOPAGO_ACCESS_TOKEN;
  });

  const pago = (o: Record<string, unknown> = {}) => ({
    id: "555",
    status: "approved",
    externalReference: refMpRecarga("mp1"),
    transactionAmount: 100,
    currencyId: "MXN",
    transactionAmountRefunded: 0,
    ...o,
  });

  test("aviso repetido (y a la vez) abona una vez", async (t) => {
    if (sinPg(t)) return;
    __mpSaldoIa({ consultarPago: async () => pago() as never });
    const rs = await Promise.all([aplicarPagoMpRecarga("mp1", "555"), aplicarPagoMpRecarga("mp1", "555"), aplicarPagoMpRecarga("mp1", "555")]);
    assert.equal(rs.filter((r) => r.abonado).length, 1);
    assert.equal(await saldoDe(pg, "b1"), 10_500);
    const tp = await pg.query(`SELECT "status" FROM "barber_ia_topups" WHERE "id" = 'mp1'`);
    assert.equal(tp.rows[0].status, "PAID");
  });

  test("referencia de otra recarga, monto menor, otra moneda o no aprobado: no abona", async (t) => {
    if (sinPg(t)) return;
    for (const p of [
      pago({ externalReference: refMpRecarga("otra") }),
      pago({ transactionAmount: 99.99 }),
      pago({ currencyId: "USD" }),
      pago({ status: "pending" }),
    ]) {
      __mpSaldoIa({ consultarPago: async () => p as never });
      assert.equal((await aplicarPagoMpRecarga("mp1", "555")).abonado, false);
    }
    assert.equal((await aplicarPagoMpRecarga("no-existe", "555")).abonado, false);
    assert.equal(await saldoDe(pg, "b1"), 500);
  });

  test("MP no contesta: lanza (el webhook responde 500 y MP reintenta)", async (t) => {
    if (sinPg(t)) return;
    __mpSaldoIa({
      consultarPago: async () => {
        throw new Error("503");
      },
    });
    await assert.rejects(aplicarPagoMpRecarga("mp1", "555"));
    assert.equal(await saldoDe(pg, "b1"), 500);
  });
});
