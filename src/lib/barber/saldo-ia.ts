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
//   tarifaRespuestaMxn / tarifaNotaVozMxn → la tarifa del dental (copiada).
//
// SIN EL SQL (sql/barber_saldo_ia.sql sin pegar) TODO FUNCIONA COMO HOY:
// barberIaDisponible da { ok: true, motivo: "sin_sql" }, cobrar y reservar
// no hacen nada, y el tope diario (aiDailyCapMxn) lo sigue aplicando el bot.
// Todo es SQL crudo: el cliente de Prisma no conoce estas tablas (no se
// corre prisma generate en esta rama).
//
// Aislamiento: el barbershopId lo pone quien llama desde el servidor (el bot
// lo saca del número de WhatsApp que recibió el mensaje; el panel, de la
// sesión). Nada de aquí lo acepta del navegador. Un id vacío corta ANTES de
// consultar.
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { BARBER_ACTIVE_SUBSCRIPTION_STATUSES } from "@/lib/barber/plan-shared";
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
} from "@/lib/barber/saldo-ia-core";

export type { ConceptoIa, MotivoIa } from "@/lib/barber/saldo-ia-core";
/** El mismo tipo con el nombre que usaba el archivo TEMPORAL de feat/barber-bot-motor (para que la unión compile). */
export type { MotivoIa as BarberIaMotivo } from "@/lib/barber/saldo-ia-core";
export {
  tarifaRespuestaMxn,
  tarifaNotaVozMxn,
  tarifaRespuestaCentavos,
  tarifaNotaVozCentavos,
} from "@/lib/barber/saldo-ia-core";

/* ── Base (inyectable en pruebas) ─────────────────────────────────────── */

