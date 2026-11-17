// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — CHECADOR, núcleo puro (ws6-t5 · idea 26, 17-nov-2026).
//
// Sin prisma ni zona horaria de servidor: recibe las marcas, el horario y la
// zona, y devuelve turnos, horas y retardos. Lo prueban las pruebas con tsx.
//
// Reglas (decisión de Rafael: «el barbero marca entrada/salida desde su
// panel (o Recepción por él, queda quién lo hizo); reporte de horas por
// día/semana y retardos contra su horario (tolerancia 10 min, editable)»):
//   · Una marca es ENTRADA o SALIDA. La que toca la decide el servidor: si
//     la última marca viva del barbero es una entrada de hace menos de
//     MAX_SHIFT_HOURS, toca salida; si no, entrada.
//   · Turno = entrada → la salida siguiente. Una entrada sin salida (otra
//     entrada después, o más de MAX_SHIFT_HOURS) es un turno INCOMPLETO: no
//     suma horas (no se inventan) y se enseña para que el dueño lo corrija.
//     Una salida sin entrada, igual.
//   · El turno es del DÍA (zona de la barbería) de su entrada.
//   · Retardo: la PRIMERA entrada del día contra la hora de inicio de su
//     horario de ese día (el bloque que empieza más temprano). Llegar
//     después de inicio + tolerancia es retardo, y se cuentan los minutos
//     desde el inicio (no desde la tolerancia). Sin horario ese día: no hay
//     retardo posible.
//   · Las marcas anuladas no cuentan para nada (quedan en el historial).
// ═══════════════════════════════════════════════════════════════════════

export type PunchKind = "IN" | "OUT";

export const PUNCH_KINDS: readonly PunchKind[] = ["IN", "OUT"];

export function isPunchKind(v: unknown): v is PunchKind {
  return v === "IN" || v === "OUT";
}

/** Un turno abierto más de esto ya no se cierra con la siguiente marca: se da por incompleto. */
export const MAX_SHIFT_HOURS = 16;
const MAX_SHIFT_MS = MAX_SHIFT_HOURS * 3600_000;

/** Tolerancia de retardo por defecto (minutos). */
export const DEFAULT_TOLERANCE_MIN = 10;
export const MAX_TOLERANCE_MIN = 120;

/** Dos marcas del mismo barbero con menos de esto de diferencia: doble toque. */
export const DOUBLE_TAP_MS = 60_000;

export interface PunchLike {
  id: string;
  barberId: string;
  kind: PunchKind;
  at: Date;
  voidedAt?: Date | null;
}

export interface ScheduleLike {
  barberId: string;
  dayOfWeek: number; // 0 = domingo … 6 = sábado (como BarberSchedule)
  startMinute: number;
  endMinute: number;
  isActive?: boolean;
}

// ── Zona horaria (Intl, sin dependencias) ───────────────────────────────

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        weekday: "short",
      });
    } catch {
      f = fmt("America/Mexico_City");
    }
    fmtCache.set(tz, f);
  }
  return f;
}

const DOW: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export interface LocalParts {
  /** «YYYY-MM-DD». */
  day: string;
  /** Minuto del día, 0..1439. */
  minute: number;
  /** 0 = domingo. */
  dow: number;
}

export function localParts(d: Date, tz: string): LocalParts {
  const m: Record<string, string> = {};
  for (const p of fmt(tz).formatToParts(d)) if (p.type !== "literal") m[p.type] = p.value;
  return {
    day: `${m.year}-${m.month}-${m.day}`,
    minute: (Number(m.hour) % 24) * 60 + Number(m.minute),
    dow: DOW[m.weekday] ?? 0,
  };
}

/** Instante UTC de «YYYY-MM-DD» + minuto local en la zona. */
export function localToUtc(day: string, minute: number, tz: string): Date {
  const [y, mo, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, mo - 1, d, 0, 0) + minute * 60_000;
  // Dos pasadas: el desfase de la zona en ese instante (cubre horario de verano).
  let t = guess;
  for (let i = 0; i < 2; i++) {
    const p = localParts(new Date(t), tz);
    const [py, pm, pd] = p.day.split("-").map(Number);
    const seen = Date.UTC(py, pm - 1, pd, 0, 0) + p.minute * 60_000;
    t += guess - seen;
  }
  return new Date(t);
}

