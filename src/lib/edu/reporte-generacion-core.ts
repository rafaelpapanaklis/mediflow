/**
 * DaleControl INSTITUCIONAL — EL REPORTE POR GENERACIÓN, la parte pura.
 *
 * La tabla que Dirección le enseña al acreditador: una fila por estudiante
 * de UNA generación y UNA especialidad.
 *
 * 🔴 AQUÍ NO SE CALCULA EL AVANCE DE NADIE. Cumplidos, horas, semáforo y
 * promedio de cada estudiante llegan ya hechos de `listEduEvaluacion` (la
 * pantalla de Evaluación). Este archivo solo los acomoda en columnas, cuenta
 * los casos terminados y suma el pie. Una segunda fórmula de avance sería el
 * día en que el reporte dice «cumplió» y la bitácora dice «le faltan 2».
 *
 * Puro: sin prisma. Lo usan la pantalla (en el navegador) y el servidor.
 */
import {
  EDU_ATRASO_LABELS,
  eduAverageScore,
  eduCsvFile,
  eduCsvRow,
  eduHoursLabel,
  eduScoreLabel,
  type EduAtrasoEstado,
  type EduClinicalHours,
  type EduEvaluacionRow,
  type EduRequirementProgress,
} from "@/lib/edu/evaluacion-core";
import { hasEduPermission } from "@/lib/edu/permissions";
import { eduVisibility, type EduVisibilityActor } from "@/lib/edu/visibility";
import {
  EDU_STUDENT_STATUS_LABELS,
  type EduCaseStatus,
  type EduStudentStatus,
} from "@/lib/edu/types";

export const EDU_REPGEN_PATH = "/instituto/evaluacion/generacion";
export const EDU_REPGEN_EXPORT_PATH = "/api/instituto/evaluacion/generacion/export";

/**
 * Quién NO entra en los totales del pie. La baja definitiva sale en la tabla
 * (con su estado escrito) pero ya no es parte de «cuántos de la generación
 * cumplieron». El egresado y la baja temporal sí cuentan.
 */
export const EDU_REPGEN_FUERA_DE_TOTALES: readonly string[] = ["WITHDRAWN"];

/**
 * 🔴 QUIÉN VE ESTE REPORTE: quien hoy ve la Evaluación de TODA la
 * generación. Son las dos cerraduras que ya existen —el permiso
 * «evaluacion.view» y un alcance sin recorte sobre los casos— y ninguna key
 * nueva.
 *
 * A un docente no se le RECORTA: se le niega. El reporte es el total de la
 * generación; con los suyos nada más saldría un «cumplieron 2 de 5» firmado
 * como si fuera de los 20.
 */
export function eduPuedeVerReporteGeneracion(
  ctx: EduVisibilityActor & { user: { permissionsOverride?: string[] | null } },
): boolean {
  const permUser = { role: ctx.role, permissionsOverride: ctx.user?.permissionsOverride };
  if (!hasEduPermission(permUser, "evaluacion.view")) return false;
  return eduVisibility(ctx, "cases").kind === "all";
}

// ── La elección ─────────────────────────────────────────────────────────

export interface EduRepGenGeneracion {
  id: string;
  name: string;
  programId: string;
  programName: string;
}

// ── La tabla ────────────────────────────────────────────────────────────

export interface EduRepGenColumna {
  requirementId: string;
  name: string;
  requiredCount: number;
  onlyCompleted: boolean;
  semesterFrom: number | null;
  semesterTo: number | null;
}

export interface EduRepGenCelda {
  done: number;
  required: number;
  met: boolean;
  missing: number;
}

export interface EduRepGenTipo {
  /** El id del procedimiento, o "" para los casos sin procedimiento. */
  key: string;
  name: string;
  n: number;
}

export interface EduRepGenFila {
  studentId: string;
  studentName: string;
  matricula: string;
  semester: number;
  status: string;
  statusLabel: string;
  cuentaEnTotales: boolean;
  /** En el orden de `columnas`. */
  requisitos: EduRepGenCelda[];
  minutos: number;
  /** De ellos, los que salieron de la duración agendada por falta de sellos. */
  minutosEstimados: number;
  horasLabel: string;
  casosTerminados: number;
  porTipo: EduRepGenTipo[];
  averageX100: number | null;
  averageLabel: string | null;
  averageScaleMax: number | null;
  gradesCount: number;
  /** Calificaciones vigentes en otra escala, que no entraron al promedio. */
  gradesIgnored: number;
  estado: EduAtrasoEstado | null;
  estadoLabel: string;
  motivo: string;
}

