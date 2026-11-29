/**
 * La nota sale a nombre del DOCTOR QUE ATENDIÓ, no de la sesión (28-nov-2026, caso White Smile).
 *
 * Run: npm run test:nota-doctor-que-atendio
 *
 * Lo que se fija:
 *  · con cita → el doctor de la cita (la de la dirección o la de hoy: en curso o la más cercana);
 *  · sin cita → quien escribe si atiende; si no, nadie (hay que elegirlo);
 *  · un doctorId de otra clínica, inactivo, que no atiende o basura → inválido (400);
 *  · ids escritos a mano (siembras, cuid, uuid) valen;
 *  · un ADMIN captura para el Dr. X → la nota queda PENDIENTE; el Dr. X la firma; el ADMIN NO la firma;
 *    otro doctor NO la firma; quien capturó la edita; el doctor que escribe su propia nota firma como hoy;
 *  · el dueño reasigna una pendiente (nadie más; nunca una firmada);
 *  · la nota aclaratoria de una firmada no toca la original;
 *  · el PDF dice «Elaboró / Capturó»; sin capturó, sale como antes;
 *  · la bandeja «Pendientes de mi firma» solo trae lo que otra persona capturó a mi nombre.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  elegirCitaDeHoy,
  permisosSobreLaNota,
  resolverDoctorDeLaNota,
  esDoctorQueAtiende,
  type DoctorDb,
} from "@/lib/clinical/doctor-de-la-nota";
import { consultaPendienteDe } from "@/lib/clinical/pendientes-de-firma";
import {
  createNota, crearAclaracion, getNota, listNotas, listPendientesNota, reasignarDoctorNota, signNota, updateNotaDraft,
  quedaPendiente, type NotaDb, type NotaResult,
} from "@/app/api/patient-documents/_lib/service";
import { notaParaPdf } from "@/app/api/patient-documents/_lib/nota-pdf";
import { propsDelPdf } from "@/lib/patient-documents/pdf";

const RAIZ = join(__dirname, "..", "..", "..", "..");
const leer = (rel: string) => readFileSync(join(RAIZ, rel), "utf8");

/* ─── base falsa para la RESOLUCIÓN del doctor (soporta role: { in }, rangos de fecha) ─── */

type Fila = Record<string, any>;
let usuarios: Fila[] = [];
let citas: Fila[] = [];

function cumple(f: Fila, where: Fila): boolean {
  for (const [k, v] of Object.entries(where ?? {})) {
    if (v === undefined) throw new Error(`where.${k} undefined: no filtraría nada`);
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if ("in" in v) { if (!(v.in as unknown[]).includes(f[k])) return false; continue; }
      if ("gte" in v || "lt" in v) {
        const t = new Date(f[k]).getTime();
        if (v.gte && t < new Date(v.gte).getTime()) return false;
        if (v.lt && t >= new Date(v.lt).getTime()) return false;
        continue;
      }
      throw new Error(`filtro no soportado en ${k}`);
    }
    if (f[k] !== v) return false;
  }
  return true;
}
const dbDoctor = {
  user: { findFirst: async ({ where }: Fila) => usuarios.find((u) => cumple(u, where)) ?? null, findMany: async ({ where }: Fila) => usuarios.filter((u) => cumple(u, where)) },
  appointment: { findFirst: async ({ where }: Fila) => citas.find((c) => cumple(c, where)) ?? null, findMany: async ({ where }: Fila) => citas.filter((c) => cumple(c, where)) },
} as unknown as DoctorDb;

const AHORA = new Date("2026-11-28T18:00:00Z"); // 12:00 en CDMX
const ZONA = "America/Mexico_City";
const hoy = (h: number, m = 0) => new Date(Date.UTC(2026, 10, 28, h + 6, m));

beforeEach(() => {
  usuarios = [
    // White Smile: ningún dentista con rol DOCTOR; la administradora no atiende.
    { id: "dra-rocio", clinicId: "smile", role: "ADMIN", isActive: true, agendaActive: true },
    { id: "dr-dueno", clinicId: "smile", role: "SUPER_ADMIN", isActive: true, agendaActive: true },
    { id: "prueba-doctor-03", clinicId: "smile", role: "DOCTOR", isActive: true, agendaActive: true }, // id de siembra
    { id: "katy-admin", clinicId: "smile", role: "RECEPTIONIST", isActive: true, agendaActive: false },
    // La administradora que captura: ADMIN, pero no recibe citas (como Katherine en White Smile).
    { id: "admin-sin-agenda", clinicId: "smile", role: "ADMIN", isActive: true, agendaActive: false },
    { id: "dr-baja", clinicId: "smile", role: "DOCTOR", isActive: false, agendaActive: true },
    { id: "dr-ajeno", clinicId: "otra", role: "DOCTOR", isActive: true, agendaActive: true },
  ];
  citas = [];
});

