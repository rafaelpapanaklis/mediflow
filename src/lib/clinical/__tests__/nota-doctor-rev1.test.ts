/**
 * Arreglos rev1 de «la nota sale a nombre del doctor que atendió» (28-nov-2026). Una prueba por hallazgo.
 *
 * Run: npm run test:nota-doctor-que-atendio
 *
 *  B1  validar el doctorId SIN la agenda; proponer por defecto solo si está en la agenda; la lista suma la sesión
 *  M1  «Completar consulta» por otra persona no dice «firmada»            (cableado)
 *  M2  el 422 de nota vacía también si quien cierra no firma              (cableado)
 *  M3  la hoja de ortodoncia no firma el borrador de otro doctor          (orthodontics/__tests__/hoja-no-firma-borrador-ajeno)
 *  M4  «capturó» no se acepta del cliente                                 (cableado)
 *  M5  la bandeja no se queda ciega con >200 borradores                   (base falsa con ruta JSON y skip)
 *  M6  en la nota de evolución editan solo el doctor y quien capturó     (servicio)
 *  m1  PDF de la consulta con Elaboró/Capturó                             (pdf/__tests__/nota-consulta-capturo)
 *  m2  la bitácora de la reasignación guarda el doctor anterior          (cableado)
 *  m3  «Abrir» una consulta vieja la pide por id                          (cableado)
 *  m4  sin respuesta del selector, la consulta no se guarda               (cableado)
 *  m5  la aclaración de quien no atiende queda pendiente del doctor      (servicio + bandeja)
 *  m6  la cita de hoy: la de quien escribe, luego la ya empezada          (puro + resolver)
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  doctoresDeLaNota, elegirCitaDeHoy, estaEnLaAgenda, esDoctorQueAtiende, permisosSobreLaNota, resolverDoctorDeLaNota,
  type DoctorDb,
} from "@/lib/clinical/doctor-de-la-nota";
import { listPendientesDeFirma, MAX_CONSULTAS_PENDIENTES, type PendientesDb } from "@/lib/clinical/pendientes-de-firma";
import { isClinicalNoteEmpty } from "@/lib/clinical/note-validation";
import {
  createNota, crearAclaracion, listPendientesNota, signNota, updateNotaDraft, type NotaDb, type NotaResult,
} from "@/app/api/patient-documents/_lib/service";

const RAIZ = join(__dirname, "..", "..", "..", "..");
const leer = (rel: string) => readFileSync(join(RAIZ, rel), "utf8");

/* ─── una base falsa que entiende lo que mandan estas consultas ─────────────────────────────────── */

type Fila = Record<string, any>;
let tablas: Record<string, Fila[]> = {};
let seq = 0;

