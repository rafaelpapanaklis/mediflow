-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — COMISIÓN POR PRODUCTO (ws6-t5 · idea 25, 17-nov-2026).
--
-- Cada barbero que cobra por Comisión tiene ya su % de servicios
-- ("commissionPct"). Esto le agrega un % para lo que VENDE de la tienda
-- (productos), aparte.
--
-- Dos cosas, las dos ADITIVAS:
--
--   1. "barber_barbers"."productCommissionPct": el % de productos. Nace
--      VACÍO (NULL) para todos. Vacío = COMO HOY: los productos no le dan
--      comisión (la base de comisión del vertical es «Solo servicios»). Solo
--      cambia algo cuando el dueño escribe un % en la ficha del barbero.
--
--   2. Tres columnas en "barber_commission_entries" con la parte de productos
--      de cada ticket, CONGELADA al cobrar: "productBase", "productPct",
--      "productAmount". "amount" sigue siendo el TOTAL (servicios + productos):
--      Comisiones, recibo, Inicio, Reportes y Caja suman "amount" y por eso
--      dan la misma cifra. Estas tres solo sirven para enseñar el desglose.
--      NULL = ticket sin comisión de productos (todos los de antes).
--
-- El código funciona ANTES de pegar esto: sin las columnas, el campo no
-- aparece en la ficha y todo se calcula como hoy.
--
-- Plano e idempotente: se puede pegar dos veces. Supabase → SQL Editor.
--
-- Para deshacerlo (no toca tickets ni montos ya devengados):
--   ALTER TABLE "barber_commission_entries" DROP COLUMN IF EXISTS "productBase",
--     DROP COLUMN IF EXISTS "productPct", DROP COLUMN IF EXISTS "productAmount";
--   ALTER TABLE "barber_barbers" DROP COLUMN IF EXISTS "productCommissionPct";
-- ═══════════════════════════════════════════════════════════════════════

-- ── 1. % de productos en la ficha del barbero ───────────────────────────
ALTER TABLE "barber_barbers" ADD COLUMN IF NOT EXISTS "productCommissionPct" DECIMAL(5,2);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'barber_barbers_product_pct_chk') THEN
    ALTER TABLE "barber_barbers" ADD CONSTRAINT "barber_barbers_product_pct_chk"
      CHECK ("productCommissionPct" IS NULL OR ("productCommissionPct" >= 0 AND "productCommissionPct" <= 100));
  END IF;
END $$;

-- ── 2. Desglose de productos en cada entrada de comisión ───────────────
ALTER TABLE "barber_commission_entries" ADD COLUMN IF NOT EXISTS "productBase" DECIMAL(10,2);
ALTER TABLE "barber_commission_entries" ADD COLUMN IF NOT EXISTS "productPct" DECIMAL(5,2);
ALTER TABLE "barber_commission_entries" ADD COLUMN IF NOT EXISTS "productAmount" DECIMAL(10,2);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'barber_commission_entries_product_chk') THEN
    ALTER TABLE "barber_commission_entries" ADD CONSTRAINT "barber_commission_entries_product_chk"
      CHECK (
        ("productAmount" IS NULL OR ("productAmount" >= 0 AND "productAmount" <= "amount"))
        AND ("productBase" IS NULL OR "productBase" >= 0)
      );
  END IF;
END $$;

-- ── OPCIONAL (NO viene activado) ───────────────────────────────────────
-- Si se prefiere que TODOS arranquen ganando por productos lo mismo que por
-- servicios, quitar el «--» de la línea siguiente. OJO: eso SÍ cambia lo que
-- cobran desde ese momento (hoy los productos no dan comisión).
-- UPDATE "barber_barbers" SET "productCommissionPct" = "commissionPct"
--   WHERE "commissionType" = 'COMMISSION' AND "productCommissionPct" IS NULL;

-- ── Comprobación (debe dar 4) ──────────────────────────────────────────
-- SELECT COUNT(*) FROM information_schema.columns
--  WHERE table_schema = 'public'
--    AND ((table_name = 'barber_barbers' AND column_name = 'productCommissionPct')
--      OR (table_name = 'barber_commission_entries' AND column_name IN ('productBase', 'productPct', 'productAmount')));
