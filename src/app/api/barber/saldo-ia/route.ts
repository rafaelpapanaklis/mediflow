import { NextResponse } from "next/server";
import { respuestaSiVerComo } from "@/lib/barber/ver-como";
import { estadoSaldoIa, guardarAjustesSaldoIa } from "@/lib/barber/saldo-ia-panel";
import { abrirSaldoIa, jsonError, leerCuerpo, respuestaDeError } from "./_gate";

// GET   /api/barber/saldo-ia — saldo, recargas, consumo y ajustes (solo Dueño).
// PATCH /api/barber/saldo-ia — auto-recarga y aviso de saldo bajo.
// La raíz (dueña del monedero) sale de la sesión; nada del body la elige.
export const dynamic = "force-dynamic";

export async function GET() {
  const g = await abrirSaldoIa();
  if (!g.ok) return g.response;
  try {
    return NextResponse.json(await estadoSaldoIa(g.rootId, { crear: true }));
  } catch (err) {
    return respuestaDeError(err, "GET");
  }
}

export async function PATCH(req: Request) {
  const g = await abrirSaldoIa();
  if (!g.ok) return g.response;
  // «Ver como barbería»: el admin mira, no enciende la auto-recarga del Dueño.
  const vc = respuestaSiVerComo(g.ctx);
  if (vc) return vc;
  const body = await leerCuerpo(req);
  if (!body) return jsonError("Cuerpo inválido", 400);
  try {
    const r = await guardarAjustesSaldoIa(g.rootId, {
      autoRecarga: body.autoRecarga,
      montoCents: body.montoCents,
      umbralCents: body.umbralCents,
      avisoSaldoBajoCents: body.avisoSaldoBajoCents,
    });
    if (!r.ok) return jsonError(r.error ?? "No se pudo guardar.", 400);
    return NextResponse.json(await estadoSaldoIa(g.rootId, { crear: false }));
  } catch (err) {
    return respuestaDeError(err, "PATCH");
  }
}
