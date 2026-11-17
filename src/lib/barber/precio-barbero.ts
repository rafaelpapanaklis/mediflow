// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — PRECIO Y DURACIÓN POR BARBERO, lectura/escritura
// (idea 9, ws6-t8). La aritmética vive en ./precio-barbero-core.
//
// La tabla "barber_service_barber_prices" nace en sql/barber_precio_barbero.sql,
// que Rafael pega a mano. El cliente de Prisma NO la conoce (no se regenera):
// todo va en SQL crudo, y TODO degrada: sin la tabla, ajustesReady() = false,
// nadie lee ni escribe y cada barbero cobra y tarda lo del servicio (hoy).
//
// Tenant: toda lectura y escritura filtra por "barbershopId", que el llamador
// saca SIEMPRE de la sesión o del slug resuelto en el servidor.
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import { randomUUID } from "crypto";
import {
  AJUSTES_VACIOS,
  indexarAjustes,
  type AjusteBarbero,
  type AjustesPorBarbero,
} from "@/lib/barber/precio-barbero-core";

/** Lo mínimo que se pide de prisma o de una transacción. */
export type AjustesDb = {
  $queryRaw: <T = unknown>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<T>;
  $executeRaw: (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<number>;
};

let seen = false;

/** ¿Ya se pegó sql/barber_precio_barbero.sql? `to_regclass` nunca falla. */
export async function ajustesReady(db: Pick<AjustesDb, "$queryRaw">): Promise<boolean> {
  if (seen) return true;
  try {
    const rows = await db.$queryRaw<Array<{ ok: boolean }>>`
      SELECT to_regclass('public.barber_service_barber_prices') IS NOT NULL AS "ok"
    `;
    const ok = rows[0]?.ok === true;
    if (ok) seen = true;
    return ok;
  } catch {
    return false;
  }
}

/** Solo para las pruebas: olvida lo visto. */
export function resetAjustesReadyCache(): void {
  seen = false;
}

type Fila = {
  serviceId: string;
  barberId: string;
  price: Prisma.Decimal | string | number | null;
  durationMin: number | null;
};

function aAjuste(r: Fila): AjusteBarbero {
  return {
    serviceId: r.serviceId,
    barberId: r.barberId,
    price: r.price === null ? null : Number(r.price),
    durationMin: r.durationMin === null ? null : Number(r.durationMin),
  };
}

/**
 * Los ajustes de UNA barbería (opcionalmente solo de unos servicios y/o
 * barberos). Sin la tabla o sin barbería: lista vacía, nunca lanza por eso.
 */
export async function listarAjustes(
  db: Pick<AjustesDb, "$queryRaw">,
  barbershopId: string,
  filtro: { serviceIds?: string[]; barberIds?: string[] } = {},
): Promise<AjusteBarbero[]> {
  if (!barbershopId) return [];
  if (filtro.serviceIds && filtro.serviceIds.length === 0) return [];
  if (filtro.barberIds && filtro.barberIds.length === 0) return [];
  if (!(await ajustesReady(db))) return [];
  const sids = filtro.serviceIds ?? null;
  const bids = filtro.barberIds ?? null;
  const rows = await db.$queryRaw<Fila[]>`
    SELECT "serviceId", "barberId", "price", "durationMin"
    FROM "barber_service_barber_prices"
    WHERE "barbershopId" = ${barbershopId}
      AND (${sids}::text[] IS NULL OR "serviceId" = ANY(${sids}::text[]))
      AND (${bids}::text[] IS NULL OR "barberId" = ANY(${bids}::text[]))
  `;
  return rows.map(aAjuste);
}

/** Igual, ya indexado para precioConBarbero / duracionConBarbero. */
export async function cargarAjustes(
  db: Pick<AjustesDb, "$queryRaw">,
  barbershopId: string,
  filtro: { serviceIds?: string[]; barberIds?: string[] } = {},
): Promise<AjustesPorBarbero> {
  const rows = await listarAjustes(db, barbershopId, filtro);
  return rows.length ? indexarAjustes(rows) : AJUSTES_VACIOS;
}

/**
 * Reemplaza los ajustes de UN servicio. `filas` ya validadas (leerAjusteEntrada)
 * y con barberos que el llamador comprobó que son de ESTA barbería. Un barbero
 * sin precio ni duración se BORRA. Todo en la transacción que se le pase.
 */
export async function guardarAjustesDeServicio(
  db: AjustesDb,
  args: {
    barbershopId: string;
    serviceId: string;
    userId: string | null;
    filas: { barberId: string; price: number | null; durationMin: number | null }[];
  },
): Promise<void> {
  const { barbershopId, serviceId, userId } = args;
  for (const f of args.filas) {
    if (f.price === null && f.durationMin === null) {
      await db.$executeRaw`
        DELETE FROM "barber_service_barber_prices"
        WHERE "barbershopId" = ${barbershopId} AND "serviceId" = ${serviceId} AND "barberId" = ${f.barberId}
      `;
      continue;
    }
    const price = f.price === null ? null : new Prisma.Decimal(f.price).toFixed(2);
    await db.$executeRaw`
      INSERT INTO "barber_service_barber_prices"
        ("id", "barbershopId", "serviceId", "barberId", "price", "durationMin", "updatedByUserId", "createdAt", "updatedAt")
      VALUES
        (${randomUUID()}, ${barbershopId}, ${serviceId}, ${f.barberId}, ${price}::numeric, ${f.durationMin}::int, ${userId}, now(), now())
      ON CONFLICT ("serviceId", "barberId") DO UPDATE SET
        "price" = EXCLUDED."price",
        "durationMin" = EXCLUDED."durationMin",
        "updatedByUserId" = EXCLUDED."updatedByUserId",
        "updatedAt" = now()
      WHERE "barber_service_barber_prices"."barbershopId" = ${barbershopId}
    `;
  }
}
