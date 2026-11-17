-- ws6-t4 · 17-nov-2026 — LISTA DE ESPERA de la barbería (función 7 de las 14 ideas).
--
-- El cliente (en la reserva pública, cuando no hay hueco) o Recepción (en el panel) se apunta para
-- UN día, con barbero y servicio opcionales. Cuando se libera un hueco que le sirve, le llega un
-- WhatsApp con su liga; el primero que reserva se lo queda y a los demás la liga les dice
-- «ya lo tomaron». La entrada caduca al pasar el día.
--
-- Tres piezas:
--   1. barber_shops."waitlistEnabled" — el interruptor (APAGADO por defecto; lo enciende el dueño
--      en Solicitudes → Lista de espera). Apagado: la reserva pública no ofrece apuntarse y no sale
--      ningún WhatsApp.
--   2. barber_waitlist — una fila por persona apuntada (por día).
--   3. barber_waitlist_offers — cada aviso de «se liberó un lugar» que se le mandó a una entrada.
--      La llave única (waitlistId, startAt) es la que impide mandarle dos veces el mismo hueco aunque
--      dos pasadas del despacho se encimen.
--
-- Se lee y escribe con SQL crudo (src/lib/barber/lista-espera.ts): el schema de Prisma no se toca.
-- SIN este SQL la app sigue igual que hoy: la reserva pública no ofrece apuntarse y la pantalla del
-- panel dice «falta activar».
--
-- Plano, idempotente y aditivo (sin bloques DO). No borra ni cambia nada existente.

ALTER TABLE "barber_shops"
  ADD COLUMN IF NOT EXISTS "waitlistEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "barber_waitlist" (
  "id"              TEXT PRIMARY KEY,
  "barbershopId"    TEXT NOT NULL REFERENCES "barber_shops"("id") ON DELETE CASCADE,
  "clientId"        TEXT NULL REFERENCES "barber_clients"("id") ON DELETE SET NULL,
  "clientName"      TEXT NOT NULL,
  "clientPhone"     TEXT NOT NULL,
  -- Día pedido, "YYYY-MM-DD" en la zona de la barbería.
  "date"            TEXT NOT NULL,
  -- NULL = con cualquier barbero.
  "barberId"        TEXT NULL REFERENCES "barber_barbers"("id") ON DELETE SET NULL,
  -- Vacío = sin servicio elegido (se aparta con el más corto y el cliente elige al reservar).
  "serviceIds"      TEXT[] NOT NULL DEFAULT '{}',
  -- Duración con la que se buscan huecos (la de los servicios, o la del servicio más corto).
  "durationMin"     INTEGER NOT NULL,
  "source"          TEXT NOT NULL,
  -- ¿Se le puede escribir por WhatsApp? Sí si lo apuntó el personal, si pasó el captcha o si ya es
  -- cliente con historial. Sin captcha, un teléfono nuevo NO recibe avisos (nadie usa el WhatsApp de
  -- la barbería para escribirle a terceros — misma regla que la confirmación de la reserva, 14-nov):
  -- la barbería lo ve en la lista y le llama.
  "canMessage"      BOOLEAN NOT NULL DEFAULT true,
  "status"          TEXT NOT NULL DEFAULT 'WAITING',
  -- Secreto de la liga /b/<slug>/espera/<token>. Solo lo conoce quien recibe el WhatsApp.
  "token"           TEXT NOT NULL,
  "notes"           TEXT NULL,
  -- Quién lo apuntó desde el panel (NULL = el cliente en la reserva pública).
  "createdByUserId" TEXT NULL,
  -- La cita que salió de la lista (cuando ya reservó).
  "appointmentId"   TEXT NULL,
  "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "barber_waitlist_date_check" CHECK ("date" ~ '^\d{4}-\d{2}-\d{2}$'),
  CONSTRAINT "barber_waitlist_duration_check" CHECK ("durationMin" > 0 AND "durationMin" <= 600),
  CONSTRAINT "barber_waitlist_source_check" CHECK ("source" IN ('PUBLIC', 'PANEL')),
  CONSTRAINT "barber_waitlist_status_check" CHECK ("status" IN ('WAITING', 'BOOKED', 'CANCELLED', 'EXPIRED'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "barber_waitlist_token_key" ON "barber_waitlist" ("token");
CREATE INDEX IF NOT EXISTS "barber_waitlist_shop_status_date_idx" ON "barber_waitlist" ("barbershopId", "status", "date");
CREATE INDEX IF NOT EXISTS "barber_waitlist_shop_phone_idx" ON "barber_waitlist" ("barbershopId", "clientPhone");

CREATE TABLE IF NOT EXISTS "barber_waitlist_offers" (
  "id"           TEXT PRIMARY KEY,
  "barbershopId" TEXT NOT NULL REFERENCES "barber_shops"("id") ON DELETE CASCADE,
  "waitlistId"   TEXT NOT NULL REFERENCES "barber_waitlist"("id") ON DELETE CASCADE,
  -- El hueco que se le avisó (inicio). El barbero no se guarda: con «cualquiera» lo decide la reserva.
  "startAt"      TIMESTAMPTZ NOT NULL,
  "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "barber_waitlist_offers_entry_slot_key" ON "barber_waitlist_offers" ("waitlistId", "startAt");
CREATE INDEX IF NOT EXISTS "barber_waitlist_offers_shop_idx" ON "barber_waitlist_offers" ("barbershopId", "createdAt");

-- Tablas nuevas sin acceso por la API pública de Supabase (como las demás del vertical): solo el servidor.
ALTER TABLE "barber_waitlist" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "barber_waitlist_offers" ENABLE ROW LEVEL SECURITY;

-- Comprobación (debe salir: 1 | t | t):
-- SELECT
--   (SELECT COUNT(*) FROM information_schema.columns
--     WHERE table_name = 'barber_shops' AND column_name = 'waitlistEnabled') AS "columna",
--   (to_regclass('public.barber_waitlist') IS NOT NULL) AS "lista",
--   (to_regclass('public.barber_waitlist_offers') IS NOT NULL) AS "avisos";
