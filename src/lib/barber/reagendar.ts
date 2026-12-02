import "server-only";
import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import {
  advisoryLockKey,
  barberNowMinutes,
  barberTodayISO,
  barberTzLocalToUtc,
  getBarberTzParts,
  getFreeBarbersByTime,
  getOpenDays,
  getPublicSlots,
  minutesToHhMm,
  resolveBookingPolicy,
  type BarberSlotDTO,
} from "@/lib/barber/booking";
import { isBarberOverlapError, pendingReminderInvalidationWhere, reminderInvalidationData } from "@/lib/barber/agenda";
import { requestPortalReschedule } from "@/lib/barber/client-portal";
import { sincronizarCitaGoogleEnSegundoPlano } from "@/lib/barber/google-calendar";
import { readBarberCancelHours } from "@/lib/barber/cancelar-horas";
import type { BarberAppointmentStatus } from "@/lib/barber/types";
import { isBarberUnacceptedRequest } from "@/lib/barber/whatsapp-core";
import {
  appendRescheduleNote,
  canClientReschedule,
  isRescheduleRequestStatus,
  rescheduleModeFor,
  rescheduleNoteText,
  rescheduleTargetError,
  shortWhen,
  type RescheduleRequestStatus,
  type RescheduleTargetError,
} from "@/lib/barber/reagendar-core";

export * from "@/lib/barber/reagendar-core";

/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — REAGENDAR desde «Mi cuenta» (ws6-t4, 17-nov-2026).

   · Política AUTOMÁTICA: la cita se MUEVE ya. Mismo candado que la reserva
     pública (barbería + día NUEVO), los huecos se recalculan DENTRO de la
     transacción sin contar a la propia cita, y la constraint EXCLUDE de la
     agenda es la red de abajo. Se invalidan los recordatorios encolados (la
     cola vuelve a programar con la hora nueva) y queda una línea en la nota
     de la cita + un aviso «MOVED» en Solicitudes.
   · Política MANUAL: queda como SOLICITUD (barber_reschedule_requests): la
     cita sigue en su hora hasta que la barbería la acepte en Solicitudes; al
     aceptar se mueve con las mismas reglas (si el hueco ya se ocupó, se le
     dice al panel). Sin el SQL, se anota en la cita como hoy.
   · Regla de tiempo: la misma que cancelar (las horas de la barbería,
     0 por defecto; ws6-t3 1-dic).
   · Nada de WhatsApp al dueño: el aviso es el panel (Solicitudes y el
     «Solicitudes por atender» de Inicio).

   Pertenencia: id de la cita + barbershopId del slug + clientId de la cookie
   firmada, SIEMPRE dentro del WHERE.
   ═══════════════════════════════════════════════════════════════════════ */

type Db = Pick<Prisma.TransactionClient, "$queryRaw" | "$executeRaw">;

// ── ¿Ya se pegó el SQL? ─────────────────────────────────────────────────

const READY_KEY = Symbol.for("dalecontrol.barber.reagendar.ready");
const RECHECK_MS = 10 * 60 * 1000;

export async function rescheduleReady(opts: { force?: boolean } = {}): Promise<boolean> {
  const g = globalThis as Record<symbol, { ok: boolean; at: number } | undefined>;
  const m = g[READY_KEY];
  if (m?.ok) return true;
  if (m && !opts.force && Date.now() - m.at < RECHECK_MS) return false;
  let ok = false;
  try {
    const rows = await prisma.$queryRaw<Array<{ ok: boolean }>>`
      SELECT (to_regclass('public.barber_reschedule_requests') IS NOT NULL) AS "ok"
    `;
    ok = rows[0]?.ok === true;
  } catch {
    ok = false;
  }
  g[READY_KEY] = { ok, at: Date.now() };
  return ok;
}

/** Solo para pruebas. */
export function _reiniciarReagendar(): void {
  delete (globalThis as Record<symbol, unknown>)[READY_KEY];
}

// ── La cita del cliente ─────────────────────────────────────────────────

interface OwnAppointment {
  id: string;
  status: BarberAppointmentStatus;
  source: string;
  startAt: Date;
  endAt: Date;
  barberId: string | null;
  clientId: string | null;
  notes: string | null;
}

