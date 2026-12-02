import { NextRequest, NextResponse } from "next/server";
import { persistentRateLimit } from "@/lib/failban";
import { portalLoginPhone } from "@/lib/barber/telefono-wa";
import { checkBarberCaptcha } from "@/lib/barber/captcha";
import { BARBER_CAPTCHA_ACTIONS } from "@/lib/barber/captcha-core";
import {
  BARBER_PORTAL_COOKIE,
  PORTAL_CLOSED_MESSAGE,
  packPortalSession,
  portalAbierto,
  portalCookieOptions,
  resolvePortalShop,
} from "@/lib/barber/client-portal";
import { portalPasswordReady, registerPortalAccount } from "@/lib/barber/portal-password";
import {
  PORTAL_REGISTER_EXISTS_MESSAGE,
  PORTAL_REGISTER_RL_IP,
  portalPasswordProblem,
  portalRegisterName,
} from "@/lib/barber/portal-password-core";

/**
 * POST /api/barber/portal/[slug]/registro — «Crear mi cuenta» (ws6-t2).
 *
 * Teléfono + nombre + contraseña (mín. 8, con confirmación). Sin verificar el
 * número: Rafael aceptó el riesgo (29-nov). Si el teléfono ya es cliente de
 * ESTA barbería sin contraseña, se la pone a ese cliente; si ya tiene, se le
 * dice que entre. Un bloqueado recibe LO MISMO que «ya tienes cuenta» (r2 ·
 * m2): la respuesta no dice a quién bloqueó la barbería. Captcha como /code.
 */

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  try {
    const limited = await persistentRateLimit(req, { ...PORTAL_REGISTER_RL_IP, scope: "barber-portal-registro" });
    if (limited) return limited;
    if (!portalAbierto()) {
      console.error("[barber/portal/registro] portal cerrado: falta BARBER_PORTAL_SECRET (o COOKIE_SECRET)");
      return NextResponse.json({ error: PORTAL_CLOSED_MESSAGE, code: "PORTAL_CLOSED" }, { status: 503 });
    }

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const phone = portalLoginPhone(body?.phoneCountry, body?.phone);
    const name = portalRegisterName(body?.name);
    const password = typeof body?.password === "string" ? body.password : "";

    const shop = await resolvePortalShop(params.slug);
    if (!shop) return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });
    if (!(await portalPasswordReady())) {
      return NextResponse.json({ error: "Entra con un código por WhatsApp.", code: "PASSWORD_OFF" }, { status: 404 });
    }

    if (!phone) {
      return NextResponse.json(
        { error: "Revisa tu WhatsApp: 10 dígitos si es de México, o elige tu país.", code: "PHONE" },
        { status: 400 },
      );
    }
    if (!name) return NextResponse.json({ error: "Escribe tu nombre.", code: "NAME" }, { status: 400 });
    const problem = portalPasswordProblem(password, body?.confirm);
    if (problem) {
      return NextResponse.json({ error: "Revisa tu contraseña.", code: `PASSWORD_${problem.toUpperCase()}` }, { status: 400 });
    }

    const captcha = await checkBarberCaptcha(req, body?.captchaToken, BARBER_CAPTCHA_ACTIONS.portalCode);
    if (captcha.response) return captcha.response;

    const result = await registerPortalAccount({ barbershopId: shop.id, phone, name, password });
    if (!result.ok || !result.clientId) {
      // r2 · m2: el BLOQUEADO recibe exactamente lo mismo que «ya tiene
      // cuenta»; un 403 propio decía quién está bloqueado. Después, al entrar,
      // recibe el INVALID de siempre, que tampoco lo delata.
      return NextResponse.json({ error: PORTAL_REGISTER_EXISTS_MESSAGE, code: "EXISTS" }, { status: 409 });
    }

    // Firmada con la hora que se guardó como `setAt` (una sola regla con el login).
    const { value, expiresAt } = packPortalSession(result.clientId, shop.id, result.issuedAt);
    const res = NextResponse.json({ ok: true, name: result.name });
    res.cookies.set(BARBER_PORTAL_COOKIE, value, portalCookieOptions(expiresAt));
    return res;
  } catch (err) {
    console.error("[barber/portal/registro] error:", (err as Error)?.message ?? err);
    return NextResponse.json({ error: "No pudimos crear tu cuenta. Intenta de nuevo." }, { status: 500 });
  }
}
