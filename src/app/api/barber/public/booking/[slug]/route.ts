import { NextRequest, NextResponse } from "next/server";
import { persistentRateLimit } from "@/lib/failban";
import { checkBarberCaptcha } from "@/lib/barber/captcha";
import { BARBER_CAPTCHA_ACTIONS } from "@/lib/barber/captcha-core";
import {
  createPublicBooking,
  isBookingError,
  isBookingGateOk,
  resolveBookingGate,
  type BookingErrorCode,
} from "@/lib/barber/booking";

/**
 * POST /api/barber/public/booking/[slug] — RESERVA PÚBLICA de barbería.
 *
 * Sin sesión, sin cuenta, sin app. La barbería SIEMPRE se resuelve por el
 * slug de la URL en el servidor: este endpoint jamás acepta un barbershopId.
 *
 * A diferencia del dental (donde una solicitud pública NO llega a ser cita
 * por sí sola), aquí la cita SÍ nace y aparta el hueco:
 * BarberAppointment admite cliente suelto y BarberClient se crea/vincula por
 * teléfono. Según la política de la barbería nace PENDING (va a la bandeja
 * de /barber/solicitudes) o CONFIRMED.
 *
 * Anti-abuso (decisión de Rafael, 15-nov-2026: «que dejen reservar a
 * cualquiera sin ningún problema» + captcha contra los bots):
 *   · captcha Cloudflare Turnstile (src/lib/barber/captcha.ts), casi
 *     invisible para una persona y verificado AQUÍ antes de crear nada;
 *     sin sus dos variables la reserva sigue como antes;
 *   · solo un freno MUY alto por IP y barbería, para ráfagas (el
 *     persistente del dental: persistentRateLimit, Upstash; sin sus
 *     variables cae a memoria — ver @/lib/failban);
 *   · tope DIARIO por barbería de teléfonos sin historial
 *     (BARBER_PUBLIC_NEW_PHONE_DAILY_CAP) SOLO cuando la reserva no quedó
 *     verificada por el captcha (sin variables, o Cloudflare sin contestar);
 *     con captcha verificado, sin tope;
 *   · tope de citas futuras vivas por teléfono (dentro de la transacción),
 *   · nombre solo con letras y teléfono mexicano real,
 *   · con la política automática, la confirmación por WhatsApp a un
 *     teléfono NUEVO sale solo si pasó el captcha (con la manual, al aceptar),
 *   · campo trampa `website` — invisible para una persona.
 */

export const dynamic = "force-dynamic";

/**
 * FRENO DE EMERGENCIA, no una traba: solo para ráfagas. Una familia reserva
 * 2-3 veces seguidas; 30 en 10 minutos desde la MISMA IP para la MISMA
 * barbería no lo hace ninguna persona, y deja pasar a todos los que comparten
 * IP de celular (CGNAT) con el de al lado. Antes eran 8 por IP para todo el
 * vertical. Contra los bots está el captcha.
 */
const RL = { limit: 30, windowSec: 600 };

/**
 * Lo que se contesta cuando el NÚMERO no puede agendar en línea. Es UNA sola
 * respuesta (mismo status, mismo texto, mismo `code`) para tres causas
 * distintas — cliente bloqueado, tope de citas vivas por teléfono y una cita
 * ya hecha a esa hora con otro nombre — porque cualquiera puede teclear el
 * teléfono de otra persona: con respuestas distintas, la página le decía a
 * un desconocido si ese número está bloqueado o cuántas citas tiene.
 */
const PHONE_UNAVAILABLE = {
  status: 409,
  code: "phoneUnavailable",
  message: "No podemos agendar en línea con este número. Escríbele o llama a la barbería.",
} as const;

const ERROR_UI: Record<BookingErrorCode, { status: number; message: string; code?: string }> = {
  shopNotFound: { status: 404, message: "No encontramos esta barbería." },
  shopInactive: { status: 403, message: "Esta barbería no está recibiendo reservas en línea." },
  planOff: { status: 403, message: "Esta barbería no está recibiendo reservas en línea." },
  badRequest: { status: 400, message: "Revisa los datos e intenta de nuevo." },
  badName: { status: 400, message: "Escribe tu nombre solo con letras." },
  badPhone: { status: 400, message: "Escribe tu WhatsApp: 10 dígitos si es de México, o elige tu país y escríbelo con su número completo." },
  noServices: { status: 400, message: "Elige al menos un servicio disponible." },
  badBarber: { status: 409, message: "Ese barbero ya no está disponible. Elige otro, porfa." },
  pastDate: { status: 400, message: "Ese horario ya pasó. Elige otro, porfa." },
  tooFar: { status: 400, message: "Esa fecha está demasiado lejos." },
  slotTaken: { status: 409, message: "Alguien acaba de tomar ese horario. Elige otro, porfa." },
  tooManyOpen: PHONE_UNAVAILABLE,
  clientBlocked: PHONE_UNAVAILABLE,
  phoneConflict: PHONE_UNAVAILABLE,
  dailyCap: {
    status: 429,
    message: "Por hoy ya no recibimos más reservas en línea. Escríbenos por WhatsApp o llámanos.",
  },
  // ws6-t1 regalo: el texto exacto (vencido, agotado, ya usado…) viaja en result.message.
  couponInvalid: { status: 409, message: "Ese cupón no se puede usar." },
  badGroup: { status: 400, message: "Escribe el nombre de cada acompañante, solo con letras." },
  groupOff: { status: 409, message: "Esta barbería todavía no recibe reservas en grupo. Reserva una por persona." },
};

