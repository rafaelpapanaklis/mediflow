// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — TARJETAS DE REGALO, servidor (ws6-t1 regalo, 17-nov-2026).
//
// Vender (ticket de mostrador + la tarjeta, en UNA transacción), listar,
// consultar por código, cambiar el vencimiento, los montos fijos de la sede
// y el reporte (vendidas, usadas, saldo pendiente). Las reglas del dinero
// están en regalo-core.ts (cabecera) y la parte que corre dentro del cobro en
// regalo-tx.ts.
//
// Todo por sede: barbershopId sale SIEMPRE del BarberContext, nunca del
// request. Sin sql/barber_tarjetas_regalo.sql nada de esto se enseña
// (giftCardsReady = false) y lo que escribe responde 409 «falta activar».
// ═══════════════════════════════════════════════════════════════════════
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { assertBarberPermission, type BarberContext } from "@/lib/barber-auth";
import { BarberCajaError, DEFAULT_BARBER_TZ, isSaleCancelled, money, toNum, zonedMidnightUtc, zonedParts } from "@/lib/barber/commissions";
import { createCounterTicketTx, puedeAbrirTurnoAlCobrar, turnoDeMostradorTx } from "@/lib/barber/cash";
import { giftCardSaleLineDescription, giftCardTagNeedle } from "@/lib/barber/memberships-core";
import { waMeLink } from "@/lib/barber/tienda-core";
import {
  cleanPresets,
  generateGiftCardCode,
  giftAmountCents,
  giftCardMessage,
  giftCardReport,
  giftCardState,
  normalizeGiftCardCode,
  GIFT_CARD_TEXT_MAX,
  type GiftCardReport,
  type GiftCardState,
} from "@/lib/barber/regalo-core";
import { giftCardsReady } from "@/lib/barber/regalo-tx";

export { giftCardsReady };

// ── DTO ─────────────────────────────────────────────────────────────────

export interface GiftCardRow {
  id: string;
  code: string;
  amount: number;
  balance: number;
  status: string;
  state: GiftCardState;
  /** Instante en que deja de valer (exclusivo), o null = no vence. */
  expiresAt: string | null;
  /** Último día que vale («YYYY-MM-DD» en la zona de la sede), o null. */
  expiresOn: string | null;
  buyerClientId: string | null;
  buyerName: string | null;
  recipientName: string | null;
  recipientPhone: string | null;
  message: string | null;
  saleId: string | null;
  createdAt: string;
  createdByName: string | null;
  cancelledAt: string | null;
}

export interface GiftCardMoveRow {
  id: string;
  kind: "USE" | "RESTORE";
  amount: number;
  saleId: string | null;
  createdAt: string;
  userName: string | null;
}

export interface GiftCardSettings {
  presets: number[];
  allowCustom: boolean;
}

export const DEFAULT_GIFT_CARD_SETTINGS: GiftCardSettings = { presets: [], allowCustom: true };

// ── Fechas ──────────────────────────────────────────────────────────────

/** «YYYY-MM-DD» (último día que vale, en la zona de la sede) → instante en que deja de valer. */
export function expiresAtFromDay(day: string, tz: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  // Medianoche del día SIGUIENTE en la zona de la sede (zonedMidnightUtc acepta d + 1).
  return zonedMidnightUtc(y, mo, d + 1, tz);
}

