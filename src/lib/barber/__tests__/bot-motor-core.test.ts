import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EMPTY_CTX,
  botInHours,
  dayPeriod,
  decodeId,
  detectIntent,
  mencionaNoCita,
  plain,
  NO_CITA_PATRONES,
  flowContextBlock,
  parseFlowContext,
  encodeId,
  hourPicker,
  humanDate,
  humanTime,
  isMotorId,
  isPureGreeting,
  matchBarberByName,
  matchFaq,
  matchServicesByName,
  paginate,
  parseConfirmSummary,
  parseDateText,
  parseTimeText,
  yesNo,
} from "@/lib/barber/bot-motor-core";
import { normalizeBotSettings } from "@/lib/barber/bot-core";

// Miércoles 18 de noviembre de 2026.
const HOY = "2026-11-18";

describe("ids de botón", () => {
  it("ida y vuelta con todo lo elegido", () => {
    const ctx = { s: ["svcA", "svcB"], b: "barb1", d: "2026-11-20", t: "17:30", c: "cita9", o: 9 };
    const id = encodeId("hr", ctx);
    assert.ok(id.startsWith("bot:bk:"));
    assert.ok(id.length <= 200);
    assert.deepEqual(decodeId(id), { step: "hr", ctx });
  });
  it("vacío ↔ guiones", () => {
    const id = encodeId("nb");
    assert.deepEqual(decodeId(id), { step: "nb", ctx: EMPTY_CTX });
  });
  it("con tres servicios de 25 caracteres cabe en el límite de Meta", () => {
    const sv = ["a".repeat(25), "b".repeat(25), "c".repeat(25)];
    const id = encodeId("ok", { s: sv, b: "x".repeat(25), d: "2026-11-20", t: "09:00", c: "y".repeat(25), o: 18 });
    assert.ok(id.length <= 200, String(id.length));
    assert.ok(decodeId(id));
  });
  it("rechaza ids inventados o mal formados", () => {
    assert.equal(decodeId("bot:1"), null);
    assert.equal(decodeId("bot:bk:zz:-:-:-:-:-:0"), null);
    assert.equal(decodeId("bot:bk:dy:-:-:2026-13-45:-:-:0"), null);
    assert.equal(decodeId("bot:bk:hr:-:-:-:2599:-:0"), null);
    assert.equal(decodeId("bot:bk:sv:a b:-:-:-:-:0"), null);
    assert.equal(decodeId("bot:bk:sv:a.b.c.d:-:-:-:-:0"), null);
    assert.equal(decodeId("bot:bk:nb:-:-:-:-:-"), null);
    assert.equal(isMotorId("bot:3"), false);
    assert.equal(isMotorId(undefined), false);
  });
});

