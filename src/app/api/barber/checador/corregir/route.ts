import { type NextRequest, NextResponse } from "next/server";
import { getBarberContext } from "@/lib/barber-auth";
import { addPunch, checadorErrorResponse, correctPunch, setTolerance } from "@/lib/barber/checador";

export const dynamic = "force-dynamic";

// POST /api/barber/checador/corregir — SOLO Dueño/Encargado (timeclock.edit), con nota.
//   { action: "edit", punchId, kind?, day?, time?, note }  → cambia hora/tipo
//   { action: "void", punchId, note }                      → anula la marca
//   { action: "add", barberId, kind, day, time, note }     → agrega una que faltó
//   { action: "tolerance", minutes }                       → tolerancia de retardo
// Todo queda en el historial (barber_time_punch_edits) salvo la tolerancia.
export async function POST(req: NextRequest) {
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  if (!ctx.barbershop.isActive) return NextResponse.json({ error: "Esta barbería está desactivada." }, { status: 403 });
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    switch (body.action) {
      case "edit":
        await correctPunch(ctx, { punchId: body.punchId, kind: body.kind, day: body.day, time: body.time, note: body.note });
        return NextResponse.json({ ok: true });
      case "void":
        await correctPunch(ctx, { punchId: body.punchId, void: true, note: body.note });
        return NextResponse.json({ ok: true });
      case "add":
        return NextResponse.json(await addPunch(ctx, { barberId: body.barberId, kind: body.kind, day: body.day, time: body.time, note: body.note }));
      case "tolerance":
        return NextResponse.json({ tolerance: await setTolerance(ctx, body.minutes) });
      default:
        return NextResponse.json({ error: "Acción inválida" }, { status: 400 });
    }
  } catch (e) {
    return checadorErrorResponse(e);
  }
}
