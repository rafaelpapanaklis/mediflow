import { type NextRequest, NextResponse } from "next/server";
import { getBarberContext } from "@/lib/barber-auth";
import { assertBarberFeature, moneyErrorResponse } from "@/lib/barber/cash";
import { lookupGiftCard } from "@/lib/barber/regalo";

export const dynamic = "force-dynamic";

// GET /api/barber/gift-cards/lookup?code= → saldo y vigencia de una tarjeta de
// ESTA sede, para cobrar con ella (cash.manage). 404 si no existe aquí.
export async function GET(req: NextRequest) {
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  try {
    await assertBarberFeature(ctx, "cash");
    const card = await lookupGiftCard(ctx, req.nextUrl.searchParams.get("code"));
    if (!card) return NextResponse.json({ error: "No encontramos esa tarjeta en esta sucursal", code: "GIFT_CARD_NOT_FOUND" }, { status: 404 });
    return NextResponse.json(card, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return moneyErrorResponse(e);
  }
}
