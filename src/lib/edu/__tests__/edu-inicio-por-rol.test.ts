/**
 * EL INICIO DEL DOCENTE, DEL ESTUDIANTE Y DE CAJA.
 *
 * Run:  npm run test:edu
 *       (o npx tsx --test src/lib/edu/__tests__/edu-inicio-por-rol.test.ts)
 *
 * SIN base de datos, pero ejecutando los cargadores DE VERDAD (inicio.ts y
 * las funciones que reusa) contra un Prisma de mentira que SÍ APLICA el
 * `where`: tiene dentro filas de dos docentes, de varios estudiantes y de
 * otro instituto, así que si una consulta se olvida de un filtro, la fila
 * ajena sale y la prueba se pone roja.
 *
 * Lo que fija:
 *  1. 🔴 un docente no ve estudiantes ajenos (ni los que ya entregó, ni los
 *     de otro instituto) en ninguno de sus cuatro bloques;
 *  2. 🔴 un estudiante solo ve lo suyo;
 *  3. 🔴 caja solo suma los saldos de su instituto y de su sede, y quien no
 *     ve dinero no llega ni a consultarlo;
 *  4. cada bloque pide el permiso de la pantalla de la que sale;
 *  5. la portada solo LEE, y el semáforo es el mismo de Evaluación;
 *  6. el orden y las cuentas de inicio-core.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EDU_INICIO_SIN_CALIFICAR,
  eduInicioAtrasados,
  eduInicioAvance,
  eduInicioDeTusActivos,
  eduInicioEsperados,
  eduInicioFirmas,
  eduInicioFrasePendientes,
  eduInicioLlegadas,
  eduInicioPlan,
  eduInicioProximaCita,
  eduInicioSaldos,
  eduInicioSillon,
} from "../inicio-core";
import type { EduAppointmentRow } from "../agenda-core";
import { eduAtrasoVerdict, type EduEvaluacionRow, type EduRequirementProgress } from "../evaluacion-core";
import type { EduApprovalRow } from "../autorizaciones-core";
import type { EduClinicaContext } from "../visibility";
import type { EduRole } from "../types";

const TZ = "America/Mexico_City";
/** Lunes 30 de noviembre de 2026, 12:00 en Ciudad de México. */
const AHORA = new Date("2026-11-30T18:00:00.000Z");
const hora = (h: number, m = 0) => new Date(Date.UTC(2026, 10, 30, h + 6, m));
const DIA = 24 * 60 * 60 * 1000;

const INST = "inst_a";
const OTRO = "inst_b";

// ═══════════════════════════════════════════════════════════════════════
// EL PRISMA DE MENTIRA
// ═══════════════════════════════════════════════════════════════════════

type Fila = Record<string, any>;
const OPERADORES = ["in", "notIn", "not", "gt", "gte", "lt", "lte", "some", "none"];

function num(v: unknown): any {
  return v instanceof Date ? v.getTime() : v;
}

function cumple(fila: Fila, where: any): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, cond]: [string, any]) => {
    if (cond === undefined) return true;
    if (k === "AND") return ([] as any[]).concat(cond).every((c) => cumple(fila, c));
    if (k === "OR") return (cond as any[]).some((c) => cumple(fila, c));
    if (k === "NOT") return !([] as any[]).concat(cond).some((c) => cumple(fila, c));
    // Un campo que el doble no conoce NO se da por bueno: una prueba que
    // pasa porque nadie miró el filtro no prueba nada.
    if (!(k in fila)) throw new Error(`el doble no conoce el campo «${k}»`);
    return campo(fila[k], cond);
  });
}

function campo(v: any, cond: any): boolean {
  if (cond === null) return v === null;
  if (typeof cond !== "object" || cond instanceof Date) return num(v) === num(cond);
  const claves = Object.keys(cond);
  if (claves.length > 0 && claves.every((c) => OPERADORES.includes(c))) {
    return claves.every((op) => {
      const x = cond[op];
      if (op === "in") return x.includes(v);
      if (op === "notIn") return !x.includes(v);
      if (op === "not") return !campo(v, x);
      if (op === "some") return (v as Fila[]).some((f) => cumple(f, x));
      if (op === "none") return !(v as Fila[]).some((f) => cumple(f, x));
      if (v === null) return false;
      if (op === "gt") return num(v) > num(x);
      if (op === "gte") return num(v) >= num(x);
      if (op === "lt") return num(v) < num(x);
      return num(v) <= num(x);
    });
  }
  return v === null || v === undefined ? false : cumple(v, cond);
}

const tablas: Record<string, Fila[]> = {};
const consultas: string[] = [];

const prismaFalso = new Proxy(
  {},
  {
    get(_t, modelo: string) {
      if (modelo === "then") return undefined;
      const leer = (args: any = {}) => {
        const filas = (tablas[modelo] ?? []).filter((f) => cumple(f, args.where));
        return typeof args.take === "number" ? filas.slice(0, args.take) : filas;
      };
      return new Proxy(
        {},
        {
          get(_m, op: string) {
            return async (args: any) => {
              consultas.push(`${modelo}.${op}`);
              if (op === "findMany") return leer(args);
              if (op === "findFirst") return leer(args)[0] ?? null;
              if (op === "count") return leer({ where: args?.where }).length;
              throw new Error(`la portada solo lee: ${modelo}.${op}`);
            };
          },
        },
      );
    },
  },
);
(globalThis as any).prisma = prismaFalso;

