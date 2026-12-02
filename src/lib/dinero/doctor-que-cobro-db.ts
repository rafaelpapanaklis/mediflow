// «Doctor que cobró» (ws1-t11) — la parte con base de datos. Las reglas puras, en ./doctor-que-cobro.ts.
// El SQL: sql/payment-doctor-que-cobro.sql (lo pega Rafael; la terminal nunca lo aplica).
//
// La columna `payments."doctorId"` NO va en schema.prisma a propósito (como «Paga otra persona»,
// lib/invoices/pagadores-db.ts): con la columna declarada y el SQL sin pegar, cualquier lectura de Payment
// tiraría P2022 en toda la app; y además así ningún `include: { payments: true }` —portal, recibos, PDF—
// puede devolverla por accidente (regla 5: el paciente nunca la ve). Va por SQL crudo detrás de una sonda.
// Sin el SQL:
//   · `estadoDoctorQueCobro()` dice `activo: false` y el selector no se pinta;
//   · los cobros se registran exactamente como hoy (sin doctor), y Caja sale como hoy.
//
// clinicId SIEMPRE de la sesión; Payment no tiene clinicId: el tenant va por invoices."clinicId".
// Sin "server-only" a propósito: las pruebas lo cargan con tsx.

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { RECIBE_CITAS_WHERE } from "@/lib/agenda/roles-que-atienden";
import { hoyEnZona, inicioDelDiaEnZona } from "@/lib/inventory/fecha-calendario";
import { diaSiguiente } from "@/lib/invoices/doctor-de-factura";
import { nombreDeProfesional } from "@/lib/nombre-profesional";
import {
  doctorEfectivoDelPago,
  elegirDoctorPorDefecto,
  hayQueGuardarElDefecto,
  leerDoctorCobroDelCuerpo,
  llevaDoctor,
  METODOS_SIN_DOCTOR,
  MENSAJE_DOCTOR_INVALIDO,
  motivoParaNoCambiar,
  valorParaGuardar,
  type DoctorPropuesto,
} from "./doctor-que-cobro";

type Tx = Prisma.TransactionClient;
type Db = typeof prisma | Tx;

function exigirClinica(clinicId: string): void {
  if (!clinicId) throw new Error("doctor-que-cobro: falta clinicId — se corta antes de consultar");
}

// ── Sonda ──────────────────────────────────────────────────────────────────

let sonda: { activo: boolean; at: number } | null = null;
const TTL_MS = 60_000;

/** ¿Está pegado sql/payment-doctor-que-cobro.sql? Un «sí» se recuerda; un «no», 60 s. Nunca lanza. */
export async function estadoDoctorQueCobro(db: Db = prisma): Promise<{ activo: boolean }> {
  const t = Date.now();
  if (sonda && (sonda.activo || t - sonda.at < TTL_MS)) return { activo: sonda.activo };
  try {
    const filas = await db.$queryRaw<{ n: bigint | number }[]>`
      SELECT COUNT(*) AS n FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'payments' AND column_name = 'doctorId'`;
    const activo = Number(filas?.[0]?.n ?? 0) === 1;
    sonda = { activo, at: t };
    return { activo };
  } catch (e) {
    console.warn("[doctor-que-cobro] no se pudo comprobar el SQL:", (e as Error)?.message ?? e);
    return { activo: false };
  }
}

/** Solo para pruebas. */
export function _olvidarSondaDoctorQueCobro(): void {
  sonda = null;
}

// ── La lista y los nombres ─────────────────────────────────────────────────

export interface DoctorDeLaLista {
  id: string;
  nombre: string;
}

/** Quien puede ser el «doctor que cobró»: activo, de la clínica y que recibe citas (como la nota del doctor). */
export async function doctoresQueCobran(clinicId: string, db: Db = prisma): Promise<DoctorDeLaLista[]> {
  exigirClinica(clinicId);
  const filas = await db.user.findMany({
    where: { clinicId, ...RECIBE_CITAS_WHERE },
    select: { id: true, firstName: true, lastName: true },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    take: 200,
  });
  return filas.map((u) => ({ id: u.id, nombre: nombreDeProfesional(u) || "—" }));
}

