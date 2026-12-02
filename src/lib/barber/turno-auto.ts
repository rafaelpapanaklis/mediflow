// ═══════════════════════════════════════════════════════════════════════
// TURNO AUTOMÁTICO de caja (ws6-t2, 2-dic-2026) — SQL de bajo nivel.
//
// VIGENTE = turno abierto que puede recibir dinero ahora:
//   · un turno abierto A MANO: siempre (también el de ayer, como hasta hoy);
//   · uno AUTOMÁTICO: solo el mismo día natural (zona de la barbería) en que
//     se abrió. El automático de ayer no recibe cobros de hoy.
//
// Candados (en este orden, para no trabarse):
//   1. se busca el vigente y se bloquea FOR SHARE (como siempre). El predicado
//      va en el WHERE: el automático viejo NO se bloquea aquí, así dos cobros
//      no acaban esperándose el uno al otro para cerrarlo;
//   2. si no hay, candado de transacción por barbería (los que abren turno se
//      forman), se vuelve a mirar, se cierra el automático viejo y se inserta
//      con ON CONFLICT DO NOTHING (índice barber_cash_sessions_one_open_idx).
// ═══════════════════════════════════════════════════════════════════════
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { MovementsDb } from "@/lib/barber/cash-movements";
import { AUTO_OPENED_NOTE } from "@/lib/barber/turno-auto-core";

// Literal y no import de commissions.ts: commissions → cash-movements → aquí.
const TZ_POR_DEFECTO = "America/Mexico_City";

/** Instante → `timestamp` sin zona en UTC, como guarda Prisma. */
function utcTs(d: Date): Prisma.Sql {
  return Prisma.sql`timezone('UTC', ${d.toISOString()}::timestamptz)`;
}

/**
 * Condición SQL «es un automático de otro día» sobre la fila `alias` de
 * barber_cash_sessions. Nunca da NULL (la nota de un turno a mano suele serlo).
 */
export function autoDeOtroDiaSql(barbershopId: string, now: Date, alias = "barber_cash_sessions"): Prisma.Sql {
  const a = Prisma.raw(`"${alias}"`);
  const tz = Prisma.sql`COALESCE(NULLIF((SELECT sh."timezone" FROM "barber_shops" sh WHERE sh."id" = ${barbershopId}), ''), ${TZ_POR_DEFECTO})`;
  return Prisma.sql`(
    COALESCE(${a}."notes", '') LIKE ${`${AUTO_OPENED_NOTE}%`}
    AND (timezone(${tz}, timezone('UTC', ${a}."openedAt")))::date < (timezone(${tz}, ${now.toISOString()}::timestamptz))::date
  )`;
}

/** El turno vigente, FOR SHARE (ver cash-movements.ts · lockOpenSessionShared). */
export async function lockVigenteShared(db: MovementsDb, barbershopId: string, now: Date): Promise<{ id: string } | null> {
  if (!barbershopId) return null;
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "barber_cash_sessions"
    WHERE "barbershopId" = ${barbershopId} AND "closedAt" IS NULL
      AND NOT ${autoDeOtroDiaSql(barbershopId, now)}
    ORDER BY "openedAt" DESC LIMIT 1
    FOR SHARE
  `;
  return rows[0] ?? null;
}

/** Los que ABREN turno (solo o a mano) en esta barbería se forman; muere con la transacción. */
export async function candadoDeApertura(db: MovementsDb, barbershopId: string): Promise<void> {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dcb:turno:${barbershopId}`}))`;
}

/** Id del automático de otro día que sigue abierto, bloqueado FOR UPDATE. null = no hay. */
export async function lockAutoDeOtroDia(db: MovementsDb, barbershopId: string, now: Date): Promise<string | null> {
  if (!barbershopId) return null;
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "barber_cash_sessions"
    WHERE "barbershopId" = ${barbershopId} AND "closedAt" IS NULL
      AND ${autoDeOtroDiaSql(barbershopId, now)}
    ORDER BY "openedAt" DESC LIMIT 1
    FOR UPDATE
  `;
  return rows[0]?.id ?? null;
}

/** Inserta el turno automático (fondo $0). Si otro ya abrió uno, no hace nada. */
export async function insertarTurnoAuto(db: MovementsDb, p: { barbershopId: string; userId: string; now: Date }): Promise<void> {
  await db.$executeRaw`
    INSERT INTO "barber_cash_sessions"
      ("id", "barbershopId", "openedAt", "openingAmount", "notes", "openedByUserId", "createdAt", "updatedAt")
    VALUES (${randomUUID()}, ${p.barbershopId}, ${utcTs(p.now)}, 0, ${AUTO_OPENED_NOTE}, ${p.userId}, ${utcTs(p.now)}, ${utcTs(p.now)})
    ON CONFLICT DO NOTHING
  `;
}
