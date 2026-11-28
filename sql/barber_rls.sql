-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — candado de la API pública para las tablas VIEJAS
-- (revisión de seguridad 28-nov-2026, M1)
-- ═══════════════════════════════════════════════════════════════════════
--
-- ORDEN: al FINAL, después de todos los sql/barber*.sql. No depende del
-- deploy (ni antes ni después): la app entra como postgres (rolbypassrls) por
-- Prisma y RLS no le cambia nada.
--
-- POR QUÉ EXISTE. Estas 40 tablas nacen en su sql/barber*.sql (o en las
-- migraciones de Prisma) SIN `ENABLE ROW LEVEL SECURITY`. En producción ya
-- están cerradas (RLS encendido y sin políticas; Rafael verificó el 28-nov que
-- hay 0 tablas de barber sin RLS), pero una base NUEVA armada con esos
-- archivos nacería abierta a la llave pública de Supabase, que va en el
-- navegador. Aquí se cierran todas de una vez, sin tocar sus archivos (otras
-- tareas los están editando).
--
-- EN PRODUCCIÓN no hace falta pegarlo: el RLS ya está. Si se pega, lo único
-- que cambia es que anon/authenticated pierden también los GRANT de esas
-- tablas, que con RLS sin políticas ya no les servían de nada.
--
-- TABLAS NUEVAS: no se agregan aquí. Cada sql/barber*.sql que cree una tabla
-- trae su propio `ALTER TABLE … ENABLE ROW LEVEL SECURITY` (lo vigila
-- src/lib/barber/__tests__/sql-rls.test.ts, que además congela esta lista).
--
-- Idempotente: se puede correr las veces que haga falta. Una tabla que no
-- exista (archivo que aún no se pegó) se salta con un NOTICE. Sin los roles
-- de Supabase (Postgres local de las pruebas) el REVOKE no corre.
-- ═══════════════════════════════════════════════════════════════════════

SET lock_timeout = '5s';

DO $barberrls$
DECLARE
  t text;
  r text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    -- sql/barber.sql
    'barber_shops', 'barber_users', 'barber_barbers', 'barber_clients', 'barber_services',
    'barber_appointments', 'barber_appointment_services', 'barber_walkins', 'barber_memberships',
    'barber_client_memberships', 'barber_sales', 'barber_sale_items', 'barber_products',
    'barber_cash_sessions', 'barber_commission_entries', 'barber_messages', 'barber_plan_configs',
    -- sql/barber_complemento.sql
    'barber_schedules', 'barber_time_off', 'barber_visit_photos', 'barber_client_auth_tokens',
    'barber_support_tickets', 'barber_support_messages', 'barber_landing_configs',
    'barber_stock_movements', 'barber_user_branch_access',
    -- sql/barber_afiliados.sql
    'barber_affiliate_accounts', 'barber_affiliate_clicks', 'barber_affiliate_referrals',
    'barber_affiliate_commissions', 'barber_affiliate_config',
    -- sql/barber_caja_completa.sql
    'barber_cash_movements',
    -- sql/barber_cobros.sql
    'barber_subscription_payments', 'barber_subscriptions',
    -- sql/barber_estrellas.sql
    'barber_loyalty_rewards',
    -- sql/barber_pedidos_avisos.sql
    'barber_order_notices',
    -- sql/barber_por_cobrar.sql
    'barber_sale_drafts',
    -- sql/barber_sueldo.sql
    'barber_salary_payments',
    -- sql/barber_tienda.sql
    'barber_product_orders'
  ] LOOP
    IF to_regclass(format('public.%I', t)) IS NULL THEN
      RAISE NOTICE 'barber_rls: la tabla % no existe, se salta', t;
      CONTINUE;
    END IF;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', t, r);
      END IF;
    END LOOP;
  END LOOP;
END
$barberrls$;

RESET lock_timeout;

-- ── Comprobación (debe salir 0 filas) ──────────────────────────────────
-- Todas las tablas de barber, no solo las de esta lista.
-- SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
--  WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'barber%'
--    AND NOT c.relrowsecurity;
