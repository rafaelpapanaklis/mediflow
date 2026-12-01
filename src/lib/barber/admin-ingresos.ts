import { Prisma } from "@prisma/client";
import {
  BARBER_ACTIVE_SUBSCRIPTION_STATUSES,
  BARBER_PLAN_IDS,
  isBarberPlanId,
  type BarberPlanId,
} from "@/lib/barber/plan-shared";
import { totalACobrarDeRecarga } from "@/lib/barber/saldo-ia-iva-core";

/**
 * ═══════════════════════════════════════════════════════════════════════
 * DaleControl BARBER — quién PAGA y cuánto entra al mes (panel de plataforma).
 *
 * Puro: sin prisma ni "server-only", para probarlo con `tsx --test` y para
 * que la lista, las métricas de /admin/barberias y el bloque «Barberías» de
 * la portada de /admin digan EL MISMO número.
 *
 * Por qué existe (Rafael, 15-nov-2026): el «MRR de barber» sumaba el precio
 * de lista de TODA matriz con acceso (active/trialing/paid). En producción
 * hay barberías «active» activadas a mano, sin Stripe: no pagan nada y se
 * contaban como ingreso. El ingreso es SOLO lo que cobra Stripe.
 *
 * DOS FUENTES (decisión #5 de Rafael, 15-nov-2026)
 *  · «cobros» — con sql/barber_cobros.sql pegado, cada cobro de Stripe queda
 *    en barber_subscription_payments y lo que Stripe cobra HOY en
 *    barber_subscriptions (cobros.ts → cargarCobrosAdmin):
 *      - PAGA = la matriz tiene un COBRO VIGENTE (un cobro pagado cuyo
 *        periodo no ha vencido) y su estado da acceso. Una reactivada a mano
 *        con un id viejo de Stripe ya NO cuenta (no tiene cobro vigente).
 *      - Su pago al mes = el importe REAL de su suscripción en Stripe
 *        (anual ÷ 12), no el precio de lista de hoy.
 *      - «Cobrado este mes» = la suma de lo que Stripe cobró en el mes.
 *  · «lista» — sin las tablas (antes de pegar el SQL) se queda el criterio
 *    de antes: `stripeSubscriptionId` + "active", a precio de lista, y
 *    «cobrado este mes» sin dato. La UI lo rotula.
 *
 * REGLAS QUE NO CAMBIAN
 *  - CORTESÍA = tiene acceso (active/trialing/paid) pero no paga por Stripe.
 *  - PRUEBA = Stripe en `trialing`: suscripción real, todavía sin cobro.
 *  - SIN PAGAR = sin acceso: pending_payment, past_due, canceled, suspended…
 *  - La MATRIZ es la cuenta: las sucursales heredan el estado de su matriz y
 *    la suscripción se paga una sola vez (ver applyBarberSubscription). Aquí
 *    sólo entran matrices; contar sucursales cobraría dos veces.
 *  - Dinero en Decimal y precios SIEMPRE de `barber_plan_configs` o de Stripe
 *    (los pasa quien llama); aquí no hay un solo importe escrito a mano.
 * ═══════════════════════════════════════════════════════════════════════
 */

export type CobroBarberia = "stripe" | "cortesia" | "prueba" | "sin_pagar";
export type FuenteIngresoBarber = "cobros" | "lista";

/** Único estado de Stripe que cuenta como ingreso del mes. */
export const BARBER_ESTADO_QUE_COBRA = "active";

export interface CuentaParaCobro {
  /** Id de la matriz: con él se busca su registro de cobros. */
  id?: string;
  plan: string | null;
  subscriptionStatus: string | null;
  /** El id o, si ya se resolvió, un booleano «tiene suscripción de Stripe». */
  stripeSubscriptionId: string | boolean | null;
}

/** Lo que el registro de cobros sabe de UNA matriz (cobros.ts lo arma). */
export interface RegistroCobro {
  /** Tiene un cobro pagado cuyo periodo no ha vencido. */
  vigente: boolean;
  /** Pesos al mes que cobra Stripe hoy (anual ÷ 12); null = sin dato. */
  mensual: Prisma.Decimal | null;
  /** Cobrado en el mes en curso, en pesos. */
  cobradoMes: Prisma.Decimal;
}

/** El registro completo; null/undefined = tablas sin pegar (fuente «lista»). */
export interface RegistroCobros {
  porBarberia: Map<string, RegistroCobro>;
  cobradoMes: Prisma.Decimal;
}

