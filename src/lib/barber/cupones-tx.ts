// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — CUPONES dentro de una transacción (ws6-t1 regalo,
// idea 16, 17-nov-2026).
//
// Lo que necesitan el cobro (cash.ts) y la reserva pública (booking.ts):
// leer el cupón con candado (dos usos a la vez no se brincan el tope),
// contar sus usos, apartarlo en una reserva, aplicarlo a un ticket y
// soltarlo si el ticket se cancela. Las reglas están en cupones-core.ts.
//
// Las tablas nacen en sql/barber_cupones.sql; Prisma no las conoce: SQL
// crudo. Sin "server-only" (las pruebas lo cargan con tsx).
// ═══════════════════════════════════════════════════════════════════════
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { BarberCajaError, money, toNum, type Money } from "@/lib/barber/commissions";
import {
  couponBlocker,
  couponDiscountCents,
  COUPON_MESSAGES,
  normalizeCouponCode,
  type CouponKind,
  type CouponLine,
} from "@/lib/barber/cupones-core";

export type CouponDb = {
  $queryRaw: <T = unknown>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<T>;
  $executeRaw: (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<number>;
};

let seen = false;

/** ¿Ya se pegó sql/barber_cupones.sql? Nunca lanza. */
export async function couponsReady(db: CouponDb): Promise<boolean> {
  if (seen) return true;
  try {
    const rows = await db.$queryRaw<Array<{ ok: boolean }>>`
      SELECT (to_regclass('public.barber_coupons') IS NOT NULL
          AND to_regclass('public.barber_coupon_uses') IS NOT NULL) AS "ok"
    `;
    const ok = rows[0]?.ok === true;
    if (ok) seen = true;
    return ok;
  } catch {
    return false;
  }
}

/** Solo para las pruebas. */
export function resetCouponsReadyCache(): void {
  seen = false;
}

export interface CouponRow {
  id: string;
  code: string;
  kind: CouponKind;
  value: number;
  startsAt: Date | null;
  endsAt: Date | null;
  maxUses: number | null;
  onePerClient: boolean;
  serviceIds: string[];
  isActive: boolean;
}

interface CouponSql {
  id: string;
  code: string;
  kind: string;
  value: Prisma.Decimal | string | number;
  startsAt: Date | null;
  endsAt: Date | null;
  maxUses: number | null;
  onePerClient: boolean;
  serviceIds: string[] | null;
  isActive: boolean;
}

export function couponOf(r: CouponSql): CouponRow {
  return {
    id: r.id,
    code: r.code,
    kind: r.kind === "AMOUNT" ? "AMOUNT" : "PERCENT",
    value: toNum(r.value),
    startsAt: r.startsAt,
    endsAt: r.endsAt,
    maxUses: r.maxUses === null ? null : Number(r.maxUses),
    onePerClient: r.onePerClient,
    serviceIds: r.serviceIds ?? [],
    isActive: r.isActive,
  };
}

/** El cupón de ESTA sede, bloqueado hasta el fin de la transacción. */
export async function lockCouponTx(db: CouponDb, barbershopId: string, by: { code: string } | { id: string }): Promise<CouponRow | null> {
  const rows =
    "code" in by
      ? await db.$queryRaw<CouponSql[]>`
          SELECT "id", "code", "kind", "value", "startsAt", "endsAt", "maxUses", "onePerClient", "serviceIds", "isActive"
          FROM "barber_coupons" WHERE "barbershopId" = ${barbershopId} AND "code" = ${by.code}
          FOR UPDATE
        `
      : await db.$queryRaw<CouponSql[]>`
          SELECT "id", "code", "kind", "value", "startsAt", "endsAt", "maxUses", "onePerClient", "serviceIds", "isActive"
          FROM "barber_coupons" WHERE "barbershopId" = ${barbershopId} AND "id" = ${by.id}
          FOR UPDATE
        `;
  return rows[0] ? couponOf(rows[0]) : null;
}

/**
 * Usos que cuentan (cobrados + apartados por una reserva viva) del cupón, y
 * cuántos son de este cliente o teléfono. `excludeUseId` = la reserva que se
 * está cobrando (no cuenta contra sí misma).
 */
export async function countCouponUsesTx(
  db: CouponDb,
  args: { couponId: string; clientId: string | null; phone: string | null; excludeUseId?: string | null },
): Promise<{ uses: number; clientUses: number }> {
  const rows = await db.$queryRaw<Array<{ uses: number; mine: number }>>`
    SELECT COUNT(*)::int AS "uses",
           COUNT(*) FILTER (
             WHERE (${args.clientId}::text IS NOT NULL AND u."clientId" = ${args.clientId}::text)
                OR (${args.phone}::text IS NOT NULL AND u."phone" = ${args.phone}::text)
           )::int AS "mine"
    FROM "barber_coupon_uses" u
    LEFT JOIN "barber_appointments" a ON a."id" = u."appointmentId"
    WHERE u."couponId" = ${args.couponId}
      AND u."id" <> ${args.excludeUseId ?? ""}
      AND (u."status" = 'USED'
           OR (u."status" = 'RESERVED' AND (a."id" IS NULL OR a."status"::text NOT IN ('CANCELLED', 'NO_SHOW'))))
  `;
  return { uses: Number(rows[0]?.uses ?? 0), clientUses: Number(rows[0]?.mine ?? 0) };
}

function blocked(code: string): BarberCajaError {
  return new BarberCajaError(409, code, COUPON_MESSAGES[code as keyof typeof COUPON_MESSAGES] ?? "Ese cupón no se puede usar");
}

/** Teléfono a 10 dígitos (o null). */
export function phone10(raw: string | null | undefined): string | null {
  const d = String(raw ?? "").replace(/\D/g, "");
  if (d.length === 10) return d;
  if (d.length === 12 && d.startsWith("52")) return d.slice(2);
  if (d.length === 13 && d.startsWith("521")) return d.slice(3);
  return null;
}

/**
 * Valida el cupón contra lo que se reserva y lo APARTA (RESERVED) para esa
 * cita. Lanza BarberCajaError con el código del bloqueo. El descuento que se
 * guarda es el estimado con los precios de hoy; el real se calcula al cobrar.
 */
export async function reserveCouponForBookingTx(
  db: CouponDb,
  args: { barbershopId: string; code: string; clientId: string; phone: string; appointmentId: string; lines: CouponLine[]; now: Date },
): Promise<{ code: string; discountCents: number }> {
  const c = await lockCouponTx(db, args.barbershopId, { code: args.code });
  const phone = phone10(args.phone);
  const counts = c ? await countCouponUsesTx(db, { couponId: c.id, clientId: args.clientId, phone }) : { uses: 0, clientUses: 0 };
  const d = c ? couponDiscountCents(c, args.lines) : { eligibleCents: 0, discountCents: 0 };
  const why = couponBlocker({ coupon: c, uses: counts.uses, clientUses: counts.clientUses, hasClient: true, eligibleCents: d.eligibleCents, now: args.now });
  if (why) throw blocked(why);
  await db.$executeRaw`
    INSERT INTO "barber_coupon_uses" ("id", "couponId", "barbershopId", "clientId", "phone", "appointmentId", "status", "discount", "createdAt")
    VALUES (${randomUUID()}, ${c!.id}, ${args.barbershopId}, ${args.clientId}, ${phone}, ${args.appointmentId}, 'RESERVED',
            ${(d.discountCents / 100).toFixed(2)}::numeric, ${args.now})
  `;
  return { code: c!.code, discountCents: d.discountCents };
}

/** La reserva de cupón de una cita (si la trae y sigue apartada). */
export async function reservedCouponOfAppointment(
  db: CouponDb,
  barbershopId: string,
  appointmentId: string,
): Promise<{ useId: string; couponId: string; code: string } | null> {
  const rows = await db.$queryRaw<Array<{ id: string; couponId: string; code: string }>>`
    SELECT u."id", u."couponId", c."code" FROM "barber_coupon_uses" u
    JOIN "barber_coupons" c ON c."id" = u."couponId"
    WHERE u."barbershopId" = ${barbershopId} AND u."appointmentId" = ${appointmentId} AND u."status" = 'RESERVED'
    ORDER BY u."createdAt" DESC
    LIMIT 1
  `;
  return rows[0] ? { useId: rows[0].id, couponId: rows[0].couponId, code: rows[0].code } : null;
}

/** El cupón apartado de cada cita, con su regla (una sola lectura). */
export interface CouponPublicRule {
  code: string;
  kind: CouponKind;
  value: number;
  serviceIds: string[];
}

export async function reservedCouponsOfAppointments(
  db: CouponDb,
  barbershopId: string,
  appointmentIds: string[],
): Promise<Map<string, CouponPublicRule>> {
  const out = new Map<string, CouponPublicRule>();
  if (appointmentIds.length === 0) return out;
  const rows = await db.$queryRaw<Array<{ appointmentId: string; code: string; kind: string; value: Prisma.Decimal; serviceIds: string[] | null }>>`
    SELECT u."appointmentId", c."code", c."kind", c."value", c."serviceIds" FROM "barber_coupon_uses" u
    JOIN "barber_coupons" c ON c."id" = u."couponId"
    WHERE u."barbershopId" = ${barbershopId} AND u."status" = 'RESERVED'
      AND u."appointmentId" = ANY(${appointmentIds}::text[])
    ORDER BY u."createdAt" ASC
  `;
  for (const r of rows) {
    out.set(r.appointmentId, { code: r.code, kind: r.kind === "AMOUNT" ? "AMOUNT" : "PERCENT", value: toNum(r.value), serviceIds: r.serviceIds ?? [] });
  }
  return out;
}

/** Lo que el cobro decide del cupón: qué línea poner y qué uso escribir después. */
export interface SaleCouponPlan {
  couponId: string;
  code: string;
  discount: Money;
  /** Reserva de la cita que este cobro convierte en USED (null = uso nuevo). */
  reservedUseId: string | null;
  /** Reserva de la cita que se SUELTA porque en Caja se puso otro cupón. */
  releaseUseId: string | null;
}

/**
 * Decide el cupón del cobro, DENTRO de la transacción:
 *   · con código escrito en Caja: se valida completo (vigencia, tope, 1 por
 *     cliente, servicios); si la cita traía otro apartado, ese se suelta;
 *   · sin código pero con una cita que lo apartó al reservar: se respeta lo
 *     que se le prometió al cliente (aunque el cupón haya vencido después)
 *     y se recalcula sobre los servicios reales del ticket.
 * null = no hay cupón (o el apartado ya no descuenta nada).
 */
export async function planCouponForSaleTx(
  db: CouponDb,
  args: {
    barbershopId: string;
    manualCode: string | null;
    appointmentId: string | null;
    clientId: string | null;
    clientPhone: string | null;
    lines: CouponLine[];
    now: Date;
  },
): Promise<SaleCouponPlan | null> {
  const reserved = args.appointmentId ? await reservedCouponOfAppointment(db, args.barbershopId, args.appointmentId) : null;
  if (args.manualCode) {
    const c = await lockCouponTx(db, args.barbershopId, { code: args.manualCode });
    const phone = phone10(args.clientPhone);
    const sameAsReserved = reserved !== null && c !== null && reserved.couponId === c.id;
    const counts = c
      ? await countCouponUsesTx(db, { couponId: c.id, clientId: args.clientId, phone, excludeUseId: sameAsReserved ? reserved!.useId : null })
      : { uses: 0, clientUses: 0 };
    const d = c ? couponDiscountCents(c, args.lines) : { eligibleCents: 0, discountCents: 0 };
    const why = couponBlocker({
      coupon: c,
      uses: counts.uses,
      clientUses: counts.clientUses,
      hasClient: Boolean(args.clientId || phone),
      eligibleCents: d.eligibleCents,
      now: args.now,
    });
    if (why) throw blocked(why);
    return {
      couponId: c!.id,
      code: c!.code,
      discount: money(d.discountCents / 100),
      reservedUseId: sameAsReserved ? reserved!.useId : null,
      releaseUseId: reserved && !sameAsReserved ? reserved.useId : null,
    };
  }
  if (!reserved) return null;
  const c = await lockCouponTx(db, args.barbershopId, { id: reserved.couponId });
  if (!c) return null;
  const d = couponDiscountCents(c, args.lines);
  if (d.discountCents <= 0) return null;
  return { couponId: c.id, code: c.code, discount: money(d.discountCents / 100), reservedUseId: reserved.useId, releaseUseId: null };
}

/** Deja escrito el uso del cupón con el ticket ya creado (misma transacción). */
export async function recordCouponUseTx(
  db: CouponDb,
  args: { barbershopId: string; plan: SaleCouponPlan; saleId: string; clientId: string | null; clientPhone: string | null; appointmentId: string | null; now: Date },
): Promise<void> {
  const p = args.plan;
  const phone = phone10(args.clientPhone);
  if (p.releaseUseId) {
    await db.$executeRaw`
      UPDATE "barber_coupon_uses" SET "status" = 'RELEASED'
      WHERE "id" = ${p.releaseUseId} AND "barbershopId" = ${args.barbershopId}
    `;
  }
  if (p.reservedUseId) {
    await db.$executeRaw`
      UPDATE "barber_coupon_uses"
      SET "status" = 'USED', "saleId" = ${args.saleId}, "discount" = ${p.discount.toFixed(2)}::numeric, "usedAt" = ${args.now},
          "clientId" = COALESCE(${args.clientId}::text, "clientId"), "phone" = COALESCE(${phone}::text, "phone")
      WHERE "id" = ${p.reservedUseId} AND "barbershopId" = ${args.barbershopId}
    `;
    return;
  }
  await db.$executeRaw`
    INSERT INTO "barber_coupon_uses" ("id", "couponId", "barbershopId", "clientId", "phone", "appointmentId", "saleId", "status", "discount", "createdAt", "usedAt")
    VALUES (${randomUUID()}, ${p.couponId}, ${args.barbershopId}, ${args.clientId}, ${phone}, ${args.appointmentId}, ${args.saleId}, 'USED',
            ${p.discount.toFixed(2)}::numeric, ${args.now}, ${args.now})
  `;
}

/**
 * Cancelar el ticket que usó un cupón: ese uso deja de contar. Si venía de
 * una reserva (tiene cita), vuelve a quedar APARTADO para cuando se cobre otra
 * vez; si se puso en Caja, queda SOLTADO.
 */
export async function releaseCouponOfSaleTx(db: CouponDb, args: { barbershopId: string; saleId: string }): Promise<void> {
  if (!(await couponsReady(db))) return;
  await db.$executeRaw`
    UPDATE "barber_coupon_uses"
    SET "status" = CASE WHEN "appointmentId" IS NOT NULL THEN 'RESERVED' ELSE 'RELEASED' END,
        "saleId" = NULL, "usedAt" = NULL
    WHERE "barbershopId" = ${args.barbershopId} AND "saleId" = ${args.saleId} AND "status" = 'USED'
  `;
}

/** El código que mandó la pantalla (o null). 400 si viene y no es un código. */
export function parseCouponCodeInput(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const code = normalizeCouponCode(raw);
  if (!code) throw new BarberCajaError(400, "COUPON_NOT_FOUND", COUPON_MESSAGES.COUPON_NOT_FOUND);
  return code;
}
