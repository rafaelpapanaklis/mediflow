// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — MEDICIÓN DE ANUNCIOS, el NÚCLEO PURO (ws6-t2, 29-nov-2026).
//
// Lo que Meta (píxel + API de Conversiones), GA4 y Google Ads tienen que saber
// de una barbería, con los MISMOS destinos que el dental (píxel «DaleControl
// Web», G-Q3HM012SPZ, AW-18276007996 · «Pago completado»), todos reutilizados
// por import desde src/lib/analytics/** y src/lib/gtag.ts, sin tocarlos:
//
//   1. Clic en cualquier WhatsApp de /barberias → Lead (píxel) + generate_lead (GA4).
//   2. Alta terminada en /barber/registro       → CompleteRegistration (píxel + CAPI,
//                                                  mismo event_id) + sign_up (GA4).
//   3. PRIMER pago de la barbería en Stripe      → Purchase (CAPI desde el webhook, y
//                                                  píxel al volver, mismo event_id = cs_…)
//                                                  + purchase (GA4) + «Pago completado».
//
// QUÉ DISTINGUE A BARBER (comparten píxel, propiedad y cuenta de Ads con el dental):
//   · Meta: `content_category: "barber"` en todos los eventos; el Lead lleva además
//     `content_name: "barber_whatsapp_<origen>"`.
//   · GA4:  el parámetro `vertical: "barber"` en todos; el purchase lleva el plan como
//     item «DaleControl Barber <plan>» con `item_category: "barber"`.
//   · Google Ads: la acción «Pago completado» no admite parámetros propios (solo valor,
//     moneda y transaction_id). Lo que separa Barber ahí es la CAMPAÑA que trajo el
//     clic (las de Barber son otras) — ver el reporte de ws6-t2.
//
// NADA pasa por `registrarPaso` (embudo.ts) a propósito: es el embudo del dental
// (whatsapp_clic, registro_ok, pago_ok) y contaría a las barberías como suyas en
// /admin y en GA4.
//
// Sin red, sin base, sin window: se prueba con `tsx --test`. Lo importan el
// navegador (medicion-navegador.ts) y el servidor (medicion-servidor.ts).
// ═══════════════════════════════════════════════════════════════════════

import { centavosAPesos, centavosSinImpuesto } from "@/app/dashboard/suspended/success/conversion-pago";

/** Valor de `content_category` (Meta) y de `vertical` (GA4) en todo evento de Barber. */
export const BARBER_VERTICAL_MEDICION = "barber";

/** Nombre del producto en los eventos (content_name de Meta, item_name de GA4). */
export const BARBER_PRODUCTO_MEDICION = "DaleControl Barber";

// ── 1. Lead: clic en un WhatsApp de DaleControl desde /barberias ─────────

/**
 * Dónde estaba el botón. Lista CERRADA: solo estos valores viajan a Meta y a GA4.
 *   flotante    «Iniciar conversación» o «Te escribimos» de la tarjeta del botón verde
 *   hero        el secundario de la portada
 *   banda       la banda de contacto entre Precios y Preguntas
 *   precio      el enlace bajo el botón de cada plan
 *   barra_movil «WhatsApp» de la barra fija de celular (abra o no la tarjeta)
 *   pie         la columna Contacto del pie
 *   blog        «Escríbenos» de los anuncios dentro de los artículos del blog
 */
export const ORIGENES_LEAD_BARBER = ["flotante", "hero", "banda", "precio", "barra_movil", "pie", "blog"] as const;
export type OrigenLeadBarber = (typeof ORIGENES_LEAD_BARBER)[number];

export function esOrigenLeadBarber(v: unknown): v is OrigenLeadBarber {
  return typeof v === "string" && (ORIGENES_LEAD_BARBER as readonly string[]).includes(v);
}

/** `content_name` del Lead: dice que es Barber aunque el número de WhatsApp sea el mismo del dental. */
export function contentNameLeadBarber(origen: OrigenLeadBarber): string {
  return `barber_whatsapp_${origen}`;
}

