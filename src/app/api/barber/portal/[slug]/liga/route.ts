import { NextRequest, NextResponse } from "next/server";
import { persistentRateLimit } from "@/lib/failban";
import {
  BARBER_PORTAL_COOKIE,
  PORTAL_CLOSED_MESSAGE,
  packPortalSession,
  portalAbierto,
  portalCookieOptions,
  resolvePortalShop,
} from "@/lib/barber/client-portal";
import { findPortalLinkClient, portalPasswordReady, redeemPortalLink } from "@/lib/barber/portal-password";
import { PORTAL_LINK_RL_IP, portalGreetingName, portalPasswordProblem } from "@/lib/barber/portal-password-core";

/**
 * POST /api/barber/portal/[slug]/liga — la liga de un solo uso que manda la
 * barbería (ws6-t2, 1-dic).
 *
 *   { token }                    → ¿sigue sirviendo? (no la gasta)
 *   { token, password, confirm } → pone la contraseña, la gasta y abre sesión.
 *
 * La contraseña se revisa ANTES de gastarla: un error de dedo no le quita la
 * liga. Todo lo que falla de la liga (otra barbería, vencida, usada,
 * reemplazada, bloqueado) da el MISMO 410. El token viaja en el cuerpo: nunca
 * en la dirección, y no se escribe en ningún log.
 */

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;
const DEAD = {
  error: "Esta liga ya no sirve: venció o ya se usó. Pídele a tu barbería que te mande otra.",
  code: "LINK",
} as const;

export async function POST(req: NextRequest, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  try {
    // Por IP Y barbería: una IP de datos móviles la comparten clientes de muchas.
    const limited = await persistentRateLimit(req, {
      ...PORTAL_LINK_RL_IP,
      scope: `barber-portal-liga:${String(params.slug).trim().toLowerCase().slice(0, 80)}`,
    });
    if (limited) return limited;
    if (!portalAbierto()) {
      return NextResponse.json({ error: PORTAL_CLOSED_MESSAGE, code: "PORTAL_CLOSED" }, { status: 503 });
    }
    const shop = await resolvePortalShop(params.slug);
    if (!shop) return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });
    if (!(await portalPasswordReady())) {
      return NextResponse.json({ error: "No disponible por ahora.", code: "PASSWORD_OFF" }, { status: 404 });
    }

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const token = typeof body?.token === "string" ? body.token : "";

    if (body?.password === undefined) {
      const row = await findPortalLinkClient({ barbershopId: shop.id, token });
      if (!row) return NextResponse.json(DEAD, { status: 410, headers: NO_STORE });
      return NextResponse.json({ ok: true, name: portalGreetingName(row.name) }, { headers: NO_STORE });
    }

    const password = typeof body.password === "string" ? body.password : "";
    const problem = portalPasswordProblem(password, body.confirm);
    if (problem) {
      return NextResponse.json({ error: "Revisa tu contraseña.", code: `PASSWORD_${problem.toUpperCase()}` }, { status: 400 });
    }

    const result = await redeemPortalLink({ barbershopId: shop.id, token, password });
    if (!result.ok || !result.clientId || !result.issuedAt) {
      return NextResponse.json(DEAD, { status: 410, headers: NO_STORE });
    }
    // Firmada con la hora que se guardó como `setAt` (una sola regla con el login).
    const { value, expiresAt } = packPortalSession(result.clientId, shop.id, result.issuedAt);
    const res = NextResponse.json({ ok: true }, { headers: NO_STORE });
    res.cookies.set(BARBER_PORTAL_COOKIE, value, portalCookieOptions(expiresAt));
    return res;
  } catch (err) {
    console.error("[barber/portal/liga] error:", (err as Error)?.message ?? err);
    return NextResponse.json({ error: "No pudimos guardar tu contraseña. Intenta de nuevo." }, { status: 500 });
  }
}