const resolver = (extra: Fila = {}) =>
  resolverDoctorDeLaNota(dbDoctor, { clinicId: "smile", patientId: "pac1", sesionUserId: "katy-admin", timezone: ZONA, ahora: AHORA, ...extra });

test("cita de hoy: manda la que está EN CURSO; si no, la más cercana a la hora actual; sin canceladas", () => {
  const c = [
    { id: "a", doctorId: "d1", startsAt: hoy(9), status: "COMPLETED" },
    { id: "b", doctorId: "d2", startsAt: hoy(12, 30), status: "SCHEDULED" },
    { id: "c", doctorId: "d3", startsAt: hoy(12, 5), status: "CANCELLED" },
    { id: "d", doctorId: null, startsAt: hoy(12), status: "SCHEDULED" },
  ];
  // rev1 (m6): la YA EMPEZADA (a, 9:00) gana a la próxima (b, 12:30) aunque esté más lejos.
  assert.equal(elegirCitaDeHoy(c, AHORA)?.id, "a", "la ya empezada (las canceladas y sin doctor no cuentan)");
  assert.equal(elegirCitaDeHoy(c.filter((x) => x.id !== "a"), AHORA)?.id, "b", "sin empezadas, la próxima");
  assert.equal(elegirCitaDeHoy([...c, { id: "e", doctorId: "d4", startsAt: hoy(8), status: "IN_PROGRESS" }], AHORA)?.id, "e");
  assert.equal(elegirCitaDeHoy([], AHORA), null);
});

test("con cita → el doctor de la cita (la de la dirección, validada, o la de hoy)", async () => {
  citas = [
    { id: "cita-dir", clinicId: "smile", patientId: "pac1", doctorId: "dra-rocio", startsAt: hoy(9), status: "COMPLETED" },
    { id: "cita-hoy", clinicId: "smile", patientId: "pac1", doctorId: "dr-dueno", startsAt: hoy(12), status: "IN_PROGRESS" },
    { id: "cita-otro-pac", clinicId: "smile", patientId: "pac2", doctorId: "prueba-doctor-03", startsAt: hoy(12), status: "SCHEDULED" },
  ];
  assert.deepEqual(await resolver({ appointmentId: "cita-dir" }), { ok: true, value: { doctorId: "dra-rocio", fuente: "cita", appointmentId: "cita-dir" } });
  // La cita de OTRO paciente no cuenta: cae a la de hoy de ESTE paciente.
  assert.deepEqual(await resolver({ appointmentId: "cita-otro-pac" }), { ok: true, value: { doctorId: "dr-dueno", fuente: "cita-de-hoy", appointmentId: "cita-hoy" } });
  assert.deepEqual(await resolver(), { ok: true, value: { doctorId: "dr-dueno", fuente: "cita-de-hoy", appointmentId: "cita-hoy" } });
});

test("sin cita → quien escribe si atiende; si no, NADIE (hay que elegirlo)", async () => {
  assert.deepEqual(await resolver(), { ok: true, value: { doctorId: null, fuente: "ninguno", appointmentId: null } });
  assert.deepEqual(await resolver({ sesionUserId: "dra-rocio" }), { ok: true, value: { doctorId: "dra-rocio", fuente: "quien-escribe", appointmentId: null } });
  // Un ADMIN que no aparece en la agenda no atiende: no queda como doctor por defecto.
  assert.deepEqual(await resolver({ sesionUserId: "admin-sin-agenda" }), { ok: true, value: { doctorId: null, fuente: "ninguno", appointmentId: null } });
});