/** Instante en que deja de valer → último día que vale («YYYY-MM-DD» en la zona). */
export function dayOfExpiry(expiresAt: Date, tz: string): string {
  const p = zonedParts(new Date(expiresAt.getTime() - 1), tz);
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

// ── Lectura ─────────────────────────────────────────────────────────────

interface CardSqlRow {
  id: string;
  code: string;
  amount: Prisma.Decimal | string | number;
  balance: Prisma.Decimal | string | number;
  status: string;
  expiresAt: Date | null;
  buyerClientId: string | null;
  buyer_name: string | null;
  recipientName: string | null;
  recipientPhone: string | null;
  message: string | null;
  saleId: string | null;
  createdAt: Date;
  created_by: string | null;
  cancelledAt: Date | null;
}

const SELECT_CARD = Prisma.sql`
  SELECT g."id", g."code", g."amount", g."balance", g."status", g."expiresAt", g."buyerClientId",
         c."name" AS buyer_name, g."recipientName", g."recipientPhone", g."message", g."saleId", g."createdAt",
         NULLIF(TRIM(COALESCE(u."firstName", '') || ' ' || COALESCE(u."lastName", '')), '') AS created_by,
         g."cancelledAt"
  FROM "barber_gift_cards" g
  LEFT JOIN "barber_clients" c ON c."id" = g."buyerClientId"
  LEFT JOIN "barber_users" u ON u."id" = g."createdByUserId"
`;

function rowOf(r: CardSqlRow, tz: string, now: Date): GiftCardRow {
  const balance = toNum(r.balance);
  return {
    id: r.id,
    code: r.code,
    amount: toNum(r.amount),
    balance,
    status: r.status,
    state: giftCardState({ status: r.status, balanceCents: Math.round(balance * 100), expiresAt: r.expiresAt }, now),
    expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
    expiresOn: r.expiresAt ? dayOfExpiry(r.expiresAt, tz) : null,
    buyerClientId: r.buyerClientId,
    buyerName: r.buyer_name,
    recipientName: r.recipientName,
    recipientPhone: r.recipientPhone,
    message: r.message,
    saleId: r.saleId,
    createdAt: r.createdAt.toISOString(),
    createdByName: r.created_by,
    cancelledAt: r.cancelledAt ? r.cancelledAt.toISOString() : null,
  };
}

function tzOf(ctx: BarberContext): string {
  return ctx.barbershop.timezone || DEFAULT_BARBER_TZ;
}

function sqlPending(): BarberCajaError {
  return new BarberCajaError(409, "GIFT_CARDS_SQL_PENDING", "Falta activar las tarjetas de regalo (sql/barber_tarjetas_regalo.sql)");
}

/** Tarjetas de la sede, las más nuevas primero. `q` busca en código, para quién y quién compró. */
export async function listGiftCards(
  ctx: BarberContext,
  opts: { q?: string | null; limit?: number } = {},
  now: Date = new Date(),
): Promise<GiftCardRow[] | null> {
  assertBarberPermission(ctx, "cash.view");
  if (!(await giftCardsReady(prisma))) return null;
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 300);
  const q = (opts.q ?? "").trim().slice(0, 60);
  const code = normalizeGiftCardCode(q);
  const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  const rows = await prisma.$queryRaw<CardSqlRow[]>`
    ${SELECT_CARD}
    WHERE g."barbershopId" = ${ctx.barbershopId}
      ${q
        ? Prisma.sql`AND (g."code" = ${code ?? ""} OR g."code" ILIKE ${like} OR g."recipientName" ILIKE ${like} OR c."name" ILIKE ${like})`
        : Prisma.empty}
    ORDER BY g."createdAt" DESC
    LIMIT ${limit}
  `;
  const tz = tzOf(ctx);
  return rows.map((r) => rowOf(r, tz, now));
}

