// Pantalla, admin y cron del Saldo IA de barber (ws6-t8) sobre PGlite con
// sql/barber_saldo_ia.sql: las consultas de verdad (agregados del consumo,
// recargas visibles, ajustes) y el aviso de saldo bajo una sola vez.
//
//   PGLITE_DIR=<carpeta con node_modules/@electric-sql/pglite> \
//     npx tsx --test src/lib/barber/__tests__/saldo-ia-panel.test.ts
import { cargarPGlite, baseNueva, sembrarShop, SIN_PGLITE } from "./_saldo-ia-pg";
import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { __usarBaseSaldoIa, __ganchoTrasCobroSaldoIa, barberIaDisponible, cobrarIaBarber, abonarSaldoIa } from "@/lib/barber/saldo-ia";
import { estadoSaldoIa, guardarAjustesSaldoIa, saldosIaDe, speiPendientes, validarAjustesSaldoIa, cambiarEstadoMonedero } from "@/lib/barber/saldo-ia-panel";
import { registrarAvisoSpei, confirmarSpei, rechazarSpei } from "@/lib/barber/saldo-ia-recarga";
import { correrCronSaldoIa, correoSaldoBajo } from "@/lib/barber/saldo-ia-cron";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let PGlite: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let pg: any;

before(async () => {
  PGlite = await cargarPGlite();
  __ganchoTrasCobroSaldoIa(async () => {});
  delete process.env.RESEND_API_KEY; // el enviador queda en modo «stub»: nada sale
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

beforeEach(async () => {
  if (!PGlite) return;
  const b = await baseNueva(PGlite, true);
  pg = b.pg;
  __usarBaseSaldoIa(b.db);
  await sembrarShop(pg, { id: "r" });
  await sembrarShop(pg, { id: "r-n", parentId: "r" });
  await pg.query(`UPDATE "barber_shops" SET "name" = 'La Navaja' WHERE "id" IN ('r', 'r-n')`);
  await pg.query(`UPDATE "barber_shops" SET "branchName" = 'Norte' WHERE "id" = 'r-n'`);
  await sembrarShop(pg, { id: "otra" });
  await pg.query(`INSERT INTO "barber_users" ("id","barbershopId","email","role") VALUES ('u1','r','dueno@ejemplo.test','OWNER'), ('u2','r','recep@ejemplo.test','RECEPTION')`);
});

describe("estado de la pantalla", () => {
  test("saldo, regalo, consumo por concepto y sede, recargas visibles", async (t) => {
    if (sinPg(t)) return;
    const e0 = await estadoSaldoIa("r", { crear: true });
    assert.equal(e0.listo, true);
    assert.equal(e0.saldoCents, 500);
    assert.ok(e0.regalo.dadoEn);
    await cobrarIaBarber({ barbershopId: "r-n", costoMxn: 0.3, concepto: "bot_respuesta", referencia: "a" });
    await cobrarIaBarber({ barbershopId: "r", costoMxn: 0.2, concepto: "bot_nota_voz", referencia: "b" });
    await cobrarIaBarber({ barbershopId: "r", costoMxn: 9, concepto: "bot_respuesta", referencia: "c" }); // no alcanza
    await pg.query(`INSERT INTO "barber_ia_topups" ("id","barbershopId","provider","amountCents") VALUES ('abandonado','r','STRIPE',10000)`);
    await registrarAvisoSpei({ rootId: "r", amountCents: 20_000, referencia: "RASTREO123", userId: "u1" });
    const e = await estadoSaldoIa("r", { crear: false });
    assert.equal(e.saldoCents, 0);
    assert.equal(e.consumo.totalCents, 500);
    assert.equal(e.consumo.noCobradoCents, 450);
    const porConcepto = Object.fromEntries(e.consumo.porConcepto.map((c) => [c.concepto, c.cents]));
    assert.deepEqual(porConcepto, { bot_respuesta: 480, bot_nota_voz: 20 });
    // La matriz gastó 20 + 450 (lo que alcanzó de los $9); la sede Norte, 30.
    assert.deepEqual(e.consumo.porSede.map((x) => [x.nombre, x.cents]), [["La Navaja", 470], ["Norte", 30]]);
    assert.equal(e.consumo.porDia.length, 1);
    assert.deepEqual(e.recargas.map((r) => [r.via, r.status]), [["SPEI", "PENDING"]], "el checkout abandonado no se enseña");
    assert.ok(e.movimientos.some((m) => m.tipo === "GIFT"));
  });

  test("sin SQL la pantalla dice que falta y no consulta tablas", async (t) => {
    if (sinPg(t)) return;
    const b = await baseNueva(PGlite, false);
    __usarBaseSaldoIa(b.db);
    const e = await estadoSaldoIa("r", { crear: true });
    assert.equal(e.listo, false);
    assert.deepEqual(await saldosIaDe(["r"]), new Map());
    assert.deepEqual(await speiPendientes("r"), []);
  });
});

describe("ajustes del Dueño", () => {
  test("validación pura", (t) => {
    void t;
    assert.equal(validarAjustesSaldoIa({ autoRecarga: true }, false).ok, false, "sin tarjeta no se enciende");
    assert.equal(validarAjustesSaldoIa({ montoCents: 100 }, true).ok, false);
    assert.equal(validarAjustesSaldoIa({ montoCents: 20_000.5 }, true).ok, false);
    assert.equal(validarAjustesSaldoIa({ umbralCents: -1 }, true).ok, false);
    assert.equal(validarAjustesSaldoIa({ autoRecarga: "sí" }, true).ok, false);
    // Recarga menor que el umbral: la tarjeta se cobraría en cada vuelta.
    assert.equal(validarAjustesSaldoIa({ montoCents: 5_000, umbralCents: 50_000 }, true).ok, false);
    assert.equal(validarAjustesSaldoIa({ umbralCents: 50_000 }, true, { montoCents: 20_000, umbralCents: 5_000 }).ok, false);
    assert.equal(validarAjustesSaldoIa({ montoCents: 20_000 }, true, { montoCents: 50_000, umbralCents: 5_000 }).ok, true);
    assert.deepEqual(validarAjustesSaldoIa({ autoRecarga: true, montoCents: 20_000, umbralCents: 5_000, avisoSaldoBajoCents: 0 }, true), {
      ok: true,
      valores: { autoRecarga: true, montoCents: 20_000, umbralCents: 5_000, avisoCents: 0 },
    });
  });

  test("guardar: encender rearma los fallos; cambiar el aviso lo rearma", async (t) => {
    if (sinPg(t)) return;
    await barberIaDisponible("r");
    assert.equal((await guardarAjustesSaldoIa("r", { autoRecarga: true })).ok, false);
    await pg.query(`UPDATE "barber_ia_wallets" SET "stripePaymentMethodId" = 'pm', "autoRechargeFailures" = 3, "lowBalanceNotifiedAt" = now()`);
    assert.deepEqual(await guardarAjustesSaldoIa("r", { autoRecarga: true, montoCents: 50_000, avisoSaldoBajoCents: 1_000 }), { ok: true });
    const w = (await pg.query(`SELECT * FROM "barber_ia_wallets" WHERE "barbershopId" = 'r'`)).rows[0];
    assert.equal(w.autoRecharge, true);
    assert.equal(Number(w.autoRechargeAmountCents), 50_000);
    assert.equal(Number(w.autoRechargeThresholdCents), 5_000, "lo que no se manda no cambia");
    assert.equal(Number(w.autoRechargeFailures), 0);
    assert.equal(Number(w.lowBalanceCents), 1_000);
    assert.equal(w.lowBalanceNotifiedAt, null);
  });
});

describe("admin", () => {
  test("SPEI: confirmar abona una vez; rechazar no abona; otra barbería no puede", async (t) => {
    if (sinPg(t)) return;
    await barberIaDisponible("r");
    const { id } = await registrarAvisoSpei({ rootId: "r", amountCents: 10_000, referencia: "CLAVE-1", userId: "u1" });
    const { id: id2 } = await registrarAvisoSpei({ rootId: "r", amountCents: 30_000, referencia: "CLAVE-2", userId: "u1" });
    await assert.rejects(confirmarSpei({ topupId: id, rootId: "otra", adminId: "adm" }));
    const rs = await Promise.all([confirmarSpei({ topupId: id, rootId: "r", adminId: "adm" }), confirmarSpei({ topupId: id, rootId: "r", adminId: "adm" })]);
    assert.equal(rs.filter((r) => r.abonado).length, 1);
    assert.equal(await rechazarSpei({ topupId: id2, rootId: "r", adminId: "adm", motivo: "no llegó" }), true);
    assert.equal((await confirmarSpei({ topupId: id2, rootId: "r", adminId: "adm" })).abonado, false);
    const m = await saldosIaDe(["r", "otra"]);
    assert.deepEqual(m.get("r"), { saldoCents: 10_500, speiPendientes: 0 });
    assert.equal(m.get("otra"), undefined);
  });

  test("SPEI: monto fuera de límites, sin clave o demasiados en revisión: no se registra", async (t) => {
    if (sinPg(t)) return;
    await assert.rejects(registrarAvisoSpei({ rootId: "r", amountCents: 100, referencia: "CLAVE", userId: null }));
    await assert.rejects(registrarAvisoSpei({ rootId: "r", amountCents: 10_000, referencia: "ab", userId: null }));
    for (let i = 0; i < 5; i++) await registrarAvisoSpei({ rootId: "r", amountCents: 10_000, referencia: `CLAVE-${i}`, userId: null });
    await assert.rejects(registrarAvisoSpei({ rootId: "r", amountCents: 10_000, referencia: "CLAVE-6", userId: null }));
  });

  test("SPEI: la misma clave de rastreo no se avisa dos veces; un aviso rechazado no se abona aunque luego se confirme", async (t) => {
    if (sinPg(t)) return;
    await barberIaDisponible("r");
    const { id } = await registrarAvisoSpei({ rootId: "r", amountCents: 10_000, referencia: "ABC-123", userId: null });
    await assert.rejects(registrarAvisoSpei({ rootId: "r", amountCents: 10_000, referencia: " abc-123 ", userId: null }));
    assert.equal(await rechazarSpei({ topupId: id, rootId: "r", adminId: "adm", motivo: "no llegó" }), true);
    // Carrera: «confirmar» llega después del rechazo (o a la vez) → no abona.
    const { abonarSaldoIa: abonar } = await import("@/lib/barber/saldo-ia");
    const r = await abonar({ rootId: "r", cents: 10_000, fuente: "SPEI", referencia: `spei:${id}`, topupId: id, exigirPendiente: true });
    assert.equal(r.abonado, false);
    assert.equal((await saldosIaDe(["r"])).get("r")?.saldoCents, 500);
    // Rechazado: se puede volver a avisar con la misma clave.
    await registrarAvisoSpei({ rootId: "r", amountCents: 10_000, referencia: "ABC-123", userId: null });
  });

  test("suspender frena la IA; reactivar la devuelve", async (t) => {
    if (sinPg(t)) return;
    await barberIaDisponible("r");
    await cambiarEstadoMonedero("r", "SUSPENDED");
    assert.deepEqual(await barberIaDisponible("r-n"), { ok: false, motivo: "apagada" });
    await cambiarEstadoMonedero("r", "ACTIVE");
    assert.equal((await barberIaDisponible("r-n")).ok, true);
  });
});

describe("cron: aviso de saldo bajo", () => {
  test("una vez por cruce, solo a quien usa la IA, y se rearma al recargar", async (t) => {
    if (sinPg(t)) return;
    await barberIaDisponible("r");
    await barberIaDisponible("otra"); // $5 < $50 pero nunca usó la IA: no se le avisa
    await cobrarIaBarber({ barbershopId: "r", costoMxn: 1, concepto: "bot_respuesta", referencia: "x" });
    const r1 = await correrCronSaldoIa("https://ejemplo.test");
    assert.equal(r1.avisos.enviados, 1);
    const r2 = await correrCronSaldoIa("https://ejemplo.test");
    assert.equal(r2.avisos.enviados, 0, "no se repite");
    await abonarSaldoIa({ rootId: "r", cents: 10_000, fuente: "SPEI", referencia: "spei:z" });
    await cobrarIaBarber({ barbershopId: "r", costoMxn: 99, concepto: "bot_respuesta", referencia: "y" });
    const r3 = await correrCronSaldoIa("https://ejemplo.test");
    assert.equal(r3.avisos.enviados, 1, "volvió a cruzar: se avisa otra vez");
  });

  test("el correo dice que el bot sigue agendando y no enseña datos de otra barbería", (t) => {
    void t;
    const c = correoSaldoBajo({ barberia: "La <Navaja>", saldoCents: 1234, tarjetaFallo: false, url: "https://x.test/barber/saldo-ia" });
    assert.match(c.subject, /\$12\.34/);
    assert.match(c.text, /sigue agendando/);
    assert.ok(!c.html.includes("<Navaja>"));
    assert.match(correoSaldoBajo({ barberia: "B", saldoCents: 0, tarjetaFallo: true, url: "u" }).subject, /No pudimos recargar/);
  });
});
