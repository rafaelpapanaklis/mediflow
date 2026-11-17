import "server-only";
import { prisma } from "@/lib/prisma";
import { isMissingColumnError } from "@/lib/barber/db-errors";
import { normalizarConfigBarberWeb, normalizarTelefono } from "@/lib/barber/landing";
import { sumMoneyBy } from "@/lib/barber/money";
import type { Prisma, PrismaClient } from "@prisma/client";
import { mxTenDigits } from "@/lib/phone-mx";
import { barberiaAlCorriente } from "@/lib/barber/cobros";
import { getBarberPlan } from "@/lib/barber/plans";
import { canTransition } from "@/lib/barber/types";
// De T1 (agenda del panel): reconoce el rechazo de la constraint EXCLUDE
// barber_appt_no_overlap (SQLSTATE 23P01) de sql/barber_agenda.sql.
import { isBarberOverlapError } from "@/lib/barber/agenda";
import {
  BARBER_BUSY_STATUSES,
  BARBER_MAX_DAYS_AHEAD,
  BARBER_MAX_OPEN_PER_PHONE,
  BARBER_PUBLIC_NEW_PHONE_DAILY_CAP,
  newPhoneDailyCapApplies,
  BARBER_MIN_LEAD_MIN,
  advisoryLockKey,
  addIsoDays,
  bookingRejectedText,
  cleanBarberClientName,
  realMxPhone,
  sameTypedName,
  shouldConfirmOnBooking,
  barberNowMinutes,
  barberTodayISO,
  barberTzLocalToUtc,
  computeFreeBarbersForDay,
  isValidIsoDate,
  isoDaysBetween,
  parseHhMm,
  pickLeastBusy,
  pickPublicShop,
  shortReference,
  toPublicSlots,
  type AvailabilityData,
  type BarberSlotDTO,
  type PublicBarbershopDTO,
  type BusyInterval,
} from "@/lib/barber/booking-core";
import { barberiaTieneWhatsApp } from "@/lib/barber/wa-conectado";
// Qué es una «solicitud»: PENDIENTE con origen web (PUBLIC) o bot (WHATSAPP).
// Mismo criterio que los recordatorios y el «CONFIRMAR» del cliente.
import { BARBER_REQUEST_SOURCES } from "@/lib/barber/whatsapp-core";
// Cupones (ws6-t1 regalo, idea 16): se apartan al reservar.
import { BarberCajaError } from "@/lib/barber/commissions";
import { COUPON_MESSAGES, normalizeCouponCode } from "@/lib/barber/cupones-core";
import { couponsReady, reserveCouponForBookingTx } from "@/lib/barber/cupones-tx";

/**
 * El núcleo PURO (parámetros del embudo, zona horaria, rejilla de huecos,
 * clave del candado) vive en ./booking-core y se re-exporta desde aquí: los
 * consumidores siguen importando de "@/lib/barber/booking" y las pruebas
 * pueden cargar el núcleo sin arrastrar prisma.
 */
export * from "@/lib/barber/booking-core";

/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — motor de la RESERVA PÚBLICA (/b/[slug]/reservar).
   ═══════════════════════════════════════════════════════════════════════

   El ángulo del producto: el cliente reserva SIN cuenta, SIN contraseña y
   SIN instalar nada, y el cliente es de la barbería (no de un marketplace).
   Todo lo que hay aquí sirve a eso.

   REGLAS QUE ESTE MÓDULO SOSTIENE
   ────────────────────────────────────────────────────────────────────────
   1. El tenant se resuelve SIEMPRE por el slug de la URL, en el servidor.
      Ninguna función de aquí acepta un barbershopId que venga del cliente.
   2. Los precios salen de BarberService (nunca hardcodeados) y se CONGELAN
      en BarberAppointmentService.priceAtBooking al reservar.
   3. Jamás se ofrece un hueco que la base vaya a rechazar: los huecos
      respetan BarberSchedule (horario recurrente), BarberTimeOff (bloqueos
      y días cerrados) y las citas ya existentes, con la duración REAL de
      los servicios elegidos.
   4. Dos personas sobre el mismo hueco: la decisión la toma la BASE, no la
      UI — candado de transacción de Postgres (pg_advisory_xact_lock) por
      (barbería, día) + re-verificación de solape DENTRO de la transacción.
      Ver createPublicBooking.

   ZONA HORARIA
   ────────────────────────────────────────────────────────────────────────
   Los helpers de tz son un ESPEJO puro de los del dental
   (src/lib/agenda/time-utils.ts). Se replican a propósito: el vertical
   barber no cuelga de módulos del producto dental (mismo criterio que
   permissions.ts y plans.ts en la Ola 0). Son funciones puras de ~20
   líneas; el costo de duplicarlas es menor que el de acoplarse.

   FRONTERAS (lo que este módulo NO hace)
   ────────────────────────────────────────────────────────────────────────
   · T1 es dueño de la agenda del panel. El cálculo de huecos de aquí es
     PROPIO de la reserva pública; cuando T1 exponga el suyo, se consolida
     en un solo punto (ver nota en el reporte).
   · T4 es dueño de los anticipos: resolveDepositForBooking() es el punto
     de integración y hoy devuelve null a propósito.
   · El WhatsApp lo manda la ola T7 (src/lib/barber/whatsapp.ts):
     notifyBookingCreated() YA está conectado y ENCOLA la confirmación.
   ═══════════════════════════════════════════════════════════════════════ */

/** Cliente Prisma o el `tx` de una transacción — las lecturas sirven en ambos. */
type Db = PrismaClient | Prisma.TransactionClient;

// ── Teléfono ────────────────────────────────────────────────────────────

/**
 * Punto ÚNICO de normalización del teléfono del cliente. Todo el vertical
 * (reserva y portal) guarda y busca con ESTE formato — si el alta y la
 * búsqueda normalizaran distinto, el índice único (barbershopId, phone)
 * dejaría de servir y nacerían clientes duplicados.
 */
export function normalizeBarberPhone(raw: unknown): string | null {
  return mxTenDigits(typeof raw === "string" ? raw : "");
}

// ── La barbería, resuelta por slug (SOLO campos públicos) ───────────────

/**
 * Lo que se LEE de la base. Ojo: no es lo mismo que lo que SALE al navegador
 * — los tres últimos campos solo deciden si la barbería puede recibir
 * reservas y los recorta pickPublicShop (lista blanca en ./booking-core).
 */
const PUBLIC_SHOP_SELECT = {
  id: true,
  name: true,
  slug: true,
  phone: true,
  address: true,
  city: true,
  state: true,
  timezone: true,
  locale: true,
  logoUrl: true,
  branchName: true,
  // Los tres de abajo NO viajan al navegador: solo deciden si la barbería
  // puede recibir reservas. Se recortan en toPublicShop().
  plan: true,
  isActive: true,
  subscriptionStatus: true,
  // Para mirar a la MATRIZ (criterio único de «al corriente», cobros.ts).
  parentId: true,
} satisfies Prisma.BarbershopSelect;

export type BarbershopBookingRow = Prisma.BarbershopGetPayload<{
  select: typeof PUBLIC_SHOP_SELECT;
}>;
type ShopRow = BarbershopBookingRow;

