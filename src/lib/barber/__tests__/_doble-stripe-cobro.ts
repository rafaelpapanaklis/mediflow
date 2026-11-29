/**
 * Dobles compartidos por las pruebas del cobro de la suscripción barber
 * (iva-suscripcion.test.ts y plan-anual.test.ts): Stripe en memoria (⛔ nada sale
 * a la red), la base de la barbería como puerto falso y planes de prueba.
 * No es una prueba (empieza con «_»: ningún runner lo toma).
 */
import type { BarberBillingDb, BarberBillingShop } from "@/lib/barber/billing";

// Red de seguridad: si algún camino escapara del `persist` inyectado (p. ej. un
// precio que se crea dentro de un checkout), Prisma pegaría contra un puerto
// muerto en lugar de escribir en barber_plan_configs de una base de verdad.
process.env.DATABASE_URL = "postgresql://prueba@127.0.0.1:9/sin_base?connect_timeout=1";
process.env.DIRECT_URL = process.env.DATABASE_URL;
import {
  FALLBACK_BARBER_PLAN_CONFIG,
  type BarberPlanId,
  type BarberResolvedPlan,
} from "@/lib/barber/plan-shared";

export const TASA = "txr_1BarberIvaPrueba16";
export const ENV_KEYS = [
  "STRIPE_IVA_TAX_RATE_ID",
  "STRIPE_AUTOMATIC_TAX",
  "BARBER_STRIPE_IVA_TAX_RATE_ID",
  "BARBER_STRIPE_AUTOMATIC_TAX",
] as const;

export function envIva(vals: Partial<Record<(typeof ENV_KEYS)[number], string>>) {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, vals);
}

export function plan(id: BarberPlanId, over: Partial<BarberResolvedPlan> = {}): BarberResolvedPlan {
  const fb = FALLBACK_BARBER_PLAN_CONFIG[id];
  return { id, ...fb, features: { ...fb.features }, ...over } as BarberResolvedPlan;
}

/* ═══════════════ Doble de Stripe ═══════════════ */

export interface PrecioDoble {
  id: string;
  active: boolean;
  currency: string;
  unit_amount: number;
  recurring: { interval: string };
  lookup_key: string | null;
  metadata: Record<string, string>;
  product: string;
}

export function stripeDoble() {
  const llamadas = {
    sessions: [] as any[],
    updates: [] as Array<{ id: string; p: any }>,
    previews: [] as any[],
    pricesCreate: [] as any[],
    productsCreate: [] as any[],
    customersCreate: [] as any[],
    couponsCreate: [] as any[],
  };
  const precios = new Map<string, PrecioDoble>();
  const idem = new Map<string, string>();
  const subs = new Map<string, any>();
  let n = 0;
  /** Lo que devuelve la simulación de Stripe (si no, el prorrateo de ejemplo de abajo). */
  const respuestas: { preview: any } = { preview: null };

  const stripe: any = {
    customers: {
      create: async (p: any) => {
        llamadas.customersCreate.push(p);
        return { id: "cus_nuevo" };
      },
    },
    products: {
      search: async () => ({ data: [] }),
      create: async (p: any, o: any) => {
        llamadas.productsCreate.push({ p, o });
        return { id: `prod_${p.metadata.dc_plan}` };
      },
    },
    prices: {
      retrieve: async (id: string) => {
        const pr = precios.get(id);
        if (!pr) throw Object.assign(new Error(`No such price: ${id}`), { code: "resource_missing", statusCode: 404 });
        return { ...pr, product: { id: pr.product, metadata: { dc_vertical: "barber" } } };
      },
      list: async (q: any) => ({
        data: [...precios.values()].filter((p) => p.active && q.lookup_keys.includes(p.lookup_key)),
      }),
      create: async (p: any, o: any) => {
        llamadas.pricesCreate.push({ p, o });
        const key = o?.idempotencyKey;
        if (key && idem.has(key)) return precios.get(idem.get(key)!)!;
        // transfer_lookup_key: el lookup_key se mueve al precio nuevo.
        for (const viejo of precios.values()) if (viejo.lookup_key === p.lookup_key) viejo.lookup_key = null;
        const pr: PrecioDoble = {
          id: `price_${++n}`,
          active: true,
          currency: p.currency,
          unit_amount: p.unit_amount,
          recurring: { interval: p.recurring.interval },
          lookup_key: p.lookup_key,
          metadata: p.metadata,
          product: p.product,
        };
        precios.set(pr.id, pr);
        if (key) idem.set(key, pr.id);
        return pr;
      },
    },
    coupons: {
      retrieve: async (id: string) => ({ id }),
      create: async (p: any) => {
        llamadas.couponsCreate.push(p);
        return p;
      },
    },
    checkout: {
      sessions: {
        create: async (p: any) => {
          llamadas.sessions.push(p);
          return { id: "cs_prueba", url: "https://checkout.stripe.test/cs_prueba" };
        },
      },
    },
    subscriptions: {
      retrieve: async (id: string) => {
        const s = subs.get(id);
        if (!s) throw Object.assign(new Error("No such subscription"), { code: "resource_missing" });
        return s;
      },
      update: async (id: string, p: any) => {
        llamadas.updates.push({ id, p });
        const s = subs.get(id);
        const priceId = p.items?.[0]?.price;
        const pr = priceId ? precios.get(priceId) : null;
        const nuevo = {
          ...s,
          ...(p.cancel_at_period_end !== undefined ? { cancel_at_period_end: p.cancel_at_period_end } : {}),
          // Como Stripe: apagar cancel_at_period_end o mandar cancel_at vacío quita la fecha de cancelación.
          ...(p.cancel_at_period_end === false || p.cancel_at === "" ? { cancel_at: null } : {}),
          metadata: p.metadata ?? s.metadata,
          items: pr ? { data: [{ ...s.items.data[0], price: pr, tax_rates: p.items[0].tax_rates ?? [] }] } : s.items,
        };
        subs.set(id, nuevo);
        return nuevo;
      },
    },
    invoices: {
      createPreview: async (p: any) => {
        llamadas.previews.push(p);
        if (respuestas.preview) return respuestas.preview;
        // Prorrateo simulado: −100.00 de crédito (sin IVA, el concepto viejo no lo llevaba) y +300.00
        // del plan nuevo, con su IVA 16 % = 48.00.
        return {
          currency: "mxn",
          amount_due: 24800,
          tax: 4800,
          lines: { data: [{ proration: true, amount: -10000 }, { proration: true, amount: 30000 }] },
        };
      },
    },
    taxRates: {
      retrieve: async (id: string) => ({ id, percentage: 16, inclusive: false, active: true }),
    },
  };
  return { stripe, llamadas, precios, subs, respuestas };
}

