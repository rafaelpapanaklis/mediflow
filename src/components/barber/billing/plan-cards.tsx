"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import type { TFunction } from "@/i18n/t";
import { barberPlanRank, isBarberUnlimited } from "@/lib/barber/plan-shared";
import {
  BARBER_IVA_PCT_UI,
  barberAhorroAnual,
  barberDesgloseConIva,
  barberInsigniaAnual,
  formatBarberCents,
  yearlyToMonthlyCents,
  type BarberBillingIntervalUI,
  type BarberCambioBloqueado,
  type BarberPlanCardDTO,
} from "./shared";

/**
 * Tarjetas de planes. TODO lo que se pinta (nombre, precios, límites, cupo,
 * features) viene de barber_plan_configs vía el DTO — aquí no hay números.
 *
 *  · Sin suscripción viva → "Contratar" (mensual o anual, si el plan lo tiene).
 *  · Con suscripción viva → "Cambiar a este plan". El interruptor Mensual/Anual
 *    arranca en el ciclo de la suscripción y se puede mover (ws6-t2): en el otro
 *    ciclo, su propio plan dice «Cambiar a anual / a mensual».
 *  · Anual solo si algún plan de la tabla trae priceYearly: sin él no hay
 *    interruptor. La insignia «Ahorra N %» y el ahorro de cada tarjeta salen de
 *    la tabla (12 × mensual contra anual).
 *  · Precios de la tabla SIN IVA: se pintan «+ IVA» y debajo el total con el
 *    IVA 16 % desglosado (ws6-t2); el primer mes solo si de verdad aplica
 *    (`firstContract`: la primera contratación mensual, como el servidor).
 *  · Suspendida después de pagar (`minPlan`) → los planes MENORES al que
 *    tenía salen deshabilitados con el porqué: reactivar = pagar ese plan o
 *    uno mayor (decisión #10 de Rafael; el servidor también lo exige).
 *  · Con suscripción viva y el cambio bloqueado (revisión ws6-t3): cancelación
 *    programada → ningún cambio, se ofrece «Reanudar mi plan» (M2); pago
 *    pendiente → ningún cambio hasta pagar la factura abierta (m3).
 *  · «Tu plan» dice «+ IVA» solo si la suscripción de verdad lo cobra
 *    (`currentTaxed`, de los tax_rates de Stripe); las de antes del IVA no (m1).
 */
