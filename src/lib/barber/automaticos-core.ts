// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — MENSAJES AUTOMÁTICOS (ws6-t4 automáticos, 17-nov-2026).
//
// Las reglas PURAS (sin base, sin "server-only") de los envíos que salen
// solos del cron de WhatsApp que ya existe (/api/barber/whatsapp/dispatch,
// cada 5 min):
//
//   4 · Reseña en Google — 2 h después de una visita completada y cobrada.
//   5 · «Ya te toca» — al pasar su intervalo de siempre + 7 días sin cita.
//   6 · Cumpleaños — el día del cumpleaños a las 10:00, uno al año.
//
// Todo nace APAGADO. Se enciende por barbería y el estado vive en UNA columna
// jsonb de barber_shops ("autoMessages", sql/barber_automaticos.sql); sin el
// SQL nada sale y la pantalla dice «falta activar».
//
// CÓMO SALEN: el cron ENCOLA filas de BarberMessage con una marca propia en
// `templateName` («auto:msg:<tipo>:<llave>») y el drenaje de siempre las
// manda (cupo del plan, reclamo sin duplicados, texto gratis si la ventana de
// 24 h está abierta, plantilla si no). La marca es también el candado: la
// llave dice «este ticket ya tuvo su pedido de reseña».
//
// HORA: todo se calcula en la zona de la barbería (por defecto
// America/Mexico_City), nunca en la del servidor.
// ═══════════════════════════════════════════════════════════════════════
import { addIsoDays, getBarberTzParts, isoDaysBetween } from "@/lib/barber/booking-core";

// ── Marcas en BarberMessage.templateName ───────────────────────────────

/** Prefijo común: una sola regla excluye a todos de «lo último que le dijimos». */
export const AUTO_MSG_MARK_PREFIX = "auto:msg:" as const;

export type AutoMsgKind = "resena" | "yatetoca" | "cumple";

export const AUTO_MSG_KINDS: readonly AutoMsgKind[] = ["resena", "yatetoca", "cumple"] as const;

/** La plantilla del catálogo (whatsapp-core) con la que sale cada tipo fuera de la ventana de 24 h. */
export const AUTO_TEMPLATE_KIND: Record<AutoMsgKind, "autoReview" | "autoRebook" | "birthday"> = {
  resena: "autoReview",
  yatetoca: "autoRebook",
  // La felicitación de siempre (dc_barber_cumpleanos, la misma de la campaña
  // manual): {{3}} es el texto que escribe la barbería.
  cumple: "birthday",
};

/** Marca de la fila: auto:msg:<tipo>:<llave>. La llave no lleva «:». */
export function autoMsgMark(kind: AutoMsgKind, key: string): string {
  return `${AUTO_MSG_MARK_PREFIX}${kind}:${String(key).replace(/:/g, "")}`;
}

export function isAutoMsgRow(templateName: string | null | undefined): boolean {
  return typeof templateName === "string" && templateName.startsWith(AUTO_MSG_MARK_PREFIX);
}

export function parseAutoMsgMark(
  templateName: string | null | undefined,
): { kind: AutoMsgKind; key: string } | null {
  if (!isAutoMsgRow(templateName)) return null;
  const rest = (templateName as string).slice(AUTO_MSG_MARK_PREFIX.length);
  const i = rest.indexOf(":");
  if (i <= 0) return null;
  const kind = rest.slice(0, i) as AutoMsgKind;
  const key = rest.slice(i + 1);
  if (!(AUTO_MSG_KINDS as readonly string[]).includes(kind) || !key) return null;
  return { kind, key };
}

// ── Ajustes (la columna jsonb "autoMessages") ──────────────────────────

export interface AutoReviewSettings {
  enabled: boolean;
  /** Liga de reseñas de Google de la barbería (https). */
  url: string | null;
}

export interface AutoRebookSettings {
  enabled: boolean;
}

export interface AutoBirthdaySettings {
  enabled: boolean;
  /** Texto de la felicitación ({{3}} de la plantilla), con fichas {nombre} {premio}. */
  text: string;
  /** Bono de estrellas que se regala (id del catálogo), o null = sin premio. */
  bonusId: string | null;
}

export interface AutoMessagesSettings {
  review: AutoReviewSettings;
  rebook: AutoRebookSettings;
  birthday: AutoBirthdaySettings;
}

