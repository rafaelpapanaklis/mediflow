-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — HORAS MÍNIMAS PARA QUE EL CLIENTE CANCELE O CAMBIE
-- (ws6-t3, 1-dic-2026).
--
-- Una columna en barber_shops para el ajuste de Configuración «Horas para
-- cancelar o cambiar»: cuántas horas antes de su cita puede el cliente
-- cancelarla o moverla SOLO, por WhatsApp (bot y botones del recordatorio)
-- o desde «Mi cuenta».
--   0 (POR DEFECTO, decisión de Rafael) → siempre, mientras la cita no haya
--     empezado.
--   N de 1 a 72 → solo si faltan MÁS de N horas. Con 2, una cita de las 4:00
--     se cancela hasta la 1:59; desde las 2:00 se le da el teléfono.
-- Se lee y escribe con SQL crudo (src/lib/barber/cancelar-horas.ts): el
-- schema de Prisma no se toca.
--
-- ⚠️ Hasta hoy la regla era FIJA en 2 h para todas. Con el defecto 0, TODAS
-- las barberías (Barba Negra y Fénix incluidas) pasan a «siempre» en cuanto
-- sube el código, con o sin este SQL. Así lo decidió Rafael: nadie se toca a
-- mano; cada una sube su número en Configuración si lo quiere.
--
-- ORDEN: da igual (deploy o SQL primero). SIN este SQL el código vale 0 y lo
-- único que no se puede es cambiarlo; Configuración lo avisa.
--
-- Plano, aditivo e idempotente: se puede pegar dos veces (la segunda no hace
-- nada: el ADD COLUMN IF NOT EXISTS se salta entero, CHECK incluido). No
-- borra ni cambia ninguna fila: todas quedan en 0 por el DEFAULT.
-- Agregar una columna con DEFAULT constante es solo de catálogo (no reescribe
-- la tabla), pero pide un candado breve sobre barber_shops: lock_timeout
-- para no hacer fila detrás de una consulta larga. Si sale «canceling
-- statement due to lock timeout», vuelve a pegarlo en un momento.
-- Supabase → SQL Editor.
--
-- Para deshacerlo (el código vuelve a valer 0 para todas):
--   ALTER TABLE "barber_shops" DROP COLUMN IF EXISTS "cancelMinHours";
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE "barber_shops"
  ADD COLUMN IF NOT EXISTS "cancelMinHours" INTEGER NOT NULL DEFAULT 0
    CONSTRAINT "barber_shops_cancelMinHours_check" CHECK ("cancelMinHours" BETWEEN 0 AND 72);

COMMIT;

-- Comprobación (1 fila: integer, default 0, NO nullable):
-- SELECT column_name, data_type, column_default, is_nullable FROM information_schema.columns
--  WHERE table_name = 'barber_shops' AND column_name = 'cancelMinHours';
-- Y cuántas barberías tienen algo distinto de 0 (recién pegado: 0):
-- SELECT count(*) FROM "barber_shops" WHERE "cancelMinHours" <> 0;
