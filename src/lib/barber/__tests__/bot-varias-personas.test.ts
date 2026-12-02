/**
 * Bot de barber: citas de VARIAS PERSONAS (ws6-t2, 1-dic-2026) — la parte que
 * decide, sin base.
 *
 * Correr:
 *   npx tsx --test src/lib/barber/__tests__/bot-varias-personas.test.ts
 *
 * Lo que se afirma:
 *  · «dos lugares», «somos 3», «para mí y mi hijo», «¿tienes lugar para dos?»
 *    (también transcrito de una nota de voz) son varias personas, con su número;
 *  · sin número claro («2 cortes», «para mí y mis hijos», «para nosotros»,
 *    «voy con mi hijo») se pregunta;
 *  · CONTRAPRUEBA: «dos cortes de pelo para mí», «un corte para mi hijo», las
 *    horas («para las 2», «a las 5»), las fechas («para el 3») y los lugares de
 *    estacionamiento NO son grupo; la cita de una persona no cambia;
 *  · el caso real de Fénix («Me puedes apartar dos lugares a las 5») ya es
 *    pedir cita para el motor (antes se iba a la IA);
 *  · los nombres se leen de «Carlos, Juan», «yo y mi hijo Pedro»…;
 *  · el id de una persona es EL MISMO de siempre (ni un carácter cambia) y el
 *    del grupo lleva `:g<p>`; los ids viejos se siguen leyendo;
 *  · el bloque 👥 se escribe y se lee de vuelta igual (nombres, servicios, día,
 *    hora, barbero y cómo caben);
 *  · «Lo mismo para todos» llena a los que faltan con lo de la primera persona;
 *  · cada quien su servicio: lo que se busca libre (juntos = el más largo,
 *    seguidas = la suma) y con todos iguales, lo mismo que el grupo de siempre;
 *  · la página de reservas no puede mandar servicios por acompañante; el bot sí.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_CTX,
  GRUPO_CONFIRM_HEADER,
  GRUPO_LINEA_MODO,
  GRUPO_LO_MISMO,
  decodeId,
  detectIntent,
  detectarPersonas,
  diceLoMismo,
  encodeId,
  grupoBlock,
  leerCuantas,
  leerNombres,
  limpiarNombre,
  parseFlowContext,
  parseGrupoContext,
  ponerServicio,
  sinServicio,
  type GrupoBot,
  type MotorCtx,
} from "../bot-motor-core";
import { duracionesDelGrupo, duracionesSeguidas, horariosEnFila, leerGrupo } from "../grupo-core";

const HOY = "2026-12-01"; // martes
const SERVICIOS = [
  { id: "svc_corte", name: "Corte de caballero" },
  { id: "svc_barba", name: "Barba" },
  { id: "svc_nino", name: "Corte de niño" },
];
const BARBEROS = [
  { id: "bar_beto", name: "Beto" },
  { id: "bar_luis", name: "Luis" },
];

/* ── Detectar varias personas ───────────────────────────────────────── */

test("número claro de personas: lugares, somos, para N, ambos, mí + acompañantes", () => {
  const casos: [string, number][] = [
    ["Me puedes apartar dos lugares a las 5", 2],
    ["🎤 Nota de voz: me apartas 2 lugares para mañana", 2],
    ["somos 3", 3],
    ["somos 3, ¿tienen lugar hoy?", 3],
    ["seríamos cuatro", 4],
    ["¿Tienes lugar para dos?", 2],
    ["una cita para 3 a las 5", 3],
    ["para los dos", 2],
    ["ambos queremos corte", 2],
    ["quiero cita para mí y mi hijo", 2],
    ["mi hijo y yo queremos corte", 2],
    ["para mí y mis dos hijos", 3],
    ["corte para mi hijo y mi sobrino", 2],
    ["a las 5 y media para mi y mi amigo", 2],
    ["dos lugares para mí y mi hermano", 2],
    ["somos 6", 6],
  ];
  for (const [texto, n] of casos) assert.equal(detectarPersonas(texto), n, texto);
});

