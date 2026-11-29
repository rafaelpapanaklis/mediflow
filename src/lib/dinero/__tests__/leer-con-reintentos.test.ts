/**
 * ws1-t11 arreglos1 (M1 de t12) — leer «lo que aún no se debe» con tope y reintentos.
 *
 * Con d216dd028 la ficha se quedaba en «Cobrar …» gris para siempre si la lectura fallaba 3 veces o se
 * COLGABA (sin tope, ni siquiera reintentaba). Aquí: cada intento tiene tope (un cuelgue = fallo), se
 * reintenta con las esperas dadas y, tras el último, se dice «falló» (no se queda esperando).
 *
 * Run: npx tsx --tsconfig tsconfig.test.json --test src/lib/dinero/__tests__/leer-con-reintentos.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { leerConReintentos } from "../leer-con-reintentos";

const sinDormir = (esperas: number[]) => async (ms: number) => { esperas.push(ms); };

test("responde a la primera: ok, sin esperas", async () => {
  const esperas: number[] = [];
  const r = await leerConReintentos(async () => ({ total: 20000 }), { topeMs: 50, esperasMs: [1000, 3000], dormir: sinDormir(esperas) });
  assert.deepEqual(r, { ok: true, valor: { total: 20000 } });
  assert.deepEqual(esperas, []);
});

test("falla siempre: 3 intentos (esperas 1 s y 3 s) y luego DICE que falló — no se queda esperando", async () => {
  const esperas: number[] = [];
  let intentos = 0;
  const r = await leerConReintentos(async () => { intentos++; throw new Error("HTTP 500"); }, { topeMs: 50, esperasMs: [1000, 3000], dormir: sinDormir(esperas) });
  assert.deepEqual(r, { ok: false, cancelado: false });
  assert.equal(intentos, 3);
  assert.deepEqual(esperas, [1000, 3000]);
});

test("se CUELGA (ni respuesta ni error): cada intento corta en el tope, aborta su señal y cuenta como fallo", async () => {
  const esperas: number[] = [];
  const abortadas: boolean[] = [];
  const t0 = Date.now();
  const r = await leerConReintentos(
    (signal) => new Promise(() => { signal.addEventListener("abort", () => abortadas.push(true)); }),
    { topeMs: 30, esperasMs: [1000, 3000], dormir: sinDormir(esperas) },
  );
  assert.deepEqual(r, { ok: false, cancelado: false });
  assert.equal(abortadas.length, 3, "los tres fetch colgados se abortan");
  assert.deepEqual(esperas, [1000, 3000]);
  assert.ok(Date.now() - t0 < 2000, "no espera de más: 3 topes de 30 ms");
});

test("falla dos veces y a la tercera responde: ok", async () => {
  let intentos = 0;
  const r = await leerConReintentos(async () => { if (++intentos < 3) throw new Error("red"); return 5; }, { topeMs: 50, esperasMs: [1000, 3000], dormir: sinDormir([]) });
  assert.deepEqual(r, { ok: true, valor: 5 });
});

test("cancelada (cambiaron las facturas o se cerró la ficha): para y NO se da por fallo", async () => {
  const ctrl = new AbortController();
  let intentos = 0;
  const r = await leerConReintentos(
    async () => { intentos++; ctrl.abort(); throw new Error("abortado"); },
    { topeMs: 50, esperasMs: [1000, 3000], cancelado: ctrl.signal, dormir: sinDormir([]) },
  );
  assert.deepEqual(r, { ok: false, cancelado: true });
  assert.equal(intentos, 1);
});

test("rev2 m2: avisa de CADA intento fallido (la ficha suelta «Cobrar» desde el primero), no de la cancelación", async () => {
  const avisos: number[] = [];
  let intentos = 0;
  const r = await leerConReintentos(async () => { if (++intentos < 3) throw new Error("red"); return 5; }, {
    topeMs: 50, esperasMs: [1000, 3000], dormir: sinDormir([]), alFallarIntento: (n) => avisos.push(n),
  });
  assert.deepEqual(r, { ok: true, valor: 5 });
  assert.deepEqual(avisos, [1, 2], "el primer aviso llega tras el PRIMER fallo, sin esperar al tercero");

  const todos: number[] = [];
  await leerConReintentos(async () => { throw new Error("500"); }, { topeMs: 50, esperasMs: [1000, 3000], dormir: sinDormir([]), alFallarIntento: (n) => todos.push(n) });
  assert.deepEqual(todos, [1, 2, 3]);

  const ctrl = new AbortController();
  const ninguno: number[] = [];
  await leerConReintentos(async () => { ctrl.abort(); throw new Error("abortado"); }, { topeMs: 50, esperasMs: [1000], cancelado: ctrl.signal, dormir: sinDormir([]), alFallarIntento: (n) => ninguno.push(n) });
  assert.deepEqual(ninguno, [], "cancelar no es fallar");
});
