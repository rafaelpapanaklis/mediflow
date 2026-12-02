// Pruebas PURAS del alta automática y del aviso de plantillas (ws6-t5).
//   npx tsx --test src/lib/barber/__tests__/wa-plantillas-auto.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  autoRunDue,
  barberTemplateAlerts,
  mergeStoredStatuses,
  optionalKindsWanted,
  orderShopsForCron,
  portalCodeTemplateApproved,
  readStoredStatuses,
  renderBarberTemplateAlerts,
  sameStoredStatuses,
  templateKnownUnsendable,
  BARBER_WA_AUTO_THROTTLE_MS,
  type BarberTemplateAlert,
} from "../wa-plantillas-auto-core";
import { BARBER_WA_RETIRED_TEMPLATES, BARBER_WA_TEMPLATES } from "../whatsapp-core";
import { getBarberT } from "@/i18n/dictionaries/barber";

const renderBarberTemplateAlertsForTest = (locale: string, alerts: BarberTemplateAlert[]) =>
  renderBarberTemplateAlerts(alerts, getBarberT(locale));

const OPCIONALES = BARBER_WA_TEMPLATES.filter((t) => t.optional);

test("de promoción: NADA si la barbería no la pidió (lo conservador)", () => {
  assert.deepEqual(
    optionalKindsWanted({ catalog: BARBER_WA_TEMPLATES, marketingWanted: false, autoOn: null, missing: [] }),
    [],
  );
  // Que existan automáticos apagados tampoco cuenta.
  assert.deepEqual(
    optionalKindsWanted({
      catalog: BARBER_WA_TEMPLATES,
      marketingWanted: false,
      autoOn: { review: false, rebook: false, birthday: false },
      missing: [],
    }),
    [],
  );
});

test("de promoción: la casilla marcada alguna vez trae todas las opcionales", () => {
  const kinds = optionalKindsWanted({ catalog: BARBER_WA_TEMPLATES, marketingWanted: true, autoOn: null, missing: [] });
  assert.deepEqual(new Set(kinds), new Set(OPCIONALES.map((t) => t.kind)));
});

test("de promoción: un automático encendido trae SOLO su plantilla", () => {
  assert.deepEqual(
    optionalKindsWanted({
      catalog: BARBER_WA_TEMPLATES,
      marketingWanted: false,
      autoOn: { review: true, rebook: false, birthday: false },
      missing: [],
    }),
    ["autoReview"],
  );
  assert.deepEqual(
    new Set(
      optionalKindsWanted({
        catalog: BARBER_WA_TEMPLATES,
        marketingWanted: false,
        autoOn: { review: false, rebook: true, birthday: true },
        missing: [],
      }),
    ),
    new Set(["autoRebook", "birthday"]),
  );
});

test("de promoción: una que falló con #132001 al mandarse entra (la barbería la usa)", () => {
  assert.deepEqual(
    optionalKindsWanted({ catalog: BARBER_WA_TEMPLATES, marketingWanted: false, autoOn: null, missing: ["dc_barber_te_extranamos"] }),
    ["winback"],
  );
  // Una NO opcional anotada no cambia nada aquí (esas entran siempre).
  assert.deepEqual(
    optionalKindsWanted({ catalog: BARBER_WA_TEMPLATES, marketingWanted: false, autoOn: null, missing: ["dc_barber_codigo_acceso"] }),
    [],
  );
});

test("tope: una pasada por hora", () => {
  const now = new Date("2026-11-30T10:00:00Z");
  assert.equal(autoRunDue(null, now), true);
  assert.equal(autoRunDue(new Date(now.getTime() - BARBER_WA_AUTO_THROTTLE_MS + 1000), now), false);
  assert.equal(autoRunDue(new Date(now.getTime() - BARBER_WA_AUTO_THROTTLE_MS), now), true);
});

test("cron: primero las anotadas por #132001, luego nunca vistas, luego la pasada más vieja", () => {
  const d = (h: number) => new Date(Date.UTC(2026, 10, 29, h));
  const order = orderShopsForCron([
    { id: "a", lastRunAt: d(5), missingCount: 0 },
    { id: "b", lastRunAt: d(1), missingCount: 0 },
    { id: "c", lastRunAt: null, missingCount: 0 },
    { id: "d", lastRunAt: d(9), missingCount: 2 },
  ]).map((s) => s.id);
  assert.deepEqual(order, ["d", "c", "b", "a"]);
});

