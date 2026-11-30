-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — MEDICIÓN DE ANUNCIOS: «primer pago ya medido»
-- (ws6-t2, 29-nov-2026).
--
-- La tabla "barber_medicion_eventos": UNA fila por (barbería, evento). Es la
-- marca de «ya se le avisó a Meta»: el webhook de Stripe de barber
-- (/api/barber/stripe/webhook → src/lib/barber/medicion-servidor.ts) RECLAMA
-- el Purchase del PRIMER pago con un INSERT … ON CONFLICT DO NOTHING antes de
-- mandarlo a la API de Conversiones. Si la fila ya existe (Stripe reenvió el
-- evento, llegaron dos a la vez) no lo manda otra vez.
--   evento   PURCHASE = Purchase de Meta del primer pago de la barbería
--   event_id el id de la sesión de Checkout (cs_…), el mismo del píxel
--
-- ORDEN: da igual (deploy o SQL primero). El código funciona ANTES de pegar
-- esto: sin la tabla el Purchase sale igual y se apoya en la deduplicación de
-- Meta por event_id (todos los reenvíos llevan el mismo cs_…).
--
-- Plano, aditivo e idempotente: se puede pegar dos veces. No toca ninguna
-- fila existente (ni barberías, ni cobros, ni Barba Negra).
-- Supabase → SQL Editor.
--
-- Para deshacerlo (no toca cobros ni barberías):
--   DROP TABLE IF EXISTS "barber_medicion_eventos";
-- ═══════════════════════════════════════════════════════════════════════

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "barber_medicion_eventos" (
    "barbershop_id" TEXT NOT NULL,
    "evento"        TEXT NOT NULL,
    "event_id"      TEXT NOT NULL,
    "created_at"    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_medicion_eventos_pkey" PRIMARY KEY ("barbershop_id", "evento"),
    CONSTRAINT "barber_medicion_eventos_barbershop_fkey"
        FOREIGN KEY ("barbershop_id") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_medicion_eventos_evento_chk" CHECK ("evento" IN ('PURCHASE'))
);

-- Igual que las demás tablas de barber: fuera del alcance de anon y authenticated
-- (solo el servidor, con la llave de servicio, la lee y la escribe).
ALTER TABLE "barber_medicion_eventos" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "barber_medicion_eventos" FROM anon, authenticated;

RESET lock_timeout;

-- ── Verificación ────────────────────────────────────────────────────────
-- Debe dar t | 1 (la tabla y su CHECK):
-- SELECT to_regclass('public.barber_medicion_eventos') IS NOT NULL AS tabla,
--        (SELECT COUNT(*) FROM pg_constraint
--          WHERE conrelid = 'public.barber_medicion_eventos'::regclass AND contype = 'c') AS checks;
-- Los primeros pagos medidos (debe haber UNO por barbería, nunca dos):
-- SELECT "barbershop_id", "evento", "event_id", "created_at" FROM "barber_medicion_eventos"
--  ORDER BY "created_at" DESC LIMIT 20;
