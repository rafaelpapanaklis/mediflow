import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getBarberContext } from "@/lib/barber-auth";
import { barberApiError, barberUnauthorized } from "@/lib/barber/branches";
import { updateBarberProfile } from "@/lib/barber/team";
import { eliminarBarbero, impactoEliminarBarbero } from "@/lib/barber/eliminar-barbero";
import { rutaReservaBarberia, rutaWebBarberia } from "@/lib/barber/landing";
import { respuestaSiVerComo } from "@/lib/barber/ver-como";

// /api/barber/team/barbers/[id]
//   PATCH  — edita la ficha (datos y esquema de pago). Dar de baja sigue
//            siendo isActive:false.
//   GET    — lo que se perdería al eliminarlo (conteos para el diálogo).
//   DELETE — lo elimina PARA SIEMPRE (ws6-t1, 27-nov): body { confirmacion:
//            "eliminar" }. Citas, clientes, ventas y caja quedan «sin
//            barbero»; ver src/lib/barber/eliminar-barbero.ts.
// Las tres exigen barbers.manage y que el barbero sea de una sede que la
// sesión alcanza (si no, 404).

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const ctx = await getBarberContext();
    if (!ctx) return barberUnauthorized();
    const body = await req.json().catch(() => null);
    if (!body) return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
    const barber = await updateBarberProfile(ctx, params.id, body);
    return NextResponse.json({ barber });
  } catch (err) {
    return barberApiError(err, "team/barbers/[id]:PATCH");
  }
}

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const ctx = await getBarberContext();
    if (!ctx) return barberUnauthorized();
    const impacto = await impactoEliminarBarbero(ctx, params.id);
    return NextResponse.json({ impacto });
  } catch (err) {
    return barberApiError(err, "team/barbers/[id]:GET");
  }
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const ctx = await getBarberContext();
    if (!ctx) return barberUnauthorized();
    // Desde «Ver como barbería» (admin de DaleControl) no se borra nada para siempre (r1 m2).
    const bloqueo = respuestaSiVerComo(ctx);
    if (bloqueo) return bloqueo;
    const body = (await req.json().catch(() => null)) as { confirmacion?: unknown } | null;
    const hecho = await eliminarBarbero(ctx, params.id, body?.confirmacion);
    // La mini-web /b/<slug> y su reserva pintan al equipo: que deje de salir ya.
    for (const ruta of [rutaWebBarberia(hecho.slug), rutaReservaBarberia(hecho.slug)]) {
      try {
        revalidatePath(ruta);
      } catch {
        /* fuera de un request de Next (pruebas): no pasa nada */
      }
    }
    return NextResponse.json({ ok: true, barberId: hecho.barberId, clientes: hecho.clientes, filas: hecho.filas });
  } catch (err) {
    return barberApiError(err, "team/barbers/[id]:DELETE");
  }
}
