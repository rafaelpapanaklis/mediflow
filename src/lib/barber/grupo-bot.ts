import "server-only";
import { randomUUID } from "crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  advisoryLockKey,
  barberoLibreEntre,
  barberTzLocalToUtc,
  getBarberTzParts,
  getFreeBarbersByTime,
  getOpenDays,
  getPublicSlots,
  minutesToHhMm,
  resolveBookingPolicy,
} from "@/lib/barber/booking";
import { isBarberOverlapError, pendingReminderInvalidationWhere, reminderInvalidationData } from "@/lib/barber/agenda";
import { cancelarAcompanantes, crearGrupoTx, grupoDeCita, gruposReady } from "@/lib/barber/grupo";
import { duracionesDelGrupo, horariosEnFila, type DuracionPersona, type ModoGrupo } from "@/lib/barber/grupo-core";
import { cargarAjustes } from "@/lib/barber/precio-barbero";
import { duracionPorBarbero, precioConBarbero, type AjustesPorBarbero } from "@/lib/barber/precio-barbero-core";
import { sincronizarCitaGoogleEnSegundoPlano } from "@/lib/barber/google-calendar";
import { appendRescheduleNote, rescheduleModeFor, rescheduleNoteText, shortWhen } from "@/lib/barber/reagendar-core";
import { rescheduleReady } from "@/lib/barber/reagendar";
import { isBarberUnacceptedRequest } from "@/lib/barber/whatsapp-core";
import { sumMoneyBy } from "@/lib/barber/money";

/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — GRUPOS DESDE EL BOT (ws6-t2, vuelta 2, 1-dic-2026).

   Lo que la reserva en grupo de la página no necesita y el chat sí:

   · AGREGAR acompañantes a la cita que quien escribe YA tiene a esa hora (el
     caso real de Fénix: se agendó solo y luego pidió el lugar del otro). Antes
     createPublicBooking lo veía como doble envío y el acompañante se quedaba
     sin lugar sin que nadie lo supiera (revisión ws6-t3, hallazgo 3).
   · MOVER el grupo entero: «cámbiame la cita» movía solo la de quien reservó
     y dejaba a los demás a la hora vieja (hallazgo 4). Ni «Mi cuenta» ni el
     panel mueven grupos; aquí se mueven TODAS, midiendo que quepan todas,
     con el mismo candado (barbería + día nuevo) y las mismas reglas de
     «juntos» / «seguidas» que la reserva en grupo.

   Tenant: TODA consulta lleva el barbershopId del webhook (env.shop.id), y la
   cita se busca además por el teléfono que escribe.
   ═══════════════════════════════════════════════════════════════════════ */

type Db = typeof prisma | Prisma.TransactionClient;
const VIVAS = ["PENDING", "CONFIRMED"] as const;

function hhmmToUtc(dateISO: string, time: string, timezone: string): Date {
  const minute = parseInt(time.slice(0, 2), 10) * 60 + parseInt(time.slice(3, 5), 10);
  return barberTzLocalToUtc(dateISO, Math.floor(minute / 60), minute % 60, timezone);
}

function localDayTime(date: Date, timezone: string): { dateISO: string; time: string } {
  const p = getBarberTzParts(date, timezone);
  return {
    dateISO: `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`,
    time: minutesToHhMm(p.hour * 60 + p.minute),
  };
}

function minutos(a: { startAt: Date; endAt: Date }): number {
  return Math.max(5, Math.round((a.endAt.getTime() - a.startAt.getTime()) / 60_000));
}

async function nombresDeBarberos(db: Db, shopId: string, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unicos = Array.from(new Set(ids.filter(Boolean)));
  if (unicos.length === 0) return out;
  const rows = await db.barber.findMany({
    where: { id: { in: unicos }, barbershopId: shopId },
    select: { id: true, name: true, nickname: true },
  });
  for (const b of rows) out.set(b.id, b.nickname || b.name);
  return out;
}

