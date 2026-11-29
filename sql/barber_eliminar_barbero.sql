-- ═══════════════════════════════════════════════════════════════════════
-- ⛔⛔ SQL PRIMERO, DEPLOY DESPUÉS ⛔⛔   (al revés también es seguro; ver abajo)
--
-- DaleControl BARBER — ELIMINAR UN BARBERO SIN TOCAR EL DINERO DE LA
-- BARBERÍA (ws6-t1, M1 de la revisión de ws6-t3, 27-nov-2026).
--
-- Rafael: «Guardarlas sin barbero». Al eliminar a un barbero, sus comisiones
-- y sus sueldos pagados NO se borran: se quedan con su dinero, sin barbero,
-- y salen como «Barbero eliminado». Los números de los meses pasados (Inicio,
-- Caja, Reportes, Comisiones) no cambian al eliminar.
--
-- Qué hace (todo ADITIVO o más permisivo; no borra ni mueve ninguna fila):
--
--   1. "barber_commission_entries"."barberId" y "barber_salary_payments".
--      "barberId" aceptan NULL, y su llave a "barber_barbers" pasa a
--      ON DELETE SET NULL (antes: NO ACTION en comisiones —el borrado
--      tronaba— y CASCADE en sueldos —se iban con él—).
--
--   2. "barber_deleted_barbers": una FOTO de los datos de cobro del barbero
--      al eliminarlo (tipo de cobro, %, renta de silla, sueldo, alta, si
--      estaba activo y el día que se eliminó). Con ella el sueldo y la renta
--      de silla DEVENGADOS de los meses en que trabajó siguen contando en la
--      ganancia y en Comisiones (hoy salen de la fila del barbero, que ya no
--      existe). Guarda su nombre para que la barbería sepa a quién le debe
--      una comisión pendiente.
--
--   3. "deletedBarberId" en comisiones, sueldos pagados y movimientos de caja:
--      el id de esa foto en lo que quedó sin barbero. Así cada eliminado
--      tiene su renglón («Barbero eliminado (Beto)») y su comisión pendiente
--      se puede seguir viendo y marcar pagada después.
--
-- POR QUÉ «SQL PRIMERO»: el código que hoy está en producción no elimina
-- barberos (no hay ningún DELETE de "barber_barbers"), así que con este SQL
-- pegado nunca ve un NULL ni lee las columnas nuevas: no cambia nada. Al
-- llegar el deploy, «Eliminar barbero» ya funciona completo desde el primer
-- minuto.
-- AL REVÉS TAMBIÉN ES SEGURO: si el deploy llega antes, el código detecta que
-- falta este SQL y SE NIEGA a eliminar a un barbero que tenga comisiones,
-- sueldos, pagos en caja, sueldo o renta de silla («Falta pegar
-- sql/barber_eliminar_barbero.sql…»). Uno sin dinero se puede eliminar igual.
--
-- ⚠️ DESPUÉS de eliminar a alguien, NO regresar a un deploy anterior a esta
-- rama: el cliente de Prisma viejo cree que "barberId" de una comisión nunca
-- es NULL y Comisiones/Reportes tronarían al leer la del eliminado.
--
-- ⚠️ CANDADOS (r2 m4): los ALTER toman candados fuertes sobre comisiones,
-- caja, sueldos y barberos. Pégalo en HORA BAJA. Empieza con
-- lock_timeout = 5 s: si alguna tabla está ocupada, FALLA en vez de formar
-- en la cola a todas las pantallas de Caja y Comisiones. Si falla así, no
-- pasó nada: vuelve a pegarlo en un minuto.
--
-- ⚠️ ROLLBACK (r2 m3): después del PRIMER barbero eliminado, ningún código
-- anterior a esta rama debe correr contra esta base (ni rollback de Vercel,
-- ni ramas viejas en panel.108 o previews con el .env de producción):
-- Comisiones, Inicio y Reportes de esa barbería tronarían.
--
-- Plano e idempotente: se puede pegar dos veces. Supabase → SQL Editor.
-- Requiere sql/barber.sql y sql/barber_caja_completa.sql (movimientos de
-- caja); si no existe "barber_salary_payments" (sql/barber_sueldo.sql) esa
-- parte se salta sola.
--
-- Para deshacerlo (solo si NO se ha eliminado a nadie con dinero; si hay
-- filas con "barberId" NULL, el SET NOT NULL falla y no deja deshacer):
--   ALTER TABLE "barber_commission_entries" DROP COLUMN IF EXISTS "deletedBarberId";
--   ALTER TABLE "barber_salary_payments" DROP COLUMN IF EXISTS "deletedBarberId";
--   ALTER TABLE "barber_cash_movements" DROP COLUMN IF EXISTS "deletedBarberId";
--   DROP TABLE IF EXISTS "barber_deleted_barbers";
--   ALTER TABLE "barber_commission_entries" ALTER COLUMN "barberId" SET NOT NULL;
--   ALTER TABLE "barber_salary_payments" ALTER COLUMN "barberId" SET NOT NULL;
--   (y las dos llaves de vuelta: comisiones NO ACTION, sueldos CASCADE)
-- ═══════════════════════════════════════════════════════════════════════

