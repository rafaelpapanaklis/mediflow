// ═══════════════════════════════════════════════════════════════════════
// GET  /api/barber/appointments  → todo lo que pinta la agenda de un rango
// POST /api/barber/appointments  → crear una visita (2 clics desde el hueco)
//
// El barbershopId NUNCA llega del request: sale de getBarberContext() vía
// openAgendaGate(). Lo único que se acepta del query es `branchId`, y aun
// así se valida contra getAccessibleBranchIds().
// ═══════════════════════════════════════════════════════════════════════
import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { sincronizarCitaGoogleEnSegundoPlano } from "@/lib/barber/google-calendar";
import { prisma } from "@/lib/prisma";
import { hasBarberPermission } from "@/lib/barber/permissions";
import { cargarAjustes, listarAjustes } from "@/lib/barber/precio-barbero";
import { duracionTotalConBarbero, precioConBarbero } from "@/lib/barber/precio-barbero-core";
import {
  BARBER_NOT_LINKED_MESSAGE,
  agendaViewScope,
  ownVisitsBarberId,
  scopeUserFromCtx,
} from "@/lib/barber/own-visits";
import {
  addDaysISO,
  checkAppointmentSlot,
  clampAppointmentMinutes,
  isBarberOverlapError,
  isValidDateISO,
  shopDateISO,
  shopLocalToUtc,
  toAppointmentDTO,
} from "@/lib/barber/agenda";
import {
  APPOINTMENT_INCLUDE,
  asDate,
  asString,
  asStringArray,
  jsonError,
  loadAgendaWindow,
  loadChargedSales,
  loadSlotContext,
  openAgendaGate,
  readJson,
  resolveAppointmentClient,
} from "./_server";

export const dynamic = "force-dynamic";

const MAX_DAYS = 14;

// ── GET ────────────────────────────────────────────────────────────────
export async function GET(req: Request) {
  const url = new URL(req.url);
  const gate = await openAgendaGate({
    permission: "agenda.view",
    feature: "agenda",
    branchId: url.searchParams.get("branchId"),
  });
  if (gate.response) return gate.response;
  const { ctx, shopId, timezone } = gate.gate;

  const rawDate = url.searchParams.get("date");
  const dateISO = isValidDateISO(rawDate) ? rawDate : shopDateISO(new Date(), timezone);
  const rawDays = parseInt(url.searchParams.get("days") ?? "1", 10);
  const days = Number.isFinite(rawDays) ? Math.min(MAX_DAYS, Math.max(1, rawDays)) : 1;

  // El rango va de la medianoche local del primer día a la medianoche local
  // del día siguiente al último: así una visita de las 23:30 sigue dentro.
  const fromUtc = shopLocalToUtc(dateISO, 0, timezone);
  const toUtc = shopLocalToUtc(addDaysISO(dateISO, days), 0, timezone);

  // El rol Barbero ve SOLO su columna (y sin ficha ligada, nada): el recorte
  // va en la consulta, así que de lo ajeno no viaja nada al navegador.
  const scope = agendaViewScope(scopeUserFromCtx(ctx));
  if (scope.kind === "none") {
    return jsonError(BARBER_NOT_LINKED_MESSAGE, 403, { code: "BARBER_NOT_LINKED" });
  }
  const window = await loadAgendaWindow(shopId, fromUtc, toUtc, scope);
  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };

  // Qué visitas del rango YA pasaron por caja. Va aparte del DTO a
  // propósito: BarberAppointmentDTO es contrato compartido de todo el
  // vertical (src/lib/barber/types.ts) y esta pantalla no le agrega campos.
  const [charged, barberPrices] = await Promise.all([
    loadChargedSales(
      shopId,
      window.appointments.map((a) => a.id),
    ),
    // Precio y minutos por barbero (idea 9), para que el diálogo de la cita
    // proponga lo mismo que guardará el servidor. Sin SQL: lista vacía. El
    // rol Barbero solo recibe los suyos.
    listarAjustes(prisma, shopId, scope.kind === "own" ? { barberIds: [scope.barberId] } : {}),
  ]);

  return NextResponse.json({
    branchId: shopId,
    timezone,
    dateISO,
    days,
    from: fromUtc.toISOString(),
    to: toUtc.toISOString(),
    ...window,
    charged,
    barberPrices,
    can: {
      edit: hasBarberPermission(permUser, "agenda.edit"),
      // Rol Barbero sin agenda.edit: puede marcar «En silla» y «Completada»
      // en SUS visitas. Aquí va de quién son «sus» visitas (o null); el
      // permiso de verdad lo vuelve a aplicar la ruta de estado.
      advanceOwnBarberId: hasBarberPermission(permUser, "agenda.edit")
        ? null
        : ownVisitsBarberId({ role: ctx.role, barberId: ctx.barber?.id ?? null }),
      schedule: hasBarberPermission(permUser, "schedule.manage"),
      clients: hasBarberPermission(permUser, "clients.view"),
      createClients: hasBarberPermission(permUser, "clients.edit"),
      // Cobrar desde la agenda es la MISMA puerta que cobrar en la caja:
      // cash.manage. Y el gate de verdad lo vuelve a aplicar
      // createSale() en /api/barber/sales — aquí solo se decide si el
      // botón se pinta.
      cash: hasBarberPermission(permUser, "cash.manage"),
      // Aceptar una solicitud (web/bot) desde la agenda va por el MISMO
      // camino que Solicitudes (PATCH /api/barber/booking-requests/[id]),
      // que exige requests.manage y lo vuelve a revisar. Aquí solo se
      // decide si se ofrece «Aceptar solicitud» o «Ver en Solicitudes».
      requests: hasBarberPermission(permUser, "requests.manage"),
    },
  });
}