/** El mensaje del tope lleva el teléfono de la barbería cuando lo hay. */
function dailyCapMessage(shopPhone: string | null): string {
  const phone = (shopPhone ?? "").trim();
  return phone
    ? `Por hoy ya no recibimos más reservas en línea. Escríbenos por WhatsApp o llámanos al ${phone}.`
    : ERROR_UI.dailyCap.message;
}

export async function POST(req: NextRequest, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  try {
    const limited = await persistentRateLimit(req, {
      ...RL,
      scope: `barber-public-booking:${String(params.slug ?? "").toLowerCase()}`,
    });
    if (limited) return limited;

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Solicitud inválida" }, { status: 400 });
    }

    // Campo trampa: si viene lleno, se responde 200 como si todo hubiera ido
    // bien. Un bot que ve el error aprende a esquivarlo; uno que ve éxito no
    // vuelve a intentarlo.
    if (typeof body.website === "string" && body.website.trim() !== "") {
      return NextResponse.json({ ok: true, reference: "------", status: "PENDING" });
    }

    // Captcha (Cloudflare Turnstile), verificado AQUÍ antes de crear nada.
    // Sin sus dos variables la reserva sigue como antes y queda en el log.
    const captcha = await checkBarberCaptcha(req, body.captchaToken, BARBER_CAPTCHA_ACTIONS.booking);
    if (captcha.response) return captcha.response;

    const gate = await resolveBookingGate(params.slug);
    if (!isBookingGateOk(gate)) {
      const code: BookingErrorCode =
        gate.reason === "notFound" ? "shopNotFound"
        : gate.reason === "inactive" ? "shopInactive"
        : "planOff";
      const ui = ERROR_UI[code];
      return NextResponse.json({ error: ui.message, code }, { status: ui.status });
    }

    const result = await createPublicBooking({
      shop: gate.shop,
      serviceIds: Array.isArray(body.serviceIds)
        ? (body.serviceIds as unknown[]).filter((v): v is string => typeof v === "string")
        : [],
      barberId: typeof body.barberId === "string" ? body.barberId : null,
      dateISO: typeof body.date === "string" ? body.date : "",
      time: typeof body.time === "string" ? body.time : "",
      clientName: typeof body.name === "string" ? body.name : "",
      phone: typeof body.phone === "string" ? body.phone : "",
      // País del teléfono (ISO-2). Vacío = México, como siempre (t1-m5).
      phoneCountry: typeof body.phoneCountry === "string" ? body.phoneCountry : null,
      notes:
        typeof body.notes === "string" && body.notes.trim()
          ? body.notes.trim().slice(0, 500)
          : null,
      // Pasó el captcha aquí arriba: con la política automática, el teléfono
      // nuevo también recibe su confirmación.
      humanVerified: captcha.verified,
      // Cupón que escribió el cliente (ws6-t1 regalo): se aparta para esta cita.
      couponCode: typeof body.couponCode === "string" && body.couponCode.trim() ? body.couponCode.trim().slice(0, 40) : null,
      // Reserva en grupo (idea 12): { mode, companions }. Se valida adentro.
      group: body.group,
    });

    if (isBookingError(result)) {
      const ui = ERROR_UI[result.code];
      const message = result.code === "dailyCap" ? dailyCapMessage(gate.shop.phone) : result.message ?? ui.message;
      return NextResponse.json(
        { error: message, code: ui.code ?? result.code },
        { status: ui.status },
      );
    }

    // Lo que sale al navegador — lista COMPLETA. Nada de ids internos, ni
    // datos de otros clientes, ni el teléfono de nadie más.
    return NextResponse.json({
      ok: true,
      reference: result.reference,
      status: result.status,
      policy: result.policy,
      startAt: result.startAt,
      endAt: result.endAt,
      barberName: result.barberName,
      services: result.services,
      total: result.total,
      duplicate: result.duplicate,
      coupon: result.coupon ?? null,
      // Acompañantes: nombre, barbero, hora y total. Sin ids ni teléfonos.
      group: result.group ?? null,
    });
  } catch (err) {
    console.error("[barber/public/booking] error:", err);
    return NextResponse.json(
      { error: "No pudimos agendar tu cita. Intenta de nuevo." },
      { status: 500 },
    );
  }
}
