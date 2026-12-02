// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — MEDICIÓN DE ANUNCIOS en el NAVEGADOR (ws6-t2, 29-nov-2026).
// Las reglas y el porqué están en medicion-core.ts.
//
// Usa el píxel (window.fbq) y gtag (window.gtag) que ya define el layout raíz en
// toda ruta pública (/barberias, /barber/registro y el panel /barber, que no está
// en PRIVATE_PATH_PATTERN). Reutiliza por import, sin tocarlos:
//   · isPrivatePath y GA4_MEASUREMENT_ID, ga4PurchaseParams        (analytics/ga4.ts)
//   · eventIdLeadWhatsapp                                          (analytics/meta-pixel-eventos.ts)
//   · trackPaymentCompletedConversion («Pago completado»)          (gtag.ts)
//
// Nunca lanza ni navega: sin fbq/gtag (bloqueador de anuncios) devuelve qué NO
// salió y la pantalla funciona igual. Sin datos personales en claro.
// ═══════════════════════════════════════════════════════════════════════

import { GA4_MEASUREMENT_ID, ga4PurchaseParams, isPrivatePath } from "@/lib/analytics/ga4";
import { eventIdLeadWhatsapp } from "@/lib/analytics/meta-pixel-eventos";
import { trackPaymentCompletedConversion } from "@/lib/gtag";
import {
  BARBER_PRODUCTO_MEDICION,
  BARBER_VERTICAL_MEDICION,
  claveCompraMedidaBarber,
  contentNameLeadBarber,
  esCompraNavegadorValida,
  esOrigenLeadBarber,
  eventIdRegistroValido,
  parametrosGenerateLeadBarber,
  type OrigenLeadBarber,
} from "./medicion-core";

type Fn = (...args: unknown[]) => void;

function fnDeVentana(nombre: "fbq" | "gtag"): Fn | null {
  if (typeof window === "undefined") return null;
  const f = (window as unknown as Record<string, unknown>)[nombre];
  return typeof f === "function" ? (f as Fn) : null;
}

function rutaPrivada(): boolean {
  try {
    return isPrivatePath(window.location?.pathname ?? "");
  } catch {
    return true;
  }
}

function llamar(f: Fn | null, ...args: unknown[]): boolean {
  if (!f) return false;
  try {
    f(...args);
    return true;
  } catch {
    return false;
  }
}

// ── 1. Lead ──────────────────────────────────────────────────────────────

export interface ResultadoLeadBarber {
  /** eventID del Lead del píxel, o null si no salió. */
  metaEventId: string | null;
  ga4: boolean;
}

/**
 * UN clic en un WhatsApp de DaleControl desde /barberias: Lead del píxel (eventID
 * único por clic, prefijo `wa.barber_<origen>.`) y generate_lead de GA4. Sin CAPI:
 * un clic no tiene servidor detrás, igual que en el dental.
 */
export function medirLeadWhatsappBarber(origen: OrigenLeadBarber): ResultadoLeadBarber {
  const nada: ResultadoLeadBarber = { metaEventId: null, ga4: false };
  try {
    if (typeof window === "undefined" || !esOrigenLeadBarber(origen) || rutaPrivada()) return nada;
    const eventId = eventIdLeadWhatsapp(`barber_${origen}`);
    const meta = llamar(
      fnDeVentana("fbq"),
      "track",
      "Lead",
      { content_name: contentNameLeadBarber(origen), content_category: BARBER_VERTICAL_MEDICION },
      { eventID: eventId },
    );
    const ga4 = llamar(fnDeVentana("gtag"), "event", "generate_lead", parametrosGenerateLeadBarber(origen, GA4_MEASUREMENT_ID));
    return { metaEventId: meta ? eventId : null, ga4 };
  } catch {
    return nada;
  }
}

// ── 2. Registro ──────────────────────────────────────────────────────────

export interface ResultadoRegistroBarber {
  meta: boolean;
  ga4: boolean;
}

/**
 * Alta terminada (201 de /api/barber/auth/register): CompleteRegistration del píxel
 * con el MISMO eventID que el servidor manda por la API de Conversiones (Meta junta
 * los dos), y sign_up de GA4.
 */
