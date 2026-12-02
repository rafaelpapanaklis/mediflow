// GET  /api/barber/whatsapp/plantillas/avisos → los avisos de plantillas que
//      Meta rechazó, pausó o desactivó (Inicio y la pantalla WhatsApp), ya en
//      palabras. NO llama a Meta: sale de lo último que se vio.
// POST /api/barber/whatsapp/plantillas/avisos { id } → la barbería cierra
//      ESE aviso (esa plantilla con ese estado). Si cambia de estado, sale
//      otro. Pide settings.edit: lo que se cierra deja de verlo todo el equipo.
//
// La barbería SIEMPRE sale de la sesión (openWaGate).
import { NextResponse } from "next/server";
import { hasBarberPermission } from "@/lib/barber-auth";
import { getBarberT } from "@/i18n/dictionaries/barber";
import { loadBarberTemplateAlerts } from "@/lib/barber/wa-plantillas-auto";
import { renderBarberTemplateAlerts } from "@/lib/barber/wa-plantillas-auto-core";
import { dismissPlantillaAlert } from "@/lib/barber/wa-plantillas-estado";
import { asString, jsonError, openWaGate, readJson } from "../../_server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const branchId = new URL(req.url).searchParams.get("branchId");
  const gate = await openWaGate({ permission: "whatsapp.view", branchId });
  if (gate.response) return gate.response;
  const { ctx, shopId } = gate.gate;
  try {
    const { alerts } = await loadBarberTemplateAlerts(shopId);
    const t = getBarberT(ctx.barbershop.locale);
    const perm = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
    return NextResponse.json({
      alerts: renderBarberTemplateAlerts(alerts, t),
      canDismiss: hasBarberPermission(perm, "settings.edit") && !ctx.verComo,
      labels: {
        open: t("barber.whatsapp.plantillasAviso.open"),
        dismiss: t("barber.whatsapp.plantillasAviso.dismiss"),
        reasonLabel: t("barber.whatsapp.plantillasAviso.reasonLabel"),
      },
    });
  } catch (err) {
    console.error("[GET barber/whatsapp/plantillas/avisos]", err);
    return jsonError("No se pudieron leer los avisos.", 500);
  }
}

export async function POST(req: Request) {
  const body = await readJson(req);
  const gate = await openWaGate({ permission: "settings.edit", branchId: asString(body?.branchId) });
  if (gate.response) return gate.response;
  const { ctx, shopId } = gate.gate;
  // «Ver como barbería» (soporte) no cierra avisos del dueño.
  if (ctx.verComo) return jsonError("Mientras ves como la barbería no se pueden cerrar sus avisos.", 403);

  const id = asString(body?.id) ?? "";
  const cut = id.lastIndexOf(":");
  if (cut <= 0) return jsonError("Aviso no válido.", 400);
  const name = id.slice(0, cut);
  const status = id.slice(cut + 1);
  try {
    // Solo se cierra un aviso que de verdad tiene ESTA barbería.
    const { alerts } = await loadBarberTemplateAlerts(shopId);
    const alert = alerts.find((a) => a.id === id && a.name === name && a.status === status);
    if (!alert) return NextResponse.json({ ok: true, dismissed: false });
    const ok = await dismissPlantillaAlert(shopId, alert.name, alert.status);
    return NextResponse.json({ ok, dismissed: ok });
  } catch (err) {
    console.error("[POST barber/whatsapp/plantillas/avisos]", err);
    return jsonError("No se pudo cerrar el aviso.", 500);
  }
}
