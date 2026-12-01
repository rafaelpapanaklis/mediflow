/**
 * Gráfica «Ingresos y altas» de /admin con TODAS las líneas (ws6-t2, 1-dic-2026).
 *
 *   npx tsx --test src/lib/barber/__tests__/admin-ingresos-todas-lineas.test.ts
 *
 * Fija: las sumas por línea (con los cobros reales de noviembre de 2026), el
 * corte de Mérida (un pago a las 23:30 cae en SU día), una sola base de IVA (lo
 * cobrado), que nada se cuente dos veces y que una fuente caída se pinte «—»,
 * nunca $0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import "@/components/admin/portada/__tests__/_react-global";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  centavosDePesos, serieTodasLineas, seriesTodasLineas,
  type AltaLinea, type CobroLinea, type Medidas,
} from "@/lib/admin/ingresos-todas-lineas";
import {
  BARBERIAS_DE_PRUEBA, altasBarberParaPortada, esBarberiaDePrueba,
  recargasIaBarberParaPortada, suscripcionesBarberParaPortada, type BarberiaParaAlta,
} from "@/lib/barber/admin-ingresos";
import { GraficaNegocio, LeyendaIngresos } from "@/components/admin/portada/grafica-negocio";

const TODO_MEDIDO: Medidas = {
  fuentes: { dental: true, barber: true, iaDental: true, iaBarber: true },
  altas: { dental: true, barber: true },
};
/** 1-dic-2026 a mediodía de Mérida: noviembre ya cerró. */
const AHORA = new Date("2026-12-01T18:00:00.000Z");
/** 30-nov-2026 por la tarde en Mérida: el mes en curso es noviembre. */
const AHORA_NOV = new Date("2026-11-30T23:00:00.000Z");

const t = (iso: string) => new Date(iso);

// ── Los cobros reales de noviembre de 2026 (SELECT de solo lectura, 1-dic) ──
// subscription_invoices `paid`: 10 pagos, $10,598.04 (amount en pesos, lo cobrado).
const DENTAL_NOV: Array<[number, string]> = [
  [499, "2026-11-05T21:08:13Z"], [6236.16, "2026-11-16T18:54:00Z"], [1719, "2026-11-16T22:14:31Z"],
  [149.64, "2026-11-17T17:07:05Z"], [689, "2026-11-20T16:01:38Z"], [419, "2026-11-24T20:43:16Z"],
  [29, "2026-11-25T17:47:09Z"], [29, "2026-11-26T04:38:28Z"], [29, "2026-11-28T23:37:04Z"],
  [799.24, "2026-11-29T02:02:00Z"],
];
// barber_subscription_payments `paid`: Barba Negra $749 (sin IVA, de antes) y Fénix $868.84 (con IVA).
const PAGOS_BARBER = [
  { status: "paid", amountCents: 74900, paidAt: t("2026-11-14T18:00:00Z") },
  // 30-nov 19:35 en Mérida, ya 1-dic en UTC.
  { status: "paid", amountCents: 86884, paidAt: t("2026-12-01T01:35:11Z") },
];
// ai_topups `PAID` de noviembre: $150 y $200 (amount_total de Stripe).
const IA_DENTAL: Array<[number, string]> = [[15000, "2026-11-09T23:28:59Z"], [20000, "2026-11-17T22:37:31Z"]];
// barber_ia_topups `PAID`: Barba Negra, $100 + IVA = $116, 30-nov 20:21 en Mérida.
const IA_BARBER = [{
  status: "PAID", amountCents: 10000, metadata: { ivaPct: 16, ivaModo: "tasa", ivaCents: 1600, totalCents: 11600 },
  paidAt: t("2026-12-01T02:21:36Z"), createdAt: t("2026-12-01T02:17:05Z"),
}];

function cobrosNoviembre(): CobroLinea[] {
  return [
    ...DENTAL_NOV.map(([m, f]) => ({ fuente: "dental" as const, centavos: centavosDePesos(m), cuando: t(f) })),
    ...suscripcionesBarberParaPortada(PAGOS_BARBER).map((c) => ({ fuente: "barber" as const, ...c })),
    ...IA_DENTAL.map(([c, f]) => ({ fuente: "iaDental" as const, centavos: c, cuando: t(f) })),
    ...recargasIaBarberParaPortada(IA_BARBER).map((c) => ({ fuente: "iaBarber" as const, ...c })),
  ];
}

