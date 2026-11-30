// ═══════════════════════════════════════════════════════════════════════
// GET /api/barber/whatsapp/plantillas/cron → LO LLAMA EL CRON, una vez al día
// de madrugada en México (vercel.json: "15 10 * * *" = 04:15 en CDMX, UTC-6).
//
// Da de alta SOLAS las plantillas del catálogo que le falten a cada barbería
// con número propio (OWN_WABA) y, con BARBER_WA_PLATFORM_SENDER=1, a la WABA
// de la plataforma UNA vez (src/lib/barber/wa-plantillas-auto.ts).
//
//   · Mismo candado que los demás crons de barber: Authorization Bearer
//     CRON_SECRET (sin la variable, 503).
//   · Idempotente: solo pide lo que Meta no tiene; cada WABA se reclama en la
//     base y no se le pregunta dos veces en menos de una hora.
//   · Tope de barberías por corrida y de tiempo (240 s, maxDuration 300).
//   · Registro: la respuesta trae lo que hizo cada barbería y queda en
//     barber_wa_plantillas_estado."lastResult"; en el log, una línea.
// ═══════════════════════════════════════════════════════════════════════
import { NextResponse } from "next/server";
import { runBarberTemplateAutoCron } from "@/lib/barber/wa-plantillas-auto";
import { cronAuthorized, jsonError } from "../../_server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request) {
  const denied = cronAuthorized(req);
  if (denied) return denied;
  try {
    const r = await runBarberTemplateAutoCron();
    console.info(
      `[barber/wa-plantillas/cron] barberías=${r.candidates} vistas=${r.visited} conMeta=${r.ran} ` +
        `altas=${r.created} fallidas=${r.failed} parcial=${r.partial} tabla=${r.storageReady} ` +
        `plataforma=${r.platform ? (r.platform.ran ? "sí" : r.platform.skipped) : "apagada"}`,
    );
    return NextResponse.json({ ok: true, ...r, timestamp: new Date().toISOString() });
  } catch (err) {
    console.error("[barber/wa-plantillas/cron]", (err as Error)?.message ?? err);
    return jsonError("El alta automática de plantillas falló.", 500);
  }
}
