// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — CHECADOR, con base (ws6-t5 · idea 26, 17-nov-2026).
//
// Las tablas "barber_time_punches" / "barber_time_punch_edits" y la columna
// "barber_shops"."lateToleranceMin" nacen en sql/barber_checador.sql, que
// Rafael pega a mano. El cliente de Prisma NO las conoce: todo va en SQL
// crudo y, sin el SQL, timeclockReady() = false y la pantalla dice «Falta
// activar» (nadie marca).
//
// Permisos: timeclockAccess (permissions.ts). Las cuentas (horas, turnos,
// retardos) son de checador-core.ts (puro, probado).
//
// Alcance (aislamiento): todo se lee y escribe con el barbershopId de la
// SESIÓN (ctx.barbershopId, la sede que se opera) o, para «lo mío», con la
// sede de la ficha del barbero ligado. Nunca con un id que mande el cliente
// sin comprobarlo contra esas sedes.
// ═══════════════════════════════════════════════════════════════════════
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { BarberContext } from "@/lib/barber-auth";
import { NextResponse } from "next/server";
import { BarberForbiddenError, canOpenTimeclock, timeclockAccess, type TimeclockAccess } from "@/lib/barber/permissions";
import {
  addDays,
  buildReport,
  DEFAULT_TOLERANCE_MIN,
  DOUBLE_TAP_MS,
  isDayKey,
  isPunchKind,
  lastLivePunch,
  localParts,
  localToUtc,
  nextKind,
  parseHHMM,
  parseTolerance,
  scheduledStart,
  weekStartOf,
  type BarberWeek,
  type PunchKind,
  type PunchLike,
} from "@/lib/barber/checador-core";

const DEFAULT_TZ = "America/Mexico_City";

/** Error con estado HTTP y mensaje para la persona. */
export class TimeclockError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "TimeclockError";
    this.status = status;
    this.code = code;
  }
}

/** Error → respuesta JSON de las rutas del checador. */
export function checadorErrorResponse(e: unknown): NextResponse {
  if (e instanceof TimeclockError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
  if (e instanceof BarberForbiddenError) return NextResponse.json({ error: "Sin permiso", code: "FORBIDDEN" }, { status: 403 });
  console.error("[barber checador]", (e as Error)?.message ?? e);
  return NextResponse.json({ error: "No se pudo completar. Intenta de nuevo." }, { status: 500 });
}

type Db = {
  $queryRaw: <T = unknown>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<T>;
  $executeRaw: (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<number>;
};

let seen = false;

/** ¿Ya se pegó sql/barber_checador.sql? (las 2 tablas y la columna). Nunca lanza. */
export async function timeclockReady(db: Db = prisma): Promise<boolean> {
  if (seen) return true;
  try {
    const rows = await db.$queryRaw<Array<{ t: number; c: number }>>`
      SELECT
        ((to_regclass('public.barber_time_punches') IS NOT NULL)::int
          + (to_regclass('public.barber_time_punch_edits') IS NOT NULL)::int) AS "t",
        (SELECT COUNT(*)::int FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'barber_shops' AND column_name = 'lateToleranceMin') AS "c"
    `;
    const ok = Number(rows[0]?.t ?? 0) === 2 && Number(rows[0]?.c ?? 0) === 1;
    if (ok) seen = true;
    return ok;
  } catch {
    return false;
  }
}

/** Solo para las pruebas. */
export function resetTimeclockReadyCache(): void {
  seen = false;
}

function accessOf(ctx: BarberContext): TimeclockAccess {
  return timeclockAccess({
    role: ctx.role,
    permissionsOverride: ctx.user.permissionsOverride,
    ownBarberId: ctx.barber?.id ?? null,
  });
}

function tzOf(ctx: BarberContext): string {
  return ctx.barbershop?.timezone || DEFAULT_TZ;
}

async function toleranceOf(barbershopId: string): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ t: number | null }>>`
    SELECT "lateToleranceMin" AS "t" FROM "barber_shops" WHERE "id" = ${barbershopId}
  `;
  const t = rows[0]?.t;
  return typeof t === "number" ? t : DEFAULT_TOLERANCE_MIN;
}

