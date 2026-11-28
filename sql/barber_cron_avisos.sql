-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — avisos de crons que fallan (ws6-t5 · m1, 28-nov-2026).
--
-- Cuando el despacho de WhatsApp (*/5) o el cron del Saldo IA (cada hora)
-- fallan —el corte de vencidas no corrió, una barbería no se despachó, el
-- cron entero tronó— el código manda UN correo a DaleControl
-- (ADMIN_NOTIFY_EMAIL, o hola@dalecontrol.com). Esta tabla es el candado:
-- una fila por aviso ya mandado. Cada tipo de fallo avisa como mucho una vez
-- por hora («dispatch:corte:2026-11-28T09»); cada barbería sin despachar, una
-- vez al día («dispatch:tienda:<id>:2026-11-28»). Un cron que falla cada
-- 5 min no manda 12 correos.
--
-- ORDEN: da igual (deploy o SQL primero). El código funciona con y sin esto:
--   · SIN la tabla, las crons siguen igual y el fallo queda en el log de
--     Vercel, pero NO sale correo (r1 m3: un candado en memoria mandaría uno
--     por pasada, porque cada invocación puede ser otra instancia);
--   · CON la tabla, sale el correo con el límite de arriba.
--   · Si la base no contesta, el código cae a un candado en memoria por día.
--
-- Plano e idempotente: se puede pegar dos veces. Supabase → SQL Editor.
-- No toca ninguna tabla que ya exista.
--
-- Para deshacerlo: DROP TABLE IF EXISTS "barber_cron_alerts";
-- ═══════════════════════════════════════════════════════════════════════

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "barber_cron_alerts" (
    -- «dispatch:corte:2026-11-28T09» (fallo, por hora) o
    -- «dispatch:tienda:<id>:2026-11-28» (barbería, por día). Es el candado.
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
