/**
 * ws1-t11 — «Guardar en el expediente» un archivo del Inbox.
 *
 * Run: npm run test:inbox-enviar-guardar
 *
 * Route handler REAL (attachments/[messageId]/save). De mentira: sesión,
 * Prisma, Meta, Storage y las tres subidas de la ficha a las que delega
 * (POST /api/xrays, POST /api/patients/[id]/models-3d y la acción de Fotos
 * clínicas), que aquí solo apuntan qué les llegó.
 */
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest, NextResponse } from "next/server";

let ctx: any;
let mensaje: any;
let pacientes: Record<string, { id: string; clinicId: string }>;
let enMeta: Record<string, Buffer | null>; // null = Meta ya lo borró
let enStorage: Record<string, Buffer>;
let permisoClinico: boolean;
let respuestaFicha: { status: number; body: any };
const subidasFicha: any[] = [];
const subidasModelo: any[] = [];
const subidasFoto: any[] = [];
const actualizados: any[] = [];
const pedidosAMeta: string[] = [];

mock.module("@/lib/auth-context", { namedExports: { getAuthContext: async () => ctx } });
mock.module("@/lib/patient-visibility", { namedExports: { assertPatientVisible: async () => null } });
mock.module("@/lib/crypto/envelope", { namedExports: { decryptField: (s: string) => s } });
mock.module("@/lib/clinical-shared/auth/guard", {
  namedExports: { sinPermisoClinico: () => (permisoClinico ? null : { ok: false, error: "Sin permiso clínico" }) },
});
mock.module("@/lib/prisma", {
  namedExports: {
    prisma: {
      inboxMessage: {
        findFirst: async (a: any) =>
          mensaje && a.where.id === mensaje.id && a.where.thread.clinicId === mensaje.thread.clinicId ? mensaje : null,
        findUnique: async () => (mensaje ? { attachments: mensaje.attachments } : null),
        update: async (a: any) => { actualizados.push(a); mensaje.attachments = a.data.attachments; return {}; },
      },
      inboxThread: { findFirst: async () => null },
      patient: {
        findFirst: async (a: any) => {
          const p = pacientes[a.where.id];
          return p && p.clinicId === a.where.clinicId ? { id: p.id } : null;
        },
      },
    },
  },
});
mock.module("@/lib/storage", {
  namedExports: {
    BUCKETS: { PATIENT_FILES: "patient-files" },
    esPathDeLaClinica: (p: string, c: string) => !!p && p.startsWith(`${c}/`) && !p.includes(".."),
    createSignedFileUrl: async (p: string) => `https://storage.prueba/${p}`,
  },
});
mock.module("@/lib/whatsapp", {
  namedExports: {
    getWhatsAppMediaMeta: async (_tok: string, mediaId: string) => {
      pedidosAMeta.push(mediaId);
      const bytes = enMeta[mediaId];
      return bytes ? { url: `https://meta.prueba/${mediaId}`, mimeType: "application/octet-stream", fileSize: bytes.length } : null;
    },
  },
});

/** Las subidas de la ficha: apuntan lo que reciben y contestan lo que la prueba diga. */
async function leerForm(req: NextRequest) {
  const form = await req.formData();
  const file = form.get("file") as File;
  return {
    patientId: form.get("patientId"),
    category: form.get("category"),
    notes: form.get("notes"),
    fileName: file.name,
    fileType: file.type,
    bytes: Buffer.from(await file.arrayBuffer()).toString("latin1"),
    userAgent: req.headers.get("user-agent"),
  };
}
mock.module("@/app/api/xrays/route", {
  namedExports: {
    POST: async (req: NextRequest) => {
      subidasFicha.push(await leerForm(req));
      return NextResponse.json(respuestaFicha.body, { status: respuestaFicha.status });
    },
  },
});
mock.module("@/app/api/patients/[id]/models-3d/route", {
  namedExports: {
    POST: async (req: NextRequest, props: any) => {
      subidasModelo.push({ ...(await leerForm(req)), id: (await props.params).id });
      return NextResponse.json({ id: "modelo_1" }, { status: 201 });
    },
  },
});
mock.module("@/app/actions/clinical-shared/photos", {
  namedExports: {
    uploadClinicalPhotoAction: async (form: FormData) => {
      const file = form.get("file") as File;
      subidasFoto.push({ patientId: form.get("patientId"), module: form.get("module"), photoType: form.get("photoType"), stage: form.get("stage"), fileName: file.name, fileType: file.type });
      return { ok: true, data: { id: "foto_1" } };
    },
  },
});

