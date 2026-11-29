import { NextRequest, NextResponse } from "next/server";
import { getBarberContext } from "@/lib/barber-auth";
import { barberApiError, barberUnauthorized } from "@/lib/barber/branches";
import { updateMember } from "@/lib/barber/team";
import { eliminarCuenta, impactoEliminarCuenta } from "@/lib/barber/eliminar-cuenta";
import { respuestaSiVerComo } from "@/lib/barber/ver-como";

// /api/barber/team/members/[id]
//   PATCH  — nombre, rol, ficha ligada, alta/baja (isActive). La baja se
//            puede revertir.
//   GET    — lo que registró la cuenta y qué se queda (conteos para el
//            diálogo «Eliminar cuenta»).
//   DELETE — ELIMINA la cuenta para siempre (ws6-t2, 28-nov): body
//            { confirmacion: "eliminar" }. Se borra su acceso al panel; lo que
//            registró se queda como «Usuario eliminado (nombre)»; su ficha de
//            barbero, si tenía, se queda. Ver src/lib/barber/eliminar-cuenta.ts.
//            (Antes DELETE era la baja; la pantalla siempre usó PATCH.)
// Las tres exigen team.manage y que la cuenta sea de una sede que la sesión
// alcanza (si no, 404). El CORREO no se edita aquí: es la identidad de
// acceso (ver team.ts).

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const ctx = await getBarberContext();
    if (!ctx) return barberUnauthorized();
    const body = await req.json().catch(() => null);
    if (!body) return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
    const member = await updateMember(ctx, params.id, body);
    return NextResponse.json({ member });
  } catch (err) {
    return barberApiError(err, "team/members/[id]:PATCH");
  }
}

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const ctx = await getBarberContext();
    if (!ctx) return barberUnauthorized();
    const impacto = await impactoEliminarCuenta(ctx, params.id);
    return NextResponse.json({ impacto });
  } catch (err) {
    return barberApiError(err, "team/members/[id]:GET");
  }
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const ctx = await getBarberContext();
    if (!ctx) return barberUnauthorized();
    // Desde «Ver como barbería» (admin de DaleControl) no se elimina nada para siempre.
    const bloqueo = respuestaSiVerComo(ctx);
    if (bloqueo) return bloqueo;
    const body = (await req.json().catch(() => null)) as { confirmacion?: unknown } | null;
    const hecho = await eliminarCuenta(ctx, params.id, body?.confirmacion);
    return NextResponse.json({
      ok: true,
      memberId: hecho.memberId,
      barbero: hecho.barbero,
      registros: hecho.registros,
      acceso: hecho.acceso,
      google: hecho.google,
      mercadoPago: hecho.mercadoPago,
    });
  } catch (err) {
    return barberApiError(err, "team/members/[id]:DELETE");
  }
}
