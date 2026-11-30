import Link from "next/link";
import { Check, MessageCircle, Store } from "lucide-react";
import type { TFunction } from "@/i18n/t";
import { barberFeatureLabel, formatBarberPrice, isBarberUnlimited } from "@/lib/barber/plan-shared";
import { barberAhorroAnual, barberInsigniaAnual } from "@/components/barber/billing/shared";
import { desgloseConIva } from "@/lib/billing/iva-cobro";
import {
  BARBER_LANDING_ANCHORS,
  BARBER_REGISTER_PATH,
  BARBER_WEB_TEMPLATE_COUNT,
  barberPathWithPlan,
  type BarberPlanCardVM,
} from "@/lib/barber/marketing";
import { BarberPriceWhatsapp } from "./contact-whatsapp";
import { BarberPricingCiclo } from "./pricing-ciclo";
import { OficioNavaja, OficioTijeras } from "./oficio";
import { rd } from "./problem";

/**
 * El tablero de precios: los tres planes, tal cual la tabla — precio
 * (SIN IVA: se pinta «+ IVA» y debajo la mensualidad con IVA, ws6-t2),
 * primer mes y anual (solo si la fila los trae), límites y features. El
 * texto de cada feature vive en el diccionario (pricing.features.<key>);
 * si una llave nueva del catálogo todavía no tiene texto, se pinta la
 * etiqueta del catálogo y no la llave.
 *
 * Lo que se lee de un vistazo: el nombre del plan en letrero, el precio
 * grande en la misma línea base en las tres tarjetas, y el destacado con
 * la cinta del poste arriba.
 *
 * MENSUAL | ANUAL (ws6-t2, 24-nov): como la portada dental, un interruptor
 * arriba de las tarjetas que arranca en mensual. Solo aparece si algún plan
 * trae priceYearly en la tabla (antes del SQL del anual no hay anual que
 * vender). En anual cada tarjeta enseña el equivalente mensual del anual, el
 * total al año + IVA, el total con IVA incluido y el ahorro; todo en centavos
 * enteros (barberAhorroAnual / desgloseConIva) y el % de la píldora con
 * barberInsigniaAnual, los mismos del panel. El botón anual lleva
 * `&ciclo=anual` hasta Suscripción. Las dos versiones se pintan aquí, en el
 * servidor; el interruptor (pricing-ciclo.tsx) solo cambia cuál se ve.
 */
function featureText(t: TFunction, key: string): string {
  const k = `pricing.features.${key}`;
  // {count} = plantillas que ofrece «Mi web» (miniWebEditor), de la fuente.
  const out = t(k, { count: BARBER_WEB_TEMPLATE_COUNT });
  // makeBarberT devuelve la llave COMPLETA (con prefijo) cuando no resuelve.
  return out === k || out.endsWith(`.${k}`) ? barberFeatureLabel(key) : out;
}

function LimitRow({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <li>
      {icon}
      <span>{text}</span>
    </li>
  );
}

/** Centavos enteros → etiqueta en pesos (formatBarberPrice quita los ,00). */
function pesos(cents: number): string {
  return formatBarberPrice(cents / 100);
}

