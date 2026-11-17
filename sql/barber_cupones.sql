-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — CUPONES (ws6-t1 regalo, idea 16, 17-nov-2026).
--
-- Rafael: «Cupones: código, % o $, vigencia, usos máximos y 1 por cliente;
-- servicios a los que aplica. Se usa en la reserva pública (muestra el precio
-- con descuento) y en Caja (se aplica al ticket). Reportes: usos y descuento
-- total.»
--
-- Dos tablas NUEVAS (no toca barber_sales ni barber_appointments):
--
--   1. "barber_coupons": el cupón de la sede. "kind" PERCENT (value = %) o
--      AMOUNT (value = pesos). Vigencia opcional [startsAt, endsAt). Usos
--      máximos opcional. "onePerClient" = una vez por cliente (teléfono).
--      "serviceIds" vacío = aplica a todos los servicios (nunca a productos).
--   2. "barber_coupon_uses": cada uso. RESERVED = lo apartó una reserva
--      pública (se cobra con el cupón en Caja); USED = ya está en un ticket
--      (con su descuento real); RELEASED = se canceló el ticket que lo usó.
--      Una reserva cancelada o «no llegó» deja de contar sola (se mira el
--      estado de la cita), sin tocar esta tabla.
--
-- El dinero vive en el TICKET: el cupón es una línea «Cupón · CÓDIGO»
-- negativa (un descuento más: corte, Inicio y Reportes lo cuentan como
-- descuento, igual que el descuento a mano).
--
-- El código funciona ANTES de pegar esto: sin las tablas, Caja no enseña la
-- pestaña «Cupones» ni el campo, y la reserva pública no pide cupón.
--
-- Plano e idempotente: se puede pegar dos veces. Supabase → SQL Editor.
--
-- Para deshacerlo (los tickets se quedan con su línea de cupón):
--   DROP TABLE IF EXISTS "barber_coupon_uses";
--   DROP TABLE IF EXISTS "barber_coupons";
-- ═══════════════════════════════════════════════════════════════════════

-- ── 1. Cupones ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "barber_coupons" (
    "id"               TEXT NOT NULL,
    "barbershopId"     TEXT NOT NULL,
    "code"             TEXT NOT NULL,
    "kind"             TEXT NOT NULL,
    "value"            DECIMAL(10,2) NOT NULL,
    "startsAt"         TIMESTAMPTZ,
    "endsAt"           TIMESTAMPTZ,
    "maxUses"          INTEGER,
    "onePerClient"     BOOLEAN NOT NULL DEFAULT true,
    "serviceIds"       TEXT[] NOT NULL DEFAULT '{}',
    "isActive"         BOOLEAN NOT NULL DEFAULT true,
    "note"             TEXT,
    "createdByUserId"  TEXT,
    "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT now(),
    "updatedAt"        TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_coupons_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "barber_coupons_barbershop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_coupons_code_chk" CHECK ("code" ~ '^[A-Z0-9][A-Z0-9-]{2,19}$'),
    CONSTRAINT "barber_coupons_kind_chk" CHECK ("kind" IN ('PERCENT', 'AMOUNT')),
    CONSTRAINT "barber_coupons_value_chk" CHECK (
        "value" > 0 AND ("kind" <> 'PERCENT' OR "value" <= 100) AND "value" <= 50000
    ),
    CONSTRAINT "barber_coupons_dates_chk" CHECK ("startsAt" IS NULL OR "endsAt" IS NULL OR "startsAt" < "endsAt"),
    CONSTRAINT "barber_coupons_max_chk" CHECK ("maxUses" IS NULL OR "maxUses" > 0),
    CONSTRAINT "barber_coupons_note_chk" CHECK ("note" IS NULL OR char_length("note") <= 200)
);

-- El código no se repite dentro de la sede.
CREATE UNIQUE INDEX IF NOT EXISTS "barber_coupons_shop_code_key"
    ON "barber_coupons" ("barbershopId", "code");

-- ── 2. Usos ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "barber_coupon_uses" (
    "id"             TEXT NOT NULL,
    "couponId"       TEXT NOT NULL,
    "barbershopId"   TEXT NOT NULL,
    "clientId"       TEXT,
    -- Teléfono a 10 dígitos (la regla «1 por cliente» también lo mira).
    "phone"          TEXT,
    "appointmentId"  TEXT,
    "saleId"         TEXT,
    "status"         TEXT NOT NULL,
    -- RESERVED: descuento estimado al reservar; USED: el del ticket.
    "discount"       DECIMAL(10,2) NOT NULL DEFAULT 0,
    "createdAt"      TIMESTAMPTZ NOT NULL DEFAULT now(),
    "usedAt"         TIMESTAMPTZ,
    CONSTRAINT "barber_coupon_uses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "barber_coupon_uses_coupon_fkey"
        FOREIGN KEY ("couponId") REFERENCES "barber_coupons"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_coupon_uses_barbershop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_coupon_uses_client_fkey"
        FOREIGN KEY ("clientId") REFERENCES "barber_clients"("id")
        ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "barber_coupon_uses_appointment_fkey"
        FOREIGN KEY ("appointmentId") REFERENCES "barber_appointments"("id")
        ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "barber_coupon_uses_sale_fkey"
        FOREIGN KEY ("saleId") REFERENCES "barber_sales"("id")
        ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "barber_coupon_uses_status_chk" CHECK ("status" IN ('RESERVED', 'USED', 'RELEASED')),
    CONSTRAINT "barber_coupon_uses_discount_chk" CHECK ("discount" >= 0)
);

CREATE INDEX IF NOT EXISTS "barber_coupon_uses_coupon_idx"
    ON "barber_coupon_uses" ("couponId", "status");
CREATE INDEX IF NOT EXISTS "barber_coupon_uses_sale_idx"
    ON "barber_coupon_uses" ("saleId");
CREATE INDEX IF NOT EXISTS "barber_coupon_uses_appointment_idx"
    ON "barber_coupon_uses" ("appointmentId");
CREATE INDEX IF NOT EXISTS "barber_coupon_uses_shop_used_idx"
    ON "barber_coupon_uses" ("barbershopId", "usedAt");

-- Igual que el resto de las tablas del vertical: solo el servidor las toca.
ALTER TABLE "barber_coupons" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "barber_coupon_uses" ENABLE ROW LEVEL SECURITY;

-- ── Comprobación (pégala aparte; debe dar 2 | 2 | 0) ────────────────────
-- SELECT
--   (SELECT COUNT(*) FROM information_schema.tables
--     WHERE table_schema = 'public' AND table_name IN ('barber_coupons', 'barber_coupon_uses')) AS tablas,
--   (SELECT COUNT(*) FROM pg_class
--     WHERE relname IN ('barber_coupons', 'barber_coupon_uses') AND relrowsecurity) AS con_rls,
--   (SELECT COUNT(*) FROM "barber_coupons") AS cupones;
