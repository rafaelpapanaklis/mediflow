-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — PRECIO Y DURACIÓN POR BARBERO (ws6-t8, 17-nov-2026).
--
-- Decisión de Rafael (idea 9): «opcional por servicio×barbero; si no hay, el
-- del servicio. La reserva pública muestra el precio del barbero elegido y
-- "desde $X" con "cualquiera". Caja usa el precio del barbero que atiende».
--
-- UNA tabla nueva, ADITIVA. Un renglón = «este barbero cobra / tarda distinto
-- en este servicio». Cualquiera de los dos puede ir vacío (NULL = el del
-- servicio), pero no los dos: un renglón sin nada se borra, no se guarda.
--
-- El código funciona ANTES de pegar esto: sin la tabla, todos cobran y tardan
-- lo del servicio (como hoy) y el botón «Por barbero» de Servicios avisa
-- «falta activar».
--
-- Plano e idempotente: se puede pegar dos veces. Supabase → SQL Editor.
--
-- Para deshacerlo (las citas ya agendadas conservan su precio congelado):
--   DROP TABLE IF EXISTS "barber_service_barber_prices";
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS "barber_service_barber_prices" (
    "id"              TEXT NOT NULL,
    "barbershopId"    TEXT NOT NULL,
    "serviceId"       TEXT NOT NULL,
    "barberId"        TEXT NOT NULL,
    -- NULL = cobra el precio del servicio.
    "price"           DECIMAL(10,2),
    -- NULL = tarda lo del servicio.
    "durationMin"     INTEGER,
    "updatedByUserId" TEXT,
    "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
    "updatedAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_service_barber_prices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "barber_service_barber_prices_shop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_service_barber_prices_service_fkey"
        FOREIGN KEY ("serviceId") REFERENCES "barber_services"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_service_barber_prices_barber_fkey"
        FOREIGN KEY ("barberId") REFERENCES "barber_barbers"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_service_barber_prices_price_chk"
        CHECK ("price" IS NULL OR ("price" >= 0 AND "price" <= 99999.99)),
    -- Mismos topes que la agenda: de 5 min a 8 h, en escalones de 5.
    CONSTRAINT "barber_service_barber_prices_duration_chk"
        CHECK ("durationMin" IS NULL OR ("durationMin" BETWEEN 5 AND 480 AND "durationMin" % 5 = 0)),
    CONSTRAINT "barber_service_barber_prices_something_chk"
        CHECK ("price" IS NOT NULL OR "durationMin" IS NOT NULL)
);

-- Un ajuste por servicio y barbero.
CREATE UNIQUE INDEX IF NOT EXISTS "barber_service_barber_prices_service_barber_key"
    ON "barber_service_barber_prices" ("serviceId", "barberId");

CREATE INDEX IF NOT EXISTS "barber_service_barber_prices_shop_idx"
    ON "barber_service_barber_prices" ("barbershopId");

-- Mismo candado que el resto de tablas nuevas del vertical: nadie entra por
-- la API REST de Supabase (la app usa la conexión de servidor).
ALTER TABLE "barber_service_barber_prices" ENABLE ROW LEVEL SECURITY;

-- ── Comprobación (pégala aparte; debe dar 1 | 0) ───────────────────────
-- SELECT
--   (SELECT COUNT(*) FROM information_schema.tables
--     WHERE table_schema = 'public' AND table_name = 'barber_service_barber_prices') AS tabla,
--   (SELECT COUNT(*) FROM "barber_service_barber_prices") AS renglones;
