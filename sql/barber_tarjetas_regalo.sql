-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — TARJETAS DE REGALO (ws6-t1 regalo, 17-nov-2026).
--
-- Rafael (idea 15): «se venden en Caja (monto libre o fijo), código + QR
-- impresos y/o por WhatsApp. Igual que los anticipos: el dinero entra a caja
-- al venderse pero NO es venta/ganancia; cuenta como venta cuando se usa […]
-- puede usarse en partes. Sin vencimiento por defecto (el dueño puede
-- ponerle). Cancelar una venta de tarjeta solo si no se ha usado.»
--
-- Tres tablas NUEVAS, nada más (no toca barber_sales ni el enum de método de
-- pago):
--
--   1. "barber_gift_cards": cada tarjeta, con su código (único por sede), el
--      monto con que se vendió, el SALDO que le queda, vencimiento opcional,
--      para quién es y el ticket de Caja que la vendió.
--   2. "barber_gift_card_moves": cada uso (USE) y cada devolución de un uso
--      por cancelar el ticket que la usó (RESTORE). Es la historia de la
--      tarjeta; el saldo de la tarjeta = monto − Σ USE + Σ RESTORE.
--   3. "barber_gift_card_settings": los montos fijos que el dueño deja
--      listos en Caja y si se permite monto libre.
--
-- El dinero vive en los TICKETS (barber_sales), como el anticipo: la venta
-- de la tarjeta es un ticket de mostrador (subtotal 0, total = lo cobrado) y
-- el uso baja el total del ticket de la visita. Estas tablas no suman nada
-- al corte por sí solas.
--
-- El código funciona ANTES de pegar esto: sin las tablas, Caja no enseña la
-- pestaña «Tarjetas de regalo» ni el campo para cobrar con una, y todo se ve
-- como hoy.
--
-- Plano e idempotente: se puede pegar dos veces. Supabase → SQL Editor.
--
-- Para deshacerlo (antes, cancela en Caja las tarjetas vendidas que no se
-- hayan usado; los tickets se quedan):
--   DROP TABLE IF EXISTS "barber_gift_card_moves";
--   DROP TABLE IF EXISTS "barber_gift_card_settings";
--   DROP TABLE IF EXISTS "barber_gift_cards";
-- ═══════════════════════════════════════════════════════════════════════

-- ── 1. Tarjetas ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "barber_gift_cards" (
    "id"                TEXT NOT NULL,
    "barbershopId"      TEXT NOT NULL,
    -- «ABCD-EFGH» (sin 0/O ni 1/I/L).
    "code"              TEXT NOT NULL,
    "amount"            DECIMAL(10,2) NOT NULL,
    "balance"           DECIMAL(10,2) NOT NULL,
    "status"            TEXT NOT NULL DEFAULT 'ACTIVE',
    -- NULL = no vence (el default). Si trae fecha, vale HASTA ese instante.
    "expiresAt"         TIMESTAMPTZ,
    "buyerClientId"     TEXT,
    "recipientName"     TEXT,
    "recipientPhone"    TEXT,
    "message"           TEXT,
    -- Ticket de Caja que la vendió.
    "saleId"            TEXT,
    "createdByUserId"   TEXT,
    "createdAt"         TIMESTAMPTZ NOT NULL DEFAULT now(),
    "cancelledAt"       TIMESTAMPTZ,
    "cancelledByUserId" TEXT,
    CONSTRAINT "barber_gift_cards_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "barber_gift_cards_barbershop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_gift_cards_buyer_fkey"
        FOREIGN KEY ("buyerClientId") REFERENCES "barber_clients"("id")
        ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "barber_gift_cards_sale_fkey"
        FOREIGN KEY ("saleId") REFERENCES "barber_sales"("id")
        ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "barber_gift_cards_code_chk" CHECK ("code" ~ '^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$'),
    CONSTRAINT "barber_gift_cards_amount_chk" CHECK ("amount" > 0 AND "amount" <= 50000),
    CONSTRAINT "barber_gift_cards_balance_chk" CHECK ("balance" >= 0 AND "balance" <= "amount"),
    CONSTRAINT "barber_gift_cards_status_chk" CHECK ("status" IN ('ACTIVE', 'CANCELLED')),
    CONSTRAINT "barber_gift_cards_text_chk" CHECK (
        ("recipientName" IS NULL OR char_length("recipientName") <= 200)
        AND ("recipientPhone" IS NULL OR char_length("recipientPhone") <= 20)
        AND ("message" IS NULL OR char_length("message") <= 200)
    )
);

