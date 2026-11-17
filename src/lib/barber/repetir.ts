// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — CITAS QUE SE REPITEN, lectura/escritura (idea 11,
// ws6-t8). La aritmética vive en ./repetir-core.
//
// Las tablas nacen en sql/barber_citas_repetidas.sql, que Rafael pega a mano.
// El cliente de Prisma NO las conoce: SQL crudo, y TODO degrada: sin las
// tablas, seriesReady() = false y nadie lee ni escribe.
//
// Tenant: toda consulta filtra por "barbershopId" (de la sesión).
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import { randomUUID } from "crypto";
import type { BarberAppointmentStatus } from "@/lib/barber/types";

export type SerieDb = {
  $queryRaw: <T = unknown>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<T>;
  $executeRaw: (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<number>;
};

let seen = false;

/** ¿Ya se pegó sql/barber_citas_repetidas.sql? (las dos tablas). Nunca lanza. */
export async function seriesReady(db: Pick<SerieDb, "$queryRaw">): Promise<boolean> {
  if (seen) return true;
  try {
    const rows = await db.$queryRaw<Array<{ ok: boolean }>>`
      SELECT (to_regclass('public.barber_appointment_series') IS NOT NULL
          AND to_regclass('public.barber_appointment_series_items') IS NOT NULL) AS "ok"
    `;
    const ok = rows[0]?.ok === true;
    if (ok) seen = true;
    return ok;
  } catch {
    return false;
  }
}

/** Solo para las pruebas. */
export function resetSeriesReadyCache(): void {
  seen = false;
}

export interface SerieDeCita {
  id: string;
  everyWeeks: number;
  timesRequested: number;
  items: {
    appointmentId: string;
    position: number;
    startAt: string;
    status: BarberAppointmentStatus;
  }[];
}

/** La serie a la que pertenece una cita de ESTA barbería, o null. */
export async function serieDeCita(
  db: Pick<SerieDb, "$queryRaw">,
  barbershopId: string,
  appointmentId: string,
): Promise<SerieDeCita | null> {
  if (!barbershopId || !appointmentId) return null;
  const head = await db.$queryRaw<Array<{ id: string; everyWeeks: number; timesRequested: number }>>`
    SELECT s."id", s."everyWeeks", s."timesRequested"
    FROM "barber_appointment_series_items" i
    JOIN "barber_appointment_series" s ON s."id" = i."seriesId" AND s."barbershopId" = ${barbershopId}
    WHERE i."appointmentId" = ${appointmentId} AND i."barbershopId" = ${barbershopId}
    LIMIT 1
  `;
  const s = head[0];
  if (!s) return null;
  const items = await db.$queryRaw<
    Array<{ appointmentId: string; position: number; startAt: Date; status: BarberAppointmentStatus }>
  >`
    SELECT i."appointmentId", i."position", a."startAt", a."status"::text AS "status"
    FROM "barber_appointment_series_items" i
    JOIN "barber_appointments" a ON a."id" = i."appointmentId" AND a."barbershopId" = ${barbershopId}
    WHERE i."seriesId" = ${s.id} AND i."barbershopId" = ${barbershopId}
    ORDER BY a."startAt" ASC
  `;
  return {
    id: s.id,
    everyWeeks: Number(s.everyWeeks),
    timesRequested: Number(s.timesRequested),
    items: items.map((r) => ({
      appointmentId: r.appointmentId,
      position: Number(r.position),
      startAt: new Date(r.startAt).toISOString(),
      status: r.status,
    })),
  };
}

/** Crea la serie y anota la cita de origen como position 0. Devuelve su id. */
export async function crearSerieTx(
  tx: SerieDb,
  args: { barbershopId: string; originId: string; everyWeeks: number; times: number; userId: string | null },
): Promise<string> {
  const id = randomUUID();
  await tx.$executeRaw`
    INSERT INTO "barber_appointment_series" ("id", "barbershopId", "everyWeeks", "timesRequested", "createdByUserId")
    VALUES (${id}, ${args.barbershopId}, ${args.everyWeeks}::int, ${args.times}::int, ${args.userId})
  `;
  await anotarPiezaTx(tx, { seriesId: id, barbershopId: args.barbershopId, appointmentId: args.originId, position: 0 });
  return id;
}

/** Anota una cita en la serie. */
export async function anotarPiezaTx(
  tx: Pick<SerieDb, "$executeRaw">,
  args: { seriesId: string; barbershopId: string; appointmentId: string; position: number },
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "barber_appointment_series_items" ("appointmentId", "seriesId", "barbershopId", "position")
    VALUES (${args.appointmentId}, ${args.seriesId}, ${args.barbershopId}, ${args.position}::int)
  `;
}
