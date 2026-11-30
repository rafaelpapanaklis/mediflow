-- «Paga otra persona» — quién paga cada cobro (ws1-t10, aprobado por Rafael).
--
-- ⚠️ Lo aplica Rafael, en el SQL editor de Supabase. La terminal no toca la base.
-- PLANO, idempotente y ADITIVO (sin bloques DO, sin DROP, sin tocar datos): se
-- puede correr dos veces sin efecto. No va en schema.prisma: el código lo lee
-- con SQL crudo detrás de una sonda. Mientras no se pegue, el cobro funciona
-- exactamente como hoy (todo a nombre del paciente) y la sección «Paga otra
-- persona» de Facturación dice que falta activarla.
--
-- 1) Las personas que pagan viven en la MISMA lista que los tutores de
--    pediatría y el responsable de pago de ortodoncia: "ped_guardians".
--    Fiscales (para precargar el CFDI a su nombre): las mismas cuatro columnas
--    de sql/ortodoncia-responsable-fiscal.sql (si ya se pegó, no pasa nada) y
--    un detalle libre del parentesco cuando es «otro» («Pareja», «Empresa…»).
ALTER TABLE "ped_guardians" ADD COLUMN IF NOT EXISTS "rfcFiscal" VARCHAR(13);
ALTER TABLE "ped_guardians" ADD COLUMN IF NOT EXISTS "razonSocialFiscal" TEXT;
ALTER TABLE "ped_guardians" ADD COLUMN IF NOT EXISTS "regimenFiscal" VARCHAR(10);
ALTER TABLE "ped_guardians" ADD COLUMN IF NOT EXISTS "cpFiscal" VARCHAR(5);
ALTER TABLE "ped_guardians" ADD COLUMN IF NOT EXISTS "relacionDetalle" VARCHAR(60);

-- 2) Quién pagó cada cobro. Una fila SOLO cuando no pagó el paciente (sin fila
--    = el paciente, como siempre). Guarda la referencia a la persona y una
--    COPIA de su nombre y parentesco al momento del pago: el recibo no cambia si
--    luego la editan o la dan de baja (la baja es lógica: deletedAt).
CREATE TABLE IF NOT EXISTS "payment_payers" (
  "paymentId"  TEXT PRIMARY KEY REFERENCES "payments"("id") ON DELETE CASCADE,
  "clinicId"   TEXT NOT NULL,
  "guardianId" TEXT REFERENCES "ped_guardians"("id") ON DELETE SET NULL,
  "nombre"     TEXT NOT NULL,
  "parentesco" TEXT,
  "createdBy"  TEXT,
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "payment_payers_clinicId_idx" ON "payment_payers" ("clinicId");
CREATE INDEX IF NOT EXISTS "payment_payers_guardianId_idx" ON "payment_payers" ("guardianId");

-- La app entra como postgres (se salta RLS); el RLS cierra la tabla a la llave pública.
ALTER TABLE "payment_payers" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "payment_payers" FROM anon, authenticated;

-- Comprobación (1 fila con rowsecurity = true, y 5 columnas):
-- SELECT tablename, rowsecurity FROM pg_tables WHERE tablename = 'payment_payers';
-- SELECT column_name FROM information_schema.columns
--  WHERE table_name = 'ped_guardians'
--    AND column_name IN ('rfcFiscal','razonSocialFiscal','regimenFiscal','cpFiscal','relacionDetalle');