/** Se carga DESPUÉS de poner el doble: `@/lib/prisma` lo toma del global. */
async function cargar() {
  return import("../inicio");
}

// ═══════════════════════════════════════════════════════════════════════
// LAS FILAS
// ═══════════════════════════════════════════════════════════════════════

const asignacion = (institutionId: string, supervisorUserId: string, endsAt: Date | null) => ({
  institutionId,
  supervisorUserId,
  startsAt: new Date(AHORA.getTime() - 200 * DIA),
  endsAt,
});

function estudiante(
  id: string,
  institutionId: string,
  docente: string,
  fin: Date | null = null,
): Fila {
  return {
    id,
    institutionId,
    userId: `u_${id}`,
    status: "ACTIVE",
    matricula: `MAT-${id}`,
    semester: 3,
    programId: "prog",
    cohortId: "gen",
    enrolledAt: new Date(AHORA.getTime() - 500 * DIA),
    supervisors: [asignacion(institutionId, docente, fin)],
    user: { firstName: "Estudiante", lastName: id, email: `${id}@x.mx` },
    program: { name: "Endodoncia" },
    cohort: {
      name: "2026-A",
      startDate: new Date(AHORA.getTime() - 500 * DIA),
      endDate: new Date(AHORA.getTime() + 500 * DIA),
    },
  };
}

/** s1 y s2 son de d1; s3 de d2; s4 lo ENTREGÓ d1 ayer; sx es de otro instituto. */
const S = {
  s1: estudiante("s1", INST, "d1"),
  s2: estudiante("s2", INST, "d1"),
  s3: estudiante("s3", INST, "d2"),
  s4: estudiante("s4", INST, "d1", new Date(AHORA.getTime() - DIA)),
  sx: estudiante("sx", OTRO, "d1"),
};
const TODOS = Object.values(S);

const paciente = (id: string) => ({
  id: `p_${id}`,
  firstName: "Paciente",
  lastName: id,
  folio: `P-${id}`,
});

function caso(s: Fila, sufijo: string, status: string, grades: Fila[] = []): Fila {
  return {
    id: `c_${s.id}_${sufijo}`,
    institutionId: s.institutionId,
    studentId: s.id,
    student: s,
    status,
    programId: "prog",
    procedureId: sufijo === "sinproc" ? null : "proc",
    procedure: sufijo === "sinproc" ? null : { name: "Conducto", category: null, categoryId: null },
    program: { name: "Endodoncia" },
    patientId: `p_${s.id}`,
    patient: paciente(s.id),
    openedAt: new Date(AHORA.getTime() - 40 * DIA),
    closedAt: status === "COMPLETED" ? new Date(AHORA.getTime() - 5 * DIA) : null,
    transferredFromCaseId: null,
    grades,
  };
}

function aprobacion(c: Fila, id: string, over: Fila = {}): Fila {
  return {
    id,
    institutionId: c.institutionId,
    stage: "PLAN",
    status: "PENDING",
    targetType: "EduRecord",
    targetId: `rec_${id}`,
    contentHash: null,
    requestedAt: new Date(AHORA.getTime() - 30 * 60_000),
    decidedAt: null,
    decisionNote: null,
    isEmergency: false,
    emergencyReason: null,
    caseId: c.id,
    case: c,
    requestedById: c.student.userId,
    requestedBy: c.student.user,
    decidedById: null,
    decidedBy: null,
    ...over,
  };
}

function cita(
  s: Fila,
  id: string,
  startsAt: Date,
  status: string,
  campusId = "sede1",
): Fila {
  return {
    id,
    institutionId: s.institutionId,
    studentId: s.id,
    student: s,
    patientId: `p_${s.id}`,
    patient: paciente(s.id),
    startsAt,
    endsAt: new Date(startsAt.getTime() + 60 * 60_000),
    type: "TREATMENT",
    status,
    notes: null,
    checkedInAt: null,
    startedAt: null,
    completedAt: null,
    supervisorUserId: null,
    supervisor: null,
    caseId: null,
    case: null,
    chairId: `ch_${campusId}`,
    chair: {
      id: `ch_${campusId}`,
      institutionId: s.institutionId,
      campusId,
      name: "Sillón 1",
      number: 1,
      campus: { name: campusId },
    },
  };
}

function cobro(
  institutionId: string,
  patientId: string,
  balanceCents: number,
  over: Fila = {},
): Fila {
  return {
    id: `cob_${patientId}_${balanceCents}`,
    institutionId,
    patientId,
    campusId: "sede1",
    status: "PENDING",
    balanceCents,
    chargedAt: new Date(AHORA.getTime() - 20 * DIA),
    patient: { firstName: "Paciente", lastName: patientId, folio: patientId },
    paymentPlans: [],
    ...over,
  };
}