export const BIRTHDAY_TEXT_MAX = 300;
export const BIRTHDAY_DEFAULT_TEXT = "hoy es tu día y te queremos ver.";

export const AUTO_DEFAULTS: AutoMessagesSettings = {
  review: { enabled: false, url: null },
  rebook: { enabled: false },
  birthday: { enabled: false, text: BIRTHDAY_DEFAULT_TEXT, bonusId: null },
};

/** Un renglón, sin saltos ni tabuladores (Meta rechaza un parámetro con ellos). */
export function cleanBirthdayText(input: unknown): string {
  if (typeof input !== "string") return "";
  return input.replace(/\s+/g, " ").trim().slice(0, BIRTHDAY_TEXT_MAX);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Lee la columna tal cual venga (null, basura, a medias): lo que falte, APAGADO. */
export function readAutoSettings(raw: unknown): AutoMessagesSettings {
  const root = asRecord(raw);
  const review = asRecord(root.review);
  const url = cleanGoogleReviewUrl(review.url);
  return {
    // Encendido SOLO si además hay liga: «no se puede encender sin la liga».
    review: { enabled: review.enabled === true && url !== null, url },
    rebook: { enabled: asRecord(root.rebook).enabled === true },
    birthday: (() => {
      const b = asRecord(root.birthday);
      const bonusId = typeof b.bonusId === "string" && b.bonusId.trim() ? b.bonusId.trim().slice(0, 120) : null;
      return { enabled: b.enabled === true, text: cleanBirthdayText(b.text) || BIRTHDAY_DEFAULT_TEXT, bonusId };
    })(),
  };
}

// ── 4 · Reseña en Google ───────────────────────────────────────────────

export const REVIEW_URL_MAX = 500;

/**
 * La liga tiene que ser de GOOGLE (g.page, goo.gl, maps.app.goo.gl,
 * google.com, google.com.mx…) y https. No es una liga libre: sale del número
 * de la barbería hacia todos sus clientes, y la decisión es «liga de reseñas
 * de Google». Devuelve la liga limpia o null.
 */
export function cleanGoogleReviewUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const raw = input.trim();
  if (!raw || raw.length > REVIEW_URL_MAX || /\s/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (!isGoogleReviewHost(host)) return null;
  url.protocol = "https:";
  return url.toString();
}

export function isGoogleReviewHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (h === "g.page" || h.endsWith(".g.page")) return true;
  if (h === "goo.gl" || h.endsWith(".goo.gl")) return true;
  // google.<tld> y google.com.<país> (google.com.mx, www.google.com, search.google.com…)
  return /(^|\.)google\.(com|[a-z]{2})(\.[a-z]{2})?$/.test(h);
}

/** Cuánto después del cobro se pide la reseña. */
export const REVIEW_DELAY_MS = 2 * 60 * 60 * 1000;
/** Pasado esto el pedido ya no tiene sentido (el cron estuvo caído, sin cupo…). */
export const REVIEW_MAX_DELAY_MS = 24 * 60 * 60 * 1000;
/** Máximo un pedido de reseña por cliente en esta ventana. */
export const REVIEW_REPEAT_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Horas en las que SÍ se le escribe a un cliente (hora de la barbería).
 * Un ticket cobrado a las 20:30 pediría la reseña a las 22:30: se espera a
 * las 9:00 del día siguiente (sigue dentro de las 24 h).
 */
export const AUTO_QUIET_START_HOUR = 21;
export const AUTO_QUIET_END_HOUR = 9;

export function inQuietHours(now: Date, timezone: string): boolean {
  const { hour } = getBarberTzParts(now, timezone || "America/Mexico_City");
  return hour >= AUTO_QUIET_START_HOUR || hour < AUTO_QUIET_END_HOUR;
}

