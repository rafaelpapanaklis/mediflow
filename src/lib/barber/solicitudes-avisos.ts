// Sin `import "server-only"` a propósito: sus pruebas lo cargan en Node pelado.
/**
 * ═══════════════════════════════════════════════════════════════════════
 * DaleControl BARBER — SOLICITUDES QUE NO SE QUEDAN COLGADAS (servidor).
 * ws6-t6, 28-nov-2026 (grave 2 / t1-M1). Las reglas y las palabras están en
 * solicitudes-avisos-core.ts; aquí se lee la base y se manda.
 *
 * QUIÉN LO CORRE: el GET de /api/barber/whatsapp/dispatch (cron de Vercel
 * cada 5 min, ya dado de alta en vercel.json), ANTES de drenar la cola de
 * WhatsApp: el «elige otra hora» que se encola aquí sale en esa misma pasada.
 *
 * QUÉ HACE en cada pasada, para cada solicitud (web o bot) PENDIENTE de una
 * sede activa, sin contar a los acompañantes de un grupo:
 *   1. Con su hora por llegar: el aviso al dueño de 15 min / 2 h que toque
 *      (planOwnerNotice). CORREO a los dueños de la sede y de su matriz
 *      (siempre: es el aviso que evita perder al cliente) y WHATSAPP al
 *      número de Notificaciones solo si el dueño encendió ese interruptor y
 *      hay ventana de 24 h abierta con ese número (fuera de ella haría falta
 *      una plantilla que hoy no existe: queda SKIPPED con el porqué).
 *   2. Ya vencida (su hora llegó hace menos de 6 h): al cliente, si la sede
 *      tiene WhatsApp conectado, «No alcanzamos a confirmarte, elige otra
 *      hora: <liga>». Con la ventana de 24 h abierta va como texto (gratis);
 *      fuera de ella haría falta la plantilla «reserva vencida», que está
 *      lista pero APAGADA (REQUEST_EXPIRED_TEMPLATE_ON en el core): no sale
 *      y queda SKIPPED con el porqué. Quien reservó por la página casi nunca
 *      escribió: Solicitudes le dice al dueño que le escriba él
 *      (expiredNoticeStates, abajo; revisión r1, M1).
 *
 * TIEMPO (revisión r1, m7): la pasada tiene su propio tope
 * (REQUEST_NOTICES_BUDGET_MS) para no comerse el del despacho que va
 * después, y solo lee las solicitudes a las que de verdad les toca algo
 * (las ya avisadas no ocupan el cupo de 300).
 *
 * UNA SOLA VEZ: cada aviso se RECLAMA con un INSERT … ON CONFLICT DO NOTHING
 * en barber_request_notices (sql/barber_solicitudes_avisos.sql) antes de
 * mandarse. Dos pasadas encimadas no mandan dos veces. Un envío que falla NO
 * se reintenta (uno de menos antes que dos iguales).
 *
 * SIN EL SQL no se manda NINGÚN aviso (no habría cómo garantizar «una sola
 * vez»). Lo demás de la decisión de Rafael no depende de él: la solicitud
 * vencida igual sale de Pendientes, ya no se acepta, e Inicio y Solicitudes
 * cuentan igual (booking.ts).
 *
 * NUNCA lanza: el despacho de WhatsApp de la misma pasada sigue pase lo que pase.
 * ═══════════════════════════════════════════════════════════════════════
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/email";
import { SITE_URL } from "@/lib/seo";
import { cleanNoticePhone, noticeRecipients } from "@/lib/barber/pedido-avisos-core";
import { gruposDeCitas, indicePorCita } from "@/lib/barber/grupo";
import { barberiaTieneWhatsApp } from "@/lib/barber/wa-conectado";
import { BARBER_REQUEST_SOURCES, barberWaWindowOpen } from "@/lib/barber/whatsapp-core";
import { barberWaPhone } from "@/lib/barber/telefono-wa";
import {
  REQUEST_BEFORE_MS,
  REQUEST_EXPIRED_NOTICE_MAX_MS,
  REQUEST_EXPIRED_ROW_MARK,
  REQUEST_EXPIRED_TEMPLATE_ON,
  REQUEST_NOTICE_PANEL_PATH,
  REQUEST_UNANSWERED_MS,
  buildOwnerRequestNotice,
  clientExpiredText,
  planOwnerNotice,
  rebookUrl,
  shouldNotifyClientExpired,
  type RequestNoticeChannel,
  type RequestNoticeKind,
  type RequestNoticeStatus,
} from "@/lib/barber/solicitudes-avisos-core";

type RawDb = Pick<Prisma.TransactionClient, "$queryRaw" | "$executeRaw">;

/** Tope de solicitudes por pasada (la siguiente pasada sigue con las demás). */
const MAX_PER_PASS = 300;