async function ownAppointment(args: { barbershopId: string; clientId: string; appointmentId: string }): Promise<OwnAppointment | null> {
  if (!args.barbershopId || !args.clientId || !args.appointmentId) return null;
  const a = await prisma.barberAppointment.findFirst({
    where: { id: args.appointmentId, barbershopId: args.barbershopId, clientId: args.clientId },
    select: { id: true, status: true, source: true, startAt: true, endAt: true, barberId: true, clientId: true, notes: true },
  });
  return a ? { ...a, status: a.status as BarberAppointmentStatus, source: String(a.source) } : null;
}

function durationOf(a: { startAt: Date; endAt: Date }): number {
  return Math.max(5, Math.round((a.endAt.getTime() - a.startAt.getTime()) / 60_000));
}

function localKey(date: Date, timezone: string): string {
  const p = getBarberTzParts(date, timezone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")} ${minutesToHhMm(p.hour * 60 + p.minute)}`;
}

// ── Horarios para elegir ────────────────────────────────────────────────

export type RescheduleOptionsResult =
  | {
      ok: true;
      days?: string[];
      slots?: BarberSlotDTO[];
      /** La cita es de quien reservó un GRUPO: los nombres de los demás, que se mueven con ella. */
      grupo?: string[];
      code?: undefined;
    }
  | {
      ok: false;
      code: "notFound" | "tooLate" | "badRequest" | "grupoManual";
      grupo?: string[];
      days?: undefined;
      slots?: undefined;
    };

/**
 * ¿La cita es la de quien reservó un grupo con acompañantes vivos? (ws6-t2,
 * vuelta 3, R2-4). Entonces «Mi cuenta» la mueve con TODO el grupo, con la
 * misma lógica que el bot (grupo-bot.ts). Import diferido: grupo-bot ya
 * importa de aquí. Si algo falla al leerlo, se sigue como cita sola.
 */
async function grupoDeLaCita(shopId: string, appointmentId: string) {
  try {
    const gb = await import("@/lib/barber/grupo-bot");
    const grupo = await gb.grupoParaMover(shopId, appointmentId);
    return grupo ? { gb, grupo, otros: grupo.items.slice(1).map((x) => x.name || "tu acompañante") } : null;
  } catch (err) {
    console.error(`[barber/reagendar] no se pudo leer el grupo de ${appointmentId}:`, err);
    return null;
  }
}

/**
 * Días con lugar (modo «dias») u horas libres de un día (modo «horas») para
 * mover ESTA cita: misma duración, mismo barbero (o cualquiera si no tenía),
 * y la propia cita NO cuenta como ocupada (moverla 15 min es válido).
 */
export async function getRescheduleOptions(args: {
  shop: { id: string; timezone: string };
  clientId: string;
  appointmentId: string;
  mode: "dias" | "horas";
  dateISO?: string | null;
  now?: Date;
}): Promise<RescheduleOptionsResult> {
  const now = args.now ?? new Date();
  const appt = await ownAppointment({ barbershopId: args.shop.id, clientId: args.clientId, appointmentId: args.appointmentId });
  if (!appt) return { ok: false, code: "notFound" };
  if (!canClientReschedule(appt.status, appt.startAt, now, await readBarberCancelHours(args.shop.id))) {
    return { ok: false, code: "tooLate" };
  }
  const durationMin = durationOf(appt);
  const todayISO = barberTodayISO(args.shop.timezone, now);
  // Grupo (vuelta 3, R2-4): solo días y horas donde caben TODOS.
  const g = await grupoDeLaCita(args.shop.id, appt.id);
  if (g) {
    if (!(await g.gb.puedeMoverGrupo(args.shop.id, g.grupo))) return { ok: false, code: "grupoManual", grupo: g.otros };
    if (args.mode === "dias") {
      return { ok: true, days: await g.gb.diasParaGrupo({ shop: args.shop, grupo: g.grupo, fromISO: todayISO, now }), grupo: g.otros };
    }
    const fecha = typeof args.dateISO === "string" ? args.dateISO : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || fecha < todayISO) return { ok: false, code: "badRequest" };
    const horas = await g.gb.horasParaGrupo({ shop: args.shop, grupo: g.grupo, dateISO: fecha, now });
    return { ok: true, slots: Array.from(horas.keys()).map((time) => ({ time, available: 1 })), grupo: g.otros };
  }
  if (args.mode === "dias") {
    const days = await getOpenDays({
      shop: args.shop,
      fromISO: todayISO,
      days: 28,
      durationMin,
      barberId: appt.barberId,
      now,
      excludeAppointmentId: appt.id,
    });
    return { ok: true, days };
  }
  const dateISO = typeof args.dateISO === "string" ? args.dateISO : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO) || dateISO < todayISO) return { ok: false, code: "badRequest" };
  const current = localKey(appt.startAt, args.shop.timezone);
  const slots = (
    await getPublicSlots({
      shop: args.shop,
      dateISO,
      durationMin,
      barberId: appt.barberId,
      now,
      excludeAppointmentId: appt.id,
    })
  ).filter((s) => `${dateISO} ${s.time}` !== current);
  return { ok: true, slots };
}