/** Una tarjeta con su historia de usos. null si no es de esta sede. */
export async function getGiftCardDetail(
  ctx: BarberContext,
  id: string,
  now: Date = new Date(),
): Promise<{ card: GiftCardRow; moves: GiftCardMoveRow[]; waHref: string } | null> {
  assertBarberPermission(ctx, "cash.view");
  if (!(await giftCardsReady(prisma))) return null;
  const [rows, moves] = await Promise.all([
    prisma.$queryRaw<CardSqlRow[]>`
      ${SELECT_CARD}
      WHERE g."barbershopId" = ${ctx.barbershopId} AND g."id" = ${id}
    `,
    prisma.$queryRaw<Array<{ id: string; kind: string; amount: Prisma.Decimal; saleId: string | null; createdAt: Date; user_name: string | null }>>`
      SELECT m."id", m."kind", m."amount", m."saleId", m."createdAt",
             NULLIF(TRIM(COALESCE(u."firstName", '') || ' ' || COALESCE(u."lastName", '')), '') AS user_name
      FROM "barber_gift_card_moves" m
      LEFT JOIN "barber_users" u ON u."id" = m."userId"
      WHERE m."barbershopId" = ${ctx.barbershopId} AND m."giftCardId" = ${id}
      ORDER BY m."createdAt" ASC
      LIMIT 500
    `,
  ]);
  if (!rows[0]) return null;
  const card = rowOf(rows[0], tzOf(ctx), now);
  return {
    card,
    moves: moves.map((m) => ({
      id: m.id,
      kind: m.kind === "RESTORE" ? "RESTORE" : "USE",
      amount: toNum(m.amount),
      saleId: m.saleId,
      createdAt: m.createdAt.toISOString(),
      userName: m.user_name,
    })),
    waHref: giftCardWaHref(ctx, card),
  };
}

/** La liga wa.me con el mensaje de la tarjeta (la abre quien vende; nada sale solo). */
export function giftCardWaHref(ctx: BarberContext, card: Pick<GiftCardRow, "code" | "amount" | "recipientName" | "recipientPhone" | "message" | "expiresOn" | "buyerName">): string {
  const text = giftCardMessage({
    locale: ctx.barbershop.locale === "en" ? "en" : "es",
    shopName: ctx.barbershop.name,
    code: card.code,
    amountCents: Math.round(card.amount * 100),
    recipientName: card.recipientName,
    fromName: card.buyerName,
    message: card.message,
    expiresOn: card.expiresOn,
  });
  return waMeLink(text, card.recipientPhone);
}

/** Lo que Caja necesita para cobrar con una tarjeta: saldo y si vale. */
export interface GiftCardLookup {
  id: string;
  code: string;
  balance: number;
  state: GiftCardState;
  expiresOn: string | null;
  recipientName: string | null;
}

export async function lookupGiftCard(ctx: BarberContext, rawCode: unknown, now: Date = new Date()): Promise<GiftCardLookup | null> {
  assertBarberPermission(ctx, "cash.manage");
  if (!(await giftCardsReady(prisma))) throw sqlPending();
  const code = normalizeGiftCardCode(rawCode);
  if (!code) throw new BarberCajaError(400, "GIFT_CARD_BAD_CODE", "Ese código de tarjeta de regalo no es válido");
  const rows = await prisma.$queryRaw<CardSqlRow[]>`
    ${SELECT_CARD}
    WHERE g."barbershopId" = ${ctx.barbershopId} AND g."code" = ${code}
  `;
  if (!rows[0]) return null;
  const r = rowOf(rows[0], tzOf(ctx), now);
  return { id: r.id, code: r.code, balance: r.balance, state: r.state, expiresOn: r.expiresOn, recipientName: r.recipientName };
}

// ── Montos fijos ────────────────────────────────────────────────────────

export async function getGiftCardSettings(barbershopId: string): Promise<GiftCardSettings> {
  if (!(await giftCardsReady(prisma))) return DEFAULT_GIFT_CARD_SETTINGS;
  const rows = await prisma.$queryRaw<Array<{ presets: Array<Prisma.Decimal | string | number> | null; allowCustom: boolean }>>`
    SELECT "presets", "allowCustom" FROM "barber_gift_card_settings" WHERE "barbershopId" = ${barbershopId}
  `;
  const r = rows[0];
  if (!r) return DEFAULT_GIFT_CARD_SETTINGS;
  const presets = (r.presets ?? []).map((v) => toNum(v)).filter((v) => v > 0).sort((a, b) => a - b);
  // Sin montos fijos no se puede apagar el monto libre: no habría qué vender.
  return { presets, allowCustom: presets.length === 0 ? true : r.allowCustom };
}

