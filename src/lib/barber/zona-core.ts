// Día natural en la zona de la barbería (puro: sin base, sin Next). Vivía en
// commissions.ts, que lo reexporta; aquí lo puede usar también turno-auto.ts
// sin dar la vuelta commissions → cash-movements → turno-auto → commissions.
// Una zona que Intl no conoce cae a la zona por defecto: nunca lanza.

export const DEFAULT_BARBER_TZ = "America/Mexico_City";

export interface ZonedParts {
  y: number;
  m: number; // 1-12
  d: number;
  h: number;
  min: number;
  s: number;
}

function formatterFor(tz: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return formatterFor(DEFAULT_BARBER_TZ);
  }
}

/** Componentes de `date` vistos desde la zona `tz`. */
export function zonedParts(date: Date, tz: string): ZonedParts {
  const map: Record<string, string> = {};
  for (const p of formatterFor(tz || DEFAULT_BARBER_TZ).formatToParts(date)) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  return {
    y: Number(map.year),
    m: Number(map.month),
    d: Number(map.day),
    h: Number(map.hour) % 24,
    min: Number(map.minute),
    s: Number(map.second),
  };
}

function tzOffsetMs(date: Date, tz: string): number {
  const p = zonedParts(date, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s);
  return asUtc - date.getTime();
}

/** Instante UTC de las 00:00 del día (y, m, d) en la zona `tz`. */
export function zonedMidnightUtc(y: number, m: number, d: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, 0, 0, 0);
  const offset = tzOffsetMs(new Date(guess), tz);
  return new Date(guess - offset);
}

/** Inicio del día natural de `date` en la zona (instante UTC). */
export function startOfDayInTz(date: Date, tz: string): Date {
  const p = zonedParts(date, tz);
  return zonedMidnightUtc(p.y, p.m, p.d, tz);
}
