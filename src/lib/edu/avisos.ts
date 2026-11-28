/**
 * ═══════════════════════════════════════════════════════════════════════
 * AVISOS DEL PANEL · las consultas
 *
 * Lo que contesta GET /api/instituto/avisos. La parte que arma los textos y
 * decide qué le toca a quién es pura y vive en avisos-core.ts.
 *
 * 🔴 CADA `where` SALE DE visibility.ts, el mismo que usa la pantalla donde
 * se resuelve el aviso: la bandeja de Autorizaciones (listEduApprovalInbox),
 * la bitácora (getEduBitacora) y Mi agenda. Si aquí se escribiera un recorte
 * propio, la campana podría avisarle a un docente de una firma que su
 * bandeja no le enseña — o al revés.
 *
 * 🔴 UNA conexión a la base. Por persona, como mucho TRES consultas (y una
 * cuarta solo si una lista pasa del tope de filas, para no inventar el
 * número), todas sobre índices que ya existen:
 *   · docente     → 2: firmas pendientes (edu_case_approvals_bandeja_idx) y
 *                      casos terminados sin calificar (edu_cases_status_idx);
 *   · estudiante  → 3: autorizaciones de sus casos (edu_case_approvals_caso_idx),
 *                      calificaciones (edu_case_grades_student_idx) y citas de
 *                      mañana (edu_appointments_student_idx);
 *   · dirección   → 1: un count de firmas pendientes (bandeja_idx);
 *   · caja        → 0 (la ruta ni consulta).
 * Más lo que cuesta la sesión (getEduContext), igual que cualquier ruta.
 *
 * La base se recibe por parámetro (`db`) para poder probar los alcances con
 * una base de mentira; la ruta le pasa el `prisma` de siempre.
 * ═══════════════════════════════════════════════════════════════════════
 */

import type { Prisma } from "@prisma/client";
import type { prisma } from "@/lib/prisma";
import { EDU_CASE_CLOSED_STATUSES } from "@/lib/edu/types";
import {
  eduAppointmentScopeWhere,
  eduCaseScopeWhere,
  eduVisibility,
  type EduClinicaContext,
} from "@/lib/edu/visibility";
import {
  eduDayRange,
  eduFormatTime,
  eduSafeTimeZone,
  eduShiftDayISO,
  eduTodayISO,
} from "@/lib/edu/agenda-core";
import {
  hasEduPermission,
  type EduPermissionKey,
  type EduPermissionUser,
} from "@/lib/edu/permissions";
import {
  EDU_AVISOS_TOPE_FILAS,
  EDU_AVISOS_VENTANA_DIAS,
  eduAvisosAlcance,
  eduAvisoCitasManana,
  eduAvisosCalificaciones,
  eduAvisosDecisiones,
  eduAvisosDevueltosPendientes,
  eduAvisosFirmasPedidas,
  eduAvisosOrdena,
  eduAvisosSinCalificar,
  type EduAviso,
  type EduAvisoFilaCalificacion,
  type EduAvisoFilaCita,
  type EduAvisoFilaDecision,
  type EduAvisoFilaFirmaPedida,
  type EduAvisoFilaSinCalificar,
  type EduAvisosAlcance,
  type EduAvisosRespuesta,
} from "@/lib/edu/avisos-core";

export type EduAvisosDb = Pick<
  typeof prisma,
  "eduCaseApproval" | "eduCase" | "eduCaseGrade" | "eduAppointment"
>;

const NOMBRE = { select: { firstName: true, lastName: true } } as const;

/**
 * El `where` de las firmas que esperan a esta persona. Es, letra por letra,
 * el de la bandeja (listEduApprovalInbox): PENDING, dentro del alcance de
 * casos y sin casos cerrados (OLA C · H-32).
 */
export function eduAvisosWhereFirmas(
  ctx: EduClinicaContext,
  now: Date,
): Prisma.EduCaseApprovalWhereInput {
  const institutionId = ctx.institutionId;
  const scope = eduVisibility(ctx, "cases");
  return {
    institutionId,
    status: "PENDING",
    case: {
      ...eduCaseScopeWhere({ institutionId, scope, now }),
      status: { notIn: EDU_CASE_CLOSED_STATUSES },
    },
  };
}

