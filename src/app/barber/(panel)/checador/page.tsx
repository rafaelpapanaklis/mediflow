export const dynamic = "force-dynamic";

import "@/components/barber/cash/money.css";
import { redirect } from "next/navigation";
import { getBarberContext } from "@/lib/barber-auth";
import { requireBarberPaidAccess } from "@/lib/barber/paid-access";
import { canOpenTimeclock, hasBarberPermission, timeclockAccess, type BarberPermissionKey } from "@/lib/barber/permissions";

const TIMECLOCK_MENU_KEYS: BarberPermissionKey[] = ["timeclock.own", "timeclock.punch", "timeclock.view", "timeclock.edit"];
import { getBarberDict, getBarberT } from "@/i18n/dictionaries/barber";
import type { Dictionary } from "@/i18n/t";
import { BarberDenied } from "@/components/barber/cash/denied";
import { ChecadorClient } from "@/components/barber/checador/checador-client";
import { getChecadorBoard, getChecadorReport } from "@/lib/barber/checador";

/**
 * /barber/checador[?week=YYYY-MM-DD] — ws6-t5 · idea 26.
 *
 * El candado real es del servidor (getChecadorBoard / getChecadorReport y las
 * rutas /api/barber/checador/*): un Barbero solo ve y marca lo suyo; Recepción
 * marca por cualquiera; el reporte de todos y las correcciones, Dueño/Encargado.
 */
export default async function Page(props: { searchParams: Promise<{ week?: string }> }) {
  const searchParams = await props.searchParams;
  const ctx = await getBarberContext();
  if (!ctx) redirect("/barber/entrar");
  await requireBarberPaidAccess(ctx);
  const t = getBarberT(ctx.barbershop.locale);
  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
  // Las MISMAS claves que la entrada del menú (anyPermission en types.ts).
  const entra = TIMECLOCK_MENU_KEYS.some((k) => hasBarberPermission(permUser, k));
  const access = timeclockAccess({ ...permUser, ownBarberId: ctx.barber?.id ?? null });
  if (!entra || !canOpenTimeclock(access)) {
    return <BarberDenied kind="permission" title={t("barber.admin.checador.noAccessTitle")} body={t("barber.admin.checador.noAccessBody")} />;
  }
  const dict = (getBarberDict(ctx.barbershop.locale).barber as Dictionary).admin as Dictionary;
  const board = await getChecadorBoard(ctx);
  // El reporte de la semana: todos (Dueño/Encargado) o solo lo suyo (Barbero). Recepción no lo ve.
  const report = board.ready && (access.viewAll || access.ownBarberId) ? await getChecadorReport(ctx, { week: searchParams.week }) : null;

  return <ChecadorClient dict={dict} locale={ctx.barbershop.locale} board={board} report={report} weekNavBase="/barber/checador" />;
}
