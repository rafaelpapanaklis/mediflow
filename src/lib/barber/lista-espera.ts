import "server-only";
import { randomBytes, randomUUID } from "crypto";
import { publicBookingPhone } from "@/lib/barber/telefono-wa";
import { prisma } from "@/lib/prisma";
import { isMissingColumnError } from "@/lib/barber/db-errors";
import {
  addIsoDays,
  barberTodayISO,
  barberTzLocalToUtc,
  cleanBarberClientName,
  createPublicBooking,
  getBarberTzParts,
  getFreeBarbersByTime,
  isBookingError,
  phoneHasHistory,
  isValidIsoDate,
  isoDaysBetween,
  minutesToHhMm,
  type BarbershopBookingRow,
  type BookingErrorCode,
} from "@/lib/barber/booking";
import {
  WAITLIST_GROUPS_PER_PASS,
  WAITLIST_MAX_DAYS_AHEAD,
  WAITLIST_MAX_OPEN_PER_PHONE,
  WAITLIST_NOTES_MAX,
  effectiveWaitlistStatus,
  isWaitlistStatus,
  pickWaitlistOffer,
  renderWaitlistOfferText,
  waitlistBookingErrorIsTaken,
  waitlistEntryVisible,
  waitlistGroupKey,
  waitlistLinkState,
  waitlistLinkUrl,
  waitlistMayMessage,
  waitlistOfferMark,
  waitlistOfferParams,
  waitlistWhenText,
  type WaitlistLinkState,
  type WaitlistScope,
  type WaitlistSource,
  type WaitlistStatus,
} from "@/lib/barber/lista-espera-core";

export * from "@/lib/barber/lista-espera-core";

/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — LISTA DE ESPERA (ws6-t4, 17-nov-2026).

   Las reglas puras viven en ./lista-espera-core. Aquí: leer y escribir las
   tablas de sql/barber_lista_espera.sql (SQL crudo: el cliente de Prisma no
   las conoce y no se regenera), calcular huecos con el MISMO motor que la
   reserva pública (getFreeBarbersByTime) y reservar con la MISMA función
   (createPublicBooking, con su candado por barbería-día).

   SIN el SQL nada cambia: waitlistReady() = false, la reserva pública no
   ofrece apuntarse, el despacho no hace nada y el panel dice «falta activar».
   La pregunta es con to_regclass (nunca falla, nunca deja un error en los
   logs de Postgres) y se recuerda en globalThis: así sobrevive a las
   recargas de `next dev`.

   El barbershopId SIEMPRE sale del slug (público) o de la sesión (panel).
   ═══════════════════════════════════════════════════════════════════════ */

// ── ¿Ya se pegó el SQL? ─────────────────────────────────────────────────

const READY_KEY = Symbol.for("dalecontrol.barber.listaEspera.ready");
const RECHECK_MS = 10 * 60 * 1000;

type ReadyMemo = { ok: boolean; at: number };

function memo(): ReadyMemo | undefined {
  return (globalThis as Record<symbol, ReadyMemo | undefined>)[READY_KEY];
}

/** ¿Existen la columna y las dos tablas? Nunca lanza. `force` vuelve a preguntar. */
export async function waitlistReady(opts: { force?: boolean } = {}): Promise<boolean> {
  const m = memo();
  if (m?.ok) return true;
  if (m && !opts.force && Date.now() - m.at < RECHECK_MS) return false;
  let ok = false;
  try {
    const rows = await prisma.$queryRaw<Array<{ c: number; l: boolean; o: boolean }>>`
      SELECT
        (SELECT COUNT(*)::int FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'barber_shops' AND column_name = 'waitlistEnabled') AS "c",
        (to_regclass('public.barber_waitlist') IS NOT NULL) AS "l",
        (to_regclass('public.barber_waitlist_offers') IS NOT NULL) AS "o"
    `;
    ok = Number(rows[0]?.c ?? 0) === 1 && rows[0]?.l === true && rows[0]?.o === true;
  } catch {
    ok = false;
  }
  (globalThis as Record<symbol, ReadyMemo>)[READY_KEY] = { ok, at: Date.now() };
  return ok;
}

/** Solo para pruebas: olvida lo visto. */
export function _reiniciarListaEspera(): void {
  delete (globalThis as Record<symbol, unknown>)[READY_KEY];
}

// ── El interruptor ──────────────────────────────────────────────────────

export interface WaitlistSetting {
  enabled: boolean;
  /** false = falta pegar sql/barber_lista_espera.sql. */
  persisted: boolean;
}

