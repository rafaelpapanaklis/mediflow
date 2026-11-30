// Google Ads conversion tracking (cuenta AW-18276007996).
const GADS_SIGNUP_SEND_TO = "AW-18276007996/YXdlCM-xtMccELyA14pE";

type GtagFn = (...args: unknown[]) => void;

// ── Conversiones mejoradas (user_data) ──────────────────────────────────────
//
// Antes de CADA gtag("event","conversion") se manda
//   gtag("set","user_data",{ sha256_email_address, sha256_phone_number })
// con los datos ya normalizados como pide Google y con hash SHA-256 (hex de 64).
// NUNCA viaja un correo o teléfono en claro: o se hashea aquí con Web Crypto (el
// formulario de alta, que es donde se teclean) o la página de éxito (servidor)
// manda solo el hash. Si falta alguno de los dos datos, se manda el otro; si faltan
// los dos, no se manda `set` (la conversión sale igual que antes).

/** Los dos hashes que acepta gtag para conversiones mejoradas (hex SHA-256 en minúsculas). */
export interface GoogleUserDataHashes {
  sha256_email_address?: string;
  sha256_phone_number?: string;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/**
 * Correo como lo pide Google antes del hash: sin espacios y en minúsculas; en
 * gmail.com / googlemail.com además sin los puntos de la parte local. null si no
 * parece un correo. Puro (sin window ni crypto): lo usa también el servidor.
 */
export function normalizarCorreoGoogle(correo: string | null | undefined): string | null {
  const c = String(correo ?? "").replace(/\s+/g, "").toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c)) return null;
  const [local, dominio] = c.split("@");
  if (dominio === "gmail.com" || dominio === "googlemail.com") return `${local.replace(/\./g, "")}@${dominio}`;
  return c;
}

/**
 * Teléfono en E.164 (+52XXXXXXXXXX) como lo pide Google antes del hash. Acepta lo
 * que la gente teclea: 10 dígitos, 52 + 10, +521 + 10 (el 1 viejo del celular se
 * quita) o cualquier número internacional completo (11–15 dígitos). null si no
 * alcanza a ser un teléfono. Puro.
 */
export function normalizarTelefonoGoogle(tel: string | null | undefined): string | null {
  let d = String(tel ?? "").replace(/\D/g, "").replace(/^0+/, "");
  if (d.length === 10) d = `52${d}`;
  else if (d.length === 13 && d.startsWith("521")) d = `52${d.slice(3)}`;
  return d.length >= 11 && d.length <= 15 ? `+${d}` : null;
}

