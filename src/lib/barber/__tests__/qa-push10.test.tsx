// Arreglos de la QA en vivo de push10 (ws6-t6, 28-nov-2026), sin base.
//
//   F1 · leerPeticionSlots / qsGrupo: el modo del grupo va en `grupo` y la
//        forma vieja (`modo=juntos`) se sigue entendiendo.
//   f1 · «1 tickets» en Reportes → Ingresos por método: plural en es y en.
//   f3 · «Eliminar barbero» que no se puede (falta el SQL o el permiso): sin
//        «escribe eliminar» ni botón final, como «Eliminar cuenta».
//
//   npx tsx --tsconfig tsconfig.test.json --test src/lib/barber/__tests__/qa-push10.test.tsx
import Module from "node:module";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { leerPeticionSlots, qsGrupo } from "../grupo-core";

const win = new Window({ url: "http://localhost/barber/barberos" });
const g = globalThis as unknown as Record<string, unknown>;
for (const k of ["window", "document", "navigator", "HTMLElement", "Node", "Event", "KeyboardEvent", "MouseEvent", "PointerEvent", "getComputedStyle"]) {
  Object.defineProperty(g, k, { value: (win as unknown as Record<string, unknown>)[k], configurable: true, writable: true });
}
g.IS_REACT_ACT_ENVIRONMENT = true;

const M = Module as unknown as { _load: (r: string, p: unknown, m: boolean) => unknown };
const cargar = M._load;
M._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.endsWith(".css")) {
    const proxy = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? k : undefined) });
    return { __esModule: true, default: proxy };
  }
  if (request === "next/link") {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const React = require("react");
    return { __esModule: true, default: (p: Record<string, unknown>) => React.createElement("a", { href: p.href }, p.children) };
  }
  return cargar.call(this, request, parent, isMain);
};
after(async () => {
  await win.happyDOM.close();
});

// ── F1 ─────────────────────────────────────────────────────────────────

const q = (s: string) => new URLSearchParams(s);

test("F1 · la página manda el grupo en `grupo`, nunca en `modo`", () => {
  assert.deepEqual(qsGrupo(true, 3, "juntos"), { personas: "3", grupo: "juntos" });
  assert.deepEqual(qsGrupo(true, 2, "seguidas"), { personas: "2", grupo: "seguidas" });
  assert.deepEqual(qsGrupo(false, 2, "juntos"), {}, "sin grupo, nada");
  // Lo que arma la página: el grupo ya no pisa el «dias».
  const qs = new URLSearchParams({ modo: "dias", dias: "28", ...qsGrupo(true, 2, "juntos") });
  assert.equal(qs.get("modo"), "dias");
});

test("F1 · leerPeticionSlots: forma nueva", () => {
  assert.deepEqual(leerPeticionSlots(q("modo=dias&dias=28&personas=2&grupo=juntos")), { pide: "dias", grupo: "juntos" });
  assert.deepEqual(leerPeticionSlots(q("modo=horas&fecha=2026-12-01&grupo=seguidas")), { pide: "horas", grupo: "seguidas" });
  assert.deepEqual(leerPeticionSlots(q("modo=dias&dias=28")), { pide: "dias", grupo: null });
  assert.deepEqual(leerPeticionSlots(q("fecha=2026-12-01")), { pide: "horas", grupo: null }, "sin modo con fecha: horas, como siempre");
  assert.deepEqual(leerPeticionSlots(q("modo=dias&grupo=raro")), { pide: "dias", grupo: null }, "grupo raro: una persona");
});

test("F1 · leerPeticionSlots: la forma vieja (página o caché de antes) se entiende", () => {
  // La petición EXACTA que mandaba la página rota.
  assert.deepEqual(leerPeticionSlots(q("modo=juntos&servicios=a&barbero=any&dias=28&personas=2")), { pide: "dias", grupo: "juntos" });
  assert.deepEqual(leerPeticionSlots(q("modo=seguidas&desde=2026-12-01&personas=3")), { pide: "dias", grupo: "seguidas" });
  assert.deepEqual(leerPeticionSlots(q("modo=seguidas&fecha=2026-12-01&personas=3")), { pide: "horas", grupo: "seguidas" });
  // Sin fecha ni días: horas sin fecha → la ruta da 400, no 500.
  assert.deepEqual(leerPeticionSlots(q("modo=juntos&personas=2")), { pide: "horas", grupo: "juntos" });
  // `grupo` manda sobre un `modo` viejo.
  assert.deepEqual(leerPeticionSlots(q("modo=juntos&grupo=seguidas&dias=7")), { pide: "dias", grupo: "seguidas" });
});

// ── f1 ─────────────────────────────────────────────────────────────────

