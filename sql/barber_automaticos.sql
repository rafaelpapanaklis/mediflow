-- ws6-t4 automáticos · 17-nov-2026 — Mensajes automáticos de la barbería:
--   4 · Reseña en Google (2 h después de una visita completada y cobrada).
--   5 · «Ya te toca» (intervalo de siempre + 7 días sin cita futura).
--   6 · Cumpleaños (el día del cumpleaños a las 10:00 de la barbería, uno al año).
--
-- UNA columna jsonb en barber_shops con los ajustes de los automáticos. Cada uno vive en su llave:
--   {"review":   {"enabled": false, "url": "https://g.page/r/…/review"},
--    "rebook":   {"enabled": false},
--    "birthday": {"enabled": false, "text": "hoy es tu día y te queremos ver.", "bonusId": null}}
-- Se lee y escribe con SQL crudo (src/lib/barber/automaticos.ts): el schema de Prisma no se toca.
-- NULL (o una llave que falte) = APAGADO: todo nace apagado y lo enciende el dueño en
-- Configuración / Campañas → Automáticas.
--
-- Lo enviado NO necesita tabla: son filas de barber_messages con la marca «auto:msg:<tipo>:<llave>»
-- en templateName (la marca es el candado contra repetidos y el historial de Campañas).
--
-- SIN este SQL todo funciona como hoy: el cron no encola nada y la pantalla dice «falta activar».
--
-- Plano, idempotente y aditivo (sin bloques DO). No borra ni cambia nada existente.

ALTER TABLE "barber_shops"
  ADD COLUMN IF NOT EXISTS "autoMessages" JSONB;

-- Comprobación (debe salir 1 fila, data_type jsonb):
-- SELECT column_name, data_type FROM information_schema.columns
--  WHERE table_name = 'barber_shops' AND column_name = 'autoMessages';
