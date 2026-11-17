// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — CUPONES, núcleo client-safe (ws6-t1 regalo, idea 16,
// 17-nov-2026).
//
// Decisión de Rafael (16): «código, % o $, vigencia, usos máximos y 1 por
// cliente; servicios a los que aplica. Se usa en la reserva pública (muestra
// el precio con descuento) y en Caja (se aplica al ticket). Reportes: usos y
// descuento total.»
//
// Reglas de esta pantalla:
//   · El cupón descuenta SOLO servicios (los que eligió el dueño; ninguno
//     elegido = todos). Nunca productos ni la propina.
//   · % = sobre esos servicios; $ = hasta ese monto, topado en esos servicios.
//   · En el ticket es una línea «Cupón · CÓDIGO» negativa: un DESCUENTO (el
//     corte, Inicio y Reportes lo ven igual que el descuento a mano; la
//     comisión también, como el descuento a mano).
//   · Usos: cuenta lo cobrado (USED) y lo apartado por una reserva viva
//     (RESERVED con la cita sin cancelar ni «no llegó»).
//   · «1 por cliente»: por ficha de cliente o por teléfono.
//
// Sin prisma, sin Decimal y sin "server-only". Dinero en CENTAVOS enteros.
// ═══════════════════════════════════════════════════════════════════════

export type CouponKind = "PERCENT" | "AMOUNT";
export type CouponUseStatus = "RESERVED" | "USED" | "RELEASED";
export type CouponState = "active" | "inactive" | "scheduled" | "expired" | "exhausted";

export const COUPON_LINE_PREFIX = "Cupón · ";
export const COUPON_CODE_MIN = 3;
export const COUPON_CODE_MAX = 20;
export const COUPON_MAX_AMOUNT = 50_000;
export const COUPON_NOTE_MAX = 200;

export function couponLineDescription(code: string): string {
  return `${COUPON_LINE_PREFIX}${code}`;
}

export function isCouponLine(description: string | null | undefined): boolean {
  return typeof description === "string" && description.startsWith(COUPON_LINE_PREFIX);
}

/** «  verano-10 » → «VERANO-10»; null si no es un código válido. */
export function normalizeCouponCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const s = input.trim().toUpperCase().replace(/\s+/g, "");
  if (!/^[A-Z0-9][A-Z0-9-]*$/.test(s)) return null;
  if (s.length < COUPON_CODE_MIN || s.length > COUPON_CODE_MAX) return null;
  return s;
}

export interface CouponRule {
  kind: CouponKind;
  /** % (0–100] o pesos. */
  value: number;
  /** Vacío = todos los servicios. */
  serviceIds: string[];
}

export interface CouponLine {
  serviceId: string | null;
  /** Lo que vale la línea en este ticket (precio × cantidad, ya con canjes), centavos. */
  cents: number;
}

/** A cuánto aplica (servicios elegibles) y cuánto descuenta, en centavos. */
export function couponDiscountCents(rule: CouponRule, lines: CouponLine[]): { eligibleCents: number; discountCents: number } {
  const only = new Set(rule.serviceIds);
  let eligible = 0;
  for (const l of lines) {
    if (!l.serviceId || l.cents <= 0) continue;
    if (only.size > 0 && !only.has(l.serviceId)) continue;
    eligible += l.cents;
  }
  let off = 0;
  if (rule.kind === "PERCENT") off = Math.round((eligible * rule.value) / 100);
  else off = Math.min(Math.round(rule.value * 100), eligible);
  return { eligibleCents: eligible, discountCents: Math.max(0, Math.min(off, eligible)) };
}

export interface CouponForState {
  isActive: boolean;
  startsAt: string | Date | null;
  endsAt: string | Date | null;
  maxUses: number | null;
}

