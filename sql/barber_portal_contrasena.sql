-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — «Mi cuenta» con contraseña (ws6-t2, 29-nov-2026)
-- Rama: feat/barber-portal-contrasena
--
-- QUÉ HACE: le pone a barber_clients cuatro columnas para que el cliente
-- entre a /b/<slug>/mi-cuenta con su teléfono + contraseña.
--   · "portalPasswordHash"       hash bcrypt (NUNCA la contraseña en claro).
--   · "portalPasswordMustChange" true = es la temporal que le dio la barbería:
--                                 al entrar se le pide poner la suya.
--   · "portalPasswordSetAt"      cuándo se puso o cambió. Las sesiones abiertas
--                                 ANTES de esa hora dejan de valer (así un
--                                 «Restablecer» saca a quien tuviera la vieja).
--   · "portalPasswordSetBy"      quién la puso: el id del usuario del panel
--                                 (barber_users.id) o 'cliente'. Es el rastro
--                                 de la acción (barber no tiene bitácora).
--
-- ORDEN: da igual. El código nuevo pregunta si las columnas existen
-- (information_schema) y, sin ellas, esconde el login con contraseña y deja
-- el de código como hoy. El código viejo ni las mira. Recomendado: después
-- del deploy.
--
-- Es idempotente (IF NOT EXISTS): pegarlo dos veces no hace nada la segunda.
-- ADD COLUMN con DEFAULT constante es solo metadatos en Postgres ≥ 11: no
-- reescribe la tabla. Con lock_timeout, si la tabla está ocupada falla en
-- 5 s en vez de hacer fila; se vuelve a pegar y ya.
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.barber_clients
  ADD COLUMN IF NOT EXISTS "portalPasswordHash"       TEXT,
  ADD COLUMN IF NOT EXISTS "portalPasswordMustChange" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "portalPasswordSetAt"      TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "portalPasswordSetBy"      TEXT;

COMMIT;

-- ── Verificación (debe dar 4 filas) ─────────────────────────────────────
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'barber_clients'
  AND column_name IN (
    'portalPasswordHash', 'portalPasswordMustChange',
    'portalPasswordSetAt', 'portalPasswordSetBy'
  )
ORDER BY column_name;

-- Y nadie tiene contraseña todavía (debe dar 0):
SELECT count(*) AS con_contrasena FROM public.barber_clients WHERE "portalPasswordHash" IS NOT NULL;