/** Apagado ante cualquier duda. Nunca lanza. */
export async function readWaitlistSetting(barbershopId: string): Promise<WaitlistSetting> {
  if (!barbershopId) return { enabled: false, persisted: false };
  if (!(await waitlistReady())) return { enabled: false, persisted: false };
  try {
    const rows = await prisma.$queryRaw<Array<{ v: boolean | null }>>`
      SELECT "waitlistEnabled" AS "v" FROM "barber_shops" WHERE "id" = ${barbershopId} LIMIT 1
    `;
    return { enabled: rows[0]?.v === true, persisted: true };
  } catch (e) {
    if (isMissingColumnError(e)) _reiniciarListaEspera();
    return { enabled: false, persisted: true };
  }
}

export async function saveWaitlistSetting(
  barbershopId: string,
  enabled: boolean,
): Promise<{ ok: boolean; reason?: "sql_pendiente" | "error"; value: WaitlistSetting }> {
  if (!barbershopId) throw new Error("barbershopId requerido");
  if (typeof enabled !== "boolean") throw new Error("enabled tiene que ser true o false");
  if (!(await waitlistReady({ force: true }))) {
    return { ok: false, reason: "sql_pendiente", value: { enabled: false, persisted: false } };
  }
  try {
    await prisma.$executeRaw`
      UPDATE "barber_shops" SET "waitlistEnabled" = ${enabled} WHERE "id" = ${barbershopId}
    `;
    return { ok: true, value: { enabled, persisted: true } };
  } catch (e) {
    console.warn(`[barber/lista-espera] no se pudo guardar el interruptor (${barbershopId}):`, (e as Error).message);
    return { ok: false, reason: "error", value: await readWaitlistSetting(barbershopId) };
  }
}

// ── Filas ───────────────────────────────────────────────────────────────

interface WaitlistRow {
  id: string;
  barbershopId: string;
  clientId: string | null;
  clientName: string;
  clientPhone: string;
  date: string;
  barberId: string | null;
  serviceIds: string[];
  durationMin: number;
  source: string;
  canMessage: boolean;
  status: string;
  token: string;
  notes: string | null;
  createdByUserId: string | null;
  appointmentId: string | null;
  createdAt: Date;
}

function statusOf(row: { status: string }): WaitlistStatus {
  return isWaitlistStatus(row.status) ? row.status : "CANCELLED";
}

/** "HH:MM" de un instante en la zona de la barbería. */
function hhmmIn(date: Date, timezone: string): string {
  const p = getBarberTzParts(date, timezone);
  return minutesToHhMm(p.hour * 60 + p.minute);
}

/** Horarios libres (ordenados) para un día, barbero y duración. */
async function freeTimesFor(args: {
  shop: { id: string; timezone: string };
  dateISO: string;
  barberId: string | null;
  durationMin: number;
  now: Date;
}): Promise<string[]> {
  const free = await getFreeBarbersByTime({
    shop: args.shop,
    dateISO: args.dateISO,
    durationMin: args.durationMin,
    barberId: args.barberId,
    now: args.now,
  });
  return Array.from(free.keys()).sort();
}

/** Servicio activo más corto de la barbería (para quien no eligió servicio). */
async function shortestService(barbershopId: string): Promise<{ id: string; name: string; durationMin: number } | null> {
  return prisma.barberService.findFirst({
    where: { barbershopId, isActive: true, durationMin: { gt: 0 } },
    select: { id: true, name: true, durationMin: true },
    orderBy: [{ durationMin: "asc" }, { sortOrder: "asc" }],
  });
}

// ── Apuntarse ───────────────────────────────────────────────────────────

export type WaitlistJoinErrorCode =
  | "notReady"
  | "off"
  | "badRequest"
  | "badDate"
  | "badName"
  | "badPhone"
  | "noServices"
  | "badBarber"
  /** Cliente bloqueado o con demasiadas entradas vivas: misma respuesta (no se dice cuál). */
  | "phoneUnavailable";

export type WaitlistJoinResult =
  | { ok: true; id: string; token: string; duplicate: boolean; dateISO: string; error?: undefined }
  | { ok: false; error: WaitlistJoinErrorCode; id?: undefined; token?: undefined; duplicate?: undefined; dateISO?: undefined };

export function isWaitlistJoinError(r: WaitlistJoinResult): r is { ok: false; error: WaitlistJoinErrorCode } {
  return r.ok === false;
}

/**
 * Apunta a alguien en la lista de UN día. Lo usan la reserva pública
 * (source PUBLIC) y Recepción (source PANEL, con `createdByUserId`).
 *
 * Mismas reglas que la reserva: nombre solo con letras y WhatsApp mexicano
 * real (el nombre viaja en el mensaje), servicios y barbero de ESTA barbería
 * y activos, día entre hoy y 60 días. Un mismo teléfono apuntado dos veces
 * al mismo día no crea dos filas (doble clic): devuelve la que ya estaba.
 */
