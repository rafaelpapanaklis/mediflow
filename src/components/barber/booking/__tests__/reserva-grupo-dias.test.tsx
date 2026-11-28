// La reserva pública para 2 o más personas encuentra días (QA push10 F1,
// ws6-t6, 28-nov-2026). Monta el embudo REAL en un DOM (happy-dom) con un
// `fetch` de mentira que contesta como la ruta de horarios:
//   · `modo=dias` → días; con `fecha` → horas; lo demás → 400 «Fecha inválida».
// Antes el grupo mandaba `modo=juntos` y pisaba el `modo=dias`: 400 y «No hay
// lugares libres en las próximas semanas» para todo grupo.
//
//   npx tsx --tsconfig tsconfig.test.json --test src/components/barber/booking/__tests__/reserva-grupo-dias.test.tsx
import Module from "node:module";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";

const win = new Window({ url: "http://localhost/b/prueba/reservar" });
const g = globalThis as unknown as Record<string, unknown>;
for (const k of ["window", "document", "navigator", "HTMLElement", "Node", "Event", "KeyboardEvent", "MouseEvent", "PointerEvent", "getComputedStyle"]) {
  Object.defineProperty(g, k, { value: (win as unknown as Record<string, unknown>)[k], configurable: true, writable: true });
}
g.IS_REACT_ACT_ENVIRONMENT = true;
(win as unknown as { HTMLElement: { prototype: Record<string, unknown> } }).HTMLElement.prototype.scrollIntoView = () => undefined;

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
  if (request === "next/script") return { __esModule: true, default: () => null };
  return cargar.call(this, request, parent, isMain);
};

const DIAS = ["2026-12-01", "2026-12-02"];
let pedidas: URLSearchParams[] = [];

let React: typeof import("react");
let createRoot: typeof import("react-dom/client")["createRoot"];
let BookingFlow: typeof import("../booking-flow")["BookingFlow"];

before(async () => {
  g.fetch = (input: unknown) => {
    const url = String(input);
    const q = new URL(url, "http://localhost").searchParams;
    if (url.includes("/slots?")) {
      pedidas.push(q);
      const json = (data: unknown, status = 200) =>
        Promise.resolve(new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } }));
      if (q.get("modo") === "dias") return json({ days: DIAS });
      if (q.get("fecha")) return json({ date: q.get("fecha"), slots: [{ time: "10:00", available: 3 }] });
      return json({ error: "Fecha inválida" }, 400);
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  };
  React = await import("react");
  ({ createRoot } = await import("react-dom/client"));
  ({ BookingFlow } = await import("../booking-flow"));
});

after(() => {
  void win.happyDOM.close();
});

const espera = async () => {
  for (let i = 0; i < 6; i++) await React.act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const botones = (host: Element) => Array.from(host.querySelectorAll("button")) as unknown as Array<HTMLButtonElement>;
const clic = async (b: { click: () => void } | undefined, que: string) => {
  assert.ok(b, `falta el botón ${que}`);
  await React.act(async () => b!.click());
  await espera();
};

const barbero = (id: string, name: string) => ({ id, name, nickname: null, photoUrl: null, bio: null, hasSchedule: true });

async function hastaElDia(personas: number, modo: "juntos" | "seguidas" | null) {
  pedidas = [];
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await React.act(async () => {
    root.render(
      React.createElement(BookingFlow, {
        slug: "prueba",
        shop: { id: "s1", name: "Barbería Prueba", slug: "prueba", phone: null, address: null, city: null, state: null, timezone: "America/Mexico_City", locale: "es", logoUrl: null, branchName: null },
        services: [{ id: "svc", name: "Corte", description: null, durationMin: 30, price: 200, category: "Cortes" }],
        barbers: [barbero("b1", "Uno"), barbero("b2", "Dos"), barbero("b3", "Tres")],
        groupEnabled: true,
        contact: { whatsapp: null, phone: null },
        pinnedBarberId: null,
        pinnedServiceId: "svc",
      } as never),
    );
  });
  await espera();
  if (personas > 1) await clic(botones(host).find((b) => b.textContent === String(personas)), String(personas));
  if (modo === "seguidas") await clic(botones(host).find((b) => /Uno tras otro/.test(b.textContent ?? "")), "seguidas");
  await clic(botones(host).find((b) => b.textContent === "Continuar"), "Continuar (servicio)");
  await clic(botones(host).find((b) => b.textContent === "Continuar"), "Continuar (barbero)");
  return { host, root };
}

for (const [personas, modo] of [[1, null], [2, "juntos"], [3, "juntos"], [2, "seguidas"], [3, "seguidas"]] as const) {
  test(`${personas} persona(s)${modo ? ` ${modo}` : ""}: pide los días con modo=dias y los enseña; luego las horas`, async () => {
    const { host, root } = await hastaElDia(personas, modo);
    const dias = pedidas[0];
    assert.ok(dias, "pidió los días");
    assert.equal(dias.get("modo"), "dias", `la petición de días: ${dias.toString()}`);
    assert.equal(dias.get("dias"), "28");
    if (modo) {
      assert.equal(dias.get("personas"), String(personas));
      assert.equal(dias.get("grupo"), modo);
    } else {
      assert.equal(dias.get("personas"), null, "una persona: la petición de siempre");
      assert.equal(dias.get("grupo"), null);
    }
    const botonesDia = host.querySelectorAll(".dcb-day");
    assert.equal(botonesDia.length, DIAS.length, "los días con lugar se ven");
    assert.doesNotMatch(host.textContent ?? "", /No hay lugares libres/);

    await clic(botonesDia[0] as unknown as { click: () => void }, "día");
    const horas = pedidas[pedidas.length - 1];
    assert.equal(horas.get("modo"), "horas");
    assert.equal(horas.get("fecha"), DIAS[0]);
    assert.equal(horas.get("grupo"), modo ?? null);
    assert.ok(host.querySelector(".dcb-time"), "y las horas también");
    await React.act(async () => root.unmount());
    host.remove();
  });
}
