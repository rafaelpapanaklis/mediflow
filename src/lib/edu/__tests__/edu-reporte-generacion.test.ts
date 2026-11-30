/**
 * DaleControl INSTITUCIONAL — el reporte por generación.
 *
 * Tres cosas que no pueden fallar delante de un acreditador:
 *   1. los números de una fila son LOS MISMOS que los de Evaluación y los de
 *      la bitácora de ese estudiante;
 *   2. solo lo ve quien ve la escuela entera;
 *   3. las consultas no crecen con el padrón.
 *
 * Sin base: un Prisma de juguete puesto en `globalThis.prisma` (de ahí lo
 * toma src/lib/prisma.ts) ANTES de cargar los módulos del servidor.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  eduPuedeVerReporteGeneracion,
  eduRepGenFileName,
} from "@/lib/edu/reporte-generacion-core";

const INST = "inst-1";
const NOW = new Date("2026-11-28T18:00:00.000Z");

// ── El Prisma de juguete ────────────────────────────────────────────────

type Fila = Record<string, any>;

function cumple(fila: Fila, where: Fila | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, v]) => {
    if (v === undefined) throw new Error(`filtro undefined en «${k}»`);
    if (k === "OR") return (v as Fila[]).some((w) => cumple(fila, w));
    if (v === null || typeof v !== "object" || v instanceof Date) return fila[k] === v;
    const ops = Object.keys(v);
    if (ops.includes("in")) return (v as Fila).in.includes(fila[k]);
    if (ops.includes("not")) return fila[k] !== (v as Fila).not;
    if (ops.includes("gte")) return fila[k] >= (v as Fila).gte;
    // Filtro por relación (transferredFrom: { studentId }).
    return Boolean(fila[k]) && cumple(fila[k], v as Fila);
  });
}

const tablas: Record<string, Fila[]> = {};
let llamadas: { modelo: string; metodo: string; args: any }[] = [];

function modelo(nombre: string) {
  const leer = (args: any) => {
    const filas = (tablas[nombre] ?? []).filter((f) => cumple(f, args?.where));
    return typeof args?.take === "number" ? filas.slice(0, args.take) : filas;
  };
  const anotar = (metodo: string, args: any) => llamadas.push({ modelo: nombre, metodo, args });
  return {
    findMany: async (args: any) => {
      anotar("findMany", args);
      return leer(args);
    },
    findFirst: async (args: any) => {
      anotar("findFirst", args);
      return leer(args)[0] ?? null;
    },
    create: async (args: any) => {
      anotar("create", args);
      (tablas[nombre] ??= []).push(args.data);
      return args.data;
    },
  };
}

(globalThis as any).prisma = Object.fromEntries(
  [
    "eduCohort",
    "eduStudent",
    "eduRequirement",
    "eduRequirementVersion",
    "eduCase",
    "eduAppointment",
    "eduCaseGrade",
    "eduAuditLog",
  ].map((m) => [m, modelo(m)]),
);

async function cargar() {
  const reporte = await import("@/lib/edu/reporte-generacion");
  const evaluacion = await import("@/lib/edu/evaluacion");
  return { ...reporte, ...evaluacion };
}

// ── Los datos ───────────────────────────────────────────────────────────

const COHORTE = {
  id: "c1",
  institutionId: INST,
  programId: "p-endo",
  name: "2025-B",
  startDate: new Date("2025-08-01T00:00:00.000Z"),
  endDate: new Date("2027-07-31T00:00:00.000Z"),
  isActive: true,
  program: { name: "Endodoncia" },
};

function estudiante(id: string, nombre: string, apellido: string, extra: Fila = {}): Fila {
  return {
    id,
    institutionId: INST,
    matricula: `ENDO-${id.toUpperCase()}`,
    semester: 3,
    status: "ACTIVE",
    programId: "p-endo",
    cohortId: "c1",
    enrolledAt: new Date("2025-08-01T00:00:00.000Z"),
    user: { firstName: nombre, lastName: apellido, email: `${id}@demo.local` },
    program: { name: "Endodoncia" },
    cohort: { name: COHORTE.name, startDate: COHORTE.startDate, endDate: COHORTE.endDate },
    ...extra,
  };
}

function requisito(id: string, name: string, extra: Fila): Fila {
  return {
    id,
    institutionId: INST,
    name,
    programId: "p-endo",
    semesterFrom: null,
    semesterTo: null,
    procedureId: null,
    category: null,
    categoryId: null,
    requiredCount: 1,
    onlyCompleted: true,
    isActive: true,
    orderIndex: 0,
    notes: null,
    program: { name: "Endodoncia" },
    procedure: null,
    categoryRef: null,
    _count: { versions: 0 },
    ...extra,
  };
}

const PROCEDIMIENTOS: Record<string, Fila> = {
  molar: { name: "Endodoncia molar", category: "Endodoncia", categoryId: "cat-endo" },
  retx: { name: "Retratamiento", category: "Retratamiento", categoryId: "cat-retx" },
};

let nCaso = 0;
function caso(studentId: string, status: string, proc: "molar" | "retx" | null): Fila {
  nCaso += 1;
  return {
    id: `caso-${nCaso}`,
    institutionId: INST,
    studentId,
    status,
    programId: "p-endo",
    procedureId: proc,
    procedure: proc ? PROCEDIMIENTOS[proc] : null,
    openedAt: new Date("2026-02-01T15:00:00.000Z"),
    closedAt: null,
    transferredFromCaseId: null,
    transferredFrom: null,
    patientId: "pac-1",
    patient: { firstName: "Paciente", lastName: "Uno", folio: "P-0001" },
    program: { name: "Endodoncia" },
  };
}

let nCita = 0;
function cita(studentId: string, status: string, minutosReales: number | null): Fila {
  nCita += 1;
  const startsAt = new Date("2026-03-10T15:00:00.000Z");
  return {
    id: `cita-${nCita}`,
    institutionId: INST,
    studentId,
    status,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 60 * 60000),
    checkedInAt: null,
    startedAt: minutosReales === null ? null : startsAt,
    completedAt:
      minutosReales === null ? null : new Date(startsAt.getTime() + minutosReales * 60000),
  };
}

let nNota = 0;
function nota(studentId: string, id: string, x100: number, scaleMax = 100, correctsId: string | null = null): Fila {
  nNota += 1;
  return {
    id,
    institutionId: INST,
    studentId,
    caseId: `caso-${nNota}`,
    rubricId: "rub",
    rubricName: "Rúbrica",
    scaleMin: 0,
    scaleMax,
    finalScoreX100: x100,
    comment: null,
    gradedById: "doc",
    gradedAt: new Date("2026-05-01T15:00:00.000Z"),
    correctsId,
    gradedBy: { firstName: "Doc", lastName: "Ente", email: "d@demo.local" },
    student: { id: studentId, user: { firstName: "x", lastName: "y", email: "z@demo.local" } },
    case: { patient: { firstName: "Paciente", lastName: "Uno", folio: "P-0001" }, program: { name: "Endodoncia" }, procedure: null },
    items: [],
  };
}

function sembrar() {
  for (const k of Object.keys(tablas)) delete tablas[k];
  llamadas = [];
  nCaso = nCita = nNota = 0;
  tablas.eduCohort = [
    COHORTE,
    { ...COHORTE, id: "c-ajena", institutionId: "inst-2" },
  ];
  tablas.eduStudent = [
    estudiante("s1", "Ana", "Zúñiga"),
    estudiante("s2", "Bruno", "Díaz", { status: "WITHDRAWN" }),
    estudiante("s3", 'José "Chema"', "Núñez, Peña"),
    estudiante("s4", "Otra", "Generación", { cohortId: "c2" }),
  ];
  tablas.eduRequirement = [
    // Pide 8 en la fila viva y 4 en la versión de ESTA generación.
    requisito("r-molar", "Endodoncias molares", { procedureId: "molar", requiredCount: 8, orderIndex: 1, _count: { versions: 1 } }),
    requisito("r-retx", "Retratamientos", { categoryId: "cat-retx", requiredCount: 2, onlyCompleted: false, orderIndex: 2 }),
    requisito("r-tarde", "Casos de cierre", { requiredCount: 20, semesterFrom: 5, orderIndex: 3 }),
    requisito("r-viejo", "Requisito apagado", { isActive: false }),
  ];
  tablas.eduRequirementVersion = [
    {
      id: "v1",
      institutionId: INST,
      requirementId: "r-molar",
      version: 1,
      cohortId: "c1",
      effectiveFrom: new Date("2025-08-01T00:00:00.000Z"),
      requiredCount: 4,
      semesterFrom: null,
      semesterTo: null,
      onlyCompleted: true,
      notes: null,
    },
  ];
  tablas.eduCase = [
    ...[1, 2, 3, 4].map(() => caso("s1", "COMPLETED", "molar")),
    caso("s1", "IN_PROGRESS", "molar"),
    caso("s1", "TRANSFERRED", "molar"),
    caso("s1", "COMPLETED", "retx"),
    caso("s1", "IN_PROGRESS", "retx"),
    caso("s1", "COMPLETED", null),
    caso("s2", "COMPLETED", "retx"),
    caso("s3", "COMPLETED", "molar"),
    caso("s4", "COMPLETED", "molar"),
  ];
  tablas.eduAppointment = [
    cita("s1", "COMPLETED", 90),
    cita("s1", "COMPLETED", null), // sin sellos: 60 min estimados
    cita("s1", "CANCELLED", 45),
    cita("s2", "COMPLETED", 600), // tope de 8 h por cita
    cita("s3", "COMPLETED", 30),
  ];
  tablas.eduCaseGrade = [
    nota("s1", "g1", 6000),
    nota("s1", "g2", 9000, 100, "g1"),
    nota("s1", "g3", 7000),
    nota("s1", "g4", 800, 10),
    nota("s2", "g5", 1000),
    nota("s3", "g6", 9500),
  ];
  tablas.eduAuditLog = [];
}

beforeEach(sembrar);

function ctx(role: "DIRECCION" | "DOCENTE" | "ALUMNO" | "CAJA", override: string[] = []) {
  return {
    institutionId: INST,
    eduUserId: "yo",
    role,
    user: { firstName: "Dirección", lastName: "de Prueba", permissionsOverride: override },
    institution: { name: "Instituto Peña, A.C.", timezone: "America/Mexico_City" },
  };
}

// ── 1 · Los mismos números ──────────────────────────────────────────────

test("la fila del reporte da lo MISMO que la bitácora y que Evaluación", async () => {
  const m = await cargar();
  const page = await m.getEduReporteGeneracion(ctx("DIRECCION"), { cohortId: "c1" }, NOW);
  const reporte = page.reporte!;

  for (const id of ["s1", "s2", "s3"]) {
    const fila = reporte.filas.find((f) => f.studentId === id)!;
    const bitacora = (await m.getEduBitacora(ctx("DIRECCION"), id, "America/Mexico_City", NOW))!;
    const lista = await m.listEduEvaluacion(ctx("DIRECCION"), { cohortId: "c1" }, NOW);
    const renglon = lista.rows.find((r) => r.studentId === id)!;

    assert.deepEqual(
      reporte.columnas.map((c) => [c.requirementId, c.requiredCount]),
      bitacora.requirements.map((r) => [r.requirementId, r.requiredCount]),
    );
    assert.deepEqual(
      fila.requisitos,
      bitacora.requirements.map((r) => ({
        done: r.doneCount,
        required: r.requiredCount,
        met: r.met,
        missing: r.missingCount,
      })),
    );
    assert.equal(fila.minutos, bitacora.hours.totalMinutes);
    assert.equal(fila.minutosEstimados, bitacora.hours.estimatedMinutes);
    assert.equal(fila.horasLabel, bitacora.hoursLabel);
    assert.equal(fila.horasLabel, renglon.hoursLabel);
    assert.equal(fila.averageX100, bitacora.averageX100);
    assert.equal(fila.averageScaleMax, bitacora.averageScaleMax);
    assert.equal(fila.gradesIgnored, bitacora.averageIgnored);
    assert.equal(fila.gradesCount, bitacora.grades.filter((g) => g.current).length);
    assert.equal(fila.estado, bitacora.verdict.estado);
    assert.equal(fila.estado, renglon.estado);
    assert.equal(fila.motivo, renglon.motivo);
    const terminados = bitacora.cases.filter((c) => c.status === "COMPLETED").length;
    assert.equal(fila.casosTerminados, terminados);
    assert.equal(fila.porTipo.reduce((s, t) => s + t.n, 0), terminados);
  }
});

test("las cifras concretas: versión de la generación, horas, tipos y promedio", async () => {
  const m = await cargar();
  const { reporte } = await m.getEduReporteGeneracion(ctx("DIRECCION"), { cohortId: "c1" }, NOW);
  assert.deepEqual(
    reporte!.columnas.map((c) => c.name),
    ["Endodoncias molares", "Retratamientos", "Casos de cierre"],
    "el requisito apagado no es columna",
  );
  const ana = reporte!.filas.find((f) => f.studentId === "s1")!;
  assert.deepEqual(ana.requisitos[0], { done: 4, required: 4, met: true, missing: 0 });
  assert.deepEqual(ana.requisitos[1], { done: 2, required: 2, met: true, missing: 0 });
  assert.equal(ana.requisitos[2].met, false);
  assert.equal(ana.minutos, 150);
  assert.equal(ana.minutosEstimados, 60);
  assert.equal(ana.casosTerminados, 6);
  assert.deepEqual(
    ana.porTipo.map((t) => [t.name, t.n]),
    [["Endodoncia molar", 4], ["Retratamiento", 1], ["Sin procedimiento", 1]],
  );
  // g1 quedó corregida; g4 está en otra escala.
  assert.equal(ana.averageX100, 8000);
  assert.equal(ana.gradesCount, 3);
  assert.equal(ana.gradesIgnored, 1);
});

test("el pie: sin la baja definitiva, y el semáforo solo de los activos", async () => {
  const m = await cargar();
  const { reporte } = await m.getEduReporteGeneracion(ctx("DIRECCION"), { cohortId: "c1" }, NOW);
  const { filas, totales } = reporte!;
  assert.deepEqual(filas.map((f) => f.studentId), ["s1", "s2", "s3"], "ordenadas por nombre");
  assert.equal(totales.estudiantes, 2);
  assert.equal(totales.fuera, 1);
  assert.deepEqual(totales.requisitos[0], { cumplieron: 1, llevan: 5 });
  assert.deepEqual(totales.requisitos[1], { cumplieron: 1, llevan: 2 });
  assert.equal(totales.minutos, 180);
  assert.equal(totales.casosTerminados, 7);
  // (9000 + 7000 + 9500) / 3, sin la corregida, la de otra escala ni la baja.
  assert.equal(totales.averageX100, 8500);
  assert.equal(totales.gradesCount, 4);
  assert.equal(totales.gradesIgnored, 1);
  const s = totales.semaforo;
  assert.equal(s.activos, 2);
  assert.equal(s.alDia + s.vigilar + s.atrasados + s.sinCalcular, 2);
});

// ── 2 · Quién lo ve ─────────────────────────────────────────────────────

test("lo ve la dirección; docente, estudiante y caja no, con o sin override", () => {
  assert.equal(eduPuedeVerReporteGeneracion(ctx("DIRECCION")), true);
  for (const rol of ["DOCENTE", "ALUMNO", "CAJA"] as const) {
    assert.equal(eduPuedeVerReporteGeneracion(ctx(rol)), false, rol);
    assert.equal(
      eduPuedeVerReporteGeneracion(ctx(rol, ["evaluacion.view", "direccion.panel"])),
      false,
      `${rol} con casillas encendidas`,
    );
  }
  // Dirección a la que le apagaron Evaluación: tampoco.
  assert.equal(eduPuedeVerReporteGeneracion(ctx("DIRECCION", ["inicio.view"])), false);
});

test("el cargador y la descarga rechazan con 403 ANTES de consultar nada", async () => {
  const m = await cargar();
  const negados = [
    ctx("DOCENTE"),
    ctx("ALUMNO"),
    ctx("CAJA", ["evaluacion.view"]),
    ctx("DIRECCION", ["inicio.view"]),
  ];
  for (const c of negados) {
    llamadas = [];
    await assert.rejects(m.getEduReporteGeneracion(c, { cohortId: "c1" }, NOW), { status: 403 });
    await assert.rejects(m.exportEduReporteGeneracion(c, { cohortId: "c1" }, {}, NOW), {
      status: 403,
    });
    assert.equal(llamadas.length, 0, `${c.role} consultó la base`);
  }
});

test("una generación de otro instituto no se cambia por otra ni se lee", async () => {
  const m = await cargar();
  const page = await m.getEduReporteGeneracion(ctx("DIRECCION"), { cohortId: "c-ajena" }, NOW);
  assert.equal(page.seleccion, null);
  assert.equal(page.reporte, null);
  assert.ok(!page.generaciones.some((g) => g.id === "c-ajena"));
  assert.ok(!llamadas.some((l) => l.modelo === "eduStudent"));
  await assert.rejects(
    m.exportEduReporteGeneracion(ctx("DIRECCION"), { cohortId: "c-ajena" }, {}, NOW),
    { status: 404 },
  );
  await assert.rejects(m.exportEduReporteGeneracion(ctx("DIRECCION"), {}, {}, NOW), {
    status: 400,
  });
  assert.equal(tablas.eduAuditLog.length, 0, "lo que no salió no se anota");
});

test("todas las lecturas llevan el instituto de la sesión", async () => {
  const m = await cargar();
  await m.getEduReporteGeneracion(ctx("DIRECCION"), {}, NOW);
  assert.ok(llamadas.length > 0);
  for (const l of llamadas) assert.equal(l.args.where.institutionId, INST, l.modelo);
});

// ── 3 · Las consultas ───────────────────────────────────────────────────

test("7 consultas con 3 estudiantes y las MISMAS 7 con 360; sin tope", async () => {
  const m = await cargar();
  await m.getEduReporteGeneracion(ctx("DIRECCION"), { cohortId: "c1" }, NOW);
  assert.equal(llamadas.length, 7);

  for (let i = 0; i < 357; i++) tablas.eduStudent.push(estudiante(`x${i}`, "Alumno", `N${i}`));
  llamadas = [];
  const { reporte } = await m.getEduReporteGeneracion(ctx("DIRECCION"), { cohortId: "c1" }, NOW);
  assert.equal(llamadas.length, 7);
  assert.equal(reporte!.filas.length, 360, "la generación entera, no los primeros 300");

  // La pantalla de Evaluación sigue con su tope, y `sinTope` no sirve sin generación.
  const lista = await m.listEduEvaluacion(ctx("DIRECCION"), { cohortId: "c1" }, NOW);
  assert.equal(lista.rows.length, 300);
  assert.equal(lista.truncated, true);
  const sinGeneracion = await m.listEduEvaluacion(ctx("DIRECCION"), {}, NOW, { sinTope: true });
  assert.equal(sinGeneracion.rows.length, 300);
});

// ── 4 · El archivo ──────────────────────────────────────────────────────

/** Lector mínimo de CSV con comillas. */
function leerCsv(texto: string): string[][] {
  return texto
    .replace(/^﻿/, "")
    .split("\r\n")
    .map((linea) =>
      Array.from(linea.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g), (c) => c[1].replace(/""/g, '"')),
    );
}

