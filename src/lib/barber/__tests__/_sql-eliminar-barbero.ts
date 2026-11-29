// ═══════════════════════════════════════════════════════════════════════
// Pegar / despegar sql/barber_eliminar_barbero.sql en la base LOCAL de
// pruebas (ws6-t1 M1). Solo lo usan las pruebas de integración, que ya se
// saltan solas si DATABASE_URL no es 127.0.0.1/localhost (_base-local.ts);
// aquí se vuelve a revisar antes de tocar el esquema.
// ═══════════════════════════════════════════════════════════════════════
import { readFileSync } from "node:fs";
import path from "node:path";
import { isLocalDatabaseUrl } from "./_base-local";
import { resetEliminadosListo } from "../barberos-eliminados";

type Db = { $executeRawUnsafe: (sql: string, ...v: unknown[]) => Promise<number> };

const ARCHIVO = path.resolve(__dirname, "../../../../sql/barber_eliminar_barbero.sql");

function soloLocal(): void {
  if (!isLocalDatabaseUrl(process.env.DATABASE_URL)) throw new Error("solo contra una base local");
}

/** Parte un .sql en sentencias respetando los bloques $$ … $$ (como ajustes-integration). */
export function partirSql(text: string): string[] {
  const sinComentarios = text
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");
  const out: string[] = [];
  let buf = "";
  let tag: string | null = null;
  for (let i = 0; i < sinComentarios.length; i++) {
    const ch = sinComentarios[i];
    if (ch === "$") {
      const m = /^\$[A-Za-z_]*\$/.exec(sinComentarios.slice(i));
      if (m) {
        if (tag === null) tag = m[0];
        else if (tag === m[0]) tag = null;
        buf += m[0];
        i += m[0].length - 1;
        continue;
      }
    }
    if (ch === ";" && tag === null) {
      if (buf.trim()) out.push(buf.trim());
      buf = "";
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

/** Pega el SQL de M1 tal cual lo pegaría Rafael (las veces que se pida: es idempotente). */
export async function pegarSqlEliminar(db: Db, veces = 1, opts: { sinOlvidar?: boolean } = {}): Promise<void> {
  soloLocal();
  const sentencias = partirSql(readFileSync(ARCHIVO, "utf8"));
  for (let v = 0; v < veces; v++) for (const s of sentencias) await db.$executeRawUnsafe(s);
  // sinOlvidar: como otra instancia de Vercel, que guardó el «no» antes de pegarlo (r3 n2).
  if (!opts.sinOlvidar) resetEliminadosListo();
}

/**
 * Deja la base COMO ANTES del SQL de M1 (el «deshacer» de su cabecera). Las
 * filas sin barbero que dejaron otras corridas (base local de pruebas) se
 * borran primero: si no, el SET NOT NULL no pasa.
 */
export async function despegarSqlEliminar(db: Db): Promise<void> {
  soloLocal();
  const pasos = [
    `DELETE FROM "barber_commission_entries" WHERE "barberId" IS NULL`,
    `DO $$ BEGIN IF to_regclass('public.barber_salary_payments') IS NOT NULL THEN DELETE FROM "barber_salary_payments" WHERE "barberId" IS NULL; END IF; END $$`,
    `ALTER TABLE "barber_commission_entries" DROP COLUMN IF EXISTS "deletedBarberId"`,
    `DO $$ BEGIN IF to_regclass('public.barber_salary_payments') IS NOT NULL THEN ALTER TABLE "barber_salary_payments" DROP COLUMN IF EXISTS "deletedBarberId"; END IF; END $$`,
    `ALTER TABLE "barber_cash_movements" DROP COLUMN IF EXISTS "deletedBarberId"`,
    `DROP TABLE IF EXISTS "barber_deleted_barbers"`,
    `DROP INDEX IF EXISTS "barber_commission_entries_sale_idx"`,
    `ALTER TABLE "barber_commission_entries" ALTER COLUMN "barberId" SET NOT NULL`,
    `ALTER TABLE "barber_commission_entries" DROP CONSTRAINT IF EXISTS "barber_commission_entries_barberId_fkey"`,
    `ALTER TABLE "barber_commission_entries" DROP CONSTRAINT IF EXISTS "barber_commission_entries_one_owner_chk"`,
    `ALTER TABLE "barber_commission_entries" ADD CONSTRAINT "barber_commission_entries_barberId_fkey" FOREIGN KEY ("barberId") REFERENCES "barber_barbers"("id") ON DELETE NO ACTION ON UPDATE CASCADE`,
    `DO $$ BEGIN IF to_regclass('public.barber_salary_payments') IS NOT NULL THEN
       ALTER TABLE "barber_salary_payments" ALTER COLUMN "barberId" SET NOT NULL;
       ALTER TABLE "barber_salary_payments" DROP CONSTRAINT IF EXISTS "barber_salary_payments_barber_fkey";
       ALTER TABLE "barber_salary_payments" DROP CONSTRAINT IF EXISTS "barber_salary_payments_one_owner_chk";
       ALTER TABLE "barber_salary_payments" ADD CONSTRAINT "barber_salary_payments_barber_fkey"
         FOREIGN KEY ("barberId") REFERENCES "barber_barbers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
     END IF; END $$`,
    `ALTER TABLE "barber_cash_movements" DROP CONSTRAINT IF EXISTS "barber_cash_movements_one_owner_chk"`,
  ];
  for (const s of pasos) await db.$executeRawUnsafe(s);
  resetEliminadosListo();
}
