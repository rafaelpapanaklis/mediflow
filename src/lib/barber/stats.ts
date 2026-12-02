// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — estadísticas: el resumen del día (Inicio, todos los
// planes) y los reportes (Profesional, feature `analytics`).
//
// REGLAS DEL MÓDULO
//  · barbershopId sale SIEMPRE del BarberContext. El alcance multisede es el
//    de resolveBranchScope (branches.ts, punto único): la lista de sedes se
//    aplica como `IN (...)` y nunca puede quedar vacía ni undefined.
//  · Un rol BARBER ve SOLO lo suyo. El recorte lo hace resolveCommissionScope
//    (commissions.ts, el mismo que usa la nómina): sus ventas, sus visitas y
//    sus comisiones. Nunca el total de la barbería ni a otros barberos. Un
//    BARBER sin fila Barber ligada no ve dinero (barberIds = []).
//  · Dinero en Decimal. Los agregados se hacen EN LA BASE (SUM/COUNT/GROUP
//    BY); a JS solo llegan totales. Los SUM de Postgres vuelven como Decimal
//    y se redondean UNA vez con money() al armar el DTO.
//  · No se duplican reglas de negocio: el efectivo esperado del turno es
//    expectedCashFor (cash.ts) sobre el mismo agregado que hace la caja
//    (fondo + Σ total de tickets vivos en efectivo); el ticket cancelado es
//    CANCELLED_MARK / NOT_CANCELLED (commissions.ts / clients.ts); "por
//    cobrar" es la misma regla que las citas por cobrar de la caja (DONE sin
//    ticket vivo); la "visita" es la misma definición que clients.ts (cita
//    DONE o venta de mostrador con un servicio); el margen de un producto es
//    ingreso − qty × costo actual (inventory.ts).
//  · Rendimiento: Inicio se abre decenas de veces al día. Un solo
//    Promise.all de ≤ 6 lecturas por lote, sin N+1 y SIN `include`: Prisma
//    resuelve cada relación anidada con una sentencia aparte, así que las
//    lecturas con nombres relacionados (visitas de hoy, turno abierto) van en
//    SQL con JOIN y dejan UNA sentencia cada una (medido en la prueba de
//    integración: 6 sentencias para el dueño).
//  · Las fechas se cortan en la zona horaria de la barbería. Las columnas
//    son timestamp(3) SIN zona guardadas en UTC (así las crea Prisma y así
//    las crea sql/barber.sql), por eso el SQL hace
//    timezone(tz, timezone('UTC', col)) para pasar a hora local y los
//    límites se mandan como ISO → timestamptz → UTC naive (utcTs), que no
//    depende del TimeZone de la sesión de Postgres.
//
// Sin "server-only" a propósito (igual que cash.ts): las pruebas de
// integración lo importan con tsx contra Postgres real.
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  BarberForbiddenError,
  hasBarberPermission,
  type BarberContext,
  type BarberPermissionKey,
} from "@/lib/barber-auth";
import { resolveBranchScope } from "@/lib/barber/branches";
import { expectedCashFor, resolveBarberFeatures } from "@/lib/barber/cash";
import { autoDeOtroDiaSql, inicioDeHoy } from "@/lib/barber/turno-auto";
import { cambioPct, getDineroPeriodo, type DineroPeriodo } from "@/lib/barber/caja-dinero";
import { RESUMEN_INCOME_METHODS } from "@/lib/barber/caja-resumen";
import { cargarFotos } from "@/lib/barber/barberos-eliminados";
import { BARBER_PAYOUT_KINDS } from "@/lib/barber/caja-movimientos-core";
import {
  BarberCajaError,
  CANCELLED_MARK,
  D,
  DEFAULT_BARBER_TZ,
  ZERO,
  money,
  resolveCommissionScope,
  toNum,
  zonedMidnightUtc,
  zonedParts,
  type Money,
} from "@/lib/barber/commissions";
import { NOT_CANCELLED } from "@/lib/barber/clients";
import { BARBER_DEPOSIT_LINE_PREFIX, BARBER_DEPOSIT_REFUND_LINE_PREFIX } from "@/lib/barber/memberships-core";
import { BARBER_DEFAULT_DAY_END_MIN, BARBER_DEFAULT_DAY_START_MIN } from "@/lib/barber/agenda";
import { BARBER_REQUEST_SOURCES } from "@/lib/barber/whatsapp-core";
import {
  bookingBlockers,
  inicioBranchLabel,
  setupFlags,
  type BookingBlocker,
  type InicioBranchSetup,
} from "@/lib/barber/inicio-avisos";
import type {
  BarberAppointmentStatus,
  BarberCommissionType,
  BarberPaymentMethod,
} from "@/lib/barber/types";

// ── Alcance (sede + rol) ────────────────────────────────────────────────

export interface StatsScope {
  /** Sedes que entran en TODAS las lecturas (`barbershopId IN`). Nunca vacío. */
  branchIds: string[];
  /** Sede elegida; null = vista consolidada de la cadena. */
  activeBranchId: string | null;
  accessible: string[];
  consolidated: boolean;
  canConsolidate: boolean;
  /** true = rol BARBER: solo ve lo suyo. */
  selfOnly: boolean;
  /** null = todos los barberos; [] = ninguno (BARBER sin fila ligada). */
  barberIds: string[] | null;
}

export interface StatsScopeInput {
  /** Sede pedida (cookie o query). "all" = consolidado. Se valida SIEMPRE. */
  branchId?: string | null;
  /** Filtro opcional por barbero. Un BARBER solo puede pedir el suyo (403). */
  barberId?: string | null;
}

/**
 * Sede + barbero, los dos ejes del alcance, resueltos por los puntos únicos
 * del vertical: resolveBranchScope (sedes que la sesión puede ver) y
 * resolveCommissionScope (un BARBER solo se ve a sí mismo).
 */
export async function resolveStatsScope(
  ctx: BarberContext,
  input: StatsScopeInput = {},
): Promise<StatsScope> {
  const branch = await resolveBranchScope(ctx, input.branchId ?? null);
  const barber = resolveCommissionScope(ctx, input.barberId ?? null);
  return {
    branchIds: branch.branchIds.length > 0 ? branch.branchIds : [ctx.barbershopId],
    activeBranchId: branch.activeId,
    accessible: branch.accessible,
    consolidated: branch.isConsolidated,
    canConsolidate: branch.canConsolidate,
    selfOnly: barber.selfOnly,
    barberIds: barber.barberIds,
  };
}

