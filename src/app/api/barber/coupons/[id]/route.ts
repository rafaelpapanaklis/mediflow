import { NextResponse } from "next/server";
import { getBarberContext } from "@/lib/barber-auth";
import { assertBarberFeature, moneyErrorResponse } from "@/lib/barber/cash";
import { saveCoupon } from "@/lib/barber/cupones";

export const dynamic = "force-dynamic";

// PATCH /api/barber/coupons/[id] → edita (o pausa) un cupón de la sede
// (coupons.manage). Uno de otra sede responde 404.
export async function PATCH(req: Request, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  try {
    await assertBarberFeature(ctx, "cash");
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    await saveCoupon(ctx, id, body);
    return NextResponse.json({ id });
  } catch (e) {
    return moneyErrorResponse(e);
  }
}
