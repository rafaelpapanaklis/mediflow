import { type NextRequest, NextResponse } from "next/server";
import { getBarberContext } from "@/lib/barber-auth";
import { assertBarberFeature, moneyErrorResponse } from "@/lib/barber/cash";
import { lookupCoupon } from "@/lib/barber/cupones";

export const dynamic = "force-dynamic";

// GET /api/barber/coupons/lookup?code= → la regla del cupón de ESTA sede para
// enseñar el descuento en el cobro (cash.manage). 404 si no existe aquí.
export async function GET(req: NextRequest) {
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  try {
    await assertBarberFeature(ctx, "cash");
    const c = await lookupCoupon(ctx, req.nextUrl.searchParams.get("code"));
    if (!c) return NextResponse.json({ error: "Ese cupón no existe", code: "COUPON_NOT_FOUND" }, { status: 404 });
    return NextResponse.json(c, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return moneyErrorResponse(e);
  }
}
