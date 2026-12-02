-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — ALTA AUTOMÁTICA de plantillas de WhatsApp y AVISO
-- cuando Meta rechaza, pausa o desactiva una (ws6-t5, 29-nov-2026).
--
-- Una fila por WABA. "scope" = barbershopId (número propio, OWN_WABA) o
-- 'platform' (la WABA de DaleControl). Por eso NO lleva llave foránea a
-- barber_shops: 'platform' no es una barbería. Una fila de una barbería
-- borrada no estorba (nadie la vuelve a leer).
--
--   lastRunAt        última pasada del alta (tope: 1 vez por hora por WABA
--                    fuera del cron diario)
--   lastResult       lo que hizo esa pasada (registro: altas y fallidas)
--   missing          plantillas que Meta contestó #132001 al mandar
--                    { "dc_barber_codigo_acceso": "2026-11-29T22:49:00Z" }
--   marketingWanted  la barbería marcó alguna vez «Incluir también las de
--                    promoción» al dar de alta
--   statuses         último estado visto de cada plantilla
--                    { "<nombre>": { "status": "REJECTED", "reason": "…", "at": "…" } }
--   dismissed        avisos que la barbería cerró { "<nombre>": "REJECTED" }
--
-- ORDEN: da igual. El código funciona ANTES de pegarlo: sin la tabla, el cron
-- diario y el botón siguen dando de alta (sin tope por hora, sin marcas ni
-- avisos) y la pantalla WhatsApp NO llama a Meta sola. Lo más útil es pegarlo
-- ANTES o junto con el deploy.
--
-- Plano e idempotente: se puede pegar las veces que sea.
-- Se lee y escribe con SQL crudo desde src/lib/barber/wa-plantillas-estado.ts;
-- NO está en prisma/schema.prisma (un `prisma db push` en desarrollo la
-- borraría: vuelve a correr este archivo).
--
-- Para deshacerlo:  DROP TABLE IF EXISTS "barber_wa_plantillas_estado";
-- (No se pierde nada de Meta ni de los mensajes: solo el tope, las marcas y
-- los avisos cerrados.)
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
-- LOCAL: muere con la transacción (nada de SET de sesión por el pooler).
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "barber_wa_plantillas_estado" (
    "scope"           TEXT NOT NULL,
    "lastRunAt"       TIMESTAMP(3),
    "lastResult"      JSONB,
    "missing"         JSONB NOT NULL DEFAULT '{}'::jsonb,
    "marketingWanted" BOOLEAN NOT NULL DEFAULT false,
    "statuses"        JSONB NOT NULL DEFAULT '{}'::jsonb,
    "dismissed"       JSONB NOT NULL DEFAULT '{}'::jsonb,
    "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "barber_wa_plantillas_estado_pkey" PRIMARY KEY ("scope")
);

-- Igual que el resto de las tablas del vertical: solo el servidor (Prisma con
-- la conexión de servicio) la toca; nada de leerla desde el navegador.
ALTER TABLE "barber_wa_plantillas_estado" ENABLE ROW LEVEL SECURITY;

COMMIT;

-- ── Verificación (debe devolver: existe = true, rls = true, filas >= 0) ──
SELECT
  to_regclass('public.barber_wa_plantillas_estado') IS NOT NULL AS "existe",
  (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.barber_wa_plantillas_estado')) AS "rls",
  (SELECT COUNT(*) FROM "barber_wa_plantillas_estado") AS "filas";