describe("intención", () => {
  const casos: Array<[string, ReturnType<typeof detectIntent>]> = [
    ["hola", "greeting"],
    ["Buenas tardes", "greeting"],
    ["hola buen día", "greeting"],
    ["quiero una cita", "book"],
    ["Quiero agendar un corte para mañana", "book"],
    ["¿tienen espacio el viernes?", "book"],
    ["hay disponibilidad hoy", "book"],
    // El caso real del 22-nov (ws6-t1): «tienes» (tú) también es pedir lugar, no ver «mis citas».
    ["Hola buenas tardes tienes citas para hoy?", "book"],
    ["¿Tienes lugar mañana?", "book"],
    ["tendrás espacio el sábado?", "book"],
    ["¿tengo cita mañana?", "mine"],
    ["necesito cambiar mi cita", "reschedule"],
    ["quiero reagendar", "reschedule"],
    ["cancelar mi cita porfa", "cancel"],
    ["ya no voy a poder ir", "cancel"],
    ["¿cuándo es mi cita?", "mine"],
    ["mis citas", "mine"],
    ["¿a qué hora abren?", "hours"],
    ["¿dónde están?", "address"],
    ["¿cuánto cuesta un corte?", "services"],
    ["me recomiendas una pomada para cabello rizado y que no se vea grasoso", null],
    ["", null],
  ];
  for (const [texto, esperado] of casos) {
    it(`«${texto}» → ${esperado}`, () => assert.equal(detectIntent(texto), esperado));
  }
  // «lugar / espacio / cupo» (ws6-t1, revisiones r2 y r3): lista NEGATIVA en toda la frase, rescatada por
  // CUALQUIER señal de cita (día, hora, número, servicio). Ante la duda, es cita. Baterías del revisor
  // (intent2.ts, intent3.ts) completas + las del autor.
  const LUGAR_ES_CITA = [
    "¿tienes lugar para que me atiendan?",
    "tienes espacio para atenderme?",
    "hay lugar para arreglarme el pelo?",
    "¿tienes lugar para un niño?",
    "¿tienes espacio para atender a mi hijo?",
    "¿tienes lugar para él?",
    "¿tienes espacio para pelarme?",
    "tendrás lugar para recibirme?",
    "Hola buenas tardes tienes citas para hoy?",
    "¿Tienes lugar mañana?",
    "tendrás espacio el sábado?",
    "¿tienes lugar hoy?",
    "tienes espacio mañana a las 5?",
    "¿tienes citas para hoy?",
    "¿tienes lugar para mañana?",
    "¿tienen espacio para un corte?",
    "¿hay lugar para mí el sábado?",
    "¿tienes espacio para dos?",
    "¿hay lugar para mi papá?",
    "tienes espacio para mi esposo",
    "hay cupo para la tarde?",
    "¿hay lugar para 2?",
    "tienes lugar para un fade",
    "tienes lugar para un corte de niño",
    "hay espacio para un arreglo de barba",
    "¿tienes espacio para hacerme un corte?",
    "¿hay lugar para mi hermano y para mí?",
    "hay lugar para un servicio completo?",
    "¿tienes espacio para un corte y barba hoy?",
    "¿tienes lugar para más tarde?",
    "¿tienes lugar para en la tarde?",
    "tienes espacio para un corte en la mañana",
    "¿hay lugar para la próxima semana?",
    "¿tienes lugar para mi?",
    "tienes lugar para ahorita?",
    "Buenas tardes, ¿tienes espacio para mí?",
    "¿tienen lugar para que me atiendan?",
    "¿tiene espacio para atenderme?",
    "hay lugar para un niño?",
    "¿tienes lugar hoy saliendo del trabajo?",
    "¿tienes espacio en la tarde al salir del trabajo?",
    "hay lugar despues del trabajo?",
    "¿hay lugar o tengo que esperar?",
    "tienes espacio ahorita? no me importa esperar",
    "¿hay lugar ahorita o hay que esperar mucho?",
    "¿tienes lugar mañana? ¿aceptas tarjeta?",
    "¿tienes espacio hoy a las 6? pago con tarjeta",
    "tienes lugar a las 5? llego en moto",
    "¿hay lugar hoy? voy en carro",
    "¿tienes espacio para un corte saliendo del trabajo?",
    "tienes lugar para dejarme listo para una boda?",
    "¿hay lugar hoy? ¿tienen estacionamiento?",
    "¿tienes espacio para hablar de mi corte? quiero agendar",
    "hay turno para hoy? te espero",
    "¿tienes lugar para mi hijo y para mí? te esperamos",
    "tienes lugar para un corte y te dejo mi nombre",
    "¿hay cupo para el sábado? llevo a mi perro, ¿se puede?",
    "¿Tienes espacio el viernes? trabajo hasta las 6",
    "¿Tendrás lugar mañana? salgo de trabajar a las 7",
    // r4 (intent4.ts)
    "¿hay lugar? pago con tarjeta",
    "¿tienes espacio? pago en efectivo",
    "¿tienes lugar? ¿cuánto hay que pagar?",
    "tienes espacio? este es mi cel",
    "¿hay lugar para atenderme? te dejo mi cel",
    "¿tienes lugar? ¿se puede pagar con transferencia?",
    "¿tienes espacio para mi y mi hijo? llevo la carriola",
    "¿hay lugar? llego en bici",
    "¿tienes espacio? para no hablar al rato",
    "¿hay espacio para que me arreglen? tengo una boda",
    "tienes lugar? quiero el mismo corte de la otra vez",
    "¿tienes lugar para dejar a mi hijo a que lo pelen?",
    "¿hay espacio? quiero que me rapen",
    "¿hay lugar para un afeitado clásico?",
    "¿hay lugar para un arreglo? voy con mi perro",
    "¿tienen lugar después de clases?",
  ];
  const LUGAR_NO_ES_CITA = [
    "tienes lugar donde estacionar?",
    "¿tienes lugar para cobrar con tarjeta?",
    "oye, tienes algún espacio para dejar mi bici?",
    "¿Tienes un espacio para platicar de una colaboración?",
    "hay lugar para estacionarse?",
    "¿tienes lugar de estacionamiento?",
    "¿hay espacio en la barbería para dejar la bici?",
    "hay lugar cerca para estacionar?",
    "tienes espacio para mi bici?",
    "¿tienes lugar para mi perro?",
    "¿tienes lugar para dejar mi carro mientras me cortan?",
    "¿tienen espacio para una silla de ruedas?",
    "¿hay lugar para esperar adentro?",
    "¿tienes espacio para platicar de una colaboración?",
    "¿tienes lugar para trabajar? soy barbero",
    "¿tienes espacio para un barbero más? busco trabajo",
    "¿hay espacio para meter la camioneta?",
    "¿tienes lugar para parquearme?",
    "¿tienes lugar para pagar con transferencia?",
    "tienes espacio para mi patineta?",
    "¿hay espacio para la carriola?",
    "¿tienes lugar de trabajo para un barbero?",
    "¿tienes espacio en tu local para rentar una silla?",
    "¿hay cupo en el curso de barbería?",
    "¿tienes lugar para vender mis productos?",
    "¿hay espacio para dejar mi mochila?",
    // r4 (intent4.ts)
    "¿hay estacionamiento? voy a las 5",
    "¿aceptan tarjeta?",
    "¿tienes espacio para guardar mi casco?",
    "¿hay lugar para meter mi bici?",
  ];
  // No son cita, pero el revisor acepta que caigan en el menú (error barato): «niños» casi siempre es «¿atienden
  // niños?»; con día, hora o número la frase se rescata como cita; «en la calle» y «mi acompañante» no se
  // distinguen por palabras de una cita.
  const LUGAR_EN_EL_MENU = [
    "¿hay espacio en la barbería para niños?",
    "¿tienes espacio para niños el sábado?",
    "¿tienes espacio para niños?",
    "¿hay lugar para estacionarse hoy?",
    "hay lugar para estacionar en la tarde?",
    "¿Tienen espacio para estacionar 2 autos?",
    "tienes lugar donde cargar mi cel ahorita",
    "¿hay lugar para que se siente mi acompañante?",
    "¿hay lugar en la calle?",
    // r4 (intent4.ts)
    "¿tienes lugar para dejar el carro hoy?",
    "¿hay lugar de estacionamiento el sábado?",
    "¿tienes espacio en tu agenda para una entrevista de trabajo?",
    "¿hay lugar para fumar?",
    "¿tienen espacio para que juegue mi hijo mientras?",
    "¿hay lugar donde sentarse?",
    "¿hay espacio para dar un curso el domingo?",
    "¿tienes lugar para mi carro mañana?",
  ];
  for (const f of LUGAR_ES_CITA) it(`cita: «${f}» → book`, () => assert.equal(detectIntent(f), "book"));
  for (const f of LUGAR_NO_ES_CITA) it(`no es cita: «${f}» → IA (null)`, () => assert.equal(detectIntent(f), null));
  for (const f of LUGAR_EN_EL_MENU) it(`aceptada en el menú: «${f}» → book`, () => assert.equal(detectIntent(f), "book"));
  // m1-r4: una palabra de la lista solo cuenta LIGADA a «lugar/espacio/cupo» en la misma oración
  // («¿hay lugar? pago con tarjeta» es cita). «¿aceptan tarjeta?» ni siquiera habla de lugar: IA.
  // Contrapeso (IDEA 1 de r3): CADA patrón de la lista negativa, solo, va a la IA; y metido en una frase de
  // cita con día y hora, sigue siendo cita. Un patrón nuevo sin ejemplo no puede entrar (la lista los pide).
  for (const { patron, ejemplo } of NO_CITA_PATRONES) {
    it(`contrapeso «${patron}»: «${ejemplo}» → IA; con día y hora → cita`, () => {
      assert.ok(mencionaNoCita(plain(ejemplo)), `el ejemplo dispara el patrón: ${ejemplo}`);
      assert.equal(detectIntent(`¿${ejemplo}?`), null);
      assert.equal(detectIntent(`¿hay lugar hoy a las 5? ${ejemplo}`), "book");
      assert.equal(detectIntent(`¿${ejemplo}? quiero un corte el viernes`), "book");
    });
  }
  it("«hola quiero una cita» es cita, no solo saludo", () => {
    assert.equal(isPureGreeting("hola quiero una cita"), false);
    assert.equal(detectIntent("hola quiero una cita"), "book");
  });
  it("sí/no", () => {
    assert.equal(yesNo("Sí, agéndala"), "si");
    assert.equal(yesNo("ok"), "si");
    assert.equal(yesNo("mejor no"), "no");
    assert.equal(yesNo("el jueves"), null);
    assert.equal(yesNo("sí pero a las 6"), null, "una frase larga no confirma nada");
    assert.equal(yesNo("no sé qué corte quiero"), null);
    assert.equal(yesNo("claro que sí"), "si");
    // Un «no»/«sí» solo vale si es LA frase (o con «gracias»); lo demás cambia día u hora.
    assert.equal(yesNo("no, gracias"), "no");
    assert.equal(yesNo("No."), "no");
    assert.equal(yesNo("no el viernes"), null);
    assert.equal(yesNo("no, mejor a las 6"), null);
    assert.equal(yesNo("sí el viernes"), null);
  });
});

