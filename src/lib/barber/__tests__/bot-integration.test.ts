// Integración del BOT contra Postgres REAL.
//
// Lo que esta ola promete no se puede fingir con mocks: "el bot nunca
// inventa un hueco" y "dos clientes no se llevan el mismo horario" son
// garantías de la BASE DE DATOS (candado por día + recálculo dentro de la
// transacción + la constraint EXCLUDE de T1). Por eso esto corre contra
// Postgres de verdad.
//
// Agendar, mover y cancelar ya NO los hace el modelo: los hace el MOTOR sin
// IA (bot-motor.ts) con botones y listas, así que esas pruebas hablan con el
// motor (texto + toques con el `id` de cada opción) y afirman que NO se
// llamó al modelo. Lo que sigue siendo del modelo (lo que el motor no
// reconoce: «me recomiendas algo para el cabello rizado») va guionado: se
// intercepta fetch y se le contesta con turnos preparados. Así la prueba es
// determinista y no gasta un peso de IA — pero TODO lo que el "modelo" ve
// (precios, servicios, resultados) sale de la base real, que es justo lo que
// hay que verificar.
//
//   docker run -d --name barber-bot-pg -e POSTGRES_USER=barber \
//     -e POSTGRES_PASSWORD=barber -e POSTGRES_DB=barberbot \
//     -p 54337:5432 postgres:16-alpine
//   DATABASE_URL=postgresql://barber:barber@localhost:54337/barberbot \
//   DIRECT_URL=$DATABASE_URL npx prisma db push --skip-generate
//   psql ... -f sql/barber_agenda.sql -f sql/barber_bot.sql
//   DATABASE_URL=... DIRECT_URL=... npx tsx --test \
//     src/lib/barber/__tests__/bot-integration.test.ts
//
// Sin DATABASE_URL se SALTAN (no fallan). JAMÁS apuntarlas a producción:
// crean y borran barberías.
import "./_sin-server-only";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";
import {
  getBarberBotSettings,
  listBarberBotBookings,
  listBarberBotPauses,
  resumeBarberBotThread,
  runBarberBotTurn,
  saveBarberBotSettings,
} from "../bot";
import { getPublicSlots } from "../booking";
import { barberTodayISO, addIsoDays, parseHhMm, barberTzLocalToUtc } from "../booking-core";
import { dayRowTitle, decodeId } from "../bot-motor-core";

/** Un mensaje que el motor sin IA NO reconoce: es lo que sí llega al modelo. */
const PARA_LA_IA = "me recomiendas algo para el cabello rizado";

const HAS_DB = Boolean(process.env.DATABASE_URL);
const skip = HAS_DB ? false : "DATABASE_URL no definido: se salta la integración";

const RUN = `bot${Date.now().toString(36)}`;
const TZ = "America/Mexico_City";

/* ═══════════════ El modelo guionado ═══════════════ */

interface CannedBlock {
  type: "text" | "tool_use";
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
}

/** Un turno del "modelo": o pide herramientas, o contesta. */
type Canned = CannedBlock[] | ((seen: unknown[]) => CannedBlock[]);

let queue: Canned[] = [];
/** Todo lo que el bot le mandó al modelo (para inspeccionar el prompt). */
let requests: { system: string; messages: any[] }[] = [];
/** Resultados de herramienta que el modelo recibió, ya parseados. */
let toolResults: any[] = [];
let modelCalls = 0;

const realFetch = globalThis.fetch;

