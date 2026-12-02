/**
 * Bot de barber: varias personas, VUELTA 2 (ws6-t2, 1-dic-2026) — lo que
 * encontró la revisión de ws6-t3 en el PR #436, la parte que decide sin base.
 * Cada arreglo con su prueba y su contraprueba.
 *
 * Correr:
 *   npx tsx --test src/lib/barber/__tests__/bot-varias-personas-r2.test.ts
 *
 *  1. Un servicio con « + » en el nombre («Corte + Facial», de Fénix) no rompe
 *     el bloque 👥; dos servicios sueltos siguen siendo dos.
 *  2. «los dos» / «ambos» sin personas alrededor NO es grupo; «solo yo»,
 *     «nomás yo», «no, solo yo» salen del grupo; «yo» pelado no.
 *  5. carnal, señora, bro, «pa», «yo y otro», «yo y 2 amigos», «hay chance pa 2».
 *  6. «mañana a las 4» no es 4 personas; «4» sí.
 *  7. «yo» con un perfil «Juan23» o «📱»; «De saul y diego»; nombre + teléfono.
 *  8. La huella del grupo cambia si cambian personas o servicios.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONFIRM_HEADER,
  EMPTY_CTX,
  GRUPO_MARKS,
  decodeId,
  detectarPersonas,
  diceSoloYo,
  encodeId,
  grupoBlock,
  huellaCorta,
  huellaGrupo,
  leerCuantas,
  leerNombres,
  leerNombresDetalle,
  leerServiciosPintados,
  nombreDeYo,
  parseConfirmSummary,
  parseFlowContext,
  parseGrupoContext,
  traeDiaUHora,
  type GrupoBot,
  type MotorCtx,
} from "../bot-motor-core";

const HOY = "2026-12-01"; // martes
/** El catálogo real de Fénix tiene «Corte + Facial» (y no un «Corte» suelto). */
const FENIX = [
  { id: "svc_cf", name: "Corte + Facial" },
  { id: "svc_cc", name: "Corte De Cabello" },
  { id: "svc_facial", name: "Facial" },
];
/** Un catálogo con el combo Y sus piezas sueltas. */
const COMBO = [
  { id: "svc_corte", name: "Corte" },
  { id: "svc_barba", name: "Barba" },
  { id: "svc_combo", name: "Corte + Barba" },
];
const BARBEROS = [{ id: "bar_manu", name: "Manu" }];

/* ── 1. « + » dentro del nombre ────────────────────────────────────── */

test("1. «Corte + Facial» de Fénix: el bloque 👥 se escribe y se lee igual (antes devolvía null)", () => {
  const ctx: MotorCtx = { ...EMPTY_CTX, p: 2, d: "2026-12-01", t: "17:00", b: "any" };
  const g: GrupoBot = { personas: [{ name: "Saúl", s: ["svc_cf"] }, { name: "Diego", s: ["svc_cc"] }] };
  const block = grupoBlock(ctx, g, FENIX, BARBEROS);
  assert.match(block, /• Saúl — Corte \+ Facial\n• Diego — Corte De Cabello/);
  const flow = parseGrupoContext(`${GRUPO_MARKS.service}Diego?\n${block}`, FENIX, BARBEROS, HOY);
  assert.ok(flow && flow.kind === "group" && flow.g);
  assert.deepEqual(flow.g.personas, g.personas);
  // Y con DOS servicios, uno de ellos con « + »: el separador ➕ no se confunde.
  const g2: GrupoBot = { personas: [{ name: "Saúl", s: ["svc_cf", "svc_facial"] }, { name: "Diego", s: ["svc_cc"] }] };
  const b2 = grupoBlock(ctx, g2, FENIX, BARBEROS);
  assert.match(b2, /• Saúl — Corte \+ Facial ➕ Facial/);
  const f2 = parseGrupoContext(b2, FENIX, BARBEROS, HOY);
  assert.ok(f2 && f2.kind === "group" && f2.g);
  assert.deepEqual(f2.g.personas, g2.personas);
});