/** Parámetros de `generate_lead` (evento recomendado de GA4). Sin datos personales. */
export function parametrosGenerateLeadBarber(origen: OrigenLeadBarber, ga4Id: string): Record<string, string> {
  return {
    send_to: ga4Id,
    lead_source: "whatsapp",
    origen,
    vertical: BARBER_VERTICAL_MEDICION,
  };
}

// ── 2. Registro ──────────────────────────────────────────────────────────

/**
 * event_id del alta. Lo genera el NAVEGADOR antes de enviar el formulario y viaja
 * en el cuerpo: así la respuesta del alta sigue siendo IDÉNTICA se haya creado la
 * cuenta o el correo ya existiera (revisión de seguridad 28-nov, m3) y aun así el
 * píxel y el servidor comparten el id. El servidor solo manda su
 * CompleteRegistration cuando de verdad creó la barbería.
 */
export const EVENT_ID_REGISTRO_BARBER_RE = /^barber\.alta\.[a-z0-9]{12,40}$/;

export function nuevoEventIdRegistroBarber(ahora: number = Date.now(), azar: () => number = Math.random): string {
  const pedazo = () => Math.floor(azar() * 36 ** 6).toString(36).padStart(6, "0");
  return `barber.alta.${ahora.toString(36)}${pedazo()}${pedazo()}`;
}

/** El event_id que mandó el navegador, solo si tiene la forma nuestra; si no, null. */
export function eventIdRegistroValido(v: unknown): string | null {
  return typeof v === "string" && EVENT_ID_REGISTRO_BARBER_RE.test(v) ? v : null;
}

/** Sin event_id válido del navegador (JS viejo en caché): uno del servidor, sin gemelo en el píxel. */
export function eventIdRegistroDeRespaldo(barbershopId: string): string {
  return `barber.alta.srv.${barbershopId}`;
}

// ── 3. Primer pago ───────────────────────────────────────────────────────

/** Marca de la sesión de Checkout: "1" = primera contratación de la barbería (sin suscripción previa). */
export const BARBER_PRIMERA_METADATA = "dc_primera";

/** El dc_kind de la suscripción de la barbería (= BARBER_STRIPE_KIND de billing.ts; una prueba lo fija). */
export const BARBER_KIND_SUSCRIPCION = "barber-subscription";

/** Lo mínimo de una Stripe.Checkout.Session (asignable desde el SDK). */
export interface SesionCompraBarber {
  id: string;
  payment_status?: string | null;
  amount_total?: number | null;
  total_details?: { amount_tax?: number | null } | null;
  currency?: string | null;
  metadata?: Record<string, string> | null;
  customer_details?: { email?: string | null; phone?: string | null } | null;
}

export interface CompraBarber {
  /** Id de la sesión de Checkout: event_id de Meta, transaction_id de GA4 y de Google Ads. */
  transactionId: string;
  /** Pesos SIN IVA con el cupón del primer mes ya descontado (mismo criterio que el dental). */
  valueMxn: number;
  currency: string;
  /** dc_plan del checkout (BASICO | AVANZADO | PROFESIONAL) o null. */
  planId: string | null;
  interval: "month" | "year" | null;
}

const SESION_RE = /^cs_(test|live)_[A-Za-z0-9]{8,}$/;

/**
 * ¿La sesión es la PRIMERA contratación? La marca `dc_primera` la estampa el checkout
 * desde ws6-t2. Las sesiones creadas antes (caducan en 24 h) no la llevan: para ellas
 * vale el cupón del primer mes, que solo se aplica en la primera contratación mensual.
 */
export function esPrimeraContratacion(meta: Record<string, string> | null | undefined): boolean {
  const m = meta ?? {};
  if (m[BARBER_PRIMERA_METADATA] !== undefined) return m[BARBER_PRIMERA_METADATA] === "1";
  return typeof m.firstMonthCoupon === "string" && m.firstMonthCoupon.trim() !== "";
}

