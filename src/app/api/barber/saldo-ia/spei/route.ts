import { NextResponse } from "next/server";
import { respuestaSiVerComo } from "@/lib/barber/ver-como";
import { registrarAvisoSpei } from "@/lib/barber/saldo-ia-recarga";
import { abrirSaldoIa, jsonError, leerCuerpo, respuestaDeError } from "../_gate";

// POST /api/barber/saldo-ia/spei { amountCents, referencia } — «ya
// transferí». No toca el saldo: queda en revisión hasta que DaleControl lo
// confirma en /admin/barberias (y ahí se abona una sola vez). Solo Dueño.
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
    const r = await registrarAvisoSpei({
      rootId: g.rootId,
      amountCents: body.amountCents,
      referencia: body.referencia,
      userId: g.ctx.barberUserId,
    });
    return NextResponse.json({ ok: true, ...r }, { status: 201 });
  } catch (err) {
    return respuestaDeError(err, "spei");
  }
}