interface PunchSql {
  id: string;
  barberId: string;
  kind: string;
  at: Date;
  voidedAt: Date | null;
  createdByUserId: string | null;
  manual: boolean;
  by_name: string | null;
  by_role: string | null;
}

function toPunch(r: PunchSql): PunchLike & { createdByUserId: string | null; manual: boolean; byName: string | null; byRole: string | null } {
  return {
    id: r.id,
    barberId: r.barberId,
    kind: isPunchKind(r.kind) ? r.kind : "IN",
    at: new Date(r.at),
    voidedAt: r.voidedAt ? new Date(r.voidedAt) : null,
    createdByUserId: r.createdByUserId,
    manual: r.manual === true,
    byName: r.by_name,
    byRole: r.by_role,
  };
}

const SELECT_PUNCH = Prisma.sql`
  SELECT p."id", p."barberId", p."kind", p."at", p."voidedAt", p."createdByUserId", p."manual",
         NULLIF(btrim(COALESCE(u."firstName", '') || ' ' || COALESCE(u."lastName", '')), '') AS by_name,
         u."role"::text AS by_role
  FROM "barber_time_punches" p
  LEFT JOIN "barber_users" u ON u."id" = p."createdByUserId"
`;

/** Marcas de los barberos dados en [from, to) (con anuladas: el historial las enseña). */
async function loadPunches(db: Db, barbershopId: string, barberIds: string[], from: Date, to: Date) {
  if (barberIds.length === 0) return [];
  const rows = await db.$queryRaw<PunchSql[]>`
    ${SELECT_PUNCH}
    WHERE p."barbershopId" = ${barbershopId} AND p."barberId" = ANY(${barberIds}::text[])
      AND p."at" >= ${from} AND p."at" < ${to}
    ORDER BY p."at" ASC
  `;
  return rows.map(toPunch);
}

/** Barberos ACTIVOS de la sede (ids y nombres). */
async function barbersOf(barbershopId: string, onlyId: string | null) {
  return prisma.barber.findMany({
    where: { barbershopId, isActive: true, ...(onlyId ? { id: onlyId } : {}) },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true, nickname: true, photoUrl: true, barbershopId: true },
  });
}

// ── Pantalla: tablero de hoy ────────────────────────────────────────────

export interface BoardBarber {
  id: string;
  name: string;
  photoUrl: string | null;
  /** Dentro = tiene un turno abierto. */
  inside: boolean;
  /** Hora (ISO) de la última marca viva de hoy o del turno abierto. */
  lastAt: string | null;
  lastKind: PunchKind | null;
  /** Quién hizo la última marca (si no fue el propio barbero). */
  lastBy: string | null;
  next: PunchKind;
  /** Inicio de su horario hoy («HH:MM» en minutos) o null. */
  startToday: number | null;
  /** Primera entrada de hoy (minuto local) o null. */
  firstInToday: number | null;
  lateToday: number;
  minutesToday: number;
  /** Puede marcar por él esta sesión. */
  canPunch: boolean;
}

export interface ChecadorBoard {
  ready: boolean;
  access: TimeclockAccess;
  tz: string;
  today: string;
  tolerance: number;
  barbers: BoardBarber[];
  /** Sesión con «marcar lo mío» pero sin ficha ligada en esta sede. */
  ownMissing: boolean;
}

