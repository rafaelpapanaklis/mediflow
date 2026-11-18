/**
 * ws1-t11 — mandar un archivo por WhatsApp desde el Inbox (el clip).
 *
 * Run: npm run test:inbox-enviar-guardar
 *
 * Route handlers REALES (attachments/sign y attachments/send) y validador de
 * archivos REAL (mira los bytes de verdad); sesión, Prisma, Storage y Meta de
 * mentira. Nada sale a la red ni toca una base.
 */
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { WhatsAppApiError } from "@/lib/whatsapp/errors";

const MB = 1024 * 1024;
const AHORA = Date.now();

// ── Estado que cada prueba acomoda ──
let ctx: any;
let hilo: any;
let ultimoEntrante: Date | null;
let enStorage: Record<string, Buffer>;
let metaFalla: Error | null;
const creados: any[] = [];
const hilosActualizados: any[] = [];
const subidasAMeta: any[] = [];
const mensajesAMeta: any[] = [];
const quitados: string[] = [];
const contados: any[] = [];
const firmados: string[] = [];

mock.module("@/lib/auth-context", { namedExports: { getAuthContext: async () => ctx } });
mock.module("@/lib/patient-visibility", { namedExports: { assertPatientVisible: async () => null } });
mock.module("@/lib/prisma", {
  namedExports: {
    prisma: {
      inboxThread: {
        findFirst: async (a: any) => (hilo && a.where.id === hilo.id && a.where.clinicId === hilo.clinicId ? hilo : null),
        update: async (a: any) => { hilosActualizados.push(a); return {}; },
      },
      inboxMessage: {
        findFirst: async () => (ultimoEntrante ? { sentAt: ultimoEntrante } : null),
        create: async (a: any) => { creados.push(a.data); return { id: "msg_nuevo", ...a.data }; },
      },
      auditLog: { create: async () => ({}) },
    },
  },
});
mock.module("@/lib/storage", {
  namedExports: {
    BUCKETS: { PATIENT_FILES: "patient-files", CLINIC_PUBLIC: "clinic-public" },
    esPathFirmable: (p: string) => !!p && !p.includes("%") && p.split("/").every((s) => s !== "" && s !== "." && s !== ".."),
    getStorageObjectSize: async (p: string) => (enStorage[p] ? enStorage[p].length : null),
    removeFileFromStorage: async (p: string) => { quitados.push(p); delete enStorage[p]; },
    createSignedFileUrl: async (p: string) => `https://storage.prueba/${p}`,
  },
});
mock.module("@/lib/storage-quota", { namedExports: { storageQuotaError: async () => null } });
mock.module("@/lib/storage-usage", { namedExports: { registrarObjetoAlmacen: async (a: any) => { contados.push(a); } } });
mock.module("@/lib/whatsapp", {
  namedExports: {
    uploadWhatsAppMedia: async (_pn: string, _tok: string, file: any) => {
      if (metaFalla) throw metaFalla;
      subidasAMeta.push({ filename: file.filename, mimeType: file.mimeType, bytes: file.buffer.length });
      return "MEDIA_1";
    },
    sendWhatsAppMedia: async (_pn: string, _tok: string, to: string, media: any) => {
      mensajesAMeta.push({ to, ...media });
      return { messages: [{ id: "wamid.ENVIADO" }] };
    },
  },
});
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://storage.prueba";
process.env.SUPABASE_SERVICE_ROLE_KEY = "llave_de_prueba";

const fetchReal = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const u = String(url);
  // El cliente REAL de Supabase pidiendo la URL firmada de subida.
  const firma = "https://storage.prueba/storage/v1/object/upload/sign/patient-files/";
  if (u.startsWith(firma)) {
    const path = decodeURIComponent(u.slice(firma.length).split("?")[0]);
    firmados.push(path);
    return new Response(JSON.stringify({ url: `/object/upload/sign/patient-files/${path}?token=tok` }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  }
  if (u.startsWith("https://storage.prueba/")) {
    const bytes = enStorage[u.slice("https://storage.prueba/".length)];
    return bytes ? new Response(new Uint8Array(bytes), { status: 200 }) : new Response("no", { status: 404 });
  }
  return fetchReal(url, init);
}) as typeof fetch;

