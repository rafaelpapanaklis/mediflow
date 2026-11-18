import { NextRequest, NextResponse } from "next/server";
import { verificarFirmaMp } from "@/lib/mercadopago-firma";
import { aplicarPagoMpRecarga } from "@/lib/barber/saldo-ia-recarga";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/barber/saldo-ia/mercadopago/webhook — ws6-t8.
 *
 * El `notification_url` de las RECARGAS del Saldo IA de barber:
 * `?recarga=<id>`; Mercado Pago añade `&data.id=<pago>&type=payment`. Otro
 * endpoint que el del dental (/api/webhooks/mercadopago) y que el de la
 * tienda de barber: ninguno de los dos se toca.
 *
 * Mismo contrato que esos dos (MP solo reintenta si no respondemos 2xx):
 *  · 200 — abonado, o descartado por causa determinista (no es un pago,
 *    recarga inexistente, referencia de otra recarga, no aprobado, monto o
 *    moneda distintos, ya abonado).
 *  · 401 — x-signature inválida (la MISMA verificación que el dental y la
 *    tienda: src/lib/mercadopago-firma.ts, MERCADOPAGO_WEBHOOK_SECRET).
 *  · 503 — falta el secreto: falla cerrado; MP reintenta.
 *  · 500 — transitorio (red, MP, base): MP reintenta y el abono es
 *    idempotente por id de pago.
 */
export async function POST(req: NextRequest) {
  const url = new URL(req.url);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const data = (body as { data?: { id?: unknown } }).data;
  const requestId = req.headers.get("x-request-id");

  const firma = verificarFirmaMp({
    secret: process.env.MERCADOPAGO_WEBHOOK_SECRET,
    signature: req.headers.get("x-signature"),
    requestId,
    dataIdQuery: url.searchParams.get("data.id"),
    dataIdBody: data?.id,
  });
  if ("motivo" in firma) {
    if (firma.motivo === "sin_secreto") {
      console.error("[barber-saldo-ia-mp] MERCADOPAGO_WEBHOOK_SECRET no está configurado; aviso rechazado (503)");
      return NextResponse.json({ error: "webhook not configured" }, { status: 503 });
    }
    console.error(`[barber-saldo-ia-mp] x-signature inválida (${firma.motivo}) · x-request-id=${requestId ?? "-"}`);
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }

  const tipo = texto(url.searchParams.get("type")) ?? texto(url.searchParams.get("topic")) ?? texto(body.type) ?? texto(body.topic);
  if (tipo && tipo !== "payment") return NextResponse.json({ received: true });

  const recarga = texto(url.searchParams.get("recarga"));
  if (!recarga) return NextResponse.json({ received: true });

  try {
    const r = await aplicarPagoMpRecarga(recarga, firma.paymentId);
    console.log("[barber-saldo-ia-mp]", JSON.stringify({ recarga, pago: firma.paymentId, ...r }));
  } catch (err) {
    console.error("[barber-saldo-ia-mp] error (transitorio, MP reintentará):", (err as Error).message);
    return NextResponse.json({ error: "transient failure" }, { status: 500 });
  }
  return NextResponse.json({ received: true });
}

function texto(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}
