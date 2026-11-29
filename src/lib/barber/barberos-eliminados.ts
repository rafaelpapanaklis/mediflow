// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — lo que queda de un barbero ELIMINADO (ws6-t1, M1 de
// la revisión de ws6-t3, 27-nov-2026).
//
// Rafael: «Guardarlas sin barbero». Al eliminar a un barbero, sus comisiones,
// sueldos pagados y pagos de caja se quedan con su dinero, sin barbero
// ("barberId" NULL), marcados con "deletedBarberId" = el id de su FOTO en
// "barber_deleted_barbers" (sus datos de cobro al eliminarlo). Con eso:
//   · la ganancia de los meses en que trabajó no cambia: la comisión sigue
//     sumando y el sueldo / la renta de silla salen de la foto, de su alta
//     HASTA el día en que se eliminó;
//   · Comisiones y Reportes le ponen un renglón «Barbero eliminado (Beto)»,
//     y su comisión pendiente se puede seguir viendo y marcar pagada.
//
// Todo nace en sql/barber_eliminar_barbero.sql, que Rafael pega a mano. El
// cliente de Prisma NO conoce "deletedBarberId" ni la tabla de fotos: todo va
// en SQL crudo y TODO degrada. Sin el SQL, eliminadosListo() = false, nadie
// lee ni escribe nada de esto y eliminar a un barbero con dinero se niega
// (eliminar-barbero.ts).
//
// Sin "server-only": las pruebas lo importan con tsx.
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import { isSalaryPeriod, addDayKey, dayKeyOf, type BarberSalary } from "@/lib/barber/sueldo-core";
import type { BarberCommissionType } from "@/lib/barber/types";

/** Lo mínimo que se pide de prisma o de una transacción. */
export type EliminadosDb = {
  $queryRaw: <T = unknown>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<T>;
};

let visto = false;
/**
 * r2 M1: un «todavía no» también se recuerda 60 s, para no preguntarle al
 * esquema en cada carga de Inicio/Reportes mientras el SQL no se pega.
 * Qué hace un «no» viejo (r3 n2), hasta 60 s después de pegar el SQL y solo en
 * la instancia que lo guardó: Inicio, Caja, Comisiones y Reportes salen SIN el
 * renglón «Barbero eliminado» (los totales no cambian: el dinero sigue ahí).
 * El borrado NO lo usa: pregunta siempre al esquema ({ fresco: true }).
 */
let noHasta = 0;
const NO_TTL_MS = 60_000;

/**
 * ¿Ya se pegó sql/barber_eliminar_barbero.sql? La tabla de fotos, "barberId"
 * de comisiones que acepta NULL y "deletedBarberId" en comisiones y caja (y en
 * sueldos, si esa tabla existe). Nunca lanza. Una vez visto, no vuelve a
 * preguntar (el SQL no se despega).
 */
export async function eliminadosListo(
  db: EliminadosDb,
  /** fresco: ignora el «no» guardado (la ruta de borrado: decide si se puede eliminar). */
  opts: { fresco?: boolean } = {},
): Promise<boolean> {
  if (visto) return true;
  if (!opts.fresco && Date.now() < noHasta) return false;
  try {
    const rows = await db.$queryRaw<Array<{ foto: boolean; nulo: string | null; marcas: number; sueldos: boolean; sueldoNulo: string | null }>>`
      SELECT
        (to_regclass('public.barber_deleted_barbers') IS NOT NULL) AS "foto",
        (SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public'
           AND table_name = 'barber_commission_entries' AND column_name = 'barberId') AS "nulo",
        (SELECT COUNT(*)::int FROM information_schema.columns WHERE table_schema = 'public'
           AND column_name = 'deletedBarberId'
           AND table_name IN ('barber_commission_entries', 'barber_cash_movements', 'barber_salary_payments')) AS "marcas",
        (to_regclass('public.barber_salary_payments') IS NOT NULL) AS "sueldos",
        (SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public'
           AND table_name = 'barber_salary_payments' AND column_name = 'barberId') AS "sueldoNulo"
    `;
    const r = rows[0];
    if (!r) return false;
    const ok =
      r.foto === true &&
      r.nulo === "YES" &&
      Number(r.marcas) === (r.sueldos ? 3 : 2) &&
      (!r.sueldos || r.sueldoNulo === "YES");
    if (ok) visto = true;
    else noHasta = Date.now() + NO_TTL_MS;
    return ok;
  } catch {
    return false;
  }
}

/** Solo para las pruebas: olvida lo visto. */
export function resetEliminadosListo(): void {
  visto = false;
  noHasta = 0;
}

