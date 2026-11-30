import { NextRequest, NextResponse } from "next/server";
import { persistentRateLimit } from "@/lib/failban";
import { portalLoginPhone } from "@/lib/barber/telefono-wa";
import {
  BARBER_PORTAL_COOKIE,
  PORTAL_CLOSED_MESSAGE,
  packPortalSession,
  portalAbierto,
  portalCookieOptions,
  resolvePortalShop,
  verifyPortalCode,
} from "@/lib/barber/client-portal";
import { portalPasswordReady, setPortalPasswordAfterCode } from "@/lib/barber/portal-password";
import { PORTAL_FORGOT_RL_IP, portalPasswordProblem } from "@/lib/barber/portal-password-core";

/**
 * POST /api/barber/portal/[slug]/olvide — «Olvidé mi contraseña» (ws6-t2).
 *
 * El código se pide con /code (el MISMO de entrar por WhatsApp, con su
 * captcha y sus topes). Aquí se canjea código + contraseña nueva: la
 * contraseña se revisa ANTES de canjear, para no quemarle el código por un
 * error de dedo. Todo lo que falla del código devuelve el mismo 401 que
 * /verify. Con el código bueno se pone la nueva y se abre la sesión.
 */

export const dynamic = "force-dynamic";

const RL = PORTAL_FORGOT_RL_IP;
const INVALID = "Ese código no es válido o ya venció. Pide uno nuevo.";

export async function POST(req: NextRequest, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  try {
    const limited = await persistentRateLimit(req, { ...RL, scope: "barber-portal-olvide" });
    if (limited) return limited;
    if (!portalAbierto()) {
      return NextResponse.json({ error: PORTAL_CLOSED_MESSAGE, code: "PORTAL_CLOSED" }, { status: 503 });
    }

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const phone = portalLoginPhone(body?.phoneCountry, body?.phone);
    const code = typeof body?.code === "string" ? body.code.replace(/\D/g, "") : "";
    const password = typeof body?.password === "string" ? body.password : "";

    const shop = await resolvePortalShop(params.slug);
    if (!shop) return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });
    if (!(await portalPasswordReady())) {
      return NextResponse.json({ error: "No disponible por ahora.", code: "PASSWORD_OFF" }, { status: 404 });
    }

    const problem = portalPasswordProblem(password, body?.confirm);
    if (problem) {
      return NextResponse.json({ error: "Revisa tu contraseña.", code: `PASSWORD_${problem.toUpperCase()}` }, { status: 400 });
    }
    if (!phone || code.length !== 6) return NextResponse.json({ error: INVALID, code: "INVALID" }, { status: 401 });

    const result = await verifyPortalCode({ barbershopId: shop.id, phone, code });
    if (!result.ok) return NextResponse.json({ error: INVALID, code: "INVALID" }, { status: 401 });

    const savedAt = await setPortalPasswordAfterCode({ barbershopId: shop.id, clientId: result.clientId, password });
    if (!savedAt) return NextResponse.json({ error: INVALID, code: "INVALID" }, { status: 401 });

    // Firmada con la hora que se guardó como `setAt` (una sola regla con el login).
    const { value, expiresAt } = packPortalSession(result.clientId, shop.id, savedAt);
    const res = NextResponse.json({ ok: true, name: result.name });
    res.cookies.set(BARBER_PORTAL_COOKIE, value, portalCookieOptions(expiresAt));
    return res;
  } catch (err) {
    console.error("[barber/portal/olvide] error:", (err as Error)?.message ?? err);
    return NextResponse.json({ error: INVALID, code: "INVALID" }, { status: 401 });
  }
}
