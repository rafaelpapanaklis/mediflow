// ═══════════════════════════════════════════════════════════════════════
// GET   /api/barber/campaigns/automaticas → ajustes de los mensajes
//                                           automáticos + su historial.
// PATCH /api/barber/campaigns/automaticas → enciende / apaga / configura UNO.
//
// Misma puerta que Campañas (plan Avanzado o Profesional, barbería de la
// SESIÓN, nunca un id del body). Ver: whatsapp.view. Encender o editar:
// campaigns.auto (Dueño y Encargado): cada mensaje que sale solo lo paga la
// barbería a Meta.
// ═══════════════════════════════════════════════════════════════════════
import { NextResponse } from "next/server";
import { hasBarberPermission } from "@/lib/barber-auth";
import {
  AUTO_SQL_FILE,
  AUTO_UNIT_USD,
  listAutoHistory,
  listBirthdayBonuses,
  readAutoMessages,
  saveAutoBirthday,
  saveAutoRebook,
  saveAutoReview,
  type SaveAutoResult,
} from "@/lib/barber/automaticos";
import { asString, jsonError, openCampaignsGate, readJson } from "../_server";

export const dynamic = "force-dynamic";

export async function GET() {
  const gate = await openCampaignsGate("whatsapp.view");
  if (gate.response) return gate.response;
  const { ctx } = gate.gate;
  try {
    const [view, history, bonuses] = await Promise.all([
      readAutoMessages(ctx.barbershopId),
      listAutoHistory(ctx),
      listBirthdayBonuses(ctx.barbershopId),
    ]);
    return NextResponse.json({
      ...view,
      history,
      // Bonos de estrellas ACTIVOS: el premio opcional del cumpleaños.
      bonuses,
      unitUsd: AUTO_UNIT_USD,
      sqlFile: AUTO_SQL_FILE,
      canEdit: hasBarberPermission({ role: ctx.role, permissionsOverride: ctx.user.permissionsOverride }, "campaigns.auto"),
    });
  } catch (err) {
    console.error("[GET barber/campaigns/automaticas]", err);
    return jsonError("No se pudieron leer los mensajes automáticos.", 500);
  }
}

const ERROR_TEXT: Record<NonNullable<SaveAutoResult["reason"]>, { status: number; text: string }> = {
  sql_pendiente: { status: 409, text: "Falta activar los mensajes automáticos en la base." },
  liga_invalida: { status: 400, text: "Esa liga no es de Google. Copia la de «Pedir reseñas» de tu Perfil de Negocio." },
  sin_liga: { status: 400, text: "Pon primero la liga de reseñas de Google." },
  bono_invalido: { status: 400, text: "Ese bono ya no existe o está apagado." },
  error: { status: 500, text: "No se pudo guardar." },
};

export async function PATCH(req: Request) {
  const body = await readJson(req);
  const gate = await openCampaignsGate("campaigns.auto");
  if (gate.response) return gate.response;
  const { ctx } = gate.gate;
  const section = asString(body?.section);
  try {
    let result: SaveAutoResult;
    if (section === "review") {
      result = await saveAutoReview(ctx.barbershopId, { enabled: body?.enabled, url: body?.url });
    } else if (section === "rebook") {
      result = await saveAutoRebook(ctx.barbershopId, { enabled: body?.enabled });
    } else if (section === "birthday") {
      result = await saveAutoBirthday(ctx.barbershopId, {
        enabled: body?.enabled,
        text: body?.text,
        bonusId: body?.bonusId === null ? "" : body?.bonusId,
      });
    } else {
      return jsonError("Sección desconocida.", 400);
    }
    if (!result.ok) {
      const e = ERROR_TEXT[result.reason ?? "error"];
      return NextResponse.json(
        { ok: false, code: (result.reason ?? "error").toUpperCase(), error: e.text, ...result.view },
        { status: e.status },
      );
    }
    return NextResponse.json({ ok: true, ...result.view });
  } catch (err) {
    console.error("[PATCH barber/campaigns/automaticas]", err);
    return jsonError("No se pudo guardar.", 500);
  }
}
