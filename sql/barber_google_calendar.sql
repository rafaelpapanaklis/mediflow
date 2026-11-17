-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — Google Calendar por barbero (ws6-t1 · idea 14).
--
-- Cada barbero conecta SU cuenta de Google desde Configuración y DaleControl
-- escribe ahí sus citas (crear, mover, cancelar). Solo de DaleControl hacia
-- Google: nunca se lee su calendario.
--
-- DOS TABLAS NUEVAS, CERO COLUMNAS EN TABLAS QUE YA EXISTEN, y NADA del
-- dental (clinics.googleCalendarToken y compañía no se tocan).
--
-- Los tokens se guardan CIFRADOS (AES-256-GCM con DATA_ENCRYPTION_KEY, igual
-- que los de Meta y Mercado Pago de barber: src/lib/crypto/envelope.ts).
--
-- Se leen y escriben con SQL crudo desde src/lib/barber/google-calendar.ts;
-- NO están en prisma/schema.prisma. El código funciona ANTES de pegar esto:
-- sin las tablas la tarjeta dice «falta activar» y las citas no se mandan.
-- ⚠️ Un `prisma db push` en una base de desarrollo las borraría: si pasa,
-- vuelve a correr este archivo.
--
-- Plano (sin DO $$) e idempotente: se puede pegar las veces que haga falta.
-- Para deshacerlo:
--   DROP TABLE IF EXISTS barber_google_calendar_events;
--   DROP TABLE IF EXISTS barber_google_calendar_accounts;
-- (Solo se pierde la conexión: cada barbero vuelve a conectar. Los eventos
-- que ya están en su Google se quedan ahí.)
-- ═══════════════════════════════════════════════════════════════════════

-- Una fila por BARBERO (barber_barbers.id). La fila se queda al desconectar
-- (tokens en NULL): dice qué cuenta estuvo y cuándo se fue.
CREATE TABLE IF NOT EXISTS barber_google_calendar_accounts (
  barber_id         text        PRIMARY KEY REFERENCES barber_barbers(id) ON DELETE CASCADE,
  -- Sede del barbero al conectar (la de su sesión).
  barbershop_id     text        NOT NULL REFERENCES barber_shops(id) ON DELETE CASCADE,
  -- barber_users.id de quien conectó (el propio barbero). Sin FK a propósito.
  connected_by_id   text,
  google_email      text,
  -- CIFRADOS («v1:…»). NULL = desconectada.
  access_token      text,
  refresh_token     text,
  token_expires_at  timestamptz,
  scope             text,
  connected_at      timestamptz,
  disconnected_at   timestamptz,
  -- El último fallo al escribir en Google ('reconectar' = el refresh token ya
  -- no sirve; la tarjeta pide volver a conectar). NULL = todo bien.
  last_error        text,
  last_error_at     timestamptz,
  last_sync_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- Conectada = los dos tokens; nunca un access token sin con qué renovarlo.
  CONSTRAINT barber_google_calendar_accounts_tokens_check
    CHECK ((access_token IS NULL) = (refresh_token IS NULL))
);

CREATE INDEX IF NOT EXISTS barber_google_calendar_accounts_shop_idx
  ON barber_google_calendar_accounts (barbershop_id);

COMMENT ON TABLE barber_google_calendar_accounts IS
  'Google Calendar (OAuth) de cada barbero, tokens cifrados. La escribe src/lib/barber/google-calendar.ts. No es la del dental.';

-- Dónde está HOY cada cita en Google: en el calendario de qué barbero y con
-- qué id de evento. Sirve para borrarla del primero cuando cambia de barbero.
CREATE TABLE IF NOT EXISTS barber_google_calendar_events (
  appointment_id    text        PRIMARY KEY REFERENCES barber_appointments(id) ON DELETE CASCADE,
  barbershop_id     text        NOT NULL REFERENCES barber_shops(id) ON DELETE CASCADE,
  barber_id         text        NOT NULL,
  google_event_id   text        NOT NULL,
  calendar_id       text        NOT NULL DEFAULT 'primary',
  synced_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS barber_google_calendar_events_barber_idx
  ON barber_google_calendar_events (barber_id);
CREATE INDEX IF NOT EXISTS barber_google_calendar_events_shop_idx
  ON barber_google_calendar_events (barbershop_id);

COMMENT ON TABLE barber_google_calendar_events IS
  'Cita de barber ↔ evento en el Google Calendar de su barbero. La escribe src/lib/barber/google-calendar.ts.';

-- Igual que el resto de las tablas del vertical: solo el servidor (Prisma con
-- la conexión de servicio) las toca; nada de leerlas desde el navegador.
ALTER TABLE barber_google_calendar_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE barber_google_calendar_events ENABLE ROW LEVEL SECURITY;

-- ── Comprobación (córrela después; debe dar 2 filas, ambas con rls = true) ──
-- SELECT c.relname AS tabla, c.relrowsecurity AS rls
--   FROM pg_class c
--  WHERE c.relname IN ('barber_google_calendar_accounts', 'barber_google_calendar_events')
--  ORDER BY 1;
