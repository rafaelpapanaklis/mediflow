// ═══════════════════════════════════════════════════════════════════════
// La hora DE CARA AL CLIENTE, con la misma forma que el panel (m16 de
// REPORTE-ws6-t1-uso).
//
// Antes la reserva pública ofrecía «16:00» y «07:30», la confirmación decía
// «07:30 a.m.», la página de la barbería «9:00 am» y el panel «4:00 p. m.».
// Ahora todo lo que ve el cliente usa la forma del panel (minuteToLabel de
// agenda.ts y fmtTime de caja): sin cero a la izquierda y «a. m.»/«p. m.»
// con espacio. En inglés, «4:00 PM».
// Client-safe y puro: sin prisma.
// ═══════════════════════════════════════════════════════════════════════

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Espacio NO separable (U+00A0) entre la hora y «a. m.» y dentro de «a. m.»:
 * una hora nunca se parte en dos renglones («8:00 p.» / «m.»), medido en la
 * plantilla Barrio a 320 px.
 */
export const NBSP = "\u00a0";

function etiqueta(h24: number, mm: number, locale?: string | null): string {
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const manana = h24 < 12;
  const sufijo = locale === "en" ? (manana ? "AM" : "PM") : manana ? `a.${NBSP}m.` : `p.${NBSP}m.`;
  return `${h12}:${pad2(mm)}${NBSP}${sufijo}`;
}

/** Minuto del día (0–1439) → «4:00 p. m.». */
export function horaClienteDeMinuto(minuto: number, locale?: string | null): string {
  const m = Math.max(0, Math.round(Number.isFinite(minuto) ? minuto : 0));
  return etiqueta(Math.floor(m / 60) % 24, m % 60, locale);
}

/**
 * «16:00» / «07:30» (como lo guarda la base o lo manda la API) → «4:00 p. m.».
 * Lo que no parece una hora se devuelve tal cual: una hora fea es un renglón
 * feo, nunca una pantalla en blanco.
 */
export function horaCliente(hhmm: string | null | undefined, locale?: string | null): string {
  const crudo = typeof hhmm === "string" ? hhmm : hhmm == null ? "" : String(hhmm);
  const m = /^\s*(\d{1,2}):(\d{2})/.exec(crudo);
  if (!m) return crudo;
  const h = Number(m[1]);
  const mm = Number(m[2]);
  if (!(h >= 0 && h <= 24) || !(mm >= 0 && mm < 60)) return crudo;
  return etiqueta(h % 24, mm, locale);
}

/** Un instante visto en la zona de la barbería → «4:00 p. m.». */
export function horaClienteDeInstante(fecha: Date | string, timezone: string, locale?: string | null): string {
  const d = typeof fecha === "string" ? new Date(fecha) : fecha;
  if (Number.isNaN(d.getTime())) return "";
  let h = d.getHours();
  let mm = d.getMinutes();
  try {
    const partes = new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
      timeZone: timezone || undefined,
    }).formatToParts(d);
    h = Number(partes.find((p) => p.type === "hour")?.value ?? h) % 24;
    mm = Number(partes.find((p) => p.type === "minute")?.value ?? mm);
  } catch {
    // zona inválida: la hora local, como antes
  }
  return etiqueta(h, mm, locale);
}

/** «jueves, 28 de noviembre, 4:00 p. m.» — el día con Intl y la hora con la forma del panel. */
export function fechaHoraCliente(
  fecha: Date | string,
  timezone: string,
  locale?: string | null,
  opciones: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "long" },
): string {
  const d = typeof fecha === "string" ? new Date(fecha) : fecha;
  if (Number.isNaN(d.getTime())) return "";
  let dia: string;
  try {
    dia = new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", { ...opciones, timeZone: timezone || undefined }).format(d);
  } catch {
    dia = new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", opciones).format(d);
  }
  return `${dia}, ${horaClienteDeInstante(d, timezone, locale)}`;
}
