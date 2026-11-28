// ═══════════════════════════════════════════════════════════════════════
// Arnés de las pruebas de DINERO del Saldo IA de barber (ws6-t8).
//
// Un Postgres EN MEMORIA (PGlite) con las tres tablas de barber que el Saldo
// IA lee (barber_shops, barber_bot_settings, barber_bot_usage — solo las
// columnas que usa) y, encima, sql/barber_saldo_ia.sql pegado como lo pega
// Rafael: entero y DOS veces (idempotente). ⛔ Nunca toca una base de verdad.
//
// `prismaDePrueba(pg)` imita lo que saldo-ia.ts usa del cliente de Prisma:
// $queryRaw / $executeRaw (el SQL de verdad, con sus parámetros) y
// $transaction (PGlite las corre de una en una, como el candado FOR UPDATE).
//
// PGlite NO es dependencia del repo: se busca en PGLITE_DIR (carpeta con
// node_modules/@electric-sql/pglite). Sin él, las pruebas que lo usan se
// SALTAN diciéndolo.
// ═══════════════════════════════════════════════════════════════════════
import "./_sin-server-only";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Prisma } from "@prisma/client";
import type { SaldoDb, SaldoSql } from "@/lib/barber/saldo-ia";

process.env.TZ = "UTC";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Pg = any;

/**
 * ws6-t5 · m9: en CI (o con BARBER_EXIGIR_PGLITE=1) la falta de PGlite es un
 * ERROR, no un salto: 51 pruebas de dinero del Saldo IA salían en verde sin
 * correr. Fuera de CI se siguen saltando diciéndolo (SIN_PGLITE).
 */
export function pgliteObligatorio(env: Record<string, string | undefined> = process.env): boolean {
  const on = (v: string | undefined) => Boolean(v && v !== "0" && v.toLowerCase() !== "false");
  return on(env.CI) || on(env.BARBER_EXIGIR_PGLITE);
}

export async function cargarPGlite(): Promise<null | (new () => Pg)> {
  const dir = process.env.PGLITE_DIR;
  const ruta = dir ? join(dir, "node_modules/@electric-sql/pglite/dist/index.js") : null;
  try {
    const mod = ruta && existsSync(ruta) ? await import(pathToFileURL(ruta).href) : await import("@electric-sql/pglite" as string);
    return mod.PGlite;
  } catch {
    if (pgliteObligatorio()) {
      throw new Error(`${SIN_PGLITE}. En CI (o con BARBER_EXIGIR_PGLITE=1) estas pruebas de dinero NO se saltan.`);
    }
    return null;
  }
}

export const SIN_PGLITE = "Sin PGlite: define PGLITE_DIR=<carpeta con node_modules/@electric-sql/pglite> para correr las pruebas de dinero";

/** Lo mínimo de barber que el Saldo IA lee (mismos nombres y tipos que la base). */
export const DDL_BARBER = `
  CREATE ROLE anon; CREATE ROLE authenticated;
  CREATE TABLE "barber_shops" (
    "id" text PRIMARY KEY, "name" text NOT NULL DEFAULT 'Barbería', "parentId" text, "branchName" text,
    "timezone" text NOT NULL DEFAULT 'America/Mexico_City',
    "subscriptionStatus" text NOT NULL DEFAULT 'pending_payment', "email" text,
    "isActive" boolean NOT NULL DEFAULT true, "plan" text NOT NULL DEFAULT 'PROFESIONAL');
  CREATE TABLE "barber_users" (
    "id" text PRIMARY KEY, "barbershopId" text NOT NULL, "email" text NOT NULL,
    "firstName" text NOT NULL DEFAULT '', "lastName" text NOT NULL DEFAULT '',
    "role" text NOT NULL DEFAULT 'OWNER', "isActive" boolean NOT NULL DEFAULT true);
  CREATE TABLE "barber_bot_settings" ("barbershopId" text PRIMARY KEY, "settings" jsonb NOT NULL DEFAULT '{}');
  CREATE TABLE "barber_bot_usage" (
    "barbershopId" text NOT NULL, "day" text NOT NULL, "spentMicros" bigint NOT NULL DEFAULT 0,
    "turns" integer NOT NULL DEFAULT 0, PRIMARY KEY ("barbershopId", "day"));
`;

