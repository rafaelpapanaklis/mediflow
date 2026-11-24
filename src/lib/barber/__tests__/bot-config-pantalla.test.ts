/**
 * DaleControl BARBER — la pantalla de configuración del bot (ws6-t6).
 *   npx tsx --test src/lib/barber/__tests__/bot-config-pantalla.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BARBER_BOT_ABILITY_KEYS } from "../bot-core";
import { botNumero } from "../../../components/barber/bot/bot-numero";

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

test("M1: el contador separa los miles con coma en español y en inglés", () => {
  assert.equal(botNumero(12000, "es"), "12,000");
  assert.equal(botNumero(12000, "en"), "12,000");
  assert.equal(botNumero(100, "es"), "100");
  const src = leer("src/components/barber/bot/bot-screen.tsx");
  assert.match(src, /max: botNumero\(BARBER_BOT_INSTRUCTIONS_MAX, locale\)/);
  assert.doesNotMatch(src, /\.toLocaleString\(locale\)/);
});

test("M2: «Cuándo contesta» deja encoger sus segmentos, solo dentro de la pantalla del bot", () => {
  const src = leer("src/components/barber/bot/bot-screen.tsx");
  assert.match(src, /<div className=\{s\.segmentos\}>\s*<Segmented\s+value=\{hoursChoice\}/);
  const css = leer("src/components/barber/bot/bot.module.css");
  const regla = css.match(/\.segmentos button \{([^}]*)\}/)?.[1] ?? "";
  assert.match(regla, /min-width: 0/);
  assert.match(regla, /white-space: normal/);
});

test("M3: el interruptor recibe el toque en 44 px o más sin cambiar su dibujo", () => {
  const css = leer("src/components/barber/bot/bot.module.css");
  const regla = css.match(/\.page \[role="switch"\]::before \{([^}]*)\}/)?.[1] ?? "";
  const lado = (p: string) => Number(regla.match(new RegExp(`${p}: (\\d+)px`))?.[1] ?? 0);
  assert.ok(lado("width") >= 44, "ancho del área tocable");
  assert.ok(lado("height") >= 44, "alto del área tocable");
  // La pieza de team/admin-ui sigue midiendo lo mismo: lo usan otras pantallas.
  assert.match(leer("src/components/barber/team/admin.module.css"), /\.switch \{[^}]*width: 40px;\s*height: 23px;/);
});

test("enlace a «Saldo IA» con el saldo: solo para quien puede abrir esa pantalla (Dueño + billing.manage)", () => {
  const page = leer("src/app/barber/(panel)/whatsapp/bot/page.tsx");
  const saldoPage = leer("src/app/barber/(panel)/saldo-ia/page.tsx");
  // El mismo candado que /barber/saldo-ia (rol OWNER y billing.manage)…
  assert.match(saldoPage, /ctx\.role !== "OWNER" \|\| !hasBarberPermission\(permUser, "billing\.manage"\)/);
  assert.match(page, /const veSaldoIa = ctx\.role === "OWNER" && hasBarberPermission\(permUser, "billing\.manage"\);/);
  // …y sin él no se lee el saldo ni se manda a la pantalla.
  assert.match(page, /veSaldoIa \? saldoIaDelBot\(ctx\.barbershopId\) : Promise\.resolve\(null\)/);
  // El plan con bot ya se exige antes (la página entera es del plan Profesional).
  const plan = page.indexOf('barberPlanHasFeature(plan, "whatsappBot")');
  assert.ok(plan > 0 && plan < page.indexOf("const veSaldoIa"));
  // La raíz sale de la sesión (sede → raíz en saldo-ia), nunca del navegador.
  assert.match(page, /resolverRaizIa\(sedeId\)/);

  const screen = leer("src/components/barber/bot/bot-screen.tsx");
  const i = screen.indexOf("{saldoIa ? (");
  assert.ok(i > 0, "el enlace va dentro de «saldoIa ?»");
  assert.equal(screen.split('href="/barber/saldo-ia"').length - 1, 1, "un solo enlace a Saldo IA");
  assert.ok(screen.indexOf('href="/barber/saldo-ia"') > i);
  assert.ok(screen.indexOf("{saldoIa ? (") < screen.indexOf("spend.saldoIaLink"));
});