/**
 * ¿Esta sesión es el PRIMER pago de ESTA barbería? Todas las reglas a la vez:
 * sesión de Checkout real (cs_…), suscripción de barber, de la barbería que dice
 * el servidor (nunca de la URL), cobro acreditado y primera contratación.
 * Renovaciones, reactivaciones, cambios de plan, Saldo IA y el dental: null.
 *
 * VALOR (como el dental, decisión de Rafael del 25-sep para «Pago completado»):
 * lo cobrado SIN IVA y con el cupón ya descontado = amount_total − amount_tax.
 */
export function decidirCompraBarber(
  sesion: SesionCompraBarber | null | undefined,
  barbershopId: string | null | undefined,
): CompraBarber | null {
  if (!sesion || !barbershopId) return null;
  if (typeof sesion.id !== "string" || !SESION_RE.test(sesion.id)) return null;
  const meta = sesion.metadata ?? {};
  if (meta.dc_kind !== BARBER_KIND_SUSCRIPCION) return null;
  if (meta.barbershopId !== barbershopId) return null;
  if (sesion.payment_status !== "paid") return null;
  if (!esPrimeraContratacion(meta)) return null;
  const interval = meta.dc_interval === "month" || meta.dc_interval === "year" ? meta.dc_interval : null;
  return {
    transactionId: sesion.id,
    valueMxn: centavosAPesos(
      centavosSinImpuesto({ amount_total: sesion.amount_total ?? null, total_details: sesion.total_details ?? null }),
    ),
    currency: (sesion.currency || "mxn").toUpperCase(),
    planId: typeof meta.dc_plan === "string" && /^[A-Z_]{2,32}$/.test(meta.dc_plan) ? meta.dc_plan : null,
    interval,
  };
}

/** Lo que el navegador recibe de /api/barber/billing/confirm para medir el primer pago. */
export interface CompraBarberNavegador {
  transactionId: string;
  valueMxn: number;
  currency: string;
  /** Plan contratado para el `items` de GA4 (nombre de la tabla de planes). */
  plan: { id: string; name: string; billing?: "monthly" | "annual" } | null;
  /** Hash SHA-256 del correo de la barbería (conversiones mejoradas de Google). Nunca en claro. */
  userData?: { sha256_email_address?: string } | null;
}

/** La forma que espera el navegador. `planName` sale de barber_plan_configs (nunca escrito aquí). */
export function compraParaNavegador(
  compra: CompraBarber,
  planName: string | null,
  sha256Correo: string | null,
): CompraBarberNavegador {
  return {
    transactionId: compra.transactionId,
    valueMxn: compra.valueMxn,
    currency: compra.currency,
    plan: compra.planId
      ? {
          id: compra.planId,
          name: `${BARBER_PRODUCTO_MEDICION} ${planName || compra.planId}`,
          ...(compra.interval ? { billing: compra.interval === "year" ? ("annual" as const) : ("monthly" as const) } : {}),
        }
      : null,
    ...(sha256Correo && /^[0-9a-f]{64}$/.test(sha256Correo) ? { userData: { sha256_email_address: sha256Correo } } : {}),
  };
}

/** ¿Lo que llegó del servidor sirve para medir? (el navegador no confía en la forma). */
export function esCompraNavegadorValida(v: unknown): v is CompraBarberNavegador {
  if (!v || typeof v !== "object") return false;
  const c = v as Partial<CompraBarberNavegador>;
  return (
    typeof c.transactionId === "string" &&
    SESION_RE.test(c.transactionId) &&
    typeof c.valueMxn === "number" &&
    Number.isFinite(c.valueMxn) &&
    c.valueMxn >= 0 &&
    typeof c.currency === "string"
  );
}

/** Marca local (localStorage) del primer pago ya medido en este navegador. */
export function claveCompraMedidaBarber(transactionId: string): string {
  return `dcb.medicion.compra.${transactionId}`;
}
