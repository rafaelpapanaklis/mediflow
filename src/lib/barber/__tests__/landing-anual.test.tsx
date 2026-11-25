/* ═══════════════════════════════════════════════════════════════════════
   INTERRUPTOR MENSUAL | ANUAL en los precios de /barberias (ws6-t2, 24-nov).

     npx tsx --tsconfig tsconfig.test.json --test \
       "src/lib/barber/__tests__/landing-anual.test.tsx"

   Fija:
   1. Sin priceYearly en la tabla NO hay interruptor (ni nada anual que comprar).
   2. Con los anuales REDONDOS de Rafael (24-nov: 1908 / 3108 / 7188 + IVA; ya
      no es «×12 −20 %») cada tarjeta en Anual dice, al centavo: equivalente
      mensual ($159 / $259 / $599, sin «.00»), total al año + IVA, total con
      IVA incluido y ahorro (20 / 21 / 20 %); la píldora sale de los datos
      («hasta −21 %», porque los ahorros no son iguales).
   3. El botón anual lleva `&ciclo=anual`; el mensual no. Registro, entrada y
      Suscripción lo pasan, y en Suscripción el primer «Contratar» va en anual.
   4. Un ciclo desconocido cae en mensual.
   ═══════════════════════════════════════════════════════════════════════ */

import "./_sin-server-only";
import "../../../components/barber/templates/__tests__/_sin-css"; // ← antes que los componentes
import "@/components/admin/portada/__tests__/_react-global";
import Module from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  BARBER_BILLING_PATH,
  BARBER_LOGIN_PATH,
  BARBER_REGISTER_PATH,
  barberAnualCents,
  barberCicloDeParam,
  barberPathWithPlan,
  buildBarberPlanCards,
} from "@/lib/barber/marketing";
import { toCents } from "@/lib/barber/money";
import { moneyToCents } from "@/lib/barber/memberships-core";
import { FALLBACK_BARBER_PLAN_CONFIG, type BarberPlanId, type BarberResolvedPlan } from "@/lib/barber/plan-shared";
import { getBarberDict } from "@/i18n/dictionaries/barber";
import { makeBarberT } from "@/lib/barber/i18n";
import { BarberPricing } from "@/components/public/barberias/pricing";

// useRouter de Next sin app router montado (para pintar la pantalla de Suscripción).
const M = Module as unknown as { _load: (r: string, p: unknown, m: boolean) => unknown };
const original = M._load;
M._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === "next/navigation") return { useRouter: () => ({ replace() {}, refresh() {}, push() {} }) };
  return original.call(this, request, parent, isMain);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { BillingScreen } = require("@/components/barber/billing/billing-screen") as typeof import("@/components/barber/billing/billing-screen");

const RAIZ = join(__dirname, "..", "..", "..", "..");
const IDS: BarberPlanId[] = ["BASICO", "AVANZADO", "PROFESIONAL"];

/** Plan con los números de la tabla de hoy (seed); `priceYearly` solo si se pide. */
function plan(id: BarberPlanId, over: Partial<BarberResolvedPlan> = {}): BarberResolvedPlan {
  const fb = FALLBACK_BARBER_PLAN_CONFIG[id];
  return { id, ...fb, features: { ...fb.features }, ...over } as BarberResolvedPlan;
}

/** El anual del SQL (sql/barber_plan_anual.sql): los precios fijos que decidió Rafael el 24-nov. */
const ANUAL_SQL: Record<BarberPlanId, number> = { BASICO: 1908, AVANZADO: 3108, PROFESIONAL: 7188 };
function anualDelSql(id: BarberPlanId): number {
  return ANUAL_SQL[id];
}

const conAnual = () => IDS.map((id) => plan(id, { priceYearly: anualDelSql(id) }));
const sinAnual = () => IDS.map((id) => plan(id, { priceYearly: null }));

function landingT(locale: "es" | "en" = "es") {
  return makeBarberT(getBarberDict(locale), "barber.landing");
}

