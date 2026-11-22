// PASO 3 de la subida DIRECTA de radiografías/archivos clínicos 2D.
//
// POST /api/xrays/confirm
//   body: { patientId, path, name, category?, notes?, toothNumber?, takenAt? }
//   → el PatientFile creado (url y previewUrl firmadas), igual que POST /api/xrays
//
// El objeto YA está en el bucket. Nada de lo que diga el cliente se cree:
//   · el path debe ser una llave generada por /sign para ESTA clínica y paciente
//   · el tamaño se le pregunta a Storage, y con él se re-evalúa la cuota
//   · los BYTES pasan por el MISMO validarArchivo(PERFILES.RADIOGRAFIA) que el
//     multipart (firma real, ejecutables, scripts, imagen decodificable, PDF
//     sin JS). Si no pasa, el objeto se BORRA y se anota el rechazo.
// Después: misma fila, mismo Movimiento y misma copia de vista (TIFF) que POST
// /api/xrays. La descarga servidor→servidor no tiene el tope de 4.5 MB.

import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-context";
import { clienteAdminStorage } from "@/lib/uploads/supabase-admin.server";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { prisma } from "@/lib/prisma";
import { BUCKETS, getStorageObjectSize, removeFileFromStorage, signMaybeUrl } from "@/lib/storage";
import { storageQuotaError } from "@/lib/storage-quota";
import { extractAuditMeta } from "@/lib/audit";
import {
  PERFILES,
  generarLlaveAlmacenamiento,
  registrarSubidaRechazada,
  validarArchivo,
} from "@/lib/uploads/validar-archivo";
import { esPathDeRadiografia, extDeNombre } from "@/lib/uploads/xray-direct-upload";
import { isFileCategory } from "@/lib/uploads/patient-bulk-file-upload";
import { subirVistaPrevia } from "@/lib/uploads/vista-previa.server";
import { registrarMovimientoDelPaciente } from "@/lib/movimientos-paciente/registrar";
import { textoArchivo } from "@/lib/movimientos-paciente/textos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Descargar + validar (sharp decodifica la imagen entera) + copia de vista.
export const maxDuration = 120;

/** Justo después del PUT, Storage puede tardar un instante en listar el objeto. */
async function tamanoConReintentos(path: string): Promise<number | null> {
  for (let i = 0; i < 3; i++) {
    const size = await getStorageObjectSize(path);
    if (size != null) return size;
    if (i < 2) await new Promise((r) => setTimeout(r, 400 * (i + 1)));
  }
  return null;
}

