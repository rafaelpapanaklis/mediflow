// ¿Quién es el DOCTOR de una nota? — decisión de Rafael (28-nov-2026, caso White Smile):
// «La nota debe salir del doctor que atendió ese paciente, no de la persona que tenga la sesión abierta.»
//
// Vale para la NOTA DE EVOLUCIÓN (patient_documents) y para la CONSULTA (medical_records: «Iniciar
// consulta», «Nueva consulta»). Orden:
//   1. el doctor que se ELIGIÓ en el selector de la nota (validado: activo, de la clínica, que atiende);
//   2. el doctor de la CITA que viene en la dirección (?appointment=), si es de esta clínica y este paciente;
//   3. el doctor de la cita de HOY del paciente — si quien escribe tiene la suya, ésa; si no, la que está
//      en curso, luego la ya empezada más cercana y, al final, la próxima;
//   4. sin cita: quien escribe, si está en la AGENDA o es DOCTOR activo (rev2); si no, NADIE (hay que elegirlo).
//
// Quien escribe (la sesión) se guarda APARTE como «capturó»: el doctor de la nota ya no es la sesión.
//
// DOS REGLAS DISTINTAS (rev1, B1 — 28-nov-2026), las dos de src/lib/agenda/roles-que-atienden.ts:
//   · VALIDAR un doctorId (el elegido, el de la cita, la reasignación) = ATIENDE_WHERE: rol que atiende +
//     activo + de la clínica, SIN mirar «Aparece en la agenda» (como la factura). La casilla solo decide la
//     agenda: el dueño o el doctor que la tiene apagada sigue siendo doctor de sus notas y las firma.
//   · PROPONER por defecto sin cita = quien escribe SOLO si está en la agenda (RECIBE_CITAS_WHERE): la
//     ADMIN que captura y no atiende (agendaActive = false) no queda por defecto como doctora.
//
// clinicId SIEMPRE de la sesión. Toda consulta lo lleva y se corta antes si falta.

import type { PrismaClient } from "@prisma/client";
import { ATIENDE_WHERE, RECIBE_CITAS_WHERE } from "@/lib/agenda/roles-que-atienden";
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
 * La cita de hoy que manda (PURO). Solo citas con doctor y que no se cayeron. En este orden (rev1, m6):
 *   1. si quien escribe tiene SU cita hoy con el paciente, la suya (el Dr. A escribe a las 14:00 la nota
 *      de su cita de las 10:00: no se la lleva la Dra. B por tener la de las 17:00);
 *   2. la que está EN CURSO;
 *   3. la ya empezada (`startsAt ≤ ahora`) más cercana;
 *   4. la próxima.
 * Dentro de cada grupo, la más cercana a `ahora`.
 */
export function elegirCitaDeHoy(citas: CitaDeHoy[], ahora: Date, quienEscribe?: string | null): CitaDeHoy | null {
  const vivas = citas.filter((c) => c.doctorId && !CITA_CAIDA.has(c.status));
  if (vivas.length === 0) return null;
  const distancia = (c: CitaDeHoy) => Math.abs(c.startsAt.getTime() - ahora.getTime());
  const masCercana = (pool: CitaDeHoy[]) =>
    pool.slice().sort((a, b) => distancia(a) - distancia(b) || a.id.localeCompare(b.id))[0];
  const grupos = [
    quienEscribe ? vivas.filter((c) => c.doctorId === quienEscribe) : [],
    vivas.filter((c) => c.status === "IN_PROGRESS"),
    vivas.filter((c) => c.startsAt.getTime() <= ahora.getTime()),
    vivas,
  ];
  for (const g of grupos) if (g.length > 0) return masCercana(g);
  return null;
}

function exigir(nombre: string, valor: string): void {
  if (typeof valor !== "string" || valor.length === 0) {
    throw new Error(`doctor-de-la-nota: ${nombre} ausente — se corta antes de consultar`);
  }
}