function permUserOf(ctx: BarberContext) {
  return { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
}

function can(ctx: BarberContext, key: BarberPermissionKey): boolean {
  return hasBarberPermission(permUserOf(ctx), key);
}

/** Reportes: ver el dinero de la barbería (cash.view) o el propio (commissions.view). */
export function canViewReports(ctx: BarberContext): boolean {
  return can(ctx, "cash.view") || can(ctx, "commissions.view");
}

export function assertReportsAccess(ctx: BarberContext): void {
  if (!canViewReports(ctx)) throw new BarberForbiddenError("cash.view");
}

// ── Fechas en la zona de la barbería ────────────────────────────────────

function tzOf(ctx: BarberContext): string {
  return ctx.barbershop.timezone || DEFAULT_BARBER_TZ;
}

/** Medianoche (UTC instant) del día local de `now` desplazado `offsetDays`. */
export function shiftedDayStart(now: Date, tz: string, offsetDays: number): Date {
  const p = zonedParts(now, tz);
  return zonedMidnightUtc(p.y, p.m, p.d + offsetDays, tz);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** "YYYY-MM-DD" del instante visto desde la zona de la barbería. */
export function dateKeyInTz(date: Date, tz: string): string {
  const p = zonedParts(date, tz);
  return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
}

interface Ymd {
  y: number;
  m: number;
  d: number;
}

export function parseDateKey(value: unknown): Ymd | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

function ymdKey(v: Ymd): string {
  return `${v.y}-${pad2(v.m)}-${pad2(v.d)}`;
}

function ymdFromUtcDays(days: number): Ymd {
  const dt = new Date(days * 86_400_000);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

function ymdToUtcDays(v: Ymd): number {
  return Math.round(Date.UTC(v.y, v.m - 1, v.d) / 86_400_000);
}

/** Día de la semana (0 = domingo) de una fecha calendario. */
function weekdayOf(v: Ymd): number {
  return new Date(Date.UTC(v.y, v.m - 1, v.d)).getUTCDay();
}

/**
 * Horas muertas «solo hasta ahora» (m7 de ws6-t1). Para cada día de la semana
 * del periodo, hasta qué hora (exclusiva) ya se pudo atender:
 *   · si ese día de la semana ya ocurrió completo en el periodo → 24;
 *   · si su única aparición pasada es HOY → la hora en curso (cuentan las
 *     horas ya cerradas: a las 13:40 cuentan de las 0 a las 12);
 *   · si todavía no llega → no aparece en el mapa.
 * Fechas en días UTC desde epoch (ymdToUtcDays).
 */
export function horasYaPasadasPorDia(args: {
  fromDays: number;
  days: number;
  todayDays: number;
  nowHour: number;
}): Map<number, number> {
  const out = new Map<number, number>();
  for (let i = 0; i < args.days; i++) {
    const day = args.fromDays + i;
    if (day > args.todayDays) break;
    const dow = new Date(day * 86_400_000).getUTCDay();
    const hasta = day < args.todayDays ? 24 : Math.max(0, Math.min(24, Math.floor(args.nowHour)));
    out.set(dow, Math.max(out.get(dow) ?? 0, hasta));
  }
  return out;
}

// ── Fragmentos SQL ──────────────────────────────────────────────────────

/** Instante UTC como timestamp naive (la forma de las columnas), sin depender del TimeZone de la sesión. */
function utcTs(d: Date): Prisma.Sql {
  return Prisma.sql`timezone('UTC', ${d.toISOString()}::timestamptz)`;
}

/** Columna timestamp naive UTC → hora local de la barbería. */
function localTs(tz: string, column: string): Prisma.Sql {
  return Prisma.sql`timezone(${tz}, timezone('UTC', ${Prisma.raw(column)}))`;
}

/** Ticket vivo: la MISMA marca que isSaleCancelled / NOT_CANCELLED. */
function liveSale(alias: string): Prisma.Sql {
  const col = Prisma.raw(`${alias}."notes"`);
  return Prisma.sql`(${col} IS NULL OR ${col} NOT LIKE ${`${CANCELLED_MARK}%`})`;
}

/**
 * ¿Esta fila es un ticket de VENTA (para el ticket PROMEDIO)? La devolución de
 * un anticipo es un ticket de subtotal NEGATIVO: es un movimiento y SÍ se
 * cuenta en «Tickets» (D2 de Rafael, 15-nov: «debe estar el ticket con el
 * pago del anticipo y luego que fue reembolsado, o sea ambos movimientos»;
 * así Caja, Inicio y Reportes dan el MISMO número), pero no entra al
 * denominador del promedio: 3 cortes de $100 y una devolución de −$100 dan
 * 4 movimientos, ingreso $200 y promedio $66.67 (200 ÷ 3 ventas).
 */
function countsAsTicket(alias: string): Prisma.Sql {
  // La venta de una tarjeta de regalo (ws6-t1 regalo) es un ticket de
  // subtotal 0 que NO es venta: tampoco entra al denominador del promedio.
  const notes = Prisma.raw(`${alias}."notes"`);
  return Prisma.sql`(${Prisma.raw(`${alias}."subtotal"`)} >= 0 AND (${notes} IS NULL OR ${notes} NOT LIKE ${GIFT_CARD_TICKET_LIKE}))`;
}

/** Sello del ticket que vendió una tarjeta de regalo (memberships-core.giftCardTagNeedle). */
const GIFT_CARD_TICKET_LIKE = `%"k":"giftcard","gc":%`;

/**
 * «Anticipo aplicado · …»: la línea negativa que descuenta, al cobrar la cita,
 * el anticipo que ya se había cobrado en el mostrador. Es una forma de pago,
 * no un descuento.
 */
const DEPOSIT_CREDIT_LIKE = `${BARBER_DEPOSIT_LINE_PREFIX}%`;

/**
 * LATERAL con el anticipo aplicado (negativo, o NULL) de UN ticket: la misma
 * línea que Comisiones reconoce con isDepositLine (sin servicio ni producto).
 */
function depositCreditJoin(saleAlias: string, alias: string): Prisma.Sql {
  return Prisma.sql`
    LEFT JOIN LATERAL (
      SELECT SUM(dit."qty" * dit."unitPrice") AS credit
      FROM "barber_sale_items" dit
      WHERE dit."saleId" = ${Prisma.raw(`${saleAlias}."id"`)}
        AND dit."serviceId" IS NULL AND dit."productId" IS NULL
        AND dit."description" LIKE ${DEPOSIT_CREDIT_LIKE}
    ) ${Prisma.raw(alias)} ON TRUE`;
}

/**
 * «Producido» por los barberos: el valor de su trabajo. Es la MISMA cuenta que
 * la fila de Comisiones (commissions.ts → ledgerRowFor): Σ subtotal de sus
 * tickets SIN restar el anticipo aplicado —el servicio se hizo completo; la
 * otra parte ya se cobró en el mostrador—. Solo tickets con barbero: los de
 * mostrador (membresías, anticipos, devoluciones) no son trabajo de nadie.
 * No es el ingreso de la barbería: ese sigue siendo Σ subtotal, intacto.
 */
function producedSum(saleAlias: string, creditAlias: string): Prisma.Sql {
  const s = Prisma.raw(saleAlias);
  const dc = Prisma.raw(creditAlias);
  return Prisma.sql`COALESCE(SUM(CASE WHEN ${s}."barberId" IS NOT NULL THEN ${s}."subtotal" - COALESCE(${dc}.credit, 0) END), 0)`;
}

/** Recorte por barbero para una columna dada; [] = nada (AND FALSE). */
function barberFilter(column: string, barberIds: string[] | null): Prisma.Sql {
  if (barberIds === null) return Prisma.empty;
  if (barberIds.length === 0) return Prisma.sql`AND FALSE`;
  return Prisma.sql`AND ${Prisma.raw(column)} IN (${Prisma.join(barberIds)})`;
}

function barberWhere(barberIds: string[] | null): { barberId?: { in: string[] } } {
  return barberIds === null ? {} : { barberId: { in: barberIds } };
}

function intOf(v: unknown): number {
  const n = typeof v === "bigint" ? Number(v) : typeof v === "number" ? v : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Cambio % contra una base. Sin base POSITIVA no hay porcentaje (m7 de
 * ws6-t1): «+493.3 % vs. periodo anterior» contra −$150 no le dice nada al
 * dueño. Con base 0 o negativa, la tarjeta enseña el monto sin flecha.
 */
export function pctChange(current: Money, reference: Money): number | null {
  if (reference.lte(0)) return null;
  return current.minus(reference).div(reference).times(100).toDecimalPlaces(1).toNumber();
}

function ratioPct(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return new Prisma.Decimal(part).div(whole).times(100).toDecimalPlaces(1).toNumber();
}

// ═══════════════════════════════════════════════════════════════════════
// A. INICIO — el resumen del día
// ═══════════════════════════════════════════════════════════════════════

export interface InicioDayMoney {
  tickets: number;
  /** Σ subtotal (sin propina) = "Vendido" de la caja / "Producido" de comisiones. */
  revenue: number;
  /**
   * Lo producido por los barberos del alcance: sus tickets SIN restar el
   * anticipo aplicado. Es el «Producido» de Comisiones y lo que el rol Barbero
   * ve como «Tu producción de hoy». No es el ingreso (ver producedSum).
   */
  produced: number;
  tips: number;
  /** Σ total = revenue + tips (lo que entró). */
  total: number;
}

export interface InicioUpcoming {
  id: string;
  startAt: string;
  endAt: string;
  status: BarberAppointmentStatus;
  clientName: string | null;
  barberName: string | null;
  services: string;
}

export interface InicioCash {
  open: boolean;
  sessionId: string | null;
  openedAt: string | null;
  openedByName: string | null;
  /** fondo + Σ tickets en efectivo (summarizeSession). */
  expectedCash: number | null;
  openingAmount: number | null;
  ticketCount: number;
  salesTotal: number;
  tipsTotal: number;
  /**
   * Caja completa (ws6-t5): expectedCash ya es «lo que hay en el cajón ahora»
   * con gastos, retiros, entradas y pagos (summarizeSession, la cuenta de la
   * Caja). false/ausente = sin sql/barber_caja_completa.sql: fondo + efectivo.
   */
  full?: boolean;
  /** Día local (YYYY-MM-DD) en que se abrió, si NO es hoy: la caja quedó abierta. null = es de hoy. */
  staleSince?: string | null;
}

/**
 * Dinero completo de HOY (ws6-t5): solo con cash.view y el SQL de caja
 * completa pegado. Sale de caja-dinero.ts (cajaResumen de ws6-t1).
 */
export interface InicioMoney {
  /**
   * true = la lectura falló (M6 de la revisión ws6-t8): las cifras viajan en
   * null y la pantalla enseña «—», NUNCA una cuenta vieja que no cuadra.
   */
  unavailable?: boolean;
  /** Ingresos del negocio (= «Ingresos de hoy» de la banda: sin propinas). */
  income: number | null;
  /** Propinas de hoy: son de los barberos, se enseñan aparte. */
  tips: number | null;
  /** Gastos de hoy (todos los medios; los anulados no). */
  expenses: number | null;
  expensesCount: number | null;
  /** De esos gastos, los pagados en efectivo. */
  expensesCash: number | null;
  /** Lo que les toca hoy a los barberos (comisión + sueldo − renta), sin propinas. */
  barberCost: number | null;
  /** Lo ENTREGADO hoy a barberos (adelantos, comisión, sueldo, propinas): informativo. */
  payouts: number | null;
  /** Te queda hoy = ingresos − gastos − lo que les toca a los barberos. */
  profit: number | null;
  /**
   * true = sin «Ver comisiones» (decisión 2 del QA E): barberCost, payouts y
   * profit viajan en null A PROPÓSITO y la pantalla no pinta esos renglones
   * (no es una falla: no se enseña «—»).
   */
  noProfit?: boolean;
}

export interface InicioAlerts {
  barbersNoSchedule: { count: number; names: string[] } | null;
  lowStock: { count: number; names: string[] } | null;
  membershipsSoon: number | null;
  tomorrowPending: number | null;
  tomorrowTotal: number | null;
  publicRequests: number | null;
}

export interface InicioSetup {
  hasBarbers: boolean;
  hasSchedules: boolean;
  hasServices: boolean;
  hasAppointments: boolean;
  hasSales: boolean;
  hasWeb: boolean;
  /** Sin una sola visita ni venta: la barbería acaba de empezar. */
  isFresh: boolean;
  /** El plan trae reserva en línea: la liga /b/<slug>/reservar funciona. */
  publicBookingOn: boolean;
  /**
   * Reserva en línea activa y NI UN horario cargado en el alcance: la liga
   * pública existe pero nadie puede apartar. Inicio lo enseña como bloqueo,
   * no como un pendiente más. (La liga se arma en la página con el slug del
   * contexto: el resumen no lleva textos libres, solo números y banderas.)
   */
  bookingBlocked: boolean;
  /**
   * Sedes ACTIVAS del alcance donde nadie puede reservar, con su nombre y el
   * motivo (sin barberos / sin horario). Una sede cerrada nunca sale aquí.
   */
  bookingBlockers: BookingBlocker[];
  /** Sede que OPERAN Agenda, Horarios y Caja (ctx.barbershopId). */
  operatingBranchId: string;
  operatingBranchLabel: string;
  /** Nombre de la sede que se ve (null en «Toda la cadena»). */
  viewingLabel: string | null;
}

export interface InicioSummary {
  generatedAt: string;
  timezone: string;
  /** Día local que resume (YYYY-MM-DD). */
  date: string;
  scope: {
    branchIds: string[];
    activeBranchId: string | null;
    consolidated: boolean;
    canConsolidate: boolean;
    selfOnly: boolean;
    barberLinked: boolean;
  };
  can: {
    agenda: boolean;
    cash: boolean;
    cashManage: boolean;
    /**
     * ¿Viaja el dinero del día (today/compare)? cash.view, o commissions.view
     * para el Barbero (su producción). false = today/compare en ceros.
     */
    money: boolean;
    queue: boolean;
    reports: boolean;
    schedule: boolean;
    products: boolean;
    memberships: boolean;
    requests: boolean;
  };
  today: InicioDayMoney & { avgTicket: number | null };
  compare: {
    yesterday: InicioDayMoney;
    lastWeek: InicioDayMoney;
    vsYesterdayPct: number | null;
    vsLastWeekPct: number | null;
  };
  visits: {
    total: number;
    done: number;
    pending: number;
    inProgress: number;
    cancelled: number;
    noShow: number;
    /** Terminadas sin ticket vivo (misma regla que las "citas por cobrar" de la caja). */
    toCharge: number;
  } | null;
  upcoming: InicioUpcoming[];
  cash: InicioCash | null;
  /** null/ausente = no viaja (sin cash.view, rol Barbero o sin el SQL de caja completa). */
  money?: InicioMoney | null;
  queue: { waiting: number; called: number } | null;
  alerts: InicioAlerts;
  setup: InicioSetup;
}

interface DayMoneyRow {
  day: string;
  tickets: unknown;
  /** Tickets de venta (sin devoluciones): denominador del promedio. */
  sale_tickets?: unknown;
  subtotal: unknown;
  produced: unknown;
  tip: unknown;
  total: unknown;
}

interface TodayAppointmentRow {
  id: string;
  status: string;
  startAt: Date;
  endAt: Date;
  client_name: string | null;
  barber_name: string | null;
  services: string | null;
  charged: boolean;
}

interface OpenSessionRow {
  id: string;
  openedAt: Date;
  openingAmount: unknown;
  opened_by: string | null;
  tickets: unknown;
  sales_total: unknown;
  tips_total: unknown;
  cash_total: unknown;
}

interface AlertsRow {
  barbers_no_schedule: unknown;
  barbers_no_schedule_names: string | null;
  low_stock: unknown;
  low_stock_names: string | null;
  memberships_soon: unknown;
  tomorrow_pending: unknown;
  tomorrow_total: unknown;
  public_requests: unknown;
  has_barbers: boolean;
  has_schedules: boolean;
  has_services: boolean;
  has_appointments: boolean;
  has_sales: boolean;
  has_web: boolean;
}

function dayMoneyOf(row: DayMoneyRow | undefined): InicioDayMoney & { revenueDec: Money; producedDec: Money } {
  const revenueDec = money(D(row?.subtotal as never));
  const producedDec = money(D(row?.produced as never));
  return {
    tickets: intOf(row?.tickets),
    revenue: revenueDec.toNumber(),
    produced: producedDec.toNumber(),
    tips: toNum(D(row?.tip as never)),
    total: toNum(D(row?.total as never)),
    revenueDec,
    producedDec,
  };
}

function splitNames(raw: string | null): string[] {
  return (raw ?? "")
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface InicioOptions extends StatsScopeInput {
  /** Mapa de features del plan (getBarberPlan(...).features). Se resuelve si falta. */
  features?: Record<string, boolean>;
  now?: Date;
}

/**
 * Resumen del día para /barber/inicio. Lecturas a la base: UN lote de 5 en
 * paralelo (ventas por día, visitas de hoy con sus nombres, fila, avisos +
 * arranque en un solo SELECT, turno abierto con sus totales) más las 1-2 de
 * resolveBranchScope. Nada se lee por fila.
 */
interface BranchSetupRow {
  id: string;
  name: string;
  branchName: string | null;
  slug: string;
  isActive: boolean;
  has_barbers: boolean;
  has_schedules: boolean;
  has_services: boolean;
  has_web: boolean;
}

export async function getInicioSummary(ctx: BarberContext, opts: InicioOptions = {}): Promise<InicioSummary> {
  const now = opts.now ?? new Date();
  const tz = tzOf(ctx);
  const features = opts.features ?? (await resolveBarberFeatures(ctx));
  const scope = await resolveStatsScope(ctx, opts);
  const { branchIds, barberIds, selfOnly } = scope;

  const todayStart = shiftedDayStart(now, tz, 0);
  const tomorrowStart = shiftedDayStart(now, tz, 1);
  const dayAfterStart = shiftedDayStart(now, tz, 2);
  const weekAgoStart = shiftedDayStart(now, tz, -7);
  const weekAhead = new Date(now.getTime() + 7 * 86_400_000);
  const todayKey = dateKeyInTz(now, tz);
  const yesterdayKey = dateKeyInTz(shiftedDayStart(now, tz, -1), tz);
  const weekAgoKey = dateKeyInTz(weekAgoStart, tz);

  const canAgenda = can(ctx, "agenda.view");
  const canCash = features.cash === true && can(ctx, "cash.view") && !selfOnly;
  const canQueue = features.walkinQueue === true && can(ctx, "walkin.manage");
  const canSchedule = can(ctx, "schedule.manage") || can(ctx, "barbers.manage");
  const canProducts = features.products === true && can(ctx, "products.manage");
  const canMemberships = features.memberships === true && can(ctx, "memberships.manage");
  const canRequests = features.publicBooking === true && can(ctx, "requests.manage");
  const canReports = features.analytics === true && canViewReports(ctx);

  const ids = Prisma.join(branchIds);
  const cashShopId = scope.activeBranchId ?? ctx.barbershopId;
  // El día de la caja es el de SU sede (otra sede puede estar en otra zona).
  const inicioCaja = cashShopId === ctx.barbershopId ? todayStart : await inicioDeHoy(prisma, cashShopId, now);

  // Avisos de configuración POR SEDE (ws6-t6, 16-nov): una fila por sede del
  // alcance más la que opera la sesión, para poder nombrarlas.
  const sedeIds = Prisma.join(Array.from(new Set([...branchIds, ctx.barbershopId])));
  const branchRowsPromise = prisma.$queryRaw<BranchSetupRow[]>`
    SELECT s."id", s."name", s."branchName", s."slug", s."isActive",
      EXISTS (SELECT 1 FROM "barber_barbers" b WHERE b."barbershopId" = s."id" AND b."isActive" = TRUE) AS has_barbers,
      EXISTS (SELECT 1 FROM "barber_schedules" sc
                JOIN "barber_barbers" b ON b."id" = sc."barberId" AND b."isActive" = TRUE
              WHERE sc."barbershopId" = s."id" AND sc."isActive" = TRUE) AS has_schedules,
      EXISTS (SELECT 1 FROM "barber_services" sv WHERE sv."barbershopId" = s."id" AND sv."isActive" = TRUE) AS has_services,
      EXISTS (SELECT 1 FROM "barber_landing_configs" l WHERE l."barbershopId" = s."id" AND l."publishedAt" IS NOT NULL) AS has_web
    FROM "barber_shops" s
    WHERE s."id" IN (${sedeIds})
  `;

  const [dayRows, todayAppointments, queueGroups, alertsRows, openSessionRows] = await Promise.all([
    prisma.$queryRaw<DayMoneyRow[]>`
      SELECT to_char(${localTs(tz, 's."createdAt"')}, 'YYYY-MM-DD') AS day,
             COUNT(*) FILTER (WHERE ${liveSale("s")})::int AS tickets,
             COUNT(*) FILTER (WHERE ${liveSale("s")} AND ${countsAsTicket("s")})::int AS sale_tickets,
             COALESCE(SUM(s."subtotal"), 0) AS subtotal,
             ${producedSum("s", "dc")} AS produced,
             COALESCE(SUM(s."tip"), 0) AS tip,
             COALESCE(SUM(s."total"), 0) AS total
      FROM "barber_sales" s
      ${depositCreditJoin("s", "dc")}
      WHERE s."barbershopId" IN (${ids})
        AND s."createdAt" >= ${utcTs(weekAgoStart)}
        AND s."createdAt" < ${utcTs(tomorrowStart)}
        ${barberFilter('s."barberId"', barberIds)}
      GROUP BY 1
    `,
    // Visitas de HOY con cliente, barbero, servicios y si ya tienen ticket
    // vivo — en UNA sentencia (un `include` de Prisma serían seis).
    canAgenda
      ? prisma.$queryRaw<TodayAppointmentRow[]>`
          SELECT a."id", a."status"::text AS status, a."startAt", a."endAt",
                 COALESCE(c."name", a."clientName") AS client_name,
                 COALESCE(NULLIF(b."nickname", ''), b."name") AS barber_name,
                 (SELECT string_agg(sv."name", ', ' ORDER BY sv."name")
                    FROM "barber_appointment_services" aps
                    JOIN "barber_services" sv ON sv."id" = aps."serviceId"
                   WHERE aps."appointmentId" = a."id") AS services,
                 EXISTS (SELECT 1 FROM "barber_sales" s WHERE s."appointmentId" = a."id" AND ${liveSale("s")}) AS charged
          FROM "barber_appointments" a
          LEFT JOIN "barber_clients" c ON c."id" = a."clientId"
          LEFT JOIN "barber_barbers" b ON b."id" = a."barberId"
          WHERE a."barbershopId" IN (${ids})
            AND a."startAt" >= ${utcTs(todayStart)} AND a."startAt" < ${utcTs(tomorrowStart)}
            ${barberFilter('a."barberId"', barberIds)}
          ORDER BY a."startAt" ASC
        `
      : Promise.resolve([] as TodayAppointmentRow[]),
    canQueue
      ? prisma.barberWalkIn.groupBy({
          by: ["status"],
          // La fila es del día (fila-del-dia.ts): lo de ayer sin cerrar no está esperando.
          where: { barbershopId: { in: branchIds }, status: { in: ["WAITING", "CALLED"] }, joinedAt: { gte: todayStart } },
          _count: { _all: true },
        })
      : Promise.resolve([]),
    prisma.$queryRaw<AlertsRow[]>`
      SELECT
        (SELECT COUNT(*)::int FROM "barber_barbers" b
           JOIN "barber_shops" bs ON bs."id" = b."barbershopId" AND bs."isActive" = TRUE
           WHERE b."barbershopId" IN (${ids}) AND b."isActive" = TRUE
             AND NOT EXISTS (SELECT 1 FROM "barber_schedules" sc WHERE sc."barberId" = b."id" AND sc."isActive" = TRUE)
        ) AS barbers_no_schedule,
        (SELECT string_agg(x."name", '|' ORDER BY x."name") FROM (
           SELECT b."name" FROM "barber_barbers" b
           JOIN "barber_shops" bs ON bs."id" = b."barbershopId" AND bs."isActive" = TRUE
           WHERE b."barbershopId" IN (${ids}) AND b."isActive" = TRUE
             AND NOT EXISTS (SELECT 1 FROM "barber_schedules" sc WHERE sc."barberId" = b."id" AND sc."isActive" = TRUE)
           ORDER BY b."name" LIMIT 3) x
        ) AS barbers_no_schedule_names,
        (SELECT COUNT(*)::int FROM "barber_products" p
           WHERE p."barbershopId" IN (${ids}) AND p."isActive" = TRUE
             AND p."minStock" IS NOT NULL AND p."stock" <= p."minStock"
        ) AS low_stock,
        (SELECT string_agg(x."name", '|' ORDER BY x."stock", x."name") FROM (
           SELECT p."name", p."stock" FROM "barber_products" p
           WHERE p."barbershopId" IN (${ids}) AND p."isActive" = TRUE
             AND p."minStock" IS NOT NULL AND p."stock" <= p."minStock"
           ORDER BY p."stock", p."name" LIMIT 3) x
        ) AS low_stock_names,
        (SELECT COUNT(*)::int FROM "barber_client_memberships" m
           WHERE m."barbershopId" IN (${ids}) AND m."status" = 'ACTIVE'
             AND m."endAt" > ${utcTs(now)} AND m."endAt" <= ${utcTs(weekAhead)}
        ) AS memberships_soon,
        (SELECT COUNT(*)::int FROM "barber_appointments" a
           WHERE a."barbershopId" IN (${ids}) AND a."status" = 'PENDING'
             AND a."startAt" >= ${utcTs(tomorrowStart)} AND a."startAt" < ${utcTs(dayAfterStart)}
             ${barberFilter('a."barberId"', barberIds)}
        ) AS tomorrow_pending,
        (SELECT COUNT(*)::int FROM "barber_appointments" a
           WHERE a."barbershopId" IN (${ids}) AND a."status" IN ('PENDING', 'CONFIRMED')
             AND a."startAt" >= ${utcTs(tomorrowStart)} AND a."startAt" < ${utcTs(dayAfterStart)}
             ${barberFilter('a."barberId"', barberIds)}
        ) AS tomorrow_total,
        -- Solicitudes por atender: mismo criterio que la pantalla Solicitudes
        -- (web o bot), de BARBER_REQUEST_SOURCES. ::text porque la columna es
        -- un enum y los parámetros llegan como texto.
        (SELECT COUNT(*)::int FROM "barber_appointments" a
           WHERE a."barbershopId" IN (${ids})
             AND a."source"::text IN (${Prisma.join([...BARBER_REQUEST_SOURCES])})
             AND a."status" = 'PENDING'
             AND a."startAt" >= ${utcTs(now)}
        ) AS public_requests,
        EXISTS (SELECT 1 FROM "barber_barbers" b WHERE b."barbershopId" IN (${ids}) AND b."isActive" = TRUE) AS has_barbers,
        EXISTS (SELECT 1 FROM "barber_schedules" sc WHERE sc."barbershopId" IN (${ids}) AND sc."isActive" = TRUE) AS has_schedules,
        EXISTS (SELECT 1 FROM "barber_services" sv WHERE sv."barbershopId" IN (${ids}) AND sv."isActive" = TRUE) AS has_services,
        EXISTS (SELECT 1 FROM "barber_appointments" a WHERE a."barbershopId" IN (${ids})) AS has_appointments,
        EXISTS (SELECT 1 FROM "barber_sales" s WHERE s."barbershopId" IN (${ids})) AS has_sales,
        EXISTS (SELECT 1 FROM "barber_landing_configs" l WHERE l."barbershopId" IN (${ids}) AND l."publishedAt" IS NOT NULL) AS has_web
    `,
    // Turno abierto + sus totales (tickets vivos, vendido, propinas y
    // efectivo) en UNA sentencia. Mismo agregado que summarizeSession
    // (cash.ts): el efectivo esperado sale de expectedCashFor, abajo.
    canCash
      ? prisma.$queryRaw<OpenSessionRow[]>`
          SELECT cs."id", cs."openedAt", cs."openingAmount",
                 TRIM(u."firstName" || ' ' || u."lastName") AS opened_by,
                 COALESCE(sa.tickets, 0)::int AS tickets,
                 COALESCE(sa.sales_total, 0) AS sales_total,
                 COALESCE(sa.tips_total, 0) AS tips_total,
                 COALESCE(sa.cash_total, 0) AS cash_total
          FROM "barber_cash_sessions" cs
          JOIN "barber_users" u ON u."id" = cs."openedByUserId"
          LEFT JOIN LATERAL (
            SELECT COUNT(*) AS tickets,
                   SUM(s."subtotal") AS sales_total,
                   SUM(s."tip") AS tips_total,
                   SUM(CASE WHEN s."paymentMethod" = 'CASH' THEN s."total" ELSE 0 END) AS cash_total
            FROM "barber_sales" s
            WHERE s."cashSessionId" = cs."id" AND s."barbershopId" = cs."barbershopId" AND ${liveSale("s")}
          ) sa ON TRUE
          WHERE cs."barbershopId" = ${cashShopId} AND cs."closedAt" IS NULL
            -- El automático de otro día ya no es el turno de hoy (turno-auto.ts).
            AND NOT ${autoDeOtroDiaSql(inicioCaja, "cs")}
          ORDER BY cs."openedAt" DESC
          LIMIT 1
        `
      : Promise.resolve([] as OpenSessionRow[]),
  ]);
  const openSession = openSessionRows[0] ?? null;
  const branchRows = await branchRowsPromise;
  const branchSetups: InicioBranchSetup[] = branchRows.map((b) => ({
    id: b.id,
    label: inicioBranchLabel({ name: b.name, branchName: b.branchName }),
    slug: b.slug,
    isActive: b.isActive,
    hasBarbers: Boolean(b.has_barbers),
    hasSchedules: Boolean(b.has_schedules),
    hasServices: Boolean(b.has_services),
    hasWeb: Boolean(b.has_web),
  }));
  const enAlcance = branchSetups.filter((b) => branchIds.includes(b.id));
  const operating = branchSetups.find((b) => b.id === ctx.barbershopId);
  const viewing = scope.consolidated ? null : enAlcance[0] ?? null;
  const flags = setupFlags(enAlcance);
  const blockers = bookingBlockers(enAlcance, features.publicBooking === true);

  // Dinero del día (auditoría de permisos 16-nov, G2): antes viajaba a TODA
  // persona del panel. Quien no tiene «Ver caja» (o el Barbero sin «Ver
  // comisiones», que es lo suyo) recibe ceros y can.money=false; la pantalla
  // no pinta la banda de dinero.
  const canMoney = selfOnly ? can(ctx, "commissions.view") : can(ctx, "cash.view");
  const byDay = new Map<string, (typeof dayRows)[number]>(canMoney ? dayRows.map((r) => [r.day, r] as const) : []);
  const today = dayMoneyOf(byDay.get(todayKey));
  const yesterday = dayMoneyOf(byDay.get(yesterdayKey));
  const lastWeek = dayMoneyOf(byDay.get(weekAgoKey));
  // El promedio se saca de la cifra que la persona tiene delante: la barbería
  // ve su ingreso; el rol Barbero ve su producción (ver producedSum).
  const avgBase = selfOnly ? today.producedDec : today.revenueDec;
  const todaySales = intOf(byDay.get(todayKey)?.sale_tickets ?? byDay.get(todayKey)?.tickets);
  const avgTicket = todaySales > 0 ? toNum(avgBase.div(todaySales)) : null;

  // Visitas de hoy: conteos (no dinero) sobre las filas del día.
  let visits: InicioSummary["visits"] = null;
  const upcoming: InicioUpcoming[] = [];
  if (canAgenda) {
    const v = { total: 0, done: 0, pending: 0, inProgress: 0, cancelled: 0, noShow: 0, toCharge: 0 };
    const nowMs = now.getTime();
    const candidates: TodayAppointmentRow[] = [];
    for (const a of todayAppointments) {
      v.total += 1;
      switch (a.status as BarberAppointmentStatus) {
        case "DONE":
          v.done += 1;
          if (!a.charged) v.toCharge += 1;
          break;
        case "IN_PROGRESS":
          v.inProgress += 1;
          candidates.push(a);
          break;
        case "PENDING":
        case "CONFIRMED":
          v.pending += 1;
          if (new Date(a.endAt).getTime() >= nowMs) candidates.push(a);
          break;
        case "CANCELLED":
          v.cancelled += 1;
          break;
        case "NO_SHOW":
          v.noShow += 1;
          break;
      }
    }
    visits = v;
    for (const a of candidates.slice(0, 3)) {
      upcoming.push({
        id: a.id,
        startAt: new Date(a.startAt).toISOString(),
        endAt: new Date(a.endAt).toISOString(),
        status: a.status as BarberAppointmentStatus,
        clientName: a.client_name ?? null,
        barberName: a.barber_name ?? null,
        services: a.services ?? "",
      });
    }
  }

  let queue: InicioSummary["queue"] = null;
  if (canQueue) {
    const q = { waiting: 0, called: 0 };
    for (const g of queueGroups) {
      if (g.status === "WAITING") q.waiting = g._count._all;
      if (g.status === "CALLED") q.called = g._count._all;
    }
    queue = q;
  }

  const ar = alertsRows[0];
  // Cambios de horario pedidos desde «Mi cuenta» y por aprobar (ws6-t4): se
  // suman al aviso de solicitudes, que lleva a la misma pantalla. Tabla
  // opcional (sql/barber_reagendar.sql): sin ella, 0 y sin consulta fallida.
  let pendingReschedules = 0;
  // Solicitudes por atender: la MISMA cuenta que la pestaña Pendientes
  // (contarSolicitudesPorAtender: mismo where y sin los acompañantes de un
  // grupo). La de la sentencia de arriba queda de respaldo si ésta falla.
  let publicRequests = intOf(ar?.public_requests);
  // Las dos cuentas van a la vez (revisión r1): eran 3–4 viajes en serie.
  if (canRequests) {
    const [solicitudes, cambios] = await Promise.all([
      import("@/lib/barber/booking")
        .then((m) => m.contarSolicitudesPorAtender(branchIds, now))
        .catch((e) => {
          console.warn("[barber/stats] no se pudieron contar las solicitudes:", (e as Error)?.message ?? e);
          return null;
        }),
      import("@/lib/barber/reagendar")
        .then((m) => m.countPendingReschedules(branchIds, now))
        .catch(() => 0),
    ]);
    if (solicitudes !== null) publicRequests = solicitudes;
    pendingReschedules = cambios;
  }
  const alerts: InicioAlerts = {
    barbersNoSchedule: canSchedule
      ? { count: intOf(ar?.barbers_no_schedule), names: splitNames(ar?.barbers_no_schedule_names ?? null) }
      : null,
    lowStock: canProducts
      ? { count: intOf(ar?.low_stock), names: splitNames(ar?.low_stock_names ?? null) }
      : null,
    membershipsSoon: canMemberships ? intOf(ar?.memberships_soon) : null,
    tomorrowPending: canAgenda ? intOf(ar?.tomorrow_pending) : null,
    tomorrowTotal: canAgenda ? intOf(ar?.tomorrow_total) : null,
    publicRequests: canRequests ? publicRequests + pendingReschedules : null,
  };

  const setup: InicioSetup = {
    // Sobre las sedes ACTIVAS del alcance (una cerrada no tiene pendientes).
    hasBarbers: flags ? flags.hasBarbers : Boolean(ar?.has_barbers),
    hasSchedules: flags ? flags.hasSchedules : Boolean(ar?.has_schedules),
    hasServices: flags ? flags.hasServices : Boolean(ar?.has_services),
    hasAppointments: Boolean(ar?.has_appointments),
    hasSales: Boolean(ar?.has_sales),
    hasWeb: flags ? flags.hasWeb : Boolean(ar?.has_web),
    // «Primeros pasos» no se ofrece viendo una sede cerrada.
    isFresh: flags !== null && !ar?.has_appointments && !ar?.has_sales,
    publicBookingOn: features.publicBooking === true,
    // La página /b/<slug> existe para toda barbería activa (con o sin
    // editor), así que el bloqueo no depende de "publicada": depende de que
    // la reserva en línea esté encendida y no haya un solo horario.
    bookingBlocked: blockers.length > 0,
    bookingBlockers: blockers,
    operatingBranchId: ctx.barbershopId,
    operatingBranchLabel: operating?.label ?? ctx.barbershop.name,
    viewingLabel: viewing?.label ?? null,
  };

  // Caja completa (ws6-t5): gastos, pagos y «te queda» de hoy, y el cajón con
  // TODOS sus movimientos. Las cuentas son las de la Caja (cajaResumen vía
  // getDineroPeriodo). Sin el SQL pegado, money = null y
  // la tarjeta de caja se queda con la cuenta de siempre. Si la lectura
  // falla, Inicio se pinta igual sin esto (no tumba la pantalla de entrada).
  let money: InicioMoney | null = null;
  let fullExpected: number | null = null;
  let staleSince: string | null = null;
  let dineroFailed = false;
  // Decisión 2 del QA E: la Ganancia y lo que les toca a los barberos son de «Ver comisiones».
  const canProfit = can(ctx, "commissions.view");
  if (canCash) {
    const r = await getDineroPeriodo(
      ctx,
      branchIds,
      { from: todayStart, to: tomorrowStart },
      {
        openSession: openSession
          ? {
              id: openSession.id,
              barbershopId: cashShopId,
              openingAmount: D(openSession.openingAmount as never),
              openedAt: new Date(openSession.openedAt),
            }
          : null,
        now,
        withProfit: canProfit,
      },
    ).catch((e: unknown) => {
      // M6 (revisión ws6-t8): si falla, se registra y la pantalla enseña «—».
      // Nunca se vuelve en silencio a la cuenta sin movimientos (no cuadra con Caja).
      console.error("[barber/inicio] dinero de hoy: falló la lectura, se enseña «—»", e);
      return "error" as const;
    });
    if (r === "error") {
      dineroFailed = true;
      money = {
        unavailable: true,
        income: null,
        tips: null,
        expenses: null,
        expensesCount: null,
        expensesCash: null,
        barberCost: null,
        payouts: null,
        profit: null,
      };
    } else if (r) {
      const d = r.dinero;
      money = {
        income: d.income,
        tips: d.tips,
        expenses: d.expenses.total,
        expensesCount: d.expenses.count,
        expensesCash: d.expenses.cash,
        barberCost: canProfit && d.barberCost ? d.barberCost.total : null,
        payouts: canProfit ? d.payouts.total : null,
        profit: canProfit ? d.profit : null,
        ...(canProfit ? {} : { noProfit: true }),
      };
      fullExpected = r.openExpected;
    }
    if (money && openSession) {
      const openedDay = dateKeyInTz(new Date(openSession.openedAt), tz);
      staleSince = openedDay !== todayKey ? openedDay : null;
    }
  }

  const cash: InicioCash | null = canCash
    ? openSession
      ? {
          open: true,
          sessionId: openSession.id,
          openedAt: new Date(openSession.openedAt).toISOString(),
          openedByName: openSession.opened_by || "—",
          // MISMA regla que la caja: con el SQL de caja completa, el esperado
          // del turno con sus movimientos (cajaResumen); sin él, fondo +
          // Σ total de tickets vivos en efectivo. Si la lectura de caja
          // completa FALLÓ: null («—»), nunca la cuenta sin movimientos (M6).
          expectedCash: dineroFailed
            ? null
            : fullExpected ?? toNum(expectedCashFor(D(openSession.openingAmount as never), D(openSession.cash_total as never))),
          openingAmount: toNum(D(openSession.openingAmount as never)),
          ticketCount: intOf(openSession.tickets),
          salesTotal: toNum(D(openSession.sales_total as never)),
          tipsTotal: toNum(D(openSession.tips_total as never)),
          ...(money ? { full: dineroFailed || fullExpected !== null, staleSince } : {}),
        }
      : {
          open: false,
          sessionId: null,
          openedAt: null,
          openedByName: null,
          expectedCash: null,
          openingAmount: null,
          ticketCount: 0,
          salesTotal: 0,
          tipsTotal: 0,
        }
    : null;

  return {
    generatedAt: now.toISOString(),
    timezone: tz,
    date: todayKey,
    scope: {
      branchIds,
      activeBranchId: scope.activeBranchId,
      consolidated: scope.consolidated,
      canConsolidate: scope.canConsolidate,
      selfOnly,
      barberLinked: !selfOnly || Boolean(ctx.barber),
    },
    can: {
      agenda: canAgenda,
      cash: canCash,
      cashManage: can(ctx, "cash.manage"),
      money: canMoney,
      queue: canQueue,
      reports: canReports,
      schedule: canSchedule,
      products: canProducts,
      memberships: canMemberships,
      requests: canRequests,
    },
    today: { tickets: today.tickets, revenue: today.revenue, produced: today.produced, tips: today.tips, total: today.total, avgTicket },
    compare: {
      yesterday: { tickets: yesterday.tickets, revenue: yesterday.revenue, produced: yesterday.produced, tips: yesterday.tips, total: yesterday.total },
      lastWeek: { tickets: lastWeek.tickets, revenue: lastWeek.revenue, produced: lastWeek.produced, tips: lastWeek.tips, total: lastWeek.total },
      // El rol Barbero ve su PRODUCCIÓN como cifra principal, así que su
      // «vs. ayer» compara producción con producción. La barbería: ingresos.
      vsYesterdayPct: selfOnly ? pctChange(today.producedDec, yesterday.producedDec) : pctChange(today.revenueDec, yesterday.revenueDec),
      vsLastWeekPct: selfOnly ? pctChange(today.producedDec, lastWeek.producedDec) : pctChange(today.revenueDec, lastWeek.revenueDec),
    },
    visits,
    upcoming,
    cash,
    ...(money ? { money } : {}),
    queue,
    alerts,
    setup,
  };
}

// ═══════════════════════════════════════════════════════════════════════
// B. REPORTES — feature `analytics` (Profesional). El gate de plan lo
// aplican la página y la ruta con gating.ts (assertBarberFeature); aquí se
// aplican permiso y alcance.
// ═══════════════════════════════════════════════════════════════════════

export type ReportRangeKey = "today" | "week" | "month" | "custom";

export interface ReportPeriod {
  key: ReportRangeKey;
  /** Primer y último día locales, inclusive (YYYY-MM-DD). */
  from: string;
  to: string;
  /** Instantes UTC [start, end). */
  start: string;
  end: string;
  days: number;
  /** Periodo anterior de la misma longitud (para la comparativa). */
  prevFrom: string;
  prevTo: string;
}

export const REPORT_MAX_DAYS = 366;

/** Ventana de "volvió dentro de X días" de la retención. */
export const REPORT_RETURN_WINDOW_DAYS = 30;

export function resolveReportPeriod(
  input: { range?: string | null; from?: string | null; to?: string | null },
  tz: string,
  now: Date = new Date(),
): ReportPeriod {
  const p = zonedParts(now, tz);
  const today: Ymd = { y: p.y, m: p.m, d: p.d };
  const todayDays = ymdToUtcDays(today);

  let key: ReportRangeKey = "month";
  let fromYmd: Ymd = { y: p.y, m: p.m, d: 1 };
  let toYmd: Ymd = today;

  const range = typeof input.range === "string" ? input.range : "";
  if (range === "today") {
    key = "today";
    fromYmd = today;
  } else if (range === "week") {
    key = "week";
    // Semana calendario: del lunes a hoy (domingo = 0 → 6 días atrás).
    const wd = weekdayOf(today);
    const back = wd === 0 ? 6 : wd - 1;
    fromYmd = ymdFromUtcDays(todayDays - back);
  } else if (range === "custom") {
    const f = parseDateKey(input.from);
    const t = parseDateKey(input.to);
    if (f && t) {
      key = "custom";
      let fd = ymdToUtcDays(f);
      let td = ymdToUtcDays(t);
      if (td < fd) [fd, td] = [td, fd];
      if (td - fd + 1 > REPORT_MAX_DAYS) fd = td - (REPORT_MAX_DAYS - 1);
      fromYmd = ymdFromUtcDays(fd);
      toYmd = ymdFromUtcDays(td);
    }
  }

  const fromDays = ymdToUtcDays(fromYmd);
  const toDays = ymdToUtcDays(toYmd);
  const days = toDays - fromDays + 1;
  const endYmd = ymdFromUtcDays(toDays + 1);
  const prevTo = ymdFromUtcDays(fromDays - 1);
  const prevFrom = ymdFromUtcDays(fromDays - days);

  return {
    key,
    from: ymdKey(fromYmd),
    to: ymdKey(toYmd),
    start: zonedMidnightUtc(fromYmd.y, fromYmd.m, fromYmd.d, tz).toISOString(),
    end: zonedMidnightUtc(endYmd.y, endYmd.m, endYmd.d, tz).toISOString(),
    days,
    prevFrom: ymdKey(prevFrom),
    prevTo: ymdKey(prevTo),
  };
}

export interface ReportDayRow {
  day: string;
  tickets: number;
  /** Servicios NETOS de descuentos. NO incluye membresías ni anticipos. */
  services: number;
  products: number;
  /**
   * Membresías y anticipos: lo que no es un servicio ni un producto ni un
   * descuento. Suma las membresías vendidas y los anticipos recibidos, y
   * resta los anticipos aplicados al cobrar la cita y los devueltos (puede
   * ser negativo). Servicios + Productos + esto = Ingresos.
   */
  other: number;
  tips: number;
  /** Descuentos aplicados (positivo). */
  discounts: number;
  /** Σ subtotal (sin propina). */
  revenue: number;
  /** Σ total (con propina). */
  total: number;
}

export interface ReportBarberRow {
  /** De un barbero ELIMINADO (ws6-t1 M1): el id de su foto. */
  barberId: string;
  name: string;
  /**
   * Barbero ELIMINADO (ws6-t1 M1): sus tickets y comisiones se quedaron sin
   * barbero, con su dinero; la pantalla lo rotula «Barbero eliminado (nombre)»
   * y así la tabla sigue cuadrando con el total.
   */
  deleted?: boolean;
  nickname: string | null;
  isActive: boolean;
  commissionType: BarberCommissionType;
  tickets: number;
  /** El MISMO «Producido» de Comisiones: sin restar el anticipo aplicado (ver producedSum). */
  produced: number;
  tips: number;
  avgTicket: number | null;
  /** null = sin permiso commissions.view (la columna no viaja). */
  commission: number | null;
  /**
   * Caja completa (ws6-t5): lo que se le pagó en el periodo (adelantos,
   * comisión, sueldo, otro) y, de eso, los adelantos/vales. Ausente = sin
   * cash.view o sin el SQL de caja completa (la columna no viaja).
   */
  paidOut?: number;
  /** De lo pagado: lo que salió del cajón / lo pagado fuera de caja (decisión 1 del QA E). */
  paidDrawer?: number;
  paidOutside?: number;
  advances?: number;
}

/**
 * «Ingresos y gastos» de Reportes (ws6-t5). Las cuentas salen de cajaResumen
 * (ws6-t1) vía caja-dinero.ts. Es de TODA la sede (o la cadena): el filtro
 * de barbero no la recorta (barberFiltered lo avisa).
 */
export interface ReportCashFlow {
  current: DineroPeriodo;
  /** profit null = no viaja (sin «Ver comisiones»). */
  previous: { income: number; expenses: number; payouts: number; profit: number | null };
  /** Ganancia vs. el periodo anterior de la misma longitud. null = el anterior fue 0. */
  vsPrevProfitPct: number | null;
  vsPrevExpensesPct: number | null;
  barberFiltered: boolean;
}

export interface ReportItemRow {
  id: string;
  kind: "service" | "product";
  name: string;
  qty: number;
  revenue: number;
  /** Solo productos con costo: revenue − qty × costo actual. */
  cost: number | null;
  margin: number | null;
  marginPct: number | null;
  /** % del ingreso de su tipo (servicios o productos). */
  share: number | null;
}

export interface ReportHeatCell {
  /** 0 = domingo (criterio JS y BarberSchedule.dayOfWeek). */
  dow: number;
  hour: number;
  visits: number;
}

export interface ReportOccupancy {
  cells: ReportHeatCell[];
  /** Horas [hourFrom, hourTo) que pinta la rejilla (del horario cargado). */
  hourFrom: number;
  hourTo: number;
  /** Por día de la semana: rango de horas abiertas según BarberSchedule (null = cerrado). */
  openHours: Array<{ dow: number; from: number; to: number } | null>;
  maxVisits: number;
  totalVisits: number;
  /** Celdas abiertas (según horario) sin una sola visita en el periodo. */
  deadSlots: Array<{ dow: number; hour: number }>;
  openSlots: number;
  peak: ReportHeatCell[];
}

export interface ReportNoShowRow {
  key: string;
  name: string | null;
  phone: string | null;
  count: number;
  lastAt: string | null;
}

export interface ReportNoShows {
  count: number;
  done: number;
  cancelled: number;
  /** no-shows / (no-shows + terminadas), en %. */
  rate: number | null;
  /** Quiénes reinciden: 2+ en el periodo. */
  repeat: ReportNoShowRow[];
}

export interface ReportRetention {
  newClients: number;
  returningClients: number;
  newReturned: number;
  windowDays: number;
  /** newReturned / newClients, en %. */
  returnRate: number | null;
}

export interface ReportPayment {
  method: BarberPaymentMethod;
  count: number;
  revenue: number;
  tips: number;
  total: number;
  /** % del total cobrado. */
  share: number | null;
}

export interface ReportsSummary {
  generatedAt: string;
  timezone: string;
  period: ReportPeriod;
  /** barberIds: barbero(s) filtrados (null = todos). La pantalla los usa para marcar el filtro y armar el CSV. */
  scope: InicioSummary["scope"] & { barberIds: string[] | null };
  /** productCost: ve costo y margen de productos (products.manage); sin él viajan en null. */
  can: { commissions: boolean; products: boolean; productCost?: boolean };
  totals: {
    tickets: number;
    services: number;
    products: number;
    /** Membresías y anticipos (ver ReportDayRow.other). */
    other: number;
    tips: number;
    discounts: number;
    revenue: number;
    total: number;
    avgTicket: number | null;
    prevRevenue: number;
    vsPrevPct: number | null;
  };
  byDay: ReportDayRow[];
  byBarber: ReportBarberRow[];
  topServices: ReportItemRow[];
  topProducts: ReportItemRow[];
  occupancy: ReportOccupancy;
  noShows: ReportNoShows;
  retention: ReportRetention;
  payments: ReportPayment[];
  /** Ausente/null = no viaja: sin cash.view, rol Barbero, plan sin caja o sin el SQL de caja completa. */
  cashFlow?: ReportCashFlow | null;
}

export interface ReportsOptions extends StatsScopeInput {
  range?: string | null;
  from?: string | null;
  to?: string | null;
  features?: Record<string, boolean>;
  now?: Date;
}

interface ReportDaySql {
  day: string;
  tickets: unknown;
  /** Tickets de venta (sin devoluciones): denominador del promedio. */
  sale_tickets?: unknown;
  services: unknown;
  products: unknown;
  adjustments: unknown;
  /** Solo los descuentos de verdad (negativo): sin el anticipo aplicado. */
  discounts: unknown;
  tips: unknown;
  revenue: unknown;
  total: unknown;
}

/**
 * Líneas sin servicio ni producto que NO son un descuento: el crédito del
 * anticipo («Anticipo aplicado · …», negativo) y los tickets de mostrador
 * («Venta de membresía», «Anticipo recibido», positivos). Siguen entrando al
 * ingreso neto del día —por eso Servicios + Productos = Ingresos—, pero ya
 * no inflan ni esconden la cifra de «Descuentos».
 */
/** La devolución de un anticipo (ticket negativo) tampoco es un descuento. */
const DEPOSIT_REFUND_LIKE = `${BARBER_DEPOSIT_REFUND_LINE_PREFIX}%`;

interface ReportBarberSql {
  id: string;
  name: string;
  nickname: string | null;
  isActive: boolean;
  commissionType: string;
  tickets: unknown;
  produced: unknown;
  tips: unknown;
  commission: unknown;
}

interface ReportItemSql {
  serviceId: string | null;
  productId: string | null;
  name: string | null;
  qty: unknown;
  revenue: unknown;
  cost: unknown;
}

interface ReportHeatSql {
  dow: unknown;
  hour: unknown;
  visits: unknown;
}

interface ReportNoShowSql {
  key: string;
  name: string | null;
  phone: string | null;
  no_shows: unknown;
  last_at: Date | null;
}

interface ReportRetentionSql {
  new_clients: unknown;
  returning_clients: unknown;
  new_returned: unknown;
}

/**
 * Reportes del periodo. Lecturas a la base: lote 1 de 6 (ingresos por día, por
 * barbero, servicios+productos, ocupación, no-shows, estados) + lote 2 de 4
 * (retención, métodos de pago, periodo anterior, horario). Nada por fila.
 */
export async function getReportsSummary(ctx: BarberContext, opts: ReportsOptions = {}): Promise<ReportsSummary> {
  assertReportsAccess(ctx);
  const now = opts.now ?? new Date();
  const tz = tzOf(ctx);
  const features = opts.features ?? (await resolveBarberFeatures(ctx));
  const scope = await resolveStatsScope(ctx, opts);
  const { branchIds, barberIds, selfOnly } = scope;
  const period = resolveReportPeriod(opts, tz, now);
  const start = new Date(period.start);
  const end = new Date(period.end);
  const prevStart = (() => {
    const v = parseDateKey(period.prevFrom)!;
    return zonedMidnightUtc(v.y, v.m, v.d, tz);
  })();

  const includeCommission = can(ctx, "commissions.view");
  const includeProducts = features.products === true;
  // Costo y margen de productos: solo quien administra el catálogo (QA B,
  // 15-nov). Recepción y el Barbero veían «Margen $109.50 (54.9%)» aquí y la
  // columna Costo en el CSV, aunque en Productos ya no les llega el costo.
  const includeProductCost = can(ctx, "products.manage");
  const ids = Prisma.join(branchIds);
  const rangeSql = (col: string) =>
    Prisma.sql`${Prisma.raw(col)} >= ${utcTs(start)} AND ${Prisma.raw(col)} < ${utcTs(end)}`;

  const [dayRows, barberRows, itemRows, heatRows, noShowRows, statusGroups] = await Promise.all([
    prisma.$queryRaw<ReportDaySql[]>`
      SELECT to_char(${localTs(tz, 's."createdAt"')}, 'YYYY-MM-DD') AS day,
             COUNT(*)::int AS tickets,
             COUNT(*) FILTER (WHERE ${countsAsTicket("s")})::int AS sale_tickets,
             COALESCE(SUM(i.services), 0) AS services,
             COALESCE(SUM(i.products), 0) AS products,
             COALESCE(SUM(i.adjustments), 0) AS adjustments,
             COALESCE(SUM(i.discounts), 0) AS discounts,
             COALESCE(SUM(s."tip"), 0) AS tips,
             COALESCE(SUM(s."subtotal"), 0) AS revenue,
             COALESCE(SUM(s."total"), 0) AS total
      FROM "barber_sales" s
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(CASE WHEN it."serviceId" IS NOT NULL THEN it."qty" * it."unitPrice" END), 0) AS services,
               COALESCE(SUM(CASE WHEN it."productId" IS NOT NULL THEN it."qty" * it."unitPrice" END), 0) AS products,
               COALESCE(SUM(CASE WHEN it."serviceId" IS NULL AND it."productId" IS NULL THEN it."qty" * it."unitPrice" END), 0) AS adjustments,
               COALESCE(SUM(CASE WHEN it."serviceId" IS NULL AND it."productId" IS NULL AND it."unitPrice" < 0
                                  AND it."description" NOT LIKE ${DEPOSIT_CREDIT_LIKE}
                                  AND it."description" NOT LIKE ${DEPOSIT_REFUND_LIKE}
                                 THEN it."qty" * it."unitPrice" END), 0) AS discounts
        FROM "barber_sale_items" it WHERE it."saleId" = s."id"
      ) i ON TRUE
      WHERE s."barbershopId" IN (${ids}) AND ${rangeSql('s."createdAt"')} AND ${liveSale("s")}
        ${barberFilter('s."barberId"', barberIds)}
      GROUP BY 1
      ORDER BY 1
    `,
    prisma.$queryRaw<ReportBarberSql[]>`
      SELECT b."id", b."name", b."nickname", b."isActive", b."commissionType"::text AS "commissionType",
             COALESCE(sa.tickets, 0)::int AS tickets,
             COALESCE(sa.produced, 0) AS produced,
             COALESCE(sa.tips, 0) AS tips,
             COALESCE(ce.amount, 0) AS commission
      FROM "barber_barbers" b
      LEFT JOIN LATERAL (
        SELECT COUNT(*) FILTER (WHERE ${countsAsTicket("s")}) AS tickets, ${producedSum("s", "dc")} AS produced, SUM(s."tip") AS tips
        FROM "barber_sales" s
        ${depositCreditJoin("s", "dc")}
        WHERE s."barberId" = b."id" AND s."barbershopId" IN (${ids}) AND ${rangeSql('s."createdAt"')} AND ${liveSale("s")}
      ) sa ON TRUE
      LEFT JOIN LATERAL (
        SELECT SUM(e."amount") AS amount
        FROM "barber_commission_entries" e
        WHERE e."barberId" = b."id" AND e."barbershopId" IN (${ids}) AND ${rangeSql('e."createdAt"')}
      ) ce ON TRUE
      WHERE b."barbershopId" IN (${ids}) ${barberFilter('b."id"', barberIds)}
      ORDER BY COALESCE(sa.produced, 0) DESC, b."name" ASC
    `,
    prisma.$queryRaw<ReportItemSql[]>`
      SELECT it."serviceId", it."productId", COALESCE(sv."name", pr."name") AS name,
             SUM(it."qty")::int AS qty,
             COALESCE(SUM(it."qty" * it."unitPrice"), 0) AS revenue,
             CASE WHEN it."productId" IS NOT NULL AND pr."cost" IS NOT NULL THEN SUM(it."qty" * pr."cost") END AS cost
      FROM "barber_sale_items" it
      JOIN "barber_sales" s ON s."id" = it."saleId"
      LEFT JOIN "barber_services" sv ON sv."id" = it."serviceId"
      LEFT JOIN "barber_products" pr ON pr."id" = it."productId"
      WHERE s."barbershopId" IN (${ids}) AND ${rangeSql('s."createdAt"')} AND ${liveSale("s")}
        AND (it."serviceId" IS NOT NULL OR it."productId" IS NOT NULL)
        ${barberFilter('s."barberId"', barberIds)}
      GROUP BY it."serviceId", it."productId", sv."name", pr."name", pr."cost"
      ORDER BY revenue DESC, qty DESC
      LIMIT 60
    `,
    prisma.$queryRaw<ReportHeatSql[]>`
      SELECT v.dow, v.hour, COUNT(*)::int AS visits FROM (
        SELECT EXTRACT(DOW FROM ${localTs(tz, 'a."startAt"')})::int AS dow,
               EXTRACT(HOUR FROM ${localTs(tz, 'a."startAt"')})::int AS hour
        FROM "barber_appointments" a
        WHERE a."barbershopId" IN (${ids}) AND a."status" IN ('DONE', 'IN_PROGRESS') AND ${rangeSql('a."startAt"')}
          ${barberFilter('a."barberId"', barberIds)}
        UNION ALL
        SELECT EXTRACT(DOW FROM ${localTs(tz, 's."createdAt"')})::int AS dow,
               EXTRACT(HOUR FROM ${localTs(tz, 's."createdAt"')})::int AS hour
        FROM "barber_sales" s
        WHERE s."barbershopId" IN (${ids}) AND s."appointmentId" IS NULL AND ${rangeSql('s."createdAt"')} AND ${liveSale("s")}
          AND EXISTS (SELECT 1 FROM "barber_sale_items" it WHERE it."saleId" = s."id" AND it."serviceId" IS NOT NULL)
          ${barberFilter('s."barberId"', barberIds)}
      ) v
      GROUP BY v.dow, v.hour
    `,
    prisma.$queryRaw<ReportNoShowSql[]>`
      SELECT x.key, MAX(x.name) AS name, MAX(x.phone) AS phone, COUNT(*)::int AS no_shows, MAX(x.at) AS last_at FROM (
        SELECT COALESCE(a."clientId",
                        NULLIF('p:' || COALESCE(a."clientPhone", ''), 'p:'),
                        NULLIF('n:' || COALESCE(a."clientName", ''), 'n:'),
                        a."id") AS key,
               COALESCE(c."name", a."clientName") AS name,
               COALESCE(c."phone", a."clientPhone") AS phone,
               a."startAt" AS at
        FROM "barber_appointments" a
        LEFT JOIN "barber_clients" c ON c."id" = a."clientId"
        WHERE a."barbershopId" IN (${ids}) AND a."status" = 'NO_SHOW' AND ${rangeSql('a."startAt"')}
          ${barberFilter('a."barberId"', barberIds)}
      ) x
      GROUP BY x.key
      ORDER BY no_shows DESC, last_at DESC
      LIMIT 10
    `,
    prisma.barberAppointment.groupBy({
      by: ["status"],
      where: {
        barbershopId: { in: branchIds },
        startAt: { gte: start, lt: end },
        ...barberWhere(barberIds),
      },
      _count: { _all: true },
    }),
  ]);

  const [retentionRows, paymentGroups, prevAgg, scheduleGroups] = await Promise.all([
    prisma.$queryRaw<ReportRetentionSql[]>`
      WITH visits AS (
        SELECT a."clientId" AS client_id, a."startAt" AS at
        FROM "barber_appointments" a
        WHERE a."barbershopId" IN (${ids}) AND a."status" = 'DONE' AND a."clientId" IS NOT NULL
          ${barberFilter('a."barberId"', barberIds)}
        UNION ALL
        SELECT s."clientId" AS client_id, s."createdAt" AS at
        FROM "barber_sales" s
        WHERE s."barbershopId" IN (${ids}) AND s."appointmentId" IS NULL AND s."clientId" IS NOT NULL AND ${liveSale("s")}
          AND EXISTS (SELECT 1 FROM "barber_sale_items" it WHERE it."saleId" = s."id" AND it."serviceId" IS NOT NULL)
          ${barberFilter('s."barberId"', barberIds)}
      ), per_client AS (
        SELECT client_id, MIN(at) AS first_at,
               bool_or(at >= ${utcTs(start)} AND at < ${utcTs(end)}) AS in_period
        FROM visits GROUP BY client_id
      ), new_clients AS (
        SELECT p.client_id, p.first_at,
               EXISTS (SELECT 1 FROM visits v
                       WHERE v.client_id = p.client_id AND v.at > p.first_at
                         AND v.at <= p.first_at + make_interval(days => ${REPORT_RETURN_WINDOW_DAYS}::int)) AS returned
        FROM per_client p
        WHERE p.first_at >= ${utcTs(start)} AND p.first_at < ${utcTs(end)}
      )
      SELECT (SELECT COUNT(*)::int FROM new_clients) AS new_clients,
             (SELECT COUNT(*)::int FROM per_client WHERE in_period AND first_at < ${utcTs(start)}) AS returning_clients,
             (SELECT COUNT(*)::int FROM new_clients WHERE returned) AS new_returned
    `,
    prisma.barberSale.groupBy({
      by: ["paymentMethod"],
      where: {
        barbershopId: { in: branchIds },
        createdAt: { gte: start, lt: end },
        ...barberWhere(barberIds),
        ...NOT_CANCELLED,
      },
      _count: { _all: true },
      _sum: { subtotal: true, tip: true, total: true },
    }),
    prisma.barberSale.aggregate({
      where: {
        barbershopId: { in: branchIds },
        createdAt: { gte: prevStart, lt: start },
        ...barberWhere(barberIds),
      },
      _sum: { subtotal: true },
    }),
    prisma.barberSchedule.groupBy({
      by: ["dayOfWeek"],
      where: { barbershopId: { in: branchIds }, isActive: true, ...barberWhere(barberIds) },
      _min: { startMinute: true },
      _max: { endMinute: true },
    }),
  ]);

  // ── Ingresos por día ──
  const byDayMap = new Map(dayRows.map((r) => [r.day, r]));
  const fromYmd = parseDateKey(period.from)!;
  const fromDays = ymdToUtcDays(fromYmd);
  const byDay: ReportDayRow[] = [];
  const tot = { tickets: 0, saleTickets: 0, services: ZERO, products: ZERO, other: ZERO, tips: ZERO, discounts: ZERO, revenue: ZERO, total: ZERO };
  for (let i = 0; i < period.days; i++) {
    const key = ymdKey(ymdFromUtcDays(fromDays + i));
    const r = byDayMap.get(key);
    const services = D(r?.services as never);
    // Líneas sin servicio ni producto: descuentos (−), anticipo aplicado (−)
    // y tickets de mostrador (+: membresías vendidas, anticipos recibidos).
    const adjustments = D(r?.adjustments as never);
    const products = D(r?.products as never);
    const tips = D(r?.tips as never);
    const revenue = D(r?.revenue as never);
    const total = D(r?.total as never);
    // Los descuentos de verdad (negativo): lo único que baja «Servicios».
    const rawDiscounts = D(r?.discounts as never);
    const netServices = services.plus(rawDiscounts);
    const discounts = rawDiscounts.negated();
    // El resto de esas líneas NO es un servicio: membresías vendidas y
    // anticipos recibidos (+), anticipos aplicados o devueltos (−). Va en
    // su propio renglón, así un día con un corte de $180 y una membresía de
    // $500 dice Servicios $180 y Membresías y anticipos $500 — no «$680».
    const other = adjustments.minus(rawDiscounts);
    tot.tickets += intOf(r?.tickets);
    tot.saleTickets += intOf(r?.sale_tickets ?? r?.tickets);
    tot.services = tot.services.plus(netServices);
    tot.products = tot.products.plus(products);
    tot.other = tot.other.plus(other);
    tot.tips = tot.tips.plus(tips);
    tot.discounts = tot.discounts.plus(discounts);
    tot.revenue = tot.revenue.plus(revenue);
    tot.total = tot.total.plus(total);
    byDay.push({
      day: key,
      tickets: intOf(r?.tickets),
      services: toNum(netServices),
      products: toNum(products),
      other: toNum(other),
      tips: toNum(tips),
      discounts: toNum(discounts),
      revenue: toNum(revenue),
      total: toNum(total),
    });
  }
  const prevRevenue = money(D(prevAgg._sum.subtotal));

  // ── Por barbero ──
  const byBarber: ReportBarberRow[] = barberRows
    .map((b) => {
      const tickets = intOf(b.tickets);
      const produced = money(D(b.produced as never));
      return {
        barberId: b.id,
        name: b.name,
        nickname: b.nickname,
        isActive: b.isActive,
        commissionType: b.commissionType as BarberCommissionType,
        tickets,
        produced: produced.toNumber(),
        tips: toNum(D(b.tips as never)),
        avgTicket: tickets > 0 ? toNum(produced.div(tickets)) : null,
        commission: includeCommission ? toNum(D(b.commission as never)) : null,
      };
    })
    .filter((b) => b.isActive || b.tickets > 0);

  // ws6-t1 M1: los ELIMINADOS, un renglón cada uno (sin filtro de barbero: con
  // filtro se pidió a alguien en concreto). Sus tickets se reconocen por su
  // entrada de comisión, que se quedó con la foto ("deletedBarberId").
  if (barberIds === null && !selfOnly) {
    const fotos = await cargarFotos(prisma, branchIds);
    if (fotos.length > 0) {
      const fotoIds = fotos.map((f) => f.id);
      const delRows = await prisma.$queryRaw<Array<{ id: string; tickets: unknown; produced: unknown; tips: unknown; commission: unknown }>>`
        SELECT d."id",
               COALESCE(sa.tickets, 0)::int AS tickets,
               COALESCE(sa.produced, 0) AS produced,
               COALESCE(sa.tips, 0) AS tips,
               COALESCE(ce.amount, 0) AS commission
        FROM unnest(${fotoIds}::text[]) AS d("id")
        LEFT JOIN LATERAL (
          -- Como producedSum, pero sin pedir barberId (el suyo ya es NULL): es SU trabajo.
          SELECT COUNT(*) FILTER (WHERE ${countsAsTicket("s")}) AS tickets,
                 COALESCE(SUM(s."subtotal" - COALESCE(dc.credit, 0)), 0) AS produced, SUM(s."tip") AS tips
          FROM "barber_sales" s
          ${depositCreditJoin("s", "dc")}
          WHERE s."barberId" IS NULL AND s."barbershopId" IN (${ids}) AND ${rangeSql('s."createdAt"')} AND ${liveSale("s")}
            AND EXISTS (SELECT 1 FROM "barber_commission_entries" x
                        WHERE x."saleId" = s."id" AND x."barberId" IS NULL AND x."deletedBarberId" = d."id")
        ) sa ON TRUE
        LEFT JOIN LATERAL (
          SELECT SUM(e."amount") AS amount
          FROM "barber_commission_entries" e
          WHERE e."barberId" IS NULL AND e."deletedBarberId" = d."id" AND e."barbershopId" IN (${ids}) AND ${rangeSql('e."createdAt"')}
        ) ce ON TRUE
      `;
      const porId = new Map(delRows.map((r) => [r.id, r]));
      for (const f of fotos) {
        const r = porId.get(f.id);
        const tickets = intOf(r?.tickets ?? 0);
        const produced = money(D((r?.produced ?? 0) as never));
        const commission = D((r?.commission ?? 0) as never);
        // Se quita al final, después de mezclar lo pagado (r2 m2): un eliminado con
        // solo un pago en el periodo también tiene su renglón.
        byBarber.push({
          barberId: f.id,
          name: f.name,
          nickname: f.nickname,
          deleted: true,
          isActive: false,
          commissionType: f.commissionType,
          tickets,
          produced: produced.toNumber(),
          tips: toNum(D((r?.tips ?? 0) as never)),
          avgTicket: tickets > 0 ? toNum(produced.div(tickets)) : null,
          commission: includeCommission ? toNum(commission) : null,
        });
      }
    }
  }

  // ── Servicios y productos más vendidos ──
  const services: ReportItemRow[] = [];
  const products: ReportItemRow[] = [];
  let servicesRevenue = ZERO;
  let productsRevenue = ZERO;
  for (const it of itemRows) {
    const revenue = D(it.revenue as never);
    if (it.productId) productsRevenue = productsRevenue.plus(revenue);
    else servicesRevenue = servicesRevenue.plus(revenue);
  }
  for (const it of itemRows) {
    const revenue = money(D(it.revenue as never));
    const kind: "service" | "product" = it.productId ? "product" : "service";
    const base = kind === "product" ? productsRevenue : servicesRevenue;
    const cost = kind === "product" && includeProductCost && it.cost !== null && it.cost !== undefined ? money(D(it.cost as never)) : null;
    const margin = cost === null ? null : money(revenue.minus(cost));
    const row: ReportItemRow = {
      id: (it.productId ?? it.serviceId) as string,
      kind,
      name: it.name ?? "—",
      qty: intOf(it.qty),
      revenue: revenue.toNumber(),
      cost: cost === null ? null : cost.toNumber(),
      margin: margin === null ? null : margin.toNumber(),
      marginPct: margin === null || revenue.isZero() ? null : margin.div(revenue).times(100).toDecimalPlaces(1).toNumber(),
      share: base.isZero() ? null : revenue.div(base).times(100).toDecimalPlaces(1).toNumber(),
    };
    if (kind === "product") {
      if (includeProducts) products.push(row);
    } else services.push(row);
  }

  // ── Ocupación por hora × día ──
  const openHours: ReportOccupancy["openHours"] = [null, null, null, null, null, null, null];
  for (const g of scheduleGroups) {
    const from = Math.floor((g._min.startMinute ?? BARBER_DEFAULT_DAY_START_MIN) / 60);
    const to = Math.ceil((g._max.endMinute ?? BARBER_DEFAULT_DAY_END_MIN) / 60);
    if (g.dayOfWeek >= 0 && g.dayOfWeek <= 6 && to > from) openHours[g.dayOfWeek] = { dow: g.dayOfWeek, from, to };
  }
  const hasSchedule = openHours.some((h) => h !== null);
  if (!hasSchedule) {
    for (let d = 0; d < 7; d++) {
      openHours[d] = { dow: d, from: Math.floor(BARBER_DEFAULT_DAY_START_MIN / 60), to: Math.ceil(BARBER_DEFAULT_DAY_END_MIN / 60) };
    }
  }
  const cellMap = new Map<string, number>();
  let maxVisits = 0;
  let totalVisits = 0;
  let minHour = 24;
  let maxHour = 0;
  for (const r of heatRows) {
    const dow = intOf(r.dow);
    const hour = intOf(r.hour);
    const visits = intOf(r.visits);
    cellMap.set(`${dow}:${hour}`, visits);
    totalVisits += visits;
    if (visits > maxVisits) maxVisits = visits;
    if (visits > 0) {
      if (hour < minHour) minHour = hour;
      if (hour + 1 > maxHour) maxHour = hour + 1;
    }
  }
  let hourFrom = 24;
  let hourTo = 0;
  for (const h of openHours) {
    if (!h) continue;
    if (h.from < hourFrom) hourFrom = h.from;
    if (h.to > hourTo) hourTo = h.to;
  }
  if (minHour < hourFrom) hourFrom = minHour;
  if (maxHour > hourTo) hourTo = maxHour;
  if (hourTo <= hourFrom) {
    hourFrom = Math.floor(BARBER_DEFAULT_DAY_START_MIN / 60);
    hourTo = Math.ceil(BARBER_DEFAULT_DAY_END_MIN / 60);
  }
  const cells: ReportHeatCell[] = [];
  const deadSlots: Array<{ dow: number; hour: number }> = [];
  let openSlots = 0;
  // Solo los días de la semana que caen dentro del periodo cuentan como
  // "abiertos": con "hoy" no hay horas muertas en los otros seis días.
  // Y solo las horas que YA pasaron (m7 de ws6-t1): a la 1:40 a. m. de «hoy»
  // no hay 12 horas muertas, hay cero; un día del periodo que no llega todavía
  // tampoco cuenta.
  const nowP = zonedParts(now, tz);
  const horasPasadas = horasYaPasadasPorDia({
    fromDays,
    days: period.days,
    todayDays: ymdToUtcDays({ y: nowP.y, m: nowP.m, d: nowP.d }),
    nowHour: nowP.h,
  });
  const dowsInPeriod = new Set<number>(horasPasadas.keys());
  for (let dow = 0; dow < 7; dow++) {
    for (let hour = hourFrom; hour < hourTo; hour++) {
      const visits = cellMap.get(`${dow}:${hour}`) ?? 0;
      cells.push({ dow, hour, visits });
      const open = openHours[dow];
      if (open && dowsInPeriod.has(dow) && hour >= open.from && hour < open.to && hour < (horasPasadas.get(dow) ?? 0)) {
        openSlots += 1;
        if (visits === 0) deadSlots.push({ dow, hour });
      }
    }
  }
  const peak = [...cells].filter((c) => c.visits > 0).sort((a, b) => b.visits - a.visits).slice(0, 3);

  // ── No-shows ──
  let done = 0;
  let noShowCount = 0;
  let cancelled = 0;
  for (const g of statusGroups) {
    if (g.status === "DONE") done += g._count._all;
    if (g.status === "NO_SHOW") noShowCount += g._count._all;
    if (g.status === "CANCELLED") cancelled += g._count._all;
  }
  const repeat: ReportNoShowRow[] = noShowRows
    .map((r) => ({
      key: r.key,
      name: r.name,
      phone: r.phone,
      count: intOf(r.no_shows),
      lastAt: r.last_at ? new Date(r.last_at).toISOString() : null,
    }))
    .filter((r) => r.count >= 2);

  // ── Retención ──
  const rt = retentionRows[0];
  const newClients = intOf(rt?.new_clients);
  const newReturned = intOf(rt?.new_returned);

  // ── Métodos de pago ──
  const paymentsTotal = paymentGroups.reduce<Money>((acc, g) => acc.plus(D(g._sum.total)), ZERO);
  const order: BarberPaymentMethod[] = ["CASH", "CARD", "SPEI", "STRIPE"];
  const payments: ReportPayment[] = order
    .map((method) => {
      const g = paymentGroups.find((x) => x.paymentMethod === method);
      const total = money(D(g?._sum.total));
      return {
        method,
        count: g?._count._all ?? 0,
        revenue: toNum(D(g?._sum.subtotal)),
        tips: toNum(D(g?._sum.tip)),
        total: total.toNumber(),
        share: paymentsTotal.isZero() ? null : total.div(paymentsTotal).times(100).toDecimalPlaces(1).toNumber(),
      };
    })
    .filter((p) => p.count > 0 || p.method !== "STRIPE");

  // ── Ingresos y gastos (caja completa, ws6-t5) ──
  // Solo quien ve la caja (cash.view), nunca el rol Barbero, con el plan que
  // trae caja y con sql/barber_caja_completa.sql pegado. Periodo y anterior
  // en serie (cada uno ya junta sus lecturas en un Promise.all).
  let cashFlow: ReportCashFlow | null = null;
  if (!selfOnly && features.cash === true && can(ctx, "cash.view")) {
    try {
      // Decisión 2 del QA E: sin «Ver comisiones» no viajan la Ganancia, lo
      // devengado ni lo pagado por barbero / por tipo (includeCommission).
      const cur = await getDineroPeriodo(ctx, branchIds, { from: start, to: end }, { withProfit: includeCommission });
      const prev = cur ? await getDineroPeriodo(ctx, branchIds, { from: prevStart, to: start }, { withProfit: includeCommission }) : null;
      if (cur && prev) {
        const c = cur.dinero;
        const p = prev.dinero;
        cashFlow = {
          current: c,
          previous: { income: p.income, expenses: p.expenses.total, payouts: p.payouts.total, profit: p.profit },
          // m7 (ws6-t1): contra una ganancia anterior ≤ 0 no hay porcentaje que leer.
          vsPrevProfitPct: c.profit === null || p.profit === null || p.profit <= 0 ? null : cambioPct(c.profit, p.profit),
          vsPrevExpensesPct: cambioPct(c.expenses.total, p.expenses.total),
          barberFiltered: barberIds !== null,
        };
        const porBarbero = new Map(c.byBarber.map((b) => [b.barberId, b]));
        for (const row of includeCommission ? byBarber : []) {
          const b = porBarbero.get(row.barberId);
          row.paidOut = b?.paidOut ?? 0;
          row.paidDrawer = b?.paidDrawer ?? 0;
          row.paidOutside = b?.paidOutside ?? 0;
          row.advances = b?.advances ?? 0;
        }
      }
    } catch (e) {
      // Reportes se pinta igual sin esta sección; no tumba la pantalla.
      console.error("[barber/reportes] ingresos y gastos", e);
      cashFlow = null;
    }
  }

  // ws6-t1 r2 m2: fuera los eliminados SIN nada en el periodo (ni tickets, ni
  // comisión, ni pagado, ni adelantos). Con algo, se quedan: la Σ cuadra.
  for (let i = byBarber.length - 1; i >= 0; i--) {
    const b = byBarber[i];
    if (!b.deleted) continue;
    const vacio = b.tickets === 0 && b.produced === 0 && !b.commission && !b.paidOut && !b.advances;
    if (vacio) byBarber.splice(i, 1);
  }

  const revenue = money(tot.revenue);
  return {
    generatedAt: now.toISOString(),
    timezone: tz,
    period,
    scope: {
      branchIds,
      activeBranchId: scope.activeBranchId,
      consolidated: scope.consolidated,
      canConsolidate: scope.canConsolidate,
      selfOnly,
      barberLinked: !selfOnly || Boolean(ctx.barber),
      barberIds: scope.barberIds,
    },
    can: { commissions: includeCommission, products: includeProducts, productCost: includeProductCost },
    totals: {
      tickets: tot.tickets,
      services: toNum(tot.services),
      products: toNum(tot.products),
      other: toNum(tot.other),
      tips: toNum(tot.tips),
      discounts: toNum(tot.discounts),
      revenue: revenue.toNumber(),
      total: toNum(tot.total),
      // Promedio sobre tickets de VENTA (una devolución es movimiento, no venta).
      avgTicket: tot.saleTickets > 0 ? toNum(revenue.div(tot.saleTickets)) : null,
      prevRevenue: prevRevenue.toNumber(),
      vsPrevPct: pctChange(revenue, prevRevenue),
    },
    byDay,
    byBarber,
    topServices: services.slice(0, 15),
    topProducts: products.slice(0, 15),
    occupancy: { cells, hourFrom, hourTo, openHours, maxVisits, totalVisits, deadSlots, openSlots, peak },
    noShows: {
      count: noShowCount,
      done,
      cancelled,
      rate: ratioPct(noShowCount, noShowCount + done),
      repeat,
    },
    retention: {
      newClients,
      returningClients: intOf(rt?.returning_clients),
      newReturned,
      windowDays: REPORT_RETURN_WINDOW_DAYS,
      returnRate: ratioPct(newReturned, newClients),
    },
    payments,
    ...(cashFlow ? { cashFlow } : {}),
  };
}

// ── CSV ─────────────────────────────────────────────────────────────────

export interface ReportsCsvLabels {
  section: string;
  /** ws6-t1 M1: «Barbero eliminado ({name})» para el renglón de un eliminado. Ausente = el nombre solo. */
  deletedBarber?: string;
  day: string;
  tickets: string;
  services: string;
  products: string;
  /** «Membresías y anticipos». */
  other: string;
  tips: string;
  discounts: string;
  revenue: string;
  total: string;
  barber: string;
  produced: string;
  avgTicket: string;
  commission: string;
  item: string;
  qty: string;
  cost: string;
  margin: string;
  marginPct: string;
  weekday: string;
  hour: string;
  visits: string;
  client: string;
  phone: string;
  noShows: string;
  lastAt: string;
  method: string;
  share: string;
  metric: string;
  value: string;
  sections: {
    summary: string;
    byDay: string;
    byBarber: string;
    services: string;
    products: string;
    occupancy: string;
    noShows: string;
    retention: string;
    payments: string;
  };
  weekdays: string[];
  methods: Record<string, string>;
  metrics: {
    period: string;
    tickets: string;
    revenue: string;
    tips: string;
    total: string;
    avgTicket: string;
    prevRevenue: string;
    noShowRate: string;
    newClients: string;
    returningClients: string;
    newReturned: string;
    returnRate: string;
  };
  /**
   * «Ingresos y gastos» (ws6-t5). Opcional: sin estas etiquetas (o sin
   * s.cashFlow) la sección no se escribe y el CSV sale como antes.
   */
  money?: ReportsCsvMoneyLabels;
}

export interface ReportsCsvMoneyLabels {
  sections: { money: string; byMethod: string; byCategory: string; byKind: string };
  metrics: {
    charged: string;
    tips: string;
    income: string;
    expenses: string;
    expensesCash: string;
    payouts: string;
    /** Comisiones y sueldos devengados, sin propinas (G2): lo que resta en la ganancia. */
    barberCost?: string;
    profit: string;
    prevProfit: string;
    cashNet: string;
    note?: string;
    /** Lo entregado, partido: del cajón / fuera de caja (decisión 1 del QA E). */
    payoutsDrawer?: string;
    payoutsOutside?: string;
  };
  /** Textos de las notas (M4 cobros en línea, N5 tope de movimientos). */
  onlineNotIncluded?: string;
  truncated?: string;
  method: string;
  category: string;
  kind: string;
  count: string;
  total: string;
  barber: string;
  paidOut: string;
  /** Columnas del desglose de «Pagado»; sin ellas (llamador viejo) no se escriben. */
  paidDrawer?: string;
  paidOutside?: string;
  advances: string;
  methods: Record<string, string>;
  categories: Record<string, string>;
  kinds: Record<string, string>;
}

/** Las etiquetas de dinero, solo si vienen completas (un llamador viejo sin ellas → CSV como antes). */
function moneyLabelsOf(L: ReportsCsvLabels): ReportsCsvMoneyLabels | null {
  const m = L.money;
  return m && typeof m === "object" && typeof m.sections === "object" && typeof m.metrics === "object" ? m : null;
}

/** Las filas de «Ingresos y gastos» (sin BOM). Vacío si la sección no viaja. */
function cashFlowCsvLines(s: ReportsSummary, L: ReportsCsvLabels, M: ReportsCsvMoneyLabels): string[] {
  const cf = s.cashFlow;
  if (!cf) return [];
  const c = cf.current;
  const lines: string[] = [];
  const push = (cells: unknown[]) => lines.push(csvLine(cells));
  const blank = () => lines.push("");

  push([M.sections.money]);
  push([L.metric, L.value]);
  push([L.metrics.period, `${s.period.from} → ${s.period.to}`]);
  push([M.metrics.charged, c.charged]);
  push([M.metrics.tips, c.tips]);
  push([M.metrics.income, c.income]);
  push([M.metrics.expenses, c.expenses.total]);
  push([M.metrics.expensesCash, c.expenses.cash]);
  // G2: resta lo devengado (sin propinas); lo entregado va como dato, no resta.
  // Decisión 2 del QA E: sin «Ver comisiones» estas tres filas no se escriben.
  const conGanancia = c.barberCost !== null && c.profit !== null;
  if (conGanancia) {
    push([M.metrics.barberCost ?? "barberCost", c.barberCost!.total]);
    push([M.metrics.profit, c.profit]);
    push([M.metrics.prevProfit, cf.previous.profit ?? ""]);
  }
  push([M.metrics.payouts, c.payouts.total]);
  if (M.metrics.payoutsDrawer && M.metrics.payoutsOutside) {
    push([M.metrics.payoutsDrawer, c.payoutsSplit.drawer]);
    push([M.metrics.payoutsOutside, c.payoutsSplit.outside]);
  }
  push([M.metrics.cashNet, c.cashNet]);
  if (M.onlineNotIncluded) push([M.metrics.note ?? "", M.onlineNotIncluded]);
  if (c.truncated && M.truncated) push([M.metrics.note ?? "", M.truncated]);
  blank();

  push([M.sections.byMethod]);
  push([M.method, M.count, M.total]);
  for (const m of RESUMEN_INCOME_METHODS) push([M.methods[m] ?? m, c.byMethod[m].count, c.byMethod[m].total]);
  blank();

  push([M.sections.byCategory]);
  push([M.category, M.count, M.total]);
  for (const r of c.expenses.byCategory) push([M.categories[r.category] ?? r.category, r.count, r.total]);
  // Lo entregado por tipo (ahí va «Sueldos»): solo con «Ver comisiones».
  if (conGanancia) {
    blank();

    push([M.sections.byKind]);
    push([M.kind, M.total]);
    for (const k of BARBER_PAYOUT_KINDS) push([M.kinds[k] ?? k, c.payouts.byKind[k]]);
  }
  return lines;
}

/** CSV SOLO de «Ingresos y gastos» (botón de su tarjeta). Mismo formato que buildReportsCsv. */
export function buildCashFlowCsv(s: ReportsSummary, L: ReportsCsvLabels): string {
  const M = moneyLabelsOf(L);
  const lines = M ? cashFlowCsvLines(s, L, M) : [];
  return String.fromCharCode(0xfeff) + lines.join("\r\n") + "\r\n";
}

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "number" ? String(v) : String(v);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function csvLine(cells: unknown[]): string {
  return cells.map(csvCell).join(",");
}

/**
 * CSV plano (UTF-8 con BOM para Excel, CRLF) con todas las secciones del
 * reporte, una debajo de otra, cada una con su encabezado. Los números van
 * sin formato de moneda para que se puedan sumar en la hoja.
 */
export function buildReportsCsv(s: ReportsSummary, L: ReportsCsvLabels): string {
  const lines: string[] = [];
  const push = (cells: unknown[]) => lines.push(csvLine(cells));
  const blank = () => lines.push("");

  push([L.sections.summary]);
  push([L.metric, L.value]);
  push([L.metrics.period, `${s.period.from} → ${s.period.to}`]);
  push([L.metrics.tickets, s.totals.tickets]);
  push([L.metrics.revenue, s.totals.revenue]);
  push([L.metrics.tips, s.totals.tips]);
  push([L.metrics.total, s.totals.total]);
  push([L.metrics.avgTicket, s.totals.avgTicket ?? ""]);
  push([L.metrics.prevRevenue, s.totals.prevRevenue]);
  push([L.metrics.noShowRate, s.noShows.rate ?? ""]);
  blank();

  push([L.sections.byDay]);
  push([L.day, L.tickets, L.services, L.products, L.other, L.tips, L.discounts, L.revenue, L.total]);
  for (const d of s.byDay) push([d.day, d.tickets, d.services, d.products, d.other, d.tips, d.discounts, d.revenue, d.total]);
  blank();

  push([L.sections.byBarber]);
  const barberHead = [L.barber, L.tickets, L.produced, L.tips, L.avgTicket];
  if (s.can.commissions) barberHead.push(L.commission);
  // Pagado y adelantos del periodo (ws6-t5): solo si viajó «Ingresos y gastos».
  const M = moneyLabelsOf(L);
  const paid = Boolean(s.cashFlow && M && s.can.commissions);
  const paidSplit = paid && typeof M!.paidDrawer === "string" && typeof M!.paidOutside === "string";
  if (paid) barberHead.push(M!.paidOut, ...(paidSplit ? [M!.paidDrawer, M!.paidOutside] : []), M!.advances);
  push(barberHead);
  for (const b of s.byBarber) {
    const nombre = b.nickname || b.name;
    const row: unknown[] = [b.deleted && L.deletedBarber ? L.deletedBarber.replace("{name}", nombre) : nombre, b.tickets, b.produced, b.tips, b.avgTicket ?? ""];
    if (s.can.commissions) row.push(b.commission ?? "");
    if (paid) row.push(b.paidOut ?? 0, ...(paidSplit ? [b.paidDrawer ?? 0, b.paidOutside ?? 0] : []), b.advances ?? 0);
    push(row);
  }
  blank();

  push([L.sections.services]);
  push([L.item, L.qty, L.revenue, L.share]);
  for (const it of s.topServices) push([it.name, it.qty, it.revenue, it.share ?? ""]);
  blank();

  if (s.can.products) {
    push([L.sections.products]);
    if (s.can.productCost === false) {
      // Sin costo ni margen (Recepción, Barbero): ni columnas vacías.
      push([L.item, L.qty, L.revenue, L.share]);
      for (const it of s.topProducts) push([it.name, it.qty, it.revenue, it.share ?? ""]);
    } else {
      push([L.item, L.qty, L.revenue, L.cost, L.margin, L.marginPct, L.share]);
      for (const it of s.topProducts) push([it.name, it.qty, it.revenue, it.cost ?? "", it.margin ?? "", it.marginPct ?? "", it.share ?? ""]);
    }
    blank();
  }

  push([L.sections.occupancy]);
  push([L.weekday, L.hour, L.visits]);
  for (const c of s.occupancy.cells) push([L.weekdays[c.dow] ?? c.dow, `${pad2(c.hour)}:00`, c.visits]);
  blank();

  push([L.sections.noShows]);
  push([L.client, L.phone, L.noShows, L.lastAt]);
  for (const r of s.noShows.repeat) push([r.name ?? "", r.phone ?? "", r.count, r.lastAt ?? ""]);
  blank();

  push([L.sections.retention]);
  push([L.metric, L.value]);
  push([L.metrics.newClients, s.retention.newClients]);
  push([L.metrics.returningClients, s.retention.returningClients]);
  push([`${L.metrics.newReturned} (${s.retention.windowDays}d)`, s.retention.newReturned]);
  push([L.metrics.returnRate, s.retention.returnRate ?? ""]);
  blank();

  push([L.sections.payments]);
  push([L.method, L.tickets, L.revenue, L.tips, L.total, L.share]);
  for (const p of s.payments) push([L.methods[p.method] ?? p.method, p.count, p.revenue, p.tips, p.total, p.share ?? ""]);

  // Ingresos y gastos (ws6-t5): solo si viajó (cash.view + SQL de caja completa).
  if (s.cashFlow && M) {
    blank();
    lines.push(...cashFlowCsvLines(s, L, M));
  }

  // BOM para que Excel abra el UTF-8 con acentos; CRLF por el mismo motivo.
  return String.fromCharCode(0xfeff) + lines.join("\r\n") + "\r\n";
}

// ── Errores → HTTP (lo que las rutas necesitan además de moneyErrorResponse) ──

export function isStatsScopeError(e: unknown): e is BarberCajaError {
  return e instanceof BarberCajaError && e.code === "FORBIDDEN_SCOPE";
}
