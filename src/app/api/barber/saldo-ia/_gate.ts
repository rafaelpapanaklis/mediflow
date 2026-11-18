// ═══════════════════════════════════════════════════════════════════════
// Candado de las rutas del Saldo IA de barber (ws6-t8): SOLO el Dueño.
//
//   · sesión de barber (getBarberContext) y barbería activa;
//   · rol OWNER (Rafael: «Saldo IA solo Dueño») además de billing.manage —
//     no basta un permiso delegado: aquí se mete la tarjeta y se gasta
//     dinero de la matriz;
//   · suscripción pagada y plan con el bot (whatsappBot), igual que el menú;
//   · la RAÍZ (dueña del monedero) sale de la sesión: parentId ?? sede.
//     Nada de esto se lee del body.
// ═══════════════════════════════════════════════════════════════════════
import { NextResponse } from "next/server";
import { getBarberContext, hasBarberPermission, type BarberContext } from "@/lib/barber-auth";
import { hasBarberPaidAccess } from "@/lib/barber/paid-access";
import { getBarberPlan } from "@/lib/barber/plans";
import { barberPlanHasFeature } from "@/lib/barber/plan-shared";
import { SaldoIaError } from "@/lib/barber/saldo-ia-recarga";

export const SALDO_IA_FEATURE = "whatsappBot";

export function jsonError(message: string, status: number, extra?: Record<string, unknown>) {
  return NextResponse.json({ error: message, ...(extra ?? {}) }, { status });
}

export type SaldoGate =
  | { ok: true; ctx: BarberContext; rootId: string; response?: undefined }
  | { ok: false; response: NextResponse; ctx?: undefined; rootId?: undefined };

export async function abrirSaldoIa(): Promise<SaldoGate> {
  const ctx = await getBarberContext();
  if (!ctx) return { ok: false, response: jsonError("No autorizado", 401) };
  if (!ctx.barbershop.isActive) return { ok: false, response: jsonError("Esta barbería está desactivada.", 403) };
  // Rol Dueño Y el permiso del menú (billing.manage): lo mismo que pide la
  // entrada «Saldo IA» y la página, para que nada se vea y luego dé 403.
  const perm = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
  if (ctx.role !== "OWNER" || !hasBarberPermission(perm, "billing.manage")) {
    return { ok: false, response: jsonError("Solo el Dueño de la barbería puede ver y recargar el Saldo IA.", 403, { code: "SOLO_DUENO" }) };
  }
  if (!(await hasBarberPaidAccess(ctx))) {
    return { ok: false, response: jsonError("Tu suscripción no está al corriente.", 402, { code: "SIN_PAGO" }) };
  }
  const plan = await getBarberPlan(ctx.barbershop.plan);
  if (!barberPlanHasFeature(plan, SALDO_IA_FEATURE)) {
    return { ok: false, response: jsonError("Tu plan no incluye el bot con IA.", 403, { code: "PLAN_FEATURE", feature: SALDO_IA_FEATURE }) };
  }
  const rootId = ctx.barbershop.parentId ?? ctx.barbershopId;
  return { ok: true, ctx, rootId };
}

export async function leerCuerpo(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function baseUrlDe(req: Request): string {
  return (process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXT_PUBLIC_SITE_URL ?? new URL(req.url).origin).replace(/\/+$/, "");
}

/** Traduce los errores conocidos; lo demás, 500 con log. */
export function respuestaDeError(err: unknown, donde: string) {
  if (err instanceof SaldoIaError) return jsonError(err.message, err.status, { code: err.code });
  console.error(`[api/barber/saldo-ia] ${donde}:`, (err as Error)?.message ?? err);
  return jsonError("No se pudo completar. Intenta de nuevo.", 500);
}
