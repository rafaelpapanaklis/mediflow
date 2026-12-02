// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — MOVIMIENTOS DE CAJA, lectura/escritura (ws6-t1).
//
// La tabla "barber_cash_movements" y las columnas "countedBreakdown" /
// "leftForNext" de "barber_cash_sessions" nacen en
// sql/barber_caja_completa.sql, que Rafael pega a mano. El cliente de Prisma
// NO las conoce (no se regenera): todo va en SQL crudo, y TODO degrada: sin
// el SQL, cashMovementsReady() = false, nadie lee ni escribe movimientos y la
// caja se ve y cuadra como antes.
//
// Aislamiento: cada consulta lleva "barbershopId" = la sede de la sesión
// (ctx.barbershopId); un id de otra barbería o sede no existe (404).
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import type { BarberPayoutKind, CashMovementMethod, CashMovementType } from "@/lib/barber/caja-movimientos-core";
import { isSchemaBehindError } from "@/lib/barber/db-errors";
import { cargarFotos, duenoSql } from "@/lib/barber/barberos-eliminados";
import { cerradoSoloSql, inicioDeHoy, lockVigenteShared } from "@/lib/barber/turno-auto";

/** Lo mínimo que se pide de prisma o de una transacción. */
export type MovementsDb = {
  $queryRaw: <T = unknown>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<T>;
  $executeRaw: (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<number>;
};

let seen = false;

/** ¿Ya se pegó sql/barber_caja_completa.sql? (tabla Y columnas). Nunca lanza. */
export async function cashMovementsReady(db: MovementsDb): Promise<boolean> {
  if (seen) return true;
  try {
    // Las dos columnas del turno + la tabla con su columna "settledAt" (que
    // llegó en una segunda versión del archivo: sin ella, como si no estuviera).
    const rows = await db.$queryRaw<Array<{ n: number; t: boolean }>>`
      SELECT
        (SELECT COUNT(*)::int FROM information_schema.columns
          WHERE table_schema = 'public'
            AND ((table_name = 'barber_cash_sessions' AND column_name IN ('countedBreakdown', 'leftForNext'))
              OR (table_name = 'barber_cash_movements' AND column_name = 'settledAt'))) AS "n",
        (to_regclass('public.barber_cash_movements') IS NOT NULL) AS "t"
    `;
    const ok = Number(rows[0]?.n ?? 0) === 3 && rows[0]?.t === true;
    if (ok) seen = true;
    return ok;
  } catch {
    return false;
  }
}

/** Solo para las pruebas: olvida lo visto. */
export function resetCashMovementsReadyCache(): void {
  seen = false;
}

/** Lo que el SQL de caja completa agrega: tabla y columnas. */
const CAJA_SQL_OBJETOS = /barber_cash_movements|countedBreakdown|leftForNext|settledAt/;

/**
 * ¿Este error es porque falta (o se quitó) lo de sql/barber_caja_completa.sql?
 * Si sí, OLVIDA la caché de cashMovementsReady (revisión ws6-t8, N4): sin
 * esto, quitar el SQL dejaba «sí está» pegado en el proceso y todo daba 500
 * hasta reiniciar. El siguiente cashMovementsReady vuelve a mirar la base.
 */
export function forgetIfCajaSqlGone(e: unknown): boolean {
  if (!isSchemaBehindError(e)) return false;
  const msg = e instanceof Error ? e.message : String((e as { message?: unknown } | null)?.message ?? "");
  if (!CAJA_SQL_OBJETOS.test(msg)) return false;
  seen = false;
  return true;
}

/**
 * Corre una LECTURA; si falla porque se quitó el SQL de caja completa, olvida
 * la caché y la corre otra vez (ya sin el SQL: la caja se ve como antes).
 */
export async function retryIfCajaSqlGone<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (forgetIfCajaSqlGone(e)) return fn();
    throw e;
  }
}

// ── DTO ─────────────────────────────────────────────────────────────────

export interface CashMovementRow {
  id: string;
  sessionId: string | null;
  type: CashMovementType;
  method: CashMovementMethod;
  amount: number;
  category: string | null;
  note: string | null;
  barberId: string | null;
  barberName: string | null;
  /**
   * Pago/adelanto de un barbero ELIMINADO (ws6-t1 M1): barberId null y el id
   * de su foto (sql/barber_eliminar_barbero.sql). null/ausente = no lo es.
   */
  deletedBarberId?: string | null;
  /** Su nombre (de su foto); lo llenan loadMovements/findMovement (r2 m2). */
  deletedBarberName?: string | null;
  payoutKind: BarberPayoutKind | null;
  periodKey: string | null;
  /** Hay foto del comprobante (se ve por GET /api/barber/cash-movements/[id]/receipt). */
  hasReceipt: boolean;
  createdAt: string;
  createdByUserId: string;
  createdByName: string;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  /** Adelanto ya descontado en un pago de comisión/sueldo (hora de ese pago). */
  settledAt: string | null;
}

