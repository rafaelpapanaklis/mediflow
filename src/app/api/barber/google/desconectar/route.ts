import { NextResponse } from "next/server";
import { getBarberContext } from "@/lib/barber-auth";
import { respuestaSiVerComo } from "@/lib/barber/ver-como";
import { desconectarGoogle, estadoGoogleBarber } from "@/lib/barber/google-calendar";
import { puertaGoogle } from "../_gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/barber/google/desconectar — ws6-t1 (idea 14).
 *
 * El barbero desconecta SU Google Calendar: se revoca en Google, se borran
 * los tokens y desde ese momento sus citas ya no llegan. Los eventos que ya
 * están en su calendario se quedan (son suyos). El barbero sale de la
 * sesión; el body no se lee.
 */
export async function POST() {
  const ctx = await getBarberContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const bloqueo = respuestaSiVerComo(ctx);
  if (bloqueo) return bloqueo;
  const puerta = puertaGoogle(ctx);
  if ("motivo" in puerta) {
    return NextResponse.json({ error: "Solo un barbero puede desconectar su Google Calendar.", code: puerta.motivo }, { status: 403 });
  }
  try {
    await desconectarGoogle(puerta.barberId);
    return NextResponse.json({ ok: true, status: await estadoGoogleBarber(puerta.barberId) });
  } catch (e) {
    console.error(`[barber-google] no se pudo desconectar (barbero ${puerta.barberId}): ${(e as Error).message}`);
    return NextResponse.json({ error: "No pudimos desconectar Google Calendar. Intenta de nuevo.", code: "error" }, { status: 500 });
  }
}
