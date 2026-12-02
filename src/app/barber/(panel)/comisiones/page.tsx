export const dynamic = "force-dynamic";

import "@/components/barber/cash/money.css";
import { redirect } from "next/navigation";
import { getBarberContext, hasBarberPermission } from "@/lib/barber-auth";
import { canMarkCommissionsPaid } from "@/lib/barber/permissions";
import { requireBarberPaidAccess } from "@/lib/barber/paid-access";
import { getBarberPlan } from "@/lib/barber/plans";
import { getBarberDict, getBarberT } from "@/i18n/dictionaries/barber";
import type { Dictionary } from "@/i18n/t";
import { currentPeriodKey, DEFAULT_BARBER_TZ, getCommissionSummary, isValidPeriodKey } from "@/lib/barber/commissions";
import { BarberDenied } from "@/components/barber/cash/denied";
import { ComisionesClient } from "@/components/barber/commissions/comisiones-client";
import { prisma } from "@/lib/prisma";
import { getOpenCashSession } from "@/lib/barber/cash";
import { cashMovementsReady } from "@/lib/barber/cash-movements";
import { basesDeProductos } from "@/lib/barber/comisiones-bases";

/**
 * /barber/comisiones?period=YYYY-MM — nómina por barbero. Gate en SERVIDOR:
 * feature `commissions` (AVANZADO+) + commissions.view. Un rol BARBER recibe
 * SOLO su fila (el recorte lo hace getCommissionSummary, no la UI).
 */
export default async function Page(props: { searchParams: Promise<{ period?: string }> }) {
  const searchParams = await props.searchParams;
  const ctx = await getBarberContext();
  if (!ctx) redirect("/barber/entrar");
  await requireBarberPaidAccess(ctx);
  const plan = await getBarberPlan(ctx.barbershop.plan);
  const t = getBarberT(ctx.barbershop.locale);
  const dict = (getBarberDict(ctx.barbershop.locale).barber as Dictionary).caja as Dictionary;
  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };

  if (plan.features.commissions !== true) {
    return <BarberDenied kind="plan" title={t("barber.caja.common.planLockedTitle")} body={t("barber.caja.common.planLockedBody")} ctaLabel={t("barber.caja.common.goToPlan")} />;
  }
  if (!hasBarberPermission(permUser, "commissions.view")) {
    return <BarberDenied kind="permission" title={t("barber.caja.common.noPermissionTitle")} body={t("barber.caja.common.noPermissionBody")} />;
  }

  const tz = ctx.barbershop.timezone || DEFAULT_BARBER_TZ;
  const current = currentPeriodKey(tz);
  const period = isValidPeriodKey(searchParams.period) ? searchParams.period : current;
  const summary = await getCommissionSummary(ctx, period);
  // m11 (ws6-t1): la base de productos aparte de la de servicios. Solo se enseña.
  const productBases = await basesDeProductos({
    barbershopId: ctx.barbershopId,
    periodKey: summary.periodKey,
    barberIds: summary.rows.filter((r) => r.commissionType === "COMMISSION" && r.productCommissionPct != null).map((r) => r.barberId),
  });
  // Caja completa (ws6-t1): «sale de la caja en efectivo» al marcar pagado.
  const canPay = canMarkCommissionsPaid(permUser);
  const movementsReady = canPay && (await cashMovementsReady(prisma));
  const sessionOpen = movementsReady ? Boolean(await getOpenCashSession(ctx.barbershopId, tz)) : false;
  const cashOut = movementsReady && hasBarberPermission(permUser, "cash.withdraw") ? { sessionOpen } : null;
  // N3: renta de silla a favor del dueño → «entra a la caja en efectivo».
  const cashIn = movementsReady && hasBarberPermission(permUser, "cash.expenses") ? { sessionOpen } : null;

  return (
    <ComisionesClient
      dict={dict}
      locale={ctx.barbershop.locale}
      summary={summary}
      productBases={productBases}
      maxPeriod={current}
      // «Marcar pagado»: commissions.manage y nunca el rol Barbero (D2).
      canManage={canPay}
      cashOut={cashOut}
      cashIn={cashIn}
      noBarberLinked={ctx.role === "BARBER" && !ctx.barber}
    />
  );
}