export function medirRegistroBarberNavegador(eventId: string | null | undefined): ResultadoRegistroBarber {
  const nada: ResultadoRegistroBarber = { meta: false, ga4: false };
  try {
    if (typeof window === "undefined" || rutaPrivada()) return nada;
    const id = eventIdRegistroValido(eventId);
    const meta = id
      ? llamar(
          fnDeVentana("fbq"),
          "track",
          "CompleteRegistration",
          { content_name: BARBER_PRODUCTO_MEDICION, content_category: BARBER_VERTICAL_MEDICION },
          { eventID: id },
        )
      : false;
    const ga4 = llamar(fnDeVentana("gtag"), "event", "sign_up", {
      send_to: GA4_MEASUREMENT_ID,
      method: "email",
      vertical: BARBER_VERTICAL_MEDICION,
    });
    return { meta, ga4 };
  } catch {
    return nada;
  }
}

// ── 3. Primer pago ───────────────────────────────────────────────────────

export type ResultadoCompraBarber =
  | { estado: "no-aplica" | "ya-medida" }
  | { estado: "medida"; meta: boolean; ga4: boolean; ads: boolean };

function almacen(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Al volver de Stripe con el PRIMER pago confirmado (lo decide el servidor en
 * /api/barber/billing/confirm → `medicion`; aquí no se decide nada): Purchase del
 * píxel (eventID = cs_…, el mismo del webhook), purchase de GA4 y «Pago completado»
 * de Google Ads con el importe SIN IVA. UNA vez por sesión de Stripe en este
 * navegador (marca local); GA4 y Google Ads además deduplican por transaction_id.
 */
export function medirCompraBarberNavegador(compra: unknown): ResultadoCompraBarber {
  try {
    if (typeof window === "undefined" || !esCompraNavegadorValida(compra)) return { estado: "no-aplica" };
    const clave = claveCompraMedidaBarber(compra.transactionId);
    const s = almacen();
    try {
      if (s?.getItem(clave)) return { estado: "ya-medida" };
    } catch {
      // sin storage: GA4, Ads y Meta deduplican por el id de la sesión
    }
    const currency = (compra.currency || "MXN").toUpperCase();

    const meta = llamar(
      fnDeVentana("fbq"),
      "track",
      "Purchase",
      {
        value: compra.valueMxn,
        currency,
        content_category: BARBER_VERTICAL_MEDICION,
        // El MISMO content_name que el Purchase del webhook (id del plan, no el nombre
        // de la tabla): Meta junta los dos y una regla sobre él cuenta igual.
        content_name: compra.plan ? `${BARBER_PRODUCTO_MEDICION} ${compra.plan.id}` : BARBER_PRODUCTO_MEDICION,
      },
      { eventID: compra.transactionId },
    );

    const params = ga4PurchaseParams({
      transactionId: compra.transactionId,
      valueMxn: compra.valueMxn,
      currency,
      ...(compra.plan
        ? { item: { id: `barber_${compra.plan.id}`, name: compra.plan.name, ...(compra.plan.billing ? { variant: compra.plan.billing } : {}) } }
        : {}),
    });
    const items = Array.isArray(params.items) ? (params.items as Record<string, unknown>[]) : null;
    if (items) for (const it of items) it.item_category = BARBER_VERTICAL_MEDICION;
    const ga4 = llamar(fnDeVentana("gtag"), "event", "purchase", {
      ...params,
      vertical: BARBER_VERTICAL_MEDICION,
      // Sin query: el session_id de Stripe no viaja como URL.
      page_location: `${window.location.origin}${window.location.pathname}`,
    });

    let ads = false;
    try {
      ads = trackPaymentCompletedConversion({
        transactionId: compra.transactionId,
        valueMxn: compra.valueMxn,
        currency,
        userData: compra.userData ?? null,
      });
    } catch {
      ads = false;
    }

    try {
      s?.setItem(clave, new Date().toISOString());
    } catch {
      // sin storage: ya salió una vez
    }
    return { estado: "medida", meta, ga4, ads };
  } catch {
    return { estado: "no-aplica" };
  }
}