/* ── 1. La cita que ya tiene quien escribe ──────────────────────────── */

export interface CitaPropia {
  id: string;
  startAt: Date;
  endAt: Date;
  barberId: string | null;
  barberName: string | null;
  status: "PENDING" | "CONFIRMED";
  clientName: string | null;
}

/** La cita VIVA de este teléfono en esta barbería que empieza justo ese día a esa hora (o null). */
export async function citaPropiaA(args: {
  shop: { id: string; timezone: string };
  phone: string;
  dateISO: string;
  time: string;
}): Promise<CitaPropia | null> {
  if (!args.shop.id || !args.phone) return null;
  const startAt = hhmmToUtc(args.dateISO, args.time, args.shop.timezone);
  const r = await prisma.barberAppointment.findFirst({
    where: {
      barbershopId: args.shop.id,
      startAt,
      status: { in: [...VIVAS] },
      OR: [{ clientPhone: args.phone }, { client: { phone: args.phone } }],
    },
    select: {
      id: true, startAt: true, endAt: true, barberId: true, status: true, clientName: true,
      barber: { select: { name: true, nickname: true } },
    },
  });
  if (!r) return null;
  return {
    id: r.id,
    startAt: r.startAt,
    endAt: r.endAt,
    barberId: r.barberId,
    barberName: r.barber ? r.barber.nickname || r.barber.name : null,
    status: r.status === "CONFIRMED" ? "CONFIRMED" : "PENDING",
    clientName: r.clientName,
  };
}

export interface AcompananteNuevo {
  name: string;
  serviceIds: string[];
}

export interface PersonaAgregada {
  name: string;
  barberId: string;
  barberName: string | null;
  startAt: Date;
  endAt: Date;
  total: number;
}

export type AgregarResult =
  | { ok: true; modo: ModoGrupo; people: PersonaAgregada[]; code?: undefined }
  | {
      ok: false;
      /**
       * taken: a esa hora (ni justo después, con el mismo barbero) no caben ·
       * enGrupo: esa cita ya va en un grupo · aprobacion: la barbería aprueba a
       * mano y la cita ya estaba aceptada (los nuevos quedarían por aprobar sin
       * dónde aprobarlos) · noServices · notFound: la cita ya no está viva.
       */
      code: "taken" | "enGrupo" | "aprobacion" | "noServices" | "notFound";
      modo?: undefined;
      people?: undefined;
    };

interface PlanPersona {
  name: string;
  barberId: string;
  startAt: Date;
  endAt: Date;
  services: { id: string; price: unknown }[];
}

async function enAlgunGrupo(db: Db, shopId: string, appointmentId: string): Promise<boolean> {
  const rows = await db.$queryRaw<Array<{ n: number }>>`
    SELECT 1 AS "n" FROM "barber_appointment_group_items"
    WHERE "appointmentId" = ${appointmentId} AND "barbershopId" = ${shopId}
    LIMIT 1
  `;
  return rows.length > 0;
}

/**
 * Dónde caben los acompañantes junto a la cita de quien escribe: a la MISMA
 * hora con otros barberos («juntos») o, si no, justo DESPUÉS de ella con su
 * mismo barbero («seguidas»). Las mismas duraciones (catálogo + minutos
 * propios del barbero) que la reserva en grupo.
 */