const noviembre = (medidas: Medidas = TODO_MEDIDO) =>
  serieTodasLineas(cobrosNoviembre(), [], medidas, AHORA, "anio").puntos.find((p) => p.clave === "2026-11")!;

test("noviembre por línea: dental $10,598.04 · barber $1,617.84 · Saldo IA $466 · total $12,681.88", () => {
  const p = noviembre();
  assert.equal(p.dental, 10598.04);
  assert.equal(p.barber, 1617.84);
  assert.equal(p.iaDental, 350);
  assert.equal(p.iaBarber, 116);
  assert.equal(p.saldoIa, 466);
  assert.equal(p.total, 12681.88);
});

test("el total del rango es la suma de las líneas, y cada cobro cuenta UNA vez", () => {
  const s = serieTodasLineas(cobrosNoviembre(), [], TODO_MEDIDO, AHORA_NOV, "mes");
  const sumaLineas = (s.totales.dental ?? 0) + (s.totales.barber ?? 0) + (s.totales.saldoIa ?? 0);
  assert.equal(Math.round(s.total * 100), Math.round(sumaLineas * 100));
  assert.equal(s.total, 12681.88);
  assert.equal(s.saldoIaDesglose.dental, 350);
  assert.equal(s.saldoIaDesglose.barber, 116);
  // Por día, la suma de los puntos es el total: nada se pierde ni se repite al repartir.
  const porDias = s.puntos.reduce((a, p) => a + Math.round(p.total * 100), 0);
  assert.equal(porDias, 1268188);
  assert.deepEqual(s.faltan, []);
});

test("corte de Mérida: Fénix (01:35 UTC del 1-dic) y la recarga de Barba Negra caen el 30-nov", () => {
  const s = serieTodasLineas(cobrosNoviembre(), [], TODO_MEDIDO, AHORA_NOV, "mes");
  const d30 = s.puntos.find((p) => p.clave === "2026-11-30")!;
  assert.equal(d30.barber, 868.84);
  assert.equal(d30.saldoIa, 116);
  assert.equal(d30.iaBarber, 116);
  assert.equal(d30.futuro, false);
});

test("corte de Mérida: un pago a las 23:30 cae en SU día, uno a las 00:10 en el siguiente", () => {
  const cobros: CobroLinea[] = [
    { fuente: "dental", centavos: 10000, cuando: t("2026-11-11T05:30:00Z") }, // 10-nov 23:30 Mérida
    { fuente: "barber", centavos: 20000, cuando: t("2026-11-11T06:10:00Z") }, // 11-nov 00:10 Mérida
  ];
  const s = serieTodasLineas(cobros, [], TODO_MEDIDO, AHORA_NOV, "mes");
  assert.equal(s.puntos.find((p) => p.clave === "2026-11-10")!.dental, 100);
  assert.equal(s.puntos.find((p) => p.clave === "2026-11-10")!.barber, 0);
  assert.equal(s.puntos.find((p) => p.clave === "2026-11-11")!.barber, 200);
  // Y en el año, el 31-dic 23:30 de Mérida no se va a enero.
  const a = serieTodasLineas([{ fuente: "iaDental", centavos: 5000, cuando: t("2027-01-01T05:30:00Z") }], [], TODO_MEDIDO, t("2026-12-31T20:00:00Z"), "anio");
  assert.equal(a.puntos.find((p) => p.clave === "2026-12")!.saldoIa, 50);
});

