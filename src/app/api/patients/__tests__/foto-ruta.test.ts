/**
 * POST / DELETE /api/patients/[id]/foto — la foto de perfil del paciente (ws1-t5).
 *
 * Corre el route handler DE VERDAD con la sesión, Prisma, Storage y el registro de
 * Movimientos sustituidos; la validación del archivo (file-type + sharp) es la real.
 * Lo que tiene que ser verdad:
 *  1. sin sesión 401; sin clínica en la sesión 403 SIN consultar (un undefined no filtra);
 *  2. quien no puede editar pacientes (READONLY o «Editar pacientes» quitado a mano) → 403;
 *  3. un paciente de otra clínica (o no visible) → 404, y no se sube nada;
 *  4. lo que no es imagen → 400; lo que pasa de 5 MB → 413; nada llega a Storage;
 *  5. el path lo arma el servidor dentro de `<clínica de la sesión>/<paciente>/foto-perfil/`;
 *  6. «quitar» deja photoUrl en null y NO borra el archivo del bucket;
 *  7. cada cambio deja su fila en Movimientos (Puso / Cambió / Quitó), categoría «perfil».
 *
 * Corre con: npm run test:foto-paciente
 */
import { describe, it, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import sharp from "sharp";

const CLINICA = "cmclinicaqa000000000001";
const OTRA = "cmclinicaotra0000000002";
const PAC = "cmpacienteqa00000000001";

let sesion: any;
let fila: { id: string; clinicId: string; photoUrl: string | null } | null;
let consultas: Array<{ op: string; args: any }> = [];
let subidas: Array<{ path: string; tipo: string; bytes: number }> = [];
let borrados: string[] = [];
let movimientos: any[] = [];

mock.module("@/lib/auth-context", { namedExports: { getAuthContext: async () => sesion } });
mock.module("@/lib/prisma", {
  namedExports: {
    prisma: {
      patient: {
        findFirst: async (args: any) => {
          consultas.push({ op: "findFirst", args });
          const w = args.where;
          // El doble aplica el filtro de tenant como Postgres: sin clinicId en el where, no hay fila.
          if (!fila || w.id !== fila.id || w.clinicId !== fila.clinicId || w.deletedAt !== null) return null;
          return { ...fila };
        },
        updateMany: async (args: any) => {
          consultas.push({ op: "updateMany", args });
          if (!fila || args.where.id !== fila.id || args.where.clinicId !== fila.clinicId) return { count: 0 };
          fila = { ...fila, ...args.data };
          return { count: 1 };
        },
      },
      auditLog: { create: async () => ({ id: "log" }) },
    },
  },
});
mock.module("@/lib/storage", {
  namedExports: {
    uploadFileToStorage: async (path: string, body: ArrayBuffer, tipo: string) => {
      subidas.push({ path, tipo, bytes: body.byteLength });
    },
    removeFileFromStorage: async (path: string) => {
      borrados.push(path);
    },
    signMaybeUrls: async (urls: Array<string | null>) => urls.map((u) => (u ? `https://firmada.test/${u}?token=t` : "")),
  },
});
mock.module("@/lib/movimientos-paciente/registrar", {
  namedExports: {
    registrarMovimientoDelPaciente: async (m: any) => {
      movimientos.push(m);
    },
  },
});

const RECEPCION = { userId: "u_recepcion", clinicId: CLINICA, role: "RECEPTIONIST", permissionsOverride: [] as string[] };

let jpeg: Buffer;

function pedir(metodo: "POST" | "DELETE", archivo?: { bytes: Buffer | Uint8Array; nombre: string; tipo: string }) {
  if (metodo === "DELETE") return new NextRequest(`http://localhost/api/patients/${PAC}/foto`, { method: "DELETE" });
  const fd = new FormData();
  if (archivo) fd.append("foto", new File([new Uint8Array(archivo.bytes).buffer as ArrayBuffer], archivo.nombre, { type: archivo.tipo }));
  return new NextRequest(`http://localhost/api/patients/${PAC}/foto`, { method: "POST", body: fd });
}
async function llamar(metodo: "POST" | "DELETE", archivo?: { bytes: Buffer | Uint8Array; nombre: string; tipo: string }) {
  const mod = await import("../[id]/foto/route");
  return mod[metodo](pedir(metodo, archivo), { params: Promise.resolve({ id: PAC }) });
}

describe("POST /api/patients/[id]/foto", () => {
  beforeEach(async () => {
    jpeg ??= await sharp({ create: { width: 96, height: 96, channels: 3, background: { r: 120, g: 90, b: 200 } } })
      .jpeg({ quality: 80 })
      .toBuffer();
    sesion = { ...RECEPCION };
    fila = { id: PAC, clinicId: CLINICA, photoUrl: null };
    consultas = [];
    subidas = [];
    borrados = [];
    movimientos = [];
  });

  it("sin sesión: 401", async () => {
    sesion = null;
    const r = await llamar("POST", { bytes: jpeg, nombre: "foto.jpg", tipo: "image/jpeg" });
    assert.equal(r.status, 401);
    assert.equal(consultas.length, 0);
  });

  it("sin clínica en la sesión: 403 y no se consulta (un undefined no filtra)", async () => {
    sesion = { ...RECEPCION, clinicId: undefined };
    const r = await llamar("POST", { bytes: jpeg, nombre: "foto.jpg", tipo: "image/jpeg" });
    assert.equal(r.status, 403);
    assert.equal(consultas.length, 0);
    assert.equal(subidas.length, 0);
  });

  it("READONLY (solo ve al paciente) recibe 403 y no se sube nada", async () => {
    sesion = { ...RECEPCION, role: "READONLY" };
    const r = await llamar("POST", { bytes: jpeg, nombre: "foto.jpg", tipo: "image/jpeg" });
    assert.equal(r.status, 403);
    assert.equal(subidas.length, 0);
    assert.equal(consultas.length, 0);
  });

  it("a quien le quitaron «Editar pacientes» a mano: 403", async () => {
    // El override es la lista COMPLETA de permisos de esa persona: ve pacientes, no los edita.
    sesion = { ...RECEPCION, permissionsOverride: ["patients.view", "agenda.view"] };
    const { hasPermission } = await import("@/lib/auth/permissions");
    assert.equal(hasPermission(sesion, "patients.view"), true);
    assert.equal(hasPermission(sesion, "patients.edit"), false);
    const r = await llamar("POST", { bytes: jpeg, nombre: "foto.jpg", tipo: "image/jpeg" });
    assert.equal(r.status, 403);
    assert.equal(subidas.length, 0);
  });

  it("paciente de OTRA clínica: 404, el where lleva la clínica de la sesión y no se sube nada", async () => {
    fila = { id: PAC, clinicId: OTRA, photoUrl: null };
    const r = await llamar("POST", { bytes: jpeg, nombre: "foto.jpg", tipo: "image/jpeg" });
    assert.equal(r.status, 404);
    assert.equal(consultas[0].args.where.clinicId, CLINICA);
    assert.equal(subidas.length, 0);
    assert.equal(movimientos.length, 0);
  });

  it("un PDF disfrazado de .jpg: 400 por sus bytes, nada llega a Storage", async () => {
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << >>\n%%EOF\n");
    const r = await llamar("POST", { bytes: pdf, nombre: "foto.jpg", tipo: "image/jpeg" });
    assert.equal(r.status, 400);
    assert.equal(subidas.length, 0);
    assert.equal(fila?.photoUrl, null);
  });

  it("texto con extensión de imagen: 400", async () => {
    const r = await llamar("POST", { bytes: Buffer.from("hola, no soy una foto"), nombre: "foto.png", tipo: "image/png" });
    assert.equal(r.status, 400);
    assert.equal(subidas.length, 0);
  });

  it("más de 5 MB: 413 sin leer ni subir", async () => {
    const enorme = Buffer.alloc(5 * 1024 * 1024 + 1, 0xff);
    const r = await llamar("POST", { bytes: enorme, nombre: "foto.jpg", tipo: "image/jpeg" });
    assert.equal(r.status, 413);
    assert.equal(subidas.length, 0);
  });

  it("sin archivo: 400", async () => {
    const r = await llamar("POST");
    assert.equal(r.status, 400);
  });

  it("una foto buena: el path queda en la carpeta de la clínica de la sesión y se devuelve firmada", async () => {
    const r = await llamar("POST", { bytes: jpeg, nombre: "IMG_0001.jpg", tipo: "image/jpeg" });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(subidas.length, 1);
    const { path, tipo } = subidas[0];
    assert.ok(path.startsWith(`${CLINICA}/${PAC}/foto-perfil/`), path);
    assert.match(path, /\.jpg$/);
    assert.ok(!path.includes("IMG_0001"), "el nombre del archivo del cliente no entra en el path");
    assert.equal(tipo, "image/jpeg");
    const upd = consultas.find((c) => c.op === "updateMany");
    assert.deepEqual(upd?.args.where, { id: PAC, clinicId: CLINICA });
    assert.equal(upd?.args.data.photoUrl, path);
    assert.equal(fila?.photoUrl, path);
    assert.equal(j.fotoUrl, `https://firmada.test/${path}?token=t`);
  });

  it("Movimientos: «Puso» la primera vez y «Cambió» después, categoría perfil, sin el path en el texto", async () => {
    await llamar("POST", { bytes: jpeg, nombre: "a.jpg", tipo: "image/jpeg" });
    await llamar("POST", { bytes: jpeg, nombre: "b.jpg", tipo: "image/jpeg" });
    assert.equal(movimientos.length, 2);
    assert.equal(movimientos[0].texto, "Puso la foto de perfil");
    assert.equal(movimientos[1].texto, "Cambió la foto de perfil");
    for (const m of movimientos) {
      assert.equal(m.clinicId, CLINICA);
      assert.equal(m.userId, RECEPCION.userId);
      assert.equal(m.patientId, PAC);
      assert.equal(m.entityType, "patient");
      assert.equal(m.categoria, "perfil");
      assert.ok(!m.texto.includes(CLINICA));
    }
    // Cambiar NO borra la foto anterior.
    assert.equal(borrados.length, 0);
    assert.equal(movimientos[1].cambios.photoUrl.before, subidas[0].path);
  });
});

describe("DELETE /api/patients/[id]/foto", () => {
  beforeEach(() => {
    sesion = { ...RECEPCION };
    fila = { id: PAC, clinicId: CLINICA, photoUrl: `${CLINICA}/${PAC}/foto-perfil/1_x.webp` };
    consultas = [];
    subidas = [];
    borrados = [];
    movimientos = [];
  });

  it("quitar deja photoUrl en null, NO borra el archivo y lo anota en Movimientos", async () => {
    const r = await llamar("DELETE");
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { fotoUrl: null });
    assert.equal(fila?.photoUrl, null);
    assert.equal(borrados.length, 0);
    const upd = consultas.find((c) => c.op === "updateMany");
    assert.deepEqual(upd?.args.where, { id: PAC, clinicId: CLINICA });
    assert.equal(movimientos.length, 1);
    assert.equal(movimientos[0].texto, "Quitó la foto de perfil");
    assert.equal(movimientos[0].categoria, "perfil");
  });

  it("sin foto: no escribe ni anota nada", async () => {
    fila = { id: PAC, clinicId: CLINICA, photoUrl: null };
    const r = await llamar("DELETE");
    assert.equal(r.status, 200);
    assert.equal(consultas.filter((c) => c.op === "updateMany").length, 0);
    assert.equal(movimientos.length, 0);
  });

  it("READONLY: 403 y la foto sigue", async () => {
    sesion = { ...RECEPCION, role: "READONLY" };
    const r = await llamar("DELETE");
    assert.equal(r.status, 403);
    assert.ok(fila?.photoUrl);
  });

  it("paciente de otra clínica: 404 y no se toca", async () => {
    fila = { id: PAC, clinicId: OTRA, photoUrl: `${OTRA}/${PAC}/foto-perfil/1_x.webp` };
    const r = await llamar("DELETE");
    assert.equal(r.status, 404);
    assert.ok(fila?.photoUrl);
    assert.equal(movimientos.length, 0);
  });
});
