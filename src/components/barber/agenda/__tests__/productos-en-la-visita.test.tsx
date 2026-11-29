// El producto agregado a una visita SE VE en la visita (ws6-t6, 28-nov-2026;
// grave 3 / t1-M2). Monta el detalle REAL de la visita en un DOM (happy-dom)
// con un `fetch` de mentira y comprueba que:
//   · lee los productos del borrador (GET draft-items) y los lista bajo
//     «Servicios y cobro» con «Quitar»;
//   · Total, Por cobrar y «Completar y cobrar» los suman;
//   · «Quitar» manda el DELETE con ese producto y lo resta;
//   · una solicitud web que ya venció dice «Venció sin respuesta» y no ofrece Aceptar.
//
//   npx tsx --tsconfig tsconfig.test.json --test src/components/barber/agenda/__tests__/productos-en-la-visita.test.tsx
import Module from "node:module";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";

// ── DOM y dobles de lo que solo existe dentro de Next ──────────────────
const win = new Window({ url: "http://localhost/barber/agenda" });
const g = globalThis as unknown as Record<string, unknown>;
for (const k of ["window", "document", "navigator", "HTMLElement", "Node", "Event", "KeyboardEvent", "MouseEvent", "PointerEvent", "getComputedStyle"]) {
  Object.defineProperty(g, k, { value: (win as unknown as Record<string, unknown>)[k], configurable: true, writable: true });
}
g.IS_REACT_ACT_ENVIRONMENT = true;

const M = Module as unknown as { _load: (r: string, p: unknown, m: boolean) => unknown };
const cargar = M._load;
M._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.endsWith(".module.css")) {
    const proxy = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? k : undefined) });
    return { __esModule: true, default: proxy };
  }
  if (request === "next/link") {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const React = require("react");
    return { __esModule: true, default: (p: Record<string, unknown>) => React.createElement("a", { href: p.href, className: p.className }, p.children) };
  }
  return cargar.call(this, request, parent, isMain);
};

interface Llamada { url: string; method: string; body: unknown }
let llamadas: Llamada[] = [];
let borrador: Array<{ productId: string; name: string; qty: number; unitPrice: number; stock: number; unavailable: boolean }> = [];

function responder(url: string, init?: { method?: string; body?: string }) {
  const method = (init?.method ?? "GET").toUpperCase();
  const body = init?.body ? JSON.parse(init.body) : null;
  llamadas.push({ url, method, body });
  const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
    Promise.resolve(new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } }));
  if (method === "OPTIONS") return json({}, 204 as number, { allow: "GET, POST, DELETE, PATCH, OPTIONS" }).catch(() => json({}, 200, { allow: "GET, POST, DELETE, PATCH, OPTIONS" }));
  if (url.includes("/draft-items")) {
    if (method === "GET") return json({ ready: true, draftId: "d1", items: borrador });
    if (method === "POST") {
      borrador = [...borrador, { productId: body.productId, name: "Pomada", qty: body.qty ?? 1, unitPrice: 150, stock: 3, unavailable: false }];
      return json({ ready: true, draftId: "d1", items: borrador }, 201);
    }
    if (method === "DELETE") {
      borrador = borrador.filter((i) => i.productId !== body.productId);
      return json({ ready: true, draftId: borrador.length ? "d1" : null, items: borrador });
    }
  }
  if (url.startsWith("/api/barber/products")) {
    return json({
      products: [
        { id: "p2", name: "Pomada", price: 150, stock: 3, isActive: true },
        { id: "p0", name: "Cera agotada", price: 90, stock: 0, isActive: true },
      ],
    });
  }
  return json({}, 404);
}

let React: typeof import("react");
let createRoot: typeof import("react-dom/client")["createRoot"];
let AppointmentDetail: typeof import("../appointment-detail")["AppointmentDetail"];

before(async () => {
  // Response sin status 204 con cuerpo: Node lo rechaza; el OPTIONS contesta 200 con Allow.
  g.fetch = (input: unknown, init?: { method?: string; body?: string }) => {
    const url = typeof input === "string" ? input : String((input as { url?: string }).url ?? input);
    if ((init?.method ?? "").toUpperCase() === "OPTIONS") {
      llamadas.push({ url, method: "OPTIONS", body: null });
      return Promise.resolve(new Response(null, { status: 200, headers: { allow: "GET, POST, DELETE, PATCH, OPTIONS" } }));
    }
    return responder(url, init);
  };
  React = await import("react");
  ({ createRoot } = await import("react-dom/client"));
  ({ AppointmentDetail } = await import("../appointment-detail"));
});

