/**
 * DaleControl INSTITUCIONAL — EL INICIO DE CADA ROL contra la base.
 *
 * SERVIDOR: importa prisma. Casi todo se pide con las MISMAS funciones que ya
 * alimentan las pantallas de las que sale cada bloque (la bandeja de
 * Autorizaciones, la lista de Evaluación, la agenda, el corte de caja), así
 * que los números de la portada son los de esas pantallas. Las tres consultas
 * propias (casos sin calificar, próxima cita y saldos de hoy) arman su
 * `where` con visibility.ts. Lo que ordena y resume vive en inicio-core.ts.
 *
 * 🔴 SOLO LEE. La portada se abre en cada entrada al panel.
 * 🔴 institutionId de la SESIÓN, siempre.
 * 🔴 SI UN BLOQUE FALLA, LOS DEMÁS SE PINTAN: cada uno va envuelto y deja su
 * rastro en el registro. Es la puerta de entrada al panel.
 */
import { prisma } from "@/lib/prisma";
import { listEduApprovalInbox } from "@/lib/edu/autorizaciones";
import { listEduEvaluacion } from "@/lib/edu/evaluacion";
import {
  EDU_APPOINTMENT_SELECT,
  eduAppointmentToRow,
  listEduToday,
} from "@/lib/edu/agenda";
import { eduDayRange, eduTodayISO, type EduAppointmentRow } from "@/lib/edu/agenda-core";
import { getEduCorte } from "@/lib/edu/caja";
import type { EduCorte } from "@/lib/edu/dinero-core";
import type { EduCampusForCharge } from "@/lib/edu/campus-core";
import {
  eduAppointmentScopeWhere,
  eduCaseScopeWhere,
  eduChargeScopeWhere,
  eduScopeIsEmpty,
  eduVisibility,
  type EduClinicaContext,
} from "@/lib/edu/visibility";
import {
  EDU_INICIO_MAX_FILAS,
  EDU_INICIO_SIN_CALIFICAR,
  eduInicioAtrasados,
  eduInicioAvance,
  eduInicioFirmas,
  eduInicioLlegadas,
  eduInicioProximaCita,
  eduInicioSaldos,
  eduInicioSillon,
  type EduInicioAtrasados,
  type EduInicioAvance,
  type EduInicioFirmas,
  type EduInicioLlegadas,
  type EduInicioPlan,
  type EduInicioSaldos,
  type EduInicioSillon,
} from "@/lib/edu/inicio-core";

/** Cuántos cobros con saldo se leen como mucho para «Por cobrar hoy». */
export const EDU_INICIO_MAX_COBROS = 300;
/** Cuántas citas pendientes se miran para hallar la próxima. */
const EDU_INICIO_MAX_PROXIMAS = 20;

/** Un bloque de la portada: sus datos, o el aviso de que no se pudieron leer. */
export type EduInicioBloque<T> = { ok: true; data: T } | { ok: false };

async function bloque<T>(
  nombre: string,
  pide: boolean,
  fn: () => Promise<T>,
): Promise<EduInicioBloque<T> | null> {
  if (!pide) return null;
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    console.error(`[instituto/inicio] bloque «${nombre}» sin datos:`, e);
    return { ok: false };
  }
}

function nombreDe(p: { firstName: string; lastName: string; email?: string | null }): string {
  return [p.firstName, p.lastName].filter(Boolean).join(" ").trim() || p.email || "Sin nombre";
}

// ═══════════════════════════════════════════════════════════════════════
// 1 · DOCENTE
// ═══════════════════════════════════════════════════════════════════════

export interface EduInicioCasoSinCalificar {
  caseId: string;
  studentId: string;
  studentName: string;
  matricula: string;
  patientName: string;
  procedimiento: string;
  cerradoLabel: string | null;
}

export interface EduInicioPorCalificar {
  total: number;
  filas: EduInicioCasoSinCalificar[];
}

/** Los casos terminados de SUS estudiantes que nadie ha calificado; primero
 *  los que llevan más tiempo cerrados. */
export async function listEduInicioPorCalificar(
  ctx: EduClinicaContext,
  timeZone: string,
  now: Date = new Date(),
): Promise<EduInicioPorCalificar> {
  const scope = eduVisibility(ctx, "cases");
  if (eduScopeIsEmpty(scope)) return { total: 0, filas: [] };

  const where = {
    ...eduCaseScopeWhere({ institutionId: ctx.institutionId, scope, now }),
    ...EDU_INICIO_SIN_CALIFICAR,
  };
  const [total, casos] = await Promise.all([
    prisma.eduCase.count({ where }),
    prisma.eduCase.findMany({
      where,
      orderBy: [{ closedAt: "asc" }],
      take: EDU_INICIO_MAX_FILAS,
      select: {
        id: true,
        closedAt: true,
        patient: { select: { firstName: true, lastName: true } },
        student: {
          select: {
            id: true,
            matricula: true,
            user: { select: { firstName: true, lastName: true, email: true } },
          },
        },
        procedure: { select: { name: true } },
        program: { select: { name: true } },
      },
    }),
  ]);

  const fecha = new Intl.DateTimeFormat("es-MX", { timeZone, day: "numeric", month: "short" });
  return {
    total,
    filas: casos.map((c) => ({
      caseId: c.id,
      studentId: c.student.id,
      studentName: nombreDe(c.student.user),
      matricula: c.student.matricula,
      patientName: nombreDe(c.patient),
      procedimiento: c.procedure?.name ?? c.program.name,
      cerradoLabel: c.closedAt ? fecha.format(c.closedAt) : null,
    })),
  };
}

