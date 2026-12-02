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
import { AUTO_CLOSED_NOTE, AUTO_OPENED_NOTE } from "@/lib/barber/turno-auto-core";
import { DEFAULT_BARBER_TZ, startOfDayInTz } from "@/lib/barber/zona-core";

/** Instante → `timestamp` sin zona en UTC, como guarda Prisma. */
function utcTs(d: Date): Prisma.Sql {
  return Prisma.sql`timezone('UTC', ${d.toISOString()}::timestamptz)`;
}

/**
 * 00:00 de hoy en la zona de la barbería. Se calcula AQUÍ y viaja como instante:
 * la base nunca necesita conocer la zona (con una que Postgres no tiene, cobrar
 * tronaba), y SQL y JS usan la misma regla. Una zona inservible cae a la zona
 * por defecto. Quien no tiene la zona a mano la deja sin pasar y se lee.
 */
export async function inicioDeHoy(db: MovementsDb, barbershopId: string, now: Date, tz?: string | null): Promise<Date> {
  let zona = tz;
  if (zona === undefined) {
    const rows = await db.$queryRaw<Array<{ timezone: string | null }>>`SELECT "timezone" FROM "barber_shops" WHERE "id" = ${barbershopId}`;
    zona = rows[0]?.timezone ?? null;
  }
  return startOfDayInTz(now, zona || DEFAULT_BARBER_TZ);
}

/**
 * Condición SQL «es un automático de otro día» sobre la fila `alias` de
 * barber_cash_sessions. Nunca da NULL (la nota de un turno a mano suele serlo).
 */
export function autoDeOtroDiaSql(inicioDia: Date, alias = "barber_cash_sessions"): Prisma.Sql {
  const a = Prisma.raw(`"${alias}"`);
  return Prisma.sql`(COALESCE(${a}."notes", '') LIKE ${`${AUTO_OPENED_NOTE}%`} AND ${a}."openedAt" < ${utcTs(inicioDia)})`;
}

/** Condición SQL «lo cerró el sistema solo, sin contar» (gemela de isAutoClosedSession). Nunca da NULL. */
export function cerradoSoloSql(alias = "barber_cash_sessions"): Prisma.Sql {
  const a = Prisma.raw(`"${alias}"`);
  return Prisma.sql`(${a}."countedAmount" IS NULL AND COALESCE(${a}."notes", '') LIKE ${`%${AUTO_CLOSED_NOTE}%`})`;
}

/** El turno vigente, FOR SHARE (ver cash-movements.ts · lockOpenSessionShared). */
export async function lockVigenteShared(db: MovementsDb, barbershopId: string, inicioDia: Date): Promise<{ id: string } | null> {
  if (!barbershopId) return null;
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "barber_cash_sessions"
    WHERE "barbershopId" = ${barbershopId} AND "closedAt" IS NULL
      AND NOT ${autoDeOtroDiaSql(inicioDia)}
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
export async function lockAutoDeOtroDia(db: MovementsDb, barbershopId: string, inicioDia: Date): Promise<string | null> {
  if (!barbershopId) return null;
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "barber_cash_sessions"
    WHERE "barbershopId" = ${barbershopId} AND "closedAt" IS NULL
      AND ${autoDeOtroDiaSql(inicioDia)}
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
