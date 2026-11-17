import { NextResponse } from "next/server";
import { getBarberContext } from "@/lib/barber-auth";
import { assertBarberFeature, moneyErrorResponse } from "@/lib/barber/cash";
import { saveGiftCardSettings } from "@/lib/barber/regalo";

export const dynamic = "force-dynamic";

// PUT /api/barber/gift-cards/settings { presets: number[], allowCustom: boolean }
// → los montos fijos de la sede (giftcards.manage).
export async function PUT(req: Request) {
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  try {
    await assertBarberFeature(ctx, "cash");
    const body = (await req.json().catch(() => ({}))) as { presets?: unknown; allowCustom?: unknown };
    const settings = await saveGiftCardSettings(ctx, body);
    return NextResponse.json({ settings });
  } catch (e) {
    return moneyErrorResponse(e);
  }
}