/** Casos terminados sin ninguna calificación (la vigente existe si hay alguna). */
export function eduAvisosWhereSinCalificar(
  ctx: EduClinicaContext,
  now: Date,
): Prisma.EduCaseWhereInput {
  const institutionId = ctx.institutionId;
  const scope = eduVisibility(ctx, "cases");
  return {
    ...eduCaseScopeWhere({ institutionId, scope, now }),
    status: "COMPLETED",
    grades: { none: {} },
  };
}

/**
 * Las autorizaciones de los casos del estudiante que hacen falta para los
 * avisos Y para el contador: las decididas en la ventana, más TODAS las de
 * sus casos abiertos (para saber si lo devuelto ya se reenvió).
 */
export function eduAvisosWhereDecisiones(
  ctx: EduClinicaContext,
  now: Date,
  desde: Date,
): Prisma.EduCaseApprovalWhereInput {
  const institutionId = ctx.institutionId;
  const scope = eduVisibility(ctx, "cases");
  return {
    institutionId,
    case: eduCaseScopeWhere({ institutionId, scope, now }),
    OR: [
      { decidedAt: { gte: desde } },
      { case: { status: { notIn: EDU_CASE_CLOSED_STATUSES } } },
    ],
  };
}

export function eduAvisosWhereCalificaciones(
  ctx: EduClinicaContext,
  now: Date,
  desde: Date,
): Prisma.EduCaseGradeWhereInput {
  const institutionId = ctx.institutionId;
  const scope = eduVisibility(ctx, "cases");
  return {
    institutionId,
    gradedAt: { gte: desde },
    case: eduCaseScopeWhere({ institutionId, scope, now }),
  };
}

export function eduAvisosWhereCitas(
  ctx: EduClinicaContext,
  now: Date,
  rango: { from: Date; to: Date },
): Prisma.EduAppointmentWhereInput {
  const institutionId = ctx.institutionId;
  const scope = eduVisibility(ctx, "appointments");
  return {
    ...eduAppointmentScopeWhere({ institutionId, scope, now }),
    startsAt: { gte: rango.from, lt: rango.to },
    status: { notIn: ["CANCELLED", "NO_SHOW"] },
  };
}

/**
 * Qué avisos le tocan a esta sesión. Lo usan el layout (para saber si pinta
 * la campana y si pregunta) y la ruta (para saber qué consulta): UN sitio.
 */
export function eduAvisosAlcanceDeSesion(
  ctx: EduClinicaContext,
  permUser: EduPermissionUser,
): EduAvisosAlcance {
  return eduAvisosAlcance(eduVisibility(ctx, "cases"), eduVisibility(ctx, "appointments"), (k) =>
    hasEduPermission(permUser, k as EduPermissionKey),
  );
}

function desdeVentana(now: Date): Date {
  return new Date(now.getTime() - EDU_AVISOS_VENTANA_DIAS * 24 * 60 * 60 * 1000);
}

/**
 * Contadores + avisos de QUIEN PREGUNTA. Nada de lo que contesta depende del
 * cliente: el alcance sale de la sesión.
 */
