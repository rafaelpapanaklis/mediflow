import "server-only";
// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — SALDO IA (ws6-t8, 17-nov-2026).
//
// Monedero prepago en pesos de la barbería RAÍZ (las sedes gastan del mismo,
// igual que el cupo de mensajes en whatsapp.ts → rootIdOf). Lo que gasta la
// IA libre del bot y las notas de voz sale de aquí.
//
// CONTRATO con el motor (parte A, feat/barber-bot-motor):
//   barberIaDisponible(barbershopId) → { ok, motivo? }
//   cobrarIaBarber({ barbershopId, costoMxn, concepto, referencia }) → { ok, saldoMxn? }
//   reservarIaBarber / liberarReservaIaBarber → la «reserva antes de llamar»
//   del dental (src/lib/ai-billing/reserva-core.ts), traída aquí.
//
// SIN EL SQL (sql/barber_saldo_ia.sql sin pegar) TODO FUNCIONA COMO HOY:
// barberIaDisponible da { ok: true, motivo: "sin_sql" }, cobrar y reservar
// no hacen nada, y el tope diario (aiDailyCapMxn) lo sigue aplicando el bot.
// Las tablas son SQL crudo: el cliente de Prisma no las conoce (no se corre
// prisma generate en esta rama).
//
// Aislamiento: el barbershopId lo pone quien llama desde el servidor (el bot
// lo saca del número de WhatsApp que recibió el mensaje; el panel, de la
// sesión). Nada de aquí lo acepta del navegador. Un id vacío corta ANTES de
// consultar.
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { isBarbershopSubscriptionActive } from "@/lib/barber/plan-shared";
import { normalizeBotSettings, MICROS_PER_MXN } from "@/lib/barber/bot-core";
import { barberTodayISO } from "@/lib/barber/booking-core";
import {
  REGALO_INICIAL_CENTS,
  REGALO_REFERENCIA,
  RESERVA_TTL_MS,
  centavosAMxn,
  decidirDisponible,
  decidirGasto,
  esConceptoIa,
  limpiarReferencia,
  mxnACentavos,
  repartirCobro,
  type ConceptoIa,
  type MotivoIa,
} from "@/lib/barber/saldo-ia-core";

export type { ConceptoIa, MotivoIa } from "@/lib/barber/saldo-ia-core";
export {
  tarifaRespuestaMxn,
  tarifaNotaVozMxn,
  tarifaRespuestaCentavos,
  tarifaNotaVozCentavos,
} from "@/lib/barber/saldo-ia-core";

