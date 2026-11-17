import { NextRequest, NextResponse } from "next/server";
import { getBarberContext } from "@/lib/barber-auth";
import {
  BARBER_GOOGLE_ANCHOR,
  BARBER_GOOGLE_COOKIE,
  BARBER_GOOGLE_COOKIE_MAX_AGE_S,
  BARBER_GOOGLE_COOKIE_PATH,
  BARBER_GOOGLE_SETTINGS_PATH,
  aleatorioUrl,
  configGoogleBarber,
  empacarIda,
  urlDeAutorizacion,
} from "@/lib/barber/google-calendar-core";
import { puertaGoogle } from "../_gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/barber/google/conectar — ws6-t1 (idea 14).
 *
 * Manda al BARBERO a Google para que autorice a DaleControl a escribir sus
 * citas en SU calendario. Nada se guarda hasta que vuelve por el callback.
 * Es un enlace (navegación), no un fetch: cada error vuelve a Configuración
 * con `?google=error&motivo=…` y la tarjeta lo explica.
 */
export async function GET(req: NextRequest) {
  const origen = new URL(req.url).origin;
  const pantalla = `${origen}${BARBER_GOOGLE_SETTINGS_PATH}`;
  const volver = (motivo: string) =>
    NextResponse.redirect(`${pantalla}?google=error&motivo=${motivo}#${BARBER_GOOGLE_ANCHOR}`);

  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.redirect(`${origen}/barber/entrar`);
  const puerta = puertaGoogle(ctx);
  if ("motivo" in puerta) return volver(puerta.motivo);

  const cfg = configGoogleBarber();
  if (!cfg) return volver("plataforma");

  const state = aleatorioUrl(32);
  const verifier = aleatorioUrl(48);
  const res = NextResponse.redirect(urlDeAutorizacion(cfg, state, verifier));
  res.cookies.set(
    BARBER_GOOGLE_COOKIE,
    empacarIda({
      state,
      verifier,
      barbershopId: puerta.barbershopId,
      barberUserId: puerta.barberUserId,
      barberId: puerta.barberId,
    }),
    {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: BARBER_GOOGLE_COOKIE_PATH,
      maxAge: BARBER_GOOGLE_COOKIE_MAX_AGE_S,
    },
  );
  return res;
}