async function planear(
  db: Db,
  args: {
    shop: { id: string; timezone: string };
    head: { startAt: Date; endAt: Date; barberId: string | null };
    companions: AcompananteNuevo[];
    now: Date;
  },
): Promise<{ ok: true; modo: ModoGrupo; plan: PlanPersona[]; ajustes: AjustesPorBarbero } | { ok: false; code: "taken" | "noServices" }> {
  const { shop, head, companions, now } = args;
  const union = Array.from(new Set(companions.flatMap((c) => c.serviceIds)));
  if (union.length === 0 || companions.some((c) => c.serviceIds.length === 0)) return { ok: false, code: "noServices" };
  const svcs = await db.barberService.findMany({
    where: { id: { in: union }, barbershopId: shop.id, isActive: true },
    select: { id: true, durationMin: true, price: true },
  });
  if (svcs.length !== union.length) return { ok: false, code: "noServices" };
  const porId = new Map(svcs.map((s) => [s.id, s]));
  const ajustes = await cargarAjustes(db, shop.id, { serviceIds: union });
  const deCada = companions.map((c) => c.serviceIds.map((id) => porId.get(id) as (typeof svcs)[number]));
  const per: DuracionPersona[] = deCada.map((list) => ({
    durationMin: list.reduce((acc, s) => acc + s.durationMin, 0),
    durationByBarber: duracionPorBarbero(list, ajustes),
  }));
  const minDe = (i: number, b: string) => per[i].durationByBarber?.get(b) ?? per[i].durationMin;
  const { dateISO, time } = localDayTime(head.startAt, shop.timezone);

  // «juntos»: a la misma hora, cada quien con un barbero distinto (y distinto del de la cita que ya hay).
  const j = duracionesDelGrupo(per, "juntos");
  const libres = await getFreeBarbersByTime({
    shop, dateISO, durationMin: j.durationMin, durationByBarber: j.durationByBarber, barberId: null, now, db,
  });
  const cands = (libres.get(time) ?? []).filter((b) => b !== head.barberId);
  if (cands.length >= companions.length) {
    const plan = companions.map((c, i) => ({
      name: c.name,
      barberId: cands[i],
      startAt: head.startAt,
      endAt: new Date(head.startAt.getTime() + minDe(i, cands[i]) * 60_000),
      services: deCada[i],
    }));
    return { ok: true, modo: "juntos", plan, ajustes };
  }

  // «seguidas»: justo después de la cita que ya hay, con el mismo barbero. Se
  // mide el hueco EXACTO desde su fin (vuelta 3, R2-3): una cita de 35 o 40 min
  // termina fuera de la rejilla de 15 y la rejilla decía «no cabe» con el
  // barbero libre.
  if (head.barberId) {
    const next = localDayTime(head.endAt, shop.timezone);
    if (next.dateISO === dateISO) {
      const b = head.barberId;
      const turnos = horariosEnFila(head.endAt, companions.map((_, i) => minDe(i, b)));
      const fin = turnos[turnos.length - 1]?.endAt;
      if (fin && (await barberoLibreEntre({ shop, barberId: b, startAt: head.endAt, endAt: fin, now, db }))) {
        const plan = companions.map((c, i) => ({ name: c.name, barberId: b, ...turnos[i], services: deCada[i] }));
        return { ok: true, modo: "seguidas", plan, ajustes };
      }
    }
  }
  return { ok: false, code: "taken" };
}

function totalDe(p: PlanPersona, ajustes: AjustesPorBarbero): number {
  return sumMoneyBy(p.services, (s) => Number(precioConBarbero(s as { id: string; price: unknown }, p.barberId, ajustes)));
}

/** ¿Se pueden agregar? (para el resumen, SIN crear nada). Todo se vuelve a medir al agendar. */
export async function planAgregar(args: {
  shop: { id: string; timezone: string };
  head: CitaPropia;
  companions: AcompananteNuevo[];
  now: Date;
}): Promise<AgregarResult> {
  if (await enAlgunGrupo(prisma, args.shop.id, args.head.id)) return { ok: false, code: "enGrupo" };
  if (args.head.status === "CONFIRMED" && (await resolveBookingPolicy(args.shop.id)) === "manual") {
    return { ok: false, code: "aprobacion" };
  }
  const r = await planear(prisma, args);
  if (r.ok === false) return { ok: false, code: r.code };
  const nombres = await nombresDeBarberos(prisma, args.shop.id, r.plan.map((p) => p.barberId));
  return {
    ok: true,
    modo: r.modo,
    people: r.plan.map((p) => ({
      name: p.name, barberId: p.barberId, barberName: nombres.get(p.barberId) ?? null,
      startAt: p.startAt, endAt: p.endAt, total: totalDe(p, r.ajustes),
    })),
  };
}