test("doctorId elegido: válido (también ADMIN/SUPER_ADMIN que atienden e ids escritos a mano) o 400", async () => {
  for (const ok of ["dra-rocio", "dr-dueno", "prueba-doctor-03"]) {
    const r = await resolver({ doctorIdPedido: ok });
    assert.ok(r.ok && r.value.doctorId === ok && r.value.fuente === "elegido", ok);
  }
  // rev1 (B1): VALIDAR no mira la agenda — un ADMIN fuera de agenda es un doctorId válido (rol que atiende).
  const fuera = await resolver({ doctorIdPedido: "admin-sin-agenda" });
  assert.ok(fuera.ok && fuera.value.doctorId === "admin-sin-agenda");
  for (const malo of ["dr-ajeno", "dr-baja", "katy-admin", "no-existe", "../x", "a b", "' OR 1=1", 7, {}]) {
    assert.deepEqual(await resolver({ doctorIdPedido: malo }), { ok: false, code: "DOCTOR_INVALIDO" }, String(malo));
  }
  assert.equal(await esDoctorQueAtiende(dbDoctor, "smile", "x".repeat(65)), false, "demasiado largo");
});

test("permisos: firma SOLO el doctor; editan doctor y quien capturó (el admin solo en la consulta); reasigna el dueño", () => {
  const p = (sesion: string, rol: string, capturoId: string | null = "katy-admin") =>
    permisosSobreLaNota({ sesionUserId: sesion, sesionRol: rol, doctorId: "dra-rocio", capturoId });
  assert.deepEqual(p("dra-rocio", "ADMIN"), { firmar: true, editar: true, reasignar: false });
  assert.deepEqual(p("katy-admin", "RECEPTIONIST"), { firmar: false, editar: true, reasignar: false });
  assert.deepEqual(p("otro-admin", "ADMIN"), { firmar: false, editar: false, reasignar: false }, "rev1 M6: el ADMIN ni firma ni edita la nota de evolución ajena");
  assert.deepEqual(
    permisosSobreLaNota({ sesionUserId: "otro-admin", sesionRol: "ADMIN", doctorId: "dra-rocio", capturoId: null, adminEdita: true }),
    { firmar: false, editar: true, reasignar: false },
    "la consulta conserva que el ADMIN edite (adminEdita), pero no firma",
  );
  assert.deepEqual(p("prueba-doctor-03", "DOCTOR"), { firmar: false, editar: false, reasignar: false }, "otro doctor ni firma ni edita");
  assert.deepEqual(p("dr-dueno", "SUPER_ADMIN"), { firmar: false, editar: false, reasignar: true });
  // Nota vieja sin «capturó»: la capturó su doctor.
  assert.deepEqual(permisosSobreLaNota({ sesionUserId: "dra-rocio", sesionRol: "DOCTOR", doctorId: "dra-rocio", capturoId: null }).firmar, true);
});

/* ─── el servicio de la nota de evolución, con la base falsa de siempre ─── */

let tablas: Record<string, Fila[]> = {};
let seq = 0;
function cumplePlano(f: Fila, where: Fila, m: string): boolean {
  for (const [k, v] of Object.entries(where ?? {})) {
    if (v === undefined) throw new Error(`${m}.where.${k} undefined`);
    if (v !== null && typeof v === "object") {
      // Ruta JSON con `string_contains` (rev1, M5): la clave existe y es texto que contiene el valor.
      if (Array.isArray(v.path) && typeof v.string_contains === "string") {
        const x = v.path.reduce((o: any, c: string) => (o && typeof o === "object" ? o[c] : undefined), f[k]);
        if (!(typeof x === "string" && x.includes(v.string_contains))) return false;
        continue;
      }
      throw new Error(`${m}.where.${k} no soportado`);
    }
    if (f[k] !== v) return false;
  }
  return true;
}
function modelo(n: string) {
  const filas = () => tablas[n];
  const copia = <T,>(v: T): T => structuredClone(v);
  return {
    findMany: async ({ where, orderBy }: Fila = {}) => {
      const r = filas().filter((f) => cumplePlano(f, where, n));
      if (orderBy?.createdAt === "desc") r.sort((a, b) => b.createdAt - a.createdAt);
      if (orderBy?.createdAt === "asc") r.sort((a, b) => a.createdAt - b.createdAt);
      return copia(r);
    },
    findFirst: async ({ where }: Fila = {}) => copia(filas().find((f) => cumplePlano(f, where, n)) ?? null),
    findUnique: async ({ where }: Fila) => copia(filas().find((f) => cumplePlano(f, where, n)) ?? null),
    create: async ({ data }: Fila) => {
      seq += 1;
      const fila = { id: `doc_${seq}`, createdAt: new Date(Date.UTC(2026, 10, 28, 12, 0, seq)), updatedAt: new Date(), ...copia(data) };
      filas().push(fila);
      return copia(fila);
    },
    updateMany: async ({ where, data }: Fila) => {
      const d = filas().filter((f) => cumplePlano(f, where, n));
      d.forEach((f) => Object.assign(f, copia(data)));
      return { count: d.length };
    },
  };
}
const db = {
  patientDocument: modelo("patientDocument"), documentTemplate: modelo("documentTemplate"),
  patient: modelo("patient"), clinic: modelo("clinic"), user: modelo("user"),
} as unknown as NotaDb;