/**
 * Tope de tiempo de una pasada (revisión r1, m7). El cron tiene 300 s y el
 * despacho de WhatsApp que va después pide 240 s: los avisos no pasan de
 * esto y lo que quede sigue en la pasada siguiente (5 min después).
 */
export const REQUEST_NOTICES_BUDGET_MS = 45_000;

/** TIMESTAMP(3) sin zona de Prisma ↔ Date: siempre en UTC, sea cual sea la zona de la sesión. */
function utcTs(d: Date): Prisma.Sql {
  return Prisma.sql`timezone('UTC', ${d.toISOString()}::timestamptz)`;
}

// ── ¿Está pegado el SQL? ────────────────────────────────────────────────

let seenReady = false;

/** La tabla barber_request_notices existe. Nunca lanza; se recuerda solo el «sí». */
export async function requestNoticesReady(db: Pick<RawDb, "$queryRaw"> = prisma): Promise<boolean> {
  if (seenReady) return true;
  try {
    const rows = await db.$queryRaw<Array<{ t: boolean }>>`
      SELECT (to_regclass('public.barber_request_notices') IS NOT NULL) AS "t"
    `;
    const ok = rows[0]?.t === true;
    if (ok) seenReady = true;
    return ok;
  } catch {
    return false;
  }
}

/** Solo para las pruebas. */
export function resetRequestNoticesReadyCache(): void {
  seenReady = false;
}

// ── Las dependencias (las pruebas cambian los envíos por dobles) ────────

export interface RequestNoticeDeps {
  db: RawDb;
  sendEmail: (p: { to: string; subject: string; html: string; text?: string }) => Promise<{ delivered: boolean }>;
  siteUrl: string;
  /** ¿La sede tiene SU WhatsApp conectado? */
  whatsappConnected: (barbershopId: string) => Promise<boolean>;
  /** Último mensaje que ESE número le escribió a la sede (ventana de 24 h). */
  lastInboundAt: (barbershopId: string, phone: string) => Promise<Date | null>;
  /** Encola un texto libre en la cola de WhatsApp de la sede. Devuelve el id o null. */
  enqueueText: (a: {
    barbershopId: string;
    phone: string;
    body: string;
    clientId: string | null;
    appointmentId: string | null;
    /** Marca de la fila (REQUEST_EXPIRED_ROW_MARK para el «elige otra hora»). */
    templateName?: string | null;
  }) => Promise<string | null>;
}

function defaults(over?: Partial<RequestNoticeDeps>): RequestNoticeDeps {
  return {
    db: over?.db ?? prisma,
    sendEmail: over?.sendEmail ?? sendEmail,
    siteUrl: over?.siteUrl ?? SITE_URL,
    whatsappConnected: over?.whatsappConnected ?? barberiaTieneWhatsApp,
    lastInboundAt:
      over?.lastInboundAt ??
      (async (barbershopId, phone) => {
        const row = await prisma.barberMessage.findFirst({
          where: { barbershopId, phone, direction: "INBOUND" },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true },
        });
        return row?.createdAt ?? null;
      }),
    enqueueText:
      over?.enqueueText ??
      (async (a) => {
        const { enqueueBarberMessage } = await import("@/lib/barber/whatsapp");
        return enqueueBarberMessage({ ...a, templateName: a.templateName ?? null });
      }),
  };
}

// ── Lectura ─────────────────────────────────────────────────────────────

interface Candidate {
  id: string;
  barbershopId: string;
  clientId: string | null;
  clientName: string;
  clientPhone: string | null;
  startAt: Date;
  createdAt: Date;
  services: string[];
  shop: {
    name: string;
    branchName: string | null;
    slug: string;
    timezone: string;
    parentId: string | null;
    email: string | null;
    rootEmail: string | null;
  };
}