/**
 * VALIDAR: ¿puede este id ser el doctor de una nota de esta clínica? Rol que atiende + activo + de la
 * clínica (ATIENDE_WHERE, como la factura), SIN exigir «Aparece en la agenda»: «Iniciar consulta» con el
 * doctor de una cita nunca da 400 porque luego le apagaran la casilla.
 */
export async function esDoctorQueAtiende(db: DoctorDb, clinicId: string, doctorId: unknown): Promise<boolean> {
  exigir("clinicId", clinicId);
  if (!esIdDeLaBase(doctorId)) return false;
  const u = await db.user.findFirst({ where: { id: doctorId, clinicId, ...ATIENDE_WHERE }, select: { id: true } });
  return Boolean(u);
}

/** ¿Está en la agenda (recibe citas)? */
export async function estaEnLaAgenda(db: DoctorDb, clinicId: string, userId: unknown): Promise<boolean> {
  exigir("clinicId", clinicId);
  if (!esIdDeLaBase(userId)) return false;
  const u = await db.user.findFirst({ where: { id: userId, clinicId, ...RECIBE_CITAS_WHERE }, select: { id: true } });
  return Boolean(u);
}

/**
 * Quien atiende (rol que atiende + activo + de la clínica) y cuya agenda está encendida, o cuyo rol está en
 * `rolesSinAgenda`. `false` si no atiende (o no es de la clínica, o está inactivo).
 */
async function atiendeCon(db: DoctorDb, clinicId: string, userId: unknown, rolesSinAgenda: readonly string[]): Promise<boolean> {
  exigir("clinicId", clinicId);
  if (!esIdDeLaBase(userId)) return false;
  const u = await db.user.findFirst({
    where: { id: userId, clinicId, ...ATIENDE_WHERE },
    select: { role: true, agendaActive: true },
  });
  if (!u) return false;
  return u.agendaActive === true || rolesSinAgenda.includes(String(u.role));
}

/**
 * PROPONER por defecto, sin cita: quien escribe si está en la agenda o si es DOCTOR activo aunque tenga la agenda
 * apagada (rev2, menor 2: el doctor que escribe lo suyo no nota cambio). La ADMIN o el SUPER_ADMIN fuera de la
 * agenda NO quedan por defecto (Katherine en White Smile; muchos dueños no atienden): se eligen a mano.
 */
export function seProponeSinCita(db: DoctorDb, clinicId: string, userId: unknown): Promise<boolean> {
  return atiendeCon(db, clinicId, userId, ["DOCTOR"]);
}

/**
 * ¿Firma AL INSTANTE la nota aclaratoria que escribe? Si está en la agenda o es DOCTOR o SUPER_ADMIN activo
 * (rev2, menor 1: el dueño fuera de agenda corrige el nombre equivocado de una nota vieja). Una ADMIN que no
 * atiende, no: su aclaración queda pendiente del doctor de la nota original. (El doctor de la original, aparte,
 * siempre firma: lo decide el servicio.)
 */