function sembrar() {
  for (const k of Object.keys(tablas)) delete tablas[k];
  consultas.length = 0;
  const casos = TODOS.flatMap((s) => [
    caso(s, "fin", "COMPLETED"),
    caso(s, "calificado", "COMPLETED", [{ id: `g_${s.id}`, correctsId: null }]),
    caso(s, "abierto", "IN_TREATMENT"),
    caso(s, "sinproc", "IN_TREATMENT"),
  ]);
  tablas.eduStudent = TODOS;
  tablas.eduCase = casos;
  tablas.eduCaseApproval = TODOS.map((s) =>
    aprobacion(casos.find((c) => c.id === `c_${s.id}_abierto`)!, `a_${s.id}`),
  );
  tablas.eduAppointment = TODOS.flatMap((s) => [
    cita(s, `hoy_${s.id}`, hora(11, 30), "IN_CHAIR"),
    cita(s, `luego_${s.id}`, hora(16), "SCHEDULED"),
  ]);
  tablas.eduRequirement = [INST, OTRO].map((institutionId) => ({
    id: `req_${institutionId}`,
    institutionId,
    isActive: true,
    programId: "prog",
    name: "Conductos",
    semesterFrom: null,
    semesterTo: null,
    procedureId: "proc",
    category: null,
    categoryId: null,
    requiredCount: 10,
    onlyCompleted: true,
    orderIndex: 0,
    notes: null,
    program: { name: "Endodoncia" },
    procedure: { name: "Conducto" },
    categoryRef: null,
    _count: { versions: 0 },
  }));
}

const ctx = (role: EduRole, eduUserId: string, over: Partial<EduClinicaContext> = {}) =>
  ({ institutionId: INST, role, eduUserId, ...over }) as EduClinicaContext;

const planDe = <R extends "docente" | "alumno" | "caja">(role: EduRole) =>
  eduInicioPlan({ role }) as Extract<NonNullable<ReturnType<typeof eduInicioPlan>>, { rol: R }>;

// ═══════════════════════════════════════════════════════════════════════
// 1 · EL DOCENTE
// ═══════════════════════════════════════════════════════════════════════

test("🔴 el docente no ve estudiantes ajenos, ni los que entregó, ni los de otro instituto", async () => {
  sembrar();
  const { getEduInicioDocente } = await cargar();
  const d = await getEduInicioDocente(ctx("DOCENTE", "d1"), planDe<"docente">("DOCENTE"), TZ, AHORA);
  assert.ok(d.firmas?.ok && d.porCalificar?.ok && d.atrasados?.ok && d.hoy?.ok);

  const suyos = ["s1", "s2"];
  assert.deepEqual(d.firmas.data.filas.map((f) => f.studentId).sort(), suyos);
  assert.equal(d.firmas.data.total, 2);

  assert.deepEqual(d.porCalificar.data.filas.map((f) => f.studentId).sort(), suyos);
  assert.equal(d.porCalificar.data.total, 2, "los calificados y los ajenos no cuentan");

  assert.equal(d.atrasados.data.estudiantes, 2);
  assert.deepEqual(d.atrasados.data.filas.map((f) => f.studentId).sort(), suyos);

  assert.deepEqual(d.hoy.data.enSillon.map((c) => c.studentId).sort(), suyos);
  assert.deepEqual(d.hoy.data.pendientes.map((c) => c.studentId).sort(), suyos);
  assert.equal(d.hoy.data.total, 4);
});

test("🔴 un docente sin estudiantes ve la portada vacía, no la de la escuela", async () => {
  sembrar();
  const { getEduInicioDocente } = await cargar();
  const d = await getEduInicioDocente(ctx("DOCENTE", "nadie"), planDe<"docente">("DOCENTE"), TZ, AHORA);
  assert.ok(d.firmas?.ok && d.porCalificar?.ok && d.atrasados?.ok && d.hoy?.ok);
  assert.equal(d.firmas.data.total, 0);
  assert.equal(d.porCalificar.data.total, 0);
  assert.equal(d.atrasados.data.estudiantes, 0);
  assert.equal(d.hoy.data.total, 0);
});

test("la portada no lee horas ni calificaciones, y el semáforo es el de Evaluación", async () => {
  sembrar();
  const { listEduEvaluacion } = await import("../evaluacion");
  const docente = ctx("DOCENTE", "d1");
  const completa = await listEduEvaluacion(docente, {}, AHORA);
  consultas.length = 0;
  const ligera = await listEduEvaluacion(docente, {}, AHORA, { soloSemaforo: true });
  assert.ok(!consultas.includes("eduAppointment.findMany"));
  assert.ok(!consultas.includes("eduCaseGrade.findMany"));
  const semaforo = (p: typeof completa) =>
    p.rows.map((r) => [r.studentId, r.estado, r.hechos, r.esperados, r.totales]);
  assert.deepEqual(semaforo(ligera), semaforo(completa));
  // Sin opciones, la respuesta de Evaluación no cambia de forma.
  assert.ok(completa.rows.every((r) => !("requisitos" in r) && !("sinProcedimiento" in r)));
});