/** Lo que enseña el tablero de hoy. Barbero: solo él. Recepción/Dueño: toda la sede. */
export async function getChecadorBoard(ctx: BarberContext, now: Date = new Date()): Promise<ChecadorBoard> {
  const access = accessOf(ctx);
  const tz = tzOf(ctx);
  const today = localParts(now, tz).day;
  const base: ChecadorBoard = { ready: false, access, tz, today, tolerance: DEFAULT_TOLERANCE_MIN, barbers: [], ownMissing: false };
  if (!canOpenTimeclock(access)) throw new TimeclockError(403, "FORBIDDEN", "No tienes acceso al checador.");
  if (!(await timeclockReady())) return base;

  const seesAll = access.punchAll || access.viewAll || access.correct;
  // «Lo mío» va con la sede de SU ficha; ver a todos, con la sede que se opera.
  const shopId = seesAll ? ctx.barbershopId : ctx.barber?.barbershopId ?? ctx.barbershopId;
  const onlyId = seesAll ? null : access.ownBarberId;
  if (!seesAll && !onlyId) return { ...base, ready: true, ownMissing: true };

  const [barbers, tolerance] = await Promise.all([barbersOf(shopId, onlyId), toleranceOf(shopId)]);
  const ids = barbers.map((b) => b.id);
  // Colchón de un turno hacia atrás: una entrada de anoche puede seguir abierta.
  const dayStart = localToUtc(today, 0, tz);
  const from = new Date(dayStart.getTime() - 16 * 3600_000);
  const to = localToUtc(addDays(today, 1), 0, tz);
  const [punches, schedules] = await Promise.all([
    loadPunches(prisma, shopId, ids, from, to),
    prisma.barberSchedule.findMany({
      where: { barbershopId: shopId, barberId: { in: ids }, isActive: true },
      select: { barberId: true, dayOfWeek: true, startMinute: true, endMinute: true },
    }),
  ]);
  const report = buildReport({ barberIds: ids, punches, schedules, fromDay: today, toDay: addDays(today, 1), tz, toleranceMin: tolerance, now });
  const dow = localParts(now, tz).dow;
  return {
    ...base,
    ready: true,
    tolerance,
    barbers: barbers.map((b) => {
      const mine = punches.filter((p) => p.barberId === b.id);
      const last = lastLivePunch(mine);
      const next = nextKind(last, now);
      const row = report.find((r) => r.barberId === b.id)?.days.find((d) => d.day === today) ?? null;
      const lastIsToday = last ? localParts(last.at, tz).day === today || next === "OUT" : false;
      return {
        id: b.id,
        name: b.nickname || b.name,
        photoUrl: b.photoUrl,
        inside: next === "OUT",
        lastAt: last && lastIsToday ? last.at.toISOString() : null,
        lastKind: last && lastIsToday ? last.kind : null,
        lastBy: last && lastIsToday && last.byRole && last.byRole !== "BARBER" ? last.byName : null,
        next,
        startToday: scheduledStart(schedules, b.id, dow),
        firstInToday: row?.firstIn ?? null,
        lateToday: row?.lateMin ?? 0,
        minutesToday: row?.minutes ?? 0,
        canPunch: access.punchAll || access.ownBarberId === b.id,
      };
    }),
  };
}

// ── Marcar ──────────────────────────────────────────────────────────────

export interface PunchResult {
  id: string;
  kind: PunchKind;
  at: string;
  barberId: string;
}

/**
 * Marca entrada o salida. `expected` es lo que la pantalla le enseñó a la
 * persona («Marcar entrada»): si ya no toca eso (otra pestaña, Recepción ya
 * marcó por él) es 409 y no se escribe nada. Un segundo toque en menos de un
 * minuto también es 409 (no se duplica). Candado por barbero.
 */
