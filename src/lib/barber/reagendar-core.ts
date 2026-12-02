import { canClientCancel } from "@/lib/barber/portal-core";
import type { BarberAppointmentStatus } from "@/lib/barber/types";
import {
  BARBER_MAX_DAYS_AHEAD,
  BARBER_MIN_LEAD_MIN,
  isValidIsoDate,
  isoDaysBetween,
  parseHhMm,
} from "@/lib/barber/booking-core";

/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — REAGENDAR desde «Mi cuenta», núcleo PURO
   (ws6-t4, 17-nov-2026). La capa con base es ./reagendar.ts.

   Decisión de Rafael (17-nov): el cliente elige otro horario y la cita se
   MUEVE de verdad, con la misma regla que cancelar (las horas que elija la
   barbería en Configuración; 0 por defecto, ws6-t3 1-dic). Si la
   barbería aprueba sus citas a mano, el cambio queda como SOLICITUD: la cita
   sigue en su hora hasta que la barbería lo acepte. Aviso en el panel, nada
   de WhatsApp al dueño.
   ═══════════════════════════════════════════════════════════════════════ */

export type RescheduleRequestStatus = "PENDING" | "ACCEPTED" | "REJECTED" | "MOVED" | "CANCELLED";

export function isRescheduleRequestStatus(v: unknown): v is RescheduleRequestStatus {
  return v === "PENDING" || v === "ACCEPTED" || v === "REJECTED" || v === "MOVED" || v === "CANCELLED";
}

/** auto → la cita se mueve ya; manual → queda como solicitud para la barbería. */
export type RescheduleMode = "move" | "request";

export function rescheduleModeFor(policy: "auto" | "manual"): RescheduleMode {
  return policy === "auto" ? "move" : "request";
}

/**
 * ¿Puede el cliente cambiar SOLO esta cita? La MISMA regla que cancelar:
 * viva (pendiente o confirmada) y a más de `hours` horas (las de la
 * barbería; 0 = basta con que no haya empezado). Dentro del margen, se
 * habla con la barbería.
 */
export function canClientReschedule(status: BarberAppointmentStatus, startAt: Date, now: Date, hours: number): boolean {
  if (status !== "PENDING" && status !== "CONFIRMED") return false;
  return canClientCancel(status, startAt, now, hours);
}

export type RescheduleTargetError = "badRequest" | "pastDate" | "tooFar" | "same";

/**
 * ¿El horario NUEVO se puede pedir? Mismas reglas de la reserva pública:
 * fecha real, de hoy en adelante y hasta 60 días, con 30 min de colchón si es
 * hoy. Y no puede ser la misma hora que ya tiene.
 */
export function rescheduleTargetError(args: {
  dateISO: unknown;
  time: unknown;
  todayISO: string;
  nowMinutes: number;
  /** "YYYY-MM-DD HH:MM" de la cita actual, en la zona de la barbería. */
  current: string;
}): RescheduleTargetError | null {
  if (!isValidIsoDate(args.dateISO)) return "badRequest";
  const minute = parseHhMm(args.time);
  if (minute === null) return "badRequest";
  const dateISO = args.dateISO;
  if (dateISO < args.todayISO) return "pastDate";
  if (isoDaysBetween(args.todayISO, dateISO) > BARBER_MAX_DAYS_AHEAD) return "tooFar";
  if (dateISO === args.todayISO && minute <= args.nowMinutes + BARBER_MIN_LEAD_MIN) return "pastDate";
  if (`${dateISO} ${args.time}` === args.current) return "same";
  return null;
}

// ── La nota en la cita (lo que ve el panel en la agenda) ────────────────

/** Cuántas líneas del cliente se guardan en la nota de UNA cita (las últimas). */
export const RESCHEDULE_NOTE_LINES_MAX = 3;

// Las líneas que escribe el portal: las de antes («pidió reagendar») y las de ahora.
const CLIENT_LINE = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\] El cliente (pidió reagendar|movió su cita|pidió cambiar su cita)/;

export type RescheduleNoteKind = "moved" | "requested";

/** «movió su cita del vie 21 nov 10:00 al sáb 22 nov 12:30 desde «Mi cuenta».» */
export function rescheduleNoteText(kind: RescheduleNoteKind, fromText: string, toText: string): string {
  return kind === "moved"
    ? `El cliente movió su cita del ${fromText} al ${toText} desde «Mi cuenta».`
    : `El cliente pidió cambiar su cita del ${fromText} al ${toText} desde «Mi cuenta» (por aprobar en Solicitudes).`;
}

/**
 * Añade la línea a la nota SIN tocar lo que escribió el personal (mismo
 * criterio que appendRescheduleRequest del portal): del cliente solo quedan
 * las últimas RESCHEDULE_NOTE_LINES_MAX, en una sola línea cada una.
 */
export function appendRescheduleNote(notes: string | null | undefined, text: string, now: Date): string {
  const stamp = now.toISOString().slice(0, 16).replace("T", " ");
  const line = `[${stamp}] ${text.replace(/\s+/g, " ").trim()}`;
  const lines = (notes ?? "").split("\n");
  const staff = lines.filter((l) => !CLIENT_LINE.test(l));
  const client = lines.filter((l) => CLIENT_LINE.test(l));
  const kept = client.concat(line).slice(-RESCHEDULE_NOTE_LINES_MAX);
  const staffText = staff.join("\n").replace(/\s+$/, "");
  return staffText ? `${staffText}\n${kept.join("\n")}` : kept.join("\n");
}

/** Fecha corta para la nota y el panel: «vie 21 de nov 10:00». */
export function shortWhen(date: Date, timezone: string, locale = "es"): string {
  const loc = locale === "en" ? "en-US" : "es-MX";
  const day = new Intl.DateTimeFormat(loc, { timeZone: timezone, weekday: "short", day: "numeric", month: "short" })
    .format(date)
    .replace(/\./g, "");
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
  return `${day} ${time}`;
}
