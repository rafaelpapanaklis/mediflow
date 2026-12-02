import { NextRequest, NextResponse } from "next/server";
import { persistentRateLimit } from "@/lib/failban";
import {
  cancelPortalAppointment,
  getPortalSession,
  isPortalActionError,
  requestPortalReschedule,
  resolvePortalShop,
  type PortalActionResult,
} from "@/lib/barber/client-portal";
import {
  isPortalRescheduleError,
  rescheduleFromPortal,
  type PortalRescheduleResult,
} from "@/lib/barber/reagendar";

/**
 * PATCH /api/barber/portal/[slug]/citas/[id] — el cliente sobre SU cita.
 *
 *   { accion: "cancelar" }                    → cancela
 *   { accion: "reagendar", fecha, hora }      → la MUEVE (automática) o queda
 *                                               como solicitud (manual) — ws6-t4
 *   { accion: "reagendar", mensaje?: string } → deja la petición anotada
 *
 * PERTENENCIA: el id de la cita viene de la URL, sí, pero el clientId sale
 * de la cookie firmada y va DENTRO del where de la búsqueda. Un id de la
 * cita de otra persona (o de otra barbería) no encuentra fila: 404, sin
 * filtrar ni que exista.
 */

export const dynamic = "force-dynamic";

const RL = { limit: 20, windowSec: 600 };

const ERROR_UI: Record<"notFound" | "tooLate" | "badStatus", { status: number; message: string }> = {
  notFound: { status: 404, message: "No encontramos esa cita." },
  tooLate: {
    status: 409,
    message: "Ya es muy tarde para cancelar en línea. Escríbele a la barbería, porfa.",
  },
  badStatus: { status: 409, message: "Esa cita ya no se puede cambiar." },
};

const RESCHEDULE_ERROR_UI: Record<PortalRescheduleErrorCode, { status: number; message: string }> = {
  notFound: ERROR_UI.notFound,
  badStatus: ERROR_UI.badStatus,
  tooLate: {
    status: 409,
    message: "Ya es muy tarde para cambiarla en línea (faltan menos de 2 horas). Escríbele a la barbería, porfa.",
  },
  taken: { status: 409, message: "Alguien acaba de tomar ese horario. Elige otro, porfa." },
  badRequest: { status: 400, message: "Elige un día y una hora de la lista." },
  pastDate: { status: 400, message: "Ese horario ya pasó o es demasiado pronto. Elige otro, porfa." },
  tooFar: { status: 400, message: "Esa fecha está demasiado lejos." },
  same: { status: 400, message: "Esa es la hora que ya tienes. Elige otra." },
  // Cita de quien reservó un grupo (ws6-t2, vuelta 3): se mueve con todos o con nadie.
  grupoTaken: { status: 409, message: "A esa hora ya no caben todos los de tu grupo. Elige otra, porfa." },
  grupoManual: {
    status: 409,
    message: "Tu cita va con la de tu grupo y la barbería aprueba los cambios a mano. Para moverlas todas, escríbele por WhatsApp, porfa.",
  },
};

type PortalRescheduleErrorCode = Extract<PortalRescheduleResult, { ok: false }>["code"];

export async function PATCH(req: NextRequest, props: { params: Promise<{ slug: string; id: string }> }) {
  const params = await props.params;
  try {
    const limited = await persistentRateLimit(req, { ...RL, scope: "barber-portal-cita" });
    if (limited) return limited;

    const shop = await resolvePortalShop(params.slug);
    if (!shop) return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });

    const session = await getPortalSession(shop.id);
    if (!session) return NextResponse.json({ error: "Sesión no válida" }, { status: 401 });

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const accion = typeof body?.accion === "string" ? body.accion : "";

    // Reagendar DE VERDAD (ws6-t4): con día y hora la cita se mueve (política
    // automática) o queda como solicitud (manual). Sin ellos, como antes: la
    // petición anotada en la cita.
    if (accion === "reagendar" && typeof body?.fecha === "string") {
      const r = await rescheduleFromPortal({
        shop: { id: shop.id, timezone: shop.timezone, locale: shop.locale },
        clientId: session.clientId,
        appointmentId: params.id,
        dateISO: body.fecha,
        time: body?.hora,
      });
      if (isPortalRescheduleError(r)) {
        const ui = RESCHEDULE_ERROR_UI[r.code];
        return NextResponse.json({ error: ui.message, code: r.code }, { status: ui.status });
      }
      return NextResponse.json({ ok: true, mode: r.mode, startAt: r.startAt });
    }

    let result: PortalActionResult;
    if (accion === "cancelar") {
      result = await cancelPortalAppointment({
        barbershopId: shop.id,
        clientId: session.clientId,
        appointmentId: params.id,
      });
    } else if (accion === "reagendar") {
      result = await requestPortalReschedule({
        barbershopId: shop.id,
        clientId: session.clientId,
        appointmentId: params.id,
        message: typeof body?.mensaje === "string" ? body.mensaje : null,
      });
    } else {
      return NextResponse.json({ error: "Acción no válida" }, { status: 400 });
    }

    if (isPortalActionError(result)) {
      const ui = ERROR_UI[result.code];
      return NextResponse.json({ error: ui.message, code: result.code }, { status: ui.status });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[barber/portal/citas] error:", err);
    return NextResponse.json({ error: "No pudimos guardar el cambio." }, { status: 500 });
  }
}