export const SQL_SALDO = readFileSync(join(__dirname, "../../../../sql/barber_saldo_ia.sql"), "utf8");

function aSql(query: TemplateStringsArray | Prisma.Sql, values: unknown[]): Prisma.Sql {
  // Un TemplateStringsArray es un arreglo; un Prisma.Sql ya armado, no.
  return Array.isArray(query) ? Prisma.sql(query as TemplateStringsArray, ...values) : (query as Prisma.Sql);
}

function envolver(pg: Pg): SaldoSql {
  return {
    $queryRaw: (async (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
      const s = aSql(query, values);
      const r = await pg.query(s.text, s.values);
      return r.rows;
    }) as SaldoSql["$queryRaw"],
    $executeRaw: (async (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
      const s = aSql(query, values);
      const r = await pg.query(s.text, s.values);
      return r.affectedRows ?? 0;
    }) as SaldoSql["$executeRaw"],
  };
}

/** El «cliente de Prisma» de la prueba, sobre PGlite. */
export function prismaDePrueba(pg: Pg): SaldoDb {
  const base = envolver(pg);
  return {
    ...base,
    $transaction: <T>(fn: (tx: SaldoSql) => Promise<T>) => pg.transaction((tx: Pg) => fn(envolver(tx))) as Promise<T>,
  };
}

/**
 * Base nueva: barber mínimo y, si `conSql`, sql/barber_saldo_ia.sql pegado
 * DOS veces, cada una en su transacción (como el SQL Editor de Supabase).
 */
export async function baseNueva(PGlite: new () => Pg, conSql = true): Promise<{ pg: Pg; db: SaldoDb }> {
  const pg = new PGlite();
  await pg.exec(DDL_BARBER);
  if (conSql) {
    await pg.exec(`BEGIN;\n${SQL_SALDO}\nCOMMIT;`);
    await pg.exec(`BEGIN;\n${SQL_SALDO}\nCOMMIT;`);
  }
  return { pg, db: prismaDePrueba(pg) };
}

export async function sembrarShop(
  pg: Pg,
  s: { id: string; parentId?: string | null; status?: string; timezone?: string },
): Promise<void> {
  await pg.query(
    `INSERT INTO "barber_shops" ("id", "parentId", "subscriptionStatus", "timezone") VALUES ($1, $2, $3, $4)`,
    [s.id, s.parentId ?? null, s.status ?? "active", s.timezone ?? "America/Mexico_City"],
  );
}

export async function saldoDe(pg: Pg, rootId: string): Promise<number | null> {
  const r = await pg.query(`SELECT "balanceCents" FROM "barber_ia_wallets" WHERE "barbershopId" = $1`, [rootId]);
  return r.rows[0] ? Number(r.rows[0].balanceCents) : null;
}

export async function asientos(pg: Pg, rootId: string, tipo?: string): Promise<Array<Record<string, unknown>>> {
  const r = tipo
    ? await pg.query(`SELECT * FROM "barber_ia_wallet_tx" WHERE "barbershopId" = $1 AND "type" = $2 ORDER BY "createdAt"`, [rootId, tipo])
    : await pg.query(`SELECT * FROM "barber_ia_wallet_tx" WHERE "barbershopId" = $1 ORDER BY "createdAt"`, [rootId]);
  return r.rows;
}

/** El libro mayor cuadra: saldo = suma de asientos. */
export async function cuadra(pg: Pg, rootId: string): Promise<boolean> {
  const s = await saldoDe(pg, rootId);
  const r = await pg.query(`SELECT COALESCE(SUM("amountCents"), 0)::int AS s FROM "barber_ia_wallet_tx" WHERE "barbershopId" = $1`, [rootId]);
  return s === Number(r.rows[0].s);
}