/** Una tarjeta. `conAnual`: hay interruptor (algún plan de la tabla trae anual). */
function PlanCard({ t, c, i, conAnual }: { t: TFunction; c: BarberPlanCardVM; i: number; conAnual: boolean }) {
  const list = c.previousPlanName ? c.addedFeatureKeys : c.featureKeys;
  const yearlyCents = conAnual ? c.yearlyCents : null;
  const ahorro = yearlyCents === null ? null : barberAhorroAnual(c.monthlyCents, yearlyCents);
  // Lo mensual de un plan CON anual solo se ve en Mensual; un plan sin anual
  // enseña su mensual en los dos modos (y en Anual dice que es mes a mes).
  const soloMensual = yearlyCents !== null ? "month" : undefined;
  const btn = `dcbl-btn dcbl-btn--block ${c.recommended ? "dcbl-btn--primary" : "dcbl-btn--light"}`;

  return (
    <article
      className={`dcbl-plan${c.recommended ? " dcbl-plan--recommended" : ""}`}
      aria-labelledby={`dcbl-plan-${c.id}`}
      data-reveal=""
      style={rd(i * 90)}
    >
      {c.recommended ? <span className="dcbl-plan__flag">{t("pricing.recommended")}</span> : null}
      <h3 id={`dcbl-plan-${c.id}`} className="dcbl-plan__name">
        {c.name}
      </h3>
      <div data-ciclo-solo={soloMensual}>
        <div className="dcbl-plan__price">
          <span className="dcbl-plan__amount">{c.monthlyLabel}</span>
          <span className="dcbl-plan__per">{t("pricing.perMonth")}</span>
        </div>
        <p className="dcbl-plan__yearly">{t("pricing.withTax", { total: c.monthlyWithTaxLabel })}</p>
        {c.firstMonthLabel ? (
          <p className="dcbl-plan__promo">{t("pricing.firstMonth", { price: c.firstMonthLabel })}</p>
        ) : null}
        {conAnual && yearlyCents === null ? (
          <p className="dcbl-plan__yearly" data-ciclo-solo="year">
            {t("pricing.yearlyOnlyMonthly")}
          </p>
        ) : null}
      </div>
      {yearlyCents !== null && ahorro ? (
        <div data-ciclo-solo="year">
          <div className="dcbl-plan__price">
            {/* Equivalente mensual del anual: centavos enteros / 12, redondeo al centavo. */}
            <span className="dcbl-plan__amount">{pesos(Math.round(yearlyCents / 12))}</span>
            <span className="dcbl-plan__per">{t("pricing.yearlyPerMonth")}</span>
          </div>
          <p className="dcbl-plan__yearly dcbl-plan__yearly--total">
            {t("pricing.yearlyTotal", { price: pesos(yearlyCents) })}
          </p>
          <p className="dcbl-plan__yearly">
            {t("pricing.yearlyWithTax", { total: pesos(desgloseConIva(yearlyCents).totalCents) })}
          </p>
          {ahorro.ahorroCents > 0 ? (
            <p className="dcbl-plan__promo">
              {t("pricing.yearlySave", { amount: pesos(ahorro.ahorroCents), pct: ahorro.pct })}
            </p>
          ) : null}
        </div>
      ) : null}
      {/* El plan elegido viaja en ?plan= hasta Suscripción: quien
          ya tiene cuenta cae directo ahí con su plan a la vista. */}
      <Link href={barberPathWithPlan(BARBER_REGISTER_PATH, c.id)} data-ciclo-solo={soloMensual} className={btn}>
        {t("pricing.cta", { plan: c.name })}
      </Link>
      {/* En Anual también viaja el ciclo (&ciclo=anual): el primer
          «Contratar» de Suscripción abre Stripe en anual. */}
      {yearlyCents !== null ? (
        <Link href={barberPathWithPlan(BARBER_REGISTER_PATH, c.id, "year")} data-ciclo-solo="year" className={btn}>
          {t("pricing.ctaYearly", { plan: c.name })}
        </Link>
      ) : null}
      {/* ¿Dudas con este plan? WhatsApp a DaleControl con el plan en el mensaje. */}
      <BarberPriceWhatsapp t={t} plan={c.name} />

      <ul className="dcbl-plan__limits" aria-label={t("pricing.includes")}>
        <LimitRow
          icon={<OficioTijeras size={17} />}
          text={
            isBarberUnlimited(c.maxBarbers)
              ? t("pricing.limits.barbersUnlimited")
              : t("pricing.limits.barbers", { count: c.maxBarbers })
          }
        />
        <LimitRow
          icon={<Store size={16} aria-hidden="true" />}
          text={
            isBarberUnlimited(c.maxBranches)
              ? t("pricing.limits.branchesUnlimited")
              : t("pricing.limits.branches", { count: c.maxBranches })
          }
        />
        <LimitRow
          icon={<MessageCircle size={16} aria-hidden="true" />}
          text={
            isBarberUnlimited(c.messageQuota)
              ? t("pricing.limits.messagesUnlimited")
              : t("pricing.limits.messages", { count: c.messageQuota })
          }
        />
      </ul>

      {c.previousPlanName ? (
        <p className="dcbl-plan__plus">{t("pricing.plus", { plan: c.previousPlanName })}</p>
      ) : (
        <p className="dcbl-plan__plus">{t("pricing.includes")}</p>
      )}
      <ul className="dcbl-plan__features">
        {list.map((k) => (
          <li key={k}>
            <Check size={15} aria-hidden="true" />
            <span>{featureText(t, k)}</span>
          </li>
        ))}
      </ul>
    </article>
  );
}

export function BarberPricing({ t, cards }: { t: TFunction; cards: BarberPlanCardVM[] }) {
  // El interruptor solo existe si hay un anual que se pueda comprar (fila con priceYearly).
  const conAnual = cards.some((c) => c.yearlyCents !== null);
  // La píldora: el % de ahorro sale de la tabla (mismo cálculo que la insignia del panel).
  const insignia = barberInsigniaAnual(
    cards.map((c) => ({ priceMonthlyCents: c.monthlyCents, priceYearlyCents: c.yearlyCents, isActive: true })),
  );

  const plans = (
    <div className="dcbl-plans">
      {cards.map((c, i) => (
        <PlanCard key={c.id} t={t} c={c} i={i} conAnual={conAnual} />
      ))}
    </div>
  );

  return (
    <section className="dcbl-section dcbl-pricing dcbl-grain" id={BARBER_LANDING_ANCHORS.pricing}>
      <div className="dcbl-wrap">
        <div className="dcbl-head dcbl-head--center" data-reveal="">
          <span className="dcbl-eyebrow">{t("pricing.eyebrow")}</span>
          <h2 className="dcbl-h2">{t("pricing.title")}</h2>
          <p className="dcbl-lead">{t("pricing.sub")}</p>
        </div>

        {conAnual ? (
          <BarberPricingCiclo
            labels={{
              group: t("pricing.cycle.label"),
              monthly: t("pricing.cycle.monthly"),
              yearly: t("pricing.cycle.yearly"),
              pill: insignia
                ? t(insignia.igual ? "pricing.cycle.pill" : "pricing.cycle.pillUpTo", { pct: insignia.pct })
                : null,
            }}
          >
            {plans}
          </BarberPricingCiclo>
        ) : (
          plans
        )}

        <div className="dcbl-nofees" data-reveal="">
          <h3 className="dcbl-nofees__title">
            <OficioNavaja size={22} />
            {t("pricing.noFees.title")}
          </h3>
          <ul style={{ display: "contents" }}>
            {["cita", "cliente", "cobro", "cancel"].map((k) => (
              <li key={k}>
                <Check size={16} aria-hidden="true" />
                <span>{t(`pricing.noFees.${k}`)}</span>
              </li>
            ))}
          </ul>
        </div>
        <p className="dcbl-footnote">{t("pricing.footnote")}</p>
      </div>
    </section>
  );
}