function ruta(o: unknown, path: string[]): unknown {
  return path.reduce((x: any, k) => (x && typeof x === "object" ? x[k] : undefined), o);
}
function cumple(f: Fila, where: Fila, m: string): boolean {
  for (const [k, v] of Object.entries(where ?? {})) {
    if (v === undefined) throw new Error(`${m}.where.${k} undefined: no filtraría nada`);
    if (k === "AND") {
      if (!(v as Fila[]).every((w) => cumple(f, w, m))) return false;
      continue;
    }
    if (v !== null && typeof v === "object" && !(v instanceof Date)) {
      if (Array.isArray(v.path)) {
        const x = ruta(f[k], v.path);
        if ("equals" in v && x !== v.equals) return false;
        if ("string_contains" in v && !(typeof x === "string" && x.includes(v.string_contains))) return false;
        continue;
      }
      if ("in" in v) { if (!(v.in as unknown[]).includes(f[k])) return false; continue; }
      if ("gte" in v || "lt" in v) {
        const t = new Date(f[k]).getTime();
        if (v.gte && t < new Date(v.gte).getTime()) return false;
        if (v.lt && t >= new Date(v.lt).getTime()) return false;
        continue;
      }
      throw new Error(`${m}.where.${k} no soportado`);
    }
    if (!(k in f)) throw new Error(`${m} no tiene la columna ${k}`);
    if (f[k] !== v) return false;
  }
  return true;
}
const copia = <T,>(v: T): T => structuredClone(v);
function modelo(n: string) {
  const filas = () => tablas[n];
  return {
    findMany: async ({ where, orderBy, skip = 0, take }: Fila = {}) => {
      const r = filas().filter((f) => cumple(f, where, n));
      const orden = Array.isArray(orderBy) ? orderBy[0] : orderBy;
      if (orden?.createdAt) r.sort((a, b) => (a.createdAt - b.createdAt) * (orden.createdAt === "desc" ? -1 : 1));
      if (orden?.firstName) r.sort((a, b) => String(a.firstName).localeCompare(String(b.firstName)));
      return copia(r.slice(skip, take === undefined ? undefined : skip + take)).map((f) =>
        n === "medicalRecord" ? { ...f, patient: { firstName: "Ana", lastName: "Paciente" } } : f,
      );
    },
    findFirst: async ({ where }: Fila = {}) => copia(filas().find((f) => cumple(f, where, n)) ?? null),
    findUnique: async ({ where }: Fila) => copia(filas().find((f) => cumple(f, where, n)) ?? null),
    create: async ({ data }: Fila) => {
      seq += 1;
      const fila = { id: `doc_${seq}`, createdAt: new Date(Date.UTC(2026, 10, 28, 12, 0, 0, seq)), updatedAt: new Date(), ...copia(data) };
      filas().push(fila);
      return copia(fila);
    },
    updateMany: async ({ where, data }: Fila) => {
      const d = filas().filter((f) => cumple(f, where, n));
      d.forEach((f) => Object.assign(f, copia(data)));
      return { count: d.length };
    },
  };
}
const db = {
  patientDocument: modelo("patientDocument"), documentTemplate: modelo("documentTemplate"), patient: modelo("patient"),
  clinic: modelo("clinic"), user: modelo("user"), medicalRecord: modelo("medicalRecord"), appointment: modelo("appointment"),
} as unknown as NotaDb & PendientesDb & DoctorDb;

const AHORA = new Date("2026-11-28T20:00:00Z"); // 14:00 en CDMX
const ZONA = "America/Mexico_City";
const hoy = (h: number, m = 0) => new Date(Date.UTC(2026, 10, 28, h + 6, m));
const usuario = (id: string, role: string, agendaActive: boolean, extra: Fila = {}) => ({
  id, clinicId: "smile", role, isActive: true, agendaActive, firstName: id, lastName: "QA",
  cedulaProfesional: "123", especialidad: null, cedulaEspecialidad: null, ...extra,
});

beforeEach(() => {
  seq = 0;
  tablas = {
    patientDocument: [], documentTemplate: [], medicalRecord: [], appointment: [],
    patient: [{ id: "pac1", clinicId: "smile", firstName: "Ana", lastName: "Paciente", patientNumber: "618", dob: null, curp: null, curpStatus: null }],
    clinic: [{ id: "smile", name: "White Smile", logoUrl: null, timezone: ZONA, city: "Querétaro", address: "Calle 1", state: "Qro.", phone: null }],
    user: [
      usuario("dra-rocio", "ADMIN", true),
      usuario("dr-a", "DOCTOR", true),
      usuario("dra-b", "DOCTOR", true),
      // B1: fuera de la agenda (la casilla solo decide la agenda).
      usuario("dr-fuera", "DOCTOR", false),
      usuario("dueno-fuera", "SUPER_ADMIN", false),
      // La administradora que captura y no atiende (Katherine en White Smile).
      usuario("katy", "ADMIN", false, { cedulaProfesional: null }),
      usuario("recepcion", "RECEPTIONIST", false, { cedulaProfesional: null }),
    ],
  };
});

function valor<T>(r: NotaResult<T>): T {
  if (r.ok === false) throw new Error(`se esperaba ok y vino ${r.code}`);
  return r.value;
}
const codigo = (r: NotaResult<unknown>) => (r.ok === false ? r.code : "OK");
const CUERPO = "<p>Evolución favorable.</p>";
const resolver = (sesionUserId: string, extra: Fila = {}) =>
  resolverDoctorDeLaNota(db, { clinicId: "smile", patientId: "pac1", sesionUserId, timezone: ZONA, ahora: AHORA, ...extra });

