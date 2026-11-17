/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — LISTA DE ESPERA, núcleo PURO (ws6-t4, 17-nov-2026).

   Sin prisma, sin "server-only": las reglas que deciden a quién se le avisa
   de un hueco, qué dice su liga y qué texto le llega. Se prueban en
   __tests__/lista-espera.test.ts sin base. La capa con base de datos es
   ./lista-espera.ts.

   Decisión de Rafael (17-nov): el cliente se apunta para UN día, con barbero
   y servicio opcionales. Si se libera un hueco que le sirve, WhatsApp a
   TODOS los apuntados que encajan; el primero que reserva se lo queda; a los
   demás la liga les dice «ya lo tomaron». Caduca al pasar el día.
   ═══════════════════════════════════════════════════════════════════════ */

import { barberClientOptedOut } from "@/lib/barber/whatsapp-core";

// ── Parámetros ──────────────────────────────────────────────────────────

/**
 * ¿Se le puede escribir a este teléfono? (ficha de cliente de la barbería, o
 * null si no tiene). No a quien está bloqueado ni a quien se dio de baja
 * (`__optout`, la misma llave de Campañas, recordatorios y automáticos). La
 * usan el ENCOLADO y el ENVÍO (unión push6: el aviso puede esperar en cola
 * por el cupo y el cliente darse de baja mientras tanto).
 */
export function waitlistMayMessage(client: { blockedAt: Date | null; preferences: unknown } | null | undefined): boolean {
  if (!client) return true;
  return !client.blockedAt && !barberClientOptedOut(client.preferences);
}

/** Cuántos avisos de «se liberó un lugar» puede recibir UNA entrada, en total. */
export const WAITLIST_MAX_OFFERS_PER_ENTRY = 3;
/** Cuántas entradas vivas puede tener un teléfono en una barbería (anti-abuso). */
export const WAITLIST_MAX_OPEN_PER_PHONE = 3;
/** Cuántos días hacia adelante se puede apuntar (el mismo tope que la reserva). */
export const WAITLIST_MAX_DAYS_AHEAD = 60;
/** Largo máximo de la nota que deja Recepción. */
export const WAITLIST_NOTES_MAX = 200;
/** Cuántas combinaciones (día · barbero · duración) revisa una pasada del despacho por barbería. */
export const WAITLIST_GROUPS_PER_PASS = 20;

export type WaitlistStatus = "WAITING" | "BOOKED" | "CANCELLED" | "EXPIRED";
export type WaitlistSource = "PUBLIC" | "PANEL";

export function isWaitlistStatus(v: unknown): v is WaitlistStatus {
  return v === "WAITING" || v === "BOOKED" || v === "CANCELLED" || v === "EXPIRED";
}

// ── Caducidad ───────────────────────────────────────────────────────────

/** ¿Ya pasó el día de la entrada? (`todayISO` = hoy en la zona de la barbería). */
export function waitlistDayPassed(dateISO: string, todayISO: string): boolean {
  return dateISO < todayISO;
}

/**
 * Estado que se ENSEÑA: una entrada que sigue «esperando» pero cuyo día ya
 * pasó se ve como caducada aunque el despacho todavía no la haya marcado.
 */
export function effectiveWaitlistStatus(status: WaitlistStatus, dateISO: string, todayISO: string): WaitlistStatus {
  if (status === "WAITING" && waitlistDayPassed(dateISO, todayISO)) return "EXPIRED";
  return status;
}

// ── A quién se le avisa ─────────────────────────────────────────────────

/**
 * ¿Qué hueco se le avisa a ESTA entrada en esta pasada? null = ninguno.
 *
 *   · `freeTimes` son los horarios libres YA calculados para su día, su
 *     barbero (o cualquiera) y su duración — los mismos que vería en la
 *     reserva pública.
 *   · Si alguno de los huecos que ya se le avisaron SIGUE libre, no se le
 *     manda otro: su liga todavía sirve y un segundo mensaje sería ruido (y
 *     cuesta).
 *   · Tope de WAITLIST_MAX_OFFERS_PER_ENTRY avisos por entrada.
 *   · Se le ofrece el PRIMER hueco libre que todavía no se le haya avisado.
 *
 * Como cada entrada se decide por separado, cuando se libera un hueco le
 * llega a TODAS las que encajan; la reserva (con su candado) decide quién se
 * lo queda.
 */
export function pickWaitlistOffer(args: {
  freeTimes: string[];
  /** "HH:MM" de los huecos que ya se le avisaron a la entrada. */
  offeredTimes: string[];
  maxOffers?: number;
}): string | null {
  const max = args.maxOffers ?? WAITLIST_MAX_OFFERS_PER_ENTRY;
  const free = [...args.freeTimes].sort();
  if (free.length === 0) return null;
  const offered = new Set(args.offeredTimes);
  if (free.some((t) => offered.has(t))) return null;
  if (args.offeredTimes.length >= max) return null;
  return free.find((t) => !offered.has(t)) ?? null;
}

