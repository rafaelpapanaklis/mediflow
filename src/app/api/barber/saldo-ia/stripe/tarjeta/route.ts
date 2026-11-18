import { NextResponse } from "next/server";
import { respuestaSiVerComo } from "@/lib/barber/ver-como";
import { crearCheckoutTarjeta, quitarTarjeta } from "@/lib/barber/saldo-ia-recarga";
import { abrirSaldoIa, baseUrlDe, respuestaDeError } from "../../_gate";

// POST   /api/barber/saldo-ia/stripe/tarjeta — guardar o cambiar la tarjeta
//        de la auto-recarga (Checkout de Stripe en modo setup, sin cobrar).
// DELETE /api/barber/saldo-ia/stripe/tarjeta — olvidarla (apaga la auto-recarga).
// Solo Dueño. No toca la tarjeta de la suscripción.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const g = await abrirSaldoIa();
  if (!g.ok) return g.response;
  const vc = respuestaSiVerComo(g.ctx);
  if (vc) return vc;
  try {
    return NextResponse.json(await crearCheckoutTarjeta({ rootId: g.rootId, baseUrl: baseUrlDe(req) }));
  } catch (err) {
    return respuestaDeError(err, "stripe/tarjeta");
  }
}

export async function DELETE() {
  const g = await abrirSaldoIa();
  if (!g.ok) return g.response;
  const vc = respuestaSiVerComo(g.ctx);
  if (vc) return vc;
  try {
    await quitarTarjeta(g.rootId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return respuestaDeError(err, "stripe/tarjeta DELETE");
  }
}
