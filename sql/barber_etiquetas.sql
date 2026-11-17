-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — ETIQUETAS DE CLIENTE (ws6-t5 · idea 18, 17-nov-2026).
--
-- Rafael: «etiquetas libres con color (VIP, niño, barba…), varias por
-- cliente; filtro en Clientes; público "por etiqueta" en Campañas».
--
-- Dos tablas nuevas, ADITIVAS (no tocan "barber_clients"):
--
--   1. "barber_client_tags": el catálogo de etiquetas de cada sede (nombre
--      y color). El nombre no se repite en la misma sede (sin importar
--      mayúsculas).
--
--   2. "barber_client_tag_links": qué etiquetas tiene cada cliente (varias
--      por cliente). Borrar una etiqueta la quita de todos sus clientes;
--      borrar un cliente borra sus enlaces.
--
-- El código funciona ANTES de pegar esto: sin las tablas, Clientes y
-- Campañas se ven como hoy (sin etiquetas ni filtro).
--
-- Plano e idempotente: se puede pegar dos veces. Supabase → SQL Editor.
--
-- Para deshacerlo (no toca clientes, citas ni dinero):
--   DROP TABLE IF EXISTS "barber_client_tag_links";
--   DROP TABLE IF EXISTS "barber_client_tags";
-- ═══════════════════════════════════════════════════════════════════════

-- ── 1. Catálogo de etiquetas por sede ──────────────────────────────────
CREATE TABLE IF NOT EXISTS "barber_client_tags" (
    "id"           TEXT NOT NULL,
    "barbershopId" TEXT NOT NULL,
    "name"         TEXT NOT NULL,
    -- Uno de la paleta fija de la pantalla (#rrggbb).
    "color"        TEXT NOT NULL,
    "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_client_tags_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "barber_client_tags_barbershop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_client_tags_name_chk" CHECK (length(btrim("name")) BETWEEN 1 AND 30),
    CONSTRAINT "barber_client_tags_color_chk" CHECK ("color" ~ '^#[0-9a-f]{6}$')
);

-- El mismo nombre no se repite en una sede («VIP» y «vip» son la misma).
CREATE UNIQUE INDEX IF NOT EXISTS "barber_client_tags_shop_name_key"
    ON "barber_client_tags" ("barbershopId", lower(btrim("name")));

-- ── 2. Etiquetas de cada cliente ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS "barber_client_tag_links" (
    "clientId"     TEXT NOT NULL,
    "tagId"        TEXT NOT NULL,
    "barbershopId" TEXT NOT NULL,
    "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_client_tag_links_pkey" PRIMARY KEY ("clientId", "tagId"),
    CONSTRAINT "barber_client_tag_links_client_fkey"
        FOREIGN KEY ("clientId") REFERENCES "barber_clients"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_client_tag_links_tag_fkey"
        FOREIGN KEY ("tagId") REFERENCES "barber_client_tags"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_client_tag_links_barbershop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

-- «Clientes con la etiqueta X» (filtro de Clientes y público de Campañas).
CREATE INDEX IF NOT EXISTS "barber_client_tag_links_tag_idx"
    ON "barber_client_tag_links" ("barbershopId", "tagId");

-- Cerradas para el API público de Supabase (como las demás de barber).
ALTER TABLE "barber_client_tags" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "barber_client_tag_links" ENABLE ROW LEVEL SECURITY;

-- ── Comprobación (debe dar 2) ──────────────────────────────────────────
-- SELECT COUNT(*) FROM information_schema.tables
--  WHERE table_schema = 'public' AND table_name IN ('barber_client_tags', 'barber_client_tag_links');
