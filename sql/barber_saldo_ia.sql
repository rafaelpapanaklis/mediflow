-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — SALDO IA (ws6-t8, 17-nov-2026).
--
-- Rafael: «traer lo de dental a barbería … cómo cobra». El bot de WhatsApp
-- de la barbería gasta de un MONEDERO prepago en pesos cuando contesta con
-- IA libre o transcribe una nota de voz (agendar y las preguntas frecuentes
-- siguen siendo gratis). Mismo modelo que el Saldo IA del dental, en tablas
-- PROPIAS de barber: las ai_* del dental no se tocan.
--
-- Cuatro tablas nuevas, ADITIVAS (no tocan ninguna tabla que ya exista):
--
--   1. "barber_ia_wallets"   — un monedero por barbería RAÍZ (la matriz; las
--      sedes gastan del mismo). Saldo en centavos MXN que NUNCA baja de 0.
--   2. "barber_ia_wallet_tx" — el libro mayor: regalo, recargas, consumo y
--      ajustes del admin. Sus índices ÚNICOS parciales son los candados de
--      dinero: el regalo una vez por barbería, cada pago (payment_intent de
--      Stripe, pago de Mercado Pago, aviso SPEI) se abona una sola vez y un
--      mismo mensaje del bot no se cobra dos veces.
--   3. "barber_ia_holds"     — reservas de saldo mientras se llama a Claude
--      (caducan solas a los 3 minutos).
--   4. "barber_ia_topups"    — recargas en curso (tarjeta, Mercado Pago,
--      SPEI) y su estado.
--
-- El código funciona ANTES de pegar esto: sin las tablas el bot hace lo de
-- hoy (con su tope diario) y la pantalla «Saldo IA» dice que falta activarlo.
-- El regalo de $5 NO se da aquí: se da una sola vez al crear el monedero de
-- cada barbería con la suscripción activa (también a las que ya existen).
--
-- Plano e idempotente: se puede pegar dos veces. Supabase → SQL Editor.
--
-- Para deshacerlo (OJO: borra saldos y recargas ya abonadas):
--   DROP TABLE IF EXISTS "barber_ia_topups";
--   DROP TABLE IF EXISTS "barber_ia_holds";
--   DROP TABLE IF EXISTS "barber_ia_wallet_tx";
--   DROP TABLE IF EXISTS "barber_ia_wallets";
-- ═══════════════════════════════════════════════════════════════════════

-- ── 1. Monedero por barbería raíz ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS "barber_ia_wallets" (
    "barbershopId"               TEXT NOT NULL,
    "balanceCents"               INTEGER NOT NULL DEFAULT 0,
    -- ACTIVE | SUSPENDED (lo suspende DaleControl desde /admin/barberias).
    "status"                     TEXT NOT NULL DEFAULT 'ACTIVE',
    -- Auto-recarga con la tarjeta guardada (Stripe de barber).
    "autoRecharge"               BOOLEAN NOT NULL DEFAULT false,
    "autoRechargeAmountCents"    INTEGER NOT NULL DEFAULT 20000,
    "autoRechargeThresholdCents" INTEGER NOT NULL DEFAULT 5000,
    "stripeCustomerId"           TEXT,
    "stripePaymentMethodId"      TEXT,
    "cardBrand"                  TEXT,
    "cardLast4"                  TEXT,
    "autoRechargeFailures"       INTEGER NOT NULL DEFAULT 0,
    "autoRechargeLastAttemptAt"  TIMESTAMPTZ,
    "autoRechargeLastError"      TEXT,
    -- Aviso de saldo bajo: umbral y cuándo se avisó (se rearma al subir).
    "lowBalanceCents"            INTEGER NOT NULL DEFAULT 5000,
    "lowBalanceNotifiedAt"       TIMESTAMPTZ,
    -- Cuándo se dio el regalo de bienvenida (null = todavía no).
    "giftGrantedAt"              TIMESTAMPTZ,
    "createdAt"                  TIMESTAMPTZ NOT NULL DEFAULT now(),
    "updatedAt"                  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_ia_wallets_pkey" PRIMARY KEY ("barbershopId"),
    CONSTRAINT "barber_ia_wallets_shop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    -- El saldo NUNCA queda negativo (candado de la base, además del código).
    CONSTRAINT "barber_ia_wallets_balance_chk" CHECK ("balanceCents" >= 0),
    CONSTRAINT "barber_ia_wallets_status_chk" CHECK ("status" IN ('ACTIVE', 'SUSPENDED')),
    CONSTRAINT "barber_ia_wallets_auto_chk"
        CHECK ("autoRechargeAmountCents" BETWEEN 0 AND 2000000
           AND "autoRechargeThresholdCents" BETWEEN 0 AND 500000
           AND "lowBalanceCents" BETWEEN 0 AND 500000
           AND "autoRechargeFailures" >= 0)
);

