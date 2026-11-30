-- ═══════════════════════════════════════════════════════════════════════
-- Centro de Ayuda DaleControl (dalecontrol.com/ayuda y /dashboard/ayuda)
-- — schema. ws1-t1, 25-nov-2026.
-- IDEMPOTENTE: seguro re-correr en el SQL editor de Supabase.
--
-- Equivalente del modelo Prisma HelpArticle (al final de
-- prisma/schema.prisma). Contenido GLOBAL de marca, como blog_posts: NO lleva
-- clinicId ni relación a Clinic — no es multi-tenant. Lo lee todo internet.
--
-- Los artículos NO van aquí: entran con el SQL que genera
--   npx tsx scripts/ayuda-articulos-a-sql.ts <carpeta-de-los-.md>
-- (INSERT … ON CONFLICT ("slug") DO UPDATE), así que agregar o corregir un
-- artículo no necesita push.
--
-- `status` es TEXT con CHECK (published | draft), igual que blog_posts.
-- Nota sobre $$: un único delimitador `$ha$` y NUNCA bloques DO anidados
-- (el parser SQL de Supabase rompe con $$ anidado).
-- ═══════════════════════════════════════════════════════════════════════


-- ── Tabla ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "help_articles" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "capitulo" INTEGER NOT NULL,
    "capituloTitulo" TEXT NOT NULL,
    "titulo" TEXT NOT NULL,
    "metaTitle" TEXT NOT NULL,
    "metaDescription" TEXT NOT NULL,
    "keywords" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "resumen" TEXT NOT NULL,
    "video" TEXT,
    "contentMd" TEXT NOT NULL,
    "orden" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "help_articles_pkey" PRIMARY KEY ("id")
);


-- ── Constraints ───────────────────────────────────────────────────────

-- Mismo regex que valida la app (src/lib/ayuda/tipos.ts): el slug va directo
-- a la URL pública /ayuda/<slug>.
DO $ha$
BEGIN
  ALTER TABLE "help_articles"
    ADD CONSTRAINT "help_articles_slug_format_check"
    CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length("slug") <= 90);
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$ha$;

DO $ha$
BEGIN
  ALTER TABLE "help_articles"
    ADD CONSTRAINT "help_articles_status_check"
    CHECK ("status" IN ('draft', 'published'));
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$ha$;

DO $ha$
BEGIN
  ALTER TABLE "help_articles"
    ADD CONSTRAINT "help_articles_numero_format_check"
    CHECK ("numero" ~ '^[0-9]{1,3}\.[0-9]{1,3}$');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$ha$;


-- ── Índices ───────────────────────────────────────────────────────────

CREATE UNIQUE INDEX IF NOT EXISTS "help_articles_slug_key"
    ON "help_articles"("slug");

-- Índice público y sitemap: status='published' ORDER BY capitulo, orden.
CREATE INDEX IF NOT EXISTS "help_articles_status_capitulo_orden_idx"
    ON "help_articles"("status", "capitulo", "orden");


-- ── RLS deny-all ──────────────────────────────────────────────────────
-- Patrón del repo: la app entra SIEMPRE por Prisma + service role, que
-- bypassa RLS. Con RLS habilitada y CERO policies, anon / authenticated no
-- leen ni escriben vía PostgREST (los borradores no se filtran por ahí).
ALTER TABLE "help_articles" ENABLE ROW LEVEL SECURITY;


-- ═══════════════════════════════════════════════════════════════════════
-- Verificación post-aplicación:
--   SELECT count(*) FROM "help_articles";                  -- 0 al inicio
--   SELECT relrowsecurity FROM pg_class
--     WHERE relname = 'help_articles';                     -- t
--   SELECT indexname FROM pg_indexes
--     WHERE tablename = 'help_articles';                   -- 3 (pkey + 2)
-- ═══════════════════════════════════════════════════════════════════════
