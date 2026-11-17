// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — TARJETAS DE REGALO, núcleo client-safe (ws6-t1 regalo,
// 17-nov-2026).
//
// Decisión de Rafael (15): «se venden en Caja (monto libre o fijo), código +
// QR impresos y/o por WhatsApp. Igual que los anticipos: el dinero entra a
// caja al venderse pero NO es venta/ganancia; cuenta como venta cuando se usa
// (nuevo método de pago «Tarjeta de regalo», puede usarse en partes). Sin
// vencimiento por defecto (el dueño puede ponerle). Reportes: vendidas,
// usadas, saldo pendiente. Cancelar una venta de tarjeta solo si no se ha
// usado.»
//
// CÓMO QUEDA EN LOS TICKETS (sin columnas nuevas en barber_sales ni un valor
// nuevo del enum de método de pago, que tumbaría al servidor viejo):
//
//   · VENTA de la tarjeta = ticket de mostrador (createCounterTicketTx) con el
//     sello {"k":"giftcard","gc":<id>}, subtotal 0, propina 0 y total = lo
//     cobrado, con su método (efectivo, tarjeta o transferencia). Todo lo que
//     suma `total` (el efectivo esperado, el corte por método, lo cobrado) lo
//     ve entrar; todo lo que suma `subtotal` (Ingresos, ventas, ticket
//     promedio, producido) NO lo ve: no es venta.
//
//   · USO de la tarjeta = el ticket de la visita conserva su subtotal entero
//     (la venta cuenta HOY, cuando se usa) y su `total` baja en lo que pagó la
//     tarjeta: total = subtotal + propina − tarjeta. El resto se paga con el
//     método del ticket. Así el cajón solo espera lo que de verdad entró.
//     Lo pagado con tarjeta de regalo de un ticket de venta es, por tanto,
//     subtotal + propina − total (giftCardPaidCents / caja-resumen.ts).
//
//   · Cada uso queda además en barber_gift_card_moves (USE / RESTORE) con su
//     ticket: es la historia de la tarjeta y su saldo.
//
// Sin prisma, sin Decimal y sin "server-only": lo importan la pantalla y el
// servidor. El dinero aquí va en CENTAVOS enteros.
// ═══════════════════════════════════════════════════════════════════════

/** Sin 0/O, 1/I/L: se dicta por teléfono y se teclea sin confundirse. */
export const GIFT_CARD_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const GIFT_CARD_CODE_LENGTH = 8;

/** Tope de una tarjeta (pesos). Más que eso es un error de dedo. */
export const GIFT_CARD_MAX = 50_000;
export const GIFT_CARD_MAX_CENTS = GIFT_CARD_MAX * 100;
/** Montos fijos que el dueño puede dejar listos en Caja. */
export const GIFT_CARD_MAX_PRESETS = 6;
export const GIFT_CARD_TEXT_MAX = 200;

export type GiftCardStatus = "ACTIVE" | "CANCELLED";
/** Cómo se enseña: activa con saldo, agotada, vencida o cancelada. */
export type GiftCardState = "active" | "spent" | "expired" | "cancelled";

/** Código nuevo «ABCD-EFGH». `rand` devuelve [0, 1) (inyectable en pruebas). */
export function generateGiftCardCode(rand: () => number = Math.random): string {
  let raw = "";
  for (let i = 0; i < GIFT_CARD_CODE_LENGTH; i++) {
    raw += GIFT_CARD_CODE_ALPHABET[Math.floor(rand() * GIFT_CARD_CODE_ALPHABET.length) % GIFT_CARD_CODE_ALPHABET.length];
  }
  return formatGiftCardCode(raw);
}

/** «abcdefgh» → «ABCD-EFGH» (no valida). */
export function formatGiftCardCode(raw: string): string {
  const s = raw.toUpperCase();
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/**
 * Lo que alguien tecleó (con espacios, guiones, minúsculas; también la URL
 * del QR) → el código canónico «ABCD-EFGH», o null si no es un código.
 */
export function normalizeGiftCardCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let s = input.trim();
  // El QR lleva el código al final de una liga (…/regalo/ABCD-EFGH) o como ?code=.
  const m = /(?:code=|\/)([A-Za-z0-9-]{8,9})\/?$/.exec(s);
  if (m) s = m[1];
  const raw = s.toUpperCase().replace(/[\s-]/g, "");
  if (raw.length !== GIFT_CARD_CODE_LENGTH) return null;
  for (const ch of raw) if (!GIFT_CARD_CODE_ALPHABET.includes(ch)) return null;
  return formatGiftCardCode(raw);
}

/** Pesos (número o texto) → centavos enteros, o null si no es un monto válido de tarjeta. */
export function giftAmountCents(v: unknown): number | null {
  const text = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim().replace(/[$,\s]/g, "") : "";
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  if (!Number.isFinite(cents) || cents < 100 || cents > GIFT_CARD_MAX_CENTS) return null;
  return cents;
}

/** Montos fijos: sin repetir, ordenados, válidos, a lo más GIFT_CARD_MAX_PRESETS. */
export function cleanPresets(values: unknown): number[] | null {
  if (!Array.isArray(values)) return null;
  const seen = new Set<number>();
  for (const v of values) {
    const c = giftAmountCents(v);
    if (c === null) return null;
    seen.add(c);
  }
  if (seen.size > GIFT_CARD_MAX_PRESETS) return null;
  return [...seen].sort((a, b) => a - b).map((c) => c / 100);
}