/** La foto de un barbero eliminado: lo que hace falta para sus números. */
export interface FotoBarbero {
  id: string;
  barbershopId: string;
  name: string;
  nickname: string | null;
  commissionType: BarberCommissionType;
  commissionPct: Prisma.Decimal | null;
  chairRent: Prisma.Decimal | null;
  salary: BarberSalary | null;
  isActive: boolean;
  /** Su alta (createdAt del barbero). */
  hiredAt: Date;
  deletedAt: Date;
}

/**
 * Fotos de los eliminados de estas sedes (opcional: solo estos ids). Sin el
 * SQL pegado, []. Quien llama ya decidió el alcance (sedes de la sesión).
 */
export async function cargarFotos(db: EliminadosDb, barbershopIds: string[], ids?: string[] | null): Promise<FotoBarbero[]> {
  const sedes = Array.from(new Set(barbershopIds.filter(Boolean)));
  if (sedes.length === 0 || (ids && ids.length === 0)) return [];
  if (!(await eliminadosListo(db))) return [];
  const porId = ids ? Prisma.sql`AND "id" = ANY(${ids}::text[])` : Prisma.empty;
  const rows = await db.$queryRaw<
    Array<{
      id: string;
      barbershopId: string;
      name: string;
      nickname: string | null;
      commissionType: string;
      commissionPct: Prisma.Decimal | string | number | null;
      chairRent: Prisma.Decimal | string | number | null;
      salaryAmount: Prisma.Decimal | string | number | null;
      salaryPeriod: string | null;
      isActive: boolean;
      hiredAt: Date;
      deletedAt: Date;
    }>
  >`
    SELECT "id", "barbershopId", "name", "nickname", "commissionType", "commissionPct", "chairRent",
           "salaryAmount", "salaryPeriod", "isActive", "hiredAt", "deletedAt"
    FROM "barber_deleted_barbers"
    WHERE "barbershopId" = ANY(${sedes}::text[]) ${porId}
    ORDER BY "deletedAt" ASC, "id" ASC
  `;
  return rows.map((r) => {
    const amount = r.salaryAmount === null ? null : Number(r.salaryAmount);
    return {
      id: r.id,
      barbershopId: r.barbershopId,
      name: r.name,
      nickname: r.nickname,
      commissionType: r.commissionType as BarberCommissionType,
      commissionPct: r.commissionPct === null ? null : new Prisma.Decimal(r.commissionPct),
      chairRent: r.chairRent === null ? null : new Prisma.Decimal(r.chairRent),
      salary: amount !== null && amount > 0 && isSalaryPeriod(r.salaryPeriod) ? { amount, period: r.salaryPeriod } : null,
      isActive: r.isActive === true,
      hiredAt: new Date(r.hiredAt),
      deletedAt: new Date(r.deletedAt),
    };
  });
}

/**
 * Fin EXCLUSIVO de lo que devenga un eliminado («YYYY-MM-DD», zona de la
 * barbería): el día siguiente al que se eliminó. El día de eliminarlo cuenta
 * entero, como el de su alta.
 */
export function hastaDe(deletedAt: Date, tz: string): string {
  return addDayKey(dayKeyOf(deletedAt, tz), 1);
}

/**
 * «Es de este dueño» en SQL: un barbero vivo ("barberId" = id) o un eliminado
 * ("barberId" IS NULL AND "deletedBarberId" = id). Solo con el SQL pegado se
 * puede pedir lo segundo.
 */
export function duenoSql(id: string, eliminado: boolean, alias?: string): Prisma.Sql {
  const p = alias ? `${alias}.` : "";
  return eliminado
    ? Prisma.sql`${Prisma.raw(`${p}"barberId"`)} IS NULL AND ${Prisma.raw(`${p}"deletedBarberId"`)} = ${id}`
    : Prisma.sql`${Prisma.raw(`${p}"barberId"`)} = ${id}`;
}

/**
 * De qué eliminado es cada ticket SIN barbero (por su entrada de comisión: todo
 * ticket cobrado con barbero tiene una). Sin el SQL, mapa vacío.
 */
export async function eliminadoDeTickets(db: EliminadosDb, barbershopIds: string[], saleIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const sedes = Array.from(new Set(barbershopIds.filter(Boolean)));
  if (sedes.length === 0 || saleIds.length === 0) return out;
  if (!(await eliminadosListo(db))) return out;
  const rows = await db.$queryRaw<Array<{ saleId: string; deletedBarberId: string }>>`
    SELECT DISTINCT ON (e."saleId") e."saleId", e."deletedBarberId"
    FROM "barber_commission_entries" e
    WHERE e."barbershopId" = ANY(${sedes}::text[]) AND e."saleId" = ANY(${saleIds}::text[])
      AND e."barberId" IS NULL AND e."deletedBarberId" IS NOT NULL
    ORDER BY e."saleId", e."createdAt" ASC
  `;
  for (const r of rows) out.set(r.saleId, r.deletedBarberId);
  return out;
}