/** "YYYY-MM-DD" de un instante en la zona de la barbería. */
export function localDayOf(date: Date, timezone: string): string {
  const p = getBarberTzParts(date, timezone || "America/Mexico_City");
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Un ticket candidato a pedido de reseña, con todo lo que la regla mira. */
export interface ReviewCandidate {
  saleId: string;
  clientId: string;
  paidAt: Date;
  /** El cliente pidió no recibir mensajes (baja). */
  optedOut: boolean;
  blocked: boolean;
  /** Tiene un celular de 10 dígitos al que se le puede escribir. */
  phoneOk: boolean;
  /** Tuvo «no llegó» o una cancelación ESE día (hora de la barbería). */
  badDay: boolean;
  /** Ya existe una fila con la marca de ESTE ticket (cualquier estado). */
  alreadyQueued: boolean;
  /** Último pedido de reseña que SÍ se encoló para salir (no caducado). */
  lastAskAt: Date | null;
}

export type ReviewSkip =
  | "tooSoon"
  | "tooLate"
  | "quietHours"
  | "optOut"
  | "blocked"
  | "noPhone"
  | "badDay"
  | "alreadyQueued"
  | "recentAsk";

/**
 * ¿A este ticket le toca su pedido de reseña AHORA? null = sí; si no, por qué.
 * El orden importa solo para el motivo: primero lo que decide el cliente.
 */
export function reviewSkipReason(c: ReviewCandidate, now: Date, timezone: string): ReviewSkip | null {
  if (c.alreadyQueued) return "alreadyQueued";
  if (c.optedOut) return "optOut";
  if (c.blocked) return "blocked";
  if (!c.phoneOk) return "noPhone";
  if (c.badDay) return "badDay";
  if (c.lastAskAt && now.getTime() - c.lastAskAt.getTime() < REVIEW_REPEAT_DAYS * DAY_MS) return "recentAsk";
  const since = now.getTime() - c.paidAt.getTime();
  if (since < REVIEW_DELAY_MS) return "tooSoon";
  if (since > REVIEW_MAX_DELAY_MS) return "tooLate";
  if (inQuietHours(now, timezone)) return "quietHours";
  return null;
}

/**
 * Elige a quién se le encola en esta pasada: los que pasan la regla, UNO por
 * cliente (dos cortes el mismo día = un solo pedido) y como mucho `room`
 * (el cupo de mensajes que le queda al plan).
 */
export function pickReviewSends(
  candidates: ReviewCandidate[],
  now: Date,
  timezone: string,
  room: number,
): ReviewCandidate[] {
  const out: ReviewCandidate[] = [];
  const seen = new Set<string>();
  const ordered = candidates.slice().sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());
  for (const c of ordered) {
    if (out.length >= room) break;
    if (seen.has(c.clientId)) continue;
    if (reviewSkipReason(c, now, timezone) !== null) continue;
    seen.add(c.clientId);
    out.push(c);
  }
  return out;
}

/** {{1}} cliente · {{2}} barbería · {{3}} liga. */
export function reviewParams(args: { firstName: string; shopName: string; url: string }): string[] {
  return [args.firstName || "👋", args.shopName, args.url];
}

/** El mismo texto que la plantilla dc_barber_resena_google (ventana abierta e Inbox). */
export function renderReviewText(params: string[]): string {
  const [cliente, shopName, url] = params;
  return (
    `Hola ${cliente}, gracias por tu visita a ${shopName}. ` +
    `¿Nos ayudas con una reseña en Google? Es un minuto: ${url}\n\n` +
    `¡Gracias por tu confianza!`
  );
}

/**
 * ¿La fila en cola todavía debe salir? (se vuelve a mirar al mandar).
 * "hold" = todavía no (horas de silencio): se queda en cola sin gastar nada.
 */
export function reviewSendState(args: {
  enabled: boolean;
  url: string | null;
  optedOut: boolean;
  blocked: boolean;
  saleCancelled: boolean;
  queuedAt: Date;
  now: Date;
  timezone: string;
}): { state: "send" } | { state: "hold" } | { state: "stale"; reason: string } {
  if (!args.enabled || !args.url) return { state: "stale", reason: "la barbería apagó el pedido de reseña" };
  if (args.optedOut) return { state: "stale", reason: "el cliente pidió no recibir mensajes" };
  if (args.blocked) return { state: "stale", reason: "el cliente está bloqueado" };
  if (args.saleCancelled) return { state: "stale", reason: "el ticket se canceló" };
  // Se encola a partir de las 2 h: con 22 h más se cumplen las 24 h del cobro.
  if (args.now.getTime() - args.queuedAt.getTime() > REVIEW_MAX_DELAY_MS - REVIEW_DELAY_MS) {
    return { state: "stale", reason: "el pedido de reseña caducó antes de poder enviarse" };
  }
  if (inQuietHours(args.now, args.timezone)) return { state: "hold" };
  return { state: "send" };
}

// ── 5 · «Ya te toca» ───────────────────────────────────────────────────