-- El código no se repite dentro de la sede.
CREATE UNIQUE INDEX IF NOT EXISTS "barber_gift_cards_shop_code_key"
    ON "barber_gift_cards" ("barbershopId", "code");
CREATE INDEX IF NOT EXISTS "barber_gift_cards_shop_created_idx"
    ON "barber_gift_cards" ("barbershopId", "createdAt");
CREATE INDEX IF NOT EXISTS "barber_gift_cards_sale_idx"
    ON "barber_gift_cards" ("saleId");

-- ── 2. Usos y devoluciones ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "barber_gift_card_moves" (
    "id"            TEXT NOT NULL,
    "giftCardId"    TEXT NOT NULL,
    "barbershopId"  TEXT NOT NULL,
    -- Ticket que la usó (USE) o el que se canceló y la devolvió (RESTORE).
    "saleId"        TEXT,
    "kind"          TEXT NOT NULL,
    "amount"        DECIMAL(10,2) NOT NULL,
    "userId"        TEXT,
    "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_gift_card_moves_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "barber_gift_card_moves_card_fkey"
        FOREIGN KEY ("giftCardId") REFERENCES "barber_gift_cards"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_gift_card_moves_barbershop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_gift_card_moves_sale_fkey"
        FOREIGN KEY ("saleId") REFERENCES "barber_sales"("id")
        ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "barber_gift_card_moves_kind_chk" CHECK ("kind" IN ('USE', 'RESTORE')),
    CONSTRAINT "barber_gift_card_moves_amount_chk" CHECK ("amount" > 0)
);

CREATE INDEX IF NOT EXISTS "barber_gift_card_moves_card_idx"
    ON "barber_gift_card_moves" ("giftCardId", "createdAt");
CREATE INDEX IF NOT EXISTS "barber_gift_card_moves_sale_idx"
    ON "barber_gift_card_moves" ("saleId");
CREATE INDEX IF NOT EXISTS "barber_gift_card_moves_shop_created_idx"
    ON "barber_gift_card_moves" ("barbershopId", "createdAt");

-- ── 3. Montos fijos de la sede ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "barber_gift_card_settings" (
    "barbershopId"  TEXT NOT NULL,
    -- Montos que salen como botones al vender (hasta 6). Vacío = solo monto libre.
    "presets"       DECIMAL(10,2)[] NOT NULL DEFAULT '{}',
    -- false = solo se venden los montos fijos.
    "allowCustom"   BOOLEAN NOT NULL DEFAULT true,
    "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_gift_card_settings_pkey" PRIMARY KEY ("barbershopId"),
    CONSTRAINT "barber_gift_card_settings_barbershop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_gift_card_settings_presets_chk" CHECK (cardinality("presets") <= 6)
);

-- Igual que el resto de las tablas del vertical: solo el servidor (Prisma con
-- la conexión de servicio) las toca; nada de leerlas desde el navegador.
ALTER TABLE "barber_gift_cards" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "barber_gift_card_moves" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "barber_gift_card_settings" ENABLE ROW LEVEL SECURITY;

-- ── Comprobación (pégala aparte; debe dar 3 | 3 | 0 | 0) ───────────────
-- SELECT
--   (SELECT COUNT(*) FROM information_schema.tables
--     WHERE table_schema = 'public'
--       AND table_name IN ('barber_gift_cards', 'barber_gift_card_moves', 'barber_gift_card_settings')) AS tablas,
--   (SELECT COUNT(*) FROM pg_class
--     WHERE relname IN ('barber_gift_cards', 'barber_gift_card_moves', 'barber_gift_card_settings')
--       AND relrowsecurity) AS con_rls,
--   (SELECT COUNT(*) FROM "barber_gift_cards") AS tarjetas,
--   (SELECT COUNT(*) FROM "barber_gift_card_moves") AS movimientos;