/** Suma días a «YYYY-MM-DD» (calendario, sin zona). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** Día de la semana (0 = domingo) de «YYYY-MM-DD». */
export function dowOf(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** El lunes de la semana de `day` (la semana del checador va de lunes a domingo). */
export function weekStartOf(day: string): string {
  const dow = dowOf(day);
  return addDays(day, dow === 0 ? -6 : 1 - dow);
}

export function isDayKey(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** «HH:MM» → minuto del día; null si no es una hora válida. */
export function parseHHMM(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

export function fmtMinuteOfDay(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

// ── Qué marca toca ──────────────────────────────────────────────────────

/** La última marca VIVA del barbero (por hora). */
export function lastLivePunch<T extends PunchLike>(punches: T[]): T | null {
  let last: T | null = null;
  for (const p of punches) {
    if (p.voidedAt) continue;
    if (!last || p.at.getTime() > last.at.getTime()) last = p;
  }
  return last;
}

/** Lo que toca marcar ahora: salida si hay un turno abierto (entrada viva de hace < MAX_SHIFT_HOURS). */
export function nextKind(last: Pick<PunchLike, "kind" | "at"> | null, now: Date): PunchKind {
  if (last && last.kind === "IN" && now.getTime() - last.at.getTime() < MAX_SHIFT_MS) return "OUT";
  return "IN";
}

// ── Turnos ──────────────────────────────────────────────────────────────

export interface Shift {
  barberId: string;
  /** Día (zona de la barbería) al que pertenece: el de la entrada, o el de la salida si no hubo entrada. */
  day: string;
  inId: string | null;
  outId: string | null;
  inAt: Date | null;
  outAt: Date | null;
  /** Minutos trabajados; 0 si está incompleto o abierto. */
  minutes: number;
  /** Abierto ahora (entrada sin salida y aún dentro de MAX_SHIFT_HOURS). */
  open: boolean;
  /** Le falta la entrada o la salida (y ya no está abierto). */
  incomplete: boolean;
}

/** Turnos de UN barbero a partir de sus marcas (las anuladas se ignoran). */
export function shiftsOf(punches: PunchLike[], tz: string, now: Date): Shift[] {
  const live = punches.filter((p) => !p.voidedAt).sort((a, b) => a.at.getTime() - b.at.getTime());
  const out: Shift[] = [];
  let openIn: PunchLike | null = null;
  const closeIncomplete = (p: PunchLike) => {
    out.push({
      barberId: p.barberId,
      day: localParts(p.at, tz).day,
      inId: p.id,
      outId: null,
      inAt: p.at,
      outAt: null,
      minutes: 0,
      open: false,
      incomplete: true,
    });
  };
  for (const p of live) {
    if (p.kind === "IN") {
      if (openIn) closeIncomplete(openIn);
      openIn = p;
      continue;
    }
    // Salida.
    if (openIn && p.at.getTime() - openIn.at.getTime() < MAX_SHIFT_MS) {
      out.push({
        barberId: p.barberId,
        day: localParts(openIn.at, tz).day,
        inId: openIn.id,
        outId: p.id,
        inAt: openIn.at,
        outAt: p.at,
        minutes: Math.max(0, Math.round((p.at.getTime() - openIn.at.getTime()) / 60_000)),
        open: false,
        incomplete: false,
      });
      openIn = null;
      continue;
    }
    if (openIn) {
      closeIncomplete(openIn);
      openIn = null;
    }
    out.push({
      barberId: p.barberId,
      day: localParts(p.at, tz).day,
      inId: null,
      outId: p.id,
      inAt: null,
      outAt: p.at,
      minutes: 0,
      open: false,
      incomplete: true,
    });
  }
  if (openIn) {
    const stillOpen = now.getTime() - openIn.at.getTime() < MAX_SHIFT_MS;
    out.push({
      barberId: openIn.barberId,
      day: localParts(openIn.at, tz).day,
      inId: openIn.id,
      outId: null,
      inAt: openIn.at,
      outAt: null,
      minutes: 0,
      open: stillOpen,
      incomplete: !stillOpen,
    });
  }
  return out;
}

// ── Retardo ─────────────────────────────────────────────────────────────

/** Minuto de inicio del horario del barbero ese día de la semana (el bloque más temprano). null = no trabaja. */
export function scheduledStart(schedules: ScheduleLike[], barberId: string, dow: number): number | null {
  let start: number | null = null;
  for (const s of schedules) {
    if (s.barberId !== barberId || s.dayOfWeek !== dow || s.isActive === false) continue;
    if (start === null || s.startMinute < start) start = s.startMinute;
  }
  return start;
}

/** Minutos de retardo (0 = a tiempo o dentro de la tolerancia). Se cuentan desde el inicio del horario. */
export function lateMinutes(firstInMinute: number, startMinute: number, toleranceMin: number): number {
  const diff = firstInMinute - startMinute;
  return diff > toleranceMin ? diff : 0;
}

export function parseTolerance(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v.trim()) : NaN;
  if (!Number.isInteger(n) || n < 0 || n > MAX_TOLERANCE_MIN) return null;
  return n;
}

// ── Reporte ─────────────────────────────────────────────────────────────

export interface DayRow {
  barberId: string;
  day: string;
  /** Primera entrada del día (minuto local) o null. */
  firstIn: number | null;
  /** Última salida del día (minuto local) o null. */
  lastOut: number | null;
  minutes: number;
  /** Inicio del horario ese día (minuto local) o null si no le tocaba. */
  scheduledStart: number | null;
  lateMin: number;
  open: boolean;
  incomplete: number;
}

export interface BarberWeek {
  barberId: string;
  days: DayRow[];
  minutes: number;
  lateCount: number;
  lateMinutes: number;
  incomplete: number;
}

/**
 * Reporte de [fromDay, toDay) (días locales, fin exclusivo) para los barberos
 * dados. Las marcas pueden traer de más (colchón para turnos que cruzan la
 * medianoche): solo cuentan los turnos cuyo día cae dentro del rango.
 * Un día sin marcas aparece solo si le tocaba trabajar (para que se vea la falta).
 */
export function buildReport(args: {
  barberIds: string[];
  punches: PunchLike[];
  schedules: ScheduleLike[];
  fromDay: string;
  toDay: string;
  tz: string;
  toleranceMin: number;
  now: Date;
}): BarberWeek[] {
  const today = localParts(args.now, args.tz).day;
  const days: string[] = [];
  for (let d = args.fromDay; d < args.toDay; d = addDays(d, 1)) days.push(d);
  return args.barberIds.map((barberId) => {
    const shifts = shiftsOf(
      args.punches.filter((p) => p.barberId === barberId),
      args.tz,
      args.now,
    ).filter((s) => s.day >= args.fromDay && s.day < args.toDay);
    const rows: DayRow[] = [];
    for (const day of days) {
      const ds = shifts.filter((s) => s.day === day);
      const start = scheduledStart(args.schedules, barberId, dowOf(day));
      if (ds.length === 0 && (start === null || day > today)) continue;
      let firstIn: number | null = null;
      let lastOut: number | null = null;
      let minutes = 0;
      let incomplete = 0;
      let open = false;
      for (const s of ds) {
        if (s.inAt) {
          const m = localParts(s.inAt, args.tz).minute;
          if (firstIn === null || m < firstIn) firstIn = m;
        }
        if (s.outAt) {
          const o = localParts(s.outAt, args.tz);
          // Una salida pasada la medianoche se enseña como 24:xx+ del mismo turno.
          const m = o.day === day ? o.minute : o.minute + 1440;
          if (lastOut === null || m > lastOut) lastOut = m;
        }
        minutes += s.minutes;
        if (s.incomplete) incomplete += 1;
        if (s.open) open = true;
      }
      rows.push({
        barberId,
        day,
        firstIn,
        lastOut,
        minutes,
        scheduledStart: start,
        lateMin: firstIn !== null && start !== null ? lateMinutes(firstIn, start, args.toleranceMin) : 0,
        open,
        incomplete,
      });
    }
    return {
      barberId,
      days: rows,
      minutes: rows.reduce((a, r) => a + r.minutes, 0),
      lateCount: rows.filter((r) => r.lateMin > 0).length,
      lateMinutes: rows.reduce((a, r) => a + r.lateMin, 0),
      incomplete: rows.reduce((a, r) => a + r.incomplete, 0),
    };
  });
}

/** «7 h 05 min» / «45 min». */
export function fmtDuration(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m} min`;
  return `${h} h ${String(m).padStart(2, "0")} min`;
}