// ── Mover (dentro de su candado) ────────────────────────────────────────

/**
 * Mueve la cita al día y hora nuevos si el hueco sigue libre. Candado por
 * (barbería, día NUEVO) — el MISMO que la reserva pública y el bot —, huecos
 * recalculados dentro de la transacción sin contar a la propia cita, y el
 * UPDATE condicionado a que la cita siga viva y EN SU HORA DE ANTES (si
 * alguien la movió en medio, no se pisa: `stale`).
 */
async function moveAppointment(args: {
  shop: { id: string; timezone: string };
  appt: OwnAppointment;
  dateISO: string;
  time: string;
  /**
   * La nota nueva a partir de la nota ACTUAL (leída dentro del candado: nunca
   * se pisa lo que el personal acaba de escribir). Sin ella, la nota no se toca.
   */
  note?: (currentNotes: string | null) => string;
  now: Date;
  /** Dentro de la misma transacción (marcar la solicitud, anotar el aviso). */
  after?: (tx: Prisma.TransactionClient, moved: { startAt: Date; endAt: Date; barberId: string }) => Promise<void>;
}): Promise<
  // Los dos campos en las dos formas: con strict:false TypeScript no estrecha por `moved`.
  { moved: true; startAt: Date; reason?: undefined } | { moved: false; reason: "taken" | "stale"; startAt?: undefined }
