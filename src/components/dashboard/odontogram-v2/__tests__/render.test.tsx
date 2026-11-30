/**
 * ws1-t12 ronda 5 — N4 (QA ws1-t10 ronda 4): un hallazgo de SUPERFICIE
 * (caries…) importado sin cara específica se guardaba pero no se dibujaba en
 * ningún lado — `ToothGlyph` solo pinta condiciones de diente completo, y
 * `Surface2D` solo pintaba las de `record.surfaces` (por cara). Un hallazgo
 * con `surface: null` cae en `record.tooth`, así que ninguno de los dos lo
 * mostraba: desaparecía en silencio.
 *
 * Run: npx tsx --tsconfig tsconfig.test.json --test src/components/dashboard/odontogram-v2/__tests__/render.test.tsx
 *
 * Solo Surface2D/ToothGlyph (SVG puros, sin CSS ni next/font): App.tsx importa
 * `./odontogram.css` y `@/fonts/odo` (next/font/local), que necesitan el
 * pipeline de build de Next y no se pueden renderizar con `tsx` a secas — ver
 * el reporte de esta ronda, verificado en vivo en dev.108 en su lugar.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Surface2D } from "../Surface2D";
import { ToothGlyph } from "../ToothGlyph";
import { classify, nombreCara, nombreCaraDeDientes, nombreCaraGuardada } from "../data";
import type { ToothRecord } from "../types";

const meta36 = classify(36); // molar inferior izquierdo, posterior

test("N4: una caries (surface target) sin cara específica SÍ se ve en el círculo — antes desaparecía", () => {
  const record: ToothRecord = { surfaces: {}, tooth: ["caries"] };
  const html = renderToStaticMarkup(
    <Surface2D meta={meta36} record={record} onSurface={() => {}} />,
  );
  // El marcador nuevo: un círculo pequeño con el color del grupo "diagnostic" y
  // un <title> que dice explícitamente que no tiene cara asignada — nunca se
  // pinta en una zona real (eso mentiría sobre cuál cara es).
  assert.match(html, /sin cara específica/, "el hallazgo sin cara debe verse marcado, no desaparecer");
  assert.match(html, /Caries/);
});

test("N4: el mismo hallazgo CON cara sigue pintándose en su zona de siempre (sin el marcador nuevo)", () => {
  const record: ToothRecord = { surfaces: { M: ["caries"] }, tooth: [] };
  const html = renderToStaticMarkup(
    <Surface2D meta={meta36} record={record} onSurface={() => {}} />,
  );
  assert.ok(!html.includes("sin cara específica"), "con cara asignada, no hace falta el marcador genérico");
});

test("N4: una condición de DIENTE COMPLETO (corona) no dispara el marcador — solo las de superficie", () => {
  const record: ToothRecord = { surfaces: {}, tooth: ["crown"] };
  const html = renderToStaticMarkup(
    <Surface2D meta={meta36} record={record} onSurface={() => {}} />,
  );
  assert.ok(!html.includes("sin cara específica"), "una condición de diente completo no es una superficie sin cara: no aplica el marcador");
});

test("N4: dos hallazgos de superficie sin cara en el mismo diente se ven los DOS (no se pisan)", () => {
  const record: ToothRecord = { surfaces: {}, tooth: ["caries", "pigmentation"] };
  const html = renderToStaticMarkup(
    <Surface2D meta={meta36} record={record} onSurface={() => {}} />,
  );
  assert.match(html, /Caries/);
  assert.match(html, /Pigmentación/);
  assert.equal((html.match(/sin cara específica/g) ?? []).length, 2);
});

test("ToothGlyph no revienta con un hallazgo de superficie sin cara (aunque no lo dibuje ahí: lo dibuja Surface2D)", () => {
  const record: ToothRecord = { surfaces: {}, tooth: ["caries"] };
  const html = renderToStaticMarkup(<ToothGlyph meta={meta36} record={record} />);
  assert.ok(html.includes("<svg"));
});

/* ws1-t9 — «Lingual» en los inferiores, «Palatino» en los superiores, en todos los sitios. */

const tituloDe = (html: string, cara: string) => {
  const m = html.match(new RegExp(`data-cara="${cara}"[^>]*><title>([^<]*)</title>`));
  return m?.[1] ?? null;
};