/** Estado que se enseña. `expiresAt` es el ÚLTIMO instante válido (exclusivo). */
export function giftCardState(
  card: { status: string; balanceCents: number; expiresAt: string | Date | null },
  now: Date = new Date(),
): GiftCardState {
  if (card.status === "CANCELLED") return "cancelled";
  if (card.balanceCents <= 0) return "spent";
  if (card.expiresAt && new Date(card.expiresAt).getTime() <= now.getTime()) return "expired";
  return "active";
}

/**
 * ¿Cuánto de ESTE ticket se puede pagar con la tarjeta? Lo que se debe
 * (subtotal + propina) topado por el saldo. Centavos.
 */
export function giftCardMaxUse(dueCents: number, balanceCents: number): number {
  return Math.max(0, Math.min(dueCents, balanceCents));
}

/**
 * Lo pagado con tarjeta de regalo en un ticket de VENTA: subtotal + propina −
 * total (centavos). 0 en cualquier otro ticket o si no cuadra (nunca negativo).
 */
export function giftCardPaidCents(t: { kind: string; cancelled?: boolean; subtotal: number; tip: number; total: number }): number {
  if (t.cancelled || t.kind !== "sale") return 0;
  const g = Math.round(t.subtotal * 100) + Math.round(t.tip * 100) - Math.round(t.total * 100);
  return g > 0 ? g : 0;
}

/** «$1,234.50» sin depender de Intl del navegador (también para el mensaje). */
function pesos(cents: number): string {
  const n = (cents / 100).toFixed(2);
  const [int, dec] = n.split(".");
  return `$${int.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${dec}`;
}

/**
 * El texto que el mostrador manda por WhatsApp (liga wa.me: lo abre la
 * persona; DaleControl no manda nada ni cobra mensaje). Español o inglés.
 */
export function giftCardMessage(args: {
  locale: "es" | "en";
  shopName: string;
  code: string;
  amountCents: number;
  recipientName?: string | null;
  fromName?: string | null;
  message?: string | null;
  expiresOn?: string | null;
  url?: string | null;
}): string {
  const en = args.locale === "en";
  const lines: string[] = [];
  const hi = args.recipientName ? (en ? `Hi ${args.recipientName}!` : `¡Hola ${args.recipientName}!`) : en ? "Hi!" : "¡Hola!";
  lines.push(hi);
  lines.push(
    en
      ? `${args.fromName ? `${args.fromName} sent you` : "You got"} a gift card for ${pesos(args.amountCents)} at ${args.shopName}.`
      : `${args.fromName ? `${args.fromName} te regaló` : "Te regalaron"} una tarjeta de regalo de ${pesos(args.amountCents)} en ${args.shopName}.`,
  );
  if (args.message) lines.push(`«${args.message}»`);
  lines.push(en ? `Your code: ${args.code}` : `Tu código: ${args.code}`);
  if (args.expiresOn) lines.push(en ? `Valid until ${args.expiresOn}.` : `Vale hasta el ${args.expiresOn}.`);
  lines.push(en ? "Show it at the counter when you pay." : "Muéstralo en el mostrador al pagar.");
  if (args.url) lines.push(args.url);
  return lines.join("\n");
}

// ── Reportes ─────────────────────────────────────────────────────────────

export interface GiftCardReport {
  /** Tarjetas vendidas en el periodo (tickets vivos de venta de tarjeta). */
  sold: { count: number; total: number };
  /** Lo pagado con tarjeta de regalo en el periodo (usos − devoluciones de usos). */
  used: { count: number; total: number };
  /** Saldo que se debe HOY: tarjetas activas, no vencidas. */
  outstanding: { count: number; total: number };
  /** Saldo de tarjetas vencidas (ya no se puede usar; informativo). */
  expired: { count: number; total: number };
}

export function emptyGiftCardReport(): GiftCardReport {
  return { sold: { count: 0, total: 0 }, used: { count: 0, total: 0 }, outstanding: { count: 0, total: 0 }, expired: { count: 0, total: 0 } };
}

/**
 * El reporte de tarjetas, puro (centavos adentro, pesos afuera).
 *   sold  ← tickets de venta de tarjeta vivos del periodo (lo que entró a caja).
 *   used  ← movimientos del periodo: USE suma, RESTORE (ticket cancelado) resta.
 *   outstanding / expired ← saldo de las tarjetas HOY.
 */
export function giftCardReport(args: {
  soldTickets: Array<{ total: number; cancelled: boolean }>;
  moves: Array<{ kind: string; amount: number }>;
  cards: Array<{ status: string; balance: number; expiresAt: string | Date | null }>;
  now?: Date;
}): GiftCardReport {
  const r = emptyGiftCardReport();
  let soldC = 0;
  for (const t of args.soldTickets) {
    if (t.cancelled) continue;
    r.sold.count += 1;
    soldC += Math.round(t.total * 100);
  }
  let usedC = 0;
  for (const m of args.moves) {
    const c = Math.round(Math.abs(m.amount) * 100);
    if (m.kind === "USE") {
      r.used.count += 1;
      usedC += c;
    } else if (m.kind === "RESTORE") {
      r.used.count -= 1;
      usedC -= c;
    }
  }
  let outC = 0;
  let expC = 0;
  for (const c of args.cards) {
    const balanceCents = Math.round(c.balance * 100);
    const st = giftCardState({ status: c.status, balanceCents, expiresAt: c.expiresAt }, args.now ?? new Date());
    if (st === "active") {
      r.outstanding.count += 1;
      outC += balanceCents;
    } else if (st === "expired") {
      r.expired.count += 1;
      expC += balanceCents;
    }
  }
  r.sold.total = soldC / 100;
  r.used.count = Math.max(0, r.used.count);
  r.used.total = usedC / 100;
  r.outstanding.total = outC / 100;
  r.expired.total = expC / 100;
  return r;
}