export async function saveGiftCardSettings(ctx: BarberContext, input: { presets?: unknown; allowCustom?: unknown }): Promise<GiftCardSettings> {
  assertBarberPermission(ctx, "giftcards.manage");
  if (!(await giftCardsReady(prisma))) throw sqlPending();
  const presets = cleanPresets(input.presets ?? []);
  if (presets === null) {
    throw new BarberCajaError(400, "GIFT_CARD_BAD_PRESETS", "Revisa los montos fijos: de $1 a $50,000 y hasta 6");
  }
  const allowCustom = presets.length === 0 ? true : input.allowCustom !== false;
  const arr = `{${presets.map((p) => p.toFixed(2)).join(",")}}`;
  await prisma.$executeRaw`
    INSERT INTO "barber_gift_card_settings" ("barbershopId", "presets", "allowCustom", "updatedAt")
    VALUES (${ctx.barbershopId}, ${arr}::numeric[], ${allowCustom}, now())
    ON CONFLICT ("barbershopId") DO UPDATE
      SET "presets" = EXCLUDED."presets", "allowCustom" = EXCLUDED."allowCustom", "updatedAt" = now()
  `;
  return { presets, allowCustom };
}

// ── Venta ───────────────────────────────────────────────────────────────

export interface SellGiftCardInput {
  amount?: unknown;
  paymentMethod?: unknown;
  buyerClientId?: unknown;
  recipientName?: unknown;
  recipientPhone?: unknown;
  message?: unknown;
  /** Último día que vale («YYYY-MM-DD»), o vacío = no vence. */
  expiresOn?: unknown;
}

function optText(v: unknown, field: string, max = GIFT_CARD_TEXT_MAX): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new BarberCajaError(400, "INVALID_INPUT", `${field}: inválido`);
  const s = v.trim().replace(/\s+/g, " ");
  if (!s) return null;
  if (s.length > max) throw new BarberCajaError(400, "INVALID_INPUT", `${field}: demasiado largo`);
  return s;
}

function optPhone(v: unknown): string | null {
  const s = optText(v, "recipientPhone", 30);
  if (!s) return null;
  const digits = s.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 13) {
    throw new BarberCajaError(400, "INVALID_PHONE", "El celular de quien la recibe debe tener 10 dígitos");
  }
  return digits.length > 10 && digits.startsWith("52") ? digits.slice(-10) : digits;
}

/**
 * Vende una tarjeta: ticket de mostrador en el turno abierto (subtotal 0,
 * total = monto, con su método) + la tarjeta con saldo completo, en UNA
 * transacción. Sin turno abierto se abre uno solo si quien vende también cobra
 * en Caja (cash.manage); si no, 409 y no queda nada.
 */
