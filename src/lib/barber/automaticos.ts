import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { taparLigaCuenta } from "@/lib/barber/liga-tapada";
import { mxTenDigits } from "@/lib/phone-mx";
import { isMissingColumnError } from "@/lib/barber/db-errors";
import { advisoryLockKey } from "@/lib/barber/booking-core";
import { isInvalidatedReminder } from "@/lib/barber/agenda";
import { NOT_CANCELLED } from "@/lib/barber/loyalty-core";
import { barberClientOptedOut, BARBER_WA_PRICE_USD } from "@/lib/barber/whatsapp-core";
import type { BarberContext } from "@/lib/barber-auth";
import { addIsoDays, getBarberTzParts, isoDaysBetween } from "@/lib/barber/booking-core";
import { activeBonuses, loadBonusCatalog } from "@/lib/barber/stars-core";
// De Campañas se REUSA (no se copia): la bitácora de la campaña manual de
// cumpleaños (para no felicitar dos veces) y el relleno de fichas {nombre}…
import { readCampaignLedger, renderCampaignPromo } from "@/lib/barber/campaigns";
import {
  birthdayDaysFor,
  birthdayParams,
  birthdaySendState,
  birthdayYearKey,
  cleanBirthdayText,
  composeBirthdayPromo,
  pickBirthdaySends,
  renderBirthdayText,
  inQuietHours,
  BIRTHDAY_DEFAULT_TEXT,
  BIRTHDAY_HOUR,
  type AutoBirthdaySettings,
  type BirthdayCandidate,
} from "@/lib/barber/automaticos-core";
import {
  AUTO_MSG_KINDS,
  AUTO_MSG_MARK_PREFIX,
  REBOOK_GRACE_DAYS,
  REBOOK_LOOKBACK_DAYS,
  REBOOK_MAX_OVERDUE_DAYS,
  REBOOK_MIN_INTERVAL_DAYS,
  lastVisitDay,
  pickRebookSends,
  rebookCycleKey,
  rebookDueDay,
  rebookParams,
  rebookSendState,
  rebookUrl,
  rebookUrlSuffix,
  renderRebookText,
  type RebookCandidate,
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

export type SaveAutoError = "sql_pendiente" | "liga_invalida" | "sin_liga" | "bono_invalido" | "error";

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

/** Enciende o apaga «Ya te toca». */
export async function saveAutoRebook(barbershopId: string, input: { enabled?: unknown }): Promise<SaveAutoResult> {
  if (!barbershopId) throw new Error("barbershopId requerido");
  if (!(await autoReady({ force: true }))) {
    return { ok: false, reason: "sql_pendiente", view: { settings: readAutoSettings(null), persisted: false } };
  }
  const current = await readAutoMessages(barbershopId);
  try {
    await writeSection(barbershopId, "rebook", { enabled: input.enabled === true });
    return { ok: true, view: await readAutoMessages(barbershopId) };
  } catch (e) {
    console.warn(`[barber/automaticos] no se pudo guardar «Ya te toca» (${barbershopId}):`, (e as Error).message);
    return { ok: false, reason: "error", view: current };
  }
}

/** Bonos de estrellas ACTIVOS que se pueden regalar de cumpleaños. Nunca lanza. */
export async function listBirthdayBonuses(barbershopId: string): Promise<Array<{ id: string; name: string }>> {
  if (!barbershopId) return [];
  try {
    const catalog = await loadBonusCatalog(prisma, barbershopId);
    return activeBonuses(catalog.bonuses).map((b) => ({ id: b.id, name: b.name }));
  } catch (e) {
    console.warn(`[barber/automaticos] no se pudieron leer los bonos (${barbershopId}):`, (e as Error).message);
    return [];
  }
}

/** Nombre del bono si sigue activo; null si no hay o ya no existe. */
async function bonusNameOf(barbershopId: string, bonusId: string | null): Promise<string | null> {
  if (!bonusId) return null;
  const list = await listBirthdayBonuses(barbershopId);
  return list.find((b) => b.id === bonusId)?.name ?? null;
}

/**
 * Felicitación automática: interruptor, texto y premio. `undefined` = no se
 * toca; bonusId "" o null = sin premio. El bono tiene que ser un bono ACTIVO
 * de ESTA barbería.
 */
export async function saveAutoBirthday(
  barbershopId: string,
  input: { enabled?: unknown; text?: unknown; bonusId?: unknown },
): Promise<SaveAutoResult> {
  if (!barbershopId) throw new Error("barbershopId requerido");
  if (!(await autoReady({ force: true }))) {
    return { ok: false, reason: "sql_pendiente", view: { settings: readAutoSettings(null), persisted: false } };
  }
  const current = await readAutoMessages(barbershopId);
  const now = current.settings.birthday;
  const text = input.text === undefined ? now.text : cleanBirthdayText(input.text) || BIRTHDAY_DEFAULT_TEXT;
  let bonusId = now.bonusId;
  if (input.bonusId !== undefined) {
    const raw = typeof input.bonusId === "string" ? input.bonusId.trim() : "";
    if (!raw) bonusId = null;
    else {
      const ok = (await listBirthdayBonuses(barbershopId)).some((b) => b.id === raw);
      if (!ok) return { ok: false, reason: "bono_invalido", view: current };
      bonusId = raw;
    }
  }
  const enabled = input.enabled === undefined ? now.enabled : input.enabled === true;
  try {
    await writeSection(barbershopId, "birthday", { enabled, text, bonusId });
    return { ok: true, view: await readAutoMessages(barbershopId) };
  } catch (e) {
    console.warn(`[barber/automaticos] no se pudo guardar el cumpleaños (${barbershopId}):`, (e as Error).message);
    return { ok: false, reason: "error", view: current };
  }
}

// ── Programar (lo llama el cron por cada barbería) ─────────────────────

export interface AutoShop {
  id: string;
  name: string;
  timezone: string;
  /** Para la liga de reserva (/b/<slug>/reservar). */
  slug: string;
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
  opts: { room: number; now?: Date; origin?: string | null },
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
    // «Ya te toca» lee el historial de visitas: una vez por hora basta (el
    // día de «ya le toca» no cambia cada 5 min). Sin el dominio de la app no
    // hay liga de reserva: no se encola.
    if (room > 0 && view.settings.rebook.enabled && opts.origin && rebookPassDue(shop.id, now)) {
      const n = await scheduleRebooks(shop, opts.origin, now, room);
      queued += n;
      room -= n;
    }
    if (room > 0 && view.settings.birthday.enabled) {
      const n = await scheduleBirthdays(shop, view.settings.birthday, now, room);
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
          body: taparLigaCuenta(renderReviewText(reviewParams({ firstName: firstNameOf(c.name), shopName: shop.name, url }))),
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

// «Ya te toca»: como mucho una lectura del historial por barbería y por hora.
const REBOOK_EVERY_MS = 60 * 60 * 1000;
const REBOOK_PASS_KEY = Symbol.for("dalecontrol.barber.automaticos.rebookPass");

function rebookPassDue(barbershopId: string, now: Date): boolean {
  const g = globalThis as Record<symbol, Map<string, number> | undefined>;
  const map = (g[REBOOK_PASS_KEY] ??= new Map<string, number>());
  const last = map.get(barbershopId) ?? 0;
  if (now.getTime() - last < REBOOK_EVERY_MS) return false;
  map.set(barbershopId, now.getTime());
  return true;
}

/** Solo para pruebas: olvida cuándo se revisó cada barbería. */
export function _reiniciarPasadasYaTeToca(): void {
  delete (globalThis as Record<symbol, unknown>)[REBOOK_PASS_KEY];
}

/**
 * Días de visita (hora de la barbería) por cliente: citas COMPLETADAS y
 * tickets con servicio no cancelados, un día cuenta una vez (la cita y su
 * ticket son la misma visita). Solo clientes con 3+ visitas cuya última cae
 * en la ventana en la que «ya te toca» podría tocar.
 */
async function visitDaysByClient(args: {
  barbershopId: string;
  timezone: string;
  since: Date;
  lastFrom: string;
  lastTo: string;
  clientId?: string;
  /** Mínimo de visitas en el periodo (3 al programar; 1 al revisar si volvió). */
  minVisits?: number;
}): Promise<Map<string, string[]>> {
  const { barbershopId, timezone, since, lastFrom, lastTo } = args;
  const onlyClient = args.clientId ?? null;
  const minVisits = Math.max(1, Math.floor(args.minVisits ?? 3));
  const rows = await prisma.$queryRaw<Array<{ clientId: string; days: string[] }>>`
    WITH v AS (
      SELECT a."clientId" AS cid,
             to_char((a."startAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timezone}, 'YYYY-MM-DD') AS d
        FROM "barber_appointments" a
       WHERE a."barbershopId" = ${barbershopId}
         AND a."status" = 'DONE'
         AND a."clientId" IS NOT NULL
         AND a."startAt" >= ${since}
         AND (${onlyClient}::text IS NULL OR a."clientId" = ${onlyClient}::text)
      UNION
      SELECT s."clientId" AS cid,
             to_char((s."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timezone}, 'YYYY-MM-DD') AS d
        FROM "barber_sales" s
       WHERE s."barbershopId" = ${barbershopId}
         AND s."clientId" IS NOT NULL
         AND s."createdAt" >= ${since}
         AND (${onlyClient}::text IS NULL OR s."clientId" = ${onlyClient}::text)
         AND (s."notes" IS NULL OR s."notes" NOT LIKE '[CANCELADA]%')
         AND EXISTS (SELECT 1 FROM "barber_sale_items" i WHERE i."saleId" = s."id" AND i."serviceId" IS NOT NULL)
    ),
    g AS (
      SELECT cid, MAX(d) AS last_d, COUNT(*) AS n FROM v GROUP BY cid
    )
    SELECT v.cid AS "clientId", array_agg(v.d ORDER BY v.d DESC) AS "days"
      FROM v JOIN g ON g.cid = v.cid
     WHERE g.n >= ${minVisits} AND g.last_d >= ${lastFrom} AND g.last_d <= ${lastTo}
     GROUP BY v.cid
     LIMIT 3000
  `;
  return new Map(rows.map((r) => [r.clientId, Array.isArray(r.days) ? r.days.map(String) : []]));
}

async function scheduleRebooks(shop: AutoShop, origin: string, now: Date, room: number): Promise<number> {
  const barbershopId = shop.id;
  const today = localDayOf(now, shop.timezone);
  const since = new Date(now.getTime() - REBOOK_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  // Le toca desde «última + intervalo (≥7) + 7»: la última visita fue hace
  // 14 días o más. Y como mucho hace LOOKBACK (su ritmo ya no se conoce).
  const visits = await visitDaysByClient({
    barbershopId,
    timezone: shop.timezone,
    since,
    lastFrom: addIsoDays(today, -REBOOK_LOOKBACK_DAYS),
    lastTo: addIsoDays(today, -(REBOOK_MIN_INTERVAL_DAYS + REBOOK_GRACE_DAYS)),
  });
  // Primer filtro, puro y barato: solo quien está dentro de su ventana.
  const inWindow: Array<{ clientId: string; days: string[]; last: string }> = [];
  for (const [clientId, days] of Array.from(visits.entries())) {
    const due = rebookDueDay(days);
    const last = lastVisitDay(days);
    if (!due || !last) continue;
    const overdue = isoDaysBetween(due, today);
    if (overdue < 0 || overdue > REBOOK_MAX_OVERDUE_DAYS) continue;
    inWindow.push({ clientId, days, last });
  }
  if (inWindow.length === 0) return 0;
  const slice = inWindow.slice(0, 300);
  const ids = slice.map((x) => x.clientId);
  const oldestLast = slice.reduce((min, x) => (x.last < min ? x.last : min), today);

  const [clients, future] = await Promise.all([
    prisma.barberClient.findMany({
      where: { barbershopId, id: { in: ids } },
      select: { id: true, name: true, phone: true, blockedAt: true, preferences: true },
    }),
    prisma.barberAppointment.findMany({
      where: {
        barbershopId,
        clientId: { in: ids },
        status: { in: ["PENDING", "CONFIRMED", "IN_PROGRESS"] },
        startAt: { gte: new Date(now.getTime() - 2 * 60 * 60 * 1000) },
      },
      select: { clientId: true },
    }),
  ]);
  const byId = new Map(clients.map((c) => [c.id, c]));
  const withFuture = new Set(future.map((f) => f.clientId).filter((x): x is string => Boolean(x)));

  const [lockA, lockB] = advisoryLockKey(`barber:wa:auto:${barbershopId}`);
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${Math.trunc(lockA)}, ${Math.trunc(lockB)})`);
      const marks = slice.map((x) => autoMsgMark("yatetoca", rebookCycleKey(x.clientId, x.last)));
      const existing = await tx.barberMessage.findMany({
        where: {
          barbershopId,
          // La fila de un ciclo nace después de su última visita.
          createdAt: { gte: new Date(`${addIsoDays(oldestLast, -1)}T00:00:00Z`) },
          templateName: { in: marks },
        },
        select: { templateName: true },
      });
      const already = new Set(existing.map((r) => r.templateName));

      const candidates: RebookCandidate[] = [];
      const lastById = new Map<string, string>();
      for (const x of slice) {
        const c = byId.get(x.clientId);
        if (!c) continue;
        lastById.set(c.id, x.last);
        candidates.push({
          clientId: c.id,
          visitDays: x.days,
          hasFuture: withFuture.has(c.id),
          optedOut: barberClientOptedOut(c.preferences),
          blocked: Boolean(c.blockedAt),
          phoneOk: Boolean(mxTenDigits(c.phone)),
          alreadySent: already.has(autoMsgMark("yatetoca", rebookCycleKey(c.id, x.last))),
        });
      }
      const picked = pickRebookSends(candidates, now, shop.timezone, room);
      if (picked.length === 0) return 0;

      const url = rebookUrl(origin, shop.slug);
      const data: Prisma.BarberMessageCreateManyInput[] = [];
      for (const p of picked) {
        const c = byId.get(p.clientId);
        const last = lastById.get(p.clientId);
        const phone = c ? mxTenDigits(c.phone) : null;
        if (!c || !phone || !last) continue;
        const params = rebookParams({
          firstName: firstNameOf(c.name),
          shopName: shop.name,
          daysSince: isoDaysBetween(last, today),
        });
        data.push({
          barbershopId,
          direction: "OUTBOUND",
          phone,
          body: taparLigaCuenta(renderRebookText(params, url)),
          templateName: autoMsgMark("yatetoca", rebookCycleKey(c.id, last)),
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

/** La promoción ya lista para {{3}}: fichas {nombre} {barberia} {premio} sustituidas. */
function birthdayPromoFor(args: { text: string; prize: string | null; firstName: string; shopName: string }): string {
  return (
    renderCampaignPromo(composeBirthdayPromo(args.text, args.prize), {
      nombre: args.firstName,
      barberia: args.shopName,
      premio: args.prize ?? "",
    }) || BIRTHDAY_DEFAULT_TEXT
  );
}

/** Cada cuánto se mira la lista de cumpleaños de una barbería (es el mismo día entero). */
const BIRTHDAY_EVERY_MS = 30 * 60 * 1000;
const BIRTHDAY_PASS_KEY = Symbol.for("dalecontrol.barber.automaticos.birthdayPass");

function birthdayPassDue(barbershopId: string, now: Date): boolean {
  const g = globalThis as Record<symbol, Map<string, number> | undefined>;
  const map = (g[BIRTHDAY_PASS_KEY] ??= new Map<string, number>());
  if (now.getTime() - (map.get(barbershopId) ?? 0) < BIRTHDAY_EVERY_MS) return false;
  map.set(barbershopId, now.getTime());
  return true;
}

async function scheduleBirthdays(
  shop: AutoShop,
  settings: AutoBirthdaySettings,
  now: Date,
  room: number,
): Promise<number> {
  const barbershopId = shop.id;
  const { hour } = getBarberTzParts(now, shop.timezone || "America/Mexico_City");
  // Antes de las 10:00 o de noche no hay nada que hacer (ni que leer).
  if (hour < BIRTHDAY_HOUR || inQuietHours(now, shop.timezone)) return 0;
  if (!birthdayPassDue(barbershopId, now)) return 0;

  const today = localDayOf(now, shop.timezone);
  const { month, days } = birthdayDaysFor(today);
  const dayA = days[0];
  const dayB = days[days.length - 1];
  // Mismo filtro que la lista de cumpleaños de Clientes (EXTRACT sobre la
  // fecha guardada, índice de sql/barber_clientes.sql).
  const idRows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "barber_clients"
     WHERE "barbershopId" = ${barbershopId}
       AND "birthday" IS NOT NULL
       AND EXTRACT(MONTH FROM "birthday") = ${month}
       AND EXTRACT(DAY FROM "birthday") IN (${dayA}, ${dayB})
     LIMIT 500
  `;
  if (idRows.length === 0) return 0;
  const ids = idRows.map((r) => r.id);
  const [clients, prize] = await Promise.all([
    prisma.barberClient.findMany({
      where: { barbershopId, id: { in: ids } },
      select: { id: true, name: true, phone: true, birthday: true, blockedAt: true, preferences: true },
    }),
    bonusNameOf(barbershopId, settings.bonusId),
  ]);
  const byId = new Map(clients.map((c) => [c.id, c]));

  const [lockA, lockB] = advisoryLockKey(`barber:wa:auto:${barbershopId}`);
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${Math.trunc(lockA)}, ${Math.trunc(lockB)})`);
      const marks = clients.map((c) => autoMsgMark("cumple", birthdayYearKey(c.id, today)));
      const existing = await tx.barberMessage.findMany({
        where: {
          barbershopId,
          // «Uno al año»: la fila de este año nació este año.
          createdAt: { gte: new Date(`${today.slice(0, 4)}-01-01T00:00:00Z`) },
          templateName: { in: marks },
        },
        select: { templateName: true },
      });
      const already = new Set(existing.map((r) => r.templateName));

      const candidates: BirthdayCandidate[] = [];
      for (const c of clients) {
        if (!c.birthday) continue;
        const manual = readCampaignLedger(c.preferences).last.birthday;
        candidates.push({
          clientId: c.id,
          birthday: c.birthday,
          optedOut: barberClientOptedOut(c.preferences),
          blocked: Boolean(c.blockedAt),
          phoneOk: Boolean(mxTenDigits(c.phone)),
          alreadySent: already.has(autoMsgMark("cumple", birthdayYearKey(c.id, today))),
          manualSentAt: manual ? new Date(manual) : null,
        });
      }
      const picked = pickBirthdaySends(candidates, now, shop.timezone, room);
      if (picked.length === 0) return 0;

      const data: Prisma.BarberMessageCreateManyInput[] = [];
      for (const p of picked) {
        const c = byId.get(p.clientId);
        const phone = c ? mxTenDigits(c.phone) : null;
        if (!c || !phone) continue;
        const firstName = firstNameOf(c.name);
        const params = birthdayParams({
          firstName,
          shopName: shop.name,
          promo: birthdayPromoFor({ text: settings.text, prize, firstName, shopName: shop.name }),
        });
        data.push({
          barbershopId,
          direction: "OUTBOUND",
          phone,
          body: taparLigaCuenta(renderBirthdayText(params)),
          templateName: autoMsgMark("cumple", birthdayYearKey(c.id, today)),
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
  | {
      state: "send";
      kind: AutoMsgKind;
      params: string[];
      text: string;
      /** Final de la liga del botón de la plantilla (solo «Ya te toca»). */
      urlSuffix?: string;
      /** Botón de liga con la ventana abierta (solo «Ya te toca»). */
      cta?: { label: string; url: string };
    }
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
  // (shop.slug arma la liga de reserva de «Ya te toca».)
  /** Dominio de la app (para la liga de reserva de «Ya te toca»). */
  origin?: string | null;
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
    if (mark.kind === "yatetoca") {
      // llave = <clientId>_<YYYY-MM-DD>; el id puede traer «_» (siembras).
      const cut = mark.key.lastIndexOf("_");
      const clientId = cut > 0 ? mark.key.slice(0, cut) : "";
      const cycleDay = cut > 0 ? mark.key.slice(cut + 1) : "";
      if (!clientId || !/^\d{4}-\d{2}-\d{2}$/.test(cycleDay)) return { state: "stale", reason: "aviso automático desconocido" };
      const today = localDayOf(now, args.shop.timezone);
      const [client, future, visits] = await Promise.all([
        prisma.barberClient.findFirst({
          where: { id: clientId, barbershopId: args.shop.id },
          select: { name: true, blockedAt: true, preferences: true },
        }),
        prisma.barberAppointment.findFirst({
          where: {
            barbershopId: args.shop.id,
            clientId,
            status: { in: ["PENDING", "CONFIRMED", "IN_PROGRESS"] },
            startAt: { gte: new Date(now.getTime() - 2 * 60 * 60 * 1000) },
          },
          select: { id: true },
        }),
        // Su última visita HOY: si ya no es la del ciclo, volvió.
        visitDaysByClient({
          barbershopId: args.shop.id,
          timezone: args.shop.timezone,
          since: new Date(`${cycleDay}T00:00:00Z`),
          lastFrom: cycleDay,
          lastTo: addIsoDays(today, 1),
          clientId,
          minVisits: 1,
        }).catch(() => new Map<string, string[]>()),
      ]);
      if (!client) return { state: "stale", reason: "el cliente ya no existe" };
      const latest = lastVisitDay(visits.get(clientId) ?? []);
      const decision = rebookSendState({
        enabled: view.settings.rebook.enabled,
        optedOut: barberClientOptedOut(client.preferences),
        blocked: Boolean(client.blockedAt),
        hasFuture: Boolean(future),
        cycleChanged: latest !== null && latest > cycleDay,
        hasOrigin: Boolean(args.origin),
        queuedAt: args.queuedAt,
        now,
        timezone: args.shop.timezone,
      });
      if (decision.state !== "send") return decision;
      const url = rebookUrl(args.origin as string, args.shop.slug);
      const params = rebookParams({
        firstName: firstNameOf(client.name),
        shopName: args.shop.name,
        daysSince: isoDaysBetween(cycleDay, today),
      });
      return {
        state: "send",
        kind: "yatetoca",
        params,
        text: renderRebookText(params, url),
        urlSuffix: rebookUrlSuffix(args.shop.slug),
        cta: { label: "Reservar", url },
      };
    }
    if (mark.kind === "cumple") {
      const cut = mark.key.lastIndexOf("_");
      const clientId = cut > 0 ? mark.key.slice(0, cut) : "";
      if (!clientId) return { state: "stale", reason: "aviso automático desconocido" };
      const client = await prisma.barberClient.findFirst({
        where: { id: clientId, barbershopId: args.shop.id },
        select: { name: true, blockedAt: true, preferences: true },
      });
      if (!client) return { state: "stale", reason: "el cliente ya no existe" };
      const settings = view.settings.birthday;
      const decision = birthdaySendState({
        enabled: settings.enabled,
        optedOut: barberClientOptedOut(client.preferences),
        blocked: Boolean(client.blockedAt),
        queuedAt: args.queuedAt,
        now,
        timezone: args.shop.timezone,
      });
      if (decision.state !== "send") return decision;
      // El texto y el premio se releen: si el dueño los cambió, sale lo nuevo.
      const firstName = firstNameOf(client.name);
      const prize = await bonusNameOf(args.shop.id, settings.bonusId);
      const params = birthdayParams({
        firstName,
        shopName: args.shop.name,
        promo: birthdayPromoFor({ text: settings.text, prize, firstName, shopName: args.shop.name }),
      });
      return { state: "send", kind: "cumple", params, text: renderBirthdayText(params) };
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
  /** De los enviados, cuántos clientes tuvieron una visita DESPUÉS (como Campañas → Resultados). */
  returned: number;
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
      clientId: true,
      client: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 3000,
  });

  const unit = BARBER_WA_PRICE_USD.MARKETING;
  const totals = new Map<AutoMsgKind, AutoHistoryKindTotals>(
    AUTO_MSG_KINDS.map((k) => [k, { kind: k, sent: 0, failed: 0, pending: 0, skipped: 0, costUsd: 0, returned: 0 }]),
  );

  // «Volvió» = visita (cita completada o ticket con servicio) DESPUÉS del
  // mensaje. Dos lecturas para toda la tabla, igual que Campañas.
  const sentClientIds = Array.from(
    new Set(
      rows
        .filter((r) => r.status !== "PENDING" && r.status !== "FAILED")
        .map((r) => r.clientId)
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const [appts, sales] = sentClientIds.length
    ? await Promise.all([
        prisma.barberAppointment.groupBy({
          by: ["clientId"],
          where: { barbershopId, clientId: { in: sentClientIds }, status: "DONE", startAt: { gte: since } },
          _max: { startAt: true },
        }),
        prisma.barberSale.groupBy({
          by: ["clientId"],
          where: {
            barbershopId,
            clientId: { in: sentClientIds },
            createdAt: { gte: since },
            items: { some: { serviceId: { not: null } } },
            ...NOT_CANCELLED,
          },
          _max: { createdAt: true },
        }),
      ])
    : [[], []];
  const lastVisit = new Map<string, number>();
  const bump = (id: string | null, at: Date | null | undefined) => {
    if (!id || !at) return;
    if (at.getTime() > (lastVisit.get(id) ?? 0)) lastVisit.set(id, at.getTime());
  };
  for (const g of appts) bump(g.clientId, g._max.startAt);
  for (const g of sales) bump(g.clientId, g._max.createdAt);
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
    if (status === "sent" && r.clientId && (lastVisit.get(r.clientId) ?? 0) > r.createdAt.getTime()) t.returned++;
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