/** Desde cuántas visitas se conoce el ritmo de un cliente. */
export const REBOOK_MIN_VISITS = 3;
/** Días de gracia después de su intervalo de siempre. */
export const REBOOK_GRACE_DAYS = 7;
/** El ritmo se mide con sus últimas N visitas (lo de hace años ya no cuenta). */
export const REBOOK_RECENT_VISITS = 8;
/** Intervalo mínimo: dos visitas el mismo fin de semana no hacen un ritmo de 1 día. */
export const REBOOK_MIN_INTERVAL_DAYS = 7;
/**
 * Si ya pasó esto DESPUÉS de la fecha en que le tocaba, no se le escribe:
 * ese cliente es de la campaña manual «inactivos». Sin este tope, encender
 * «Ya te toca» le escribía de golpe a todos los que alguna vez dejaron de
 * venir — un cobro de Meta que nadie esperaba.
 */
export const REBOOK_MAX_OVERDUE_DAYS = 30;
/** Cuántos días hacia atrás se leen visitas. */
export const REBOOK_LOOKBACK_DAYS = 730;
/** La fila en cola caduca a los 2 días (cupo agotado, plantilla sin aprobar…). */
export const REBOOK_QUEUE_TTL_MS = 2 * DAY_MS;

/**
 * Su intervalo de siempre, en días: el promedio entre sus últimas visitas
 * (días DISTINTOS, hora de la barbería). null = menos de 3 visitas.
 */
export function visitIntervalDays(visitDays: string[]): number | null {
  const days = Array.from(new Set(visitDays.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))))
    .sort()
    .reverse()
    .slice(0, REBOOK_RECENT_VISITS);
  if (days.length < REBOOK_MIN_VISITS) return null;
  const span = isoDaysBetween(days[days.length - 1], days[0]);
  const avg = span / (days.length - 1);
  return Math.max(REBOOK_MIN_INTERVAL_DAYS, Math.round(avg));
}

/** Último día de visita (el más reciente), o null. */
export function lastVisitDay(visitDays: string[]): string | null {
  const days = visitDays.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  return days.length ? days[days.length - 1] : null;
}

/** Desde qué día «ya le toca»: última visita + su intervalo + 7. */
export function rebookDueDay(visitDays: string[]): string | null {
  const interval = visitIntervalDays(visitDays);
  const last = lastVisitDay(visitDays);
  if (interval === null || !last) return null;
  return addIsoDays(last, interval + REBOOK_GRACE_DAYS);
}

/** Llave del ciclo: un mensaje por cliente y por «última visita». */
export function rebookCycleKey(clientId: string, lastDay: string): string {
  return `${clientId}_${lastDay}`;
}

export interface RebookCandidate {
  clientId: string;
  /** Días de visita (YYYY-MM-DD, hora de la barbería), en cualquier orden. */
  visitDays: string[];
  /** Tiene una cita futura viva (pendiente, confirmada o en curso). */
  hasFuture: boolean;
  optedOut: boolean;
  blocked: boolean;
  phoneOk: boolean;
  /** Ya existe la fila de ESTE ciclo (cualquier estado). */
  alreadySent: boolean;
}

export type RebookSkip =
  | "fewVisits"
  | "notYet"
  | "tooOld"
  | "hasFuture"
  | "optOut"
  | "blocked"
  | "noPhone"
  | "alreadySent"
  | "quietHours";

export function rebookSkipReason(c: RebookCandidate, now: Date, timezone: string): RebookSkip | null {
  const due = rebookDueDay(c.visitDays);
  if (!due) return "fewVisits";
  if (c.alreadySent) return "alreadySent";
  if (c.optedOut) return "optOut";
  if (c.blocked) return "blocked";
  if (!c.phoneOk) return "noPhone";
  if (c.hasFuture) return "hasFuture";
  const today = localDayOf(now, timezone);
  const overdue = isoDaysBetween(due, today);
  if (overdue < 0) return "notYet";
  if (overdue > REBOOK_MAX_OVERDUE_DAYS) return "tooOld";
  if (inQuietHours(now, timezone)) return "quietHours";
  return null;
}

