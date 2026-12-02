import { NextRequest, NextResponse } from "next/server";
import { persistentRateLimit } from "@/lib/failban";
import { portalLoginPhone } from "@/lib/barber/telefono-wa";
import { checkBarberCaptcha } from "@/lib/barber/captcha";
import { barberiaPuedeMandarCodigoPortal, barberiaTieneCodigoPortalAprobado } from "@/lib/barber/whatsapp";
import { BARBER_CAPTCHA_ACTIONS } from "@/lib/barber/captcha-core";
import {
  PORTAL_CLOSED_MESSAGE,
  PORTAL_CODE_SENT_MESSAGE,
  portalAbierto,
  requestPortalCode,
  resolvePortalShop,
} from "@/lib/barber/client-portal";

/**
 * POST /api/barber/portal/[slug]/code — pedir el código de acceso.
 *
 * ENUMERACIÓN DE TELÉFONOS: la respuesta es IDÉNTICA exista o no el cliente
 * — mismo status, mismo texto — y requestPortalCode() hace el mismo trabajo
 * de CPU en los dos caminos para que tampoco el tiempo lo delate. Este
 * endpoint no tiene forma de contestar "ese número no está registrado".
 *
 * El código no se envía desde aquí: T7 es dueño del WhatsApp. Fuera de
 * producción queda en el log del servidor para poder probar el flujo.
 */

export const dynamic = "force-dynamic";

/** Por IP. El tope por cliente (reenvíos) vive en requestPortalCode. */
const RL = { limit: 10, windowSec: 600 };

export async function POST(req: NextRequest, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  try {
    const limited = await persistentRateLimit(req, { ...RL, scope: "barber-portal-code" });
    if (limited) return limited;
    // Sin llave para firmar la sesión (revisión 28-nov, m2), un código no
    // serviría de nada: no se genera ni se cobra el WhatsApp. Igual para todos.
    if (!portalAbierto()) {
      console.error("[barber/portal/code] portal cerrado: falta BARBER_PORTAL_SECRET (o COOKIE_SECRET)");
      return NextResponse.json({ error: PORTAL_CLOSED_MESSAGE, code: "PORTAL_CLOSED" }, { status: 503 });
    }

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const phone = portalLoginPhone(body?.phoneCountry, body?.phone);

    const shop = await resolvePortalShop(params.slug);
    if (!shop) return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });

    // Un teléfono mal escrito SÍ se puede decir: eso no revela si alguien
    // está registrado, y sin el aviso el cliente se queda esperando un
    // código que nunca pidió bien.
    if (!phone) {
      return NextResponse.json(
        { error: "Revisa tu WhatsApp: 10 dígitos si es de México, o elige tu país." },
        { status: 400 },
      );
    }

    // Con WhatsApp pero sin la plantilla del código aprobada por Meta, el
    // código no llegaría: no se promete (ws6-t2, 1-dic). Es de la barbería,
    // igual para todo teléfono: no dice quién está registrado.
    if ((await barberiaPuedeMandarCodigoPortal(shop.id)) && !(await barberiaTieneCodigoPortalAprobado(shop.id))) {
      return NextResponse.json(
        { error: "Pídele a tu barbería que te mande una liga para entrar.", code: "CODE_OFF" },
        { status: 409 },
      );
    }

    // Captcha (Cloudflare Turnstile) antes de generar y mandar un código:
    // cada código es un WhatsApp que paga la barbería. La respuesta de un
    // captcha que no pasó es la misma exista o no el cliente.
    const captcha = await checkBarberCaptcha(req, body?.captchaToken, BARBER_CAPTCHA_ACTIONS.portalCode);
    if (captcha.response) return captcha.response;

    await requestPortalCode({ barbershopId: shop.id, phone });

    return NextResponse.json({ ok: true, message: PORTAL_CODE_SENT_MESSAGE });
  } catch (err) {
    console.error("[barber/portal/code] error:", err);
    // Ni siquiera el 500 puede depender de si el cliente existe.
    return NextResponse.json(
      { error: "No pudimos enviar el código. Intenta de nuevo." },
      { status: 500 },
    );
  }
}