test("varias sin número claro: se pregunta", () => {
  for (const texto of [
    "2 cortes",
    "quiero tres cortes mañana",
    "para mí y mis hijos",
    "para nosotros",
    "voy con mi hijo",
    "un lugar para mí y mi hermano", // dice 1 pero nombra a 2
    "dos citas a las 5",
  ]) {
    assert.equal(detectarPersonas(texto), "preguntar", texto);
  }
});

test("CONTRAPRUEBA: una sola persona, horas, fechas y lugares que no son cita → null", () => {
  for (const texto of [
    "dos cortes de pelo para mí",
    "quiero dos cortes para mi",
    "un corte para mi hijo",
    "quiero una cita",
    "quiero un corte a las 5",
    "agendame a las 2",
    "una cita para 2 pm",
    "cita para el 2",
    "quiero cita para el 3 de diciembre",
    "vamos a las 5",
    "somos las 5:30?",
    "hay dos lugares de estacionamiento?",
    "¿tienes lugar para dos autos?",
    "un lugar para mañana",
    "corte y barba para mí",
  ]) {
    assert.equal(detectarPersonas(texto), null, texto);
  }
});

test("el caso de Fénix ya es pedir cita (gratis, sin IA); «son 2 cortes, ¿cuánto es?» no lo es", () => {
  assert.equal(detectIntent("Me puedes apartar dos lugares a las 5"), "book");
  assert.equal(detectIntent("🎤 Nota de voz: ¿me apartas dos lugares para hoy?"), "book");
  assert.equal(detectIntent("somos 3, ¿nos pueden atender?"), "book");
  assert.notEqual(detectIntent("son 2 cortes, ¿cuánto es?"), "book");
  // Lo de antes sigue igual.
  assert.equal(detectIntent("quiero una cita"), "book");
  assert.equal(detectIntent("quiero cancelar mi cita"), "cancel");
  assert.equal(detectIntent("hola"), "greeting");
});

test("la respuesta a «¿Cuántas personas son?»", () => {
  assert.equal(leerCuantas("2"), 2);
  assert.equal(leerCuantas("tres"), 3);
  assert.equal(leerCuantas("somos 4"), 4);
  assert.equal(leerCuantas("solo yo"), 1);
  assert.equal(leerCuantas("nomás yo"), 1);
  assert.equal(leerCuantas("uno"), 1);
  assert.equal(leerCuantas("5"), 5);
  assert.equal(leerCuantas("no sé"), null);
  assert.equal(leerCuantas("¿cuánto cuesta el corte de caballero y la barba juntos?"), null);
});

/* ── Nombres ────────────────────────────────────────────────────────── */

test("los nombres de cada quien", () => {
  assert.deepEqual(leerNombres("Carlos, Juan", null), ["Carlos", "Juan"]);
  assert.deepEqual(leerNombres("carlos y juan", null), ["Carlos", "Juan"]);
  assert.deepEqual(leerNombres("José María y Ana", null), ["José María", "Ana"]);
  assert.deepEqual(leerNombres("carlos\njuan\npedro", null), ["Carlos", "Juan", "Pedro"]);
  assert.deepEqual(leerNombres("yo y mi hijo Pedro", "Rafael Gómez"), ["Rafael Gómez", "Pedro"]);
  assert.deepEqual(leerNombres("yo soy Rafa, mi hermano Beto", null), ["Rafa", "Beto"]);
  assert.deepEqual(leerNombres("se llaman Carlos e Iván", null), ["Carlos", "Iván"]);
  assert.deepEqual(leerNombres("🎤 Nota de voz: Carlos y Juan", null), ["Carlos", "Juan"]);
  // Lo que no es nombre: se vuelve a pedir.
  assert.equal(leerNombres("no sé", null), null);
  assert.equal(leerNombres("yo y Juan", null), null, "sin saber cómo se llama quien escribe, «yo» no es un nombre");
  assert.equal(leerNombres("https://x.com, Juan", null), null);
  assert.equal(limpiarNombre("juan pérez"), "Juan Pérez");
  assert.equal(limpiarNombre("•— Juan"), "Juan", "las marcas del bloque no pueden colarse en un nombre");
  assert.equal(limpiarNombre("sí"), null);
});