/** Los que toca encolar en esta pasada, como mucho `room` (cupo del plan). */
export function pickRebookSends(
  candidates: RebookCandidate[],
  now: Date,
  timezone: string,
  room: number,
): RebookCandidate[] {
  const out: RebookCandidate[] = [];
  const seen = new Set<string>();
  // Primero los que llevan menos días de retraso: son los más fáciles de recuperar.
  const ordered = candidates
    .map((c) => ({ c, due: rebookDueDay(c.visitDays) ?? "9999-12-31" }))
    .sort((a, b) => (a.due < b.due ? 1 : a.due > b.due ? -1 : 0))
    .map((x) => x.c);
  for (const c of ordered) {
    if (out.length >= room) break;
    if (seen.has(c.clientId)) continue;
    if (rebookSkipReason(c, now, timezone) !== null) continue;
    seen.add(c.clientId);
    out.push(c);
  }
  return out;
}

/** {{1}} cliente · {{2}} barbería · {{3}} días desde la última visita. */
export function rebookParams(args: { firstName: string; shopName: string; daysSince: number }): string[] {
  return [args.firstName || "👋", args.shopName, String(Math.max(0, Math.round(args.daysSince)))];
}

/** La liga de la reserva en línea de la barbería. */
export function rebookUrl(origin: string, slug: string): string {
  return `${origin.replace(/\/+$/, "")}/b/${encodeURIComponent(slug)}/reservar`;
}

/** Final de la liga para el botón de la plantilla (/b/{{1}}). */
export function rebookUrlSuffix(slug: string): string {
  return `${encodeURIComponent(slug)}/reservar`;
}

/**
 * El texto con la ventana abierta (y en la bandeja): las mismas palabras que
 * la plantilla dc_barber_ya_te_toca, pero con la liga escrita en vez de
 * «con el botón de abajo».
 */
export function renderRebookText(params: string[], url: string): string {
  const [cliente, shopName, dias] = params;
  return (
    `Hola ${cliente}, ya te toca: tu última visita a ${shopName} fue hace ${dias} días. ` +
    `Aparta tu lugar aquí: ${url}`
  );
}

export function rebookSendState(args: {
  enabled: boolean;
  optedOut: boolean;
  blocked: boolean;
  hasFuture: boolean;
  /** La última visita de HOY ya no es la del ciclo encolado (volvió). */
  cycleChanged: boolean;
  hasOrigin: boolean;
  queuedAt: Date;
  now: Date;
  timezone: string;
}): { state: "send" } | { state: "hold" } | { state: "stale"; reason: string } {
  if (!args.enabled) return { state: "stale", reason: "la barbería apagó «Ya te toca»" };
  if (args.optedOut) return { state: "stale", reason: "el cliente pidió no recibir mensajes" };
  if (args.blocked) return { state: "stale", reason: "el cliente está bloqueado" };
  if (args.hasFuture) return { state: "stale", reason: "el cliente ya tiene cita" };
  if (args.cycleChanged) return { state: "stale", reason: "el cliente ya volvió" };
  if (!args.hasOrigin) return { state: "stale", reason: "falta el dominio de la app para la liga de reserva" };
  if (args.now.getTime() - args.queuedAt.getTime() > REBOOK_QUEUE_TTL_MS) {
    return { state: "stale", reason: "«Ya te toca» caducó antes de poder enviarse" };
  }
  if (inQuietHours(args.now, args.timezone)) return { state: "hold" };
  return { state: "send" };
}

// ── 6 · Cumpleaños ─────────────────────────────────────────────────────

/** A partir de esta hora (de la barbería) sale la felicitación. */
export const BIRTHDAY_HOUR = 10;
/**
 * Si la campaña MANUAL de cumpleaños ya le llegó en estos días, la automática
 * no le escribe otra vez (mismo número que el candado de la campaña).
 */
export const BIRTHDAY_MANUAL_GUARD_DAYS = 25;

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * ¿Hoy (día local de la barbería) es su cumpleaños? La fecha de nacimiento
 * se guarda a medianoche UTC: se leen mes y día en UTC. Quien nació un 29 de
 * febrero lo celebra el 28 en los años que no son bisiestos.
 */
export function isBirthdayToday(birthday: Date, todayIso: string): boolean {
  const [y, m, d] = todayIso.split("-").map((n) => parseInt(n, 10));
  const bm = birthday.getUTCMonth() + 1;
  const bd = birthday.getUTCDate();
  if (bm === m && bd === d) return true;
  return bm === 2 && bd === 29 && m === 2 && d === 28 && !isLeap(y);
}

/** Días del mes que hoy cuentan como cumpleaños (para el filtro en SQL). */
export function birthdayDaysFor(todayIso: string): { month: number; days: number[] } {
  const [y, m, d] = todayIso.split("-").map((n) => parseInt(n, 10));
  return { month: m, days: m === 2 && d === 28 && !isLeap(y) ? [28, 29] : [d] };
}

