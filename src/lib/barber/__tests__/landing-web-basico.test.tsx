/* ═══════════════════════════════════════════════════════════════════════
   La página web en /barberias (ws6-t5, 29-nov).

     npx tsx --tsconfig tsconfig.test.json --test \
       "src/lib/barber/__tests__/landing-web-basico.test.tsx"

   El Básico SÍ tiene página web con botón de reservar (/b/<slug> no tiene
   candado de plan; sale con la plantilla «Oficio»). Lo que es de Avanzado es
   el editor y elegir entre las plantillas. Fija:
   1. La tarjeta del Básico dice «Página web con botón de reservar».
   2. La de Avanzado dice el editor y las N plantillas (N de la fuente).
   3. En «Qué hace», la promesa de la web NO lleva «Desde Avanzado»: dice
      «Desde Avanzado: editor…» en el texto, con el nombre de la TABLA.
   4. Contraprueba: si la tabla le diera el editor al Básico, no se dice
      «Desde …» de nada.
   ═══════════════════════════════════════════════════════════════════════ */

import "./_sin-server-only";
import "../../../components/barber/templates/__tests__/_sin-css"; // ← antes que los componentes
import "@/components/admin/portada/__tests__/_react-global";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { BARBER_WEB_TEMPLATE_COUNT, buildBarberPlanCards } from "@/lib/barber/marketing";
import { FALLBACK_BARBER_PLAN_CONFIG, type BarberPlanId, type BarberResolvedPlan } from "@/lib/barber/plan-shared";
import { getBarberDict } from "@/i18n/dictionaries/barber";
import { makeBarberT } from "@/lib/barber/i18n";
import { BarberPricing } from "@/components/public/barberias/pricing";
import { BarberFeatures } from "@/components/public/barberias/features";

const IDS: BarberPlanId[] = ["BASICO", "AVANZADO", "PROFESIONAL"];
const RAIZ = join(__dirname, "..", "..", "..", "..");

function plan(id: BarberPlanId, features: Record<string, boolean> = {}): BarberResolvedPlan {
  const fb = FALLBACK_BARBER_PLAN_CONFIG[id];
  return { id, ...fb, features: { ...fb.features, ...features } } as BarberResolvedPlan;
}
const planes = (basico: Record<string, boolean> = {}) => IDS.map((id) => plan(id, id === "BASICO" ? basico : {}));
const t = (locale: "es" | "en" = "es") => makeBarberT(getBarberDict(locale), "barber.landing");

function texto(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}
function tarjetas(html: string): string[] {
  return html.split("<article").slice(1).map((a) => texto(a.slice(0, a.indexOf("</article>"))));
}
/** El <li> de la promesa de la web dentro de «Qué hace». */
function promesaWeb(html: string, titulo: string): string {
  const i = html.indexOf(titulo);
  assert.ok(i > 0, `no está «${titulo}»`);
  return texto(html.slice(html.lastIndexOf("<li", i), html.indexOf("</li>", i)));
}

test("la plantilla de «Oficio» es la del Básico y no hay candado de plan en /b/<slug>", () => {
  const page = readFileSync(join(RAIZ, "src/app/b/[slug]/page.tsx"), "utf8");
  assert.doesNotMatch(page, /miniWebEditor|features\./);
  assert.equal(BARBER_WEB_TEMPLATE_COUNT, 3);
});

test("tarjeta Básico: «Página web con botón de reservar»; Avanzado: editor y 3 plantillas", () => {
  const [basico, avanzado, pro] = tarjetas(renderToStaticMarkup(createElement(BarberPricing, { t: t(), cards: buildBarberPlanCards(planes()) })));
  assert.match(basico, /Página web con botón de reservar/);
  assert.doesNotMatch(basico, /Editor de tu página/);
  assert.match(avanzado, /Editor de tu página y 3 plantillas/);
  assert.doesNotMatch(avanzado, /Página web con botón de reservar/, "Avanzado solo pinta lo que añade");
  assert.doesNotMatch(pro, /Editor de tu página/);
  for (const c of [basico, avanzado, pro]) assert.doesNotMatch(c, /\{count\}|pricing\.features/);
});

test("en inglés también", () => {
  const [basico, avanzado] = tarjetas(renderToStaticMarkup(createElement(BarberPricing, { t: t("en"), cards: buildBarberPlanCards(planes()) })));
  assert.match(basico, /Website with a booking button/);
  assert.match(avanzado, /Website editor and 3 templates/);
});

test("«Qué hace»: la web ya no dice «Desde Avanzado»; el editor sí, en el texto", () => {
  const web = promesaWeb(renderToStaticMarkup(createElement(BarberFeatures, { t: t(), plans: planes() })), "Tu página web, con botón de reservar");
  assert.doesNotMatch(web, /^.*Desde Avanzado$/, "sin la insignia al final");
  assert.match(web, /botón de reservar ya puesto\. Desde Avanzado: editor con vista previa y 3 plantillas para elegir\./);
  // La insignia «Desde …» va en un <span class="dcbl-badge">: no hay ninguna en esta promesa.
  const html = renderToStaticMarkup(createElement(BarberFeatures, { t: t(), plans: planes() }));
  const li = html.slice(html.lastIndexOf("<li", html.indexOf("Tu página web, con botón")), html.indexOf("</li>", html.indexOf("Tu página web, con botón")));
  assert.doesNotMatch(li, /dcbl-badge/);
});

test("contraprueba: si la tabla le da el editor al Básico, no se dice «Desde …»", () => {
  const html = renderToStaticMarkup(createElement(BarberFeatures, { t: t(), plans: planes({ miniWebEditor: true }) }));
  const web = promesaWeb(html, "Tu página web, con botón de reservar");
  assert.doesNotMatch(web, /Desde/);
});