test("aviso: uno por plantilla con estado malo; nada con aprobadas, en revisión o faltantes", () => {
  const alerts = barberTemplateAlerts({
    catalog: BARBER_WA_TEMPLATES,
    statuses: {
      dc_barber_codigo_acceso: { status: "REJECTED", reason: "INVALID_FORMAT", at: "2026-11-29T10:00:00.000Z" },
      dc_barber_recordatorio_cita: { status: "APPROVED" },
      dc_barber_reserva_confirmada: { status: "PENDING" },
      dc_barber_turno_fila: { status: "PAUSED" },
      dc_barber_cumpleanos: { status: "MISSING" },
      otra_que_no_es_nuestra: { status: "REJECTED" },
    },
    dismissed: {},
  });
  const byName = Object.fromEntries(alerts.map((a) => [a.name, a]));
  assert.equal(alerts.length, 2, JSON.stringify(alerts));
  assert.equal(byName.dc_barber_turno_fila.status, "PAUSED");
  assert.equal(byName.dc_barber_codigo_acceso.kind, "portalCode");
  assert.equal(byName.dc_barber_codigo_acceso.id, "dc_barber_codigo_acceso:REJECTED");
  assert.equal(byName.dc_barber_codigo_acceso.reason, "INVALID_FORMAT");
  assert.ok(!byName.otra_que_no_es_nuestra, "solo las del catálogo");
});

test("ws6-t2 (1-dic): la RETIRADA rechazada en Meta no avisa, aunque alguien la vuelva a pasar en el catálogo", () => {
  const statuses = {
    dc_barber_acceso_cuenta: { status: "REJECTED", reason: "INCORRECT_CATEGORY" },
    dc_barber_cuenta_liga: { status: "REJECTED", reason: "INCORRECT_CATEGORY" },
  };
  const alerts = barberTemplateAlerts({
    catalog: [...BARBER_WA_TEMPLATES, ...BARBER_WA_RETIRED_TEMPLATES],
    statuses,
    dismissed: {},
  });
  // Contraprueba: la nueva, con el MISMO rechazo, sí avisa.
  assert.deepEqual(alerts.map((a) => a.name), ["dc_barber_cuenta_liga"]);
});

test("ws6-t2 (1-dic): el código solo se promete con su plantilla APROBADA y sin un «no existe» pendiente", () => {
  const C = "dc_barber_codigo_acceso";
  const con = (status: string) => portalCodeTemplateApproved({ statuses: { [C]: { status } }, missing: {} });
  assert.equal(con("APPROVED"), true);
  for (const s of ["PENDING", "REJECTED", "PAUSED", "DISABLED", "MISSING", ""]) assert.equal(con(s), false, s);
  assert.equal(portalCodeTemplateApproved({ statuses: {}, missing: {} }), false, "sin nada guardado no se promete");
  assert.equal(
    portalCodeTemplateApproved({ statuses: { [C]: { status: "APPROVED" } }, missing: { [C]: "2026-12-01T00:00:00Z" } }),
    false,
    "Meta dijo #132001",
  );
  assert.equal(
    portalCodeTemplateApproved({ statuses: { [C]: { status: "APPROVED" } }, missing: { otra: "x" } }),
    true,
  );
});

test("aviso cerrado: no vuelve con el MISMO estado, sí con otro", () => {
  const statuses = { dc_barber_codigo_acceso: { status: "PAUSED" } };
  assert.equal(
    barberTemplateAlerts({ catalog: BARBER_WA_TEMPLATES, statuses, dismissed: { dc_barber_codigo_acceso: "PAUSED" } }).length,
    0,
  );
  const otra = barberTemplateAlerts({
    catalog: BARBER_WA_TEMPLATES,
    statuses: { dc_barber_codigo_acceso: { status: "DISABLED" } },
    dismissed: { dc_barber_codigo_acceso: "PAUSED" },
  });
  assert.equal(otra.length, 1);
  assert.equal(otra[0].status, "DISABLED");
});

