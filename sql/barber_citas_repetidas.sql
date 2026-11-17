-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — CITAS QUE SE REPITEN (ws6-t8, 17-nov-2026).
--
-- Decisión de Rafael (idea 11): «desde la cita: "repetir cada 1–8 semanas",
-- hasta 12 veces; las que chocan se saltan y se enlistan; cancelar "solo
-- esta" o "esta y las siguientes"».
--
-- Dos tablas nuevas, ADITIVAS. Cada repetición es una cita NORMAL de
-- "barber_appointments" (con su recordatorio, su cobro y su comisión); estas
-- tablas solo dicen cuáles van juntas para poder cancelar «esta y las
-- siguientes» y enseñar «se repite cada 2 semanas · 3 de 8».
--
--   "barber_appointment_series"       la serie: cada cuántas semanas y
--                                     cuántas se pidieron.
--   "barber_appointment_series_items" qué cita es cuál (position 0 = la de
--                                     origen). Una cita está en UNA serie.
--
-- El código funciona ANTES de pegar esto: sin las tablas, «Repetir cada…»
-- avisa «falta activar» y la agenda se ve como hoy.
--
-- Plano e idempotente: se puede pegar dos veces. Supabase → SQL Editor.
--
-- Para deshacerlo (las citas ya creadas se quedan, solo pierden el vínculo):
--   DROP TABLE IF EXISTS "barber_appointment_series_items";
--   DROP TABLE IF EXISTS "barber_appointment_series";
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS "barber_appointment_series" (
    "id"              TEXT NOT NULL,
    "barbershopId"    TEXT NOT NULL,
    "everyWeeks"      INTEGER NOT NULL,
    "timesRequested"  INTEGER NOT NULL,
    "createdByUserId" TEXT,
    "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_appointment_series_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "barber_appointment_series_shop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_appointment_series_weeks_chk" CHECK ("everyWeeks" BETWEEN 1 AND 8),
    CONSTRAINT "barber_appointment_series_times_chk" CHECK ("timesRequested" BETWEEN 1 AND 12)
);

CREATE INDEX IF NOT EXISTS "barber_appointment_series_shop_idx"
    ON "barber_appointment_series" ("barbershopId");

CREATE TABLE IF NOT EXISTS "barber_appointment_series_items" (
    "appointmentId" TEXT NOT NULL,
    "seriesId"      TEXT NOT NULL,
    "barbershopId"  TEXT NOT NULL,
    "position"      INTEGER NOT NULL,
    CONSTRAINT "barber_appointment_series_items_pkey" PRIMARY KEY ("appointmentId"),
    CONSTRAINT "barber_appointment_series_items_appt_fkey"
        FOREIGN KEY ("appointmentId") REFERENCES "barber_appointments"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_appointment_series_items_series_fkey"
        FOREIGN KEY ("seriesId") REFERENCES "barber_appointment_series"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_appointment_series_items_shop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_appointment_series_items_position_chk" CHECK ("position" BETWEEN 0 AND 12)
);

CREATE UNIQUE INDEX IF NOT EXISTS "barber_appointment_series_items_series_position_key"
    ON "barber_appointment_series_items" ("seriesId", "position");

CREATE INDEX IF NOT EXISTS "barber_appointment_series_items_shop_idx"
    ON "barber_appointment_series_items" ("barbershopId");

ALTER TABLE "barber_appointment_series" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "barber_appointment_series_items" ENABLE ROW LEVEL SECURITY;

-- ── Comprobación (pégala aparte; debe dar 2) ───────────────────────────
-- SELECT COUNT(*) FROM information_schema.tables
--  WHERE table_schema = 'public'
--    AND table_name IN ('barber_appointment_series', 'barber_appointment_series_items');
