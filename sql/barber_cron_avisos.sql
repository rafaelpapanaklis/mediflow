-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — avisos de crons que fallan (ws6-t5 · m1, 28-nov-2026).
--
-- Cuando el despacho de WhatsApp (*/5) o el cron del Saldo IA (cada hora)
-- fallan —el corte de vencidas no corrió, una barbería no se despachó, el
-- cron entero tronó— el código manda UN correo a DaleControl
-- (ADMIN_NOTIFY_EMAIL, o hola@dalecontrol.com), como mucho uno por hora y
-- por cron. Esta tabla es el candado de «uno por hora»: una fila por
-- (cron, hora UTC). Un cron que falla cada 5 min no manda 12 correos.
--
-- ORDEN: da igual. El código funciona ANTES y DESPUÉS de pegar esto:
--   · sin la tabla, el candado es en memoria del proceso (puede salir más de
--     un correo por hora si Vercel abre otra instancia);
--   · con la tabla, exactamente uno por hora y por cron.
--
-- Plano e idempotente: se puede pegar dos veces. Supabase → SQL Editor.
-- No toca ninguna tabla que ya exista.
--
-- Para deshacerlo: DROP TABLE IF EXISTS "barber_cron_alerts";
-- ═══════════════════════════════════════════════════════════════════════

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "barber_cron_alerts" (
    -- «dispatch:2026-11-28T09» = cron + hora UTC. Es el candado.
    "key"       TEXT        NOT NULL,
    "cron"      TEXT        NOT NULL,
    "detail"    TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_cron_alerts_pkey" PRIMARY KEY ("key")
);

CREATE INDEX IF NOT EXISTS "barber_cron_alerts_createdAt_idx" ON "barber_cron_alerts" ("createdAt");

-- Solo la usa el servidor (service role / Prisma): cerrada para anon y authenticated.
ALTER TABLE "barber_cron_alerts" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "barber_cron_alerts" FROM anon, authenticated;

RESET lock_timeout;

-- ── Verificación (debe dar: existe = true, rls = true, filas_anon = false) ──
SELECT
  to_regclass('public.barber_cron_alerts') IS NOT NULL                       AS existe,
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.barber_cron_alerts'::regclass) AS rls,
  has_table_privilege('anon', 'public.barber_cron_alerts', 'SELECT')        AS filas_anon;