function registroDe(shop: CuentaParaCobro, cobros: RegistroCobros | null | undefined): RegistroCobro | null {
  if (!cobros || !shop.id) return null;
  return cobros.porBarberia.get(shop.id) ?? null;
}

export function clasificarCobro(
  shop: Omit<CuentaParaCobro, "plan">,
  cobros?: RegistroCobros | null,
): CobroBarberia {
  const status = shop.subscriptionStatus ?? "";
  if (!BARBER_ACTIVE_SUBSCRIPTION_STATUSES.has(status)) return "sin_pagar";
  const conStripe = Boolean(shop.stripeSubscriptionId);
  if (cobros) {
    if (registroDe(shop as CuentaParaCobro, cobros)?.vigente) return "stripe";
  } else if (conStripe && status === BARBER_ESTADO_QUE_COBRA) {
    return "stripe";
  }
  if (conStripe && status === "trialing") return "prueba";
  return "cortesia";
}

const CERO = new Prisma.Decimal(0);

function planDe(plan: string | null): BarberPlanId {
  return isBarberPlanId(plan) ? plan : "BASICO";
}

/**
 * Lo que esta matriz le paga HOY al mes a DaleControl: $0 si no paga; si
 * paga, el importe REAL de Stripe (con registro) o su plan a precio de lista
 * (sin registro, o con registro pero sin términos guardados todavía).
 */
export function pagoMensual(
  shop: CuentaParaCobro,
  precios: Partial<Record<BarberPlanId, Prisma.Decimal>>,
  cobros?: RegistroCobros | null,
): Prisma.Decimal {
  if (clasificarCobro(shop, cobros) !== "stripe") return CERO;
  const real = registroDe(shop, cobros)?.mensual;
  if (real) return real;
  return precios[planDe(shop.plan)] ?? CERO;
}

export interface ResumenIngresosBarber {
  /** Matrices dadas de alta (cualquier estado). Una sucursal no es una barbería más. */
  barberias: number;
  pagan: number;
  cortesia: number;
  prueba: number;
  sinPagar: number;
  /** Ingreso mensual recurrente: sólo las que pagan por Stripe. String decimal ("749.00"). */
  mrr: string;
  porPlan: { planId: BarberPlanId; pagan: number; mrr: string }[];
  /** «cobros» = importes reales de Stripe; «lista» = sin registro, a precio de lista. */
  fuente?: FuenteIngresoBarber;
  /** Lo que Stripe cobró en el mes en curso (México). null = sin registro. */
  cobradoMes?: string | null;
}

/** Resumen de cobro del vertical a partir de las MATRICES (parentId = null). */
export function resumirIngresosBarber(
  matrices: CuentaParaCobro[],
  precios: Partial<Record<BarberPlanId, Prisma.Decimal>>,
  cobros?: RegistroCobros | null,
): ResumenIngresosBarber {
  const cuenta: Record<CobroBarberia, number> = { stripe: 0, cortesia: 0, prueba: 0, sin_pagar: 0 };
  const porPlan = new Map<BarberPlanId, { pagan: number; mrr: Prisma.Decimal }>(
    BARBER_PLAN_IDS.map((id) => [id, { pagan: 0, mrr: CERO }]),
  );
  let mrr = CERO;
  for (const m of matrices) {
    const cobro = clasificarCobro(m, cobros);
    cuenta[cobro] += 1;
    if (cobro !== "stripe") continue;
    const monto = pagoMensual(m, precios, cobros);
    mrr = mrr.add(monto);
    const b = porPlan.get(planDe(m.plan))!;
    b.pagan += 1;
    b.mrr = b.mrr.add(monto);
  }
  return {
    barberias: matrices.length,
    pagan: cuenta.stripe,
    cortesia: cuenta.cortesia,
    prueba: cuenta.prueba,
    sinPagar: cuenta.sin_pagar,
    mrr: mrr.toFixed(2),
    porPlan: BARBER_PLAN_IDS.map((planId) => {
      const b = porPlan.get(planId)!;
      return { planId, pagan: b.pagan, mrr: b.mrr.toFixed(2) };
    }),
    fuente: cobros ? "cobros" : "lista",
    cobradoMes: cobros ? cobros.cobradoMes.toFixed(2) : null,
  };
}

