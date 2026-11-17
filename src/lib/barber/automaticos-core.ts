// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — MENSAJES AUTOMÁTICOS (ws6-t4 automáticos, 17-nov-2026).
//
// Las reglas PURAS (sin base, sin "server-only") de los envíos que salen
// solos del cron de WhatsApp que ya existe (/api/barber/whatsapp/dispatch,
// cada 5 min):
//
//   4 · Reseña en Google — 2 h después de una visita completada y cobrada.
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
import { getBarberTzParts } from "@/lib/barber/booking-core";

// ── Marcas en BarberMessage.templateName ───────────────────────────────

/** Prefijo común: una sola regla excluye a todos de «lo último que le dijimos». */
export const AUTO_MSG_MARK_PREFIX = "auto:msg:" as const;

export type AutoMsgKind = "resena";

export const AUTO_MSG_KINDS: readonly AutoMsgKind[] = ["resena"] as const;

/** La plantilla del catálogo (whatsapp-core) con la que sale cada tipo fuera de la ventana de 24 h. */
export const AUTO_TEMPLATE_KIND: Record<AutoMsgKind, "autoReview"> = {
  resena: "autoReview",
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

export interface AutoMessagesSettings {
  review: AutoReviewSettings;
}

export const AUTO_DEFAULTS: AutoMessagesSettings = {
  review: { enabled: false, url: null },
};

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
