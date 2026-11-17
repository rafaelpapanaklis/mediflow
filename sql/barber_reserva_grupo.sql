-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — RESERVA EN GRUPO (ws6-t8, 17-nov-2026).
--
-- Decisión de Rafael (idea 12): «hasta 4 personas en una reserva (nombre de
-- cada acompañante; el teléfono es del que reserva). Mismo horario con
-- barberos distintos, o seguidas con el mismo. En agenda cada una es su
-- cita, ligadas».
--
-- Dos tablas nuevas, ADITIVAS. Cada persona es una cita NORMAL de
-- "barber_appointments"; estas tablas solo dicen cuáles van juntas:
--
--   "barber_appointment_groups"       el grupo: cuántos y de qué modo
--                                     ('juntos' = misma hora con barberos
--                                     distintos; 'seguidas' = una tras otra
--                                     con el mismo barbero).
--   "barber_appointment_group_items"  qué cita es cuál. position 0 = la de
--                                     quien reservó (con su teléfono); las
--                                     de los acompañantes llevan solo el
--                                     nombre: así el WhatsApp (confirmación
--                                     y recordatorio) sale UNA vez, al que
--                                     reservó, y no una por persona.
--
-- El código funciona ANTES de pegar esto: sin las tablas la reserva pública
-- no ofrece «¿cuántas personas?» y todo se ve como hoy.
--
-- Plano e idempotente: se puede pegar dos veces. Supabase → SQL Editor.
--
-- Para deshacerlo (las citas ya creadas se quedan, solo pierden el vínculo):
--   DROP TABLE IF EXISTS "barber_appointment_group_items";
--   DROP TABLE IF EXISTS "barber_appointment_groups";
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS "barber_appointment_groups" (
    "id"           TEXT NOT NULL,
    "barbershopId" TEXT NOT NULL,
    "mode"         TEXT NOT NULL,
    "size"         INTEGER NOT NULL,
    "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_appointment_groups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "barber_appointment_groups_shop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_appointment_groups_mode_chk" CHECK ("mode" IN ('juntos', 'seguidas')),
    CONSTRAINT "barber_appointment_groups_size_chk" CHECK ("size" BETWEEN 2 AND 4)
);

CREATE INDEX IF NOT EXISTS "barber_appointment_groups_shop_idx"
    ON "barber_appointment_groups" ("barbershopId");

CREATE TABLE IF NOT EXISTS "barber_appointment_group_items" (
    "appointmentId" TEXT NOT NULL,
    "groupId"       TEXT NOT NULL,
    "barbershopId"  TEXT NOT NULL,
    "position"      INTEGER NOT NULL,
    CONSTRAINT "barber_appointment_group_items_pkey" PRIMARY KEY ("appointmentId"),
    CONSTRAINT "barber_appointment_group_items_appt_fkey"
        FOREIGN KEY ("appointmentId") REFERENCES "barber_appointments"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_appointment_group_items_group_fkey"
        FOREIGN KEY ("groupId") REFERENCES "barber_appointment_groups"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_appointment_group_items_shop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_appointment_group_items_position_chk" CHECK ("position" BETWEEN 0 AND 3)
);

CREATE UNIQUE INDEX IF NOT EXISTS "barber_appointment_group_items_group_position_key"
    ON "barber_appointment_group_items" ("groupId", "position");

CREATE INDEX IF NOT EXISTS "barber_appointment_group_items_shop_idx"
    ON "barber_appointment_group_items" ("barbershopId");

ALTER TABLE "barber_appointment_groups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "barber_appointment_group_items" ENABLE ROW LEVEL SECURITY;

-- ── Comprobación (pégala aparte; debe dar 2) ───────────────────────────
-- SELECT COUNT(*) FROM information_schema.tables
--  WHERE table_schema = 'public'
--    AND table_name IN ('barber_appointment_groups', 'barber_appointment_group_items');
