export const dynamic = "force-dynamic";

import { redirect } from "next/navigation";
import { getBarberContext } from "@/lib/barber-auth";
import { hasBarberPermission } from "@/lib/barber/permissions";
import { getBarberPlans } from "@/lib/barber/plans";
import { BARBER_FEATURES, isBarberPlanId } from "@/lib/barber/plan-shared";
import { getBarberGate } from "@/lib/barber/gating";
import {
  getBarberBillingShop,
  getBarberBillingSummary,
  getBarberStripe,
  isBarberStripeConfigured,
  resolverReactivacionBarber,
  toCents,
} from "@/lib/barber/billing";
import { fechaMexico } from "@/lib/barber/cobros-core";
import {
  BARBER_SUPPORT_PATH,
  barberAnualCents,
  barberCicloDeParam,
  barberSupportWhatsappUrl,
  dalecontrolWhatsappDisplay,
} from "@/lib/barber/marketing";
import { getBarberDict, getBarberT, resolveBarberLocale } from "@/i18n/dictionaries/barber";
import { hasBarberPaidAccess } from "@/lib/barber/paid-access";
import { correoPendienteDeLaSesion } from "@/lib/barber/correo-confirmacion";
import { avisoDeCorreo } from "@/lib/barber/correo-confirmacion-core";
import { BarberDenied } from "@/components/barber/cash/denied";
import { BillingScreen } from "@/components/barber/billing/billing-screen";
import {
  toBarberGateDTO,
  type BarberBillingSummary,
  type BarberPlanCardDTO,
} from "@/components/barber/billing/shared";
import "@/components/barber/billing/billing.css";

interface PageProps {
  searchParams?: Promise<{
    checkout?: string;
    session_id?: string;
    plan?: string | string[];
    ciclo?: string | string[];
    /** Vuelta de la liga «Confirma tu correo»: confirmado | liga_vencida. */
    correo?: string | string[];
  }>;
}

/**
 * /barber/suscripcion — plan y cobro de DaleControl Barber. Aquí aterriza el
 * router (/barber) cuando la barbería está impaga. TODOS los precios salen de
 * barber_plan_configs (getBarberPlans → centavos con Decimal); el estado que
 * abre o cierra el panel es el de la BD (gate) y Stripe aporta fechas,
 * tarjeta, facturas y cobros rechazados. Cualquier rol puede VER su estado;
 * contratar/cambiar/cancelar exige billing.manage (también en las APIs).
 */
export default async function BarberSuscripcionPage(props: PageProps) {
  const searchParams = await props.searchParams;
  const ctx = await getBarberContext();
  if (!ctx) redirect("/barber/entrar");

  const locale = ctx.barbershop.locale;
  const canManage = hasBarberPermission(
    { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride },
    "billing.manage",
  );

  // Sin billing.manage (Barbero, Recepción, Encargado) la sección no se abre
  // escribiendo la dirección: «Sin acceso», como las demás. La pantalla y
  // sus APIs ya lo exigían; ahora también la página.
  // EXCEPCIÓN a propósito: con la barbería impaga, el candado de pago manda
  // aquí a TODOS los roles (es la única página que queda abierta). Ahí se
  // sigue enseñando el estado en solo lectura, para que entiendan por qué
  // está todo cerrado; contratar sigue siendo solo del dueño.
  if (!canManage && (await hasBarberPaidAccess(ctx))) {
    const t = getBarberT(resolveBarberLocale(locale));
    return (
      <BarberDenied
        kind="permission"
        title={t("barber.suscripcion.noPermissionTitle")}
        body={t("barber.suscripcion.noPermissionBody")}
      />
    );
  }

  const [plans, gate, shop, correoSesion] = await Promise.all([
    getBarberPlans(),
    getBarberGate(ctx),
    getBarberBillingShop(ctx),
    correoPendienteDeLaSesion(),
  ]);

  // Suspendida después de haber pagado: solo se reactiva con SU plan o uno
  // mayor (decisión #10 de Rafael). El servidor lo exige en checkout y
  // change-plan; aquí solo se enseña.
  const reactivacionRaw = await resolverReactivacionBarber(shop);
  const reactivacion = reactivacionRaw
    ? {
        planId: reactivacionRaw.planId,
        planName: plans.find((p) => p.id === reactivacionRaw.planId)?.name ?? reactivacionRaw.planId,
        // Día de México en que terminó lo pagado ("AAAA-MM-DD").
        paidThroughDay: reactivacionRaw.paidThroughAt ? fechaMexico(new Date(reactivacionRaw.paidThroughAt)) : null,
      }
    : null;

  const summary: BarberBillingSummary = canManage
    ? await getBarberBillingSummary(getBarberStripe(), shop, plans)
    : { configured: isBarberStripeConfigured(), stripeError: null, subscription: null, invoices: [], failedAttempts: [] };

  const cards: BarberPlanCardDTO[] = plans
    .filter((p) => p.isActive || p.id === gate.planId)
    .map((p) => ({
      id: p.id,
      name: p.name,
      priceMonthlyCents: toCents(p.priceMonthly),
      // Igual que la portada (buildBarberPlanCards): un anual de 0 o menos es «sin anual».
      priceYearlyCents: barberAnualCents(p.priceYearly),
      firstMonthCents: p.firstMonthPrice === null || p.firstMonthPrice === undefined ? null : toCents(p.firstMonthPrice),
      maxBarbers: p.maxBarbers,
      maxBranches: p.maxBranches,
      messageQuota: p.messageQuota,
      features: BARBER_FEATURES.map((f) => f.key).filter((key) => p.features[key] === true),
      isActive: p.isActive,
    }));

  const checkoutParam = searchParams?.checkout;
  const checkout = {
    result: checkoutParam === "success" ? ("success" as const) : checkoutParam === "cancel" ? ("cancel" as const) : null,
    sessionId: typeof searchParams?.session_id === "string" ? searchParams.session_id : null,
  };

  return (
    <BillingScreen
      locale={locale}
      dict={getBarberDict(locale)}
      canManage={canManage}
      plans={cards}
      gate={toBarberGateDTO(gate)}
      summary={summary}
      checkout={checkout}
      // El plan que se eligió en la portada (?plan=). Solo ids de la casa:
      // lo que no lo sea se ignora y la pantalla sale como siempre.
      chosenPlanId={isBarberPlanId(searchParams?.plan) ? searchParams.plan : null}
      // Y su ciclo (?ciclo=anual del interruptor de la portada; lo demás = mensual).
      chosenInterval={barberCicloDeParam(searchParams?.ciclo)}
      reactivacion={reactivacion}
      // «Confirma tu correo» (revisión r1 de seguridad, m4): qué aviso enseñar.
      correo={avisoDeCorreo({ param: searchParams?.correo, ...correoSesion })}
      // El primer mes con precio especial solo aplica a la PRIMERA contratación
      // (misma regla que el checkout): el resumen con IVA tiene que cuadrar.
      // (= isFirstBarberContract: nunca tuvo suscripción; el id no se limpia al cancelar).
      firstContract={!shop.stripeSubscriptionId}
      // A quién escribirle cuando el cobro falla: ticket + WhatsApp oficial.
      support={{
        path: BARBER_SUPPORT_PATH,
        whatsappUrl: barberSupportWhatsappUrl(ctx.barbershop.name, locale),
        whatsappNumber: dalecontrolWhatsappDisplay(),
      }}
    />
  );
}
