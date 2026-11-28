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
// Al mandar, barberWaTo (abajo; antes normalizeMxWhatsAppPhone) quita el «+» y solo
// antepone 52 a un número de 10 dígitos: un «+34612345678» sale a
// «34612345678», que es lo correcto. Un número que YA trae «+lada» de
// otro país nunca se lee como mexicano, aunque sume 10 dígitos (r1, m2).
// ═══════════════════════════════════════════════════════════════════════
import { mxTenDigits } from "@/lib/phone-mx";
import { realMxPhone } from "@/lib/barber/booking-core";
import { BARBER_DEFAULT_PHONE_COUNTRY, barberPhoneCountry } from "@/lib/barber/phone-countries";
import { panelPhone } from "@/lib/barber/telefono-panel";

/** El teléfono de un cliente tal como lo guarda y lo busca todo el vertical, o null. */
export function barberWaPhone(raw: unknown): string | null {
  const text = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
  if (!text) return null;
  const digits = text.replace(/\D/g, "");
  const plus = text.startsWith("+") || text.startsWith("00");
  // Con «+lada» (o «00») explícita de OTRO país, el número es de ese país
  // aunque sume 10 dígitos (revisión r1, m2): «+47 41234567» es Noruega, no
  // el 474 de Jalisco. Solo un «+52…» pasa por la regla de México.
  const intl = text.startsWith("00") ? digits.slice(2) : digits;
  if (!plus || intl.startsWith("52")) {
    const mx = mxTenDigits(plus ? intl : text);
    if (mx) return mx;
  }
  // Un «52…» que no dio 10 dígitos es un mexicano mal escrito, no otro país.
  if ((plus ? intl : digits).startsWith("52")) return null;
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

/**
 * El `to` que se le pasa a Meta para un teléfono guardado (revisión r1, m2).
 * normalizeMxWhatsAppPhone (@/lib/whatsapp) quita el «+» y le pone 52 a todo
 * lo que quede en 10 dígitos: un noruego guardado como «+4741234567» salía a
 * +52 474 123 4567, un desconocido en Jalisco. Aquí un «+lada» de otro país
 * sale tal cual (sin el «+»); México, igual que siempre (52 + 10 dígitos).
 */
export function barberWaTo(stored: string): string {
  const text = String(stored ?? "").trim();
  if (/^\+(?!52)/.test(text) || /^00(?!52)/.test(text)) {
    const d = text.replace(/\D/g, "");
    return text.startsWith("00") ? d.slice(2) : d;
  }
  const mx = mxTenDigits(text);
  return mx ? `52${mx}` : text.replace(/\D/g, "");
}

/** La liga `tel:` de un teléfono guardado (México o «+lada»), o null. */
export function barberTelHref(stored: string | null | undefined): string | null {
  const phone = barberWaPhone(stored ?? "");
  return phone ? `tel:+${barberWaTo(phone)}` : null;
}

/**
 * El teléfono con el que se entra al portal «Mis citas» (revisión r1, m1):
 * el mismo selector de país que la reserva. Con México, la regla de siempre
 * del portal (barberWaPhone: 10 dígitos, o un «+lada» pegado); con otro país,
 * la de la reserva pública, así un turista entra con el número con el que
 * reservó (+12025550123).
 */
export function portalLoginPhone(iso: unknown, raw: unknown): string | null {
  const country = barberPhoneCountry(iso);
  if (country.iso === BARBER_DEFAULT_PHONE_COUNTRY) return barberWaPhone(raw);
  return publicBookingPhone(country.iso, raw);
}

/**
 * El teléfono de quien escribe por WhatsApp, tal como lo manda Meta en
 * `from` (mensajes) o `to` (ecos del celular): SIEMPRE con su lada y sin «+»
 * (revisión r2, r2-m1). Leerlo como un número escrito a mano hacía que un
 * noruego («4741234567»: lada 47 + 8 dígitos) pasara por mexicano, y la
 * respuesta del bot salía a +52 474 123 4567. Con el «+» delante cuenta su
 * lada; un mexicano llega como «521…» o «52…» y da sus mismos 10 dígitos.
 */
export function barberWaPhoneFromMeta(waId: unknown): string | null {
  const digits = typeof waId === "string" || typeof waId === "number" ? String(waId).replace(/\D/g, "") : "";
  return digits ? barberWaPhone(`+${digits}`) : null;
}
