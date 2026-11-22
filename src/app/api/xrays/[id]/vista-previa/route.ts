// POST /api/xrays/[id]/vista-previa — genera BAJO DEMANDA la copia de vista JPEG
// de un archivo que el navegador no sabe pintar (TIFF) y devuelve su URL firmada.
//
// La copia se genera al subir (POST /api/xrays y /confirm). Esto cubre lo que
// llegó por otro camino: la importación masiva de «Importar mi clínica» (que
// acepta .tif/.tiff) y cualquier TIFF anterior (hoy no hay ninguno en
// producción). Idempotente: si la copia ya existe solo se firma.
//
// Permiso: xrays.view — es para VER el archivo (quien lo ve, lo tiene que poder
// pintar). La copia cuenta en la cuota de la clínica dueña del archivo y no se
// genera si no cabe. El original no se toca.

import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-context";
import { clienteAdminStorage } from "@/lib/uploads/supabase-admin.server";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { prisma } from "@/lib/prisma";
import { getVisiblePatientClinicIds, clinicScopeFilter } from "@/lib/branches";
import { BUCKETS, extractStoragePath, getStorageObjectSize, signMaybeUrl } from "@/lib/storage";
import { esPathDeLaClinica } from "@/lib/storage-paths";
import { PERFILES, limiteSubidasPorUsuario } from "@/lib/uploads/validar-archivo";
import { SUFIJO_VISTA_PREVIA, necesitaVistaPrevia } from "@/lib/uploads/tipo-archivo-visual";
import { subirVistaPrevia } from "@/lib/uploads/vista-previa.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const deniedPerm = denyIfMissingPermission(ctx, "xrays.view");
  if (deniedPerm) return deniedPerm;

  // Mismo alcance de lectura que GET /api/xrays (sedes vinculadas incluidas).
  const visibleClinicIds = await getVisiblePatientClinicIds(ctx.clinicId);
  const file = await prisma.patientFile.findFirst({
    where: { id: params.id, clinicId: clinicScopeFilter(visibleClinicIds), deletedAt: null },
    select: { id: true, clinicId: true, patientId: true, url: true, name: true, mimeType: true },
  });
  if (!file) return NextResponse.json({ error: "Archivo no encontrado" }, { status: 404 });
  if (file.patientId) {
    const visDenied = await assertPatientVisible(file.patientId, {
      userId: ctx.userId,
      role: ctx.role,
      clinicId: ctx.clinicId,
    });
    if (visDenied) return visDenied;
  }

  const path = extractStoragePath(file.url);
  if (!path || !esPathDeLaClinica(path, file.clinicId)) {
    return NextResponse.json({ error: "Archivo no encontrado" }, { status: 404 });
  }
  if (!necesitaVistaPrevia({ mimeType: file.mimeType, name: file.name, url: path })) {
    return NextResponse.json({ previewUrl: "", motivo: "no_aplica" });
  }

  const vistaPath = `${path}${SUFIJO_VISTA_PREVIA}`;
  // ¿Ya existe? Solo se firma.
  if ((await getStorageObjectSize(vistaPath)) != null) {
    return NextResponse.json({ previewUrl: await signMaybeUrl(vistaPath).catch(() => "") });
  }

  // Generarla descarga hasta 50 MB y los decodifica: con tope por usuario.
  if (!limiteSubidasPorUsuario(`dental:xrays-vista:${ctx.userId}`, 20)) {
    return NextResponse.json({ error: "Demasiadas solicitudes. Espera unos minutos." }, { status: 429 });
  }
  const size = await getStorageObjectSize(path);
  if (size == null || size > PERFILES.RADIOGRAFIA.maxBytes) {
    return NextResponse.json({ previewUrl: "", motivo: "sin_original" });
  }
  const supabase = clienteAdminStorage();
  if (!supabase) return NextResponse.json({ error: "Storage no configurado" }, { status: 500 });
  const dl = await supabase.storage.from(BUCKETS.PATIENT_FILES).download(path);
  if (dl.error || !dl.data) return NextResponse.json({ previewUrl: "", motivo: "sin_original" });

  const hecha = await subirVistaPrevia({
    supabase,
    clinicId: file.clinicId,
    path,
    bytes: Buffer.from(await dl.data.arrayBuffer()),
    mimeType: file.mimeType ?? "image/tiff",
  });
  if (!hecha) return NextResponse.json({ previewUrl: "", motivo: "no_se_pudo" });
  return NextResponse.json({ previewUrl: await signMaybeUrl(hecha).catch(() => "") });
}
