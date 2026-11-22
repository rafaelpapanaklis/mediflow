// Limpieza de una subida DIRECTA de radiografía que no llegó a /confirm (corte de
// red, cancelación). Sin esto el objeto quedaría ocupando espacio sin fila.
//
// POST /api/xrays/abort   body: { patientId, path }
// Solo borra una llave generada por /api/xrays/sign para ESTA clínica y paciente
// y que NO tenga fila en patient_files (lo ya registrado no se toca nunca: el
// borrado de un archivo del expediente es lógico, NOM-004).

import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-context";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { prisma } from "@/lib/prisma";
import { removeFileFromStorage } from "@/lib/storage";
import { esPathDeRadiografia } from "@/lib/uploads/xray-direct-upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const deniedPerm = denyIfMissingPermission(ctx, "xrays.upload");
  if (deniedPerm) return deniedPerm;

  const body = await req.json().catch(() => ({}));
  const patientId = typeof body?.patientId === "string" ? body.patientId : "";
  const path = typeof body?.path === "string" ? body.path : "";
  if (!patientId || !path) return NextResponse.json({ error: "Faltan patientId y path" }, { status: 400 });

  const visDenied = await assertPatientVisible(patientId, {
    userId: ctx.userId,
    role: ctx.role,
    clinicId: ctx.clinicId,
  });
  if (visDenied) return visDenied;
  if (!esPathDeRadiografia(path, ctx.clinicId, patientId)) {
    return NextResponse.json({ error: "Path inválido" }, { status: 400 });
  }

  // Algo ya registrado (aunque sea con borrado lógico) no se borra desde aquí.
  const registrado = await prisma.patientFile.findFirst({
    where: { clinicId: ctx.clinicId, patientId, url: path },
    select: { id: true },
  });
  if (registrado) return NextResponse.json({ ok: true, removed: false });

  await removeFileFromStorage(path).catch((e) => console.error("[xrays/abort] no se pudo borrar:", e));
  return NextResponse.json({ ok: true, removed: true });
}