test("si un bloque falla, los demás se pintan", async () => {
  sembrar();
  delete tablas.eduRequirement;
  tablas.eduCaseApproval = [{ id: "rota", institutionId: INST, status: "PENDING" }];
  const { getEduInicioDocente } = await cargar();
  const callado = console.error;
  console.error = () => {};
  try {
    const d = await getEduInicioDocente(ctx("DOCENTE", "d1"), planDe<"docente">("DOCENTE"), TZ, AHORA);
    assert.deepEqual(d.firmas, { ok: false });
    assert.ok(d.hoy?.ok && d.porCalificar?.ok);
  } finally {
    console.error = callado;
  }
});

// ═══════════════════════════════════════════════════════════════════════
// 2 · EL ESTUDIANTE
// ═══════════════════════════════════════════════════════════════════════

test("🔴 el estudiante solo ve lo suyo: su avance y su próxima cita", async () => {
  sembrar();
  const { getEduInicioAlumno } = await cargar();
  for (const id of ["s1", "s3"]) {
    const d = await getEduInicioAlumno(
      ctx("ALUMNO", `u_${id}`),
      planDe<"alumno">("ALUMNO"),
      TZ,
      AHORA,
    );
    assert.ok(d.avance?.ok && d.proxima?.ok);
    assert.equal(d.avance.data?.studentId, id);
    // 1 terminado sin calificar + 1 calificado: los dos cuentan.
    assert.equal(d.avance.data?.requisitos[0].doneCount, 2);
    // Un requisito exigible sin cumplir: la cifra cuenta requisitos, no casos.
    assert.equal(d.avance.data?.requisitosPorCumplir, 1);
    assert.equal(d.avance.data?.sinProcedimiento, 1);
    assert.equal(d.proxima.data?.id, `hoy_${id}`);
    assert.equal(d.proxima.data?.studentId, id);
  }
});

test("🔴 una cuenta sin ficha no hereda la de nadie", async () => {
  sembrar();
  const { getEduInicioAlumno } = await cargar();
  const d = await getEduInicioAlumno(ctx("ALUMNO", "u_nadie"), planDe<"alumno">("ALUMNO"), TZ, AHORA);
  assert.deepEqual(d.avance, { ok: true, data: null });
  assert.deepEqual(d.proxima, { ok: true, data: null });
});

test("🔴 «mi avance» solo existe para quien ve lo suyo: a un docente no le sale el de su primer estudiante", async () => {
  sembrar();
  const { getEduInicioMiAvance } = await cargar();
  for (const role of ["DOCENTE", "DIRECCION", "CAJA"] as EduRole[]) {
    assert.equal(await getEduInicioMiAvance(ctx(role, "d1"), AHORA), null, role);
  }
  assert.equal(consultas.length, 0);
});

// ═══════════════════════════════════════════════════════════════════════
// 3 · CAJA
// ═══════════════════════════════════════════════════════════════════════

function sembrarCobros() {
  sembrar();
  tablas.eduCharge = [
    cobro(INST, "p_s1", 10_000),
    cobro(INST, "p_s1", 5_000, { id: "otro", paymentPlans: [{ id: "plan" }] }),
    // Sin cita hoy, pero cobrado hoy.
    cobro(INST, "p_nuevo", 7_000, { chargedAt: hora(9) }),
    // Sin cita hoy y de hace semanas: no es «de hoy».
    cobro(INST, "p_viejo", 99_000),
    cobro(INST, "p_s2", 50_000, { status: "CANCELLED" }),
    cobro(INST, "p_s3", 0, { status: "PAID" }),
    cobro(INST, "p_s4", 40_000, { campusId: "sede2" }),
    cobro(OTRO, "p_s1", 123_000),
  ];
}

test("🔴 caja suma los saldos de SU instituto y SU sede, de quien viene hoy o se cobró hoy", async () => {
  sembrarCobros();
  const { getEduInicioSaldos } = await cargar();
  const caja = ctx("CAJA", "cj", { campusIds: ["sede1"] });
  const citas = ["s1", "s2", "s3", "s4"].map(
    (id) => ({ patientId: `p_${id}`, status: "SCHEDULED", startsAt: "x", startLabel: "16:00" }) as any,
  );
  const r = await getEduInicioSaldos(caja, citas, TZ, AHORA);
  assert.deepEqual(
    r.filas.map((f) => [f.patientId, f.balanceCents, f.aMeses, f.citaLabel]),
    [
      ["p_s1", 15_000, true, "16:00"],
      ["p_nuevo", 7_000, false, null],
    ],
  );
  assert.equal(r.totalCents, 22_000);
});

test("🔴 un docente y un estudiante no llegan ni a consultar el dinero", async () => {
  sembrarCobros();
  const { getEduInicioSaldos } = await cargar();
  for (const role of ["DOCENTE", "ALUMNO"] as EduRole[]) {
    const r = await getEduInicioSaldos(ctx(role, "d1"), [], TZ, AHORA);
    assert.equal(r.personas, 0);
  }
  assert.deepEqual(consultas, []);
});

