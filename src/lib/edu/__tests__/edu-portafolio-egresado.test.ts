/**
 * ws2-t1-c · EL EGRESADO CONSERVA LAS FOTOS DE SUS CASOS EN SU PORTAFOLIO.
 *
 * Run:  npm run test:edu
 *       (o npx tsx --test src/lib/edu/__tests__/edu-portafolio-egresado.test.ts)
 *
 * Decisión de Rafael (29-nov-2026): «Sí conserva fotos y él arma el
 * portafolio». Es una apertura ESTRECHA, solo en la lectura de fotos del
 * portafolio; la visibilidad general NO cambia.
 *
 * SIN base de datos, pero corriendo `getEduPortafolio` DE VERDAD (con la
 * bitácora de Evaluación debajo) contra un Prisma de mentira que SÍ APLICA
 * el `where`, con filas de un egresado, una baja, una activa, otro
 * estudiante que comparte paciente con el egresado y otro instituto. Si un
 * filtro se cae, la fila ajena sale y la prueba se pone roja.
 *
 * Lo que fija:
 *  1. el egresado ve las fotos de SUS casos, con las mismas reglas que una
 *     activa (tipos, fotos sin caso, paciente sin nombre);
 *  2. NO ve la foto del caso de otro estudiante con el mismo paciente;
 *  3. NO ve rostro ni «Otra» (ni su enlace);
 *  4. la visibilidad general sigue sin darle ningún paciente;
 *  5. la baja sigue cerrada, con su aviso;
 *  6. otro instituto: nada;
 *  7. la exportación (renglón en la bitácora) funciona igual para él.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import type { EduClinicaContext } from "../visibility";

// `server-only` revienta fuera de Next: aquí no hay cliente que proteger.
const cargaOriginal = (Module as any)._load;
(Module as any)._load = function (pedido: string, ...resto: unknown[]) {
  if (pedido === "server-only") return {};
  return cargaOriginal.call(this, pedido, ...resto);
};
// Sin almacenamiento configurado no se firma nada: las fotos viajan con url "".
delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

const TZ = "America/Mexico_City";
const AHORA = new Date("2026-11-30T18:00:00.000Z");
const DIA = 24 * 60 * 60 * 1000;
const hace = (dias: number) => new Date(AHORA.getTime() - dias * DIA);

const INST = "inst_a";
const OTRO = "inst_b";

// ═══════════════════════════════════════════════════════════════════════
// EL PRISMA DE MENTIRA (el mismo evaluador que edu-inicio-por-rol)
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
const escritos: Fila[] = [];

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
              if (op === "findMany") return leer(args);
              if (op === "findFirst") return leer(args)[0] ?? null;
              if (op === "count") return leer({ where: args?.where }).length;
              if (op === "groupBy") {
                const cuenta = new Map<string, number>();
                for (const f of leer({ where: args.where })) {
                  const k = f[args.by[0]];
                  cuenta.set(k, (cuenta.get(k) ?? 0) + 1);
                }
                return [...cuenta].map(([k, n]) => ({ [args.by[0]]: k, _count: { _all: n } }));
              }
              if (op === "create" && modelo === "eduAuditLog") {
                escritos.push(args.data);
                return { id: `log_${escritos.length}`, ...args.data };
              }
              throw new Error(`el portafolio solo lee: ${modelo}.${op}`);
            };
          },
        },
      );
    },
  },
);
(globalThis as any).prisma = prismaFalso;

async function cargar() {
  return import("../portafolio");
}

// ═══════════════════════════════════════════════════════════════════════
// LAS FILAS
// ═══════════════════════════════════════════════════════════════════════

function alumno(id: string, userId: string, status: string, institutionId = INST): Fila {
  return {
    id,
    institutionId,
    userId,
    status,
    matricula: `M-${id}`,
    semester: 6,
    programId: "prog",
    cohortId: "coh",
    campusId: null,
    user: { firstName: id, lastName: "Prueba", email: `${id}@x.mx` },
    program: { name: "Odontología" },
    cohort: { name: "2023", startDate: hace(900), endDate: hace(10) },
    supervisorAssignments: [],
  };
}

const ALUMNOS: Record<string, Fila> = {
  eva: alumno("s_eva", "u_eva", "GRADUATED"),
  otro: alumno("s_otro", "u_otro", "ACTIVE"),
  bea: alumno("s_bea", "u_bea", "WITHDRAWN"),
  ana: alumno("s_ana", "u_ana", "ACTIVE"),
  gil: alumno("s_gil", "u_gil", "GRADUATED", OTRO),
};

const PACIENTES: Fila[] = ["p1", "p2", "p3", "p4", "p5", "p9"].map((id) => ({
  id,
  institutionId: id === "p9" ? OTRO : INST,
  firstName: "Rosa",
  lastName: `Nombre-${id}`,
  folio: `F-${id}`,
  sex: "F",
  birthDate: new Date("1990-01-01T00:00:00Z"),
  cases: [] as Fila[],
  appointments: [] as Fila[],
}));
const paciente = (id: string) => PACIENTES.find((p) => p.id === id)!;

function caso(id: string, quien: keyof typeof ALUMNOS, patientId: string, status = "COMPLETED"): Fila {
  const st = ALUMNOS[quien];
  const p = paciente(patientId);
  const c: Fila = {
    id,
    institutionId: st.institutionId,
    studentId: st.id,
    student: st,
    status,
    programId: "prog",
    program: { name: "Odontología" },
    procedureId: null,
    procedure: null,
    openedAt: hace(120),
    closedAt: status === "COMPLETED" ? hace(30) : null,
    transferredFromCaseId: null,
    patientId,
    patient: { firstName: p.firstName, lastName: p.lastName, folio: p.folio, sex: p.sex, birthDate: p.birthDate },
    supervisor: { firstName: "Doc", lastName: "Ente", email: "d@x.mx" },
  };
  p.cases.push(c);
  return c;
}

tablas.eduStudent = Object.values(ALUMNOS);
tablas.eduCase = [
  caso("c_eva1", "eva", "p1"),
  caso("c_otro", "otro", "p1"), // MISMO paciente, otro estudiante
  caso("c_eva2", "eva", "p2"),
  caso("c_eva_tr", "eva", "p3", "TRANSFERRED"),
  caso("c_bea", "bea", "p4"),
  caso("c_ana", "ana", "p5"),
  caso("c_gil", "gil", "p9"),
];
tablas.eduPatient = PACIENTES;

function foto(id: string, patientId: string, caseId: string | null, photoType: string, stage = "PRE"): Fila {
  return {
    id,
    institutionId: paciente(patientId).institutionId,
    patientId,
    caseId,
    deletedAt: null,
    photoType,
    stage,
    capturedAt: hace(60),
    createdAt: hace(60),
    storagePath: `fotos/${id}.jpg`,
    width: 800,
    height: 600,
  };
}

tablas.eduClinicalPhoto = [
  foto("f_eva1_pre", "p1", "c_eva1", "INTRAORAL_FRONTAL", "PRE"),
  foto("f_eva1_post", "p1", "c_eva1", "OCLUSAL_SUP", "POST"),
  foto("f_otro", "p1", "c_otro", "INTRAORAL_FRONTAL", "POST"), // del caso AJENO
  foto("f_p1_suelta", "p1", null, "INTRAORAL_DER", "PRE"), // p1 tiene 2 casos: no entra
  foto("f_eva2_rostro", "p2", "c_eva2", "FRONTAL", "PRE"),
  foto("f_eva2_otra", "p2", "c_eva2", "OTRA", "PRE"),
  foto("f_eva2_suelta", "p2", null, "INTRAORAL_IZQ", "POST"), // único caso del paciente: entra
  foto("f_eva_tr", "p3", "c_eva_tr", "INTRAORAL_FRONTAL", "PRE"),
  foto("f_bea", "p4", "c_bea", "INTRAORAL_FRONTAL", "PRE"),
  foto("f_ana", "p5", "c_ana", "INTRAORAL_FRONTAL", "PRE"),
  foto("f_gil", "p9", "c_gil", "INTRAORAL_FRONTAL", "PRE"),
];

function ctxDe(userId: string, role = "ALUMNO", institutionId = INST): EduClinicaContext {
  return { institutionId, role, eduUserId: userId, campusIds: null } as unknown as EduClinicaContext;
}

const OPCIONES = {
  escuela: { name: "Escuela", city: null, state: null, logoUrl: null },
  timeZone: TZ,
  puedeVerFotos: true,
  now: AHORA,
};

function idsDeFotos(data: { casos: { id: string; fotos: { id: string }[] }[] }) {
  return data.casos.flatMap((c) => c.fotos.map((f) => f.id)).sort();
}

// ═══════════════════════════════════════════════════════════════════════
// LAS PRUEBAS
// ═══════════════════════════════════════════════════════════════════════

test("el EGRESADO ve las fotos de SUS casos, con las mismas reglas que una activa", async () => {
  const { getEduPortafolio } = await cargar();
  const data = await getEduPortafolio(ctxDe("u_eva"), "s_eva", OPCIONES);
  assert.ok(data, "el egresado abre su portafolio");
  assert.deepEqual(idsDeFotos(data!), ["f_eva1_post", "f_eva1_pre", "f_eva2_suelta"]);
  assert.equal(data!.fotosCerradas, null);
  assert.equal(data!.egresadoConservaFotos, true);
  assert.equal(data!.esPropio, true);
  // El caso traspasado no se presenta, ni sus fotos.
  assert.ok(!data!.casos.some((c) => c.id === "c_eva_tr"));
  // El paciente nunca sale con su nombre.
  assert.doesNotMatch(JSON.stringify(data), /Nombre-p|Rosa/);
});

test("el egresado NO ve la foto del caso de OTRO estudiante con el mismo paciente, ni la suelta de un paciente con dos casos", async () => {
  const { getEduPortafolio } = await cargar();
  const data = await getEduPortafolio(ctxDe("u_eva"), "s_eva", OPCIONES);
  const ids = idsDeFotos(data!);
  assert.ok(!ids.includes("f_otro"));
  assert.ok(!ids.includes("f_p1_suelta"));
  assert.doesNotMatch(JSON.stringify(data), /f_otro|c_otro/);
  assert.ok(data!.fotosSinCasoFuera >= 1);
});

test("el egresado NO recibe rostro ni «Otra»: ni la foto ni su enlace; solo se cuentan", async () => {
  const { getEduPortafolio } = await cargar();
  const data = await getEduPortafolio(ctxDe("u_eva"), "s_eva", OPCIONES);
  const json = JSON.stringify(data);
  assert.doesNotMatch(json, /f_eva2_rostro|f_eva2_otra/);
  assert.equal(data!.puedeIncluirRestringidas, false);
  assert.equal(data!.casos.find((c) => c.id === "c_eva2")!.fotosRetenidas, 2);
});

test("sin permiso de fotos (estudios.view) el egresado tampoco las recibe: el permiso no se salta", async () => {
  const { getEduPortafolio } = await cargar();
  const data = await getEduPortafolio(ctxDe("u_eva"), "s_eva", { ...OPCIONES, puedeVerFotos: false });
  assert.deepEqual(idsDeFotos(data!), []);
  assert.equal(data!.sinPermisoDeFotos, true);
  assert.equal(data!.egresadoConservaFotos, false);
});

test("FUERA del portafolio no se abre nada: la visibilidad general sigue sin darle pacientes al egresado", async () => {
  const { eduPatientScopeWhere, eduVisibility } = await import("../visibility");
  const pacientesDe = (userId: string) =>
    PACIENTES.filter((p) =>
      cumple(p, eduPatientScopeWhere({ institutionId: INST, scope: eduVisibility(ctxDe(userId), "patients"), now: AHORA })),
    ).map((p) => p.id);
  assert.deepEqual(pacientesDe("u_eva"), []);
  assert.deepEqual(pacientesDe("u_bea"), []);
  // Control: la misma función sí le da los suyos a una activa.
  assert.deepEqual(pacientesDe("u_ana"), ["p5"]);
});

test("la BAJA sigue cerrada: sin fotos y con su aviso", async () => {
  const { getEduPortafolio } = await cargar();
  const data = await getEduPortafolio(ctxDe("u_bea"), "s_bea", OPCIONES);
  assert.ok(data);
  assert.deepEqual(idsDeFotos(data!), []);
  assert.equal(data!.fotosCerradas, "baja");
  assert.equal(data!.egresadoConservaFotos, false);
});

test("la ACTIVA sigue igual: sus fotos, sin la línea del egresado", async () => {
  const { getEduPortafolio } = await cargar();
  const data = await getEduPortafolio(ctxDe("u_ana"), "s_ana", OPCIONES);
  assert.deepEqual(idsDeFotos(data!), ["f_ana"]);
  assert.equal(data!.fotosCerradas, null);
  assert.equal(data!.egresadoConservaFotos, false);
});

test("egresado de OTRO instituto: nada (ni el suyo desde aquí, ni el de aquí desde allá)", async () => {
  const { getEduPortafolio } = await cargar();
  assert.equal(await getEduPortafolio(ctxDe("u_gil"), "s_gil", OPCIONES), null);
  assert.equal(await getEduPortafolio(ctxDe("u_eva", "ALUMNO", OTRO), "s_eva", OPCIONES), null);
  // Y otro estudiante no abre el del egresado.
  assert.equal(await getEduPortafolio(ctxDe("u_ana"), "s_eva", OPCIONES), null);
});

test("la pieza que abre exige el instituto, la ficha, la cuenta de la sesión y el egreso, todo en la base", async () => {
  const { eduPortafolioPacientesDelEgresadoWhere } = await import("../portafolio-core");
  const where = (over: Record<string, unknown>) =>
    eduPortafolioPacientesDelEgresadoWhere({
      institutionId: INST,
      alcanceClinico: { kind: "own", studentUserId: "u_eva" },
      studentId: "s_eva",
      caseIds: ["c_eva1", "c_eva2", "c_otro", "c_eva_tr"],
      ...over,
    });
  const abre = (w: Record<string, unknown> | null) =>
    w ? PACIENTES.filter((p) => cumple(p, w)).map((p) => p.id) : [];
  // Aunque se le cuelen ids ajenos o traspasados, solo salen los de SUS casos presentables.
  assert.deepEqual(abre(where({})), ["p1", "p2"]);
  // La ficha de otro con la cuenta del egresado, o al revés: nada.
  assert.deepEqual(abre(where({ studentId: "s_otro" })), []);
  assert.deepEqual(abre(where({ alcanceClinico: { kind: "own", studentUserId: "u_ana" } })), []);
  // La baja, por aquí, nada.
  assert.deepEqual(
    abre(where({ studentId: "s_bea", alcanceClinico: { kind: "own", studentUserId: "u_bea" }, caseIds: ["c_bea"] })),
    [],
  );
  // Otro instituto, nada.
  assert.deepEqual(abre(where({ institutionId: OTRO })), []);
  // Dirección y docente no pasan por aquí; sin datos, tampoco.
  assert.equal(where({ alcanceClinico: { kind: "all" } }), null);
  assert.equal(where({ alcanceClinico: { kind: "supervised" } }), null);
  assert.equal(where({ caseIds: [] }), null);
  assert.equal(where({ institutionId: "" }), null);
});

test("la exportación (renglón en la bitácora) funciona igual para el egresado", async () => {
  const { registrarEduPortafolioExport } = await cargar();
  escritos.length = 0;
  const ctx = { ...ctxDe("u_eva"), user: { firstName: "Eva", lastName: "Prueba" } } as any;
  const out = await registrarEduPortafolioExport(ctx, "s_eva", { caseIds: ["c_eva1", "c_eva2", "c_otro"] }, AHORA);
  // El caso ajeno que mandó el cliente no cuenta.
  assert.equal(out.casos, 2);
  // Un renglón por el portafolio y uno por cada caso suyo.
  assert.equal(escritos.length, 3);
  assert.deepEqual(escritos.map((e) => e.entityId).sort(), ["c_eva1", "c_eva2", "s_eva"]);
});
