import { NextRequest, NextResponse } from "next/server";
import { assertBarberPermission, getAccessibleBranchIds, getBarberContext } from "@/lib/barber-auth";
import { hasBarberPermission } from "@/lib/barber/permissions";
import {
  isWaitlistJoinError,
  joinWaitlist,
  listWaitlist,
  readWaitlistSetting,
  saveWaitlistSetting,
  waitlistScope,
  type WaitlistJoinErrorCode,
} from "@/lib/barber/lista-espera";

/**
 * /api/barber/waitlist — la LISTA DE ESPERA desde el panel (ws6-t4).
 *
 *   GET   → { ready, setting, active, recent }      (waitlist.manage)
 *   POST  → apuntar a alguien desde el mostrador     (waitlist.manage)
 *   PATCH → { enabled } encender/apagar la lista     (settings.edit)
 *
 * Sedes SIEMPRE de getAccessibleBranchIds (lectura) y la sede operada de la
 * sesión (alta e interruptor). Nunca un barbershopId del navegador. El rol
 * Barbero (si alguien le dio el permiso a mano) solo ve las entradas que lo
 * piden a él.
 */

export const dynamic = "force-dynamic";

const JOIN_ERRORS: Record<WaitlistJoinErrorCode, { status: number; message: string }> = {
  notReady: { status: 409, message: "Falta activar la lista de espera (SQL pendiente)." },
  off: { status: 409, message: "La lista de espera está apagada." },
  badRequest: { status: 400, message: "Revisa los datos." },
  badDate: { status: 400, message: "Elige un día de hoy en adelante (hasta 60 días)." },
  badName: { status: 400, message: "Escribe el nombre solo con letras." },
  badPhone: { status: 400, message: "Escribe un WhatsApp de México a 10 dígitos." },
  noServices: { status: 400, message: "Ese servicio ya no está disponible." },
  badBarber: { status: 400, message: "Ese barbero ya no está disponible." },
  phoneUnavailable: { status: 409, message: "Ese cliente está bloqueado o ya tiene 3 días apuntados." },
};

async function gate() {
  const ctx = await getBarberContext();
  if (!ctx) return { res: NextResponse.json({ error: "No autorizado" }, { status: 401 }), ctx: null };
  return { res: null, ctx };
}

function scopeOf(ctx: NonNullable<Awaited<ReturnType<typeof getBarberContext>>>) {
  return waitlistScope({
    role: ctx.role,
    canManage: hasBarberPermission({ role: ctx.role, permissionsOverride: ctx.user.permissionsOverride }, "waitlist.manage"),
    ownBarberId: ctx.barber?.id ?? null,
  });
}

export async function GET() {
  const { res, ctx } = await gate();
  if (!ctx) return res;
  const scope = scopeOf(ctx);
  if (!scope) return NextResponse.json({ error: "Sin permiso" }, { status: 403 });
  try {
    const barbershopIds = await getAccessibleBranchIds(ctx);
    const [list, setting] = await Promise.all([
      listWaitlist({ barbershopIds, scope, timezone: ctx.barbershop.timezone }),
      readWaitlistSetting(ctx.barbershopId),
    ]);
    return NextResponse.json({ ...list, setting });
  } catch (err) {
    console.error("[barber/waitlist GET] error:", err);
    return NextResponse.json({ error: "No pudimos leer la lista de espera" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const { res, ctx } = await gate();
  if (!ctx) return res;
  const scope = scopeOf(ctx);
  if (!scope) return NextResponse.json({ error: "Sin permiso" }, { status: 403 });
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    let barberId = typeof body?.barberId === "string" && body.barberId ? body.barberId : null;
    // El Barbero solo apunta clientes PARA ÉL.
    if (scope !== "all") barberId = scope.barberId;
    const result = await joinWaitlist({
      shop: { id: ctx.barbershopId, timezone: ctx.barbershop.timezone },
      dateISO: typeof body?.date === "string" ? body.date : "",
      barberId,
      serviceIds: Array.isArray(body?.serviceIds)
        ? (body!.serviceIds as unknown[]).filter((v): v is string => typeof v === "string")
        : [],
      clientName: typeof body?.name === "string" ? body.name : "",
      phone: typeof body?.phone === "string" ? body.phone : "",
      phoneCountry: typeof body?.phoneCountry === "string" ? body.phoneCountry : null,
      notes: typeof body?.notes === "string" ? body.notes : null,
      source: "PANEL",
      createdByUserId: ctx.barberUserId,
      ignoreSwitch: true,
    });
    if (isWaitlistJoinError(result)) {
      const ui = JOIN_ERRORS[result.error];
      return NextResponse.json({ error: ui.message, code: result.error }, { status: ui.status });
    }
    return NextResponse.json({ ok: true, id: result.id, duplicate: result.duplicate });
  } catch (err) {
    console.error("[barber/waitlist POST] error:", err);
    return NextResponse.json({ error: "No pudimos apuntarlo" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const { res, ctx } = await gate();
  if (!ctx) return res;
  try {
    assertBarberPermission(ctx, "settings.edit");
  } catch {
    return NextResponse.json({ error: "Sin permiso" }, { status: 403 });
  }
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (typeof body?.enabled !== "boolean") {
      return NextResponse.json({ error: "Solicitud inválida" }, { status: 400 });
    }
    const r = await saveWaitlistSetting(ctx.barbershopId, body.enabled);
    if (!r.ok) {
      return NextResponse.json(
        { error: r.reason === "sql_pendiente" ? "Falta activar la lista de espera (SQL pendiente)." : "No pudimos guardar", code: r.reason, value: r.value },
        { status: r.reason === "sql_pendiente" ? 409 : 500 },
      );
    }
    return NextResponse.json({ ok: true, value: r.value });
  } catch (err) {
    console.error("[barber/waitlist PATCH] error:", err);
    return NextResponse.json({ error: "No pudimos guardar" }, { status: 500 });
  }
}