test("las citas de caja se recortan a la sede elegida", async () => {
  sembrar();
  tablas.eduAppointment = [
    cita(S.s1, "aqui", hora(16), "SCHEDULED", "sede1"),
    cita(S.s2, "alla", hora(16), "SCHEDULED", "sede2"),
    cita(S.sx, "ajena", hora(16), "SCHEDULED", "sede1"),
  ];
  tablas.eduCharge = [];
  tablas.eduCashSession = [];
  const { getEduInicioCaja } = await cargar();
  const d = await getEduInicioCaja(
    ctx("CAJA", "cj", { campusIds: ["sede1"] }),
    planDe<"caja">("CAJA"),
    { agenda: TZ, instituto: TZ },
    { ok: true, campusId: "sede1", reason: null },
    "Sede 1",
    AHORA,
  );
  assert.ok(d.llegadas?.ok && d.saldos?.ok && d.turno?.ok);
  assert.deepEqual(d.llegadas.data.filas.map((f) => f.cita.id), ["aqui"]);
  assert.equal(d.turno.data.session, null);
});

// ═══════════════════════════════════════════════════════════════════════
// 4 · LOS PERMISOS
// ═══════════════════════════════════════════════════════════════════════

test("cada rol tiene su portada, y la dirección se queda con la de siempre", () => {
  assert.equal(eduInicioPlan({ role: "DOCENTE" })?.rol, "docente");
  assert.equal(eduInicioPlan({ role: "ALUMNO" })?.rol, "alumno");
  assert.equal(eduInicioPlan({ role: "CAJA" })?.rol, "caja");
  assert.equal(eduInicioPlan({ role: "DIRECCION" }), null);
});

test("🔴 un permiso apagado apaga su bloque", () => {
  const d = eduInicioPlan({ role: "DOCENTE", permissionsOverride: ["inicio.view", "agenda.view"] });
  assert.deepEqual(d, {
    rol: "docente",
    firmas: false,
    puedeFirmar: false,
    calificar: false,
    atrasados: false,
    citas: true,
    clinica: false,
    fichaPaciente: false,
  });
  const sinFirma = eduInicioPlan({
    role: "DOCENTE",
    permissionsOverride: ["inicio.view", "autorizaciones.view", "evaluacion.view"],
  });
  assert.ok(sinFirma?.rol === "docente");
  assert.equal(sinFirma.firmas, true);
  assert.equal(sinFirma.puedeFirmar, false);
  assert.equal(sinFirma.calificar, false);
  assert.equal(sinFirma.atrasados, true);

  assert.deepEqual(eduInicioPlan({ role: "ALUMNO", permissionsOverride: ["inicio.view"] }), {
    rol: "alumno",
    avance: false,
    proxima: false,
    fichaPaciente: false,
  });
  assert.deepEqual(
    eduInicioPlan({ role: "CAJA", permissionsOverride: ["inicio.view", "agenda.view"] }),
    { rol: "caja", citas: true, dinero: false, abrirTurno: false, fichaPaciente: false },
  );
});

test("🔴 un bloque sin permiso no consulta nada", async () => {
  sembrar();
  const { getEduInicioDocente } = await cargar();
  const plan = eduInicioPlan({ role: "DOCENTE", permissionsOverride: ["inicio.view"] });
  assert.ok(plan?.rol === "docente");
  const d = await getEduInicioDocente(ctx("DOCENTE", "d1"), plan, TZ, AHORA);
  assert.deepEqual(d, { firmas: null, porCalificar: null, atrasados: null, hoy: null });
  assert.deepEqual(consultas, []);
});

// ═══════════════════════════════════════════════════════════════════════
// 5 · CANDADOS DE LECTURA
// ═══════════════════════════════════════════════════════════════════════

const fuente = (...p: string[]) => readFileSync(join(__dirname, "..", ...p), "utf8");

test("🔴 «atrasados» se cuenta sobre los mismos que las cifras de Evaluación (activos)", () => {
  const pantalla = readFileSync(
    join(__dirname, "..", "..", "..", "components", "edu", "evaluacion", "evaluacion-screen.tsx"),
    "utf8",
  );
  assert.match(pantalla, /rows\.filter\(\(r\) => r\.status === "ACTIVE"\)/);
});

test("🔴 «sin calificar» es la misma condición que la lista de Dirección", () => {
  assert.deepEqual(EDU_INICIO_SIN_CALIFICAR, { status: "COMPLETED", grades: { none: {} } });
  assert.match(fuente("direccion.ts"), /grades: \{ none: \{\} \}/);
});

test("🔴 el Inicio no escribe en la base ni arma el instituto desde el navegador", () => {
  const src = fuente("inicio.ts");
  assert.ok(!/\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/.test(src));
  assert.ok(!/searchParams|request\.json/.test(src));
});

// ═══════════════════════════════════════════════════════════════════════
// 6 · LO PURO
// ═══════════════════════════════════════════════════════════════════════

