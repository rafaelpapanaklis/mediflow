// ═══════════════════════════════════════════════════════════════════════
// /api/barber/appointments/[id]/grupo — RESERVA EN GRUPO (idea 12, ws6-t8)
//
// GET  → el grupo de esta cita (o null): quién reservó y quién viene con él,
//        con su barbero y su hora. `ready: false` = falta sql/barber_reserva_grupo.sql.
// POST { accion: "cancelar", reason? } → «todo el grupo»: cancela las citas
//        del grupo que siguen vivas, esta incluida. («Solo esta» es el
//        cancelar de siempre: /status.)
//
// Permisos: ver = agenda.view (el rol Barbero, solo si la cita es suya; los
// demás del grupo se ven por nombre, barbero y hora); cancelar = agenda.edit.
// ═══════════════════════════════════════════════════════════════════════
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { agendaViewScope, scopeAppointmentsWhere, scopeUserFromCtx } from "@/lib/barber/own-visits";
import {
  AppointmentExtrasInputError,
  cleanCancelReason,
  saveCancelReason,
} from "@/lib/barber/appointment-extras";
import { grupoDeCita, gruposReady } from "@/lib/barber/grupo";
import { sincronizarCitaGoogleEnSegundoPlano } from "@/lib/barber/google-calendar";
import {
  asString,
  invalidateAppointmentReminders,
  jsonError,
  openAgendaGate,
  readJson,
} from "../../_server";

export const dynamic = "force-dynamic";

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

  const scope = agendaViewScope(scopeUserFromCtx(ctx));
  const appt = await prisma.barberAppointment.findFirst({
    where: { id: params.id, barbershopId: shopId, ...scopeAppointmentsWhere(scope) },
    select: { id: true },
  });
  if (!appt) return jsonError("Esa visita no existe.", 404);

  if (!(await gruposReady(prisma))) return NextResponse.json({ ready: false, grupo: null });
  return NextResponse.json({ ready: true, grupo: await grupoDeCita(prisma, shopId, appt.id) });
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
  const { shopId } = gate.gate;

  if (asString(body.accion) !== "cancelar") return jsonError("Acción desconocida.", 400);
  if (!(await gruposReady(prisma))) {
    return jsonError("Falta activar la reserva en grupo (sql/barber_reserva_grupo.sql).", 409, { code: "SQL_PENDING" });
  }

  let reason: string | null = null;
  try {
    reason = cleanCancelReason(body.reason);
  } catch (e) {
    if (e instanceof AppointmentExtrasInputError) return jsonError(e.message, 400, { code: "BAD_REASON" });
    throw e;
  }

  const grupo = await grupoDeCita(prisma, shopId, params.id);
  if (!grupo) return jsonError("Esa visita no va en grupo.", 404);

  const cancelled: string[] = [];
  for (const p of grupo.items) {
    if (p.status !== "PENDING" && p.status !== "CONFIRMED") continue;
    const r = await prisma.barberAppointment.updateMany({
      where: { id: p.appointmentId, barbershopId: shopId, status: { in: ["PENDING", "CONFIRMED"] } },
      data: { status: "CANCELLED" },
    });
    if (r.count === 0) continue;
    cancelled.push(p.appointmentId);
    await invalidateAppointmentReminders(shopId, p.appointmentId, "CANCELLED");
    if (reason) await saveCancelReason(prisma, { barbershopId: shopId, appointmentId: p.appointmentId, reason });
  }
  // Google Calendar de cada barbero (idea 14): las canceladas salen de su calendario. Nunca lanza.
  await sincronizarCitaGoogleEnSegundoPlano(shopId, cancelled);
  return NextResponse.json({ cancelled });
}
