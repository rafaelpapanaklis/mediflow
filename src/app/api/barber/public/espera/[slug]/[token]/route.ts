import { NextRequest, NextResponse } from "next/server";
import { persistentRateLimit } from "@/lib/failban";
import { isBookingGateOk, resolveBookingGate } from "@/lib/barber/booking";
import { bookFromWaitlist, isWaitlistBookError } from "@/lib/barber/lista-espera";

/**
 * POST /api/barber/public/espera/[slug]/[token] — apartar el hueco desde la
 * liga de la lista de espera (ws6-t4). Body: { time: "HH:MM" }.
 *
 * El token es el secreto que llegó por WhatsApp; con él se reserva a nombre
 * de la entrada (nombre, teléfono, día, barbero y servicios de la lista). La
 * reserva es la de siempre (createPublicBooking): candado, tope por teléfono
 * y la política de la barbería. El que llega segundo al mismo hueco recibe
 * `taken` («ya lo tomaron»).
 */

export const dynamic = "force-dynamic";

const RL = { limit: 20, windowSec: 600 };

type Ui = { status: number; code: string; message: string };

/**
 * Bloqueado, tope de citas vivas, otro nombre a esa hora o el tope diario:
 * UNA sola respuesta (como en la reserva), sin decir cuál.
 */
const PHONE_UNAVAILABLE: Ui = {
  status: 409,
  code: "phoneUnavailable",
  message: "No podemos apartar en línea con este número. Escríbele o llama a la barbería.",
};

const ERROR_UI: Partial<Record<string, Ui>> = {
  taken: { status: 409, code: "taken", message: "Ya lo tomaron: alguien de la lista lo apartó primero." },
  closed: { status: 409, code: "closed", message: "Esta lista de espera ya cerró." },
  notFound: { status: 404, code: "notFound", message: "No encontramos esta liga." },
  badRequest: { status: 400, code: "badRequest", message: "Elige un horario de la lista." },
  noServices: { status: 409, code: "noServices", message: "Ese servicio ya no está disponible. Escríbele a la barbería." },
  tooFar: { status: 409, code: "closed", message: "Esta lista de espera ya cerró." },
};

export async function POST(req: NextRequest, props: { params: Promise<{ slug: string; token: string }> }) {
  const params = await props.params;
  try {
    const limited = await persistentRateLimit(req, { ...RL, scope: "barber-public-waitlist-book" });
    if (limited) return limited;

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const gate = await resolveBookingGate(params.slug);
    if (!isBookingGateOk(gate)) {
      return NextResponse.json({ error: "Esta barbería no está recibiendo reservas en línea.", code: "closed" }, { status: 404 });
    }
    const result = await bookFromWaitlist({
      shop: gate.shop,
      token: params.token,
      time: typeof body?.time === "string" ? body.time : "",
    });
    if (isWaitlistBookError(result)) {
      const ui = ERROR_UI[result.code] ?? PHONE_UNAVAILABLE;
      return NextResponse.json({ error: ui.message, code: ui.code }, { status: ui.status });
    }
    return NextResponse.json({
      ok: true,
      reference: result.reference,
      status: result.status,
      startAt: result.startAt,
      barberName: result.barberName,
    });
  } catch (err) {
    console.error("[barber/public/espera/token] error:", err);
    return NextResponse.json({ error: "No pudimos apartar el lugar. Intenta de nuevo." }, { status: 500 });
  }
}