describe("fechas (hoy = miércoles 18-nov-2026)", () => {
  const casos: Array<[string, string | null]> = [
    ["hoy", "2026-11-18"],
    ["mañana", "2026-11-19"],
    ["pasado mañana", "2026-11-20"],
    ["el viernes", "2026-11-20"],
    ["el miércoles", "2026-11-25"],
    ["el viernes de la próxima semana", "2026-11-27"],
    ["el 25", "2026-11-25"],
    ["el 10", "2026-12-10"],
    ["20 de noviembre", "2026-11-20"],
    ["5 de enero", "2027-01-05"],
    ["20/11", "2026-11-20"],
    ["en 3 días", "2026-11-21"],
    ["en dos semanas", "2026-12-02"],
    ["en la mañana", null],
    ["un corte", null],
  ];
  for (const [texto, esperado] of casos) {
    it(`«${texto}» → ${esperado}`, () => assert.equal(parseDateText(texto, HOY), esperado));
  }
  it("una fecha que pasó hace poco se deja pasada (el flujo lo dice)", () => {
    assert.equal(parseDateText("10 de noviembre", HOY), "2026-11-10");
  });
  it("fecha imposible", () => {
    assert.equal(parseDateText("31 de febrero", HOY), null);
  });
});

describe("horas", () => {
  it("a las 5 → tarde primero, mañana después", () => {
    assert.deepEqual(parseTimeText("a las 5"), { candidates: ["17:00", "05:00"], exact: false });
  });
  it("a las 10 → mañana primero", () => {
    assert.deepEqual(parseTimeText("a las 10"), { candidates: ["10:00", "22:00"], exact: false });
  });
  it("5 pm / 5:30 pm / 17:30 / 10 am", () => {
    assert.deepEqual(parseTimeText("5 pm"), { candidates: ["17:00"], exact: true });
    assert.deepEqual(parseTimeText("5:30 pm"), { candidates: ["17:30"], exact: true });
    assert.deepEqual(parseTimeText("17:30"), { candidates: ["17:30"], exact: true });
    assert.deepEqual(parseTimeText("10 am"), { candidates: ["10:00"], exact: true });
  });
  it("a las 4 de la tarde / y media / medio día", () => {
    assert.deepEqual(parseTimeText("a las 4 de la tarde"), { candidates: ["16:00"], exact: true });
    assert.deepEqual(parseTimeText("a las 4 y media"), { candidates: ["16:30", "04:30"], exact: false });
    assert.deepEqual(parseTimeText("al medio día"), { candidates: ["12:00"], exact: true });
  });
  it("sin hora → null; periodo del día", () => {
    assert.equal(parseTimeText("un corte"), null);
    assert.equal(parseTimeText("el 25"), null);
    assert.equal(dayPeriod("por la tarde"), "tarde");
    assert.equal(dayPeriod("en la mañana"), "manana");
    assert.equal(dayPeriod("mañana"), null);
  });
  it("«mañana a las 5» no confunde mañana con turno", () => {
    assert.equal(parseDateText("mañana a las 5", HOY), "2026-11-19");
    assert.equal(parseTimeText("mañana a las 5")?.candidates[0], "17:00");
  });
});