interface RawMovement {
  id: string;
  sessionId: string | null;
  type: string;
  method: string;
  amount: Prisma.Decimal | string | number;
  category: string | null;
  note: string | null;
  barberId: string | null;
  barberName: string | null;
  barberNick: string | null;
  deletedBarberId: string | null;
  payoutKind: string | null;
  periodKey: string | null;
  receiptUrl: string | null;
  createdAt: Date;
  createdByUserId: string;
  cFirst: string | null;
  cLast: string | null;
  voidedAt: Date | null;
  vFirst: string | null;
  vLast: string | null;
  voidReason: string | null;
  settledAt: Date | null;
}

function name(first: string | null, last: string | null): string {
  return `${first ?? ""} ${last ?? ""}`.trim() || "—";
}

function toRow(r: RawMovement): CashMovementRow {
  return {
    id: r.id,
    sessionId: r.sessionId,
    type: r.type as CashMovementType,
    method: r.method as CashMovementMethod,
    amount: new Prisma.Decimal(r.amount).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber(),
    category: r.category,
    note: r.note,
    barberId: r.barberId,
    barberName: r.barberId ? r.barberNick || r.barberName || "—" : null,
    deletedBarberId: r.barberId ? null : r.deletedBarberId ?? null,
    payoutKind: (r.payoutKind as BarberPayoutKind | null) ?? null,
    periodKey: r.periodKey,
    hasReceipt: Boolean(r.receiptUrl),
    createdAt: new Date(r.createdAt).toISOString(),
    createdByUserId: r.createdByUserId,
    createdByName: name(r.cFirst, r.cLast),
    voidedAt: r.voidedAt ? new Date(r.voidedAt).toISOString() : null,
    voidedByName: r.voidedAt ? name(r.vFirst, r.vLast) : null,
    voidReason: r.voidReason,
    settledAt: r.settledAt ? new Date(r.settledAt).toISOString() : null,
  };
}

const SELECT_MOVEMENT = Prisma.sql`
  SELECT m."id", m."sessionId", m."type", m."method", m."amount", m."category", m."note",
         m."barberId", b."name" AS "barberName", b."nickname" AS "barberNick",
         -- ws6-t1 M1: la columna puede no existir todavía (sql/barber_eliminar_barbero.sql);
         -- leída del JSON de la fila, sin ella sale NULL en vez de tronar.
         (to_jsonb(m) ->> 'deletedBarberId') AS "deletedBarberId",
         m."payoutKind", m."periodKey", m."receiptUrl", m."createdAt", m."createdByUserId",
         cu."firstName" AS "cFirst", cu."lastName" AS "cLast",
         m."voidedAt", vu."firstName" AS "vFirst", vu."lastName" AS "vLast", m."voidReason", m."settledAt"
  FROM "barber_cash_movements" m
  LEFT JOIN "barber_barbers" b ON b."id" = m."barberId"
  LEFT JOIN "barber_users" cu ON cu."id" = m."createdByUserId"
  LEFT JOIN "barber_users" vu ON vu."id" = m."voidedByUserId"
`;

export interface MovementFilter {
  barbershopId: string;
  /** Movimientos de estos turnos. */
  sessionIds?: string[];
  /** Rango [from, to) por fecha de registro (todos los turnos y los de fuera de caja). */
  from?: Date;
  to?: Date;
  type?: CashMovementType;
  category?: string;
  limit?: number;
}

/** Movimientos de una barbería (siempre filtrados por "barbershopId"), en orden de hora. */
export async function loadMovements(db: MovementsDb, f: MovementFilter): Promise<CashMovementRow[]> {
  if (!f.barbershopId) return [];
  const conds: Prisma.Sql[] = [Prisma.sql`m."barbershopId" = ${f.barbershopId}`];
  if (f.sessionIds) {
    if (f.sessionIds.length === 0) return [];
    conds.push(Prisma.sql`m."sessionId" = ANY(${f.sessionIds}::text[])`);
  }
  if (f.from) conds.push(Prisma.sql`m."createdAt" >= ${f.from}`);
  if (f.to) conds.push(Prisma.sql`m."createdAt" < ${f.to}`);
  if (f.type) conds.push(Prisma.sql`m."type" = ${f.type}`);
  if (f.category) conds.push(Prisma.sql`m."category" = ${f.category}`);
  const limit = Math.min(Math.max(f.limit ?? 2000, 1), 5000);
  const rows = await db.$queryRaw<RawMovement[]>`
    ${SELECT_MOVEMENT}
    WHERE ${Prisma.join(conds, " AND ")}
    ORDER BY m."createdAt" ASC, m."id" ASC
    LIMIT ${limit}
  `;
  return nombrarEliminados(db, f.barbershopId, rows.map(toRow));
}

