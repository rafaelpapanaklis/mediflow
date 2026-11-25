import { NextResponse, type NextRequest } from "next/server";
import { getBarberPlan } from "@/lib/barber/plans";
import { isBarberPlanId } from "@/lib/barber/plan-shared";
import { countBarberUsage, limitAllows, planLimit, type BarberLimitKey } from "@/lib/barber/gating";
import { isBarberBillingInterval, type BarberBillingInterval, previewBarberPlanChange } from "@/lib/barber/billing";
import type { BarberChangePreviewDTO, BarberLimitWarningDTO } from "@/components/barber/billing/shared";
import {
  assertReactivacionPermitida,
  billingErrorResponse,
  readJsonBody,
  requireBarberBilling,
  requireBarberStripe,
} from "../../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/barber/billing/change-plan/preview  { plan, interval?: "month" | "year" }
 * Simula el cambio SIN efectos: cuánto se cobra HOY (upgrade: prorrateo con
 * always_invoice), qué se cobrará en la renovación y si el plan destino
 * dejaría a la barbería por encima de sus límites (no se borra nada; se avisa).
 * Devuelve `prorationDate` (null en el cambio de ciclo): la pantalla lo reenvía
 * al confirmar (m4). Con la cancelación programada (409 CANCEL_SCHEDULED) o un
 * pago pendiente (409 PAYMENT_PENDING) ni siquiera simula: el cambio no se puede
 * hacer.
 */
export async function POST(req: NextRequest) {
  const auth = await requireBarberBilling();
  if (auth instanceof NextResponse) return auth;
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
  // Mismo plan sin pedir otro ciclo: nada que hacer. Con ciclo, lo decide la
  // librería (mismo plan Y mismo ciclo → SAME_PLAN).
  if (body.plan === auth.shop.plan && targetInterval === null) {
    return NextResponse.json({ error: "Ya estás en este plan.", code: "SAME_PLAN" }, { status: 400 });
  }

  try {
    // Suspendida: el modal ni siquiera simula bajar de plan (mismo candado que el cambio).
    await assertReactivacionPermitida(auth, body.plan);
    const [targetPlan, currentPlan, usage] = await Promise.all([
      getBarberPlan(body.plan),
      getBarberPlan(auth.shop.plan),
      countBarberUsage(auth.shop.id),
    ]);
    const preview = await previewBarberPlanChange({ stripe, shop: auth.shop, currentPlan, targetPlan, targetInterval });
    const limitWarnings: BarberLimitWarningDTO[] = (["barbers", "branches"] as BarberLimitKey[])
      .map((key) => ({ key, used: usage[key], max: planLimit(targetPlan, key) }))
      .filter((w) => !limitAllows(w.max, w.used));
    const payload: BarberChangePreviewDTO = { ...preview, targetPlanId: targetPlan.id, limitWarnings };
    return NextResponse.json(payload);
  } catch (err) {
    return billingErrorResponse(err);
  }
}