after(() => {
  void win.happyDOM.close();
});

const t = (key: string, vars?: Record<string, string | number>) => (vars ? `${key} ${JSON.stringify(vars)}` : key);

function cita(over: Record<string, unknown> = {}) {
  const start = new Date(Date.now() + 2 * 3600_000);
  return {
    id: "a1",
    barbershopId: "s1",
    clientId: null,
    clientName: "Luis",
    clientPhone: "5512345678",
    barberId: "b1",
    barberName: "Beto",
    startAt: start.toISOString(),
    endAt: new Date(start.getTime() + 30 * 60_000).toISOString(),
    status: "IN_PROGRESS",
    source: "PANEL",
    depositAmount: null,
    depositStatus: null,
    notes: null,
    services: [{ id: "x1", serviceId: "svc", serviceName: "Corte", priceAtBooking: 200, durationMin: 30 }],
    ...over,
  };
}

async function montar(appointment: Record<string, unknown>, sale: Record<string, unknown> | null = null) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await React.act(async () => {
    root.render(
      React.createElement(AppointmentDetail, {
        appointment: appointment as never,
        timezone: "America/Mexico_City",
        branchId: "s1",
        canEdit: true,
        canViewClients: false,
        canCharge: true,
        canAcceptRequests: true,
        onAcceptRequest: () => undefined,
        sale: sale as never,
        t,
        onClose: () => undefined,
        onEdit: () => undefined,
        onChanged: () => undefined,
        onCharge: () => undefined,
      }),
    );
  });
  // Deja correr los fetch del montaje.
  for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  return { host, root };
}

const texto = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ");
const esperar = async () => {
  for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};

test("lista el producto del borrador, lo suma y se quita", async () => {
  llamadas = [];
  borrador = [{ productId: "p1", name: "Cera", qty: 1, unitPrice: 100, stock: 4, unavailable: false }];
  const { host, root } = await montar(cita());

  assert.ok(llamadas.some((l) => l.method === "GET" && l.url.startsWith("/api/barber/appointments/a1/draft-items")), "pide el borrador");
  const linea = host.querySelector('[data-producto-de-la-visita="p1"]');
  assert.ok(linea, "la cera sale bajo «Servicios y cobro»");
  assert.match(texto(linea!), /Cera/);
  assert.match(texto(linea!), /\$100(?:\.00)?(?!\d)/);
  const todo = texto(host);
  assert.match(todo, /barber\.agenda\.cita\.actions\.completeAndCharge \{"amount":"\$300(?:\.00)?"\}/, "el botón cobra servicio + producto");
  assert.ok((todo.match(/\$300(?:\.00)?(?!\d)/g) ?? []).length >= 3, "Total, Por cobrar y el botón dicen $300");

  // Quitar → DELETE con ESE producto, y vuelve a $200.
  const quitar = Array.from(linea!.querySelectorAll("button")).find((b) => texto(b) === "barber.agenda.cita.product.remove");
  assert.ok(quitar, "trae su «Quitar»");
  await React.act(async () => { (quitar as unknown as { click: () => void }).click(); });
  await esperar();
  const del = llamadas.find((l) => l.method === "DELETE");
  assert.ok(del && del.url === "/api/barber/appointments/a1/draft-items");
  assert.deepEqual((del!.body as { productId: string }).productId, "p1");
  assert.equal(host.querySelector('[data-producto-de-la-visita="p1"]'), null);
  assert.match(texto(host), /completeAndCharge \{"amount":"\$200(?:\.00)?"\}/);
  await React.act(async () => root.unmount());
});

test("un producto que ya no se vende se ve pero no suma", async () => {
  borrador = [{ productId: "p9", name: "Gel viejo", qty: 1, unitPrice: 80, stock: 0, unavailable: true }];
  const { host, root } = await montar(cita());
  assert.ok(host.querySelector('[data-producto-de-la-visita="p9"]'));
  assert.match(texto(host), /completeAndCharge \{"amount":"\$200(?:\.00)?"\}/);
  await React.act(async () => root.unmount());
});

