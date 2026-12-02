-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — de qué anuncio llegó cada barbería (ws6-t5, 29-nov-2026)
-- ═══════════════════════════════════════════════════════════════════════
--
-- ⚠️ Lo aplica Rafael, pegándolo en el SQL editor de Supabase. La terminal no
--    toca la base.
--
-- PARA QUÉ: el alta de barbería (/api/barber/auth/register) guarda aquí
-- utm_source / utm_medium / utm_campaign / utm_content, fbclid y gclid de la
-- PRIMERA visita con anuncio (a /barberias, al blog o a /barber/registro), y
-- /admin/barberias/[id] lo enseña como «Origen» («Meta · campaña · anuncio»,
-- igual que el dental). Ver src/lib/barber/origen-core.ts.
--
-- TABLA NUEVA y no columnas en "barber_shops" (mismo criterio que
-- clinic_ads_clicks del dental): una columna nueva en el modelo Barbershop de
-- Prisma tumbaría todas las lecturas de barbería mientras este SQL no esté
-- pegado. El código usa SQL crudo, pregunta antes si la tabla existe
-- (to_regclass) y sin ella el alta sigue igual y la ficha dice «Sin dato».
--
-- ORDEN: antes o después del deploy, da igual. Lo que se pierde mientras no
-- esté: el origen de las altas de ese rato (no se puede recuperar después).
-- Barberías dadas de alta antes de esto: sin fila → «Sin dato».
-- OJO: cada instancia del servidor recuerda «la tabla no existe» hasta 10 min.
-- Recién pegado, las altas y la ficha pueden tardar hasta 10 min en usarla.
--
-- Idempotente: se puede pegar dos veces. No borra ni cambia nada existente.
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "barber_origen" (
  "barbershopId" text        PRIMARY KEY REFERENCES "barber_shops" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "utmSource"    text,
  "utmMedium"    text,
  "utmCampaign"  text,
  "utmContent"   text,
  "fbclid"       text,
  "gclid"        text,
  -- Ruta donde aterrizó en esa primera visita (/barberias, /barberias/blog/…).
  "landingPath"  text,
  -- Cuándo fue esa primera visita (no cuándo se registró).
  "firstSeenAt"  timestamptz,
  -- De dónde salió el dato: 'navegador' (localStorage de la primera visita),
  -- 'cookies' (las de anuncio del dental) o 'ninguna' (orgánico).
  "fuente"       text        NOT NULL DEFAULT 'ninguna',
  -- Cuándo se guardó = el alta.
  "createdAt"    timestamptz NOT NULL DEFAULT now()
);

-- Deny-all para anon/authenticated (Prisma entra como postgres y salta RLS).
-- Con RLS activo y SIN políticas nadie más lee ni escribe esta tabla.
ALTER TABLE "barber_origen" ENABLE ROW LEVEL SECURITY;

COMMIT;

-- Verificación (solo lectura): debe salir 1 fila con rls = true y 0 filas al principio.
-- SELECT c.relname, c.relrowsecurity AS rls,
--        (SELECT count(*) FROM "barber_origen") AS filas
--   FROM pg_class c WHERE c.relname = 'barber_origen';
--
-- Las últimas altas con su origen:
-- SELECT s."name", o."utmSource", o."utmCampaign", o."utmContent",
--        (o."fbclid" IS NOT NULL) AS meta, (o."gclid" IS NOT NULL) AS google,
--        o."landingPath", o."firstSeenAt", o."fuente", o."createdAt"
--   FROM "barber_origen" o JOIN "barber_shops" s ON s."id" = o."barbershopId"
--  ORDER BY o."createdAt" DESC LIMIT 20;
