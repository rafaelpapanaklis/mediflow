/**
 * «Otros productos: Barberías» en el footer público (ws1-t2, 28-nov, Rafael).
 *
 * Ninguna página pública de dalecontrol.com enlazaba /barberias (DaleControl
 * Barber), así que Google no la encontraba. El enlace vive en FOOTER
 * (landing-data) y lo pinta SalesFooter en TODAS sus páginas, portada incluida:
 * es la excepción que Rafael pidió al «ajuste 6» (en la portada el footer no
 * lleva enlaces a páginas secundarias).
 *
 * Run: npx tsx --test src/components/public/landing/sales/v2/__tests__/footer-barberias.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FOOTER } from "../landing-data";

const leer = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const footer = leer("src/components/public/landing/sales/footer.tsx");

test("FOOTER liga «Barberías» a /barberias", () => {
  assert.deepEqual(FOOTER.otrosProductos, [{ label: "Barberías", href: "/barberias" }]);
});

test("SalesFooter pinta «Otros productos» sin condicionarlo a `portada`", () => {
  const i = footer.indexOf("FOOTER.otrosProductos.map");
  assert.ok(i > 0, "SalesFooter no pinta FOOTER.otrosProductos");
  // La línea va en la columna de la marca, antes de cualquier bloque que
  // dependa de `portada` (Producto filtra sus enlaces, Funciones se esconde).
  const bloque = footer.slice(footer.indexOf("FOOTER.blurb"), footer.indexOf('aria-label="Producto"'));
  assert.ok(bloque.includes("FOOTER.otrosProductos.map"), "la línea tiene que ir bajo el blurb");
  assert.ok(!/portada/.test(bloque.replace(/\{\/\*[\s\S]*?\*\/\}/g, "")), "la línea no puede depender de `portada`");
});

test("es un enlace normal: sin nofollow ni pestaña nueva", () => {
  const linea = footer.slice(footer.indexOf("FOOTER.otrosProductos.map"), footer.indexOf('aria-label="Producto"'));
  assert.match(linea, /<Link href=\{l\.href\}/);
  assert.ok(!/nofollow|target=|_blank/.test(linea));
});

test("la portada monta el SalesFooter que lleva la línea", () => {
  assert.match(leer("src/app/page.tsx"), /<SalesFooter portada \/>/);
});