/** Nombres de usuarios de ESTA clínica (activos o no: un pago viejo conserva el nombre de quien cobró). */
export async function nombresDeUsuarios(clinicId: string, ids: Iterable<string | null | undefined>, db: Db = prisma): Promise<Map<string, string>> {
  exigirClinica(clinicId);
  const lista = Array.from(new Set(Array.from(ids).filter((x): x is string => !!x)));
  const out = new Map<string, string>();
  if (lista.length === 0) return out;
  const filas = await db.user.findMany({ where: { id: { in: lista }, clinicId }, select: { id: true, firstName: true, lastName: true } });
  for (const u of filas) out.set(u.id, nombreDeProfesional(u) || "—");
  return out;
}

/** ¿Este id puede ser el doctor que cobró en esta clínica? */
export async function esDoctorQueCobra(clinicId: string, doctorId: string, db: Db = prisma): Promise<boolean> {
  exigirClinica(clinicId);
  const u = await db.user.findFirst({ where: { id: doctorId, clinicId, ...RECIBE_CITAS_WHERE }, select: { id: true } });
  return Boolean(u);
}

// ── El doctor por defecto ──────────────────────────────────────────────────

/** Los doctores de las citas de HOY del paciente (sin canceladas ni faltas), en la zona de la clínica. */
async function doctoresDeHoy(clinicId: string, patientId: string, timezone: string | null | undefined, ahora: Date, db: Db): Promise<string[]> {
  const hoy = hoyEnZona(timezone, ahora);
  const desde = inicioDelDiaEnZona(hoy, timezone);
  const hasta = inicioDelDiaEnZona(diaSiguiente(hoy), timezone);
  if (!desde || !hasta) return [];
  const citas = await db.appointment.findMany({
    where: { clinicId, patientId, startsAt: { gte: desde, lt: hasta }, status: { notIn: ["CANCELLED", "NO_SHOW"] } },
    select: { doctorId: true },
    take: 20,
  });
  return citas.map((c) => c.doctorId).filter((d): d is string => !!d);
}

/**
 * El doctor por defecto de un cobro, la MISMA regla que Caja (arreglos 1, m1): el de la cita de la factura →
 * el de la factura → el de la cita de hoy del paciente → nadie. Solo propone a quien está en la lista (recibe
 * citas): lo que se enseña es lo que el servidor aceptaría.
 */
export async function doctorSugeridoDelCobro(
  args: { clinicId: string; citaDoctorId?: string | null; facturaDoctorId?: string | null; patientId?: string | null; timezone?: string | null; ahora?: Date },
  db: Db = prisma,
): Promise<DoctorPropuesto> {
  exigirClinica(args.clinicId);
  const hoy = args.patientId ? await doctoresDeHoy(args.clinicId, args.patientId, args.timezone, args.ahora ?? new Date(), db) : [];
  const candidatos = Array.from(new Set([args.citaDoctorId ?? null, args.facturaDoctorId ?? null, ...hoy].filter((x): x is string => !!x)));
  if (candidatos.length === 0) return { doctorId: null, origen: null };
  const validos = await db.user.findMany({ where: { id: { in: candidatos }, clinicId: args.clinicId, ...RECIBE_CITAS_WHERE }, select: { id: true } });
  return elegirDoctorPorDefecto({ citaDoctorId: args.citaDoctorId, facturaDoctorId: args.facturaDoctorId, doctoresDeHoy: hoy, validos: new Set(validos.map((v) => v.id)) });
}