test("f1 · Ingresos por método: «1 ticket», «2 tickets» y «0 tickets» (es y en)", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement } = await import("react");
  const { getBarberT } = await import("@/i18n/dictionaries/barber");
  const { CashFlowCard } = await import("@/components/barber/dashboard/cash-flow-card");
  // Lo real: dineroDe arma «por método» con los tickets (1 en efectivo, 2 con tarjeta, 0 el resto).
  const { cajaResumen } = await import("@/lib/barber/caja-resumen");
  const { dineroDe, pagosPartidos } = await import("@/lib/barber/caja-dinero");
  const tickets = [
    { paymentMethod: "CASH", subtotal: 100, tip: 0, total: 100, cancelled: false, kind: "sale", barberId: "b", barberName: "B" },
    { paymentMethod: "CARD", subtotal: 100, tip: 0, total: 100, cancelled: false, kind: "sale", barberId: "b", barberName: "B" },
    { paymentMethod: "CARD", subtotal: 100, tip: 0, total: 100, cancelled: false, kind: "sale", barberId: "b", barberName: "B" },
  ];
  const resumen = cajaResumen({ openingAmount: 0, tickets: tickets as never, movements: [] });
  const current = dineroDe(resumen, new Map(), null, false, pagosPartidos([]));
  for (const [locale, uno, varios, cero] of [["es", "1 ticket", "2 tickets", "0 tickets"], ["en", "1 ticket", "2 tickets", "0 tickets"]] as const) {
    const T = getBarberT(locale);
    const html = renderToStaticMarkup(
      createElement(CashFlowCard, {
        cf: { current, previous: { income: 0, expenses: 0, payouts: 0, profit: null }, vsPrevProfitPct: null, vsPrevExpensesPct: null, barberFiltered: false } as never,
        locale,
        csvHref: "/x.csv",
        t: (key: string, vars?: Record<string, string | number>) => T(`barber.reportes.${key}`, vars),
        categoryLabels: {},
      }),
    );
    const metas = Array.from(html.matchAll(/class="bdash-bar__meta"><span>([^<]*)<\/span>/g)).map((m) => m[1].trim());
    assert.ok(metas.includes(uno), `${locale}: ${metas.join(" | ")}`);
    assert.ok(metas.includes(varios), `${locale}: ${metas.join(" | ")}`);
    assert.ok(metas.includes(cero), `${locale}: ${metas.join(" | ")}`);
    assert.doesNotMatch(html, /\b1 tickets\b/);
  }
});

// ── f3 ─────────────────────────────────────────────────────────────────

let React: typeof import("react");
let createRoot: typeof import("react-dom/client")["createRoot"];
let EliminarBarberoDialog: typeof import("@/components/barber/team/eliminar-barbero-dialog")["EliminarBarberoDialog"];
let impacto: Record<string, unknown> = {};

before(async () => {
  g.fetch = () =>
    Promise.resolve(new Response(JSON.stringify({ impacto }), { status: 200, headers: { "content-type": "application/json" } }));
  React = await import("react");
  ({ createRoot } = await import("react-dom/client"));
  ({ EliminarBarberoDialog } = await import("@/components/barber/team/eliminar-barbero-dialog"));
});

const base = {
  barber: { id: "b1", name: "PRUEBA T1 Barbero", isActive: true },
  citasProximas: 0, citasPasadas: 2, clientes: 0, ventas: 2, comisiones: 2, comisionPendiente: 100, sueldos: 0, pagosCaja: 0,
  costoFijo: false, sqlListo: false, necesitaSql: false, requierePermisoComisiones: true, puedeComisiones: true, accesos: [],
};

async function dialogo(imp: Record<string, unknown>) {
  impacto = imp;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await React.act(async () => {
    root.render(
      React.createElement(EliminarBarberoDialog, {
        barberId: "b1",
        barberName: "PRUEBA T1 Barbero",
        t: (k: string) => k,
        onClose: () => undefined,
        onDeleted: () => undefined,
      }),
    );
  });
  for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  return { host, root };
}

test("f3 · con dinero y sin el SQL: dice que no se puede y NO pide «eliminar» ni enseña el botón final", async () => {
  const { host, root } = await dialogo({ ...base, necesitaSql: true });
  try {
    assert.ok(host.querySelector('[data-prueba="falta-sql"]'), "el aviso sigue");
    assert.ok(!host.querySelector('[data-prueba="escribe-eliminar"]'), "sin «escribe eliminar»");
    assert.ok(!host.querySelector("input"));
    assert.ok(!host.querySelector('[data-accion="eliminar-barbero-final"]'), "sin el botón rojo");
    assert.match(host.textContent ?? "", /common\.cancel/, "Cancelar sigue");
    assert.ok(host.querySelector('[data-prueba="conteos"]'), "los conteos se siguen viendo");
  } finally {
    await React.act(async () => root.unmount());
  }
});

test("f3 · sin el permiso de comisiones: lo mismo", async () => {
  const { host, root } = await dialogo({ ...base, sqlListo: true, puedeComisiones: false });
  try {
    assert.ok(host.querySelector('[data-prueba="falta-permiso"]'));
    assert.ok(!host.querySelector("input"));
    assert.ok(!host.querySelector('[data-accion="eliminar-barbero-final"]'));
  } finally {
    await React.act(async () => root.unmount());
  }
});

test("f3 · cuando sí se puede: el campo y el botón siguen, apagado hasta escribir «eliminar»", async () => {
  const { host, root } = await dialogo({ ...base, sqlListo: true });
  try {
    assert.ok(host.querySelector('[data-prueba="escribe-eliminar"] input'));
    const btn = host.querySelector('[data-accion="eliminar-barbero-final"]') as unknown as { disabled: boolean } | null;
    assert.ok(btn);
    assert.equal(btn!.disabled, true);
  } finally {
    await React.act(async () => root.unmount());
  }
});