const fetchReal = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const u = String(url);
  if (u.startsWith("https://meta.prueba/")) {
    assert.equal(init?.headers?.Authorization, "Bearer TOKEN"); // el token va del servidor a Meta, nunca al navegador
    const bytes = enMeta[u.slice("https://meta.prueba/".length)];
    return bytes ? new Response(new Uint8Array(bytes), { status: 200 }) : new Response("no", { status: 404 });
  }
  if (u.startsWith("https://storage.prueba/")) {
    const bytes = enStorage[u.slice("https://storage.prueba/".length)];
    return bytes ? new Response(new Uint8Array(bytes), { status: 200 }) : new Response("no", { status: 404 });
  }
  return fetchReal(url, init);
}) as typeof fetch;

const TODO = ["inbox.view", "xrays.upload"];
function como(permisos: string[] = TODO) {
  ctx = { userId: "u1", clinicId: "cli_a", role: "RECEPTIONIST", permissionsOverride: permisos };
}
function conAdjuntos(attachments: any[], patientId: string | null = "pac_1") {
  mensaje = {
    id: "msg_1",
    attachments,
    thread: {
      clinicId: "cli_a",
      patientId,
      patient: patientId ? { id: patientId, firstName: "Ximena", lastName: "Padilla" } : null,
      clinic: { waAccessToken: "TOKEN" },
    },
  };
}
const FOTO = { kind: "image", mediaId: "M_FOTO", mime: "image/jpeg" };

beforeEach(() => {
  como();
  conAdjuntos([FOTO]);
  pacientes = { pac_1: { id: "pac_1", clinicId: "cli_a" }, pac_2: { id: "pac_2", clinicId: "cli_a" }, pac_ajeno: { id: "pac_ajeno", clinicId: "cli_b" } };
  enMeta = { M_FOTO: Buffer.from("BYTES-DE-LA-FOTO"), M_PDF: Buffer.from("BYTES-DEL-PDF"), M_STL: Buffer.from("BYTES-DEL-STL"), M_VIEJO: null };
  enStorage = {};
  permisoClinico = true;
  respuestaFicha = { status: 201, body: { id: "archivo_1" } };
  for (const l of [subidasFicha, subidasModelo, subidasFoto, actualizados, pedidosAMeta]) l.length = 0;
});

const url = "https://panel.prueba/api/inbox/attachments/msg_1/save";
const params = { params: Promise.resolve({ messageId: "msg_1" }) };
const ruta = async () => import("../attachments/[messageId]/save/route");
const guardar = async (body: unknown) =>
  (await ruta()).POST(new NextRequest(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "user-agent": "navegador-de-prueba" } }), params);
const info = async (i = 0) => (await ruta()).GET(new NextRequest(`${url}?i=${i}`), params);
const nadaGuardado = () => { assert.equal(subidasFicha.length + subidasModelo.length + subidasFoto.length, 0); assert.equal(actualizados.length, 0); };

test("GET: dice de qué paciente es la conversación, a dónde puede ir el archivo y si hay permiso", async () => {
  const res = await info();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    patient: { id: "pac_1", firstName: "Ximena", lastName: "Padilla" },
    clase: "imagen",
    destinos: ["archivo", "foto-clinica"],
    permisos: { archivo: true, "foto-clinica": true },
    savedTo: null,
  });
  como(["inbox.view"]);      // sin «subir radiografías y archivos»
  permisoClinico = false;    // ni permiso clínico
  assert.deepEqual((await (await info()).json()).permisos, { archivo: false, "foto-clinica": false });
});

test("foto → archivos de la ficha: la baja de Meta el SERVIDOR y se la pasa a la subida de la ficha, con su tipo", async () => {
  const res = await guardar({ i: 0, destino: "archivo", category: "XRAY_PANORAMIC" });
  assert.equal(res.status, 201);
  const { savedTo } = await res.json();
  assert.deepEqual({ ...savedTo, at: "" }, { destino: "archivo", patientId: "pac_1", detalle: "XRAY_PANORAMIC", recordId: "archivo_1", at: "" });

  assert.deepEqual(subidasFicha, [{
    patientId: "pac_1", category: "XRAY_PANORAMIC", notes: "Recibido por WhatsApp",
    fileName: "foto-whatsapp.jpg", fileType: "image/jpeg", bytes: "BYTES-DE-LA-FOTO",
    userAgent: "navegador-de-prueba",
  }]);
  // la marca queda en el adjunto, para pintar «Guardado en el expediente · …»
  assert.equal(actualizados.length, 1);
  assert.deepEqual({ ...mensaje.attachments[0].savedTo, at: "" }, { destino: "archivo", patientId: "pac_1", detalle: "XRAY_PANORAMIC", recordId: "archivo_1", at: "" });
  assert.equal(mensaje.attachments[0].mediaId, "M_FOTO"); // el adjunto sigue intacto
});

