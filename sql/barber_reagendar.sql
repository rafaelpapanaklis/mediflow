-- ws6-t4 · 17-nov-2026 — REAGENDAR desde «Mi cuenta» (función 8 de las 14 ideas).
--
-- El cliente elige otro horario en /b/<slug>/mi-cuenta y la cita se MUEVE de verdad (hasta 2 h antes,
-- la misma regla que cancelar). Si la barbería aprueba sus citas a mano (política «manual»), el cambio
-- queda como SOLICITUD en /barber/solicitudes: la cita sigue a su hora hasta que la barbería lo acepte.
--
-- Esta tabla guarda cada cambio pedido o hecho desde el portal:
--   PENDING   → solicitud por aprobar (política manual). Una sola viva por cita.
--   ACCEPTED  → la barbería la aceptó y la cita se movió.
--   REJECTED  → la barbería la rechazó; la cita se quedó en su hora.
--   MOVED     → política automática: el cliente la movió él solo (queda como aviso en el panel).
--   CANCELLED → la cita se canceló o cambió por otro lado antes de resolverla.
--
-- Se lee y escribe con SQL crudo (src/lib/barber/reagendar.ts): el schema de Prisma no se toca.
-- SIN este SQL: con la política automática el cliente mueve su cita igual (solo no queda el aviso en
-- Solicitudes; la nota de la cita sí lo dice); con la manual se guarda como hoy, como nota en la cita.
--
-- Plano, idempotente y aditivo (sin bloques DO). No borra ni cambia nada existente.

CREATE TABLE IF NOT EXISTS "barber_reschedule_requests" (
  "id"               TEXT PRIMARY KEY,
  "barbershopId"     TEXT NOT NULL REFERENCES "barber_shops"("id") ON DELETE CASCADE,
  "appointmentId"    TEXT NOT NULL REFERENCES "barber_appointments"("id") ON DELETE CASCADE,
  "clientId"         TEXT NULL REFERENCES "barber_clients"("id") ON DELETE SET NULL,
  -- Dónde estaba la cita cuando se pidió (si cambió por otro lado, la solicitud ya no aplica).
  "fromStartAt"      TIMESTAMPTZ NOT NULL,
  "toStartAt"        TIMESTAMPTZ NOT NULL,
  "toEndAt"          TIMESTAMPTZ NOT NULL,
  -- Barbero pedido (el de la cita; NULL = cualquiera).
  "barberId"         TEXT NULL REFERENCES "barber_barbers"("id") ON DELETE SET NULL,
  "status"           TEXT NOT NULL DEFAULT 'PENDING',
  "resolvedByUserId" TEXT NULL,
  "resolvedAt"       TIMESTAMPTZ NULL,
  "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "barber_reschedule_requests_status_check"
    CHECK ("status" IN ('PENDING', 'ACCEPTED', 'REJECTED', 'MOVED', 'CANCELLED')),
  CONSTRAINT "barber_reschedule_requests_range_check" CHECK ("toEndAt" > "toStartAt")
);

-- Una sola solicitud viva por cita: pedir otra reemplaza a la anterior.
CREATE UNIQUE INDEX IF NOT EXISTS "barber_reschedule_requests_one_pending_key"
  ON "barber_reschedule_requests" ("appointmentId") WHERE "status" = 'PENDING';
CREATE INDEX IF NOT EXISTS "barber_reschedule_requests_shop_status_idx"
  ON "barber_reschedule_requests" ("barbershopId", "status", "createdAt");

-- Sin acceso por la API pública de Supabase (como las demás del vertical): solo el servidor.
ALTER TABLE "barber_reschedule_requests" ENABLE ROW LEVEL SECURITY;

-- Comprobación (debe salir: t | 2):
-- SELECT
--   (to_regclass('public.barber_reschedule_requests') IS NOT NULL) AS "tabla",
--   (SELECT COUNT(*) FROM pg_indexes WHERE tablename = 'barber_reschedule_requests'
--      AND indexname IN ('barber_reschedule_requests_one_pending_key', 'barber_reschedule_requests_shop_status_idx')) AS "indices";
