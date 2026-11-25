import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/public/auth/auth-shell";
import { BarberRegistroVisual } from "@/components/barber/barber-registro-visual";
import { BarberRegistroForm } from "@/components/barber/barber-registro-form";
import { barberCaptchaSiteKey } from "@/lib/barber/captcha";
import { getBarberContext } from "@/lib/barber-auth";
import { getBarberPlan } from "@/lib/barber/plans";
import { isBarberPlanId } from "@/lib/barber/plan-shared";
import {
  BARBER_BILLING_PATH,
  BARBER_FORGOT_PASSWORD_PATH,
  BARBER_LOGIN_PATH,
  barberAnualCents,
  barberCicloDeParam,
  barberPathWithPlan,
} from "@/lib/barber/marketing";

// Dynamic: la página de registro no debe prerenderizarse.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Registra tu barbería · DaleControl Barber",
  description:
    "Crea la cuenta de tu barbería en DaleControl Barber: agenda, fila virtual, WhatsApp y caja.",
  robots: { index: false, follow: false },
};

/**
 * `?plan=` — los botones «Empezar con …» de la portada traen el plan elegido.
 * `?ciclo=anual` — y, si se eligió Anual en el interruptor, el ciclo: viaja
 * con el plan hasta Suscripción (cualquier otro valor = mensual).
 *
 * CON SESIÓN DE BARBERÍA NO SE REGISTRA OTRA (auditoría 14-nov, G5): quien ya
 * tiene cuenta y vuelve a la portada a contratar caía otra vez en el alta y
 * acababa con dos barberías. Ahora va a su panel — o directo a Suscripción,
 * con el plan a la vista, si venía de un botón de plan.
 */
export default async function BarberRegistroPage(props: {
  searchParams?: Promise<{ plan?: string | string[]; ciclo?: string | string[] }>;
}) {
  const sp = (await props.searchParams) ?? {};
  const plan = isBarberPlanId(sp.plan) ? sp.plan : null;
  const ciclo = barberCicloDeParam(sp.ciclo);

  const ctx = await getBarberContext();
  if (ctx) redirect(plan ? barberPathWithPlan(BARBER_BILLING_PATH, plan, ciclo) : "/barber");

  // El nombre sale de la tabla de planes; aquí no se escribe ninguno a mano.
  const elegido = plan ? await getBarberPlan(plan) : null;
  const planName = elegido ? elegido.name : null;
  // «…tu plan Avanzado anual…» solo si se pidió anual Y el plan tiene anual en
  // la tabla (la misma regla con la que Suscripción decide el primer cobro).
  const planAnual = ciclo === "year" && elegido !== null && barberAnualCents(elegido.priceYearly) !== null;

  return (
    <AuthShell
      split="60/40"
      visualVariant="dark"
      visual={<BarberRegistroVisual />}
      form={
        <BarberRegistroForm
          loginHref={barberPathWithPlan(BARBER_LOGIN_PATH, plan, ciclo)}
          forgotHref={BARBER_FORGOT_PASSWORD_PATH}
          planName={planName}
          planAnual={planAnual}
          captchaSiteKey={barberCaptchaSiteKey()}
        />
      }
    />
  );
}