/* ─── B1 ─────────────────────────────────────────────────────────────────────────────────────────── */

test("B1 · DOCTOR y SUPER_ADMIN fuera de agenda: salen en SU lista, se eligen, escriben y firman su nota", async () => {
  for (const yo of ["dr-fuera", "dueno-fuera"]) {
    const lista = await doctoresDeLaNota(db, "smile", [yo]);
    assert.ok(lista.some((d) => d.id === yo), `${yo} sale en su propia lista`);
    assert.ok(!lista.some((d) => d.id === "katy"), "la administradora no sale si no es la sesión");
    const r = await resolver(yo, { doctorIdPedido: yo });
    assert.ok(r.ok && r.value.doctorId === yo && r.value.fuente === "elegido", `${yo} se elige a sí mismo (no 400)`);
    const n = valor(await createNota(db, "smile", { patientId: "pac1", doctorId: yo, capturo: { id: yo, nombre: yo }, body: CUERPO, sign: true }, AHORA));
    assert.equal(n.status, "SIGNED", `${yo} firma su propia nota`);
    assert.equal(n.pendiente, false);
    // Y su consulta: es el doctor de la nota, así que la firma (permisos de la consulta).
    assert.equal(permisosSobreLaNota({ sesionUserId: yo, sesionRol: "DOCTOR", doctorId: yo, capturoId: null, adminEdita: true }).firmar, true);
  }
});

test("B1 · «Iniciar consulta» con el doctor de la cita al que le apagaron la agenda: válido, nunca 400", async () => {
  tablas.appointment.push({ id: "cita1", clinicId: "smile", patientId: "pac1", doctorId: "dr-fuera", startsAt: hoy(13), status: "IN_PROGRESS" });
  assert.equal(await esDoctorQueAtiende(db, "smile", "dr-fuera"), true);
  // POST /api/clinical-notes manda doctorIdPedido = el doctor de la cita.
  const r = await resolver("katy", { doctorIdPedido: "dr-fuera", appointmentId: "cita1" });
  assert.ok(r.ok && r.value.doctorId === "dr-fuera");
  // Y la cita, sin selector, también lo propone (y la lista lo incluye como sugerido).
  const s = await resolver("katy", { appointmentId: "cita1" });
  assert.ok(s.ok && s.value.doctorId === "dr-fuera" && s.value.fuente === "cita");
  assert.ok((await doctoresDeLaNota(db, "smile", ["katy", "dr-fuera"])).some((d) => d.id === "dr-fuera"));
  // Lo que sigue sin valer: recepción (su rol no atiende), de otra clínica, basura.
  for (const malo of ["recepcion", "no-existe", "../x"]) assert.deepEqual(await resolver("katy", { doctorIdPedido: malo }), { ok: false, code: "DOCTOR_INVALIDO" });
});

test("B1 · sin cita, por defecto quien escribe SOLO si está en la agenda", async () => {
  assert.equal(await estaEnLaAgenda(db, "smile", "katy"), false);
  assert.deepEqual(await resolver("katy"), { ok: true, value: { doctorId: null, fuente: "ninguno", appointmentId: null } }, "ADMIN fuera de agenda: sin doctor por defecto");
  assert.deepEqual(await resolver("dr-fuera"), { ok: true, value: { doctorId: null, fuente: "ninguno", appointmentId: null } }, "fuera de agenda se elige él mismo");
  assert.deepEqual(await resolver("dr-a"), { ok: true, value: { doctorId: "dr-a", fuente: "quien-escribe", appointmentId: null } });
  const cableado = leer("src/app/api/patient-documents/doctores/route.ts");
  assert.match(cableado, /doctoresDeLaNota\(prisma, ctx\.clinicId, \[ctx\.userId, d\.doctor\.doctorId\]\)/, "la lista suma la sesión y el sugerido");
});

