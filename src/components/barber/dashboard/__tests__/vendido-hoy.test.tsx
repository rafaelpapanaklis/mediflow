/* ═══════════════════════════════════════════════════════════════════════
   Inicio → «Vendido hoy» (ws6-t5 · anexo, decisión de Rafael 28-nov-2026:
   «que "hoy" no traiga gastos, solo lo generado/vendido»).

     npx tsx --tsconfig tsconfig.test.json --test \
       src/components/barber/dashboard/__tests__/vendido-hoy.test.tsx

   La captura de t1 (inicio-1440.png): sin una sola venta, la tarjeta abría en
   «−$150.00 · Te queda hoy» por el sueldo prorrateado del día. Ahora:
     · el número grande es lo VENDIDO hoy (ingresos sin propinas);
     · no hay renglón de gastos, ni de comisiones y sueldos, ni «Te queda»;
     · las propinas siguen aparte, como antes;
     · Reportes (CashFlowCard) NO cambia: su cuenta sigue restando costos.
   ═══════════════════════════════════════════════════════════════════════ */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { getBarberT } from "@/i18n/dictionaries/barber";
import type { InicioMoney } from "@/lib/barber/stats";

const M = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const originalLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request.endsWith(".css")) return {};
  return originalLoad.call(this, request, ...rest);
};
after(() => {
  M._load = originalLoad;
});

function pinta(m: InicioMoney, locale: "es" | "en" = "es"): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { VendidoHoyCard } = require("../vendido-hoy-card") as typeof import("../vendido-hoy-card");
  return renderToStaticMarkup(createElement(VendidoHoyCard, { m, t: getBarberT(locale) }));
}
const texto = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

// El caso de la captura: día sin ventas, con sueldo prorrateado y un gasto.
const SIN_VENTAS: InicioMoney = {
  income: 0,
  tips: 0,
  expenses: 30,
  expensesCount: 1,
  expensesCash: 30,
  barberCost: 150,
  payouts: 0,
  profit: -180,
};

test("día sin ventas: $0.00 «Vendido hoy», nunca −$150 ni −$180", () => {
  const t = texto(pinta(SIN_VENTAS));
  assert.match(t, /Vendido hoy/);
  assert.match(t, /\$0 \.00/);
  assert.doesNotMatch(t, /−/, "nada en negativo");
  assert.doesNotMatch(t, /Te queda hoy/);
  assert.doesNotMatch(t, /Gastos de hoy/);
  assert.doesNotMatch(t, /Comisiones y sueldos de hoy/);
  assert.doesNotMatch(t, /150|180/);
});

test("día con ventas: el número grande es lo vendido (sin propinas) y las propinas van aparte", () => {
  const html = pinta({ ...SIN_VENTAS, income: 1600, tips: 120, profit: 420 });
  const grande = /data-vendido-hoy[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
  assert.equal(texto(grande).trim(), "$1,600 .00");
  assert.match(texto(html), /Propinas: \$120\.00, son de los barberos/);
  assert.doesNotMatch(texto(html), /420/);
});

test("en inglés también dice lo que es", () => {
  const t = texto(pinta({ ...SIN_VENTAS, income: 250 }, "en"));
  assert.match(t, /Sold today/);
  assert.doesNotMatch(t, /You keep today/);
});

test("lectura caída: «—» y el aviso, como antes", () => {
  const t = texto(pinta({ unavailable: true, income: null, tips: null, expenses: null, expensesCount: null, expensesCash: null, barberCost: null, payouts: null, profit: null }));
  assert.match(t, /—/);
  assert.match(t, /No se pudo leer el dinero de hoy/);
});

test("Inicio usa la tarjeta nueva y Reportes sigue con su cuenta completa (no cambia)", () => {
  const dir = path.join(__dirname, "..");
  const inicio = readFileSync(path.join(dir, "inicio-view.tsx"), "utf8");
  assert.match(inicio, /<VendidoHoyCard m=\{m\} t=\{t\} \/>/);
  assert.doesNotMatch(inicio, /data-te-queda-hoy/);
  assert.doesNotMatch(inicio, /money\.barberCost/);
  const reportes = readFileSync(path.join(dir, "cash-flow-card.tsx"), "utf8");
  assert.match(reportes, /k\("profit"\)/, "Reportes conserva «Te queda»");
});
