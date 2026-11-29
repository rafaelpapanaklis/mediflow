import { NextRequest, NextResponse } from "next/server";
import { persistentRateLimit } from "@/lib/failban";
import { checkBarberCaptcha } from "@/lib/barber/captcha";
import { BARBER_CAPTCHA_ACTIONS } from "@/lib/barber/captcha-core";
import { isBookingGateOk, resolveBookingGate } from "@/lib/barber/booking";
import { isWaitlistJoinError, joinWaitlist, type WaitlistJoinErrorCode } from "@/lib/barber/lista-espera";

/**
 * POST /api/barber/public/espera/[slug] — apuntarse en la LISTA DE ESPERA
 * desde la reserva pública, cuando no hay hueco el día que el cliente quiere
 * (ws6-t4, 17-nov-2026).
 *
 * Mismos frenos que la reserva: barbería por el slug (nunca un id del
 * navegador), freno por IP, campo trampa `website`, captcha y nombre/teléfono
 * con las reglas de la reserva. Sin captcha verificado, a un teléfono sin
 * historial no se le mandará WhatsApp (queda en la lista para que la
 * barbería le llame). Bloqueado o con demasiadas entradas: una sola
 * respuesta, sin decir cuál.
 */

export const dynamic = "force-dynamic";

const RL = { limit: 20, windowSec: 600 };

const ERROR_UI: Record<WaitlistJoinErrorCode, { status: number; message: string }> = {
  notReady: { status: 403, message: "Esta barbería no tiene lista de espera." },
  off: { status: 403, message: "Esta barbería no tiene lista de espera." },
  badRequest: { status: 400, message: "Revisa los datos e intenta de nuevo." },
  badDate: { status: 400, message: "Elige un día de hoy en adelante (hasta 60 días)." },
  badName: { status: 400, message: "Escribe tu nombre solo con letras." },
  badPhone: { status: 400, message: "Escribe tu WhatsApp: 10 dígitos si es de México, o elige tu país y escríbelo con su número completo." },
  noServices: { status: 400, message: "Elige al menos un servicio disponible." },
  badBarber: { status: 409, message: "Ese barbero ya no está disponible. Elige otro, porfa." },
  phoneUnavailable: {
    status: 409,
    message: "No podemos apuntar este número en línea. Escríbele o llama a la barbería.",
  },
};

export async function POST(req: NextRequest, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  try {
    const limited = await persistentRateLimit(req, {
      ...RL,
      scope: `barber-public-waitlist:${String(params.slug ?? "").toLowerCase()}`,
    });
    if (limited) return limited;

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Solicitud inválida" }, { status: 400 });
    }
    // Campo trampa: éxito falso, como en la reserva.
    if (typeof body.website === "string" && body.website.trim() !== "") {
      return NextResponse.json({ ok: true, date: typeof body.date === "string" ? body.date : null });
    }

    const captcha = await checkBarberCaptcha(req, body.captchaToken, BARBER_CAPTCHA_ACTIONS.waitlist);
    if (captcha.response) return captcha.response;

    const gate = await resolveBookingGate(params.slug);
    if (!isBookingGateOk(gate)) {
      return NextResponse.json({ error: "Esta barbería no está recibiendo reservas en línea." }, { status: 404 });
    }

    const result = await joinWaitlist({
      shop: { id: gate.shop.id, timezone: gate.shop.timezone },
      dateISO: typeof body.date === "string" ? body.date : "",
      barberId: typeof body.barberId === "string" ? body.barberId : null,
      serviceIds: Array.isArray(body.serviceIds)
        ? (body.serviceIds as unknown[]).filter((v): v is string => typeof v === "string")
        : [],
      clientName: typeof body.name === "string" ? body.name : "",
      phone: typeof body.phone === "string" ? body.phone : "",
      // País del teléfono (ISO-2). Vacío = México, como siempre (t1-m5).
      phoneCountry: typeof body.phoneCountry === "string" ? body.phoneCountry : null,
      source: "PUBLIC",
      humanVerified: captcha.verified,
    });
    if (isWaitlistJoinError(result)) {
      const ui = ERROR_UI[result.error];
      return NextResponse.json({ error: ui.message, code: result.error }, { status: ui.status });
    }
    // Ni el token ni el id salen aquí: la liga le llega por WhatsApp a ESE
    // número (así nadie aparta a nombre de un teléfono ajeno).
    return NextResponse.json({ ok: true, date: result.dateISO, duplicate: result.duplicate });
  } catch (err) {
    console.error("[barber/public/espera] error:", err);
    return NextResponse.json({ error: "No pudimos apuntarte. Intenta de nuevo." }, { status: 500 });
  }
}
