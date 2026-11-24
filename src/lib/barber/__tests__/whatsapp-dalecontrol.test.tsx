/* ═══════════════════════════════════════════════════════════════════════
   WHATSAPP A DALECONTROL desde Barber (ws6-t1, 23-nov-2026).

     npx tsx --tsconfig tsconfig.test.json --test \
       "src/lib/barber/__tests__/whatsapp-dalecontrol.test.tsx"

   Fija tres cosas:
   1. El número sale de UNA constante (DALECONTROL_WHATSAPP_E164) y es el
      mismo del dental (WHATSAPP_CTA.numberE164).
   2. Ningún archivo de los botones nuevos lo escribe a mano: ni el número ni
      una liga wa.me armada a mano. Todo pasa por dalecontrolWhatsappUrl().
   3. Lo que se pinta (flotante, banda, precios, pie, Soporte) apunta a esa
      liga con un mensaje que dice que es de BARBER, en es y en en.
   ═══════════════════════════════════════════════════════════════════════ */

import "../../../components/barber/templates/__tests__/_sin-css"; // ← PRIMERO: el flotante importa su .css
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

import {
  DALECONTROL_WHATSAPP_E164,
  barberSupportWhatsappUrl,
  dalecontrolWhatsappDisplay,
  dalecontrolWhatsappUrl,
} from "@/lib/barber/marketing";
import { WHATSAPP_CTA } from "@/components/public/landing/sales/v2/landing-data";
import { getBarberDict, getBarberT } from "@/i18n/dictionaries/barber";
import { makeBarberT } from "@/lib/barber/i18n";
import {
  BarberContactBand,
  BarberFooterWhatsapp,
  BarberPriceWhatsapp,
  BarberWhatsappFloat,
  barberStartWhatsappHref,
} from "@/components/public/barberias/contact-whatsapp";
import { DaleControlWhatsappLink } from "@/components/barber/contacto/dalecontrol-whatsapp";

const RAIZ = join(__dirname, "..", "..", "..", "..");
const LIGA = `https://wa.me/${DALECONTROL_WHATSAPP_E164}`;

/** Los archivos que pintan o arman un contacto con DaleControl en Barber. */
const ARCHIVOS = [
  "src/components/public/barberias/contact-whatsapp.tsx",
  "src/components/public/barberias/whatsapp-widget.tsx",
  "src/components/public/barberias/pricing.tsx",
  "src/components/public/barberias/footer.tsx",
  "src/app/barberias/page.tsx",
  "src/app/barberias/comparar/layout.tsx",
  "src/components/barber/contacto/dalecontrol-whatsapp.tsx",
  "src/components/barber/support/support-client.tsx",
  "src/app/barber/(panel)/soporte/page.tsx",
  "src/components/barber/billing/billing-screen.tsx",
  "src/app/barber/(panel)/suscripcion/page.tsx",
  "src/i18n/dictionaries/barber/landing.es.json",
  "src/i18n/dictionaries/barber/landing.en.json",
  "src/i18n/dictionaries/barber/admin.es.json",
  "src/i18n/dictionaries/barber/admin.en.json",
];

function landingT(locale: "es" | "en") {
  return makeBarberT(getBarberDict(locale), "barber.landing");
}

/** Todas las ligas wa.me de un HTML, ya decodificadas. */
function ligas(html: string): { base: string; texto: string | null }[] {
  return Array.from(html.matchAll(/href="(https:\/\/wa\.me\/[^"]*)"/g)).map((m) => {
    const url = new URL(m[1].replace(/&#x27;/g, "'").replace(/&amp;/g, "&"));
    return { base: `${url.origin}${url.pathname}`, texto: url.searchParams.get("text") };
  });
}

// ── 1. Una constante, el mismo número que el dental ────────────────────
test("el WhatsApp de DaleControl en Barber es el mismo número que el del dental", () => {
  assert.match(DALECONTROL_WHATSAPP_E164, /^52\d{10}$/, "E.164 de México sin «+»");
  assert.equal(DALECONTROL_WHATSAPP_E164, WHATSAPP_CTA.numberE164);
  assert.equal(dalecontrolWhatsappDisplay(), WHATSAPP_CTA.numberDisplay);
});