test("1. contraprueba: «Corte» y «Barba» sueltos siguen siendo DOS servicios aunque exista el combo «Corte + Barba»", () => {
  const ctx: MotorCtx = { ...EMPTY_CTX, p: 2 };
  const sueltos: GrupoBot = { personas: [{ name: "Saúl", s: ["svc_corte", "svc_barba"] }, { name: "Diego", s: ["svc_combo"] }] };
  const flow = parseGrupoContext(grupoBlock(ctx, sueltos, COMBO, []), COMBO, [], HOY);
  assert.ok(flow && flow.kind === "group" && flow.g);
  assert.deepEqual(flow.g.personas[0].s, ["svc_corte", "svc_barba"], "dos servicios, no el combo");
  assert.deepEqual(flow.g.personas[1].s, ["svc_combo"], "el combo es uno");
  // Un nombre que trajera el propio separador se pinta con «+» y se sigue leyendo.
  const raro = [{ id: "svc_x", name: "Corte ➕ Ceja" }];
  const b = grupoBlock(ctx, { personas: [{ name: "Ana", s: ["svc_x"] }, { name: "Eva", s: [] }] }, raro, []);
  assert.match(b, /• Ana — Corte \+ Ceja/);
});

test("1. mensajes de antes (« + ») y el ✂️ de una persona: el nombre entero gana", () => {
  assert.deepEqual(leerServiciosPintados("Corte + Facial", FENIX), ["svc_cf"]);
  assert.deepEqual(leerServiciosPintados("Corte + Facial + Facial", FENIX), ["svc_cf", "svc_facial"]);
  assert.equal(leerServiciosPintados("Corte + Nada", FENIX), null);
  // El «sí» tecleado a «Va tu cita así» de UNA persona con «Corte + Facial» (antes no agendaba).
  const resumen = `${CONFIRM_HEADER}\n✂️ Corte + Facial\n👤 con Manu\n🗓️ martes 1 de diciembre, 5 pm\n¿La agendo?`;
  const c = parseConfirmSummary(resumen, FENIX, BARBEROS, HOY);
  assert.ok(c);
  assert.deepEqual(c.s, ["svc_cf"]);
  // Contraprueba: «Corte + Barba» con las piezas sueltas en el catálogo se sigue leyendo como antes (dos).
  const r2 = parseConfirmSummary(`${CONFIRM_HEADER}\n✂️ Corte + Barba\n🗓️ martes 1 de diciembre, 5 pm`, COMBO, [], HOY);
  assert.deepEqual(r2?.s, ["svc_corte", "svc_barba"]);
  // Y en el selector de una persona (✂️ a media cita).
  const f = parseFlowContext(`✂️ Corte + Facial\n\n¿Qué día te acomoda?`, FENIX, BARBEROS, HOY);
  assert.ok(f && f.kind === "book");
  assert.deepEqual(f.ctx.s, ["svc_cf"]);
});

/* ── 2. «los dos», «ambos» y la salida del grupo ─────────────────────── */

test("2. «los dos» / «ambos» hablando de servicios, días o barberos NO es grupo", () => {
  for (const t of [
    "corte y barba, los dos",
    "quiero los dos servicios",
    "el martes o el miércoles, cualquiera de los dos",
    "ambos me gustan",
    "cualquiera de los dos barberos",
    "los dos días me quedan",
    "a los dos días",
    "para las dos",
  ]) {
    assert.equal(detectarPersonas(t), null, t);
  }
});

test("2. contraprueba: «los dos» / «ambos» hablando de personas SÍ es grupo", () => {
  assert.equal(detectarPersonas("para los dos a las 5"), 2);
  assert.equal(detectarPersonas("somos los tres"), 3);
  assert.equal(detectarPersonas("los dos vamos mañana"), 2);
  assert.equal(detectarPersonas("ambos queremos corte"), 2);
  assert.equal(detectarPersonas("una cita para ambos"), 2);
});