export interface EduInicioDocente {
  firmas: EduInicioBloque<EduInicioFirmas> | null;
  porCalificar: EduInicioBloque<EduInicioPorCalificar> | null;
  atrasados: EduInicioBloque<EduInicioAtrasados> | null;
  hoy: EduInicioBloque<EduInicioSillon> | null;
}

/**
 * Los cuatro bloques del docente, en DOS tandas: la base atiende una consulta
 * a la vez y no conviene abrirle las cuatro lecturas de golpe.
 *
 * ⚠️ Sin recorte por sede, igual que Mi agenda y la bandeja: a un docente le
 * tocan sus estudiantes en la sede que sea.
 */
export async function getEduInicioDocente(
  ctx: EduClinicaContext,
  plan: Extract<EduInicioPlan, { rol: "docente" }>,
  timeZone: string,
  now: Date = new Date(),
): Promise<EduInicioDocente> {
  const [firmas, hoy] = await Promise.all([
    bloque("por firmar", plan.firmas, async () => {
      const bandeja = await listEduApprovalInbox(ctx, timeZone, now);
      return eduInicioFirmas(bandeja.rows, bandeja.truncated);
    }),
    bloque("hoy", plan.citas, async () => {
      const dia = await listEduToday(ctx, timeZone, now);
      return eduInicioSillon(dia.rows);
    }),
  ]);
  const [porCalificar, atrasados] = await Promise.all([
    bloque("por calificar", plan.calificar, () =>
      listEduInicioPorCalificar(ctx, timeZone, now),
    ),
    bloque("atrasados", plan.atrasados, async () => {
      const lista = await listEduEvaluacion(ctx, {}, now, { soloSemaforo: true });
      return eduInicioAtrasados(lista.rows);
    }),
  ]);
  return { firmas, porCalificar, atrasados, hoy };
}

// ═══════════════════════════════════════════════════════════════════════
// 2 · ESTUDIANTE
// ═══════════════════════════════════════════════════════════════════════

/**
 * La próxima cita de quien pregunta (la que está pasando o la siguiente), de
 * hoy en adelante. Sin recorte por sede, como Mi agenda.
 */
export async function getEduInicioProximaCita(
  ctx: EduClinicaContext,
  timeZone: string,
  now: Date = new Date(),
): Promise<EduAppointmentRow | null> {
  const scope = eduVisibility(ctx, "appointments");
  if (eduScopeIsEmpty(scope)) return null;
  const hoy = eduDayRange(eduTodayISO(timeZone, now), timeZone, 1);
  if (!hoy) return null;

  const citas = await prisma.eduAppointment.findMany({
    where: {
      ...eduAppointmentScopeWhere({ institutionId: ctx.institutionId, scope, now }),
      // Lo de HOY que sigue abierto (por la que ya está en el sillón) y todo
      // lo agendado de ahora en adelante.
      OR: [
        { status: "SCHEDULED", endsAt: { gt: now } },
        { status: { in: ["CHECKED_IN", "IN_CHAIR", "IN_PROGRESS"] }, startsAt: { gte: hoy.from } },
      ],
    },
    orderBy: [{ startsAt: "asc" }],
    take: EDU_INICIO_MAX_PROXIMAS,
    select: EDU_APPOINTMENT_SELECT,
  });
  return eduInicioProximaCita(
    citas.map((c) => eduAppointmentToRow(c, timeZone)),
    now,
  );
}

/**
 * El avance del estudiante que pregunta: la fila de Evaluación (una sola, la
 * suya, porque el alcance es «lo tuyo»). `null` = su cuenta no tiene ficha
 * de estudiante.
 *
 * 🔴 Solo para el alcance «lo tuyo»: con cualquier otro, la primera fila
 * sería la de otra persona.
 */
export async function getEduInicioMiAvance(
  ctx: EduClinicaContext,
  now: Date = new Date(),
): Promise<EduInicioAvance | null> {
  if (eduVisibility(ctx, "cases").kind !== "own") return null;
  const lista = await listEduEvaluacion(ctx, {}, now, {
    soloSemaforo: true,
    conRequisitos: true,
  });
  const fila = lista.rows[0];
  return fila ? eduInicioAvance(fila) : null;
}