beforeEach(() => {
  seq = 0;
  tablas = {
    patientDocument: [],
    documentTemplate: [],
    patient: [{ id: "pac1", clinicId: "smile", firstName: "Ana", lastName: "Paciente", patientNumber: "618", dob: null, curp: null, curpStatus: null }],
    clinic: [{ id: "smile", name: "White Smile", logoUrl: null, timezone: ZONA, city: "Querétaro", address: "Calle 1", state: "Qro.", phone: null }],
    user: [
      { id: "dra-rocio", clinicId: "smile", isActive: true, firstName: "Rocío", lastName: "Dentista", cedulaProfesional: "7654321", especialidad: "Odontología", cedulaEspecialidad: null },
      { id: "katy-admin", clinicId: "smile", isActive: true, firstName: "Katherine", lastName: "Cabrera", cedulaProfesional: null, especialidad: null, cedulaEspecialidad: null },
      { id: "dr-dueno", clinicId: "smile", isActive: true, firstName: "Dueño", lastName: "Smile", cedulaProfesional: "111", especialidad: null, cedulaEspecialidad: null },
      { id: "prueba-doctor-03", clinicId: "smile", isActive: true, firstName: "Otro", lastName: "Doctor", cedulaProfesional: "222", especialidad: null, cedulaEspecialidad: null },
    ],
  };
});

function valor<T>(r: NotaResult<T>): T {
  if (r.ok === false) throw new Error(`se esperaba ok y vino ${r.code}`);
  return r.value;
}
const codigo = (r: NotaResult<unknown>) => (r.ok === false ? r.code : "OK");
const KATY = { id: "katy-admin", nombre: "Katherine Cabrera" };
const CUERPO = "<p>Paciente con evolución favorable.</p>";

test("el doctor que escribe su propia nota firma como hoy (sin «capturó»)", async () => {
  const n = valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "dra-rocio", capturo: { id: "dra-rocio", nombre: "Rocío" }, body: CUERPO, sign: true }, AHORA));
  assert.equal(n.status, "SIGNED");
  assert.equal(n.pendiente, false);
  assert.equal(n.capturoNombre, null);
  assert.equal(n.encabezado.doctorNombre, "Rocío Dentista");
  assert.equal(n.encabezado.cedula, "7654321");
});

test("ADMIN captura para la Dra. → PENDIENTE; la Dra. firma; el ADMIN no; otro doctor no", async () => {
  const n = valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "dra-rocio", capturo: KATY, body: CUERPO, sign: true }, AHORA));
  assert.equal(n.status, "DRAFT", "«firmar» de quien no es el doctor deja la nota pendiente");
  assert.equal(n.pendiente, true);
  assert.equal(quedaPendiente("dra-rocio", KATY), true);
  // La cabecera es la del DOCTOR elegido, no de la sesión.
  assert.equal(n.encabezado.doctorNombre, "Rocío Dentista");
  assert.equal(n.encabezado.cedula, "7654321");
  assert.equal(n.encabezado.capturoNombre, "Katherine Cabrera");

  assert.equal(codigo(await signNota(db, "smile", n.id, { userId: "katy-admin", rol: "ADMIN" }, undefined, AHORA)), "NOT_AUTHOR", "el ADMIN no firma");
  assert.equal(codigo(await signNota(db, "smile", n.id, { userId: "prueba-doctor-03", rol: "DOCTOR" }, undefined, AHORA)), "NOT_AUTHOR", "otro doctor no firma");
  assert.equal(codigo(await updateNotaDraft(db, "smile", n.id, { userId: "prueba-doctor-03", rol: "DOCTOR" }, CUERPO, AHORA)), "NOT_AUTHOR", "otro doctor no edita");
  // Quien la capturó la puede corregir mientras siga pendiente; el «capturó» se conserva.
  const editada = valor(await updateNotaDraft(db, "smile", n.id, { userId: "katy-admin", rol: "ADMIN" }, "<p>Corregida.</p>", AHORA));
  assert.equal(editada.capturoNombre, "Katherine Cabrera");
  assert.equal(editada.status, "DRAFT");
  // La Dra. la corrige y la firma con un clic.
  const firmada = valor(await signNota(db, "smile", n.id, { userId: "dra-rocio", rol: "ADMIN" }, "<p>Revisada por la doctora.</p>", AHORA));
  assert.equal(firmada.status, "SIGNED");
  assert.equal(firmada.doctorId, "dra-rocio");
  assert.equal(firmada.capturoNombre, "Katherine Cabrera", "firmada, dice quién la capturó");
  assert.equal(codigo(await updateNotaDraft(db, "smile", n.id, { userId: "dra-rocio", rol: "ADMIN" }, CUERPO, AHORA)), "ALREADY_SIGNED");
});