test("IVA en una sola base (lo cobrado): la recarga de barber suma su total, la suscripción no se infla", () => {
  // Con metadata del IVA: $100 de saldo → $116 cobrados.
  assert.deepEqual(recargasIaBarberParaPortada(IA_BARBER).map((c) => c.centavos), [11600]);
  // Una recarga de antes de la regla (sin totalCents) se cobró sin IVA: su monto pelado.
  assert.deepEqual(recargasIaBarberParaPortada([{ ...IA_BARBER[0], metadata: null }]).map((c) => c.centavos), [10000]);
  // Un totalCents menor que el saldo es basura: no baja lo cobrado.
  assert.deepEqual(recargasIaBarberParaPortada([{ ...IA_BARBER[0], metadata: { totalCents: 50 } }]).map((c) => c.centavos), [10000]);
  // amount_cents de la suscripción YA trae el IVA: no se le vuelve a sumar.
  assert.deepEqual(suscripcionesBarberParaPortada([PAGOS_BARBER[1]]).map((c) => c.centavos), [86884]);
  // Los pesos con centavos del dental no pierden un centavo al pasarse a enteros.
  assert.equal(centavosDePesos(149.64), 14964);
  assert.equal(centavosDePesos(799.24), 79924);
});

test("sólo lo cobrado: un pago fallido, sin fecha de pago o una recarga sin pagar no suman", () => {
  assert.equal(suscripcionesBarberParaPortada([
    { status: "failed", amountCents: 86884, paidAt: t("2026-11-20T18:00:00Z") },
    { status: "paid", amountCents: 74900, paidAt: null },
  ]).length, 0);
  assert.equal(recargasIaBarberParaPortada([{ ...IA_BARBER[0], status: "PENDING" }, { ...IA_BARBER[0], status: "FAILED" }]).length, 0);
  // Una recarga PAID sin paidAt cuenta en el día en que se creó.
  const sinFecha = recargasIaBarberParaPortada([{ ...IA_BARBER[0], paidAt: null }]);
  assert.equal(sinFecha[0].cuando.toISOString(), "2026-12-01T02:17:05.000Z");
});

test("fuente caída → su línea es null («—»), no $0, y el total general dice que está incompleto", () => {
  const medidas: Medidas = { ...TODO_MEDIDO, fuentes: { ...TODO_MEDIDO.fuentes, barber: false } };
  const s = serieTodasLineas(cobrosNoviembre(), [], medidas, AHORA_NOV, "mes");
  assert.equal(s.totales.barber, null);
  assert.ok(s.puntos.every((p) => p.barber === null));
  assert.deepEqual(s.faltan, ["barber"]);
  assert.equal(s.total, 10598.04 + 466);
  // Medio Saldo IA no se enseña como si fuera todo: si falla una de sus dos tablas, la línea entera es «—».
  const sinIaBarber = serieTodasLineas(cobrosNoviembre(), [], { ...TODO_MEDIDO, fuentes: { ...TODO_MEDIDO.fuentes, iaBarber: false } }, AHORA_NOV, "mes");
  assert.equal(sinIaBarber.totales.saldoIa, null);
  assert.equal(sinIaBarber.saldoIaDesglose.dental, 350);
  assert.equal(sinIaBarber.saldoIaDesglose.barber, null);
  assert.deepEqual(sinIaBarber.faltan, ["saldoIa"]);

  const html = renderToStaticMarkup(createElement(LeyendaIngresos, { serie: s, rango: "mes" }));
  assert.match(html, /data-linea="barber"[\s\S]*?<strong[^>]*>—<\/strong>/);
  assert.ok(html.includes("data-total-incompleto"));
  assert.ok(html.includes("falta Barber"));
  assert.doesNotMatch(html, /data-linea="barber"[\s\S]*?<strong[^>]*>\$0<\/strong>/);
});

test("todo medido: la leyenda enseña el total general y el de cada línea, sin aviso de incompleto", () => {
  const s = serieTodasLineas(cobrosNoviembre(), [], TODO_MEDIDO, AHORA_NOV, "mes");
  const html = renderToStaticMarkup(createElement(LeyendaIngresos, { serie: s, rango: "mes" }));
  assert.match(html, /data-total-general[^>]*>\$12,682<\/div>/);
  assert.match(html, /data-linea="dental"[\s\S]*?\$10,598/);
  assert.match(html, /data-linea="barber"[\s\S]*?\$1,618/);
  assert.match(html, /data-linea="saldoIa"[^>]*title="Saldo IA: dental \$350\.00 · barber \$116\.00"/);
  assert.ok(!html.includes("data-total-incompleto"));
});

