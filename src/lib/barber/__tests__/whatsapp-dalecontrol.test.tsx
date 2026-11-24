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
   Ronda 2: el secundario de la portada es WhatsApp (como el dental), la
   barra fija de celular (Empezar + WhatsApp) no deja dos WhatsApp a la
   vista, y los primarios de /barberias tienen texto blanco (≥ 4.5:1).
   Revisión (m9, m12): /barberias/comparar deja abajo el hueco del flotante;
   en Suscripción no salen dos juegos de «Ir a Soporte» + WhatsApp, y el
   mensaje de Suscripción sale del diccionario en el idioma de la barbería.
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
  BarberBarraMovilContacto,
  BarberContactBand,
  BarberFooterWhatsapp,
  BarberPriceWhatsapp,
  BarberWhatsappFloat,
  barberStartWhatsappHref,
} from "@/components/public/barberias/contact-whatsapp";
import { DaleControlWhatsappLink } from "@/components/barber/contacto/dalecontrol-whatsapp";
import { BarberHero } from "@/components/public/barberias/hero";
import { BARBER_REGISTER_PATH } from "@/lib/barber/marketing";

const RAIZ = join(__dirname, "..", "..", "..", "..");
const LIGA = `https://wa.me/${DALECONTROL_WHATSAPP_E164}`;