/** Estado del cupón hoy (sin mirar al cliente). `uses` = usos que cuentan. */
export function couponState(c: CouponForState, uses: number, now: Date = new Date()): CouponState {
  if (!c.isActive) return "inactive";
  if (c.startsAt && new Date(c.startsAt).getTime() > now.getTime()) return "scheduled";
  if (c.endsAt && new Date(c.endsAt).getTime() <= now.getTime()) return "expired";
  if (c.maxUses !== null && uses >= c.maxUses) return "exhausted";
  return "active";
}

/** Por qué no se puede usar AQUÍ (o null si sí). El orden es el del mensaje que se enseña. */
export type CouponBlocker =
  | "COUPON_NOT_FOUND"
  | "COUPON_INACTIVE"
  | "COUPON_NOT_STARTED"
  | "COUPON_EXPIRED"
  | "COUPON_EXHAUSTED"
  | "COUPON_ALREADY_USED"
  | "COUPON_NEEDS_CLIENT"
  | "COUPON_NOT_APPLICABLE";

export function couponBlocker(args: {
  coupon: (CouponForState & { onePerClient: boolean }) | null;
  uses: number;
  /** Usos que cuentan de ESTE cliente/teléfono. */
  clientUses: number;
  /** Hay a quién atribuirle el uso (ficha o teléfono). */
  hasClient: boolean;
  eligibleCents: number;
  now?: Date;
}): CouponBlocker | null {
  const c = args.coupon;
  if (!c) return "COUPON_NOT_FOUND";
  const st = couponState(c, args.uses, args.now ?? new Date());
  if (st === "inactive") return "COUPON_INACTIVE";
  if (st === "scheduled") return "COUPON_NOT_STARTED";
  if (st === "expired") return "COUPON_EXPIRED";
  if (st === "exhausted") return "COUPON_EXHAUSTED";
  if (c.onePerClient) {
    if (!args.hasClient) return "COUPON_NEEDS_CLIENT";
    if (args.clientUses > 0) return "COUPON_ALREADY_USED";
  }
  if (args.eligibleCents <= 0) return "COUPON_NOT_APPLICABLE";
  return null;
}

/** Mensaje en español para el panel y la reserva (la pantalla en inglés usa su diccionario). */
export const COUPON_MESSAGES: Record<CouponBlocker, string> = {
  COUPON_NOT_FOUND: "Ese cupón no existe",
  COUPON_INACTIVE: "Ese cupón está pausado",
  COUPON_NOT_STARTED: "Ese cupón todavía no empieza",
  COUPON_EXPIRED: "Ese cupón ya venció",
  COUPON_EXHAUSTED: "Ese cupón ya se usó todas las veces que se podía",
  COUPON_ALREADY_USED: "Ese cupón ya se usó con este cliente",
  COUPON_NEEDS_CLIENT: "Ese cupón es de uno por cliente: elige al cliente",
  COUPON_NOT_APPLICABLE: "Ese cupón no aplica a los servicios elegidos",
};

// ── Formulario del dueño ────────────────────────────────────────────────

export interface CouponInput {
  code: string;
  kind: CouponKind;
  value: number;
  /** «YYYY-MM-DD» (primer día que vale) o null. */
  startsOn: string | null;
  /** «YYYY-MM-DD» (último día que vale) o null. */
  endsOn: string | null;
  maxUses: number | null;
  onePerClient: boolean;
  serviceIds: string[];
  isActive: boolean;
  note: string | null;
}

