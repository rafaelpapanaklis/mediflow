import { NextRequest, NextResponse } from "next/server";
import { persistentRateLimit, persistentRateLimitKey } from "@/lib/failban";
import {
  BARBER_PORTAL_COOKIE,
  PORTAL_CLOSED_MESSAGE,
  getPortalSessionState,
  packPortalSession,
  portalAbierto,
  portalCookieOptions,
  resolvePortalShop,
} from "@/lib/barber/client-portal";
import { changePortalPassword, portalPasswordReady } from "@/lib/barber/portal-password";
import { PORTAL_CHANGE_RL_CLIENT, PORTAL_CHANGE_RL_IP, portalPasswordProblem } from "@/lib/barber/portal-password-core";

/**
 * POST /api/barber/portal/[slug]/cambiar-contrasena — con sesión (ws6-t2).
 *
 * Dos casos: entró con la TEMPORAL de la barbería, o con el código teniendo una
 * liga sin abrir (la página no le deja ver nada hasta poner la suya; no se le
 * pide la actual), o la cambia porque quiere
 * (se pide la actual). El clientId sale SOLO de la cookie, comparada contra
 * la barbería de este slug. Guardarla deja sin valor las demás sesiones del
 * cliente; ésta recibe una cookie nueva.
 */

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  try {
    const limited = await persistentRateLimit(req, { ...PORTAL_CHANGE_RL_IP, scope: "barber-portal-cambiar" });
    if (limited) return limited;
    if (!portalAbierto()) {
      return NextResponse.json({ error: PORTAL_CLOSED_MESSAGE, code: "PORTAL_CLOSED" }, { status: 503 });
    }

    const shop = await resolvePortalShop(params.slug);
    if (!shop) return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });
    if (!(await portalPasswordReady())) {
      return NextResponse.json({ error: "No disponible por ahora.", code: "PASSWORD_OFF" }, { status: 404 });
    }

    const state = await getPortalSessionState(shop.id);
    if (!state) return NextResponse.json({ error: "Sesión no válida", code: "SESSION" }, { status: 401 });

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const password = typeof body?.password === "string" ? body.password : "";
    const problem = portalPasswordProblem(password, body?.confirm);
    if (problem) {
      return NextResponse.json({ error: "Revisa tu contraseña.", code: `PASSWORD_${problem.toUpperCase()}` }, { status: 400 });
    }

    // Tope por CLIENTE además del de IP (después de revisar el cuerpo: un
    // error de dedo en la confirmación no gasta intentos): con una sesión abierta (por código,
    // por ejemplo) no se puede adivinar la contraseña actual desde muchas IP.
    const clientOk = await persistentRateLimitKey(
      `barber-portal-cambiar:${shop.id}:${state.session.clientId}`,
      PORTAL_CHANGE_RL_CLIENT.limit,
      PORTAL_CHANGE_RL_CLIENT.windowSec,
    );
    if (!clientOk) {
      return NextResponse.json(
        { error: "Demasiados intentos. Espera unos minutos.", code: "RATE" },
        { status: 429, headers: { "Retry-After": String(PORTAL_CHANGE_RL_CLIENT.windowSec) } },
      );
    }

    const result = await changePortalPassword({
      barbershopId: shop.id,
      clientId: state.session.clientId,
      sessionExpiresAt: state.session.expiresAt,
      password,
      current: typeof body?.current === "string" ? body.current : null,
    });
    if (!result.ok) {
      if (result.reason === "current") {
        return NextResponse.json({ error: "Tu contraseña actual no coincide.", code: "CURRENT" }, { status: 400 });
      }
      if (result.reason === "same") {
        return NextResponse.json({ error: "Elige una contraseña distinta.", code: "SAME" }, { status: 400 });
      }
      return NextResponse.json({ error: "Sesión no válida", code: "SESSION" }, { status: 401 });
    }

    // DESPUÉS de guardar: su emisión queda ≥ la hora del cambio y sigue
    // valiendo; las de antes, no.
    const { value, expiresAt } = packPortalSession(state.session.clientId, shop.id, result.issuedAt);
    const res = NextResponse.json({ ok: true });
    res.cookies.set(BARBER_PORTAL_COOKIE, value, portalCookieOptions(expiresAt));
    return res;
  } catch (err) {
    console.error("[barber/portal/cambiar-contrasena] error:", (err as Error)?.message ?? err);
    return NextResponse.json({ error: "No pudimos guardar tu contraseña. Intenta de nuevo." }, { status: 500 });
  }
}
