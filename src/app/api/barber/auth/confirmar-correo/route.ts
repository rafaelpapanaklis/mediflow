import { NextRequest, NextResponse } from "next/server";
import { origenPublicoDe } from "@/lib/url-publica";
import { origenParaEnlaceDeAuth } from "@/lib/auth/origen-de-enlaces";
import {
  confirmarCorreoConToken,
  correoPendienteDeLaSesion,
  enviarLigaDeConfirmacion,
} from "@/lib/barber/correo-confirmacion";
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

/**
 * POST /api/barber/auth/confirmar-correo — «Mandar otra liga» desde
 * Suscripción (revisión r1 de seguridad, m4). Solo para la sesión de AHORA y
 * a SU correo: no lee ningún correo del cuerpo, así que no sirve para mandar
 * ligas a buzones ajenos. Los topes por correo viven en enviarLigaDeConfirmacion.
 *
 *   200 { ok: true, sent: boolean, pending: boolean }
 *   401 sin sesión
 */
export async function POST(request: NextRequest) {
  const correo = await correoPendienteDeLaSesion();
  if (!correo.email) return NextResponse.json({ error: "Inicia sesión.", code: "NO_SESSION" }, { status: 401 });
  if (!correo.pendiente) return NextResponse.json({ ok: true, sent: false, pending: false });
  const sent = await enviarLigaDeConfirmacion(correo.email, origenParaEnlaceDeAuth(request.headers.get("origin")));
  return NextResponse.json({ ok: true, sent, pending: true });
}