/* ── Ids ────────────────────────────────────────────────────────────── */

test("el id de UNA persona no cambia ni un carácter; el del grupo lleva :g<p>", () => {
  const ctx: MotorCtx = { s: ["svc_corte"], b: "any", d: "2026-12-02", t: "17:00", c: null, o: 0 };
  assert.equal(encodeId("ok", ctx), "bot:bk:ok:svc_corte:any:2026-12-02:1700:-:0");
  assert.equal(encodeId("ok", { ...ctx, p: 0 }), "bot:bk:ok:svc_corte:any:2026-12-02:1700:-:0");
  const g = encodeId("gk", { ...ctx, p: 3, c: "j" });
  assert.equal(g, "bot:bk:gk:svc_corte:any:2026-12-02:1700:j:0:g3");
  assert.deepEqual(decodeId(g), { step: "gk", ctx: { ...ctx, c: "j", p: 3 } });
  // Un id viejo (de antes del grupo) se sigue leyendo, sin `p`.
  const viejo = decodeId("bot:bk:hr:svc_corte:any:2026-12-02:1700:-:0");
  assert.deepEqual(viejo, { step: "hr", ctx });
  assert.equal("p" in (viejo?.ctx ?? {}), false);
  // Basura: más de 4, 0, forma rara.
  assert.equal(decodeId("bot:bk:gp:-:-:-:-:-:0:g5"), null);
  assert.equal(decodeId("bot:bk:gp:-:-:-:-:-:0:g0"), null);
  assert.equal(decodeId("bot:bk:gp:-:-:-:-:-:0:x2"), null);
  assert.equal(decodeId("bot:bk:gp:-:-:-:-:-:0:g2:extra"), null);
  // El servicio de la persona 3 (o = 2000) con «lo mismo para todos».
  assert.deepEqual(decodeId(encodeId("gs", { ...EMPTY_CTX, p: 3, c: GRUPO_LO_MISMO, o: 2000 }))?.ctx, {
    ...EMPTY_CTX, p: 3, c: GRUPO_LO_MISMO, o: 2000,
  });
});

/* ── El bloque 👥 ida y vuelta ───────────────────────────────────────── */

test("bloque 👥: se escribe y se lee igual (nombres, servicios, barbero, día, hora, modo)", () => {
  const g: GrupoBot = {
    personas: [
      { name: "Carlos", s: ["svc_corte"] },
      { name: "Juan Pérez", s: ["svc_corte", "svc_barba"] },
      { name: "Pedro", s: [] },
    ],
  };
  const ctx: MotorCtx = { ...EMPTY_CTX, s: ["svc_corte"], b: "bar_luis", d: "2026-12-04", t: "17:30", p: 3 };
  const block = grupoBlock(ctx, g, SERVICIOS, BARBEROS, { modo: "s" });
  assert.equal(
    block,
    [
      "👥 3 personas:",
      "• Carlos — Corte de caballero",
      "• Juan Pérez — Corte de caballero ➕ Barba",
      "• Pedro",
      "👤 con Luis",
      "🗓️ viernes 4 de diciembre, 5:30 pm",
      GRUPO_LINEA_MODO.s,
    ].join("\n"),
  );
  const texto = `${GRUPO_CONFIRM_HEADER}\n${block}\n💵 $500 en total\n¿Las agendo?\n🔘 Opciones: ✅ Sí, agéndalas · 🕒 Otro horario · ✖️ Mejor no`;
  const flow = parseFlowContext(texto, SERVICIOS, BARBEROS, HOY);
  assert.ok(flow && flow.kind === "group");
  assert.equal(flow.paso, "confirm");
  assert.deepEqual(flow.g, g);
  assert.equal(flow.ctx.p, 3);
  assert.deepEqual(flow.ctx.s, ["svc_corte"]);
  assert.equal(flow.ctx.b, "bar_luis");
  assert.equal(flow.ctx.d, "2026-12-04");
  assert.equal(flow.ctx.t, "17:30");
  assert.equal(flow.ctx.c, "s");
  assert.equal(sinServicio(flow.g as GrupoBot), 2);
});

