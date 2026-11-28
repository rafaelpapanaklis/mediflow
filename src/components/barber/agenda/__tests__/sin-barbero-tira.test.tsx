// La tira «Sin barbero» de la Agenda (ws6-t1): una cita cuyo barbero se
// eliminó SE VE en la vista de día y se puede abrir para reasignarla.
//
//   npx tsx --tsconfig tsconfig.test.json --test src/components/barber/agenda/__tests__/sin-barbero-tira.test.tsx
import Module from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

// Los *.module.css no existen fuera del bundler: cada clase = su nombre.
const M = Module as unknown as { _load: (r: string, p: unknown, m: boolean) => unknown };
const cargar = M._load;
M._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.endsWith(".module.css")) {
    const proxy = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? k : undefined) });
    return { __esModule: true, default: proxy };
  }
  return cargar.call(this, request, parent, isMain);
};

const dict = {
  barber: {
    agenda: {
      card: { noClient: "Sin cliente" },
      state: {
        sinBarbero: {
          title: { one: "{count} cita sin barbero este día", other: "{count} citas sin barbero este día" },
          hint: "Su barbero se eliminó.",
          open: "Asignar barbero a la cita de las {time} · {client}",
        },
      },
    },
  },
};

test("pinta cada cita sin barbero como un botón con hora y cliente; sin citas no pinta nada", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const React = await import("react");
  const { makeBarberT } = await import("@/lib/barber/i18n");
  const { SinBarberoTira } = await import("../sin-barbero-tira");
  const { citasSinBarbero } = await import("../sin-barbero");
  const t = makeBarberT(dict);
  const base = {
    clientId: null, clientPhone: null, barberName: null, endAt: "2026-12-01T18:30:00.000Z", source: "PANEL",
    depositAmount: null, depositStatus: null, notes: null, services: [],
  };
  const citas = citasSinBarbero(
    [
      { ...base, id: "c1", clientName: "Pepe Pérez", barberId: null, startAt: "2026-12-01T18:00:00.000Z", status: "CONFIRMED" },
      { ...base, id: "c2", clientName: "Con Lalo", barberId: "lalo", startAt: "2026-12-01T17:00:00.000Z", status: "CONFIRMED" },
    ] as never[],
    null,
  );
  const html = renderToStaticMarkup(
    React.createElement(SinBarberoTira, { citas, timezone: "America/Mexico_City", t, onOpen: () => undefined }),
  );
  assert.match(html, /1 cita sin barbero este día/);
  assert.match(html, /Pepe Pérez/);
  assert.match(html, /data-cita="c1"/);
  assert.match(html, /12:00/, "la hora en la zona de la barbería");
  assert.doesNotMatch(html, /Con Lalo/, "la que sí tiene barbero va en su columna");

  const vacio = renderToStaticMarkup(
    React.createElement(SinBarberoTira, { citas: [], timezone: "America/Mexico_City", t, onOpen: () => undefined }),
  );
  assert.equal(vacio, "");
});