function pinta(plans: BarberResolvedPlan[], locale: "es" | "en" = "es"): string {
  return renderToStaticMarkup(createElement(BarberPricing, { t: landingT(locale), cards: buildBarberPlanCards(plans) }));
}

/** El HTML de cada tarjeta, por nombre de plan. */
function tarjetas(html: string): string[] {
  return html.split("<article").slice(1).map((a) => a.slice(0, a.indexOf("</article>")));
}

/** Texto plano de los bloques `data-ciclo-solo="<modo>"` de una tarjeta (sin anidar: los bloques de precio no se anidan). */
function soloModo(card: string, modo: "month" | "year"): string {
  const out: string[] = [];
  const re = new RegExp(`<(div|p|a) [^>]*data-ciclo-solo="${modo}"[^>]*>`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(card))) {
    const tag = m[1];
    // Cierre equilibrado del mismo tag.
    let depth = 1;
    let i = m.index + m[0].length;
    const open = new RegExp(`<${tag}[ >]|</${tag}>`, "g");
    open.lastIndex = i;
    let n: RegExpExecArray | null;
    while (depth > 0 && (n = open.exec(card))) {
      depth += n[0].startsWith("</") ? -1 : 1;
      i = open.lastIndex;
    }
    out.push(card.slice(m.index, i));
  }
  return texto(out.join(" "));
}

