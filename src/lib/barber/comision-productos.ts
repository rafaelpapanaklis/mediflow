// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — COMISIÓN POR PRODUCTO, lectura/escritura (ws6-t5 ·
// idea 25, 17-nov-2026).
//
// "barber_barbers"."productCommissionPct" y el desglose de productos de
// "barber_commission_entries" ("productBase", "productPct", "productAmount")
// nacen en sql/barber_comision_productos.sql, que Rafael pega a mano. El
// cliente de Prisma NO los conoce (no se regenera): todo va en SQL crudo y
// TODO degrada: sin el SQL, productCommissionReady() = false, nadie lee ni
// escribe y la comisión se calcula como hoy.
//
// El cálculo NO vive aquí: es computeCommissionSplit (commissions.ts, el
// motor). Este archivo no importa commissions.ts (evita el ciclo).
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";

/** Lo mínimo que se pide de prisma o de una transacción. */
export type ProductCommissionDb = {
  $queryRaw: <T = unknown>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<T>;
  $executeRaw: (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<number>;
};

let seen = false;

/** ¿Ya se pegó sql/barber_comision_productos.sql? (las 4 columnas). Nunca lanza. */
export async function productCommissionReady(db: ProductCommissionDb): Promise<boolean> {
  if (seen) return true;
  try {
    const rows = await db.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS "n" FROM information_schema.columns
       WHERE table_schema = 'public'
         AND ((table_name = 'barber_barbers' AND column_name = 'productCommissionPct')
           OR (table_name = 'barber_commission_entries' AND column_name IN ('productBase', 'productPct', 'productAmount')))
    `;
    const ok = Number(rows[0]?.n ?? 0) === 4;
    if (ok) seen = true;
    return ok;
  } catch {
    return false;
  }
}

/** Solo para las pruebas: olvida lo visto. */
export function resetProductCommissionReadyCache(): void {
  seen = false;
}

export { parseProductPctInput, type ProductPctInput } from "@/lib/barber/comision-productos-core";

/** % de productos de cada barbero (null = vacío, como hoy). Sin ids, mapa vacío. */
export async function loadProductPcts(db: ProductCommissionDb, barberIds: string[]): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  if (barberIds.length === 0) return out;
  const rows = await db.$queryRaw<Array<{ id: string; pct: Prisma.Decimal | string | number | null }>>`
    SELECT "id", "productCommissionPct" AS "pct" FROM "barber_barbers" WHERE "id" = ANY(${barberIds}::text[])
  `;
  for (const r of rows) out.set(r.id, r.pct === null ? null : Number(r.pct));
  return out;
}

/** Guarda (o vacía, con null) el % de productos de UN barbero ya validado por su sede. */
export async function saveProductPct(db: ProductCommissionDb, barberId: string, pct: number | null): Promise<void> {
  const v = pct === null ? null : new Prisma.Decimal(pct).toFixed(2);
  await db.$executeRaw`
    UPDATE "barber_barbers" SET "productCommissionPct" = ${v}::numeric WHERE "id" = ${barberId}
  `;
}

/** Escribe el desglose de productos de UNA entrada recién creada (misma transacción del cobro). */
export async function saveEntryProductPart(
  db: ProductCommissionDb,
  entryId: string,
  part: { base: Prisma.Decimal; pct: Prisma.Decimal; amount: Prisma.Decimal },
): Promise<void> {
  await db.$executeRaw`
    UPDATE "barber_commission_entries"
       SET "productBase" = ${part.base.toFixed(2)}::numeric,
           "productPct" = ${part.pct.toFixed(2)}::numeric,
           "productAmount" = ${part.amount.toFixed(2)}::numeric
     WHERE "id" = ${entryId}
  `;
}

/** % de productos CONGELADO en cada entrada (solo las que lo tienen). */
export async function loadEntryProductPcts(db: ProductCommissionDb, entryIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (entryIds.length === 0) return out;
  const rows = await db.$queryRaw<Array<{ id: string; pct: Prisma.Decimal | string | number }>>`
    SELECT "id", "productPct" AS "pct" FROM "barber_commission_entries"
     WHERE "id" = ANY(${entryIds}::text[]) AND "productPct" IS NOT NULL
  `;
  for (const r of rows) out.set(r.id, Number(r.pct));
  return out;
}

/**
 * Σ comisión de PRODUCTOS por barbero en un periodo de Comisiones (ya va
 * DENTRO de Σ amount; esto solo la separa para enseñarla). Solo barberos con
 * alguna entrada que la tenga.
 */
export async function sumProductCommission(
  db: ProductCommissionDb,
  args: { barbershopId: string; periodKey: string; barberIds: string[] },
): Promise<Map<string, Prisma.Decimal>> {
  const out = new Map<string, Prisma.Decimal>();
  if (args.barberIds.length === 0) return out;
  const rows = await db.$queryRaw<Array<{ barberId: string; amount: Prisma.Decimal | string | number }>>`
    SELECT "barberId", SUM("productAmount") AS "amount" FROM "barber_commission_entries"
     WHERE "barbershopId" = ${args.barbershopId} AND "periodKey" = ${args.periodKey}
       AND "barberId" = ANY(${args.barberIds}::text[]) AND "productAmount" IS NOT NULL
     GROUP BY "barberId"
  `;
  for (const r of rows) out.set(r.barberId, new Prisma.Decimal(r.amount));
  return out;
}
