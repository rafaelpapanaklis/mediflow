// Bot de barber: varias personas, VUELTA 3 (ws6-t2, 1-dic-2026). Lo puro de la
// «Revisión 2» de ws6-t3: R2-5 («2 a las 5»), R2-6 (pasado, «otro horario»,
// «Del Río») y el texto «(y la de Juan)» de R2-2. Cada cosa con su contraprueba.
// Sin base: `npx tsx --test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { detectarPersonas, detectIntent, leerCuantas, leerNombresDetalle } from "../bot-motor-core";
import { yLasDe } from "../grupo-core";

test("R2-5. «2 a las 5» y parecidos: el número que queda sin el día ni la hora son las personas", () => {
  for (const [t, n] of [
    ["2 a las 5", 2],
    ["3 mañana", 3],
    ["somos 2 a las 5 pm", 2],
    ["2 a las cinco", 2],
    ["2 personas el sábado", 2],
    ["para 3 a las 6:30", 3],
    ["2, mañana a las 4", 2],
    ["2", 2],
  ] as const) {
    assert.equal(leerCuantas(t), n, t);
  }
});

test("R2-5. contraprueba: solo día u hora NO son personas (hallazgo 6 sigue)", () => {
  for (const t of ["mañana a las 4", "a las 5", "el 15", "4 pm", "a las 4", "el sábado a las 3", "a las 6:30"]) {
    assert.equal(leerCuantas(t), null, t);
  }
});

test("R2-6. lo que ya pasó no cuenta personas; «somos N» de ahora sí", () => {
  for (const t of [
    "la otra vez fui yo y mi hijo y nos atendió Beto",
    "fuimos los dos la vez pasada",
    "vinimos con mi papá",
    "la última vez vine con mi hermano",
  ]) {
    assert.equal(detectarPersonas(t), null, t);
  }
  assert.equal(detectarPersonas("la otra vez fuimos, ahora somos 3"), 3);
  assert.equal(detectarPersonas("yo y mi hijo"), 2, "en presente sí");
  assert.equal(detectarPersonas("quiero cita para mí y mi hijo"), 2);
  assert.equal(detectarPersonas("somos los dos"), 2);
});

test("R2-6. «yo y otro horario/día» no es otra persona; «yo y otro» sí", () => {
  for (const t of ["yo y otro horario", "para mí y otro día", "yo y otra hora", "yo y otro barbero"]) {
    assert.equal(detectarPersonas(t), null, t);
  }
  assert.equal(detectarPersonas("yo y otro"), 2);
  assert.equal(detectarPersonas("yo y otra persona"), 2);
  assert.equal(detectarPersonas("yo y otro más"), 2);
});

test("R2-6. «Del Río», «De la Cruz», «De los Santos» son apellidos; «De saul y diego» pierde el «de»", () => {
  const n = (t: string) => leerNombresDetalle(t, "Saúl")?.nombres ?? null;
  assert.deepEqual(n("Del Río, Ana"), ["Del Río", "Ana"]);
  assert.deepEqual(n("De la Cruz y Ana"), ["De La Cruz", "Ana"]);
  assert.deepEqual(n("Juan de los Santos, Pedro"), ["Juan De Los Santos", "Pedro"]);
  assert.deepEqual(n("Ana del Valle y Luis"), ["Ana Del Valle", "Luis"]);
  // Contraprueba: lo de la vuelta 2 sigue.
  assert.deepEqual(n("De saul y diego"), ["Saul", "Diego"]);
  assert.deepEqual(n("el de Juan y Pedro"), ["Juan", "Pedro"]);
  assert.deepEqual(n("para mí y Diego"), ["Saúl", "Diego"]);
});

test("«somos 2 a las 5» sigue siendo pedir cita (vuelta 2) y una historia en pasado no", () => {
  assert.equal(detectIntent("somos 2 a las 5"), "book");
  assert.notEqual(detectIntent("la otra vez fuimos 2 a las 5"), "book");
});

test("R2-2. «(y la de Juan)»: el texto de los acompañantes cancelados", () => {
  assert.equal(yLasDe([]), "", "cita sola: nada");
  assert.equal(yLasDe(["Juan"]), " (y la de Juan)");
  assert.equal(yLasDe(["Juan", "Pedro"]), " (y las de Juan y Pedro)");
  assert.equal(yLasDe(["Juan", "Pedro", "Luis"]), " (y las de Juan, Pedro y Luis)");
  assert.equal(yLasDe([""]), " (y la de tu acompañante)");
  assert.equal(yLasDe(["Juan", null]), " (y las de tus 2 acompañantes)");
});