export async function punch(
  ctx: BarberContext,
  input: { barberId?: unknown; expected?: unknown },
  now: Date = new Date(),
): Promise<PunchResult> {
  const access = accessOf(ctx);
  if (!(await timeclockReady())) throw new TimeclockError(409, "SQL_PENDING", "El checador aún no está activado (falta sql/barber_checador.sql).");
  const wanted = typeof input.barberId === "string" && input.barberId ? input.barberId : access.ownBarberId;
  if (!wanted) throw new TimeclockError(400, "NO_BARBER", "Tu cuenta no está ligada a una ficha de barbero: pide a Recepción que marque por ti.");
  const isOwn = access.ownBarberId !== null && wanted === access.ownBarberId;
  if (!isOwn && !access.punchAll) throw new TimeclockError(403, "FORBIDDEN", "Solo puedes marcar tu propia entrada y salida.");
  // La sede: la de SU ficha si marca lo suyo; si marca por otro, la que se opera.
  // Nunca un filtro con undefined (Prisma lo descarta y no filtra nada).
  const shopId = isOwn ? ctx.barber?.barbershopId ?? null : ctx.barbershopId;
  if (!shopId) throw new TimeclockError(400, "NO_BARBER", "Tu cuenta no está ligada a una ficha de barbero.");
  const barber = await prisma.barber.findFirst({
    where: { id: wanted, barbershopId: shopId, isActive: true },
    select: { id: true, barbershopId: true },
  });
  if (!barber) throw new TimeclockError(404, "BARBER_NOT_FOUND", "Barbero no encontrado en esta sede.");
  const expected = isPunchKind(input.expected) ? input.expected : null;

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dcb:checador:${barber.id}`}))`;
    const recent = await tx.$queryRaw<PunchSql[]>`
      ${SELECT_PUNCH}
      WHERE p."barbershopId" = ${barber.barbershopId} AND p."barberId" = ${barber.id} AND p."voidedAt" IS NULL
        AND p."at" > ${new Date(now.getTime() - 16 * 3600_000)}
      ORDER BY p."at" DESC
      LIMIT 1
    `;
    const last = recent[0] ? toPunch(recent[0]) : null;
    const kind = nextKind(last, now);
    if (last && now.getTime() - last.at.getTime() < DOUBLE_TAP_MS && last.at.getTime() <= now.getTime()) {
      throw new TimeclockError(409, "DOUBLE_TAP", last.kind === "IN" ? "La entrada ya quedó marcada hace un momento." : "La salida ya quedó marcada hace un momento.");
    }
    if (expected && expected !== kind) {
      throw new TimeclockError(
        409,
        "STALE",
        kind === "OUT" ? "Ya tenía marcada la entrada: ahora toca la salida. Revisa y vuelve a intentar." : "Ya tenía marcada la salida: ahora toca la entrada. Revisa y vuelve a intentar.",
      );
    }
    const id = randomUUID();
    await tx.$executeRaw`
      INSERT INTO "barber_time_punches" ("id", "barbershopId", "barberId", "kind", "at", "createdByUserId", "manual")
      VALUES (${id}, ${barber.barbershopId}, ${barber.id}, ${kind}, ${now}, ${ctx.barberUserId}, false)
    `;
    return { id, kind, at: now.toISOString(), barberId: barber.id };
  });
}

// ── Reporte de la semana ────────────────────────────────────────────────

export interface ReportPunch {
  id: string;
  barberId: string;
  kind: PunchKind;
  at: string;
  /** Día y hora locales: «YYYY-MM-DD», «HH:MM». */
  day: string;
  time: string;
  voided: boolean;
  manual: boolean;
  byName: string | null;
  /** La hizo otra persona (Recepción, Dueño…), no el barbero desde su panel. */
  byOther: boolean;
}

export interface ReportEdit {
  id: string;
  punchId: string;
  barberId: string;
  action: "ADD" | "EDIT" | "VOID";
  oldKind: PunchKind | null;
  oldAt: string | null;
  newKind: PunchKind | null;
  newAt: string | null;
  note: string;
  userName: string | null;
  createdAt: string;
}

export interface ChecadorReport {
  ready: boolean;
  access: TimeclockAccess;
  tz: string;
  weekStart: string;
  days: string[];
  tolerance: number;
  barbers: Array<{ id: string; name: string }>;
  weeks: BarberWeek[];
  punches: ReportPunch[];
  edits: ReportEdit[];
  /** Solo «lo mío»: la sesión no tiene ficha ligada. */
  ownMissing: boolean;
}

