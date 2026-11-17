import { NextResponse } from "next/server";
import { getBarberContext } from "@/lib/barber-auth";
import { assertBarberFeature, moneyErrorResponse } from "@/lib/barber/cash";
import { getGiftCardDetail, updateGiftCardExpiry } from "@/lib/barber/regalo";

export const dynamic = "force-dynamic";

// GET /api/barber/gift-cards/[id] → la tarjeta, su historia de usos y la liga
// wa.me (cash.view). Una tarjeta de otra sede responde 404.
export async function GET(_req: Request, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  try {
    await assertBarberFeature(ctx, "cash");
    const detail = await getGiftCardDetail(ctx, id);
    if (!detail) return NextResponse.json({ error: "Tarjeta no encontrada", code: "GIFT_CARD_NOT_FOUND" }, { status: 404 });
    return NextResponse.json(detail, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return moneyErrorResponse(e);
  }
}

// PATCH /api/barber/gift-cards/[id] { expiresOn: "YYYY-MM-DD" | null } →
// cambia o quita el vencimiento (giftcards.manage).
export async function PATCH(req: Request, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  try {
    await assertBarberFeature(ctx, "cash");
    const body = (await req.json().catch(() => ({}))) as { expiresOn?: unknown };
    const card = await updateGiftCardExpiry(ctx, id, body.expiresOn ?? null);
    return NextResponse.json({ card });
  } catch (e) {
    return moneyErrorResponse(e);
  }
}