/**
 * Las solicitudes a las que les toca ALGO en esta pasada (revisión r1, m7):
 * las ya avisadas no se vuelven a leer, así no le quitan el cupo de 300 a
 * las de días lejanos. Primero las vencidas (el aviso al cliente no espera)
 * y luego las que llevan más tiempo sin contestar.
 */
async function loadCandidates(db: RawDb, now: Date): Promise<{ heads: Candidate[]; companions: Candidate[] }> {
  const sources = [...BARBER_REQUEST_SOURCES] as string[];
  const ids = await db.$queryRaw<Array<{ id: string }>>`
    SELECT a."id"
    FROM "barber_appointments" a
    JOIN "barber_shops" s ON s."id" = a."barbershopId" AND s."isActive" = true
    WHERE a."status"::text = 'PENDING'
      AND a."source"::text = ANY(${sources}::text[])
      AND (
        (a."startAt" >= ${utcTs(new Date(now.getTime() - REQUEST_EXPIRED_NOTICE_MAX_MS))}
          AND a."startAt" < ${utcTs(now)}
          AND NOT EXISTS (SELECT 1 FROM "barber_request_notices" n WHERE n."appointment_id" = a."id" AND n."kind" = 'CLIENT_EXPIRED'))
        OR
        (a."startAt" >= ${utcTs(now)}
          AND (a."createdAt" <= ${utcTs(new Date(now.getTime() - REQUEST_UNANSWERED_MS))}
               OR a."startAt" - a."createdAt" <= interval '15 minutes')
          AND (
            NOT EXISTS (SELECT 1 FROM "barber_request_notices" n WHERE n."appointment_id" = a."id" AND n."kind" = 'OWNER_15M')
            OR (a."startAt" <= ${utcTs(new Date(now.getTime() + REQUEST_BEFORE_MS))}
                AND NOT EXISTS (SELECT 1 FROM "barber_request_notices" n WHERE n."appointment_id" = a."id" AND n."kind" = 'OWNER_2H'))
          ))
      )
    ORDER BY (a."startAt" < ${utcTs(now)}) DESC, a."createdAt" ASC
    LIMIT ${MAX_PER_PASS}
  `;
  if (ids.length === 0) return { heads: [], companions: [] };

  const rows = await prisma.barberAppointment.findMany({
    where: { id: { in: ids.map((r) => r.id) }, status: "PENDING" },
    select: {
      id: true,
      barbershopId: true,
      clientId: true,
      clientName: true,
      clientPhone: true,
      startAt: true,
      createdAt: true,
      services: { select: { service: { select: { name: true } } } },
      barbershop: {
        select: {
          name: true,
          branchName: true,
          slug: true,
          timezone: true,
          parentId: true,
          email: true,
          parent: { select: { email: true } },
        },
      },
    },
  });
  const order = new Map(ids.map((r, i) => [r.id, i]));
  rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

  // Reserva en grupo: los acompañantes no son solicitudes sueltas (igual que
  // en la pestaña): el aviso es UNO, por quien reservó.
  const shopIds = Array.from(new Set(rows.map((r) => r.barbershopId)));
  const porCita = indicePorCita(await gruposDeCitas(prisma, shopIds, rows.map((r) => r.id)).catch(() => new Map()));
  const toCandidate = (r: (typeof rows)[number]): Candidate => ({
    id: r.id,
    barbershopId: r.barbershopId,
    clientId: r.clientId,
    clientName: r.clientName ?? "",
    clientPhone: r.clientPhone,
    startAt: r.startAt,
    createdAt: r.createdAt,
    services: r.services.map((x) => x.service.name),
    shop: {
      name: r.barbershop.name,
      branchName: r.barbershop.branchName,
      slug: r.barbershop.slug,
      timezone: r.barbershop.timezone,
      parentId: r.barbershop.parentId,
      email: r.barbershop.email,
      rootEmail: r.barbershop.parent?.email ?? null,
    },
  });
  const isCompanion = (id: string) => {
    const g = porCita.get(id);
    return !!g && g.items[0]?.appointmentId !== id;
  };
  return {
    heads: rows.filter((r) => !isCompanion(r.id)).map(toCandidate),
    companions: rows.filter((r) => isCompanion(r.id)).map(toCandidate),
  };
}

