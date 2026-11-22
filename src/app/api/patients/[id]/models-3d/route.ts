import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { getAuthContext } from "@/lib/auth-context";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { prisma } from "@/lib/prisma";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { createClient as createAdmin } from "@supabase/supabase-js";
import {
  BUCKETS,
  signMaybeUrl,
  signMaybeUrls,
  extractStoragePath,
  SIGNED_URL_TTL_SECONDS,
} from "@/lib/storage";
import { validateModel3D } from "@/lib/validate-upload";
import { CBCT_LITE_SUFFIX } from "@/components/patient-3d/cbct-lite-shared";
import { storageQuotaError } from "@/lib/storage-quota";
import { registrarObjetoAlmacen } from "@/lib/storage-usage";
import {
  tieneExtensionPeligrosa,
  registrarSubidaRechazada,
  limiteSubidasPorUsuario,
} from "@/lib/uploads/validar-archivo";
import { isMeshFileError, type MeshProblem } from "@/lib/mesh-problem";
import { registrarMovimientoDelPaciente } from "@/lib/movimientos-paciente/registrar";
import { textoArchivo } from "@/lib/movimientos-paciente/textos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Subir + convertir una malla a GLB puede tardar; damos margen (Vercel Pro).
export const maxDuration = 300;

// Mallas (stl/ply/obj) + tomografías DICOM (dcm/dicom). DICOM no se renderiza
// como malla todavía: se almacena, valida y permite descargar.
const ALLOWED_EXT = ["stl", "ply", "obj", "dcm", "dicom"] as const;
const MAX_SIZE = 100 * 1024 * 1024; // 100 MB

// Mallas hasta este tamaño se convierten a GLB web DENTRO del request. Por
// encima se sube solo el original (la conversión quedaría para un job aparte)
// para no agotar memoria/tiempo de la función. La subida del original NUNCA se
// bloquea por la conversión.
const MAX_CONVERT_SIZE = 60 * 1024 * 1024; // 60 MB
// El GLB web vive JUNTO al original (mismo folder por clinicId): path + sufijo.
const WEB_GLB_SUFFIX = ".web.glb";
const GLB_CONTENT_TYPE = "model/gltf-binary";

function extOf(name: string): string {
  return (name.split(".").pop() ?? "").toLowerCase();
}

function mimeForExt(ext: string, fallback: string): string {
  switch (ext) {
    case "stl":
      return "model/stl";
    case "obj":
      return "model/obj";
    case "dcm":
    case "dicom":
      return "application/dicom";
    case "ply":
    default:
      return fallback || "application/octet-stream";
  }
}

function getAdminSupabase() {
  return createAdmin(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  );
}

// Solo estas mallas se convierten a GLB web. DICOM (.dcm/.dicom) NO se toca.
function isMeshExt(ext: string): boolean {
  const e = ext.toLowerCase();
  return e === "stl" || e === "ply" || e === "obj";
}

// Firma en UN batch las URLs del GLB web hermano (mismo path + sufijo) de cada
// malla. Devuelve "" donde no aplica (DICOM/legacy) o el objeto no existe
// (subida vieja / conversión fallida). Silencioso: no lanza ni ensucia logs.
async function signWebGlbUrls(
  urls: Array<string | null | undefined>,
  names: Array<string | null | undefined>,
): Promise<string[]> {
  const result: string[] = new Array(urls.length).fill("");
  const idxs: number[] = [];
  const paths: string[] = [];
  urls.forEach((u, i) => {
    if (!isMeshExt(extOf(names[i] || u || ""))) return;
    const p = extractStoragePath(u);
    if (!p) return;
    idxs.push(i);
    paths.push(`${p}${WEB_GLB_SUFFIX}`);
  });
  if (paths.length === 0) return result;
  try {
    const { data, error } = await getAdminSupabase()
      .storage.from(BUCKETS.PATIENT_FILES)
      .createSignedUrls(paths, SIGNED_URL_TTL_SECONDS);
    if (error || !data) return result;
    data.forEach((row, k) => {
      if (!row.error && row.signedUrl) result[idxs[k]] = row.signedUrl;
    });
  } catch {
    // best-effort: si la firma batch falla, todas quedan "".
  }
  return result;
}

