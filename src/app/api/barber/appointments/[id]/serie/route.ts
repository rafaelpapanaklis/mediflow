// ═══════════════════════════════════════════════════════════════════════
// /api/barber/appointments/[id]/serie — CITAS QUE SE REPITEN (idea 11, ws6-t8)
//
// GET  → la serie de esta cita (o null), para «se repite cada 2 semanas · 3
//        de 8» en el detalle. `ready: false` = falta sql/barber_citas_repetidas.sql.
// POST { accion: "crear", everyWeeks: 1–8, times: 1–12 }
//        → crea las repeticiones: misma hora, mismo barbero, mismos servicios
//          y misma duración, cada N semanas. Las que chocan (bloqueo, fuera de
//          horario, otra visita, ya pasó) se SALTAN y se devuelven enlistadas.
// POST { accion: "cancelar", reason? }
//        → «esta y las siguientes»: cancela esta cita y las de la serie que
//          vienen después y siguen vivas. («Solo esta» es el cancelar de
//          siempre: /status.)
//
// Permisos: ver = agenda.view (el rol Barbero, solo sus visitas); crear y
// cancelar = agenda.edit. El barbershopId SIEMPRE de la sesión.
// ═══════════════════════════════════════════════════════════════════════
import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { agendaViewScope, scopeAppointmentsWhere, scopeUserFromCtx } from "@/lib/barber/own-visits";
import { isBarberOverlapError, slotIssueMessage } from "@/lib/barber/agenda";
import { canTransition } from "@/lib/barber/types";
import {
  AppointmentExtrasInputError,
  cleanCancelReason,
  saveCancelReason,
} from "@/lib/barber/appointment-extras";
import { cargarAjustes } from "@/lib/barber/precio-barbero";
import { precioConBarbero } from "@/lib/barber/precio-barbero-core";
import {
  cualesCancelar,
  fechasDeRepeticion,
  leerRepetir,
  planRepeticiones,
} from "@/lib/barber/repetir-core";
import { anotarPiezaTx, crearSerieTx, serieDeCita, seriesReady } from "@/lib/barber/repetir";
import { sincronizarCitaGoogleEnSegundoPlano } from "@/lib/barber/google-calendar";
import {
  asString,
  invalidateAppointmentReminders,
  jsonError,
  loadSlotContext,
  openAgendaGate,
  readJson,
} from "../../_server";

export const dynamic = "force-dynamic";

const FALTA_SQL = "Falta activar las citas que se repiten (sql/barber_citas_repetidas.sql).";

export async function GET(req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const url = new URL(req.url);
  const gate = await openAgendaGate({
    permission: "agenda.view",
    feature: "agenda",
    branchId: url.searchParams.get("branchId"),
  });
  if (gate.response) return gate.response;
  const { shopId, ctx } = gate.gate;

  // El rol Barbero solo ve SUS visitas: una ajena es «no existe».
  const scope = agendaViewScope(scopeUserFromCtx(ctx));
  const appt = await prisma.barberAppointment.findFirst({
    where: { id: params.id, barbershopId: shopId, ...scopeAppointmentsWhere(scope) },
    select: { id: true },
  });
  if (!appt) return jsonError("Esa visita no existe.", 404);

  const ready = await seriesReady(prisma);
  if (!ready) return NextResponse.json({ ready: false, serie: null });
  return NextResponse.json({ ready: true, serie: await serieDeCita(prisma, shopId, appt.id) });
}

export async function POST(req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const body = await readJson(req);
  if (!body) return jsonError("Cuerpo de la solicitud inválido.", 400);

  const gate = await openAgendaGate({
    permission: "agenda.edit",
    feature: "agenda",
    branchId: asString(body.branchId),
  });
  if (gate.response) return gate.response;
  const { shopId, timezone, ctx } = gate.gate;

  if (!(await seriesReady(prisma))) return jsonError(FALTA_SQL, 409, { code: "SQL_PENDING" });

  const accion = asString(body.accion);
  if (accion === "crear") return crear(params.id, body, { shopId, timezone, userId: ctx.barberUserId });
  if (accion === "cancelar") return cancelar(params.id, body, shopId);
  return jsonError("Acción desconocida.", 400);
}

// ── Crear las repeticiones ─────────────────────────────────────────────