const fila = (over: Partial<EduAppointmentRow>): EduAppointmentRow =>
  ({
    id: "c",
    patientId: "p",
    status: "SCHEDULED",
    startsAt: hora(10).toISOString(),
    endsAt: hora(11).toISOString(),
    startLabel: "10:00",
    ...over,
  }) as EduAppointmentRow;

const enPunto = (id: string, h: number, status = "SCHEDULED", over: object = {}) =>
  fila({
    id,
    status: status as EduAppointmentRow["status"],
    startsAt: hora(h).toISOString(),
    endsAt: hora(h + 1).toISOString(),
    startLabel: `${h}:00`,
    ...over,
  });

test("firmas: urgencias primero y luego las más viejas, tres como mucho", () => {
  const f = (id: string, min: number, isEmergency = false) =>
    ({
      id,
      isEmergency,
      requestedAt: new Date(AHORA.getTime() - min * 60_000).toISOString(),
    }) as EduApprovalRow;
  const r = eduInicioFirmas(
    [f("nueva", 1), f("vieja", 500), f("media", 60), f("urgente", 5, true)],
    false,
  );
  assert.equal(r.total, 4);
  assert.equal(r.urgentes, 1);
  assert.deepEqual(r.filas.map((x) => x.id), ["urgente", "vieja", "media"]);
});

test("atrasados: solo los activos, como las cifras de Evaluación; lista los rojos", () => {
  const e = (studentId: string, estado: EduEvaluacionRow["estado"], status = "ACTIVE") =>
    ({ studentId, estado, status }) as EduEvaluacionRow;
  const r = eduInicioAtrasados([
    e("a", "ATRASADO"),
    e("b", "VIGILAR"),
    e("c", "AL_DIA"),
    e("d", null),
    e("e", "ATRASADO"),
    e("egresado", "ATRASADO", "GRADUATED"),
    e("baja", "ATRASADO", "WITHDRAWN"),
    e("permiso", "VIGILAR", "ON_LEAVE"),
  ]);
  assert.deepEqual(r.filas.map((x) => x.studentId), ["a", "e"]);
  assert.deepEqual(
    [r.estudiantes, r.atrasados, r.vigilar, r.sinCalcular],
    [5, 2, 1, 1],
  );
});

test("el sillón: sentado o en tratamiento; canceladas y «no llegó» no cuentan", () => {
  const r = eduInicioSillon([
    enPunto("sentado", 11, "IN_CHAIR"),
    enPunto("tratando", 10, "IN_PROGRESS"),
    enPunto("lista", 15),
    enPunto("recepcion", 13, "CHECKED_IN"),
    enPunto("fin", 8, "COMPLETED"),
    enPunto("x", 9, "CANCELLED"),
    enPunto("n", 9, "NO_SHOW"),
  ]);
  assert.equal(r.total, 5);
  assert.equal(r.terminadas, 1);
  assert.deepEqual(r.enSillon.map((c) => c.id), ["tratando", "sentado"]);
  assert.deepEqual(r.pendientes.map((c) => c.id), ["recepcion", "lista"]);
});

test("próxima cita: manda la que está en el sillón; una agendada ya vencida no", () => {
  const ahora = hora(12);
  const vencida = enPunto("vencida", 9);
  const sigue = enPunto("sigue", 16);
  assert.equal(eduInicioProximaCita([vencida, sigue], ahora)?.id, "sigue");
  assert.equal(
    eduInicioProximaCita([sigue, enPunto("pasada-de-hora", 10, "IN_PROGRESS")], ahora)?.id,
    "pasada-de-hora",
  );
  assert.equal(eduInicioProximaCita([vencida], ahora), null);
});

test("lo que te falta: lo exigible primero, lo de más adelante después y lo cumplido al final", () => {
  const r = (requirementId: string, missingCount: number, semesterFrom: number | null = null) =>
    ({
      requirementId,
      missingCount,
      met: missingCount === 0,
      semesterFrom,
    }) as EduRequirementProgress;
  const avance = eduInicioAvance({
    studentId: "s",
    semester: 3,
    requisitos: [r("cumplido", 0), r("de5", 9, 5), r("poco", 1), r("mucho", 4)],
  } as EduEvaluacionRow);
  assert.deepEqual(
    avance.requisitos.map((x) => x.requirementId),
    ["mucho", "poco", "de5", "cumplido"],
  );
  assert.equal(avance.pendientes, 3);
  // «de5» todavía no se exige: la cifra grande son los dos que sí.
  assert.equal(avance.requisitosPorCumplir, 2);
  assert.equal(avance.requisitos[2].aunNoSeExige, true);
});

test("por llegar: primero las que vienen, luego las pasadas de la más reciente a la más vieja", () => {
  const r = eduInicioLlegadas(
    [
      enPunto("ocho", 8),
      enPunto("once", 11),
      enPunto("cuatro", 16),
      enPunto("una", 13),
      enPunto("espera", 12, "CHECKED_IN"),
      enPunto("x", 17, "CANCELLED"),
    ],
    hora(12),
  );
  assert.deepEqual(
    r.filas.map((f) => [f.cita.id, f.pasada]),
    [
      ["una", false],
      ["cuatro", false],
      ["once", true],
      ["ocho", true],
    ],
  );
  assert.deepEqual([r.total, r.porLlegar, r.pasadas, r.enEspera], [5, 4, 2, 1]);
});