test("ya guardado: avisa dónde (409) y NO lo guarda otra vez; solo con «guardar otra copia»", async () => {
  await guardar({ i: 0, destino: "archivo", category: "XRAY_PANORAMIC" });
  subidasFicha.length = 0; pedidosAMeta.length = 0; actualizados.length = 0;

  const res = await guardar({ i: 0, destino: "archivo", category: "OTHER" });
  assert.equal(res.status, 409);
  const data = await res.json();
  assert.equal(data.error, "already_saved");
  assert.equal(data.savedTo.detalle, "XRAY_PANORAMIC");
  assert.equal(pedidosAMeta.length, 0); // ni siquiera se baja
  nadaGuardado();

  const otra = await guardar({ i: 0, destino: "archivo", category: "OTHER", again: true });
  assert.equal(otra.status, 201);
  assert.equal(subidasFicha.length, 1);
});

test("Meta ya lo borró → 410 expired: se dice, y no se guarda ni se marca", async () => {
  conAdjuntos([{ kind: "image", mediaId: "M_VIEJO", mime: "image/jpeg" }]);
  const res = await guardar({ i: 0, destino: "archivo", category: "PHOTO_INTRAORAL" });
  assert.deepEqual([res.status, (await res.json()).error], [410, "expired"]);
  nadaGuardado();
});

test("WhatsApp desconectado (sin token) → 503, sin pedirle nada a Meta", async () => {
  mensaje.thread.clinic.waAccessToken = null;
  const res = await guardar({ i: 0, destino: "archivo", category: "PHOTO_INTRAORAL" });
  assert.deepEqual([res.status, (await res.json()).error], [503, "whatsapp_not_connected"]);
  assert.equal(pedidosAMeta.length, 0);
  nadaGuardado();
});

test("sin permiso de subir a la ficha → 403 ANTES de bajar nada", async () => {
  como(["inbox.view"]);
  const res = await guardar({ i: 0, destino: "archivo", category: "XRAY_PANORAMIC" });
  assert.deepEqual([res.status, (await res.json()).error], [403, "no_permission"]);
  permisoClinico = false;
  como();
  const foto = await guardar({ i: 0, destino: "foto-clinica", photoType: "intraoral_front", stage: "pre" });
  assert.equal(foto.status, 403);
  assert.equal(pedidosAMeta.length, 0);
  nadaGuardado();
});

test("sin permiso de ver el Inbox → 403", async () => {
  como(["xrays.upload"]);
  assert.equal((await guardar({ i: 0, destino: "archivo", category: "OTHER" })).status, 403);
  assert.equal((await info()).status, 403);
});

test("conversación ligada a un paciente: va a SU expediente aunque el navegador mande otro", async () => {
  const res = await guardar({ i: 0, destino: "archivo", category: "OTHER", patientId: "pac_2" });
  assert.equal(res.status, 201);
  assert.equal(subidasFicha[0].patientId, "pac_1");
});

test("conversación sin paciente: hay que elegirlo; uno de otra clínica no vale", async () => {
  conAdjuntos([FOTO], null);
  let res = await guardar({ i: 0, destino: "archivo", category: "OTHER" });
  assert.deepEqual([res.status, (await res.json()).error], [400, "patient_required"]);
  res = await guardar({ i: 0, destino: "archivo", category: "OTHER", patientId: "pac_ajeno" });
  assert.deepEqual([res.status, (await res.json()).error], [404, "patient_not_found"]);
  assert.equal(pedidosAMeta.length, 0);
  nadaGuardado();
  res = await guardar({ i: 0, destino: "archivo", category: "OTHER", patientId: "pac_2" });
  assert.equal(res.status, 201);
  assert.equal(subidasFicha[0].patientId, "pac_2");
  assert.equal(mensaje.attachments[0].savedTo.patientId, "pac_2");
});

test("foto → Fotos clínicas: pide tipo de foto y etapa, y usa la acción de la pestaña (módulo general)", async () => {
  let res = await guardar({ i: 0, destino: "foto-clinica", photoType: "intraoral_front" });
  assert.deepEqual([res.status, (await res.json()).error], [400, "bad_photo"]);
  res = await guardar({ i: 0, destino: "foto-clinica", photoType: "intraoral_front", stage: "post" });
  assert.equal(res.status, 201);
  assert.deepEqual(subidasFoto, [{ patientId: "pac_1", module: "general", photoType: "intraoral_front", stage: "post", fileName: "foto-whatsapp.jpg", fileType: "image/jpeg" }]);
  assert.deepEqual({ ...mensaje.attachments[0].savedTo, at: "" }, { destino: "foto-clinica", patientId: "pac_1", detalle: "intraoral_front", recordId: "foto_1", at: "" });
});