/**
 * Recorta la fila a lo que SÍ puede salir al navegador. La lista blanca vive
 * en ./booking-core (PUBLIC_SHOP_FIELDS) y está probada: ver
 * __tests__/salida-publica.test.ts.
 */
export function toPublicShop(row: ShopRow): PublicBarbershopDTO {
  return pickPublicShop(row as unknown as Record<string, unknown>);
}

export interface BookingGateOk {
  ok: true;
  shop: BarbershopBookingRow;
}
export interface BookingGateErr {
  ok: false;
  reason: "notFound" | "inactive" | "planOff";
}
export type BarbershopBookingGate = BookingGateOk | BookingGateErr;

/**
 * GUARDA DE TIPO — el tsconfig del repo compila con strict:false, y sin
 * strictNullChecks TypeScript NO estrecha una union por su discriminante
 * booleano. Sin esta guarda, `if (!gate.ok)` deja el tipo igual que estaba y
 * leer `gate.reason` es un error de compilación. Mismo motivo en las otras
 * dos uniones de este módulo.
 */
export function isBookingGateOk(gate: BarbershopBookingGate): gate is BookingGateOk {
  return gate.ok === true;
}

/**
 * Resuelve el slug y decide si esa barbería puede recibir reservas hoy.
 *
 * Una barbería suspendida (o con la suscripción impaga) NO recibe reservas:
 * mandarle citas que nadie va a ver en el panel deja plantado a un cliente
 * real. Y la feature `publicBooking` se le pregunta al plan aunque hoy la
 * tengan los tres — el gate es del plan, no una suposición del código.
 */
export async function resolveBookingGate(slug: string): Promise<BarbershopBookingGate> {
  if (typeof slug !== "string" || !slug.trim()) return { ok: false, reason: "notFound" };
  const row = await prisma.barbershop.findUnique({
    where: { slug: slug.trim() },
    select: PUBLIC_SHOP_SELECT,
  });
  if (!row) return { ok: false, reason: "notFound" };
  // Suspendida (o cancelada) por falta de pago: sin reservas hasta que pague.
  // El MISMO criterio que el panel (decisión #10, 15-nov-2026).
  if (!row.isActive || !(await barberiaAlCorriente(row))) {
    return { ok: false, reason: "inactive" };
  }
  const plan = await getBarberPlan(row.plan);
  if (plan.features.publicBooking !== true) return { ok: false, reason: "planOff" };
  return { ok: true, shop: row };
}

// ── Catálogo público ────────────────────────────────────────────────────

export interface PublicServiceDTO {
  id: string;
  name: string;
  description: string | null;
  durationMin: number;
  /** Precio VIVO de BarberService. Jamás hardcodeado. */
  price: number;
  category: string;
}

export interface PublicBarberDTO {
  id: string;
  name: string;
  nickname: string | null;
  photoUrl: string | null;
  bio: string | null;
  /**
   * true = tiene al menos un turno activo en BarberSchedule. Sin horario NO
   * aparece ningún hueco, y la página tiene que poder decir "todavía no
   * cargan horarios" en vez de "está llena".
   */
  hasSchedule: boolean;
}

/** Cómo contactar a la barbería cuando la reserva en línea no puede ayudar. */
export interface PublicContactDTO {
  /** Dígitos con lada para wa.me (p. ej. "525512345678"), o null. */
  whatsapp: string | null;
  /** Teléfono tal cual lo capturó la barbería, para `tel:`, o null. */
  phone: string | null;
}

/** Servicios activos de la barbería, en el orden que la barbería definió. */
export async function getPublicServices(barbershopId: string): Promise<PublicServiceDTO[]> {
  const rows = await prisma.barberService.findMany({
    where: { barbershopId, isActive: true },
    select: {
      id: true, name: true, description: true,
      durationMin: true, price: true, category: true,
    },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  return rows.map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    durationMin: s.durationMin,
    price: Number(s.price),
    category: s.category,
  }));
}

/**
 * Barberos que el público puede elegir. Se devuelven SOLO los campos de
 * vitrina: nada de comisiones, renta de silla ni sueldo.
 */