test("2. la salida: «no, solo yo», «nomás yo», «mejor solo yo», «solo uno», «mejor uno»", () => {
  for (const t of ["no, solo yo", "nomás yo", "mejor solo yo", "solo uno", "mejor uno", "Solo para mí", "nada más yo", "1 persona", "yo nomás", "no, nomás yo porfa"]) {
    assert.equal(diceSoloYo(t), true, t);
    assert.equal(leerCuantas(t), 1, t);
  }
  // Contraprueba: «yo», «uno» pelados o una lista de nombres NO son la salida.
  for (const t of ["yo", "uno", "1", "Saúl y yo", "yo y Diego", "solo corte", "no", "solo el corte para los dos"]) {
    assert.equal(diceSoloYo(t), false, t);
  }
});

/* ── 5. Más maneras de decir «somos varios» ──────────────────────────── */

test("5. carnal, señora, bro, «pa», «yo y otro», «yo y 2 amigos», «hay chance pa 2»", () => {
  assert.equal(detectarPersonas("yo y mi carnal a las 5"), 2);
  assert.equal(detectarPersonas("pa mi y mi morro"), 2);
  assert.equal(detectarPersonas("yo y mi señora"), 2);
  assert.equal(detectarPersonas("yo y mi bro"), 2);
  assert.equal(detectarPersonas("yo y otro"), 2);
  assert.equal(detectarPersonas("yo y otra persona mañana"), 2);
  assert.equal(detectarPersonas("yo y otro amigo"), 2, "«otro amigo» es UNA persona, no dos");
  assert.equal(detectarPersonas("yo y 2 amigos"), 3);
  assert.equal(detectarPersonas("hay chance para dos?"), 2);
  assert.equal(detectarPersonas("hay chance pa 2"), 2);
  assert.equal(detectarPersonas("¿hay chance para 2 a las 5?"), 2);
});

test("5. contraprueba: horas y una sola persona siguen igual", () => {
  assert.equal(detectarPersonas("hay chance para las 2"), null);
  assert.equal(detectarPersonas("hay chance pa 2 pm"), null);
  assert.equal(detectarPersonas("chance para el 2 de diciembre"), null);
  assert.equal(detectarPersonas("un corte para mi carnal"), null, "para otro, una persona");
  assert.equal(detectarPersonas("dos cortes de pelo para mí"), null);
  assert.equal(detectarPersonas("voy con un amigo"), "preguntar", "sin «yo»: se pregunta, como antes");
});

/* ── 6. «¿Cuántas personas son?» → «mañana a las 4» ─────────────────── */

test("6. «mañana a las 4» o «el sábado a las 3» NO son 4 o 3 personas", () => {
  for (const t of ["mañana a las 4", "el sábado a las 3", "a las 5", "el 15", "5 pm"]) {
    assert.equal(leerCuantas(t), null, t);
    assert.equal(traeDiaUHora(t), true, t);
  }
});

test("6. contraprueba: el número solo, o con personas, sí cuenta", () => {
  assert.equal(leerCuantas("4"), 4);
  assert.equal(leerCuantas("tres"), 3);
  assert.equal(leerCuantas("somos 3"), 3);
  assert.equal(leerCuantas("somos 3 mañana a las 5"), 3);
  assert.equal(leerCuantas("2 personas"), 2);
  assert.equal(traeDiaUHora("somos dos"), false);
});

/* ── 7. Nombres ─────────────────────────────────────────────────────── */

test("7. «yo» con un perfil «Juan23» usa «Juan»; con «📱» o un correo queda pendiente (se le pregunta)", () => {
  assert.equal(nombreDeYo("Juan23"), "Juan");
  assert.equal(nombreDeYo("📱"), null);
  assert.equal(nombreDeYo("juan@gmail.com"), null);
  assert.deepEqual(leerNombresDetalle("yo y mi hijo Pedro", "Juan23")?.nombres, ["Juan", "Pedro"]);
  assert.deepEqual(leerNombresDetalle("yo y Diego", "📱")?.nombres, [null, "Diego"]);
  assert.equal(leerNombres("yo y Diego", "📱"), null, "la versión corta sigue diciendo «no sé»");
});