test("altas: clínicas y barberías por separado; las barberías sin leer son «—»", () => {
  const altas: AltaLinea[] = [
    { linea: "dental", cuando: t("2026-11-20T18:00:00Z") },
    { linea: "barber", cuando: t("2026-11-15T03:04:31Z") }, // 14-nov 21:04 Mérida
    { linea: "barber", cuando: t("2026-12-01T01:27:53Z") }, // 30-nov 19:27 Mérida (Fénix)
  ];
  const s = serieTodasLineas([], altas, TODO_MEDIDO, AHORA_NOV, "mes");
  assert.deepEqual(s.altas, { dental: 1, barber: 2 });
  assert.equal(s.puntos.find((p) => p.clave === "2026-11-14")!.altasBarber, 1);
  assert.equal(s.puntos.find((p) => p.clave === "2026-11-30")!.altasBarber, 1);
  const caida = serieTodasLineas([], altas, { ...TODO_MEDIDO, altas: { dental: true, barber: false } }, AHORA_NOV, "mes");
  assert.equal(caida.altas.barber, null);
  assert.equal(caida.altas.dental, 1);
});

test("los tramos por venir quedan como futuro, y un cobro fechado por delante los saca", () => {
  const s = serieTodasLineas([], [], TODO_MEDIDO, t("2026-11-26T18:00:00Z"), "semana"); // jueves 26
  assert.deepEqual(s.puntos.map((p) => p.futuro), [false, false, false, false, true, true, true]);
  const conFuturo = serieTodasLineas([{ fuente: "barber", centavos: 100, cuando: t("2026-11-28T18:00:00Z") }], [], TODO_MEDIDO, t("2026-11-26T18:00:00Z"), "semana");
  assert.equal(conFuturo.puntos[5].futuro, false);
  assert.equal(conFuturo.puntos[5].barber, 1);
});

test("la gráfica entera se pinta en el servidor con el total del rango inicial", () => {
  const series = seriesTodasLineas(cobrosNoviembre(), [], TODO_MEDIDO, AHORA_NOV);
  const html = renderToStaticMarkup(createElement(GraficaNegocio, { lineas: series }));
  assert.match(html, /data-total-general[^>]*>\$12,682</);
  assert.ok(html.includes('aria-pressed="true"'));
  assert.ok(html.includes("Barberías"));
});

test("sin ninguna línea leída el total grande es «—», y el del tooltip nunca pasa por completo", () => {
  const nada: Medidas = { fuentes: { dental: false, barber: false, iaDental: false, iaBarber: false }, altas: { dental: true, barber: true } };
  const s = serieTodasLineas(cobrosNoviembre(), [], nada, AHORA_NOV, "mes");
  assert.equal(s.faltan.length, 3);
  const html = renderToStaticMarkup(createElement(LeyendaIngresos, { serie: s, rango: "mes" }));
  assert.match(html, /data-total-general[^>]*>—<\/div>/);
  assert.doesNotMatch(html, /data-total-general[^>]*>\$0<\/div>/);
});

// ── Barberías de prueba fuera de «Altas» (decisión de Rafael, 1-dic-2026) ──
// Las 12 matrices de barber_shops en producción (SELECT de solo lectura, 1-dic),
// fechadas a mediodía de su día en Mérida; Fénix con su hora real.
const mx = (dia: string) => t(`${dia}T18:00:00Z`);
const MATRICES: BarberiaParaAlta[] = [
  { id: "cmt7kukzv000wtkqqgaovy007", name: "Rafa Barber", slug: "rafa-barber", createdAt: mx("2026-08-24") },
  { id: "cc077cb4-b516-4697-a860-a76c8928e4ef", name: "Barbería Caleb", slug: "barberia-caleb", createdAt: mx("2026-08-25") },
  { id: "cmwe9m0cd000v30pkrkna8t8t", name: "Barba Negra Barber", slug: "barba-negra-barber-anterior", createdAt: mx("2026-11-12") },
  { id: "cmwgw90i8001bprech290of2b", name: "Barba Negra Barber", slug: "barba-negra-barber", createdAt: mx("2026-11-14") },
  { id: "cmwh36zs40001kxfqjeih575v", name: "Barbería Prueba DaleControl", slug: "barberia-prueba-dalecontrol", createdAt: mx("2026-11-14") },
  { id: "cmwi7y4ur00595s2zbuk1zfk3", name: "QA-F Barbería Nueva", slug: "qa-f-barberia-nueva", createdAt: mx("2026-11-15") },
  { id: "cmwtvl1ol00016vjde1lx3whh", name: "Mi Barbería", slug: "mi-barberia", createdAt: mx("2026-11-23") },
  { id: "cmx2uq7v00001ftf3756k3d3r", name: "Skinny", slug: "skinny", createdAt: mx("2026-11-29") },
  { id: "cmx2v9jfu000i14a8m45v7bn7", name: "PRUEBA QA Medicion Uno", slug: "prueba-qa-medicion-uno", createdAt: mx("2026-11-30") },
  { id: "cmx2vg1ei001k14a8blz3alsl", name: "PRUEBA QA Medicion Dos", slug: "prueba-qa-medicion-dos", createdAt: mx("2026-11-30") },
  { id: "cmx3wwpq1000ljimq8ewi1ytj", name: "Barbería B", slug: "botmx3wwnv8-b", createdAt: mx("2026-11-30") },
  { id: "cmx40pbo9004voidzep4zemgf", name: "FENIX BARBERIA", slug: "fenix-barberia", createdAt: t("2026-12-01T01:27:53Z") },
];
const porSlug = (slug: string) => MATRICES.find((m) => m.slug === slug)!;