type Db = {
  $queryRaw: <T = unknown>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<T>;
  $executeRaw: (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<number>;
};

/* ── ¿Ya se pegó el SQL? ──────────────────────────────────────────────── */

export const SALDO_IA_TABLAS = [
  "barber_ia_wallets",
  "barber_ia_wallet_tx",
  "barber_ia_holds",
  "barber_ia_topups",
] as const;

/**
 * Sondeo con to_regclass (nunca atrapar 42P01 en bucle: ensucia los logs de
 * producción). El «sí» se guarda para siempre en el proceso; el «no» solo un
 * minuto, para que pegar el SQL surta efecto sin redeploy.
 */
const SONDEO_NO_MS = 60_000;
type Sondeo = { listo: boolean; at: number };
const G = globalThis as unknown as { __barberSaldoIaSondeo?: Sondeo };

export async function saldoIaListo(db: Db = prisma): Promise<boolean> {
  const s = G.__barberSaldoIaSondeo;
  if (s?.listo) return true;
  if (s && Date.now() - s.at < SONDEO_NO_MS) return false;
  let listo = false;
  try {
    const rows = await db.$queryRaw<Array<{ n: number }>>`
      SELECT ((to_regclass('public.barber_ia_wallets') IS NOT NULL)::int
            + (to_regclass('public.barber_ia_wallet_tx') IS NOT NULL)::int
            + (to_regclass('public.barber_ia_holds') IS NOT NULL)::int
            + (to_regclass('public.barber_ia_topups') IS NOT NULL)::int) AS "n"`;
    listo = Number(rows[0]?.n) === SALDO_IA_TABLAS.length;
  } catch (e) {
    console.error("[barber/saldo-ia] no se pudo sondear las tablas:", e instanceof Error ? e.message : e);
    listo = false;
  }
  G.__barberSaldoIaSondeo = { listo, at: Date.now() };
  return listo;
}

/** Solo pruebas: olvida el sondeo. */
export function __olvidarSondeoSaldoIa(): void {
  G.__barberSaldoIaSondeo = undefined;
}

/* ── Raíz ─────────────────────────────────────────────────────────────── */

interface ShopRaiz {
  /** La sede que pidió (de donde sale el mensaje). */
  sedeId: string;
  /** Dueña del monedero: la matriz (parentId null). */
  rootId: string;
  rootActiva: boolean;
  timezone: string;
}

export async function resolverRaizIa(barbershopId: string): Promise<ShopRaiz | null> {
  const id = typeof barbershopId === "string" ? barbershopId.trim() : "";
  if (!id) return null;
  const shop = await prisma.barbershop.findUnique({
    where: { id },
    select: { id: true, parentId: true, timezone: true, subscriptionStatus: true },
  });
  if (!shop) return null;
  if (!shop.parentId) {
    return { sedeId: shop.id, rootId: shop.id, rootActiva: isBarbershopSubscriptionActive(shop), timezone: shop.timezone };
  }
  const root = await prisma.barbershop.findUnique({
    where: { id: shop.parentId },
    select: { id: true, subscriptionStatus: true },
  });
  // Sede huérfana (la matriz se borró): es su propia raíz.
  if (!root) return { sedeId: shop.id, rootId: shop.id, rootActiva: isBarbershopSubscriptionActive(shop), timezone: shop.timezone };
  return { sedeId: shop.id, rootId: root.id, rootActiva: isBarbershopSubscriptionActive(root), timezone: shop.timezone };
}

/* ── Monedero ─────────────────────────────────────────────────────────── */

export interface MonederoIa {
  barbershopId: string;
  balanceCents: number;
  status: string;
  autoRecharge: boolean;
  autoRechargeAmountCents: number;
  autoRechargeThresholdCents: number;
  stripeCustomerId: string | null;
  stripePaymentMethodId: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
  lowBalanceCents: number;
  lowBalanceNotifiedAt: Date | null;
  giftGrantedAt: Date | null;
  autoRechargeFailures: number;
  autoRechargeLastAttemptAt: Date | null;
  autoRechargeLastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const COLS = Prisma.sql`"barbershopId", "balanceCents", "status", "autoRecharge", "autoRechargeAmountCents",
  "autoRechargeThresholdCents", "stripeCustomerId", "stripePaymentMethodId", "cardBrand", "cardLast4",
  "lowBalanceCents", "lowBalanceNotifiedAt", "giftGrantedAt", "autoRechargeFailures",
  "autoRechargeLastAttemptAt", "autoRechargeLastError", "createdAt", "updatedAt"`;

function filaAMonedero(r: Record<string, unknown>): MonederoIa {
  return {
    barbershopId: String(r.barbershopId),
    balanceCents: Number(r.balanceCents) || 0,
    status: String(r.status ?? "ACTIVE"),
    autoRecharge: r.autoRecharge === true,
    autoRechargeAmountCents: Number(r.autoRechargeAmountCents) || 0,
    autoRechargeThresholdCents: Number(r.autoRechargeThresholdCents) || 0,
    stripeCustomerId: (r.stripeCustomerId as string | null) ?? null,
    stripePaymentMethodId: (r.stripePaymentMethodId as string | null) ?? null,
    cardBrand: (r.cardBrand as string | null) ?? null,
    cardLast4: (r.cardLast4 as string | null) ?? null,
    lowBalanceCents: Number(r.lowBalanceCents) || 0,
    lowBalanceNotifiedAt: (r.lowBalanceNotifiedAt as Date | null) ?? null,
    giftGrantedAt: (r.giftGrantedAt as Date | null) ?? null,
    autoRechargeFailures: Number(r.autoRechargeFailures) || 0,
    autoRechargeLastAttemptAt: (r.autoRechargeLastAttemptAt as Date | null) ?? null,
    autoRechargeLastError: (r.autoRechargeLastError as string | null) ?? null,
    createdAt: r.createdAt as Date,
    updatedAt: r.updatedAt as Date,
  };
}

export async function leerMonederoIa(rootId: string, db: Db = prisma, paraActualizar = false): Promise<MonederoIa | null> {
  if (!rootId) return null;
  const rows = paraActualizar
    ? await db.$queryRaw<Array<Record<string, unknown>>>`
        SELECT ${COLS} FROM "barber_ia_wallets" WHERE "barbershopId" = ${rootId} FOR UPDATE`
    : await db.$queryRaw<Array<Record<string, unknown>>>`
        SELECT ${COLS} FROM "barber_ia_wallets" WHERE "barbershopId" = ${rootId}`;
  return rows[0] ? filaAMonedero(rows[0]) : null;
}

/**
 * Crea el monedero de la raíz si no existe y le da el REGALO de $5 una sola
 * vez, cuando la barbería ya pagó su suscripción (una que se registró y nunca
 * pagó no se lleva saldo gratis; lo recibe al activarse).
 *
 * Tres candados contra el regalo doble, de fuera hacia dentro:
 *   1. "giftGrantedAt" IS NULL en el UPDATE que lo marca (solo uno gana);
 *   2. la bitácora tiene un índice ÚNICO parcial (barbershopId) WHERE
 *      type = 'GIFT': aunque alguien borre y recree el monedero, el segundo
 *      INSERT choca y NO se abona;
 *   3. el abono va en la MISMA sentencia que el INSERT (CTE): si el INSERT no
 *      devolvió fila, el UPDATE del saldo no toca nada.
 */
export async function asegurarMonederoIa(raiz: Pick<ShopRaiz, "rootId" | "rootActiva">): Promise<MonederoIa | null> {
  const rootId = raiz.rootId;
  if (!rootId) return null;
  await prisma.$executeRaw`
    INSERT INTO "barber_ia_wallets" ("barbershopId") VALUES (${rootId})
    ON CONFLICT ("barbershopId") DO NOTHING`;
  let w = await leerMonederoIa(rootId);
  if (w && !w.giftGrantedAt && raiz.rootActiva) {
    await darRegaloInicial(rootId);
    w = await leerMonederoIa(rootId);
  }
  return w;
}

/** Abona el regalo si nunca se dio. Devuelve true si lo abonó esta llamada. */
export async function darRegaloInicial(rootId: string): Promise<boolean> {
  if (!rootId) return false;
  return prisma.$transaction(async (tx) => {
    const marcado = await tx.$queryRaw<Array<{ barbershopId: string }>>`
      UPDATE "barber_ia_wallets" SET "giftGrantedAt" = now(), "updatedAt" = now()
       WHERE "barbershopId" = ${rootId} AND "giftGrantedAt" IS NULL
      RETURNING "barbershopId"`;
    if (marcado.length === 0) return false;
    const txId = randomUUID();
    const abonado = await tx.$queryRaw<Array<{ balanceCents: number }>>`
      WITH g AS (
        INSERT INTO "barber_ia_wallet_tx"
          ("id", "barbershopId", "sedeId", "type", "source", "amountCents", "balanceAfterCents", "reference")
        VALUES (${txId}, ${rootId}, ${rootId}, 'GIFT', 'GIFT', ${REGALO_INICIAL_CENTS}, 0, ${REGALO_REFERENCIA})
        ON CONFLICT DO NOTHING
        RETURNING "id"
      )
      UPDATE "barber_ia_wallets" SET "balanceCents" = "balanceCents" + ${REGALO_INICIAL_CENTS}, "updatedAt" = now()
       WHERE "barbershopId" = ${rootId} AND EXISTS (SELECT 1 FROM g)
      RETURNING "balanceCents"`;
    if (abonado.length === 0) return false; // ya existía un GIFT: el candado 2 lo frenó.
    await tx.$executeRaw`
      UPDATE "barber_ia_wallet_tx" SET "balanceAfterCents" = ${Number(abonado[0].balanceCents)}
       WHERE "id" = ${txId}`;
    return true;
  });
}

/** Centavos reservados por llamadas en curso (las caducadas no cuentan). */
async function reservadoVivo(rootId: string, db: Db = prisma): Promise<number> {
  const rows = await db.$queryRaw<Array<{ s: bigint | number | null }>>`
    SELECT COALESCE(SUM("amountCents"), 0) AS "s" FROM "barber_ia_holds"
     WHERE "barbershopId" = ${rootId} AND "expiresAt" > now()`;
  return Number(rows[0]?.s ?? 0) || 0;
}

/* ── Tope diario (el de hoy, por sede) ────────────────────────────────── */

/**
 * El mismo tope que aplica bot.ts (aiDailyCapMxn sobre barber_bot_usage del
 * día en la zona de la sede). Se repite aquí solo para dar el motivo; el bot
 * lo sigue comprobando por su cuenta. Sin tablas del bot = sin freno posible
 * = alcanzado (mismo criterio que readSpendMicros en bot.ts).
 */
async function topeDiarioAlcanzado(sedeId: string, timezone: string): Promise<boolean> {
  try {
    const [cfg, uso] = await Promise.all([
      prisma.barberBotSettings.findUnique({ where: { barbershopId: sedeId }, select: { settings: true } }),
      prisma.barberBotUsage.findUnique({
        where: { barbershopId_day: { barbershopId: sedeId, day: barberTodayISO(timezone) } },
        select: { spentMicros: true },
      }),
    ]);
    const cap = Math.max(0, Number(normalizeBotSettings(cfg?.settings ?? {}).aiDailyCapMxn) || 0) * MICROS_PER_MXN;
    const gastado = uso ? Number(uso.spentMicros) || 0 : 0;
    return cap <= 0 || gastado >= cap;
  } catch {
    return true;
  }
}

/* ═══════════════════════ CONTRATO CON EL MOTOR ═══════════════════════ */

/**
 * ¿Puede la IA libre gastar ahora en esta barbería? Barato y sin reservar:
 * es el filtro antes de preparar la llamada; la puerta de verdad es
 * `reservarIaBarber`. Nunca lanza: ante un error de base devuelve
 * { ok: false, motivo: "sin_saldo" } (frena de más, nunca de menos).
 */
export async function barberIaDisponible(
  barbershopId: string,
): Promise<{ ok: boolean; motivo?: "sin_saldo" | "apagada" | "tope_diario" | "sin_sql" }> {
  if (!(await saldoIaListo())) return { ok: true, motivo: "sin_sql" };
  try {
    const raiz = await resolverRaizIa(barbershopId);
    if (!raiz) return { ok: false, motivo: "apagada" };
    const w = await asegurarMonederoIa(raiz);
    if (!w) return { ok: false, motivo: "sin_saldo" };
    const [reservado, tope] = await Promise.all([reservadoVivo(raiz.rootId), topeDiarioAlcanzado(raiz.sedeId, raiz.timezone)]);
    const d = decidirDisponible({ monedero: w, reservadoCents: reservado, topeAlcanzado: tope });
    return d.motivo ? { ok: d.ok, motivo: d.motivo } : { ok: d.ok };
  } catch (e) {
    console.error("[barber/saldo-ia] barberIaDisponible falló; se frena la IA:", e instanceof Error ? e.message : e);
    return { ok: false, motivo: "sin_saldo" };
  }
}

/** Una reserva de saldo en curso. `id: null` = sin SQL (no se reservó nada). */
export interface ReservaIaBarber {
  id: string | null;
  rootId: string;
  amountCents: number;
}

/**
 * La puerta de verdad ANTES de llamar a Claude (la reserva del dental, H6):
 * con la fila del monedero bloqueada (FOR UPDATE) decide si alcanza
 * `costoEstimadoMxn` además de lo que ya reservaron otras llamadas en curso,
 * y si alcanza lo aparta. 20 mensajes a la vez con saldo para 2 dejan pasar 2.
 *
 * null = no alcanza (el bot hace lo mismo que con `ok: false`).
 * Sin SQL devuelve una reserva vacía (`id: null`): todo como hoy.
 * Hay que soltarla con `liberarReservaIaBarber` en un `finally`, DESPUÉS de
 * `cobrarIaBarber`. Si nadie la suelta caduca sola a los 3 minutos.
 */
export async function reservarIaBarber(args: {
  barbershopId: string;
  costoEstimadoMxn: number;
  concepto: ConceptoIa;
}): Promise<ReservaIaBarber | null> {
  if (!(await saldoIaListo())) return { id: null, rootId: "", amountCents: 0 };
  const estimado = Math.max(1, mxnACentavos(args.costoEstimadoMxn));
  const concepto = esConceptoIa(args.concepto) ? args.concepto : "bot_respuesta";
  try {
    const raiz = await resolverRaizIa(args.barbershopId);
    if (!raiz) return null;
    const w0 = await asegurarMonederoIa(raiz);
    if (!w0) return null;
    return await prisma.$transaction(async (tx) => {
      // Candado y lectura en DOS sentencias (FOR UPDATE + JOIN ve la foto vieja).
      const w = await leerMonederoIa(raiz.rootId, tx, true);
      if (!w) return null;
      await tx.$executeRaw`DELETE FROM "barber_ia_holds" WHERE "barbershopId" = ${raiz.rootId} AND "expiresAt" <= now()`;
      const reservado = await reservadoVivo(raiz.rootId, tx);
      if (!decidirGasto(w, reservado, estimado).puede) return null;
      const id = randomUUID();
      const vence = new Date(Date.now() + RESERVA_TTL_MS);
      await tx.$executeRaw`
        INSERT INTO "barber_ia_holds" ("id", "barbershopId", "sedeId", "concepto", "amountCents", "expiresAt")
        VALUES (${id}, ${raiz.rootId}, ${raiz.sedeId}, ${concepto}, ${estimado}, ${vence})`;
      return { id, rootId: raiz.rootId, amountCents: estimado };
    });
  } catch (e) {
    console.error("[barber/saldo-ia] no se pudo reservar; se frena la IA:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** Suelta una reserva. Nunca lanza (si falla, caduca sola). */
export async function liberarReservaIaBarber(reserva: ReservaIaBarber | null | undefined): Promise<void> {
  if (!reserva?.id || !reserva.rootId) return;
  try {
    await prisma.$executeRaw`
      DELETE FROM "barber_ia_holds" WHERE "id" = ${reserva.id} AND "barbershopId" = ${reserva.rootId}`;
  } catch (e) {
    console.error("[barber/saldo-ia] no se pudo soltar la reserva; caduca sola:", e instanceof Error ? e.message : e);
  }
}

/**
 * Cobra lo que YA costó una llamada (respuesta con IA o nota de voz).
 *
 *   · Idempotente por `referencia` (por barbería raíz): el mismo mensaje
 *     reintentado no cobra dos veces (índice único parcial + comprobación
 *     bajo el candado).
 *   · El saldo NUNCA queda negativo: se cobra hasta donde alcance y lo que
 *     faltó queda apuntado en metadata.noCobradoCents.
 *   · Sin SQL: no hace nada y devuelve { ok: true } (todo como hoy).
 *   · Nunca lanza: si la base falla devuelve { ok: false } y lo deja en el log
 *     (la respuesta al cliente ya salió; tumbarla no arregla nada).
 */
export async function cobrarIaBarber(args: {
  barbershopId: string;
  costoMxn: number;
  concepto: "bot_respuesta" | "bot_nota_voz";
  referencia: string;
}): Promise<{ ok: boolean; saldoMxn?: number }> {
  if (!(await saldoIaListo())) return { ok: true };
  const costo = mxnACentavos(args.costoMxn);
  const concepto: ConceptoIa = esConceptoIa(args.concepto) ? args.concepto : "bot_respuesta";
  let referencia = limpiarReferencia(args.referencia);
  if (!referencia) {
    referencia = `sin-referencia:${randomUUID()}`;
    console.error("[barber/saldo-ia] cobro sin referencia: no se puede deduplicar", { barbershopId: args.barbershopId });
  }
  try {
    const raiz = await resolverRaizIa(args.barbershopId);
    if (!raiz) return { ok: false };
    if (costo <= 0) {
      const w = await leerMonederoIa(raiz.rootId);
      return w ? { ok: true, saldoMxn: centavosAMxn(w.balanceCents) } : { ok: true };
    }
    await asegurarMonederoIa(raiz);
    const r = await prisma.$transaction(async (tx) => {
      const w = await leerMonederoIa(raiz.rootId, tx, true);
      if (!w) return null;
      const ya = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "barber_ia_wallet_tx"
         WHERE "barbershopId" = ${raiz.rootId} AND "type" = 'CHARGE' AND "reference" = ${referencia}
         LIMIT 1`;
      if (ya.length > 0) return { saldo: w.balanceCents, nuevo: false, w };
      const reparto = repartirCobro(w.balanceCents, costo);
      const metadata = JSON.stringify({ costoCents: costo, noCobradoCents: reparto.noCobradoCents });
      const ins = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO "barber_ia_wallet_tx"
          ("id", "barbershopId", "sedeId", "type", "source", "concepto", "amountCents", "balanceAfterCents", "reference", "metadata")
        VALUES (${randomUUID()}, ${raiz.rootId}, ${raiz.sedeId}, 'CHARGE', 'USAGE', ${concepto},
                ${-reparto.cobradoCents}, ${reparto.saldoDespuesCents}, ${referencia}, ${metadata}::jsonb)
        ON CONFLICT DO NOTHING
        RETURNING "id"`;
      if (ins.length === 0) return { saldo: w.balanceCents, nuevo: false, w };
      await tx.$executeRaw`
        UPDATE "barber_ia_wallets" SET "balanceCents" = ${reparto.saldoDespuesCents}, "updatedAt" = now()
         WHERE "barbershopId" = ${raiz.rootId}`;
      if (reparto.noCobradoCents > 0) {
        console.error("[barber/saldo-ia] COBRO_INCOMPLETO: el saldo no alcanzó", {
          barbershopId: raiz.rootId,
          costoCents: costo,
          noCobradoCents: reparto.noCobradoCents,
        });
      }
      return { saldo: reparto.saldoDespuesCents, nuevo: true, w: { ...w, balanceCents: reparto.saldoDespuesCents } };
    });
    if (!r) return { ok: false };
    if (r.nuevo) void trasCobro(raiz.rootId);
    return { ok: true, saldoMxn: centavosAMxn(r.saldo) };
  } catch (e) {
    console.error("[barber/saldo-ia] no se pudo cobrar:", e instanceof Error ? e.message : e, {
      barbershopId: args.barbershopId,
      referencia,
    });
    return { ok: false };
  }
}

/**
 * Tras un cobro: auto-recarga si quedó bajo el umbral (best-effort, fuera de
 * la transacción). Import perezoso para no cargar Stripe en cada turno.
 */
async function trasCobro(rootId: string): Promise<void> {
  try {
    const mod = await import("@/lib/barber/saldo-ia-recarga");
    await mod.dispararAutoRecargaSiToca(rootId);
  } catch (e) {
    console.error("[barber/saldo-ia] auto-recarga tras cobro falló:", e instanceof Error ? e.message : e);
  }
}

export { decidirDisponible };
export type { ShopRaiz };
