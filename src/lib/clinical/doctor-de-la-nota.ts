// ¿Quién es el DOCTOR de una nota? — decisión de Rafael (28-nov-2026, caso White Smile):
// «La nota debe salir del doctor que atendió ese paciente, no de la persona que tenga la sesión abierta.»
//
// Vale para la NOTA DE EVOLUCIÓN (patient_documents) y para la CONSULTA (medical_records: «Iniciar
// consulta», «Nueva consulta»). Orden:
//   1. el doctor que se ELIGIÓ en el selector de la nota (validado: activo, de la clínica, que atiende);
//   2. el doctor de la CITA que viene en la dirección (?appointment=), si es de esta clínica y este paciente;
//   3. el doctor de la cita de HOY del paciente — si hay varias con doctores distintos, la que está en
//      curso y, si no, la más cercana a la hora actual;
//   4. sin cita: quien escribe, si él mismo atiende citas; si no, NADIE (hay que elegirlo).
//
// Quien escribe (la sesión) se guarda APARTE como «capturó»: el doctor de la nota ya no es la sesión.
// «Atender» es la regla única de src/lib/agenda/roles-que-atienden.ts: rol que atiende y cuenta activa
// (ADMIN y SUPER_ADMIN también: en White Smile ningún dentista tiene rol DOCTOR).
//
// clinicId SIEMPRE de la sesión. Toda consulta lo lleva y se corta antes si falta.

import type { PrismaClient } from "@prisma/client";
import { RECIBE_CITAS_WHERE } from "@/lib/agenda/roles-que-atienden";
import { calendarDayRangeUtc, todayInTz } from "@/lib/agenda/time-utils";
import { esIdDeLaBase } from "@/lib/validation/id";

export type DoctorDb = Pick<PrismaClient, "appointment" | "user">;

/** De dónde salió el doctor: lo enseña la nota («Doctor de la cita de hoy»). */
export type FuenteDelDoctor = "elegido" | "cita" | "cita-de-hoy" | "quien-escribe" | "ninguno";

export interface DoctorDeLaNota {
  doctorId: string | null;
  fuente: FuenteDelDoctor;
  /** La cita de la que salió (para ligar la consulta a ella). */
  appointmentId: string | null;
}

/** Estados de una cita que NO cuentan como «atendió hoy». */
const CITA_CAIDA = new Set(["CANCELLED", "NO_SHOW"]);

export interface CitaDeHoy {
  id: string;
  doctorId: string | null;
  startsAt: Date;
  status: string;
}

/**
 * La cita de hoy que manda (PURO): primero la que está EN CURSO, si no la más cercana a `ahora`. Solo citas
 * con doctor y que no se cayeron. Con varias en curso, la que empezó más cerca de ahora.
 */
export function elegirCitaDeHoy(citas: CitaDeHoy[], ahora: Date): CitaDeHoy | null {
  const vivas = citas.filter((c) => c.doctorId && !CITA_CAIDA.has(c.status));
  if (vivas.length === 0) return null;
  const distancia = (c: CitaDeHoy) => Math.abs(c.startsAt.getTime() - ahora.getTime());
  const enCurso = vivas.filter((c) => c.status === "IN_PROGRESS");
  const pool = enCurso.length > 0 ? enCurso : vivas;
  return pool.slice().sort((a, b) => distancia(a) - distancia(b) || a.id.localeCompare(b.id))[0];
}

function exigir(nombre: string, valor: string): void {
  if (typeof valor !== "string" || valor.length === 0) {
    throw new Error(`doctor-de-la-nota: ${nombre} ausente — se corta antes de consultar`);
  }
}

/**
 * ¿Este id es de alguien que ATIENDE en esta clínica? La MISMA regla que la lista
 * del selector (activo, rol que atiende y «Aparece en la agenda»): un ADMIN que no
 * recibe citas ni sale en la lista ni se acepta, ni queda por defecto como doctor.
 */
export async function esDoctorQueAtiende(db: DoctorDb, clinicId: string, doctorId: unknown): Promise<boolean> {
  exigir("clinicId", clinicId);
  if (!esIdDeLaBase(doctorId)) return false;
  const u = await db.user.findFirst({ where: { id: doctorId, clinicId, ...RECIBE_CITAS_WHERE }, select: { id: true } });
  return Boolean(u);
}

export type ResultadoDoctor =
  | { ok: true; value: DoctorDeLaNota }
  /** El `doctorId` que se pidió no es válido (basura, de otra clínica, inactivo o no atiende). */
  | { ok: false; code: "DOCTOR_INVALIDO" };

/**
 * Resuelve el doctor de una nota nueva. `doctorIdPedido` (el selector) manda; si viene y no vale, es un
 * error (400), nunca se cambia en silencio por otro.
 */
