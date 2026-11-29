// ═══════════════════════════════════════════════════════════════════════
// Comisiones: la base de PRODUCTOS por barbero, solo para enseñarla
// (m11 de REPORTE-ws6-t1-uso).
//
// La columna «Base» decía $300 con comisión $110 (50 % de $200 en servicios
// + 10 % de $100 en productos) y la cuenta no se entendía. La base de
// productos ya está CONGELADA en cada entrada de comisión al cobrar
// ("productBase", sql/barber_comision_productos.sql); aquí solo se suma, con
// el MISMO filtro que la «comisión de productos» que ya enseña la pantalla
// (sumProductCommission). No calcula nada ni cambia ningún total: la base de
// servicios es la base de la fila menos esta.
//
// Sin el SQL pegado devuelve un mapa vacío y la pantalla queda como hoy.
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { productCommissionReady } from "@/lib/barber/comision-productos";

type Db = Pick<typeof prisma, "$queryRaw">;

/** Σ base de productos por barbero en el periodo (solo barberos que la tienen). */
export async function basesDeProductos(
  args: { barbershopId: string; periodKey: string; barberIds: string[] },
  db: Db = prisma,
): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  if (args.barberIds.length === 0) return out;
  try {
    if (!(await productCommissionReady(db as never))) return out;
    const rows = await db.$queryRaw<Array<{ barberId: string; base: Prisma.Decimal | string | number }>>`
      SELECT "barberId", SUM("productBase") AS "base" FROM "barber_commission_entries"
       WHERE "barbershopId" = ${args.barbershopId} AND "periodKey" = ${args.periodKey}
         AND "barberId" = ANY(${args.barberIds}::text[]) AND "productBase" IS NOT NULL
       GROUP BY "barberId"
    `;
    for (const r of rows) out[r.barberId] = Number(new Prisma.Decimal(r.base).toFixed(2));
  } catch (e) {
    // Solo es para enseñar: si falla, la pantalla queda como hoy (una sola base).
    console.warn("[barber comisiones] no se pudo leer la base de productos:", (e as Error)?.message ?? e);
  }
  return out;
}

export { partirBase } from "@/lib/barber/comisiones-bases-core";