/** Los avisos ya reclamados de estas citas: id → (motivo → primera vez). */
async function loadDone(db: RawDb, ids: string[]): Promise<Map<string, Map<string, Date>>> {
  const out = new Map<string, Map<string, Date>>();
  if (ids.length === 0) return out;
  const rows = await db.$queryRaw<Array<{ appointment_id: string; kind: string; at: Date }>>`
    SELECT "appointment_id", "kind", MIN("created_at") AS "at"
    FROM "barber_request_notices"
    WHERE "appointment_id" = ANY(${ids}::text[])
    GROUP BY 1, 2
  `;
  for (const r of rows) {
    const m = out.get(r.appointment_id) ?? new Map<string, Date>();
    m.set(r.kind, new Date(r.at));
    out.set(r.appointment_id, m);
  }
  return out;
}

/** Correos de los Dueños activos de la sede y de su matriz (+ respaldo). */
async function ownerEmails(db: RawDb, c: Candidate): Promise<string[]> {
  const ids = c.shop.parentId ? [c.barbershopId, c.shop.parentId] : [c.barbershopId];
  const owners = await db.$queryRaw<Array<{ email: string }>>`
    SELECT "email" FROM "barber_users"
    WHERE "barbershopId" = ANY(${ids}::text[]) AND "role"::text = 'OWNER' AND "isActive" = true
    ORDER BY ("barbershopId" = ${c.barbershopId}) DESC, "createdAt" ASC
    LIMIT 20
  `;
  return noticeRecipients(owners.map((o) => o.email), [c.shop.email, c.shop.rootEmail]);
}

/**
 * El WhatsApp del dueño de Notificaciones (sql/barber_pedidos_avisos.sql).
 * Sin esas columnas, o apagado: null (solo correo).
 */
async function ownerWhatsApp(db: RawDb, barbershopId: string): Promise<string | null> {
  try {
    const { orderNoticesReady } = await import("@/lib/barber/pedido-avisos");
    if (!(await orderNoticesReady(db))) return null;
    const rows = await db.$queryRaw<Array<{ w: boolean; p: string | null }>>`
      SELECT "orderNotifyWhatsapp" AS "w", "orderNotifyPhone" AS "p" FROM "barber_shops" WHERE "id" = ${barbershopId}
    `;
    return rows[0]?.w === true ? cleanNoticePhone(rows[0]?.p) : null;
  } catch {
    return null;
  }
}

// ── Reclamar y anotar ───────────────────────────────────────────────────

/**
 * Reclama un aviso: lo anota UNA vez y solo si la solicitud SIGUE pendiente
 * (revisión r1, m6). Entre leerla y mandar pudieron aceptarla, rechazarla o
 * marcar «Ya llegó»: en ese caso no se reclama y no sale nada. Para los avisos
 * al dueño además su hora tiene que seguir por llegar; para el del cliente,
 * ya tiene que haber pasado.
 */
async function claim(db: RawDb, c: Candidate, kind: RequestNoticeKind, channel: RequestNoticeChannel, status: RequestNoticeStatus = "SENDING", detail: string | null = null, now: Date = new Date()): Promise<boolean> {
  const timeOk =
    kind === "CLIENT_EXPIRED" ? Prisma.sql`a."startAt" < ${utcTs(now)}` : Prisma.sql`a."startAt" >= ${utcTs(now)}`;
  const rows = await db.$queryRaw<Array<{ appointment_id: string }>>`
    INSERT INTO "barber_request_notices" ("appointment_id", "kind", "channel", "barbershop_id", "status", "detail")
    SELECT a."id", ${kind}, ${channel}, a."barbershopId", ${status}, ${detail ? detail.slice(0, 500) : null}
    FROM "barber_appointments" a
    WHERE a."id" = ${c.id} AND a."barbershopId" = ${c.barbershopId} AND a."status"::text = 'PENDING' AND ${timeOk}
    ON CONFLICT ("appointment_id", "kind", "channel") DO NOTHING
    RETURNING "appointment_id"
  `;
  return rows.length === 1;
}

async function finish(db: RawDb, c: Candidate, kind: RequestNoticeKind, channel: RequestNoticeChannel, status: RequestNoticeStatus, detail: string | null): Promise<void> {
  await db.$executeRaw`
    UPDATE "barber_request_notices"
    SET "status" = ${status}, "detail" = ${detail ? detail.slice(0, 500) : null}, "updated_at" = now()
    WHERE "appointment_id" = ${c.id} AND "kind" = ${kind} AND "channel" = ${channel}
  `;
}

// ── La pasada ───────────────────────────────────────────────────────────

