import { type NextRequest, NextResponse } from "next/server";
import { getBarberContext } from "@/lib/barber-auth";
import { checadorErrorResponse, getChecadorBoard, getChecadorReport } from "@/lib/barber/checador";

export const dynamic = "force-dynamic";

// GET /api/barber/checador            → tablero de hoy (quién está dentro).
// GET /api/barber/checador?week=YYYY-MM-DD[&barberId=…] → reporte de la semana.
// Permisos y alcance: timeclockAccess (un Barbero solo ve lo suyo).
export async function GET(req: NextRequest) {
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  if (!ctx.barbershop.isActive) return NextResponse.json({ error: "Esta barbería está desactivada." }, { status: 403 });
  try {
    const url = new URL(req.url);
    const week = url.searchParams.get("week");
    if (week !== null) {
      return NextResponse.json(await getChecadorReport(ctx, { week, barberId: url.searchParams.get("barberId") }));
    }
    return NextResponse.json(await getChecadorBoard(ctx));
  } catch (e) {
    return checadorErrorResponse(e);
  }
}