SET lock_timeout = '5s';

-- ── 0. Requisitos: si falta uno, se detiene aquí sin tocar nada ────────
DO $$
BEGIN
  IF to_regclass('public.barber_cash_movements') IS NULL THEN
    RAISE EXCEPTION 'Falta pegar antes sql/barber_caja_completa.sql (tabla barber_cash_movements). No se cambió nada.';
  END IF;
END $$;

-- ── 1. La foto del barbero eliminado ───────────────────────────────────
CREATE TABLE IF NOT EXISTS "barber_deleted_barbers" (
    -- El MISMO id que tenía en "barber_barbers".
    "id"              TEXT NOT NULL,
    "barbershopId"    TEXT NOT NULL,
    "name"            TEXT NOT NULL,
    "nickname"        TEXT,
    "commissionType"  TEXT NOT NULL,
    "commissionPct"   DECIMAL(5,2),
    "chairRent"       DECIMAL(10,2),
    "salaryAmount"    DECIMAL(10,2),
    "salaryPeriod"    TEXT,
    -- ¿Estaba activo al eliminarlo? Uno dado de baja ya no devengaba sueldo
    -- ni renta (misma regla que el resto del panel).
    "isActive"        BOOLEAN NOT NULL,
    -- Su alta ("barber_barbers"."createdAt"): sueldo y renta cuentan desde ahí.
    "hiredAt"         TIMESTAMPTZ NOT NULL,
    -- Sueldo y renta cuentan HASTA este día (incluido).
    "deletedAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
    "deletedByUserId" TEXT,
    CONSTRAINT "barber_deleted_barbers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "barber_deleted_barbers_barbershop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_deleted_barbers_type_chk"
        CHECK ("commissionType" IN ('COMMISSION', 'CHAIR_RENT', 'SALARY')),
    CONSTRAINT "barber_deleted_barbers_salary_period_chk"
        CHECK ("salaryPeriod" IS NULL OR "salaryPeriod" IN ('WEEKLY', 'BIWEEKLY', 'MONTHLY'))
);

CREATE INDEX IF NOT EXISTS "barber_deleted_barbers_shop_idx"
    ON "barber_deleted_barbers" ("barbershopId");

-- ── 2. Comisiones: sin barbero, con su dinero ──────────────────────────
ALTER TABLE "barber_commission_entries" ALTER COLUMN "barberId" DROP NOT NULL;
ALTER TABLE "barber_commission_entries" ADD COLUMN IF NOT EXISTS "deletedBarberId" TEXT;

DO $$
DECLARE r RECORD;
BEGIN
  -- La llave al barbero, la tenga con el nombre que la tenga, pasa a SET NULL.
  FOR r IN
    SELECT c.conname FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.conrelid = '"barber_commission_entries"'::regclass AND c.contype = 'f'
      AND c.confrelid = '"barber_barbers"'::regclass AND a.attname = 'barberId'
      AND c.confdeltype <> 'n'
  LOOP
    EXECUTE format('ALTER TABLE "barber_commission_entries" DROP CONSTRAINT %I', r.conname);
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'barber_commission_entries_barberId_fkey'
      AND conrelid = '"barber_commission_entries"'::regclass
  ) THEN
    ALTER TABLE "barber_commission_entries" ADD CONSTRAINT "barber_commission_entries_barberId_fkey"
      FOREIGN KEY ("barberId") REFERENCES "barber_barbers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'barber_commission_entries_deleted_fkey') THEN
    ALTER TABLE "barber_commission_entries" ADD CONSTRAINT "barber_commission_entries_deleted_fkey"
      FOREIGN KEY ("deletedBarberId") REFERENCES "barber_deleted_barbers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  -- O tiene barbero, o es de un eliminado; nunca las dos cosas.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'barber_commission_entries_one_owner_chk') THEN
    ALTER TABLE "barber_commission_entries" ADD CONSTRAINT "barber_commission_entries_one_owner_chk"
      CHECK ("barberId" IS NULL OR "deletedBarberId" IS NULL);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "barber_commission_entries_deleted_idx"
    ON "barber_commission_entries" ("deletedBarberId", "periodKey") WHERE "deletedBarberId" IS NOT NULL;
