-- «Doctor que cobró» en cada pago (ws1-t11, caso White Smile, aprobado por Rafael el 30-nov-2026).
--
-- ⚠️ Lo aplica Rafael, en el SQL editor de Supabase. La terminal no toca la base.
-- PLANO, idempotente y ADITIVO: una columna NULL nueva, sin DEFAULT que reescriba la tabla, sin tocar
-- ninguna fila, sin bloques DO, sin DROP. Se puede correr dos veces sin efecto.
--
-- No va en schema.prisma a propósito: el código la lee y la escribe con SQL crudo detrás de una sonda
-- (src/lib/dinero/doctor-que-cobro-db.ts). Así:
--   · el código de main de HOY sigue funcionando igual con la columna ya puesta (Prisma no la pide);
--   · la rama nueva funciona igual SIN la columna (el selector no sale y todo se cobra como hoy);
--   · ningún `include: { payments: true }` —portal, recibos, PDF— puede devolverla: el paciente nunca la ve.
--
-- Qué guarda (TEXT, como users.id; sin llave foránea, igual que invoices."doctorId"):
--   NULL      = nunca se eligió (todos los pagos de antes, los automáticos y los reembolsos): Caja y el
--               historial siguen cayendo al doctor de la cita/factura, así las cifras viejas NO cambian;
--   ''        = «Sin asignar» elegido a mano;
--   un id     = users.id del doctor que cobró (de la misma clínica, activo y que recibe citas).
--
-- Sin índice a propósito: hoy solo se lee por el id del pago (llave primaria). Si un día hay un reporte que
-- filtre por doctor, se añade aparte.

ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "doctorId" TEXT NULL;

COMMENT ON COLUMN "payments"."doctorId" IS
  'ws1-t11 Doctor que cobró (solo interno, nunca al paciente). NULL = no se eligió (cae al doctor de la factura); '''' = Sin asignar elegido.';

-- ── Comprobación (solo lectura) ────────────────────────────────────────────
-- 1) La columna existe, es TEXT y admite NULL (esperado: 1 fila · text · YES).
SELECT column_name, data_type, is_nullable
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'payments' AND column_name = 'doctorId';

-- 2) Ninguna fila cambió: todas siguen en NULL justo después de pegarlo (esperado: con_doctor = 0).
SELECT COUNT(*) AS pagos, COUNT("doctorId") AS con_doctor FROM "payments";