/** Lo que la factura aporta a la regla: el doctor de su cita, el suyo y su paciente (acotado a la clínica). */
async function pistasDeFactura(clinicId: string, invoiceId: string, db: Db) {
  const f = await db.invoice.findFirst({
    where: { id: invoiceId, clinicId },
    select: { doctorId: true, patientId: true, appointment: { select: { doctorId: true } } },
  });
  return { citaDoctorId: f?.appointment?.doctorId ?? null, facturaDoctorId: f?.doctorId ?? null, patientId: f?.patientId ?? null };
}

/**
 * El sugerido de una factura con su nombre, para quien cobra SIN selector y tiene que decirlo (Sabina, m5).
 * `activo: false` sin el SQL. Nunca lanza: si algo falla, `activo: false` (el cobro sigue como siempre).
 */
export async function sugeridoDeFactura(
  args: { clinicId: string; invoiceId: string; timezone?: string | null },
  db: Db = prisma,
): Promise<{ activo: boolean; doctorId: string | null; nombre: string | null; origen: DoctorPropuesto["origen"] }> {
  const nada = { activo: false, doctorId: null, nombre: null, origen: null };
  try {
    exigirClinica(args.clinicId);
    if (!(await estadoDoctorQueCobro(db)).activo) return nada;
    const pistas = await pistasDeFactura(args.clinicId, args.invoiceId, db);
    const s = await doctorSugeridoDelCobro({ clinicId: args.clinicId, ...pistas, timezone: args.timezone }, db);
    const nombre = s.doctorId ? (await nombresDeUsuarios(args.clinicId, [s.doctorId], db)).get(s.doctorId) ?? null : null;
    return { activo: true, doctorId: s.doctorId, nombre, origen: s.origen };
  } catch (e) {
    console.warn("[doctor-que-cobro] no se pudo sugerir el doctor:", (e as Error)?.message ?? e);
    return nada;
  }
}

// ── Lo que se guarda al cobrar ─────────────────────────────────────────────

/**
 * El doctor ya resuelto de un cobro. El resultado `doctor: null` = no hay nada que decir ni guardar (sin SQL,
 * o el defecto no encontró a nadie). `doctorId: null` = «Sin asignar» ELEGIDO a mano (se guarda como "").
 * `guardar: false` = el defecto coincide con lo que Caja ya calcula sola (NULL sigue a esa regla): se cuenta
 * en Movimientos pero no se escribe.
 */
export interface DoctorDelCobro {
  doctorId: string | null;
  nombre: string | null;
  guardar: boolean;
}

export type ResultadoDoctorDelCobro =
  | { ok: true; doctor: DoctorDelCobro | null }
  | { ok: false; error: string; status: number };

/**
 * Resuelve el `doctorCobroId` del cuerpo de un cobro ANTES de la transacción:
 *   · sin el SQL pegado → no se guarda nada (el cobro sigue como hoy), aunque venga un id;
 *   · `null`/"" → «Sin asignar»;
 *   · un id → tiene que estar en la lista (misma clínica, activo, recibe citas); si no, 400;
 *   · ausente → el defecto (cita de la factura → factura → cita de hoy → nadie); se escribe SOLO si Caja no lo
 *     calcularía sola (salió de la cita de hoy): si no, NULL (arreglos 1, m1).
 * Con `invoiceId` se leen la cita y el doctor de la factura; sin él (la factura nace después), las pistas.
 */