export interface RequestNoticeOutcome {
  appointmentId: string;
  kind: RequestNoticeKind;
  channel: RequestNoticeChannel;
  status: RequestNoticeStatus;
  detail: string | null;
}

export interface RequestNoticesResult {
  /** false = no se intentó nada (sin SQL o un error que se tragó). */
  ran: boolean;
  reason?: "sql_pendiente" | "error";
  outcomes: RequestNoticeOutcome[];
  /** Se acabó su tiempo: lo que faltó sigue en la pasada siguiente. */
  partial?: boolean;
}

async function sendOwnerNotice(
  d: RequestNoticeDeps,
  c: Candidate,
  kind: "OWNER_15M" | "OWNER_2H",
  now: Date,
  out: RequestNoticeOutcome[],
): Promise<void> {
  const notice = buildOwnerRequestNotice({
    kind,
    now,
    clientName: c.clientName,
    services: c.services,
    startAt: c.startAt,
    timezone: c.shop.timezone,
    shopName: c.shop.name,
    branchName: c.shop.branchName,
    panelUrl: `${d.siteUrl.replace(/\/+$/, "")}${REQUEST_NOTICE_PANEL_PATH}`,
  });

  // CORREO.
  if (await claim(d.db, c, kind, "EMAIL", "SENDING", null, now)) {
    let status: RequestNoticeStatus;
    let detail: string | null;
    try {
      const to = await ownerEmails(d.db, c);
      if (to.length === 0) {
        status = "SKIPPED";
        detail = "ningún dueño activo con correo";
      } else {
        let delivered = 0;
        for (const addr of to) {
          try {
            if ((await d.sendEmail({ to: addr, subject: notice.subject, html: notice.html, text: notice.text })).delivered) delivered++;
          } catch (e) {
            console.warn("[barber/solicitudes-avisos] un correo falló:", (e as Error)?.message ?? e);
          }
        }
        status = delivered > 0 ? "SENT" : "FAILED";
        detail = `${delivered} de ${to.length}`;
      }
    } catch (e) {
      status = "FAILED";
      detail = (e as Error)?.message ?? "error";
    }
    await finish(d.db, c, kind, "EMAIL", status, detail).catch(() => undefined);
    out.push({ appointmentId: c.id, kind, channel: "EMAIL", status, detail });
  }

  // WHATSAPP al dueño: solo si lo encendió en Notificaciones (nace apagado).
  const phone = await ownerWhatsApp(d.db, c.barbershopId);
  if (!phone) return;
  if (!(await claim(d.db, c, kind, "WHATSAPP", "SENDING", null, now))) return;
  let status: RequestNoticeStatus;
  let detail: string | null = null;
  try {
    if (!(await d.whatsappConnected(c.barbershopId))) {
      status = "SKIPPED";
      detail = "la sede no tiene WhatsApp conectado";
    } else if (!barberWaWindowOpen(await d.lastInboundAt(c.barbershopId, phone))) {
      status = "SKIPPED";
      detail = "fuera de la ventana de 24 h: haría falta una plantilla aprobada para el aviso al dueño";
    } else {
      const id = await d.enqueueText({ barbershopId: c.barbershopId, phone, body: notice.whatsapp, clientId: null, appointmentId: null });
      status = id ? "SENT" : "SKIPPED";
      detail = id ? "en cola" : "número inválido";
    }
  } catch (e) {
    status = "FAILED";
    detail = (e as Error)?.message ?? "error";
  }
  await finish(d.db, c, kind, "WHATSAPP", status, detail).catch(() => undefined);
  out.push({ appointmentId: c.id, kind, channel: "WHATSAPP", status, detail });
}