export interface EduInicioAlumno {
  avance: EduInicioBloque<EduInicioAvance | null> | null;
  proxima: EduInicioBloque<EduAppointmentRow | null> | null;
}

export async function getEduInicioAlumno(
  ctx: EduClinicaContext,
  plan: Extract<EduInicioPlan, { rol: "alumno" }>,
  timeZone: string,
  now: Date = new Date(),
): Promise<EduInicioAlumno> {
  const [proxima, avance] = await Promise.all([
    bloque("próxima cita", plan.proxima, () => getEduInicioProximaCita(ctx, timeZone, now)),
    bloque("mi avance", plan.avance, () => getEduInicioMiAvance(ctx, now)),
  ]);
  return { avance, proxima };
}

// ═══════════════════════════════════════════════════════════════════════
// 3 · CAJA
// ═══════════════════════════════════════════════════════════════════════

/**
 * Los saldos que se pueden cobrar HOY: los de los pacientes que tienen cita
 * hoy y los de los cobros emitidos hoy. No es la cartera entera: esa vive en
 * Caja.
 *
 * El recorte es el de la pantalla de Caja (alcance «charges» y la sede
 * elegida arriba).
 */
export async function getEduInicioSaldos(
  ctx: EduClinicaContext,
  citasDeHoy: EduAppointmentRow[],
  timeZone: string,
  now: Date = new Date(),
): Promise<EduInicioSaldos> {
  const scope = eduVisibility(ctx, "charges");
  const hoy = eduDayRange(eduTodayISO(timeZone, now), timeZone, 1);
  if (eduScopeIsEmpty(scope) || !hoy) return eduInicioSaldos([], citasDeHoy, false);

  const conCita = Array.from(
    new Set(
      citasDeHoy
        .filter((c) => c.status !== "CANCELLED" && c.status !== "NO_SHOW")
        .map((c) => c.patientId),
    ),
  );
  const cobros = await prisma.eduCharge.findMany({
    where: {
      ...eduChargeScopeWhere({
        institutionId: ctx.institutionId,
        scope,
        campusIds: ctx.campusIds,
      }),
      status: { in: ["PENDING", "PARTIAL"] },
      balanceCents: { gt: 0 },
      OR: [{ chargedAt: { gte: hoy.from, lt: hoy.to } }, { patientId: { in: conCita } }],
    },
    orderBy: [{ chargedAt: "desc" }],
    take: EDU_INICIO_MAX_COBROS + 1,
    select: {
      patientId: true,
      balanceCents: true,
      patient: { select: { firstName: true, lastName: true, folio: true } },
      paymentPlans: { where: { status: "ACTIVO" }, take: 1, select: { id: true } },
    },
  });

  return eduInicioSaldos(
    cobros.slice(0, EDU_INICIO_MAX_COBROS).map((c) => ({
      patientId: c.patientId,
      patientName: nombreDe(c.patient),
      patientFolio: c.patient.folio,
      balanceCents: c.balanceCents,
      aMeses: c.paymentPlans.length > 0,
    })),
    citasDeHoy,
    cobros.length > EDU_INICIO_MAX_COBROS,
  );
}

export interface EduInicioCaja {
  llegadas: EduInicioBloque<EduInicioLlegadas> | null;
  saldos: EduInicioBloque<EduInicioSaldos> | null;
  turno: EduInicioBloque<EduCorte> | null;
}

/**
 * Los tres bloques de caja.
 *
 * `sedeCtx` es el contexto YA recortado a la sede elegida arriba (como la
 * Agenda y la Caja); `donde`, la sede del mostrador con la que se decide qué
 * turno es el de aquí (como el Corte).
 */
export async function getEduInicioCaja(
  sedeCtx: EduClinicaContext,
  plan: Extract<EduInicioPlan, { rol: "caja" }>,
  zonas: { agenda: string; instituto: string },
  donde: EduCampusForCharge,
  campusLabel: string | null,
  now: Date = new Date(),
): Promise<EduInicioCaja> {
  let citasDeHoy: EduAppointmentRow[] = [];
  const llegadas = await bloque("citas de hoy", plan.citas, async () => {
    citasDeHoy = (await listEduToday(sedeCtx, zonas.agenda, now)).rows;
    return eduInicioLlegadas(citasDeHoy, now);
  });
  // Los saldos van después a propósito: necesitan saber quién viene hoy.
  const [saldos, turno] = await Promise.all([
    bloque("por cobrar", plan.dinero, () =>
      getEduInicioSaldos(sedeCtx, citasDeHoy, zonas.agenda, now),
    ),
    bloque("turno de caja", plan.dinero, () =>
      getEduCorte(sedeCtx, zonas.instituto, now, {
        campusId: donde.campusId,
        campusLabel,
        bloqueo: donde.reason,
      }),
    ),
  ]);
  return { llegadas, saldos, turno };
}
