// ═══════════════════════════════════════════════════════════════════════
// POST   /api/barber/appointments/[id]/arrived  → «Ya llegó» (arrivedAt = ahora)
// DELETE /api/barber/appointments/[id]/arrived  → quitarlo (arrivedAt = null)
//
// Cita «B» (ws6-t5). Solo en visitas PENDIENTES o CONFIRMADAS de HOY (en la
// zona de la sede): marcar que llegó alguien que viene mañana, o que ya está
// en la silla, no significa nada.
//
// LLEGAR CONFIRMA (Rafael, 28-nov; t1-m3): si la visita estaba PENDIENTE,
// marcar «Ya llegó» la pasa a CONFIRMADA en el mismo paso (incluida una
// solicitud web/bot: el cliente está en la sala, no hace falta avisarle). Así
// el botón grande pasa a «Iniciar servicio» y sentarlo son 2 pasos, no 3.
// Quitar «Ya llegó» NO la regresa a pendiente. Responde `confirmed`.
//
// EN GRUPO (revisión r1, M2): si la visita es la de QUIEN RESERVÓ un grupo,
// al confirmarla se confirman también los acompañantes que sigan pendientes,
// igual que al aceptar la solicitud (resolveBookingRequest). Antes el
// acompañante se quedaba como «solicitud por aceptar» que ya no se podía
// aceptar. Marcar «Ya llegó» en un acompañante confirma solo a ese.
//
// QUIÉN: quien tiene agenda.edit, o el rol Barbero en SU visita (lo mismo que
// avanzar sus visitas). La sede es la de la sesión (o la de la pantalla).
// Sin sql/barber_cita_b.sql → 409 SQL_PENDING, sin tocar nada.
// ═══════════════════════════════════════════════════════════════════════
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { startOfDayInTz } from "@/lib/barber/commissions";
import { saveArrivedAt } from "@/lib/barber/appointment-extras";
import { sincronizarCitaGoogleEnSegundoPlano } from "@/lib/barber/google-calendar";
import { statusAlLlegar } from "@/lib/barber/cita-llegada";
import { gruposDeCitas } from "@/lib/barber/grupo";
import { canActOnOwnVisit, jsonError, openAgendaGate } from "../../_server";

export const dynamic = "force-dynamic";

const ARRIVABLE = new Set(["PENDING", "CONFIRMED"]);

async function handle(req: Request, id: string, arrived: boolean) {
  const branchId = new URL(req.url).searchParams.get("branchId");
  const gate = await openAgendaGate({ permission: "agenda.view", feature: "agenda", branchId });
  if (gate.response) return gate.response;
  const { shopId, ctx, timezone } = gate.gate;

  const appt = await prisma.barberAppointment.findFirst({
    where: { id, barbershopId: shopId },
    select: { id: true, status: true, startAt: true, barberId: true },
  });
  if (!appt) return jsonError("Esa visita no existe.", 404);
  if (!canActOnOwnVisit(ctx, appt)) {
    return jsonError("No tienes permiso para esto.", 403, { code: "FORBIDDEN", permission: "agenda.edit" });
  }

  if (arrived) {
    if (!ARRIVABLE.has(appt.status)) {
      return jsonError("Solo se marca «Ya llegó» en una visita pendiente o confirmada.", 409, { code: "BAD_STATUS" });
    }
    const now = new Date();
    const dayStart = startOfDayInTz(now, timezone || "America/Mexico_City");
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
    if (appt.startAt < dayStart || appt.startAt >= dayEnd) {
      return jsonError("Solo se marca «Ya llegó» en una visita de hoy.", 409, { code: "NOT_TODAY" });
    }
  }

  const at = arrived ? new Date() : null;
  const saved = await saveArrivedAt(prisma, { barbershopId: shopId, appointmentId: appt.id, at });
  if (!saved) {
    return jsonError("Falta aplicar sql/barber_cita_b.sql para marcar «Ya llegó».", 409, { code: "SQL_PENDING" });
  }
  // Llegar confirma: solo si sigue PENDIENTE (el where lo vuelve a exigir:
  // dos clics a la vez no la mueven dos veces).
  let confirmed = false;
  let groupConfirmed = 0;
  const synced: string[] = [appt.id];
  const to = arrived ? statusAlLlegar(appt.status) : null;
  if (to) {
    const res = await prisma.barberAppointment.updateMany({
      where: { id: appt.id, barbershopId: shopId, status: appt.status },
      data: { status: to },
    });
    confirmed = res.count === 1;
    if (confirmed) {
      // Quien reservó un grupo: sus acompañantes pendientes van detrás.
      const grupo = Array.from((await gruposDeCitas(prisma, [shopId], [appt.id])).values())[0] ?? null;
      const companions =
        grupo && grupo.items[0]?.appointmentId === appt.id ? grupo.items.slice(1).map((p) => p.appointmentId) : [];
      if (companions.length > 0) {
        const moved = await prisma.barberAppointment.findMany({
          where: { id: { in: companions }, barbershopId: shopId, status: "PENDING" },
          select: { id: true },
        });
        if (moved.length > 0) {
          const r = await prisma.barberAppointment.updateMany({
            where: { id: { in: moved.map((m) => m.id) }, barbershopId: shopId, status: "PENDING" },
            data: { status: to },
          });
          groupConfirmed = r.count;
          synced.push(...moved.map((m) => m.id));
        }
      }
      // Google Calendar: confirmada = se le quita «por confirmar» al título
      // (los acompañantes, cada uno al calendario de su barbero).
      await sincronizarCitaGoogleEnSegundoPlano(shopId, synced);
    }
  }
  return NextResponse.json({ arrivedAt: at ? at.toISOString() : null, confirmed, groupConfirmed });
}

export async function POST(req: Request, props: { params: Promise<{ id: string }> }) {
  return handle(req, (await props.params).id, true);
}

export async function DELETE(req: Request, props: { params: Promise<{ id: string }> }) {
  return handle(req, (await props.params).id, false);
}
