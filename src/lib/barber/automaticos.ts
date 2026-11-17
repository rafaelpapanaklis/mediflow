import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { mxTenDigits } from "@/lib/phone-mx";
import { isMissingColumnError } from "@/lib/barber/db-errors";
import { advisoryLockKey } from "@/lib/barber/booking-core";
import { isInvalidatedReminder } from "@/lib/barber/agenda";
import { NOT_CANCELLED } from "@/lib/barber/loyalty-core";
import { barberClientOptedOut, BARBER_WA_PRICE_USD } from "@/lib/barber/whatsapp-core";
import type { BarberContext } from "@/lib/barber-auth";
import {
  AUTO_MSG_KINDS,
  AUTO_MSG_MARK_PREFIX,
  REVIEW_DELAY_MS,
  REVIEW_MAX_DELAY_MS,
  REVIEW_REPEAT_DAYS,
  autoMsgMark,
  cleanGoogleReviewUrl,
  localDayOf,
  parseAutoMsgMark,
  pickReviewSends,
  readAutoSettings,
  renderReviewText,
  reviewParams,
  reviewSendState,
  type AutoMessagesSettings,
  type AutoMsgKind,
  type ReviewCandidate,
} from "@/lib/barber/automaticos-core";

export * from "@/lib/barber/automaticos-core";

/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — MENSAJES AUTOMÁTICOS (servidor).

   Las reglas puras viven en ./automaticos-core. Aquí:
     · leer y guardar la columna jsonb barber_shops."autoMessages" con SQL
       crudo (el cliente de Prisma no la conoce y no se regenera);
     · PROGRAMAR: en cada pasada del cron de WhatsApp, encolar las filas que
       toquen, dentro de una transacción con candado por barbería (dos
       pasadas encimadas no encolan dos veces lo mismo);
     · al MANDAR, volver a mirar si la fila todavía debe salir (el dueño lo
       apagó, el cliente se dio de baja, el ticket se canceló…).

   SIN el SQL nada cambia: autoReady() = false, el cron no encola nada y la
   pantalla dice «falta activar». La pregunta a information_schema nunca deja
   un error en los logs de Postgres y se recuerda en globalThis.

   El barbershopId SIEMPRE sale de la sesión (panel) o de la lista del cron.
   ═══════════════════════════════════════════════════════════════════════ */

export const AUTO_SQL_FILE = "sql/barber_automaticos.sql";

// ── ¿Ya se pegó el SQL? ─────────────────────────────────────────────────

const READY_KEY = Symbol.for("dalecontrol.barber.automaticos.ready");
const RECHECK_MS = 10 * 60 * 1000;
type ReadyMemo = { ok: boolean; at: number };

export async function autoReady(opts: { force?: boolean } = {}): Promise<boolean> {
  const m = (globalThis as Record<symbol, ReadyMemo | undefined>)[READY_KEY];
  if (m?.ok) return true;
  if (m && !opts.force && Date.now() - m.at < RECHECK_MS) return false;
  let ok = false;
  try {
    const rows = await prisma.$queryRaw<Array<{ c: number }>>`
      SELECT COUNT(*)::int AS "c" FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'barber_shops' AND column_name = 'autoMessages'
    `;
    ok = Number(rows[0]?.c ?? 0) === 1;
  } catch {
    ok = false;
  }
  (globalThis as Record<symbol, ReadyMemo>)[READY_KEY] = { ok, at: Date.now() };
  return ok;
}

/** Solo para pruebas: olvida lo visto. */
export function _reiniciarAutomaticos(): void {
  delete (globalThis as Record<symbol, unknown>)[READY_KEY];
}

// ── Ajustes ─────────────────────────────────────────────────────────────

export interface AutoMessagesView {
  settings: AutoMessagesSettings;
  /** false = falta pegar sql/barber_automaticos.sql. */
  persisted: boolean;
}

/** Apagado ante cualquier duda. Nunca lanza. */
export async function readAutoMessages(barbershopId: string): Promise<AutoMessagesView> {
  const off: AutoMessagesView = { settings: readAutoSettings(null), persisted: false };
  if (!barbershopId) return off;
  if (!(await autoReady())) return off;
  try {
    const rows = await prisma.$queryRaw<Array<{ v: unknown }>>`
      SELECT "autoMessages" AS "v" FROM "barber_shops" WHERE "id" = ${barbershopId} LIMIT 1
    `;
    return { settings: readAutoSettings(rows[0]?.v ?? null), persisted: true };
  } catch (e) {
    if (isMissingColumnError(e)) _reiniciarAutomaticos();
    return { settings: readAutoSettings(null), persisted: true };
  }
}

export type SaveAutoError = "sql_pendiente" | "liga_invalida" | "sin_liga" | "error";

