/* ═══════════════════════════════════════════════════════════════════════
   Los 2 anuncios de cada artículo del blog de /barberias — núcleo PURO.

   Los mete el renderer (secciones.ts → planDeAnuncios), nunca el texto del
   artículo. Mensaje fijo: «Tu barbería en control desde $X al mes» con el
   «+ IVA» en letra chica, como la portada. El $X NO se escribe aquí: lo
   pasa la página desde getBarberPlans() (barberFromPriceLabel = el plan
   activo más barato, hoy Básico). Sin planes, el título sale sin precio.

   6 variantes que cambian el énfasis y la ilustración (los mismos
   mockups HTML+CSS de la portada, sin imágenes). La variante de cada
   anuncio sale de un hash del slug: el mismo artículo enseña siempre las
   mismas dos (estable entre builds y entre visitas), y las dos de un
   artículo nunca son la misma.

   El clic va a /barberias#precios con UTM para medir qué artículo y qué
   variante venden: utm_source=blog, utm_medium=anuncio,
   utm_campaign=<slug>, utm_content=<posición>-<variante>.
   ═══════════════════════════════════════════════════════════════════════ */

export type MockupAnuncio = "agenda" | "bot" | "caja" | "comisiones" | "recordatorio" | "poste";
export type PosicionAnuncio = "franja" | "grande";

export interface VarianteAnuncio {
  id: MockupAnuncio;
  /** Rótulo de letrero (Bebas) encima del título. */
  etiqueta: string;
  /** Una frase bajo el título: el énfasis de esta variante. */
  texto: string;
}

/** Lo que trae el producto, en el orden del encargo. Va en el anuncio grande. */
export const PUNTOS_ANUNCIO: readonly string[] = [
  "Agenda por barbero, con los huecos a la vista",
  "Bot de WhatsApp que agenda por ti",
  "Caja con efectivo, tarjeta y propinas",
  "Comisiones calculadas solas, sin pleitos",
];

export const VARIANTES_ANUNCIO: readonly VarianteAnuncio[] = [
  {
    id: "agenda",
    etiqueta: "Agenda por barbero",
    texto: "Cada silla con su agenda. Ves quién está libre a las 5 sin preguntarle a nadie.",
  },
  {
    id: "bot",
    etiqueta: "Bot de WhatsApp",
    texto: "El cliente escribe a tu WhatsApp y el bot le aparta la hora, aunque estés cortando.",
  },
  {
    id: "caja",
    etiqueta: "Caja al día",
    texto: "Cobras, anotas la propina y al cerrar sabes cuánto entró en efectivo y cuánto en tarjeta.",
  },
  {
    id: "comisiones",
    etiqueta: "Comisiones claras",
    texto: "Cada barbero ve lo que le toca por corte. Se acaban las cuentas en la libreta.",
  },
  {
    id: "recordatorio",
    etiqueta: "Menos plantones",
    texto: "El recordatorio sale de tu propio número y el cliente confirma con un toque.",
  },
  {
    id: "poste",
    etiqueta: "Todo en un lugar",
    texto: "Agenda, WhatsApp, caja y comisiones en el celular. Sin instalar nada.",
  },
];

/** FNV-1a de 32 bits: barato, sin dependencias y estable entre plataformas. */
export function hashSlug(slug: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Las dos variantes del artículo: estables por slug y siempre distintas. */
export function variantesParaSlug(slug: string): Record<PosicionAnuncio, VarianteAnuncio> {
  const n = VARIANTES_ANUNCIO.length;
  const h = hashSlug(slug);
  const grande = h % n;
  // Desplazamiento 1..n-1 → nunca la misma que el grande.
  const salto = 1 + (Math.floor(h / n) % (n - 1));
  const franja = (grande + salto) % n;
  return { franja: VARIANTES_ANUNCIO[franja], grande: VARIANTES_ANUNCIO[grande] };
}

export const BARBER_BLOG_ANCLA_PRECIOS = "precios" as const;

/** /barberias?utm_…#precios — la consulta va ANTES del ancla. */
export function urlAnuncio(slug: string, posicion: PosicionAnuncio, variante: MockupAnuncio): string {
  const q = new URLSearchParams({
    utm_source: "blog",
    utm_medium: "anuncio",
    utm_campaign: slug,
    utm_content: `${posicion}-${variante}`,
  });
  return `/barberias?${q.toString()}#${BARBER_BLOG_ANCLA_PRECIOS}`;
}

/** «Tu barbería en control desde $X al mes». `from` ya viene formateado. */
export function tituloAnuncio(from: string): string {
  return from ? `Tu barbería en control desde ${from} al mes` : "Tu barbería en control";
}

/**
 * Letra chica: el «+ IVA» (los precios de la tabla son sin IVA, ws6-t2) y,
 * si el bot no viene en el plan más barato, desde qué plan viene — el
 * anuncio dice «desde $X» y no debe dar a entender que el bot entra ahí.
 */
export function letraChicaAnuncio(from: string, planDelBot: string | null): string {
  const partes: string[] = [];
  if (from) partes.push("Más IVA. Precios en pesos, sin comisión por cita.");
  else partes.push("Precios en pesos, sin comisión por cita.");
  if (planDelBot) partes.push(`El bot de WhatsApp viene desde el plan ${planDelBot}.`);
  return partes.join(" ");
}

/** El mensaje del botón de WhatsApp a DaleControl (lo codifica dalecontrolWhatsappUrl). */
export function mensajeWhatsappAnuncio(tituloArticulo: string): string {
  return `Hola, leí «${tituloArticulo}» en el blog y me interesa DaleControl Barber para mi barbería.`;
}
