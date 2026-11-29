import { NextRequest, NextResponse } from "next/server";
import {
  assertBarberPermission,
  getAccessibleBranchIds,
  getBarberContext,
} from "@/lib/barber-auth";
import { isRequestActionError, resolveBookingRequest } from "@/lib/barber/booking";

/**
 * PATCH /api/barber/booking-requests/[id] — aceptar o rechazar.
 *
 *   { accion: "aceptar" }  → PENDING → CONFIRMED
 *   { accion: "rechazar" } → PENDING → CANCELLED
 *
 * Una solicitud cuya hora ya pasó «venció sin respuesta»: 409 EXPIRED, ni
 * se acepta ni se rechaza (Rafael, 28-nov).
 *
 * La cita ya existe y ya aparta el hueco desde que el cliente reservó: esto
 * solo cambia el estado. Responde `notified` (le llegó aviso por WhatsApp o no).
 * La transición se valida contra la máquina de
 * estados del vertical (canTransition), no a mano.
 */

export const dynamic = "force-dynamic";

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
    const result = await resolveBookingRequest({
      barbershopIds,
      appointmentId: params.id,
      action: accion,
    });

    if (isRequestActionError(result)) {
      if (result.code === "notFound") {
        return NextResponse.json({ error: "No encontramos esa solicitud" }, { status: 404 });
      }
      if (result.code === "expired") {
        return NextResponse.json(
          { error: "Esa solicitud venció sin respuesta: su hora ya pasó.", code: "EXPIRED" },
          { status: 409 },
        );
      }
      return NextResponse.json({ error: "Esa solicitud ya se resolvió" }, { status: 409 });
    }
    // `notified`: ¿le va a llegar aviso al cliente? false → el dueño le avisa él.
    return NextResponse.json({ ok: true, status: result.status, notified: result.notified });
  } catch (err) {
    console.error("[barber/booking-requests/:id] error:", err);
    return NextResponse.json({ error: "No pudimos guardar el cambio" }, { status: 500 });
  }
}