/** Reporte de horas y retardos de la semana (lunes a domingo) que contiene `weekStart`. */
export async function getChecadorReport(
  ctx: BarberContext,
  input: { week?: unknown; barberId?: unknown },
  now: Date = new Date(),
): Promise<ChecadorReport> {
  const access = accessOf(ctx);
  const tz = tzOf(ctx);
  const todayKey = localParts(now, tz).day;
  const weekStart = weekStartOf(isDayKey(input.week) ? input.week : todayKey);
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const empty: ChecadorReport = {
    ready: false,
    access,
    tz,
    weekStart,
    days,
    tolerance: DEFAULT_TOLERANCE_MIN,
    barbers: [],
    weeks: [],
    punches: [],
    edits: [],
    ownMissing: false,
  };
  if (!access.viewAll && !access.ownBarberId) throw new TimeclockError(403, "FORBIDDEN", "No tienes acceso al reporte del checador.");
  if (!(await timeclockReady())) return empty;

  // Sin «ver todos», SOLO lo suyo, pida lo que pida.
  const onlyId = access.viewAll ? (typeof input.barberId === "string" && input.barberId ? input.barberId : null) : access.ownBarberId;
  const shopId = access.viewAll ? ctx.barbershopId : ctx.barber?.barbershopId ?? ctx.barbershopId;
  if (!onlyId && !access.viewAll) return { ...empty, ready: true, ownMissing: true };

  // Para el reporte cuentan también los barberos dados de baja que marcaron esa semana.
  const barbers = await prisma.barber.findMany({
    where: { barbershopId: shopId, ...(onlyId ? { id: onlyId } : {}) },
    orderBy: [{ isActive: "desc" }, { sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true, nickname: true, isActive: true },
  });
  const ids = barbers.map((b) => b.id);
  const from = localToUtc(weekStart, 0, tz);
  const to = localToUtc(addDays(weekStart, 7), 0, tz);
  const pad = 16 * 3600_000;
  const [punches, schedules, tolerance] = await Promise.all([
    loadPunches(prisma, shopId, ids, new Date(from.getTime() - pad), new Date(to.getTime() + pad)),
    prisma.barberSchedule.findMany({
      where: { barbershopId: shopId, barberId: { in: ids }, isActive: true },
      select: { barberId: true, dayOfWeek: true, startMinute: true, endMinute: true },
    }),
    toleranceOf(shopId),
  ]);
  const weeks = buildReport({ barberIds: ids, punches, schedules, fromDay: weekStart, toDay: addDays(weekStart, 7), tz, toleranceMin: tolerance, now });
  // Un barbero de baja sin nada esa semana no se enseña.
  const shown = barbers.filter((b) => b.isActive || weeks.find((w) => w.barberId === b.id)?.days.some((d) => d.firstIn !== null || d.lastOut !== null));
  const shownIds = new Set(shown.map((b) => b.id));

  const inWeek = punches.filter((p) => p.at >= from && p.at < to && shownIds.has(p.barberId));
  let edits: ReportEdit[] = [];
  if (inWeek.length > 0 && (access.viewAll || access.correct)) {
    const rows = await prisma.$queryRaw<
      Array<{
        id: string;
        punchId: string;
        barberId: string;
        action: string;
        oldKind: string | null;
        oldAt: Date | null;
        newKind: string | null;
        newAt: Date | null;
        note: string;
        user_name: string | null;
        createdAt: Date;
      }>
    >`
      SELECT e."id", e."punchId", e."barberId", e."action", e."oldKind", e."oldAt", e."newKind", e."newAt", e."note",
             NULLIF(btrim(COALESCE(u."firstName", '') || ' ' || COALESCE(u."lastName", '')), '') AS user_name, e."createdAt"
      FROM "barber_time_punch_edits" e
      LEFT JOIN "barber_users" u ON u."id" = e."userId"
      WHERE e."barbershopId" = ${shopId} AND e."punchId" = ANY(${inWeek.map((p) => p.id)}::text[])
      ORDER BY e."createdAt" DESC
      LIMIT 200
    `;
    edits = rows.map((r) => ({
      id: r.id,
      punchId: r.punchId,
      barberId: r.barberId,
      action: r.action === "ADD" || r.action === "VOID" ? r.action : "EDIT",
      oldKind: isPunchKind(r.oldKind) ? r.oldKind : null,
      oldAt: r.oldAt ? new Date(r.oldAt).toISOString() : null,
      newKind: isPunchKind(r.newKind) ? r.newKind : null,
      newAt: r.newAt ? new Date(r.newAt).toISOString() : null,
      note: r.note,
      userName: r.user_name,
      createdAt: new Date(r.createdAt).toISOString(),
    }));
  }

  return {
    ...empty,
    ready: true,
    tolerance,
    barbers: shown.map((b) => ({ id: b.id, name: b.nickname || b.name })),
    weeks: weeks.filter((w) => shownIds.has(w.barberId)),
    punches: inWeek.map((p) => {
      const lp = localParts(p.at, tz);
      return {
        id: p.id,
        barberId: p.barberId,
        kind: p.kind,
        at: p.at.toISOString(),
        day: lp.day,
        time: `${String(Math.floor(lp.minute / 60)).padStart(2, "0")}:${String(lp.minute % 60).padStart(2, "0")}`,
        voided: Boolean(p.voidedAt),
        manual: p.manual,
        byName: p.byName,
        byOther: p.manual || (p.byRole !== null && p.byRole !== "BARBER"),
      };
    }),
    edits,
  };
}

// ── Corregir (solo Dueño/Encargado, con nota) ───────────────────────────

function cleanNote(raw: unknown): string {
  const note = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ").slice(0, 300) : "";
  if (note.length < 3) throw new TimeclockError(400, "NOTE_REQUIRED", "Escribe una nota de por qué se corrige (mínimo 3 letras).");
  return note;
}

function assertCorrect(ctx: BarberContext): void {
  if (!accessOf(ctx).correct) throw new TimeclockError(403, "FORBIDDEN", "Solo el Dueño o el Encargado pueden corregir marcas.");
}

/** «YYYY-MM-DD» + «HH:MM» locales → instante. No se permiten marcas en el futuro. */
function instantOf(day: unknown, time: unknown, tz: string, now: Date): Date {
  const minute = parseHHMM(time);
  if (!isDayKey(day) || minute === null) throw new TimeclockError(400, "BAD_TIME", "Elige un día y una hora válidos.");
  const at = localToUtc(day, minute, tz);
  if (at.getTime() > now.getTime() + 60_000) throw new TimeclockError(400, "FUTURE", "No se puede registrar una marca en el futuro.");
  return at;
}

/** Cambia la hora y/o el tipo de una marca, o la anula. Deja la fila en el historial. */
export async function correctPunch(
  ctx: BarberContext,
  input: { punchId?: unknown; kind?: unknown; day?: unknown; time?: unknown; void?: unknown; note?: unknown },
  now: Date = new Date(),
): Promise<void> {
  assertCorrect(ctx);
  if (!(await timeclockReady())) throw new TimeclockError(409, "SQL_PENDING", "El checador aún no está activado.");
  const punchId = typeof input.punchId === "string" ? input.punchId : "";
  if (!punchId) throw new TimeclockError(400, "BAD_INPUT", "Falta la marca a corregir.");
  const note = cleanNote(input.note);
  const shopId = ctx.barbershopId;
  const tz = tzOf(ctx);
  const isVoid = input.void === true;
  const newKind = isVoid ? null : isPunchKind(input.kind) ? input.kind : null;
  const newAt = isVoid || (input.day === undefined && input.time === undefined) ? null : instantOf(input.day, input.time, tz, now);
  if (!isVoid && !newKind && !newAt) throw new TimeclockError(400, "NOTHING", "No cambiaste nada.");

  await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string; barberId: string; kind: string; at: Date; voidedAt: Date | null }>>`
      SELECT "id", "barberId", "kind", "at", "voidedAt" FROM "barber_time_punches"
      WHERE "id" = ${punchId} AND "barbershopId" = ${shopId}
      FOR UPDATE
    `;
    const p = rows[0];
    if (!p) throw new TimeclockError(404, "NOT_FOUND", "Esa marca no es de esta sede.");
    if (p.voidedAt) throw new TimeclockError(409, "VOIDED", "Esa marca ya está anulada.");
    if (isVoid) {
      await tx.$executeRaw`
        UPDATE "barber_time_punches" SET "voidedAt" = ${now}, "voidedByUserId" = ${ctx.barberUserId}
        WHERE "id" = ${p.id} AND "barbershopId" = ${shopId}
      `;
    } else {
      const k = newKind ?? p.kind;
      const at = newAt ?? new Date(p.at);
      if (k === p.kind && at.getTime() === new Date(p.at).getTime()) throw new TimeclockError(400, "NOTHING", "No cambiaste nada.");
      await tx.$executeRaw`
        UPDATE "barber_time_punches" SET "kind" = ${k}, "at" = ${at}
        WHERE "id" = ${p.id} AND "barbershopId" = ${shopId}
      `;
    }
    await tx.$executeRaw`
      INSERT INTO "barber_time_punch_edits"
        ("id", "barbershopId", "punchId", "barberId", "action", "oldKind", "oldAt", "newKind", "newAt", "note", "userId", "createdAt")
      VALUES (${randomUUID()}, ${shopId}, ${p.id}, ${p.barberId}, ${isVoid ? "VOID" : "EDIT"}, ${p.kind}, ${p.at},
              ${isVoid ? null : newKind ?? p.kind}, ${isVoid ? null : newAt ?? p.at}, ${note}, ${ctx.barberUserId}, ${now})
    `;
  });
}