export async function resolverDoctorDelCobro(
  args: {
    clinicId: string;
    pedido: unknown;
    invoiceId?: string | null;
    citaDoctorId?: string | null;
    facturaDoctorId?: string | null;
    patientId?: string | null;
    timezone?: string | null;
  },
  db: Db = prisma,
): Promise<ResultadoDoctorDelCobro> {
  exigirClinica(args.clinicId);
  const pedido = leerDoctorCobroDelCuerpo(args.pedido);
  if (pedido.error) return { ok: false, error: pedido.error, status: 400 };
  const { activo } = await estadoDoctorQueCobro(db);
  if (!activo) return { ok: true, doctor: null };

  let doctorId: string | null;
  let guardar = true;
  if (!pedido.omitido) {
    doctorId = pedido.doctorId;
    if (!doctorId) return { ok: true, doctor: { doctorId: null, nombre: null, guardar: true } };
    if (!(await esDoctorQueCobra(args.clinicId, doctorId, db))) {
      return { ok: false, error: MENSAJE_DOCTOR_INVALIDO, status: 400 };
    }
  } else {
    const pistas = args.invoiceId
      ? await pistasDeFactura(args.clinicId, args.invoiceId, db)
      : { citaDoctorId: args.citaDoctorId ?? null, facturaDoctorId: args.facturaDoctorId ?? null, patientId: args.patientId ?? null };
    doctorId = (await doctorSugeridoDelCobro({ clinicId: args.clinicId, ...pistas, patientId: pistas.patientId ?? args.patientId ?? null, timezone: args.timezone }, db)).doctorId;
    guardar = hayQueGuardarElDefecto({ sugeridoId: doctorId, citaDoctorId: pistas.citaDoctorId, facturaDoctorId: pistas.facturaDoctorId });
  }
  if (!doctorId) return { ok: true, doctor: null };
  const nombres = await nombresDeUsuarios(args.clinicId, [doctorId], db);
  return { ok: true, doctor: { doctorId, nombre: nombres.get(doctorId) ?? "—", guardar } };
}

/**
 * Escribe el doctor en los pagos recién creados, en la MISMA transacción del cobro. Solo con un doctor ya
 * resuelto por `resolverDoctorDelCobro` (que solo lo da con el SQL pegado). Acotado a la clínica por la
 * factura: un id de pago ajeno no se toca. Los reembolsos/traspasos nunca llevan doctor.
 */
export async function guardarDoctorDePagos(
  tx: Db,
  args: { clinicId: string; paymentIds: ReadonlyArray<string | null | undefined>; doctor: DoctorDelCobro | null },
): Promise<void> {
  exigirClinica(args.clinicId);
  const ids = Array.from(new Set(args.paymentIds.filter((x): x is string => !!x)));
  if (!args.doctor || !args.doctor.guardar || ids.length === 0) return;
  await tx.$executeRaw`
    UPDATE payments AS p SET "doctorId" = ${valorParaGuardar(args.doctor.doctorId)}
      FROM invoices AS i
     WHERE p.id IN (${Prisma.join(ids)})
       AND i.id = p."invoiceId" AND i."clinicId" = ${args.clinicId}
       AND p.method NOT IN (${Prisma.join([...METODOS_SIN_DOCTOR])})`;
}

/** El doctor GUARDADO de cada pago (sin el SQL, mapa vacío). Acotado a la clínica. */
export async function leerDoctoresDePagos(clinicId: string, paymentIds: ReadonlyArray<string>, db: Db = prisma): Promise<Map<string, string | null>> {
  exigirClinica(clinicId);
  const out = new Map<string, string | null>();
  const ids = Array.from(new Set(paymentIds.filter(Boolean)));
  if (ids.length === 0) return out;
  const { activo } = await estadoDoctorQueCobro(db);
  if (!activo) return out;
  const filas = await db.$queryRaw<{ id: string; doctorId: string | null }[]>`
    SELECT p.id, p."doctorId" FROM payments AS p
      JOIN invoices AS i ON i.id = p."invoiceId"
     WHERE i."clinicId" = ${clinicId} AND p.id IN (${Prisma.join(ids)})`;
  for (const f of filas) out.set(f.id, f.doctorId ?? null);
  return out;
}

// ── Lo que ve el panel en una factura ──────────────────────────────────────

export interface CobroDeLaFactura {
  doctorId: string | null;
  nombre: string | null;
  /** true = se eligió en el pago; false = cae a la cita/factura (pagos de antes, automáticos). */
  guardado: boolean;
}

export interface DoctorQueCobroDeFactura {
  activo: boolean;
  doctores: DoctorDeLaLista[];
  sugerido: DoctorPropuesto;
  porPago: Record<string, CobroDeLaFactura>;
  puedeCambiar: boolean;
  cancelada: boolean;
}