export interface SaveAutoResult {
  ok: boolean;
  reason?: SaveAutoError;
  view: AutoMessagesView;
}

/**
 * Escribe UNA sección del jsonb (las otras no se tocan: `||` de jsonb sobre
 * la llave de la sección, en la misma sentencia).
 */
async function writeSection(barbershopId: string, section: keyof AutoMessagesSettings, value: unknown): Promise<void> {
  const patch = JSON.stringify({ [section]: value });
  await prisma.$executeRaw`
    UPDATE "barber_shops"
       SET "autoMessages" = COALESCE("autoMessages", '{}'::jsonb) || ${patch}::jsonb
     WHERE "id" = ${barbershopId}
  `;
}

/**
 * Guarda la liga de Google y el interruptor del pedido de reseña.
 * `url` undefined = no se toca; "" = se borra (y eso apaga el envío).
 */
export async function saveAutoReview(
  barbershopId: string,
  input: { enabled?: unknown; url?: unknown },
): Promise<SaveAutoResult> {
  if (!barbershopId) throw new Error("barbershopId requerido");
  if (!(await autoReady({ force: true }))) {
    return { ok: false, reason: "sql_pendiente", view: { settings: readAutoSettings(null), persisted: false } };
  }
  const current = await readAutoMessages(barbershopId);
  let url = current.settings.review.url;
  if (input.url !== undefined) {
    const raw = typeof input.url === "string" ? input.url.trim() : "";
    if (raw === "") url = null;
    else {
      const clean = cleanGoogleReviewUrl(raw);
      if (!clean) return { ok: false, reason: "liga_invalida", view: current };
      url = clean;
    }
  }
  const enabled = input.enabled === undefined ? current.settings.review.enabled : input.enabled === true;
  if (enabled && !url) return { ok: false, reason: "sin_liga", view: current };
  try {
    await writeSection(barbershopId, "review", { enabled: enabled && url !== null, url });
    return { ok: true, view: await readAutoMessages(barbershopId) };
  } catch (e) {
    console.warn(`[barber/automaticos] no se pudo guardar la reseña (${barbershopId}):`, (e as Error).message);
    return { ok: false, reason: "error", view: current };
  }
}

// ── Programar (lo llama el cron por cada barbería) ─────────────────────

export interface AutoShop {
  id: string;
  name: string;
  timezone: string;
}

const CANCELLED_MARK = "[CANCELADA]";

/** Como mucho tantas filas nuevas por barbería y por pasada. */
export const AUTO_PER_PASS_MAX = 40;

/**
 * Encola lo que toque de los automáticos encendidos de UNA barbería. La
 * puerta (barbería activa, suscripción, plan, número conectado) la pone quien
 * llama (whatsapp.ts). `room` = mensajes que le quedan al cupo del plan: no se
 * encola más que eso, así un cupo agotado no quema el turno de nadie.
 * Nunca lanza.
 */
export async function scheduleAutoMessages(
  shop: AutoShop,
  opts: { room: number; now?: Date },
): Promise<{ queued: number }> {
  try {
    const view = await readAutoMessages(shop.id);
    if (!view.persisted) return { queued: 0 };
    const now = opts.now ?? new Date();
    let room = Math.min(AUTO_PER_PASS_MAX, Math.max(0, Math.floor(opts.room)));
    let queued = 0;
    if (room > 0 && view.settings.review.enabled && view.settings.review.url) {
      const n = await scheduleReviewAsks(shop, view.settings.review.url, now, room);
      queued += n;
      room -= n;
    }
    return { queued };
  } catch (e) {
    console.error(`[barber/automaticos] barbería ${shop.id} no programada:`, e);
    return { queued: 0 };
  }
}