// Firma en UN batch el CBCT lite hermano (`<path>.lite2.bin`) de cada set CBCT
// (.zip). Es el volumen reducido que carga el MÓVIL. Devuelve "" donde no aplica
// (no es .zip) o el lite aún no se generó → el visor móvil lo pide bajo demanda.
async function signCbctLiteUrls(
  urls: Array<string | null | undefined>,
  names: Array<string | null | undefined>,
): Promise<string[]> {
  const result: string[] = new Array(urls.length).fill("");
  const idxs: number[] = [];
  const paths: string[] = [];
  urls.forEach((u, i) => {
    if (!/\.zip$/i.test(names[i] || u || "")) return; // solo sets CBCT
    const p = extractStoragePath(u);
    if (!p) return;
    idxs.push(i);
    paths.push(`${p}${CBCT_LITE_SUFFIX}`);
  });
  if (paths.length === 0) return result;
  try {
    const { data, error } = await getAdminSupabase()
      .storage.from(BUCKETS.PATIENT_FILES)
      .createSignedUrls(paths, SIGNED_URL_TTL_SECONDS);
    if (error || !data) return result;
    data.forEach((row, k) => {
      if (!row.error && row.signedUrl) result[idxs[k]] = row.signedUrl;
    });
  } catch {
    // best-effort: si la firma batch falla, todas quedan "".
  }
  return result;
}

// GET /api/patients/[id]/models-3d — lista los modelos 3D del paciente con
// signed URL fresca por archivo. Multi-tenant: clinicId SIEMPRE de la sesión.
export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "No autenticado" }, { status: 401 });

  // EQ-07 — "Ver radiografías" (xrays.view). Estos archivos son el OTRO MEDIO
  // de la misma tabla PatientFile que sirve /api/xrays: su `NOT` es el espejo
  // exacto de este filtro, así que es un solo cajón de archivos del paciente y
  // le toca un solo interruptor. Sin este gate un READONLY —que no tiene ningún
  // xrays.*— no veía la pestaña pero recibía 200 con las signed URLs de STL,
  // DICOM y sets CBCT. Recepción SÍ lo tiene por default y no pierde nada.
  const deniedPerm = denyIfMissingPermission(ctx, "xrays.view");
  if (deniedPerm) return deniedPerm;

  // Visibilidad por paciente: 404 si el viewer no puede ver este paciente.
  const denied = await assertPatientVisible(params.id, { userId: ctx.userId, role: ctx.role, clinicId: ctx.clinicId });
  if (denied) return denied;

  const patient = await prisma.patient.findFirst({
    where: { id: params.id, clinicId: ctx.clinicId },
    select: { id: true },
  });
  if (!patient) return NextResponse.json({ error: "Paciente no encontrado" }, { status: 404 });

  const files = await prisma.patientFile.findMany({
    where: {
      patientId: params.id,
      clinicId: ctx.clinicId,
      deletedAt: null, // NOM-024 §7 — oculta modelos 3D borrados lógicamente
      OR: [
        { category: "SCAN_STL" as any },
        { name: { endsWith: ".stl", mode: "insensitive" } },
        { name: { endsWith: ".ply", mode: "insensitive" } },
        { name: { endsWith: ".obj", mode: "insensitive" } },
        { name: { endsWith: ".dcm", mode: "insensitive" } },
        { name: { endsWith: ".dicom", mode: "insensitive" } },
      ],
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      url: true,
      size: true,
      mimeType: true,
      createdAt: true,
      doctorNotes: true,
      annotations: true,
    },
  });

  // Firma todas las URLs en UN round-trip (createSignedUrls) en vez de N×.
  const urls = await signMaybeUrls(files.map((f) => f.url));
  // webUrl: GLB web-optimizado hermano (carga rápida en el visor). Vacío para
  // DICOM/legacy/sin convertir → el visor cae al original (`url`).
  const webUrls = await signWebGlbUrls(
    files.map((f) => f.url),
    files.map((f) => f.name),
  );
  // liteUrl: CBCT reducido hermano (`.lite2.bin`) para MÓVIL. Vacío si aún no existe
  // → el visor móvil lo genera bajo demanda (POST .../dicom-set/[fileId]/lite).
  const liteUrls = await signCbctLiteUrls(
    files.map((f) => f.url),
    files.map((f) => f.name),
  );
  const signed = files.map((f, i) => ({
    ...f,
    url: urls[i],
    webUrl: webUrls[i],
    liteUrl: liteUrls[i],
  }));
  return NextResponse.json(signed);
}

