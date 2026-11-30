import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getAuthContext } from "@/lib/auth-context";
import { logMutation } from "@/lib/audit";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { revalidateAfter, revalidatePatientProfile } from "@/lib/cache/revalidate";
import { nombreDe, resolverDoctorDeLaNota } from "@/lib/clinical/doctor-de-la-nota";
import { ensureUserCanSeePatient } from "@/lib/patient-visibility";

export const dynamic = "force-dynamic";

const CreateSchema = z.object({
  patientId: z.string().min(1),
  appointmentId: z.string().min(1).optional(),
  doctorId: z.string().min(1).optional(),
  subjective: z.string().optional(),
  objective: z.string().optional(),
  assessment: z.string().optional(),
  plan: z.string().optional(),
});

// Contexto vía el helper CENTRAL (getAuthContext): misma resolución
// cookie→clínica que la copia local que había aquí, pero aplicando el gate
// de plan vencido que las copias locales se saltaban. ctx.user es la fila
// User (include clinic) con permissionsOverride normalizado.
async function getDbUser() {
  const ctx = await getAuthContext();
  return ctx?.user ?? null;
}

/**
 * POST /api/clinical-notes
 * Crea una nota clínica en estado DRAFT, opcionalmente vinculada a una
 * cita (appointmentId guardado dentro de specialtyData para no requerir
 * migración del schema).
 */
export async function POST(req: NextRequest) {
  const dbUser = await getDbUser();
  if (!dbUser) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const denied = denyIfMissingPermission(dbUser, "medicalRecord.edit");
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const parsed = CreateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  // Tenant + visibilidad por paciente en un solo query (Ola 3): sin esto, un
  // doctor excluido creaba notas clínicas del paciente restringido con el id.
  const visDenied = await assertPatientVisible(parsed.data.patientId, {
    userId: dbUser.id,
    role: dbUser.role,
    clinicId: dbUser.clinicId,
  });
  if (visDenied) return visDenied;

  // EL DOCTOR DEL BORRADOR ES EL QUE ATIENDE (28-nov-2026): el pedido (el de la cita en curso que manda
  // «Iniciar consulta»), validado —activo, de esta clínica y que atienda; si no, 400—; si no viene, el de la
  // cita o el de la cita de hoy; sin cita, quien escribe. Quien lo crea queda como «capturó».
  const resuelto = await resolverDoctorDeLaNota(prisma, {
    clinicId: dbUser.clinicId,
    patientId: parsed.data.patientId,
    sesionUserId: dbUser.id,
    timezone: (dbUser as any).clinic?.timezone || "America/Mexico_City",
    ahora: new Date(),
    appointmentId: parsed.data.appointmentId,
    doctorIdPedido: parsed.data.doctorId,
  });
  if (resuelto.ok === false) {
    return NextResponse.json({ error: "doctor_invalido", reason: "Ese doctor no es válido en esta clínica" }, { status: 400 });
  }
  const doctorId = resuelto.value.doctorId ?? dbUser.id;
  const capturoOtro = doctorId !== dbUser.id;

  let appointmentExists = true;
  if (parsed.data.appointmentId) {
    const a = await prisma.appointment.findFirst({
      where: { id: parsed.data.appointmentId, clinicId: dbUser.clinicId },
      select: { id: true },
    });
    appointmentExists = a !== null;
    if (!appointmentExists) {
      return NextResponse.json({ error: "appointment_not_found" }, { status: 404 });
    }
  }

  const record = await prisma.medicalRecord.create({
    data: {
      clinicId: dbUser.clinicId,
      patientId: parsed.data.patientId,
      doctorId,
      subjective: parsed.data.subjective ?? null,
      objective: parsed.data.objective ?? null,
      assessment: parsed.data.assessment ?? null,
      plan: parsed.data.plan ?? null,
      specialtyData: {
        status: "DRAFT",
        appointmentId: parsed.data.appointmentId ?? null,
        attachments: [],
        ...(capturoOtro ? { capturadoPorId: dbUser.id, capturadoPorNombre: nombreDe(dbUser) } : {}),
      },
    },
    select: {
      id: true,
      patientId: true,
      doctorId: true,
      subjective: true,
      objective: true,
      assessment: true,
      plan: true,
      specialtyData: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  // NOM-004 AUDITORIA (brecha #9): la creación del expediente deja rastro.
  // clinicId SIEMPRE de la sesión (multi-tenant); best-effort, nunca rompe el alta.
  await logMutation({
    req,
    clinicId: dbUser.clinicId,
    userId: dbUser.id,
    entityType: "record",
    entityId: record.id,
    action: "create",
    after: {
      patientId: record.patientId,
      doctorId: record.doctorId,
      capturoId: dbUser.id,
      status: "DRAFT",
      appointmentId: parsed.data.appointmentId ?? null,
    },
  });
  if (capturoOtro) {
    try {
      await ensureUserCanSeePatient(prisma, record.patientId, doctorId, dbUser.clinicId);
    } catch (err) {
      console.error("ensureUserCanSeePatient (borrador de consulta):", err);
    }
  }

  revalidateAfter("clinicalNotes");
  revalidatePatientProfile(record.patientId);
  return NextResponse.json({ note: record }, { status: 201 });
}
