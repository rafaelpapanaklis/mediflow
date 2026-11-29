// ═══════════════════════════════════════════════════════════════════════
// ELIMINAR UN BARBERO (ws6-t1) — el bot de WhatsApp sin ese barbero.
//
// El motor del bot no guarda estado: lo elegido viaja en el id de cada botón
// («bot:bk:ok:<servicio>:<barbero>:<día>:<hora>…»). Un cliente que tenía en el
// chat la lista vieja puede tocar un botón con el id del barbero que ya no
// existe. Eso NO puede tronar, ni agendar con un id muerto; y la lista nueva
// de barberos ya no lo ofrece.
//
// Entra por donde entra de verdad (ingestBarberInbound). Postgres real; Meta,
// Claude y Whisper simulados (ver _wa-arnes.ts): NADA sale a la red.
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     unshare -rn npx tsx --test src/lib/barber/__tests__/eliminar-barbero-bot-integration.test.ts
// ═══════════════════════════════════════════════════════════════════════
import {
  borrarTodo,
  crearTienda,
  entranteToque,
  enviados,
  instalarFetch,
  limpiar,
  prisma,
  restaurarFetch,
  skip,
  telefono,
  BASE_LOCAL,
  TZ,
  type Tienda,
} from "./_wa-arnes";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { BarberContext } from "@/lib/barber-auth";
import { ingestBarberInbound } from "../whatsapp";
import { saveBarberBotSettings } from "../bot";
import { addIsoDays, barberTodayISO } from "../booking-core";
import { eliminarBarbero } from "../eliminar-barbero";

let P: Tienda;
let lalo: string;
let memo: string;
const MANANA = addIsoDays(barberTodayISO(TZ), 1);
const BOT_ON = { enabled: true, aiDailyCapMxn: 0, hours: { mode: "always" } };

before(async () => {
  if (!BASE_LOCAL) return;
  instalarFetch();
  P = await crearTienda({ name: "Barbería Sin Beto", plan: "PROFESIONAL" });
  await saveBarberBotSettings(P.id, BOT_ON);
  // Quedan DOS (con uno solo el bot ni pregunta con quién).
  lalo = (await prisma.barber.create({ data: { barbershopId: P.id, name: "Lalo", isActive: true, sortOrder: 1 } })).id;
  memo = (await prisma.barber.create({ data: { barbershopId: P.id, name: "Memo", isActive: true, sortOrder: 2 } })).id;
  for (const b of [lalo, memo]) {
    await prisma.barberSchedule.createMany({
      data: Array.from({ length: 7 }, (_, d) => ({ barbershopId: P.id, barberId: b, dayOfWeek: d, startMinute: 10 * 60, endMinute: 20 * 60, isActive: true })),
    });
  }
  const dueno = await prisma.barberUser.create({
    data: { barbershopId: P.id, supabaseId: `bot-elim-${P.id}`, email: `bot-elim-${P.id}@test.local`, firstName: "Dueño", lastName: "Prueba", role: "OWNER" },
  });
  const shop = await prisma.barbershop.findUniqueOrThrow({ where: { id: P.id } });
  // Contexto armado a mano (sin sesión de Supabase): el dueño de esta barbería.
  const ctx = { barberUserId: dueno.id, barbershopId: P.id, barbershop: shop, user: dueno, barber: null, role: "OWNER" } as unknown as BarberContext;
  await eliminarBarbero(ctx, P.barberId, "eliminar");
});

after(async () => {
  restaurarFetch();
  if (!BASE_LOCAL) return;
  await borrarTodo();
});

beforeEach(() => limpiar());

/** Lo último que el bot mandó (texto y, si hay, los títulos de las opciones). */
function ultimo(): { texto: string; opciones: string[] } {
  const env = enviados();
  assert.ok(env.length > 0, "el bot no contestó nada");
  const body = env[env.length - 1].body;
  if (body.type === "interactive") {
    const i = body.interactive;
    const opciones =
      i.type === "button"
        ? i.action.buttons.map((b: { reply: { title: string } }) => b.reply.title)
        : i.action.sections.flatMap((s: { rows: Array<{ title: string }> }) => s.rows.map((r) => r.title));
    return { texto: i.body.text, opciones };
  }
  return { texto: body.text.body, opciones: [] };
}

async function toca(tel: string, id: string) {
  const { value, msg } = entranteToque(P, tel, { id, title: "x" }, "button_reply");
  await ingestBarberInbound(value, msg);
  return ultimo();
}

test("el barbero ya no existe (la prueba parte de ahí)", { skip }, async () => {
  assert.equal(await prisma.barber.count({ where: { id: P.barberId } }), 0);
  assert.equal(await prisma.barber.count({ where: { id: lalo } }), 1);
});

test("un botón VIEJO que confirma con el barbero eliminado: contesta, no truena y no agenda con un id muerto", { skip }, async () => {
  const tel = telefono();
  const r = await toca(tel, `bot:bk:ok:${P.corteId}:${P.barberId}:${MANANA}:1200:-:0`);
  assert.ok(r.texto.length > 0);
  assert.equal(await prisma.barberAppointment.count({ where: { barbershopId: P.id, clientPhone: { contains: tel } } }), 0, "nada agendado");
  assert.equal(await prisma.barberAppointment.count({ where: { barberId: P.barberId } }), 0);
});

test("pedir horas con el barbero eliminado contesta sin tronar", { skip }, async () => {
  const tel = telefono();
  const r = await toca(tel, `bot:bk:hr:${P.corteId}:${P.barberId}:${MANANA}:-:-:0`);
  assert.ok(r.texto.length > 0);
});

test("la lista de barberos ya no lo ofrece; los que quedan sí", { skip }, async () => {
  const tel = telefono();
  const r = await toca(tel, `bot:bk:br:${P.corteId}:-:-:-:-:0`);
  const todo = `${r.texto} | ${r.opciones.join(" | ")}`;
  assert.doesNotMatch(todo, /Beto/, "no debe salir Beto");
  assert.match(todo, /Lalo/);
  assert.match(todo, /Memo/);
});

test("con «cualquiera» se agenda con el barbero que queda", { skip }, async () => {
  const tel = telefono();
  await toca(tel, `bot:bk:ok:${P.corteId}:any:${MANANA}:1200:-:0`);
  const citas = await prisma.barberAppointment.findMany({ where: { barbershopId: P.id, clientPhone: { contains: tel } } });
  assert.equal(citas.length, 1, ultimo().texto);
  assert.ok(citas[0].barberId === lalo || citas[0].barberId === memo, "con uno de los que quedan");
});