export async function getPublicBarbers(barbershopId: string): Promise<PublicBarberDTO[]> {
  const rows = await prisma.barber.findMany({
    where: { barbershopId, isActive: true },
    select: {
      id: true,
      name: true,
      nickname: true,
      photoUrl: true,
      bio: true,
      _count: { select: { schedules: { where: { isActive: true } } } },
    },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  return rows.map((b) => ({
    id: b.id,
    name: b.name,
    nickname: b.nickname,
    photoUrl: b.photoUrl,
    bio: b.bio,
    hasSchedule: b._count.schedules > 0,
  }));
}

/**
 * WhatsApp y teléfono de la barbería para la página pública. El WhatsApp
 * sale de la mini-web si lo configuró (es el que ya enseña /b/<slug>); si
 * no, del teléfono de la barbería. Nunca truena: sin tabla o sin datos
 * devuelve nulls y la página pinta lo que haya.
 */
export async function getPublicContact(shop: {
  id: string;
  phone: string | null;
}): Promise<PublicContactDTO> {
  let whatsapp: string | null = null;
  try {
    const row = await prisma.barberLandingConfig.findUnique({
      where: { barbershopId: shop.id },
      select: { config: true },
    });
    whatsapp = normalizarConfigBarberWeb(row?.config).whatsapp;
  } catch {
    // barber_landing_configs puede no existir en este entorno: sigue con el
    // teléfono de la barbería.
  }
  if (!whatsapp) whatsapp = normalizarTelefono(shop.phone);
  return { whatsapp, phone: shop.phone ?? null };
}

// ── Política de confirmación ────────────────────────────────────────────

export type BarberBookingPolicy = "auto" | "manual";

/**
 * ¿La reserva pública se confirma sola o pasa por la bandeja de solicitudes?
 *
 *   "manual" (DEFAULT) → la cita nace PENDING y la barbería la acepta o
 *                        rechaza en /barber/solicitudes.
 *   "auto"             → la cita nace CONFIRMED.
 *
 * En AMBOS modos la cita EXISTE y aparta el hueco: la diferencia es el
 * estado, no la reserva. (Distinto del dental, donde la solicitud pública
 * no llega a apartar el horario por sí sola.)
 *
 * DÓNDE VIVE EL INTERRUPTOR: en la columna `barber_shops.bookingPolicy`
 * (nació en sql/barber_settings.sql; hoy está en prisma/schema.prisma), que
 * escribe /barber/configuracion vía src/lib/barber/settings.ts. Se lee con
 * `select` explícito; si esta base aún no tiene la columna (P2022) se
 * recuerda por proceso y se cae al legado.
 *
 * LEGADO: antes se leía la llave `bookingPolicy` del Json de
 * BarberLandingConfig. Se conserva como segundo intento, pero ya no es la
 * fuente: el editor de "Mi web" normaliza ese Json al guardar y borra lo que
 * no conoce, así que un ajuste guardado ahí se perdía solo. Sigue siendo el
 * punto único: quien quiera cambiar la política lo hace AQUÍ.
 */
let bookingPolicyColumnMissing = false;

export async function resolveBookingPolicy(barbershopId: string): Promise<BarberBookingPolicy> {
  if (!bookingPolicyColumnMissing) {
    try {
      const row = await prisma.barbershop.findUnique({
        where: { id: barbershopId },
        select: { bookingPolicy: true },
      });
      const v = row?.bookingPolicy;
      if (v === "auto") return "auto";
      if (v === "manual") return "manual";
      // Sin fila (o valor raro): sigue al legado y al default.
    } catch (e) {
      if (isMissingColumnError(e)) bookingPolicyColumnMissing = true;
      // Cualquier otro fallo: el default seguro manda, nunca se propaga.
    }
  }
  try {
    const row = await prisma.barberLandingConfig.findUnique({
      where: { barbershopId },
      select: { config: true },
    });
    const cfg = row?.config;
    if (cfg && typeof cfg === "object" && !Array.isArray(cfg)) {
      const value = (cfg as Record<string, unknown>).bookingPolicy;
      if (value === "auto") return "auto";
    }
  } catch {
    // La tabla puede no existir todavía en este entorno: el default manda.
  }
  return "manual";
}

// ── Anticipos (T4) ──────────────────────────────────────────────────────

/**
 * PUNTO DE INTEGRACIÓN — anticipos anti no-show (feature `deposits`, planes
 * Avanzado y Profesional). T4 es dueño del flujo de cobro; esta ola NO lo
 * implementa. Cuando T4 exponga "cuánto anticipo pide esta barbería por
 * estos servicios", se resuelve aquí y el resultado se escribe en
 * BarberAppointment.depositAmount / depositStatus.
 */
export async function resolveDepositForBooking(_args: {
  barbershopId: string;
  serviceIds: string[];
  total: number;
}): Promise<{ amount: number; status: "PENDING" } | null> {
  return null;
}

// ── WhatsApp (T7) ───────────────────────────────────────────────────────

/**
 * Aviso de reserva — CONECTADO a WhatsApp por la ola T7.
 *
 * ENCOLA la confirmación (plantilla de utilidad `dc_barber_reserva_confirmada`)
 * en vez de mandarla aquí mismo: el cliente acaba de ver la pantalla de
 * "listo", así que un minuto de diferencia no rompe nada y a cambio el flujo
 * de reserva NUNCA se queda esperando a Meta ni falla porque Meta falle.
 *
 * `queueBarberBookingConfirmation` es idempotente: una reserva no confirma
 * dos veces aunque el flujo se reintente.
 *
 * Fuera de producción deja rastro en el log del servidor para poder verificar
 * el flujo sin WhatsApp conectado; en producción no loguea datos del cliente.
 */
export async function notifyBookingCreated(payload: {
  barbershopId: string;
  appointmentId: string;
  policy: BarberBookingPolicy;
}): Promise<boolean> {
  if (process.env.NODE_ENV !== "production") {
    console.info(
      `[barber/reserva] cita ${payload.appointmentId} creada (${payload.policy}) — encolando el aviso de WhatsApp`,
    );
  }
  try {
    const { queueBarberBookingConfirmation } = await import("@/lib/barber/whatsapp");
    const messageId = await queueBarberBookingConfirmation({
      barbershopId: payload.barbershopId,
      appointmentId: payload.appointmentId,
    });
    // true = quedó un mensaje en la cola (sin WhatsApp conectado o sin
    // teléfono no se encola nada y es false).
    return messageId !== null;
  } catch (err) {
    // La reserva YA está creada y es lo que importa. Un aviso que no se pudo
    // encolar no puede tumbarla.
    console.error(`[barber/reserva] aviso no encolado (${payload.appointmentId}):`, err);
    return false;
  }
}

// ── Huecos reales ───────────────────────────────────────────────────────


export interface AvailabilityInput {
  shop: { id: string; timezone: string };
  /** "YYYY-MM-DD" en la zona de la barbería. */
  dateISO: string;
  /** Duración TOTAL de los servicios elegidos. */
  durationMin: number;
  /** null = "cualquier barbero disponible". */
  barberId: string | null;
  now?: Date;
  db?: Db;
  /**
   * Cita que NO cuenta como ocupada: la que el cliente está moviendo desde
   * «Mi cuenta» (ws6-t4). Sin esto, moverla 15 min se vería «ocupado» por
   * ella misma.
   */
  excludeAppointmentId?: string | null;
}

/**
 * Barberos libres por horario para un día. Devuelve, por cada hueco de la
 * rejilla, QUIÉNES pueden atenderlo — el llamador decide si lo publica como
 * un conteo (API pública) o si toma uno para asignarlo (creación de cita).
 *
 * Un hueco existe si, para algún barbero:
 *   · cae completo dentro de un turno suyo de BarberSchedule ese día;
 *   · no lo pisa un BarberTimeOff suyo NI uno de barbería completa;
 *   · no se solapa con ninguna cita suya que ocupe el sillón.
 */
export async function getFreeBarbersByTime(
  input: AvailabilityInput,
): Promise<Map<string, string[]>> {
  const { shop, dateISO, durationMin, barberId } = input;
  const now = input.now ?? new Date();
  if (durationMin <= 0) return new Map();
  const data = await loadAvailabilityData({
    db: input.db ?? prisma,
    shop,
    barberId,
    fromISO: dateISO,
    days: 1,
    excludeAppointmentId: input.excludeAppointmentId ?? null,
  });
  return computeFreeBarbersForDay(data, dateISO, durationMin, shop.timezone, now);
}

/** Los huecos del día tal como se publican: hora + cuántos barberos hay. */
export async function getPublicSlots(input: AvailabilityInput): Promise<BarberSlotDTO[]> {
  const free = await getFreeBarbersByTime(input);
  return toPublicSlots(free);
}

/**
 * Qué días de un rango tienen al menos un hueco — para que el selector de
 * fecha nazca con los días muertos ya apagados y el cliente no vaya tocando
 * uno por uno (en móvil eso es abandono puro).
 *
 * UNA sola tanda de lecturas para TODO el rango, no tres por día.
 */
export async function getOpenDays(args: {
  shop: { id: string; timezone: string };
  fromISO: string;
  days: number;
  durationMin: number;
  barberId: string | null;
  now?: Date;
  /** Ver AvailabilityInput.excludeAppointmentId. */
  excludeAppointmentId?: string | null;
}): Promise<string[]> {
  const { shop, fromISO, days, durationMin, barberId } = args;
  const now = args.now ?? new Date();
  if (durationMin <= 0 || days <= 0) return [];
  const data = await loadAvailabilityData({
    db: prisma,
    shop,
    barberId,
    fromISO,
    days,
    excludeAppointmentId: args.excludeAppointmentId ?? null,
  });
  const out: string[] = [];
  for (let i = 0; i < days; i++) {
    const dateISO = addIsoDays(fromISO, i);
    const free = computeFreeBarbersForDay(data, dateISO, durationMin, shop.timezone, now);
    if (free.size > 0) out.push(dateISO);
  }
  return out;
}


// ── Motor de disponibilidad: cargar una vez, calcular por día ───────────

/**
 * Trae de la base TODO lo que hace falta para calcular los huecos de un
 * rango de días: barberos, horarios, bloqueos y citas. Una sola tanda de
 * lecturas para el rango entero — no tres por día.
 */
async function loadAvailabilityData(args: {
  db: Db;
  shop: { id: string; timezone: string };
  barberId: string | null;
  fromISO: string;
  days: number;
  excludeAppointmentId?: string | null;
}): Promise<AvailabilityData> {
  const { db, shop, barberId, fromISO, days } = args;

  const barbers = await db.barber.findMany({
    where: {
      barbershopId: shop.id,
      isActive: true,
      ...(barberId ? { id: barberId } : {}),
    },
    select: { id: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  const barberIds = barbers.map((b) => b.id);
  const empty: AvailabilityData = { barberIds, schedules: [], busyByBarber: new Map() };
  if (barberIds.length === 0) return empty;

  const rangeStart = barberTzLocalToUtc(fromISO, 0, 0, shop.timezone);
  const rangeEnd = barberTzLocalToUtc(addIsoDays(fromISO, days), 0, 0, shop.timezone);

  const [schedules, timeOff, appointments] = await Promise.all([
    db.barberSchedule.findMany({
      where: { barbershopId: shop.id, barberId: { in: barberIds }, isActive: true },
      select: { barberId: true, dayOfWeek: true, startMinute: true, endMinute: true },
    }),
    db.barberTimeOff.findMany({
      where: {
        barbershopId: shop.id,
        // barberId null = la barbería ENTERA cerrada (p.ej. festivo).
        OR: [{ barberId: { in: barberIds } }, { barberId: null }],
        startAt: { lt: rangeEnd },
        endAt: { gt: rangeStart },
      },
      select: { barberId: true, startAt: true, endAt: true },
    }),
    db.barberAppointment.findMany({
      where: {
        barbershopId: shop.id,
        barberId: { in: barberIds },
        startAt: { lt: rangeEnd },
        endAt: { gt: rangeStart },
        status: { in: [...BARBER_BUSY_STATUSES] },
        ...(args.excludeAppointmentId ? { id: { not: args.excludeAppointmentId } } : {}),
      },
      select: { barberId: true, startAt: true, endAt: true },
    }),
  ]);

  // Bloqueos de barbería completa: pisan a todos por igual.
  const shopWide: BusyInterval[] = timeOff
    .filter((t) => t.barberId === null)
    .map((t) => ({ startMs: t.startAt.getTime(), endMs: t.endAt.getTime() }));

  const busyByBarber = new Map<string, BusyInterval[]>();
  for (const id of barberIds) busyByBarber.set(id, shopWide.slice());
  for (const t of timeOff) {
    if (!t.barberId) continue;
    busyByBarber.get(t.barberId)?.push({ startMs: t.startAt.getTime(), endMs: t.endAt.getTime() });
  }
  for (const a of appointments) {
    if (!a.barberId) continue;
    busyByBarber.get(a.barberId)?.push({ startMs: a.startAt.getTime(), endMs: a.endAt.getTime() });
  }

  return { barberIds, schedules, busyByBarber };
}

// ── Creación de la cita ─────────────────────────────────────────────────


export type BookingErrorCode =
  | "shopNotFound"
  | "shopInactive"
  | "planOff"
  | "badRequest"
  | "badName"
  | "badPhone"
  | "noServices"
  | "badBarber"
  | "pastDate"
  | "tooFar"
  | "slotTaken"
  | "tooManyOpen"
  | "clientBlocked"
  /** Ya hay una cita viva de ese teléfono a esa hora, con OTRO nombre. */
  | "phoneConflict"
  /** Sin captcha verificado, la barbería llegó a BARBER_PUBLIC_NEW_PHONE_DAILY_CAP hoy. */
  | "dailyCap"
  /** El cupón no existe, venció, se agotó, ya lo usó ese teléfono o no aplica (ws6-t1 regalo). */
  | "couponInvalid";

// ── Historial del teléfono ──────────────────────────────────────────────

/**
 * Un cliente SIN historial en la barbería: nada de lo que tiene lo hizo la
 * propia barbería. Historial = alguna visita contada, una venta, una cita
 * que el personal dio de alta (panel o fila) o una cita ya atendida.
 *
 * Una reserva pública o del bot, sola, NO da historial (es justo lo que un
 * desconocido puede fabricar), ni siquiera si la barbería la aceptó: aceptar
 * es ver una solicitud, no conocer al cliente.
 *
 * Es la MISMA condición para decidir si un teléfono tiene historial
 * (clientHasHistory: confirmación en automático sin captcha) y para contar
 * el tope del día sin captcha (countNewPhoneRequestsToday): si se separaran,
 * una cita podría no contar en el tope y aun así ser tratada como de un
 * cliente nuevo.
 */
function noHistoryClientWhere(barbershopId: string): Prisma.BarberClientWhereInput {
  return {
    barbershopId,
    totalVisits: 0,
    lastVisitAt: null,
    sales: { none: {} },
    appointments: {
      none: {
        OR: [
          { source: { in: ["PANEL", "WALKIN"] } },
          { status: { in: ["IN_PROGRESS", "DONE"] } },
        ],
      },
    },
  };
}

async function clientHasHistory(db: Db, barbershopId: string, clientId: string): Promise<boolean> {
  const sinHistorial = await db.barberClient.count({
    where: { id: clientId, ...noHistoryClientWhere(barbershopId) },
  });
  return sinHistorial === 0;
}

/**
 * ¿Este teléfono (ya normalizado) tiene historial en la barbería? La MISMA
 * regla que la confirmación sin captcha. La usa la lista de espera (ws6-t4):
 * sin captcha, solo se le escribe a quien ya es cliente de la barbería.
 */
export async function phoneHasHistory(barbershopId: string, phone: string): Promise<boolean> {
  if (!barbershopId || !phone) return false;
  const client = await prisma.barberClient.findUnique({
    where: { barbershopId_phone: { barbershopId, phone } },
    select: { id: true },
  });
  return client ? clientHasHistory(prisma, barbershopId, client.id) : false;
}

/**
 * Solicitudes de la página pública que nacieron HOY (día de la barbería),
 * siguen vivas y son de teléfonos sin historial. Con la política manual
 * vivas = PENDING; con la automática nacen CONFIRMED y cuentan las dos.
 * (Cuentan todas, también las que pasaron el captcha: el tope mide cuántas
 * hay, y solo se APLICA a la que llega sin captcha.)
 */
async function countNewPhoneRequestsToday(
  db: Db,
  args: {
    barbershopId: string;
    policy: BarberBookingPolicy;
    dayStart: Date;
    dayEnd: Date;
  },
): Promise<number> {
  return db.barberAppointment.count({
    where: {
      barbershopId: args.barbershopId,
      source: "PUBLIC",
      status: { in: args.policy === "auto" ? ["PENDING", "CONFIRMED"] : ["PENDING"] },
      createdAt: { gte: args.dayStart, lt: args.dayEnd },
      client: { is: noHistoryClientWhere(args.barbershopId) },
    },
  });
}

export interface BookingResultOk {
  ok: true;
  /** Referencia corta para el cliente (no es el id de la cita). */
  reference: string;
  status: "PENDING" | "CONFIRMED";
  policy: BarberBookingPolicy;
  startAt: string;
  endAt: string;
  barberName: string | null;
  services: { name: string; price: number }[];
  total: number;
  /** true si esta llamada NO creó nada (doble envío del mismo formulario). */
  duplicate: boolean;
  /** Cupón apartado para esta cita (se descuenta al cobrar en Caja). */
  coupon?: { code: string; discount: number; totalAfter: number } | null;
  /**
   * Id INTERNO de la cita (la lista de espera lo guarda en su entrada). NO
   * sale al navegador: la ruta pública arma su respuesta campo por campo.
   */
  appointmentId: string;
}

export interface BookingResultErr {
  ok: false;
  code: BookingErrorCode;
  /** Texto exacto para la persona (solo couponInvalid: dice por qué). */
  message?: string;
}

export type BookingResult = BookingResultOk | BookingResultErr;

/** Guarda de tipo (ver isBookingGateOk). */
export function isBookingError(result: BookingResult): result is BookingResultErr {
  return result.ok === false;
}

export interface CreateBookingInput {
  shop: ShopRow;
  serviceIds: string[];
  barberId: string | null;
  dateISO: string;
  time: string;
  clientName: string;
  phone: string;
  notes: string | null;
  now?: Date;
  /**
   * Canal que crea la cita. Default PUBLIC (la reserva de /b/[slug]).
   * El bot de WhatsApp manda WHATSAPP para que la agenda y el historial
   * del panel sepan que esa cita se cerró sola en el chat.
   */
  source?: "PUBLIC" | "WHATSAPP";
  /**
   * true = NO encolar la confirmación por WhatsApp. Lo usa el bot: el
   * cliente está leyendo la respuesta en ese mismo chat, y mandarle
   * además la plantilla sería gastarle un mensaje del plan para
   * decirle dos veces lo mismo.
   */
  skipNotify?: boolean;
  /**
   * true = quien reservó pasó el captcha EN EL SERVIDOR (la ruta lo pone con
   * lo que dijo verifyBarberCaptcha). Con la política automática, eso basta
   * para mandarle la confirmación a un teléfono nuevo.
   */
  humanVerified?: boolean;
  /** Código de cupón que escribió el cliente (ws6-t1 regalo). Se aparta para esta cita. */
  couponCode?: string | null;
}

/**
 * Crea la cita de una reserva pública.
 *
 * CARRERA POR EL MISMO HUECO — cómo se resuelve, y por qué así:
 *
 * El vertical barber no tiene (todavía) una constraint EXCLUDE de no-solape
 * como la que sí tiene el producto dental, y esta ola no puede crearla:
 * una constraint dura cambiaría el comportamiento de la agenda del panel,
 * que es de T1 (el panel a veces empalma a propósito). Lo que sí se puede
 * hacer sin tocar el schema es que la decisión la tome POSTGRES:
 *
 *   1. pg_advisory_xact_lock por (barbería, día) — dos reservas del mismo
 *      día de la misma barbería se SERIALIZAN dentro de la base; la segunda
 *      espera a que la primera haga commit.
 *   2. Ya con el candado tomado, se vuelve a calcular quién está libre
 *      LEYENDO DENTRO de la transacción — o sea, viendo ya la cita que
 *      acaba de commitear la primera.
 *   3. Si no queda nadie libre → "slotTaken" (409).
 *
 * El candado se suelta solo al terminar la transacción (xact), incluso si
 * revienta, así que no hay forma de dejarlo colgado. La verificación de la
 * UI (los huecos que se pintaron) es solo cortesía: quien decide es el paso 2.
 */
export async function createPublicBooking(
  input: CreateBookingInput,
): Promise<BookingResult> {
  const { shop, dateISO, time } = input;
  const now = input.now ?? new Date();

  // ── Forma ────────────────────────────────────────────────────────────
  if (!isValidIsoDate(dateISO)) return { ok: false, code: "badRequest" };
  const startMinute = parseHhMm(time);
  if (startMinute === null) return { ok: false, code: "badRequest" };

  const source = input.source ?? "PUBLIC";
  const fromWeb = source === "PUBLIC";

  // La página pública es de cualquiera: nombre solo con letras y teléfono
  // mexicano real. El bot ya trae el teléfono de quien escribe (Meta lo
  // garantiza) y el nombre lo saca de la conversación: ahí sigue la regla
  // de antes, para no tumbar una cita por un emoji en el perfil.
  const name = fromWeb
    ? cleanBarberClientName(input.clientName)
    : (() => {
        const n = (input.clientName ?? "").trim().replace(/\s+/g, " ");
        return n.length >= 2 && n.length <= 80 ? n : null;
      })();
  if (!name) return { ok: false, code: fromWeb ? "badName" : "badRequest" };

  const phone = fromWeb ? realMxPhone(input.phone) : normalizeBarberPhone(input.phone);
  // Cupón: si viene, tiene que ser un código (la validación de fondo va en la transacción).
  const couponCode = input.couponCode ? normalizeCouponCode(input.couponCode) : null;
  if (input.couponCode && !couponCode) return { ok: false, code: "couponInvalid", message: COUPON_MESSAGES.COUPON_NOT_FOUND };
  if (!phone) return { ok: false, code: fromWeb ? "badPhone" : "badRequest" };

  const serviceIds = Array.from(
    new Set((input.serviceIds ?? []).filter((s): s is string => typeof s === "string" && !!s)),
  ).slice(0, 6);
  if (serviceIds.length === 0) return { ok: false, code: "noServices" };

  // ── Ventana de fechas ────────────────────────────────────────────────
  const todayISO = barberTodayISO(shop.timezone, now);
  if (dateISO < todayISO) return { ok: false, code: "pastDate" };
  if (isoDaysBetween(todayISO, dateISO) > BARBER_MAX_DAYS_AHEAD) {
    return { ok: false, code: "tooFar" };
  }
  if (dateISO === todayISO && startMinute <= barberNowMinutes(shop.timezone, now) + BARBER_MIN_LEAD_MIN) {
    return { ok: false, code: "pastDate" };
  }

  // ── Servicios: existen, son de ESTA barbería y están activos ─────────
  const services = await prisma.barberService.findMany({
    where: { id: { in: serviceIds }, barbershopId: shop.id, isActive: true },
    select: { id: true, name: true, durationMin: true, price: true },
  });
  if (services.length !== serviceIds.length) return { ok: false, code: "noServices" };
  const durationMin = services.reduce((acc, s) => acc + s.durationMin, 0);
  if (durationMin <= 0 || durationMin > 600) return { ok: false, code: "noServices" };
  const total = sumMoneyBy(services, (s) => s.price);

  // ── Barbero pedido: tiene que ser de ESTA barbería y estar activo ────
  // Un id ajeno NO se degrada silenciosamente a "cualquiera": el cliente
  // eligió a alguien y merece saber que ya no está disponible.
  let requestedBarberId: string | null = null;
  if (input.barberId && input.barberId !== "any") {
    const b = await prisma.barber.findFirst({
      where: { id: input.barberId, barbershopId: shop.id, isActive: true },
      select: { id: true },
    });
    if (!b) return { ok: false, code: "badBarber" };
    requestedBarberId = b.id;
  }

  const startAt = barberTzLocalToUtc(
    dateISO, Math.floor(startMinute / 60), startMinute % 60, shop.timezone,
  );
  const endAt = new Date(startAt.getTime() + durationMin * 60_000);

  const policy = await resolveBookingPolicy(shop.id);
  const deposit = await resolveDepositForBooking({
    barbershopId: shop.id, serviceIds, total,
  });

  // ── La transacción: candado + re-verificación + escritura ────────────
  const [lockA, lockB] = advisoryLockKey(`barber:booking:${shop.id}:${dateISO}`);
  // Segundo candado, SOLO para el tope diario (sin captcha): la llave es el
  // día de HOY (cuándo se pide), no el de la cita. Dos peticiones para días
  // distintos toman candados de día distintos y sin esto las dos verían "49"
  // y pasarían. Siempre se toma ANTES que el del día de la cita y el del día
  // nunca espera por éste, así que no hay ciclo posible (no hay interbloqueo).
  const [capA, capB] = advisoryLockKey(`barber:booking-cap:${shop.id}:${todayISO}`);
  const capDayStart = barberTzLocalToUtc(todayISO, 0, 0, shop.timezone);
  const capDayEnd = barberTzLocalToUtc(addIsoDays(todayISO, 1), 0, 0, shop.timezone);

  try {
    const created = await prisma.$transaction(async (tx) => {
      const client = await tx.barberClient.findUnique({
        where: { barbershopId_phone: { barbershopId: shop.id, phone } },
        select: { id: true, blockedAt: true },
      });
      const hasHistory = client ? await clientHasHistory(tx, shop.id, client.id) : false;

      // ── Tope diario de la barbería: solo la web y solo SIN captcha ────
      if (newPhoneDailyCapApplies({ fromWeb, hasHistory, humanVerified: input.humanVerified === true })) {
        await tx.$executeRawUnsafe(
          `SELECT pg_advisory_xact_lock(${Math.trunc(capA)}, ${Math.trunc(capB)})`,
        );
        const today = await countNewPhoneRequestsToday(tx, {
          barbershopId: shop.id,
          policy,
          dayStart: capDayStart,
          dayEnd: capDayEnd,
        });
        if (today >= BARBER_PUBLIC_NEW_PHONE_DAILY_CAP) return { capped: true as const };
      }

      // Los dos argumentos son enteros calculados aquí mismo (nunca entrada
      // del usuario), así que van como literales: así Postgres resuelve la
      // sobrecarga (int4, int4) sin ambigüedad de tipos de parámetro.
      await tx.$executeRawUnsafe(
        `SELECT pg_advisory_xact_lock(${Math.trunc(lockA)}, ${Math.trunc(lockB)})`,
      );

      // ── Anti-abuso por teléfono (ya con el candado) ───────────────────
      // Un límite por IP no alcanza: una IP móvil rota sola. El tope real es
      // "cuántas citas futuras vivas puede tener UN teléfono en ESTA barbería".
      const openForPhone = await tx.barberAppointment.count({
        where: {
          barbershopId: shop.id,
          clientPhone: phone,
          startAt: { gte: now },
          status: { in: ["PENDING", "CONFIRMED"] },
        },
      });
      if (openForPhone >= BARBER_MAX_OPEN_PER_PHONE) return { tooMany: true as const };

      // ── Doble envío (doble clic, reintento, dos turnos del bot) ───────
      // DENTRO del candado: fuera de él dos peticiones a la vez pasaban las
      // dos esta comprobación y, con "cualquiera" y dos barberos libres,
      // nacían dos citas del mismo cliente a la misma hora.
      const already = await tx.barberAppointment.findFirst({
        where: {
          barbershopId: shop.id,
          clientPhone: phone,
          startAt,
          status: { in: ["PENDING", "CONFIRMED"] },
        },
        select: { id: true, status: true, barberId: true, clientName: true },
      });
      if (already) {
        // Solo se le enseña la cita (folio, estado, barbero) a quien la hizo
        // con ESE nombre. Con teléfono + hora de otro, no se confirma nada.
        if (!sameTypedName(already.clientName, name)) return { conflict: true as const };
        const b = already.barberId
          ? await tx.barber.findUnique({
              where: { id: already.barberId },
              select: { name: true, nickname: true },
            })
          : null;
        return {
          duplicateOf: {
            id: already.id,
            status: already.status === "CONFIRMED" ? ("CONFIRMED" as const) : ("PENDING" as const),
            barberName: b ? b.nickname || b.name : null,
          },
        };
      }

      // Se recalcula DENTRO del candado: lo que se pintó en la pantalla no
      // decide nada.
      const free = await getFreeBarbersByTime({
        shop: { id: shop.id, timezone: shop.timezone },
        dateISO,
        durationMin,
        barberId: requestedBarberId,
        now,
        db: tx,
      });
      const candidates = free.get(time) ?? [];
      if (candidates.length === 0) return { taken: true as const };

      // "Cualquiera disponible": se asigna un barbero CONCRETO ya mismo. Si
      // se dejara barberId null, dos reservas "cualquiera" a la misma hora
      // cabrían aunque solo hubiera un barbero libre, y el empalme lo
      // descubriría la barbería el día de la cita.
      const assignedBarberId = requestedBarberId ?? (await pickLeastBusyBarber(
        tx, shop.id, candidates, dateISO, shop.timezone,
      ));

      if (client?.blockedAt) return { blocked: true as const };

      // El nombre que la barbería curó en su ficha NO se pisa con lo que el
      // cliente teclee hoy; el nombre tecleado viaja en la cita.
      const clientId = client
        ? (
            await tx.barberClient.update({
              where: { id: client.id },
              data: { portalEnabled: true },
              select: { id: true },
            })
          ).id
        : (
            await tx.barberClient.create({
              data: { barbershopId: shop.id, name, phone, portalEnabled: true },
              select: { id: true },
            })
          ).id;

      const appointment = await tx.barberAppointment.create({
        data: {
          barbershopId: shop.id,
          clientId,
          clientName: name,
          clientPhone: phone,
          barberId: assignedBarberId,
          startAt,
          endAt,
          status: policy === "auto" ? "CONFIRMED" : "PENDING",
          source,
          notes: input.notes,
          ...(deposit ? { depositAmount: deposit.amount, depositStatus: deposit.status } : {}),
          services: {
            create: services.map((s) => ({
              serviceId: s.id,
              priceAtBooking: s.price,
            })),
          },
        },
        select: { id: true, barberId: true },
      });

      // Cupón (ws6-t1 regalo, idea 16): se valida y se APARTA dentro de la
      // misma transacción (con el cupón bloqueado: dos reservas no rebasan
      // su tope). Si no vale, la reserva entera se deshace y se dice por qué.
      let coupon: { code: string; discount: number; totalAfter: number } | null = null;
      if (couponCode) {
        if (!(await couponsReady(tx))) throw new BarberCajaError(409, "COUPON_NOT_FOUND", COUPON_MESSAGES.COUPON_NOT_FOUND);
        const r = await reserveCouponForBookingTx(tx, {
          barbershopId: shop.id,
          code: couponCode,
          clientId,
          phone,
          appointmentId: appointment.id,
          lines: services.map((s) => ({ serviceId: s.id, cents: Math.round(Number(s.price) * 100) })),
          now,
        });
        coupon = { code: r.code, discount: r.discountCents / 100, totalAfter: Math.round(total * 100 - r.discountCents) / 100 };
      }

      const barber = appointment.barberId
        ? await tx.barber.findUnique({
            where: { id: appointment.barberId },
            select: { name: true, nickname: true },
          })
        : null;

      return {
        taken: false as const,
        id: appointment.id,
        barberName: barber ? barber.nickname || barber.name : null,
        hasHistory,
        coupon,
      };
    },
    // El candado hace ESPERAR a la segunda reserva del mismo día; con el
    // timeout por defecto (5 s) una cola normal de sábado podría abortar
    // transacciones sanas. maxWait cubre la espera por el candado; timeout,
    // el trabajo de dentro (que son milisegundos).
    { maxWait: 10_000, timeout: 15_000 });

    if ("capped" in created) return { ok: false, code: "dailyCap" };
    if ("tooMany" in created) return { ok: false, code: "tooManyOpen" };
    if ("conflict" in created) return { ok: false, code: "phoneConflict" };
    if ("duplicateOf" in created) {
      const d = created.duplicateOf;
      return {
        ok: true,
        duplicate: true,
        appointmentId: d.id,
        reference: shortReference(d.id),
        status: d.status,
        policy: d.status === "CONFIRMED" ? "auto" : "manual",
        startAt: startAt.toISOString(),
        endAt: endAt.toISOString(),
        barberName: d.barberName,
        services: services.map((s) => ({ name: s.name, price: Number(s.price) })),
        total,
      };
    }
    if ("blocked" in created) return { ok: false, code: "clientBlocked" };
    if (created.taken) return { ok: false, code: "slotTaken" };

    if (
      !input.skipNotify &&
      shouldConfirmOnBooking({
        policy,
        hasHistory: created.hasHistory,
        humanVerified: input.humanVerified === true,
      })
    ) {
      await notifyBookingCreated({ barbershopId: shop.id, appointmentId: created.id, policy });
    }

    return {
      ok: true,
      duplicate: false,
      appointmentId: created.id,
      reference: shortReference(created.id),
      status: policy === "auto" ? "CONFIRMED" : "PENDING",
      policy,
      startAt: startAt.toISOString(),
      endAt: endAt.toISOString(),
      barberName: created.barberName,
      services: services.map((s) => ({ name: s.name, price: Number(s.price) })),
      total,
      coupon: created.coupon,
    };
  } catch (err) {
    // Cupón que no vale (ws6-t1 regalo): la reserva no se creó; se dice por qué.
    if (err instanceof BarberCajaError && err.code.startsWith("COUPON")) {
      return { ok: false, code: "couponInvalid", message: err.message };
    }
    // LA ÚLTIMA PALABRA sobre dobles reservas la tiene Postgres: la
    // constraint EXCLUDE barber_appt_no_overlap (de T1, sql/barber_agenda.sql)
    // rechaza el INSERT que se solape con otra cita del mismo barbero. El
    // candado + la re-verificación de arriba están para dar un mensaje
    // amable; esto es la red por debajo, y también cubre el caso de que el
    // .sql todavía no esté aplicado al revés: si lo está, ni un empalme pasa.
    if (isBarberOverlapError(err)) return { ok: false, code: "slotTaken" };
    // Carrera en el alta del cliente (dos reservas simultáneas del MISMO
    // teléfono): el índice único (barbershopId, phone) hace su trabajo y
    // aquí se traduce a "intenta otra vez" en vez de un 500 crudo.
    if ((err as { code?: string })?.code === "P2002") {
      return { ok: false, code: "slotTaken" };
    }
    throw err;
  }
}


/**
 * De los barberos libres a esa hora, el que MENOS citas tiene ese día — así
 * "cualquiera disponible" reparte el trabajo en vez de saturar al primero de
 * la lista. Empate: gana el orden que la barbería definió (sortOrder).
 */
async function pickLeastBusyBarber(
  db: Db,
  barbershopId: string,
  candidates: string[],
  dateISO: string,
  timezone: string,
): Promise<string> {
  if (candidates.length === 1) return candidates[0];
  const dayStart = barberTzLocalToUtc(dateISO, 0, 0, timezone);
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);
  const counts = await db.barberAppointment.groupBy({
    by: ["barberId"],
    where: {
      barbershopId,
      barberId: { in: candidates },
      startAt: { gte: dayStart, lt: dayEnd },
      status: { in: [...BARBER_BUSY_STATUSES] },
    },
    _count: { _all: true },
  });
  const load = new Map<string, number>();
  for (const row of counts) if (row.barberId) load.set(row.barberId, row._count._all);
  // `candidates` ya viene en el orden sortOrder → name de getFreeBarbersByTime.
  return pickLeastBusy(candidates, load) ?? candidates[0];
}

// ── Bandeja de solicitudes (lado panel) ─────────────────────────────────

/**
 * Una solicitud de reserva TAL COMO la ve el panel. Ojo: esto es la vista
 * INTERNA (teléfono y notas incluidos) — no confundir con lo que sale a las
 * superficies públicas.
 */
export interface BarberBookingRequestDTO {
  id: string;
  barbershopId: string;
  /** Sede: solo importa en cadenas multisucursal. */
  branchLabel: string;
  clientName: string;
  clientPhone: string;
  /** Visitas previas del cliente: distingue al de siempre del que estrena. */
  clientVisits: number;
  barberId: string | null;
  barberName: string | null;
  startAt: string;
  endAt: string;
  status: "PENDING" | "CONFIRMED" | "CANCELLED" | "NO_SHOW" | "IN_PROGRESS" | "DONE";
  createdAt: string;
  /** De dónde vino: la página de reservas (PUBLIC) o el bot (WHATSAPP). */
  source: "PUBLIC" | "WHATSAPP";
  services: { name: string; price: number }[];
  total: number;
  notes: string | null;
  /** El horario pedido ya pasó y nadie la atendió. */
  isPast: boolean;
}

/**
 * Las solicitudes de las sedes que el usuario puede ver.
 *
 * `barbershopIds` sale SIEMPRE de getAccessibleBranchIds(ctx) — jamás del
 * request. Una lista vacía devuelve vacío en vez de "todas": en Prisma un
 * filtro que se evapora es una fuga entre inquilinos.
 */
export async function listBookingRequests(args: {
  barbershopIds: string[];
  scope: "pendientes" | "resueltas";
  limit?: number;
  now?: Date;
}): Promise<BarberBookingRequestDTO[]> {
  const { barbershopIds, scope } = args;
  if (barbershopIds.length === 0) return [];
  const now = args.now ?? new Date();
  const limit = Math.min(200, Math.max(1, args.limit ?? 100));

  const rows = await prisma.barberAppointment.findMany({
    where: {
      barbershopId: { in: barbershopIds },
      source: { in: [...BARBER_REQUEST_SOURCES] },
      ...(scope === "pendientes"
        ? { status: "PENDING" }
        : { status: { not: "PENDING" } }),
    },
    select: {
      id: true, barbershopId: true, clientName: true, clientPhone: true,
      barberId: true, startAt: true, endAt: true, status: true,
      createdAt: true, notes: true, source: true,
      barbershop: { select: { name: true, branchName: true } },
      barber: { select: { name: true, nickname: true } },
      client: { select: { totalVisits: true } },
      services: { select: { priceAtBooking: true, service: { select: { name: true } } } },
    },
    orderBy: scope === "pendientes" ? { startAt: "asc" } : { createdAt: "desc" },
    take: limit,
  });

  return rows.map((r) => {
    const services = r.services.map((s) => ({
      name: s.service.name,
      price: Number(s.priceAtBooking),
    }));
    return {
      id: r.id,
      barbershopId: r.barbershopId,
      branchLabel: r.barbershop.branchName || r.barbershop.name,
      clientName: r.clientName ?? "Sin nombre",
      clientPhone: r.clientPhone ?? "",
      clientVisits: r.client?.totalVisits ?? 0,
      barberId: r.barberId,
      barberName: r.barber ? r.barber.nickname || r.barber.name : null,
      startAt: r.startAt.toISOString(),
      endAt: r.endAt.toISOString(),
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      source: r.source === "WHATSAPP" ? "WHATSAPP" : "PUBLIC",
      services,
      total: sumMoneyBy(services, (s) => s.price),
      notes: r.notes,
      isPast: r.startAt.getTime() < now.getTime(),
    };
  });
}

export interface RequestActionOk {
  ok: true;
  status: "CONFIRMED" | "CANCELLED";
  /**
   * ¿Al cliente le va a llegar aviso por WhatsApp? false = sin WhatsApp
   * conectado, sin teléfono, o (al rechazar) fuera de las 24 h: la pantalla
   * le dice al dueño «avísale tú». Es «quedó en la cola», no «ya lo leyó».
   */
  notified: boolean;
}
export interface RequestActionErr {
  ok: false;
  code: "notFound" | "badStatus";
}
export type RequestActionResult = RequestActionOk | RequestActionErr;

/** Guarda de tipo (ver isBookingGateOk). */
export function isRequestActionError(r: RequestActionResult): r is RequestActionErr {
  return r.ok === false;
}

/**
 * Acepta o rechaza una solicitud.
 *
 * Aceptar NO vuelve a comprobar el hueco a propósito: la cita ya existe
 * desde que el cliente reservó, o sea que el horario YA estaba apartado.
 * Aquí solo cambia de estado (PENDING → CONFIRMED / CANCELLED), y la
 * transición se valida contra la máquina de estados del vertical, no a mano.
 *
 * La pertenencia va dentro del where (id + sedes accesibles): una solicitud
 * de otra cadena simplemente no existe para este usuario.
 */
export async function resolveBookingRequest(args: {
  barbershopIds: string[];
  appointmentId: string;
  action: "aceptar" | "rechazar";
}): Promise<RequestActionResult> {
  const { barbershopIds, appointmentId, action } = args;
  if (barbershopIds.length === 0) return { ok: false, code: "notFound" };

  const target = action === "aceptar" ? "CONFIRMED" : "CANCELLED";

  const current = await prisma.barberAppointment.findFirst({
    where: { id: appointmentId, barbershopId: { in: barbershopIds }, source: { in: [...BARBER_REQUEST_SOURCES] } },
    select: {
      id: true,
      status: true,
      barbershopId: true,
      clientId: true,
      clientPhone: true,
      startAt: true,
    },
  });
  if (!current) return { ok: false, code: "notFound" };
  if (!canTransition(current.status, target)) return { ok: false, code: "badStatus" };

  const res = await prisma.barberAppointment.updateMany({
    where: {
      id: appointmentId,
      barbershopId: { in: barbershopIds },
      source: { in: [...BARBER_REQUEST_SOURCES] },
      status: "PENDING",
    },
    data: { status: target },
  });
  if (res.count === 0) return { ok: false, code: "badStatus" };

  // El aviso al cliente sale DESPUÉS de cambiar el estado y nunca tumba la
  // acción: la barbería ya decidió; un mensaje que no se encola se ve en la
  // pantalla de WhatsApp, no aquí.
  // Una solicitud del bot (WHATSAPP) pasa por lo mismo: el cliente acaba de
  // escribir, así que la ventana de 24 h está abierta y los dos avisos salen
  // como texto (la cola elige texto con la ventana abierta).
  let notified: boolean;
  if (target === "CONFIRMED") {
    notified = await notifyBookingCreated({
      barbershopId: current.barbershopId,
      appointmentId: current.id,
      policy: "manual",
    });
  } else {
    notified = await notifyBookingRejected({
      barbershopId: current.barbershopId,
      appointmentId: current.id,
      clientId: current.clientId,
      phone: current.clientPhone,
      startAt: current.startAt,
    });
  }
  return { ok: true, status: target, notified };
}

/**
 * Aviso de solicitud RECHAZADA. Solo si el cliente escribió por WhatsApp en
 * las últimas 24 h (ventana de servicio): ahí va como texto, sin plantilla.
 * Fuera de la ventana no se manda nada — hoy no existe una plantilla
 * aprobada para «no pudimos apartar tu cita» (decisión pendiente de Rafael).
 *
 * Se encola por la cola normal (enqueueBarberMessage): el despacho vuelve a
 * mirar la ventana y el cupo antes de mandar.
 *
 * Es el ÚNICO aviso de rechazo en uso. `notifyBarberBookingRejected`
 * (whatsapp.ts) hace lo mismo con otro texto y está marcada sin uso: no se
 * llama además de ésta.
 */
async function notifyBookingRejected(args: {
  barbershopId: string;
  appointmentId: string;
  clientId: string | null;
  phone: string | null;
  startAt: Date;
  now?: Date;
}): Promise<boolean> {
  try {
    const phone = normalizeBarberPhone(args.phone ?? "");
    if (!phone) return false;
    // Sin WhatsApp conectado no sale nada, aunque haya un mensaje viejo del cliente.
    if (!(await barberiaTieneWhatsApp(args.barbershopId))) return false;
    const lastIn = await prisma.barberMessage.findFirst({
      where: { barbershopId: args.barbershopId, phone, direction: "INBOUND" },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    const { barberWaWindowOpen } = await import("@/lib/barber/whatsapp-core");
    if (!barberWaWindowOpen(lastIn?.createdAt ?? null, args.now ?? new Date())) return false;

    const shop = await prisma.barbershop.findUnique({
      where: { id: args.barbershopId },
      select: { name: true, timezone: true },
    });
    if (!shop) return false;

    const { enqueueBarberMessage } = await import("@/lib/barber/whatsapp");
    const messageId = await enqueueBarberMessage({
      barbershopId: args.barbershopId,
      phone,
      body: bookingRejectedText({ shopName: shop.name, startAt: args.startAt, timezone: shop.timezone }),
      templateName: null,
      clientId: args.clientId,
      appointmentId: args.appointmentId,
    });
    return messageId !== null;
  } catch (err) {
    console.error(`[barber/solicitudes] aviso de rechazo no encolado (${args.appointmentId}):`, err);
    return false;
  }
}
