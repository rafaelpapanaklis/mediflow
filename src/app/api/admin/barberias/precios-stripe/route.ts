import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { clearBarberPlanConfigCache, getBarberPlans } from "@/lib/barber/plans";
import { BARBER_PLAN_IDS } from "@/lib/barber/plan-shared";
import {
  barberStripeUnavailable,
  getBarberStripe,
  prepararPreciosBarberEnStripe,
  revisarTasaIvaBarber,
  toCents,
} from "@/lib/barber/billing";

// ═══════════════════════════════════════════════════════════════════════
// POST /api/admin/barberias/precios-stripe — «Preparar precios en Stripe».
//
// Deja en Stripe el precio vigente de los 3 planes barber (mensual, y anual
// si la fila trae priceYearly) SIN esperar a la primera compra, y guarda el id
// en barber_plan_configs. Es ensureBarberStripePrice tal cual: idempotente
// (correrlo dos veces no crea duplicados). Además LEE la tasa de IVA
// configurada para decir si los cobros nuevos pueden salir.
//
// Solo admins de DaleControl: getAdminSession (sesión en BD con revocación),
// el MISMO candado que el resto de /api/admin/barberias.
// ═══════════════════════════════════════════════════════════════════════

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const admin = await getAdminSession();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const stripe = getBarberStripe();
  if (!stripe) return NextResponse.json(barberStripeUnavailable(), { status: 503 });

  // Los precios salen de la TABLA, no del respaldo del código: si la tabla no
  // se puede leer, le falta un plan o lo que resolvió getBarberPlans no cuadra
  // con sus filas (getBarberPlans cae al respaldo en silencio), no se crea nada.
  let filas: Array<{ planId: string; priceMonthly: unknown; priceYearly: unknown }>;
  try {
    filas = await prisma.barberPlanConfig.findMany({
      select: { planId: true, priceMonthly: true, priceYearly: true },
    });
  } catch (err) {
    console.error("POST /api/admin/barberias/precios-stripe: tabla de planes", err);
    return NextResponse.json({ error: "No pude leer barber_plan_configs. No se creó nada en Stripe." }, { status: 503 });
  }
  const faltan = BARBER_PLAN_IDS.filter((id) => !filas.some((f) => f.planId === id));
  if (faltan.length > 0) {
    return NextResponse.json(
      { error: `A barber_plan_configs le faltan planes (${faltan.join(", ")}). No se creó nada en Stripe.` },
      { status: 409 },
    );
  }

  try {
    clearBarberPlanConfigCache();
    const plans = await getBarberPlans();
    const descuadre = plans.filter((p) => {
      const f = filas.find((x) => x.planId === p.id)!;
      const anualTabla = f.priceYearly === null || f.priceYearly === undefined ? null : toCents(f.priceYearly as never);
      const anualPlan = p.priceYearly === null || p.priceYearly === undefined ? null : toCents(p.priceYearly);
      return toCents(f.priceMonthly as never) !== toCents(p.priceMonthly) || anualTabla !== anualPlan;
    });
    if (descuadre.length > 0) {
      clearBarberPlanConfigCache();
      return NextResponse.json(
        { error: "No pude leer los precios de la tabla con certeza (reintenta). No se creó nada en Stripe." },
        { status: 503 },
      );
    }
    const precios = await prepararPreciosBarberEnStripe(stripe, plans);
    const iva = await revisarTasaIvaBarber(stripe);
    console.info(
      `[admin barberias] precios en Stripe preparados por ${admin.user.email}:`,
      precios.map((p) => (p.ok ? `${p.planId}/${p.interval}=${p.priceId}${p.nuevo ? " (nuevo)" : ""}` : `${p.planId}/${p.interval}: ${p.error}`)).join(", "),
    );
    return NextResponse.json({ precios, iva });
  } catch (err) {
    console.error("POST /api/admin/barberias/precios-stripe error:", err);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