export async function getEduAvisos(
  db: EduAvisosDb,
  ctx: EduClinicaContext,
  alcance: EduAvisosAlcance,
  timeZone: string,
  now: Date = new Date(),
): Promise<EduAvisosRespuesta> {
  const institutionId = ctx.institutionId;
  if (!institutionId || typeof institutionId !== "string") {
    // 🔴 Un undefined borraría el filtro de tenant. Se corta antes de consultar.
    throw new Error("getEduAvisos sin institutionId");
  }

  const tz = eduSafeTimeZone(timeZone);
  const desde = desdeVentana(now);
  const contadores: Record<string, number> = {};
  const avisos: EduAviso[] = [];
  const tareas: Promise<void>[] = [];

  // ── Firmas pendientes (docente: número y lista; dirección: número) ──────
  if (alcance.firmasPendientes) {
    const where = eduAvisosWhereFirmas(ctx, now);
    if (alcance.firmasEnLista) {
      tareas.push(
        (async () => {
          const filas = (await db.eduCaseApproval.findMany({
            where,
            orderBy: [{ requestedAt: "desc" }],
            take: EDU_AVISOS_TOPE_FILAS + 1,
            select: {
              id: true,
              stage: true,
              isEmergency: true,
              requestedAt: true,
              requestedBy: NOMBRE,
              case: { select: { patient: NOMBRE } },
            },
          })) as unknown as EduAvisoFilaFirmaPedida[];
          contadores.autorizaciones =
            filas.length > EDU_AVISOS_TOPE_FILAS
              ? await db.eduCaseApproval.count({ where })
              : filas.length;
          avisos.push(...eduAvisosFirmasPedidas(filas.slice(0, EDU_AVISOS_TOPE_FILAS), desde));
        })(),
      );
    } else {
      tareas.push(
        (async () => {
          contadores.autorizaciones = await db.eduCaseApproval.count({ where });
        })(),
      );
    }
  }

  // ── Casos terminados sin calificar (docente) ────────────────────────────
  if (alcance.sinCalificar) {
    const where = eduAvisosWhereSinCalificar(ctx, now);
    tareas.push(
      (async () => {
        const filas = (await db.eduCase.findMany({
          where,
          orderBy: [{ closedAt: "desc" }],
          take: EDU_AVISOS_TOPE_FILAS + 1,
          select: {
            id: true,
            closedAt: true,
            studentId: true,
            patient: NOMBRE,
            student: { select: { user: NOMBRE } },
          },
        })) as unknown as EduAvisoFilaSinCalificar[];
        contadores.evaluacion =
          filas.length > EDU_AVISOS_TOPE_FILAS ? await db.eduCase.count({ where }) : filas.length;
        avisos.push(...eduAvisosSinCalificar(filas.slice(0, EDU_AVISOS_TOPE_FILAS), desde));
      })(),
    );
  }

  // ── Lo que le firmaron / devolvieron / rechazaron (estudiante) ──────────
  if (alcance.decisiones) {
    tareas.push(
      (async () => {
        const filas = (await db.eduCaseApproval.findMany({
          where: eduAvisosWhereDecisiones(ctx, now, desde),
          orderBy: [{ requestedAt: "desc" }],
          take: EDU_AVISOS_TOPE_FILAS,
          select: {
            id: true,
            stage: true,
            status: true,
            targetType: true,
            targetId: true,
            requestedAt: true,
            decidedAt: true,
            decidedById: true,
            decisionNote: true,
            decidedBy: NOMBRE,
            case: { select: { id: true, status: true, patientId: true, patient: NOMBRE } },
          },
        })) as unknown as EduAvisoFilaDecision[];
        const devueltos = eduAvisosDevueltosPendientes(filas, ctx.eduUserId);
        if (alcance.devueltosEn && devueltos.length > 0) {
          contadores[alcance.devueltosEn] = devueltos.length;
        }
        avisos.push(...eduAvisosDecisiones(filas, ctx.eduUserId, desde));
      })(),
    );
  }

  // ── Lo que le calificaron (estudiante) ──────────────────────────────────
  if (alcance.calificaciones) {
    tareas.push(
      (async () => {
        const filas = (await db.eduCaseGrade.findMany({
          where: eduAvisosWhereCalificaciones(ctx, now, desde),
          orderBy: [{ gradedAt: "desc" }],
          take: 30,
          select: {
            id: true,
            gradedAt: true,
            finalScoreX100: true,
            scaleMax: true,
            correctsId: true,
            studentId: true,
            gradedById: true,
            gradedBy: NOMBRE,
            case: { select: { patient: NOMBRE } },
          },
        })) as unknown as EduAvisoFilaCalificacion[];
        avisos.push(...eduAvisosCalificaciones(filas, ctx.eduUserId, desde));
      })(),
    );
  }

  // ── Mañana tienes paciente (estudiante) ─────────────────────────────────
  if (alcance.citasManana) {
    const hoyISO = eduTodayISO(tz, now);
    const mananaISO = eduShiftDayISO(hoyISO, 1);
    const rango = eduDayRange(mananaISO, tz);
    const hoy = eduDayRange(hoyISO, tz);
    if (rango && hoy) {
      tareas.push(
        (async () => {
          const filas = (await db.eduAppointment.findMany({
            where: eduAvisosWhereCitas(ctx, now, rango),
            orderBy: [{ startsAt: "asc" }],
            take: 20,
            select: {
              id: true,
              startsAt: true,
              createdAt: true,
              patient: NOMBRE,
              chair: { select: { name: true } },
            },
          })) as unknown as EduAvisoFilaCita[];
          const aviso = eduAvisoCitasManana(filas, mananaISO, hoy.from, (d) => eduFormatTime(d, tz));
          if (aviso) avisos.push(aviso);
        })(),
      );
    }
  }

  // Como mucho tres a la vez (la regla del repo es menos de siete).
  await Promise.all(tareas);

  return {
    contadores,
    avisos: alcance.campana ? eduAvisosOrdena(avisos) : [],
    ahora: now.toISOString(),
  };
}