test("saldos: un renglón por paciente, con cita primero y luego el saldo mayor", () => {
  const c = (patientId: string, balanceCents: number) => ({
    patientId,
    patientName: patientId,
    patientFolio: patientId,
    balanceCents,
    aMeses: false,
  });
  const r = eduInicioSaldos(
    [c("chico", 1), c("grande", 900), c("tarde", 5), c("temprano", 5), c("cero", 0)],
    [
      enPunto("1", 16, "SCHEDULED", { patientId: "tarde" }),
      enPunto("2", 9, "SCHEDULED", { patientId: "temprano" }),
      enPunto("3", 8, "CANCELLED", { patientId: "grande" }),
    ],
    false,
  );
  assert.deepEqual(r.filas.map((f) => f.patientId), ["temprano", "tarde", "grande", "chico"]);
  assert.equal(r.personas, 4);
  assert.equal(r.totalCents, 911);
});

// ═══════════════════════════════════════════════════════════════════════
// UNIÓN · el contador del menú (avisos) y la cifra del Inicio del docente
// ═══════════════════════════════════════════════════════════════════════

test("🔴 unión: «por firmar» y «por calificar» del Inicio cuentan lo mismo que los contadores del menú", async () => {
  sembrar();
  const casos = tablas.eduCase;
  const de = (id: string) => casos.find((c) => c.id === id)!;
  // Los bordes: una petición de un caso YA TERMINADO (no cuenta en ninguno),
  // una ya firmada, y una urgencia de hace 30 días (fuera de la ventana de 14
  // días de la campana, pero el contador no tiene ventana). Y un caso
  // terminado hace más de un año sin nota: ninguno de los dos tiene límite.
  tablas.eduCaseApproval.push(
    aprobacion(de("c_s1_fin"), "a_cerrado"),
    aprobacion(de("c_s2_abierto"), "a_firmada", { status: "APPROVED", decidedAt: AHORA }),
    aprobacion(de("c_s2_sinproc"), "a_vieja", {
      isEmergency: true,
      requestedAt: new Date(AHORA.getTime() - 30 * DIA),
    }),
  );
  casos.push({
    ...caso(S.s1, "viejo", "COMPLETED"),
    closedAt: new Date(AHORA.getTime() - 400 * DIA),
  });

  const docente = ctx("DOCENTE", "d1");
  const { getEduInicioDocente } = await cargar();
  const { eduAvisosAlcanceDeSesion, getEduAvisos } = await import("../avisos");

  const inicio = await getEduInicioDocente(docente, planDe<"docente">("DOCENTE"), TZ, AHORA);
  assert.ok(inicio.firmas?.ok && inicio.porCalificar?.ok);

  const alcance = eduAvisosAlcanceDeSesion(docente, { role: "DOCENTE" });
  assert.ok(alcance.firmasPendientes && alcance.sinCalificar);
  const menu = await getEduAvisos(prismaFalso as never, docente, alcance, TZ, AHORA);

  assert.equal(inicio.firmas.data.total, 3, "s1 y s2 abiertos + la urgencia vieja");
  assert.equal(menu.contadores.autorizaciones, inicio.firmas.data.total);
  assert.equal(inicio.porCalificar.data.total, 3, "s1, s2 y el de hace un año");
  assert.equal(menu.contadores.evaluacion, inicio.porCalificar.data.total);
});

test("🔴 (ws2-t3 · 4) requisitos que se traslapan: la cifra grande son REQUISITOS por cumplir, no una suma de casos", () => {
  // «3 endodoncias» y «10 casos de la especialidad», desde cero: con 10
  // casos (3 de ellos endodoncia) se cumplen los dos. Sumar daba «13».
  const r = (requirementId: string, requiredCount: number) =>
    ({
      requirementId,
      requiredCount,
      doneCount: 0,
      missingCount: requiredCount,
      met: false,
      semesterFrom: null,
    }) as EduRequirementProgress;
  const avance = eduInicioAvance({
    studentId: "s",
    semester: 2,
    requisitos: [r("endodoncias", 3), r("especialidad", 10)],
  } as EduEvaluacionRow);
  assert.equal(avance.requisitosPorCumplir, 2);
  assert.equal(avance.pendientes, 2);
  assert.ok(!Object.values(avance).includes(13), "nada suma casos entre requisitos");
  assert.ok(!("casosQueFaltan" in avance));
  // El detalle por requisito sigue ahí, con lo que falta de cada uno.
  assert.deepEqual(avance.requisitos.map((x) => x.missingCount), [10, 3]);

  const pantalla = readFileSync(
    join(__dirname, "..", "..", "..", "components", "edu", "inicio", "estudiante.tsx"),
    "utf8",
  );
  assert.match(pantalla, /valor=\{a\.requisitosPorCumplir\}/);
  assert.ok(!/casos te faltan/.test(pantalla));
  assert.ok(!/missingCount,\s*0\)/.test(pantalla), "la pantalla no suma lo que falta");
});

