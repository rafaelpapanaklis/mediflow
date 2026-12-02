/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — HORAS MÍNIMAS para que el cliente cancele o cambie
   su cita solo (ws6-t3, 1-dic-2026). Núcleo PURO: sin prisma, sin `crypto`,
   sin "server-only". Lo cargan el bot (whatsapp-core, que también llega al
   navegador), «Mi cuenta» (portal-core / reagendar-core) y Configuración.

   Decisión de Rafael (1-dic): cada barbería elige N en Configuración.
     · N = 0 (POR DEFECTO) → siempre puede, mientras la cita no haya empezado.
     · N > 0 → solo si faltan MÁS de N horas. Con N = 2, una cita de las
       4:00 se cancela hasta la 1:59; desde las 2:00 ya no.
   Dentro de ese margen se le da el teléfono de la barbería.

   Antes eran DOS constantes fijas en 2 h (BARBER_WA_CHANGE_NOTICE_HOURS en
   whatsapp-core y BARBER_CANCEL_WINDOW_HOURS en portal-core) que una prueba
   vigilaba para que no se separaran. Ahora la regla vive SOLO aquí: el bot
   y el portal llaman a la misma función con la misma N.

   El valor vive en la columna "cancelMinHours" de barber_shops
   (sql/barber_cancelar_horas.sql); la lee ./cancelar-horas.ts. Sin el SQL
   vale 0.
   ═══════════════════════════════════════════════════════════════════════ */

/** El defecto que eligió Rafael: 0 = el cliente siempre puede (si no ha empezado). */
export const BARBER_CANCEL_HOURS_DEFAULT = 0;
export const BARBER_CANCEL_HOURS_MIN = 0;
/** Tres días. Más que eso deja al cliente sin poder mover nada en la práctica. */
export const BARBER_CANCEL_HOURS_MAX = 72;

/** ¿Es un valor que se puede guardar? Entero de 0 a 72. */
export function isBarberCancelHours(v: unknown): v is number {
  return (
    typeof v === "number" &&
    Number.isInteger(v) &&
    v >= BARBER_CANCEL_HOURS_MIN &&
    v <= BARBER_CANCEL_HOURS_MAX
  );
}

/**
 * Lo que venga de la base (number, bigint, string, null) → una N válida.
 * Cualquier cosa rara vale el defecto (0): nunca deja al cliente sin poder
 * cancelar por un dato malo.
 */
export function normalizeBarberCancelHours(v: unknown): number {
  const n = typeof v === "bigint" ? Number(v) : typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return isBarberCancelHours(n) ? n : BARBER_CANCEL_HOURS_DEFAULT;
}

/**
 * ¿Todavía se puede cancelar o mover solo? Faltan MÁS de N horas.
 * Con N = 0: la cita no ha empezado (falta al menos un milisegundo).
 */
export function barberCanChangeInTime(startAt: Date, now: Date, hours: number): boolean {
  const n = normalizeBarberCancelHours(hours);
  return startAt.getTime() - now.getTime() > n * 3_600_000;
}

/** Lo contrario: ¿ya es tarde? (Lo usan el bot y los botones del recordatorio.) */
export function barberTooLateToChange(startAt: Date, now: Date, hours: number): boolean {
  return !barberCanChangeInTime(startAt, now, hours);
}

/** «1 hora» / «2 horas». */
export function barberHoursLabel(hours: number): string {
  const n = normalizeBarberCancelHours(hours);
  return n === 1 ? "1 hora" : `${n} horas`;
}

/**
 * Lo que se le contesta al cliente cuando ya es tarde, con el teléfono de la
 * barbería.
 *   · Dentro del margen (N > 0 y la cita no ha empezado): «Faltan menos de
 *     N horas…» con la N REAL de la barbería.
 *   · La cita ya empezó (y siempre con N = 0, que solo es tarde así): no se
 *     habla de horas — «Faltan menos de 0 horas» no tiene sentido.
 */
export function barberLateChangeReply(
  shopPhone: string | null | undefined,
  hours: number,
  startAt: Date,
  now: Date,
): string {
  const phone = String(shopPhone ?? "").trim();
  const n = normalizeBarberCancelHours(hours);
  const started = startAt.getTime() - now.getTime() <= 0;
  if (started || n === 0) {
    return `⏰ Tu visita ya empezó. Para cualquier cambio llama a la barbería${phone ? `: ${phone}` : ""}.`;
  }
  return (
    `⏰ ${n === 1 ? "Falta" : "Faltan"} menos de ${barberHoursLabel(n)} para tu visita. ` +
    `Para cambios de última hora llama a la barbería${phone ? `: ${phone}` : ""}.`
  );
}