export interface EduRepGenTotales {
  /** Estudiantes que cuentan en el pie. */
  estudiantes: number;
  /** Los que salen en la tabla y no cuentan (bajas definitivas). */
  fuera: number;
  /** En el orden de `columnas`. */
  requisitos: { cumplieron: number; llevan: number }[];
  minutos: number;
  minutosEstimados: number;
  horasLabel: string;
  /** Promedio de horas por estudiante. */
  horasPorEstudianteLabel: string;
  casosTerminados: number;
  porTipo: EduRepGenTipo[];
  /** Promedio general: todas las calificaciones vigentes de quienes cuentan. */
  averageX100: number | null;
  averageLabel: string | null;
  averageScaleMax: number | null;
  gradesCount: number;
  gradesIgnored: number;
  /** El semáforo se cuenta sobre los ACTIVOS, como los contadores de Evaluación. */
  semaforo: { activos: number; alDia: number; vigilar: number; atrasados: number; sinCalcular: number };
}

export interface EduRepGenReporte {
  columnas: EduRepGenColumna[];
  filas: EduRepGenFila[];
  totales: EduRepGenTotales;
}

/** El detalle por estudiante que entrega `listEduEvaluacion`. */
export interface EduRepGenMedicion {
  studentId: string;
  progresos: EduRequirementProgress[];
  horas: EduClinicalHours;
  casos: { status: EduCaseStatus; procedureId: string | null; procedureName: string | null }[];
  calificaciones: { finalScoreX100: number; scaleMax: number; current: boolean }[];
}

const SIN_PROCEDIMIENTO = "Sin procedimiento";

/** Orden de los tipos: por nombre, y «Sin procedimiento» al final. */
function ordenarTipos(tipos: EduRepGenTipo[]): EduRepGenTipo[] {
  return tipos.sort((a, b) => {
    if (!a.key !== !b.key) return a.key ? -1 : 1;
    return a.name.localeCompare(b.name, "es") || a.key.localeCompare(b.key);
  });
}

function sumarTipo(mapa: Map<string, EduRepGenTipo>, key: string, name: string, n: number) {
  const ya = mapa.get(key);
  if (ya) ya.n += n;
  else mapa.set(key, { key, name, n });
}