/** Los archivos que pintan o arman un contacto con DaleControl en Barber. */
const ARCHIVOS = [
  "src/components/public/barberias/contact-whatsapp.tsx",
  "src/components/public/barberias/whatsapp-widget.tsx",
  "src/components/public/barberias/pricing.tsx",
  "src/components/public/barberias/hero.tsx",
  "src/components/public/barberias/barra-movil.tsx",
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
  "src/i18n/dictionaries/barber/suscripcion.es.json",
  "src/i18n/dictionaries/barber/suscripcion.en.json",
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

// ── 4. Ronda 2: portada, barra fija y contraste ────────────────────────
function leer(rel: string): string {
  return readFileSync(join(RAIZ, rel), "utf8");
}

for (const locale of ["es", "en"] as const) {
  test(`portada (${locale}): el secundario es WhatsApp a DaleControl con el mensaje de la banda (ya no «Ver precios»)`, () => {
    const t = landingT(locale);
    const html = renderToStaticMarkup(<BarberHero t={t} from="$1" />);
    const cta = html.slice(html.indexOf("dcbl-hero__cta"), html.indexOf("dcbl-trust"));
    assert.ok(cta.length > 0, "existe el bloque de botones de la portada");
    const enlaces = Array.from(cta.matchAll(/href="([^"]*)"/g)).map((m) => m[1]);
    assert.equal(enlaces.length, 2, "dos botones: Registro y WhatsApp");
    assert.equal(enlaces[0], BARBER_REGISTER_PATH);
    assert.ok(!cta.includes('href="#'), "sin el ancla de precios en la portada");
    const [l] = ligas(cta);
    assert.equal(l.base, LIGA);
    assert.equal(l.texto, t("contact.messages.band"));
    assert.ok(cta.includes(t("contact.heroButton")) && /<svg/.test(cta), "texto e icono de WhatsApp");
  });

  test(`barra fija (${locale}): «Empezar» → Registro y «WhatsApp» → DaleControl con mensaje de Barber`, () => {
    const t = landingT(locale);
    const html = renderToStaticMarkup(<BarberBarraMovilContacto t={t} />);
    assert.match(html, /class="dcbw-barra"/);
    assert.ok(!/data-visible/.test(html), "nace escondida: sale cuando la portada deja la pantalla");
    assert.match(html, new RegExp(`href="${BARBER_REGISTER_PATH}"`));
    const [l] = ligas(html);
    assert.equal(l.base, LIGA);
    assert.ok(l.texto?.includes("DaleControl Barber"), l.texto ?? "");
    assert.ok(html.includes(t("contact.barStart")) && html.includes(t("contact.barWhatsapp")));
    assert.match(html, /dcbw-barra__hueco/, "con espaciador para que el pie no quede debajo");
  });
}

test("un solo WhatsApp a la vista: con la barra, el flotante se esconde y su tarjeta se asienta encima", () => {
  const widget = leer("src/components/public/barberias/whatsapp-widget.css");
  assert.match(widget, /body\[data-dcbw-barra\] \.dcbw__fab\s*\{\s*display:\s*none;/);
  assert.match(widget, /body\[data-dcbw-barra\] \.dcbw\s*\{\s*bottom:\s*calc\(82px/);
  const barra = leer("src/components/public/barberias/barra-movil.tsx");
  assert.match(barra, /setAttribute\("data-dcbw-barra"/, "la barra pone la marca en <body>");
  assert.match(barra, /abrirTarjetaWhatsapp\(/, "su WhatsApp abre la tarjeta del flotante (evento del dental)");
  assert.match(leer("src/components/public/barberias/whatsapp-widget.tsx"), /addEventListener\(EVENTO_ABRIR_WHATSAPP/);
  // Solo en celular, como el dental: fuera de 760 px ni la barra ni su hueco existen.
  const css = leer("src/components/public/barberias/barra-movil.css");
  assert.match(css, /\.dcbw-barra,\s*\.dcbw-barra__hueco\s*\{\s*display:\s*none;/);
  assert.match(css, /@media \(max-width: 760px\)/);
});

test("contraste: el reinicio de enlaces de /barberias ya no le gana a los botones; blanco sobre caramelo ≥ 4.5:1", () => {
  const css = leer("src/components/public/barberias/barberias.css");
  assert.ok(!/^\.dcbl a \{/m.test(css), "`.dcbl a` (0,1,1) le ganaba a `.dcbl-btn--primary`");
  assert.match(css, /^:where\(\.dcbl\) a \{/m);
  const primario = css.match(/^\.dcbl-btn--primary \{([^}]*)\}/m)?.[1] ?? "";
  assert.match(primario, /color:\s*#fff;/);
  assert.match(primario, /background:\s*var\(--c600\);/);
  const c600 = css.match(/--c600:\s*(#[0-9a-f]{6});/i)?.[1];
  assert.ok(c600, "--c600 declarado");
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) =>
      x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (1 + 0.05) / (lum(c600!) + 0.05);
  assert.ok(ratio >= 4.5, `blanco sobre ${c600} = ${ratio.toFixed(2)}:1`);
});

// ── Revisión independiente (m9, m12) ───────────────────────────────────
test("m9: /barberias/comparar deja abajo el mismo hueco que la landing (el flotante llega a 78 px)", () => {
  const css = leer("src/components/public/barberias/comparar/comparar.css");
  const pie = css.match(/^\.dcb-cmp__footer \{([^}]*)\}/m)?.[1] ?? "";
  const abajo = pie.match(/padding:\s*\S+\s+\S+\s+calc\((\d+)px \+ env\(safe-area-inset-bottom/)?.[1];
  assert.ok(abajo && Number(abajo) >= 84, `padding-bottom del pie: ${abajo ?? "sin hueco"}`);
  // El flotante sigue montado en las comparativas (es lo que pide el hueco).
  assert.match(leer("src/app/barberias/comparar/layout.tsx"), /<BarberWhatsappFloat /);
});

test("m12: el WhatsApp de Suscripción sale del diccionario en el idioma de la barbería", () => {
  const texto = (u: string) => new URL(u).searchParams.get("text");
  for (const locale of ["es", "en"] as const) {
    const t = getBarberT(locale);
    assert.equal(
      texto(barberSupportWhatsappUrl("Filo", locale)),
      t("barber.suscripcion.support.whatsappMessage", { shop: "Filo" }),
    );
    assert.equal(texto(barberSupportWhatsappUrl("  ", locale)), t("barber.suscripcion.support.whatsappMessageNoShop"));
    assert.ok(barberSupportWhatsappUrl("Filo", locale).startsWith(`${LIGA}?text=`));
  }
  assert.match(texto(barberSupportWhatsappUrl("Filo", "en"))!, /^Hi, I'm from the barbershop Filo .*DaleControl Barber/);
  assert.doesNotMatch(texto(barberSupportWhatsappUrl("Filo", "en"))!, /Hola|barbería|suscripción/);
  // Sin locale (el 500 genérico del cobro, junto a su texto en español): español.
  assert.match(texto(barberSupportWhatsappUrl())!, /^Hola, necesito ayuda con mi suscripción de DaleControl Barber\.$/);
  // La pantalla le pasa el idioma de la barbería, como Soporte.
  assert.match(leer("src/app/barber/(panel)/suscripcion/page.tsx"), /barberSupportWhatsappUrl\(ctx\.barbershop\.name, locale\)/);
  assert.doesNotMatch(leer("src/lib/barber/marketing.ts"), /necesito ayuda con mi suscripción/, "el texto ya no vive en código");
});

test("m12: con pago vencido o por reactivar, un error de otra acción no repite «Ir a Soporte» + WhatsApp", async () => {
  // billing-screen usa useRouter: un doble de next/navigation para poder cargarla en node.
  const Mod = (await import("node:module")).default as unknown as {
    _load: (r: string, p: unknown, m: boolean) => unknown;
  };
  const original = Mod._load;
  Mod._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "next/navigation") return { useRouter: () => ({ replace() {}, refresh() {}, push() {} }) };
    return original.call(this, request, parent, isMain);
  };
  const { accionesDelAviso } = await import("@/components/barber/billing/billing-screen");
  Mod._load = original;

  const soporte = [
    { label: "Ir a Soporte", href: "/barber/soporte" },
    { label: "WhatsApp", href: barberSupportWhatsappUrl("Filo"), external: true, whatsapp: true },
  ];
  const otra = { label: "Pagar factura", href: "https://invoice.stripe.com/x", external: true };
  // Sin aviso de estado con salidas: el aviso del error las conserva.
  assert.deepEqual(accionesDelAviso(soporte, soporte, false), soporte);
  // Con él (pastDue / reactivar): se quitan del error, lo demás se queda.
  assert.deepEqual(accionesDelAviso(soporte, soporte, true), []);
  assert.deepEqual(accionesDelAviso([otra, ...soporte], soporte, true), [otra]);

  const pantalla = leer("src/components/barber/billing/billing-screen.tsx");
  assert.match(pantalla, /accionesDelAviso\(notice\.actions, supportActions, estadoTraeSoporte\)/);
  const ramas = pantalla.match(/const estadoTraeSoporte =([\s\S]*?);\n/)?.[1] ?? "";
  assert.match(ramas, /reactivacion !== null/);
  assert.match(ramas, /statusKey === "pastDue"/);
  // Esas dos ramas sí pintan su juego de salidas (el que se quedaría doble).
  assert.equal((pantalla.match(/<NoticeActions actions=\{supportActions\} sinPrincipal \/>/g) ?? []).length, 2);
});

test("/barberias/comparar a 320 px: la barra de arriba usa el texto corto en celular, como la landing", async () => {
  const { CompararShell } = await import("@/components/public/barberias/comparar/comparar-ui");
  for (const locale of ["es", "en"] as const) {
    const t = getBarberT(locale);
    const corto = t("barber.comparar.nav.ctaCorto");
    assert.equal(corto, t("barber.landing.nav.ctaShort"), `${locale}: el mismo «Empezar» de la barra de /barberias`);
    const html = renderToStaticMarkup(<CompararShell t={t}>{null}</CompararShell>);
    assert.ok(html.includes(`<span class="dcb-cmp__ctaLargo">${t("barber.comparar.nav.cta")}</span>`));
    assert.ok(html.includes(`<span class="dcb-cmp__ctaCorto">${corto}</span>`));
  }
  const css = leer("src/components/public/barberias/comparar/comparar.css");
  // El contenedor es la barra (fuera de .dcb-cmp__main) y solo actúa bajo 560 px: escritorio igual.
  assert.match(css.match(/^\.dcb-cmp__nav \{([^}]*)\}/m)?.[1] ?? "", /container:\s*cmpnav \/ inline-size;/);
  const celular = css.match(/@container cmpnav \(max-width: 559\.98px\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(celular, /\.dcb-cmp__ctaLargo \{ display: none; \}/);
  assert.match(celular, /\.dcb-cmp__ctaCorto \{ display: inline; \}/);
  assert.match(celular, /white-space: nowrap/);
  assert.match(css, /^\.dcb-cmp__ctaCorto \{ display: none; \}/m, "fuera del celular, el texto largo de siempre");
});
