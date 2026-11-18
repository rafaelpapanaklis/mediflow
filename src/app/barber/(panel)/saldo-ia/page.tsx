import { redirect } from "next/navigation";
import { getBarberContext, hasBarberPermission } from "@/lib/barber-auth";
import { requireBarberPaidAccess } from "@/lib/barber/paid-access";
import { getBarberPlan } from "@/lib/barber/plans";
import { barberPlanHasFeature } from "@/lib/barber/plan-shared";
import { getBarberDict, getBarberT, resolveBarberLocale } from "@/i18n/dictionaries/barber";
import { estadoSaldoIa } from "@/lib/barber/saldo-ia-panel";
import { SaldoIaScreen } from "@/components/barber/saldo-ia/saldo-ia-screen";

/**
 * /barber/saldo-ia — el monedero del bot (ws6-t8).
 *
 * SOLO el Dueño (rol OWNER con «billing.manage», lo mismo que pide el menú
 * y /api/barber/saldo-ia): aquí se guarda la tarjeta y se gasta dinero de
 * la matriz. La raíz (dueña del monedero) sale de la sesión, nunca del
 * navegador. Sin sql/barber_saldo_ia.sql la pantalla lo dice y el bot sigue
 * como hoy.
 */
export const dynamic = "force-dynamic";

export default async function Page() {
  const ctx = await getBarberContext();
  if (!ctx) redirect("/barber/entrar");
  await requireBarberPaidAccess(ctx);

  const locale = resolveBarberLocale(ctx.barbershop.locale);
  const t = getBarberT(locale);
  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
  if (ctx.role !== "OWNER" || !hasBarberPermission(permUser, "billing.manage")) {
    return <Notice text={t("barber.saldoIa.errors.onlyOwner")} />;
  }
  const plan = await getBarberPlan(ctx.barbershop.plan);
  if (!barberPlanHasFeature(plan, "whatsappBot")) {
    return <Notice text={t("barber.saldoIa.errors.planLocked")} />;
  }

  const rootId = ctx.barbershop.parentId ?? ctx.barbershopId;
  const inicial = await estadoSaldoIa(rootId, { crear: true });

  return <SaldoIaScreen dict={getBarberDict(locale)} locale={locale} timezone={ctx.barbershop.timezone} inicial={inicial} />;
}

function Notice({ text }: { text: string }) {
  return (
    <div
      style={{
        maxWidth: 520,
        margin: "12vh auto 0",
        padding: "clamp(20px, 4vw, 32px)",
        borderRadius: 16,
        background: "var(--bg-elev)",
        border: "1px solid var(--border-soft)",
        textAlign: "center",
        fontSize: 14,
        lineHeight: 1.6,
        color: "var(--text-2)",
      }}
    >
      {text}
    </div>
  );
}