/**
 * Agrega a los acompañantes a la cita que ya tiene quien escribe y los liga
 * en un grupo (su cita = la cabeza, position 0). Dentro del candado del día
 * (el mismo de la reserva pública), todo medido de nuevo; la constraint
 * EXCLUDE de la agenda es la red de abajo. Mismo estado que su cita.
 */
export async function agregarAcompanantes(args: {
  shop: { id: string; timezone: string };
  headId: string;
  phone: string;
  companions: AcompananteNuevo[];
  source: "WHATSAPP";
  now: Date;
}): Promise<AgregarResult> {
  const { shop, now } = args;
  if (!shop.id || !args.phone || !args.headId || args.companions.length === 0) return { ok: false, code: "notFound" };
  const policy = await resolveBookingPolicy(shop.id);
  const pre = await prisma.barberAppointment.findFirst({
    where: { id: args.headId, barbershopId: shop.id },
    select: { startAt: true },
  });
  if (!pre) return { ok: false, code: "notFound" };
  const { dateISO } = localDayTime(pre.startAt, shop.timezone);
  const [lockA, lockB] = advisoryLockKey(`barber:booking:${shop.id}:${dateISO}`);
  try {
    const r = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${Math.trunc(lockA)}, ${Math.trunc(lockB)})`);
        const head = await tx.barberAppointment.findFirst({
          where: {
            id: args.headId,
            barbershopId: shop.id,
            status: { in: [...VIVAS] },
            OR: [{ clientPhone: args.phone }, { client: { phone: args.phone } }],
          },
          select: { id: true, startAt: true, endAt: true, barberId: true, status: true, source: true },
        });
        if (!head) return { ok: false as const, code: "notFound" as const };
        if (await enAlgunGrupo(tx, shop.id, head.id)) return { ok: false as const, code: "enGrupo" as const };
        if (head.status === "CONFIRMED" && policy === "manual") return { ok: false as const, code: "aprobacion" as const };
        const p = await planear(tx, { shop, head, companions: args.companions, now });
        if (p.ok === false) return { ok: false as const, code: p.code };
        const ids: string[] = [];
        for (const x of p.plan) {
          const a = await tx.barberAppointment.create({
            data: {
              barbershopId: shop.id,
              // Sin cliente ni teléfono, como la reserva en grupo: el aviso sale UNA vez, a quien escribe.
              clientId: null,
              clientName: x.name,
              clientPhone: null,
              barberId: x.barberId,
              startAt: x.startAt,
              endAt: x.endAt,
              status: head.status,
              source: args.source,
              notes: "Agregado por el bot de WhatsApp al grupo de la cita de quien reservó.",
              services: {
                create: x.services.map((s) => ({
                  serviceId: s.id,
                  priceAtBooking: precioConBarbero(s as { id: string; price: Prisma.Decimal }, x.barberId, p.ajustes) as
                    | Prisma.Decimal
                    | number,
                })),
              },
            },
            select: { id: true },
          });
          ids.push(a.id);
        }
        await crearGrupoTx(tx, { barbershopId: shop.id, mode: p.modo, appointmentIds: [head.id, ...ids] });
        const nombres = await nombresDeBarberos(tx, shop.id, p.plan.map((x) => x.barberId));
        return {
          ok: true as const,
          modo: p.modo,
          ids,
          people: p.plan.map((x) => ({
            name: x.name, barberId: x.barberId, barberName: nombres.get(x.barberId) ?? null,
            startAt: x.startAt, endAt: x.endAt, total: totalDe(x, p.ajustes),
          })),
        };
      },
      { maxWait: 10_000, timeout: 15_000 },
    );
    if (r.ok === false) return r;
    await sincronizarCitaGoogleEnSegundoPlano(shop.id, r.ids);
    return { ok: true, modo: r.modo, people: r.people };
  } catch (err) {
    if (isBarberOverlapError(err)) return { ok: false, code: "taken" };
    throw err;
  }
}

/* ── Cancelar: los acompañantes van con quien reservó ──────────────── */

/**
 * Dentro de la MISMA transacción en que quien reservó cancela SU cita (botón
 * «Sí, cancelar» del recordatorio, «CANCELAR» + «sí», o el bot sin ficha): las
 * de sus acompañantes —sin teléfono ni cuenta— se cancelan con ella, se
 * invalidan sus recordatorios y se devuelven sus nombres para decirlo
 * (vuelta 3, R2-2). Igual que «Mi cuenta» (cancelarAcompanantes). Si la cita no
 * es cabeza de un grupo, o no están las tablas, no hace nada.
 */
export async function cancelarAcompanantesTx(
  tx: Prisma.TransactionClient,
  shopId: string,
  headAppointmentId: string,
): Promise<{ ids: string[]; nombres: string[] }> {
  const ids = await cancelarAcompanantes(tx, shopId, headAppointmentId);
  if (ids.length === 0) return { ids, nombres: [] };
  for (const id of ids) {
    await tx.barberMessage.updateMany({
      where: pendingReminderInvalidationWhere(shopId, id),
      data: reminderInvalidationData("CANCELLED"),
    });
  }
  const rows = await tx.$queryRaw<Array<{ name: string | null }>>`
    SELECT a."clientName" AS "name"
    FROM "barber_appointments" a
    JOIN "barber_appointment_group_items" i ON i."appointmentId" = a."id" AND i."barbershopId" = a."barbershopId"
    WHERE a."id" = ANY(${ids}::text[]) AND a."barbershopId" = ${shopId}
    ORDER BY i."position"
  `;
  return { ids, nombres: rows.map((r) => r.name ?? "") };
}

/* ── 2. Mover el grupo entero ───────────────────────────────────────── */

export interface PiezaParaMover {
  id: string;
  name: string;
  barberId: string | null;
  startAt: Date;
  endAt: Date;
  minutes: number;
}

export interface GrupoParaMover {
  groupId: string;
  modo: ModoGrupo;
  /** [0] = la cita de quien reservó (la que se pidió mover); solo las vivas. */
  items: PiezaParaMover[];
  head: { status: string; source: string; clientId: string | null; notes: string | null };
}

/**
 * El grupo de la cita de quien reservó, si tiene acompañantes VIVOS. null =
 * cita sola (se mueve como siempre), sin las tablas, o es la de un acompañante.
 */
export async function grupoParaMover(shopId: string, appointmentId: string): Promise<GrupoParaMover | null> {
  if (!shopId || !appointmentId) return null;
  if (!(await gruposReady(prisma))) return null;
  const g = await grupoDeCita(prisma, shopId, appointmentId);
  if (!g || g.items[0]?.appointmentId !== appointmentId) return null;
  const vivos = g.items.filter((x) => x.status === "PENDING" || x.status === "CONFIRMED");
  if (vivos.length < 2 || vivos[0].appointmentId !== appointmentId) return null;
  const rows = await prisma.barberAppointment.findMany({
    where: { id: { in: vivos.map((x) => x.appointmentId) }, barbershopId: shopId },
    select: { id: true, clientName: true, barberId: true, startAt: true, endAt: true, status: true, source: true, clientId: true, notes: true },
  });
  const porId = new Map(rows.map((r) => [r.id, r]));
  const items: PiezaParaMover[] = [];
  for (const v of vivos) {
    const r = porId.get(v.appointmentId);
    if (!r) return null;
    items.push({ id: r.id, name: r.clientName ?? "", barberId: r.barberId, startAt: r.startAt, endAt: r.endAt, minutes: minutos(r) });
  }
  const h = porId.get(appointmentId);
  if (!h) return null;
  return {
    groupId: g.id,
    modo: g.mode,
    items,
    head: { status: String(h.status), source: String(h.source), clientId: h.clientId, notes: h.notes },
  };
}

/**
 * ¿El bot puede mover el grupo ya? Con la política automática (o si sigue
 * siendo una solicitud sin aceptar) sí. Con la manual, el cambio de UNA cita
 * queda como solicitud en el panel, y ahí no hay cómo pedir el de todo el
 * grupo: se le pasa a la barbería.
 */
export async function puedeMoverGrupo(shopId: string, grupo: GrupoParaMover): Promise<boolean> {
  if (isBarberUnacceptedRequest(grupo.head)) return true;
  return rescheduleModeFor(await resolveBookingPolicy(shopId)) === "move";
}

function duracionesFijas(grupo: GrupoParaMover): DuracionPersona[] {
  return grupo.items.map((x) => ({ durationMin: x.minutes }));
}

/** Días (desde hoy, 28) donde cabe el grupo entero; sus propias citas no estorban. */
export async function diasParaGrupo(args: {
  shop: { id: string; timezone: string };
  grupo: GrupoParaMover;
  fromISO: string;
  now: Date;
}): Promise<string[]> {
  const { shop, grupo, now } = args;
  const per = duracionesFijas(grupo);
  const ids = grupo.items.map((x) => x.id);
  const base = { shop, fromISO: args.fromISO, days: 28, barberId: null, now, excludeAppointmentIds: ids };
  const j = duracionesDelGrupo(per, "juntos");
  const s = duracionesDelGrupo(per, "seguidas");
  const juntos = await getOpenDays({
    ...base, durationMin: j.durationMin, group: { personas: per.length, modo: "juntos", pinnedBarberId: null },
  });
  const seguidas = await getOpenDays({ ...base, durationMin: s.durationMin, group: null });
  return Array.from(new Set([...juntos, ...seguidas])).sort();
}

/** Horas de un día donde cabe el grupo entero → cómo («juntos» primero). Sin la hora en que ya está. */
export async function horasParaGrupo(args: {
  shop: { id: string; timezone: string };
  grupo: GrupoParaMover;
  dateISO: string;
  now: Date;
}): Promise<Map<string, ModoGrupo>> {
  const { shop, grupo, dateISO, now } = args;
  const per = duracionesFijas(grupo);
  const ids = grupo.items.map((x) => x.id);
  const j = duracionesDelGrupo(per, "juntos");
  const s = duracionesDelGrupo(per, "seguidas");
  const juntos = await getPublicSlots({
    shop, dateISO, durationMin: j.durationMin, barberId: null, now, excludeAppointmentIds: ids,
    group: { personas: per.length, modo: "juntos", pinnedBarberId: null },
  });
  const seguidas = await getPublicSlots({
    shop, dateISO, durationMin: s.durationMin, barberId: null, now, excludeAppointmentIds: ids, group: null,
  });
  const actual = localDayTime(grupo.items[0].startAt, shop.timezone);
  const out = new Map<string, ModoGrupo>();
  for (const x of juntos) out.set(x.time, "juntos");
  for (const x of seguidas) if (!out.has(x.time)) out.set(x.time, "seguidas");
  if (actual.dateISO === dateISO) out.delete(actual.time);
  return new Map(Array.from(out.entries()).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export interface PersonaMovida {
  name: string;
  barberName: string | null;
  startAt: Date;
}

export type MoverGrupoResult =
  | { ok: true; modo: ModoGrupo; people: PersonaMovida[]; code?: undefined }
  | { ok: false; code: "taken" | "stale" | "same" | "aprobacion"; modo?: undefined; people?: undefined };

class GrupoMovidoEnMedio extends Error {}

/**
 * Mueve TODAS las citas vivas del grupo al día y hora nuevos, si caben todas:
 * a la misma hora con barberos distintos (cada quien con el suyo si sigue
 * libre) o, si no, una tras otra con el mismo barbero. Una sola transacción:
 * o se mueven todas o ninguna. Cada UPDATE exige que la cita siga viva y EN
 * SU HORA DE ANTES (si alguien la movió en medio, no se pisa: `stale`).
 */
export async function moverGrupo(args: {
  shop: { id: string; timezone: string; locale?: string | null };
  grupo: GrupoParaMover;
  dateISO: string;
  time: string;
  now: Date;
  /** Quién lo pidió, para la nota de la cita: el bot (por omisión) o «Mi cuenta» (vuelta 3, R2-4). */
  origen?: "whatsapp" | "portal";
}): Promise<MoverGrupoResult> {
  const { shop, grupo, dateISO, time, now } = args;
  const porDonde = (t: string) => (args.origen === "portal" ? t : t.replace("desde «Mi cuenta»", "por WhatsApp"));
  if (!(await puedeMoverGrupo(shop.id, grupo))) return { ok: false, code: "aprobacion" };
  const actual = localDayTime(grupo.items[0].startAt, shop.timezone);
  if (actual.dateISO === dateISO && actual.time === time) return { ok: false, code: "same" };
  const startAt = hhmmToUtc(dateISO, time, shop.timezone);
  const ids = grupo.items.map((x) => x.id);
  const per = duracionesFijas(grupo);
  const n = per.length;
  const [lockA, lockB] = advisoryLockKey(`barber:booking:${shop.id}:${dateISO}`);
  const ready = await rescheduleReady();
  try {
    const r = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${Math.trunc(lockA)}, ${Math.trunc(lockB)})`);
        let modo: ModoGrupo;
        let plan: { barberId: string; startAt: Date; endAt: Date }[];
        const j = duracionesDelGrupo(per, "juntos");
        const libres = await getFreeBarbersByTime({
          shop, dateISO, durationMin: j.durationMin, barberId: null, now, db: tx, excludeAppointmentIds: ids,
          group: { personas: n, modo: "juntos", pinnedBarberId: null },
        });
        const cands = libres.get(time) ?? [];
        if (cands.length >= n) {
          // Cada quien con su barbero si sigue libre; los demás, con los que quedan.
          const left = cands.slice();
          const elegido: (string | null)[] = grupo.items.map((x) => {
            const k = x.barberId ? left.indexOf(x.barberId) : -1;
            if (k < 0) return null;
            left.splice(k, 1);
            return x.barberId;
          });
          const asignados = elegido.map((b) => b ?? (left.shift() as string));
          modo = "juntos";
          plan = grupo.items.map((x, i) => ({
            barberId: asignados[i],
            startAt,
            endAt: new Date(startAt.getTime() + x.minutes * 60_000),
          }));
        } else {
          const s = duracionesDelGrupo(per, "seguidas");
          const libres2 = await getFreeBarbersByTime({
            shop, dateISO, durationMin: s.durationMin, barberId: null, now, db: tx, excludeAppointmentIds: ids, group: null,
          });
          const c2 = libres2.get(time) ?? [];
          if (c2.length === 0) return { ok: false as const, code: "taken" as const };
          const headBarber = grupo.items[0].barberId;
          const b = headBarber && c2.includes(headBarber) ? headBarber : c2[0];
          modo = "seguidas";
          plan = horariosEnFila(startAt, grupo.items.map((x) => x.minutes)).map((h) => ({ barberId: b, ...h }));
        }
        const fromText = shortWhen(grupo.items[0].startAt, shop.timezone, shop.locale ?? "es");
        const toText = shortWhen(startAt, shop.timezone, shop.locale ?? "es");
        // 1) APARTAR a todo el grupo antes de colocar a nadie (vuelta 3, R2-1).
        //    barber_appt_no_overlap NO es diferible: Postgres la revisa en cada
        //    UPDATE. Moviendo una por una, la primera ya movida chocaba con la
        //    segunda aún en su lugar viejo (grupo «una tras otra» corrido 15 min).
        //    Su WHERE ignora "barberId" NULL, así que sin barbero ninguna cuenta;
        //    nadie más lo ve (misma transacción) y si algo falla se deshace todo.
        //    De paso, aquí se exige que cada una siga viva y EN SU HORA DE ANTES.
        for (const x of grupo.items) {
          const res = await tx.barberAppointment.updateMany({
            where: { id: x.id, barbershopId: shop.id, status: { in: [...VIVAS] }, startAt: x.startAt },
            data: { barberId: null },
          });
          if (res.count === 0) throw new GrupoMovidoEnMedio();
        }
        // 2) Colocar a cada quien. Un empalme aquí ya es con OTRA cita: `taken`.
        for (let i = 0; i < grupo.items.length; i++) {
          const x = grupo.items[i];
          const nota =
            i === 0
              ? await tx.barberAppointment.findFirst({ where: { id: x.id, barbershopId: shop.id }, select: { notes: true } })
              : null;
          const res = await tx.barberAppointment.updateMany({
            where: { id: x.id, barbershopId: shop.id, status: { in: [...VIVAS] }, barberId: null },
            data: {
              startAt: plan[i].startAt,
              endAt: plan[i].endAt,
              barberId: plan[i].barberId,
              ...(i === 0
                ? {
                    notes: appendRescheduleNote(
                      nota?.notes ?? null,
                      `${porDonde(rescheduleNoteText("moved", fromText, toText))} Con su grupo (${n} personas).`,
                      now,
                    ),
                  }
                : {}),
            },
          });
          if (res.count === 0) throw new GrupoMovidoEnMedio();
          // Los recordatorios encolados apuntaban a la hora vieja; la cola programa uno nuevo.
          await tx.barberMessage.updateMany({
            where: pendingReminderInvalidationWhere(shop.id, x.id),
            data: reminderInvalidationData("MOVED"),
          });
        }
        await tx.$executeRaw`
          UPDATE "barber_appointment_groups" SET "mode" = ${modo}
          WHERE "id" = ${grupo.groupId} AND "barbershopId" = ${shop.id}
        `;
        if (ready) {
          // El aviso para el panel (Solicitudes → «Cambios de horario»), como al mover desde «Mi cuenta».
          await tx.$executeRaw`
            UPDATE "barber_reschedule_requests" SET "status" = 'CANCELLED', "resolvedAt" = now()
            WHERE "barbershopId" = ${shop.id} AND "appointmentId" = ${grupo.items[0].id} AND "status" = 'PENDING'
          `;
          await tx.$executeRaw`
            INSERT INTO "barber_reschedule_requests"
              ("id", "barbershopId", "appointmentId", "clientId", "fromStartAt", "toStartAt", "toEndAt", "barberId", "status", "resolvedAt")
            VALUES
              (${randomUUID()}, ${shop.id}, ${grupo.items[0].id}, ${grupo.head.clientId}, ${grupo.items[0].startAt}, ${plan[0].startAt},
               ${plan[0].endAt}, ${plan[0].barberId}, 'MOVED', ${new Date()})
          `;
        }
        const nombres = await nombresDeBarberos(tx, shop.id, plan.map((p) => p.barberId));
        return {
          ok: true as const,
          modo,
          people: grupo.items.map((x, i) => ({
            name: x.name,
            barberName: nombres.get(plan[i].barberId) ?? null,
            startAt: plan[i].startAt,
          })),
        };
      },
      { maxWait: 10_000, timeout: 15_000 },
    );
    if (r.ok === true) await sincronizarCitaGoogleEnSegundoPlano(shop.id, ids);
    return r;
  } catch (err) {
    if (err instanceof GrupoMovidoEnMedio) return { ok: false, code: "stale" };
    if (isBarberOverlapError(err)) return { ok: false, code: "taken" };
    throw err;
  }
}
