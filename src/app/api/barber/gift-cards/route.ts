import { type NextRequest, NextResponse } from "next/server";
import { getBarberContext, hasBarberPermission } from "@/lib/barber-auth";
import { assertBarberFeature, moneyErrorResponse } from "@/lib/barber/cash";
import { getGiftCardSettings, listGiftCards, sellGiftCard, type SellGiftCardInput } from "@/lib/barber/regalo";

export const dynamic = "force-dynamic";

// GET /api/barber/gift-cards?q= → tarjetas de regalo de la sede (cash.view).
// `ready: false` = falta sql/barber_tarjetas_regalo.sql (la pestaña lo avisa).
export async function GET(req: NextRequest) {
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  try {
    await assertBarberFeature(ctx, "cash");
    const cards = await listGiftCards(ctx, { q: req.nextUrl.searchParams.get("q") });
    const settings = cards === null ? null : await getGiftCardSettings(ctx.barbershopId);
    const perm = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
    return NextResponse.json(
      {
        ready: cards !== null,
        cards: cards ?? [],
        settings,
        canSell: hasBarberPermission(perm, "giftcards.sell"),
        canManage: hasBarberPermission(perm, "giftcards.manage"),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return moneyErrorResponse(e);
  }
}

// POST /api/barber/gift-cards → vende una tarjeta (giftcards.sell, turno abierto).
// Body: { amount, paymentMethod, buyerClientId?, recipientName?, recipientPhone?,
//         message?, expiresOn? }. Devuelve la tarjeta, el ticket y la liga wa.me.
export async function POST(req: NextRequest) {
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  try {
    await assertBarberFeature(ctx, "cash");
    const body = (await req.json().catch(() => ({}))) as SellGiftCardInput;
    const out = await sellGiftCard(ctx, body);
    return NextResponse.json(out, { status: 201 });
  } catch (e) {
    return moneyErrorResponse(e);
  }
}
