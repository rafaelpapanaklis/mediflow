-- ═══════════════════════════════════════════════════════════════════════
-- ⛔⛔ DEPLOY PRIMERO, SQL DESPUÉS ⛔⛔
-- NO pegues este archivo hasta que la rama fix/barber-iva-y-precios esté
-- DESPLEGADA en producción. El código de antes ya ofrece el anual en cuanto la
-- fila trae "priceYearly", pero lo cobra SIN IVA (y así lo renueva cada año).
-- Orden: 1) deploy  2) confirmar STRIPE_IVA_TAX_RATE_ID en Vercel  3) este SQL
-- 4) /admin/barberias → «Preparar precios en Stripe».
-- ═══════════════════════════════════════════════════════════════════════
--
-- DaleControl BARBER — PLAN ANUAL con 20 % de descuento (ws6-t2, 23-nov-2026)
--
-- Encargo de Rafael: «la opción anual en barber falta, hay que ponerla y dar
-- 20 % de descuento». El código ya cobra anual cuando la fila trae
-- "priceYearly"; hoy está NULL en los 3 planes. Aquí se llena:
--
--   priceYearly = 12 × priceMonthly × 0.80   (precio SIN IVA; el 16 % lo suma
--                                              la tasa de Stripe en cada cobro)
--     BASICO       199 → 1910.40  (con IVA 2,216.06)
--     AVANZADO     329 → 3158.40  (con IVA 3,663.74)
--     PROFESIONAL  749 → 7190.40  (con IVA 8,340.86)
--
-- Plano, aditivo e idempotente: solo UPDATE de "priceYearly", sin DROP, sin
-- tocar "stripePriceIdYearly" ni ninguna otra columna. Correrlo 2 veces deja lo
-- mismo. Cada UPDATE exige que el mensual siga siendo el de hoy: si alguien lo
-- cambió en /admin/settings, esa fila NO se toca y el SELECT de abajo lo enseña
-- (el anual hay que recalcularlo con el mensual nuevo).
--
-- Columnas reales (prisma/schema.prisma, model BarberPlanConfig sin @map):
-- "planId", "priceMonthly", "priceYearly", "updatedAt".
--
-- Después de pegarlo: /admin/barberias → «Preparar precios en Stripe» crea los
-- 3 precios anuales en Stripe (si no, se crean solos en la primera compra).
-- La caché de planes del servidor dura ~60 s.
-- ═══════════════════════════════════════════════════════════════════════

UPDATE "barber_plan_configs"
   SET "priceYearly" = 1910.40, "updatedAt" = CURRENT_TIMESTAMP
 WHERE "planId" = 'BASICO'
   AND "priceMonthly" = 199
   AND "priceYearly" IS DISTINCT FROM 1910.40;

UPDATE "barber_plan_configs"
   SET "priceYearly" = 3158.40, "updatedAt" = CURRENT_TIMESTAMP
 WHERE "planId" = 'AVANZADO'
   AND "priceMonthly" = 329
   AND "priceYearly" IS DISTINCT FROM 3158.40;

UPDATE "barber_plan_configs"
   SET "priceYearly" = 7190.40, "updatedAt" = CURRENT_TIMESTAMP
 WHERE "planId" = 'PROFESIONAL'
   AND "priceMonthly" = 749
   AND "priceYearly" IS DISTINCT FROM 7190.40;

-- ── Verificación ───────────────────────────────────────────────────────
-- Esperado: las 3 filas con cuadra = true y ahorro_pct = 20.00.
SELECT
  "planId",
  "priceMonthly",
  "priceYearly",
  ROUND("priceMonthly" * 12 * 0.80, 2)                              AS anual_esperado,
  "priceYearly" = ROUND("priceMonthly" * 12 * 0.80, 2)              AS cuadra,
  ROUND(100 - "priceYearly" * 100 / ("priceMonthly" * 12), 2)       AS ahorro_pct,
  "stripePriceIdYearly"
FROM "barber_plan_configs"
ORDER BY "sortOrder";