describe("servicios y barberos por nombre", () => {
  const servicios = [
    { id: "s1", name: "Corte de caballero" },
    { id: "s2", name: "Corte niño" },
    { id: "s3", name: "Barba" },
    { id: "s4", name: "Corte y barba" },
  ];
  it("nombre completo", () => {
    assert.deepEqual(matchServicesByName("quiero una barba", servicios), { ids: ["s3"], candidates: [] });
  });
  it("el más específico gana", () => {
    assert.deepEqual(matchServicesByName("corte y barba", servicios).ids, ["s4"]);
  });
  it("«un corte» es ambiguo: devuelve candidatos", () => {
    const r = matchServicesByName("quiero un corte", servicios);
    assert.deepEqual(r.ids, []);
    assert.deepEqual(r.candidates.map((s) => s.id).sort(), ["s1", "s2", "s4"]);
  });
  it("barbero por nombre", () => {
    const bs = [{ id: "b1", name: "Beto" }, { id: "b2", name: "Luis Ángel" }];
    assert.equal(matchBarberByName("con beto mañana", bs)?.id, "b1");
    assert.equal(matchBarberByName("con luis", bs)?.id, "b2");
    assert.equal(matchBarberByName("con alguien", bs), null);
  });
});

describe("preguntas frecuentes", () => {
  const faqs = normalizeBotSettings({
    faqs: [
      { id: "1", question: "¿Aceptan tarjeta?", answer: "Sí, todas.", enabled: true },
      { id: "2", question: "¿Tienen estacionamiento?", answer: "Sí, gratis.", enabled: true },
      { id: "3", question: "¿Hacen cortes a domicilio?", answer: "No.", enabled: false },
    ],
  }).faqs;
  it("coincide por palabras", () => {
    assert.equal(matchFaq("aceptan tarjeta de crédito?", faqs)?.id, "1");
    assert.equal(matchFaq("tienen estacionamiento", faqs)?.id, "2");
  });
  it("ignora las apagadas y las que no vienen al caso", () => {
    assert.equal(matchFaq("hacen cortes a domicilio", faqs), null);
    assert.equal(matchFaq("hola", faqs), null);
    assert.equal(matchFaq("ta", faqs), null);
  });
});