test("sin doctor no se guarda (hay que elegirlo)", async () => {
  assert.equal(codigo(await createNota(db, "smile", { patientId: "pac1", doctorId: null, capturo: KATY, body: CUERPO }, AHORA)), "DOCTOR_REQUIRED");
});

test("el dueño reasigna una PENDIENTE (nadie más; nunca una firmada)", async () => {
  const n = valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "dra-rocio", capturo: KATY, body: CUERPO }, AHORA));
  assert.equal(codigo(await reasignarDoctorNota(db, "smile", n.id, { userId: "katy-admin", rol: "ADMIN" }, "prueba-doctor-03", AHORA)), "SOLO_DUENO");
  const r = valor(await reasignarDoctorNota(db, "smile", n.id, { userId: "dr-dueno", rol: "SUPER_ADMIN" }, "prueba-doctor-03", AHORA));
  assert.equal(r.doctorId, "prueba-doctor-03");
  assert.equal(r.encabezado.doctorNombre, "Otro Doctor");
  assert.equal(r.capturoNombre, "Katherine Cabrera", "quien la capturó no cambia");
  assert.equal(codigo(await signNota(db, "smile", n.id, { userId: "dra-rocio", rol: "ADMIN" }, undefined, AHORA)), "NOT_AUTHOR", "la doctora anterior ya no la firma");
  valor(await signNota(db, "smile", n.id, { userId: "prueba-doctor-03", rol: "DOCTOR" }, undefined, AHORA));
  assert.equal(codigo(await reasignarDoctorNota(db, "smile", n.id, { userId: "dr-dueno", rol: "SUPER_ADMIN" }, "dra-rocio", AHORA)), "ALREADY_SIGNED");
});

test("nota aclaratoria: nueva, firmada por quien la escribe, apunta a la original y no la toca", async () => {
  const original = valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "katy-admin", capturo: { id: "katy-admin", nombre: "Katherine" }, body: CUERPO, sign: true }, AHORA));
  const antes = await getNota(db, "smile", original.id);
  const a = valor(await crearAclaracion(db, "smile", original.id, { userId: "dra-rocio", puedeFirmarAlInstante: true }, "<p>Esta consulta la atendí yo, Dra. Rocío.</p>", AHORA));
  assert.equal(a.status, "SIGNED");
  assert.equal(a.aclaraA, original.id);
  assert.equal(a.doctorId, "dra-rocio");
  assert.equal(a.encabezado.doctorNombre, "Rocío Dentista");
  assert.match(a.title, /^Nota aclaratoria · /);
  assert.deepEqual(await getNota(db, "smile", original.id), antes, "la original sigue intacta");
  // Un borrador no se aclara: se corrige.
  const borrador = valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "dra-rocio", capturo: KATY, body: CUERPO }, AHORA));
  assert.equal(codigo(await crearAclaracion(db, "smile", borrador.id, { userId: "dra-rocio" }, CUERPO, AHORA)), "NOT_SIGNED");
  // La lista las trae a las dos, la aclaración marcada.
  const lista = await listNotas(db, "smile", "pac1");
  assert.equal(lista.find((n) => n.id === a.id)?.aclaraA, original.id);
});

