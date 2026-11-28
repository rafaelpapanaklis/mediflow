import { NextRequest, NextResponse } from "next/server";
import { origenPublicoDe } from "@/lib/url-publica";
import { confirmarCorreoConToken } from "@/lib/barber/correo-confirmacion";
import { BARBER_BILLING_PATH } from "@/lib/barber/marketing";

export const dynamic = "force-dynamic";

/**
 * GET /api/barber/auth/confirmar-correo?token_hash=… — la liga del correo
 * «Confirma tu correo» del alta (revisión de seguridad 28-nov, m3).
 *
 * El token es de Supabase (generateLink magiclink): un solo uso, con
 * caducidad y amarrado a ESE usuario; sirve en cualquier dispositivo. Bien →
 * se quita la marca `barber_correo_por_confirmar`, queda la sesión abierta y
 * va a Suscripción a elegir su plan. Mal (vencida, ya usada, alterada) → a
 * Suscripción igual: al intentar pagar se le manda otra liga.
 *
 * Destino FIJO: no lee `next` de la URL, no hay redirección abierta.
 */
export async function GET(request: NextRequest) {
  const origin = origenPublicoDe(request, request.url);
  const ok = await confirmarCorreoConToken(new URL(request.url).searchParams.get("token_hash"));
  return NextResponse.redirect(`${origin}${BARBER_BILLING_PATH}?correo=${ok ? "confirmado" : "liga_vencida"}`);
}