// POST /api/patients/[id]/models-3d — sube un modelo 3D (STL/PLY/OBJ) o una
// tomografía DICOM (.dcm/.dicom) tal cual (sin sharp). Valida extensión y
// tamaño. Crea un PatientFile con category SCAN_STL. Para mallas, además genera
// best-effort un GLB web-optimizado hermano (Meshopt + decimación) para el visor.
export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "No autenticado" }, { status: 401 });

  // EQ-07 — "Subir radiografías y archivos del paciente" (xrays.upload), el
  // mismo permiso que exige POST /api/xrays. Escribir contra el bucket consume
  // el cupo de almacenamiento del plan (hasta 2 GB por archivo), así que la
  // escritura pide la clave de ESCRITURA, no la de lectura. Recepción la tiene
  // por default —es quien sube los estudios—; READONLY no.
  const deniedPerm = denyIfMissingPermission(ctx, "xrays.upload");
  if (deniedPerm) return deniedPerm;

  // Visibilidad por paciente: 404 si el viewer no puede ver este paciente.
  const denied = await assertPatientVisible(params.id, { userId: ctx.userId, role: ctx.role, clinicId: ctx.clinicId });
  if (denied) return denied;

  const patient = await prisma.patient.findFirst({
    where: { id: params.id, clinicId: ctx.clinicId },
    select: { id: true },
  });
  if (!patient) return NextResponse.json({ error: "Paciente no encontrado" }, { status: 404 });

  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return NextResponse.json({ error: "Storage no configurado" }, { status: 500 });
  }

  if (!limiteSubidasPorUsuario(`dental:models-3d:${ctx.userId}`)) {
    return NextResponse.json({ error: "Demasiadas subidas. Espera unos minutos." }, { status: 429 });
  }

  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof Blob)) {
    return NextResponse.json({ error: "Archivo requerido" }, { status: 400 });
  }

  // Tope de almacenamiento por plan (enforcement) — antes de subir al bucket.
  const quotaErr = await storageQuotaError(ctx.clinicId, (file as Blob).size);
  if (quotaErr) return quotaErr;

  const originalName = ((file as File).name || "modelo").trim();
  const ext = extOf(originalName);
  if (!ALLOWED_EXT.includes(ext as (typeof ALLOWED_EXT)[number])) {
    return NextResponse.json(
      { error: "Formato no permitido. Solo STL, PLY, OBJ o DICOM (.dcm)." },
      { status: 400 },
    );
  }
  if (file.size > MAX_SIZE) {
    return NextResponse.json({ error: "Archivo demasiado grande (máx 100 MB)." }, { status: 413 });
  }
  // Defensa en profundidad sobre el nombre (p. ej. "escaneo.stl.exe"), aparte
  // de la extensión ya validada arriba.
  if (tieneExtensionPeligrosa(originalName)) {
    return NextResponse.json({ error: "El nombre del archivo tiene una extensión no permitida." }, { status: 400 });
  }

  // Nombre seguro para el path del bucket (conserva la extensión real).
  const safeName =
    originalName.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/_{2,}/g, "_").slice(-80) ||
    `modelo.${ext}`;
  const path = `${ctx.clinicId}/models-3d/${params.id}/${randomUUID()}-${safeName}`;
  const contentType = mimeForExt(ext, (file as File).type);

  const bytes = await file.arrayBuffer();

  // Blindaje: valida la FIRMA real del contenido, no solo la extensión. Frena
  // un ejecutable/imagen/zip renombrado a .stl/.obj/.dcm. STL/PLY/OBJ no tienen
  // firma estándar, así que el helper solo rechaza lo que positivamente NO es
  // una malla (no rompe modelos legítimos).
  const magicError = await validateModel3D(bytes, ext);
  if (magicError) {
    await registrarSubidaRechazada({
      clinicId: ctx.clinicId,
      userId: ctx.userId,
      patientId: params.id,
      ruta: "/api/patients/[id]/models-3d",
      motivo: magicError,
      codigo: "tipo_no_permitido",
      nombreOriginal: originalName,
    });
    return NextResponse.json(
      { error: "Archivo no válido: el contenido no coincide con la extensión", detalle: magicError },
      { status: 400 },
    );
  }

  const supabase = getAdminSupabase();
  const { error: uploadError } = await supabase.storage
    .from(BUCKETS.PATIENT_FILES)
    .upload(path, bytes, { contentType, upsert: false });
  if (uploadError) {
    console.error("[models-3d] storage upload error:", uploadError);
    return NextResponse.json({ error: "Error al subir el archivo" }, { status: 500 });
  }

  // Persistimos SOLO el path interno; la signed URL se genera bajo demanda.
  const record = await prisma.patientFile.create({
    data: {
      patientId: params.id,
      clinicId: ctx.clinicId,
      uploadedBy: ctx.userId,
      name: originalName,
      url: path,
      size: file.size,
      mimeType: contentType,
      category: "SCAN_STL" as any,
    },
    select: { id: true, name: true, url: true, size: true, mimeType: true, createdAt: true },
  });

  // ws1-t12 — la subida queda en los movimientos del paciente (sin el nombre del archivo).
  await registrarMovimientoDelPaciente({
    clinicId: ctx.clinicId,
    userId: ctx.userId,
    patientId: params.id,
    entityType: "patient-file",
    entityId: record.id,
    action: "create",
    texto: textoArchivo.subido("SCAN_STL"),
    req,
  });

  // Best-effort: genera y sube un GLB web-optimizado HERMANO (mismo folder por
  // clinicId) para que el visor cargue rápido. El original se conserva intacto.
  // Si la conversión o su subida fallan, la respuesta sigue OK (webUrl = "").
  let webUrl = "";
  let meshProblem: MeshProblem | null = null;
  if (isMeshExt(ext) && file.size <= MAX_CONVERT_SIZE) {
    try {
      const { convertMeshToWebGlb } = await import("@/lib/mesh-to-glb");
      const glb = await convertMeshToWebGlb(bytes, ext as "stl" | "ply" | "obj");
      const webPath = `${path}${WEB_GLB_SUFFIX}`;
      // El GLB también ocupa: si no cabe en el plan se omite (el visor usa el original).
      const glbSinCupo = await storageQuotaError(ctx.clinicId, glb.length);
      const { error: webErr } = glbSinCupo
        ? { error: new Error("sin espacio en el plan") }
        : await supabase.storage
            .from(BUCKETS.PATIENT_FILES)
            .upload(webPath, glb, { contentType: GLB_CONTENT_TYPE, upsert: true });
      if (webErr) {
        console.error("[models-3d] web GLB no subido:", webErr);
      } else {
        await registrarObjetoAlmacen({ clinicId: ctx.clinicId, kind: "MODEL_WEB", bucket: BUCKETS.PATIENT_FILES, path: webPath, sizeBytes: glb.length });
        webUrl = await signMaybeUrl(webPath).catch(() => "");
      }
    } catch (e) {
      // Malla que el visor tampoco podrá mostrar (dañada, nube de puntos, no es
      // STL/PLY/OBJ): el original se conserva igual (NOM-004), pero se le dice a
      // la UI para que avise AHORA y no cuando el doctor abra el visor.
      if (isMeshFileError(e)) meshProblem = e.code;
      console.error("[models-3d] mesh→GLB conversion skipped:", (e as Error)?.message ?? e);
    }
  }

  const signedUrl = await signMaybeUrl(record.url).catch(() => "");
  return NextResponse.json({ ...record, url: signedUrl, webUrl, meshProblem }, { status: 201 });
}