test("dalecontrolWhatsappUrl arma la liga desde la constante y codifica el texto una vez", () => {
  assert.equal(dalecontrolWhatsappUrl(), LIGA);
  assert.equal(dalecontrolWhatsappUrl("   "), LIGA, "en blanco = liga pelona, sin ?text= vacío");
  const url = new URL(dalecontrolWhatsappUrl("  Hola, ¿me ayudan? 100% Barber & más  "));
  assert.equal(`${url.origin}${url.pathname}`, LIGA);
  assert.equal(url.searchParams.get("text"), "Hola, ¿me ayudan? 100% Barber & más");
  // La de Suscripción (que ya existía) pasa ahora por el mismo armador.
  assert.ok(barberSupportWhatsappUrl("Filo").startsWith(`${LIGA}?text=`));
});

// ── 2. Nada escrito a mano ─────────────────────────────────────────────
test("ningún archivo de los botones escribe el número ni arma un wa.me a mano", () => {
  const digitos = DALECONTROL_WHATSAPP_E164.slice(2); // los 10 del celular
  const legible = dalecontrolWhatsappDisplay();
  const culpables: string[] = [];
  for (const rel of ARCHIVOS) {
    const fuente = readFileSync(join(RAIZ, rel), "utf8");
    if (fuente.includes(digitos)) culpables.push(`${rel}: el número en dígitos`);
    if (fuente.includes(legible) || fuente.includes(legible.replace(/ /g, ""))) culpables.push(`${rel}: el número legible`);
    if (/wa\.me\//.test(fuente)) culpables.push(`${rel}: una liga wa.me a mano`);
  }
  assert.deepEqual(culpables, [], culpables.join("; "));
});

// ── 3. Lo que se pinta ─────────────────────────────────────────────────
for (const locale of ["es", "en"] as const) {
  test(`landing (${locale}): flotante, banda, precio y pie van a DaleControl con mensaje de Barber`, () => {
    const t = landingT(locale);
    const html = renderToStaticMarkup(
      <>
        <BarberWhatsappFloat t={t} />
        <BarberContactBand t={t} />
        <BarberPriceWhatsapp t={t} plan="Avanzado" />
        <BarberFooterWhatsapp t={t} />
      </>,
    );
    const encontradas = ligas(html);
    // El flotante cerrado solo pinta el botón; la tarjeta (con «Iniciar
    // conversación») sale al abrir: su liga es barberStartWhatsappHref.
    assert.equal(encontradas.length, 3, "banda + precio + pie");
    for (const l of encontradas) {
      assert.equal(l.base, LIGA);
      assert.ok(l.texto && l.texto.includes("DaleControl Barber"), `el mensaje dice Barber: ${l.texto}`);
    }
    assert.ok(encontradas.some((l) => l.texto?.includes("Avanzado")), "el plan va en el mensaje del precio");
    assert.ok(html.includes(dalecontrolWhatsappDisplay()), "el pie enseña el número derivado de la constante");
    assert.ok(!/\{[a-z]+\}/i.test(html), "sin huecos {var} sin resolver");

    const inicio = new URL(barberStartWhatsappHref(t));
    assert.equal(`${inicio.origin}${inicio.pathname}`, LIGA);
    assert.ok(inicio.searchParams.get("text")?.includes("DaleControl Barber"));
  });
}

test("los mensajes prellenados dicen Barber y no prometen nada de dentistas", () => {
  for (const locale of ["es", "en"] as const) {
    const t = landingT(locale);
    for (const k of ["start", "band", "price"]) {
      const m = t(`contact.messages.${k}`, { plan: "Básico" });
      assert.ok(m.includes("DaleControl Barber"), `${locale}.${k}: ${m}`);
      assert.ok(!/dental|cl[ií]nica|dentist/i.test(m), `${locale}.${k} no habla del dental: ${m}`);
    }
  }
  assert.equal(landingT("es")("contact.messages.start"), "Hola, me interesa DaleControl Barber");
});

test("Soporte del panel: el mensaje lleva el nombre de la barbería y el botón la liga recibida", () => {
  for (const locale of ["es", "en"] as const) {
    const msg = getBarberT(locale)("barber.admin.support.whatsappMessage", { shop: "Filo & Navaja" });
    assert.ok(msg.includes("Filo & Navaja") && msg.includes("DaleControl Barber"), msg);
  }
  const href = dalecontrolWhatsappUrl(getBarberT("es")("barber.admin.support.whatsappMessage", { shop: "Filo" }));
  const html = renderToStaticMarkup(<DaleControlWhatsappLink href={href}>WhatsApp</DaleControlWhatsappLink>);
  const [l] = ligas(html);
  assert.equal(l.base, LIGA);
  assert.equal(l.texto, "Hola, soy de la barbería Filo y necesito ayuda con DaleControl Barber.");
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.match(html, /<svg/, "lleva el glifo de WhatsApp");
});
