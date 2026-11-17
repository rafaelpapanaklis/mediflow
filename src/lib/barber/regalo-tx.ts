// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — TARJETAS DE REGALO dentro de la transacción de Caja
// (ws6-t1 regalo, 17-nov-2026).
//
// Lo que cash.ts necesita a mitad de un cobro o de una cancelación: saber si
// el SQL está pegado, gastar saldo de una tarjeta, devolverlo al cancelar el
// ticket que la usó y dejar cancelar la VENTA de una tarjeta solo si no se ha
// usado. Vive aparte de regalo.ts (que importa cash.ts) para no hacer un
// ciclo de imports.
//
// Las tablas nacen en sql/barber_tarjetas_regalo.sql; el cliente de Prisma no
// las conoce: todo va en SQL crudo. Sin "server-only" (las pruebas lo cargan
// con tsx), como cash.ts.
// ═══════════════════════════════════════════════════════════════════════
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { BarberCajaError, D, money, type Money } from "@/lib/barber/commissions";
import { normalizeGiftCardCode } from "@/lib/barber/regalo-core";

/** Lo mínimo que se pide de prisma o de una transacción. */
export type GiftDb = {
  $queryRaw: <T = unknown>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<T>;
  $executeRaw: (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<number>;
};

let seen = false;

/** ¿Ya se pegó sql/barber_tarjetas_regalo.sql? (las tres tablas). Nunca lanza. */
export async function giftCardsReady(db: GiftDb): Promise<boolean> {
  if (seen) return true;
  try {
    const rows = await db.$queryRaw<Array<{ ok: boolean }>>`
      SELECT (to_regclass('public.barber_gift_cards') IS NOT NULL
          AND to_regclass('public.barber_gift_card_moves') IS NOT NULL
          AND to_regclass('public.barber_gift_card_settings') IS NOT NULL) AS "ok"
    `;
    const ok = rows[0]?.ok === true;
    if (ok) seen = true;
    return ok;
  } catch {
    return false;
  }
}

/** Solo para las pruebas: olvida lo visto. */
export function resetGiftCardsReadyCache(): void {
  seen = false;
}

export interface LockedGiftCard {
  id: string;
  code: string;
  amount: Money;
  balance: Money;
  status: string;
  expiresAt: Date | null;
}

interface CardSql {
  id: string;
  code: string;
  amount: Prisma.Decimal | string | number;
  balance: Prisma.Decimal | string | number;
  status: string;
  expiresAt: Date | null;
}

function lockedOf(r: CardSql): LockedGiftCard {
  return { id: r.id, code: r.code, amount: money(r.amount), balance: money(r.balance), status: r.status, expiresAt: r.expiresAt };
}

/** La tarjeta de ESTA sede, bloqueada (dos cobros con la misma tarjeta se ponen en fila). */
export async function lockGiftCardTx(
  tx: GiftDb,
  barbershopId: string,
  by: { code: string } | { id: string },
): Promise<LockedGiftCard | null> {
  const rows =
    "code" in by
      ? await tx.$queryRaw<CardSql[]>`
          SELECT "id", "code", "amount", "balance", "status", "expiresAt" FROM "barber_gift_cards"
          WHERE "barbershopId" = ${barbershopId} AND "code" = ${by.code}
          FOR UPDATE
        `
      : await tx.$queryRaw<CardSql[]>`
          SELECT "id", "code", "amount", "balance", "status", "expiresAt" FROM "barber_gift_cards"
          WHERE "barbershopId" = ${barbershopId} AND "id" = ${by.id}
          FOR UPDATE
        `;
  return rows[0] ? lockedOf(rows[0]) : null;
}

/** Lo que pide el cobro: qué tarjeta y cuánto (pesos). */
export interface GiftCardUseInput {
  code: unknown;
  amount: unknown;
}

/**
 * Valida la forma de `giftCard` del cobro (sin tocar la base): código
 * canónico y monto > 0 en pesos con hasta 2 decimales. null si no viene.
 */
export function parseGiftCardUse(raw: unknown): { code: string; amount: Money } | null {
  if (raw === undefined || raw === null) return null;
  const o = raw as GiftCardUseInput;
  if (typeof o !== "object") throw new BarberCajaError(400, "INVALID_INPUT", "giftCard: inválido");
  const code = normalizeGiftCardCode(o.code);
  if (!code) throw new BarberCajaError(400, "GIFT_CARD_BAD_CODE", "Ese código de tarjeta de regalo no es válido");
  const text = typeof o.amount === "number" ? String(o.amount) : typeof o.amount === "string" ? o.amount.trim() : "";
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(text) || !D(text).gt(0)) {
    throw new BarberCajaError(400, "GIFT_CARD_BAD_AMOUNT", "Indica cuánto se paga con la tarjeta de regalo");
  }
  return { code, amount: money(text) };
}

/**
 * Gasta `amount` de la tarjeta `code` para el ticket `saleId`, DENTRO de la
 * transacción del cobro: candado, vigencia, saldo, movimiento USE y saldo
 * nuevo. Cualquier problema lanza y el cobro entero se deshace.
 */
