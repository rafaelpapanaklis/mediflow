// ws6-t5 · m9: las pruebas de DINERO del Saldo IA (saldo-ia-dinero, -panel,
// -recargas) necesitan PGlite. Sin él se saltaban y el barrido salía en verde
// con 51 pruebas sin correr. Ahora, en CI (o con BARBER_EXIGIR_PGLITE=1), la
// falta de PGlite hace FALLAR la suite.
//
//   npx tsx --test src/lib/barber/__tests__/saldo-ia-pglite-obligatorio.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pgliteObligatorio } from "./_saldo-ia-pg";

test("obligatorio con CI o BARBER_EXIGIR_PGLITE; fuera de CI se salta como antes", () => {
  assert.equal(pgliteObligatorio({ CI: "true" }), true);
  assert.equal(pgliteObligatorio({ CI: "1" }), true);
  assert.equal(pgliteObligatorio({ BARBER_EXIGIR_PGLITE: "1" }), true);
  assert.equal(pgliteObligatorio({}), false);
  assert.equal(pgliteObligatorio({ CI: "0" }), false);
  assert.equal(pgliteObligatorio({ CI: "false" }), false);
});

test("con CI y sin PGlite, saldo-ia-dinero FALLA (contraprueba: sin CI, se salta en verde)", () => {
  const raiz = join(__dirname, "../../../..");
  const correr = (env: Record<string, string>) => {
    const base = { ...process.env };
    delete base.CI;
    delete base.BARBER_EXIGIR_PGLITE;
    // El corredor de node:test pasa NODE_TEST_CONTEXT a los hijos: sin borrarlo, el hijo le reporta a él y sale 0.
    delete base.NODE_TEST_CONTEXT;
    return spawnSync(join(raiz, "node_modules/.bin/tsx"), ["--test", "src/lib/barber/__tests__/saldo-ia-dinero.test.ts"], {
      cwd: raiz,
      env: { ...base, PGLITE_DIR: "/nonexistente-ws6-t5", ...env },
      encoding: "utf8",
      timeout: 120_000,
    });
  };
  const enCi = correr({ CI: "true" });
  assert.notEqual(enCi.status, 0, "en CI no puede salir en verde");
  assert.match(`${enCi.stdout}${enCi.stderr}`, /NO se saltan/);
  const local = correr({});
  assert.equal(local.status, 0);
  assert.match(local.stdout, /# skipped [1-9]/);
});