/* ─── m6 ─────────────────────────────────────────────────────────────────────────────────────────── */

test("m6 · el Dr. A escribe a las 14:00 la nota de su cita de las 10:00: es suya, no de la Dra. B (17:00)", async () => {
  const citas = [
    { id: "a10", doctorId: "dr-a", startsAt: hoy(10), status: "COMPLETED" },
    { id: "b17", doctorId: "dra-b", startsAt: hoy(17), status: "SCHEDULED" },
  ];
  assert.equal(elegirCitaDeHoy(citas, AHORA, "dr-a")?.id, "a10", "la de quien escribe");
  assert.equal(elegirCitaDeHoy(citas, AHORA, "katy")?.id, "a10", "sin cita propia: la ya empezada gana a la futura más cercana");
  assert.equal(elegirCitaDeHoy(citas, AHORA, "dra-b")?.id, "b17", "la Dra. B escribe la suya");
  assert.equal(elegirCitaDeHoy([...citas, { id: "b-en-curso", doctorId: "dra-b", startsAt: hoy(13), status: "IN_PROGRESS" }], AHORA, "katy")?.id, "b-en-curso");
  tablas.appointment.push(...citas.map((c) => ({ ...c, clinicId: "smile", patientId: "pac1" })));
  const r = await resolver("dr-a");
  assert.ok(r.ok && r.value.doctorId === "dr-a" && r.value.appointmentId === "a10");
});

/* ─── M6 ─────────────────────────────────────────────────────────────────────────────────────────── */

test("M6 · la ADMIN no edita el borrador PROPIO de un doctor (nota de evolución); quien lo capturó sí", async () => {
  const propio = valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "dr-a", capturo: { id: "dr-a", nombre: "A" }, body: CUERPO }, AHORA));
  assert.equal(codigo(await updateNotaDraft(db, "smile", propio.id, { userId: "katy", rol: "ADMIN" }, "<p>otro</p>", AHORA)), "NOT_AUTHOR");
  assert.equal(codigo(await updateNotaDraft(db, "smile", propio.id, { userId: "dueno-fuera", rol: "SUPER_ADMIN" }, "<p>otro</p>", AHORA)), "NOT_AUTHOR");
  const capturada = valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "dr-a", capturo: { id: "katy", nombre: "Katy" }, body: CUERPO }, AHORA));
  assert.equal(codigo(await updateNotaDraft(db, "smile", capturada.id, { userId: "katy", rol: "ADMIN" }, "<p>corregida</p>", AHORA)), "OK");
  const panel = leer("src/components/dashboard/nota-evolucion/nota-evolucion-panel.tsx");
  assert.doesNotMatch(panel, /esAdmin\(currentUserRole\)/, "el panel ya no abre para editar el borrador ajeno al ADMIN");
});

/* ─── m5 ─────────────────────────────────────────────────────────────────────────────────────────── */

test("m5 · la aclaración de quien NO atiende queda pendiente del doctor de la original y sale en su bandeja", async () => {
  const original = valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "dr-a", capturo: { id: "dr-a", nombre: "A" }, body: CUERPO, sign: true }, AHORA));
  const a = valor(await crearAclaracion(db, "smile", original.id, { userId: "katy", nombre: "Katherine Cabrera", enAgenda: false }, "<p>Aclaro la fecha.</p>", AHORA));
  assert.equal(a.status, "DRAFT");
  assert.equal(a.pendiente, true);
  assert.equal(a.doctorId, "dr-a", "a nombre del doctor de la nota original");
  assert.equal(a.capturoNombre, "Katherine Cabrera");
  assert.equal(a.aclaraA, original.id);
  assert.deepEqual((await listPendientesNota(db, "smile", "dr-a")).map((p) => p.id), [a.id]);
  assert.equal(codigo(await signNota(db, "smile", a.id, { userId: "katy", rol: "ADMIN" }, undefined, AHORA)), "NOT_AUTHOR");
  assert.equal(valor(await signNota(db, "smile", a.id, { userId: "dr-a", rol: "DOCTOR" }, undefined, AHORA)).status, "SIGNED");
  // Quien atiende (está en la agenda) o el doctor de la original: firmada al instante.
  assert.equal(valor(await crearAclaracion(db, "smile", original.id, { userId: "dra-b", enAgenda: true }, CUERPO, AHORA)).status, "SIGNED");
  assert.equal(valor(await crearAclaracion(db, "smile", original.id, { userId: "dr-a", enAgenda: false }, CUERPO, AHORA)).status, "SIGNED");
  const ruta = leer("src/app/api/patient-documents/[id]/aclaracion/route.ts");
  assert.match(ruta, /const enAgenda = await estaEnLaAgenda\(prisma, ctx\.clinicId, ctx\.userId\);/);
});