async function sendClientExpired(d: RequestNoticeDeps, c: Candidate, now: Date, out: RequestNoticeOutcome[]): Promise<void> {
  const phone = barberWaPhone(c.clientPhone ?? "");
  // Lo que se sabe sin reclamar nada. Se anota igual (SKIPPED) para que la
  // pasada siguiente no lo vuelva a pensar.
  let skip: string | null = null;
  if (!phone) skip = "sin teléfono";
  else if (!(await d.whatsappConnected(c.barbershopId))) skip = "la sede no tiene WhatsApp conectado";
  else if (!REQUEST_EXPIRED_TEMPLATE_ON && !barberWaWindowOpen(await d.lastInboundAt(c.barbershopId, phone), now)) {
    // Con la plantilla encendida, la cola la manda como plantilla fuera de la ventana.
    skip = "no escribió en las últimas 24 h: haría falta la plantilla «reserva vencida» (apagada)";
  }
  if (skip) {
    if (await claim(d.db, c, "CLIENT_EXPIRED", "WHATSAPP", "SKIPPED", skip, now)) {
      out.push({ appointmentId: c.id, kind: "CLIENT_EXPIRED", channel: "WHATSAPP", status: "SKIPPED", detail: skip });
    }
    return;
  }
  if (!(await claim(d.db, c, "CLIENT_EXPIRED", "WHATSAPP", "SENDING", null, now))) return;
  let status: RequestNoticeStatus;
  let detail: string | null;
  try {
    const body = clientExpiredText({
      shopName: c.shop.name,
      startAt: c.startAt,
      timezone: c.shop.timezone,
      url: rebookUrl(d.siteUrl, c.shop.slug),
    });
    const id = await d.enqueueText({
      barbershopId: c.barbershopId,
      phone: phone!,
      body,
      clientId: c.clientId,
      appointmentId: c.id,
      templateName: REQUEST_EXPIRED_ROW_MARK,
    });
    status = id ? "SENT" : "SKIPPED";
    // La fila de la cola: Solicitudes mira si de verdad salió (msg:<id>).
    detail = id ? `en cola · msg:${id}` : "número inválido";
  } catch (e) {
    status = "FAILED";
    detail = (e as Error)?.message ?? "error";
  }
  await finish(d.db, c, "CLIENT_EXPIRED", "WHATSAPP", status, detail).catch(() => undefined);
  out.push({ appointmentId: c.id, kind: "CLIENT_EXPIRED", channel: "WHATSAPP", status, detail });
}

/**
 * UNA pasada del cron: avisos al dueño y «elige otra hora» al cliente.
 * Idempotente por (cita, motivo, canal). NUNCA lanza.
 */
export async function runRequestNotices(
  opts: { now?: Date; budgetMs?: number } = {},
  over?: Partial<RequestNoticeDeps>,
): Promise<RequestNoticesResult> {
  try {
    const d = defaults(over);
    const now = opts.now ?? new Date();
    const deadline = Date.now() + (opts.budgetMs ?? REQUEST_NOTICES_BUDGET_MS);
    if (!(await requestNoticesReady(d.db))) return { ran: false, reason: "sql_pendiente", outcomes: [] };
    const { heads: candidates, companions } = await loadCandidates(d.db, now);
    const outcomes: RequestNoticeOutcome[] = [];
    // Los acompañantes de un grupo: se anotan como atendidos para que no
    // vuelvan a ocupar el cupo (el aviso es uno, por quien reservó).
    for (const c of companions) {
      const kinds: Array<[RequestNoticeKind, RequestNoticeChannel]> =
        c.startAt.getTime() < now.getTime() ? [["CLIENT_EXPIRED", "WHATSAPP"]] : [["OWNER_15M", "EMAIL"], ["OWNER_2H", "EMAIL"]];
      for (const [kind, channel] of kinds) {
        await claim(d.db, c, kind, channel, "SKIPPED", "acompañante de un grupo: el aviso va por quien reservó", now).catch(() => false);
      }
    }
    const done = await loadDone(d.db, candidates.map((c) => c.id));
    let partial = false;
    for (const c of candidates) {
      if (Date.now() > deadline) {
        partial = true;
        break;
      }
      try {
        const mine = done.get(c.id) ?? new Map<string, Date>();
        if (c.startAt.getTime() < now.getTime()) {
          if (shouldNotifyClientExpired({ startAt: c.startAt, now, done: mine })) await sendClientExpired(d, c, now, outcomes);
          continue;
        }
        const plan = planOwnerNotice({ createdAt: c.createdAt, startAt: c.startAt, now, done: mine });
        for (const s of plan.skip) {
          if (await claim(d.db, c, s.kind, "EMAIL", "SKIPPED", s.reason, now)) {
            outcomes.push({ appointmentId: c.id, kind: s.kind, channel: "EMAIL", status: "SKIPPED", detail: s.reason });
          }
        }
        if (plan.send) await sendOwnerNotice(d, c, plan.send, now, outcomes);
      } catch (e) {
        console.warn(`[barber/solicitudes-avisos] solicitud ${c.id}:`, (e as Error)?.message ?? e);
      }
    }
    return { ran: true, outcomes, ...(partial ? { partial: true } : {}) };
  } catch (e) {
    console.warn("[barber/solicitudes-avisos] la pasada falló:", (e as Error)?.message ?? e);
    return { ran: false, reason: "error", outcomes: [] };
  }
}

