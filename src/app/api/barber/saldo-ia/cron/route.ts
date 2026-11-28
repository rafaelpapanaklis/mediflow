import { NextResponse } from "next/server";
import { cronAuthorized } from "../../whatsapp/_server";
import { correrCronSaldoIa } from "@/lib/barber/saldo-ia-cron";
import { avisarFalloCron, avisoDeSaldoIa, mensajeDeError } from "@/lib/barber/cron-avisos";

// GET /api/barber/saldo-ia/cron — auto-recargas pendientes y bajo el umbral,
// aviso de saldo bajo (una vez por cruce) y limpieza de reservas. Mismo
// candado que el despacho de WhatsApp de barber: Authorization Bearer
// CRON_SECRET (sin la variable, 503). Se programa en vercel.json (PARA LA
// UNIÓN: vercel.json no es de barber).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request) {
  const denied = cronAuthorized(req);
  if (denied) return denied;
  try {
    const base = (process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXT_PUBLIC_SITE_URL ?? new URL(req.url).origin).replace(/\/+$/, "");
    const r = await correrCronSaldoIa(base);
    return NextResponse.json({ ok: true, ...r, timestamp: new Date().toISOString() });
  } catch (err) {
    console.error("[barber/saldo-ia/cron] error:", (err as Error)?.message ?? err);
    // ws6-t5 · m1: avisa a DaleControl (uno por hora como mucho).
    await avisarFalloCron(avisoDeSaldoIa(mensajeDeError(err)));
    return NextResponse.json({ error: "Error en el cron del Saldo IA" }, { status: 500 });
  }
}
