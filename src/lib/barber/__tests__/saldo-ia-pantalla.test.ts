/**
 * DaleControl BARBER — la pantalla «Saldo IA»: menores de la QA en navegador (ws6-t6).
 *   npx tsx --test src/lib/barber/__tests__/saldo-ia-pantalla.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..", "..", "..");
const leer = (r: string) => readFileSync(join(ROOT, r), "utf8");
const SCREEN = "src/components/barber/saldo-ia/saldo-ia-screen.tsx";
const CSS = "src/components/barber/saldo-ia/saldo-ia.module.css";
const regla = (css: string, sel: string) =>
  css.match(new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

test("M4: «Recarga automática» lleva la ayuda debajo de los DOS cuadros", () => {
  const src = leer(SCREEN);
  const fila = src.match(/<div className=\{s\.campos\}>([\s\S]*?)\n {6}<\/div>/)?.[1] ?? "";
  assert.ok(fila, "la fila de los dos campos usa .campos");
  // ws6-t5 · D2: la ayuda del monto dice «saldo + IVA = total» (autoHint).
  assert.match(fila, /<Field label=\{t\("auto\.amountLabel"\)\} hint=\{autoHint\(/);
  assert.match(fila, /<Field label=\{t\("auto\.thresholdLabel"\)\} hint=\{pesos\(/);
});

test("M4: los cuadros comparten renglón de rejilla (no se alinean por abajo)", () => {
  const css = leer(CSS);
  const fila = regla(css, ".campos");
  assert.match(fila, /display: grid/);
  const campo = regla(css, ".campos > *");
  assert.match(campo, /grid-row: span 3/);
  assert.match(campo, /grid-template-rows: subgrid/);
  assert.doesNotMatch(fila, /align-items: flex-end/);
});

test("el interruptor «Recargar automáticamente» recibe el toque en 44 px o más sin cambiar su dibujo", () => {
  const r = regla(leer(CSS), '.page [role="switch"]::before');
  const lado = (p: string) => Number(r.match(new RegExp(`${p}: (\\d+)px`))?.[1] ?? 0);
  assert.ok(lado("width") >= 44, "ancho del área tocable");
  assert.ok(lado("height") >= 44, "alto del área tocable");
  assert.match(r, /position: absolute/);
  // La pieza de team/admin-ui sigue igual: lo usan otras pantallas.
  assert.match(leer("src/components/barber/team/admin.module.css"), /\.switch \{[^}]*position: relative;[^}]*width: 40px;\s*height: 23px;/);
});
