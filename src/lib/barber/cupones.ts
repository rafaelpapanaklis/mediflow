// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — CUPONES, servidor (ws6-t1 regalo, idea 16, 17-nov-2026).
//
// Lista con usos y descuento, alta/edición/pausa (coupons.manage), la vista
// previa de la reserva pública (precio con descuento) y el reporte. Las
// reglas están en cupones-core.ts; lo transaccional, en cupones-tx.ts.
// barbershopId sale SIEMPRE del BarberContext (o del slug, en la reserva).
// ═══════════════════════════════════════════════════════════════════════
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { assertBarberPermission, type BarberContext } from "@/lib/barber-auth";
import { BarberCajaError, DEFAULT_BARBER_TZ, toNum, zonedMidnightUtc } from "@/lib/barber/commissions";
import {
  couponBlocker,
  couponDiscountCents,
  couponReport,
  couponState,
  COUPON_MESSAGES,
  normalizeCouponCode,
  validateCouponInput,
  type CouponBlocker,
  type CouponKind,
  type CouponReport,
  type CouponState,
} from "@/lib/barber/cupones-core";
import { countCouponUsesTx, couponOf, couponsReady, phone10 } from "@/lib/barber/cupones-tx";
import { dayOfExpiry, expiresAtFromDay } from "@/lib/barber/regalo";
import { cargarAjustes } from "@/lib/barber/precio-barbero";
import { AJUSTES_VACIOS, precioConBarbero } from "@/lib/barber/precio-barbero-core";

export { couponsReady };

export interface CouponDTO {
  id: string;
  code: string;
  kind: CouponKind;
  value: number;
  startsOn: string | null;
  endsOn: string | null;
  maxUses: number | null;
  onePerClient: boolean;
  serviceIds: string[];
  isActive: boolean;
  note: string | null;
  state: CouponState;
  /** Usos que cuentan (cobrados + apartados por reservas vivas). */
  uses: number;
  /** Cobrados y su descuento total. */
  usedCount: number;
  discountTotal: number;
}

function tzOf(ctx: BarberContext): string {
  return ctx.barbershop.timezone || DEFAULT_BARBER_TZ;
}

function sqlPending(): BarberCajaError {
  return new BarberCajaError(409, "COUPONS_SQL_PENDING", "Falta activar los cupones (sql/barber_cupones.sql)");
}

/** «YYYY-MM-DD» → medianoche local de ese día (primer instante que vale). */
function startOfDayFrom(day: string, tz: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  return zonedMidnightUtc(Number(m[1]), Number(m[2]), Number(m[3]), tz);
}

/** Medianoche local → «YYYY-MM-DD» (primer día que vale). */
function dayOfStart(d: Date, tz: string): string {
  return dayOfExpiry(new Date(d.getTime() + 1), tz);
}

/** Cupones de la sede con sus números. null = sin SQL. */
export async function listCoupons(ctx: BarberContext, now: Date = new Date()): Promise<CouponDTO[] | null> {
  assertBarberPermission(ctx, "cash.view");
  if (!(await couponsReady(prisma))) return null;
  const rows = await prisma.$queryRaw<
    Array<{
      id: string; code: string; kind: string; value: Prisma.Decimal; startsAt: Date | null; endsAt: Date | null;
      maxUses: number | null; onePerClient: boolean; serviceIds: string[] | null; isActive: boolean; note: string | null;
      uses: number; used_count: number; discount_total: Prisma.Decimal | null;
    }>
  >`
    SELECT c."id", c."code", c."kind", c."value", c."startsAt", c."endsAt", c."maxUses", c."onePerClient", c."serviceIds",
           c."isActive", c."note",
           COUNT(u."id") FILTER (WHERE u."status" = 'USED'
             OR (u."status" = 'RESERVED' AND (a."id" IS NULL OR a."status"::text NOT IN ('CANCELLED', 'NO_SHOW'))))::int AS "uses",
           COUNT(u."id") FILTER (WHERE u."status" = 'USED')::int AS "used_count",
           SUM(u."discount") FILTER (WHERE u."status" = 'USED') AS "discount_total"
    FROM "barber_coupons" c
    LEFT JOIN "barber_coupon_uses" u ON u."couponId" = c."id"
    LEFT JOIN "barber_appointments" a ON a."id" = u."appointmentId"
    WHERE c."barbershopId" = ${ctx.barbershopId}
    GROUP BY c."id"
    ORDER BY c."isActive" DESC, c."createdAt" DESC
    LIMIT 300
  `;
  const tz = tzOf(ctx);
  return rows.map((r) => {
    const c = couponOf(r);
    return {
      id: c.id,
      code: c.code,
      kind: c.kind,
      value: c.value,
      startsOn: c.startsAt ? dayOfStart(c.startsAt, tz) : null,
      endsOn: c.endsAt ? dayOfExpiry(c.endsAt, tz) : null,
      maxUses: c.maxUses,
      onePerClient: c.onePerClient,
      serviceIds: c.serviceIds,
      isActive: c.isActive,
      note: r.note,
      state: couponState(c, Number(r.uses), now),
      uses: Number(r.uses),
      usedCount: Number(r.used_count),
      discountTotal: toNum(r.discount_total ?? 0),
    };
  });
}