test("ws1-t9: el círculo de caras dice el nombre de cada zona; la L del 46 es «Lingual» y la del 16 «Palatino»", () => {
  const vacio: ToothRecord = { surfaces: {}, tooth: [] };
  const h46 = renderToStaticMarkup(<Surface2D meta={classify(46)} record={vacio} onSurface={() => {}} nombres="es" />);
  assert.equal(tituloDe(h46, "L"), "Lingual");
  assert.equal(tituloDe(h46, "V"), "Vestibular");
  assert.equal(tituloDe(h46, "O"), "Oclusal");
  const h16 = renderToStaticMarkup(<Surface2D meta={classify(16)} record={vacio} onSurface={() => {}} nombres="es" />);
  assert.equal(tituloDe(h16, "L"), "Palatino");
  const h75 = renderToStaticMarkup(<Surface2D meta={classify(75)} record={vacio} onSurface={() => {}} nombres="es" />);
  assert.equal(tituloDe(h75, "L"), "Lingual", "temporal inferior");
  const h41 = renderToStaticMarkup(<Surface2D meta={classify(41)} record={vacio} onSurface={() => {}} nombres="en" />);
  assert.equal(tituloDe(h41, "L"), "Lingual");
  assert.equal(tituloDe(h41, "I"), "Incisal");
  const h21en = renderToStaticMarkup(<Surface2D meta={classify(21)} record={vacio} onSurface={() => {}} nombres="en" />);
  assert.equal(tituloDe(h21en, "L"), "Palatal");
  // la muestra de la paleta no es un diente: sin nombres
  const muestra = renderToStaticMarkup(<Surface2D meta={classify(36)} record={vacio} onSurface={() => {}} />);
  assert.ok(!muestra.includes("<title>"), "sin `nombres` no hay títulos");
});

test("ws1-t9: nombreCara / nombreCaraGuardada / nombreCaraDeDientes", () => {
  assert.equal(nombreCara("L", 46), "Lingual");
  assert.equal(nombreCara("L", 16), "Palatino");
  assert.equal(nombreCara("L", 46, "en"), "Lingual");
  assert.equal(nombreCara("L", 16, "en"), "Palatal");
  assert.equal(nombreCara("L", null), "Palatino / Lingual");
  assert.equal(nombreCara("L", 19), "Palatino / Lingual", "19 no es FDI");
  assert.equal(nombreCara("L", 86), "Palatino / Lingual", "86 no existe en temporal");
  assert.equal(nombreCara("M", 46), "Mesial");
  assert.equal(nombreCaraGuardada(11, "O"), "Incisal");
  assert.equal(nombreCaraGuardada(36, "L"), "Lingual");
  assert.equal(nombreCaraGuardada(36, null), null);
  // un renglón del plan con varios dientes
  assert.equal(nombreCaraDeDientes("L", [36, 46]), "Lingual");
  assert.equal(nombreCaraDeDientes("L", [16, 26]), "Palatino");
  assert.equal(nombreCaraDeDientes("L", [16, 46]), "Palatino / Lingual", "arriba y abajo mezclados");
  assert.equal(nombreCaraDeDientes("L", []), "Palatino / Lingual");
  assert.equal(nombreCaraDeDientes("V", [16, 46]), "Vestibular");
});

test("ws1-t9: el panel del diente y el plan ya no parten «Palatino / Lingual» por la primera mitad", () => {
  const fs = require("node:fs") as typeof import("node:fs");
  const path = require("node:path") as typeof import("node:path");
  const raiz = path.resolve(__dirname, "../../../../..");
  const panel = fs.readFileSync(path.join(raiz, "src/components/dashboard/odontogram-v2/DetailPanel.tsx"), "utf8");
  assert.doesNotMatch(panel, /SURFACE_NAMES\[letter\]\[lang\]\.split/);
  assert.match(panel, /nombreCara\(letter, fdi, lang\)/);
  const plan = fs.readFileSync(path.join(raiz, "src/components/dashboard/plan-tratamiento-rediseno/ventana-nuevo-plan.tsx"), "utf8");
  assert.match(plan, /nombreCaraDeDientes\(c, leidos\.dientes, idioma\)/);
});