export async function sellGiftCard(
  ctx: BarberContext,
  input: SellGiftCardInput,
  now: Date = new Date(),
): Promise<{ card: GiftCardRow; saleId: string; waHref: string; newSessionAfterCut: string | null }> {
  assertBarberPermission(ctx, "giftcards.sell");
  if (!(await giftCardsReady(prisma))) throw sqlPending();
  const barbershopId = ctx.barbershopId;
  const tz = tzOf(ctx);

  const cents = giftAmountCents(input.amount);
  if (cents === null) throw new BarberCajaError(400, "GIFT_CARD_BAD_AMOUNT", "El monto de la tarjeta va de $1 a $50,000");
  const settings = await getGiftCardSettings(barbershopId);
  if (!settings.allowCustom && !settings.presets.some((p) => Math.round(p * 100) === cents)) {
    throw new BarberCajaError(400, "GIFT_CARD_FIXED_ONLY", "En esta sucursal la tarjeta se vende solo con los montos fijos");
  }
  const amount = money(cents / 100);
  const recipientName = optText(input.recipientName, "recipientName");
  const recipientPhone = optPhone(input.recipientPhone);
  const message = optText(input.message, "message");
  let expiresAt: Date | null = null;
  if (input.expiresOn !== undefined && input.expiresOn !== null && input.expiresOn !== "") {
    expiresAt = typeof input.expiresOn === "string" ? expiresAtFromDay(input.expiresOn, tz) : null;
    if (!expiresAt) throw new BarberCajaError(400, "INVALID_INPUT", "Fecha de vencimiento inválida");
    if (expiresAt.getTime() <= now.getTime()) throw new BarberCajaError(400, "GIFT_CARD_PAST_EXPIRY", "El vencimiento debe ser una fecha futura");
  }
  const buyerClientId =
    typeof input.buyerClientId === "string" && input.buyerClientId ? input.buyerClientId.slice(0, 64) : null;

  // Un código repetido (rarísimo: 31^8) choca con el índice único y deshace
  // la transacción entera; se reintenta con otro código.
  for (let attempt = 0; ; attempt++) {
    const code = generateGiftCardCode();
    try {
      const out = await prisma.$transaction(
        async (tx) => {
          const turno = await turnoDeMostradorTx(tx, { barbershopId, userId: ctx.barberUserId, now, puedeAbrir: puedeAbrirTurnoAlCobrar(ctx) });
          if (buyerClientId) {
            const c = await tx.barberClient.findFirst({ where: { id: buyerClientId, barbershopId }, select: { id: true } });
            if (!c) throw new BarberCajaError(404, "CLIENT_NOT_FOUND", "Cliente no encontrado");
          }
          const id = randomUUID();
          await tx.$executeRaw`
            INSERT INTO "barber_gift_cards"
              ("id", "barbershopId", "code", "amount", "balance", "status", "expiresAt", "buyerClientId",
               "recipientName", "recipientPhone", "message", "createdByUserId", "createdAt")
            VALUES (${id}, ${barbershopId}, ${code}, ${amount.toFixed(2)}::numeric, ${amount.toFixed(2)}::numeric, 'ACTIVE',
                    ${expiresAt}, ${buyerClientId}, ${recipientName}, ${recipientPhone}, ${message},
                    ${ctx.barberUserId}, ${now})
          `;
          const sale = await createCounterTicketTx(tx, {
            barbershopId,
            soldByUserId: ctx.barberUserId,
            clientId: buyerClientId,
            description: giftCardSaleLineDescription(code),
            amount,
            paymentMethod: input.paymentMethod,
            tag: { k: "giftcard", gc: id },
            now,
            turno,
            noSessionMessage:
              "No hay un turno abierto en Caja y desde tu usuario no se abre solo. Pide a quien cobra en Caja que la abra o que venda la tarjeta: así el dinero entra al corte.",
          });
          await tx.$executeRaw`
            UPDATE "barber_gift_cards" SET "saleId" = ${sale.id} WHERE "id" = ${id} AND "barbershopId" = ${barbershopId}
          `;
          return { id, saleId: sale.id, trasCorte: turno?.trasCorte ?? null };
        },
        { maxWait: 5000, timeout: 15000 },
      );
      const detail = await getGiftCardDetail(ctx, out.id, now);
      if (!detail) throw new BarberCajaError(500, "INTERNAL", "La tarjeta no quedó guardada");
      return { card: detail.card, saleId: out.saleId, waHref: detail.waHref, newSessionAfterCut: out.trasCorte?.toISOString() ?? null };
    } catch (e) {
      const dup =
        (e instanceof Prisma.PrismaClientKnownRequestError && (e.code === "P2002" || e.code === "P2010")) &&
        /barber_gift_cards_shop_code_key|23505/.test(String((e as Error).message));
      if (dup && attempt < 3) continue;
      throw e;
    }
  }
}