-- De qué eliminado es un ticket (r2 M1). El código NO depende de este índice
-- (busca en lote y por "deletedBarberId"), solo lo hace más barato.
CREATE INDEX IF NOT EXISTS "barber_commission_entries_sale_idx"
    ON "barber_commission_entries" ("saleId") WHERE "saleId" IS NOT NULL;

-- ── 3. Sueldos pagados: sin barbero, con su monto ──────────────────────
DO $$
DECLARE r RECORD;
BEGIN
  IF to_regclass('public.barber_salary_payments') IS NULL THEN
    RAISE NOTICE 'barber_salary_payments no existe (falta sql/barber_sueldo.sql): se salta esta parte';
    RETURN;
  END IF;
  ALTER TABLE "barber_salary_payments" ALTER COLUMN "barberId" DROP NOT NULL;
  ALTER TABLE "barber_salary_payments" ADD COLUMN IF NOT EXISTS "deletedBarberId" TEXT;
  FOR r IN
    SELECT c.conname FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.conrelid = '"barber_salary_payments"'::regclass AND c.contype = 'f'
      AND c.confrelid = '"barber_barbers"'::regclass AND a.attname = 'barberId'
      AND c.confdeltype <> 'n'
  LOOP
    EXECUTE format('ALTER TABLE "barber_salary_payments" DROP CONSTRAINT %I', r.conname);
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'barber_salary_payments_barber_fkey'
      AND conrelid = '"barber_salary_payments"'::regclass
  ) THEN
    ALTER TABLE "barber_salary_payments" ADD CONSTRAINT "barber_salary_payments_barber_fkey"
      FOREIGN KEY ("barberId") REFERENCES "barber_barbers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'barber_salary_payments_deleted_fkey') THEN
    ALTER TABLE "barber_salary_payments" ADD CONSTRAINT "barber_salary_payments_deleted_fkey"
      FOREIGN KEY ("deletedBarberId") REFERENCES "barber_deleted_barbers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'barber_salary_payments_one_owner_chk') THEN
    ALTER TABLE "barber_salary_payments" ADD CONSTRAINT "barber_salary_payments_one_owner_chk"
      CHECK ("barberId" IS NULL OR "deletedBarberId" IS NULL);
  END IF;
  -- Un sueldo por eliminado y periodo, igual que por barbero: nunca dos veces.
  CREATE UNIQUE INDEX IF NOT EXISTS "barber_salary_payments_deleted_period_key"
    ON "barber_salary_payments" ("deletedBarberId", "periodKey") WHERE "deletedBarberId" IS NOT NULL;
END $$;

-- ── 4. Pagos y adelantos de caja: de qué eliminado son ──────────────────
ALTER TABLE "barber_cash_movements" ADD COLUMN IF NOT EXISTS "deletedBarberId" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'barber_cash_movements_deleted_fkey') THEN
    ALTER TABLE "barber_cash_movements" ADD CONSTRAINT "barber_cash_movements_deleted_fkey"
      FOREIGN KEY ("deletedBarberId") REFERENCES "barber_deleted_barbers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'barber_cash_movements_one_owner_chk') THEN
    ALTER TABLE "barber_cash_movements" ADD CONSTRAINT "barber_cash_movements_one_owner_chk"
      CHECK ("barberId" IS NULL OR "deletedBarberId" IS NULL);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "barber_cash_movements_deleted_idx"
    ON "barber_cash_movements" ("deletedBarberId", "periodKey") WHERE "deletedBarberId" IS NOT NULL;

