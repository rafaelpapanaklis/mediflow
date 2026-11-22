import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-context";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { prisma } from "@/lib/prisma";
import { getVisiblePatientClinicIds, clinicScopeFilter } from "@/lib/branches";
import { createClient as createAdmin } from "@supabase/supabase-js";
import { BUCKETS, signMaybeUrl, signMaybeUrls, soloDeSuClinica } from "@/lib/storage";
import { storageQuotaError } from "@/lib/storage-quota";
import {
  PERFILES,
  validarArchivo,
  generarLlaveAlmacenamiento,
  registrarSubidaRechazada,
  limiteSubidasPorUsuario,
} from "@/lib/uploads/validar-archivo";
import { extractAuditMeta } from "@/lib/audit";
import { registrarMovimientoDelPaciente } from "@/lib/movimientos-paciente/registrar";
import { textoArchivo } from "@/lib/movimientos-paciente/textos";
import { firmarVistasPrevias, subirVistaPrevia } from "@/lib/uploads/vista-previa.server";
import { isFileCategory } from "@/lib/uploads/patient-bulk-file-upload";

export const runtime = "nodejs";

function getAdminSupabase() {
  return createAdmin(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}

// GET /api/xrays?patientId=xxx
export async function GET(req: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // EQ-07: "Ver radiografías" existía en el modal y no lo leía nadie — el
  // dueño lo apagaba y la persona seguía viendo las placas. Ahora manda aquí y
  // en las páginas de /dashboard/xrays. Lo tienen por default SA/ADMIN/DOCTOR
  // y RECEPTIONIST (sube y organiza los archivos del paciente); READONLY no,
  // igual que no ve el expediente.
  const deniedPerm = denyIfMissingPermission(ctx, "xrays.view");
  if (deniedPerm) return deniedPerm;

  const patientId = new URL(req.url).searchParams.get("patientId");
  if (!patientId) return NextResponse.json({ error: "patientId required" }, { status: 400 });

  // Visibilidad por paciente: el filtro de abajo es solo por clinicId, así que
  // sin este gate un usuario fuera de la lista podía leer las radiografías de un
  // paciente restringido pasando su id.
  const denied = await assertPatientVisible(patientId, {
    userId: ctx.userId,
    role: ctx.role,
    clinicId: ctx.clinicId,
  });
  if (denied) return denied;

  // Los modelos 3D (SCAN_STL + mallas/DICOM por extensión) viven SOLO en la
  // pestaña "Modelos 3D" (GET /api/patients/[id]/models-3d). Excluimos aquí el
  // ESPEJO EXACTO de ese filtro para que un archivo nunca aparezca en ambas
  // vistas: /api/xrays devuelve justo el complemento. Una sola fuente de verdad.
  // (No toca la subida ni el aislamiento por clinicId.)
  // MULTI-CLÍNICA · FASE 2 — las radiografías son contenido clínico del
  // paciente, así que se leen también desde una sede vinculada. El aislamiento
  // sigue viviendo en este where compuesto (patientId + clinicId ∈ visibles):
  // un patientId de una clínica NO vinculada no devuelve nada.
  // Con el flag apagado, clinicScopeFilter devuelve ctx.clinicId pelado.
  const visibleClinicIds = await getVisiblePatientClinicIds(ctx.clinicId);

  const files = await prisma.patientFile.findMany({
    where: {
      patientId,
      clinicId: clinicScopeFilter(visibleClinicIds),
      deletedAt: null, // NOM-024 §7 — oculta radiografías borradas lógicamente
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
  });

  // Firma cada URL on-demand (TTL 5 min). Acepta tanto paths nuevos como
  // URLs legacy guardadas antes de la migración a bucket privado.
  // Firma todas las URLs en UN round-trip (createSignedUrls) en vez de N×.
  // Auditoría cloudflare (H1): solo se firma lo que vive bajo la carpeta de la clínica DUEÑA de la fila
  // (con sedes vinculadas no es siempre la de la sesión). Un `url` plantado con `db-backups/…`, otra
  // clínica o `signatures/<otra>/…` queda "" en vez de salir firmado. URLs externas: passthrough.
  const paths = files.map((f) => soloDeSuClinica(f.url, f.clinicId));
  const urls = await signMaybeUrls(paths);
  // previewUrl: copia de vista JPEG de los TIFF (src/lib/uploads/vista-previa.server.ts).
  // "" si no aplica o aún no existe → el visor la pide con POST /api/xrays/[id]/vista-previa.
  const previews = await firmarVistasPrevias(getAdminSupabase, files.map((f, i) => ({
    path: paths[i],
    mimeType: f.mimeType,
    name: f.name,
  })));
  const signed = files.map((f, i) => ({ ...f, url: urls[i], previewUrl: previews[i] }));

  return NextResponse.json(signed);
}

// POST /api/xrays — multipart form upload
export async function POST(req: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // EQ-07: "Subir radiografías y archivos del paciente". Esta ruta es también
  // la subida genérica de la ficha (fotos, PDFs, adjuntos de la nota), de ahí
  // que recepción la tenga por default.
  const deniedPerm = denyIfMissingPermission(ctx, "xrays.upload");
  if (deniedPerm) return deniedPerm;

  const formData   = await req.formData();
  const file       = formData.get("file") as File | null;
  const patientId  = formData.get("patientId") as string;
  // Lista blanca del enum FileCategory: un valor inventado antes era un 500 de Prisma.
  const categoryRaw = formData.get("category");
  const category   = isFileCategory(categoryRaw) ? categoryRaw : "OTHER";
  const notes      = (formData.get("notes") as string) || null;
  const toothStr   = formData.get("toothNumber") as string | null;
  const toothNumber = toothStr ? parseInt(toothStr) : null;
  const takenAt    = (formData.get("takenAt") as string) || null;

  if (!file || !patientId) {
    return NextResponse.json({ error: "file y patientId requeridos" }, { status: 400 });
  }

  if (!limiteSubidasPorUsuario(`dental:xrays:${ctx.userId}`)) {
    return NextResponse.json({ error: "Demasiadas subidas. Espera unos minutos." }, { status: 429 });
  }

  // Tenant + visibilidad por paciente en un solo query (barrido Ola 3): el GET
  // de esta ruta ya asserta — subir la radiografía de un paciente restringido
  // exige poder verlo. 404 uniforme (patient_not_found).
  const visDenied = await assertPatientVisible(patientId, {
    userId: ctx.userId,
    role: ctx.role,
    clinicId: ctx.clinicId,
  });
  if (visDenied) return visDenied;

  // Tope de almacenamiento por plan (enforcement) — antes de subir al bucket.
  const quotaErr = await storageQuotaError(ctx.clinicId, file.size);
  if (quotaErr) return quotaErr;

  const bytes = await file.arrayBuffer();

  const validado = await validarArchivo({
    bytes,
    nombreOriginal: file.name,
    perfil: PERFILES.RADIOGRAFIA,
  });
  if (validado.ok === false) {
    const { ipAddress, userAgent } = extractAuditMeta(req);
    await registrarSubidaRechazada({
      clinicId: ctx.clinicId,
      userId: ctx.userId,
      patientId,
      ruta: "/api/xrays",
      motivo: validado.motivo,
      codigo: validado.codigo,
      nombreOriginal: file.name,
      ipAddress,
      userAgent,
    });
    return NextResponse.json({ error: validado.motivo }, { status: 400 });
  }

  const supabase = getAdminSupabase();
  const path = generarLlaveAlmacenamiento([ctx.clinicId, patientId], validado.extensionReal);

  const { error: uploadError } = await supabase.storage
    .from(BUCKETS.PATIENT_FILES)
    .upload(path, bytes, { contentType: validado.mimeReal, upsert: false });

  if (uploadError) {
    console.error("Storage upload error:", uploadError);
    return NextResponse.json({ error: "Error al subir archivo" }, { status: 500 });
  }

  // Persistimos SOLO el path interno del bucket (no la URL completa). La
  // signed URL se genera bajo demanda en cada request de lectura.
  const record = await prisma.patientFile.create({
    data: {
      patientId,
      clinicId:   ctx.clinicId,
      uploadedBy: ctx.userId,
      name:       validado.nombreSaneado,
      url:        path,
      size:       file.size,
      mimeType:   validado.mimeReal,
      category:   category as any,
      toothNumber,
      notes,
      takenAt:    takenAt ? new Date(takenAt) : null,
    },
  });


  // ws1-t12 — la subida queda en los movimientos del paciente (sin el nombre del archivo).
  await registrarMovimientoDelPaciente({
    clinicId: ctx.clinicId,
    userId: ctx.userId,
    patientId: patientId,
    entityType: "patient-file",
    entityId: record.id,
    action: "create",
    texto: textoArchivo.subido(category),
    req,
  });

  // TIFF de sensor → copia de vista JPEG hermana (best-effort; el original no se toca).
  const vistaPath = await subirVistaPrevia({
    supabase,
    clinicId: ctx.clinicId,
    path,
    bytes: Buffer.from(bytes),
    mimeType: validado.mimeReal,
  });

  // Devolvemos al cliente la URL ya firmada para que pueda mostrar el
  // archivo de inmediato sin un GET extra.
  const signedUrl = await signMaybeUrl(path).catch(() => "");
  const previewUrl = vistaPath ? await signMaybeUrl(vistaPath).catch(() => "") : "";
  return NextResponse.json({ ...record, url: signedUrl, previewUrl }, { status: 201 });
}