export async function resolverDoctorDeLaNota(
  db: DoctorDb,
  input: {
    clinicId: string;
    patientId: string;
    sesionUserId: string;
    timezone: string;
    ahora: Date;
    appointmentId?: unknown;
    doctorIdPedido?: unknown;
  },
): Promise<ResultadoDoctor> {
  const { clinicId, patientId, sesionUserId, timezone, ahora } = input;
  exigir("clinicId", clinicId);
  exigir("patientId", patientId);
  exigir("sesionUserId", sesionUserId);

  const pedido = input.doctorIdPedido;
  if (pedido !== undefined && pedido !== null && pedido !== "") {
    if (!(await esDoctorQueAtiende(db, clinicId, pedido))) return { ok: false, code: "DOCTOR_INVALIDO" };
    const cita = esIdDeLaBase(input.appointmentId) ? input.appointmentId : null;
    return { ok: true, value: { doctorId: pedido as string, fuente: "elegido", appointmentId: cita } };
  }

  // 2. La cita de la dirección: de esta clínica y de este paciente, o no cuenta.
  if (esIdDeLaBase(input.appointmentId)) {
    const cita = await db.appointment.findFirst({
      where: { id: input.appointmentId, clinicId, patientId },
      select: { id: true, doctorId: true, status: true },
    });
    if (cita?.doctorId && !CITA_CAIDA.has(cita.status) && (await esDoctorQueAtiende(db, clinicId, cita.doctorId))) {
      return { ok: true, value: { doctorId: cita.doctorId, fuente: "cita", appointmentId: cita.id } };
    }
  }

  // 3. La cita de HOY del paciente (día natural en la zona de la clínica).
  const dia = calendarDayRangeUtc(todayInTz(timezone), timezone);
  const citas = await db.appointment.findMany({
    where: { clinicId, patientId, startsAt: { gte: dia.startUtc, lt: dia.endUtc } },
    select: { id: true, doctorId: true, startsAt: true, status: true },
    take: 20,
  });
  const deHoy = elegirCitaDeHoy(citas, ahora);
  if (deHoy?.doctorId && (await esDoctorQueAtiende(db, clinicId, deHoy.doctorId))) {
    return { ok: true, value: { doctorId: deHoy.doctorId, fuente: "cita-de-hoy", appointmentId: deHoy.id } };
  }

  // 4. Sin cita: quien escribe, si atiende; si no, nadie (se elige en la nota).
  if (await esDoctorQueAtiende(db, clinicId, sesionUserId)) {
    return { ok: true, value: { doctorId: sesionUserId, fuente: "quien-escribe", appointmentId: null } };
  }
  return { ok: true, value: { doctorId: null, fuente: "ninguno", appointmentId: null } };
}

export interface DoctorDeLaLista {
  id: string;
  nombre: string;
  /** Sin cédula no se le prohíbe nada; la nota avisa (datos faltantes). */
  tieneCedula: boolean;
}

/** La lista del selector: quien RECIBE CITAS en la clínica (la misma lista que la Agenda). */
export async function doctoresDeLaNota(db: DoctorDb, clinicId: string): Promise<DoctorDeLaLista[]> {
  exigir("clinicId", clinicId);
  const filas = await db.user.findMany({
    where: { clinicId, ...RECIBE_CITAS_WHERE },
    select: { id: true, firstName: true, lastName: true, cedulaProfesional: true },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    take: 200,
  });
  return filas.map((u) => ({
    id: u.id,
    nombre: `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || "—",
    tieneCedula: Boolean((u.cedulaProfesional ?? "").trim()),
  }));
}

/** Nombre para «Capturó: …» (la sesión). */
export function nombreDe(u: { firstName?: string | null; lastName?: string | null } | null | undefined): string {
  return `${u?.firstName ?? ""} ${u?.lastName ?? ""}`.trim();
}

/**
 * ¿Quién puede hacer qué con una nota PENDIENTE (o borrador)?
 *  · firmar: SOLO el doctor de la nota (un ADMIN ya no firma el borrador de otro doctor);
 *  · editar: el doctor, quien la capturó y —como hasta hoy— el administrador de la clínica;
 *  · reasignar el doctor: solo el dueño (SUPER_ADMIN), y solo mientras no esté firmada.
 * `capturoId` ausente (nota de antes de este cambio) = la capturó su doctor.
 */
export function permisosSobreLaNota(input: {
  sesionUserId: string;
  sesionRol: string;
  doctorId: string | null;
  capturoId: string | null | undefined;
}): { firmar: boolean; editar: boolean; reasignar: boolean } {
  const { sesionUserId, sesionRol, doctorId } = input;
  const capturo = input.capturoId || doctorId;
  const esDoctor = Boolean(doctorId) && doctorId === sesionUserId;
  const esAdmin = sesionRol === "ADMIN" || sesionRol === "SUPER_ADMIN";
  return {
    firmar: esDoctor,
    editar: esDoctor || capturo === sesionUserId || esAdmin,
    reasignar: sesionRol === "SUPER_ADMIN",
  };
}