describe("horario del bot", () => {
  const base = normalizeBotSettings({});
  const custom = normalizeBotSettings({ hours: { mode: "custom", startMinute: 600, endMinute: 1200, days: [1, 2, 3, 4, 5] } });
  it("siempre / ventana propia", () => {
    assert.equal(botInHours(base, [], 0, 30), true);
    assert.equal(botInHours(custom, [], 3, 700), true);
    assert.equal(botInHours(custom, [], 3, 1300), false);
    assert.equal(botInHours(custom, [], 0, 700), false);
  });
  it("usar el horario de la barbería", () => {
    const s = normalizeBotSettings({ useShopHours: true, hours: { mode: "custom", startMinute: 0, endMinute: 10, days: [] } });
    const rows = [{ dayOfWeek: 3, startMinute: 600, endMinute: 1200 }];
    assert.equal(botInHours(s, rows, 3, 700), true);
    assert.equal(botInHours(s, rows, 3, 1300), false);
    assert.equal(botInHours(s, rows, 4, 700), false);
    // sin turnos cargados nunca se le dice «cerrado»
    assert.equal(botInHours(s, [], 4, 700), true);
  });
});

describe("formato y listas", () => {
  it("fecha y hora humanas", () => {
    assert.equal(humanDate("2026-11-18"), "miércoles 18 de noviembre");
    assert.equal(humanTime("14:30"), "2:30 pm");
    assert.equal(humanTime("09:00"), "9 am");
    assert.equal(humanTime("00:00"), "12 am");
  });
  it("paginación: 9 + «ver más» cuando no caben", () => {
    const xs = Array.from({ length: 25 }, (_, i) => i);
    const a = paginate(xs, 0);
    assert.equal(a.page.length, 9);
    assert.equal(a.more, true);
    assert.equal(a.next, 9);
    const c = paginate(xs, 18);
    assert.equal(c.page.length, 7);
    assert.equal(c.more, false);
    assert.equal(paginate(xs.slice(0, 10), 0).page.length, 10);
  });
});

