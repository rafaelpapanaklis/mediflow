// Horas mínimas para que el cliente cancele o cambie (ws6-t3, 1-dic-2026),
// de punta a punta: el BOT (entra por el webhook, ingestBarberInbound) y
// «MI CUENTA» (cancelPortalAppointment / getRescheduleOptions / loadPortalData)
// contra Postgres real. Meta y Claude simulados (_wa-arnes.ts): nada sale a la red.
//
// Corre en las DOS bases:
//   · CON sql/barber_cancelar_horas.sql → N = 0, N = 2 y «los dos dan lo mismo».
//   · SIN ese SQL (base que va atrás) → todo vale 0 y guardar dice «sql_pendiente».
// Cada bloque se salta solo en la base que no le toca.
//
//   DATABASE_URL=postgresql://…@127.0.0.1:…/… DIRECT_URL=$DATABASE_URL \
//     npx tsx --test src/lib/barber/__tests__/cancelar-horas-integration.test.ts
import {
  borrarTodo,
  crearCita,
  crearCliente,
  crearTienda,
  entrante,
  entranteToque,
  enviados,
  instalarFetch,
  limpiar,
  modelRequests,
  prisma,
  restaurarFetch,
  skip,
  telefono,
  BASE_LOCAL,
  type Tienda,
} from "./_wa-arnes";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ingestBarberInbound } from "../whatsapp";
import { saveBarberBotSettings } from "../bot";
import { cancelPortalAppointment, loadPortalData } from "../client-portal";
import { getRescheduleOptions } from "../reagendar";
import {
  _reiniciarCancelarHoras,
  readBarberCancelHours,
  readBarberCancelHoursSetting,
  saveBarberCancelHours,
} from "../cancelar-horas";

let P: Tienda;
let Q: Tienda;
/** ¿La base de pruebas tiene la columna (se pegó sql/barber_cancelar_horas.sql)? */
let conColumna = false;
const BOT_ON = { enabled: true, aiDailyCapMxn: 50, hours: { mode: "always" } };

before(async () => {
  if (!BASE_LOCAL) return;
  process.env.BARBER_ANTHROPIC_API_KEY = "sk-prueba-guionada";
  delete process.env.BARBER_BOT_AI_MODEL;
  instalarFetch();
  const rows = await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS "n" FROM information_schema.columns
     WHERE table_name = 'barber_shops' AND column_name = 'cancelMinHours'
  `;
  conColumna = rows[0]?.n === 1;
  console.log(`# base de pruebas ${conColumna ? "CON" : "SIN"} la columna cancelMinHours`);
  P = await crearTienda({ name: "Barbería Horas", plan: "PROFESIONAL" });
  Q = await crearTienda({ name: "Barbería Vecina", plan: "PROFESIONAL" });
  await saveBarberBotSettings(P.id, BOT_ON);
  await saveBarberBotSettings(Q.id, BOT_ON);
});

after(async () => {
  restaurarFetch();
  if (!BASE_LOCAL) return;
  await borrarTodo();
});

beforeEach(async () => {
  limpiar();
  _reiniciarCancelarHoras();
  if (!BASE_LOCAL || !P) return;
  for (const t of [P, Q]) {
    await prisma.barberAppointmentService.deleteMany({ where: { appointment: { barbershopId: t.id } } });
    await prisma.barberAppointment.deleteMany({ where: { barbershopId: t.id } });
    await prisma.barberBotPause.deleteMany({ where: { barbershopId: t.id } });
    if (conColumna) await saveBarberCancelHours(t.id, 0);
  }
});

/* ── Ayudas ─────────────────────────────────────────────────────────── */

/**
 * Prueba que solo vale CON la columna (o solo SIN ella). La base se mira en
 * `before`, que corre después de registrar las pruebas: por eso el salto se
 * decide dentro, al correr.
 */
function conCol(nombre: string, fn: () => Promise<void>) {
  test(nombre, { skip }, async (t) => {
    if (!conColumna) return t.skip("la base no tiene la columna (sin SQL)");
    await fn();
  });
}
function sinCol(nombre: string, fn: () => Promise<void>) {
  test(nombre, { skip }, async (t) => {
    if (conColumna) return t.skip("la base ya tiene la columna");
    await fn();
  });
}

interface Salida {
  texto: string;
  opciones: { id: string; title: string }[];
  tipo: "texto" | "botones" | "lista";
}

function ultimo(): Salida {
  const env = enviados();
  assert.ok(env.length > 0, "el bot no mandó nada");
  const body = env[env.length - 1].body;
  if (body.type === "interactive") {
    const i = body.interactive;
    if (i.type === "button") {
      return { texto: i.body.text, tipo: "botones", opciones: i.action.buttons.map((b: any) => ({ id: b.reply.id, title: b.reply.title })) };
    }
    return { texto: i.body.text, tipo: "lista", opciones: i.action.sections[0].rows.map((r: any) => ({ id: r.id, title: r.title })) };
  }
  return { texto: body.text.body, tipo: "texto", opciones: [] };
}