> {
  const { shop, appt, dateISO, time, now } = args;
  const minute = parseInt(time.slice(0, 2), 10) * 60 + parseInt(time.slice(3, 5), 10);
  const startAt = barberTzLocalToUtc(dateISO, Math.floor(minute / 60), minute % 60, shop.timezone);
  const durationMin = durationOf(appt);
  const endAt = new Date(startAt.getTime() + durationMin * 60_000);
  const [lockA, lockB] = advisoryLockKey(`barber:booking:${shop.id}:${dateISO}`);
  try {
    const r = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${Math.trunc(lockA)}, ${Math.trunc(lockB)})`);
        const free = await getFreeBarbersByTime({
          shop,
          dateISO,
          durationMin,
          barberId: appt.barberId,
          now,
          db: tx,
          excludeAppointmentId: appt.id,
        });
        const candidates = free.get(time) ?? [];
        if (candidates.length === 0) return { moved: false as const, reason: "taken" as const };
        const barberId = appt.barberId && candidates.includes(appt.barberId) ? appt.barberId : candidates[0];
        const current = args.note
          ? await tx.barberAppointment.findFirst({
              where: { id: appt.id, barbershopId: shop.id },
              select: { notes: true },
            })
          : null;
        const res = await tx.barberAppointment.updateMany({
          where: {
            id: appt.id,
            barbershopId: shop.id,
            status: { in: ["PENDING", "CONFIRMED"] },
            startAt: appt.startAt,
          },
          data: {
            startAt,
            endAt,
            barberId,
            ...(args.note ? { notes: args.note(current?.notes ?? null) } : {}),
          },
        });
        if (res.count === 0) return { moved: false as const, reason: "stale" as const };
        // Los recordatorios ya encolados apuntaban a la hora vieja; la cola
        // programa uno nuevo con la hora de ahora.
        await tx.barberMessage.updateMany({
          where: pendingReminderInvalidationWhere(shop.id, appt.id),
          data: reminderInvalidationData("MOVED"),
        });
        if (args.after) await args.after(tx, { startAt, endAt, barberId });
        return { moved: true as const, startAt };
      },
      { maxWait: 10_000, timeout: 15_000 },
    );
    // Google Calendar del barbero (idea 14): la cita movida (desde «Mi cuenta»
    // o al aceptar la solicitud) cambia de hora en su calendario. Nunca lanza.
    if (r.moved) await sincronizarCitaGoogleEnSegundoPlano(shop.id, appt.id);
    return r;
  } catch (err) {
    // La red de abajo: la constraint EXCLUDE de la agenda (23P01).
    if (isBarberOverlapError(err)) return { moved: false, reason: "taken" };
    throw err;
  }
}

// ── Desde «Mi cuenta» ───────────────────────────────────────────────────

export type PortalRescheduleResult =
  | { ok: true; mode: "moved" | "requested" | "noted"; startAt: string; code?: undefined }
  | {
      ok: false;
      // grupoTaken: a esa hora ya no caben todos los del grupo; grupoManual: el
      // grupo ya aceptado y la barbería aprueba a mano (vuelta 3, R2-4).
      code: "notFound" | "tooLate" | "badStatus" | "taken" | "grupoTaken" | "grupoManual" | RescheduleTargetError;
      mode?: undefined;
      startAt?: undefined;
    };

export function isPortalRescheduleError(r: PortalRescheduleResult): r is Extract<PortalRescheduleResult, { ok: false }> {
  return r.ok === false;
}

/**
 * El cliente eligió otro horario. Ver el encabezado: se mueve (automática)
 * o queda como solicitud (manual).
 */
export async function rescheduleFromPortal(args: {
  shop: { id: string; timezone: string; locale?: string | null };
  clientId: string;
  appointmentId: string;
  dateISO: unknown;
  time: unknown;
  now?: Date;
}): Promise<PortalRescheduleResult> {
  const now = args.now ?? new Date();
  const { shop } = args;
  const appt = await ownAppointment({ barbershopId: shop.id, clientId: args.clientId, appointmentId: args.appointmentId });
  if (!appt) return { ok: false, code: "notFound" };
  if (appt.status !== "PENDING" && appt.status !== "CONFIRMED") return { ok: false, code: "badStatus" };
  if (!canClientReschedule(appt.status, appt.startAt, now, await readBarberCancelHours(shop.id))) {
    return { ok: false, code: "tooLate" };
  }

  const targetError = rescheduleTargetError({
    dateISO: args.dateISO,
    time: args.time,
    todayISO: barberTodayISO(shop.timezone, now),
    nowMinutes: barberNowMinutes(shop.timezone, now),
    current: localKey(appt.startAt, shop.timezone),
  });
  if (targetError) return { ok: false, code: targetError };
  const dateISO = args.dateISO as string;
  const time = args.time as string;

  // Quien reservó un GRUPO: se mueve con todos o con nadie (vuelta 3, R2-4).
  const g = await grupoDeLaCita(shop.id, appt.id);
  if (g) {
    const r = await g.gb.moverGrupo({ shop, grupo: g.grupo, dateISO, time, now, origen: "portal" });
    if (r.ok === true) return { ok: true, mode: "moved", startAt: r.people[0].startAt.toISOString() };
    if (r.code === "aprobacion") return { ok: false, code: "grupoManual" };
    if (r.code === "same") return { ok: false, code: "same" };
    if (r.code === "taken") return { ok: false, code: "grupoTaken" };
    return { ok: false, code: "badStatus" };
  }

  const minute = parseInt(time.slice(0, 2), 10) * 60 + parseInt(time.slice(3, 5), 10);
  const toStartAt = barberTzLocalToUtc(dateISO, Math.floor(minute / 60), minute % 60, shop.timezone);
  const toEndAt = new Date(toStartAt.getTime() + durationOf(appt) * 60_000);
  const fromText = shortWhen(appt.startAt, shop.timezone);
  const toText = shortWhen(toStartAt, shop.timezone);
  const ready = await rescheduleReady();
  // Una solicitud de reserva que la barbería TODAVÍA no acepta (web o bot,
  // pendiente) se mueve sin más: sigue siendo una solicitud por aprobar, ahora
  // con la hora nueva. Ponerle otra solicitud encima serían dos cosas que
  // aprobar para la misma cita.
  const mode = isBarberUnacceptedRequest(appt)
    ? "move"
    : rescheduleModeFor(await resolveBookingPolicy(shop.id));

  if (mode === "move") {
    const r = await moveAppointment({
      shop,
      appt,
      dateISO,
      time,
      now,
      note: (notes) => appendRescheduleNote(notes, rescheduleNoteText("moved", fromText, toText), now),
      after: ready
        ? async (tx, moved) => {
            // El aviso para el panel (Solicitudes → «Cambios de horario»). Una
            // solicitud vieja de la misma cita ya no aplica.
            await cancelPendingFor(tx, shop.id, appt.id);
            await insertRequest(tx, {
              barbershopId: shop.id,
              appointmentId: appt.id,
              clientId: appt.clientId,
              fromStartAt: appt.startAt,
              toStartAt: moved.startAt,
              toEndAt: moved.endAt,
              barberId: moved.barberId,
              status: "MOVED",
            });
          }
        : undefined,
    });
    if (!r.moved) return { ok: false, code: r.reason === "taken" ? "taken" : "badStatus" };
    return { ok: true, mode: "moved", startAt: r.startAt.toISOString() };
  }

  // ── Política manual: queda como solicitud ─────────────────────────────
  // Se comprueba que el hueco esté libre AHORA (para no pedir algo que ya
  // está ocupado); la decisión final es al aceptar.
  const free = await getFreeBarbersByTime({
    shop,
    dateISO,
    durationMin: durationOf(appt),
    barberId: appt.barberId,
    now,
    excludeAppointmentId: appt.id,
  });
  if ((free.get(time) ?? []).length === 0) return { ok: false, code: "taken" };

  if (!ready) {
    // Sin el SQL: como hoy, una nota en la cita con lo que pidió.
    const r = await requestPortalReschedule({
      barbershopId: shop.id,
      clientId: args.clientId,
      appointmentId: appt.id,
      message: `quiere cambiar al ${toText}`,
      now,
    });
    if (r.ok === false) return { ok: false, code: "badStatus" };
    return { ok: true, mode: "noted", startAt: toStartAt.toISOString() };
  }

  await prisma.$transaction(async (tx) => {
    await cancelPendingFor(tx, shop.id, appt.id);
    await insertRequest(tx, {
      barbershopId: shop.id,
      appointmentId: appt.id,
      clientId: appt.clientId,
      fromStartAt: appt.startAt,
      toStartAt,
      toEndAt,
      barberId: appt.barberId,
      status: "PENDING",
    });
    // La nota: el personal lo ve también en la agenda. Solo si sigue igual.
    await tx.barberAppointment.updateMany({
      where: { id: appt.id, barbershopId: shop.id, notes: appt.notes },
      data: { notes: appendRescheduleNote(appt.notes, rescheduleNoteText("requested", fromText, toText), now) },
    });
  });
  return { ok: true, mode: "requested", startAt: toStartAt.toISOString() };
}

async function cancelPendingFor(db: Db, barbershopId: string, appointmentId: string): Promise<void> {
  await db.$executeRaw`
    UPDATE "barber_reschedule_requests" SET "status" = 'CANCELLED', "resolvedAt" = now()
    WHERE "barbershopId" = ${barbershopId} AND "appointmentId" = ${appointmentId} AND "status" = 'PENDING'
  `;
}

async function insertRequest(
  db: Db,
  r: {
    barbershopId: string;
    appointmentId: string;
    clientId: string | null;
    fromStartAt: Date;
    toStartAt: Date;
    toEndAt: Date;
    barberId: string | null;
    status: RescheduleRequestStatus;
  },
): Promise<void> {
  await db.$executeRaw`
    INSERT INTO "barber_reschedule_requests"
      ("id", "barbershopId", "appointmentId", "clientId", "fromStartAt", "toStartAt", "toEndAt", "barberId", "status",
       "resolvedAt")
    VALUES
      (${randomUUID()}, ${r.barbershopId}, ${r.appointmentId}, ${r.clientId}, ${r.fromStartAt}, ${r.toStartAt},
       ${r.toEndAt}, ${r.barberId}, ${r.status}, ${r.status === "PENDING" ? null : new Date()})
  `;
}

/** Solicitudes de cambio VIVAS de unas citas (para «Mi cuenta»). Sin el SQL, vacío. */
export async function pendingReschedulesFor(barbershopId: string, appointmentIds: string[]): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (!barbershopId || appointmentIds.length === 0 || !(await rescheduleReady())) return out;
  const rows = await prisma.$queryRaw<Array<{ appointmentId: string; toStartAt: Date }>>`
    SELECT "appointmentId", "toStartAt" FROM "barber_reschedule_requests"
    WHERE "barbershopId" = ${barbershopId} AND "status" = 'PENDING'
      AND "appointmentId" = ANY(${appointmentIds}::text[])
  `;
  for (const r of rows) out.set(r.appointmentId, r.toStartAt);
  return out;
}

// ── El panel (Solicitudes) ──────────────────────────────────────────────

export interface RescheduleRequestDTO {
  id: string;
  appointmentId: string;
  branchLabel: string;
  clientName: string;
  clientPhone: string;
  barberName: string | null;
  services: string[];
  fromStartAt: string;
  toStartAt: string;
  status: RescheduleRequestStatus;
  createdAt: string;
}

/**
 * Cambios de horario para el panel: los PENDIENTES (por aprobar) y los
 * recientes (movidos por el cliente, aceptados, rechazados) de 7 días.
 * Sedes SIEMPRE de getAccessibleBranchIds; vacía = vacío.
 */
export async function listRescheduleRequests(args: {
  barbershopIds: string[];
  now?: Date;
}): Promise<{ ready: boolean; pending: RescheduleRequestDTO[]; recent: RescheduleRequestDTO[] }> {
  const now = args.now ?? new Date();
  if (args.barbershopIds.length === 0) return { ready: true, pending: [], recent: [] };
  if (!(await rescheduleReady())) return { ready: false, pending: [], recent: [] };
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      appointmentId: string;
      barbershopId: string;
      fromStartAt: Date;
      toStartAt: Date;
      status: string;
      createdAt: Date;
    }>
  >`
    SELECT "id", "appointmentId", "barbershopId", "fromStartAt", "toStartAt", "status", "createdAt"
    FROM "barber_reschedule_requests"
    WHERE "barbershopId" = ANY(${args.barbershopIds}::text[])
      AND ("status" = 'PENDING' OR "createdAt" >= ${new Date(now.getTime() - 7 * 86_400_000)})
    ORDER BY "createdAt" DESC
    LIMIT 120
  `;
  if (rows.length === 0) return { ready: true, pending: [], recent: [] };
  const appts = await prisma.barberAppointment.findMany({
    where: { id: { in: rows.map((r) => r.appointmentId) }, barbershopId: { in: args.barbershopIds } },
    select: {
      id: true,
      clientName: true,
      clientPhone: true,
      barbershop: { select: { name: true, branchName: true } },
      barber: { select: { name: true, nickname: true } },
      client: { select: { name: true } },
      services: { select: { service: { select: { name: true } } } },
    },
  });
  const byId = new Map(appts.map((a) => [a.id, a]));
  const dtos: RescheduleRequestDTO[] = [];
  for (const r of rows) {
    const a = byId.get(r.appointmentId);
    if (!a) continue;
    dtos.push({
      id: r.id,
      appointmentId: r.appointmentId,
      branchLabel: a.barbershop.branchName || a.barbershop.name,
      clientName: a.client?.name || a.clientName || "Sin nombre",
      clientPhone: a.clientPhone ?? "",
      barberName: a.barber ? a.barber.nickname || a.barber.name : null,
      services: a.services.map((s) => s.service.name),
      fromStartAt: r.fromStartAt.toISOString(),
      toStartAt: r.toStartAt.toISOString(),
      status: isRescheduleRequestStatus(r.status) ? r.status : "CANCELLED",
      createdAt: r.createdAt.toISOString(),
    });
  }
  return {
    ready: true,
    pending: dtos.filter((d) => d.status === "PENDING").sort((a, b) => a.toStartAt.localeCompare(b.toStartAt)),
    recent: dtos.filter((d) => d.status !== "PENDING"),
  };
}

/** Cuántas solicitudes de cambio esperan respuesta (para el aviso de Inicio). Nunca lanza. */
export async function countPendingReschedules(barbershopIds: string[], now: Date = new Date()): Promise<number> {
  if (barbershopIds.length === 0) return 0;
  try {
    if (!(await rescheduleReady())) return 0;
    const rows = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS "n" FROM "barber_reschedule_requests"
      WHERE "barbershopId" = ANY(${barbershopIds}::text[]) AND "status" = 'PENDING' AND "toStartAt" >= ${now}
    `;
    return Number(rows[0]?.n ?? 0);
  } catch {
    return 0;
  }
}