-- ── 2. Libro mayor ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "barber_ia_wallet_tx" (
    "id"                TEXT NOT NULL,
    -- Siempre la RAÍZ (dueña del monedero).
    "barbershopId"      TEXT NOT NULL,
    -- La sede de donde salió el gasto (para el desglose); en recargas, la raíz.
    "sedeId"            TEXT,
    -- GIFT | TOPUP | CHARGE | ADJUST
    "type"              TEXT NOT NULL,
    -- GIFT | STRIPE | MERCADOPAGO | SPEI | USAGE | ADMIN
    "source"            TEXT NOT NULL,
    -- En consumo: bot_respuesta | bot_nota_voz.
    "concepto"          TEXT,
    -- Con signo: + entra, − sale.
    "amountCents"       INTEGER NOT NULL,
    "balanceAfterCents" INTEGER NOT NULL,
    -- Candado de idempotencia (payment_intent, pago de MP, topup SPEI,
    -- referencia del mensaje, clave del ajuste…).
    "reference"         TEXT,
    "metadata"          JSONB,
    "createdByUserId"   TEXT,
    "createdAt"         TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_ia_wallet_tx_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "barber_ia_wallet_tx_shop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_ia_wallet_tx_type_chk" CHECK ("type" IN ('GIFT', 'TOPUP', 'CHARGE', 'ADJUST')),
    CONSTRAINT "barber_ia_wallet_tx_source_chk"
        CHECK ("source" IN ('GIFT', 'STRIPE', 'MERCADOPAGO', 'SPEI', 'USAGE', 'ADMIN')),
    CONSTRAINT "barber_ia_wallet_tx_balance_chk" CHECK ("balanceAfterCents" >= 0),
    CONSTRAINT "barber_ia_wallet_tx_sign_chk"
        CHECK (("type" IN ('GIFT', 'TOPUP') AND "amountCents" > 0)
            OR ("type" = 'CHARGE' AND "amountCents" <= 0)
            OR ("type" = 'ADJUST' AND "amountCents" <> 0))
);

-- Candado del REGALO: una sola fila GIFT por barbería, para siempre.
CREATE UNIQUE INDEX IF NOT EXISTS "barber_ia_wallet_tx_gift_key"
    ON "barber_ia_wallet_tx" ("barbershopId") WHERE "type" = 'GIFT';
-- Candado de las RECARGAS: cada pago se abona una sola vez (por pasarela).
CREATE UNIQUE INDEX IF NOT EXISTS "barber_ia_wallet_tx_topup_key"
    ON "barber_ia_wallet_tx" ("source", "reference") WHERE "type" = 'TOPUP';
-- Candado del CONSUMO: un mismo mensaje no se cobra dos veces.
CREATE UNIQUE INDEX IF NOT EXISTS "barber_ia_wallet_tx_charge_key"
    ON "barber_ia_wallet_tx" ("barbershopId", "reference") WHERE "type" = 'CHARGE';
-- Candado de los AJUSTES del admin: el doble clic no ajusta dos veces.
CREATE UNIQUE INDEX IF NOT EXISTS "barber_ia_wallet_tx_adjust_key"
    ON "barber_ia_wallet_tx" ("barbershopId", "reference") WHERE "type" = 'ADJUST';
-- Pantalla y admin: movimientos de una barbería por fecha.
CREATE INDEX IF NOT EXISTS "barber_ia_wallet_tx_shop_created_idx"
    ON "barber_ia_wallet_tx" ("barbershopId", "createdAt" DESC);