function texto(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/* ── 1. Sin anual en la tabla: no hay interruptor ─────────────────────── */

test("sin priceYearly no sale el interruptor ni nada anual (antes del SQL no hay anual que vender)", () => {
  const html = pinta(sinAnual());
  assert.doesNotMatch(html, /dcbl-ciclo/);
  assert.doesNotMatch(html, /aria-pressed/);
  assert.doesNotMatch(html, /data-ciclo-solo/);
  assert.doesNotMatch(html, /ciclo=anual/);
  assert.doesNotMatch(html, /al año/);
  // Lo mensual, como siempre.
  assert.equal(tarjetas(html).length, 3);
  assert.match(html, /href="\/barber\/registro\?plan=BASICO"/);
  // Y no se inventa un anual de respaldo: el seed no trae priceYearly.
  assert.ok(IDS.every((id) => FALLBACK_BARBER_PLAN_CONFIG[id].priceYearly === null));
  assert.doesNotMatch(pinta(IDS.map((id) => plan(id))), /dcbl-ciclo/);
});

/* ── 2. Con anual: cifras exactas ─────────────────────────────────────── */

test("idea 2: un priceYearly de 0 (o negativo) es «sin anual» en la portada Y en el panel, con la misma función", () => {
  assert.deepEqual([0, -5, "0.00", null, undefined, 0.004, 1908, "3108.00"].map((v) => barberAnualCents(v)), [null, null, null, null, null, null, 190800, 310800]);
  // Portada: con anual 0 no hay interruptor.
  assert.doesNotMatch(pinta(IDS.map((id) => plan(id, { priceYearly: 0 }))), /dcbl-ciclo/);
  assert.ok(buildBarberPlanCards(IDS.map((id) => plan(id, { priceYearly: 0 }))).every((c) => c.yearlyCents === null && c.yearly === null));
  // Panel: el DTO de Suscripción pasa por la misma función (antes daba priceYearlyCents = 0 → «$0 al año»).
  const pagina = readFileSync(join(RAIZ, "src/app/barber/(panel)/suscripcion/page.tsx"), "utf8");
  assert.match(pagina, /priceYearlyCents: barberAnualCents\(p\.priceYearly\),/);
  const mk = readFileSync(join(RAIZ, "src/lib/barber/marketing.ts"), "utf8");
  assert.match(mk, /const yearlyCents = barberAnualCents\(p\.priceYearly\);/);
});

test("los anuales de la prueba son los del SQL (redondos, los mismos que ahí)", () => {
  assert.deepEqual(IDS.map(anualDelSql), [1908, 3108, 7188]);
  const sql = readFileSync(join(RAIZ, "sql/barber_plan_anual.sql"), "utf8").replace(/--.*$/gm, "");
  for (const id of IDS) {
    assert.match(sql, new RegExp(`SET "priceYearly" = ${anualDelSql(id)}\\.00,[\\s\\S]*?"planId" = '${id}'`), id);
  }
  assert.deepEqual([1908, 3108, 7188, 0.1, 199].map((v) => toCents(v)), [190800, 310800, 718800, 10, 19900]);
});

test("idea 5: una sola regla de centavos — la portada usa toCents de money.ts (moneyToCents), no una propia", () => {
  const fuente = readFileSync(join(RAIZ, "src/lib/barber/marketing.ts"), "utf8");
  assert.match(fuente, /import \{ toCents \} from "@\/lib\/barber\/money";/);
  assert.doesNotMatch(fuente, /toFixed\(2\)/, "sin un redondeo propio con toFixed");
  // La misma regla de medio hacia arriba que el resto de barber, también con texto (Decimal).
  for (const v of ["1908.00", "7188", "1.005", "0.004"]) assert.equal(toCents(v), moneyToCents(v), v);
  assert.equal(toCents("1.005"), 101);
});

test("con anual: interruptor Mensual | Anual con la píldora «hasta −21 %» de los datos, arrancando en Mensual", () => {
  const html = pinta(conAnual());
  assert.match(html, /<div class="dcbl-ciclo" data-ciclo="month">/);
  assert.match(html, /role="group" aria-label="Cómo quieres pagar"/);
  const botones = [...html.matchAll(/<button type="button" class="dcbl-ciclo__btn" aria-pressed="(true|false)">([\s\S]*?)<\/button>/g)].map(
    (m) => [m[1], texto(m[2])],
  );
  assert.deepEqual(botones, [
    ["true", "Mensual"],
    ["false", "Anual hasta −21 %"],
  ]);
  // Si todos ahorran lo mismo, sin «hasta».
  const parejo = conAnual();
  parejo[1].priceYearly = 3158.4; // 20 % como los otros dos
  assert.match(pinta(parejo), /dcbl-ciclo__pill">−20\u00a0%</);
  // El % sale de la tabla: con 30 % en uno, «hasta −30 %».
  const otro = conAnual();
  otro[2].priceYearly = (toCents(otro[2].priceMonthly) * 12 * 70) / 100 / 100;
  // Espacios no separables: a 320 px el «%» no se queda solo en otra línea.
  assert.match(html, /al año \(21\u00a0%\) frente/);
  assert.match(pinta(otro), /dcbl-ciclo__pill">hasta\u00a0−30\u00a0%</);
});

test("en Anual cada tarjeta: equivalente mensual, total + IVA, total con IVA y ahorro, al centavo", () => {
  const cards = tarjetas(pinta(conAnual()));
  assert.deepEqual(
    cards.map((c) => soloModo(c, "year")),
    [
      "$159 al mes + IVA, pagando el año Un pago de $1,908 + IVA al año $2,213.28 al año con IVA incluido Ahorras $480 + IVA al año (20 %) frente a pagar mes a mes Empezar con Básico anual",
      "$259 al mes + IVA, pagando el año Un pago de $3,108 + IVA al año $3,605.28 al año con IVA incluido Ahorras $840 + IVA al año (21 %) frente a pagar mes a mes Empezar con Avanzado anual",
      "$599 al mes + IVA, pagando el año Un pago de $7,188 + IVA al año $8,338.08 al año con IVA incluido Ahorras $1,800 + IVA al año (20 %) frente a pagar mes a mes Empezar con Profesional anual",
    ],
  );
  // Lo mensual queda aparte, solo en Mensual (sin el primer mes en anual: no aplica).
  const m0 = soloModo(cards[0], "month");
  assert.match(m0, /^\$199 al mes \+ IVA \$230\.84 al mes con IVA incluido/);
  assert.doesNotMatch(m0, /al año/);
  assert.match(m0, /Empezar con Básico$/);
});

test("el ahorro y el total con IVA salen de los helpers del panel (barberAhorroAnual / desgloseConIva)", () => {
  const fuente = readFileSync(join(RAIZ, "src/components/public/barberias/pricing.tsx"), "utf8");
  assert.match(fuente, /barberAhorroAnual\(c\.monthlyCents, yearlyCents\)/);
  assert.match(fuente, /barberInsigniaAnual\(/);
  assert.match(fuente, /desgloseConIva\(yearlyCents\)\.totalCents/);
  // Ningún precio ni porcentaje escrito a mano en el componente ni en el interruptor.
  for (const f of ["pricing.tsx", "pricing-ciclo.tsx"]) {
    const s = readFileSync(join(RAIZ, "src/components/public/barberias", f), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.doesNotMatch(s, /\b(199|329|749|1908|3108|7188|1910|3158|7190|159|259|599|20 ?%|21 ?%)\b/, f);
  }
});

test("en inglés también (llaves es/en)", () => {
  const html = pinta(conAnual(), "en");
  assert.match(html, /aria-label="How you want to pay"/);
  assert.match(html, /Yearly<span class="dcbl-ciclo__pill">up\u00a0to\u00a0−21%</);
  assert.match(
    soloModo(tarjetas(html)[1], "year"),
    /^\$259 a month \+ VAT, paid yearly One payment of \$3,108 \+ VAT a year \$3,605\.28 a year with VAT included You save \$840 \+ VAT a year \(21%\)/,
  );
});

test("si solo un plan tiene anual, los demás dicen en Anual que se pagan mes a mes (y no llevan &ciclo=anual)", () => {
  const plans = sinAnual();
  plans[1].priceYearly = anualDelSql("AVANZADO");
  const cards = tarjetas(pinta(plans));
  assert.equal(soloModo(cards[0], "year"), "Este plan se paga mes a mes.");
  assert.doesNotMatch(cards[0], /ciclo=anual/);
  assert.match(cards[1], /ciclo=anual/);
  // Su mensual se ve en los dos modos: sin marca.
  assert.match(cards[0], /<div><div class="dcbl-plan__price">/);
});

/* ── 3. El enlace lleva el ciclo, y el ciclo llega a Stripe ───────────── */

test("el botón anual lleva &ciclo=anual y el mensual no", () => {
  const cards = tarjetas(pinta(conAnual()));
  IDS.forEach((id, i) => {
    const hrefs = [...cards[i].matchAll(/<a data-ciclo-solo="(month|year)"[^>]*href="([^"]+)"/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(hrefs, [
      ["month", `/barber/registro?plan=${id}`],
      ["year", `/barber/registro?plan=${id}&amp;ciclo=anual`],
    ]);
  });
  // Esconder el modo que no toca es puro CSS (display: none): el que no se ve no se lee ni se pulsa.
  const css = readFileSync(join(RAIZ, "src/components/public/barberias/barberias.css"), "utf8");
  assert.match(
    css,
    /\.dcbl-ciclo\[data-ciclo="month"\] \[data-ciclo-solo="year"\],\s*\.dcbl-ciclo\[data-ciclo="year"\] \[data-ciclo-solo="month"\] \{\s*display: none !important;/,
  );
});

test("ciclo de la URL: solo «anual» es anual; lo desconocido cae en mensual", () => {
  assert.equal(barberCicloDeParam("anual"), "year");
  for (const v of [undefined, null, "", "mensual", "ANUAL", "year", "anual ", ["anual"], 1, "anual&plan=X"]) {
    assert.equal(barberCicloDeParam(v), "month", String(v));
  }
  assert.equal(barberPathWithPlan(BARBER_BILLING_PATH, "AVANZADO", "year"), "/barber/suscripcion?plan=AVANZADO&ciclo=anual");
  assert.equal(barberPathWithPlan(BARBER_LOGIN_PATH, "BASICO", "month"), "/barber/entrar?plan=BASICO");
  assert.equal(barberPathWithPlan(BARBER_LOGIN_PATH, "BASICO"), "/barber/entrar?plan=BASICO");
  // El ciclo no viaja solo: sin plan de la casa, la ruta sale limpia.
  assert.equal(barberPathWithPlan(BARBER_REGISTER_PATH, "GRATIS", "year"), BARBER_REGISTER_PATH);
  assert.equal(barberPathWithPlan(BARBER_REGISTER_PATH, null, "year"), BARBER_REGISTER_PATH);
});

test("registro → entrada → Suscripción pasan el ciclo de la URL", () => {
  const sinComentarios = (f: string) => readFileSync(join(RAIZ, f), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  const registro = sinComentarios("src/app/barber/registro/page.tsx");
  // Idea 1: el registro dice «…tu plan Avanzado anual…» solo con anual pedido Y anual en la tabla.
  assert.match(registro, /const planAnual = ciclo === "year" && elegido !== null && barberAnualCents\(elegido\.priceYearly\) !== null;/);
  assert.match(registro, /planAnual=\{planAnual\}/);
  assert.match(
    sinComentarios("src/components/barber/barber-registro-form.tsx"),
    /`Crea tu cuenta en un minuto\. Después activas tu plan \$\{planName\}\$\{planAnual \? " anual" : ""\} con tarjeta\.`/,
  );
  assert.match(registro, /const ciclo = barberCicloDeParam\(sp\.ciclo\);/);
  assert.match(registro, /barberPathWithPlan\(BARBER_BILLING_PATH, plan, ciclo\)/);
  assert.match(registro, /loginHref=\{barberPathWithPlan\(BARBER_LOGIN_PATH, plan, ciclo\)\}/);
  const entrar = sinComentarios("src/app/barber/entrar/page.tsx");
  assert.match(entrar, /const ciclo = barberCicloDeParam\(sp\.ciclo\);/);
  assert.match(entrar, /barberPathWithPlan\(BARBER_BILLING_PATH, plan, ciclo\)/);
  assert.match(entrar, /registerHref=\{barberPathWithPlan\(BARBER_REGISTER_PATH, plan, ciclo\)\}/);
  const suscripcion = sinComentarios("src/app/barber/(panel)/suscripcion/page.tsx");
  assert.match(suscripcion, /chosenInterval=\{barberCicloDeParam\(searchParams\?\.ciclo\)\}/);
  const pantalla = sinComentarios("src/components/barber/billing/billing-screen.tsx");
  // El botón del plan elegido contrata en el ciclo elegido; el modal manda ese ciclo al checkout.
  assert.match(pantalla, /contract\(chosen\.id, chosenCycle\)/);
  assert.match(pantalla, /postJson\("\/api\/barber\/billing\/checkout", \{ plan: plan\.id, interval \}\)/);
});

/* ── Suscripción con ?ciclo=anual ─────────────────────────────────────── */

const tarjetaDTO = (id: BarberPlanId, name: string, cents: number, yearly: number | null) => ({
  id, name, priceMonthlyCents: cents, priceYearlyCents: yearly, firstMonthCents: null,
  maxBarbers: 5, maxBranches: 1, messageQuota: 100, features: [], isActive: true,
});

/** [texto:aria-pressed] de los botones Mensual | Anual de las tarjetas del panel. */
function interruptorPanel(html: string): string[] {
  return [...html.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>([\s\S]*?)<\/button>/g)]
    .map((m) => `${texto(m[2])}:${m[1]}`)
    .filter((x) => /^(Mensual|Anual)/.test(x));
}

function suscripcion(chosenInterval: "month" | "year", yearlyAvanzado: number | null = 310800, locale: "es" | "en" = "es") {
  return renderToStaticMarkup(
    createElement(BillingScreen, {
      locale,
      dict: getBarberDict(locale),
      canManage: true,
      plans: [
        tarjetaDTO("BASICO", "Básico", 19900, 190800),
        tarjetaDTO("AVANZADO", "Avanzado", 32900, yearlyAvanzado),
        tarjetaDTO("PROFESIONAL", "Profesional", 74900, 718800),
      ],
      gate: {
        planId: "BASICO", planName: "Básico", subscriptionStatus: "pending_payment", subscriptionActive: false,
        limits: { barbers: { max: 5, used: 1, overLimit: false }, branches: { max: 1, used: 1, overLimit: false } },
      },
      summary: { configured: true, stripeError: null, subscription: null, invoices: [], failedAttempts: [] },
      checkout: { result: null, sessionId: null },
      chosenPlanId: "AVANZADO",
      chosenInterval,
      support: { path: "/barber/soporte", whatsappUrl: "https://wa.me/0", whatsappNumber: "+52 000" },
      firstContract: true,
    } as any),
  );
}

test("Suscripción con ?ciclo=anual: el plan elegido se ofrece en anual con IVA y el interruptor arranca en Anual", () => {
  const html = texto(suscripcion("year"));
  assert.match(html, /Elegiste el plan Avanzado con pago anual/);
  assert.match(html, /\$3,108 \+ IVA al año \(\$3,605\.28 con IVA\), 21 % menos que pagar mes a mes/);
  assert.match(html, /Contratar Avanzado anual/);
  // Las tarjetas de abajo, ya en Anual.
  assert.match(suscripcion("year"), /aria-pressed="true"[^>]*>Anual/);
  assert.match(texto(suscripcion("year", 310800, "en")), /Get Avanzado yearly/);
  // Precios redondos (24-nov): en Anual las tarjetas del panel dicen 20 / 21 / 20 % y nada de «.00».
  const tarjetasPanel = texto(suscripcion("year"));
  assert.deepEqual(
    [...tarjetasPanel.matchAll(/Ahorras (\$[\d,.]+) \((\d+) %\) contra 12 meses/g)].map((m) => `${m[1]} ${m[2]}`),
    ["$480 20", "$840 21", "$1,800 20"],
  );
  assert.match(tarjetasPanel, /≈ \$159 al mes \+ IVA[\s\S]*≈ \$259 al mes \+ IVA[\s\S]*≈ \$599 al mes \+ IVA/);
  assert.match(tarjetasPanel, /Ahorra hasta 21 %/);
  assert.doesNotMatch(tarjetasPanel, /\.00\b/);
});

test("idea 3: ?ciclo=anual con un plan elegido SIN anual — la alerta ofrece mensual y las tarjetas también arrancan en Mensual", () => {
  // Avanzado sin anual; Básico y Profesional sí lo tienen (el interruptor existe).
  const html = suscripcion("year", null);
  assert.match(texto(html), /Contratar Avanzado(?! anual)/);
  // Sin Avanzado, los que tienen anual ahorran 20 % parejo: «Ahorra 20 %», sin «hasta».
  assert.deepEqual(interruptorPanel(html), ["Mensual:true", "Anual Ahorra 20 %:false"]);
  // Con anual en el plan elegido, las dos cosas en Anual.
  assert.deepEqual(interruptorPanel(suscripcion("year")), ["Mensual:false", "Anual Ahorra hasta 21 %:true"]);
});

test("Suscripción sin ciclo, con ciclo desconocido o con un plan sin anual: mensual, como siempre", () => {
  for (const html of [texto(suscripcion("month")), texto(suscripcion("year", null))]) {
    assert.match(html, /Elegiste el plan Avanzado(?! con pago anual)/);
    assert.match(html, /\$329 \+ IVA al mes \(\$381\.64 con IVA\)/);
    assert.match(html, /Contratar Avanzado(?! anual)/);
  }
  assert.doesNotMatch(texto(suscripcion("month")), /con pago anual/);
});
