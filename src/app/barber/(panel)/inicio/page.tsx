export const dynamic = "force-dynamic";

import "@/components/barber/cash/money.css";
import "@/components/barber/dashboard/dashboard.css";
import { redirect } from "next/navigation";
import { getBarberContext } from "@/lib/barber-auth";
import { requireBarberPaidAccess } from "@/lib/barber/paid-access";
import { canChargeAtRegister } from "@/lib/barber/permissions";
import { DEFAULT_BARBER_TZ } from "@/lib/barber/zona-core";
import { getBarberPlan } from "@/lib/barber/plans";
import { branchLabel, listBranchOptions, readBranchCookie } from "@/lib/barber/branches";
import { getInicioSummary } from "@/lib/barber/stats";
import { prisma } from "@/lib/prisma";
import { normalizarConfigBarberWeb } from "@/lib/barber/landing";
import { loadOrdersNotice } from "@/lib/barber/tienda-avisos";
import { getBarberDict, getBarberT } from "@/i18n/dictionaries/barber";
import type { Dictionary } from "@/i18n/t";
import { InicioView } from "@/components/barber/dashboard/inicio-view";

/**
 * /barber/inicio — lo primero que ve la barbería al entrar: el resumen del
 * día. Va en TODOS los planes (no hay feature que lo cierre). Sin sesión →
 * /login; barbería inactiva o impaga → /barber/suscripcion, que es lo que
 * hace requireBarberPaidAccess: esta pantalla tenía su propia copia de la
 * regla y ahora usa la ÚNICA, la misma de las otras 23. El alcance (sede
 * del selector, rol BARBER = solo lo suyo) lo decide getInicioSummary en el
 * servidor: la vista solo pinta.
 */
export default async function Page() {
  const ctx = await getBarberContext();
  if (!ctx) redirect("/barber/entrar");
  await requireBarberPaidAccess(ctx);

  const plan = await getBarberPlan(ctx.barbershop.plan);
  const t = getBarberT(ctx.barbershop.locale);
  const summary = await getInicioSummary(ctx, { branchId: await readBranchCookie(), features: plan.features });
  const branches = summary.scope.canConsolidate ? await listBranchOptions(ctx) : [];

  // Paso 6 («Tu página web»): «lista» = la página está EN LÍNEA, que es lo que
  // dice Mi web. Antes se medía con «alguna vez se publicó un cambio», y una
  // página que ya se veía en /b/<slug> salía «pendiente». Está en línea
  // mientras no esté apagada («muy pronto»).
  // La sede es la que YA resolvió el resumen (`summary.scope`, validada contra
  // las sedes que la sesión alcanza): con el selector en otra sede, el paso mira
  // la web de esa sede; en la vista de toda la cadena, la de la sesión.
  const webShopId = summary.scope.activeBranchId ?? ctx.barbershopId;
  const [landing, webShop] = await Promise.all([
    prisma.barberLandingConfig
      .findUnique({ where: { barbershopId: webShopId }, select: { config: true } })
      .catch(() => null), // sin tabla/fila: la página base igual se ve
    webShopId === ctx.barbershopId
      ? Promise.resolve({ isActive: ctx.barbershop.isActive })
      : prisma.barbershop.findUnique({ where: { id: webShopId }, select: { isActive: true } }),
  ]);
  const webOnline = Boolean(webShop?.isActive) && !normalizarConfigBarberWeb(landing?.config).oculta;

  // Pedidos de la tienda por atender (16-nov): los de la sede que se OPERA
  // (ctx.barbershopId), la misma que abre Productos → Pedidos y la que cuenta
  // el numerito del menú. Nunca lanza; null = no hay o esta sesión no los ve.
  const shopOrders = await loadOrdersNotice(ctx, plan.features);

  // «Cobrar»: el ticket de Caja, aquí mismo (3-dic). Cobra en la sede que se
  // OPERA (ctx.barbershopId), la misma que abre Caja.
  const dict = getBarberDict(ctx.barbershop.locale).barber as Dictionary;
  const cobro = canChargeAtRegister({ role: ctx.role, permissionsOverride: ctx.user.permissionsOverride }, plan.features)
    ? {
        cajaDict: dict.caja as Dictionary,
        starsDict: (dict.estrellas ?? {}) as Dictionary,
        cobrosDict: (dict.cobros ?? {}) as Dictionary,
        locale: ctx.barbershop.locale === "en" ? "en" : "es",
        timezone: ctx.barbershop.timezone || DEFAULT_BARBER_TZ,
        sede: branchLabel(ctx.barbershop),
      }
    : null;

  return (
    <InicioView
      summary={{ ...summary, setup: { ...summary.setup, hasWeb: webOnline } }}
      t={t}
      locale={ctx.barbershop.locale}
      firstName={ctx.user.firstName}
      branches={branches.map((b) => ({ id: b.id, label: b.label }))}
      slug={ctx.barbershop.slug}
      shopOrders={shopOrders}
      cobro={cobro}
    />
  );
}
