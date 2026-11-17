-- ═══════════════════════════════════════════════════════════════════════
-- DaleControl BARBER — CHECADOR (ws6-t5 · idea 26, 17-nov-2026).
--
-- Rafael: «el barbero marca entrada/salida desde su panel (o Recepción por
-- él, queda quién lo hizo); reporte de horas por día/semana y retardos contra
-- su horario (tolerancia 10 min, editable). Sin GPS ni fotos. Corregir una
-- marca solo Dueño/Encargado, con nota (queda en historial)».
--
-- Tres cosas, todas ADITIVAS:
--
--   1. "barber_time_punches": cada marca (ENTRADA / SALIDA) con la hora, el
--      barbero, la sede y QUIÉN la hizo ("createdByUserId": el mismo barbero
--      o Recepción por él). Una corrección no borra: cambia la hora o el tipo
--      (y queda en el historial) o ANULA la marca ("voidedAt").
--
--   2. "barber_time_punch_edits": el historial de correcciones. Cada fila:
--      quién, cuándo, qué había antes, qué quedó y la NOTA (obligatoria).
--
--   3. "barber_shops"."lateToleranceMin": minutos de tolerancia antes de
--      contar retardo (10 por defecto, editable por Dueño/Encargado).
--
-- El código funciona ANTES de pegar esto: sin la tabla, «Checador» enseña
-- «Falta activar» y nadie puede marcar.
--
-- Plano e idempotente: se puede pegar dos veces. Supabase → SQL Editor.
--
-- Para deshacerlo (no toca citas, horarios ni dinero):
--   DROP TABLE IF EXISTS "barber_time_punch_edits";
--   DROP TABLE IF EXISTS "barber_time_punches";
--   ALTER TABLE "barber_shops" DROP COLUMN IF EXISTS "lateToleranceMin";
-- ═══════════════════════════════════════════════════════════════════════

-- ── 1. Marcas ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "barber_time_punches" (
    "id"              TEXT NOT NULL,
    "barbershopId"    TEXT NOT NULL,
    "barberId"        TEXT NOT NULL,
    "kind"            TEXT NOT NULL,
    "at"              TIMESTAMPTZ NOT NULL,
    "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Quién la hizo: el barbero desde su panel o Recepción por él. NULL solo si se borró la cuenta.
    "createdByUserId" TEXT,
    -- true = la agregó Dueño/Encargado como corrección (no la marcó nadie en su momento).
    "manual"          BOOLEAN NOT NULL DEFAULT false,
    "voidedAt"        TIMESTAMPTZ,
    "voidedByUserId"  TEXT,
    CONSTRAINT "barber_time_punches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "barber_time_punches_barbershop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_time_punches_barber_fkey"
        FOREIGN KEY ("barberId") REFERENCES "barber_barbers"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_time_punches_created_by_fkey"
        FOREIGN KEY ("createdByUserId") REFERENCES "barber_users"("id")
        ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "barber_time_punches_kind_chk" CHECK ("kind" IN ('IN', 'OUT'))
);

CREATE INDEX IF NOT EXISTS "barber_time_punches_shop_at_idx"
    ON "barber_time_punches" ("barbershopId", "at");
CREATE INDEX IF NOT EXISTS "barber_time_punches_barber_at_idx"
    ON "barber_time_punches" ("barberId", "at");

-- ── 2. Historial de correcciones ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS "barber_time_punch_edits" (
    "id"           TEXT NOT NULL,
    "barbershopId" TEXT NOT NULL,
    "punchId"      TEXT NOT NULL,
    "barberId"     TEXT NOT NULL,
    -- ADD = marca agregada a mano · EDIT = cambió hora o tipo · VOID = anulada.
    "action"       TEXT NOT NULL,
    "oldKind"      TEXT,
    "oldAt"        TIMESTAMPTZ,
    "newKind"      TEXT,
    "newAt"        TIMESTAMPTZ,
    "note"         TEXT NOT NULL,
    "userId"       TEXT,
    "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "barber_time_punch_edits_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "barber_time_punch_edits_barbershop_fkey"
        FOREIGN KEY ("barbershopId") REFERENCES "barber_shops"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_time_punch_edits_punch_fkey"
        FOREIGN KEY ("punchId") REFERENCES "barber_time_punches"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "barber_time_punch_edits_user_fkey"
        FOREIGN KEY ("userId") REFERENCES "barber_users"("id")
        ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "barber_time_punch_edits_action_chk" CHECK ("action" IN ('ADD', 'EDIT', 'VOID')),
    CONSTRAINT "barber_time_punch_edits_note_chk" CHECK (length(btrim("note")) >= 3)
);

CREATE INDEX IF NOT EXISTS "barber_time_punch_edits_shop_idx"
    ON "barber_time_punch_edits" ("barbershopId", "createdAt");
CREATE INDEX IF NOT EXISTS "barber_time_punch_edits_punch_idx"
    ON "barber_time_punch_edits" ("punchId");

-- ── 3. Tolerancia de retardo por sede ──────────────────────────────────
ALTER TABLE "barber_shops" ADD COLUMN IF NOT EXISTS "lateToleranceMin" INTEGER NOT NULL DEFAULT 10;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'barber_shops_late_tolerance_chk') THEN
    ALTER TABLE "barber_shops" ADD CONSTRAINT "barber_shops_late_tolerance_chk"
      CHECK ("lateToleranceMin" >= 0 AND "lateToleranceMin" <= 120);
  END IF;
END $$;

-- Las tablas nuevas, cerradas para el API público de Supabase (como las demás de barber).
ALTER TABLE "barber_time_punches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "barber_time_punch_edits" ENABLE ROW LEVEL SECURITY;

-- ── Comprobación (debe dar 2 | 1) ──────────────────────────────────────
-- SELECT
--   (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public'
--     AND table_name IN ('barber_time_punches', 'barber_time_punch_edits')) AS tablas,
--   (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = 'public'
--     AND table_name = 'barber_shops' AND column_name = 'lateToleranceMin') AS tolerancia;
