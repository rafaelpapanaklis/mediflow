// Revisión de seguridad 28-nov-2026, m4: las crons de barber (whatsapp/dispatch
// y saldo-ia/cron) comparaban CRON_SECRET con `===`. Ahora en tiempo
// constante (timingSafeEqual), con el largo comparado antes.
//
// Sin base de datos.
import "./_sin-server-only";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cronAuthorized, mismoSecreto } from "@/app/api/barber/whatsapp/_server";

const RAIZ = join(__dirname, "..", "..", "..", "..");
const ANTES = process.env.CRON_SECRET;
after(() => {
  if (ANTES === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = ANTES;
});

const SECRETO = "secreto-de-cron-de-prueba-0123456789";
const pide = (auth?: string) =>
  new Request("http://localhost/api/barber/whatsapp/dispatch", { headers: auth === undefined ? {} : { authorization: auth } });

test("mismoSecreto: solo el idéntico; largo distinto, vacío o ausente = no", () => {
  assert.equal(mismoSecreto("Bearer abc", "Bearer abc"), true);
  assert.equal(mismoSecreto("Bearer abd", "Bearer abc"), false);
  assert.equal(mismoSecreto("Bearer abc ", "Bearer abc"), false, "largo distinto no truena: dice que no");
  assert.equal(mismoSecreto("Bearer ab", "Bearer abc"), false);
  assert.equal(mismoSecreto(null, "Bearer abc"), false);
  assert.equal(mismoSecreto(undefined, "Bearer abc"), false);
  assert.equal(mismoSecreto("", ""), false, "sin secreto esperado nunca autoriza");
  assert.equal(mismoSecreto("Bearer ñ", "Bearer n"), false, "multibyte: compara bytes, no caracteres");
});

test("cronAuthorized: 503 sin CRON_SECRET, 401 con el malo, pasa con el bueno", async () => {
  delete process.env.CRON_SECRET;
  assert.equal(cronAuthorized(pide(`Bearer ${SECRETO}`))?.status, 503);

  process.env.CRON_SECRET = SECRETO;
  assert.equal(cronAuthorized(pide(`Bearer ${SECRETO}`)), null);
  for (const malo of [undefined, "", SECRETO, `Bearer ${SECRETO}x`, `Bearer ${SECRETO.slice(0, -1)}`, `bearer ${SECRETO}`]) {
    const r = cronAuthorized(pide(malo));
    assert.equal(r?.status, 401, `entró con ${JSON.stringify(malo)}`);
    assert.deepEqual(await r!.json(), { error: "No autorizado" });
  }
});

test("fuente: ya no se compara el secreto con === y las dos crons pasan por cronAuthorized", () => {
  const server = readFileSync(join(RAIZ, "src/app/api/barber/whatsapp/_server.ts"), "utf8");
  assert.doesNotMatch(server, /===\s*`Bearer/);
  assert.match(server, /timingSafeEqual\(a, b\)/);
  for (const r of [
    "src/app/api/barber/whatsapp/dispatch/route.ts",
    "src/app/api/barber/saldo-ia/cron/route.ts",
    // ws6-t5: el alta automática de plantillas (una vez al día).
    "src/app/api/barber/whatsapp/plantillas/cron/route.ts",
  ]) {
    assert.match(readFileSync(join(RAIZ, r), "utf8"), /cronAuthorized\(/, r);
  }
});