// ── Archivos de verdad (por sus bytes) ──
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
const EXE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200, 0x90)]);

const CARPETA = "cli_a/inbox/hilo_1/";
const ENVIAR = ["inbox.view", "inbox.send"];

function como(permisos: string[] = ENVIAR) {
  ctx = { userId: "u1", clinicId: "cli_a", role: "RECEPTIONIST", permissionsOverride: permisos };
}

beforeEach(() => {
  como();
  hilo = {
    id: "hilo_1", clinicId: "cli_a", channel: "WHATSAPP", patientId: "pac_1", botActive: true,
    clinic: { waConnected: true, waPhoneNumberId: "PN1", waAccessToken: "TOKEN", twilioAccountSid: null, twilioAuthToken: null, twilioWhatsappNumber: null },
    patient: { phone: "5550001111" },
  };
  ultimoEntrante = new Date(AHORA - 60 * 60 * 1000); // escribió hace 1 h: ventana abierta
  enStorage = {};
  metaFalla = null;
  for (const l of [creados, hilosActualizados, subidasAMeta, mensajesAMeta, quitados, contados, firmados]) l.length = 0;
});

const post = (ruta: string, body: unknown) =>
  new NextRequest(`https://panel.prueba/api/inbox/threads/hilo_1/attachments/${ruta}`, {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
  });
const params = { params: Promise.resolve({ id: "hilo_1" }) };
const firmar = async (body: unknown) => (await import("../threads/[id]/attachments/sign/route")).POST(post("sign", body), params);
const enviar = async (body: unknown) => (await import("../threads/[id]/attachments/send/route")).POST(post("send", body), params);
const nadaSalio = () => { assert.equal(subidasAMeta.length, 0); assert.equal(mensajesAMeta.length, 0); assert.equal(creados.length, 0); };

// ═════════ Paso 1: pedir permiso para subir ═════════

test("sign: sin permiso de enviar (inbox.send) → 403 y no se firma nada", async () => {
  como(["inbox.view"]);
  const res = await firmar({ name: "foto.jpg", size: 1000 });
  assert.equal(res.status, 403);
  assert.equal(firmados.length, 0);
});

test("sign: un tipo que WhatsApp no deja mandar se rechaza ANTES de subir", async () => {
  for (const name of ["virus.exe", "pagina.html", "escaneo.stl", "notas.txt"]) {
    const res = await firmar({ name, size: 1000 });
    assert.equal(res.status, 400, name);
    assert.equal((await res.json()).error, "attachment_type", name);
  }
  assert.equal(firmados.length, 0);
});

test("sign: pasa del tope de su tipo → 413 y dice el tope", async () => {
  const res = await firmar({ name: "foto.jpg", size: 5 * MB + 1 });
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: "attachment_too_large", maxBytes: 5 * MB });
  assert.equal(firmados.length, 0);
});

test("sign: ventana de 24 h cerrada → 409 out_of_24h_window (fuera de ella solo van plantillas)", async () => {
  ultimoEntrante = new Date(AHORA - 25 * 60 * 60 * 1000);
  const res = await firmar({ name: "foto.jpg", size: 1000 });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "out_of_24h_window");
  // y si el paciente nunca ha escrito, tampoco
  ultimoEntrante = null;
  assert.equal((await firmar({ name: "foto.jpg", size: 1000 })).status, 409);
  assert.equal(firmados.length, 0);
});

test("sign: solo WhatsApp por Meta — Email/Portal, sin conectar y sin teléfono dicen por qué", async () => {
  hilo.channel = "EMAIL";
  let res = await firmar({ name: "foto.jpg", size: 1000 });
  assert.deepEqual([res.status, (await res.json()).error], [400, "channel_no_attachments"]);
  hilo.channel = "WHATSAPP";
  hilo.clinic.waConnected = false;
  res = await firmar({ name: "foto.jpg", size: 1000 });
  assert.deepEqual([res.status, (await res.json()).error], [409, "whatsapp_not_connected"]);
  hilo.clinic.waConnected = true;
  hilo.patient = { phone: null };
  res = await firmar({ name: "foto.jpg", size: 1000 });
  assert.deepEqual([res.status, (await res.json()).error], [400, "missing_patient_phone"]);
});

