// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — CITAS QUE SE REPITEN, núcleo PURO (idea 11, ws6-t8).
//
// Decisión de Rafael: «desde la cita: "repetir cada 1–8 semanas", hasta 12
// veces; las que chocan se saltan y se enlistan; cancelar "solo esta" o
// "esta y las siguientes"».
//
// Aquí vive lo que se quiere poder afirmar en una prueba sin base de datos:
//   · las fechas: MISMA hora de reloj en la zona de la barbería, cada N
//     semanas (un cambio de horario de verano no corre la cita una hora);
//   · el choque: se usa checkAppointmentSlot(), el MISMO juez que crear y
//     mover en la agenda (bloqueos, horario del barbero, otra visita);
//   · «esta y las siguientes»: cuáles se cancelan y cuáles no.
//
// Client-safe (sin prisma): el panel lo usa para enseñar las fechas antes
// de crear.
// ═══════════════════════════════════════════════════════════════════════
import {
  addDaysISO,
  checkAppointmentSlot,
  shopDateISO,
  shopLocalToUtc,
  shopMinuteOfDay,
  type BarberSlotIssue,
  type BusyAppointmentLike,
  type ScheduleLike,
  type TimeOffLike,
} from "@/lib/barber/agenda";
import type { BarberAppointmentStatus } from "@/lib/barber/types";

export const REPETIR_SEMANAS_MIN = 1;
export const REPETIR_SEMANAS_MAX = 8;
export const REPETIR_VECES_MIN = 1;
export const REPETIR_VECES_MAX = 12;

export interface RepetirEntrada {
  /** Cada cuántas semanas (1 a 8). */
  everyWeeks: number;
  /** Cuántas citas NUEVAS (1 a 12), sin contar la de origen. */
  times: number;
}

/** Lee lo que manda el panel. null = fuera de rango o basura. */
export function leerRepetir(raw: { everyWeeks?: unknown; times?: unknown }): RepetirEntrada | null {
  const w = Number(raw.everyWeeks);
  const n = Number(raw.times);
  if (!Number.isInteger(w) || w < REPETIR_SEMANAS_MIN || w > REPETIR_SEMANAS_MAX) return null;
  if (!Number.isInteger(n) || n < REPETIR_VECES_MIN || n > REPETIR_VECES_MAX) return null;
  return { everyWeeks: w, times: n };
}

export interface FechaRepetida {
  /** 1 = la primera repetición. */
  position: number;
  dateISO: string;
  startAt: Date;
  endAt: Date;
}

/**
 * Las fechas de las repeticiones: misma hora LOCAL de la barbería que la cita
 * de origen, cada `everyWeeks` semanas, y la misma duración.
 */
export function fechasDeRepeticion(args: {
  startAt: Date | string;
  endAt: Date | string;
  timezone: string;
  everyWeeks: number;
  times: number;
}): FechaRepetida[] {
  const start = new Date(args.startAt);
  const end = new Date(args.endAt);
  const durMs = end.getTime() - start.getTime();
  if (!Number.isFinite(durMs) || durMs <= 0) return [];
  const baseISO = shopDateISO(start, args.timezone);
  const minute = shopMinuteOfDay(start, args.timezone);
  const out: FechaRepetida[] = [];
  for (let k = 1; k <= args.times; k++) {
    const dateISO = addDaysISO(baseISO, 7 * args.everyWeeks * k);
    const s = shopLocalToUtc(dateISO, minute, args.timezone);
    out.push({ position: k, dateISO, startAt: s, endAt: new Date(s.getTime() + durMs) });
  }
  return out;
}

export interface PlanRepeticion {
  crear: FechaRepetida[];
  saltar: (FechaRepetida & { issue: BarberSlotIssue | "PAST"; conflictId?: string })[];
}

/**
 * Qué fechas se crean y cuáles se saltan. Cada fecha se juzga con
 * checkAppointmentSlot (bloqueos, horario del barbero, otra visita suya) —
 * el mismo juez del panel— y además no se crea nada en el pasado.
 */
export function planRepeticiones(args: {
  origin: { startAt: Date | string; endAt: Date | string; barberId: string | null };
  everyWeeks: number;
  times: number;
  timezone: string;
  schedules: ScheduleLike[];
  timeOff: TimeOffLike[];
  appointments: BusyAppointmentLike[];
  now: Date;
}): PlanRepeticion {
  const plan: PlanRepeticion = { crear: [], saltar: [] };
  for (const f of fechasDeRepeticion({ ...args.origin, timezone: args.timezone, everyWeeks: args.everyWeeks, times: args.times })) {
    if (f.startAt.getTime() <= args.now.getTime()) {
      plan.saltar.push({ ...f, issue: "PAST" });
      continue;
    }
    const check = checkAppointmentSlot({
      startAt: f.startAt,
      endAt: f.endAt,
      barberId: args.origin.barberId,
      timezone: args.timezone,
      schedules: args.schedules,
      timeOff: args.timeOff,
      appointments: args.appointments,
    });
    if (check.ok) plan.crear.push(f);
    else plan.saltar.push({ ...f, issue: check.issue ?? "OVERLAP", conflictId: check.conflictId });
  }
  return plan;
}

// ── Cancelar «esta y las siguientes» ────────────────────────────────────

/** Estados que todavía se pueden cancelar (los demás ya pasaron o ya se cerraron). */
export const SERIE_CANCELABLE: BarberAppointmentStatus[] = ["PENDING", "CONFIRMED"];

export interface PiezaDeSerie {
  appointmentId: string;
  startAt: Date | string;
  status: BarberAppointmentStatus;
}

/**
 * «Esta y las siguientes»: la elegida y todas las de la serie que empiezan
 * DESPUÉS de ella, solo las que siguen vivas (pendiente o confirmada). Las
 * anteriores, las completadas y las ya canceladas no se tocan.
 */
export function cualesCancelar(piezas: PiezaDeSerie[], desdeId: string): string[] {
  const desde = piezas.find((p) => p.appointmentId === desdeId);
  if (!desde) return [];
  const t0 = new Date(desde.startAt).getTime();
  return piezas
    .filter((p) => new Date(p.startAt).getTime() >= t0 && SERIE_CANCELABLE.includes(p.status))
    .sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime())
    .map((p) => p.appointmentId);
}