test("solicitud web vencida: «Venció sin respuesta» y sin Aceptar", async () => {
  borrador = [];
  const pasada = new Date(Date.now() - 30 * 60_000);
  const { host, root } = await montar(
    cita({ status: "PENDING", source: "PUBLIC", startAt: pasada.toISOString(), endAt: new Date(pasada.getTime() + 30 * 60_000).toISOString() }),
  );
  assert.ok(host.querySelector('[data-solicitud="vencida"]'));
  assert.match(texto(host), /barber\.agenda\.request\.expired/);
  assert.equal(host.querySelector("[data-accept-request]"), null, "ya no se ofrece Aceptar");
  await React.act(async () => root.unmount());

  // La misma solicitud a tiempo sí se acepta.
  const futura = await montar(cita({ status: "PENDING", source: "PUBLIC" }));
  assert.ok(futura.host.querySelector('[data-solicitud="pendiente"]'));
  assert.ok(futura.host.querySelector("[data-accept-request]"));
  await React.act(async () => futura.root.unmount());
});

test("r1 m3 · sin existencias: la línea lo dice y el buscador no deja agregarlo", async () => {
  borrador = [{ productId: "p1", name: "Cera", qty: 2, unitPrice: 100, stock: 1, unavailable: false }];
  const { host, root } = await montar(cita());
  const linea = host.querySelector('[data-producto-de-la-visita="p1"]')!;
  assert.ok(linea.querySelector("[data-sin-existencias]"), "avisa antes de cobrar");
  assert.match(texto(linea), /shortStock \{"stock":1\}/);

  const agregar = Array.from(host.querySelectorAll("button")).find((b) => texto(b).includes("barber.agenda.cita.money.addProduct"));
  assert.ok(agregar);
  await React.act(async () => { (agregar as unknown as { click: () => void }).click(); });
  await esperar();
  const botones = Array.from(host.querySelectorAll("button"));
  const agotada = botones.find((b) => texto(b).includes("Cera agotada")) as unknown as { disabled: boolean } | undefined;
  const pomada = botones.find((b) => texto(b).includes("Pomada")) as unknown as { disabled: boolean } | undefined;
  assert.ok(agotada && pomada);
  assert.equal(agotada!.disabled, true, "con 0 en existencia no se agrega");
  assert.equal(pomada!.disabled, false);
  assert.match(texto(agotada as unknown as Element), /product\.outOfStock/);
  await React.act(async () => root.unmount());
});

// ── QA push10 f2: la visita YA cobrada enseña lo del ticket ─────────────
test("QA push10 f2 · ya cobrada: las líneas y el total del ticket (con producto, descuento y propina), no los de la reserva", async () => {
  llamadas = [];
  borrador = [];
  const venta = {
    saleId: "t1",
    total: 290,
    tip: 20,
    items: [
      { description: "Corte", qty: 1, amount: 200, kind: "service" },
      { description: "Cera", qty: 1, amount: 100, kind: "product" },
      { description: "Descuento", qty: 1, amount: -30, kind: "other" },
    ],
  };
  const { host, root } = await montar(cita({ status: "DONE" }), venta);
  const lineas = Array.from(host.querySelectorAll("[data-linea-del-ticket]")).map((el) => texto(el).trim());
  assert.equal(lineas.length, 4, lineas.join(" | "));
  assert.match(lineas[0], /Corte.*\$200/);
  assert.match(lineas[1], /Cera.*\$100/);
  assert.match(lineas[2], /Descuento.*−\$30/);
  assert.match(lineas[3], /barber\.agenda\.cita\.money\.tip.*\$20/);
  const todo = texto(host);
  assert.match(todo, /barber\.agenda\.detail\.total\s*\$290/, "el Total es lo cobrado");
  assert.match(todo, /paidBanner \{"amount":"\$290(?:\.00)?"\}/, "y coincide con «Ya se cobró»");
  assert.doesNotMatch(todo, /barber\.agenda\.detail\.total\s*\$200/);
  assert.equal(llamadas.filter((l) => l.url.includes("/draft-items")).length, 0, "cobrada: ya no pide la nota");
  await React.act(async () => root.unmount());
});

test("QA push10 f2 · respuesta vieja sin líneas: los servicios de siempre, con el total cobrado", async () => {
  borrador = [];
  const { host, root } = await montar(cita({ status: "DONE" }), { saleId: "t1", total: 270 });
  assert.equal(host.querySelectorAll("[data-linea-del-ticket]").length, 0);
  assert.match(texto(host), /Corte/);
  assert.match(texto(host), /barber\.agenda\.detail\.total\s*\$270/);
  await React.act(async () => root.unmount());
});