async function crear(
  appointmentId: string,
  body: Record<string, unknown>,
  g: { shopId: string; timezone: string; userId: string },
) {
  const { shopId, timezone } = g;
  const entrada = leerRepetir({ everyWeeks: body.everyWeeks, times: body.times });
  if (!entrada) return jsonError("Elige cada cuántas semanas (1 a 8) y cuántas veces (1 a 12).", 400);

  const origin = await prisma.barberAppointment.findFirst({
    where: { id: appointmentId, barbershopId: shopId },
    include: { services: { select: { serviceId: true } } },
  });
  if (!origin) return jsonError("Esa visita no existe.", 404);
  if (origin.status === "CANCELLED" || origin.status === "NO_SHOW") {
    return jsonError("Esa visita está cancelada o no llegó: no se puede repetir.", 409);
  }
  if (!origin.barberId) return jsonError("Ponle barbero a la visita antes de repetirla.", 400);
  if (origin.services.length === 0) return jsonError("La visita no tiene servicios.", 400);
  if (await serieDeCita(prisma, shopId, origin.id)) {
    return jsonError("Esta visita ya se repite. Cancela la serie o repite otra visita.", 409, { code: "ALREADY_SERIES" });
  }

  const fechas = fechasDeRepeticion({
    startAt: origin.startAt,
    endAt: origin.endAt,
    timezone,
    everyWeeks: entrada.everyWeeks,
    times: entrada.times,
  });
  if (fechas.length === 0) return jsonError("La visita no tiene una duración válida.", 400);

  // Mismo juez que crear y mover: horarios, bloqueos y visitas de TODO el rango.
  const slotCtx = await loadSlotContext(shopId, fechas[0].startAt, fechas[fechas.length - 1].endAt);
  const plan = planRepeticiones({
    origin: { startAt: origin.startAt, endAt: origin.endAt, barberId: origin.barberId },
    everyWeeks: entrada.everyWeeks,
    times: entrada.times,
    timezone,
    schedules: slotCtx.schedules,
    timeOff: slotCtx.timeOff,
    appointments: slotCtx.appointments,
    now: new Date(),
  });

  // Precio de hoy del catálogo (o el propio del barbero, idea 9), igual que
  // una visita nueva. Servicios retirados no se copian.
  const serviceIds = origin.services.map((s) => s.serviceId);
  const [catalog, ajustes] = await Promise.all([
    prisma.barberService.findMany({
      where: { id: { in: serviceIds }, barbershopId: shopId, isActive: true },
      select: { id: true, price: true },
    }),
    cargarAjustes(prisma, shopId, { serviceIds, barberIds: [origin.barberId] }),
  ]);
  if (catalog.length === 0) return jsonError("Los servicios de esta visita ya no están en el catálogo.", 409);

  const seriesId = await prisma.$transaction((tx) =>
    crearSerieTx(tx, {
      barbershopId: shopId,
      originId: origin.id,
      everyWeeks: entrada.everyWeeks,
      times: entrada.times,
      userId: g.userId,
    }),
  );

  const created: { id: string; startAt: string }[] = [];
  const skipped = plan.saltar.map((s) => ({
    startAt: s.startAt.toISOString(),
    issue: s.issue,
    message: s.issue === "PAST" ? "Esa fecha ya pasó." : slotIssueMessage(s.issue),
  }));

  // Una transacción POR repetición: si otra persona agenda en ese hueco entre
  // el plan y la escritura, la constraint EXCLUDE la rechaza, esa se salta y
  // las demás siguen.
  for (const f of plan.crear) {
    try {
      const id = await prisma.$transaction(async (tx) => {
        const appt = await tx.barberAppointment.create({
          data: {
            barbershopId: shopId,
            barberId: origin.barberId,
            clientId: origin.clientId,
            clientName: origin.clientName,
            clientPhone: origin.clientPhone,
            startAt: f.startAt,
            endAt: f.endAt,
            status: "PENDING",
            source: "PANEL",
            notes: origin.notes,
          },
          select: { id: true },
        });
        await tx.barberAppointmentService.createMany({
          data: catalog.map((s) => ({
            appointmentId: appt.id,
            serviceId: s.id,
            priceAtBooking: precioConBarbero(s, origin.barberId, ajustes) as Prisma.Decimal | number,
          })),
        });
        await anotarPiezaTx(tx, { seriesId, barbershopId: shopId, appointmentId: appt.id, position: f.position });
        return appt.id;
      });
      created.push({ id, startAt: f.startAt.toISOString() });
    } catch (err) {
      if (!isBarberOverlapError(err)) throw err;
      skipped.push({ startAt: f.startAt.toISOString(), issue: "OVERLAP", message: slotIssueMessage("OVERLAP") });
    }
  }

  skipped.sort((a, b) => a.startAt.localeCompare(b.startAt));
  // Google Calendar del barbero (idea 14): las repeticiones creadas van a su calendario. Nunca lanza.
  await sincronizarCitaGoogleEnSegundoPlano(shopId, created.map((c) => c.id));
  return NextResponse.json({ seriesId, everyWeeks: entrada.everyWeeks, created, skipped }, { status: 201 });
}

// ── «Esta y las siguientes» ────────────────────────────────────────────

async function cancelar(appointmentId: string, body: Record<string, unknown>, shopId: string) {
  let reason: string | null = null;
  try {
    reason = cleanCancelReason(body.reason);
  } catch (e) {
    if (e instanceof AppointmentExtrasInputError) return jsonError(e.message, 400, { code: "BAD_REASON" });
    throw e;
  }
  const serie = await serieDeCita(prisma, shopId, appointmentId);
  if (!serie) return jsonError("Esa visita no se repite.", 404);

  const ids = cualesCancelar(
    serie.items.map((i) => ({ appointmentId: i.appointmentId, startAt: i.startAt, status: i.status })),
    appointmentId,
  );
  const cancelled: string[] = [];
  for (const id of ids) {
    const item = serie.items.find((i) => i.appointmentId === id);
    if (!item || !canTransition(item.status, "CANCELLED")) continue;
    // Solo si sigue viva en este instante (nadie la completó mientras tanto).
    const r = await prisma.barberAppointment.updateMany({
      where: { id, barbershopId: shopId, status: { in: ["PENDING", "CONFIRMED"] } },
      data: { status: "CANCELLED" },
    });
    if (r.count === 0) continue;
    cancelled.push(id);
    await invalidateAppointmentReminders(shopId, id, "CANCELLED");
    if (reason) await saveCancelReason(prisma, { barbershopId: shopId, appointmentId: id, reason });
  }
  // Google Calendar (idea 14): las canceladas salen del calendario del barbero. Nunca lanza.
  await sincronizarCitaGoogleEnSegundoPlano(shopId, cancelled);
  return NextResponse.json({ cancelled });
}