test("barberías de prueba: por palabra en nombre o slug, y por la lista de ids", () => {
  const deprueba = MATRICES.filter(esBarberiaDePrueba).map((m) => m.slug);
  assert.deepEqual(deprueba, [
    "barba-negra-barber-anterior", // lista de ids: el duplicado
    "barberia-prueba-dalecontrol",
    "qa-f-barberia-nueva",
    "prueba-qa-medicion-uno",
    "prueba-qa-medicion-dos",
    "botmx3wwnv8-b", // lista de ids: resto de bot-integration.test
  ]);
  // Una sola constante con las dos cosas.
  assert.equal(BARBERIAS_DE_PRUEBA.ids.length, 2);
  // Basta con el nombre O con el slug, y sin importar acentos ni mayúsculas.
  assert.equal(esBarberiaDePrueba({ id: "x", name: "Barbería Demo", slug: "barberia-centro" }), true);
  assert.equal(esBarberiaDePrueba({ id: "x", name: "Barbería Centro", slug: "centro-test" }), true);
  assert.equal(esBarberiaDePrueba({ id: "x", name: "PRUÉBA", slug: null }), true);
});

test("contraprueba: las barberías reales NO se excluyen (Barba Negra, Fénix…), ni por subcadena", () => {
  for (const slug of ["barba-negra-barber", "fenix-barberia", "mi-barberia", "skinny", "rafa-barber", "barberia-caleb"]) {
    assert.equal(esBarberiaDePrueba(porSlug(slug)), false, slug);
  }
  // Palabra entera, no subcadena: estas no son de prueba.
  for (const name of ["Aquarius Barber", "Contestó Barbería", "Demoledor Cuts", "Barbería Atestada"]) {
    assert.equal(esBarberiaDePrueba({ id: "x", name, slug: null }), false, name);
  }
});

test("altas de noviembre: 10 matrices, 4 reales (Barba Negra, Mi Barbería, Skinny, Fénix)", () => {
  const nov = MATRICES.filter((m) => m.createdAt >= t("2026-11-01T06:00:00Z") && m.createdAt < t("2026-12-01T06:00:00Z"));
  assert.equal(nov.length, 10);
  const altas: AltaLinea[] = altasBarberParaPortada(MATRICES).map((cuando) => ({ linea: "barber", cuando }));
  const s = serieTodasLineas([], altas, TODO_MEDIDO, AHORA_NOV, "mes");
  assert.equal(s.altas.barber, 4);
  // Fénix (30-nov 19:27 Mérida) sigue contando; las tres de prueba del 30-nov no.
  assert.equal(s.puntos.find((p) => p.clave === "2026-11-30")!.altasBarber, 1);
  assert.equal(s.puntos.find((p) => p.clave === "2026-11-14")!.altasBarber, 1); // Barba Negra sí; Prueba DaleControl no
  assert.equal(s.puntos.find((p) => p.clave === "2026-11-12")!.altasBarber, 0); // el duplicado -anterior
});
