/**
 * «POR CALIFICAR» · la consulta de la lista de Evaluación con el filtro puesto.
 *
 * SERVIDOR. 🔴 El `where` es, tal cual, el del contador del menú
 * (eduAvisosWhereSinCalificar, avisos.ts): terminados, sin ninguna
 * calificación y dentro del alcance de casos de quien pregunta. Sin ventana de
 * días y sin tope: se pagina. Así «Por calificar (N)» y «Evaluación N» son la
 * misma cuenta.
 *
 * 🔴 institutionId de la SESIÓN. Un estudiante (alcance «own») y caja
 * («none») no tienen esta lista: se corta antes de consultar.
 *
 * Dos llamadas (count + una página), sean los casos que sean. La base se
 * recibe por parámetro para probar los alcances con una de mentira.
 */
import type { prisma } from "@/lib/prisma";
import { eduAvisosWhereSinCalificar } from "@/lib/edu/avisos";
import { eduFormatDayShort, eduSafeTimeZone, eduUtcToZoned } from "@/lib/edu/agenda-core";
import { eduVisibility, type EduClinicaContext } from "@/lib/edu/visibility";
import {
  EDU_POR_CALIFICAR_POR_PAGINA,
  type EduPorCalificarPagina,
} from "@/lib/edu/por-calificar-core";

export type EduPorCalificarDb = Pick<typeof prisma, "eduCase">;

function nombreDe(
  p: { firstName: string | null; lastName: string | null; email?: string | null },
  siFalta = "Sin nombre",
): string {
  return [p.firstName, p.lastName].filter(Boolean).join(" ").trim() || p.email || siFalta;
}

const SELECT = {
  id: true,
  closedAt: true,
  patient: { select: { id: true, folio: true, firstName: true, lastName: true } },
  student: {
    select: {
      id: true,
      matricula: true,
      user: { select: { firstName: true, lastName: true, email: true } },
    },
  },
  procedure: { select: { name: true } },
  program: { select: { name: true } },
} as const;

/** Primero los que llevan más tiempo terminados, como en el Inicio. El `id`
 *  desempata para que la paginación no repita ni pierda filas. */
export async function listEduPorCalificar(
  db: EduPorCalificarDb,
  ctx: EduClinicaContext,
  pagina: number,
  timeZone: string,
  now: Date = new Date(),
): Promise<EduPorCalificarPagina> {
  if (!ctx.institutionId || typeof ctx.institutionId !== "string") {
    // 🔴 Un undefined borraría el filtro de tenant. Se corta antes de consultar.
    throw new Error("listEduPorCalificar sin institutionId");
  }
  const scope = eduVisibility(ctx, "cases");
  if (scope.kind !== "supervised" && scope.kind !== "all") {
    return { total: 0, pagina: 1, paginas: 1, filas: [] };
  }

  const where = eduAvisosWhereSinCalificar(ctx, now);
  const total = await db.eduCase.count({ where });
  const paginas = Math.max(1, Math.ceil(total / EDU_POR_CALIFICAR_POR_PAGINA));
  // Una página que ya no existe (se calificaron casos) cae en la última.
  const actual = Math.min(Math.max(1, Math.trunc(pagina) || 1), paginas);
  if (total === 0) return { total, pagina: actual, paginas, filas: [] };

  const casos = await db.eduCase.findMany({
    where,
    orderBy: [{ closedAt: "asc" }, { id: "asc" }],
    skip: (actual - 1) * EDU_POR_CALIFICAR_POR_PAGINA,
    take: EDU_POR_CALIFICAR_POR_PAGINA,
    select: SELECT,
  });

  const tz = eduSafeTimeZone(timeZone);
  return {
    total,
    pagina: actual,
    paginas,
    filas: casos.map((c) => ({
      caseId: c.id,
      studentId: c.student.id,
      studentName: nombreDe(c.student.user),
      matricula: c.student.matricula,
      patientId: c.patient.id,
      patientName: nombreDe(c.patient),
      patientFolio: c.patient.folio,
      procedimiento: c.procedure?.name ?? null,
      programName: c.program.name,
      terminadoLabel: c.closedAt ? eduFormatDayShort(eduUtcToZoned(c.closedAt, tz).dayISO) : null,
    })),
  };
}
