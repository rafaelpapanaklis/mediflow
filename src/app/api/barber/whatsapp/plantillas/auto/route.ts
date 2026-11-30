// POST /api/barber/whatsapp/plantillas/auto → la pantalla WhatsApp lo llama
// al abrirse. Si a la WABA de la barbería de la sesión le toca pasada (como
// mucho 1 vez por hora, candado en la base), da de alta las que falten.
//
// La barbería SIEMPRE sale de la sesión (openWaGate); el navegador solo puede
// mandar la sede, que openWaGate valida contra las que la sesión alcanza.
// Basta con ver WhatsApp (whatsapp.view): no se elige nada, solo se completa
// el catálogo, igual que al conectar.
import { NextResponse } from "next/server";
import { runBarberTemplateAutoForShop } from "@/lib/barber/wa-plantillas-auto";
import { asString, jsonError, openWaGate, readJson } from "../../_server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(req: Request) {
  const body = await readJson(req);
  const gate = await openWaGate({ permission: "whatsapp.view", branchId: asString(body?.branchId) });
  if (gate.response) return gate.response;
  try {
    // Corta de pedir plantillas antes del maxDuration (lo que falte, la próxima).
    const r = await runBarberTemplateAutoForShop(gate.gate.shopId, { source: "screen", deadline: Date.now() + 90_000 });
    return NextResponse.json({
      ran: r.ran,
      skipped: r.skipped ?? null,
      created: r.created.length,
      failed: r.failed.length,
    });
  } catch (err) {
    console.error("[POST barber/whatsapp/plantillas/auto]", err);
    return jsonError("No se pudieron revisar las plantillas.", 500);
  }
}