test("bloque 👥 sin nombres todavía, y la hora dicha sin día (🕒)", () => {
  const ctx: MotorCtx = { ...EMPTY_CTX, t: "17:00", p: 2 };
  const block = grupoBlock(ctx, null, SERVICIOS, BARBEROS);
  assert.equal(block, "👥 2 personas\n🕒 5 pm");
  const flow = parseGrupoContext(`${block}\n\n¿Cómo se llaman? Escríbeme los 2 nombres…`, SERVICIOS, BARBEROS, HOY);
  assert.ok(flow && flow.kind === "group");
  assert.equal(flow.paso, "names");
  assert.equal(flow.g, null);
  assert.equal(flow.ctx.p, 2);
  assert.equal(flow.ctx.t, "17:00");
  // El servicio que ya dijo («dos lugares para corte») no se pierde mientras se piden los nombres.
  const conServicio = grupoBlock({ ...ctx, s: ["svc_corte"] }, null, SERVICIOS, BARBEROS);
  assert.equal(conServicio, "👥 2 personas\n✂️ Corte de caballero\n🕒 5 pm");
  const f2 = parseGrupoContext(`${conServicio}\n\n¿Cómo se llaman?`, SERVICIOS, BARBEROS, HOY);
  assert.ok(f2 && f2.kind === "group");
  assert.deepEqual(f2.ctx.s, ["svc_corte"]);
});

test("«¿Cuántas personas son?» se lee con lo que ya dijo (✂️, 🗓️)", () => {
  const ctx: MotorCtx = { ...EMPTY_CTX, s: ["svc_corte"], d: "2026-12-02" };
  const texto = `${grupoBlock(ctx, null, SERVICIOS, BARBEROS)}\n\n¿Cuántas personas son? Elige o escríbeme el número.`;
  const flow = parseFlowContext(texto, SERVICIOS, BARBEROS, HOY);
  assert.ok(flow && flow.kind === "group");
  assert.equal(flow.paso, "count");
  assert.deepEqual(flow.ctx.s, ["svc_corte"]);
  assert.equal(flow.ctx.d, "2026-12-02");
  assert.equal(flow.ctx.p, undefined);
});

test("un selector de UNA persona se sigue leyendo como siempre (no es grupo)", () => {
  const flow = parseFlowContext("✂️ Corte de caballero\n👤 con Beto\n\n¿Qué día te acomoda? Elige uno…", SERVICIOS, BARBEROS, HOY);
  assert.ok(flow && flow.kind === "book");
});

test("un bloque 👥 manipulado o de otra barbería no se acepta", () => {
  const malo = "👥 2 personas:\n• Carlos — Servicio que no existe\n• Juan\n\n¿Qué servicio para Juan?";
  assert.equal(parseGrupoContext(malo, SERVICIOS, BARBEROS, HOY), null);
  const demasiadas = "👥 7 personas\n\n¿Cómo se llaman?";
  assert.equal(parseGrupoContext(demasiadas, SERVICIOS, BARBEROS, HOY), null);
  // Faltan renglones: no hay grupo que seguir (se vuelven a pedir los nombres).
  const incompleto = parseGrupoContext("👥 3 personas:\n• Carlos\n• Juan\n\n¿Qué servicio para Carlos?", SERVICIOS, BARBEROS, HOY);
  assert.ok(incompleto && incompleto.kind === "group");
  assert.equal(incompleto.g, null);
});

/* ── Servicio de cada quien ─────────────────────────────────────────── */