async function escribe(t: Tienda, phone: string, texto: string): Promise<Salida> {
  const { value, msg } = entrante(t, phone, texto);
  await ingestBarberInbound(value, msg);
  return ultimo();
}

async function toca(t: Tienda, phone: string, parte: string): Promise<Salida> {
  const prev = ultimo();
  const op = prev.opciones.find((o) => o.title.toLowerCase().includes(parte.toLowerCase()));
  assert.ok(op, `no hay opción «${parte}» en: ${prev.opciones.map((o) => o.title).join(" | ")}\n${prev.texto}`);
  const { value, msg } = entranteToque(t, phone, { id: op.id, title: op.title }, prev.tipo === "lista" ? "list_reply" : "button_reply");
  await ingestBarberInbound(value, msg);
  return ultimo();
}

async function estado(id: string): Promise<string> {
  return (await prisma.barberAppointment.findUniqueOrThrow({ where: { id } })).status;
}

/** Una cita CON ficha de cliente (la que «Mi cuenta» puede tocar) dentro de `enMinutos`. */
async function citaConFicha(t: Tienda, enMinutos: number) {
  const tel = telefono();
  const cli = await crearCliente(t, tel);
  const cita = await crearCita(t, { phone: tel, enMinutos, clientId: cli.id, status: "CONFIRMED" });
  return { tel, cli, cita };
}

/** El bot, de punta a punta: «quiero cancelar mi cita» → «Sí, cancelar». ¿Quedó cancelada? */
async function botCancela(t: Tienda, enMinutos: number): Promise<{ cancelada: boolean; texto: string }> {
  const { tel, cita } = await citaConFicha(t, enMinutos);
  let s = await escribe(t, tel, "quiero cancelar mi cita");
  if (/¿Cancelo tu cita/.test(s.texto)) s = await toca(t, tel, "Sí, cancelar");
  return { cancelada: (await estado(cita.id)) === "CANCELLED", texto: s.texto };
}

/** «Mi cuenta»: el mismo botón Cancelar del portal. */
async function portalCancela(t: Tienda, enMinutos: number): Promise<{ cancelada: boolean; code: string | null }> {
  const { cli, cita } = await citaConFicha(t, enMinutos);
  const r = await cancelPortalAppointment({ barbershopId: t.id, clientId: cli.id, appointmentId: cita.id });
  return { cancelada: (await estado(cita.id)) === "CANCELLED", code: r.ok ? null : (r as { code: string }).code };
}

/* ═══════════════════════ CON la columna ═══════════════════════ */

conCol("una barbería nueva nace en 0 (el defecto) y se guarda solo de 0 a 72", async () => {
  assert.deepEqual(await readBarberCancelHoursSetting(P.id), { hours: 0, persisted: true });
  const r = await saveBarberCancelHours(P.id, 24);
  assert.equal(r.ok, true);
  assert.equal(await readBarberCancelHours(P.id), 24);
  await assert.rejects(() => saveBarberCancelHours(P.id, 73));
  await assert.rejects(() => saveBarberCancelHours(P.id, -1));
  await assert.rejects(() => saveBarberCancelHours(P.id, 1.5));
  await assert.rejects(() => saveBarberCancelHours(P.id, "2"));
  assert.equal(await readBarberCancelHours(P.id), 24, "un valor malo no pisa el bueno");
  // Y la base misma lo frena (CHECK), por si alguien escribe por fuera.
  await assert.rejects(() => prisma.$executeRaw`UPDATE "barber_shops" SET "cancelMinHours" = 99 WHERE "id" = ${P.id}`);
});

conCol("🔴 el ajuste es de CADA barbería: poner 24 en una no cambia la otra", async () => {
  await saveBarberCancelHours(P.id, 24);
  assert.equal(await readBarberCancelHours(Q.id), 0);
  // En Q (0) el bot cancela a 1 h; en P (24) no.
  assert.equal((await botCancela(Q, 60)).cancelada, true);
  const p = await botCancela(P, 60);
  assert.equal(p.cancelada, false);
  assert.match(p.texto, /Faltan menos de 24 horas/);
});

conCol("N = 0: el bot cancela a 5 min de la cita (el caso de la nota de voz a 1 h 05)", async () => {
  const a = await botCancela(P, 5);
  assert.equal(a.cancelada, true, a.texto);
  assert.match(a.texto, /quedó cancelada/);
  const b = await botCancela(P, 65);
  assert.equal(b.cancelada, true, b.texto);
  assert.equal(modelRequests.length, 0, "sin IA");
});

conCol("N = 0: «Mi cuenta» cancela a 5 min y ofrece mover la cita", async () => {
  assert.deepEqual(await portalCancela(P, 5), { cancelada: true, code: null });
  const { cli, cita } = await citaConFicha(P, 5);
  const r = await getRescheduleOptions({
    shop: { id: P.id, timezone: "America/Mexico_City" },
    clientId: cli.id,
    appointmentId: cita.id,
    mode: "dias",
  });
  assert.equal(r.ok, true, "no es tooLate con 0");
});