/** Llave de «uno al año». */
export function birthdayYearKey(clientId: string, todayIso: string): string {
  return `${clientId}_${todayIso.slice(0, 4)}`;
}

export interface BirthdayCandidate {
  clientId: string;
  birthday: Date;
  optedOut: boolean;
  blocked: boolean;
  phoneOk: boolean;
  /** Ya existe la fila de ESTE año (cualquier estado). */
  alreadySent: boolean;
  /** Cuándo le llegó la campaña MANUAL de cumpleaños (bitácora __campaigns), o null. */
  manualSentAt: Date | null;
}

export type BirthdaySkip =
  | "notToday"
  | "tooEarly"
  | "quietHours"
  | "optOut"
  | "blocked"
  | "noPhone"
  | "alreadySent"
  | "manualSent";

export function birthdaySkipReason(c: BirthdayCandidate, now: Date, timezone: string): BirthdaySkip | null {
  const today = localDayOf(now, timezone);
  if (!isBirthdayToday(c.birthday, today)) return "notToday";
  if (c.alreadySent) return "alreadySent";
  if (c.optedOut) return "optOut";
  if (c.blocked) return "blocked";
  if (!c.phoneOk) return "noPhone";
  if (c.manualSentAt && now.getTime() - c.manualSentAt.getTime() < BIRTHDAY_MANUAL_GUARD_DAYS * DAY_MS) {
    return "manualSent";
  }
  const { hour } = getBarberTzParts(now, timezone || "America/Mexico_City");
  if (hour < BIRTHDAY_HOUR) return "tooEarly";
  if (inQuietHours(now, timezone)) return "quietHours";
  return null;
}

export function pickBirthdaySends(
  candidates: BirthdayCandidate[],
  now: Date,
  timezone: string,
  room: number,
): BirthdayCandidate[] {
  const out: BirthdayCandidate[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (out.length >= room) break;
    if (seen.has(c.clientId)) continue;
    if (birthdaySkipReason(c, now, timezone) !== null) continue;
    seen.add(c.clientId);
    out.push(c);
  }
  return out;
}

/**
 * El texto de la barbería con el premio: si eligió un bono y su texto no usa
 * {premio}, se le agrega «Tu regalo: {premio}.» al final; sin bono, la ficha
 * {premio} se borra (renderCampaignPromo de campaigns.ts hace la sustitución).
 */
export function composeBirthdayPromo(text: string, prizeName: string | null): string {
  const base = cleanBirthdayText(text) || BIRTHDAY_DEFAULT_TEXT;
  if (!prizeName || base.includes("{premio}")) return base;
  return `${base} Tu regalo: {premio}.`;
}

/** {{1}} cliente · {{2}} barbería · {{3}} el texto (ya con el premio). */
export function birthdayParams(args: { firstName: string; shopName: string; promo: string }): string[] {
  return [args.firstName || "👋", args.shopName, args.promo || BIRTHDAY_DEFAULT_TEXT];
}

/** Las mismas palabras que dc_barber_cumpleanos (y que renderCampaignText de whatsapp.ts). */
export function renderBirthdayText(params: string[]): string {
  const [cliente, shopName, promo] = params;
  return `¡Feliz cumpleaños, ${cliente}! 🎉 En ${shopName} queremos dejarte impecable: ${promo} Pásate cuando gustes.`;
}

export function birthdaySendState(args: {
  enabled: boolean;
  optedOut: boolean;
  blocked: boolean;
  queuedAt: Date;
  now: Date;
  timezone: string;
}): { state: "send" } | { state: "hold" } | { state: "stale"; reason: string } {
  if (!args.enabled) return { state: "stale", reason: "la barbería apagó la felicitación automática" };
  if (args.optedOut) return { state: "stale", reason: "el cliente pidió no recibir mensajes" };
  if (args.blocked) return { state: "stale", reason: "el cliente está bloqueado" };
  // Una felicitación que no salió ESE día ya no sale (llegaría tarde).
  if (localDayOf(args.queuedAt, args.timezone) !== localDayOf(args.now, args.timezone)) {
    return { state: "stale", reason: "la felicitación no salió el día del cumpleaños" };
  }
  if (inQuietHours(args.now, args.timezone)) return { state: "hold" };
  return { state: "send" };
}