export type RescheduleResolveResult =
  | { ok: true; status: "ACCEPTED" | "REJECTED"; code?: undefined }
  | { ok: false; code: "notFound" | "badStatus" | "taken" | "stale" | "past"; status?: undefined };

export function isRescheduleResolveError(r: RescheduleResolveResult): r is Extract<RescheduleResolveResult, { ok: false }> {
  return r.ok === false;
}

/**
 * Aceptar o rechazar un cambio de horario (requests.manage). Aceptar MUEVE
 * la cita con las mismas reglas que el cliente en automático; si el hueco ya
 * se ocupó → `taken` (la solicitud sigue pendiente para que la rechacen o le
 * llamen). Si la cita cambió por otro lado (cancelada, movida desde la
 * agenda) → `stale` y la solicitud se cierra.
 */
export async function resolveRescheduleRequest(args: {
  barbershopIds: string[];
  id: string;
  action: "aceptar" | "rechazar";
  userId: string;
  now?: Date;
}): Promise<RescheduleResolveResult> {
  const now = args.now ?? new Date();
  if (args.barbershopIds.length === 0 || !args.id) return { ok: false, code: "notFound" };
  if (!(await rescheduleReady())) return { ok: false, code: "notFound" };
  const rows = await prisma.$queryRaw<
    Array<{ id: string; barbershopId: string; appointmentId: string; fromStartAt: Date; toStartAt: Date; status: string }>
  >`
    SELECT "id", "barbershopId", "appointmentId", "fromStartAt", "toStartAt", "status"
    FROM "barber_reschedule_requests"
    WHERE "id" = ${args.id} AND "barbershopId" = ANY(${args.barbershopIds}::text[])
    LIMIT 1
  `;
  const req = rows[0];
  if (!req) return { ok: false, code: "notFound" };
  if (req.status !== "PENDING") return { ok: false, code: "badStatus" };

  const close = async (status: RescheduleRequestStatus) =>
    prisma.$executeRaw`
      UPDATE "barber_reschedule_requests"
      SET "status" = ${status}, "resolvedAt" = now(), "resolvedByUserId" = ${args.userId}
      WHERE "id" = ${req.id} AND "barbershopId" = ${req.barbershopId} AND "status" = 'PENDING'
    `;

  if (args.action === "rechazar") {
    const n = await close("REJECTED");
    return n > 0 ? { ok: true, status: "REJECTED" } : { ok: false, code: "badStatus" };
  }

  const shop = await prisma.barbershop.findUnique({ where: { id: req.barbershopId }, select: { id: true, timezone: true } });
  const appt = await prisma.barberAppointment.findFirst({
    where: { id: req.appointmentId, barbershopId: req.barbershopId },
    select: { id: true, status: true, source: true, startAt: true, endAt: true, barberId: true, clientId: true, notes: true },
  });
  if (!shop || !appt) return { ok: false, code: "notFound" };
  const alive = appt.status === "PENDING" || appt.status === "CONFIRMED";
  if (!alive || appt.startAt.getTime() !== req.fromStartAt.getTime()) {
    await close("CANCELLED");
    return { ok: false, code: "stale" };
  }
  if (req.toStartAt.getTime() <= now.getTime()) return { ok: false, code: "past" };

  const [dateISO, time] = localKey(req.toStartAt, shop.timezone).split(" ");
  const r = await moveAppointment({
    shop,
    appt: { ...appt, status: appt.status as BarberAppointmentStatus, source: String(appt.source) },
    dateISO,
    time,
    now,
    after: async (tx) => {
      await tx.$executeRaw`
        UPDATE "barber_reschedule_requests"
        SET "status" = 'ACCEPTED', "resolvedAt" = now(), "resolvedByUserId" = ${args.userId}
        WHERE "id" = ${req.id} AND "barbershopId" = ${req.barbershopId} AND "status" = 'PENDING'
      `;
    },
  });
  if (!r.moved) {
    if (r.reason === "stale") {
      await close("CANCELLED");
      return { ok: false, code: "stale" };
    }
    return { ok: false, code: "taken" };
  }
  return { ok: true, status: "ACCEPTED" };
}
