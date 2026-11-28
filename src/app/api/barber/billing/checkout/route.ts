import { NextResponse, type NextRequest } from "next/server";
import { getBarberPlan } from "@/lib/barber/plans";
import { isBarberPlanId } from "@/lib/barber/plan-shared";
import {
  createBarberCheckoutSession,
  isBarberBillingInterval,
  resolveBarberBaseUrl,
} from "@/lib/barber/billing";
import {
  assertReactivacionPermitida,
  billingErrorResponse,
  readJsonBody,
  requireBarberBilling,
  requireBarberStripe,
} from "../_lib";
import { respuestaSiVerComo } from "@/lib/barber/ver-como";
import { origenParaEnlaceDeAuth } from "@/lib/auth/origen-de-enlaces";
import {
  BARBER_EMAIL_PENDING_MESSAGE,
  correoPendienteDeLaSesion,
  enviarLigaDeConfirmacion,
} from "@/lib/barber/correo-confirmacion";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/barber/billing/checkout  { plan, interval?: "month" | "year" }
 *
 * Crea la sesión de Stripe Checkout (modo suscripción, tarjeta) para que la
 * BARBERÍA contrate su plan de DaleControl. El precio sale de
 * barber_plan_configs (ensureBarberStripePrice); el primer mes con
 * firstMonthPrice se aplica como cupón "once" solo en la primera contratación
 * mensual. La activación real la hace el webhook (y confirm al volver).
 * Con una suscripción viva responde 409 ALREADY_SUBSCRIBED (jamás dos).
 * Suspendida después de haber pagado: solo su plan o uno mayor (409
 * REACTIVATE_SAME_PLAN; decisión #10 de Rafael, 15-nov-2026).
 * Con el correo del alta sin confirmar responde 403 EMAIL_NOT_CONFIRMED y le
 * vuelve a mandar la liga (revisión de seguridad 28-nov, m3): así una
 * barbería registrada con un correo ajeno no se activa ni le manda recibos.
 */
export async function POST(req: NextRequest) {
  const auth = await requireBarberBilling();
  if (auth instanceof NextResponse) return auth;
  // «Ver como barbería» (ws6-t1): esto no es soporte, es de la cuenta del dueño.
  const bloqueo = respuestaSiVerComo(auth.ctx);
  if (bloqueo) return bloqueo;
  // Antes que Stripe: sin el correo confirmado no hay cliente de Stripe ni
  // cobro, aunque Stripe esté configurado.
  const correo = await correoPendienteDeLaSesion();
  if (correo.pendiente) {
    if (correo.email) await enviarLigaDeConfirmacion(correo.email, origenParaEnlaceDeAuth(req.headers.get("origin")));
    return NextResponse.json({ error: BARBER_EMAIL_PENDING_MESSAGE, code: "EMAIL_NOT_CONFIRMED" }, { status: 403 });
  }
  const stripe = requireBarberStripe();
  if (stripe instanceof NextResponse) return stripe;

  const body = await readJsonBody(req);
  if (!isBarberPlanId(body.plan)) {
    return NextResponse.json({ error: "Plan inválido.", code: "INVALID_PLAN" }, { status: 400 });
  }
  const interval = body.interval ?? "month";
  if (!isBarberBillingInterval(interval)) {
    return NextResponse.json({ error: "Ciclo inválido.", code: "INVALID_INTERVAL" }, { status: 400 });
  }

  try {
    await assertReactivacionPermitida(auth, body.plan);
    const plan = await getBarberPlan(body.plan);
    const { url } = await createBarberCheckoutSession({
      stripe,
      shop: auth.shop,
      plan,
      interval,
      baseUrl: resolveBarberBaseUrl(req.url),
      fallbackEmail: auth.ctx.user.email,
    });
    return NextResponse.json({ url });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
