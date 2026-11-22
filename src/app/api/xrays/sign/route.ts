// PASO 1 de la subida DIRECTA de radiografías/archivos clínicos 2D de más de
// ~4 MB (contrato en src/lib/uploads/xray-direct-upload.ts).
//
// POST /api/xrays/sign   body: { patientId, name, size }
//   → { path, signedUrl, token, contentType }
//
// El binario NO pasa por aquí (Vercel corta el cuerpo en ~4.5 MB). Se valida lo
// que se puede sin bytes —permiso, paciente visible de ESTA clínica, nombre,
// extensión, tamaño declarado y cuota— y el PATH lo compone el servidor. La
// firma real del contenido la revisa /api/xrays/confirm, que se descarga el
// objeto ya subido y lo borra si no es lo que dice ser.

import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-context";
import { clienteAdminStorage } from "@/lib/uploads/supabase-admin.server";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { BUCKETS } from "@/lib/storage";
import { storageQuotaError } from "@/lib/storage-quota";
import {
  PERFILES,
  generarLlaveAlmacenamiento,
  limiteSubidasPorUsuario,
  tieneExtensionPeligrosa,
} from "@/lib/uploads/validar-archivo";
import {
  MENSAJE_DICOM,
  esDicomPorNombre,
  extensionDeRadiografia,
  mimeDeExtension,
} from "@/lib/uploads/xray-direct-upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // La misma llave que el POST multipart de /api/xrays.
  const deniedPerm = denyIfMissingPermission(ctx, "xrays.upload");
  if (deniedPerm) return deniedPerm;

  const body = await req.json().catch(() => ({}));
  const patientId = typeof body?.patientId === "string" ? body.patientId : "";
  const name = String(body?.name ?? "").trim().slice(0, 240);
  const size = Number(body?.size);
  if (!patientId || !name) {
    return NextResponse.json({ error: "Faltan patientId y nombre" }, { status: 400 });
  }

  // Mismo contador que el multipart: una subida = un intento, vaya por donde vaya.
  if (!limiteSubidasPorUsuario(`dental:xrays:${ctx.userId}`)) {
    return NextResponse.json({ error: "Demasiadas subidas. Espera unos minutos." }, { status: 429 });
  }

  // Tenant + visibilidad del paciente (404 uniforme), igual que el multipart.
  const visDenied = await assertPatientVisible(patientId, {
    userId: ctx.userId,
    role: ctx.role,
    clinicId: ctx.clinicId,
  });
  if (visDenied) return visDenied;

  if (tieneExtensionPeligrosa(name)) {
    return NextResponse.json({ error: "El nombre del archivo tiene una extensión no permitida" }, { status: 400 });
  }
  if (esDicomPorNombre(name)) {
    return NextResponse.json({ error: MENSAJE_DICOM, code: "DICOM_EN_MODELOS_3D" }, { status: 400 });
  }
  const ext = extensionDeRadiografia(name);
  if (!ext) {
    return NextResponse.json(
      { error: "Formato no permitido. Se aceptan JPG, PNG, GIF, WebP, BMP, TIFF y PDF." },
      { status: 400 },
    );
  }
  const maxBytes = PERFILES.RADIOGRAFIA.maxBytes;
  if (!Number.isFinite(size) || size <= 0) {
    return NextResponse.json({ error: "Falta el tamaño del archivo" }, { status: 400 });
  }
  if (size > maxBytes) {
    return NextResponse.json(
      { error: `Archivo demasiado grande (máx ${Math.round(maxBytes / 1024 / 1024)} MB)`, code: "FILE_TOO_LARGE" },
      { status: 413 },
    );
  }

  // Cuota con el tamaño DECLARADO (el real lo vuelve a medir /confirm).
  const quotaErr = await storageQuotaError(ctx.clinicId, size);
  if (quotaErr) return quotaErr;


  // Misma carpeta y forma de llave que el multipart: <clinicId>/<patientId>/<epoch>_<uuid>.<ext>.
  const path = generarLlaveAlmacenamiento([ctx.clinicId, patientId], ext);
  const supabase = clienteAdminStorage();
  if (!supabase) return NextResponse.json({ error: "Storage no configurado" }, { status: 500 });
  // upsert: true para que un reintento del PUT sobre el mismo path no muera con 409
  // (el path lleva un UUID recién generado: no pisa nada ajeno).
  const { data, error } = await supabase.storage
    .from(BUCKETS.PATIENT_FILES)
    .createSignedUploadUrl(path, { upsert: true });
  if (error || !data) {
    console.error("[xrays/sign] createSignedUploadUrl:", error);
    return NextResponse.json({ error: "No se pudo preparar la subida. Intenta de nuevo." }, { status: 500 });
  }

  return NextResponse.json({
    path,
    token: data.token,
    signedUrl: data.signedUrl,
    contentType: mimeDeExtension(ext),
  });
}
