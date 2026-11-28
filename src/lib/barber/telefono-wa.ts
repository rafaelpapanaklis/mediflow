// ═══════════════════════════════════════════════════════════════════════
// TELÉFONOS DE OTROS PAÍSES en la reserva pública, la lista de espera, el
// bot y la cola de WhatsApp (Rafael, 28-nov-2026; revisión t1-m5).
//
// El panel (Clientes, Fila, Nueva visita, «Mi tarjeta») ya guardaba al
// turista en E.164 con «+» (telefono-panel.ts) y a México en 10 dígitos.
// Lo que faltaba es que el resto del camino lo aceptara:
//   · la reserva pública y la lista de espera solo dejaban 10 dígitos de MX;
//   · el bot DESCARTABA cualquier mensaje de un número de fuera (Meta manda
//     «12025550123» y mxTenDigits lo volvía null);
//   · la cola de WhatsApp no encolaba un «+34…» (confirmación, recordatorio,
//     código del portal: nada salía).
//
// LA REGLA, una sola (client-safe, sin base):
//   · México → los 10 dígitos de mxTenDigits, IDÉNTICO a hoy. Nada cambia
//     para los números mexicanos (índice único, hilos, bot, búsqueda).
//   · Otro país → «+» + dígitos (E.164, de 8 a 15). Sin «+», solo si ya trae
//     su lada (11 dígitos o más, que es como Meta manda el `from`): un número
//     de 10 dígitos pelón sigue siendo de México, como siempre.
//
// Al mandar, normalizeMxWhatsAppPhone (@/lib/whatsapp) quita el «+» y solo
// antepone 52 a un número de 10 dígitos: un «+34612345678» sale a
// «34612345678», que es lo correcto. Ningún país de la lista de
// phone-countries.ts suma 10 dígitos con su lada.
// ═══════════════════════════════════════════════════════════════════════
import { mxTenDigits } from "@/lib/phone-mx";
import { realMxPhone } from "@/lib/barber/booking-core";
import { BARBER_DEFAULT_PHONE_COUNTRY, barberPhoneCountry } from "@/lib/barber/phone-countries";
import { panelPhone } from "@/lib/barber/telefono-panel";

/** El teléfono de un cliente tal como lo guarda y lo busca todo el vertical, o null. */
export function barberWaPhone(raw: unknown): string | null {
  const text = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
  if (!text) return null;
  const mx = mxTenDigits(text);
  if (mx) return mx;
  const digits = text.replace(/\D/g, "");
  // Un «52…» que no dio 10 dígitos es un mexicano mal escrito, no otro país.
  if (digits.startsWith("52")) return null;
  const plus = text.startsWith("+") || text.startsWith("00");
  const d = text.startsWith("00") ? digits.slice(2) : digits;
  if (!/^[1-9]\d{7,14}$/.test(d)) return null;
  if (!plus && d.length < 11) return null;
  return `+${d}`;
}

/** ¿Es de fuera de México? (para decir «con lada» en pantalla). */
export function isForeignBarberPhone(stored: string | null | undefined): boolean {
  return typeof stored === "string" && stored.startsWith("+") && !stored.startsWith("+52");
}

/**
 * El teléfono que escribe el cliente en la reserva pública o la lista de
 * espera, con el país del selector (México por omisión).
 *   · México → realMxPhone (10 dígitos y sin 0/1 al inicio), como hoy.
 *   · Otro país → la regla del panel (telefono-panel.ts): E.164 con «+».
 */
export function publicBookingPhone(iso: unknown, raw: unknown): string | null {
  // Ya viene con «+lada» de otro país (lo pegó así, o es el formato guardado).
  if (typeof raw === "string" && /^\s*(\+|00)/.test(raw) && !/^\s*(\+|00)\s*52/.test(raw)) return barberWaPhone(raw);
  const country = barberPhoneCountry(iso);
  if (country.iso === BARBER_DEFAULT_PHONE_COUNTRY) return realMxPhone(raw);
  const r = panelPhone(country.iso, raw);
  return r.ok ? barberWaPhone(r.stored) : null;
}
