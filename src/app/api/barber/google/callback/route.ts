import { NextRequest, NextResponse } from "next/server";
import { getBarberContext } from "@/lib/barber-auth";
import {
  BARBER_GOOGLE_ANCHOR,
  BARBER_GOOGLE_COOKIE,
  BARBER_GOOGLE_COOKIE_PATH,
  BARBER_GOOGLE_SETTINGS_PATH,
  configGoogleBarber,
  desempacarIda,
  mismoState,
  permisoConcedido,
} from "@/lib/barber/google-calendar-core";
import {
  canjearCodigo,
  guardarConexionGoogle,
  subirCitasFuturasEnSegundoPlano,
} from "@/lib/barber/google-calendar";
import { puertaGoogle } from "../_gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/barber/google/callback — ws6-t1 (idea 14).
 *
 * ⚠️ Esta URL exacta (dominio de la app + /api/barber/google/callback, o lo
 * que diga BARBER_GOOGLE_REDIRECT_URI) es la «URI de redireccionamiento
 * autorizada» del cliente OAuth de BARBER en Google Cloud.
 *
 * Solo conecta si: el `state` coincide con el de la cookie, la sesión es la
 * MISMA persona que salió, sigue siendo el MISMO barbero (activo, con
 * permiso) y Google concedió el permiso de eventos. El token se guarda
 * cifrado y no sale de aquí. Al conectar se suben sus citas futuras.
 */
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const pantalla = `${url.origin}${BARBER_GOOGLE_SETTINGS_PATH}`;
  const volver = (q: string) => {
    const res = NextResponse.redirect(`${pantalla}?${q}#${BARBER_GOOGLE_ANCHOR}`);
    res.cookies.set(BARBER_GOOGLE_COOKIE, "", { path: BARBER_GOOGLE_COOKIE_PATH, maxAge: 0 });
    return res;
  };

  const ida = desempacarIda(req.cookies.get(BARBER_GOOGLE_COOKIE)?.value);
  if (!ida || !mismoState(ida.state, url.searchParams.get("state"))) {
    return volver("google=error&motivo=estado");
  }
  const code = url.searchParams.get("code");
  if (url.searchParams.get("error") || !code) return volver("google=cancelado");

  const ctx = await getBarberContext();
  if (!ctx || ctx.barberUserId !== ida.barberUserId) return volver("google=error&motivo=sesion");
  const puerta = puertaGoogle(ctx);
  if ("motivo" in puerta) return volver(`google=error&motivo=${puerta.motivo}`);
  if (puerta.barberId !== ida.barberId || puerta.barbershopId !== ida.barbershopId) {
    return volver("google=error&motivo=sesion");
  }
  if (!configGoogleBarber()) return volver("google=error&motivo=plataforma");

  let tokens;
  try {
    tokens = await canjearCodigo(code, ida.verifier);
  } catch (e) {
    console.error(`[barber-google-oauth] canje fallido (barbero ${puerta.barberId}): ${(e as Error).message}`);
    return volver("google=error&motivo=canje");
  }
  // Google deja desmarcar el permiso de Calendar al autorizar: sin él no hay nada que hacer.
  if (!permisoConcedido(tokens.scope)) return volver("google=error&motivo=alcance");

  try {
    await guardarConexionGoogle({
      barberId: puerta.barberId,
      barbershopId: puerta.barbershopId,
      barberUserId: puerta.barberUserId,
      tokens,
    });
  } catch (e) {
    console.error(`[barber-google-oauth] no se guardó la conexión (barbero ${puerta.barberId}): ${(e as Error).message}`);
    return volver("google=error&motivo=guardar");
  }
  subirCitasFuturasEnSegundoPlano(puerta.barbershopId, puerta.barberId);
  return volver("google=conectado");
}