conCol("N = 0: una cita que ya empezó no se cancela, y el aviso NO dice «menos de 0 horas»", async () => {
  const tel = telefono();
  const cli = await crearCliente(P, tel);
  // Empezó hace 10 min; sigue «viva» (CONFIRMED) para el bot.
  const cita = await crearCita(P, { phone: tel, enMinutos: -10, clientId: cli.id, status: "CONFIRMED" });
  const r = await cancelPortalAppointment({ barbershopId: P.id, clientId: cli.id, appointmentId: cita.id });
  assert.equal(r.ok, false);
  assert.equal((r as { code: string }).code, "tooLate");
  assert.equal(await estado(cita.id), "CONFIRMED");
  for (const s of enviados()) assert.doesNotMatch(JSON.stringify(s.body), /menos de 0/);
});

conCol("N = 2: el bot cancela a 2 h 01 y NO a 1 h 59 (le da el teléfono con la N real)", async () => {
  await saveBarberCancelHours(P.id, 2);
  const si = await botCancela(P, 121);
  assert.equal(si.cancelada, true, si.texto);
  const no = await botCancela(P, 119);
  assert.equal(no.cancelada, false);
  assert.match(no.texto, /Faltan menos de 2 horas para tu visita/);
  assert.match(no.texto, /55 1234 5678/);
});

conCol("N = 2: «Mi cuenta» cancela a 2 h 01 y NO a 1 h 59; mover, igual", async () => {
  await saveBarberCancelHours(P.id, 2);
  assert.deepEqual(await portalCancela(P, 121), { cancelada: true, code: null });
  assert.deepEqual(await portalCancela(P, 119), { cancelada: false, code: "tooLate" });
  const opciones = async (enMinutos: number) => {
    const { cli, cita } = await citaConFicha(P, enMinutos);
    return getRescheduleOptions({ shop: { id: P.id, timezone: "America/Mexico_City" }, clientId: cli.id, appointmentId: cita.id, mode: "dias" });
  };
  assert.equal((await opciones(121)).ok, true);
  const tarde = await opciones(119);
  assert.equal(tarde.ok, false);
  assert.equal(tarde.code, "tooLate");
});

conCol("N = 2: la pantalla de «Mi cuenta» pinta Cancelar/Cambiar con la misma regla y dice 2", async () => {
  await saveBarberCancelHours(P.id, 2);
  const tel = telefono();
  const cli = await prisma.barberClient.create({ data: { barbershopId: P.id, name: "Ana", phone: tel, portalEnabled: true } });
  const lejos = await crearCita(P, { phone: tel, enMinutos: 121, clientId: cli.id, status: "CONFIRMED" });
  const cerca = await crearCita(P, { phone: tel, enMinutos: 119, clientId: cli.id, status: "CONFIRMED" });
  const data = await loadPortalData({ barbershopId: P.id, clientId: cli.id });
  assert.ok(data);
  assert.equal(data.policy.cancelWindowHours, 2);
  const por = (id: string) => data.upcoming.find((u) => u.id === id);
  assert.equal(por(lejos.id)?.canCancel, true);
  assert.equal(por(lejos.id)?.canReschedule, true);
  assert.equal(por(cerca.id)?.canCancel, false);
  assert.equal(por(cerca.id)?.canReschedule, false);
});

conCol("🔴 bot y «Mi cuenta» dan lo mismo para cada N y cada distancia", async () => {
  for (const n of [0, 2, 5]) {
    await saveBarberCancelHours(P.id, n);
    for (const min of [5, 119, 121, 299, 301]) {
      limpiar();
      const bot = await botCancela(P, min);
      const portal = await portalCancela(P, min);
      assert.equal(bot.cancelada, portal.cancelada, `N=${n} a ${min} min: bot ${bot.cancelada} vs portal ${portal.cancelada}`);
      assert.equal(portal.cancelada, min * 60_000 > n * 3_600_000, `N=${n} a ${min} min`);
    }
  }
});

/* ═══════════════════════ SIN la columna ═══════════════════════ */

sinCol("sin el SQL vale 0 y no se puede guardar (sql_pendiente), sin tronar", async () => {
  assert.deepEqual(await readBarberCancelHoursSetting(P.id), { hours: 0, persisted: false });
  const r = await saveBarberCancelHours(P.id, 2);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "sql_pendiente");
  assert.equal(await readBarberCancelHours(P.id), 0);
});

sinCol("sin el SQL: el bot y «Mi cuenta» cancelan a 5 min (vale 0)", async () => {
  const bot = await botCancela(P, 5);
  assert.equal(bot.cancelada, true, bot.texto);
  assert.deepEqual(await portalCancela(P, 5), { cancelada: true, code: null });
  // Y a 1 h 59, que con la regla vieja de 2 h NO se podía.
  assert.equal((await botCancela(P, 119)).cancelada, true);
  assert.deepEqual(await portalCancela(P, 119), { cancelada: true, code: null });
});
