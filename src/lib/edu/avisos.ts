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
 * 🔴 UNA conexión a la base. Se cuentan LLAMADAS a Prisma y, aparte,
 * SENTENCIAS SQL: sin `relationJoins`, cada relación de un `select` es una
 * sentencia más (ws2-t3 · 10). Por persona:
 *   · docente     → 4 llamadas, 10 SQL: firmas pendientes = count + lista de
 *                   la ventana (aprobaciones, quien pidió, caso, paciente) y
 *                   casos sin calificar = count + lista de la ventana (casos,
 *                   paciente, estudiante, su usuario). Las listas traen como
 *                   mucho EDU_AVISOS_MAX (30) filas, no 201;
 *   · estudiante  → 3 llamadas, 11 SQL: autorizaciones de sus casos (4: con
 *                   quien decidió, caso y paciente; trae también las de sus
 *                   casos abiertos para saber si lo devuelto ya se reenvió),
 *                   calificaciones de la ventana (4) y citas de mañana (3);
 *   · dirección   → 1 llamada, 1 SQL: un count de firmas pendientes;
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
  EDU_AVISOS_MAX,
  EDU_AVISOS_TOPE_FILAS,
  EDU_AVISOS_VENTANA_DIAS,
  eduAvisosAlcance,
  eduAvisoCitasManana,
  eduAvisosCalificaciones,
  eduAvisosCasosDevueltos,
  eduAvisosDecisiones,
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
 * La ÚNICA lectura de autorizaciones decididas del estudiante. La usan el
 * contador y los avisos (getEduAvisos) y las marcas de Casos
 * (listEduCasosDevueltos): mismo `where`, mismo orden y mismo tope, para que
 * el número del menú y los casos marcados salgan de las mismas filas.
 */
async function leeEduDecisiones(
  db: Pick<EduAvisosDb, "eduCaseApproval">,
  ctx: EduClinicaContext,
  now: Date,
): Promise<EduAvisoFilaDecision[]> {
  return (await db.eduCaseApproval.findMany({
    where: eduAvisosWhereDecisiones(ctx, now, desdeVentana(now)),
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
}

/**
 * Los casos del ESTUDIANTE con algo devuelto y sin reenviar, para marcarlos
 * en /instituto/casos. Una sola consulta agrupada, sean los casos que sean.
 *
 * 🔴 Solo contesta a quien lleva el contador en «Casos» (alcance «own» con
 * permiso): docente, dirección y caja reciben un mapa vacío SIN consultar.
 */
export async function listEduCasosDevueltos(
  db: Pick<EduAvisosDb, "eduCaseApproval">,
  ctx: EduClinicaContext,
  alcance: EduAvisosAlcance,
  now: Date = new Date(),
): Promise<Map<string, EduAvisoFilaDecision[]>> {
  if (!ctx.institutionId || typeof ctx.institutionId !== "string") {
    // 🔴 Un undefined borraría el filtro de tenant. Se corta antes de consultar.
    throw new Error("listEduCasosDevueltos sin institutionId");
  }
  if (!alcance.decisiones || alcance.devueltosEn !== "casos") return new Map();
  if (eduVisibility(ctx, "cases").kind !== "own") return new Map();
  return eduAvisosCasosDevueltos(await leeEduDecisiones(db, ctx, now), ctx.eduUserId);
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
      // El contador es un `count` (todas las que esperan, de cualquier
      // fecha); la lista solo trae las de la ventana y como mucho las que
      // caben en la campana.
      tareas.push(
        (async () => {
          const [total, filas] = await Promise.all([
            db.eduCaseApproval.count({ where }),
            db.eduCaseApproval.findMany({
              where: { AND: [where, { requestedAt: { gte: desde } }] },
              orderBy: [{ requestedAt: "desc" }],
              take: EDU_AVISOS_MAX,
              select: {
                id: true,
                stage: true,
                isEmergency: true,
                requestedAt: true,
                requestedBy: NOMBRE,
                case: { select: { patient: NOMBRE } },
              },
            }) as unknown as Promise<EduAvisoFilaFirmaPedida[]>,
          ]);
          contadores.autorizaciones = total;
          avisos.push(...eduAvisosFirmasPedidas(filas, desde));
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
        const [total, filas] = await Promise.all([
          db.eduCase.count({ where }),
          db.eduCase.findMany({
            where: { AND: [where, { closedAt: { gte: desde } }] },
            orderBy: [{ closedAt: "desc" }],
            take: EDU_AVISOS_MAX,
            select: {
              id: true,
              closedAt: true,
              studentId: true,
              patient: NOMBRE,
              student: { select: { user: NOMBRE } },
            },
          }) as unknown as Promise<EduAvisoFilaSinCalificar[]>,
        ]);
        contadores.evaluacion = total;
        avisos.push(...eduAvisosSinCalificar(filas, desde));
      })(),
    );
  }

  // ── Lo que le firmaron / devolvieron / rechazaron (estudiante) ──────────
  if (alcance.decisiones) {
    tareas.push(
      (async () => {
        const filas = await leeEduDecisiones(db, ctx, now);
        const devueltos = eduAvisosCasosDevueltos(filas, ctx.eduUserId);
        // El número son CASOS (los que Casos marca), no peticiones devueltas.
        if (alcance.devueltosEn && devueltos.size > 0) {
          contadores[alcance.devueltosEn] = devueltos.size;
        }
        const aCasos = new Set<string>(
          alcance.devueltosEn === "casos"
            ? Array.from(devueltos.values()).flatMap((l) => l.map((f) => f.id))
            : [],
        );
        avisos.push(...eduAvisosDecisiones(filas, ctx.eduUserId, desde, aCasos));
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
    // La zona del instituto, solo para quien tiene campana: es quien lee «ayer».
    ...(alcance.campana ? { zona: tz } : {}),
  };
}