export async function POST(req: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const deniedPerm = denyIfMissingPermission(ctx, "xrays.upload");
  if (deniedPerm) return deniedPerm;

  const body = await req.json().catch(() => ({}));
  const patientId = typeof body?.patientId === "string" ? body.patientId : "";
  let path = typeof body?.path === "string" ? body.path : "";
  const name = String(body?.name ?? "").trim().slice(0, 240) || "archivo";
  const category = isFileCategory(body?.category) ? body.category : "OTHER";
  const notes = typeof body?.notes === "string" && body.notes.trim() ? body.notes.slice(0, 5000) : null;
  const toothNumber = Number.isInteger(Number(body?.toothNumber)) && body?.toothNumber !== "" && body?.toothNumber != null
    ? Number(body.toothNumber)
    : null;
  const takenAtRaw = typeof body?.takenAt === "string" && body.takenAt ? new Date(body.takenAt) : null;
  const takenAt = takenAtRaw && !Number.isNaN(takenAtRaw.getTime()) ? takenAtRaw : null;
  if (!patientId || !path) return NextResponse.json({ error: "Faltan patientId y path" }, { status: 400 });

  const visDenied = await assertPatientVisible(patientId, {
    userId: ctx.userId,
    role: ctx.role,
    clinicId: ctx.clinicId,
  });
  if (visDenied) return visDenied;

  // Solo una llave generada por /sign para ESTA clínica y ESTE paciente.
  if (!esPathDeRadiografia(path, ctx.clinicId, patientId)) {
    return NextResponse.json({ error: "Path inválido" }, { status: 400 });
  }

  // Idempotencia: un /confirm repetido devuelve la fila que ya existe.
  const existente = await prisma.patientFile.findFirst({
    where: { clinicId: ctx.clinicId, patientId, url: path, deletedAt: null },
  });
  if (existente) {
    const url = await signMaybeUrl(existente.url).catch(() => "");
    return NextResponse.json({ ...existente, url, previewUrl: "", alreadyRegistered: true });
  }

  const realSize = await tamanoConReintentos(path);
  if (realSize == null) {
    return NextResponse.json(
      { error: "No pudimos verificar el archivo subido. Vuelve a intentarlo.", code: "SIZE_UNVERIFIED" },
      { status: 409 },
    );
  }
  if (realSize > PERFILES.RADIOGRAFIA.maxBytes) {
    await removeFileFromStorage(path).catch(() => {});
    return NextResponse.json({ error: "Archivo demasiado grande (máx 50 MB)" }, { status: 413 });
  }
  // Cuota con el tamaño REAL; si no cabe, el objeto se borra (sin fila sería espacio fantasma).
  const quotaErr = await storageQuotaError(ctx.clinicId, realSize);
  if (quotaErr) {
    await removeFileFromStorage(path).catch(() => {});
    return quotaErr;
  }

  const supabase = clienteAdminStorage();
  if (!supabase) return NextResponse.json({ error: "Storage no configurado" }, { status: 500 });
  const dl = await supabase.storage.from(BUCKETS.PATIENT_FILES).download(path);
  if (dl.error || !dl.data) {
    return NextResponse.json(
      { error: "No pudimos leer el archivo subido. Vuelve a intentarlo.", code: "SIZE_UNVERIFIED" },
      { status: 409 },
    );
  }
  const bytes = Buffer.from(await dl.data.arrayBuffer());

  // La MISMA validación por bytes que el multipart.
  const validado = await validarArchivo({ bytes, nombreOriginal: name, perfil: PERFILES.RADIOGRAFIA });
  if (validado.ok === false) {
    await removeFileFromStorage(path).catch((e) => console.error("[xrays/confirm] no se pudo borrar el objeto inválido:", e));
    const { ipAddress, userAgent } = extractAuditMeta(req);
    await registrarSubidaRechazada({
      clinicId: ctx.clinicId,
      userId: ctx.userId,
      patientId,
      ruta: "/api/xrays/confirm",
      motivo: validado.motivo,
      codigo: validado.codigo,
      nombreOriginal: name,
      ipAddress,
      userAgent,
    });
    return NextResponse.json({ error: validado.motivo }, { status: 400 });
  }

  // El path lleva la extensión DECLARADA. Si los bytes dicen otra (un .jpg que
  // es PNG, frecuente en exportadores de sensores), se re-guarda con la real y el
  // Content-Type correcto: el multipart guarda siempre la extensión real.
  if (extDeNombre(path) !== validado.extensionReal) {
    const nuevo = generarLlaveAlmacenamiento([ctx.clinicId, patientId], validado.extensionReal);
    const { error } = await supabase.storage
      .from(BUCKETS.PATIENT_FILES)
      .upload(nuevo, bytes, { contentType: validado.mimeReal, upsert: false });
    if (error) {
      console.error("[xrays/confirm] no se pudo re-guardar con la extensión real:", error);
      return NextResponse.json({ error: "Error al subir archivo" }, { status: 500 });
    }
    await removeFileFromStorage(path).catch(() => {});
    path = nuevo;
  }

  const record = await prisma.patientFile.create({
    data: {
      patientId,
      clinicId: ctx.clinicId,
      uploadedBy: ctx.userId,
      name: validado.nombreSaneado,
      url: path,
      size: realSize,
      mimeType: validado.mimeReal,
      category: category as any,
      toothNumber,
      notes,
      takenAt,
    },
  });

  // ws1-t12 — mismo Movimiento que el multipart (sin el nombre del archivo).
  await registrarMovimientoDelPaciente({
    clinicId: ctx.clinicId,
    userId: ctx.userId,
    patientId,
    entityType: "patient-file",
    entityId: record.id,
    action: "create",
    texto: textoArchivo.subido(category),
    req,
  });

  const vistaPath = await subirVistaPrevia({
    supabase,
    clinicId: ctx.clinicId,
    path,
    bytes,
    mimeType: validado.mimeReal,
  });

  const url = await signMaybeUrl(path).catch(() => "");
  const previewUrl = vistaPath ? await signMaybeUrl(vistaPath).catch(() => "") : "";
  return NextResponse.json({ ...record, url, previewUrl }, { status: 201 });
}