/** Alta (id null) o edición de un cupón de la sede. */
export async function saveCoupon(ctx: BarberContext, id: string | null, raw: Record<string, unknown>): Promise<string> {
  assertBarberPermission(ctx, "coupons.manage");
  if (!(await couponsReady(prisma))) throw sqlPending();
  const v = validateCouponInput(raw);
  if (!v.ok || !v.value) throw new BarberCajaError(400, "COUPON_INVALID", v.error ?? "Revisa el cupón");
  const c = v.value;
  const tz = tzOf(ctx);
  const startsAt = c.startsOn ? startOfDayFrom(c.startsOn, tz) : null;
  const endsAt = c.endsOn ? expiresAtFromDay(c.endsOn, tz) : null;
  if ((c.startsOn && !startsAt) || (c.endsOn && !endsAt)) throw new BarberCajaError(400, "COUPON_INVALID", "Revisa las fechas de vigencia");
  // Solo servicios de ESTA sede (lo demás se ignora).
  const own = c.serviceIds.length
    ? (await prisma.barberService.findMany({ where: { id: { in: c.serviceIds }, barbershopId: ctx.barbershopId }, select: { id: true } })).map((s) => s.id)
    : [];
  const value = c.value.toFixed(2);
  try {
    if (id) {
      const n = await prisma.$executeRaw`
        UPDATE "barber_coupons"
        SET "code" = ${c.code}, "kind" = ${c.kind}, "value" = ${value}::numeric, "startsAt" = ${startsAt}, "endsAt" = ${endsAt},
            "maxUses" = ${c.maxUses}, "onePerClient" = ${c.onePerClient}, "serviceIds" = ${own}::text[],
            "isActive" = ${c.isActive}, "note" = ${c.note}, "updatedAt" = now()
        WHERE "id" = ${id} AND "barbershopId" = ${ctx.barbershopId}
      `;
      if (n === 0) throw new BarberCajaError(404, "COUPON_NOT_FOUND", "Cupón no encontrado");
      return id;
    }
    const newId = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO "barber_coupons"
        ("id", "barbershopId", "code", "kind", "value", "startsAt", "endsAt", "maxUses", "onePerClient", "serviceIds",
         "isActive", "note", "createdByUserId")
      VALUES (${newId}, ${ctx.barbershopId}, ${c.code}, ${c.kind}, ${value}::numeric, ${startsAt}, ${endsAt}, ${c.maxUses},
              ${c.onePerClient}, ${own}::text[], ${c.isActive}, ${c.note}, ${ctx.barberUserId})
    `;
    return newId;
  } catch (e) {
    if (/barber_coupons_shop_code_key|23505/.test(String((e as Error).message))) {
      throw new BarberCajaError(409, "COUPON_CODE_TAKEN", "Ya tienes un cupón con ese código");
    }
    throw e;
  }
}

/** Lo que Caja necesita para enseñar el descuento antes de cobrar (el servidor vuelve a validar). */
export interface CouponLookup {
  code: string;
  kind: CouponKind;
  value: number;
  serviceIds: string[];
  onePerClient: boolean;
  state: CouponState;
}

export async function lookupCoupon(ctx: BarberContext, rawCode: unknown, now: Date = new Date()): Promise<CouponLookup | null> {
  assertBarberPermission(ctx, "cash.manage");
  if (!(await couponsReady(prisma))) throw sqlPending();
  const code = normalizeCouponCode(rawCode);
  if (!code) return null;
  const rows = await prisma.$queryRaw<Array<Parameters<typeof couponOf>[0]>>`
    SELECT "id", "code", "kind", "value", "startsAt", "endsAt", "maxUses", "onePerClient", "serviceIds", "isActive"
    FROM "barber_coupons" WHERE "barbershopId" = ${ctx.barbershopId} AND "code" = ${code}
  `;
  if (!rows[0]) return null;
  const c = couponOf(rows[0]);
  const { uses } = await countCouponUsesTx(prisma, { couponId: c.id, clientId: null, phone: null });
  return { code: c.code, kind: c.kind, value: c.value, serviceIds: c.serviceIds, onePerClient: c.onePerClient, state: couponState(c, uses, now) };
}

// ── Reserva pública ─────────────────────────────────────────────────────

export interface CouponPreview {
  ok: boolean;
  code?: string;
  /** Descuento sobre los servicios elegidos (pesos). */
  discount?: number;
  total?: number;
  totalAfter?: number;
  error?: CouponBlocker;
  message?: string;
}

/**
 * ¿Cuánto descuenta este código a estos servicios? (vista previa de la
 * reserva; no aparta nada). Con teléfono, mira también «1 por cliente».
 */
export async function previewCouponForBooking(
  barbershopId: string,
  args: { code: unknown; serviceIds: string[]; phone?: string | null; barberId?: string | null; now?: Date },
): Promise<CouponPreview> {
  if (!(await couponsReady(prisma))) return { ok: false, error: "COUPON_NOT_FOUND", message: COUPON_MESSAGES.COUPON_NOT_FOUND };
  const code = normalizeCouponCode(args.code);
  if (!code) return { ok: false, error: "COUPON_NOT_FOUND", message: COUPON_MESSAGES.COUPON_NOT_FOUND };
  const ids = Array.from(new Set(args.serviceIds.filter((s) => typeof s === "string" && s))).slice(0, 20);
  // Precio del barbero elegido (idea 9). cargarAjustes filtra por la sede: un
  // id ajeno no trae nada y queda el precio del catálogo. Sin barbero, el catálogo.
  const barberId = typeof args.barberId === "string" && args.barberId ? args.barberId.slice(0, 64) : null;
  const [rows, services, ajustes] = await Promise.all([
    prisma.$queryRaw<Array<Parameters<typeof couponOf>[0]>>`
      SELECT "id", "code", "kind", "value", "startsAt", "endsAt", "maxUses", "onePerClient", "serviceIds", "isActive"
      FROM "barber_coupons" WHERE "barbershopId" = ${barbershopId} AND "code" = ${code}
    `,
    ids.length
      ? prisma.barberService.findMany({ where: { id: { in: ids }, barbershopId, isActive: true }, select: { id: true, price: true } })
      : Promise.resolve([] as Array<{ id: string; price: Prisma.Decimal }>),
    barberId && ids.length ? cargarAjustes(prisma, barbershopId, { serviceIds: ids, barberIds: [barberId] }) : Promise.resolve(AJUSTES_VACIOS),
  ]);
  const c = rows[0] ? couponOf(rows[0]) : null;
  const phone = phone10(args.phone ?? null);
  const counts = c ? await countCouponUsesTx(prisma, { couponId: c.id, clientId: null, phone }) : { uses: 0, clientUses: 0 };
  const lines = services.map((s) => ({ serviceId: s.id, cents: Math.round(toNum(precioConBarbero(s, barberId, ajustes)) * 100) }));
  const d = c ? couponDiscountCents(c, lines) : { eligibleCents: 0, discountCents: 0 };
  // Sin teléfono todavía, «1 por cliente» no se puede saber: no bloquea la vista previa.
  const why = couponBlocker({
    coupon: c ? { ...c, onePerClient: c.onePerClient && phone !== null } : null,
    uses: counts.uses,
    clientUses: counts.clientUses,
    hasClient: true,
    eligibleCents: d.eligibleCents,
    now: args.now,
  });
  if (why) return { ok: false, error: why, message: COUPON_MESSAGES[why] };
  const totalCents = lines.reduce((a, l) => a + l.cents, 0);
  return { ok: true, code: c!.code, discount: d.discountCents / 100, total: totalCents / 100, totalAfter: (totalCents - d.discountCents) / 100 };
}

/** ¿La sede tiene algún cupón activo? (para enseñar el campo en la reserva). */
export async function hasActiveCoupons(barbershopId: string, now: Date = new Date()): Promise<boolean> {
  if (!(await couponsReady(prisma))) return false;
  const rows = await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS "n" FROM "barber_coupons"
    WHERE "barbershopId" = ${barbershopId} AND "isActive" = true
      AND ("startsAt" IS NULL OR "startsAt" <= ${now}) AND ("endsAt" IS NULL OR "endsAt" > ${now})
  `;
  return Number(rows[0]?.n ?? 0) > 0;
}

// ── Reporte ─────────────────────────────────────────────────────────────

/** Usos y descuento de cupones cobrados en [from, to) de las sedes del alcance. null = sin SQL. */
export async function couponReportFor(branchIds: string[], range: { from: Date; to: Date }): Promise<CouponReport | null> {
  const ids = Array.from(new Set(branchIds.filter(Boolean)));
  if (ids.length === 0) return null;
  if (!(await couponsReady(prisma))) return null;
  const rows = await prisma.$queryRaw<Array<{ code: string; status: string; discount: Prisma.Decimal }>>`
    SELECT c."code", u."status", u."discount"
    FROM "barber_coupon_uses" u
    JOIN "barber_coupons" c ON c."id" = u."couponId"
    LEFT JOIN "barber_appointments" a ON a."id" = u."appointmentId"
    WHERE u."barbershopId" IN (${Prisma.join(ids)})
      AND (
        (u."status" = 'USED' AND u."usedAt" >= ${range.from} AND u."usedAt" < ${range.to})
        OR (u."status" = 'RESERVED' AND u."createdAt" >= ${range.from} AND u."createdAt" < ${range.to}
            AND (a."id" IS NULL OR a."status"::text NOT IN ('CANCELLED', 'NO_SHOW')))
      )
  `;
  return couponReport(rows.map((r) => ({ code: r.code, status: r.status, discount: toNum(r.discount) })));
}
