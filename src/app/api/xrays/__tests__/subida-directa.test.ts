/**
 * ws1-t4 ronda 2 — subida DIRECTA de radiografías (> 4 MB) y copia de vista TIFF.
 *
 *   npm run test:xrays-subida
 *
 * Se ejecutan los handlers DE VERDAD (POST /api/xrays/sign y /confirm) con el
 * validarArchivo y la sharp reales sobre bytes sintéticos. Se doblan: sesión,
 * visibilidad, Prisma, Storage (tamaño, borrar, firmar), cuota, Movimientos y el
 * cliente admin de Supabase. Nada sale a la red.
 */
import { test, mock, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";

const CLINICA = "cli_qa";
const PACIENTE = "pat_qa";

// ── Estado de los dobles ───────────────────────────────────────────────────
let objetos = new Map<string, Buffer>(); // bucket simulado
let subidos: Array<{ path: string; contentType?: string }> = [];
let borrados: string[] = [];
let filas: any[] = [];
let movimientos: any[] = [];
let almacen: any[] = [];
let cuotaLlena = false;

mock.module("@/lib/auth-context", {
  namedExports: {
    getAuthContext: async () => ({ userId: "user_qa", clinicId: CLINICA, role: "RECEPTIONIST", permissionsOverride: [] }),
  },
});
mock.module("@/lib/patient-visibility", { namedExports: { assertPatientVisible: async () => null } });
mock.module("@/lib/prisma", {
  namedExports: {
    prisma: {
      patientFile: {
        findFirst: async ({ where }: any) =>
          filas.find((f) => f.clinicId === where.clinicId && f.patientId === where.patientId && f.url === where.url) ?? null,
        create: async ({ data }: any) => {
          const fila = { id: `file_${filas.length + 1}`, createdAt: new Date(), ...data };
          filas.push(fila);
          return fila;
        },
      },
      auditLog: { create: async () => ({}) },
    },
  },
});
mock.module("@/lib/admin/suplantacion", { namedExports: { desviarSiSuplantacion: async () => false } });
mock.module("@/lib/audit", { namedExports: { extractAuditMeta: () => ({ ipAddress: "127.0.0.1", userAgent: "test" }) } });
mock.module("@/lib/storage-quota", {
  namedExports: {
    storageQuotaError: async () =>
      cuotaLlena ? new Response(JSON.stringify({ error: "Sin espacio", code: "PLAN_LIMIT_STORAGE" }), { status: 402 }) : null,
  },
});
mock.module("@/lib/storage-usage", { namedExports: { registrarObjetoAlmacen: async (a: any) => void almacen.push(a) } });
mock.module("@/lib/movimientos-paciente/registrar", {
  namedExports: { registrarMovimientoDelPaciente: async (a: any) => void movimientos.push(a) },
});
mock.module("@/lib/storage", {
  namedExports: {
    BUCKETS: { PATIENT_FILES: "patient-files" },
    SIGNED_URL_TTL_SECONDS: 300,
    extractStoragePath: (u: string) => u,
    getStorageObjectSize: async (p: string) => (objetos.has(p) ? objetos.get(p)!.length : null),
    removeFileFromStorage: async (p: string) => {
      borrados.push(p);
      objetos.delete(p);
    },
    signMaybeUrl: async (p: string) => `https://firmada.test/${p}?token=x`,
  },
});
const supabaseFalso = {
  storage: {
    from: () => ({
      createSignedUploadUrl: async (path: string) => ({ data: { signedUrl: `https://subir.test/${path}`, token: "tok" }, error: null }),
      download: async (path: string) =>
        objetos.has(path)
          ? { data: new Blob([new Uint8Array(objetos.get(path)!)]), error: null }
          : { data: null, error: { message: "no existe" } },
      upload: async (path: string, body: Buffer, opts: any) => {
        objetos.set(path, Buffer.from(body));
        subidos.push({ path, contentType: opts?.contentType });
        return { error: null };
      },
    }),
  },
};
mock.module("@/lib/uploads/supabase-admin.server", { namedExports: { clienteAdminStorage: () => supabaseFalso } });

let firmar: (r: any) => Promise<Response>;
let confirmar: (r: any) => Promise<Response>;
let esPathDeRadiografia: typeof import("@/lib/uploads/xray-direct-upload").esPathDeRadiografia;
let MENSAJE_DICOM = "";
let XRAY_MAX_BYTES = 0;
let PERFILES: typeof import("@/lib/uploads/validar-archivo").PERFILES;
before(async () => {
  firmar = (await import("../sign/route")).POST as any;
  confirmar = (await import("../confirm/route")).POST as any;
  ({ esPathDeRadiografia, MENSAJE_DICOM, XRAY_MAX_BYTES } = await import("@/lib/uploads/xray-direct-upload"));
  ({ PERFILES } = await import("@/lib/uploads/validar-archivo"));
});

function req(url: string, body: unknown) {
  return new Request(`http://localhost${url}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as any;
}

beforeEach(() => {
  objetos = new Map();
  subidos = [];
  borrados = [];
  filas = [];
  movimientos = [];
  almacen = [];
  cuotaLlena = false;
});

async function firmarYSubir(nombre: string, bytes: Buffer): Promise<string> {
  const r = await firmar(req("/api/xrays/sign", { patientId: PACIENTE, name: nombre, size: bytes.length }));
  assert.equal(r.status, 200, await r.clone().text());
  const { path } = await r.json();
  objetos.set(path, bytes); // el PUT del navegador
  return path;
}

/** JPEG de ~8 MB (ruido sin comprimir casi): lo que el multipart nunca dejaba pasar. */
async function jpegGrande(): Promise<Buffer> {
  const w = 2400, h = 2400;
  const raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) >>> 24;
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 100 }).toBuffer();
}

/** TIFF de sensor: 16 bits, gris, sin comprimir. */
function tiff16(w: number, h: number): Buffer {
  const raw = Buffer.alloc(w * h * 2);
  for (let i = 0; i < w * h; i++) raw.writeUInt16LE(((i % w) * 7) % 4096, i * 2);
  const tags: Array<[number, number, number]> = [
    [256, 4, w], [257, 4, h], [258, 3, 16], [259, 3, 1], [262, 3, 1],
    [273, 4, 0], [277, 3, 1], [278, 4, h], [279, 4, raw.length],
  ];
  const dataOff = 8 + 2 + tags.length * 12 + 4;
  const out = Buffer.alloc(dataOff + raw.length);
  out.write("II", 0); out.writeUInt16LE(42, 2); out.writeUInt32LE(8, 4); out.writeUInt16LE(tags.length, 8);
  tags.forEach(([tag, type, val], i) => {
    const o = 10 + i * 12;
    out.writeUInt16LE(tag, o); out.writeUInt16LE(type, o + 2); out.writeUInt32LE(1, o + 4);
    if (type === 3) out.writeUInt16LE(val, o + 8);
    else out.writeUInt32LE(tag === 273 ? dataOff : val, o + 8);
  });
  raw.copy(out, dataOff);
  return out;
}

// ── sign ────────────────────────────────────────────────────────────────────

test("sign: path generado por el servidor para ESTA clínica y paciente; .tif → .tiff con su MIME", async () => {
  const r = await firmar(req("/api/xrays/sign", { patientId: PACIENTE, name: "Sensor 01.TIF", size: 9_000_000 }));
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.ok(esPathDeRadiografia(j.path, CLINICA, PACIENTE), j.path);
  assert.match(j.path, /\.tiff$/);
  assert.equal(j.contentType, "image/tiff");
  assert.ok(!esPathDeRadiografia(j.path, "otra_clinica", PACIENTE));
});

test("sign: .dcm se rechaza diciendo dónde subirlo; >50 MB, 413; formato raro, 400", async () => {
  const dcm = await firmar(req("/api/xrays/sign", { patientId: PACIENTE, name: "tomo.dcm", size: 1000 }));
  assert.equal(dcm.status, 400);
  assert.equal((await dcm.json()).error, MENSAJE_DICOM);
  const grande = await firmar(req("/api/xrays/sign", { patientId: PACIENTE, name: "pano.jpg", size: XRAY_MAX_BYTES + 1 }));
  assert.equal(grande.status, 413);
  const raro = await firmar(req("/api/xrays/sign", { patientId: PACIENTE, name: "notas.docx", size: 1000 }));
  assert.equal(raro.status, 400);
  const peligroso = await firmar(req("/api/xrays/sign", { patientId: PACIENTE, name: "rx.jpg.exe", size: 1000 }));
  assert.equal(peligroso.status, 400);
  assert.equal(XRAY_MAX_BYTES, PERFILES.RADIOGRAFIA.maxBytes, "el tope del cliente es el del perfil");
});

// ── confirm ─────────────────────────────────────────────────────────────────

test("confirm: radiografía de ~8 MB con nombre «Radiografía #3 Velázquez.jpg» → fila, Movimiento y nombre intacto", async () => {
  const jpg = await jpegGrande();
  assert.ok(jpg.length > 5 * 1024 * 1024, `JPEG de ${jpg.length} bytes`);
  const nombre = "Radiografía #3 Velázquez.jpg";
  const path = await firmarYSubir(nombre, jpg);
  const r = await confirmar(req("/api/xrays/confirm", { patientId: PACIENTE, path, name: nombre, category: "XRAY_PANORAMIC" }));
  assert.equal(r.status, 201, await r.clone().text());
  const j = await r.json();
  assert.equal(j.name, nombre);
  assert.equal(j.mimeType, "image/jpeg");
  assert.equal(j.size, jpg.length);
  assert.equal(j.category, "XRAY_PANORAMIC");
  assert.equal(j.url, `https://firmada.test/${path}?token=x`);
  assert.equal(j.previewUrl, "", "un JPEG no necesita copia de vista");
  assert.equal(movimientos.length, 1);
  assert.equal(movimientos[0].action, "create");
  assert.equal(borrados.length, 0);
  // Idempotente: repetir /confirm no duplica.
  const otra = await confirmar(req("/api/xrays/confirm", { patientId: PACIENTE, path, name: nombre }));
  assert.equal((await otra.json()).alreadyRegistered, true);
  assert.equal(filas.length, 1);
});

test("confirm: TIFF de 16 bits → se guarda el original y una copia de vista .web.jpg visible", async () => {
  const tif = tiff16(1400, 1000);
  const path = await firmarYSubir("Periapical 16bits.tif", tif);
  const r = await confirmar(req("/api/xrays/confirm", { patientId: PACIENTE, path, name: "Periapical 16bits.tif", category: "XRAY_PERIAPICAL" }));
  assert.equal(r.status, 201, await r.clone().text());
  const j = await r.json();
  assert.equal(j.mimeType, "image/tiff");
  assert.equal(j.url, `https://firmada.test/${path}?token=x`, "Descargar entrega el ORIGINAL");
  assert.equal(j.previewUrl, `https://firmada.test/${path}.web.jpg?token=x`);
  const vista = objetos.get(`${path}.web.jpg`)!;
  const meta = await sharp(vista).metadata();
  assert.equal(meta.format, "jpeg");
  const stats = await sharp(vista).stats();
  assert.ok(stats.channels[0].max > 200, "contraste estirado: no sale casi negra");
  assert.equal(almacen.length, 1, "la copia se anota en el almacenamiento de la clínica");
  assert.equal(almacen[0].clinicId, CLINICA);
});

test("confirm: contenido que no es radiografía → se BORRA el objeto y se anota el rechazo", async () => {
  const html = Buffer.from("<html><script>alert(1)</script></html>".padEnd(6_000_000, " "));
  const path = await firmarYSubir("rx.jpg", html);
  const r = await confirmar(req("/api/xrays/confirm", { patientId: PACIENTE, path, name: "rx.jpg" }));
  assert.equal(r.status, 400);
  assert.deepEqual(borrados, [path]);
  assert.equal(filas.length, 0);
});

test("confirm: un .jpg que en realidad es PNG se re-guarda con la extensión y el MIME reales", async () => {
  const png = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#777" } }).png().toBuffer();
  const path = await firmarYSubir("exportado.jpg", png);
  const r = await confirmar(req("/api/xrays/confirm", { patientId: PACIENTE, path, name: "exportado.jpg" }));
  assert.equal(r.status, 201, await r.clone().text());
  const j = await r.json();
  assert.equal(j.mimeType, "image/png");
  assert.match(filas[0].url, /\.png$/);
  assert.ok(esPathDeRadiografia(filas[0].url, CLINICA, PACIENTE));
  assert.deepEqual(borrados, [path]);
  assert.equal(subidos.find((s) => s.path === filas[0].url)?.contentType, "image/png");
});

test("confirm: path inventado o de otra clínica → 400 sin tocar nada; sin cuota → se borra", async () => {
  for (const path of ["otra/pat_qa/1700000000000_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jpg", `${CLINICA}/${PACIENTE}/../x.jpg`, `${CLINICA}/${PACIENTE}/foto.jpg`]) {
    const r = await confirmar(req("/api/xrays/confirm", { patientId: PACIENTE, path, name: "x.jpg" }));
    assert.equal(r.status, 400, path);
  }
  assert.equal(borrados.length, 0);
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#000" } }).png().toBuffer();
  const path = await firmarYSubir("x.png", png);
  cuotaLlena = true;
  const r = await confirmar(req("/api/xrays/confirm", { patientId: PACIENTE, path, name: "x.png" }));
  assert.equal(r.status, 402);
  assert.deepEqual(borrados, [path]);
});