test("sign: hilo de otra clínica → 404", async () => {
  ctx.clinicId = "cli_b";
  assert.equal((await firmar({ name: "foto.jpg", size: 1000 })).status, 404);
});

test("sign: todo en orden → URL firmada hacia la carpeta de ESTE hilo y ESTA clínica", async () => {
  const res = await firmar({ name: "Mi Presupuesto (final).PDF", size: 84_000 });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.tipo, "document");
  assert.match(data.path, /^cli_a\/inbox\/hilo_1\/[0-9a-f-]{36}\.pdf$/);
  assert.ok(String(data.signedUrl).includes(data.path) && String(data.signedUrl).includes("token=tok"), data.signedUrl);
  assert.deepEqual(firmados, [data.path]);
});

// ═════════ Paso 3: mandar ═════════

test("send: sin permiso de enviar → 403 y nada sale", async () => {
  como(["inbox.view"]);
  enStorage[CARPETA + "a.pdf"] = PDF;
  assert.equal((await enviar({ path: CARPETA + "a.pdf", name: "Presupuesto.pdf" })).status, 403);
  nadaSalio();
});

test("send: la ventana se cerró entre firmar y mandar → 409 y nada sale", async () => {
  enStorage[CARPETA + "a.pdf"] = PDF;
  ultimoEntrante = new Date(AHORA - 24 * 60 * 60 * 1000 - 60_000);
  const res = await enviar({ path: CARPETA + "a.pdf", name: "Presupuesto.pdf" });
  assert.deepEqual([res.status, (await res.json()).error], [409, "out_of_24h_window"]);
  nadaSalio();
});

test("send: solo se manda lo que está en la carpeta de este hilo (ni otra clínica, ni otro hilo, ni ../)", async () => {
  for (const path of ["cli_b/inbox/hilo_1/a.pdf", "cli_a/inbox/hilo_2/a.pdf", "cli_a/pac_1/radiografia.pdf", "cli_a/inbox/hilo_1/../../../db-backups/x.pdf", "db-backups/x.pdf"]) {
    enStorage[path] = PDF;
    const res = await enviar({ path, name: "Presupuesto.pdf" });
    assert.deepEqual([res.status, (await res.json()).error], [400, "invalid_path"], path);
  }
  nadaSalio();
});

test("send: no hay nada subido en ese path → 400 upload_not_found", async () => {
  const res = await enviar({ path: CARPETA + "nada.pdf", name: "Presupuesto.pdf" });
  assert.deepEqual([res.status, (await res.json()).error], [400, "upload_not_found"]);
  nadaSalio();
});

test("send: un .exe renombrado a .pdf NO sale al paciente: se rechaza por sus bytes y se quita del Storage", async () => {
  enStorage[CARPETA + "a.pdf"] = EXE;
  const res = await enviar({ path: CARPETA + "a.pdf", name: "Presupuesto.pdf" });
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.error, "attachment_invalid");
  assert.ok(typeof data.detalle === "string" && data.detalle.length > 0);
  assert.deepEqual(quitados, [CARPETA + "a.pdf"]);
  nadaSalio();
});

test("send: un PDF que dice ser foto tampoco: el tipo real no coincide con el nombre", async () => {
  enStorage[CARPETA + "a.jpg"] = PDF;
  const res = await enviar({ path: CARPETA + "a.jpg", name: "foto.jpg" });
  assert.deepEqual([res.status, (await res.json()).error], [400, "attachment_invalid"]);
  assert.deepEqual(quitados, [CARPETA + "a.jpg"]);
  nadaSalio();
});

