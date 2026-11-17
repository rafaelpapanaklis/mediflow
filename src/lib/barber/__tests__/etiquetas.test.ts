// Etiquetas de cliente (ws6-t5 · idea 18): reglas puras + que el público
// «por etiqueta» de Campañas y el filtro de Clientes existan.
//   npx tsx --test src/lib/barber/__tests__/etiquetas.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  cleanTagIds,
  cleanTagName,
  isTagColor,
  nextTagColor,
  sameTagName,
  TAG_COLORS,
  TAG_MAX_PER_CLIENT,
  tagTextColor,
} from "../etiquetas-core";

test("nombre: espacios colapsados, no vacío, máximo 30", () => {
  assert.deepEqual(cleanTagName("  VIP   cliente "), { ok: true, name: "VIP cliente" });
  assert.deepEqual(cleanTagName("   "), { ok: false, error: "empty" });
  assert.deepEqual(cleanTagName(42), { ok: false, error: "empty" });
  assert.deepEqual(cleanTagName("x".repeat(31)), { ok: false, error: "long" });
  assert.equal(cleanTagName("x".repeat(30)).ok, true);
});

test("«VIP» y « vip » son la misma etiqueta (como el índice único del SQL)", () => {
  assert.equal(sameTagName("VIP", " vip "), true);
  assert.equal(sameTagName("Niño", "niño"), true);
  assert.equal(sameTagName("Barba", "Barba larga"), false);
});

test("colores: solo los de la paleta; el siguiente libre; rota al llenarse", () => {
  assert.equal(isTagColor("#2563EB"), true);
  assert.equal(isTagColor("#123456"), false);
  assert.equal(isTagColor("red"), false);
  assert.equal(nextTagColor([]), TAG_COLORS[0]);
  assert.equal(nextTagColor([TAG_COLORS[0], TAG_COLORS[1]]), TAG_COLORS[2]);
  assert.ok((TAG_COLORS as readonly string[]).includes(nextTagColor([...TAG_COLORS])));
});

test("ids del navegador: solo de la sede, sin repetidos, con tope", () => {
  const existing = ["a", "b", "c"];
  assert.deepEqual(cleanTagIds(["a", "a", "zz", 5, "c"], existing), ["a", "c"]);
  assert.deepEqual(cleanTagIds("a", existing), []);
  const many = Array.from({ length: 20 }, (_, i) => `t${i}`);
  assert.equal(cleanTagIds(many, many).length, TAG_MAX_PER_CLIENT);
});

test("texto legible sobre cada color de la paleta", () => {
  for (const c of TAG_COLORS) assert.equal(tagTextColor(c), "#ffffff", c);
  assert.equal(tagTextColor("#fde047"), "#111827");
});

test("Campañas tiene el público «por etiqueta» y Clientes el filtro, en los dos idiomas", () => {
  const camp = readFileSync("src/lib/barber/campaigns.ts", "utf8");
  assert.match(camp, /\{ id: "tagged", templateKind: "winback"/);
  assert.match(camp, /audience === "tagged"/);
  for (const lang of ["es", "en"]) {
    const c = JSON.parse(readFileSync(`src/i18n/dictionaries/barber/campanas.${lang}.json`, "utf8"));
    assert.ok(c.audiences.tagged.name && c.audiences.tagged.hint, `campanas.${lang}`);
    const cl = JSON.parse(readFileSync(`src/i18n/dictionaries/barber/clientes.${lang}.json`, "utf8"));
    for (const k of ["title", "filterAll", "manage", "add", "edit", "save", "noneYet", "clients", "confirmDelete"]) {
      assert.ok(cl.tags?.[k], `clientes.${lang}.tags.${k}`);
    }
  }
  const api = readFileSync("src/app/api/barber/clients/route.ts", "utf8");
  assert.match(api, /tagId/);
});