/** Llave para agrupar entradas que comparten cálculo de huecos. */
export function waitlistGroupKey(e: { date: string; barberId: string | null; durationMin: number }): string {
  return `${e.date}|${e.barberId ?? "*"}|${e.durationMin}`;
}

// ── Lo que dice la liga ─────────────────────────────────────────────────

export type WaitlistLinkState =
  /** Hay al menos un horario libre que le sirve: puede apartarlo. */
  | "open"
  /** Se le avisó un hueco y ya no está libre (y no hay otro): «ya lo tomaron». */
  | "taken"
  /** Sigue apuntado y todavía no se libera nada (o nunca se le avisó). */
  | "waiting"
  /** Ya reservó desde la lista. */
  | "booked"
  /** El día pasó, o la barbería quitó la entrada. */
  | "closed";

export function waitlistLinkState(args: {
  status: WaitlistStatus;
  dateISO: string;
  todayISO: string;
  freeTimes: string[];
  offeredTimes: string[];
}): WaitlistLinkState {
  if (args.status === "BOOKED") return "booked";
  if (effectiveWaitlistStatus(args.status, args.dateISO, args.todayISO) !== "WAITING") return "closed";
  if (args.freeTimes.length > 0) return "open";
  return args.offeredTimes.length > 0 ? "taken" : "waiting";
}

/** Al reservar desde la liga, `slotTaken` se le dice como «ya lo tomaron». */
export function waitlistBookingErrorIsTaken(code: string): boolean {
  return code === "slotTaken" || code === "badBarber" || code === "pastDate";
}

// ── El WhatsApp ─────────────────────────────────────────────────────────

/**
 * Marca de la fila de la cola: `auto:espera:<idDelAviso>`. Con ella el
 * emisor sabe que es un aviso de lista de espera, vuelve a leerlo al mandar
 * (por si la entrada ya reservó o el día pasó) y arma los parámetros de la
 * plantilla.
 */
export const WAITLIST_MARK_PREFIX = "auto:espera:" as const;

export function waitlistOfferMark(offerId: string): string {
  return `${WAITLIST_MARK_PREFIX}${offerId}`;
}

export function isWaitlistOfferRow(templateName: string | null | undefined): boolean {
  return typeof templateName === "string" && templateName.startsWith(WAITLIST_MARK_PREFIX);
}

export function offerIdOfWaitlistRow(templateName: string | null | undefined): string | null {
  if (!isWaitlistOfferRow(templateName)) return null;
  const id = (templateName as string).slice(WAITLIST_MARK_PREFIX.length).trim();
  return id || null;
}

/** Parámetros de `dc_barber_lista_espera`, en su orden: cliente, barbería, fecha y hora, enlace. */
export function waitlistOfferParams(args: {
  firstName: string;
  shopName: string;
  when: string;
  url: string;
}): string[] {
  return [args.firstName || "Hola", args.shopName, args.when, args.url];
}

/**
 * El mismo texto que la plantilla (para cuando la ventana de 24 h está
 * abierta y sale como texto libre). Si cambia uno, cambia el otro: lo fija
 * la prueba contra el catálogo.
 */
export function renderWaitlistOfferText(params: string[]): string {
  const [name, shop, when, url] = params;
  return (
    `Hola ${name}, se liberó un lugar en ${shop} el ${when}.\n\n` +
    `Apártalo aquí: ${url}\n\n` +
    "Le avisamos a todos los de la lista de espera: el primero que lo aparte se lo queda."
  );
}

/** Liga absoluta de la entrada. `origin` sin diagonal final. */
export function waitlistLinkUrl(origin: string, slug: string, token: string): string {
  return `${origin.replace(/\/+$/, "")}/b/${encodeURIComponent(slug)}/espera/${encodeURIComponent(token)}`;
}

/** Fecha y hora para el mensaje: «martes 26 de agosto a las 5:00 p.m.». */
export function waitlistWhenText(startAt: Date, timezone: string, locale: string): string {
  const loc = locale === "en" ? "en-US" : "es-MX";
  const day = new Intl.DateTimeFormat(loc, {
    timeZone: timezone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(startAt);
  const time = new Intl.DateTimeFormat(loc, {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(startAt);
  return locale === "en" ? `${day} at ${time}` : `${day} a las ${time}`;
}

// ── Quién ve qué en el panel ────────────────────────────────────────────

/**
 * Alcance de la lista en el panel. El permiso (`waitlist.manage`) da la
 * puerta; el ROL Barbero, si alguien se lo dio a mano, solo ve y toca las
 * entradas que lo piden a ÉL (nunca las de «cualquiera» ni las de otro).
 */
export type WaitlistScope = "all" | { barberId: string } | null;

export function waitlistScope(user: { role: string; canManage: boolean; ownBarberId: string | null }): WaitlistScope {
  if (!user.canManage) return null;
  if (user.role === "BARBER") return user.ownBarberId ? { barberId: user.ownBarberId } : null;
  return "all";
}

export function waitlistEntryVisible(scope: WaitlistScope, entryBarberId: string | null): boolean {
  if (scope === "all") return true;
  if (!scope) return false;
  return entryBarberId !== null && entryBarberId === scope.barberId;
}