describe("un «sí» escrito a la confirmación", () => {
  const servicios = [{ id: "s1", name: "Corte de caballero" }, { id: "s2", name: "Barba" }];
  const barberos = [{ id: "b1", name: "Beto" }];
  it("lee de vuelta el resumen que el motor mandó", () => {
    const body = "Va tu cita así:\n✂️ Corte de caballero + Barba\n👤 con Beto\n🗓️ jueves 19 de noviembre, 5:30 pm\n💵 $300\n¿La agendo?\n🔘 Opciones: ✅ Sí, agéndala";
    assert.deepEqual(parseConfirmSummary(body, servicios, barberos, HOY), {
      s: ["s1", "s2"], b: "b1", d: "2026-11-19", t: "17:30", c: null, o: 0,
    });
  });
  it("sin barbero elegido es «cualquiera»; mediodía y 12 am", () => {
    const body = "Va tu cita así:\n✂️ Barba\n👤 con el primer barbero libre\n🗓️ viernes 20 de noviembre, 12 pm\n¿La agendo?";
    const r = parseConfirmSummary(body, servicios, barberos, HOY);
    assert.equal(r?.b, "any");
    assert.equal(r?.t, "12:00");
  });
  it("si no es un resumen del motor o un servicio ya no existe, no inventa nada", () => {
    assert.equal(parseConfirmSummary("hola", servicios, barberos, HOY), null);
    const body = "Va tu cita así:\n✂️ Tinte\n👤 con Beto\n🗓️ jueves 19 de noviembre, 5 pm";
    assert.equal(parseConfirmSummary(body, servicios, barberos, HOY), null);
  });
  it("«cancélala» y «cancela mi cita» son cancelar", () => {
    assert.equal(detectIntent("mejor cancélala porfa"), "cancel");
    assert.equal(detectIntent("cancélala"), "cancel");
  });
});

