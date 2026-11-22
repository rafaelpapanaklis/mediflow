-- ═══════════════════════════════════════════════════════════════════
-- ws1-t5 · Foto de perfil del paciente — patients."photoUrl"
--
-- Guarda el PATH del objeto dentro del bucket PRIVADO patient-files
-- (`<clinicId>/<patientId>/foto-perfil/<archivo>.webp|jpg`), nunca una URL
-- pública. La app la muestra con URL firmada y solo si el path es de la
-- clínica del paciente. «Quitar foto» la deja en NULL (el objeto no se borra).
--
-- Una sola columna, anulable y sin DEFAULT: las filas existentes quedan en
-- NULL («sin foto», que es lo de hoy). No crea tablas (no hay RLS que añadir),
-- no reescribe la tabla (ADD COLUMN anulable sin DEFAULT es solo catálogo) y
-- no tiene DROP. Idempotente: se puede correr dos veces.
--
-- Aplicar a mano en el SQL Editor de Supabase. NO prisma migrate.
--
-- ⚠️ ORDEN DE DESPLIEGUE — APLICAR **ANTES** DE DESPLEGAR EL CÓDIGO:
-- el código viejo no la lee, así que correrlo primero es inocuo. Al revés no:
-- con el Prisma Client nuevo y sin la columna, CUALQUIER lectura de patients
-- sin `select` (lista, ficha, agenda, búsqueda) revienta con P2022.
-- Misma lección que sql/patient-visibility.sql.
-- ═══════════════════════════════════════════════════════════════════

ALTER TABLE public.patients ADD COLUMN IF NOT EXISTS "photoUrl" text;

-- Comprobación (solo lectura): debe devolver una fila «photoUrl | text | YES».
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'patients' AND column_name = 'photoUrl';
