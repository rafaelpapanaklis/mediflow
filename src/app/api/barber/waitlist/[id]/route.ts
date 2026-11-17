import { NextResponse } from "next/server";
import { getAccessibleBranchIds, getBarberContext } from "@/lib/barber-auth";
import { hasBarberPermission } from "@/lib/barber/permissions";
import { cancelWaitlistEntry, waitlistScope } from "@/lib/barber/lista-espera";

/**
 * DELETE /api/barber/waitlist/[id] — quitar a alguien de la lista de espera
 * (queda como «quitado» en el historial; no se borra la fila). La
 * pertenencia va en el WHERE: id + sedes accesibles (+ su barbero si el rol
 * es Barbero).
 */

export const dynamic = "force-dynamic";

export async function DELETE(_req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const scope = waitlistScope({
    role: ctx.role,
    canManage: hasBarberPermission({ role: ctx.role, permissionsOverride: ctx.user.permissionsOverride }, "waitlist.manage"),
    ownBarberId: ctx.barber?.id ?? null,
  });
  if (!scope) return NextResponse.json({ error: "Sin permiso" }, { status: 403 });
  try {
    const barbershopIds = await getAccessibleBranchIds(ctx);
    const r = await cancelWaitlistEntry({ barbershopIds, scope, id: params.id });
    if (!r.ok) {
      return r.code === "notFound"
        ? NextResponse.json({ error: "No encontramos a esa persona en la lista" }, { status: 404 })
        : NextResponse.json({ error: "Esa entrada ya no está esperando" }, { status: 409 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[barber/waitlist/:id] error:", err);
    return NextResponse.json({ error: "No pudimos guardar el cambio" }, { status: 500 });
  }
}
