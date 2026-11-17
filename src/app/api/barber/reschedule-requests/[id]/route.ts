import { NextRequest, NextResponse } from "next/server";
import { assertBarberPermission, getAccessibleBranchIds, getBarberContext } from "@/lib/barber-auth";
import { isRescheduleResolveError, resolveRescheduleRequest } from "@/lib/barber/reagendar";

/**
 * PATCH /api/barber/reschedule-requests/[id] — cambio de horario pedido
 * desde «Mi cuenta» con la política manual (ws6-t4).
 *
 *   { accion: "aceptar" }  → mueve la cita (si el hueco sigue libre)
 *   { accion: "rechazar" } → la cita se queda en su hora
 *
 * Mismo permiso que las solicitudes de reserva (requests.manage). Sedes de
 * getAccessibleBranchIds; la pertenencia va en el WHERE.
 */

export const dynamic = "force-dynamic";

const ERRORS: Record<string, { status: number; message: string }> = {
  notFound: { status: 404, message: "No encontramos ese cambio de horario." },
  badStatus: { status: 409, message: "Ese cambio ya se resolvió." },
  taken: { status: 409, message: "Ese horario ya se ocupó. Rechaza el cambio o llámale al cliente." },
  stale: { status: 409, message: "La cita cambió (se movió o se canceló) desde que lo pidió. El cambio ya no aplica." },
  past: { status: 409, message: "El horario que pidió ya pasó." },
};

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  try {
    assertBarberPermission(ctx, "requests.manage");
  } catch {
    return NextResponse.json({ error: "Sin permiso" }, { status: 403 });
  }
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const accion = body?.accion;
    if (accion !== "aceptar" && accion !== "rechazar") {
      return NextResponse.json({ error: "Acción no válida" }, { status: 400 });
    }
    const barbershopIds = await getAccessibleBranchIds(ctx);
    const r = await resolveRescheduleRequest({ barbershopIds, id: params.id, action: accion, userId: ctx.barberUserId });
    if (isRescheduleResolveError(r)) {
      const ui = ERRORS[r.code] ?? ERRORS.badStatus;
      return NextResponse.json({ error: ui.message, code: r.code }, { status: ui.status });
    }
    return NextResponse.json({ ok: true, status: r.status });
  } catch (err) {
    console.error("[barber/reschedule-requests/:id] error:", err);
    return NextResponse.json({ error: "No pudimos guardar el cambio" }, { status: 500 });
  }
}
