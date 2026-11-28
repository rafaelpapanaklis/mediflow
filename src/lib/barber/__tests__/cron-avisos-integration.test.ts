// ws6-t5 · m1 — el candado «un aviso por hora» con la tabla de verdad
// (sql/barber_cron_avisos.sql pegado DOS veces: idempotente) en Postgres local.
//
//   DATABASE_URL=postgresql://…local… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/cron-avisos-integration.test.ts
//
// Sin DATABASE_URL local se SALTA.
import "./_sin-server-only";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { prisma } from "@/lib/prisma";
import { __olvidarAvisosCron, avisarFalloCron, avisoDeSaldoIa } from "../cron-avisos";
import { skip, BASE_LOCAL } from "./_base-local";

const SQL = readFileSync(join(__dirname, "../../../../sql/barber_cron_avisos.sql"), "utf8");
const HORA = new Date(`2031-01-0${1 + (Date.now() % 9)}T0${Date.now() % 10}:00:00.000Z`);

before(async () => {
  if (!BASE_LOCAL) return;
  // Dos veces, como lo pegaría Rafael dos veces.
  // Prisma no corre varias sentencias en una llamada: una por una (el archivo no trae bloques $$).
  const sentencias = SQL.split(/;\s*\n/)
    .map((x) => x.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").trim())
    .filter(Boolean);
  for (let i = 0; i < 2; i++) {
    for (const q of sentencias) await prisma.$executeRawUnsafe(q);
  }
});
after(async () => {
  if (!BASE_LOCAL) return;
  await prisma.$executeRawUnsafe(`DELETE FROM "barber_cron_alerts" WHERE "key" LIKE 'saldo-ia:2031-%'`);
  await prisma.$disconnect();
});

test("el SQL deja la tabla con RLS y cerrada para anon", { skip }, async () => {
  const [v] = await prisma.$queryRaw<Array<{ existe: boolean; rls: boolean; anon: boolean }>>`
    SELECT to_regclass('public.barber_cron_alerts') IS NOT NULL AS "existe",
           (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.barber_cron_alerts'::regclass) AS "rls",
           has_table_privilege('anon', 'public.barber_cron_alerts', 'SELECT') AS "anon"`;
  assert.deepEqual(v, { existe: true, rls: true, anon: false });
});

test("cinco procesos distintos a la vez (sin candado en memoria): UN correo por hora", { skip }, async () => {
  const enviados: string[] = [];
  const rs = await Promise.all(
    [1, 2, 3, 4, 5].map(async () => {
      __olvidarAvisosCron(); // como si cada uno fuera otra instancia de Vercel
      return avisarFalloCron(avisoDeSaldoIa("boom"), { db: prisma as never, enviar: async (m) => void enviados.push(m.subject), ahora: () => HORA });
    }),
  );
  assert.equal(rs.filter(Boolean).length, 1);
  assert.equal(enviados.length, 1);
  const n = await prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS "n" FROM "barber_cron_alerts" WHERE "cron" = 'saldo-ia' AND "key" LIKE 'saldo-ia:2031-%'`;
  assert.equal(n[0].n, 1);
});