test("bandeja: solo lo que OTRA persona capturó a nombre de este doctor", async () => {
  const pendiente = valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "dra-rocio", capturo: KATY, body: CUERPO }, AHORA));
  valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "dra-rocio", capturo: { id: "dra-rocio", nombre: "Rocío" }, body: CUERPO }, AHORA)); // borrador propio
  valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "prueba-doctor-03", capturo: KATY, body: CUERPO }, AHORA)); // de otro doctor
  const mia = await listPendientesNota(db, "smile", "dra-rocio");
  assert.deepEqual(mia.map((p) => [p.id, p.capturoNombre, p.pacienteNombre]), [[pendiente.id, "Katherine Cabrera", "Ana Paciente"]]);
  valor(await signNota(db, "smile", pendiente.id, { userId: "dra-rocio", rol: "ADMIN" }, undefined, AHORA));
  assert.deepEqual(await listPendientesNota(db, "smile", "dra-rocio"), [], "firmada, sale de la bandeja");
  // Consultas: borrador con capturó ≠ doctor y con contenido.
  const base = { doctorId: "dra-rocio", subjective: "Dolor", objective: null, assessment: null, plan: null };
  assert.equal(consultaPendienteDe({ ...base, specialtyData: { status: "DRAFT", capturadoPorId: "katy-admin" } }, "dra-rocio"), true);
  assert.equal(consultaPendienteDe({ ...base, specialtyData: { status: "SIGNED", capturadoPorId: "katy-admin" } }, "dra-rocio"), false);
  assert.equal(consultaPendienteDe({ ...base, specialtyData: { status: "DRAFT" } }, "dra-rocio"), false, "borrador propio");
  assert.equal(consultaPendienteDe({ ...base, subjective: null, specialtyData: { status: "DRAFT", capturadoPorId: "katy-admin" } }, "dra-rocio"), false, "vacía (la de «Iniciar consulta»)");
});

test("PDF: «Elaboró: Dr. X · Capturó: Y» y «Pendiente de firma de…»; sin capturó, como antes", async () => {
  const pend = valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "dra-rocio", capturo: KATY, body: CUERPO }, AHORA));
  const props = propsDelPdf(notaParaPdf(pend, ZONA), null);
  assert.equal(props.capturedBy, "Katherine Cabrera");
  assert.equal(props.doctorName, "Rocío Dentista");
  const propia = valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "dra-rocio", body: CUERPO, sign: true }, AHORA));
  assert.equal(propsDelPdf(notaParaPdf(propia, ZONA), null).capturedBy, null);
  const pdf = leer("src/lib/pdf/patient-document.tsx");
  assert.match(pdf, /Elaboró: \{valorORaya\(props\.doctorName\)\} · Capturó: \{props\.capturedBy\}/);
  assert.match(pdf, /`Pendiente de firma de \$\{valorORaya\(props\.doctorName\)\}`/);
});

test("cableado: rutas y consultas ya no toman el doctor de la sesión; firma solo el doctor", () => {
  const clinical = leer("src/app/api/clinical/route.ts");
  assert.doesNotMatch(clinical, /data: \{[^}]*doctorId: dbUser\.id/, "/api/clinical ya no reescribe doctorId con la sesión");
  assert.match(clinical, /doctorId: doctorDeLaNota,/);
  assert.match(clinical, /if \(capturoOtro && status === "SIGNED"\) status = "DRAFT";/);
  assert.match(clinical, /doctorId: doctorDeLaNota,\n\s*now: new Date\(\)/, "la cita se liga con el doctor de la NOTA");
  const notes = leer("src/app/api/clinical-notes/[id]/route.ts");
  assert.match(notes, /if \(parsed\.data\.status === "SIGNED" && !puede\.firmar\)/);
  const patch = notes.slice(notes.indexOf("export async function PATCH"), notes.indexOf("export async function DELETE"));
  assert.doesNotMatch(patch, /if \(!isOwner && !isAdmin\)/, "el ADMIN ya no firma la consulta de otro doctor (el DELETE no cambia)");
  const completar = leer("src/app/api/appointments/[id]/complete/route.ts");
  assert.match(completar, /const willSign = pidioFirmar && \(!note!\.doctorId \|\| note!\.doctorId === session\.user\.id\);/);
  const alta = leer("src/app/api/patient-documents/route.ts");
  assert.doesNotMatch(alta, /doctorId: ctx\.userId/, "la nota de evolución ya no es de la sesión");
  assert.match(leer("src/app/api/patient-documents/preview/route.ts"), /doctorParaNotaNueva\(/);
});
