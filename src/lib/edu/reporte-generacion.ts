/**
 * DaleControl INSTITUCIONAL — EL REPORTE POR GENERACIÓN contra la base.
 *
 * SERVIDOR: importa prisma.
 *
 * ═══════════════════════════════════════════════════════════════════════
 * 🔴 LOS NÚMEROS SON LOS DE EVALUACIÓN, NO UNOS PARECIDOS.
 *
 * Las filas salen de `listEduEvaluacion` —la misma función que pinta
 * /instituto/evaluacion—, que además entrega por `alMedir` el detalle que ya
 * calculó (requisitos, horas, casos). Aquí no hay ninguna consulta de casos,
 * citas ni calificaciones.
 *
 * CONSULTAS (llamadas a Prisma), sin importar cuántos estudiantes haya:
 *   1  las generaciones del instituto (para el selector)
 *   1  los estudiantes de la generación
 *   4  requisitos · casos · citas terminadas · calificaciones (en paralelo)
 *   1  las versiones de los requisitos (ninguna si no hay requisitos)
 *   ─
 *   7, y ninguna crece en número con el padrón. La descarga suma 1 escritura
 *   (el renglón de la bitácora).
 * ═══════════════════════════════════════════════════════════════════════
 */
import { prisma } from "@/lib/prisma";
import { EduPadronError } from "@/lib/edu/padron";
import { eduCleanId, eduSafeTimeZone, eduTodayISO } from "@/lib/edu/agenda-core";
import { formatEduContractDate } from "@/lib/edu/contract";
import { eduVigenteCohort } from "@/lib/edu/evaluacion-core";
import { listEduEvaluacion } from "@/lib/edu/evaluacion";
import { eduAudit, type EduAuditActor } from "@/lib/edu/auditoria";
import type { EduClinicaContext } from "@/lib/edu/visibility";
import {
  eduPuedeVerReporteGeneracion,
  eduRepGenArmar,
  eduRepGenCsv,
  eduRepGenFileName,
  type EduRepGenEncabezado,
  type EduRepGenGeneracion,
  type EduRepGenMedicion,
  type EduRepGenReporte,
} from "@/lib/edu/reporte-generacion-core";

export interface EduRepGenContext extends EduClinicaContext, EduAuditActor {
  user: { firstName: string; lastName: string; permissionsOverride?: string[] | null };
  institution: { name: string; timezone: string };
}

export interface EduRepGenPage {
  /** Las generaciones que se pueden elegir (cada una es de una especialidad). */
  generaciones: EduRepGenGeneracion[];
  /** La que se está mirando. null = no hay ninguna, o pidieron una que no existe. */
  seleccion: EduRepGenGeneracion | null;
  encabezado: EduRepGenEncabezado | null;
  reporte: EduRepGenReporte | null;
}

export interface EduRepGenParams {
  programId?: unknown;
  cohortId?: unknown;
}

