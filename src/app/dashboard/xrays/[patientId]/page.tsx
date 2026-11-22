export const dynamic = "force-dynamic";

import { tokensDeLasOtrasSedes } from "@/lib/ai-tokens-owner";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { requirePermissionOrRedirect } from "@/lib/auth/require-permission";
import { hasPermission } from "@/lib/auth/permissions";
import { patientVisibilityAnd } from "@/lib/patient-visibility";
import { prisma } from "@/lib/prisma";
import { createClient as createAdmin } from "@supabase/supabase-js";
import { signMaybeUrls, soloDeSuClinica } from "@/lib/storage";
import { firmarVistasPrevias } from "@/lib/uploads/vista-previa.server";
import { menuDosNivelesEncendido } from "@/lib/menu-dos-niveles/interruptor";
import { XraysClient } from "../xrays-client";

export const metadata: Metadata = { title: "Radiografías · paciente — DaleControl" };

interface Props {
  params: Promise<{ patientId: string }>;
  searchParams: Promise<{ fileId?: string }>;
}

export default async function XraysPatientPage(props: Props) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const user = await getCurrentUser();
  // EQ-07: misma puerta que la lista y que GET /api/xrays.
  requirePermissionOrRedirect(user, "xrays.view");
  const clinicId = user.clinicId;
  const viewer = { userId: user.id, role: user.role, clinicId: user.clinicId };

  const patient = await prisma.patient.findFirst({
    where: {
      id: params.patientId,
      clinicId,
      // Visibilidad por paciente: no listar/mostrar pacientes restringidos a quien no está en su visibleUserIds.
      AND: [...patientVisibilityAnd(viewer)],
    },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      patientNumber: true,
      _count: { select: { files: true } },
    },
  });
  if (!patient) notFound();

  // REDISEÑO — el MISMO interruptor por clínica que enciende el menú de dos
  // niveles (`clinic_feature_flags`, bandera `menu-dos-niveles`), no uno
  // propio. Falla cerrado (→ false = el visor de hoy, tal cual). Va en el
  // Promise.all que ya existía; su respuesta vive 60 s en memoria por clínica.
  const [files, clinic, rediseno] = await Promise.all([
    prisma.patientFile.findMany({
      where: {
        clinicId,
        patientId: params.patientId,
        deletedAt: null,
        // El MISMO cajón que GET /api/xrays: los modelos 3D y DICOM viven en
        // «Modelos 3D». Sin esto el primer pintado listaba mallas y .dcm como
        // «archivo no visualizable» y desaparecían al refrescar la lista.
        NOT: {
          OR: [
            { category: "SCAN_STL" as any },
            { name: { endsWith: ".stl", mode: "insensitive" } },
            { name: { endsWith: ".ply", mode: "insensitive" } },
            { name: { endsWith: ".obj", mode: "insensitive" } },
            { name: { endsWith: ".dcm", mode: "insensitive" } },
            { name: { endsWith: ".dicom", mode: "insensitive" } },
          ],
        },
      },
      orderBy: { createdAt: "desc" },
      include: {
        patient: { select: { id: true, firstName: true, lastName: true, patientNumber: true } },
        xrayAnalysis: {
          select: {
            summary: true,
            findings: true,
            recommendations: true,
            severity: true,
          },
        },
      },
    }),
    prisma.clinic.findUnique({
      where: { id: clinicId },
      select: { aiTokensUsed: true, aiTokensLimit: true },
    }),
    menuDosNivelesEncendido(clinicId),
  ]);

  // Cupo POR DUEÑO: suman las otras sedes del dueño (el saldo IA no).
  const aiUsed = (clinic?.aiTokensUsed ?? 0) + (await tokensDeLasOtrasSedes(clinicId)).tokens;
  const aiLimit = clinic?.aiTokensLimit ?? 0;
  // URLs FIRMADAS desde el primer pintado (antes `toPublicFileUrl` devolvía el
  // path pelado: <img src="clinic/pat/x.jpg"> daba 404 hasta que llegaba la
  // lista del cliente, o para siempre si esa petición fallaba). Mismo veto que
  // GET /api/xrays: solo se firma lo que vive en la carpeta de su clínica.
  const paths = files.map((f) => soloDeSuClinica(f.url, f.clinicId));
  const urls = await signMaybeUrls(paths);
  const previews = await firmarVistasPrevias(
    () =>
      createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
        auth: { persistSession: false },
      }),
    files.map((f, i) => ({ path: paths[i], mimeType: f.mimeType, name: f.name })),
  );
  const normalized = files.map((f, i) => ({ ...f, url: urls[i], previewUrl: previews[i] }));

  // EQ-07: qué acciones se pintan. Se resuelven aquí, del modal (rol +
  // override), y cada endpoint las revalida con 403.
  const permsUser = { role: user.role, permissionsOverride: user.permissionsOverride ?? [] };

  return (
    <XraysClient
      patients={[patient] as any}
      recentFiles={normalized as any}
      clinicId={clinicId}
      aiUsed={aiUsed}
      aiLimit={aiLimit}
      initialPatientId={patient.id}
      initialFileId={searchParams.fileId}
      lockedToPatient
      canUpload={hasPermission(permsUser, "xrays.upload")}
      canAnalyze={hasPermission(permsUser, "xrays.analyze")}
      canEditRecords={hasPermission(permsUser, "medicalRecord.edit")}
      rediseno={rediseno}
    />
  );
}