/** Agrega una marca que faltó (olvidó marcar). Queda como «manual» y en el historial. */
export async function addPunch(
  ctx: BarberContext,
  input: { barberId?: unknown; kind?: unknown; day?: unknown; time?: unknown; note?: unknown },
  now: Date = new Date(),
): Promise<{ id: string }> {
  assertCorrect(ctx);
  if (!(await timeclockReady())) throw new TimeclockError(409, "SQL_PENDING", "El checador aún no está activado.");
  const note = cleanNote(input.note);
  if (!isPunchKind(input.kind)) throw new TimeclockError(400, "BAD_KIND", "Elige si es entrada o salida.");
  const kind = input.kind;
  const shopId = ctx.barbershopId;
  const barberId = typeof input.barberId === "string" ? input.barberId : "";
  const barber = barberId ? await prisma.barber.findFirst({ where: { id: barberId, barbershopId: shopId }, select: { id: true } }) : null;
  if (!barber) throw new TimeclockError(404, "BARBER_NOT_FOUND", "Barbero no encontrado en esta sede.");
  const at = instantOf(input.day, input.time, tzOf(ctx), now);
  const id = randomUUID();
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO "barber_time_punches" ("id", "barbershopId", "barberId", "kind", "at", "createdByUserId", "manual", "createdAt")
      VALUES (${id}, ${shopId}, ${barber.id}, ${kind}, ${at}, ${ctx.barberUserId}, true, ${now})
    `;
    await tx.$executeRaw`
      INSERT INTO "barber_time_punch_edits"
        ("id", "barbershopId", "punchId", "barberId", "action", "oldKind", "oldAt", "newKind", "newAt", "note", "userId", "createdAt")
      VALUES (${randomUUID()}, ${shopId}, ${id}, ${barber.id}, 'ADD', NULL, NULL, ${kind}, ${at}, ${note}, ${ctx.barberUserId}, ${now})
    `;
  });
  return { id };
}

/** Cambia la tolerancia de retardo de la sede (Dueño/Encargado). */
export async function setTolerance(ctx: BarberContext, raw: unknown): Promise<number> {
  assertCorrect(ctx);
  if (!(await timeclockReady())) throw new TimeclockError(409, "SQL_PENDING", "El checador aún no está activado.");
  const t = parseTolerance(raw);
  if (t === null) throw new TimeclockError(400, "BAD_TOLERANCE", "La tolerancia va de 0 a 120 minutos, en minutos enteros.");
  await prisma.$executeRaw`UPDATE "barber_shops" SET "lateToleranceMin" = ${t} WHERE "id" = ${ctx.barbershopId}`;
  return t;
}