async function scheduleReviewAsks(shop: AutoShop, url: string, now: Date, room: number): Promise<number> {
  const barbershopId = shop.id;
  const since = new Date(now.getTime() - REVIEW_MAX_DELAY_MS);
  const until = new Date(now.getTime() - REVIEW_DELAY_MS);

  // Visita COMPLETADA y COBRADA = ticket no cancelado, con al menos un
  // servicio (un ticket solo de productos no es una visita) y, si viene de
  // una cita, esa cita en DONE.
  const sales = await prisma.barberSale.findMany({
    where: {
      barbershopId,
      clientId: { not: null },
      createdAt: { gte: since, lte: until },
      items: { some: { serviceId: { not: null } } },
      ...NOT_CANCELLED,
    },
    select: { id: true, clientId: true, createdAt: true, appointment: { select: { status: true } } },
    orderBy: { createdAt: "asc" },
    take: 300,
  });
  const visits = sales.filter((s) => s.clientId && (!s.appointment || s.appointment.status === "DONE"));
  if (visits.length === 0) return 0;

  const clientIds = Array.from(new Set(visits.map((s) => s.clientId as string)));
  const dayFloor = new Date(since.getTime() - 24 * 60 * 60 * 1000);
  const [clients, badAppts] = await Promise.all([
    prisma.barberClient.findMany({
      where: { barbershopId, id: { in: clientIds } },
      select: { id: true, name: true, phone: true, blockedAt: true, preferences: true },
    }),
    prisma.barberAppointment.findMany({
      where: {
        barbershopId,
        clientId: { in: clientIds },
        status: { in: ["NO_SHOW", "CANCELLED"] },
        startAt: { gte: dayFloor, lte: new Date(now.getTime() + 24 * 60 * 60 * 1000) },
      },
      select: { clientId: true, startAt: true },
    }),
  ]);
  const byId = new Map(clients.map((c) => [c.id, c]));
  const badDays = new Set(badAppts.map((a) => `${a.clientId}|${localDayOf(a.startAt, shop.timezone)}`));

  const [lockA, lockB] = advisoryLockKey(`barber:wa:auto:${barbershopId}`);
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${Math.trunc(lockA)}, ${Math.trunc(lockB)})`);

      const [queuedRows, recentRows] = await Promise.all([
        tx.barberMessage.findMany({
          // createdAt acotado: la marca de un ticket nace después de su cobro,
          // y así la consulta usa el índice (barbershopId, createdAt).
          where: {
            barbershopId,
            createdAt: { gte: since },
            templateName: { in: visits.map((s) => autoMsgMark("resena", s.id)) },
          },
          select: { templateName: true },
        }),
        tx.barberMessage.findMany({
          where: {
            barbershopId,
            clientId: { in: clientIds },
            templateName: { startsWith: `${AUTO_MSG_MARK_PREFIX}resena:` },
            createdAt: { gte: new Date(now.getTime() - REVIEW_REPEAT_DAYS * 24 * 60 * 60 * 1000) },
          },
          select: { clientId: true, createdAt: true, errorMessage: true },
        }),
      ]);
      const already = new Set(queuedRows.map((r) => r.templateName));
      const lastAsk = new Map<string, Date>();
      for (const r of recentRows) {
        // Una fila que CADUCÓ sin salir no cuenta como «ya se le pidió».
        if (!r.clientId || isInvalidatedReminder(r.errorMessage)) continue;
        const prev = lastAsk.get(r.clientId);
        if (!prev || r.createdAt > prev) lastAsk.set(r.clientId, r.createdAt);
      }

      const candidates: ReviewCandidate[] = [];
      for (const s of visits) {
        const c = byId.get(s.clientId as string);
        if (!c) continue;
        candidates.push({
          saleId: s.id,
          clientId: c.id,
          paidAt: s.createdAt,
          optedOut: barberClientOptedOut(c.preferences),
          blocked: Boolean(c.blockedAt),
          phoneOk: Boolean(mxTenDigits(c.phone)),
          badDay: badDays.has(`${c.id}|${localDayOf(s.createdAt, shop.timezone)}`),
          alreadyQueued: already.has(autoMsgMark("resena", s.id)),
          lastAskAt: lastAsk.get(c.id) ?? null,
        });
      }
      const picked = pickReviewSends(candidates, now, shop.timezone, room);
      if (picked.length === 0) return 0;

      const data: Prisma.BarberMessageCreateManyInput[] = [];
      for (const p of picked) {
        const c = byId.get(p.clientId);
        const phone = c ? mxTenDigits(c.phone) : null;
        if (!c || !phone) continue;
        data.push({
          barbershopId,
          direction: "OUTBOUND",
          phone,
          // Lo que se ve en la bandeja mientras está en cola; al mandar se
          // vuelve a redactar (autoMessageForSend).
          body: renderReviewText(reviewParams({ firstName: firstNameOf(c.name), shopName: shop.name, url })),
          templateName: autoMsgMark("resena", p.saleId),
          status: "PENDING",
          clientId: c.id,
        });
      }
      if (data.length === 0) return 0;
      return (await tx.barberMessage.createMany({ data })).count;
    },
    { maxWait: 10_000, timeout: 20_000 },
  );
}

function firstNameOf(name: string | null | undefined): string {
  const clean = String(name ?? "").trim();
  return clean ? clean.split(/\s+/)[0] : "";
}

// ── Al mandar ───────────────────────────────────────────────────────────

export type AutoSendPlan =
  | { state: "send"; kind: AutoMsgKind; params: string[]; text: string }
  | { state: "hold" }
  | { state: "stale"; reason: string };

/**
 * ¿Esta fila de la cola todavía debe salir, y con qué palabras? Se vuelve a
 * leer TODO al mandar: el dueño pudo apagarlo, cambiar la liga, el cliente
 * pudo darse de baja o el ticket cancelarse mientras esperaba. Nunca lanza.
 */
export async function autoMessageForSend(args: {
  shop: AutoShop;
  templateName: string | null;
  queuedAt: Date;
  now?: Date;
}): Promise<AutoSendPlan> {
  const now = args.now ?? new Date();
  const mark = parseAutoMsgMark(args.templateName);
  if (!mark) return { state: "stale", reason: "aviso automático desconocido" };
  try {
    const view = await readAutoMessages(args.shop.id);
    if (mark.kind === "resena") {
      const sale = await prisma.barberSale.findFirst({
        where: { id: mark.key, barbershopId: args.shop.id },
        select: { notes: true, client: { select: { name: true, blockedAt: true, preferences: true } } },
      });
      if (!sale || !sale.client) return { state: "stale", reason: "el ticket o el cliente ya no existe" };
      const decision = reviewSendState({
        enabled: view.settings.review.enabled,
        url: view.settings.review.url,
        optedOut: barberClientOptedOut(sale.client.preferences),
        blocked: Boolean(sale.client.blockedAt),
        saleCancelled: typeof sale.notes === "string" && sale.notes.startsWith(CANCELLED_MARK),
        queuedAt: args.queuedAt,
        now,
        timezone: args.shop.timezone,
      });
      if (decision.state !== "send") return decision;
      const params = reviewParams({
        firstName: firstNameOf(sale.client.name),
        shopName: args.shop.name,
        url: view.settings.review.url as string,
      });
      return { state: "send", kind: "resena", params, text: renderReviewText(params) };
    }
    return { state: "stale", reason: "aviso automático desconocido" };
  } catch (e) {
    console.error("[barber/automaticos] no se pudo preparar el envío:", e);
    // Ante la duda NO se manda: se reintenta en la siguiente pasada.
    return { state: "hold" };
  }
}

// ── Historial (Campañas → Automáticas) ─────────────────────────────────

export const AUTO_HISTORY_DAYS = 120;

export interface AutoHistoryKindTotals {
  kind: AutoMsgKind;
  /** Salieron (Meta los aceptó). */
  sent: number;
  /** Meta los rechazó. */
  failed: number;
  /** En cola (por salir o esperando horario/cupo). */
  pending: number;
  /** Caducaron sin salir (se apagó, baja, ticket cancelado…). */
  skipped: number;
  /** Lo que Meta le cobra a la barbería como máximo (USD, marketing). */
  costUsd: number;
}

export interface AutoHistoryRow {
  id: string;
  kind: AutoMsgKind;
  createdAt: string;
  clientName: string | null;
  status: "sent" | "failed" | "pending" | "skipped";
  error: string | null;
}

export interface AutoHistory {
  totals: AutoHistoryKindTotals[];
  recent: AutoHistoryRow[];
  windowDays: number;
}

export async function listAutoHistory(ctx: BarberContext): Promise<AutoHistory> {
  const barbershopId = ctx.barbershopId;
  const since = new Date(Date.now() - AUTO_HISTORY_DAYS * 24 * 60 * 60 * 1000);
  const rows = await prisma.barberMessage.findMany({
    where: {
      barbershopId,
      direction: "OUTBOUND",
      templateName: { startsWith: AUTO_MSG_MARK_PREFIX },
      createdAt: { gte: since },
    },
    select: {
      id: true,
      templateName: true,
      status: true,
      errorMessage: true,
      createdAt: true,
      client: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 3000,
  });

  const unit = BARBER_WA_PRICE_USD.MARKETING;
  const totals = new Map<AutoMsgKind, AutoHistoryKindTotals>(
    AUTO_MSG_KINDS.map((k) => [k, { kind: k, sent: 0, failed: 0, pending: 0, skipped: 0, costUsd: 0 }]),
  );
  const recent: AutoHistoryRow[] = [];
  for (const r of rows) {
    const mark = parseAutoMsgMark(r.templateName);
    if (!mark) continue;
    const t = totals.get(mark.kind);
    if (!t) continue;
    const status: AutoHistoryRow["status"] =
      r.status === "PENDING"
        ? "pending"
        : r.status === "FAILED"
          ? isInvalidatedReminder(r.errorMessage)
            ? "skipped"
            : "failed"
          : "sent";
    t[status]++;
    if (recent.length < 40) {
      recent.push({
        id: r.id,
        kind: mark.kind,
        createdAt: r.createdAt.toISOString(),
        clientName: r.client?.name ?? null,
        status,
        error: status === "failed" || status === "skipped" ? r.errorMessage : null,
      });
    }
  }
  const list = Array.from(totals.values()).map((t) => ({ ...t, costUsd: Number((t.sent * unit).toFixed(4)) }));
  return { totals: list, recent, windowDays: AUTO_HISTORY_DAYS };
}

/** Para la pantalla: el precio unitario que se enseña al encender. */
export const AUTO_UNIT_USD = BARBER_WA_PRICE_USD.MARKETING;