/** Siembra un precio barber «usable» (como si ya estuviera en Stripe y guardado en la tabla). */
export function sembrarPrecio(precios: Map<string, PrecioDoble>, id: string, planId: string, cents: number, interval = "month") {
  precios.set(id, {
    id,
    active: true,
    currency: "mxn",
    unit_amount: cents,
    recurring: { interval },
    lookup_key: `dcbarber_${planId}_${interval}_${cents}`,
    metadata: { dc_vertical: "barber", dc_plan: planId, dc_interval: interval },
    product: `prod_${planId}`,
  });
}

export function shop(over: Partial<BarberBillingShop> = {}): BarberBillingShop {
  return {
    id: "shop_1",
    name: "Barba Prueba",
    email: "dueno@prueba.local",
    locale: "es",
    plan: "BASICO",
    subscriptionStatus: "pending_payment",
    stripeCustomerId: "cus_1",
    stripeSubscriptionId: null,
    ...over,
  };
}

export function fakeDb(): { db: BarberBillingDb; writes: any[] } {
  const writes: any[] = [];
  const db: BarberBillingDb = {
    barbershop: {
      async findFirst() {
        return { id: "shop_1", stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_vieja" };
      },
      async update(a: unknown) {
        writes.push(a);
        return {};
      },
      async updateMany(a: unknown) {
        writes.push(a);
        return { count: 0 };
      },
    },
  };
  return { db, writes };
}

/** Suscripción barber VIVA de antes del IVA (como Barba Negra): concepto sin tasas. */
export function subVieja(planId: string, cents: number) {
  return {
    id: "sub_vieja",
    status: "active",
    customer: "cus_1",
    cancel_at_period_end: false,
    metadata: { dc_vertical: "barber", dc_kind: "barber-subscription", barbershopId: "shop_1", dc_plan: planId },
    items: {
      data: [
        {
          id: "si_1",
          quantity: 1,
          current_period_end: Math.floor(Date.now() / 1000) + 20 * 86400,
          tax_rates: [],
          price: {
            id: `price_viejo_${planId}`,
            unit_amount: cents,
            currency: "mxn",
            recurring: { interval: "month" },
            metadata: { dc_vertical: "barber", dc_plan: planId },
          },
        },
      ],
    },
  };
}
