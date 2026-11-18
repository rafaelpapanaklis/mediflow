import { NextResponse } from "next/server";
import { respuestaSiVerComo } from "@/lib/barber/ver-como";
import { crearCheckoutRecarga } from "@/lib/barber/saldo-ia-recarga";
import { abrirSaldoIa, baseUrlDe, jsonError, leerCuerpo, respuestaDeError } from "../../_gate";

// POST /api/barber/saldo-ia/stripe/checkout { amountCents } — recarga con
// tarjeta (Stripe de barber). Se abona en el webhook de barber o al volver
// (/confirmar), idempotente por payment_intent. Solo Dueño.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const g = await abrirSaldoIa();
  if (!g.ok) return g.response;
  const vc = respuestaSiVerComo(g.ctx);
  if (vc) return vc;
  const body = await leerCuerpo(req);
  if (!body) return jsonError("Cuerpo inválido", 400);
  try {
    const { url } = await crearCheckoutRecarga({
      rootId: g.rootId,
      amountCents: body.amountCents,
      userId: g.ctx.barberUserId,
      baseUrl: baseUrlDe(req),
    });
    return NextResponse.json({ url });
  } catch (err) {
    return respuestaDeError(err, "stripe/checkout");
  }
}