test("PDF → archivos de la ficha (no a Fotos clínicas); STL → Modelos 3D", async () => {
  conAdjuntos([
    { kind: "document", mediaId: "M_PDF", mime: "application/pdf", filename: "Reporte.pdf" },
    { kind: "document", mediaId: "M_STL", mime: "application/vnd.ms-pki.stl", filename: "escaneo.stl" },
  ]);
  let res = await guardar({ i: 0, destino: "foto-clinica", photoType: "intraoral_front", stage: "pre" });
  assert.deepEqual([res.status, (await res.json()).error], [400, "bad_destination"]);
  res = await guardar({ i: 0, destino: "archivo", category: "CONSENT_FORM" });
  assert.equal(res.status, 201);
  assert.deepEqual([subidasFicha[0].fileName, subidasFicha[0].fileType, subidasFicha[0].category], ["Reporte.pdf", "application/pdf", "CONSENT_FORM"]);

  res = await guardar({ i: 1, destino: "modelo-3d" });
  assert.equal(res.status, 201);
  assert.deepEqual([subidasModelo[0].id, subidasModelo[0].fileName, subidasModelo[0].bytes], ["pac_1", "escaneo.stl", "BYTES-DEL-STL"]);
  // cada adjunto lleva SU marca
  assert.equal(mensaje.attachments[0].savedTo.destino, "archivo");
  assert.equal(mensaje.attachments[1].savedTo.destino, "modelo-3d");
});

test("lo que la ficha no acepta (Word, audio, video, calcomanía) no se guarda: 400 not_saveable", async () => {
  conAdjuntos([
    { kind: "document", mediaId: "M_PDF", filename: "carta.docx" },
    { kind: "audio", mediaId: "M_PDF", mime: "audio/ogg" },
    { kind: "video", mediaId: "M_PDF", mime: "video/mp4" },
    { kind: "sticker", mediaId: "M_PDF", mime: "image/webp" },
  ]);
  for (const i of [0, 1, 2, 3]) {
    const res = await guardar({ i, destino: "archivo", category: "OTHER" });
    assert.deepEqual([res.status, (await res.json()).error], [400, "not_saveable"], String(i));
  }
  assert.equal(pedidosAMeta.length, 0);
  nadaGuardado();
});

test("lo que mandó la clínica (copia en nuestro Storage) se guarda desde ahí, sin ir a Meta; una copia ajena no se lee", async () => {
  enStorage["cli_a/inbox/hilo_1/u.pdf"] = Buffer.from("PDF-NUESTRO");
  conAdjuntos([{ kind: "document", storageKey: "cli_a/inbox/hilo_1/u.pdf", name: "Presupuesto.pdf", mime: "application/pdf", size: 11, mediaId: "M_PDF" }]);
  let res = await guardar({ i: 0, destino: "archivo", category: "OTHER" });
  assert.equal(res.status, 201);
  assert.equal(subidasFicha[0].bytes, "PDF-NUESTRO");
  assert.equal(pedidosAMeta.length, 0);

  enStorage["cli_b/inbox/hilo_9/u.pdf"] = Buffer.from("PDF-AJENO");
  conAdjuntos([{ kind: "document", storageKey: "cli_b/inbox/hilo_9/u.pdf", name: "Ajeno.pdf", mime: "application/pdf" }]);
  res = await guardar({ i: 0, destino: "archivo", category: "OTHER" });
  assert.equal(res.status, 404);
  assert.equal(subidasFicha.length, 1);
});

test("si la subida de la ficha lo rechaza (tipo, sin espacio…), se devuelve SU motivo y no se marca como guardado", async () => {
  respuestaFicha = { status: 400, body: { error: "El tipo real del archivo (text/html) no está permitido para radiografía o archivo clínico" } };
  let res = await guardar({ i: 0, destino: "archivo", category: "OTHER" });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "save_rejected", detalle: "El tipo real del archivo (text/html) no está permitido para radiografía o archivo clínico" });
  respuestaFicha = { status: 402, body: { error: "Llegaste al límite de almacenamiento de tu plan." } };
  res = await guardar({ i: 0, destino: "archivo", category: "OTHER" });
  assert.equal(res.status, 402);
  assert.equal(actualizados.length, 0);
  assert.equal(mensaje.attachments[0].savedTo, undefined);
});

test("mensaje de otra clínica, o adjunto que no existe → 404", async () => {
  ctx.clinicId = "cli_b";
  assert.equal((await guardar({ i: 0, destino: "archivo", category: "OTHER" })).status, 404);
  ctx.clinicId = "cli_a";
  assert.equal((await guardar({ i: 7, destino: "archivo", category: "OTHER" })).status, 404);
  // la marca de «no se puede mostrar» no es un archivo
  conAdjuntos([{ kind: "unsupported", waType: "edit", code: 131051 }]);
  assert.equal((await guardar({ i: 0, destino: "archivo", category: "OTHER" })).status, 404);
  nadaGuardado();
});