describe("escribir a media cita: leer de vuelta el selector", () => {
  const servicios = [{ id: "s1", name: "Corte de caballero" }, { id: "s2", name: "Barba" }];
  const barberos = [{ id: "b1", name: "Beto" }, { id: "b2", name: "Luis" }];
  it("el bloque ✂️ 👤 🗓️ se lee de vuelta y da el mismo contexto", () => {
    const ctx = { s: ["s1", "s2"], b: "b1", d: "2026-11-19", t: null, c: null, o: 0 };
    const bloque = flowContextBlock(ctx, servicios, barberos);
    assert.equal(bloque, "✂️ Corte de caballero + Barba\n👤 con Beto\n🗓️ jueves 19 de noviembre");
    const r = parseFlowContext(`${bloque}\n\n¿Qué día te acomoda?`, servicios, barberos, HOY);
    assert.deepEqual(r, { kind: "book", ctx: { ...ctx, t: null } });
  });
  it("con hora, cualquiera y el periodo ya elegido", () => {
    const body = "✂️ Barba\n👤 con el primer barbero libre\n🗓️ viernes 20 de noviembre\n\nHorarios libres del viernes 20 de noviembre (tarde). ¿A qué hora? Elige una o escríbeme la hora.";
    const r = parseFlowContext(body, servicios, barberos, HOY);
    assert.deepEqual(r, { kind: "book", ctx: { s: ["s2"], b: "any", d: "2026-11-20", t: null, c: null, o: 2000 } });
    const confirm = "Va tu cita así:\n✂️ Barba\n👤 con Luis\n🗓️ viernes 20 de noviembre, 5:30 pm\n¿La agendo?";
    assert.equal((parseFlowContext(confirm, servicios, barberos, HOY) as any).ctx.t, "17:30");
  });
  it("mover una cita y elegir cuál", () => {
    const mover = "🔁 Cita del jueves 19 de noviembre a las 5 pm\n\nHorarios libres del viernes 20 de noviembre. ¿A qué hora la movemos? Elige una o escríbeme la hora.";
    assert.deepEqual(parseFlowContext(mover, servicios, barberos, HOY), {
      kind: "move", when: "jueves 19 de noviembre a las 5 pm", d: "2026-11-20", step: "hour",
    });
    const dias = "🔁 Cita del jueves 19 de noviembre a las 5 pm\n\nTu cita es el jueves 19 de noviembre a las 5 pm. ¿A qué día la movemos? Elige uno o escríbeme el día.";
    assert.equal((parseFlowContext(dias, servicios, barberos, HOY) as any).step, "day");
    assert.deepEqual(parseFlowContext("¿Cuál cita quieres cancelar?", servicios, barberos, HOY), { kind: "pick", action: "cn" });
  });
  it("un mensaje que no es un selector no es un flujo", () => {
    assert.equal(parseFlowContext("✅ Tu cita quedó confirmada para el jueves.", servicios, barberos, HOY), null);
    assert.equal(parseFlowContext("¡Hola! Soy el bot", servicios, barberos, HOY), null);
    assert.equal(parseFlowContext(null, servicios, barberos, HOY), null);
  });
});

describe("horas: mañana / tarde / noche y paginación", () => {
  const rejilla: string[] = [];
  for (let m = 10 * 60; m < 20 * 60; m += 15) rejilla.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);

  it("con 9 o menos horas se enseñan todas, sin periodos", () => {
    const r = hourPicker(["10:00", "11:00", "12:00"], 0);
    assert.equal(r.kind, "rows");
    if (r.kind === "rows") assert.deepEqual(r.page, ["10:00", "11:00", "12:00"]);
  });
  it("con la rejilla de 15 min pregunta primero el periodo (solo los que tienen lugar)", () => {
    const r = hourPicker(rejilla, 0);
    assert.equal(r.kind, "periods");
    if (r.kind === "periods") {
      assert.deepEqual(r.periods.map((p) => p.period), [1, 2, 3]);
      assert.equal(r.periods[0].description, "10 am a 11:45 am");
    }
    const soloTarde = hourPicker(rejilla.filter((t) => t >= "12:00" && t < "18:00"), 0);
    assert.equal(soloTarde.kind, "rows", "con un solo periodo no hace falta preguntar");
  });
  it("dentro del periodo salen las :00 y :30, paginadas, y todas son del periodo", () => {
    const r = hourPicker(rejilla, 2000);
    assert.equal(r.kind, "rows");
    if (r.kind === "rows") {
      assert.ok(r.page.every((t) => t >= "12:00" && t < "18:00" && (t.endsWith(":00") || t.endsWith(":30"))));
      assert.equal(r.page.length, 9);
      assert.equal(r.more, true);
      assert.equal(r.nextO, 2009);
      const r2 = hourPicker(rejilla, r.nextO);
      assert.equal(r2.kind, "rows");
      if (r2.kind === "rows") assert.deepEqual(r2.page, ["16:30", "17:00", "17:30"]);
    }
  });
  it("el id con periodo y desplazamiento sobrevive a la ida y vuelta", () => {
    const id = encodeId("dy", { d: "2026-11-20", o: 2009 });
    assert.equal(decodeId(id)?.ctx.o, 2009);
    assert.equal(decodeId(encodeId("dy", { o: 4000 }))?.ctx.o ?? null, null);
  });
});