// ── POST ───────────────────────────────────────────────────────────────
export async function POST(req: Request) {
  const body = await readJson(req);
  if (!body) return jsonError("Cuerpo de la solicitud inválido.", 400);

  const gate = await openAgendaGate({
    permission: "agenda.edit",
    feature: "agenda",
    branchId: asString(body.branchId),
  });
  if (gate.response) return gate.response;
  const { ctx, shopId, timezone } = gate.gate;

  const barberId = asString(body.barberId);
  const startAt = asDate(body.startAt);
  const serviceIds = asStringArray(body.serviceIds);
  const notes = asString(body.notes);

  if (!barberId) return jsonError("Elige al barbero que va a atender la visita.", 400);
  if (!startAt) return jsonError("La hora de inicio no es válida.", 400);
  if (serviceIds.length === 0) return jsonError("Elige al menos un servicio.", 400);

  // El barbero tiene que ser de ESTA sede y estar activo.
  const barber = await prisma.barber.findFirst({
    where: { id: barberId, barbershopId: shopId, isActive: true },
    select: { id: true },
  });
  if (!barber) return jsonError("Ese barbero no existe en tu barbería.", 404);

  // Los servicios también: se leen del catálogo de la sede, jamás del body.
  const services = await prisma.barberService.findMany({
    where: { id: { in: serviceIds }, barbershopId: shopId, isActive: true },
    select: { id: true, durationMin: true, price: true },
  });
  if (services.length === 0) return jsonError("Los servicios elegidos ya no están disponibles.", 400);
  // Precio y minutos de ESTE barbero (idea 9). Sin ajustes, los del catálogo.
  const ajustes = await cargarAjustes(prisma, shopId, {
    serviceIds: services.map((s) => s.id),
    barberIds: [barberId],
  });

  // La duración la proponen los servicios; el mostrador la puede pisar
  // (mismo helper que el PATCH y que la UI: escalón de 5 min y topes del
  // contrato en un solo lugar). Un durationMin basura es 400, no silencio.
  const wantsDuration = body.durationMin !== undefined && body.durationMin !== null;
  const askedDuration = wantsDuration ? clampAppointmentMinutes(body.durationMin) : null;
  if (wantsDuration && askedDuration === null) {
    return jsonError("Esa duración no es válida.", 400, { code: "BAD_DURATION" });
  }
  const durationMin = askedDuration ?? duracionTotalConBarbero(services, barberId, ajustes);
  const endAt = new Date(startAt.getTime() + durationMin * 60_000);

  // Pre-chequeo en memoria (mensaje bonito). La palabra final la tiene la
  // constraint EXCLUDE de Postgres, más abajo.
  const slotCtx = await loadSlotContext(shopId, startAt, endAt);
  const check = checkAppointmentSlot({
    startAt,
    endAt,
    barberId,
    timezone,
    schedules: slotCtx.schedules,
    timeOff: slotCtx.timeOff,
    appointments: slotCtx.appointments,
  });
  if (!check.ok) {
    return jsonError(check.message ?? "Ese horario no está disponible.", 409, {
      code: check.issue,
      conflictId: check.conflictId,
    });
  }

  const resolved = await resolveAppointmentClient(body, shopId, ctx);
  if (resolved.error) return resolved.error;
  const client = resolved.client;

  try {
    const created = await prisma.$transaction(async (tx) => {
      const appt = await tx.barberAppointment.create({
        data: {
          barbershopId: shopId,
          barberId,
          clientId: client.clientId,
          clientName: client.clientName,
          clientPhone: client.clientPhone,
          startAt,
          endAt,
          status: "PENDING",
          source: "PANEL",
          notes,
        },
        select: { id: true },
      });
      // priceAtBooking CONGELA el precio vivo del catálogo (o el propio del
      // barbero, idea 9): si mañana sube el corte, esta visita sigue valiendo
      // lo de hoy.
      await tx.barberAppointmentService.createMany({
        data: services.map((s) => ({
          appointmentId: appt.id,
          serviceId: s.id,
          priceAtBooking: precioConBarbero(s, barberId, ajustes) as Prisma.Decimal | number,
        })),
      });
      return tx.barberAppointment.findUniqueOrThrow({
        where: { id: appt.id },
        include: APPOINTMENT_INCLUDE,
      });
    });

    // Google Calendar del barbero (idea 14): tras guardar; nunca tumba el alta.
    await sincronizarCitaGoogleEnSegundoPlano(shopId, created.id);
    return NextResponse.json({ appointment: toAppointmentDTO(created) }, { status: 201 });
  } catch (err) {
    if (isBarberOverlapError(err)) {
      return jsonError("Ese barbero ya tiene otra visita a esa hora.", 409, { code: "OVERLAP" });
    }
    throw err;
  }
}