test("estado guardado: «desde cuándo» no se mueve si el estado no cambia", () => {
  const t0 = new Date("2026-11-28T10:00:00Z");
  const t1 = new Date("2026-11-29T10:00:00Z");
  const a = mergeStoredStatuses({}, t0, [{ name: "x", status: "rejected", reason: "SCAM" }]);
  assert.equal(a.x.status, "REJECTED");
  assert.equal(a.x.at, t0.toISOString());
  const b = mergeStoredStatuses(a, t1, [{ name: "x", status: "REJECTED", reason: "SCAM" }]);
  assert.equal(b.x.at, t0.toISOString());
  const c = mergeStoredStatuses(b, t1, [{ name: "x", status: "APPROVED" }]);
  assert.equal(c.x.at, t1.toISOString());
});

test("estado guardado: lo raro se descarta, nunca lanza", () => {
  assert.deepEqual(readStoredStatuses(null), {});
  assert.deepEqual(readStoredStatuses([1, 2]), {});
  assert.deepEqual(readStoredStatuses({ a: 3, b: { status: 4 }, c: { status: "paused" } }), {
    c: { status: "PAUSED", reason: null, at: null },
  });
});

test("textos: es y en para cada plantilla del catálogo; una desconocida cae al genérico con su nombre", () => {
  for (const locale of ["es", "en"]) {
    const rendered = renderBarberTemplateAlertsForTest(
      locale,
      BARBER_WA_TEMPLATES.flatMap((tpl) =>
        (["REJECTED", "PAUSED", "DISABLED"] as const).map((status) => ({
          id: `${tpl.name}:${status}`,
          name: tpl.name,
          kind: tpl.kind,
          status,
          reason: status === "REJECTED" ? "INVALID_FORMAT" : null,
          since: null,
        })),
      ),
    );
    for (const r of rendered) {
      for (const field of [r.title, r.impact, r.action, r.template]) {
        assert.ok(field && !field.startsWith("barber."), `${locale} ${r.id}: llave cruda «${field}»`);
      }
      if (r.status === "REJECTED") assert.ok(r.reason && !r.reason.startsWith("barber."), `${locale}: motivo`);
    }
    const portal = rendered.find((r) => r.id === "dc_barber_codigo_acceso:REJECTED")!;
    assert.match(portal.impact, locale === "es" ? /Mi cuenta/ : /My account/);

    const [nueva] = renderBarberTemplateAlertsForTest(locale, [
      { id: "dc_barber_acceso_cuenta:PAUSED", name: "dc_barber_acceso_cuenta", kind: "algoNuevo" as never, status: "PAUSED", reason: null, since: null },
    ]);
    assert.ok(nueva.title.includes("dc_barber_acceso_cuenta"), nueva.title);
    assert.ok(!nueva.impact.startsWith("barber."), nueva.impact);
  }
});

test("se guarda la categoría de Meta: si la cambia, cuenta como cambio; sin dato, queda como antes", () => {
  const t0 = new Date("2026-12-01T10:00:00Z");
  const util = mergeStoredStatuses({}, t0, [{ name: "x", status: "APPROVED", metaCategory: "UTILITY" }]);
  assert.equal(util.x.category, "UTILITY");
  const mkt = mergeStoredStatuses(util, t0, [{ name: "x", status: "APPROVED", metaCategory: "marketing" }]);
  assert.equal(mkt.x.category, "MARKETING");
  assert.equal(sameStoredStatuses(util, mkt), false, "se escribe");
  assert.deepEqual(readStoredStatuses(JSON.parse(JSON.stringify(mkt))), mkt, "ida y vuelta");
  const sin = mergeStoredStatuses({}, t0, [{ name: "x", status: "APPROVED" }]);
  assert.ok(!("category" in sin.x));
  assert.equal(sameStoredStatuses(sin, mergeStoredStatuses(sin, t0, [{ name: "x", status: "APPROVED" }])), true);
});

test("¿se sabe que no va a salir? solo con dato: sin nada guardado no se frena", () => {
  const n = "dc_barber_cuenta_liga";
  const con = (status: string) => ({ statuses: { [n]: { status } }, missing: {} });
  assert.equal(templateKnownUnsendable({ statuses: {}, missing: {} }, n), false);
  assert.equal(templateKnownUnsendable(con("APPROVED"), n), false);
  for (const s of ["PENDING", "REJECTED", "MISSING", "PAUSED"]) assert.equal(templateKnownUnsendable(con(s), n), true, s);
  assert.equal(templateKnownUnsendable({ ...con("APPROVED"), missing: { [n]: "2026-12-01" } }, n), true, "#132001 pendiente");
});
