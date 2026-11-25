-- ═══════════════════════════════════════════════════════════════════════
-- ⛔⛔ DEPLOY PRIMERO, SQL DESPUÉS ⛔⛔
-- NO pegues este archivo hasta que la rama fix/barber-iva-y-precios esté
-- DESPLEGADA en producción. El código de antes ya ofrece el anual en cuanto la
-- fila trae "priceYearly", pero lo cobra SIN IVA (y así lo renueva cada año).
-- Orden: 1) deploy  2) confirmar STRIPE_IVA_TAX_RATE_ID en Vercel  3) este SQL
-- 4) /admin/barberias → «Preparar precios en Stripe».
-- ═══════════════════════════════════════════════════════════════════════
--
-- DaleControl BARBER — PLAN ANUAL (ws6-t2, 23-nov-2026; precios redondos 24-nov)
--
-- Encargo de Rafael: «la opción anual en barber falta, hay que ponerla y dar
-- 20 % de descuento». El código ya cobra anual cuando la fila trae
-- "priceYearly"; hoy está NULL en los 3 planes. Aquí se llena.
--
-- Decisión de Rafael (24-nov): NÚMEROS REDONDOS, sin centavos. Ya no es
-- «12 × mensual × 0.80»: son precios fijos (SIN IVA; el 16 % lo suma la tasa
-- de Stripe en cada cobro). El ahorro real queda alrededor del 20 % y no es
-- igual en los tres, así que la píldora de la portada dice «hasta −21 %».
--
--     plan         mensual  anual    al mes   ahorro/año  ahorro %  con IVA
--     BASICO       199      1908.00  159      480         20.10     2,213.28
--     AVANZADO     329      3108.00  259      840         21.28     3,605.28
--     PROFESIONAL  749      7188.00  599      1,800       20.03     8,338.08
--
-- Plano, aditivo e idempotente: solo UPDATE de "priceYearly", sin DROP, sin
-- tocar "stripePriceIdYearly" ni ninguna otra columna. Correrlo 2 veces deja lo
-- mismo. Si alguien ya hubiera pegado la versión anterior (1910.40 / 3158.40 /
-- 7190.40), esto la reemplaza; el precio anual de Stripe que no cuadre con la
-- tabla se rehace solo (ensureBarberStripePrice) o con «Preparar precios».
-- Cada UPDATE exige que el mensual siga siendo el de hoy: si alguien lo cambió
-- en /admin/settings, esa fila NO se toca y el SELECT de abajo lo enseña
-- (cuadra = false: el anual hay que decidirlo otra vez con el mensual nuevo).
--
-- Columnas reales (prisma/schema.prisma, model BarberPlanConfig sin @map):
-- "planId" (texto), "priceMonthly", "priceYearly", "updatedAt".
--
-- Después de pegarlo: /admin/barberias → «Preparar precios en Stripe» crea los
-- 3 precios anuales en Stripe (si no, se crean solos en la primera compra).
-- La caché de planes del servidor dura ~60 s.
-- ═══════════════════════════════════════════════════════════════════════

UPDATE "barber_plan_configs"
   SET "priceYearly" = 1908.00, "updatedAt" = CURRENT_TIMESTAMP
 WHERE "planId" = 'BASICO'
   AND "priceMonthly" = 199
   AND "priceYearly" IS DISTINCT FROM 1908.00;

UPDATE "barber_plan_configs"
   SET "priceYearly" = 3108.00, "updatedAt" = CURRENT_TIMESTAMP
 WHERE "planId" = 'AVANZADO'
   AND "priceMonthly" = 329
   AND "priceYearly" IS DISTINCT FROM 3108.00;

UPDATE "barber_plan_configs"
   SET "priceYearly" = 7188.00, "updatedAt" = CURRENT_TIMESTAMP
 WHERE "planId" = 'PROFESIONAL'
   AND "priceMonthly" = 749
   AND "priceYearly" IS DISTINCT FROM 7188.00;

-- ── Verificación ───────────────────────────────────────────────────────
-- Contra los precios FIJOS de Rafael (no contra una fórmula). Esperado, las 3
-- filas con cuadra = true:
--   BASICO       al_mes 159.00  ahorro 480.00   ahorro_pct 20.10  con_iva 2213.28
--   AVANZADO     al_mes 259.00  ahorro 840.00   ahorro_pct 21.28  con_iva 3605.28
--   PROFESIONAL  al_mes 599.00  ahorro 1800.00  ahorro_pct 20.03  con_iva 8338.08
SELECT
  c."planId",
  c."priceMonthly",
  c."priceYearly",
  e.anual                                                        AS anual_esperado,
  (c."priceMonthly" = e.mensual AND c."priceYearly" = e.anual)   AS cuadra,
  ROUND(c."priceYearly" / 12, 2)                                 AS al_mes,
  c."priceMonthly" * 12 - c."priceYearly"                        AS ahorro,
  ROUND(100 - c."priceYearly" * 100 / (c."priceMonthly" * 12), 2) AS ahorro_pct,
  ROUND(c."priceYearly" * 1.16, 2)                               AS con_iva,
  c."stripePriceIdYearly"
FROM "barber_plan_configs" c
LEFT JOIN (VALUES
  ('BASICO',      199::numeric, 1908.00::numeric),
  ('AVANZADO',    329::numeric, 3108.00::numeric),
  ('PROFESIONAL', 749::numeric, 7188.00::numeric)
) AS e(plan, mensual, anual) ON e.plan = c."planId"
ORDER BY c."sortOrder";
