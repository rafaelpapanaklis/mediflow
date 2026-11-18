/**
 * DaleControl BARBER — la pantalla de configuración del bot (ws6-t6).
 *   npx tsx --test src/lib/barber/__tests__/bot-config-pantalla.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BARBER_BOT_ABILITY_KEYS } from "../bot-core";

const ROOT = join(__dirname, "..", "..", "..", "..");
const leer = (r: string) => readFileSync(join(ROOT, r), "utf8");
const dict = (loc: string) =>
  JSON.parse(leer(`src/i18n/dictionaries/barber/bot.${loc}.json`)) as Record<string, unknown>;

function llaves(o: unknown, pre = ""): string[] {
  if (!o || typeof o !== "object") return [pre];
  return Object.entries(o).flatMap(([k, v]) => llaves(v, pre ? `${pre}.${k}` : k));
}

test("es y en tienen exactamente las mismas llaves", () => {
  assert.deepEqual(llaves(dict("es")).sort(), llaves(dict("en")).sort());
});

test("cada llave estática que usa la pantalla existe en es y en", () => {
  const src = leer("src/components/barber/bot/bot-screen.tsx");
  const usadas = new Set([...src.matchAll(/\bt\("([\w.]+)"/g)].map((m) => m[1]));
  assert.ok(usadas.size > 40);
  for (const loc of ["es", "en"]) {
    const hay = new Set(llaves(dict(loc)));
    for (const k of usadas) assert.ok(hay.has(k), `${loc}: falta ${k}`);
  }
});

test("cada interruptor tiene su título (y su pista los que la llevan) en es y en", () => {
  for (const loc of ["es", "en"]) {
    const hay = new Set(llaves(dict(loc)));
    for (const k of BARBER_BOT_ABILITY_KEYS) assert.ok(hay.has(`abilities.${k}`), `${loc}: abilities.${k}`);
    for (const k of ["faq", "handoff", "iaLibre", "productos"]) assert.ok(hay.has(`abilities.${k}Hint`), `${loc}: ${k}Hint`);
  }
});

test("la pantalla no importa nada del dental", () => {
  const src = leer("src/components/barber/bot/bot-screen.tsx");
  assert.doesNotMatch(src, /whatsapp-rediseno|@\/lib\/whatsapp\/bot|dashboard\//);
});

test("la API de ajustes conserva sus permisos y pasa por la normalización", () => {
  const api = leer("src/app/api/barber/bot/route.ts");
  assert.match(api, /permission: "whatsapp\.view"/);
  assert.match(api, /permission: "settings\.edit"/);
  assert.match(api, /saveBarberBotSettings\(shopId, body\)/);
  assert.match(leer("src/lib/barber/bot.ts"), /normalizeBotSettings\(raw\)/);
});