test("«Lo mismo para todos» llena a los que faltan con lo de la primera persona", () => {
  const g: GrupoBot = {
    personas: [
      { name: "Carlos", s: ["svc_corte", "svc_barba"] },
      { name: "Juan", s: [] },
      { name: "Luis", s: ["svc_nino"] },
      { name: "Pedro", s: [] },
    ],
  };
  const r = ponerServicio(g, 1, GRUPO_LO_MISMO);
  assert.deepEqual(r.personas.map((x) => x.s), [["svc_corte", "svc_barba"], ["svc_corte", "svc_barba"], ["svc_nino"], ["svc_corte", "svc_barba"]]);
  assert.deepEqual(g.personas[1].s, [], "no muta el original");
  assert.deepEqual(ponerServicio(g, 1, ["svc_nino"]).personas[1].s, ["svc_nino"]);
  assert.ok(diceLoMismo("lo mismo"));
  assert.ok(diceLoMismo("Igual para todos, porfa"));
  assert.ok(!diceLoMismo("barba"));
});

/* ── Cada quien su servicio: qué se busca libre ─────────────────────── */

test("duracionesDelGrupo: juntos = el más largo; seguidas = la suma (con minutos propios por barbero)", () => {
  const corte = { durationMin: 30, durationByBarber: new Map([["beto", 40]]) };
  const barba = { durationMin: 20, durationByBarber: new Map([["luis", 15]]) };
  assert.deepEqual(duracionesDelGrupo([corte, barba], "juntos"), {
    durationMin: 30,
    durationByBarber: new Map([["beto", 40], ["luis", 30]]),
  });
  assert.deepEqual(duracionesDelGrupo([corte, barba], "seguidas"), {
    durationMin: 50,
    durationByBarber: new Map([["beto", 60], ["luis", 45]]),
  });
  // Todos iguales: lo mismo que el grupo de siempre.
  const iguales = [corte, corte, corte];
  assert.deepEqual(duracionesDelGrupo(iguales, "seguidas"), duracionesSeguidas(30, corte.durationByBarber, 3));
  assert.deepEqual(duracionesDelGrupo(iguales, "juntos"), { durationMin: 30, durationByBarber: new Map([["beto", 40]]) });
});

test("horariosEnFila: una tras otra con lo que tarda cada quien", () => {
  const t0 = new Date("2026-12-02T23:00:00Z");
  const h = horariosEnFila(t0, [30, 20, 45]);
  assert.deepEqual(
    h.map((x) => [x.startAt.toISOString(), x.endAt.toISOString()]),
    [
      ["2026-12-02T23:00:00.000Z", "2026-12-02T23:30:00.000Z"],
      ["2026-12-02T23:30:00.000Z", "2026-12-02T23:50:00.000Z"],
      ["2026-12-02T23:50:00.000Z", "2026-12-03T00:35:00.000Z"],
    ],
  );
});

test("leerGrupo: la página no puede mandar servicios por acompañante; el bot sí", () => {
  const raw = { mode: "seguidas", companions: [{ name: "Juan", serviceIds: ["svc_barba"] }, "Pedro"] };
  assert.equal(leerGrupo(raw, { web: true }), "bad");
  assert.deepEqual(leerGrupo(raw, { web: false }), {
    modo: "seguidas",
    companions: ["Juan", "Pedro"],
    servicios: [["svc_barba"], null],
  });
  // Solo nombres (como siempre): sin `servicios`.
  assert.deepEqual(leerGrupo({ mode: "juntos", companions: ["Juan"] }, { web: false }), { modo: "juntos", companions: ["Juan"] });
  assert.deepEqual(leerGrupo({ mode: "juntos", companions: [{ name: "Juan" }] }, { web: false }), { modo: "juntos", companions: ["Juan"] });
  // Ids raros o de más: se rechaza.
  assert.equal(leerGrupo({ mode: "juntos", companions: [{ name: "Juan", serviceIds: ["a b"] }] }, { web: false }), "bad");
  assert.equal(leerGrupo({ mode: "juntos", companions: [{ name: "Juan", serviceIds: "svc" }] }, { web: false }), "bad");
  assert.equal(
    leerGrupo({ mode: "juntos", companions: [{ name: "Juan", serviceIds: ["a", "b", "c", "d", "e", "f", "g"] }] }, { web: false }),
    "bad",
  );
});
