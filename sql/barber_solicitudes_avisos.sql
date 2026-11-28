-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — SOLICITUDES QUE NO SE QUEDAN COLGADAS
-- (ws6-t6, 28-nov-2026; revisión completa, grave 2 / t1-M1).
--
-- La tabla "barber_request_notices": UNA fila por (cita, motivo, canal). Es
-- la marca de «ya se avisó»: el cron de 5 min (/api/barber/whatsapp/dispatch
-- → src/lib/barber/solicitudes-avisos.ts) RECLAMA cada aviso con un INSERT
-- … ON CONFLICT DO NOTHING antes de mandarlo, y si la fila ya existe no lo
-- manda otra vez.
--   motivo  OWNER_15M      = al dueño, a los 15 min sin contestar
--           OWNER_2H       = al dueño, 2 h antes de la cita
--           CLIENT_EXPIRED = al cliente, «no alcanzamos a confirmarte, elige
--                            otra hora: <liga>» (solo con WhatsApp conectado)
--   canal   EMAIL · WHATSAPP
--   estado  SENDING → SENT | FAILED | SKIPPED (con el porqué en "detail")
--
-- ORDEN: da igual (deploy o SQL primero). El código funciona ANTES de pegar
-- esto: sin la tabla NO se manda ningún aviso, y lo demás ya funciona sin
-- ella (la solicitud vencida sale de Pendientes, ya no se acepta, e Inicio y
-- Solicitudes cuentan igual).
--
-- Plano, aditivo e idempotente: se puede pegar dos veces. No toca ninguna fila
-- existente (ni citas, ni barberías: Barba Negra sigue en «Las apruebo yo»).
-- Supabase → SQL Editor.
--
-- AL ESTRENARLO: las solicitudes que vencieron hace más de 6 h NO reciben
-- mensaje (ni las viejas de la barbería de prueba). A las pendientes por
-- llegar que ya llevan más de 15 min sin respuesta les llega al dueño UN
-- correo en la primera pasada (el de 15 min o el de 2 h, nunca los dos).
--
-- Para deshacerlo (no toca citas ni mensajes):
--   DROP TABLE IF EXISTS "barber_request_notices";
-- ═══════════════════════════════════════════════════════════════════════

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "barber_request_notices" (
    "appointment_id" TEXT NOT NULL,
    "kind"           TEXT NOT NULL,
    "channel"        TEXT NOT NULL,
    "barbershop_id"  TEXT NOT NULL,
    "status"         TEXT NOT NULL DEFAULT 'SENDING',
    "detail"         TEXT,
    "created_at"     TIMESTAMPTZ NOT NULL DEFAULT now(),
    "updated_at"     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_request_notices_pkey" PRIMARY KEY ("appointment_id", "kind", "channel"),
    CONSTRAINT "barber_request_notices_appointment_fkey"
        FOREIGN KEY ("appointment_id") REFERENCES "barber_appointments"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_request_notices_barbershop_fkey"
        FOREIGN KEY ("barbershop_id") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_request_notices_kind_chk" CHECK ("kind" IN ('OWNER_15M', 'OWNER_2H', 'CLIENT_EXPIRED')),
    CONSTRAINT "barber_request_notices_channel_chk" CHECK ("channel" IN ('EMAIL', 'WHATSAPP')),
    CONSTRAINT "barber_request_notices_status_chk" CHECK ("status" IN ('SENDING', 'SENT', 'FAILED', 'SKIPPED'))
);

-- Para revisar los avisos de una barbería (soporte).
CREATE INDEX IF NOT EXISTS "barber_request_notices_shop_idx"
    ON "barber_request_notices" ("barbershop_id", "created_at");

-- Igual que las demás tablas de barber: fuera del alcance de anon y authenticated
-- (solo el servidor, con la llave de servicio, la lee y la escribe).
ALTER TABLE "barber_request_notices" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "barber_request_notices" FROM anon, authenticated;

RESET lock_timeout;

-- ── Verificación ────────────────────────────────────────────────────────
-- Debe dar t | 3 (la tabla y sus tres CHECK):
-- SELECT to_regclass('public.barber_request_notices') IS NOT NULL AS tabla,
--        (SELECT COUNT(*) FROM pg_constraint
--          WHERE conrelid = 'public.barber_request_notices'::regclass AND contype = 'c') AS checks;
-- Los avisos de las últimas 24 h, para ver que el cron corre:
-- SELECT "kind", "channel", "status", COUNT(*) FROM "barber_request_notices"
--  WHERE "created_at" > now() - interval '24 hours' GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