/**
 * ws6-t1 r2 m2: a los movimientos de un barbero ELIMINADO les pone el nombre
 * de su foto. Solo consulta si hay alguno (y la foto existe: sql de M1).
 */
async function nombrarEliminados<R extends CashMovementRow>(db: MovementsDb, barbershopId: string, rows: R[]): Promise<R[]> {
  const ids = Array.from(new Set(rows.map((r) => r.deletedBarberId).filter((x): x is string => !!x)));
  if (ids.length === 0) return rows;
  const nombres = new Map((await cargarFotos(db, [barbershopId], ids)).map((f) => [f.id, f.nickname || f.name]));
  for (const r of rows) if (r.deletedBarberId) r.deletedBarberName = nombres.get(r.deletedBarberId) ?? null;
  return rows;
}

/** Un movimiento de ESTA barbería (null si no existe o es de otra). */
export async function findMovement(db: MovementsDb, barbershopId: string, id: string): Promise<(CashMovementRow & { receiptPath: string | null }) | null> {
  if (!barbershopId || !id) return null;
  const rows = await db.$queryRaw<RawMovement[]>`
    ${SELECT_MOVEMENT}
    WHERE m."id" = ${id} AND m."barbershopId" = ${barbershopId}
  `;
  const r = rows[0];
  if (!r) return null;
  const [row] = await nombrarEliminados(db, barbershopId, [toRow(r)]);
  return { ...row, receiptPath: r.receiptUrl };
}

// ── Columnas nuevas del turno ───────────────────────────────────────────

export interface SessionExtras {
  countedBreakdown: Record<string, number> | null;
  leftForNext: number | null;
}

/** Conteo por denominación y fondo dejado de cada turno (solo los que tienen algo). */
export async function loadSessionExtras(db: MovementsDb, barbershopId: string, sessionIds: string[]): Promise<Map<string, SessionExtras>> {
  const out = new Map<string, SessionExtras>();
  if (!barbershopId || sessionIds.length === 0) return out;
  const rows = await db.$queryRaw<Array<{ id: string; countedBreakdown: unknown; leftForNext: Prisma.Decimal | string | number | null }>>`
    SELECT "id", "countedBreakdown", "leftForNext" FROM "barber_cash_sessions"
    WHERE "barbershopId" = ${barbershopId} AND "id" = ANY(${sessionIds}::text[])
  `;
  for (const r of rows) {
    const breakdown =
      r.countedBreakdown && typeof r.countedBreakdown === "object" && !Array.isArray(r.countedBreakdown)
        ? (r.countedBreakdown as Record<string, number>)
        : null;
    out.set(r.id, {
      countedBreakdown: breakdown,
      leftForNext: r.leftForNext === null ? null : new Prisma.Decimal(r.leftForNext).toNumber(),
    });
  }
  return out;
}

// ── Escritura de bajo nivel (sin permisos: las reglas viven en caja-movimientos.ts) ──

/**
 * El turno ABIERTO de la barbería, bloqueado FOR SHARE dentro de la
 * transacción: dos gastos a la vez entran los dos, pero el cierre (que toma
 * FOR UPDATE) espera a que terminen y un gasto que llega después del cierre
 * ya no encuentra turno abierto. null = no hay caja abierta. Un turno
 * AUTOMÁTICO de otro día no cuenta (turno-auto.ts): el dinero de hoy no entra
 * al corte de ayer.
 */
export async function lockOpenSessionShared(
  db: MovementsDb,
  barbershopId: string,
  now: Date = new Date(),
  /** Zona de la barbería; sin pasarla se lee de la base. */
  tz?: string | null,
): Promise<{ id: string } | null> {
  if (!barbershopId) return null;
  return lockVigenteShared(db, barbershopId, await inicioDeHoy(db, barbershopId, now, tz));
}

