import { NextResponse } from "next/server";
import { respuestaSiVerComo } from "@/lib/barber/ver-como";
import { procesarSesionSaldoIa } from "@/lib/barber/saldo-ia-recarga";
import { abrirSaldoIa, jsonError, leerCuerpo, respuestaDeError } from "../../_gate";

// POST /api/barber/saldo-ia/stripe/confirmar { sesion } — al volver de
// Stripe, por si el webhook tarda (o no está configurado). Relee la sesión
// con el cliente de barber, exige que sea de ESTA raíz y abona con el mismo
// candado que el webhook (payment_intent): nunca dos veces. Solo Dueño.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const g = await abrirSaldoIa();
  if (!g.ok) return g.response;
  const vc = respuestaSiVerComo(g.ctx);
  if (vc) return vc;
  const body = await leerCuerpo(req);
  const sesion = typeof body?.sesion === "string" ? body.sesion.trim() : "";
  if (!/^cs_[A-Za-z0-9_]{6,200}$/.test(sesion)) return jsonError("Sesión inválida", 400);
  try {
    const r = await procesarSesionSaldoIa(sesion, { rootEsperado: g.rootId });
    if (r.tipo === "ajena") return jsonError("Esa sesión de pago no es de tu barbería.", 404);
    return NextResponse.json(r);
  } catch (err) {
    return respuestaDeError(err, "stripe/confirmar");
  }
}
