import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getAuthContext } from "@/lib/auth-context";
import { logMutation } from "@/lib/audit";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { revalidateAfter, revalidatePatientProfile } from "@/lib/cache/revalidate";
import { EMPTY_NOTE_ERROR, isClinicalNoteEmpty } from "@/lib/clinical/note-validation";
import { esDoctorQueAtiende, nombreDe, permisosSobreLaNota } from "@/lib/clinical/doctor-de-la-nota";

export const dynamic = "force-dynamic";

const PatchSchema = z
  .object({
    subjective: z.string().nullable().optional(),
    objective: z.string().nullable().optional(),
    assessment: z.string().nullable().optional(),
    plan: z.string().nullable().optional(),
    // vitals: signos vitales top-level del MedicalRecord (mismas claves que
    // cardiología/medicina). Permite que la edición de una consulta dental
    // persista los vitales que el timeline lee de record.vitals.
    vitals: z.record(z.any()).nullable().optional(),
    status: z.enum(["DRAFT", "SIGNED"]).optional(),
    // specialtyData: payload completo del form de especialidad
    // (DentalForm.specialtyData con odontogram, procedures, periodontal,
    // occlusal, tmj, hygieneInstructions, xrays, nextVisit, type).
    // Se mergea con el existente para no perder campos no enviados.
    specialtyData: z.record(z.any()).optional(),
    // 28-nov-2026: el DUEÑO (SUPER_ADMIN) cambia el doctor de una consulta PENDIENTE. z.any(): lo valida
    // el servidor (activo, de la clínica, que atienda) con la regla común de doctor-de-la-nota.ts.
    doctorId: z.any().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "no fields to update");

// Contexto vía el helper CENTRAL (getAuthContext): misma resolución
// cookie→clínica que la copia local que había aquí, pero aplicando el gate
// de plan vencido que las copias locales se saltaban. ctx.user es la fila
// User (include clinic) con permissionsOverride normalizado.
async function getDbUser() {
  const ctx = await getAuthContext();
  return ctx?.user ?? null;
}

interface Params { params: Promise<{ id: string }> }

/**
 * PATCH /api/clinical-notes/[id]
 * Actualiza fields SOAP y/o el status (DRAFT → SIGNED).
 * status vive en specialtyData.status para evitar migración del schema.
 */
export async function PATCH(req: NextRequest, props: Params) {
  const params = await props.params;
  const dbUser = await getDbUser();
  if (!dbUser) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const denied = denyIfMissingPermission(dbUser, "medicalRecord.edit");
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const parsed = PatchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const existing = await prisma.medicalRecord.findFirst({
    where: { id: params.id, clinicId: dbUser.clinicId },
    select: {
      id: true,
      doctorId: true,
      patientId: true,
      specialtyData: true,
      isPrivate: true,
    },
  });
  if (!existing) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  // Visibilidad por paciente (barrido Ola 3): editar la nota de un paciente
  // restringido exige poder verlo — 404 ANTES del chequeo de SIGNED para no
  // filtrar ni la existencia ni el estado de la nota.
  if (existing.patientId) {
    const visDenied = await assertPatientVisible(existing.patientId, {
      userId: dbUser.id,
      role: dbUser.role,
      clinicId: dbUser.clinicId,
    });
    if (visDenied) return visDenied;
  }

  // NOM-024: notas SIGNED son inalterables. Bloquear ANTES de owner check
  // para evitar leak de existencia. Una nota firmada no debe poder modificarse
  // por nadie (ni el doctor dueño, ni admin) — el equivalente PATCH del bloqueo
  // que el handler DELETE ya implementa.
  const currentStatus = ((existing.specialtyData ?? {}) as Record<string, unknown>).status;
  if (currentStatus === "SIGNED") {
    return NextResponse.json(
      { error: "Las notas firmadas no se pueden editar (NOM-024 inalterable)" },
      { status: 400 },
    );
  }

  // 28-nov-2026 (caso White Smile): FIRMA solo el doctor de la nota. Antes un ADMIN firmaba el borrador de
  // otro doctor y la nota quedaba firmada a nombre de ese doctor sin que él la viera. EDITAN el doctor, quien
  // la capturó y —como hasta hoy— el administrador. CAMBIAR el doctor de una pendiente: solo el dueño.
  const specActual = (existing.specialtyData ?? {}) as Record<string, unknown>;
  const capturoId = typeof specActual.capturadoPorId === "string" ? specActual.capturadoPorId : null;
  // La consulta conserva que el ADMIN edite el borrador ajeno (como antes); firmar, solo su doctor.
  const puede = permisosSobreLaNota({ sesionUserId: dbUser.id, sesionRol: dbUser.role, doctorId: existing.doctorId, capturoId, adminEdita: true });
  if (!puede.editar) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  if (parsed.data.status === "SIGNED" && !puede.firmar) {
    return NextResponse.json(
      { error: "solo_el_doctor", reason: "Solo el doctor de la nota puede firmarla. Queda pendiente de su firma." },
      { status: 403 },
    );
  }
  let nuevoDoctor: { id: string; capturoPrevio: Record<string, unknown> } | null = null;
  if (parsed.data.doctorId !== undefined && parsed.data.doctorId !== existing.doctorId) {
    if (!puede.reasignar) {
      return NextResponse.json(
        { error: "solo_el_dueno", reason: "Solo el dueño de la clínica puede cambiar el doctor de una nota" },
        { status: 403 },
      );
    }
    if (!(await esDoctorQueAtiende(prisma, dbUser.clinicId, parsed.data.doctorId))) {
      return NextResponse.json({ error: "doctor_invalido", reason: "Ese doctor no es válido en esta clínica" }, { status: 400 });
    }
    // Quien la capturó no cambia; si no había (la escribió su doctor anterior), pasa a ser él.
    let capturoPrevio: Record<string, unknown> = {};
    if (!capturoId) {
      const anterior = await prisma.user.findFirst({
        where: { id: existing.doctorId, clinicId: dbUser.clinicId },
        select: { firstName: true, lastName: true },
      });
      capturoPrevio = { capturadoPorId: existing.doctorId, capturadoPorNombre: nombreDe(anterior) };
    }
    nuevoDoctor = { id: parsed.data.doctorId as string, capturoPrevio };
  }

  const data: Record<string, unknown> = {};
  if (parsed.data.subjective !== undefined) data.subjective = parsed.data.subjective;
  if (parsed.data.objective !== undefined) data.objective = parsed.data.objective;
  if (parsed.data.assessment !== undefined) data.assessment = parsed.data.assessment;
  if (parsed.data.plan !== undefined) data.plan = parsed.data.plan;
  if (parsed.data.vitals !== undefined) data.vitals = parsed.data.vitals;

  // Merge specialtyData: si viene specialtyData en el patch, hacer merge
  // shallow con el existente para preservar status/signedAt/attachments.
  // Si tambien viene status, ese tiene prioridad.
  const currentSpec = (existing.specialtyData ?? {}) as Record<string, unknown>;
  let nextSpec: Record<string, unknown> | undefined;
  if (parsed.data.specialtyData !== undefined) {
    // SECURITY: strippear status/signedAt del payload para que solo el flujo
    // controlado de parsed.data.status pueda mutar esos campos. Sin esto,
    // un atacante con cookie valida puede forjar firmas retroactivas via
    // specialtyData.{status,signedAt}.
    // rev1 (M4): tampoco «quién capturó» ni «absorbida»: solo los escribe el servidor (si no, se borraba el
    // rastro de una pendiente o se le daba permiso de edición a otro).
    const {
      status: _s, signedAt: _sa, capturadoPorId: _ci, capturadoPorNombre: _cn, absorbidaEnNota: _ab, ...safeSpec
    } = parsed.data.specialtyData as Record<string, unknown>;
    nextSpec = { ...currentSpec, ...safeSpec };
  }
  if (parsed.data.status !== undefined) {
    nextSpec = {
      ...(nextSpec ?? currentSpec),
      status: parsed.data.status,
      ...(parsed.data.status === "SIGNED" ? { signedAt: new Date().toISOString() } : {}),
    };
  }
  if (nuevoDoctor) {
    data.doctorId = nuevoDoctor.id;
    nextSpec = { ...(nextSpec ?? currentSpec), ...nuevoDoctor.capturoPrevio };
  }
  if (nextSpec) {
    data.specialtyData = nextSpec;
  }

  // Capturamos before-state completo (los campos que pueden cambiar) para
  // diff confiable. La query existing arriba no incluye SOAP fields.
  const beforeState = await prisma.medicalRecord.findFirst({
    where: { id: params.id, clinicId: dbUser.clinicId },
    select: { subjective: true, objective: true, assessment: true, plan: true, specialtyData: true },
  });

  // NOM-004 CAMPOS-OBLIGATORIOS: no permitir FIRMAR una nota vacía. Validamos el
  // resultado EFECTIVO (merge del patch sobre lo existente) antes de sellar SIGNED.
  if (parsed.data.status === "SIGNED") {
    const effective = {
      subjective: parsed.data.subjective !== undefined ? parsed.data.subjective : beforeState?.subjective,
      objective: parsed.data.objective !== undefined ? parsed.data.objective : beforeState?.objective,
      assessment: parsed.data.assessment !== undefined ? parsed.data.assessment : beforeState?.assessment,
      plan: parsed.data.plan !== undefined ? parsed.data.plan : beforeState?.plan,
      specialtyData: nextSpec ?? currentSpec,
    };
    if (isClinicalNoteEmpty(effective)) {
      return NextResponse.json({ error: EMPTY_NOTE_ERROR }, { status: 422 });
    }
  }

  const updated = await prisma.medicalRecord.update({
    where: { id: params.id },
    data,
    select: {
      id: true,
      patientId: true,
      doctorId: true,
      subjective: true,
      objective: true,
      assessment: true,
      plan: true,
      specialtyData: true,
      updatedAt: true,
    },
  });

  await logMutation({
    req,
    clinicId: dbUser.clinicId,
    userId: dbUser.id,
    entityType: "record",
    entityId: params.id,
    action: "update",
    ...(nuevoDoctor ? { texto: "Cambió el doctor de una consulta pendiente de firma" } : {}),
    before: { ...(beforeState as any), ...(nuevoDoctor ? { doctorId: existing.doctorId } : {}) },
    after: {
      subjective: updated.subjective, objective: updated.objective, assessment: updated.assessment, plan: updated.plan,
      specialtyData: updated.specialtyData, doctorId: updated.doctorId, editoId: dbUser.id,
    },
  });

  revalidateAfter("clinicalNotes");
  revalidatePatientProfile(updated.patientId);
  return NextResponse.json({ note: updated });
}

/**
 * DELETE /api/clinical-notes/[id]
 * Borra una nota SOAP. Solo notas DRAFT — SIGNED es inalterable por NOM-024.
 * Sólo el doctor dueño o admins. Multi-tenant por clinicId.
 * Cascada: diagnósticos CIE-10 (MedicalRecordDiagnosis) por FK; prescriptions
 * quedan con medicalRecordId=NULL (SetNull configurado en PR #32).
 */
export async function DELETE(req: NextRequest, props: Params) {
  const params = await props.params;
  const dbUser = await getDbUser();
  if (!dbUser) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  // ISO-03: antes `hasPermission(dbUser.role, "medicalRecord.delete")`, la
  // capa por rol que ignoraba permissionsOverride — el doctor al que le
  // apagaban "Editar notas SOAP" seguía borrando notas. Mismo interruptor que
  // el PATCH de arriba; el dueño-o-admin de abajo sigue acotando a quién.
  const deniedPerm = denyIfMissingPermission(dbUser, "medicalRecord.edit");
  if (deniedPerm) return deniedPerm;

  const existing = await prisma.medicalRecord.findFirst({
    where: { id: params.id, clinicId: dbUser.clinicId },
    select: { id: true, doctorId: true, patientId: true, specialtyData: true },
  });
  if (!existing) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  // Visibilidad por paciente (barrido Ola 3) — mismo criterio que el PATCH.
  if (existing.patientId) {
    const visDenied = await assertPatientVisible(existing.patientId, {
      userId: dbUser.id,
      role: dbUser.role,
      clinicId: dbUser.clinicId,
    });
    if (visDenied) return visDenied;
  }

  const status = ((existing.specialtyData ?? {}) as Record<string, unknown>).status;
  if (status === "SIGNED") {
    return NextResponse.json(
      { error: "Las notas firmadas no se pueden eliminar (NOM-024)" },
      { status: 400 },
    );
  }

  const isOwner = existing.doctorId === dbUser.id;
  const isAdmin = dbUser.role === "ADMIN" || dbUser.role === "SUPER_ADMIN";
  if (!isOwner && !isAdmin) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  await prisma.medicalRecord.delete({ where: { id: params.id } });

  await logMutation({
    req,
    clinicId: dbUser.clinicId,
    userId: dbUser.id,
    entityType: "record",
    entityId: params.id,
    action: "delete",
    before: { patientId: existing.patientId, doctorId: existing.doctorId, status },
  });

  revalidateAfter("clinicalNotes");
  revalidatePatientProfile(existing.patientId);
  return NextResponse.json({ success: true });
}