test("(ws2-t3-b · 2) con la cifra en 0 y requisitos de más adelante, la frase dice de qué es ese 0", () => {
  // 1.er semestre con todo exigido desde 3.º: cifra 0 y 2 barras sin cumplir.
  const r = (requirementId: string) =>
    ({ requirementId, requiredCount: 3, doneCount: 0, missingCount: 3, met: false, semesterFrom: 3 }) as EduRequirementProgress;
  const avance = eduInicioAvance({ studentId: "s", semester: 1, requisitos: [r("a"), r("b")] } as EduEvaluacionRow);
  assert.deepEqual([avance.requisitosPorCumplir, avance.pendientes], [0, 2]);
  assert.equal(eduInicioFrasePendientes(avance, true), "requisitos por cumplir de los exigibles por ahora");
  assert.equal(
    eduInicioFrasePendientes(avance, false),
    "requisitos por cumplir de los que tu semestre ya exige · 2 se exigen en semestres siguientes",
  );
  const frase = (requisitosPorCumplir: number, pendientes: number, corta = false) =>
    eduInicioFrasePendientes({ requisitosPorCumplir, pendientes }, corta);
  assert.match(frase(0, 1), / · 1 se exige en semestres siguientes$/);
  // Con algo exigible, como estaba.
  assert.match(frase(2, 5), / · 3 más se exigen en semestres siguientes$/);
  assert.equal(frase(1, 1), "requisito por cumplir de los que tu semestre ya exige");
  assert.equal(frase(1, 3, true), "requisito por cumplir");
  assert.equal(frase(5, 5, true), "requisitos por cumplir");
  const pantalla = readFileSync(
    join(__dirname, "..", "..", "..", "components", "edu", "inicio", "estudiante.tsx"),
    "utf8",
  );
  assert.match(pantalla, /\{eduInicioFrasePendientes\(a, corta\)\}/);
});

test("(ws2-t3-b · 3) los esperados se redondean hacia arriba: nunca «lleva 9 · se esperaban 9» sin estar al día", () => {
  assert.equal(eduInicioEsperados(0.4, "pasado"), "se esperaba 1");
  assert.equal(eduInicioEsperados(9.4, "pasado"), "se esperaban 10");
  assert.equal(eduInicioEsperados(8.2, "presente"), "se esperan 9");
  // El ruido de coma flotante no sube un entero.
  assert.equal(eduInicioEsperados(9.000000000000002, "presente"), "se esperan 9");
  assert.equal(eduInicioEsperados(0, "presente"), "se esperan 0");
  // Contra el semáforo de verdad: quien no sale «al día» lleva MENOS que la cifra.
  for (const [hechos, esperados] of [[0, 0.4], [9, 9.4], [7, 7.5]]) {
    const v = eduAtrasoVerdict(
      [{ requiredCount: 20, doneCount: hechos, expectedRaw: esperados, met: false, missingCount: 20 - hechos } as EduRequirementProgress],
      0.5,
    );
    assert.notEqual(v.estado, "AL_DIA");
    const cifra = Number(eduInicioEsperados(v.esperados, "pasado").match(/\d+$/)![0]);
    assert.ok(v.hechos < cifra, `lleva ${v.hechos} y se esperaban ${cifra}`);
  }
});

test("(ws2-t3 · 11) «Lo que te falta» en Mi agenda solo se calcula en la vista de hoy", () => {
  const pagina = readFileSync(
    join(__dirname, "..", "..", "..", "app", "instituto", "(panel)", "mi-dia", "page.tsx"),
    "utf8",
  );
  assert.match(pagina, /const miAvance =\s*!semana && scope\.kind === "own" && plan\?\.rol === "alumno"/);
});

test("(ws2-t3 · 14) el Inicio redondea los esperados a entero y habla bien de UN estudiante", () => {
  assert.equal(eduInicioEsperados(8.66, "pasado"), "se esperaban 9");
  assert.equal(eduInicioEsperados(25.54, "presente"), "se esperan 26");
  assert.equal(eduInicioEsperados(1, "presente"), "se espera 1");
  assert.equal(eduInicioEsperados(0.6, "pasado"), "se esperaba 1");
  assert.equal(eduInicioEsperados(Number.NaN, "presente"), "se esperan 0");
  assert.equal(eduInicioDeTusActivos(1), "de tu 1 estudiante activo");
  assert.equal(eduInicioDeTusActivos(4), "de tus 4 estudiantes activos");
  for (const archivo of ["docente.tsx", "estudiante.tsx"]) {
    const src = readFileSync(join(__dirname, "..", "..", "..", "components", "edu", "inicio", archivo), "utf8");
    assert.ok(!/eduScoreLabel\(\s*Math\.round\(a\.esperados/.test(src), `${archivo}: sin decimales en los esperados`);
    assert.match(src, /eduInicioEsperados\(a\.esperados/);
  }
});