/** Todo lo que el panel necesita de una factura: lista, sugerido y quién cobró cada pago. */
export async function doctorQueCobroDeFactura(
  args: { clinicId: string; invoiceId: string; timezone?: string | null; puedeCambiar: boolean },
  db: Db = prisma,
): Promise<DoctorQueCobroDeFactura | null> {
  exigirClinica(args.clinicId);
  const f = await db.invoice.findFirst({
    where: { id: args.invoiceId, clinicId: args.clinicId },
    select: {
      doctorId: true, patientId: true, status: true,
      appointment: { select: { doctorId: true } },
      payments: { select: { id: true, method: true }, orderBy: { paidAt: "asc" } },
    },
  });
  if (!f) return null;
  const { activo } = await estadoDoctorQueCobro(db);
  if (!activo) return { activo: false, doctores: [], sugerido: { doctorId: null, origen: null }, porPago: {}, puedeCambiar: false, cancelada: f.status === "CANCELLED" };
  const doctores = await doctoresQueCobran(args.clinicId, db);
  const sugerido = await doctorSugeridoDelCobro({ clinicId: args.clinicId, citaDoctorId: f.appointment?.doctorId ?? null, facturaDoctorId: f.doctorId, patientId: f.patientId, timezone: args.timezone }, db);
  const guardados = await leerDoctoresDePagos(args.clinicId, f.payments.map((p) => p.id), db);
  const efectivos = new Map<string, { doctorId: string | null; guardado: boolean }>();
  for (const p of f.payments) {
    if (!llevaDoctor(p.method)) continue;
    efectivos.set(p.id, doctorEfectivoDelPago({ pagoDoctorId: guardados.get(p.id) ?? null, citaDoctorId: f.appointment?.doctorId ?? null, facturaDoctorId: f.doctorId }));
  }
  const nombres = await nombresDeUsuarios(args.clinicId, Array.from(efectivos.values()).map((e) => e.doctorId), db);
  const porPago: Record<string, CobroDeLaFactura> = {};
  for (const [id, e] of efectivos) porPago[id] = { doctorId: e.doctorId, nombre: e.doctorId ? nombres.get(e.doctorId) ?? null : null, guardado: e.guardado };
  return { activo: true, doctores, sugerido, porPago, puedeCambiar: args.puedeCambiar && f.status !== "CANCELLED", cancelada: f.status === "CANCELLED" };
}

// ── Cambiar el doctor de un pago ya registrado ─────────────────────────────

export type ResultadoCambioDeDoctor =
  | {
      ok: true;
      cambio: boolean;
      patientId: string | null;
      invoiceNumber: string;
      monto: number;
      paidAt: Date;
      antes: { doctorId: string | null; nombre: string | null };
      despues: { doctorId: string | null; nombre: string | null };
    }
  | { ok: false; error: string; status: number };

/**
 * Cambia SOLO la atribución de un pago (no toca dinero, ni la factura, ni la caja): vale con la factura pagada
 * o la caja cerrada; en una factura cancelada, un reembolso o un saldo a favor aplicado, no. El permiso lo
 * comprueba la ruta.
 *
 * Arreglos 1, m7: lectura y escritura en UNA transacción con el pago bloqueado (`FOR UPDATE`). Dos personas
 * que cambian el mismo pago a la vez se ordenan: Movimientos cuenta «A → B» y luego «B → C», nunca dos «A → …».
 */
