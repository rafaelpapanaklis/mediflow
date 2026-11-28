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
 *      fuera de ella haría falta una plantilla de utilidad que hoy no existe:
 *      no sale y queda SKIPPED con el porqué.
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
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/email";
import { SITE_URL } from "@/lib/seo";
import { cleanNoticePhone, noticeRecipients } from "@/lib/barber/pedido-avisos-core";
import { gruposDeCitas, indicePorCita } from "@/lib/barber/grupo";
import { barberiaTieneWhatsApp } from "@/lib/barber/wa-conectado";
import { BARBER_REQUEST_SOURCES, barberWaWindowOpen } from "@/lib/barber/whatsapp-core";
import { barberWaPhone } from "@/lib/barber/telefono-wa";
import {
  REQUEST_EXPIRED_NOTICE_MAX_MS,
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
        return enqueueBarberMessage({ ...a, templateName: null });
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

async function loadCandidates(now: Date): Promise<Candidate[]> {
  const rows = await prisma.barberAppointment.findMany({
    where: {
      status: "PENDING",
      source: { in: [...BARBER_REQUEST_SOURCES] },
      barbershop: { isActive: true },
      OR: [
        // Vencidas hace poco: el aviso al cliente.
        { startAt: { gte: new Date(now.getTime() - REQUEST_EXPIRED_NOTICE_MAX_MS), lt: now } },
        // Por llegar y con 15 min sin contestar: los avisos al dueño.
        { startAt: { gte: now }, createdAt: { lte: new Date(now.getTime() - REQUEST_UNANSWERED_MS) } },
      ],
    },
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
    orderBy: { startAt: "asc" },
    take: MAX_PER_PASS,
  });
  if (rows.length === 0) return [];

  // Reserva en grupo: los acompañantes no son solicitudes sueltas (igual que
  // en la pestaña): el aviso es UNO, por quien reservó.
  const shopIds = Array.from(new Set(rows.map((r) => r.barbershopId)));
  const porCita = indicePorCita(await gruposDeCitas(prisma, shopIds, rows.map((r) => r.id)).catch(() => new Map()));
  return rows
    .filter((r) => {
      const g = porCita.get(r.id);
      return !g || g.items[0]?.appointmentId === r.id;
    })
    .map((r) => ({
      id: r.id,
      barbershopId: r.barbershopId,
      clientId: r.clientId,
      clientName: r.clientName ?? "",
      clientPhone: r.clientPhone,
      startAt: r.startAt,
      createdAt: r.createdAt,
      services: r.services.map((s) => s.service.name),
      shop: {
        name: r.barbershop.name,
        branchName: r.barbershop.branchName,
        slug: r.barbershop.slug,
        timezone: r.barbershop.timezone,
        parentId: r.barbershop.parentId,
        email: r.barbershop.email,
        rootEmail: r.barbershop.parent?.email ?? null,
      },
    }));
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

async function claim(db: RawDb, c: Candidate, kind: RequestNoticeKind, channel: RequestNoticeChannel, status: RequestNoticeStatus = "SENDING", detail: string | null = null): Promise<boolean> {
  const rows = await db.$queryRaw<Array<{ appointment_id: string }>>`
    INSERT INTO "barber_request_notices" ("appointment_id", "kind", "channel", "barbershop_id", "status", "detail")
    VALUES (${c.id}, ${kind}, ${channel}, ${c.barbershopId}, ${status}, ${detail ? detail.slice(0, 500) : null})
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
}

async function sendOwnerNotice(
  d: RequestNoticeDeps,
  c: Candidate,
  kind: "OWNER_15M" | "OWNER_2H",
  out: RequestNoticeOutcome[],
): Promise<void> {
  const notice = buildOwnerRequestNotice({
    kind,
    clientName: c.clientName,
    services: c.services,
    startAt: c.startAt,
    timezone: c.shop.timezone,
    shopName: c.shop.name,
    branchName: c.shop.branchName,
    panelUrl: `${d.siteUrl.replace(/\/+$/, "")}${REQUEST_NOTICE_PANEL_PATH}`,
  });

  // CORREO.
  if (await claim(d.db, c, kind, "EMAIL")) {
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
  if (!(await claim(d.db, c, kind, "WHATSAPP"))) return;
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
  else if (!barberWaWindowOpen(await d.lastInboundAt(c.barbershopId, phone), now)) {
    skip = "fuera de la ventana de 24 h: haría falta una plantilla aprobada («reserva vencida»)";
  }
  if (skip) {
    if (await claim(d.db, c, "CLIENT_EXPIRED", "WHATSAPP", "SKIPPED", skip)) {
      out.push({ appointmentId: c.id, kind: "CLIENT_EXPIRED", channel: "WHATSAPP", status: "SKIPPED", detail: skip });
    }
    return;
  }
  if (!(await claim(d.db, c, "CLIENT_EXPIRED", "WHATSAPP"))) return;
  let status: RequestNoticeStatus;
  let detail: string | null;
  try {
    const body = clientExpiredText({
      shopName: c.shop.name,
      startAt: c.startAt,
      timezone: c.shop.timezone,
      url: rebookUrl(d.siteUrl, c.shop.slug),
    });
    const id = await d.enqueueText({ barbershopId: c.barbershopId, phone: phone!, body, clientId: c.clientId, appointmentId: c.id });
    status = id ? "SENT" : "SKIPPED";
    detail = id ? "en cola" : "número inválido";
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
export async function runRequestNotices(opts: { now?: Date } = {}, over?: Partial<RequestNoticeDeps>): Promise<RequestNoticesResult> {
  try {
    const d = defaults(over);
    const now = opts.now ?? new Date();
    if (!(await requestNoticesReady(d.db))) return { ran: false, reason: "sql_pendiente", outcomes: [] };
    const candidates = await loadCandidates(now);
    const done = await loadDone(d.db, candidates.map((c) => c.id));
    const outcomes: RequestNoticeOutcome[] = [];
    for (const c of candidates) {
      try {
        const mine = done.get(c.id) ?? new Map<string, Date>();
        if (c.startAt.getTime() < now.getTime()) {
          if (shouldNotifyClientExpired({ startAt: c.startAt, now, done: mine })) await sendClientExpired(d, c, now, outcomes);
          continue;
        }
        const plan = planOwnerNotice({ createdAt: c.createdAt, startAt: c.startAt, now, done: mine });
        for (const s of plan.skip) {
          if (await claim(d.db, c, s.kind, "EMAIL", "SKIPPED", s.reason)) {
            outcomes.push({ appointmentId: c.id, kind: s.kind, channel: "EMAIL", status: "SKIPPED", detail: s.reason });
          }
        }
        if (plan.send) await sendOwnerNotice(d, c, plan.send, outcomes);
      } catch (e) {
        console.warn(`[barber/solicitudes-avisos] solicitud ${c.id}:`, (e as Error)?.message ?? e);
      }
    }
    return { ran: true, outcomes };
  } catch (e) {
    console.warn("[barber/solicitudes-avisos] la pasada falló:", (e as Error)?.message ?? e);
    return { ran: false, reason: "error", outcomes: [] };
  }
}