/** Igual que en membresías: un objeto con los dos campos opcionales (strict: false no estrecha por `ok`). */
export interface CouponInputResult {
  ok: boolean;
  value?: CouponInput;
  error?: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function validateCouponInput(raw: Record<string, unknown>): CouponInputResult {
  const code = normalizeCouponCode(raw.code);
  if (!code) return { ok: false, error: "El código va de 3 a 20 letras, números o guiones" };
  const kind = raw.kind === "AMOUNT" ? "AMOUNT" : raw.kind === "PERCENT" ? "PERCENT" : null;
  if (!kind) return { ok: false, error: "Elige si el cupón es en % o en pesos" };
  const text = typeof raw.value === "number" ? String(raw.value) : typeof raw.value === "string" ? raw.value.trim() : "";
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(text)) return { ok: false, error: "Escribe cuánto descuenta" };
  const value = Number(text);
  if (!(value > 0)) return { ok: false, error: "Escribe cuánto descuenta" };
  if (kind === "PERCENT" && value > 100) return { ok: false, error: "El descuento en % va de 1 a 100" };
  if (kind === "AMOUNT" && value > COUPON_MAX_AMOUNT) return { ok: false, error: "El descuento en pesos va hasta $50,000" };
  const day = (v: unknown): string | null | false => (v === null || v === undefined || v === "" ? null : typeof v === "string" && DAY.test(v) ? v : false);
  const startsOn = day(raw.startsOn);
  const endsOn = day(raw.endsOn);
  if (startsOn === false || endsOn === false) return { ok: false, error: "Revisa las fechas de vigencia" };
  if (startsOn && endsOn && startsOn > endsOn) return { ok: false, error: "La vigencia termina antes de empezar" };
  let maxUses: number | null = null;
  if (raw.maxUses !== null && raw.maxUses !== undefined && raw.maxUses !== "") {
    const n = Number(raw.maxUses);
    if (!Number.isInteger(n) || n < 1 || n > 100000) return { ok: false, error: "Los usos máximos van de 1 a 100,000 (vacío = sin tope)" };
    maxUses = n;
  }
  const serviceIds = Array.isArray(raw.serviceIds)
    ? Array.from(new Set(raw.serviceIds.filter((v): v is string => typeof v === "string" && v.length > 0 && v.length <= 64)))
    : [];
  if (serviceIds.length > 200) return { ok: false, error: "Demasiados servicios" };
  const noteRaw = typeof raw.note === "string" ? raw.note.trim() : "";
  if (noteRaw.length > COUPON_NOTE_MAX) return { ok: false, error: "La nota es demasiado larga" };
  return {
    ok: true,
    value: {
      code,
      kind,
      value: Math.round(value * 100) / 100,
      startsOn,
      endsOn,
      maxUses,
      onePerClient: raw.onePerClient !== false,
      serviceIds,
      isActive: raw.isActive !== false,
      note: noteRaw || null,
    },
  };
}

/** «10%» o «$50» para enseñar. */
export function couponValueLabel(kind: CouponKind, value: number): string {
  if (kind === "PERCENT") return `${Number.isInteger(value) ? value : value.toFixed(2)}%`;
  return `$${value.toFixed(2).replace(/\.00$/, "")}`;
}

// ── Reportes ─────────────────────────────────────────────────────────────

export interface CouponReport {
  /** Tickets con cupón en el periodo. */
  uses: number;
  /** Σ descuento de esos tickets (pesos). */
  discount: number;
  /** Reservas vivas que traen cupón y aún no se cobran. */
  reserved: number;
  byCoupon: Array<{ code: string; uses: number; discount: number }>;
}

export function couponReport(rows: Array<{ code: string; status: string; discount: number }>): CouponReport {
  const by = new Map<string, { uses: number; cents: number }>();
  let uses = 0;
  let cents = 0;
  let reserved = 0;
  for (const r of rows) {
    if (r.status === "RESERVED") {
      reserved += 1;
      continue;
    }
    if (r.status !== "USED") continue;
    const c = Math.round(r.discount * 100);
    uses += 1;
    cents += c;
    const b = by.get(r.code) ?? { uses: 0, cents: 0 };
    b.uses += 1;
    b.cents += c;
    by.set(r.code, b);
  }
  return {
    uses,
    discount: cents / 100,
    reserved,
    byCoupon: [...by.entries()]
      .map(([code, b]) => ({ code, uses: b.uses, discount: b.cents / 100 }))
      .sort((a, b) => b.discount - a.discount || a.code.localeCompare(b.code)),
  };
}