export function eduRepGenArmar(
  rows: EduEvaluacionRow[],
  mediciones: EduRepGenMedicion[],
): EduRepGenReporte {
  const porId = new Map(mediciones.map((m) => [m.studentId, m]));

  // Todos son de la misma especialidad y generación, así que todos traen los
  // mismos requisitos con la misma versión: las columnas salen del primero.
  const primera = mediciones[0]?.progresos ?? [];
  const columnas: EduRepGenColumna[] = primera.map((p) => ({
    requirementId: p.requirementId,
    name: p.name,
    requiredCount: p.requiredCount,
    onlyCompleted: p.onlyCompleted,
    semesterFrom: p.semesterFrom,
    semesterTo: p.semesterTo,
  }));

  const filas: EduRepGenFila[] = rows.map((r) => {
    const m = porId.get(r.studentId);
    if (!m) throw new Error(`Falta la medición del estudiante ${r.studentId}.`);
    const avance = new Map(m.progresos.map((p) => [p.requirementId, p]));

    const tipos = new Map<string, EduRepGenTipo>();
    let terminados = 0;
    for (const c of m.casos) {
      if (c.status !== "COMPLETED") continue;
      terminados += 1;
      sumarTipo(tipos, c.procedureId ?? "", c.procedureName ?? SIN_PROCEDIMIENTO, 1);
    }

    const promedio = eduAverageScore(m.calificaciones);

    return {
      studentId: r.studentId,
      studentName: r.studentName,
      matricula: r.matricula,
      semester: r.semester,
      status: r.status,
      statusLabel: EDU_STUDENT_STATUS_LABELS[r.status as EduStudentStatus] ?? r.status,
      cuentaEnTotales: !EDU_REPGEN_FUERA_DE_TOTALES.includes(r.status),
      requisitos: columnas.map((col) => {
        const p = avance.get(col.requirementId);
        if (!p) throw new Error(`Falta el requisito ${col.requirementId} de ${r.studentId}.`);
        return { done: p.doneCount, required: p.requiredCount, met: p.met, missing: p.missingCount };
      }),
      minutos: m.horas.totalMinutes,
      minutosEstimados: m.horas.estimatedMinutes,
      horasLabel: r.hoursLabel,
      casosTerminados: terminados,
      porTipo: ordenarTipos(Array.from(tipos.values())),
      averageX100: r.averageX100,
      averageLabel: r.averageLabel,
      averageScaleMax: r.averageScaleMax,
      gradesCount: r.gradesCount,
      gradesIgnored: promedio.ignored,
      estado: r.estado,
      estadoLabel: r.estado ? EDU_ATRASO_LABELS[r.estado] : "Sin calcular",
      motivo: r.motivo,
    };
  });

  // Por nombre: es un documento que se busca por persona, no una lista de a
  // quién llamar primero (ese orden es el de Evaluación).
  filas.sort(
    (a, b) =>
      a.studentName.localeCompare(b.studentName, "es") ||
      a.matricula.localeCompare(b.matricula, "es"),
  );

  const cuentan = filas.filter((f) => f.cuentaEnTotales);
  const tipos = new Map<string, EduRepGenTipo>();
  for (const f of cuentan) for (const t of f.porTipo) sumarTipo(tipos, t.key, t.name, t.n);

  const notas = cuentan.flatMap((f) => porId.get(f.studentId)!.calificaciones);
  const general = eduAverageScore(notas);

  const minutos = cuentan.reduce((s, f) => s + f.minutos, 0);
  const minutosEstimados = cuentan.reduce((s, f) => s + f.minutosEstimados, 0);
  const activos = filas.filter((f) => f.status === "ACTIVE");

  return {
    columnas,
    filas,
    totales: {
      estudiantes: cuentan.length,
      fuera: filas.length - cuentan.length,
      requisitos: columnas.map((_, i) => ({
        cumplieron: cuentan.filter((f) => f.requisitos[i].met).length,
        llevan: cuentan.reduce((s, f) => s + f.requisitos[i].done, 0),
      })),
      minutos,
      minutosEstimados,
      horasLabel: eduHoursLabel(minutos),
      horasPorEstudianteLabel: eduHoursLabel(
        cuentan.length > 0 ? Math.round(minutos / cuentan.length) : 0,
      ),
      casosTerminados: cuentan.reduce((s, f) => s + f.casosTerminados, 0),
      porTipo: ordenarTipos(Array.from(tipos.values())),
      averageX100: general.averageX100,
      averageLabel: general.averageX100 === null ? null : eduScoreLabel(general.averageX100),
      averageScaleMax: general.scaleMax,
      gradesCount: notas.filter((n) => n.current).length,
      gradesIgnored: general.ignored,
      semaforo: {
        activos: activos.length,
        alDia: activos.filter((f) => f.estado === "AL_DIA").length,
        vigilar: activos.filter((f) => f.estado === "VIGILAR").length,
        atrasados: activos.filter((f) => f.estado === "ATRASADO").length,
        sinCalcular: activos.filter((f) => f.estado === null).length,
      },
    },
  };
}

// ── Textos que comparten la pantalla, el papel y el archivo ─────────────

/** Qué casos cuenta un requisito y desde cuándo se exige. */
export function eduRepGenColumnaNota(c: EduRepGenColumna): string {
  const cuenta = c.onlyCompleted ? "terminados" : "abiertos o terminados";
  const rango =
    c.semesterFrom === null && c.semesterTo === null
      ? ""
      : ` · semestres ${c.semesterFrom ?? 1}º a ${c.semesterTo === null ? "fin" : `${c.semesterTo}º`}`;
  return `pide ${c.requiredCount} ${cuenta}${rango}`;
}

export function eduRepGenSemaforoTexto(s: EduRepGenTotales["semaforo"]): string[] {
  const out = [
    `Al día: ${s.alDia}`,
    `Vigilar: ${s.vigilar}`,
    `Atrasados: ${s.atrasados}`,
  ];
  if (s.sinCalcular > 0) out.push(`Sin calcular: ${s.sinCalcular}`);
  return out;
}

// ── El archivo para Excel ───────────────────────────────────────────────

export interface EduRepGenEncabezado {
  escuela: string;
  especialidad: string;
  generacion: string;
  /** "1 de agosto de 2025 a 31 de julio de 2028", o null sin fechas. */
  periodo: string | null;
  /** Fecha y hora de expedición, en la zona del instituto. */
  fecha: string;
  expidio: string;
}

/** Un número x100 como lo suma una hoja de cálculo: 8781 → 87.81. */
function decimal(x100: number): number {
  return x100 / 100;
}

function horasDecimal(minutos: number): number {
  return Math.round((minutos / 60) * 100) / 100;
}

/**
 * CSV con BOM (el mismo `eduCsvFile` de la bitácora del estudiante). Cada
 * requisito ocupa dos columnas —cuántos lleva y si cumplió— para que la hoja
 * pueda sumar: un «3/8» en una celda Excel lo convierte en fecha.
 */