// ── Portada de /admin: cobros de barber para la gráfica «Ingresos y altas» ──
//
// ws6-t2 (1-dic-2026). La gráfica suma TODAS las líneas en una sola base: LO
// COBRADO, con el IVA que se haya cobrado (la que ya usaba la serie del dental).
// Aquí se convierten las dos tablas de barber a esa base, en centavos:
//  · barber_subscription_payments.amount_cents YA es el total cobrado por Stripe
//    (86884 = $749 + 16 %); se toma tal cual, sólo `paid` y con `paid_at`.
//  · barber_ia_topups.amountCents es el saldo abonado, SIN IVA: lo cobrado es
//    metadata.totalCents (`totalACobrarDeRecarga`); las de antes de la regla del
//    IVA no traen totalCents y se cobraron sin IVA → su monto pelado.

export interface PagoSuscripcionBarberCrudo {
  status: string;
  amountCents: number;
  paidAt: Date | null;
}

export interface RecargaIaBarberCruda {
  status: string;
  amountCents: number;
  metadata: unknown;
  paidAt: Date | null;
  createdAt: Date;
}

export interface CobroBarberPortada {
  centavos: number;
  cuando: Date;
}

/** Suscripciones de barber cobradas (`paid` con `paid_at`), en centavos de lo cobrado. */
export function suscripcionesBarberParaPortada(pagos: PagoSuscripcionBarberCrudo[]): CobroBarberPortada[] {
  const out: CobroBarberPortada[] = [];
  for (const p of pagos) {
    if (p.status !== "paid" || !p.paidAt) continue;
    const centavos = Math.round(Number(p.amountCents));
    if (!Number.isFinite(centavos)) continue;
    out.push({ centavos, cuando: p.paidAt });
  }
  return out;
}

/** Recargas de Saldo IA de barber pagadas (`PAID`), en centavos de lo cobrado (con su IVA). */
export function recargasIaBarberParaPortada(recargas: RecargaIaBarberCruda[]): CobroBarberPortada[] {
  const out: CobroBarberPortada[] = [];
  for (const r of recargas) {
    if (r.status !== "PAID") continue;
    const base = Math.round(Number(r.amountCents));
    if (!Number.isFinite(base)) continue;
    out.push({ centavos: totalACobrarDeRecarga(base, r.metadata), cuando: r.paidAt ?? r.createdAt });
  }
  return out;
}

// ── Barberías de prueba: fuera de las «Altas» de la portada (Rafael, 1-dic-2026) ──
// UNA sola constante. Una matriz es de prueba si su nombre o su slug trae una de
// estas PALABRAS (palabra entera, sin acentos ni mayúsculas: «QA-F Barbería»,
// «PRUEBA QA Medicion Uno», «barberia-prueba-dalecontrol»), o si su id está en la
// lista a mano. Palabra entera y no subcadena: «Aquarius» o «Contestó» no son
// de prueba. Las reales (Barba Negra, Fénix…) no traen ninguna.
export const BARBERIAS_DE_PRUEBA = {
  palabras: ["prueba", "pruebas", "qa", "test", "tests", "testing", "demo", "demos"],
  ids: [
    // «Barba Negra Barber», slug barba-negra-barber-anterior: el duplicado de la
    // cuenta real (cmwgw90i8001bprech290of2b), que sí cuenta.
    "cmwe9m0cd000v30pkrkna8t8t",
    // «Barbería B», slug botmx3wwnv8-b: la deja bot-integration.test.ts
    // (slug `bot<base36>-a|b`) cuando corre contra la base de producción.
    "cmx3wwpq1000ljimq8ewi1ytj",
  ],
} as const;

export interface BarberiaParaAlta {
  id: string;
  name: string | null;
  slug: string | null;
  createdAt: Date;
}

function palabrasDe(texto: string | null): string[] {
  return (texto ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

export function esBarberiaDePrueba(b: Pick<BarberiaParaAlta, "id" | "name" | "slug">): boolean {
  if ((BARBERIAS_DE_PRUEBA.ids as readonly string[]).includes(b.id)) return true;
  const palabras = BARBERIAS_DE_PRUEBA.palabras as readonly string[];
  return [...palabrasDe(b.name), ...palabrasDe(b.slug)].some((p) => palabras.includes(p));
}

/** Fechas de alta de las barberías que cuentan (sin las de prueba). */
export function altasBarberParaPortada(barberias: BarberiaParaAlta[]): Date[] {
  return barberias.filter((b) => !esBarberiaDePrueba(b)).map((b) => b.createdAt);
}