function fechaHora(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("es-MX", {
    timeZone,
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

/**
 * El reporte de una generación.
 *
 * Qué generación, en orden:
 *   1. la que pidan (`cohortId`) — si no es de este instituto, NO se cambia
 *      por otra: `seleccion` sale en null;
 *   2. la vigente de la especialidad pedida (o, sin vigente, su primera);
 *   3. la vigente de la primera especialidad que tenga generaciones.
 */
export async function getEduReporteGeneracion(
  ctx: EduRepGenContext,
  params: EduRepGenParams = {},
  now: Date = new Date(),
): Promise<EduRepGenPage> {
  const institutionId = ctx?.institutionId;
  if (!institutionId || typeof institutionId !== "string") {
    throw new EduPadronError("Sesión de instituto no válida.", 401);
  }
  // 🔴 ANTES de la primera consulta: quien no ve la escuela entera no lee nada.
  if (!eduPuedeVerReporteGeneracion(ctx)) {
    throw new EduPadronError(
      "El reporte por generación es de toda la generación: lo ve la dirección.",
      403,
    );
  }

  const cohortes = await prisma.eduCohort.findMany({
    where: { institutionId },
    orderBy: [{ startDate: "desc" }, { name: "desc" }],
    select: {
      id: true,
      name: true,
      startDate: true,
      endDate: true,
      isActive: true,
      programId: true,
      program: { select: { name: true } },
    },
  });

  // Por especialidad y, dentro de ella, la más reciente primero.
  const ordenadas = cohortes
    .slice()
    .sort((a, b) => a.program.name.localeCompare(b.program.name, "es"));
  const generaciones: EduRepGenGeneracion[] = ordenadas.map((c) => ({
    id: c.id,
    name: c.name,
    programId: c.programId,
    programName: c.program.name,
  }));

  const pedida = eduCleanId(params.cohortId);
  const especialidad = eduCleanId(params.programId);
  let elegida: (typeof ordenadas)[number] | undefined;
  if (pedida) {
    elegida = ordenadas.find((c) => c.id === pedida);
  } else {
    const programId =
      especialidad && ordenadas.some((c) => c.programId === especialidad)
        ? especialidad
        : ordenadas[0]?.programId;
    const suyas = ordenadas.filter((c) => c.programId === programId);
    const vigente = eduVigenteCohort(suyas, now);
    elegida = suyas.find((c) => vigente?.ids.includes(c.id)) ?? suyas[0];
  }

  if (!elegida) return { generaciones, seleccion: null, encabezado: null, reporte: null };

  const mediciones: EduRepGenMedicion[] = [];
  const lista = await listEduEvaluacion(
    ctx,
    { programId: elegida.programId, cohortId: elegida.id },
    now,
    { sinTope: true, alMedir: (m) => mediciones.push(m) },
  );

  const zona = eduSafeTimeZone(ctx.institution.timezone);
  const encabezado: EduRepGenEncabezado = {
    escuela: ctx.institution.name,
    especialidad: elegida.program.name,
    generacion: elegida.name,
    periodo:
      elegida.startDate && elegida.endDate
        ? `${formatEduContractDate(elegida.startDate)} a ${formatEduContractDate(elegida.endDate)}`
        : null,
    fecha: fechaHora(now, zona),
    expidio: `${ctx.user.firstName} ${ctx.user.lastName}`.trim(),
  };

  return {
    generaciones,
    seleccion: {
      id: elegida.id,
      name: elegida.name,
      programId: elegida.programId,
      programName: elegida.program.name,
    },
    encabezado,
    reporte: eduRepGenArmar(lista.rows, mediciones),
  };
}

/**
 * El archivo para Excel y su renglón en la bitácora.
 *
 * 🔴 SALE DE LA MISMA FUNCIÓN QUE LA PANTALLA, y exige la generación
 * escrita: una descarga nunca elige «otra parecida» por su cuenta.
 *
 * 🔴 SE REGISTRA COMO «export» (NOM-024): un archivo con los nombres y las
 * calificaciones de toda una generación es un dato que SALE de la escuela.
 */
export async function exportEduReporteGeneracion(
  ctx: EduRepGenContext,
  params: EduRepGenParams,
  meta: { ip?: string | null; userAgent?: string | null } = {},
  now: Date = new Date(),
): Promise<{ csv: string; fileName: string }> {
  if (!eduCleanId(params.cohortId)) {
    throw new EduPadronError("Elige la generación que quieres descargar.", 400);
  }
  const page = await getEduReporteGeneracion(ctx, params, now);
  if (!page.seleccion || !page.encabezado || !page.reporte) {
    throw new EduPadronError("Esa generación no es de este instituto.", 404);
  }

  const csv = eduRepGenCsv(page.encabezado, page.reporte);
  const fileName = eduRepGenFileName(
    page.seleccion.programName,
    page.seleccion.name,
    eduTodayISO(eduSafeTimeZone(ctx.institution.timezone), now),
  );

  await eduAudit(ctx, {
    action: "export",
    entity: "student",
    after: {
      reporte: "reporte por generación",
      formato: "csv",
      especialidad: page.seleccion.programName,
      generacion: page.seleccion.name,
      estudiantes: page.reporte.filas.length,
    },
    ...meta,
  });

  return { csv, fileName };
}