-- ── 3. Reservas mientras se llama a Claude ─────────────────────────────
CREATE TABLE IF NOT EXISTS "barber_ia_holds" (
    "id"           TEXT NOT NULL,
    "barbershopId" TEXT NOT NULL,
    "sedeId"       TEXT,
    "concepto"     TEXT,
    "amountCents"  INTEGER NOT NULL,
    "expiresAt"    TIMESTAMPTZ NOT NULL,
    "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_ia_holds_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "barber_ia_holds_shop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_ia_holds_amount_chk" CHECK ("amountCents" > 0)
);
CREATE INDEX IF NOT EXISTS "barber_ia_holds_shop_expires_idx"
    ON "barber_ia_holds" ("barbershopId", "expiresAt");

-- ── 4. Recargas en curso ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "barber_ia_topups" (
    "id"              TEXT NOT NULL,
    "barbershopId"    TEXT NOT NULL,
    -- STRIPE (checkout) | STRIPE_AUTO (auto-recarga) | MERCADOPAGO | SPEI
    "provider"        TEXT NOT NULL,
    "amountCents"     INTEGER NOT NULL,
    -- PENDING | PAID | FAILED | CANCELED
    "status"          TEXT NOT NULL DEFAULT 'PENDING',
    -- Sesión de Checkout / preferencia de MP / PaymentIntent de la auto-recarga.
    "externalId"      TEXT,
    -- El pago que se abonó (payment_intent de Stripe, id de pago de MP).
    "paymentRef"      TEXT,
    -- SPEI: clave de rastreo o referencia que escribió la barbería.
    "speiReference"   TEXT,
    "note"            TEXT,
    "failureReason"   TEXT,
    -- Auto-recarga: cliente y tarjeta con los que se mandó el cobro (para releerlo).
    "metadata"        JSONB,
    "createdByUserId" TEXT,
    "reviewedBy"      TEXT,
    "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
    "updatedAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
    "paidAt"          TIMESTAMPTZ,
    CONSTRAINT "barber_ia_topups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "barber_ia_topups_shop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_ia_topups_provider_chk"
        CHECK ("provider" IN ('STRIPE', 'STRIPE_AUTO', 'MERCADOPAGO', 'SPEI')),
    CONSTRAINT "barber_ia_topups_status_chk"
        CHECK ("status" IN ('PENDING', 'PAID', 'FAILED', 'CANCELED')),
    CONSTRAINT "barber_ia_topups_amount_chk" CHECK ("amountCents" > 0 AND "amountCents" <= 2000000)
);
CREATE INDEX IF NOT EXISTS "barber_ia_topups_shop_created_idx"
    ON "barber_ia_topups" ("barbershopId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "barber_ia_topups_pending_idx"
    ON "barber_ia_topups" ("status", "provider") WHERE "status" = 'PENDING';

-- Cerradas para el API público de Supabase (como las demás de barber): sin
-- políticas = nadie desde anon/authenticated; el servidor entra con su rol.
ALTER TABLE "barber_ia_wallets"   ENABLE ROW LEVEL SECURITY;
ALTER TABLE "barber_ia_wallet_tx" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "barber_ia_holds"     ENABLE ROW LEVEL SECURITY;
ALTER TABLE "barber_ia_topups"    ENABLE ROW LEVEL SECURITY;

-- ── Comprobación (debe dar 4 y luego 4) ────────────────────────────────
-- SELECT COUNT(*) FROM information_schema.tables
--  WHERE table_schema = 'public'
--    AND table_name IN ('barber_ia_wallets', 'barber_ia_wallet_tx', 'barber_ia_holds', 'barber_ia_topups');
-- SELECT COUNT(*) FROM pg_indexes
--  WHERE tablename = 'barber_ia_wallet_tx'
--    AND indexname IN ('barber_ia_wallet_tx_gift_key', 'barber_ia_wallet_tx_topup_key',
--                      'barber_ia_wallet_tx_charge_key', 'barber_ia_wallet_tx_adjust_key');