/* ─── M5 ─────────────────────────────────────────────────────────────────────────────────────────── */

test("M5 · 1 100 borradores propios y 250 vacíos capturados por otro NO tapan la pendiente nueva", async () => {
  const t0 = Date.UTC(2026, 9, 1);
  const consulta = (i: number, spec: Fila, texto: string | null) => ({
    id: `mr_${String(i).padStart(4, "0")}`, clinicId: "smile", patientId: "pac1", doctorId: "dr-a",
    createdAt: new Date(t0 + i * 60_000), specialtyData: spec,
    subjective: texto, objective: null, assessment: null, plan: null,
  });
  let i = 0;
  // Más de lo que alcanzan las tandas (5 × 200): solo el filtro «capturó» EN LA CONSULTA los salta.
  for (let k = 0; k < 1100; k++) tablas.medicalRecord.push(consulta(i++, { status: "DRAFT" }, "propio"));
  for (let k = 0; k < 250; k++) tablas.medicalRecord.push(consulta(i++, { status: "DRAFT", capturadoPorId: "katy" }, null));
  tablas.medicalRecord.push(consulta(i++, { status: "DRAFT", capturadoPorId: "katy", capturadoPorNombre: "Katy" }, "Dolor en 36"));
  // Y en notas de evolución: 250 borradores propios y una capturada por otra persona, la más nueva.
  for (let k = 0; k < 250; k++) {
    valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "dr-a", capturo: { id: "dr-a", nombre: "A" }, body: CUERPO }, AHORA));
  }
  const nota = valor(await createNota(db, "smile", { patientId: "pac1", doctorId: "dr-a", capturo: { id: "katy", nombre: "Katy" }, body: CUERPO }, AHORA));
  assert.ok(MAX_CONSULTAS_PENDIENTES < 250 * 2, "la prueba pasa de la ventana");
  const bandeja = await listPendientesDeFirma(db, "smile", "dr-a");
  assert.deepEqual(bandeja.map((p) => `${p.tipo}:${p.id}`).sort(), [`consulta:mr_1350`, `nota:${nota.id}`].sort());
});

/* ─── cableado: M1, M2, M4, m2, m3, m4 ──────────────────────────────────────────────────────────── */

test("M1 · «Completar consulta» dice lo que pasó: pendiente de la firma de X, firmada, o sin nota", () => {
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  assert.match(ficha, /data\.notaPendienteDeFirma\s*\? t\("patients\.consult\.completedPending", \{ doctor: data\.notaDoctorNombre \|\| "—" \}\)/);
  assert.match(ficha, /: t\("patients\.consult\.completedNoNote"\)/);
  const ruta = leer("src/app/api/appointments/[id]/complete/route.ts");
  assert.match(ruta, /notaDoctorNombre: doctorPendiente \?/);
  for (const idioma of ["es", "en"]) {
    const d = JSON.parse(leer(`src/i18n/dictionaries/${idioma}.json`));
    assert.match(d.patients.consult.completedPending, /\{doctor\}/, idioma);
    assert.ok(d.patients.consult.completedNoNote.trim(), idioma);
  }
});