export async function cambiarDoctorDelPago(
  args: { clinicId: string; invoiceId: string; paymentId: string; pedido: unknown },
  db: Db = prisma,
): Promise<ResultadoCambioDeDoctor> {
  exigirClinica(args.clinicId);
  const pedido = leerDoctorCobroDelCuerpo(args.pedido);
  if (pedido.error) return { ok: false, error: pedido.error, status: 400 };
  if (pedido.omitido) return { ok: false, error: "Elige el doctor que cobró (o «Sin asignar»).", status: 400 };
  const { activo } = await estadoDoctorQueCobro(db);
  if (!activo) return { ok: false, error: "Falta aplicar sql/payment-doctor-que-cobro.sql: todavía no se puede guardar el doctor de un pago.", status: 409 };
  // Validar al doctor es una lectura que no depende del pago: va antes, fuera del candado.
  if (pedido.doctorId && !(await esDoctorQueCobra(args.clinicId, pedido.doctorId, db))) {
    return { ok: false, error: MENSAJE_DOCTOR_INVALIDO, status: 400 };
  }
  const enTx = (tx: Db) => cambiarEnTx(tx, args, pedido.doctorId);
  const conTx = db as typeof prisma;
  return typeof conTx.$transaction === "function"
    ? conTx.$transaction((tx) => enTx(tx), { timeout: 15_000, maxWait: 5_000 })
    : enTx(db);
}

async function cambiarEnTx(
  tx: Db,
  args: { clinicId: string; invoiceId: string; paymentId: string },
  despuesId: string | null,
): Promise<ResultadoCambioDeDoctor> {
  const f = await tx.invoice.findFirst({
    where: { id: args.invoiceId, clinicId: args.clinicId },
    select: { id: true, invoiceNumber: true, status: true, patientId: true, doctorId: true, appointment: { select: { doctorId: true } } },
  });
  if (!f) return { ok: false, error: "Factura no encontrada", status: 404 };
  // El candado: el pago, y solo si es de ESTA factura (que ya está acotada a la clínica).
  const bloqueado = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM payments WHERE id = ${args.paymentId} AND "invoiceId" = ${f.id} FOR UPDATE`;
  if (bloqueado.length === 0) return { ok: false, error: "Pago no encontrado", status: 404 };
  const pago = await tx.payment.findFirst({ where: { id: args.paymentId, invoiceId: f.id }, select: { id: true, amount: true, method: true, paidAt: true } });
  if (!pago) return { ok: false, error: "Pago no encontrado", status: 404 };
  const no = motivoParaNoCambiar({ estadoFactura: String(f.status), metodo: pago.method });
  if (no) return { ok: false, error: no, status: 400 };

  // Leído BAJO el candado: lo que había justo antes de este cambio.
  const guardado = (await leerDoctoresDePagos(args.clinicId, [pago.id], tx)).get(pago.id) ?? null;
  const antesId = doctorEfectivoDelPago({ pagoDoctorId: guardado, citaDoctorId: f.appointment?.doctorId ?? null, facturaDoctorId: f.doctorId }).doctorId;
  const nombres = await nombresDeUsuarios(args.clinicId, [antesId, despuesId], tx);
  const base = {
    ok: true as const,
    patientId: f.patientId,
    invoiceNumber: f.invoiceNumber,
    monto: pago.amount,
    paidAt: pago.paidAt,
    antes: { doctorId: antesId, nombre: antesId ? nombres.get(antesId) ?? null : null },
    despues: { doctorId: despuesId, nombre: despuesId ? nombres.get(despuesId) ?? null : null },
  };
  // Ya estaba elegido así en el pago: nada que guardar ni que contar.
  if (guardado === valorParaGuardar(despuesId)) return { ...base, cambio: false };

  // «Sin asignar» elegido a mano se guarda como "" (SIN_ASIGNAR_ELEGIDO): NULL es «nunca se eligió» y
  // volvería a caer al doctor de la factura.
  await tx.$executeRaw`
    UPDATE payments AS p SET "doctorId" = ${valorParaGuardar(despuesId)}
      FROM invoices AS i
     WHERE p.id = ${pago.id} AND i.id = p."invoiceId" AND i."clinicId" = ${args.clinicId} AND i.status <> 'CANCELLED'`;
  return { ...base, cambio: antesId !== despuesId };
}