-- ═══════════════════════════════════════════════════════════════════════
-- CANDADO DE LA API PÚBLICA (revisión de seguridad 28-nov-2026, M1)
-- ═══════════════════════════════════════════════════════════════════════
-- Va con el resto de este archivo, dentro de su lock_timeout: al pegarlo, la tabla nueva nace
-- ya cerrada.
-- Sin estas líneas la tabla nacía sin RLS y con permiso TOTAL para anon y
-- authenticated: con la llave pública de Supabase (va en el navegador)
-- cualquiera la leía, la reescribía o la vaciaba por PostgREST.
--
-- La app no se entera: entra como postgres (rolbypassrls) por Prisma, igual
-- que en las otras tablas del vertical. RLS encendido y SIN políticas =
-- cerrada para anon/authenticated.
--
-- Idempotente: ENABLE dos veces no hace nada y el REVOKE se puede repetir.
-- El REVOKE va por rol y solo si el rol existe: en un Postgres local (las
-- pruebas) no hay roles de Supabase y el archivo corre igual.
ALTER TABLE public.barber_deleted_barbers ENABLE ROW LEVEL SECURITY;

DO $barberelimrls$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.barber_deleted_barbers FROM %I', r);
    END IF;
  END LOOP;
END
$barberelimrls$;

-- Comprobación (debe salir 0 filas):
-- SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
--  WHERE n.nspname = 'public' AND c.relkind = 'r'
--    AND c.relname IN ('barber_deleted_barbers')
--    AND (NOT c.relrowsecurity
--         OR has_table_privilege('anon', c.oid, 'SELECT')
--         OR has_table_privilege('authenticated', c.oid, 'SELECT'));

RESET lock_timeout;

-- ── 5. Verificación: todo debe decir «ok» ──────────────────────────────
SELECT 'foto de eliminados' AS "qué",
       CASE WHEN to_regclass('public.barber_deleted_barbers') IS NOT NULL THEN 'ok' ELSE 'FALTA' END AS "estado"
UNION ALL
SELECT 'comisiones: barberId acepta NULL',
       CASE WHEN (SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public'
                    AND table_name = 'barber_commission_entries' AND column_name = 'barberId') = 'YES'
            THEN 'ok' ELSE 'FALTA' END
UNION ALL
SELECT 'comisiones: llave al barbero ON DELETE SET NULL',
       CASE WHEN EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
                         WHERE c.conrelid = '"barber_commission_entries"'::regclass AND c.contype = 'f'
                           AND c.confrelid = '"barber_barbers"'::regclass AND a.attname = 'barberId' AND c.confdeltype = 'n')
            THEN 'ok' ELSE 'FALTA' END
UNION ALL
SELECT 'sueldos: barberId acepta NULL',
       CASE WHEN to_regclass('public.barber_salary_payments') IS NULL THEN 'no aplica (sin sql/barber_sueldo.sql)'
            WHEN (SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public'
                    AND table_name = 'barber_salary_payments' AND column_name = 'barberId') = 'YES'
            THEN 'ok' ELSE 'FALTA' END
UNION ALL
SELECT 'sueldos: llave al barbero ON DELETE SET NULL',
       CASE WHEN to_regclass('public.barber_salary_payments') IS NULL THEN 'no aplica (sin sql/barber_sueldo.sql)'
            WHEN EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
                         WHERE c.conrelid = to_regclass('public.barber_salary_payments') AND c.contype = 'f'
                           AND c.confrelid = '"barber_barbers"'::regclass AND a.attname = 'barberId' AND c.confdeltype = 'n')
            THEN 'ok' ELSE 'FALTA' END
UNION ALL
SELECT 'columna deletedBarberId (comisiones, caja' ||
       CASE WHEN to_regclass('public.barber_salary_payments') IS NULL THEN ')' ELSE ', sueldos)' END,
       CASE WHEN (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = 'public'
                    AND column_name = 'deletedBarberId'
                    AND table_name IN ('barber_commission_entries', 'barber_salary_payments', 'barber_cash_movements'))
                 = CASE WHEN to_regclass('public.barber_salary_payments') IS NULL THEN 2 ELSE 3 END
            THEN 'ok' ELSE 'FALTA' END;
