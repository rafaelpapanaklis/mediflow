import { NextResponse } from "next/server";
import { respuestaSiVerComo } from "@/lib/barber/ver-como";
import { crearPreferenciaRecarga } from "@/lib/barber/saldo-ia-recarga";
import { abrirSaldoIa, jsonError, leerCuerpo, respuestaDeError } from "../../_gate";

// POST /api/barber/saldo-ia/mercadopago/checkout { amountCents } — recarga
// con Mercado Pago (token de PLATAFORMA, como el dental). Se abona cuando el
// aviso de MP llega a /api/barber/saldo-ia/mercadopago/webhook. Solo Dueño.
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
    return NextResponse.json(
      await crearPreferenciaRecarga({ rootId: g.rootId, amountCents: body.amountCents, userId: g.ctx.barberUserId }),
    );
  } catch (err) {
    return respuestaDeError(err, "mercadopago/checkout");
  }
}