/** SHA-256 hex con Web Crypto; null si el navegador no lo tiene (http sin TLS). Nunca lanza. */
export async function sha256Navegador(texto: string): Promise<string | null> {
  try {
    const subtle = (globalThis as unknown as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
    if (!subtle) return null;
    const buf = await subtle.digest("SHA-256", new TextEncoder().encode(texto));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

/**
 * De correo y teléfono en claro a los dos hashes de Google (normalizados ANTES de
 * hashear). Devuelve null si no sale ninguno. Corre en el navegador; nada se envía.
 */
export async function hashesUserDataGoogle(
  datos: { email?: string | null; phone?: string | null },
): Promise<GoogleUserDataHashes | null> {
  const correo = normalizarCorreoGoogle(datos.email);
  const tel = normalizarTelefonoGoogle(datos.phone);
  const [em, ph] = await Promise.all([
    correo ? sha256Navegador(correo) : Promise.resolve(null),
    tel ? sha256Navegador(tel) : Promise.resolve(null),
  ]);
  const out: GoogleUserDataHashes = {};
  if (em) out.sha256_email_address = em;
  if (ph) out.sha256_phone_number = ph;
  return Object.keys(out).length > 0 ? out : null;
}

/** Solo pasan hashes con forma de SHA-256 hex: nada en claro llega a gtag aunque alguien lo pase por error. */
export function userDataValido(datos: GoogleUserDataHashes | null | undefined): GoogleUserDataHashes | null {
  if (!datos) return null;
  const out: GoogleUserDataHashes = {};
  if (typeof datos.sha256_email_address === "string" && SHA256_HEX_RE.test(datos.sha256_email_address)) {
    out.sha256_email_address = datos.sha256_email_address;
  }
  if (typeof datos.sha256_phone_number === "string" && SHA256_HEX_RE.test(datos.sha256_phone_number)) {
    out.sha256_phone_number = datos.sha256_phone_number;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** gtag("set","user_data",…) con los hashes válidos. true si se mandó. Nunca lanza. */
function aplicarUserData(gtag: GtagFn, datos: GoogleUserDataHashes | null | undefined): boolean {
  const limpio = userDataValido(datos);
  if (!limpio) return false;
  try {
    gtag("set", "user_data", limpio);
    return true;
  } catch {
    return false;
  }
}

/** Tiempo máximo que el alta espera al hash antes de seguir sin él (Web Crypto tarda ~1 ms). */
export const ESPERA_MAX_USER_DATA_MS = 400;

/**
 * Para el formulario de alta: hashea correo y teléfono en el navegador (con tope de
 * espera) y deja el `set user_data` puesto ANTES de que el llamador dispare la
 * conversión. Nunca lanza ni retrasa más de ESPERA_MAX_USER_DATA_MS: sin gtag, sin
 * Web Crypto o sin datos devuelve false y el alta sigue igual.
 */
export async function prepararUserDataGoogle(
  datos: { email?: string | null; phone?: string | null },
  esperaMaxMs: number = ESPERA_MAX_USER_DATA_MS,
): Promise<boolean> {
  try {
    if (typeof window === "undefined") return false;
    const gtag = (window as unknown as { gtag?: GtagFn }).gtag;
    if (typeof gtag !== "function") return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tope = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), esperaMaxMs); });
    const hashes = await Promise.race([hashesUserDataGoogle(datos), tope]);
    if (timer !== undefined) clearTimeout(timer);
    return aplicarUserData(gtag, hashes);
  } catch {
    return false;
  }
}

/**
 * Dispara la conversión "Registro completado" y luego navega a redirectUrl.
 * Usa event_callback para enviar el ping ANTES del redirect duro; si gtag no
 * está o el callback no llega, navega igual (timeout 800ms) para que el usuario
 * nunca se quede atorado.
 */
export function trackSignupConversionAndRedirect(redirectUrl: string): void {
  if (typeof window === "undefined") return;

  const go = () => { window.location.href = redirectUrl; };

  const gtag = (window as unknown as { gtag?: GtagFn }).gtag;
  if (typeof gtag !== "function") { go(); return; }

  let navigated = false;
  const navigateOnce = () => { if (navigated) return; navigated = true; go(); };

  const timer = window.setTimeout(navigateOnce, 800);

  gtag("event", "conversion", {
    send_to: GADS_SIGNUP_SEND_TO,
    value: 1.0,
    currency: "MXN",
    event_callback: () => { window.clearTimeout(timer); navigateOnce(); },
  });
}

// ── Conversión «Pago completado» (WS1-T3) ──────────────────────────────────
//
// Segunda conversión de Google Ads: se dispara UNA vez por clínica, en
// /dashboard/suspended/success, solo cuando el servidor confirmó que la sesión
// de Stripe está pagada, es de la clínica de la sesión y es el PRIMER pago que
// saca a la cuenta de pending_payment (ver conversion-pago.ts junto a esa
// página). El importe es lo cobrado SIN IVA (amount_total − amount_tax, cupón
// ya descontado), en pesos, y transaction_id es el id de la sesión de Stripe:
// Google deduplica por ahí.
//
// ⚠️ LA ETIQUETA LA CREA RAFAEL en Google Ads → Objetivos → Conversiones →
// «+ Nueva acción de conversión» → Sitio web → categoría «Compra», nombre
// «Pago completado», valor «usar valores distintos», recuento «Una». Google
// le da la etiqueta (la parte DESPUÉS de "AW-18276007996/"); se pega aquí y
// el cambio es solo esta línea. Configurada el 25-sep-2026. Si algún día se
// vacía, NO se envía nada a Google (ni con un send_to incompleto) y en
// desarrollo queda un console.info.
export const GADS_PAGO_COMPLETADO_LABEL = "tujfCLaJlIUdELyA14pE";

/**
 * Nombre EXACTO de la acción de conversión «Importar → clics» que Rafael crea en
 * Google Ads (Objetivos → Conversiones → «+ Nueva acción» → Importar → Otras
 * fuentes de datos o CRM → Clics). Es la columna «Conversion Name» del CSV que
 * baja /admin («Descargar conversiones para Google Ads»): si no coincide letra por
 * letra con la acción, Google rechaza la fila. Va APARTE de la etiqueta de arriba:
 * esa es la del navegador (página de éxito) y esta cubre los pagos que no pasan
 * por ahí (SPEI, links de /admin, pago manual, Payment Link).
 */
export const GADS_PAGO_COMPLETADO_IMPORTADO_NOMBRE = "Pago completado (importado)";

const GADS_ACCOUNT_ID = "AW-18276007996";

export interface PaymentCompletedConversion {
  /** Id de la sesión de Checkout de Stripe (cs_…): Google deduplica por él. */
  transactionId: string;
  /** Importe cobrado SIN IVA y con el cupón ya descontado, en pesos (centavos / 100). */
  valueMxn: number;
  /** ISO-4217 en mayúsculas; por defecto MXN. */
  currency?: string;
  /** Hashes SHA-256 ya normalizados (conversiones mejoradas); se ponen con `set user_data` justo ANTES del evento. */
  userData?: GoogleUserDataHashes | null;
}

/**
 * Destino (`send_to`) de «Pago completado» para una etiqueta dada, o null si la
 * etiqueta está vacía: así nunca sale un "AW-18276007996/" a medias.
 */
export function paymentCompletedSendTo(label: string): string | null {
  const etiqueta = label.trim();
  return etiqueta ? `${GADS_ACCOUNT_ID}/${etiqueta}` : null;
}

/**
 * Dispara «Pago completado». Devuelve true SOLO si el ping salió de verdad:
 * false si falta la etiqueta, si no hay window o si gtag no está cargado
 * (bloqueador de anuncios, consentimiento). Nunca lanza y no navega: la página
 * de éxito funciona igual con o sin él.
 */
export function trackPaymentCompletedConversion(conversion: PaymentCompletedConversion): boolean {
  return sendPaymentCompletedConversion(GADS_PAGO_COMPLETADO_LABEL, conversion);
}

/** Núcleo con la etiqueta inyectada, para poder probarlo sin tocar la constante. */
export function sendPaymentCompletedConversion(
  label: string,
  conversion: PaymentCompletedConversion,
): boolean {
  if (typeof window === "undefined") return false;

  const sendTo = paymentCompletedSendTo(label);
  if (!sendTo) {
    if (process.env.NODE_ENV !== "production") {
      console.info(
        "[gtag] «Pago completado» NO enviado: falta GADS_PAGO_COMPLETADO_LABEL en src/lib/gtag.ts",
        conversion,
      );
    }
    return false;
  }

  const gtag = (window as unknown as { gtag?: GtagFn }).gtag;
  if (typeof gtag !== "function") return false;

  aplicarUserData(gtag, conversion.userData);
  gtag("event", "conversion", {
    send_to: sendTo,
    value: conversion.valueMxn,
    currency: conversion.currency ?? "MXN",
    transaction_id: conversion.transactionId,
  });
  return true;
}

// ── Conversión SECUNDARIA «Clic en WhatsApp» (ws1-t5) ───────────────────────
//
// Mide interés (un clic en cualquier botón de WhatsApp de la portada), no
// ventas: va como conversión SECUNDARIA en Google Ads para que NO entre en la
// columna «Conversiones» ni guíe la puja, solo se vea en «Todas las
// conversiones». Sin valor y con recuento «Una» por clic-de-anuncio.
//
// ⚠️ LA ETIQUETA LA CREA RAFAEL (procedimiento en REPORTE-ws1-t5.md): Google
// Ads → Objetivos → Conversiones → «+ Nueva acción de conversión» → Sitio web
// → categoría «Contacto» → nombre «Clic en WhatsApp» → Acción SECUNDARIA.
// La parte DESPUÉS de "AW-18276007996/" se pega aquí (solo esta línea).
// Vacía = no se manda nada.
export const GADS_WHATSAPP_CLIC_LABEL = "";

/** Destino de «Clic en WhatsApp», o null si falta la etiqueta (nunca un "AW-…/" a medias). */
export function whatsappClickSendTo(label: string): string | null {
  const etiqueta = label.trim();
  return etiqueta ? `${GADS_ACCOUNT_ID}/${etiqueta}` : null;
}

// El disparo vive en @/lib/analytics/whatsapp-clic.ts (necesita isPrivatePath de ga4;
// este archivo no depende de ga4).
