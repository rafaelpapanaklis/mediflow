import { capturoDeLaConsulta } from "@/lib/clinical/doctor-de-la-nota";
import { NextResponse, type NextRequest } from "next/server";
import { renderToBuffer } from "@react-pdf/renderer";
import { createElement } from "react";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { ownPrivateRecordsOnly } from "@/lib/branches";
import { logRead, extractAuditMeta } from "@/lib/audit";
import {
  ClinicalNoteDocument,
  readNoteAddenda,
  type ClinicalNoteDxRow,
} from "@/lib/pdf/clinical-note-document";
import { CLINIC_LETTERHEAD_SELECT, clinicLetterheadProps } from "@/lib/pdf/clinic-letterhead";

export const dynamic = "force-dynamic";

interface Params { params: Promise<{ id: string }> }

/**
 * GET /api/clinical-notes/[id]/pdf
 *
 * Genera un PDF de la nota SOAP para descarga directa. Reutiliza el
 * patrón de payroll-pdf (renderToBuffer + Content-Disposition: attachment).
 *
 * Multi-tenant: clinicId desde getCurrentUser(); validamos que el
 * MedicalRecord pertenezca a la clínica del usuario.
 */
export async function GET(req: NextRequest, props: Params) {
  const params = await props.params;
  const user = await getCurrentUser();
  const denied = denyIfMissingPermission(user, "medicalRecord.view");
  if (denied) return denied;

  const record = await prisma.medicalRecord.findFirst({
    // Notas privadas (P1-N2): con el id a mano, esta ruta imprimía en PDF la
    // nota privada de otro doctor a cualquiera con "Ver expediente clínico".
    // Misma regla que la ficha y /api/records: la privada la ve sólo su autor.
    // 404 y no 403: no confirmamos que la nota exista.
    where: { id: params.id, clinicId: user.clinicId, AND: [ownPrivateRecordsOnly(user.id)] },
    select: {
      id: true,
      patientId: true,
      visitDate: true,
      subjective: true,
      objective: true,
      assessment: true,
      plan: true,
      specialtyData: true,
      doctorId: true,
      doctor: { select: { firstName: true, lastName: true } },
      patient: {
        select: {
          firstName: true, lastName: true, dob: true, gender: true,
        },
      },
      // La cabecera común pide nombre, dirección, teléfono, correo y logo.
      clinic: { select: CLINIC_LETTERHEAD_SELECT },
      diagnoses_v2: {
        select: { cie10: { select: { code: true, description: true } } },
        orderBy: { isPrimary: "desc" },
      },
    },
  });

  if (!record) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  // Visibilidad por paciente: no generar el PDF de la nota clínica (SOAP +
  // datos del paciente) para quien no puede ver a ese paciente.
  const visDenied = await assertPatientVisible(record.patientId, { userId: user.id, role: user.role, clinicId: user.clinicId });
  if (visDenied) return visDenied;

  // Bitácora de lectura: abrir (imprimir) UNA nota concreta. Solo ids. Se lanza
  // ya con los permisos pasados y se recoge tras el render del PDF, solapada con
  // él: no añade un viaje en serie. Nunca tira (ver logRead).
  const lecturaP = logRead({
    clinicId: user.clinicId,
    userId: user.id,
    kind: "nota_pdf",
    patientId: record.patientId,
    recordId: record.id,
    ...extractAuditMeta(req),
  });

  const sd = (record.specialtyData ?? {}) as {
    status?: "DRAFT" | "SIGNED";
    signedAt?: string;
    procedures?: Array<string | { name?: string }>;
    icd10?: Array<{ code?: string; label?: string }>;
  };

  const status: "DRAFT" | "SIGNED" = sd.status === "SIGNED" ? "SIGNED" : "DRAFT";

  // Diagnósticos: preferir tabla normalizada (compliance Fase B); si no
  // hay, fallback al snapshot legacy en specialtyData.icd10.
  const diagnoses: ClinicalNoteDxRow[] =
    record.diagnoses_v2.length > 0
      ? record.diagnoses_v2.map((d) => ({
          code: d.cie10.code,
          description: d.cie10.description,
        }))
      : (sd.icd10 ?? [])
          .filter((d): d is { code: string; label?: string } => typeof d?.code === "string")
          .map((d) => ({ code: d.code, description: d.label ?? "" }));

  const procedures: string[] = (sd.procedures ?? [])
    .map((p) => (typeof p === "string" ? p : p?.name ?? ""))
    .filter((s) => s.length > 0);

  // Adendas (hallazgo 25): correcciones firmadas que se guardan encima de la
  // nota sin tocarla. El `select` de arriba ya trae `specialtyData`, que es
  // donde las escribe POST /api/clinical-notes/[id]/addendum, así que no hace
  // falta pedir nada más a la base; lo que faltaba era imprimirlas.
  const addenda = readNoteAddenda(record.specialtyData);

  const patientName = `${record.patient.firstName} ${record.patient.lastName}`;
  const doctorName = record.doctor
    ? `Dr/a. ${record.doctor.firstName} ${record.doctor.lastName}`
    : null;

  // Baja el logo (con plazo y camino de respaldo): si el bucket falla, esto
  // devuelve el membrete sin logo y la nota se genera igual.
  const membrete = await clinicLetterheadProps(record.clinic);

  const element = createElement(ClinicalNoteDocument, {
    ...membrete,
    patientName,
    patientDob: record.patient.dob ? record.patient.dob.toISOString() : null,
    patientGender: record.patient.gender ?? null,
    doctorName,
    visitDate: record.visitDate.toISOString(),
    generatedAt: new Date().toISOString(),
    status,
    signedAt: sd.signedAt ?? null,
    // rev1 (m1): «Elaboró / Capturó» y «Pendiente de firma de…» si la escribió otra persona.
    capturedBy: capturoDeLaConsulta(record.specialtyData, record.doctorId),
    subjective: record.subjective,
    objective: record.objective,
    assessment: record.assessment,
    plan: record.plan,
    diagnoses,
    procedures,
    addenda,
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const buffer = await renderToBuffer(element as any);
  await lecturaP;

  const dateSlug = record.visitDate.toISOString().slice(0, 10);
  const fileName = `nota-clinica-${dateSlug}-${record.id.slice(0, 8)}.pdf`;

  return new NextResponse(buffer as unknown as BodyInit, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "private, no-cache, no-store, must-revalidate",
    },
  });
}