// ── ¿Al cliente de una vencida le llegó aviso? (Solicitudes) ────────────

/**
 * Lo que Solicitudes le dice al dueño en cada «Venció sin respuesta»
 * (revisión r1, M1): si al cliente le pedimos que eligiera otra hora o si le
 * tiene que escribir él.
 *   · sent     → el «elige otra hora» salió por WhatsApp.
 *   · sending  → está en la cola de esta pasada.
 *   · checking → venció hace poco y el cron (cada 5 min) aún no lo ve.
 *   · not_sent → no le llegó nada; `reason` dice por qué.
 */
export type ExpiredNoticeState = "sent" | "sending" | "checking" | "not_sent";
export type ExpiredNoticeReason = "no_window" | "no_whatsapp" | "no_phone" | "failed" | "too_old" | "no_sql" | null;
export interface ExpiredNoticeInfo {
  state: ExpiredNoticeState;
  reason: ExpiredNoticeReason;
}

function reasonOf(detail: string | null): ExpiredNoticeReason {
  const d = (detail ?? "").toLowerCase();
  if (d.includes("24 h") || d.includes("ventana")) return "no_window";
  if (d.includes("whatsapp conectado")) return "no_whatsapp";
  if (d.includes("teléfono") || d.includes("número inválido")) return "no_phone";
  return "failed";
}

/** Para las vencidas que se enseñan en Resueltas. Nunca lanza: ante la duda, «no le llegó». */
export async function expiredNoticeStates(
  rows: ReadonlyArray<{ id: string; startAt: Date }>,
  now: Date = new Date(),
  db: RawDb = prisma,
): Promise<Map<string, ExpiredNoticeInfo>> {
  const out = new Map<string, ExpiredNoticeInfo>();
  if (rows.length === 0) return out;
  const fallback = (r: { startAt: Date }, ready: boolean): ExpiredNoticeInfo =>
    !ready
      ? { state: "not_sent", reason: "no_sql" }
      : now.getTime() - r.startAt.getTime() > REQUEST_EXPIRED_NOTICE_MAX_MS
        ? { state: "not_sent", reason: "too_old" }
        : { state: "checking", reason: null };
  try {
    const ready = await requestNoticesReady(db);
    if (!ready) {
      for (const r of rows) out.set(r.id, fallback(r, false));
      return out;
    }
    const ids = rows.map((r) => r.id);
    const notes = await db.$queryRaw<Array<{ appointment_id: string; status: string; detail: string | null; msg_status: string | null }>>`
      SELECT n."appointment_id", n."status", n."detail", m."status"::text AS "msg_status"
      FROM "barber_request_notices" n
      LEFT JOIN "barber_messages" m
        ON m."id" = substring(n."detail" from 'msg:([A-Za-z0-9_-]+)') AND m."barbershopId" = n."barbershop_id"
      WHERE n."appointment_id" = ANY(${ids}::text[]) AND n."kind" = 'CLIENT_EXPIRED'
    `;
    const byId = new Map(notes.map((n) => [n.appointment_id, n]));
    for (const r of rows) {
      const n = byId.get(r.id);
      if (!n) {
        out.set(r.id, fallback(r, true));
      } else if (n.status === "SENT") {
        out.set(
          r.id,
          n.msg_status === "FAILED"
            ? { state: "not_sent", reason: "failed" }
            : n.msg_status === "PENDING"
              ? { state: "sending", reason: null }
              : { state: "sent", reason: null },
        );
      } else if (n.status === "SENDING") {
        out.set(r.id, { state: "sending", reason: null });
      } else {
        out.set(r.id, { state: "not_sent", reason: n.status === "FAILED" ? "failed" : reasonOf(n.detail) });
      }
    }
  } catch (e) {
    console.warn("[barber/solicitudes-avisos] estado de las vencidas:", (e as Error)?.message ?? e);
    for (const r of rows) if (!out.has(r.id)) out.set(r.id, { state: "not_sent", reason: "failed" });
  }
  return out;
}