/** Cambia (o quita, con vacío) el vencimiento de una tarjeta activa. */
export async function updateGiftCardExpiry(
  ctx: BarberContext,
  id: string,
  expiresOn: unknown,
  now: Date = new Date(),
): Promise<GiftCardRow> {
  assertBarberPermission(ctx, "giftcards.manage");
  if (!(await giftCardsReady(prisma))) throw sqlPending();
  let expiresAt: Date | null = null;
  if (expiresOn !== undefined && expiresOn !== null && expiresOn !== "") {
    expiresAt = typeof expiresOn === "string" ? expiresAtFromDay(expiresOn, tzOf(ctx)) : null;
    if (!expiresAt) throw new BarberCajaError(400, "INVALID_INPUT", "Fecha de vencimiento inválida");
  }
  const n = await prisma.$executeRaw`
    UPDATE "barber_gift_cards" SET "expiresAt" = ${expiresAt}
    WHERE "id" = ${id} AND "barbershopId" = ${ctx.barbershopId} AND "status" = 'ACTIVE'
  `;
  if (n === 0) throw new BarberCajaError(404, "GIFT_CARD_NOT_FOUND", "Tarjeta no encontrada o cancelada");
  const detail = await getGiftCardDetail(ctx, id, now);
  if (!detail) throw new BarberCajaError(404, "GIFT_CARD_NOT_FOUND", "Tarjeta no encontrada");
  return detail.card;
}

// ── Reporte ─────────────────────────────────────────────────────────────

/** Las columnas de barber_sales son timestamp(3) SIN zona guardadas en UTC (ver stats.ts). */
function utcTs(d: Date): Prisma.Sql {
  return Prisma.sql`timezone('UTC', ${d.toISOString()}::timestamptz)`;
}

/**
 * Vendidas y usadas en [from, to) y saldo pendiente HOY de las sedes del
 * alcance. `branchIds` ya viene validado (resolveStatsScope). null = sin SQL.
 * Tres lecturas, en paralelo.
 */
export async function giftCardReportFor(
  branchIds: string[],
  range: { from: Date; to: Date },
  now: Date = new Date(),
): Promise<GiftCardReport | null> {
  const ids = Array.from(new Set(branchIds.filter(Boolean)));
  if (ids.length === 0) return null;
  if (!(await giftCardsReady(prisma))) return null;
  const needle = `%${giftCardTagNeedle("").slice(0, -1)}%`; // «"k":"giftcard","gc":»
  const [sold, moves, cards] = await Promise.all([
    prisma.$queryRaw<Array<{ total: Prisma.Decimal; notes: string | null }>>`
      SELECT s."total", s."notes" FROM "barber_sales" s
      WHERE s."barbershopId" IN (${Prisma.join(ids)})
        AND s."createdAt" >= ${utcTs(range.from)} AND s."createdAt" < ${utcTs(range.to)}
        AND s."notes" LIKE ${needle}
    `,
    prisma.$queryRaw<Array<{ kind: string; amount: Prisma.Decimal }>>`
      SELECT m."kind", m."amount" FROM "barber_gift_card_moves" m
      WHERE m."barbershopId" IN (${Prisma.join(ids)})
        AND m."createdAt" >= ${range.from} AND m."createdAt" < ${range.to}
    `,
    prisma.$queryRaw<Array<{ status: string; balance: Prisma.Decimal; expiresAt: Date | null }>>`
      SELECT g."status", g."balance", g."expiresAt" FROM "barber_gift_cards" g
      WHERE g."barbershopId" IN (${Prisma.join(ids)}) AND g."status" = 'ACTIVE' AND g."balance" > 0
    `,
  ]);
  return giftCardReport({
    soldTickets: sold.map((s) => ({ total: toNum(s.total), cancelled: isSaleCancelled({ notes: s.notes }) })),
    moves: moves.map((m) => ({ kind: m.kind, amount: toNum(m.amount) })),
    cards: cards.map((c) => ({ status: c.status, balance: toNum(c.balance), expiresAt: c.expiresAt })),
    now,
  });
}
