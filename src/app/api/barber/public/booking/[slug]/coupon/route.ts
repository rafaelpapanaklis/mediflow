import { NextRequest, NextResponse } from "next/server";
import { persistentRateLimit } from "@/lib/failban";
import { isBookingGateOk, resolveBookingGate } from "@/lib/barber/booking";
import { previewCouponForBooking } from "@/lib/barber/cupones";

export const dynamic = "force-dynamic";

/**
 * GET /api/barber/public/booking/[slug]/coupon?code=&services=a,b&phone=
 * (ws6-t1 regalo, idea 16) — VISTA PREVIA del cupón en la reserva pública:
 * cuánto descuenta a los servicios elegidos. No aparta nada (eso pasa al
 * reservar, dentro de la transacción). La barbería sale del slug; nunca de
 * un id del navegador. Freno por IP para que nadie adivine códigos a ráfagas.
 */
const RL = { limit: 30, windowSec: 600 };

export async function GET(req: NextRequest, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  try {
    const limited = await persistentRateLimit(req, { ...RL, scope: `barber-public-coupon:${String(params.slug ?? "").toLowerCase()}` });
    if (limited) return limited;
    const gate = await resolveBookingGate(params.slug);
    if (!isBookingGateOk(gate)) return NextResponse.json({ ok: false, error: "No encontramos esta barbería." }, { status: 404 });
    const sp = req.nextUrl.searchParams;
    const preview = await previewCouponForBooking(gate.shop.id, {
      code: sp.get("code") ?? "",
      serviceIds: (sp.get("services") ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 20),
      phone: sp.get("phone"),
      // Barbero elegido (idea 9: su precio). La sede la decide el slug: un id ajeno no cambia nada.
      barberId: sp.get("barber"),
    });
    // Lo que sale: solo el cupón y los montos (nada de ids ni usos de nadie).
    return NextResponse.json(
      preview.ok
        ? { ok: true, code: preview.code, discount: preview.discount, total: preview.total, totalAfter: preview.totalAfter }
        : { ok: false, code: preview.error, error: preview.message },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error("[barber/public/booking/coupon] error:", err);
    return NextResponse.json({ ok: false, error: "No pudimos revisar el cupón." }, { status: 500 });
  }
}