export async function joinWaitlist(input: {
  shop: { id: string; timezone: string };
  dateISO: string;
  barberId: string | null;
  serviceIds: string[];
  clientName: string;
  phone: string;
  /** País del teléfono (ISO-2; vacío = México). Otro país va con su lada (t1-m5). */
  phoneCountry?: string | null;
  notes?: string | null;
  source: WaitlistSource;
  /**
   * Solo la reserva pública: ¿pasó el captcha en el servidor? Sin captcha, a
   * un teléfono sin historial no se le manda WhatsApp (canMessage = false).
   */
  humanVerified?: boolean;
  createdByUserId?: string | null;
  /** El panel puede apuntar aunque la reserva pública no lo ofrezca (interruptor apagado). */
  ignoreSwitch?: boolean;
  now?: Date;
}): Promise<WaitlistJoinResult> {
  const now = input.now ?? new Date();
  const shopId = input.shop.id;
  if (!shopId) return { ok: false, error: "badRequest" };
  if (!(await waitlistReady())) return { ok: false, error: "notReady" };
  if (!input.ignoreSwitch && !(await readWaitlistSetting(shopId)).enabled) return { ok: false, error: "off" };

  const dateISO = input.dateISO;
  if (!isValidIsoDate(dateISO)) return { ok: false, error: "badDate" };
  const todayISO = barberTodayISO(input.shop.timezone, now);
  if (dateISO < todayISO || isoDaysBetween(todayISO, dateISO) > WAITLIST_MAX_DAYS_AHEAD) {
    return { ok: false, error: "badDate" };
  }

  const name = cleanBarberClientName(input.clientName);
  if (!name) return { ok: false, error: "badName" };
  const phone = publicBookingPhone(input.phoneCountry, input.phone);
  if (!phone) return { ok: false, error: "badPhone" };

  const serviceIds = Array.from(
    new Set((input.serviceIds ?? []).filter((s): s is string => typeof s === "string" && !!s)),
  ).slice(0, 6);
  let durationMin: number;
  if (serviceIds.length > 0) {
    const services = await prisma.barberService.findMany({
      where: { id: { in: serviceIds }, barbershopId: shopId, isActive: true },
      select: { durationMin: true },
    });
    if (services.length !== serviceIds.length) return { ok: false, error: "noServices" };
    durationMin = services.reduce((acc, s) => acc + s.durationMin, 0);
  } else {
    const shortest = await shortestService(shopId);
    if (!shortest) return { ok: false, error: "noServices" };
    durationMin = shortest.durationMin;
  }
  if (durationMin <= 0 || durationMin > 600) return { ok: false, error: "noServices" };

  let barberId: string | null = null;
  if (input.barberId && input.barberId !== "any") {
    const b = await prisma.barber.findFirst({
      where: { id: input.barberId, barbershopId: shopId, isActive: true },
      select: { id: true },
    });
    if (!b) return { ok: false, error: "badBarber" };
    barberId = b.id;
  }

  const client = await prisma.barberClient.findUnique({
    where: { barbershopId_phone: { barbershopId: shopId, phone } },
    select: { id: true, blockedAt: true },
  });
  if (client?.blockedAt) return { ok: false, error: "phoneUnavailable" };

  const canMessage =
    input.source === "PANEL" || input.humanVerified === true || (await phoneHasHistory(shopId, phone));

  const notes = typeof input.notes === "string" && input.notes.trim()
    ? input.notes.replace(/\s+/g, " ").trim().slice(0, WAITLIST_NOTES_MAX)
    : null;

  // Candado por barbería + teléfono: el doble clic no crea dos filas ni se
  // salta el tope de entradas vivas.
  const lockKey = `dcb:espera:${shopId}:${phone}`;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
    const same = await tx.$queryRaw<Array<{ id: string; token: string }>>`
      SELECT "id", "token" FROM "barber_waitlist"
      WHERE "barbershopId" = ${shopId} AND "clientPhone" = ${phone} AND "date" = ${dateISO} AND "status" = 'WAITING'
      LIMIT 1
    `;
    if (same[0]) return { ok: true as const, id: same[0].id, token: same[0].token, duplicate: true, dateISO };
    const open = await tx.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS "n" FROM "barber_waitlist"
      WHERE "barbershopId" = ${shopId} AND "clientPhone" = ${phone} AND "status" = 'WAITING' AND "date" >= ${todayISO}
    `;
    if (Number(open[0]?.n ?? 0) >= WAITLIST_MAX_OPEN_PER_PHONE) {
      return { ok: false as const, error: "phoneUnavailable" as const };
    }
    const id = randomUUID();
    const token = randomBytes(18).toString("base64url");
    await tx.$executeRaw`
      INSERT INTO "barber_waitlist"
        ("id", "barbershopId", "clientId", "clientName", "clientPhone", "date", "barberId",
         "serviceIds", "durationMin", "source", "canMessage", "status", "token", "notes", "createdByUserId")
      VALUES
        (${id}, ${shopId}, ${client?.id ?? null}, ${name}, ${phone}, ${dateISO}, ${barberId},
         ${serviceIds}::text[], ${durationMin}, ${input.source}, ${canMessage}, 'WAITING', ${token}, ${notes},
         ${input.createdByUserId ?? null})
    `;
    return { ok: true as const, id, token, duplicate: false, dateISO };
  });
}

// ── El panel ────────────────────────────────────────────────────────────

export interface WaitlistEntryDTO {
  id: string;
  barbershopId: string;
  clientName: string;
  clientPhone: string;
  date: string;
  barberId: string | null;
  barberName: string | null;
  services: string[];
  durationMin: number;
  source: WaitlistSource;
  status: WaitlistStatus;
  notes: string | null;
  createdAt: string;
  /** Avisos de «se liberó un lugar» que ya salieron (o están en la cola). */
  offers: number;
  /** false = se apuntó sin captcha y sin historial: no le llega WhatsApp, hay que llamarle. */
  canMessage: boolean;
  /** Primer horario libre que le sirve AHORA (solo entradas vivas). null = ninguno. */
  freeNow: string | null;
}

/**
 * La lista del panel: las entradas vivas (de hoy en adelante) y las últimas
 * resueltas. Sedes SIEMPRE de getAccessibleBranchIds; una lista vacía da
 * vacío (nunca «todas»). El rol Barbero solo ve las suyas.
 */
export async function listWaitlist(args: {
  barbershopIds: string[];
  scope: WaitlistScope;
  timezone: string;
  now?: Date;
}): Promise<{ ready: boolean; active: WaitlistEntryDTO[]; recent: WaitlistEntryDTO[] }> {
  const now = args.now ?? new Date();
  if (args.barbershopIds.length === 0 || !args.scope) return { ready: true, active: [], recent: [] };
  if (!(await waitlistReady())) return { ready: false, active: [], recent: [] };
  const todayISO = barberTodayISO(args.timezone, now);

  const rows = await prisma.$queryRaw<Array<WaitlistRow & { offers: number }>>`
    SELECT w.*, (SELECT COUNT(*)::int FROM "barber_waitlist_offers" o WHERE o."waitlistId" = w."id") AS "offers"
    FROM "barber_waitlist" w
    WHERE w."barbershopId" = ANY(${args.barbershopIds}::text[])
      AND (
        (w."status" = 'WAITING' AND w."date" >= ${todayISO})
        OR w."updatedAt" >= ${new Date(now.getTime() - 14 * 86_400_000)}
      )
    ORDER BY w."date" ASC, w."createdAt" ASC
    LIMIT 300
  `;
  const visible = rows.filter((r) => waitlistEntryVisible(args.scope, r.barberId));

  const barberIds = Array.from(new Set(visible.map((r) => r.barberId).filter((x): x is string => !!x)));
  const serviceIds = Array.from(new Set(visible.flatMap((r) => r.serviceIds ?? [])));
  const shopIds = Array.from(new Set(visible.map((r) => r.barbershopId)));
  const [barbers, services, shops] = await Promise.all([
    barberIds.length
      ? prisma.barber.findMany({
          where: { id: { in: barberIds }, barbershopId: { in: args.barbershopIds } },
          select: { id: true, name: true, nickname: true },
        })
      : Promise.resolve([] as { id: string; name: string; nickname: string | null }[]),
    serviceIds.length
      ? prisma.barberService.findMany({
          where: { id: { in: serviceIds }, barbershopId: { in: args.barbershopIds } },
          select: { id: true, name: true },
        })
      : Promise.resolve([] as { id: string; name: string }[]),
    shopIds.length
      ? prisma.barbershop.findMany({ where: { id: { in: shopIds } }, select: { id: true, timezone: true } })
      : Promise.resolve([] as { id: string; timezone: string }[]),
  ]);
  const barberName = new Map(barbers.map((b) => [b.id, b.nickname || b.name]));
  const serviceName = new Map(services.map((s) => [s.id, s.name]));
  const tzOf = new Map(shops.map((s) => [s.id, s.timezone]));

  // «Hay lugar ahora»: una cuenta por combinación, en serie y con tope.
  const freeByGroup = new Map<string, string | null>();
  for (const r of visible) {
    if (statusOf(r) !== "WAITING" || r.date < todayISO) continue;
    const key = `${r.barbershopId}|${waitlistGroupKey(r)}`;
    if (freeByGroup.has(key) || freeByGroup.size >= WAITLIST_GROUPS_PER_PASS) continue;
    try {
      const times = await freeTimesFor({
        shop: { id: r.barbershopId, timezone: tzOf.get(r.barbershopId) ?? args.timezone },
        dateISO: r.date,
        barberId: r.barberId,
        durationMin: r.durationMin,
        now,
      });
      freeByGroup.set(key, times[0] ?? null);
    } catch {
      freeByGroup.set(key, null);
    }
  }

  const toDto = (r: WaitlistRow & { offers: number }): WaitlistEntryDTO => {
    const tz = tzOf.get(r.barbershopId) ?? args.timezone;
    const status = effectiveWaitlistStatus(statusOf(r), r.date, barberTodayISO(tz, now));
    return {
      id: r.id,
      barbershopId: r.barbershopId,
      clientName: r.clientName,
      clientPhone: r.clientPhone,
      date: r.date,
      barberId: r.barberId,
      barberName: r.barberId ? barberName.get(r.barberId) ?? null : null,
      services: (r.serviceIds ?? []).map((id) => serviceName.get(id)).filter((x): x is string => !!x),
      durationMin: r.durationMin,
      source: r.source === "PANEL" ? "PANEL" : "PUBLIC",
      status,
      notes: r.notes,
      createdAt: r.createdAt.toISOString(),
      offers: Number(r.offers ?? 0),
      canMessage: r.canMessage === true,
      freeNow: status === "WAITING" ? freeByGroup.get(`${r.barbershopId}|${waitlistGroupKey(r)}`) ?? null : null,
    };
  };
  const all = visible.map(toDto);
  return {
    ready: true,
    active: all.filter((e) => e.status === "WAITING"),
    recent: all.filter((e) => e.status !== "WAITING").slice(-40).reverse(),
  };
}

/** Quita a alguien de la lista (Recepción). La pertenencia va en el WHERE. */
export async function cancelWaitlistEntry(args: {
  barbershopIds: string[];
  scope: WaitlistScope;
  id: string;
}): Promise<{ ok: boolean; code?: "notFound" | "badStatus" }> {
  if (args.barbershopIds.length === 0 || !args.scope || !args.id) return { ok: false, code: "notFound" };
  if (!(await waitlistReady())) return { ok: false, code: "notFound" };
  const rows = await prisma.$queryRaw<Array<{ barberId: string | null; status: string }>>`
    SELECT "barberId", "status" FROM "barber_waitlist"
    WHERE "id" = ${args.id} AND "barbershopId" = ANY(${args.barbershopIds}::text[])
    LIMIT 1
  `;
  const row = rows[0];
  if (!row || !waitlistEntryVisible(args.scope, row.barberId)) return { ok: false, code: "notFound" };
  const n = await prisma.$executeRaw`
    UPDATE "barber_waitlist" SET "status" = 'CANCELLED', "updatedAt" = now()
    WHERE "id" = ${args.id} AND "barbershopId" = ANY(${args.barbershopIds}::text[]) AND "status" = 'WAITING'
  `;
  return n > 0 ? { ok: true } : { ok: false, code: "badStatus" };
}

// ── La liga del cliente ─────────────────────────────────────────────────

export interface WaitlistLinkView {
  state: WaitlistLinkState;
  dateISO: string;
  clientFirstName: string;
  barberName: string | null;
  /** Lo que se aparta: los servicios de la entrada, o el más corto si no eligió. */
  services: string[];
  /** true = no eligió servicio y se aparta con el más corto. */
  defaultService: boolean;
  durationMin: number;
  freeTimes: string[];
}

async function entryByToken(shopId: string, token: string): Promise<WaitlistRow | null> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  if (!(await waitlistReady())) return null;
  const rows = await prisma.$queryRaw<WaitlistRow[]>`
    SELECT * FROM "barber_waitlist" WHERE "token" = ${token} AND "barbershopId" = ${shopId} LIMIT 1
  `;
  return rows[0] ?? null;
}

async function offeredTimesOf(entryId: string, timezone: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ startAt: Date }>>`
    SELECT "startAt" FROM "barber_waitlist_offers" WHERE "waitlistId" = ${entryId} ORDER BY "startAt" ASC
  `;
  return rows.map((r) => hhmmIn(r.startAt, timezone));
}

/** Lo que pinta /b/<slug>/espera/<token>. null = la liga no existe (404). */
export async function loadWaitlistLink(args: {
  shop: { id: string; timezone: string };
  token: string;
  now?: Date;
}): Promise<WaitlistLinkView | null> {
  const now = args.now ?? new Date();
  const entry = await entryByToken(args.shop.id, args.token);
  if (!entry) return null;
  const todayISO = barberTodayISO(args.shop.timezone, now);
  const status = statusOf(entry);
  const alive = effectiveWaitlistStatus(status, entry.date, todayISO) === "WAITING";
  const [freeTimes, offeredTimes, barber, services, shortest] = await Promise.all([
    alive
      ? freeTimesFor({ shop: args.shop, dateISO: entry.date, barberId: entry.barberId, durationMin: entry.durationMin, now })
      : Promise.resolve([] as string[]),
    offeredTimesOf(entry.id, args.shop.timezone),
    entry.barberId
      ? prisma.barber.findFirst({ where: { id: entry.barberId, barbershopId: args.shop.id }, select: { name: true, nickname: true } })
      : Promise.resolve(null),
    entry.serviceIds?.length
      ? prisma.barberService.findMany({ where: { id: { in: entry.serviceIds }, barbershopId: args.shop.id }, select: { name: true } })
      : Promise.resolve([] as { name: string }[]),
    entry.serviceIds?.length ? Promise.resolve(null) : shortestService(args.shop.id),
  ]);
  return {
    state: waitlistLinkState({ status, dateISO: entry.date, todayISO, freeTimes, offeredTimes }),
    dateISO: entry.date,
    clientFirstName: entry.clientName.split(" ")[0] ?? entry.clientName,
    barberName: barber ? barber.nickname || barber.name : null,
    services: services.length ? services.map((s) => s.name) : shortest ? [shortest.name] : [],
    defaultService: !entry.serviceIds?.length,
    durationMin: entry.durationMin,
    freeTimes,
  };
}

export type WaitlistBookResult =
  | {
      ok: true;
      reference: string;
      status: "PENDING" | "CONFIRMED";
      startAt: string;
      barberName: string | null;
      code?: undefined;
    }
  | { ok: false; code: "notFound" | "closed" | "taken" | "badRequest" | BookingErrorCode; reference?: undefined };

export function isWaitlistBookError(r: WaitlistBookResult): r is { ok: false; code: WaitlistBookResult["code"] & string } {
  return r.ok === false;
}

/**
 * Aparta un hueco desde la liga. Reserva con createPublicBooking (candado
 * por barbería-día, re-verificación del hueco, tope por teléfono y la
 * POLÍTICA de la barbería: con aprobación manual nace como solicitud). Si
 * dos de la lista tocan el mismo hueco, el segundo recibe `taken`.
 *
 * `humanVerified: true`: la liga llegó por WhatsApp a ESE teléfono (el token
 * es secreto), así que quien la abre es el dueño del número — vale lo mismo
 * que el captcha para el tope diario y para la confirmación.
 */
export async function bookFromWaitlist(args: {
  shop: BarbershopBookingRow;
  token: string;
  time: string;
  now?: Date;
}): Promise<WaitlistBookResult> {
  const now = args.now ?? new Date();
  const entry = await entryByToken(args.shop.id, args.token);
  if (!entry) return { ok: false, code: "notFound" };
  const todayISO = barberTodayISO(args.shop.timezone, now);
  if (effectiveWaitlistStatus(statusOf(entry), entry.date, todayISO) !== "WAITING") return { ok: false, code: "closed" };
  if (typeof args.time !== "string" || !/^\d{2}:\d{2}$/.test(args.time)) return { ok: false, code: "badRequest" };

  let serviceIds = entry.serviceIds ?? [];
  if (serviceIds.length === 0) {
    const shortest = await shortestService(args.shop.id);
    if (!shortest) return { ok: false, code: "noServices" };
    serviceIds = [shortest.id];
  }

  const result = await createPublicBooking({
    shop: args.shop,
    serviceIds,
    barberId: entry.barberId,
    dateISO: entry.date,
    time: args.time,
    clientName: entry.clientName,
    phone: entry.clientPhone,
    notes: "Apartada desde la lista de espera.",
    now,
    source: "PUBLIC",
    humanVerified: true,
  });
  if (isBookingError(result)) {
    return { ok: false, code: waitlistBookingErrorIsTaken(result.code) ? "taken" : result.code };
  }
  await prisma.$executeRaw`
    UPDATE "barber_waitlist" SET "status" = 'BOOKED', "appointmentId" = ${result.appointmentId}, "updatedAt" = now()
    WHERE "id" = ${entry.id} AND "barbershopId" = ${args.shop.id} AND "status" = 'WAITING'
  `.catch((e) => console.warn(`[barber/lista-espera] cita ${result.appointmentId} creada pero la entrada no se marcó:`, (e as Error).message));
  return {
    ok: true,
    reference: result.reference,
    status: result.status,
    startAt: result.startAt,
    barberName: result.barberName,
  };
}

// ── El despacho: avisar cuando se libera un hueco ───────────────────────

/** Dominio público para la liga del mensaje (el cron no tiene petición). */
function publicOrigin(): string {
  const raw = (process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || "").trim();
  return /^https?:\/\//i.test(raw) ? raw.replace(/\/+$/, "") : "";
}

/**
 * Una pasada para UNA barbería (la llama runBarberWaDispatch cada 5 min,
 * solo para barberías con WhatsApp conectado). Idempotente y segura de
 * encimar: la llave única (waitlistId, startAt) hace que un mismo hueco se
 * avise UNA vez por entrada aunque dos pasadas corran a la vez.
 *
 *   1. Interruptor apagado → no hace nada.
 *   2. Caduca las entradas de días pasados.
 *   3. Por cada combinación (día · barbero · duración) calcula los huecos
 *      con el motor de la reserva pública, y a cada entrada le decide
 *      pickWaitlistOffer.
 *   4. Respeta: bajas (opt-out), clientes bloqueados, quien ya tiene cita
 *      viva ese día y el cupo de mensajes del plan (sin cupo no se crea el
 *      aviso, así no se gasta uno de sus tres).
 *
 * El mensaje se ENCOLA (la misma pasada lo drena justo después).
 */
export async function scheduleWaitlistOffers(
  barbershopId: string,
  deps: {
    enqueue: (input: { barbershopId: string; phone: string; body: string; templateName: string; clientId: string | null }) => Promise<string | null>;
    quotaRoom: () => Promise<number>;
  },
  now: Date = new Date(),
): Promise<{ queued: number; expired: number }> {
  if (!barbershopId || !(await waitlistReady())) return { queued: 0, expired: 0 };
  const shop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: { id: true, name: true, slug: true, timezone: true, locale: true },
  });
  if (!shop) return { queued: 0, expired: 0 };
  const todayISO = barberTodayISO(shop.timezone, now);

  // Apagada: nada (ni siquiera el UPDATE de caducidad; la pantalla ya enseña
  // «pasó el día» con effectiveWaitlistStatus).
  if (!(await readWaitlistSetting(shop.id)).enabled) return { queued: 0, expired: 0 };

  const expired = await prisma.$executeRaw`
    UPDATE "barber_waitlist" SET "status" = 'EXPIRED', "updatedAt" = now()
    WHERE "barbershopId" = ${shop.id} AND "status" = 'WAITING' AND "date" < ${todayISO}
  `;

  const origin = publicOrigin();
  if (!origin) return { queued: 0, expired };

  const entries = await prisma.$queryRaw<WaitlistRow[]>`
    SELECT * FROM "barber_waitlist"
    WHERE "barbershopId" = ${shop.id} AND "status" = 'WAITING' AND "date" >= ${todayISO}
      AND "date" <= ${addIsoDays(todayISO, WAITLIST_MAX_DAYS_AHEAD)}
    ORDER BY "createdAt" ASC
    LIMIT 200
  `;
  if (entries.length === 0) return { queued: 0, expired };
  let room = await deps.quotaRoom();
  if (room <= 0) return { queued: 0, expired };

  const phones = Array.from(new Set(entries.map((e) => e.clientPhone)));
  const lastDay = entries.reduce((m, e) => (e.date > m ? e.date : m), todayISO);
  const [clients, liveAppts, offers] = await Promise.all([
    prisma.barberClient.findMany({
      where: { barbershopId: shop.id, phone: { in: phones } },
      select: { phone: true, preferences: true, blockedAt: true },
    }),
    prisma.barberAppointment.findMany({
      where: {
        barbershopId: shop.id,
        clientPhone: { in: phones },
        status: { in: ["PENDING", "CONFIRMED", "IN_PROGRESS"] },
        startAt: {
          gte: barberTzLocalToUtc(todayISO, 0, 0, shop.timezone),
          lt: barberTzLocalToUtc(addIsoDays(lastDay, 1), 0, 0, shop.timezone),
        },
      },
      select: { clientPhone: true, startAt: true },
    }),
    prisma.$queryRaw<Array<{ waitlistId: string; startAt: Date }>>`
      SELECT "waitlistId", "startAt" FROM "barber_waitlist_offers"
      WHERE "waitlistId" = ANY(${entries.map((e) => e.id)}::text[])
    `,
  ]);
  const skipPhone = new Set(clients.filter((c) => !waitlistMayMessage(c)).map((c) => c.phone));
  const busyDay = new Set(
    liveAppts.map((a) => {
      const p = getBarberTzParts(a.startAt, shop.timezone);
      return `${a.clientPhone}|${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
    }),
  );
  const offeredBy = new Map<string, string[]>();
  for (const o of offers) {
    const list = offeredBy.get(o.waitlistId) ?? [];
    list.push(hhmmIn(o.startAt, shop.timezone));
    offeredBy.set(o.waitlistId, list);
  }

  const freeByGroup = new Map<string, string[]>();
  let queued = 0;
  for (const e of entries) {
    if (room <= 0) break;
    if (e.canMessage !== true) continue;
    if (skipPhone.has(e.clientPhone) || busyDay.has(`${e.clientPhone}|${e.date}`)) continue;
    const key = waitlistGroupKey(e);
    let free = freeByGroup.get(key);
    if (!free) {
      if (freeByGroup.size >= WAITLIST_GROUPS_PER_PASS) continue;
      free = await freeTimesFor({
        shop: { id: shop.id, timezone: shop.timezone },
        dateISO: e.date,
        barberId: e.barberId,
        durationMin: e.durationMin,
        now,
      }).catch(() => [] as string[]);
      freeByGroup.set(key, free);
    }
    const time = pickWaitlistOffer({ freeTimes: free, offeredTimes: offeredBy.get(e.id) ?? [] });
    if (!time) continue;
    const [hh, mm] = time.split(":").map((n) => parseInt(n, 10));
    const startAt = barberTzLocalToUtc(e.date, hh, mm, shop.timezone);
    const offerId = randomUUID();
    const inserted = await prisma.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "barber_waitlist_offers" ("id", "barbershopId", "waitlistId", "startAt")
      VALUES (${offerId}, ${shop.id}, ${e.id}, ${startAt})
      ON CONFLICT ("waitlistId", "startAt") DO NOTHING
      RETURNING "id"
    `;
    if (!inserted[0]) continue;
    const params = waitlistOfferParams({
      firstName: e.clientName.split(" ")[0] ?? e.clientName,
      shopName: shop.name,
      when: waitlistWhenText(startAt, shop.timezone, shop.locale),
      url: waitlistLinkUrl(origin, shop.slug, e.token),
    });
    const id = await deps
      .enqueue({
        barbershopId: shop.id,
        phone: e.clientPhone,
        body: renderWaitlistOfferText(params),
        templateName: waitlistOfferMark(offerId),
        clientId: e.clientId,
      })
      .catch((err) => {
        console.warn(`[barber/lista-espera] aviso ${offerId} no encolado:`, (err as Error).message);
        return null;
      });
    if (id) {
      queued++;
      room--;
    }
  }
  return { queued, expired };
}

/**
 * Para el EMISOR (whatsapp.ts), al momento de mandar: ¿este aviso sigue
 * teniendo sentido y con qué parámetros sale la plantilla? null = ya no
 * (la entrada reservó, la quitaron, el día o el hueco ya pasaron).
 */
export async function waitlistOfferForSend(args: {
  barbershopId: string;
  offerId: string;
  /** Dominio con el que se encoló (sale de la propia fila); si falta, el de la app. */
  origin: string | null;
  now?: Date;
}): Promise<{ params: string[]; text: string } | null> {
  const now = args.now ?? new Date();
  if (!(await waitlistReady())) return null;
  const rows = await prisma.$queryRaw<Array<WaitlistRow & { offerStartAt: Date }>>`
    SELECT w.*, o."startAt" AS "offerStartAt"
    FROM "barber_waitlist_offers" o JOIN "barber_waitlist" w ON w."id" = o."waitlistId"
    WHERE o."id" = ${args.offerId} AND o."barbershopId" = ${args.barbershopId} AND w."barbershopId" = ${args.barbershopId}
    LIMIT 1
  `;
  const row = rows[0];
  if (!row || statusOf(row) !== "WAITING") return null;
  if (row.offerStartAt.getTime() <= now.getTime()) return null;
  const shop = await prisma.barbershop.findUnique({
    where: { id: args.barbershopId },
    select: { name: true, slug: true, timezone: true, locale: true },
  });
  if (!shop) return null;
  if (row.date < barberTodayISO(shop.timezone, now)) return null;
  // Bajas y bloqueados OTRA VEZ al mandar (unión push6): el aviso pudo esperar
  // en cola (cupo, plantilla) y el cliente darse de baja mientras. Como los
  // automáticos: «ya no aplica», sin costo.
  const client = await prisma.barberClient.findFirst({
    where: { barbershopId: args.barbershopId, phone: row.clientPhone },
    select: { blockedAt: true, preferences: true },
  });
  if (!waitlistMayMessage(client)) return null;
  const origin = args.origin || publicOrigin();
  if (!origin) return null;
  const params = waitlistOfferParams({
    firstName: row.clientName.split(" ")[0] ?? row.clientName,
    shopName: shop.name,
    when: waitlistWhenText(row.offerStartAt, shop.timezone, shop.locale),
    url: waitlistLinkUrl(origin, shop.slug, row.token),
  });
  return { params, text: renderWaitlistOfferText(params) };
}