export type SaldoSql = {
  $queryRaw: <T = unknown>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<T> | Promise<T>;
  $executeRaw: (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<number> | Promise<number>;
};
export type SaldoDb = SaldoSql & {
  $transaction: <T>(fn: (tx: SaldoSql) => Promise<T>) => Promise<T>;
};

let baseDePrueba: SaldoDb | null = null;

/** La base que usa todo el Saldo IA (Prisma de verdad, o la de la prueba). */
export function baseSaldoIa(): SaldoDb {
  return baseDePrueba ?? (prisma as unknown as SaldoDb);
}

/** Solo pruebas: cambia la base (PGlite) y olvida el sondeo. */
export function __usarBaseSaldoIa(db: SaldoDb | null): void {
  baseDePrueba = db;
  G.__barberSaldoIaSondeo = undefined;
}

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

export async function saldoIaListo(): Promise<boolean> {
  return (await sondearSaldoIa()) === "si";
}

/**
 * «si» / «no» (tablas sin pegar) / «error» (la base no contestó). El error
 * NO se guarda como «no»: si se guardara, durante un minuto la IA saldría
 * gratis («sin_sql») en todo el proceso. El bot, ante «error», FRENA.
 */
export async function sondearSaldoIa(): Promise<"si" | "no" | "error"> {
  const s = G.__barberSaldoIaSondeo;
  if (s?.listo) return "si";
  if (s && Date.now() - s.at < SONDEO_NO_MS) return "no";
  try {
    const rows = await baseSaldoIa().$queryRaw<Array<{ n: number }>>`
      SELECT ((to_regclass('public.barber_ia_wallets') IS NOT NULL)::int
            + (to_regclass('public.barber_ia_wallet_tx') IS NOT NULL)::int
            + (to_regclass('public.barber_ia_holds') IS NOT NULL)::int
            + (to_regclass('public.barber_ia_topups') IS NOT NULL)::int) AS "n"`;
    const listo = Number(rows[0]?.n) === SALDO_IA_TABLAS.length;
    G.__barberSaldoIaSondeo = { listo, at: Date.now() };
    return listo ? "si" : "no";
  } catch (e) {
    console.error("[barber/saldo-ia] no se pudo sondear las tablas:", e instanceof Error ? e.message : e);
    return "error";
  }
}

/* ── Raíz ─────────────────────────────────────────────────────────────── */

export interface ShopRaiz {
  /** La sede que pidió (de donde sale el mensaje). */
  sedeId: string;
  /** Dueña del monedero: la matriz (parentId null). */
  rootId: string;
  rootActiva: boolean;
  timezone: string;
}

type FilaShop = { id: string; parentId: string | null; timezone: string | null; subscriptionStatus: string | null };

async function leerShop(id: string, db: SaldoSql): Promise<FilaShop | null> {
  const rows = await db.$queryRaw<FilaShop[]>`
    SELECT "id", "parentId", "timezone", "subscriptionStatus" FROM "barber_shops" WHERE "id" = ${id}`;
  return rows[0] ?? null;
}

const activa = (s: FilaShop) => s.subscriptionStatus !== null && BARBER_ACTIVE_SUBSCRIPTION_STATUSES.has(s.subscriptionStatus);

export async function resolverRaizIa(barbershopId: string): Promise<ShopRaiz | null> {
  const id = typeof barbershopId === "string" ? barbershopId.trim() : "";
  if (!id) return null;
  const db = baseSaldoIa();
  const shop = await leerShop(id, db);
  if (!shop) return null;
  const tz = shop.timezone || "America/Mexico_City";
  if (!shop.parentId) return { sedeId: shop.id, rootId: shop.id, rootActiva: activa(shop), timezone: tz };
  const root = await leerShop(shop.parentId, db);
  // Sede huérfana (la matriz ya no existe): es su propia raíz.
  if (!root) return { sedeId: shop.id, rootId: shop.id, rootActiva: activa(shop), timezone: tz };
  return { sedeId: shop.id, rootId: root.id, rootActiva: activa(root), timezone: tz };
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

const fecha = (v: unknown): Date | null => (v instanceof Date ? v : v ? new Date(String(v)) : null);

export function filaAMonedero(r: Record<string, unknown>): MonederoIa {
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
    lowBalanceNotifiedAt: fecha(r.lowBalanceNotifiedAt),
    giftGrantedAt: fecha(r.giftGrantedAt),
    autoRechargeFailures: Number(r.autoRechargeFailures) || 0,
    autoRechargeLastAttemptAt: fecha(r.autoRechargeLastAttemptAt),
    autoRechargeLastError: (r.autoRechargeLastError as string | null) ?? null,
    createdAt: fecha(r.createdAt) ?? new Date(0),
    updatedAt: fecha(r.updatedAt) ?? new Date(0),
  };
}

export async function leerMonederoIa(rootId: string, db: SaldoSql = baseSaldoIa(), paraActualizar = false): Promise<MonederoIa | null> {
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
 */
export async function asegurarMonederoIa(raiz: Pick<ShopRaiz, "rootId" | "rootActiva">): Promise<MonederoIa | null> {
  const rootId = raiz.rootId;
  if (!rootId) return null;
  const db = baseSaldoIa();
  // Primero se LEE (lo normal: ya existe, sin escribir nada en cada mensaje);
  // solo si no existe se inserta. El INSERT sigue con ON CONFLICT DO NOTHING
  // por si dos mensajes llegan a la vez: el regalo y sus candados no cambian.
  let w = await leerMonederoIa(rootId, db);
  if (!w) {
    await db.$executeRaw`
      INSERT INTO "barber_ia_wallets" ("barbershopId") VALUES (${rootId})
      ON CONFLICT ("barbershopId") DO NOTHING`;
    w = await leerMonederoIa(rootId, db);
  }
  if (w && !w.giftGrantedAt && raiz.rootActiva) {
    await darRegaloInicial(rootId);
    w = await leerMonederoIa(rootId, db);
  }
  return w;
}

/**
 * Abona el regalo si nunca se dio. Devuelve true si lo abonó ESTA llamada.
 *
 * Tres candados contra el regalo doble, de fuera hacia dentro:
 *   1. "giftGrantedAt" IS NULL en el UPDATE que lo marca (solo uno gana);
 *   2. la bitácora tiene un índice ÚNICO parcial (barbershopId) WHERE
 *      type = 'GIFT': aunque alguien borre y recree el monedero, el segundo
 *      INSERT choca y NO se abona;
 *   3. el abono va en la MISMA sentencia que el INSERT (CTE): si el INSERT no
 *      devolvió fila, el UPDATE del saldo no toca nada.
 */
export async function darRegaloInicial(rootId: string): Promise<boolean> {
  if (!rootId) return false;
  return baseSaldoIa().$transaction(async (tx) => {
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
export async function reservadoVivo(rootId: string, db: SaldoSql = baseSaldoIa()): Promise<number> {
  const rows = await db.$queryRaw<Array<{ s: bigint | number | string | null }>>`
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
    const db = baseSaldoIa();
    const dia = barberTodayISO(timezone);
    const cfg = await db.$queryRaw<Array<{ settings: unknown }>>`
      SELECT "settings" FROM "barber_bot_settings" WHERE "barbershopId" = ${sedeId}`;
    const uso = await db.$queryRaw<Array<{ spentMicros: bigint | number | string }>>`
      SELECT "spentMicros" FROM "barber_bot_usage" WHERE "barbershopId" = ${sedeId} AND "day" = ${dia}`;
    const cap = Math.max(0, Number(normalizeBotSettings(cfg[0]?.settings ?? {}).aiDailyCapMxn) || 0) * MICROS_PER_MXN;
    const gastado = uso[0] ? Number(uso[0].spentMicros) || 0 : 0;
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
  const sondeo = await sondearSaldoIa();
  if (sondeo === "no") return { ok: true, motivo: "sin_sql" };
  if (sondeo === "error") return { ok: false, motivo: "sin_saldo" };
  try {
    const raiz = await resolverRaizIa(barbershopId);
    if (!raiz) return { ok: false, motivo: "apagada" };
    const w = await asegurarMonederoIa(raiz);
    if (!w) return { ok: false, motivo: "sin_saldo" };
    const reservado = await reservadoVivo(raiz.rootId);
    const tope = await topeDiarioAlcanzado(raiz.sedeId, raiz.timezone);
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
  const sondeo = await sondearSaldoIa();
  if (sondeo === "no") return { id: null, rootId: "", amountCents: 0 };
  if (sondeo === "error") return null;
  const estimado = Math.max(1, mxnACentavos(args.costoEstimadoMxn));
  const concepto = esConceptoIa(args.concepto) ? args.concepto : "bot_respuesta";
  try {
    const raiz = await resolverRaizIa(args.barbershopId);
    if (!raiz) return null;
    const w0 = await asegurarMonederoIa(raiz);
    if (!w0) return null;
    return await baseSaldoIa().$transaction(async (tx) => {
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
    await baseSaldoIa().$executeRaw`
      DELETE FROM "barber_ia_holds" WHERE "id" = ${reserva.id} AND "barbershopId" = ${reserva.rootId}`;
  } catch (e) {
    console.error("[barber/saldo-ia] no se pudo soltar la reserva; caduca sola:", e instanceof Error ? e.message : e);
  }
}

/**
 * Cobra lo que YA costó una llamada (respuesta con IA o nota de voz).
 *
 *   · Idempotente por `referencia` (por barbería raíz): el mismo mensaje
 *     reintentado no cobra dos veces (comprobación bajo el candado + índice
 *     único parcial en la base).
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
  const sondeo = await sondearSaldoIa();
  if (sondeo === "no") return { ok: true };
  if (sondeo === "error") return { ok: false };
  const costo = mxnACentavos(args.costoMxn);
  const concepto: ConceptoIa = esConceptoIa(args.concepto) ? args.concepto : "bot_respuesta";
  let ref = limpiarReferencia(args.referencia);
  if (!ref) {
    ref = `sin-referencia:${randomUUID()}`;
    console.error("[barber/saldo-ia] cobro sin referencia: no se puede deduplicar", { barbershopId: args.barbershopId });
  }
  // El concepto va DENTRO del candado: la transcripción de una nota de voz y
  // la respuesta a ese mismo mensaje (mismo wamid) son dos cobros distintos.
  const referencia = `${concepto}:${ref}`.slice(0, 200);
  try {
    const raiz = await resolverRaizIa(args.barbershopId);
    if (!raiz) return { ok: false };
    if (costo <= 0) {
      const w = await leerMonederoIa(raiz.rootId);
      return w ? { ok: true, saldoMxn: centavosAMxn(w.balanceCents) } : { ok: true };
    }
    await asegurarMonederoIa(raiz);
    const r = await baseSaldoIa().$transaction(async (tx) => {
      const w = await leerMonederoIa(raiz.rootId, tx, true);
      if (!w) return null;
      const ya = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "barber_ia_wallet_tx"
         WHERE "barbershopId" = ${raiz.rootId} AND "type" = 'CHARGE' AND "reference" = ${referencia}
         LIMIT 1`;
      if (ya.length > 0) return { saldo: w.balanceCents, nuevo: false };
      const reparto = repartirCobro(w.balanceCents, costo);
      const metadata = JSON.stringify({ costoCents: costo, noCobradoCents: reparto.noCobradoCents });
      const ins = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO "barber_ia_wallet_tx"
          ("id", "barbershopId", "sedeId", "type", "source", "concepto", "amountCents", "balanceAfterCents", "reference", "metadata")
        VALUES (${randomUUID()}, ${raiz.rootId}, ${raiz.sedeId}, 'CHARGE', 'USAGE', ${concepto},
                ${-reparto.cobradoCents}, ${reparto.saldoDespuesCents}, ${referencia}, ${metadata}::jsonb)
        ON CONFLICT DO NOTHING
        RETURNING "id"`;
      if (ins.length === 0) return { saldo: w.balanceCents, nuevo: false };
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
      return { saldo: reparto.saldoDespuesCents, nuevo: true };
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

/** Solo pruebas: qué hacer tras un cobro (por omisión, la auto-recarga). */
let ganchoTrasCobro: ((rootId: string) => Promise<void>) | null = null;
export function __ganchoTrasCobroSaldoIa(fn: ((rootId: string) => Promise<void>) | null): void {
  ganchoTrasCobro = fn;
}

/**
 * Tras un cobro: auto-recarga si quedó bajo el umbral (best-effort, fuera de
 * la transacción). Import perezoso para no cargar Stripe en cada turno.
 */
async function trasCobro(rootId: string): Promise<void> {
  try {
    if (ganchoTrasCobro) return await ganchoTrasCobro(rootId);
    const mod = await import("@/lib/barber/saldo-ia-recarga");
    await mod.dispararAutoRecargaSiToca(rootId);
  } catch (e) {
    console.error("[barber/saldo-ia] auto-recarga tras cobro falló:", e instanceof Error ? e.message : e);
  }
}

/* ═══════════════════════ ABONOS (todas las vías) ═══════════════════════ */

export type FuenteAbono = "STRIPE" | "MERCADOPAGO" | "SPEI" | "ADMIN";

/**
 * ABONA una recarga pagada. Es el ÚNICO camino por el que entra dinero
 * (Stripe por checkout, auto-recarga, confirmación al volver; Mercado Pago;
 * SPEI confirmado; ajuste a favor del admin), e IDEMPOTENTE por
 * (fuente, referencia): referencia = payment_intent de Stripe, id del pago de
 * Mercado Pago, id del aviso SPEI. Dos entregas del mismo pago —el webhook
 * repetido, el webhook y la vuelta del navegador, el cobro inline y el
 * webhook— abonan UNA vez:
 *   · bajo el candado del monedero (FOR UPDATE) se mira si ya existe el
 *     asiento TOPUP con esa referencia;
 *   · el INSERT lleva ON CONFLICT DO NOTHING contra el índice único parcial
 *     (source, reference) WHERE type = 'TOPUP', y el saldo solo se toca si
 *     el INSERT devolvió fila.
 * Con `topupId`, la recarga en curso pasa a PAID en la misma transacción
 * (solo si es de esa barbería).
 */
export async function abonarSaldoIa(args: {
  rootId: string;
  cents: number;
  fuente: FuenteAbono;
  referencia: string;
  topupId?: string | null;
  metadata?: Record<string, unknown>;
  createdByUserId?: string | null;
  /**
   * SPEI y Mercado Pago: la recarga TIENE que seguir PENDING. Se reclama
   * (PENDING → PAID) en la misma transacción antes de abonar; un aviso SPEI
   * que el admin ya rechazó (CANCELED) no se abona aunque «confirmar» y
   * «rechazar» lleguen a la vez.
   */
  exigirPendiente?: boolean;
}): Promise<{ abonado: boolean; saldoCents?: number }> {
  const cents = Math.floor(Number(args.cents));
  const referencia = limpiarReferencia(args.referencia);
  if (!args.rootId || !Number.isFinite(cents) || cents <= 0 || !referencia) return { abonado: false };
  if (args.exigirPendiente && !args.topupId) return { abonado: false };
  if (!(await saldoIaListo())) throw new Error("Saldo IA sin activar (falta sql/barber_saldo_ia.sql)");
  const db = baseSaldoIa();
  await db.$executeRaw`
    INSERT INTO "barber_ia_wallets" ("barbershopId") VALUES (${args.rootId})
    ON CONFLICT ("barbershopId") DO NOTHING`;
  const tipo = args.fuente === "ADMIN" ? "ADJUST" : "TOPUP";
  return db.$transaction(async (tx) => {
    const w = await leerMonederoIa(args.rootId, tx, true);
    if (!w) return { abonado: false };
    if (args.exigirPendiente) {
      const reclamada = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE "barber_ia_topups"
           SET "status" = 'PAID', "paidAt" = now(), "paymentRef" = ${referencia}, "updatedAt" = now()
         WHERE "id" = ${args.topupId ?? ""} AND "barbershopId" = ${args.rootId} AND "status" = 'PENDING'
        RETURNING "id"`;
      if (reclamada.length === 0) return { abonado: false, saldoCents: w.balanceCents };
    }
    const ya = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "barber_ia_wallet_tx"
       WHERE "type" = ${tipo} AND "source" = ${args.fuente} AND "reference" = ${referencia}
         AND (${tipo} = 'TOPUP' OR "barbershopId" = ${args.rootId})
       LIMIT 1`;
    if (ya.length > 0) return { abonado: false, saldoCents: w.balanceCents };
    const despues = w.balanceCents + cents;
    const metadata = JSON.stringify(args.metadata ?? {});
    const ins = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "barber_ia_wallet_tx"
        ("id", "barbershopId", "sedeId", "type", "source", "amountCents", "balanceAfterCents", "reference", "metadata", "createdByUserId")
      VALUES (${randomUUID()}, ${args.rootId}, ${args.rootId}, ${tipo}, ${args.fuente}, ${cents}, ${despues},
              ${referencia}, ${metadata}::jsonb, ${args.createdByUserId ?? null})
      ON CONFLICT DO NOTHING
      RETURNING "id"`;
    if (ins.length === 0) return { abonado: false, saldoCents: w.balanceCents };
    // Con dinero nuevo: se rearma la auto-recarga y, si ya no está bajo, el aviso.
    await tx.$executeRaw`
      UPDATE "barber_ia_wallets"
         SET "balanceCents" = ${despues},
             "autoRechargeFailures" = 0,
             "autoRechargeLastError" = NULL,
             "lowBalanceNotifiedAt" = CASE WHEN ${despues} >= "lowBalanceCents" THEN NULL ELSE "lowBalanceNotifiedAt" END,
             "updatedAt" = now()
       WHERE "barbershopId" = ${args.rootId}`;
    if (args.topupId) {
      await tx.$executeRaw`
        UPDATE "barber_ia_topups"
           SET "status" = 'PAID', "paidAt" = now(), "paymentRef" = ${referencia}, "updatedAt" = now()
         WHERE "id" = ${args.topupId} AND "barbershopId" = ${args.rootId} AND "status" <> 'PAID'`;
    }
    return { abonado: true, saldoCents: despues };
  });
}

/**
 * Descuento a mano del admin (ajuste negativo). Nunca deja el saldo bajo 0:
 * si piden quitar más de lo que hay, se rechaza (no se recorta en silencio).
 * Idempotente por `referencia` (la clave del formulario).
 */
export async function descontarSaldoIa(args: {
  rootId: string;
  cents: number;
  referencia: string;
  metadata?: Record<string, unknown>;
  createdByUserId?: string | null;
}): Promise<{ ok: boolean; motivo?: "insuficiente" | "repetido" | "invalido"; saldoCents?: number }> {
  const cents = Math.floor(Number(args.cents));
  const referencia = limpiarReferencia(args.referencia);
  if (!args.rootId || !Number.isFinite(cents) || cents <= 0 || !referencia) return { ok: false, motivo: "invalido" };
  if (!(await saldoIaListo())) throw new Error("Saldo IA sin activar (falta sql/barber_saldo_ia.sql)");
  return baseSaldoIa().$transaction(async (tx) => {
    const w = await leerMonederoIa(args.rootId, tx, true);
    if (!w) return { ok: false, motivo: "insuficiente" as const };
    if (w.balanceCents < cents) return { ok: false, motivo: "insuficiente" as const, saldoCents: w.balanceCents };
    const despues = w.balanceCents - cents;
    const ins = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "barber_ia_wallet_tx"
        ("id", "barbershopId", "sedeId", "type", "source", "amountCents", "balanceAfterCents", "reference", "metadata", "createdByUserId")
      VALUES (${randomUUID()}, ${args.rootId}, ${args.rootId}, 'ADJUST', 'ADMIN', ${-cents}, ${despues},
              ${referencia}, ${JSON.stringify(args.metadata ?? {})}::jsonb, ${args.createdByUserId ?? null})
      ON CONFLICT DO NOTHING
      RETURNING "id"`;
    if (ins.length === 0) return { ok: false, motivo: "repetido" as const, saldoCents: w.balanceCents };
    await tx.$executeRaw`
      UPDATE "barber_ia_wallets" SET "balanceCents" = ${despues}, "updatedAt" = now()
       WHERE "barbershopId" = ${args.rootId}`;
    return { ok: true, saldoCents: despues };
  });
}