test("CSV para Excel: BOM, cabecera, acentos, comas, columnas parejas y bitácora", async () => {
  const m = await cargar();
  const { csv, fileName } = await m.exportEduReporteGeneracion(
    ctx("DIRECCION"),
    { cohortId: "c1" },
    { ip: "10.0.0.1", userAgent: "prueba" },
    NOW,
  );
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.equal(fileName, "reporte-generacion-endodoncia-2025-b-2026-11-28.csv");

  const filas = leerCsv(csv);
  const valor = (rotulo: string) => filas.find((f) => f[0] === rotulo)?.[1];
  assert.equal(valor("Escuela"), "Instituto Peña, A.C.");
  assert.equal(valor("Especialidad"), "Endodoncia");
  assert.equal(valor("Generación"), "2025-B");
  assert.match(valor("Fecha")!, /28 de noviembre de 2026/);

  const titulos = filas.find((f) => f[0] === "Estudiante")!;
  const chema = filas.find((f) => f[0] === 'José "Chema" Núñez, Peña')!;
  const ana = filas.find((f) => f[0] === "Ana Zúñiga")!;
  const pie = filas.find((f) => f[0]?.startsWith("TOTALES"))!;
  for (const f of [chema, ana, pie]) assert.equal(f.length, titulos.length);

  const col = (f: string[], titulo: string) => {
    const i = titulos.findIndex((t) => t.startsWith(titulo));
    assert.ok(i >= 0, `falta la columna ${titulo}`);
    return f[i];
  };
  assert.equal(col(ana, "Endodoncias molares · lleva"), "4");
  assert.equal(col(ana, "Endodoncias molares · cumplió"), "Sí");
  assert.equal(col(ana, "Horas clínicas (número)"), "2.5");
  assert.equal(col(ana, "Terminados · Sin procedimiento"), "1");
  assert.equal(col(ana, "Promedio"), "80");
  assert.equal(col(pie, "Endodoncias molares · cumplió"), "1 de 2 cumplieron");
  assert.equal(col(pie, "Casos terminados"), "7");
  assert.ok(filas.some((f) => /no incluyen 1 baja definitiva/.test(f[0] ?? "")));

  assert.equal(tablas.eduAuditLog.length, 1);
  const renglon = tablas.eduAuditLog[0];
  assert.equal(renglon.action, "export");
  assert.equal(renglon.entity, "student");
  assert.equal(renglon.institutionId, INST);
  assert.equal(renglon.after.generacion, "2025-B");
  assert.equal(renglon.after.estudiantes, 3);
  assert.equal(renglon.ip, "10.0.0.1");
});