export function firmaAclaracionAlInstante(db: DoctorDb, clinicId: string, userId: unknown): Promise<boolean> {
  return atiendeCon(db, clinicId, userId, ["DOCTOR", "SUPER_ADMIN"]);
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
  const deHoy = elegirCitaDeHoy(citas, ahora, sesionUserId);
  if (deHoy?.doctorId && (await esDoctorQueAtiende(db, clinicId, deHoy.doctorId))) {
    return { ok: true, value: { doctorId: deHoy.doctorId, fuente: "cita-de-hoy", appointmentId: deHoy.id } };
  }

  // 4. Sin cita: quien escribe, si está en la AGENDA o es DOCTOR activo; si no, nadie (se elige en la nota).
  if (await seProponeSinCita(db, clinicId, sesionUserId)) {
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

/**
 * La lista del selector: quien RECIBE CITAS en la clínica (la misma lista que la Agenda) MÁS `ademas` —la
 * propia sesión y el doctor sugerido— si atienden aunque no estén en la agenda (rev1, B1): el dueño o el
 * doctor fuera de agenda se elige a sí mismo y firma lo suyo, y el doctor de la cita siempre sale.
 */
export async function doctoresDeLaNota(
  db: DoctorDb,
  clinicId: string,
  ademas: (string | null | undefined)[] = [],
): Promise<DoctorDeLaLista[]> {
  exigir("clinicId", clinicId);
  const select = { id: true, firstName: true, lastName: true, cedulaProfesional: true };
  const agenda = await db.user.findMany({
    where: { clinicId, ...RECIBE_CITAS_WHERE },
    select,
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    take: 200,
  });
  const faltan = [...new Set(ademas.filter((id): id is string => esIdDeLaBase(id)))].filter((id) => !agenda.some((u) => u.id === id));
  const extra = faltan.length
    ? await db.user.findMany({ where: { clinicId, id: { in: faltan }, ...ATIENDE_WHERE }, select, take: faltan.length })
    : [];
  const filas = [...agenda, ...extra].sort((a, b) =>
    `${a.firstName ?? ""} ${a.lastName ?? ""}`.localeCompare(`${b.firstName ?? ""} ${b.lastName ?? ""}`, "es"),
  );
  return filas.map((u) => ({
    id: u.id,
    nombre: `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || "—",
    tieneCedula: Boolean((u.cedulaProfesional ?? "").trim()),
  }));
}

/**
 * «Capturó: …» de una CONSULTA (medical_records.specialtyData), para el PDF, el expediente y la vista: el
 * nombre de quien la escribió si NO fue su doctor; `null` si la escribió él (o es de antes del cambio).
 */
export function capturoDeLaConsulta(specialtyData: unknown, doctorId: string | null | undefined): string | null {
  const spec = specialtyData && typeof specialtyData === "object" ? (specialtyData as Record<string, unknown>) : {};
  const id = typeof spec.capturadoPorId === "string" ? spec.capturadoPorId : "";
  if (!id || id === doctorId) return null;
  const nombre = typeof spec.capturadoPorNombre === "string" ? spec.capturadoPorNombre.trim() : "";
  return nombre || "—";
}

/** Nombre para «Capturó: …» (la sesión). */
export function nombreDe(u: { firstName?: string | null; lastName?: string | null } | null | undefined): string {
  return `${u?.firstName ?? ""} ${u?.lastName ?? ""}`.trim();
}

/**
 * ¿Quién puede hacer qué con una nota PENDIENTE (o borrador)?
 *  · firmar: SOLO el doctor de la nota (un ADMIN ya no firma el borrador de otro doctor);
 *  · editar: el doctor y quien la capturó. El administrador SOLO si `adminEdita` (la consulta de
 *    medical_records, como hasta hoy); en la nota de evolución NO (rev1, M6: antes solo editaba su autor);
 *  · reasignar el doctor: solo el dueño (SUPER_ADMIN), y solo mientras no esté firmada.
 * `capturoId` ausente (nota de antes de este cambio) = la capturó su doctor.
 */
export function permisosSobreLaNota(input: {
  sesionUserId: string;
  sesionRol: string;
  doctorId: string | null;
  capturoId: string | null | undefined;
  /** La consulta (medical_records) conserva que el ADMIN edite el borrador ajeno; la nota de evolución no. */
  adminEdita?: boolean;
}): { firmar: boolean; editar: boolean; reasignar: boolean } {
  const { sesionUserId, sesionRol, doctorId } = input;
  const capturo = input.capturoId || doctorId;
  const esDoctor = Boolean(doctorId) && doctorId === sesionUserId;
  const esAdmin = sesionRol === "ADMIN" || sesionRol === "SUPER_ADMIN";
  return {
    firmar: esDoctor,
    editar: esDoctor || capturo === sesionUserId || (input.adminEdita === true && esAdmin),
    reasignar: sesionRol === "SUPER_ADMIN",
  };
}
