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
  __planSaldoIa,
  recargaDeSesion,
  refMpRecarga,
  crearPreferenciaRecarga,
  ivaDeTarjeta,
  AUTO_RECARGA_SIN_IVA_ERROR,
  esIvaDeConfiguracion,
  ivaParaTarjetaConfigurado,
  paramsAuto,
  paramsCheckoutRecarga,
  registrarAvisoSpei,
  SaldoIaError,
} from "@/lib/barber/saldo-ia-recarga";
import { olvidarTasasIvaVerificadas } from "@/lib/barber/billing";
import { desgloseRecargaSaldoIa, totalACobrarDeRecarga } from "@/lib/barber/saldo-ia-iva-core";
import { __depsAvisoCron, __olvidarAvisosCron } from "@/lib/barber/cron-avisos";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// ws6-t5 · D2: las recargas van + IVA con la MISMA tasa que el plan. En las
// pruebas, una tasa falsa con forma válida (txr_ + 8 alfanuméricos) que el
// Stripe falso dice «16 %, exclusiva, activa».
const TASA = "txr_pruebaSaldoIa01";
const ENV_IVA = ["STRIPE_IVA_TAX_RATE_ID", "STRIPE_AUTOMATIC_TAX", "BARBER_STRIPE_IVA_TAX_RATE_ID", "BARBER_STRIPE_AUTOMATIC_TAX"] as const;
const envAntes: Record<string, string | undefined> = {};
function conIva(on: boolean): void {
  for (const k of ENV_IVA) delete process.env[k];
  if (on) process.env.STRIPE_IVA_TAX_RATE_ID = TASA;
  olvidarTasasIvaVerificadas();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let PGlite: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let pg: any;

before(async () => {
  for (const k of ENV_IVA) envAntes[k] = process.env[k];
  conIva(true);
  PGlite = await cargarPGlite();
  __ganchoTrasCobroSaldoIa(async () => {});
  // El plan trae el bot salvo el Básico (sin leer plan_configs de la base).
  __planSaldoIa(async (plan) => plan !== "BASICO");
});
after(() => {
  for (const k of ENV_IVA) {
    if (envAntes[k] === undefined) delete process.env[k];
    else process.env[k] = envAntes[k];
  }
  olvidarTasasIvaVerificadas();
  __usarBaseSaldoIa(null);
  __ganchoTrasCobroSaldoIa(null);
  __stripeSaldoIa(null);
  __mpSaldoIa(null);
  __planSaldoIa(null);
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
  /** Lo que devuelve paymentIntents.search (la conciliación filtra por metadata.topupId). */
  buscar?: () => Array<Record<string, unknown>>;
}) {
  const llamadas = { crear: 0, keys: [] as string[], montos: [] as number[] };
  const f = {
    taxRates: { retrieve: async (id: string) => (id === TASA ? { id, percentage: 16, inclusive: false, active: true } : Promise.reject(Object.assign(new Error("no existe"), { code: "resource_missing" }))) },
    checkout: { sessions: { retrieve: async (id: string) => s.sesiones?.[id] ?? Promise.reject(new Error("no existe")) } },
    paymentIntents: {
      search: async () => ({ data: s.buscar ? s.buscar() : [] }),
      retrieve: async (id: string) => s.pis?.[id] ?? { id, setup_future_usage: null, metadata: {} },
      create: async (params: Stripe.PaymentIntentCreateParams, opts: { idempotencyKey: string }) => {
        llamadas.crear++;
        llamadas.keys.push(opts.idempotencyKey);
        llamadas.montos.push(Number(params.amount));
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
    // ws6-t5 · D2: se cobran $200 + IVA = $232 y se abonan $200 de saldo.
    assert.deepEqual(llamadas.montos, [23_200]);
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

  test("Stripe cobró pero la respuesta se perdió: bloquea la siguiente (aun pasados 10 min) y el cron la ENCUENTRA y abona, sin cobrar otra vez", async (t) => {
    if (sinPg(t)) return;
    const cobrados: Array<Record<string, unknown>> = [];
    const { stripe, llamadas } = stripeFalso({
      crear: async (params) => {
        cobrados.push({ id: `pi_${cobrados.length + 1}`, status: "succeeded", amount_received: params.amount, metadata: params.metadata });
        throw new Error("socket hang up"); // Stripe cobró; la respuesta no llegó
      },
      buscar: () => cobrados,
    });
    __stripeSaldoIa(stripe);
    assert.equal(await dispararAutoRecargaSiToca("b1"), "pendiente");
    assert.equal(await saldoDe(pg, "b1"), 500);
    // Pasa la espera de 10 min: otro mensaje del bot NO vuelve a cobrar la tarjeta.
    await pg.query(`UPDATE "barber_ia_wallets" SET "autoRechargeLastAttemptAt" = now() - interval '1 hour'`);
    await pg.query(`UPDATE "barber_ia_topups" SET "createdAt" = now() - interval '1 minute'`);
    assert.equal(await dispararAutoRecargaSiToca("b1"), "no_toca");
    assert.equal(llamadas.crear, 1, "un solo cobro a la tarjeta");
    // El cron (o el siguiente disparo) la encuentra en Stripe por metadata.topupId y la abona.
    await pg.query(`UPDATE "barber_ia_topups" SET "createdAt" = now() - interval '5 minutes'`);
    assert.deepEqual(await reconciliarAutoRecargas(), { revisadas: 1, abonadas: 1, fallidas: 0 });
    assert.equal(llamadas.crear, 1, "la conciliación nunca crea cobros");
    assert.equal(await saldoDe(pg, "b1"), 20_500);
    assert.deepEqual(await reconciliarAutoRecargas(), { revisadas: 0, abonadas: 0, fallidas: 0 });
    assert.equal(await saldoDe(pg, "b1"), 20_500);
    assert.ok(await cuadra(pg, "b1"));
  });

  test("una PENDING que Stripe no deja leer sale a las 24 h con alerta (no bloquea para siempre)", async (t) => {
    if (sinPg(t)) return;
    const { stripe } = stripeFalso({});
    (stripe.paymentIntents as unknown as { retrieve: () => Promise<never> }).retrieve = async () => {
      throw new Error("No such payment_intent");
    };
    __stripeSaldoIa(stripe);
    await pg.query(
      `INSERT INTO "barber_ia_topups" ("id","barbershopId","provider","amountCents","externalId","createdAt") VALUES ('atascada','b1','STRIPE_AUTO',20000,'pi_x', now() - interval '3 hours')`,
    );
    assert.deepEqual(await reconciliarAutoRecargas(), { revisadas: 1, abonadas: 0, fallidas: 0 });
    await pg.query(`UPDATE "barber_ia_topups" SET "createdAt" = now() - interval '25 hours' WHERE "id" = 'atascada'`);
    assert.deepEqual(await reconciliarAutoRecargas(), { revisadas: 1, abonadas: 0, fallidas: 1 });
    const r = await pg.query(`SELECT "status" FROM "barber_ia_topups" WHERE "id" = 'atascada'`);
    assert.equal(r.rows[0].status, "FAILED");
  });

  test("la petición nunca llegó a Stripe: a las 6 h se cierra sin cobrar", async (t) => {
    if (sinPg(t)) return;
    const { stripe, llamadas } = stripeFalso({
      crear: async () => {
        throw new Error("ECONNRESET");
      },
      buscar: () => [],
    });
    __stripeSaldoIa(stripe);
    assert.equal(await dispararAutoRecargaSiToca("b1"), "pendiente");
    await pg.query(`UPDATE "barber_ia_topups" SET "createdAt" = now() - interval '10 minutes'`);
    assert.deepEqual(await reconciliarAutoRecargas(), { revisadas: 1, abonadas: 0, fallidas: 0 }, "antes de 6 h se espera");
    await pg.query(`UPDATE "barber_ia_topups" SET "createdAt" = now() - interval '7 hours'`);
    assert.deepEqual(await reconciliarAutoRecargas(), { revisadas: 1, abonadas: 0, fallidas: 1 });
    assert.equal(llamadas.crear, 1);
    assert.equal(await saldoDe(pg, "b1"), 500);
  });

  test("barbería impaga, inactiva o con plan sin bot: no se toca su tarjeta", async (t) => {
    if (sinPg(t)) return;
    const { stripe, llamadas } = stripeFalso({});
    __stripeSaldoIa(stripe);
    await pg.query(`UPDATE "barber_shops" SET "subscriptionStatus" = 'past_due' WHERE "id" = 'b1'`);
    assert.equal(await dispararAutoRecargaSiToca("b1"), "no_toca");
    await pg.query(`UPDATE "barber_shops" SET "subscriptionStatus" = 'active', "isActive" = false WHERE "id" = 'b1'`);
    assert.equal(await dispararAutoRecargaSiToca("b1"), "no_toca");
    await pg.query(`UPDATE "barber_shops" SET "isActive" = true, "plan" = 'BASICO' WHERE "id" = 'b1'`);
    assert.equal(await dispararAutoRecargaSiToca("b1"), "no_toca");
    assert.equal(llamadas.crear, 0);
    await pg.query(`UPDATE "barber_shops" SET "plan" = 'PROFESIONAL' WHERE "id" = 'b1'`);
    assert.equal(await dispararAutoRecargaSiToca("b1"), "abonada");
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

  test("D2 · sin IVA configurado (o con la tasa mal) NO se toca la tarjeta, y no cuenta como fallo", async (t) => {
    if (sinPg(t)) return;
    const { stripe, llamadas } = stripeFalso({});
    __stripeSaldoIa(stripe);
    // r1 m4: el aviso a DaleControl, con un correo falso (nada sale a la red).
    const correos: string[] = [];
    __olvidarAvisosCron();
    __depsAvisoCron({ db: null, enviar: async (m) => void correos.push(m.subject) });
    const ultimo = async () =>
      (await pg.query(`SELECT "autoRechargeFailures", "autoRechargeLastError" FROM "barber_ia_wallets" WHERE "barbershopId" = 'b1'`)).rows[0];
    try {
      conIva(false);
      assert.equal(await dispararAutoRecargaSiToca("b1"), "no_toca");
      // r1 m4: ya no en silencio. El Dueño lo ve y DaleControl recibe el aviso.
      assert.equal((await ultimo()).autoRechargeLastError, AUTO_RECARGA_SIN_IVA_ERROR);
      assert.deepEqual(correos, ["[DaleControl Barber] saldo-ia: la auto-recarga no cobra: falta configurar el IVA"]);
      process.env.STRIPE_IVA_TAX_RATE_ID = "txr_otraTasaQueNoExiste";
      assert.equal(await dispararAutoRecargaSiToca("b1"), "no_toca");
      assert.equal(correos.length, 1, "el aviso no se repite en cada cobro del bot");
      assert.equal(llamadas.crear, 0, "nunca se cobra sin IVA");
      assert.equal(Number((await ultimo()).autoRechargeFailures), 0, "no cuenta como fallo de la tarjeta");
      assert.equal(await saldoDe(pg, "b1"), 500);
    } finally {
      conIva(true);
      __depsAvisoCron(null);
      __olvidarAvisosCron();
    }
    // Contraprueba: con la tasa, la misma barbería sí se recarga (con IVA) y el aviso se limpia.
    assert.equal(await dispararAutoRecargaSiToca("b1"), "abonada");
    assert.deepEqual(llamadas.montos, [23_200]);
    assert.equal((await ultimo()).autoRechargeLastError, null);
  });

  test("r1 m4 · solo la CONFIGURACIÓN del IVA es «en pausa»; un parpadeo de Stripe no; sin IVA la tarjeta no se enseña", () => {
    assert.equal(esIvaDeConfiguracion("IVA_NO_CONFIGURADO"), true);
    assert.equal(esIvaDeConfiguracion("IVA_TASA_INVALIDA"), true);
    assert.equal(esIvaDeConfiguracion("STRIPE_ERROR"), false, "502 de Stripe: se reintenta sola, no se le dice nada al Dueño");
    assert.equal(esIvaDeConfiguracion(null), false);
    assert.equal(ivaParaTarjetaConfigurado({}), false);
    assert.equal(ivaParaTarjetaConfigurado({ STRIPE_IVA_TAX_RATE_ID: TASA }), true);
    assert.equal(ivaParaTarjetaConfigurado({ BARBER_STRIPE_AUTOMATIC_TAX: "true" }), true);
    const raiz = join(__dirname, "../../../..");
    const panel = readFileSync(join(raiz, "src/lib/barber/saldo-ia-panel.ts"), "utf8");
    assert.match(panel, /tarjeta: isBarberStripeConfigured\(\) && ivaTarjeta/);
    assert.match(panel, /enPausaPorIva: Boolean\(w\?\.autoRecharge && tarjeta\) && !ivaTarjeta/);
    const pantalla = readFileSync(join(raiz, "src/components/barber/saldo-ia/saldo-ia-screen.tsx"), "utf8");
    assert.match(pantalla, /a\.enPausaPorIva \? t\("auto\.pausedIva"\)/, "ya no dice «Activada» a secas");
    assert.match(pantalla, /data-auto-pausa-iva/);
  });

  test("D2 · la recarga guarda su desglose y el PaymentIntent lo dice", async (t) => {
    if (sinPg(t)) return;
    const { stripe } = stripeFalso({});
    __stripeSaldoIa(stripe);
    assert.equal(await dispararAutoRecargaSiToca("b1"), "abonada");
    const r = await pg.query(`SELECT "amountCents", "metadata" FROM "barber_ia_topups" WHERE "barbershopId" = 'b1' AND "provider" = 'STRIPE_AUTO'`);
    assert.equal(Number(r.rows[0].amountCents), 20_000, "el saldo");
    assert.equal(r.rows[0].metadata.totalCents, 23_200);
    assert.equal(r.rows[0].metadata.ivaCents, 3_200);
    const p = paramsAuto("b1", { topupId: "t1", cents: 19_900, pm: "pm_1", customer: "cus_1" });
    assert.equal(p.amount, 23_084, "199 + 16 % = 230.84 (el mismo redondeo que la tasa del plan)");
    assert.equal(p.metadata?.amountCents, "19900");
    assert.equal(p.metadata?.ivaCents, "3184");
  });
});

describe("D2 · tarjeta, Mercado Pago y SPEI + IVA", () => {
  beforeEach(async () => {
    if (PGlite) await preparar();
  });

  test("Checkout: la línea lleva la MISMA tasa del plan (o Stripe Tax) y el monto es el saldo sin IVA", async () => {
    const { stripe } = stripeFalso({});
    const iva = await ivaDeTarjeta(stripe);
    assert.deepEqual(iva, { modo: "tasa", taxRateId: TASA });
    const p = paramsCheckoutRecarga({ customer: "cus_1", amount: 20_000, iva, metadata: { a: "b" }, baseUrl: "https://x" });
    const linea = p.line_items![0];
    assert.equal(linea.price_data?.unit_amount, 20_000);
    assert.deepEqual(linea.tax_rates, [TASA]);
    assert.equal(p.automatic_tax, undefined);
    const auto = paramsCheckoutRecarga({ customer: "cus_1", amount: 20_000, iva: { modo: "automatico", taxRateId: null }, metadata: {}, baseUrl: "https://x" });
    assert.deepEqual(auto.automatic_tax, { enabled: true });
    assert.equal(auto.line_items![0].tax_rates, undefined, "nunca las dos (el IVA saldría doble)");
  });

  test("r1 M1 · el precio de la recarga es SIN IVA (exclusive) en los dos modos: Stripe Tax nunca lo trata como incluido", async () => {
    const { stripe } = stripeFalso({});
    const tasa = paramsCheckoutRecarga({ customer: "cus_1", amount: 20_000, iva: await ivaDeTarjeta(stripe), metadata: {}, baseUrl: "https://x" });
    const auto = paramsCheckoutRecarga({ customer: "cus_1", amount: 20_000, iva: { modo: "automatico", taxRateId: null }, metadata: {}, baseUrl: "https://x" });
    for (const p of [tasa, auto]) assert.equal(p.line_items![0].price_data?.tax_behavior, "exclusive");
    // Contraprueba del daño que evita: con el IVA DENTRO de $200, Stripe
    // reportaría 2,759 de impuesto y se abonarían $172.41, no $200.
    assert.equal(recargaDeSesion(sesion({ amount_total: 20_000, total_details: { amount_tax: 2_759 } }) as never)?.cents, 17_241);
    // Con exclusive, Stripe cobra 23,200 con 3,200 de impuesto → abona 20,000.
    assert.equal(recargaDeSesion(sesion({ amount_total: 23_200, total_details: { amount_tax: 3_200 } }) as never)?.cents, 20_000);
  });

  test("Checkout sin IVA configurado o con la tasa mal: 503, no se cobra", async () => {
    const { stripe } = stripeFalso({});
    try {
      conIva(false);
      await assert.rejects(ivaDeTarjeta(stripe), (e: unknown) => e instanceof SaldoIaError && e.status === 503 && e.code === "IVA_NO_CONFIGURADO");
      process.env.STRIPE_IVA_TAX_RATE_ID = "txr_otraTasaQueNoExiste";
      await assert.rejects(ivaDeTarjeta(stripe), (e: unknown) => e instanceof SaldoIaError && e.status === 503 && e.code === "IVA_TASA_INVALIDA");
    } finally {
      conIva(true);
    }
  });

  test("la sesión pagada abona el saldo SIN el IVA (y una de antes, sin impuesto, su total)", () => {
    const con = recargaDeSesion(sesion({ amount_total: 23_200, total_details: { amount_tax: 3_200 } }) as never);
    assert.equal(con?.cents, 20_000);
    const antes = recargaDeSesion(sesion({ amount_total: 20_000 }) as never);
    assert.equal(antes?.cents, 20_000);
  });

  test("Mercado Pago cobra el total con IVA y exige que llegue completo; abona el saldo", async (t) => {
    if (sinPg(t)) return;
    process.env.MERCADOPAGO_ACCESS_TOKEN = "TEST-token";
    const prev = process.env.NEXT_PUBLIC_APP_URL;
    process.env.NEXT_PUBLIC_APP_URL = "https://panel.test";
    try {
      let precio = 0;
      __mpSaldoIa({
        crearPreferencia: (async (_tok: string, p: { items: Array<{ unit_price: number }> }) => {
          precio = p.items[0].unit_price;
          return { id: "pref_1", initPoint: "https://mp/1" };
        }) as never,
      });
      await crearPreferenciaRecarga({ rootId: "b1", amountCents: 10_000, userId: null });
      assert.equal(precio, 116, "$100 + IVA");
      const r = await pg.query(`SELECT "id", "amountCents", "metadata" FROM "barber_ia_topups" WHERE "provider" = 'MERCADOPAGO' AND "barbershopId" = 'b1'`);
      const id = String(r.rows[0].id);
      assert.equal(totalACobrarDeRecarga(Number(r.rows[0].amountCents), r.rows[0].metadata), 11_600);
      const pago = (amount: number) => ({ id: "888", status: "approved", externalReference: refMpRecarga(id), transactionAmount: amount, currencyId: "MXN" });
      __mpSaldoIa({ consultarPago: async () => pago(100) as never });
      assert.equal((await aplicarPagoMpRecarga(id, "888")).abonado, false, "sin el IVA no cubre la recarga");
      __mpSaldoIa({ consultarPago: async () => pago(116) as never });
      assert.equal((await aplicarPagoMpRecarga(id, "888")).abonado, true);
      assert.equal(await saldoDe(pg, "b1"), 10_500, "se abonan $100 de saldo, no $116");
    } finally {
      delete process.env.MERCADOPAGO_ACCESS_TOKEN;
      if (prev === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
      else process.env.NEXT_PUBLIC_APP_URL = prev;
      __mpSaldoIa(null);
    }
  });

  test("SPEI: el aviso guarda el total con IVA que debe llegar; al confirmar se abona el saldo", async (t) => {
    if (sinPg(t)) return;
    const r = await registrarAvisoSpei({ rootId: "b1", amountCents: 50_000, referencia: "RASTREO123", userId: null });
    assert.equal(r.totalCents, 58_000);
    assert.deepEqual(desgloseRecargaSaldoIa(50_000), { saldoCents: 50_000, ivaCents: 8_000, totalCents: 58_000 });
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

  test("un SEGUNDO pago aprobado sobre el mismo link también se abona (es dinero real), una vez", async (t) => {
    if (sinPg(t)) return;
    __mpSaldoIa({ consultarPago: async (_tok: string, id: string) => pago({ id }) as never });
    assert.equal((await aplicarPagoMpRecarga("mp1", "555")).abonado, true);
    assert.equal((await aplicarPagoMpRecarga("mp1", "777")).abonado, true);
    assert.equal((await aplicarPagoMpRecarga("mp1", "777")).abonado, false);
    assert.equal(await saldoDe(pg, "b1"), 20_500);
    assert.ok(await cuadra(pg, "b1"));
  });

  test("si la base parpadea al llegar el aviso, LANZA (500 → MP reintenta) en vez de contestar 200", async (t) => {
    if (sinPg(t)) return;
    __mpSaldoIa({ consultarPago: async () => pago() as never });
    const { baseSaldoIa: base } = await import("@/lib/barber/saldo-ia");
    const real = base();
    __usarBaseSaldoIa({
      ...real,
      $queryRaw: (async () => {
        throw new Error("pooler");
      }) as typeof real.$queryRaw,
    });
    await assert.rejects(aplicarPagoMpRecarga("mp1", "555"));
    __usarBaseSaldoIa(real);
    assert.equal((await aplicarPagoMpRecarga("mp1", "555")).abonado, true, "el reintento de MP abona");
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