export async function useGiftCardTx(
  tx: GiftDb,
  args: { barbershopId: string; code: string; amount: Money; saleId: string; userId: string; now: Date },
): Promise<{ id: string; code: string; balanceAfter: Money }> {
  const card = await lockGiftCardTx(tx, args.barbershopId, { code: args.code });
  if (!card) throw new BarberCajaError(404, "GIFT_CARD_NOT_FOUND", "No encontramos esa tarjeta de regalo en esta sucursal");
  if (card.status !== "ACTIVE") throw new BarberCajaError(409, "GIFT_CARD_CANCELLED", "Esa tarjeta de regalo está cancelada");
  if (card.expiresAt && card.expiresAt.getTime() <= args.now.getTime()) {
    throw new BarberCajaError(409, "GIFT_CARD_EXPIRED", "Esa tarjeta de regalo ya venció");
  }
  if (card.balance.lt(args.amount)) {
    throw new BarberCajaError(409, "GIFT_CARD_NO_BALANCE", `A esa tarjeta solo le quedan $${card.balance.toFixed(2)}`, {
      balance: card.balance.toNumber(),
    });
  }
  const after = money(card.balance.minus(args.amount));
  await tx.$executeRaw`
    INSERT INTO "barber_gift_card_moves" ("id", "giftCardId", "barbershopId", "saleId", "kind", "amount", "userId", "createdAt")
    VALUES (${randomUUID()}, ${card.id}, ${args.barbershopId}, ${args.saleId}, 'USE', ${args.amount.toFixed(2)}::numeric,
            ${args.userId}, ${args.now})
  `;
  await tx.$executeRaw`
    UPDATE "barber_gift_cards" SET "balance" = ${after.toFixed(2)}::numeric
    WHERE "id" = ${card.id} AND "barbershopId" = ${args.barbershopId}
  `;
  return { id: card.id, code: card.code, balanceAfter: after };
}

/**
 * Lo usado de cada tarjeta por UN ticket y todavía no devuelto (USE − RESTORE).
 * Sin el SQL, vacío.
 */
export async function giftCardUsesOfSale(
  db: GiftDb,
  barbershopId: string,
  saleId: string,
): Promise<Array<{ giftCardId: string; code: string; net: Money }>> {
  if (!(await giftCardsReady(db))) return [];
  const rows = await db.$queryRaw<Array<{ giftCardId: string; code: string; net: Prisma.Decimal | string | number }>>`
    SELECT m."giftCardId", c."code",
           SUM(CASE WHEN m."kind" = 'USE' THEN m."amount" ELSE -m."amount" END) AS "net"
    FROM "barber_gift_card_moves" m
    JOIN "barber_gift_cards" c ON c."id" = m."giftCardId"
    WHERE m."barbershopId" = ${barbershopId} AND m."saleId" = ${saleId}
    GROUP BY m."giftCardId", c."code"
  `;
  return rows.map((r) => ({ giftCardId: r.giftCardId, code: r.code, net: money(r.net) })).filter((r) => r.net.gt(0));
}

/**
 * Cancelar el ticket que usó tarjeta(s): el saldo vuelve a cada una
 * (movimiento RESTORE ligado al mismo ticket), dentro de la transacción de la
 * cancelación. Una tarjeta vencida también lo recupera (el dueño decide).
 */
export async function restoreGiftCardUsesOfSaleTx(
  tx: GiftDb,
  args: { barbershopId: string; saleId: string; userId: string; now: Date },
): Promise<number> {
  const uses = await giftCardUsesOfSale(tx, args.barbershopId, args.saleId);
  let restored = 0;
  for (const u of uses) {
    const card = await lockGiftCardTx(tx, args.barbershopId, { id: u.giftCardId });
    if (!card) continue;
    const after = money(Prisma.Decimal.min(card.amount, card.balance.plus(u.net)));
    await tx.$executeRaw`
      INSERT INTO "barber_gift_card_moves" ("id", "giftCardId", "barbershopId", "saleId", "kind", "amount", "userId", "createdAt")
      VALUES (${randomUUID()}, ${card.id}, ${args.barbershopId}, ${args.saleId}, 'RESTORE', ${u.net.toFixed(2)}::numeric,
              ${args.userId}, ${args.now})
    `;
    await tx.$executeRaw`
      UPDATE "barber_gift_cards" SET "balance" = ${after.toFixed(2)}::numeric
      WHERE "id" = ${card.id} AND "barbershopId" = ${args.barbershopId}
    `;
    restored += 1;
  }
  return restored;
}

/**
 * Cancelar el ticket que VENDIÓ la tarjeta: solo si nunca se usó (ni un
 * peso, ni aunque el ticket que la usó se haya cancelado después: su
 * historia ya existe). La tarjeta queda CANCELADA con saldo 0. Si la tarjeta
 * ya no existe (tablas borradas a mano), el ticket se cancela igual.
 */
export async function cancelGiftCardOfSaleTx(
  tx: GiftDb,
  args: { barbershopId: string; giftCardId: string; userId: string; now: Date },
): Promise<void> {
  if (!(await giftCardsReady(tx))) return;
  const card = await lockGiftCardTx(tx, args.barbershopId, { id: args.giftCardId });
  if (!card || card.status === "CANCELLED") return;
  const used = await tx.$queryRaw<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS "n" FROM "barber_gift_card_moves"
    WHERE "giftCardId" = ${card.id} AND "barbershopId" = ${args.barbershopId} AND "kind" = 'USE'
  `;
  if (Number(used[0]?.n ?? 0) > 0 || !card.balance.eq(card.amount)) {
    throw new BarberCajaError(409, "GIFT_CARD_USED", "Esa tarjeta de regalo ya se usó: su venta ya no se puede cancelar");
  }
  await tx.$executeRaw`
    UPDATE "barber_gift_cards"
    SET "status" = 'CANCELLED', "balance" = 0, "cancelledAt" = ${args.now}, "cancelledByUserId" = ${args.userId}
    WHERE "id" = ${card.id} AND "barbershopId" = ${args.barbershopId}
  `;
}
