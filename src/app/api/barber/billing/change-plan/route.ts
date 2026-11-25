import { NextResponse, type NextRequest } from "next/server";
import { getBarberPlan, getBarberPlans } from "@/lib/barber/plans";
import { isBarberPlanId } from "@/lib/barber/plan-shared";
import { changeBarberPlan, isBarberBillingInterval, type BarberBillingInterval, prismaBillingDb } from "@/lib/barber/billing";
import {
  assertReactivacionPermitida,
  billingErrorResponse,
  readJsonBody,
  requireBarberBilling,
  requireBarberStripe,
} from "../_lib";
import { respuestaSiVerComo } from "@/lib/barber/ver-como";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/barber/billing/change-plan  { plan, interval?: "month" | "year", prorationDate?: number }
 *
 * Cambia el plan de la suscripción VIVA conservando su ciclo (mensual/anual),
 * o también el ciclo si llega `interval` distinto (ws6-t2): mensual ↔ anual se
 * factura AL MOMENTO (periodo nuevo completo − crédito de lo no usado, con IVA;
 * la renovación pasa a ser hoy + 1 periodo; si la tarjeta rechaza, nada cambia).
 * Mismo ciclo:
 *  · UPGRADE   → always_invoice + error_if_incomplete: se cobra AHORA solo el
 *    diferencial de los días que quedan; si la tarjeta rechaza, nada cambia
 *    (402 UPGRADE_PAYMENT_FAILED). La fecha de renovación NO se mueve.
 *  · DOWNGRADE → create_prorations: crédito a la próxima factura, sin cobro.
 *    Si la barbería queda por encima de los límites del plan nuevo NO se
 *    borra nada: el gate bloquea nuevas altas y la pantalla avisa.
 * Sin suscripción viva → 409 (hay que contratar, no cambiar).
 * Candados de la revisión ws6-t3 (los aplica la librería, también en la simulación):
 *  · cancelación programada → 409 CANCEL_SCHEDULED (primero se reanuda);
 *  · past_due/unpaid → 409 PAYMENT_PENDING con la liga de la factura abierta;
 *  · `prorationDate` = el de la vista previa: en el MISMO ciclo se prorratea con el
 *    mismo instante (en el cambio de ciclo se ignora: ancla «ahora», ver billing.ts)
 *    (fuera de los 15 min de vigencia → 409 PREVIEW_EXPIRED, la pantalla re-simula).
 * Suspendida (pago vencido) → solo su plan o uno MAYOR: bajar de plan para
 * reactivar responde 409 REACTIVATE_SAME_PLAN. Al corriente, baja como hoy.
 */
export async function POST(req: NextRequest) {
  const auth = await requireBarberBilling();
  if (auth instanceof NextResponse) return auth;
  // «Ver como barbería» (ws6-t1): esto no es soporte, es de la cuenta del dueño.
  const bloqueo = respuestaSiVerComo(auth.ctx);
  if (bloqueo) return bloqueo;
  const stripe = requireBarberStripe();
  if (stripe instanceof NextResponse) return stripe;

  const body = await readJsonBody(req);
  if (!isBarberPlanId(body.plan)) {
    return NextResponse.json({ error: "Plan inválido.", code: "INVALID_PLAN" }, { status: 400 });
  }
  // `interval` (opcional): cambiar también el ciclo, mensual ↔ anual (ws6-t2).
  // Sin él se conserva el de la suscripción, como siempre.
  const rawInterval = body.interval === undefined || body.interval === null ? null : body.interval;
  if (rawInterval !== null && !isBarberBillingInterval(rawInterval)) {
    return NextResponse.json({ error: "Ciclo inválido.", code: "INVALID_INTERVAL" }, { status: 400 });
  }
  const targetInterval = rawInterval as BarberBillingInterval | null;
  // `prorationDate` (opcional, m4): el instante con el que la vista previa calculó el prorrateo.
  const rawProration = body.prorationDate === undefined || body.prorationDate === null ? null : body.prorationDate;
  if (rawProration !== null && !(typeof rawProration === "number" && Number.isInteger(rawProration))) {
    return NextResponse.json({ error: "Fecha de prorrateo inválida.", code: "INVALID_PRORATION_DATE" }, { status: 400 });
  }
  const prorationDate = rawProration as number | null;
  // Mismo plan sin pedir otro ciclo: nada que hacer. Con ciclo, lo decide la
  // librería (mismo plan Y mismo ciclo → SAME_PLAN).
  if (body.plan === auth.shop.plan && targetInterval === null) {
    return NextResponse.json({ error: "Ya estás en este plan.", code: "SAME_PLAN" }, { status: 400 });
  }

  try {
    await assertReactivacionPermitida(auth, body.plan);
    const [plans, targetPlan, currentPlan] = await Promise.all([
      getBarberPlans(),
      getBarberPlan(body.plan),
      getBarberPlan(auth.shop.plan),
    ]);
    const result = await changeBarberPlan({
      stripe,
      db: prismaBillingDb(),
      shop: auth.shop,
      currentPlan,
      targetPlan,
      plans,
      targetInterval,
      prorationDate,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
