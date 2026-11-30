import { NextRequest, NextResponse } from "next/server";
import { persistentRateLimit, persistentRateLimitKey } from "@/lib/failban";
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
import { loginWithPortalPassword, portalPasswordReady } from "@/lib/barber/portal-password";
import {
  PORTAL_LOGIN_INVALID_MESSAGE,
  PORTAL_LOGIN_RL_IP,
  PORTAL_LOGIN_RL_PHONE,
} from "@/lib/barber/portal-password-core";

/**
 * POST /api/barber/portal/[slug]/login — teléfono + contraseña (ws6-t2).
 *
 * TODO lo que falla («no existe», «contraseña mal», «no tiene contraseña»,
 * bloqueado) devuelve el MISMO 401 con el mismo texto. Topes: por IP y por
 * teléfono + barbería (cuenta cada intento); captcha como /code. La sesión
 * es la misma cookie firmada del código, con la misma duración.
 */

export const dynamic = "force-dynamic";

const INVALID = { error: PORTAL_LOGIN_INVALID_MESSAGE, code: "INVALID" } as const;

export async function POST(req: NextRequest, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  try {
    const limited = await persistentRateLimit(req, { ...PORTAL_LOGIN_RL_IP, scope: "barber-portal-login" });
    if (limited) return limited;
    if (!portalAbierto()) {
      console.error("[barber/portal/login] portal cerrado: falta BARBER_PORTAL_SECRET (o COOKIE_SECRET)");
      return NextResponse.json({ error: PORTAL_CLOSED_MESSAGE, code: "PORTAL_CLOSED" }, { status: 503 });
    }

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const phone = portalLoginPhone(body?.phoneCountry, body?.phone);
    const password = typeof body?.password === "string" ? body.password : "";

    const shop = await resolvePortalShop(params.slug);
    if (!shop) return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });
    // Sin el SQL de la contraseña la pantalla ni enseña este formulario.
    if (!(await portalPasswordReady())) {
      return NextResponse.json({ error: "Entra con un código por WhatsApp.", code: "PASSWORD_OFF" }, { status: 404 });
    }
    // Un teléfono mal escrito sí se puede decir: no revela si alguien existe.
    if (!phone) {
      return NextResponse.json(
        { error: "Revisa tu WhatsApp: 10 dígitos si es de México, o elige tu país.", code: "PHONE" },
        { status: 400 },
      );
    }

    const captcha = await checkBarberCaptcha(req, body?.captchaToken, BARBER_CAPTCHA_ACTIONS.portalCode);
    if (captcha.response) return captcha.response;

    // Después del captcha: así nadie le gasta los intentos a un cliente sin
    // resolver captchas. El tope vale igual exista o no el teléfono.
    const phoneOk = await persistentRateLimitKey(
      `barber-portal-login:${shop.id}:${phone}`,
      PORTAL_LOGIN_RL_PHONE.limit,
      PORTAL_LOGIN_RL_PHONE.windowSec,
    );
    if (!phoneOk) {
      return NextResponse.json(
        { error: "Demasiados intentos. Espera unos minutos o entra con un código por WhatsApp.", code: "RATE" },
        { status: 429, headers: { "Retry-After": String(PORTAL_LOGIN_RL_PHONE.windowSec) } },
      );
    }

    if (!password) return NextResponse.json(INVALID, { status: 401 });
    const result = await loginWithPortalPassword({ barbershopId: shop.id, phone, password });
    if (!result.ok || !result.clientId) return NextResponse.json(INVALID, { status: 401 });

    // Firmada con la hora de ANTES de leer (r2 · m1): un «Restablecer» que cayó
    // a media entrada la deja ya inválida.
    const { value, expiresAt } = packPortalSession(result.clientId, shop.id, result.issuedAt);
    const res = NextResponse.json({ ok: true, name: result.name, mustChange: result.mustChange === true });
    res.cookies.set(BARBER_PORTAL_COOKIE, value, portalCookieOptions(expiresAt));
    return res;
  } catch (err) {
    console.error("[barber/portal/login] error:", (err as Error)?.message ?? err);
    return NextResponse.json(INVALID, { status: 401 });
  }
}
