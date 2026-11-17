import type { BarberContext } from "@/lib/barber-auth";
import { hasBarberPermission } from "@/lib/barber/permissions";

/**
 * ¿Quién puede conectar un Google Calendar? Una persona del panel que ES
 * barbero (tiene su ficha ligada y activa) y tiene `google.own`. Se conecta
 * SIEMPRE el Google de SU ficha: el barbero sale de la sesión, nunca del
 * request. La sede guardada es la de esa ficha.
 */
// Se distingue con `"motivo" in puerta` (con strict:false, `!puerta.ok` no estrecha la unión).
export type PuertaGoogle =
  | { ok: true; barberId: string; barbershopId: string; barberUserId: string }
  | { ok: false; motivo: "permiso" | "sin_barbero" | "ver_como" };

export function puertaGoogle(ctx: BarberContext): PuertaGoogle {
  if (ctx.verComo) return { ok: false, motivo: "ver_como" };
  if (!hasBarberPermission({ role: ctx.role, permissionsOverride: ctx.user.permissionsOverride }, "google.own")) {
    return { ok: false, motivo: "permiso" };
  }
  const barber = ctx.barber;
  if (!barber?.id || !barber.isActive || !barber.barbershopId) return { ok: false, motivo: "sin_barbero" };
  return { ok: true, barberId: barber.id, barbershopId: barber.barbershopId, barberUserId: ctx.barberUserId };
}