export function eduRepGenCsv(enc: EduRepGenEncabezado, reporte: EduRepGenReporte): string {
  const { columnas, filas, totales } = reporte;
  const tipos = tiposDeLaTabla(filas);
  const filasCsv: string[] = [];
  const fila = (celdas: unknown[]) => filasCsv.push(eduCsvRow(celdas));

  fila(["REPORTE POR GENERACIÓN"]);
  fila(["Escuela", enc.escuela]);
  fila(["Especialidad", enc.especialidad]);
  fila(["Generación", enc.generacion]);
  if (enc.periodo) fila(["Periodo de la generación", enc.periodo]);
  fila(["Fecha", enc.fecha]);
  fila(["Expidió", enc.expidio]);
  fila(["Estudiantes en la tabla", filas.length]);
  filasCsv.push("");

  // Dos requisitos con el mismo nombre darían dos columnas indistinguibles.
  const nombres = columnas.map((c, i) =>
    columnas.findIndex((o) => o.name === c.name) !== i ? `${c.name} (${i + 1})` : c.name,
  );

  fila([
    "Estudiante",
    "Matrícula",
    "Semestre",
    "Estado",
    ...columnas.flatMap((c, i) => [
      `${nombres[i]} · lleva (${eduRepGenColumnaNota(c)})`,
      `${nombres[i]} · cumplió`,
    ]),
    "Horas clínicas",
    "Horas clínicas (número)",
    "De ellas estimadas (número)",
    "Casos terminados",
    ...tipos.map((t) => `Terminados · ${t.name}`),
    "Promedio",
    "Escala",
    "Calificaciones vigentes",
    "Fuera del promedio por otra escala",
    "Semáforo",
    "Por qué",
  ]);

  for (const f of filas) {
    const suyos = new Map(f.porTipo.map((t) => [t.key, t.n]));
    fila([
      f.studentName,
      f.matricula,
      f.semester,
      f.statusLabel,
      ...f.requisitos.flatMap((r) => [r.done, r.met ? "Sí" : "No"]),
      f.horasLabel,
      horasDecimal(f.minutos),
      horasDecimal(f.minutosEstimados),
      f.casosTerminados,
      ...tipos.map((t) => suyos.get(t.key) ?? 0),
      f.averageX100 === null ? "" : decimal(f.averageX100),
      f.averageScaleMax ?? "",
      f.gradesCount,
      f.gradesIgnored,
      f.estadoLabel,
      f.motivo,
    ]);
  }

  const delPie = new Map(totales.porTipo.map((t) => [t.key, t.n]));
  fila([
    `TOTALES DE LA GENERACIÓN (${totales.estudiantes} ${totales.estudiantes === 1 ? "estudiante" : "estudiantes"})`,
    "",
    "",
    "",
    ...totales.requisitos.flatMap((r) => [
      r.llevan,
      `${r.cumplieron} de ${totales.estudiantes} cumplieron`,
    ]),
    totales.horasLabel,
    horasDecimal(totales.minutos),
    horasDecimal(totales.minutosEstimados),
    totales.casosTerminados,
    ...tipos.map((t) => delPie.get(t.key) ?? 0),
    totales.averageX100 === null ? "" : decimal(totales.averageX100),
    totales.averageScaleMax ?? "",
    totales.gradesCount,
    totales.gradesIgnored,
    eduRepGenSemaforoTexto(totales.semaforo).join(" · "),
    totales.semaforo.activos === 1
      ? "El semáforo cuenta al único estudiante activo."
      : `El semáforo cuenta a los ${totales.semaforo.activos} estudiantes activos.`,
  ]);

  if (totales.fuera > 0) {
    filasCsv.push("");
    fila([
      `Los totales no incluyen ${totales.fuera} ${
        totales.fuera === 1 ? "baja definitiva" : "bajas definitivas"
      }.`,
    ]);
  }

  return eduCsvFile(filasCsv);
}

/**
 * Las columnas «por tipo» del archivo: los de TODAS las filas (una baja
 * definitiva puede tener un tipo que el pie no cuenta, y su fila lo enseña).
 */
function tiposDeLaTabla(filas: EduRepGenFila[]): EduRepGenTipo[] {
  const mapa = new Map<string, EduRepGenTipo>();
  for (const f of filas) for (const t of f.porTipo) sumarTipo(mapa, t.key, t.name, t.n);
  return ordenarTipos(Array.from(mapa.values()));
}

/** Nombre de archivo sin acentos ni espacios. */
export function eduRepGenFileName(especialidad: string, generacion: string, dayISO: string): string {
  const limpio = `${especialidad}-${generacion}`
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 80);
  return `reporte-generacion-${limpio || "instituto"}-${dayISO}.csv`;
}