/** ¿Este turno de ESTA barbería sigue abierto? (FOR SHARE: el cierre espera). */
export async function lockSessionIfOpen(db: MovementsDb, barbershopId: string, sessionId: string): Promise<boolean> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "barber_cash_sessions"
    WHERE "id" = ${sessionId} AND "barbershopId" = ${barbershopId} AND "closedAt" IS NULL
    FOR SHARE
  `;
  return rows.length > 0;
}

export interface NewMovement {
  id: string;
  barbershopId: string;
  sessionId: string | null;
  type: CashMovementType;
  method: CashMovementMethod;
  /** Ya validado (> 0, 2 decimales). */
  amount: Prisma.Decimal;
  category: string | null;
  note: string | null;
  barberId: string | null;
  /**
   * ws6-t1 M1: pago a un barbero ELIMINADO (barberId null): el id de su foto.
   * Solo con sql/barber_eliminar_barbero.sql pegado (lo comprueba quien llama).
   */
  deletedBarberId?: string | null;
  payoutKind: BarberPayoutKind | null;
  periodKey: string | null;
  receiptUrl: string | null;
  createdByUserId: string;
  createdAt: Date;
}

export async function insertMovement(db: MovementsDb, m: NewMovement): Promise<void> {
  if (m.deletedBarberId) {
    await db.$executeRaw`
      INSERT INTO "barber_cash_movements"
        ("id", "barbershopId", "sessionId", "type", "method", "amount", "category", "note",
         "barberId", "deletedBarberId", "payoutKind", "periodKey", "receiptUrl", "createdByUserId", "createdAt")
      VALUES (${m.id}, ${m.barbershopId}, ${m.sessionId}, ${m.type}, ${m.method}, ${m.amount.toFixed(2)}::numeric,
              ${m.category}, ${m.note}, NULL, ${m.deletedBarberId}, ${m.payoutKind}, ${m.periodKey}, ${m.receiptUrl},
              ${m.createdByUserId}, ${m.createdAt})
    `;
    return;
  }
  await db.$executeRaw`
    INSERT INTO "barber_cash_movements"
      ("id", "barbershopId", "sessionId", "type", "method", "amount", "category", "note",
       "barberId", "payoutKind", "periodKey", "receiptUrl", "createdByUserId", "createdAt")
    VALUES (${m.id}, ${m.barbershopId}, ${m.sessionId}, ${m.type}, ${m.method}, ${m.amount.toFixed(2)}::numeric,
            ${m.category}, ${m.note}, ${m.barberId}, ${m.payoutKind}, ${m.periodKey}, ${m.receiptUrl},
            ${m.createdByUserId}, ${m.createdAt})
  `;
}

/** Anula (nunca borra). 0 = ya estaba anulado o no es de esta barbería. */
export async function markMovementVoided(
  db: MovementsDb,
  p: { barbershopId: string; id: string; userId: string; reason: string | null; now: Date },
): Promise<number> {
  return db.$executeRaw`
    UPDATE "barber_cash_movements"
    SET "voidedAt" = ${p.now}, "voidedByUserId" = ${p.userId}, "voidReason" = ${p.reason}
    WHERE "id" = ${p.id} AND "barbershopId" = ${p.barbershopId} AND "voidedAt" IS NULL AND "settledAt" IS NULL
  `;
}

export interface AdvanceRow {
  id: string;
  barberId: string;
  amount: Prisma.Decimal;
  /** null = todavía se resta del siguiente pago del periodo. */
  settledAt: Date | null;
}

/** Adelantos/vales VIVOS (no anulados) de un periodo de Comisiones («YYYY-MM»). */
export async function loadAdvances(
  db: MovementsDb,
  p: {
    barbershopId: string;
    barberIds: string[] | null;
    periodKey: string;
    /**
     * ws6-t1 M1: además, los de estos barberos ELIMINADOS (barberId null,
     * "deletedBarberId" = su foto), con barberId = el id de la foto. Solo con
     * sql/barber_eliminar_barbero.sql pegado (lo comprueba quien llama).
     */
    deletedIds?: string[];
  },
): Promise<AdvanceRow[]> {
  if (!p.barbershopId) return [];
  const eliminados = p.deletedIds ?? [];
  if (p.barberIds && p.barberIds.length === 0 && eliminados.length === 0) return [];
  type Fila = { id: string; barberId: string; amount: Prisma.Decimal | string | number; settledAt: Date | null; createdAt: Date };
  const rows: Fila[] = [];
  if (!p.barberIds || p.barberIds.length > 0) {
    const byBarber = p.barberIds ? Prisma.sql`AND "barberId" = ANY(${p.barberIds}::text[])` : Prisma.sql`AND "barberId" IS NOT NULL`;
    rows.push(
      ...(await db.$queryRaw<Fila[]>`
        SELECT "id", "barberId", "amount", "settledAt", "createdAt" FROM "barber_cash_movements"
        WHERE "barbershopId" = ${p.barbershopId} AND "type" = 'BARBER_PAYOUT' AND "payoutKind" = 'ADVANCE'
          AND "periodKey" = ${p.periodKey} AND "voidedAt" IS NULL ${byBarber}
        ORDER BY "createdAt" ASC
      `),
    );
  }
  if (eliminados.length > 0) {
    rows.push(
      ...(await db.$queryRaw<Fila[]>`
        SELECT "id", "deletedBarberId" AS "barberId", "amount", "settledAt", "createdAt" FROM "barber_cash_movements"
        WHERE "barbershopId" = ${p.barbershopId} AND "type" = 'BARBER_PAYOUT' AND "payoutKind" = 'ADVANCE'
          AND "periodKey" = ${p.periodKey} AND "voidedAt" IS NULL
          AND "barberId" IS NULL AND "deletedBarberId" = ANY(${eliminados}::text[])
        ORDER BY "createdAt" ASC
      `),
    );
  }
  return rows.map((r) => ({ id: r.id, barberId: r.barberId, amount: new Prisma.Decimal(r.amount), settledAt: r.settledAt ? new Date(r.settledAt) : null }));
}

/** Marca como descontados en el pago de las `at` estos adelantos (solo los vivos y sin descontar). */
export async function settleAdvances(db: MovementsDb, p: { barbershopId: string; ids: string[]; at: Date }): Promise<number> {
  if (p.ids.length === 0) return 0;
  return db.$executeRaw`
    UPDATE "barber_cash_movements" SET "settledAt" = ${p.at}
    WHERE "barbershopId" = ${p.barbershopId} AND "id" = ANY(${p.ids}::text[])
      AND "voidedAt" IS NULL AND "settledAt" IS NULL
  `;
}

/** Deshace el descuento de los adelantos de un pago (al anular ese pago). */
export async function unsettleAdvances(
  db: MovementsDb,
  /** deleted: barberId es el id de la FOTO de un barbero eliminado (ws6-t1 M1). */
  p: { barbershopId: string; barberId: string; periodKey: string; at: Date; deleted?: boolean },
): Promise<number> {
  return db.$executeRaw`
    UPDATE "barber_cash_movements" SET "settledAt" = NULL
    WHERE "barbershopId" = ${p.barbershopId} AND ${duenoSql(p.barberId, p.deleted === true)} AND "periodKey" = ${p.periodKey}
      AND "type" = 'BARBER_PAYOUT' AND "payoutKind" = 'ADVANCE' AND "settledAt" = ${p.at}
  `;
}

/**
 * Lo mismo para un barbero ELIMINADO (ws6-t1, r1 m1): sus adelantos quedaron
 * con barberId null. Mismo periodo y misma hora del pago que se anula.
 */
export async function unsettleAdvancesOfDeletedBarber(
  db: MovementsDb,
  p: { barbershopId: string; periodKey: string; at: Date },
): Promise<number> {
  return db.$executeRaw`
    UPDATE "barber_cash_movements" SET "settledAt" = NULL
    WHERE "barbershopId" = ${p.barbershopId} AND "barberId" IS NULL AND "periodKey" = ${p.periodKey}
      AND "type" = 'BARBER_PAYOUT' AND "payoutKind" = 'ADVANCE' AND "settledAt" = ${p.at}
  `;
}

/**
 * El fondo que se dejó en el ÚLTIMO corte de la barbería (para sugerirlo al
 * abrir). Un turno que el sistema cerró solo no es un corte: nadie contó ni
 * dejó fondo, así que no borra el del último corte de verdad.
 */
export async function lastLeftForNext(db: MovementsDb, barbershopId: string): Promise<number | null> {
  if (!barbershopId) return null;
  const rows = await db.$queryRaw<Array<{ leftForNext: Prisma.Decimal | string | number | null }>>`
    SELECT "leftForNext" FROM "barber_cash_sessions"
    WHERE "barbershopId" = ${barbershopId} AND "closedAt" IS NOT NULL
      AND NOT ${cerradoSoloSql()}
    ORDER BY "closedAt" DESC LIMIT 1
  `;
  const v = rows[0]?.leftForNext;
  return v === null || v === undefined ? null : new Prisma.Decimal(v).toNumber();
}