test("el nombre del archivo no lleva acentos ni espacios", () => {
  assert.equal(
    eduRepGenFileName("Odontopediatría y más", "2026 A", "2026-11-28"),
    "reporte-generacion-odontopediatria-y-mas-2026-a-2026-11-28.csv",
  );
});

// ── 5 · Las puertas, leídas del código ──────────────────────────────────

const fuente = (...t: string[]) => readFileSync(join(process.cwd(), ...t), "utf8");

test("🔴 fuente · ruta, página y enlace pasan por sus cerraduras", () => {
  const ruta = fuente("src", "app", "api", "instituto", "evaluacion", "generacion", "export", "route.ts");
  assert.match(ruta, /eduApiGuard\("evaluacion\.view"\)/);
  assert.match(ruta, /exportEduReporteGeneracion\(\s*g\.ctx/);
  assert.doesNotMatch(ruta, /prisma\./);

  const pagina = fuente("src", "app", "instituto", "(panel)", "evaluacion", "generacion", "page.tsx");
  assert.ok(
    pagina.indexOf("!eduPuedeVerReporteGeneracion(ctx)") <
      pagina.indexOf("await getEduReporteGeneracion("),
  );

  const evaluacion = fuente("src", "app", "instituto", "(panel)", "evaluacion", "page.tsx");
  assert.match(evaluacion, /\{eduPuedeVerReporteGeneracion\(ctx\) && \(/);
});

test("🔴 fuente · el tamaño del papel vive en la pantalla, no en una hoja global", () => {
  const hoja = fuente("src", "app", "instituto", "tema", "reporte-generacion.css");
  assert.doesNotMatch(hoja.replace(/\/\*[\s\S]*?\*\//g, ""), /@page/);
  const pantalla = fuente("src", "components", "edu", "evaluacion", "reporte-generacion-screen.tsx");
  assert.match(pantalla, /size: letter landscape/);
  // Un solo botón lleno (el de apagado mientras calcula es el mismo botón).
  assert.equal((pantalla.match(/edu-btn--primary/g) ?? []).length, 2);
});