function installScriptedModel() {
  globalThis.fetch = (async (url: any, init: any) => {
    const href = String(url);
    if (!href.includes("api.anthropic.com")) return realFetch(url, init);

    modelCalls++;
    const body = JSON.parse(String(init?.body ?? "{}"));
    requests.push({ system: body.system, messages: body.messages });

    // Se guardan los tool_result que llegan, para poder afirmar sobre los
    // datos REALES que el modelo vio (servicios, precios, errores).
    for (const m of body.messages ?? []) {
      if (m.role !== "user" || !Array.isArray(m.content)) continue;
      for (const c of m.content) {
        if (c?.type === "tool_result") {
          try {
            toolResults.push(JSON.parse(c.content));
          } catch {
            toolResults.push(c.content);
          }
        }
      }
    }

    const next = queue.shift();
    const blocks: CannedBlock[] = !next
      ? [{ type: "text", text: "Ahí te va." }]
      : typeof next === "function"
        ? next(toolResults)
        : next;

    const usesTools = blocks.some((b) => b.type === "tool_use");
    return new Response(
      JSON.stringify({
        content: blocks,
        stop_reason: usesTools ? "tool_use" : "end_turn",
        usage: { input_tokens: 900, output_tokens: 90 },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
}

function say(text: string): CannedBlock[] {
  return [{ type: "text", text }];
}
let toolSeq = 0;
function useTool(name: string, input: Record<string, unknown>): CannedBlock[] {
  return [{ type: "tool_use", id: `tu_${++toolSeq}`, name, input }];
}

function resetScript() {
  queue = [];
  requests = [];
  toolResults = [];
  modelCalls = 0;
}

/** El último resultado de la herramienta `name` que vio el modelo. */
function lastResultWith(key: string): any {
  for (let i = toolResults.length - 1; i >= 0; i--) {
    if (toolResults[i] && typeof toolResults[i] === "object" && key in toolResults[i]) {
      return toolResults[i];
    }
  }
  return null;
}

/* ═══════════════ Semilla ═══════════════ */

interface Shop {
  id: string;
  barberId: string;
  corteId: string;
  barbaId: string;
}

const shops: Record<"A" | "B", Shop> = {} as any;
/** Sábado próximo, en la zona de la barbería. */
let SAT = "";
/** El transcript que se pega en el reporte. */
const dialogo: string[] = [];

function log(quien: string, texto: string) {
  dialogo.push(`${quien}: ${texto}`);
}

async function makeShop(tag: "A" | "B", plan: string): Promise<Shop> {
  const shop = await prisma.barbershop.create({
    data: {
      name: `Barbería ${tag}`,
      slug: `${RUN}-${tag.toLowerCase()}`,
      plan: plan as never,
      subscriptionStatus: "active",
      timezone: TZ,
    },
  });
  const barber = await prisma.barber.create({
    data: { barbershopId: shop.id, name: tag === "A" ? "Beto" : "Otro", isActive: true },
  });
  const corte = await prisma.barberService.create({
    data: {
      barbershopId: shop.id,
      name: tag === "A" ? "Corte de caballero" : "Corte B",
      durationMin: 30,
      price: tag === "A" ? 180 : 999,
      isActive: true,
    },
  });
  const barba = await prisma.barberService.create({
    data: {
      barbershopId: shop.id,
      name: "Barba",
      durationMin: 20,
      price: tag === "A" ? 120 : 888,
      isActive: true,
    },
  });

  // Beto trabaja SOLO por la tarde: 16:00 a 20:00. Es lo que permite probar
  // que el bot jamás ofrece un hueco fuera del horario del barbero.
  for (let d = 0; d < 7; d++) {
    await prisma.barberSchedule.create({
      data: {
        barbershopId: shop.id,
        barberId: barber.id,
        dayOfWeek: d,
        startMinute: 16 * 60,
        endMinute: 20 * 60,
        isActive: true,
      },
    });
  }

  return { id: shop.id, barberId: barber.id, corteId: corte.id, barbaId: barba.id };
}

before(async () => {
  if (!HAS_DB) return;
  process.env.BARBER_ANTHROPIC_API_KEY = "sk-test-guionado";
  installScriptedModel();

  shops.A = await makeShop("A", "PROFESIONAL");
  shops.B = await makeShop("B", "AVANZADO");

  const today = barberTodayISO(TZ);
  // El sábado que viene (nunca hoy: así el margen de 30 min no estorba).
  for (let i = 1; i <= 7; i++) {
    const d = addIsoDays(today, i);
    const [y, m, dd] = d.split("-").map(Number);
    if (new Date(Date.UTC(y, m - 1, dd)).getUTCDay() === 6) {
      SAT = d;
      break;
    }
  }

  await saveBarberBotSettings(shops.A.id, {
    enabled: true,
    tone: "relajado",
    aiDailyCapMxn: 50,
    hours: { mode: "always" },
  });
  await saveBarberBotSettings(shops.B.id, { enabled: true, aiDailyCapMxn: 50 });
});

after(async () => {
  globalThis.fetch = realFetch;
  if (!HAS_DB) return;
  for (const s of [shops.A, shops.B]) {
    if (!s) continue;
    await prisma.barberMessage.deleteMany({ where: { barbershopId: s.id } });
    await prisma.barberAppointmentService.deleteMany({
      where: { appointment: { barbershopId: s.id } },
    });
    await prisma.barberAppointment.deleteMany({ where: { barbershopId: s.id } });
    await prisma.barberSchedule.deleteMany({ where: { barbershopId: s.id } });
    await prisma.barberService.deleteMany({ where: { barbershopId: s.id } });
    await prisma.barberClient.deleteMany({ where: { barbershopId: s.id } });
    await prisma.barber.deleteMany({ where: { barbershopId: s.id } });
    await prisma.$executeRawUnsafe(
      `DELETE FROM "barber_bot_settings" WHERE "barbershopId" = '${s.id}'`,
    );
    await prisma.$executeRawUnsafe(
      `DELETE FROM "barber_bot_usage" WHERE "barbershopId" = '${s.id}'`,
    );
    await prisma.$executeRawUnsafe(
      `DELETE FROM "barber_bot_pauses" WHERE "barbershopId" = '${s.id}'`,
    );
    await prisma.barbershop.delete({ where: { id: s.id } });
  }
  await prisma.$disconnect();

  console.log("\n════════ TRANSCRIPT ════════");
  console.log(dialogo.join("\n"));
  console.log("════════════════════════════\n");
});

/** Simula que el cliente escribió: deja el INBOUND como lo haría el webhook. */
async function clienteEscribe(shopId: string, phone: string, texto: string) {
  await prisma.barberMessage.create({
    data: { barbershopId: shopId, direction: "INBOUND", phone, body: texto, status: "DELIVERED" },
  });
}

type Salida = Awaited<ReturnType<typeof runBarberBotTurn>>;
type Toque = { id: string; title: string };

/** Un turno completo: entra el mensaje, sale la respuesta (y se registra). */
async function turno(
  shopId: string,
  phone: string,
  texto: string,
  extra: { tapped?: Toque; contactName?: string } = {},
): Promise<Salida> {
  await clienteEscribe(shopId, phone, texto);
  return responder(shopId, phone, texto, extra);
}

/** El turno ya con el mensaje del cliente guardado (para encimar dos a la vez). */
async function responder(
  shopId: string,
  phone: string,
  texto: string,
  extra: { tapped?: Toque; contactName?: string } = {},
): Promise<Salida> {
  const out = await runBarberBotTurn({
    barbershopId: shopId,
    phone,
    text: texto,
    tapped: extra.tapped ?? null,
    contactName: extra.contactName ?? null,
  });
  if (out.reply) {
    await prisma.barberMessage.create({
      data: { barbershopId: shopId, direction: "OUTBOUND", phone, body: out.reply, status: "SENT" },
    });
  }
  return out;
}

/** La opción de `salida` cuyo título contiene `parte` (como la tocaría el cliente). */
function opcion(salida: Salida, parte: string): Toque {
  const op = salida.options.find((o) => o.title.toLowerCase().includes(parte.toLowerCase()));
  assert.ok(
    op && op.id,
    `no hay opción «${parte}» en: ${salida.options.map((o) => o.title).join(" | ")}\n${salida.reply}`,
  );
  return { id: op.id!, title: op.title };
}

/** Toca una opción: el cliente pulsa el botón o la fila y el motor sigue donde iba. */
function toca(shopId: string, phone: string, salida: Salida, parte: string, contactName?: string) {
  const t = opcion(salida, parte);
  return turno(shopId, phone, t.title, { tapped: t, contactName });
}

/**
 * Recorre el selector de horas del motor (periodos mañana/tarde/noche y «ver
 * más horarios») y junta TODAS las horas que de verdad le ofrece al cliente,
 * cada una con la opción que la elige. `hora`/`pagina` son los pasos del id:
 * agendar = hr/dy · mover = rh/rd.
 */
async function horasQueOfrece(
  shopId: string,
  phone: string,
  primera: Salida,
  pasos: { hora: "hr" | "rh"; pagina: "dy" | "rd" } = { hora: "hr", pagina: "dy" },
): Promise<Map<string, Toque>> {
  const horas = new Map<string, Toque>();
  const visitar = async (s: Salida): Promise<void> => {
    for (const o of s.options) {
      const dec = decodeId(o.id);
      if (!dec) continue;
      if (dec.step === pasos.hora && dec.ctx.t) horas.set(dec.ctx.t, { id: o.id!, title: o.title });
    }
    for (const o of s.options) {
      const dec = decodeId(o.id);
      // Periodos y «Ver más horarios»: mismo paso del día elegido con un desplazamiento.
      if (dec && dec.step === pasos.pagina && dec.ctx.d && dec.ctx.o > 0) {
        await visitar(await turno(shopId, phone, o.title, { tapped: { id: o.id!, title: o.title } }));
      }
    }
  };
  await visitar(primera);
  return horas;
}

/** "HH:MM" de un instante, en la zona de la barbería. */
function hhmmLocal(d: Date): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
}

/* ═══════════════ 1. Agendar de cero ═══════════════ */

test("agenda una cita de cero con el motor (botones y listas), con precios y horarios REALES", { skip }, async () => {
  resetScript();
  const phone = "5511110001";

  log("Cliente", "quiero una cita");
  let s = await turno(shops.A.id, phone, "quiero una cita", { contactName: "Rafa" });
  log("Bot", s.reply ?? "(sin respuesta)");
  assert.ok(s.reply, "el bot contestó");

  // Los servicios que ve el cliente son los de la BASE, con su precio real.
  const corte = s.options.find((o) => o.title === "Corte de caballero");
  assert.ok(corte, "ofrece el servicio de la barbería");
  assert.match(corte.description ?? "", /\$180/, "el precio sale de BarberService, no de un texto suelto");
  assert.equal(decodeId(corte.id)?.ctx.s[0], shops.A.corteId, "y la opción lleva el id real del servicio");
  const barba = s.options.find((o) => o.title === "Barba");
  assert.match(barba?.description ?? "", /\$120/);

  // Un solo barbero → no se le pregunta con quién; sigue el día.
  log("Cliente", "[toca] Corte de caballero");
  s = await toca(shops.A.id, phone, s, "Corte de caballero", "Rafa");
  log("Bot", s.reply ?? "(sin respuesta)");
  assert.equal(
    s.options.some((o) => decodeId(o.id)?.step === "dy"),
    true,
    "ofrece días",
  );
  log("Cliente", `[toca] ${dayRowTitle(SAT)}`);
  s = await toca(shops.A.id, phone, s, dayRowTitle(SAT), "Rafa");
  log("Bot", s.reply ?? "(sin respuesta)");

  // 🔴 Los huecos ofrecidos son EXACTAMENTE los que da el motor de agenda.
  const ofrecidas = await horasQueOfrece(shops.A.id, phone, s);
  const reales = await getPublicSlots({
    shop: { id: shops.A.id, timezone: TZ },
    dateISO: SAT,
    durationMin: 30,
    barberId: null,
  });
  assert.deepEqual(
    Array.from(ofrecidas.keys()).sort(),
    reales.map((x) => x.time).sort(),
    "el bot ofrece los huecos del motor, ni uno más",
  );
  assert.ok(ofrecidas.size > 0, "el sábado tiene huecos");

  // El cliente elige y confirma.
  const elegida = reales[0].time;
  const toqueHora = ofrecidas.get(elegida)!;
  log("Cliente", `[toca] ${toqueHora.title}`);
  s = await turno(shops.A.id, phone, toqueHora.title, { tapped: toqueHora, contactName: "Rafa" });
  log("Bot", s.reply ?? "(sin respuesta)");
  assert.match(s.reply!, /Va tu cita así/);
  assert.match(s.reply!, /Corte de caballero/);
  assert.match(s.reply!, /\$180/, "la confirmación dice el precio real");
  assert.equal(s.effects.booked.length, 0, "todavía no se agendó: falta que confirme");

  log("Cliente", "[toca] Sí, agéndala");
  s = await toca(shops.A.id, phone, s, "Sí, agéndala", "Rafa");
  log("Bot", s.reply ?? "(sin respuesta)");
  assert.equal(s.effects.booked.length, 1, "se creó UNA cita");
  assert.equal(modelCalls, 0, "agendar no gasta ni una llamada al modelo");

  const cita = await prisma.barberAppointment.findFirst({
    where: { barbershopId: shops.A.id, clientPhone: phone },
    include: { services: true },
  });
  assert.ok(cita, "la cita existe en la base");
  assert.equal(cita.source, "WHATSAPP", "queda marcada como del canal WhatsApp");
  assert.equal(cita.clientName, "Rafa");
  assert.equal(hhmmLocal(cita.startAt), elegida, "a la hora que eligió");
  assert.equal(Number(cita.services[0].priceAtBooking), 180);

  // El historial del panel la ve.
  const historial = await listBarberBotBookings(shops.A.id);
  assert.equal(historial.length, 1);
  assert.equal(historial[0].total, 180);
});

/* ═══════════════ 2. El horario del barbero se respeta ═══════════════ */

test("no ofrece un hueco fuera del horario ni encimado", { skip }, async () => {
  resetScript();
  const slots = await getPublicSlots({
    shop: { id: shops.A.id, timezone: TZ },
    dateISO: SAT,
    durationMin: 30,
    barberId: null,
  });

  // Beto trabaja 16:00-20:00. Ni un hueco antes, y ninguno que se pase de
  // las 20:00 contando la duración del servicio.
  for (const s of slots) {
    const min = parseHhMm(s.time)!;
    assert.ok(min >= 16 * 60, `${s.time} es antes de que entre el barbero`);
    assert.ok(min + 30 <= 20 * 60, `${s.time} termina después de que se va`);
  }

  // Y el hueco ya tomado por la cita del test 1 desapareció.
  const tomada = await prisma.barberAppointment.findFirst({
    where: { barbershopId: shops.A.id, source: "WHATSAPP" },
    select: { startAt: true },
  });
  const tomadaHHMM = hhmmLocal(tomada!.startAt);
  assert.ok(
    !slots.some((s) => s.time === tomadaHHMM),
    `el hueco ${tomadaHHMM} ya está ocupado y no se vuelve a ofrecer`,
  );

  // Lo mismo, pero visto por el cliente: lo que el MOTOR le pone en la lista.
  const s = await turno(shops.A.id, "5511110010", "quiero un corte de caballero el sábado");
  const ofrecidas = Array.from((await horasQueOfrece(shops.A.id, "5511110010", s)).keys());
  assert.ok(ofrecidas.length > 0, "el motor ofrece horas del sábado");
  for (const h of ofrecidas) {
    const min = parseHhMm(h)!;
    assert.ok(min >= 16 * 60 && min + 30 <= 20 * 60, `el motor ofreció ${h}, fuera del horario de Beto`);
  }
  assert.ok(!ofrecidas.includes(tomadaHHMM), `el motor no le ofrece ${tomadaHHMM}, que ya está tomado`);
  assert.deepEqual(
    ofrecidas.sort(),
    slots.map((x) => x.time).sort(),
    "y son exactamente los huecos del motor de agenda",
  );
  assert.equal(modelCalls, 0);
});

/* ═══════════════ 3. Consultar precio ═══════════════ */

test("el precio que dice es el de BarberService (motor y modelo)", { skip }, async () => {
  resetScript();

  // «¿cuánto cuesta…?» lo contesta el motor, sin IA, con el precio de la base.
  const r0 = await turno(shops.A.id, "5511110002", "cuánto cuesta la barba?");
  log("Cliente", "cuánto cuesta la barba?");
  log("Bot", r0.reply ?? "(sin respuesta)");
  assert.match(r0.reply!, /Barba — \$120/, "dice el precio real de la base");
  assert.ok(!/\$888/.test(r0.reply!), "y JAMÁS el de la otra barbería");
  assert.equal(modelCalls, 0, "es gratis: no pasó por el modelo");

  // Lo que el motor no reconoce llega al modelo, y su herramienta trae el mismo precio.
  const phone = "5511110011";
  queue.push(useTool("listar_servicios", {}));
  queue.push((seen) => {
    const c = seen[seen.length - 1] as any;
    const barba = c.servicios.find((s: any) => s.nombre === "Barba");
    return say(`La barba te sale en ${barba.precio} y nos lleva ${barba.duracionMin} minutos.`);
  });
  log("Cliente", PARA_LA_IA);
  const r = await turno(shops.A.id, phone, PARA_LA_IA);
  log("Bot", r.reply ?? "(sin respuesta)");
  assert.equal(modelCalls, 2, "una vuelta con herramienta y otra para contestar");

  assert.match(r.reply!, /\$120/, "dice el precio real de la base");
  assert.ok(!/\$888/.test(r.reply!), "y JAMÁS el de la otra barbería");
});

/* ═══════════════ 4. Reagendar y cancelar ═══════════════ */

test("mueve la cita del cliente a otro horario real, con el motor y sin IA", { skip }, async () => {
  resetScript();
  const phone = "5511110001";
  const antes = await prisma.barberAppointment.findFirstOrThrow({
    where: { barbershopId: shops.A.id, clientPhone: phone },
  });
  const horaActual = hhmmLocal(antes.startAt);

  log("Cliente", "puedo mover mi cita más tarde?");
  let s = await turno(shops.A.id, phone, "puedo mover mi cita más tarde?");
  log("Bot", s.reply ?? "(sin respuesta)");
  assert.match(s.reply!, /¿A qué día/, "con una sola cita no pregunta cuál: va directo a los días");

  s = await toca(shops.A.id, phone, s, dayRowTitle(SAT));
  const ofrecidas = await horasQueOfrece(shops.A.id, phone, s, { hora: "rh", pagina: "rd" });
  const masTarde = Array.from(ofrecidas.keys())
    .filter((h) => h > horaActual)
    .sort();
  assert.ok(masTarde.length > 0, "hay horarios reales más tarde que la cita actual");
  const nueva = masTarde[masTarde.length - 1];

  const toque = ofrecidas.get(nueva)!;
  log("Cliente", `[toca] ${toque.title}`);
  const r = await turno(shops.A.id, phone, toque.title, { tapped: toque });
  log("Bot", r.reply ?? "(sin respuesta)");

  assert.equal(r.effects.rescheduled.length, 1, "se movió UNA cita");
  assert.match(r.reply!, /se movió/, "una solicitud de reserva sin aceptar se mueve sin más");
  assert.equal(modelCalls, 0, "mover una cita no gasta IA");
  const citas = await prisma.barberAppointment.findMany({
    where: { barbershopId: shops.A.id, clientPhone: phone },
  });
  assert.equal(citas.length, 1, "sigue siendo la MISMA cita, no se duplicó");
  assert.equal(citas[0].id, antes.id);
  assert.equal(
    citas[0].startAt.getTime(),
    barberTzLocalToUtc(SAT, Number(nueva.slice(0, 2)), Number(nueva.slice(3, 5)), TZ).getTime(),
    "y quedó a la hora nueva",
  );
});

test("cancela la cita del cliente, con el motor y sin IA", { skip }, async () => {
  resetScript();
  const phone = "5511110001";

  log("Cliente", "mejor cancela mi cita porfa");
  let s = await turno(shops.A.id, phone, "mejor cancela mi cita porfa");
  log("Bot", s.reply ?? "(sin respuesta)");
  assert.match(s.reply!, /¿Cancelo tu cita/, "con una sola cita pregunta si la cancela");
  assert.equal(s.effects.cancelled.length, 0, "no cancela hasta que el cliente confirme");

  log("Cliente", "[toca] Sí, cancelar");
  s = await toca(shops.A.id, phone, s, "Sí, cancelar");
  log("Bot", s.reply ?? "(sin respuesta)");

  assert.equal(s.effects.cancelled.length, 1);
  assert.equal(modelCalls, 0);
  const cita = await prisma.barberAppointment.findFirst({
    where: { barbershopId: shops.A.id, clientPhone: phone },
  });
  assert.equal(cita!.status, "CANCELLED");
});

/* ═══════════════ 5. Dos clientes, el mismo hueco ═══════════════ */

test("dos clientes a la vez: el segundo recibe alternativas, no una cita fantasma", { skip }, async () => {
  resetScript();

  const libres = await getPublicSlots({
    shop: { id: shops.A.id, timezone: TZ },
    dateISO: SAT,
    durationMin: 30,
    barberId: null,
  });
  const hueco = libres[0].time;

  // Los dos piden EXACTAMENTE el mismo horario y hay UN solo barbero: cada
  // uno llega a «Va tu cita así» con ese hueco libre, y luego confirman A LA VEZ.
  const textoLuis = `quiero un corte de caballero el sábado a las ${hueco}`;
  const luis = "5511110003";
  const memo = "5511110004";
  const [pLuis, pMemo] = [
    await turno(shops.A.id, luis, textoLuis, { contactName: "Luis" }),
    await turno(shops.A.id, memo, textoLuis, { contactName: "Memo" }),
  ];
  assert.match(pLuis.reply!, /Va tu cita así/, "a Luis le ofrece confirmar ese hueco");
  assert.match(pMemo.reply!, /Va tu cita así/, "a Memo también: todavía está libre para los dos");
  const okLuis = opcion(pLuis, "Sí, agéndala");
  const okMemo = opcion(pMemo, "Sí, agéndala");
  await clienteEscribe(shops.A.id, luis, okLuis.title);
  await clienteEscribe(shops.A.id, memo, okMemo.title);

  const [a, b] = await Promise.all([
    responder(shops.A.id, luis, okLuis.title, { tapped: okLuis, contactName: "Luis" }),
    responder(shops.A.id, memo, okMemo.title, { tapped: okMemo, contactName: "Memo" }),
  ]);

  assert.equal(
    a.effects.booked.length + b.effects.booked.length,
    1,
    "SOLO uno se llevó el hueco",
  );

  // Y en la base no quedaron dos citas encimadas para ese barbero.
  const enEseHueco = await prisma.barberAppointment.count({
    where: {
      barbershopId: shops.A.id,
      barberId: shops.A.barberId,
      status: { in: ["PENDING", "CONFIRMED"] },
      clientPhone: { in: [luis, memo] },
    },
  });
  assert.equal(enEseHueco, 1, "no quedó ninguna cita fantasma");

  // El que perdió NO se queda en silencio: se le dice y recibe horas REALES.
  const gano = a.effects.booked.length === 1 ? a : b;
  const perdio = a.effects.booked.length === 1 ? b : a;
  const perdedor = a.effects.booked.length === 1 ? memo : luis;
  assert.ok(perdio.reply, "al segundo cliente SÍ se le contesta");
  assert.match(perdio.reply!, /se acaba de ocupar/, "y se le dice la verdad: ese horario ya se ocupó");

  const alternativas = await horasQueOfrece(shops.A.id, perdedor, perdio);
  assert.ok(alternativas.size > 0, "con alternativas del motor de agenda");
  // Las alternativas son huecos de verdad: ninguna es la que acaban de tomar.
  assert.ok(
    !alternativas.has(hueco),
    "no le vuelve a ofrecer el horario que ya se ocupó",
  );
  const ahoraLibres = await getPublicSlots({
    shop: { id: shops.A.id, timezone: TZ },
    dateISO: SAT,
    durationMin: 30,
    barberId: null,
  });
  assert.deepEqual(
    Array.from(alternativas.keys()).sort(),
    ahoraLibres.map((x) => x.time).sort(),
    "las alternativas son exactamente lo que sigue libre",
  );
  assert.equal(modelCalls, 0, "todo esto sin IA");

  log("Cliente Luis", `${textoLuis} → confirma`);
  log("Cliente Memo", `${textoLuis} → confirma  (al mismo tiempo)`);
  log("Bot → quien ganó", gano.reply ?? "");
  log("Bot → quien perdió", perdio.reply ?? "");
});

/* ═══════════════ 6. Pasar con una persona ═══════════════ */

test("pedir una persona pausa el bot y marca el hilo, SIN gastar IA", { skip }, async () => {
  resetScript();
  const phone = "5511110005";

  log("Cliente", "quiero hablar con una persona");
  const r = await turno(shops.A.id, phone, "quiero hablar con una persona");
  log("Bot", r.reply ?? "(sin respuesta)");

  assert.equal(r.skipped, "handoff");
  assert.equal(modelCalls, 0, "ni una llamada al modelo: se detecta por reglas");
  assert.ok(r.reply, "el cliente NO se queda sin respuesta");

  const pausas = await listBarberBotPauses(shops.A.id);
  assert.ok(
    pausas.some((p) => p.phone === phone),
    "el hilo queda marcado en el panel",
  );

  // Y mientras está pausado, el bot ya no contesta ahí.
  resetScript();
  const r2 = await turno(shops.A.id, phone, "bueno, y a qué hora abren?");
  assert.equal(r2.reply, null, "con el hilo pausado el bot se calla");
  assert.equal(r2.skipped, "paused");
  assert.equal(modelCalls, 0);

  // El mostrador lo devuelve al bot.
  await resumeBarberBotThread({ barbershopId: shops.A.id, phone });
  const pausas2 = await listBarberBotPauses(shops.A.id);
  assert.ok(!pausas2.some((p) => p.phone === phone));
});

/* ═══════════════ 7. El plan manda, en el servidor ═══════════════ */

test("un plan Avanzado NO tiene bot", { skip }, async () => {
  resetScript();
  const phone = "5522220001";
  const r = await turno(shops.B.id, phone, "quiero corte mañana");

  assert.equal(r.reply, null, "no contesta");
  assert.equal(r.skipped, "planLocked");
  assert.equal(modelCalls, 0, "ni siquiera se llama al modelo");

  // Y la configuración guardada NO lo habilita: el gate es del plan.
  const { settings } = await getBarberBotSettings(shops.B.id);
  assert.equal(settings.enabled, true, "el interruptor estaba encendido…");
  // …y aun así no contestó. Ese es el punto.
});

/* ═══════════════ 8. Aislamiento entre barberías ═══════════════ */

test("el bot de una barbería nunca ve datos de la otra", { skip }, async () => {
  resetScript();
  const phone = "5511110006";

  // El motor: «qué servicios tienen?» y el selector de «quiero una cita».
  const info = await turno(shops.A.id, phone, "qué servicios tienen?");
  assert.match(info.reply!, /Corte de caballero — \$180/);
  assert.match(info.reply!, /Barba — \$120/);
  assert.ok(!/Corte B|\$999|\$888/.test(info.reply!), "ni un servicio ni un precio de la barbería B");
  const lista = await turno(shops.A.id, phone, "quiero una cita");
  const idsOfrecidos = lista.options.flatMap((o) => decodeId(o.id)?.ctx.s ?? []);
  assert.ok(idsOfrecidos.includes(shops.A.corteId));
  assert.ok(!idsOfrecidos.includes(shops.B.corteId), "ni un servicio de la barbería B");
  assert.ok(!idsOfrecidos.includes(shops.B.barbaId));
  assert.ok(!lista.options.some((o) => o.title === "Corte B" || /\$999|\$888/.test(o.description ?? "")));
  assert.equal(modelCalls, 0);

  // El modelo: lo que su herramienta le devuelve también es solo de A.
  queue.push(useTool("listar_servicios", {}));
  queue.push(() => say("Esos son."));
  await turno(shops.A.id, "5511110012", PARA_LA_IA);

  const catalogo = lastResultWith("servicios");
  assert.ok(catalogo, "el modelo consultó el catálogo");
  const nombres = catalogo.servicios.map((s: any) => s.nombre);
  assert.ok(nombres.includes("Corte de caballero"));
  assert.ok(!nombres.includes("Corte B"), "ni un servicio de la barbería B");
  assert.ok(
    !catalogo.servicios.some((s: any) => s.precio === "$999" || s.precio === "$888"),
    "ni un precio de la barbería B",
  );
  const barberos = catalogo.barberos.map((b: any) => b.nombre);
  assert.deepEqual(barberos, ["Beto"], "ni un barbero de la barbería B");
  assert.ok(
    !JSON.stringify(catalogo).includes(shops.B.corteId),
    "y la herramienta ya ni devuelve ids para que el modelo los use",
  );

  // Un toque con un servicio AJENO (id fabricado a mano) no agenda nada.
  resetScript();
  const intruso = "5511110013";
  const toque = {
    id: `bot:bk:ok:${shops.B.corteId}:any:${SAT}:1700:-:0`,
    title: "✅ Sí, agéndala",
  };
  const r = await turno(shops.A.id, intruso, toque.title, { tapped: toque, contactName: "Intruso" });

  assert.equal(r.effects.booked.length, 0, "no se creó ninguna cita");
  assert.match(r.reply!, /servicio/i, "el motor vuelve a preguntar el servicio (de SU catálogo)");
  assert.ok(!r.options.some((o) => decodeId(o.id)?.ctx.s.includes(shops.B.corteId)));
  const fuga = await prisma.barberAppointment.count({
    where: { clientName: "Intruso" },
  });
  assert.equal(fuga, 0, "ni en una barbería ni en la otra");
  assert.equal(
    await prisma.barberAppointment.count({ where: { barbershopId: shops.B.id } }),
    0,
    "la barbería B sigue sin una sola cita",
  );
  assert.equal(modelCalls, 0);
});

/* ═══════════════ 9. El cliente conocido ═══════════════ */

test("al cliente conocido lo saluda por su nombre (motor) y la IA sabe lo que se llevó la última vez", { skip }, async () => {
  resetScript();
  const phone = "5511110007";

  // Un cliente con historia: ya vino, con Beto, a cortarse.
  const cliente = await prisma.barberClient.create({
    data: { barbershopId: shops.A.id, name: "Toño Ramírez", phone, totalVisits: 4 },
  });
  const pasada = await prisma.barberAppointment.create({
    data: {
      barbershopId: shops.A.id,
      clientId: cliente.id,
      clientName: "Toño Ramírez",
      clientPhone: phone,
      barberId: shops.A.barberId,
      startAt: new Date(Date.now() - 30 * 86_400_000),
      endAt: new Date(Date.now() - 30 * 86_400_000 + 1_800_000),
      status: "DONE",
      source: "PANEL",
      services: { create: [{ serviceId: shops.A.corteId, priceAtBooking: 180 }] },
    },
  });

  // «hola» lo contesta el motor, sin modelo: lo saluda por su nombre y le ofrece el menú.
  log("Cliente", "hola");
  const saludo = await turno(shops.A.id, phone, "hola");
  log("Bot", saludo.reply ?? "(sin respuesta)");
  assert.match(saludo.reply!, /¡Hola, Toño!/, "lo saluda por su nombre");
  assert.ok(!/Ramírez/.test(saludo.reply!), "solo el nombre de pila");
  assert.ok(saludo.options.some((o) => /Agendar/.test(o.title)), "y le ofrece agendar");
  assert.equal(modelCalls, 0, "el saludo es gratis");

  // Lo demás llega a la IA, y el prompt lleva su nombre y lo último que se llevó.
  queue.push(() => say("¡Qué onda, Toño! Lávalo con agua tibia."));
  log("Cliente", PARA_LA_IA);
  const r = await turno(shops.A.id, phone, PARA_LA_IA);
  log("Bot", r.reply ?? "(sin respuesta)");

  const sys = requests[0].system;
  assert.match(sys, /Se llama Toño/, "el prompt lleva su nombre");
  assert.match(sys, /Corte de caballero/, "y su último servicio");
  assert.match(sys, /con Beto/, "y con quién se lo hizo");
  assert.ok(
    !sys.includes(shops.A.corteId),
    "ya sin ids de servicio: el modelo no agenda, cede el turno al motor",
  );

  await prisma.barberAppointmentService.deleteMany({ where: { appointmentId: pasada.id } });
  await prisma.barberAppointment.delete({ where: { id: pasada.id } });
});

/* ═══════════════ 10. El tope de gasto frena de verdad ═══════════════ */

test("al llegar al tope de IA el bot deja de llamar al modelo", { skip }, async () => {
  resetScript();
  const phone = "5511110008";

  // Tope de 0 pesos = sin IA. El bot NO se calla: avisa y pasa el hilo.
  await saveBarberBotSettings(shops.A.id, {
    enabled: true,
    tone: "relajado",
    aiDailyCapMxn: 0,
    hours: { mode: "always" },
  });

  // Lo que sí es del modelo (el motor no lo reconoce) se frena.
  const r = await turno(shops.A.id, phone, PARA_LA_IA);
  assert.equal(r.skipped, "aiCapReached");
  assert.equal(modelCalls, 0, "no se llama al modelo");
  assert.ok(r.reply, "pero el cliente SÍ recibe respuesta");
  const pausas = await listBarberBotPauses(shops.A.id);
  assert.ok(pausas.some((p) => p.phone === phone), "y el hilo queda para una persona");

  log("Cliente", `${PARA_LA_IA}  [con el tope de IA agotado]`);
  log("Bot", r.reply ?? "");

  // Y lo que es del motor (agendar) sigue funcionando sin saldo de IA.
  const otro = "5511110014";
  const cita = await turno(shops.A.id, otro, "quiero corte el sábado");
  assert.ok(cita.reply, "agendar no depende de la IA");
  assert.equal(cita.skipped, null, "no se frena ni se pasa a una persona");
  assert.ok(cita.options.length > 0, "sigue con sus botones y listas");
  assert.equal(modelCalls, 0);
  log("Cliente", "quiero corte el sábado  [con el tope de IA agotado]");
  log("Bot", cita.reply ?? "");

  await saveBarberBotSettings(shops.A.id, {
    enabled: true,
    tone: "relajado",
    aiDailyCapMxn: 50,
    hours: { mode: "always" },
  });
});

/* ═══════════════ 11. Apagado es apagado ═══════════════ */

test("con el bot apagado no contesta nada", { skip }, async () => {
  resetScript();
  await saveBarberBotSettings(shops.A.id, { enabled: false });
  const r = await turno(shops.A.id, "5511110009", "quiero corte");
  assert.equal(r.reply, null);
  assert.equal(r.skipped, "disabled");
  assert.equal(modelCalls, 0);
  await saveBarberBotSettings(shops.A.id, {
    enabled: true,
    tone: "relajado",
    aiDailyCapMxn: 50,
    hours: { mode: "always" },
  });
});