test("M2 · «quién capturó» no es contenido: un borrador vacío capturado por otra persona sigue VACÍO", () => {
  const vacia = { subjective: null, objective: "  ", assessment: null, plan: null };
  assert.equal(isClinicalNoteEmpty({ ...vacia, specialtyData: { status: "DRAFT", appointmentId: "c1", capturadoPorId: "katy", capturadoPorNombre: "Katy" } }), true);
  assert.equal(isClinicalNoteEmpty({ ...vacia, specialtyData: { status: "DRAFT", absorbidaEnNota: "n1" } }), true);
  assert.equal(isClinicalNoteEmpty({ ...vacia, subjective: "Dolor", specialtyData: { capturadoPorId: "katy" } }), false);
  assert.equal(isClinicalNoteEmpty({ ...vacia, specialtyData: { capturadoPorId: "katy", odontogram: { "36": "caries" } } }), false);
});

test("M2 · nota vacía: 422 también si quien cierra no la firma (como antes)", () => {
  const ruta = leer("src/app/api/appointments/[id]/complete/route.ts");
  assert.match(ruta, /if \(pidioFirmar && note && isClinicalNoteEmpty\(note\)\) \{\n\s*return NextResponse\.json\(\{ error: EMPTY_NOTE_ERROR \}, \{ status: 422 \}\);/);
  assert.doesNotMatch(ruta, /if \(willSign && note && isClinicalNoteEmpty\(note\)\)/);
});

test("M4 · «capturó» y «absorbida» no se aceptan del cliente (POST /api/clinical y PATCH de la consulta)", () => {
  const post = leer("src/app/api/clinical/route.ts");
  for (const clave of ["capturadoPorId", "capturadoPorNombre", "absorbidaEnNota"]) {
    assert.match(post, new RegExp(`${clave}: _ignored\\w+,`), `POST quita ${clave}`);
  }
  const patch = leer("src/app/api/clinical-notes/[id]/route.ts");
  assert.match(patch, /status: _s, signedAt: _sa, capturadoPorId: _ci, capturadoPorNombre: _cn, absorbidaEnNota: _ab, \.\.\.safeSpec/);
});

test("m2 · la bitácora de la reasignación guarda el doctor ANTERIOR", () => {
  const ruta = leer("src/app/api/patient-documents/[id]/route.ts");
  assert.match(ruta, /before: \{ documento: "NOTA_EVOLUCION", doctorId: antes\?\.doctorId \?\? null \}/);
  assert.doesNotMatch(ruta, /reasignada: "doctor anterior"/);
});

test("m3 · «Abrir» una consulta que no está entre las 20 de la ficha la pide por id (o avisa)", () => {
  const ficha = leer("src/app/dashboard/patients/[id]/patient-detail-client.tsx");
  assert.match(ficha, /fetch\(`\/api\/clinical\?patientId=\$\{encodeURIComponent\(patient\.id\)\}&id=\$\{encodeURIComponent\(notaDeLaDireccion\)\}`\)/);
  assert.match(ficha, /toast\.error\(t\("patients\.consultHistory\.noteNotFound"\)\)/);
  const get = leer("src/app/api/clinical/route.ts");
  // El id va DENTRO del mismo where con clínica, paciente, sedes y privadas: no abre nada nuevo.
  assert.match(get, /patientId,\n\s*\.\.\.\(unaSola \? \{ id: unaSola \} : \{\}\),\n\s*\},/);
});

test("m4 · hasta que el selector conteste, la consulta nueva no se guarda; si falla, reintentar", () => {
  const form = leer("src/components/clinical/dental-form.tsx");
  assert.match(form, /const esperandoDoctor = !isEditing && !doctorListo;/);
  assert.match(form, /if \(esperandoDoctor \|\| doctorConsulta === undefined\) throw new Error/);
  assert.match(form, /disabled=\{saving \|\| esperandoDoctor\}/);
  const sel = leer("src/components/clinical/shared/selector-doctor-consulta.tsx");
  assert.match(sel, /\.catch\(\(\) => vivo && marcar\("error"\)\)/);
  assert.match(sel, /onClick=\{\(\) => setIntento\(\(n\) => n \+ 1\)\}/);
});