test("7. «De saul y diego» (como contestó el cliente real) y nombre + teléfono", () => {
  assert.deepEqual(leerNombres("De saul y diego", null), ["Saul", "Diego"]);
  assert.deepEqual(leerNombres("el de Juan y la de Ana", null), ["Juan", "Ana"]);
  const r = leerNombresDetalle("Saul, Diego 963 347 4730", null);
  assert.deepEqual(r?.nombres, ["Saul", "Diego"]);
  assert.equal(r?.telefono, true);
  const r2 = leerNombresDetalle("Saul 9633474730 y Diego +52 963 347 4731", null);
  assert.deepEqual(r2?.nombres, ["Saul", "Diego"]);
});

test("7. contraprueba: «para mí y Diego» sigue siendo quien escribe; sin teléfono no se avisa nada", () => {
  assert.deepEqual(leerNombres("para mí y Diego", "Saúl"), ["Saúl", "Diego"]);
  assert.equal(leerNombresDetalle("Carlos, Juan", null)?.telefono, false);
  assert.equal(leerNombres("https://x.com, Juan", null), null, "las ligas siguen sin pasar");
});

test("7. «¿Y tú cómo te llamas?»: los ya dichos viajan en 📝 y se leen de vuelta", () => {
  const ctx: MotorCtx = { ...EMPTY_CTX, p: 2, s: ["svc_cf"], t: "17:00" };
  const block = grupoBlock(ctx, null, FENIX, BARBEROS, { yaDichos: ["Diego"] });
  const flow = parseGrupoContext(`${block}\n\n${GRUPO_MARKS.yo} Escríbeme solo tu nombre.`, FENIX, BARBEROS, HOY);
  assert.ok(flow && flow.kind === "group");
  assert.equal(flow.paso, "yo");
  assert.deepEqual(flow.yaDichos, ["Diego"]);
  assert.deepEqual(flow.ctx.s, ["svc_cf"], "el servicio de «Corte + Facial» tampoco se pierde aquí");
  assert.equal(flow.ctx.t, "17:00");
});

/* ── 8. Huella del grupo (botón viejo) ───────────────────────────────── */

test("8. la huella cambia si cambian las personas o sus servicios; viaja en el id del «✅»", () => {
  const a: GrupoBot = { personas: [{ name: "Saúl", s: ["svc_cf"] }, { name: "Diego", s: ["svc_cc"] }] };
  const b: GrupoBot = { personas: [{ name: "Saúl", s: ["svc_cf"] }, { name: "Diego", s: ["svc_cf"] }] };
  const c: GrupoBot = { personas: [{ name: "Saúl", s: ["svc_cf"] }, { name: "Pedro", s: ["svc_cc"] }] };
  assert.notEqual(huellaGrupo(a), huellaGrupo(b));
  assert.notEqual(huellaGrupo(a), huellaGrupo(c));
  assert.equal(huellaGrupo(a), huellaGrupo({ personas: a.personas.map((x) => ({ ...x })) }), "estable");
  for (const g of [a, b, c]) {
    const h = huellaCorta(g);
    assert.ok(h >= 1 && h <= 200);
  }
  const id = encodeId("gk", { ...EMPTY_CTX, p: 2, d: "2026-12-01", t: "17:00", b: "any", c: `j${huellaGrupo(a)}` });
  const dec = decodeId(id);
  assert.ok(dec);
  assert.equal(dec.ctx.c, `j${huellaGrupo(a)}`);
  // El de un servicio: o = persona*1000 + huella corta, dentro de lo que decodeId acepta.
  const gs = decodeId(encodeId("gs", { ...EMPTY_CTX, p: 2, c: "svc_cc", o: 1000 + huellaCorta(a) }));
  assert.ok(gs);
  assert.equal(gs.ctx.o % 1000, huellaCorta(a));
});