export function PlanCards({
  t,
  locale,
  plans,
  currentPlanId,
  canManage,
  configured,
  hasLiveSubscription,
  firstContract = true,
  subscribed,
  lockedInterval,
  initialInterval = null,
  busyPlan,
  minPlan = null,
  cambioBloqueado = null,
  currentTaxed = null,
  resumeBusy = false,
  onResume,
  onContract,
  onChange,
}: {
  t: TFunction;
  locale: string;
  plans: BarberPlanCardDTO[];
  currentPlanId: string;
  canManage: boolean;
  configured: boolean;
  hasLiveSubscription: boolean;
  /** ¿Primera contratación? (sin suscripción previa). Solo ahí aplica el precio del primer mes. */
  firstContract?: boolean;
  /**
   * ¿La barbería tiene un plan contratado? (estado de la BD, no de Stripe —
   * ver la derivación en billing-screen.tsx). Gobierna SOLO la insignia y el
   * realce de "tu plan"; el botón lo sigue decidiendo `hasLiveSubscription`.
   */
  subscribed: boolean;
  /** Ciclo de la suscripción VIVA (null sin suscripción viva). */
  lockedInterval: BarberBillingIntervalUI | null;
  /** Ciclo con el que arranca el interruptor sin suscripción viva (el que se eligió en la portada). */
  initialInterval?: BarberBillingIntervalUI | null;
  busyPlan: string | null;
  /** Plan mínimo para reactivar una barbería suspendida; null = sin mínimo. */
  minPlan?: { id: BarberPlanCardDTO["id"]; name: string } | null;
  /** Con suscripción viva: por qué NO se puede cambiar de plan ni de ciclo (null = sí se puede). */
  cambioBloqueado?: BarberCambioBloqueado;
  /** ¿La suscripción viva cobra IVA? null = no se sabe (sin suscripción en Stripe). */
  currentTaxed?: boolean | null;
  resumeBusy?: boolean;
  onResume?: () => void;
  onContract: (planId: BarberPlanCardDTO["id"], interval: BarberBillingIntervalUI) => void;
  onChange: (plan: BarberPlanCardDTO, interval: BarberBillingIntervalUI) => void;
}) {
  const anyYearly = plans.some((p) => p.priceYearlyCents !== null);
  const insignia = barberInsigniaAnual(plans);
  const [cycle, setCycle] = useState<BarberBillingIntervalUI>(lockedInterval ?? initialInterval ?? "month");
  // Sin ningún anual en la tabla, todo es mensual (aunque alguien deje el estado en "year").
  const interval: BarberBillingIntervalUI = anyYearly ? cycle : "month";
  const bloqueado: BarberCambioBloqueado = hasLiveSubscription ? cambioBloqueado : null;

  function featureLabel(key: string): string {
    const label = t(`barber.suscripcion.features.${key}`);
    return label.endsWith(`.${key}`) ? key : label;
  }

  function limitLine(key: "barbers" | "branches", max: number): string {
    if (isBarberUnlimited(max)) return t(`barber.suscripcion.limits.${key}.unlimited`);
    return t(`barber.suscripcion.limits.${key}.count`, { count: max });
  }

  function messagesLine(quota: number): string {
    if (isBarberUnlimited(quota)) return t("barber.suscripcion.plans.messagesUnlimited");
    return t("barber.suscripcion.plans.messages", { count: quota });
  }

  return (
    <section aria-labelledby="dcbb-plans-title">
      <div className="dcbb-plans-head">
        <h2 id="dcbb-plans-title" className="dcbb-section-title" style={{ margin: 0 }}>
          {t("barber.suscripcion.plans.title")}
        </h2>
        {anyYearly && (
          <div className="dcbb-toggle" role="group" aria-label={t("barber.suscripcion.plans.title")}>
            <button
              type="button"
              className="dcbb-toggle__btn"
              aria-pressed={interval === "month"}
              onClick={() => setCycle("month")}
            >
              {t("barber.suscripcion.plans.monthly")}
            </button>
            <button
              type="button"
              className="dcbb-toggle__btn"
              aria-pressed={interval === "year"}
              onClick={() => setCycle("year")}
            >
              {t("barber.suscripcion.plans.yearly")}
              {insignia && (
                <span className="dcbb-plan__promo" style={{ marginLeft: 6, padding: "1px 6px", fontSize: 11 }}>
                  {t(insignia.igual ? "barber.suscripcion.plans.saveBadge" : "barber.suscripcion.plans.saveBadgeUpTo", {
                    pct: insignia.pct,
                  })}
                </span>
              )}
            </button>
          </div>
        )}
        {bloqueado === "cancel" && (
          <span className="dcbb-fact__hint">
            {t("barber.suscripcion.plans.changeBlockedCancel")}{" "}
            {onResume && canManage && (
              <button type="button" className="dcbb-btn" disabled={resumeBusy} onClick={onResume} style={{ marginLeft: 6 }}>
                {resumeBusy ? <Loader2 size={15} className="dcbb-spin" aria-hidden /> : null}
                {t("barber.suscripcion.plans.resume")}
              </button>
            )}
          </span>
        )}
        {bloqueado === "payment" && (
          <span className="dcbb-fact__hint">{t("barber.suscripcion.plans.changeBlockedPayment")}</span>
        )}
        {bloqueado === "inactive" && (
          <span className="dcbb-fact__hint">{t("barber.suscripcion.plans.changeBlockedInactive")}</span>
        )}
        {!bloqueado && lockedInterval && anyYearly && (
          <span className="dcbb-fact__hint">
            {t(
              lockedInterval === "year"
                ? "barber.suscripcion.plans.lockedIntervalYear"
                : "barber.suscripcion.plans.lockedIntervalMonth",
            )}
          </span>
        )}
      </div>

      <div className="dcbb-plans">
        {plans.map((plan) => {
          // Sin plan contratado NINGUNA tarjeta es "la tuya": el @default(BASICO)
          // de la columna no es algo que se esté pagando.
          // Con suscripción viva, «tu plan» es plan Y ciclo: el mismo plan en el otro
          // ciclo es un cambio (mensual ↔ anual).
          const isCurrent =
            subscribed && plan.id === currentPlanId && (!hasLiveSubscription || !lockedInterval || lockedInterval === interval);
          const switchCycle = hasLiveSubscription && plan.id === currentPlanId && !isCurrent;
          const yearly = interval === "year";
          const cents = yearly ? plan.priceYearlyCents : plan.priceMonthlyCents;
          const hasPrice = cents !== null;
          const showPromo =
            !yearly &&
            !hasLiveSubscription &&
            firstContract &&
            plan.firstMonthCents !== null &&
            plan.firstMonthCents < plan.priceMonthlyCents;
          // «Tu plan» solo lleva «+ IVA» y el total con IVA si la suscripción de verdad
          // lo cobra: una de antes del IVA sigue renovando sin él (solo entra al cambiar
          // de plan) y el total con IVA parecería un aumento (m1).
          const sinIva = isCurrent && currentTaxed !== true;
          const desglose = hasPrice && !sinIva ? barberDesgloseConIva(cents as number) : null;
          const busy = busyPlan === plan.id;
          const belowMin = minPlan !== null && barberPlanRank(plan.id) < barberPlanRank(minPlan.id);
          const disabled =
            !canManage || !configured || !plan.isActive || !hasPrice || busy || belowMin || isCurrent || bloqueado !== null;
          // Con un plan activo (también uno puesto a mano, sin Stripe): su tarjeta dice «Tu plan» y las
          // demás «Cambiar a este plan». «Contratar» solo para quien todavía no tiene plan. El cobro no cambia.
          const ahorro = yearly && hasPrice ? barberAhorroAnual(plan.priceMonthlyCents, cents as number) : null;
          const cta = isCurrent
            ? t("barber.suscripcion.plans.yourPlan")
            : switchCycle
              ? t(yearly ? "barber.suscripcion.plans.switchToYearly" : "barber.suscripcion.plans.switchToMonthly")
              : subscribed || hasLiveSubscription
              ? t("barber.suscripcion.plans.change")
              : t("barber.suscripcion.plans.contract");

          return (
            <article key={plan.id} className={`dcbb-plan ${isCurrent ? "dcbb-plan--current" : ""}`}>
              <div className="dcbb-plan__head">
                <h3 className="dcbb-plan__name">{plan.name}</h3>
                {isCurrent && <span className="dcbb-plan__current">{t("barber.suscripcion.plans.yourPlan")}</span>}
              </div>

              <div className="dcbb-plan__price">
                <span className="dcbb-plan__amount">
                  {hasPrice ? formatBarberCents(cents as number, "MXN", locale) : "—"}
                </span>
                <span className="dcbb-plan__per">
                  {hasPrice
                    ? sinIva
                      ? t(yearly ? "barber.suscripcion.plans.perYearNoTax" : "barber.suscripcion.plans.perMonthNoTax")
                      : t(yearly ? "barber.suscripcion.plans.perYear" : "barber.suscripcion.plans.perMonth")
                    : t("barber.suscripcion.plans.noYearly")}
                </span>
              </div>
              {desglose && (
                <div className="dcbb-plan__sub">
                  {t("barber.suscripcion.plans.totalWithTax", {
                    total: formatBarberCents(desglose.totalCents, "MXN", locale),
                    iva: formatBarberCents(desglose.ivaCents, "MXN", locale),
                    pct: BARBER_IVA_PCT_UI,
                  })}
                </div>
              )}
              {yearly && hasPrice && (
                <div className="dcbb-plan__sub">
                  {/* m16 (ws6-t1): la misma regla de IVA que la línea de arriba (sin IVA en las dos, o con IVA en las dos). */}
                  {t(sinIva ? "barber.suscripcion.plans.yearlyEquivalentNoTax" : "barber.suscripcion.plans.yearlyEquivalent", {
                    amount: formatBarberCents(yearlyToMonthlyCents(cents as number), "MXN", locale),
                  })}
                </div>
              )}
              {ahorro && ahorro.ahorroCents > 0 && (
                <div className="dcbb-plan__sub">
                  {t("barber.suscripcion.plans.yearlySavings", {
                    amount: formatBarberCents(ahorro.ahorroCents, "MXN", locale),
                    pct: ahorro.pct,
                  })}
                </div>
              )}
              {showPromo && (
                <span className="dcbb-plan__promo">
                  {t("barber.suscripcion.plans.firstMonth", {
                    amount: formatBarberCents(plan.firstMonthCents as number, "MXN", locale),
                  })}
                </span>
              )}

              <div className="dcbb-kicker">{t("barber.suscripcion.plans.includes")}</div>
              <ul className="dcbb-plan__list">
                <li className="dcbb-plan__item">
                  <span aria-hidden="true" className="dcbb-plan__check">✓</span>
                  {limitLine("barbers", plan.maxBarbers)}
                </li>
                <li className="dcbb-plan__item">
                  <span aria-hidden="true" className="dcbb-plan__check">✓</span>
                  {limitLine("branches", plan.maxBranches)}
                </li>
                <li className="dcbb-plan__item">
                  <span aria-hidden="true" className="dcbb-plan__check">✓</span>
                  {messagesLine(plan.messageQuota)}
                </li>
                {plan.features.map((key) => (
                  <li key={key} className="dcbb-plan__item">
                    <span aria-hidden="true" className="dcbb-plan__check">✓</span>
                    {featureLabel(key)}
                  </li>
                ))}
              </ul>

              <div className="dcbb-plan__cta">
                <button
                  type="button"
                  className={`dcbb-btn dcbb-btn--block ${isCurrent ? "" : "barber-btn-primary"}`}
                  disabled={disabled}
                  onClick={() => (hasLiveSubscription ? onChange(plan, interval) : onContract(plan.id, interval))}
                >
                  {busy ? <Loader2 size={15} className="dcbb-spin" aria-hidden /> : null}
                  {busy ? t("barber.suscripcion.plans.working") : cta}
                </button>
                {belowMin && (
                  <p className="dcbb-fact__hint" style={{ marginTop: 6 }}>
                    {t("barber.suscripcion.reactivar.lowerBlocked", { plan: minPlan!.name })}
                  </p>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