test("send: el peso REAL manda (el navegador dijo otra cosa al firmar) → 413 y se quita", async () => {
  enStorage[CARPETA + "a.jpg"] = Buffer.alloc(5 * MB + 10, 1);
  const res = await enviar({ path: CARPETA + "a.jpg", name: "foto.jpg" });
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: "attachment_too_large", maxBytes: 5 * MB });
  assert.deepEqual(quitados, [CARPETA + "a.jpg"]);
  nadaSalio();
});

test("send: PDF con pie → sube a Meta, manda el documento, lo deja en el hilo con su copia y pausa el bot", async () => {
  const path = CARPETA + "a.pdf";
  enStorage[path] = PDF;
  const res = await enviar({ path, name: "Presupuesto.pdf", caption: "  Te mando tu presupuesto  " });
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.sendError, undefined);

  assert.deepEqual(subidasAMeta, [{ filename: "Presupuesto.pdf", mimeType: "application/pdf", bytes: PDF.length }]);
  assert.deepEqual(mensajesAMeta, [{ to: "5550001111", type: "document", mediaId: "MEDIA_1", caption: "Te mando tu presupuesto", filename: "Presupuesto.pdf" }]);

  assert.equal(creados.length, 1);
  const m = creados[0];
  assert.equal(m.direction, "OUT");
  assert.equal(m.sentById, "u1");
  assert.equal(m.externalId, "wamid.ENVIADO"); // las palomitas llegan por este id
  assert.equal(m.body, "Te mando tu presupuesto");
  assert.deepEqual(m.attachments, [{ kind: "document", storageKey: path, name: "Presupuesto.pdf", mime: "application/pdf", size: PDF.length, mediaId: "MEDIA_1" }]);
  assert.equal(m.deliveryStatus, undefined);

  // la copia se queda (cuenta para el almacenamiento) y el bot se pausa
  assert.deepEqual(quitados, []);
  assert.deepEqual(contados, [{ clinicId: "cli_a", kind: "INBOX", bucket: "patient-files", path, sizeBytes: PDF.length }]);
  assert.equal(hilosActualizados.length, 1);
  assert.equal(hilosActualizados[0].data.botActive, false);
});

test("send: sin pie, el cuerpo del mensaje es la etiqueta del archivo (para la lista de conversaciones)", async () => {
  enStorage[CARPETA + "a.pdf"] = PDF;
  await enviar({ path: CARPETA + "a.pdf", name: "Presupuesto.pdf" });
  assert.equal(creados[0].body, "📄 Presupuesto.pdf");
  assert.equal(mensajesAMeta[0].caption, undefined);
});

test("send: Meta lo rechaza → el mensaje queda en el hilo marcado «no llegó» con el código y el motivo de Meta", async () => {
  enStorage[CARPETA + "a.pdf"] = PDF;
  metaFalla = new WhatsAppApiError({ message: "(#131053) Media upload error", code: 131053, title: "Media upload error", httpStatus: 400 });
  const res = await enviar({ path: CARPETA + "a.pdf", name: "Presupuesto.pdf" });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).sendError, "(#131053) Media upload error");
  assert.equal(mensajesAMeta.length, 0);
  const m = creados[0];
  assert.equal(m.deliveryStatus, "FAILED");
  assert.equal(m.errorCode, 131053);
  assert.equal(m.errorTitle, "Media upload error");
  assert.equal(m.externalId, null);
  // sin media id de Meta, pero con la copia nuestra: el hilo enseña qué se intentó mandar
  assert.deepEqual(m.attachments, [{ kind: "document", storageKey: CARPETA + "a.pdf", name: "Presupuesto.pdf", mime: "application/pdf", size: PDF.length }]);
});

test("send: pie de más de 1024 caracteres (el máximo de Meta) → 400", async () => {
  enStorage[CARPETA + "a.pdf"] = PDF;
  const res = await enviar({ path: CARPETA + "a.pdf", name: "Presupuesto.pdf", caption: "x".repeat(1025) });
  assert.equal(res.status, 400);
  nadaSalio();
});
