// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — RESERVA EN GRUPO, lectura/escritura (idea 12, ws6-t8).
// La aritmética vive en ./grupo-core.
//
// Las tablas nacen en sql/barber_reserva_grupo.sql, que Rafael pega a mano.
// El cliente de Prisma NO las conoce: SQL crudo, y TODO degrada: sin las
// tablas, gruposReady() = false, la reserva no ofrece grupos y las lecturas
// devuelven vacío.
//
// Tenant: toda consulta filtra por "barbershopId" (de la sesión o del slug).
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import { randomUUID } from "crypto";
import type { BarberAppointmentStatus } from "@/lib/barber/types";
import type { ModoGrupo } from "@/lib/barber/grupo-core";

export type GrupoDb = {
  $queryRaw: <T = unknown>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<T>;
  $executeRaw: (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<number>;
};

let seen = false;

/** ¿Ya se pegó sql/barber_reserva_grupo.sql? (las dos tablas). Nunca lanza. */
export async function gruposReady(db: Pick<GrupoDb, "$queryRaw">): Promise<boolean> {
  if (seen) return true;
  try {
    const rows = await db.$queryRaw<Array<{ ok: boolean }>>`
      SELECT (to_regclass('public.barber_appointment_groups') IS NOT NULL
          AND to_regclass('public.barber_appointment_group_items') IS NOT NULL) AS "ok"
    `;
    const ok = rows[0]?.ok === true;
    if (ok) seen = true;
    return ok;
  } catch {
    return false;
  }
}

/** Solo para las pruebas. */
export function resetGruposReadyCache(): void {
  seen = false;
}

/** Liga las citas del grupo. items[0] = la de quien reservó. */
export async function crearGrupoTx(
  tx: Pick<GrupoDb, "$executeRaw">,
  args: { barbershopId: string; mode: ModoGrupo; appointmentIds: string[] },
): Promise<string> {
  const id = randomUUID();
  await tx.$executeRaw`
    INSERT INTO "barber_appointment_groups" ("id", "barbershopId", "mode", "size")
    VALUES (${id}, ${args.barbershopId}, ${args.mode}, ${args.appointmentIds.length}::int)
  `;
  for (let i = 0; i < args.appointmentIds.length; i++) {
    await tx.$executeRaw`
      INSERT INTO "barber_appointment_group_items" ("appointmentId", "groupId", "barbershopId", "position")
      VALUES (${args.appointmentIds[i]}, ${id}, ${args.barbershopId}, ${i}::int)
    `;
  }
  return id;
}

export interface PiezaDeGrupo {
  appointmentId: string;
  position: number;
  clientName: string | null;
  barberId: string | null;
  barberName: string | null;
  startAt: string;
  status: BarberAppointmentStatus;
}

export interface GrupoDeCita {
  id: string;
  mode: ModoGrupo;
  items: PiezaDeGrupo[];
}

type FilaPieza = {
  groupId: string;
  mode: ModoGrupo;
  appointmentId: string;
  position: number;
  clientName: string | null;
  barberId: string | null;
  barberName: string | null;
  startAt: Date;
  status: BarberAppointmentStatus;
};

function aPieza(r: FilaPieza): PiezaDeGrupo {
  return {
    appointmentId: r.appointmentId,
    position: Number(r.position),
    clientName: r.clientName,
    barberId: r.barberId,
    barberName: r.barberName,
    startAt: new Date(r.startAt).toISOString(),
    status: r.status,
  };
}

/**
 * Los grupos a los que pertenecen estas citas (todas sus piezas), de las
 * sedes dadas. Mapa groupId → grupo. Sin sedes o sin citas: vacío.
 */
export async function gruposDeCitas(
  db: Pick<GrupoDb, "$queryRaw">,
  barbershopIds: string[],
  appointmentIds: string[],
): Promise<Map<string, GrupoDeCita>> {
  const out = new Map<string, GrupoDeCita>();
  if (barbershopIds.length === 0 || appointmentIds.length === 0) return out;
  if (!(await gruposReady(db))) return out;
  const rows = await db.$queryRaw<FilaPieza[]>`
    SELECT g."id" AS "groupId", g."mode", i."appointmentId", i."position",
           a."clientName", a."barberId", COALESCE(b."nickname", b."name") AS "barberName",
           a."startAt", a."status"::text AS "status"
    FROM "barber_appointment_group_items" i
    JOIN "barber_appointment_groups" g ON g."id" = i."groupId" AND g."barbershopId" = i."barbershopId"
    JOIN "barber_appointments" a ON a."id" = i."appointmentId" AND a."barbershopId" = i."barbershopId"
    LEFT JOIN "barber_barbers" b ON b."id" = a."barberId"
    WHERE i."barbershopId" = ANY(${barbershopIds}::text[])
      AND i."groupId" IN (
        SELECT x."groupId" FROM "barber_appointment_group_items" x
        WHERE x."appointmentId" = ANY(${appointmentIds}::text[])
          AND x."barbershopId" = ANY(${barbershopIds}::text[])
      )
    ORDER BY i."groupId", i."position"
  `;
  for (const r of rows) {
    const g = out.get(r.groupId) ?? { id: r.groupId, mode: r.mode, items: [] };
    g.items.push(aPieza(r));
    out.set(r.groupId, g);
  }
  return out;
}

/** El grupo de UNA cita (o null). */
export async function grupoDeCita(
  db: Pick<GrupoDb, "$queryRaw">,
  barbershopId: string,
  appointmentId: string,
): Promise<GrupoDeCita | null> {
  const m = await gruposDeCitas(db, [barbershopId], [appointmentId]);
  return Array.from(m.values())[0] ?? null;
}

/**
 * Quien reservó canceló SU cita (p. ej. desde «Mi cuenta»): las de sus
 * acompañantes, que no tienen cuenta ni teléfono, se cancelan con ella. Solo
 * si la cita es la CABEZA del grupo (position 0) y solo las que siguen vivas.
 * Devuelve los ids cancelados. Sin la tabla, no hace nada.
 */
export async function cancelarAcompanantes(
  db: Pick<GrupoDb, "$queryRaw" | "$executeRaw">,
  barbershopId: string,
  headAppointmentId: string,
): Promise<string[]> {
  if (!barbershopId || !headAppointmentId) return [];
  if (!(await gruposReady(db))) return [];
  const rows = await db.$queryRaw<Array<{ appointmentId: string }>>`
    UPDATE "barber_appointments" a
    SET "status" = 'CANCELLED', "updatedAt" = now()
    FROM "barber_appointment_group_items" i
    WHERE a."id" = i."appointmentId"
      AND a."barbershopId" = ${barbershopId}
      AND i."barbershopId" = ${barbershopId}
      AND i."position" > 0
      AND a."status"::text IN ('PENDING', 'CONFIRMED')
      AND i."groupId" = (
        SELECT h."groupId" FROM "barber_appointment_group_items" h
        WHERE h."appointmentId" = ${headAppointmentId} AND h."barbershopId" = ${barbershopId} AND h."position" = 0
      )
    RETURNING a."id" AS "appointmentId"
  `;
  return rows.map((r) => r.appointmentId);
}

/** groupId de cada cita que va en un grupo, para buscar rápido. */
export function indicePorCita(grupos: Map<string, GrupoDeCita>): Map<string, GrupoDeCita> {
  const out = new Map<string, GrupoDeCita>();
  for (const g of Array.from(grupos.values())) for (const p of g.items) out.set(p.appointmentId, g);
  return out;
}
