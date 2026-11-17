import { type NextRequest, NextResponse } from "next/server";
import { getBarberContext } from "@/lib/barber-auth";
import { checadorErrorResponse, punch } from "@/lib/barber/checador";

export const dynamic = "force-dynamic";

// POST /api/barber/checador/marcar { barberId?, expected: "IN" | "OUT" }
// Sin barberId = la ficha propia (timeclock.own). Con barberId de otro =
// Recepción o arriba (timeclock.punch); queda quién lo hizo.
export async function POST(req: NextRequest) {
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  if (!ctx.barbershop.isActive) return NextResponse.json({ error: "Esta barbería está desactivada." }, { status: 403 });
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    return NextResponse.json(await punch(ctx, { barberId: body.barberId, expected: body.expected }));
  } catch (e) {
    return checadorErrorResponse(e);
  }
}
