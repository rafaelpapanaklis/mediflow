import "server-only";
import { prisma } from "@/lib/prisma";
import {
  createPublicBooking,
  getOpenDays,
  getPublicBarberPrices,
  getPublicSlots,
  loadBookingDurations,
  phoneHasHistory,
} from "@/lib/barber/booking";
import {
  BARBER_MAX_DAYS_AHEAD,
  addIsoDays,
  barberTzLocalToUtc,
  getBarberTzParts,
  shortReference,
} from "@/lib/barber/booking-core";
import {
  avisoBarbero,
  avisoDelDia,
  avisoDiaLleno,
  barberoEseDia,
  barberosParaOfrecer,
  botLocale,
  diaDeLaBarberia,
  duracionMinimaPorBarbero,
  otroBarbero,
  otroDiaCon,
  siguenDias,
  sinEco,
  soloListaDeEspera,
} from "@/lib/barber/bot-dia-core";
import { cargarAjustes } from "@/lib/barber/precio-barbero";
import { hasAnySchedule, type ScheduleLike } from "@/lib/barber/agenda";
import type { TimeOffLike } from "@/lib/barber/quien-trabaja";
import { indexarAjustes, totalConBarbero } from "@/lib/barber/precio-barbero-core";
import { getRescheduleOptions, rescheduleFromPortal } from "@/lib/barber/reagendar";
import { cancelPortalAppointment } from "@/lib/barber/client-portal";
import { joinWaitlist, readWaitlistSetting, waitlistReady } from "@/lib/barber/lista-espera";
import { barberLateChangeReply, barberTooLateToChange } from "@/lib/barber/whatsapp-core";
import { readBarberCancelHours } from "@/lib/barber/cancelar-horas";
import { pendingReminderInvalidationWhere, reminderInvalidationData } from "@/lib/barber/agenda";
import { sincronizarCitaGoogleEnSegundoPlano } from "@/lib/barber/google-calendar";
import { botPublicBase } from "@/lib/barber/bot-productos-core";
import { GRUPO_MAX_PERSONAS, duracionesDelGrupo, yLasDe, type DuracionPersona } from "@/lib/barber/grupo-core";
import { gruposReady } from "@/lib/barber/grupo";
import { duracionPorBarbero } from "@/lib/barber/precio-barbero-core";
import {
  agregarAcompanantes,
  cancelarAcompanantesTx,
  citaPropiaA,
  diasParaGrupo,
  grupoParaMover,
  horasParaGrupo,
  moverGrupo,
  planAgregar,
  puedeMoverGrupo,
  type AgregarResult,
  type CitaPropia,
  type GrupoParaMover,
} from "@/lib/barber/grupo-bot";
import type { BarberBotSettings } from "@/lib/barber/bot-core";
import {
  BLOCKED_REPLY,
  CANCEL_ASK,
  CONFIRM_HEADER,
  EMPTY_CTX,
  MOTOR_MAX_SERVICES,
  MOTOR_TEXT,
  decodeId,
  dayRowDescription,
  dayRowTitle,
  detectIntent,
  emptyMotorEffects,
  encodeId,
  humanDate,
  hourPicker,
  humanTime,
  isMotorId,
  matchBarberByName,
  matchFaq,
  dayPeriod,
  parseFlowContext,
  flowContextBlock,
  NOT_UNDERSTOOD,
  plain,
  type FlowContext,
  matchServicesByName,
  money,
  paginate,
  parseConfirmSummary,
  parseDateText,
  parseTimeText,
  saysAnyBarber,
  yesNo,
  type MotorChoice,
  type MotorCtx,
  type MotorEffects,
  type MotorStep,
  GRUPO_CONFIRM_HEADER,
  GRUPO_LO_MISMO,
  GRUPO_MARKS,
  detectarPersonas,
  diceLoMismo,
  ejemploNombres,
  grupoBlock,
  leerCuantas,
  leerNombresDetalle,
  limpiarNombre,
  diceSoloYo,
  traeDiaUHora,
  huellaGrupo,
  huellaCorta,
  ponerServicio,
  sinServicio,
  type CuantasPersonas,
  type GrupoBot,
  type ModoBot,
} from "@/lib/barber/bot-motor-core";

/* ═══════════════════════════════════════════════════════════════════════
   EL MOTOR SIN IA — agendar, reagendar y cancelar con botones y listas
   (ws6-t3, 17-nov-2026). Gratis: no llama al modelo ni gasta saldo.

   🔴 NO INVENTA DISPONIBILIDAD. Cada lista de días y de horas sale de
   getOpenDays / getPublicSlots / getRescheduleOptions (la agenda real) y la
   cita la decide createPublicBooking / rescheduleFromPortal /
   cancelPortalAppointment — las MISMAS reglas que la reserva pública y «Mi
   cuenta»: candado por barbería y día, tope de citas abiertas, cliente
   bloqueado, política automática o manual, precio por barbero, las horas
   mínimas para mover o cancelar (Configuración, 0 por defecto),
   acompañantes de grupo y Google Calendar.

   Sin estado en la base: lo elegido viaja en el id de cada opción (ver
   bot-motor-core.ts). Un toque viejo nunca agenda algo inválido: cada paso
   se recalcula y el último lo decide Postgres.
   ═══════════════════════════════════════════════════════════════════════ */

export interface MotorShop {
  id: string;
  name: string;
  slug: string;
  phone: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  timezone: string;
  locale: string;
}

export interface MotorService {
  id: string;
  name: string;
  durationMin: number;
  price: number;
}

export interface MotorBarber {
  id: string;
  name: string;
}

export interface MotorInput {
  shop: MotorShop;
  phone: string;
  text: string;
  /** Lo que tocó (id + título). null = escribió. */
  tapped: { id: string; title: string } | null;
  settings: BarberBotSettings;
  services: MotorService[];
  barbers: MotorBarber[];
  client: { id: string | null; name: string | null };
  /** Nombre del perfil de WhatsApp (el webhook lo trae). */
  contactName: string | null;
  now: Date;
  todayISO: string;
  /** Horario de la barbería ya resumido (solo si «horarios» está encendido). */
  hoursText: string;
  /**
   * Lo último que el bot le mandó a este cliente (si fue hace poco). Sirve para
   * entender un «sí» o un «no» ESCRITO a la confirmación de una cita o de una
   * cancelación, cuando no tocó el botón.
   */
  lastBotText?: string | null;
}

export interface MotorOutput {
  reply: string;
  options: MotorChoice[];
  effects: MotorEffects;
  /** Qué parte del motor contestó (para pruebas y registro). */
  kind: string;
}

interface Env extends MotorInput {
  effects: MotorEffects;
  /** Turnos y bloqueos ya leídos en este turno (por día; "" = sin día). */
  agendaDia?: Map<string, Promise<TurnosDelDia>>;
  /** Horas mínimas para cancelar o cambiar, leídas una vez por turno (ws6-t3). */
  cancelHours?: Promise<number>;
}

interface TurnosDelDia {
  schedules: ScheduleLike[];
  timeOff: TimeOffLike[];
}

function out(env: Env, kind: string, reply: string, options: MotorChoice[] = []): MotorOutput {
  return { reply, options, effects: env.effects, kind };
}

/* ── Entrada ──────────────────────────────────────────────────────────── */

/**
 * Un turno del motor. Devuelve null cuando el mensaje NO es de él (lo
 * siguiente en el orden es el aviso de fuera de horario, la IA libre o el
 * paso a una persona).
 */
export async function runMotor(input: MotorInput): Promise<MotorOutput | null> {
  const r = (await runMotorCore(input)) ?? (await repeatSelector(input));
  return r ? noRepetir(input, r) : null;
}

/** Avisos que un cliente suele volver a provocar con la misma pregunta («¿tienes citas para hoy?»). */
const AVISOS_CON_ECO = new Set(["dia-cerrado", "dia-sin-barberos", "dia-lleno", "barbero-no-trabaja"]);

/**
 * El cliente repite la misma pregunta y la respuesta saldría idéntica a la
 * última: se le antepone «Como te decía:» / «Te lo dejo de nuevo:»
 * (alternando) para que no sea un bucle de mensajes iguales; a la tercera se
 * ofrece hablar con una persona (si la barbería lo permite).
 */
function noRepetir(input: MotorInput, r: MotorOutput): MotorOutput {
  if (!AVISOS_CON_ECO.has(r.kind)) return r;
  const { reply, tercera } = sinEco(r.reply, input.lastBotText, botLocale(input.shop.locale));
  if (reply === r.reply) return r;
  const hp = encodeId("hp");
  const options =
    tercera && input.settings.abilities.handoff && r.options.length < 10 && !r.options.some((o) => o.id === hp)
      ? [...r.options, { id: hp, title: "🙋 Con una persona" }]
      : r.options;
  return { ...r, reply, options, kind: `${r.kind}+eco` };
}

/** Frases de hasta tantas palabras que, sin entenderse a media cita, repiten el selector. */
const REPEAT_MAX_WORDS = 5;

/**
 * Escribió a media cita algo que NADA entendió (ni el selector, ni la FAQ, ni
 * una intención): se repite el MISMO selector con «No te entendí». Nunca pasa a
 * una persona ni llama a la IA por eso (ni gasta saldo). Una frase larga (una
 * pregunta de verdad) sí sigue su camino normal.
 */
async function repeatSelector(input: MotorInput): Promise<MotorOutput | null> {
  if (input.tapped) return null;
  const env: Env = { ...input, effects: emptyMotorEffects() };
  const flow = parseFlowContext(env.lastBotText, env.services, env.barbers, env.todayISO);
  if (!flow) return null;
  if (plain(env.text).split(" ").filter(Boolean).length > REPEAT_MAX_WORDS) return null;
  const again = await selectorAgain(env, flow);
  if (!again) return null;
  return { ...again, reply: `${NOT_UNDERSTOOD}\n\n${again.reply}`, kind: `repetir-${again.kind}` };
}

/**
 * El MISMO selector donde iba la cita, vuelto a armar contra la agenda real
 * (lo usan «No te entendí» y las preguntas de información a media cita).
 */
async function selectorAgain(env: Env, flow: FlowContext): Promise<MotorOutput | null> {
  const a = env.settings.abilities;
  let again: MotorOutput | null = null;
  if (flow.kind === "group") {
    if (!a.agendar) return null;
    again = flow.paso === "count" ? askCount(env, flow.ctx) : await advanceGroup(env, flow.ctx, flow.g);
  } else if (flow.kind === "book") {
    if (!a.agendar) return null;
    again = await advanceBooking(env, flow.ctx);
  } else if (flow.kind === "move") {
    if (!a.reagendar) return null;
    const appt = await apptByWhen(env, flow.when);
    if (!appt) return null;
    again =
      flow.step === "hour" && flow.d
        ? await rescheduleHours(env, { ...EMPTY_CTX, c: appt.id, d: flow.d })
        : await rescheduleDays(env, { ...EMPTY_CTX, c: appt.id });
  } else {
    if (flow.action === "rs" ? !a.reagendar : !a.cancelar) return null;
    again = await pickAppointment(env, flow.action);
  }
  if (!again || again.effects.handoff) return null;
  return again;
}

/**
 * Una pregunta de información (horario, dirección, precio, FAQ) hecha a media
 * cita: se CONTESTA y luego se repite el selector donde iba, para que siga. No
 * se toma como elección («¿abren mañana?» no es «mañana»).
 */
async function withSelector(env: Env, flow: FlowContext | null, m: MotorOutput | null): Promise<MotorOutput | null> {
  if (!m || !flow || m.effects.handoff) return m;
  const again = await selectorAgain(env, flow);
  if (!again) return m;
  return { ...m, reply: `${m.reply}\n\n${again.reply}`, options: again.options, kind: `${m.kind}+selector` };
}

/** La cita viva de este teléfono cuyo «día a las hora» es el que leyó del selector. */
async function apptByWhen(env: Env, when: string | null): Promise<MyAppt | null> {
  if (!when) return null;
  return (await myUpcoming(env)).find((r) => apptWhen(env, r) === when) ?? null;
}

/** Horas libres de un día para MOVER una cita (la propia cita no estorba). */
async function moveSlots(env: Env, appt: MyAppt, dateISO: string): Promise<string[]> {
  if (!appt.clientId) return [];
  // Con acompañantes: solo las horas donde cabe el grupo entero.
  const grupo = await grupoDeMiCita(env, appt.id);
  if (grupo) {
    const horas = await horasParaGrupo({ shop: { id: env.shop.id, timezone: env.shop.timezone }, grupo, dateISO, now: env.now });
    return Array.from(horas.keys());
  }
  const r = await getRescheduleOptions({
    shop: { id: env.shop.id, timezone: env.shop.timezone },
    clientId: appt.clientId,
    appointmentId: appt.id,
    mode: "horas",
    dateISO,
    now: env.now,
  });
  return r.ok === false ? [] : (r.slots ?? []).map((s) => s.time);
}

/**
 * Lo que tecleó a media cita, leído contra el selector que tenía delante (lo
 * lee de vuelta de `lastBotText`, sin guardar nada). Cada cosa que reconoce
 * (servicio, barbero, día, hora, «por la tarde») se aplica a lo ya elegido y el
 * flujo sigue en el paso que toque; todo se recalcula contra la agenda real.
 * null = no entendió nada de eso.
 */
async function continueFlow(env: Env, flow: FlowContext): Promise<MotorOutput | null> {
  const a = env.settings.abilities;
  const text = env.text;
  const date = parseDateText(text, env.todayISO);
  const time = parseTimeText(text);
  const period = dayPeriod(text);

  if (flow.kind === "group") {
    if (!a.agendar) return null;
    return await continueGroup(env, flow);
  }

  if (flow.kind === "book") {
    if (!a.agendar) return null;
    const ctx: MotorCtx = { ...flow.ctx, o: 0 };
    let touched = false;
    // A media cita dice que son varios («somos 2», «para mí y mi hijo»): pasa al grupo.
    const quien = detectarPersonas(text);
    if (quien !== null) {
      const grupo = await startGroup(env, { ...ctx, t: time ? time.candidates[0] : ctx.t }, quien);
      if (grupo) return grupo;
    }

    const byName = matchServicesByName(text, env.services);
    if (byName.ids.length > 0) {
      ctx.s = byName.ids.slice(0, MOTOR_MAX_SERVICES);
      touched = true;
    } else if (byName.candidates.length > 1) {
      // «el corte» y hay varios cortes: se le pregunta cuál (con lo demás ya elegido).
      return servicePicker(env, { ...ctx, s: [] }, byName.candidates);
    }
    const barber = matchBarberByName(text, env.barbers);
    if (barber) {
      ctx.b = barber.id;
      touched = true;
    } else if (saysAnyBarber(text)) {
      ctx.b = "any";
      touched = true;
    }
    if (date) {
      ctx.d = date;
      ctx.t = null;
      touched = true;
    }
    if (time) {
      touched = true;
      const services = resolveServices(env, ctx.s);
      const needsBarber = env.barbers.length >= 2 && ctx.b === null;
      if (ctx.d && services.length > 0 && !needsBarber) {
        const slots = await slotsFor(env, services, ctx.b ? barberIdOf(ctx) : null, ctx.d);
        const hit = time.candidates.find((c) => slots.includes(c));
        if (hit) ctx.t = hit;
        else return await advanceBooking(env, { ...ctx, b: ctx.b ?? "any" }, "Esa hora no la tengo libre, pero estas sí:");
      } else {
        ctx.t = time.candidates[0];
      }
    } else if (period && ctx.d) {
      ctx.o = (period === "manana" ? 1 : period === "tarde" ? 2 : 3) * 1000;
      touched = true;
    }
    return touched ? await advanceBooking(env, ctx) : null;
  }

  if (flow.kind === "move") {
    if (!a.reagendar) return null;
    const appt = await apptByWhen(env, flow.when);
    if (!appt) return null;
    const d = date ?? flow.d;
    if (!d) return null;
    if (time) {
      const slots = await moveSlots(env, appt, d);
      const hit = time.candidates.find((c) => slots.includes(c));
      if (hit) return await doReschedule(env, { ...EMPTY_CTX, c: appt.id, d, t: hit });
      return withNote(await rescheduleHours(env, { ...EMPTY_CTX, c: appt.id, d }), "Esa hora no la tengo libre, pero estas sí:");
    }
    if (date) return await rescheduleHours(env, { ...EMPTY_CTX, c: appt.id, d: date });
    if (period && flow.d) {
      return await rescheduleHours(env, { ...EMPTY_CTX, c: appt.id, d: flow.d, o: (period === "manana" ? 1 : period === "tarde" ? 2 : 3) * 1000 });
    }
    return null;
  }

  // Elegir cuál cita: «la del jueves».
  if (flow.action === "rs" ? !a.reagendar : !a.cancelar) return null;
  if (!date) return null;
  const hit = (await myUpcoming(env)).filter((r) => localParts(r.startAt, env.shop.timezone).dateISO === date);
  if (hit.length !== 1) return null;
  return flow.action === "rs"
    ? await rescheduleDays(env, { ...EMPTY_CTX, c: hit[0].id })
    : await confirmCancel(env, { ...EMPTY_CTX, c: hit[0].id });
}

function withNote(m: MotorOutput, note: string): MotorOutput {
  return { ...m, reply: `${note}\n\n${m.reply}` };
}

async function runMotorCore(input: MotorInput): Promise<MotorOutput | null> {
  const env: Env = { ...input, effects: emptyMotorEffects() };
  const a = env.settings.abilities;

  // 1. Una cita a medias: el toque trae el paso.
  if (env.tapped && isMotorId(env.tapped.id)) {
    const dec = decodeId(env.tapped.id);
    if (!dec) return out(env, "viejo", MOTOR_TEXT.stale, mainMenu(env));
    return await handleStep(env, dec.step, dec.ctx);
  }

  const text = env.text;

  // 1b. «sí» / «no» escrito a la confirmación que acabamos de mandar.
  const typed = await typedAnswer(env);
  if (typed) return typed;

  // 1c. Escribió a media cita («mañana», «a las 5 pm», «con Beto», «el corte»):
  //     se lee contra el selector que tenía delante. Una FAQ que sí coincide, o
  //     pedir cancelar / mover / ver sus citas, siguen su camino normal.
  const flow = parseFlowContext(env.lastBotText, env.services, env.barbers, env.todayISO);
  if (flow) {
    const other = detectIntent(text);
    const faqHit = a.faq && !!matchFaq(text, env.settings.faqs);
    // Preguntas de información (horario, dirección, precio): se contestan y se
    // repite el selector; NO se toman como elección.
    const info = other === "hours" || other === "address" || other === "services";
    if (!faqHit && !info && other !== "cancel" && other !== "reschedule" && other !== "mine") {
      const cont = await continueFlow(env, flow);
      if (cont) return cont;
    }
  }

  // 2. Pide cita con fecha u hora concretas: a la agenda antes que a la FAQ
  //    (una FAQ genérica no contesta por ESE día; la agenda sí).
  const intent = detectIntent(text);
  const date = parseDateText(text, env.todayISO);
  const time = parseTimeText(text);
  const byName = matchServicesByName(text, env.services);
  const barberByName = matchBarberByName(text, env.barbers);
  const concreteBooking =
    a.agendar && (intent === "book" || (intent === null && looksLikeBooking(date, time, byName)));
  if (concreteBooking && (date || time)) {
    return await startBooking(env, text);
  }

  // 3. Preguntas frecuentes (gratis).
  if (a.faq) {
    const faq = matchFaq(text, env.settings.faqs);
    if (faq) return await withSelector(env, flow, out(env, "faq", faq.answer, a.agendar && intent === "book" ? [bookChoice()] : []));
  }

  // 4. Lo que SÍ es del motor.
  switch (intent) {
    case "greeting":
      return out(env, "saludo", greetingText(env), mainMenu(env));
    case "book":
      if (a.agendar) return await startBooking(env, text);
      return null;
    case "reschedule":
      if (a.reagendar) return await pickAppointment(env, "rs");
      return null;
    case "cancel":
      if (a.cancelar) return await pickAppointment(env, "cn");
      return null;
    case "mine":
      return await showMine(env);
    case "hours":
      if (a.horarios && env.hoursText) return await withSelector(env, flow, out(env, "horario", `🕒 Nuestro horario: ${env.hoursText}`, a.agendar ? [bookChoice()] : []));
      return null;
    case "address": {
      if (!a.ubicacion) return null;
      const address = [env.shop.address, env.shop.city, env.shop.state]
        .filter((x) => typeof x === "string" && x.trim())
        .join(", ");
      if (!address) return null;
      return await withSelector(env, flow, out(env, "ubicacion", `📍 Estamos en ${address}.${env.shop.phone ? ` Teléfono: ${env.shop.phone}.` : ""}`));
    }
    case "services":
      if (env.services.length === 0) return null;
      return await withSelector(env, flow, out(env, "servicios", servicesText(env), a.agendar ? [bookChoice()] : []));
    default:
      break;
  }

  // Sin intención clara pero con servicio + día/hora («un corte mañana a las 5»).
  if (concreteBooking) return await startBooking(env, text);
  void barberByName;
  return null;
}

/** «sí» o «no» a «Va tu cita así…» / «¿Cancelo tu cita…?» sin tocar el botón. */
async function typedAnswer(env: Env): Promise<MotorOutput | null> {
  const last = env.lastBotText ?? "";
  if (!last) return null;
  const answer = yesNo(env.text);
  if (!answer) return null;
  const a = env.settings.abilities;

  if (last.includes(GRUPO_CONFIRM_HEADER) && a.agendar) {
    if (answer === "no") return out(env, "cx", "Listo, no agendé nada. Aquí sigo para lo que necesites. 🙌", mainMenu(env));
    const flow = parseFlowContext(last, env.services, env.barbers, env.todayISO);
    return flow && flow.kind === "group" ? await doGroupBooking(env, flow.ctx, flow.g) : null;
  }
  if (last.includes(CONFIRM_HEADER) && a.agendar) {
    if (answer === "no") return out(env, "cx", "Listo, no agendé nada. Aquí sigo para lo que necesites. 🙌", mainMenu(env));
    const ctx = parseConfirmSummary(last, env.services, env.barbers, env.todayISO);
    return ctx ? await doBooking(env, ctx) : null;
  }
  if (last.includes(CANCEL_ASK) && a.cancelar) {
    if (answer === "no") return out(env, "cx", "Listo, no hice ningún cambio. Aquí sigo para lo que necesites. 🙌", mainMenu(env));
    const when = last.slice(last.indexOf(CANCEL_ASK) + CANCEL_ASK.length).split(/[(?]/)[0].trim();
    const match = (await myUpcoming(env)).find((r) => apptWhen(env, r) === when);
    return match ? await doCancel(env, { ...EMPTY_CTX, c: match.id }) : null;
  }
  return null;
}

function looksLikeBooking(
  date: string | null,
  time: ReturnType<typeof parseTimeText>,
  svc: { ids: string[]; candidates: unknown[] },
): boolean {
  const service = svc.ids.length > 0;
  return (!!date && !!time) || (!!date && service) || (!!time && service);
}

/* ── Menú y textos ────────────────────────────────────────────────────── */

function bookChoice(): MotorChoice {
  return { id: encodeId("nb"), title: "📅 Agendar cita" };
}

function mainMenu(env: Env): MotorChoice[] {
  const a = env.settings.abilities;
  const ops: MotorChoice[] = [];
  if (a.agendar) ops.push(bookChoice());
  if (a.agendar || a.cancelar || a.reagendar) ops.push({ id: encodeId("mi"), title: "🗓️ Mis citas" });
  if (a.handoff) ops.push({ id: encodeId("hp"), title: "🙋 Con una persona" });
  return ops;
}

function firstName(name: string | null | undefined): string {
  const clean = (name ?? "").trim().replace(/\s+/g, " ");
  return clean ? clean.split(" ")[0] : "";
}

function greetingText(env: Env): string {
  const custom = env.settings.greeting.trim();
  if (custom) return custom;
  const botName = env.settings.botName || env.shop.name;
  const who = firstName(env.client.name);
  return `¡Hola${who ? `, ${who}` : ""}! Soy ${botName}. ¿En qué te ayudo?`;
}

function servicesText(env: Env): string {
  const withPrice = env.settings.abilities.precios;
  const lines = env.services.slice(0, 20).map(
    (s) => `• ${s.name}${withPrice ? ` — ${money(s.price)}` : ""} (${s.durationMin} min)`,
  );
  return `💈 Esto es lo que ofrecemos:\n${lines.join("\n")}`;
}

/* ── Utilidades de agenda ─────────────────────────────────────────────── */

function localParts(date: Date, tz: string): { dateISO: string; hhmm: string } {
  const p = getBarberTzParts(date, tz);
  return {
    dateISO: `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`,
    hhmm: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`,
  };
}

function resolveServices(env: Env, ids: string[]): MotorService[] {
  const set = new Set(ids);
  return env.services.filter((s) => set.has(s.id));
}

function barberIdOf(ctx: MotorCtx): string | null {
  return ctx.b && ctx.b !== "any" ? ctx.b : null;
}

function bookingName(env: Env): string {
  const name = (env.client.name ?? "").trim() || (env.contactName ?? "").trim();
  return name.length >= 2 ? name.slice(0, 80) : "Cliente WhatsApp";
}

/* ═══════════════════════════════════════════════════════════════════════
   PASOS
   ═══════════════════════════════════════════════════════════════════════ */

async function handleStep(env: Env, step: MotorStep, ctx: MotorCtx): Promise<MotorOutput> {
  const a = env.settings.abilities;
  const bookingStep = ["nb", "sv", "br", "dy", "hr", "ok", "ch", "wl", "gp", "gs", "gk"].includes(step);
  if (bookingStep && !a.agendar) return out(env, "apagado", MOTOR_TEXT.bookingOff, mainMenu(env));
  if (["rs", "rp", "rd", "rh"].includes(step) && !a.reagendar) {
    return out(env, "apagado", "Por aquí ya no muevo citas. Te paso con alguien de la barbería. 🙏");
  }
  if (["cn", "cp", "cy"].includes(step) && !a.cancelar) {
    return out(env, "apagado", "Por aquí ya no cancelo citas. Te paso con alguien de la barbería. 🙏");
  }

  switch (step) {
    case "nb":
      return await advanceBooking(env, { ...EMPTY_CTX, ...ctx });
    case "sv":
    case "br":
    case "dy":
    case "hr":
      return await advanceBooking(env, ctx);
    case "ch":
      return await advanceBooking(env, { ...ctx, t: null, o: 0 });
    case "ok":
      return await doBooking(env, ctx);
    case "wl":
      return await doWaitlist(env, ctx);
    case "gp": {
      // Cuántos son (o seguir: día, periodo, página). 1 = la cita de siempre.
      const p = ctx.p ?? 0;
      if (p <= 1) return await advanceBooking(env, { ...ctx, p: undefined, c: null, o: 0 });
      if (!(await gruposListos())) return grupoApagado(env);
      return await advanceGroup(env, ctx, grupoDelChat(env, p));
    }
    case "gs": {
      // El servicio de la persona floor(o/1000); c = el servicio o «todos» (lo mismo para todos).
      const p = ctx.p ?? 0;
      const g = grupoDelChat(env, p);
      const next: MotorCtx = { ...ctx, c: null, o: 0 };
      if (!g || !ctx.c) return await advanceGroup(env, next, g);
      const i = Math.floor(ctx.o / 1000);
      // Botón de una lista vieja (otras personas): no se le pone el servicio a nadie.
      const h = ctx.o % 1000;
      if (h !== 0 && h !== huellaCorta(g)) return await advanceGroup(env, next, g, BOTON_VIEJO);
      const svc = ctx.c;
      const g2 = svc === GRUPO_LO_MISMO
        ? ponerServicio(g, i, GRUPO_LO_MISMO)
        : env.services.some((s) => s.id === svc)
          ? ponerServicio(g, i, [svc])
          : g;
      return await advanceGroup(env, next, g2);
    }
    case "gk": {
      // c = modo («j»/«s») + huella de las personas que se confirmaron. Si el
      // resumen de ahora es OTRO (lo rehízo con los mismos números) o es de
      // otro día u hora, el toque viejo no agenda: se le enseña el de ahora.
      const g = grupoDelChat(env, ctx.p ?? 0);
      const c = ctx.c ?? "";
      const modo = c.charAt(0);
      const huella = c.slice(1);
      const ahora = parseFlowContext(env.lastBotText, env.services, env.barbers, env.todayISO);
      const mismoMomento = !!ahora && ahora.kind === "group" && ahora.ctx.d === ctx.d && ahora.ctx.t === ctx.t;
      if (g && huella && (huella !== huellaGrupo(g) || !mismoMomento)) {
        const actual = ahora && ahora.kind === "group" ? ahora.ctx : ctx;
        return await advanceGroup(env, { ...actual, c: null, o: 0 }, g, BOTON_VIEJO);
      }
      return await doGroupBooking(env, { ...ctx, c: modo === "j" || modo === "s" ? modo : null }, g);
    }
    case "mi":
      return await showMine(env);
    case "rs":
      return await pickAppointment(env, "rs");
    case "cn":
      return await pickAppointment(env, "cn");
    case "rp":
      return await rescheduleDays(env, ctx);
    case "rd":
      return await rescheduleHours(env, ctx);
    case "rh":
      return await doReschedule(env, ctx);
    case "cp":
      return await confirmCancel(env, ctx);
    case "cy":
      return await doCancel(env, ctx);
    case "cx":
      return out(env, "cx", "Listo, no hice ningún cambio. Aquí sigo para lo que necesites. 🙌", mainMenu(env));
    case "hp":
      return handoff(env, "El cliente pidió hablar con una persona");
    default:
      return out(env, "viejo", MOTOR_TEXT.stale, mainMenu(env));
  }
}

function handoff(env: Env, reason: string, text: string = MOTOR_TEXT.handoff): MotorOutput {
  if (!env.settings.abilities.handoff) {
    return out(env, "sin-handoff", MOTOR_TEXT.noHandoff);
  }
  env.effects.handoff = true;
  env.effects.handoffReason = reason;
  return out(env, "handoff", text);
}

/* ── Agendar ──────────────────────────────────────────────────────────── */

/** Arranque desde texto: toma lo que ya dijo (servicio, barbero, día, hora). */
async function startBooking(env: Env, text: string): Promise<MotorOutput> {
  const byName = matchServicesByName(text, env.services);
  const barber = matchBarberByName(text, env.barbers);
  const date = parseDateText(text, env.todayISO);
  const time = parseTimeText(text);

  const ctx: MotorCtx = { ...EMPTY_CTX };
  if (byName.ids.length > 0) ctx.s = byName.ids.slice(0, MOTOR_MAX_SERVICES);
  if (barber) ctx.b = barber.id;
  else if (saysAnyBarber(text)) ctx.b = "any";
  if (date) ctx.d = date;

  // Varias personas (ws6-t2): «dos lugares», «somos 3», «para mí y mi hijo».
  const quien = detectarPersonas(text);
  if (quien !== null) {
    const grupo = await startGroup(env, { ...ctx, t: time ? time.candidates[0] : null }, quien);
    if (grupo) return grupo;
  }

  // Servicio dudoso («un corte» y hay tres cortes): se le pregunta cuál.
  if (ctx.s.length === 0 && byName.candidates.length > 1) {
    return servicePicker(env, ctx, byName.candidates);
  }

  // Día + hora ya dichos: si la hora está libre se va directo a confirmar.
  if (date && time && ctx.s.length > 0) {
    const services = resolveServices(env, ctx.s);
    const barberId = ctx.b ? barberIdOf(ctx) : null;
    // Con más de un barbero y sin elegido se pregunta, salvo que no haya duda.
    const needsBarber = env.barbers.length >= 2 && ctx.b === null;
    if (services.length > 0 && !needsBarber) {
      const slots = await slotsFor(env, services, barberId, date);
      const hit = time.candidates.find((c) => slots.includes(c));
      if (hit) return await advanceBooking(env, { ...ctx, b: ctx.b ?? "any", t: hit });
      return await advanceBooking(env, { ...ctx, b: ctx.b ?? "any" }, "Esa hora no la tengo libre, pero estas sí:");
    }
  }
  if (time && !ctx.t) ctx.t = time.candidates[0];
  return await advanceBooking(env, ctx);
}

function servicePicker(env: Env, ctx: MotorCtx, services: MotorService[]): MotorOutput {
  const { page, more, next } = paginate(services, ctx.o);
  const withPrice = env.settings.abilities.precios;
  const rows: MotorChoice[] = page.map((s) => ({
    id: encodeId("sv", { ...ctx, s: [...ctx.s, s.id].slice(0, MOTOR_MAX_SERVICES), o: 0 }),
    title: s.name,
    description: withPrice ? `${money(s.price)} · ${s.durationMin} min` : `${s.durationMin} min`,
  }));
  if (more) rows.push({ id: encodeId("nb", { ...ctx, o: next }), title: "Ver más servicios" });
  return out(env, "servicio", withCtx(env, ctx, MOTOR_TEXT.askService, "", { omitServices: true }), rows);
}

/**
 * Antepone lo ya elegido (✂️ 👤 🗓️) al selector: es lo que permite entender,
 * sin guardar nada, un «mañana» o «con Beto» tecleado en vez de tocar una fila.
 */
function withCtx(env: Env, ctx: MotorCtx, text: string, prefix = "", opts: { omitDate?: boolean; omitServices?: boolean } = {}): string {
  const block = flowContextBlock(
    { ...ctx, s: opts.omitServices ? [] : ctx.s },
    env.services,
    env.barbers,
    { omitDate: opts.omitDate },
  );
  return `${prefix}${block ? `${block}\n\n` : ""}${text}`;
}

async function slotsFor(
  env: Env,
  services: MotorService[],
  barberId: string | null,
  dateISO: string,
  excludeAppointmentId?: string,
): Promise<string[]> {
  const durationMin = services.reduce((acc, s) => acc + s.durationMin, 0);
  const durationByBarber = await loadBookingDurations(prisma, env.shop.id, services);
  const slots = await getPublicSlots({
    shop: { id: env.shop.id, timezone: env.shop.timezone },
    dateISO,
    durationMin,
    barberId,
    durationByBarber,
    now: env.now,
    ...(excludeAppointmentId ? { excludeAppointmentId } : {}),
  });
  return slots.map((s) => s.time);
}

/* ── El día antes que nada (ws6-t1) ──────────────────────────────────── */

/**
 * Turnos de los barberos ACTIVOS de la sede y bloqueos que tocan ese día (sin
 * día, solo los turnos). Lo mismo que lee el motor de disponibilidad; se lee
 * una vez por turno del bot.
 */
function turnosDelDia(env: Env, dateISO: string | null): Promise<TurnosDelDia> {
  env.agendaDia ??= new Map();
  const key = dateISO ?? "";
  let p = env.agendaDia.get(key);
  if (!p) {
    const tz = env.shop.timezone;
    p = Promise.all([
      prisma.barberSchedule.findMany({
        where: { barbershopId: env.shop.id, isActive: true, barber: { isActive: true } },
        select: { barberId: true, dayOfWeek: true, startMinute: true, endMinute: true, isActive: true },
      }),
      dateISO
        ? prisma.barberTimeOff.findMany({
            where: {
              barbershopId: env.shop.id,
              startAt: { lt: barberTzLocalToUtc(addIsoDays(dateISO, 1), 0, 0, tz) },
              endAt: { gt: barberTzLocalToUtc(dateISO, 0, 0, tz) },
            },
            select: { barberId: true, startAt: true, endAt: true },
          })
        : Promise.resolve([] as TimeOffLike[]),
    ]).then(([schedules, timeOff]) => ({ schedules, timeOff }));
    env.agendaDia.set(key, p);
  }
  return p;
}

/**
 * Duraciones para buscar lugar SIN servicio elegido: cada barbero con lo más
 * corto que puede atender (sus duraciones propias incluidas). Si ni eso cabe,
 * a ese barbero no le cabe nada. Con servicios elegidos, los de siempre.
 */
async function duracionesParaBuscar(
  env: Env,
  elegidos: MotorService[],
): Promise<{ durationMin: number; durationByBarber: ReadonlyMap<string, number> }> {
  if (elegidos.length > 0) {
    return {
      durationMin: elegidos.reduce((acc, s) => acc + s.durationMin, 0),
      durationByBarber: await loadBookingDurations(prisma, env.shop.id, elegidos),
    };
  }
  const ajustes = await cargarAjustes(prisma, env.shop.id, { serviceIds: env.services.map((s) => s.id) });
  return duracionMinimaPorBarbero(env.services, ajustes);
}

/**
 * ¿Ese día se puede agendar? null = sí (sigue el flujo). Si no, el aviso
 * («Los domingos no abrimos.», «El … no abrimos.», «El … no hay barberos
 * disponibles.», «El … ya no tiene lugar.») con los próximos días con lugar.
 * Lo lleno solo se adelanta mientras falte preguntar servicio o barbero; con
 * los dos elegidos lo decide el paso de las horas, como siempre.
 */
async function avisoDeEntrada(env: Env, ctx: MotorCtx): Promise<MotorOutput | null> {
  const d = ctx.d as string;
  const loc = botLocale(env.shop.locale);
  const agenda = await turnosDelDia(env, d);
  const dia = diaDeLaBarberia({
    // Los barberos de los turnos leídos (activos, TODOS): no la lista de nombres del bot, que tiene tope.
    barberIds: Array.from(new Set(agenda.schedules.map((x) => x.barberId))),
    schedules: agenda.schedules,
    timeOff: agenda.timeOff,
    dateISO: d,
    timezone: env.shop.timezone,
  });
  // Sin ningún turno cargado no se sabe cuándo abre: el flujo de siempre («no veo lugar» + persona).
  if (dia === "sinHorarios") return null;
  const aviso = avisoDelDia(dia, d, loc);
  if (aviso) return await diaSinCitas(env, ctx, aviso, dia === "sinBarberos" ? "dia-sin-barberos" : "dia-cerrado");

  const elegidos = resolveServices(env, ctx.s);
  if (elegidos.length > 0 && ctx.b !== null) return null;
  const { durationMin, durationByBarber } = await duracionesParaBuscar(env, elegidos);
  const libres = await getPublicSlots({
    shop: { id: env.shop.id, timezone: env.shop.timezone },
    dateISO: d,
    durationMin,
    barberId: null,
    durationByBarber,
    now: env.now,
  });
  if (libres.length > 0) return null;
  // Con servicio ya elegido, el «día lleno» de siempre (con lista de espera).
  if (elegidos.length > 0) return await fullDay(env, { ...ctx, s: elegidos.map((s) => s.id) }, elegidos, durationMin, null);
  // Sin servicio pero con lista de espera para él: se pide el servicio (conservando el día) y
  // el paso de las horas cae en «ya no tiene lugar» + «🔔 Avísame si se libera».
  if (await waitlistOffered(env)) return null;
  return await diaSinCitas(env, ctx, avisoDiaLleno(d, loc), "dia-lleno");
}

/** El aviso de un día sin citas + los próximos días con lugar (el mismo menú que «ya no tiene lugar»). */
async function diaSinCitas(env: Env, ctx: MotorCtx, aviso: string, kind: string): Promise<MotorOutput> {
  const loc = botLocale(env.shop.locale);
  const elegidos = resolveServices(env, ctx.s);
  const { durationMin, durationByBarber } = await duracionesParaBuscar(env, elegidos);
  const barberId = barberIdOf(ctx);
  const buscar = (b: string | null) =>
    getOpenDays({
      shop: { id: env.shop.id, timezone: env.shop.timezone },
      fromISO: env.todayISO,
      days: 28,
      durationMin,
      barberId: b,
      durationByBarber,
      now: env.now,
    });
  // Con un barbero elegido, sus días; si él no tiene ninguno, los de cualquiera.
  let days = (await buscar(barberId)).filter((x) => x !== ctx.d);
  let ctxDias: MotorCtx = { ...ctx, t: null, o: 0 };
  if (days.length === 0 && barberId) {
    days = (await buscar(null)).filter((x) => x !== ctx.d);
    ctxDias = { ...ctxDias, b: null };
  }
  const rows: MotorChoice[] = days.slice(0, 9).map((x) => ({
    id: encodeId("dy", { ...ctxDias, d: x }),
    title: dayRowTitle(x),
    description: dayRowDescription(x, env.todayISO),
  }));
  if (rows.length === 0) {
    const sinDias = loc === "es" ? MOTOR_TEXT.noDays : siguenDias(false, loc);
    return out(env, kind, `${aviso} ${sinDias}`, env.settings.abilities.handoff ? [{ id: encodeId("hp"), title: "🙋 Con una persona" }] : []);
  }
  // Sin la línea 🗓️ (el día que no sirve): lo demás elegido sí viaja, para seguir donde iba.
  return out(env, kind, withCtx(env, ctxDias, `${aviso} ${siguenDias(true, loc)}`, "", { omitDate: true }), rows);
}

/**
 * Pregunta lo que falte: servicio → barbero → día → hora → confirmar. Todo
 * se vuelve a leer de la agenda real en cada llamada.
 */
async function advanceBooking(env: Env, ctx0: MotorCtx, note?: string): Promise<MotorOutput> {
  const ctx: MotorCtx = { ...ctx0 };
  const prefix = note ? `${note}\n\n` : "";

  if (env.services.length === 0) return handoff(env, "La barbería no tiene servicios cargados", MOTOR_TEXT.noServices);

  // El DÍA, antes de preguntar servicio o barbero (ws6-t1, 25-nov): si ese día
  // no se abre, no hay barberos o ya no cabe nadie, se dice DE ENTRADA y se
  // ofrecen los próximos días con lugar. Antes se preguntaba todo y al final
  // salía «ya no tiene lugar», como si fuera a agendar.
  const enRango = !!ctx.d && ctx.d >= env.todayISO && ctx.d <= addIsoDays(env.todayISO, BARBER_MAX_DAYS_AHEAD);
  if (enRango) {
    const aviso = await avisoDeEntrada(env, ctx);
    if (aviso) return aviso;
  }

  // Servicios elegidos que todavía existen.
  const services = resolveServices(env, ctx.s);
  if (services.length === 0) return servicePicker(env, { ...ctx, s: [] }, env.services);
  ctx.s = services.map((s) => s.id);

  // Barbero. Solo se ofrecen los que se pueden agendar: con horario y, si ya
  // hay día, que trabajen ESE día (un barbero sin turnos nunca tiene hora).
  if (ctx.b && ctx.b !== "any" && !env.barbers.some((b) => b.id === ctx.b)) ctx.b = null;
  const diaB = enRango ? ctx.d : null;
  const agenda = await turnosDelDia(env, diaB);
  const ofrecibles = barberosParaOfrecer(env.barbers, agenda.schedules, agenda.timeOff, diaB, env.shop.timezone);
  let avisoB = "";
  let otroDia: MotorChoice | null = null;
  if (ctx.b && ctx.b !== "any" && !ofrecibles.some((b) => b.id === ctx.b)) {
    // Eligió (o escribió) a alguien que ese día no trabaja: se dice con su nombre.
    const elegido = env.barbers.find((b) => b.id === ctx.b) as MotorBarber;
    const loc = botLocale(env.shop.locale);
    const status = diaB
      ? barberoEseDia({ schedules: agenda.schedules, timeOff: agenda.timeOff, barberId: elegido.id, dateISO: diaB, timezone: env.shop.timezone })
      : "unknown";
    avisoB = avisoBarbero(elegido.name, status, diaB, loc);
    if (diaB && hasAnySchedule(agenda.schedules, elegido.id)) {
      otroDia = { id: encodeId("br", { ...ctx, b: elegido.id, d: null, t: null, o: 0 }), title: otroDiaCon(elegido.name, loc) };
    }
    ctx.b = null;
    ctx.t = null;
  }
  if (ofrecibles.length <= 1 && ctx.b === null && !avisoB) ctx.b = "any";
  if (ctx.b === null) {
    const items = [{ id: "any", name: "Cualquiera" }, ...ofrecibles];
    const { page, more, next } = paginate(items, ctx.o);
    const rows: MotorChoice[] = page.map((b) => ({
      id: encodeId("br", { ...ctx, b: b.id, o: 0 }),
      title: b.name,
      ...(b.id === "any" ? { description: "El primero que esté libre" } : {}),
    }));
    if (more) rows.push({ id: encodeId("sv", { ...ctx, o: next }), title: "Ver más barberos" });
    if (otroDia && ctx.o === 0 && rows.length < 10) rows.push(otroDia);
    if (avisoB) {
      const pregunta = `${avisoB}\n\n${otroBarbero(botLocale(env.shop.locale))}`;
      return out(env, "barbero-no-trabaja", withCtx(env, ctx, pregunta, prefix), rows);
    }
    return out(env, "barbero", withCtx(env, ctx, MOTOR_TEXT.askBarber, prefix), rows);
  }
  const barberId = barberIdOf(ctx);

  // Día.
  const durationMin = services.reduce((acc, s) => acc + s.durationMin, 0);
  const shopRef = { id: env.shop.id, timezone: env.shop.timezone };
  if (ctx.d && ctx.d < env.todayISO) {
    ctx.d = null;
    return await dayPicker(env, ctx, services, durationMin, barberId, "Ese día ya pasó. ");
  }
  if (ctx.d && ctx.d > addIsoDays(env.todayISO, BARBER_MAX_DAYS_AHEAD)) {
    ctx.d = null;
    return await dayPicker(env, ctx, services, durationMin, barberId, `Solo agendo hasta ${BARBER_MAX_DAYS_AHEAD} días adelante. `);
  }
  if (!ctx.d) return await dayPicker(env, ctx, services, durationMin, barberId, prefix);

  // Hora.
  const times = await slotsFor(env, services, barberId, ctx.d);
  if (times.length === 0) return await fullDay(env, ctx, services, durationMin, barberId);
  if (!ctx.t || !times.includes(ctx.t)) {
    const had = !!ctx.t;
    ctx.t = null;
    const picker = hourPicker(times, ctx.o);
    if (picker.kind === "periods") {
      const rows: MotorChoice[] = picker.periods.map((p) => ({
        id: encodeId("dy", { ...ctx, o: p.period * 1000 }),
        title: p.label,
        description: p.description,
      }));
      return out(env, "periodos", withCtx(env, ctx, `${had ? "Esa hora ya no está libre. " : ""}Para el ${humanDate(ctx.d)}, ¿a qué hora del día te acomoda?`, prefix), rows);
    }
    const rows: MotorChoice[] = picker.page.map((t) => ({
      id: encodeId("hr", { ...ctx, t, o: 0 }),
      title: humanTime(t),
      description: humanDate(ctx.d as string),
    }));
    if (picker.more) rows.push({ id: encodeId("dy", { ...ctx, o: picker.nextO }), title: "Ver más horarios" });
    const intro = had ? "Esa hora ya no está libre. " : "";
    return out(env, "horas", withCtx(env, ctx, `${intro}Horarios libres del ${humanDate(ctx.d)}${ctx.o >= 1000 ? ` (${['', 'mañana', 'tarde', 'noche'][Math.floor(ctx.o / 1000)]})` : ''}. ${MOTOR_TEXT.askHour}`, prefix), rows);
  }
  void shopRef;

  // Confirmar.
  const price = env.settings.abilities.precios ? await totalFor(env, services, barberId) : null;
  const who = barberId ? env.barbers.find((b) => b.id === barberId)?.name : null;
  const lines = [
    "Va tu cita así:",
    `✂️ ${services.map((s) => s.name).join(" + ")}`,
    `👤 ${who ? `con ${who}` : "con el primer barbero libre"}`,
    `🗓️ ${humanDate(ctx.d)}, ${humanTime(ctx.t)}`,
    ...(price !== null ? [`💵 ${money(price)}`] : []),
    "¿La agendo?",
  ];
  return out(env, "confirmar", `${prefix}${lines.join("\n")}`, [
    { id: encodeId("ok", ctx), title: "✅ Sí, agéndala" },
    { id: encodeId("ch", ctx), title: "🕒 Otro horario" },
    { id: encodeId("cx"), title: "✖️ Mejor no" },
  ]);
}

async function totalFor(env: Env, services: MotorService[], barberId: string | null): Promise<number | null> {
  try {
    const ajustes = indexarAjustes(await getPublicBarberPrices(env.shop.id));
    return totalConBarbero(services, barberId, ajustes);
  } catch {
    return null;
  }
}

async function dayPicker(
  env: Env,
  ctx: MotorCtx,
  services: MotorService[],
  durationMin: number,
  barberId: string | null,
  prefix: string,
): Promise<MotorOutput> {
  const durationByBarber = await loadBookingDurations(prisma, env.shop.id, services);
  const days = await getOpenDays({
    shop: { id: env.shop.id, timezone: env.shop.timezone },
    fromISO: env.todayISO,
    days: 28,
    durationMin,
    barberId,
    durationByBarber,
    now: env.now,
  });
  if (days.length === 0) {
    return out(env, "sin-dias", `${prefix}${MOTOR_TEXT.noDays}`, env.settings.abilities.handoff ? [{ id: encodeId("hp"), title: "🙋 Con una persona" }] : []);
  }
  const { page, more, next } = paginate(days, ctx.o);
  const rows: MotorChoice[] = page.map((d) => ({
    id: encodeId("dy", { ...ctx, d, t: null, o: 0 }),
    title: dayRowTitle(d),
    description: dayRowDescription(d, env.todayISO),
  }));
  if (more) rows.push({ id: encodeId("br", { ...ctx, o: next }), title: "Ver más días" });
  return out(env, "dias", withCtx(env, ctx, MOTOR_TEXT.askDay, prefix), rows);
}

/** El día elegido no tiene lugar: otros días con lugar y, si se puede, la lista de espera. */
async function fullDay(
  env: Env,
  ctx: MotorCtx,
  services: MotorService[],
  durationMin: number,
  barberId: string | null,
): Promise<MotorOutput> {
  const durationByBarber = await loadBookingDurations(prisma, env.shop.id, services);
  const days = (
    await getOpenDays({
      shop: { id: env.shop.id, timezone: env.shop.timezone },
      fromISO: env.todayISO,
      days: 28,
      durationMin,
      barberId,
      durationByBarber,
      now: env.now,
    })
  ).filter((d) => d !== ctx.d);
  const canWait = await waitlistOffered(env);
  const rows: MotorChoice[] = days.slice(0, canWait ? 8 : 9).map((d) => ({
    id: encodeId("dy", { ...ctx, d, t: null, o: 0 }),
    title: dayRowTitle(d),
    description: dayRowDescription(d, env.todayISO),
  }));
  if (canWait) rows.push({ id: encodeId("wl", { ...ctx, t: null }), title: "🔔 Avísame si se libera" });
  // Una sola fuente para «ya no tiene lugar» (bot.{es,en}.json → chat.*), la misma del aviso de entrada.
  const loc = botLocale(env.shop.locale);
  const base = avisoDiaLleno(ctx.d as string, loc);
  if (rows.length === 0) {
    const sinDias = loc === "es" ? MOTOR_TEXT.noDays : siguenDias(false, loc);
    return out(env, "dia-lleno", `${base} ${sinDias}`, env.settings.abilities.handoff ? [{ id: encodeId("hp"), title: "🙋 Con una persona" }] : []);
  }
  return out(env, "dia-lleno", withCtx(env, ctx, `${base} ${days.length > 0 ? siguenDias(true, loc) : soloListaDeEspera(loc)}`, "", { omitDate: true }), rows);
}

async function waitlistOffered(env: Env): Promise<boolean> {
  try {
    if (!(await waitlistReady())) return false;
    if (!(await readWaitlistSetting(env.shop.id)).enabled) return false;
    // Sin captcha, la lista solo le escribe a quien ya es cliente.
    return await phoneHasHistory(env.shop.id, env.phone);
  } catch {
    return false;
  }
}

async function doWaitlist(env: Env, ctx: MotorCtx): Promise<MotorOutput> {
  if (!ctx.d || !(await waitlistOffered(env))) {
    return out(env, "espera-no", "Ahorita no puedo apuntarte en la lista de espera. Si quieres, te paso con alguien.", mainMenu(env));
  }
  const r = await joinWaitlist({
    shop: { id: env.shop.id, timezone: env.shop.timezone },
    dateISO: ctx.d,
    barberId: barberIdOf(ctx),
    serviceIds: ctx.s,
    clientName: bookingName(env),
    phone: env.phone,
    source: "PUBLIC",
    now: env.now,
  });
  if (r.ok === false) {
    return out(env, "espera-no", "No pude apuntarte en la lista de espera. Si quieres, te paso con alguien de la barbería.", mainMenu(env));
  }
  return out(env, "espera", `🔔 Listo, te apunté en la lista de espera del ${humanDate(ctx.d)}. Si se libera un lugar te aviso por aquí.`);
}

async function doBooking(env: Env, ctx: MotorCtx): Promise<MotorOutput> {
  const services = resolveServices(env, ctx.s);
  if (services.length === 0 || !ctx.d || !ctx.t) return await advanceBooking(env, ctx);
  const barberId = barberIdOf(ctx);

  // El row completo que pide createPublicBooking (el del turno es más corto a propósito).
  const shopRow = await prisma.barbershop.findUnique({
    where: { id: env.shop.id },
    select: {
      id: true, slug: true, name: true, phone: true, email: true, address: true, city: true,
      state: true, timezone: true, locale: true, logoUrl: true, plan: true, subscriptionStatus: true, isActive: true,
    },
  });
  if (!shopRow) return handoff(env, "No se encontró la barbería", MOTOR_TEXT.handoffAuto);

  const result = await createPublicBooking({
    shop: shopRow as never,
    serviceIds: services.map((s) => s.id),
    barberId,
    dateISO: ctx.d,
    time: ctx.t,
    clientName: bookingName(env),
    phone: env.phone,
    notes: "Agendada por el bot de WhatsApp.",
    now: env.now,
    // La cita nace del canal correcto y SIN plantilla de confirmación: el
    // cliente lee la respuesta del bot en este mismo chat.
    source: "WHATSAPP",
    skipNotify: true,
  });

  if (result.ok === false) return await bookingError(env, ctx, result.code);

  // 🔴 LA VERDAD SOBRE EL ESTADO: con política manual la cita nace PENDIENTE
  // y es una SOLICITUD; no se promete un aviso que no existe.
  const firm = result.status === "CONFIRMED";
  const when = `${humanDate(ctx.d)} a las ${humanTime(ctx.t)}${result.barberName ? ` con ${result.barberName}` : ""}`;
  const price = env.settings.abilities.precios ? ` Total: ${money(result.total)}.` : "";

  // 🔴 ANTICIPO: si la reserva quedó con anticipo por pagar, NO está confirmada.
  // Se le manda la liga de la página de reservas de la barbería para pagarlo y
  // se le deja dicho; el bot no cobra ni inventa montos (los lee de la cita).
  const deposit = await pendingDeposit(env, result.appointmentId);
  if (deposit !== null) {
    const link = `${botPublicBase()}/b/${encodeURIComponent(env.shop.slug)}`;
    const text =
      `⏳ Tu cita del ${when} quedó apartada, pero NO está confirmada: falta el anticipo` +
      `${deposit > 0 ? ` de ${money(deposit)}` : ""}. Págalo desde la página de reservas de la barbería y se confirma:\n${link}\n` +
      `${price ? `${price.trim()} ` : ""}Tu folio es ${result.reference}.`;
    if (!result.duplicate) {
      env.effects.booked.push(result.reference);
      env.effects.summary.push(text);
    }
    return out(env, "agendada-anticipo", text);
  }
  const text = firm
    ? `✅ Tu cita quedó confirmada para el ${when}.${price} Tu folio es ${result.reference}.`
    : `📝 Tu solicitud quedó enviada para el ${when}. Falta que la barbería la confirme.${price} Tu folio es ${result.reference}.`;
  if (!result.duplicate) {
    env.effects.booked.push(result.reference);
    env.effects.summary.push(text);
  }
  return out(env, "agendada", text);
}

async function bookingError(env: Env, ctx: MotorCtx, code: string): Promise<MotorOutput> {
  switch (code) {
    case "slotTaken":
    case "pastDate":
      return await advanceBooking(env, { ...ctx, t: null, o: 0 }, code === "slotTaken" ? "Ese horario se acaba de ocupar 😕." : "Ese horario ya pasó o es muy pronto.");
    case "tooFar":
      return await advanceBooking(env, { ...ctx, d: null, t: null, o: 0 });
    case "noServices":
      return await advanceBooking(env, { ...EMPTY_CTX });
    case "badBarber":
      return await advanceBooking(env, { ...ctx, b: null, t: null, o: 0 }, "Ese barbero ya no está disponible.");
    case "tooManyOpen":
      return out(
        env,
        "tope",
        "Ya tienes el máximo de citas apartadas. Si quieres otra, primero cancela o mueve una de las que tienes.",
        [
          { id: encodeId("mi"), title: "🗓️ Mis citas" },
          ...(env.settings.abilities.handoff ? [{ id: encodeId("hp"), title: "🙋 Con una persona" }] : []),
        ],
      );
    case "clientBlocked":
    case "phoneConflict":
    case "dailyCap":
      return handoff(env, `No se pudo agendar por el bot (${code})`, BLOCKED_REPLY);
    default:
      return handoff(env, `No se pudo agendar por el bot (${code})`, MOTOR_TEXT.handoffAuto);
  }
}

/* ── Varias personas (ws6-t2) ─────────────────────────────────────────── */

/*
   «Me puedes apartar dos lugares a las 5»: cuántos son → cómo se llaman →
   qué servicio cada quien («🟰 Lo mismo para todos») → día → hora donde caben
   TODOS (a la misma hora con barberos distintos o, si no, una tras otra con el
   mismo) → «Van sus citas así… ¿Las agendo?» → createPublicBooking con su
   grupo, el mismo de la página de reservas (barber_appointment_groups), y un
   solo folio: el de la cita de quien escribe.
   El flujo de UNA persona no pasa por aquí.
*/

/** Un toque de un mensaje anterior que ya no corresponde a lo que va del grupo. */
const BOTON_VIEJO = "Ese botón era de un mensaje anterior; así va ahora:";

/** Textos del grupo (español, como el resto del motor). */
const GRUPO_TEXT = {
  off: "Para apartar lugar a varias personas juntas te paso con alguien de la barbería. Te escriben en un momento. 🙏",
  offNoHandoff: "Por aquí todavía no aparto lugar a varias personas juntas. Escríbele directo a la barbería, por favor.",
  noDays: "Por ahora no veo un horario en los próximos días donde quepan todos. Te paso con alguien de la barbería para ver qué se puede. 🙏",
} as const;

function yoNombre(env: Env): string | null {
  const n = (env.client.name ?? "").trim() || (env.contactName ?? "").trim();
  return n.length >= 2 ? n : null;
}

/** El grupo que traía el último mensaje del bot, solo si es de ESTE grupo (mismas personas). */
function grupoDelChat(env: Env, p: number): GrupoBot | null {
  const flow = parseFlowContext(env.lastBotText, env.services, env.barbers, env.todayISO);
  if (!flow || flow.kind !== "group" || !flow.g) return null;
  return flow.g.personas.length === p ? flow.g : null;
}

function conGrupo(env: Env, ctx: MotorCtx, g: GrupoBot | null, text: string, prefix = "", opts: { modo?: ModoBot | null; omitDate?: boolean } = {}): string {
  const block = grupoBlock(ctx, g, env.services, env.barbers, opts);
  return `${prefix}${block ? `${block}\n\n` : ""}${text}`;
}

async function gruposListos(): Promise<boolean> {
  try {
    return await gruposReady(prisma);
  } catch {
    return false;
  }
}

/**
 * Arranca el grupo con lo que ya dijo. null = sigue la cita de UNA persona
 * (no se sabe si son varios y la barbería no tiene activas las reservas en
 * grupo: no se le pregunta algo que luego no se puede agendar).
 */
async function startGroup(env: Env, ctx: MotorCtx, cuantas: CuantasPersonas, note = ""): Promise<MotorOutput | null> {
  const listos = await gruposListos();
  if (cuantas === "preguntar") return listos ? askCount(env, ctx, note) : null;
  if (cuantas <= 1) return null;
  if (!listos) return grupoApagado(env);
  if (cuantas > GRUPO_MAX_PERSONAS) return tooMany(env, ctx);
  return await advanceGroup(env, { ...ctx, p: cuantas, c: null, o: 0 }, null, note);
}

function grupoApagado(env: Env): MotorOutput {
  if (!env.settings.abilities.handoff) return out(env, "grupo-apagado", GRUPO_TEXT.offNoHandoff, mainMenu(env));
  return handoff(env, "Pidió lugar para varias personas y las reservas en grupo no están activas", GRUPO_TEXT.off);
}

function countRows(ctx: MotorCtx): MotorChoice[] {
  return Array.from({ length: GRUPO_MAX_PERSONAS }, (_, i) => ({
    id: encodeId("gp", { ...ctx, p: i + 1, c: null, o: 0 }),
    title: i === 0 ? "1 persona" : `${i + 1} personas`,
  }));
}

/** «¿Cuántas personas son?» con 1 · 2 · 3 · 4. */
function askCount(env: Env, ctx: MotorCtx, note = ""): MotorOutput {
  const c: MotorCtx = { ...ctx, p: undefined, c: null, o: 0 };
  const prefix = note ? `${note}\n\n` : "";
  return out(env, "grupo-cuantos", conGrupo(env, c, null, `${GRUPO_MARKS.count} Elige o escríbeme el número.`, prefix), countRows(c));
}

/** Más de 4: se dice el tope y se vuelve a preguntar (o con una persona). */
function tooMany(env: Env, ctx: MotorCtx): MotorOutput {
  const c: MotorCtx = { ...ctx, p: undefined, c: null, o: 0 };
  const rows = countRows(c);
  if (env.settings.abilities.handoff) rows.push({ id: encodeId("hp"), title: "🙋 Con una persona" });
  return out(
    env,
    "grupo-tope",
    conGrupo(env, c, null, `Por aquí aparto hasta ${GRUPO_MAX_PERSONAS} lugares a la vez. ${GRUPO_MARKS.count}`),
    rows,
  );
}

/**
 * La salida del grupo, siempre a mano (revisión ws6-t3, hallazgo 2): «👤 Solo
 * yo» lleva a la cita de UNA persona con lo ya elegido (servicio, día, hora).
 */
function soloYoRow(ctx: MotorCtx): MotorChoice {
  return { id: encodeId("gp", { ...ctx, p: 1, c: null, o: 0 }), title: "👤 Solo yo" };
}

function askNames(env: Env, ctx: MotorCtx, prefix = ""): MotorOutput {
  const p = ctx.p ?? 0;
  return out(
    env,
    "grupo-nombres",
    conGrupo(env, { ...ctx, o: 0 }, null, `${GRUPO_MARKS.names} Escríbeme los ${p} nombres separados por coma (por ejemplo: «${ejemploNombres(p)}»).`, prefix),
    [soloYoRow(ctx)],
  );
}

/** Dijo «yo y Diego» y su perfil no trae un nombre que sirva: solo el suyo (los demás viajan en 📝). */
function askYo(env: Env, ctx: MotorCtx, yaDichos: string[], prefix = ""): MotorOutput {
  const block = grupoBlock({ ...ctx, o: 0 }, null, env.services, env.barbers, { yaDichos });
  return out(
    env,
    "grupo-tu-nombre",
    `${prefix}${block ? `${block}\n\n` : ""}${GRUPO_MARKS.yo} Escríbeme solo tu nombre (ya anoté a ${yaDichos.join(" y ")}).`,
    [soloYoRow(ctx)],
  );
}

/** Un «no» suelto donde se piden nombres: no se tira todo, se pregunta si es solo para él. */
function askSoloParaTi(env: Env, ctx: MotorCtx): MotorOutput {
  return out(env, "grupo-solo-yo", "¿Entonces la cita es solo para ti?", [
    { id: encodeId("gp", { ...ctx, p: 1, c: null, o: 0 }), title: "👤 Sí, solo para mí" },
    { id: encodeId("cx"), title: "✖️ No agendes nada" },
  ]);
}

/** «no, solo yo», «nomás yo» (o el botón): la cita de siempre, con lo que ya dijo. */
async function salirASoloYo(env: Env, ctx: MotorCtx, g: GrupoBot | null): Promise<MotorOutput> {
  const s = g && g.personas[0]?.s.length ? g.personas[0].s.slice() : ctx.s.slice();
  return await advanceBooking(env, { ...ctx, s, p: undefined, c: null, o: 0 }, "Va, solo para ti.");
}

function serviceRow(env: Env, s: MotorService, id: string): MotorChoice {
  const withPrice = env.settings.abilities.precios;
  return { id, title: s.name, description: withPrice ? `${money(s.price)} · ${s.durationMin} min` : `${s.durationMin} min` };
}

/** Qué servicio para la persona `i` (desde la segunda, «🟰 Lo mismo para todos» arriba). */
function groupServicePicker(env: Env, ctx: MotorCtx, g: GrupoBot, i: number, prefix = "", lista: MotorService[] = env.services): MotorOutput {
  const person = g.personas[i];
  const rows: MotorChoice[] = [];
  const base = resolveServices(env, g.personas[0].s);
  // La huella del grupo en `o` (1-200): un toque de una lista vieja no pone el servicio a otra gente.
  const oDe = i * 1000 + huellaCorta(g);
  if (i >= 1 && base.length > 0) {
    rows.push({
      id: encodeId("gs", { ...ctx, c: GRUPO_LO_MISMO, o: oDe }),
      title: "🟰 Lo mismo para todos",
      description: base.map((s) => s.name).join(" + ").slice(0, 72),
    });
  }
  // Meta admite 10 filas: con «Lo mismo» arriba caben 9 servicios (8 + «Ver más»).
  const cap = 10 - rows.length;
  const start = Math.min(ctx.o % 1000, lista.length);
  const rest = lista.slice(start);
  const page = rest.length <= cap ? rest : rest.slice(0, cap - 1);
  for (const s of page) rows.push(serviceRow(env, s, encodeId("gs", { ...ctx, c: s.id, o: oDe })));
  if (rest.length > cap) rows.push({ id: encodeId("gp", { ...ctx, c: null, o: start + page.length }), title: "Ver más servicios" });
  const ask = `${GRUPO_MARKS.service}${person.name}?${i >= 1 && base.length > 0 ? " Si es lo mismo, toca «🟰 Lo mismo para todos»." : ""}`;
  return out(env, "grupo-servicio", conGrupo(env, { ...ctx, o: 0 }, g, ask, prefix), rows);
}

/** Lo que tarda cada persona (catálogo + minutos propios de algunos barberos). */
async function duracionesGrupo(env: Env, g: GrupoBot): Promise<DuracionPersona[]> {
  const union = Array.from(new Set(g.personas.flatMap((x) => x.s)));
  const ajustes = await cargarAjustes(prisma, env.shop.id, { serviceIds: union });
  return g.personas.map((x) => {
    const svcs = resolveServices(env, x.s);
    return { durationMin: svcs.reduce((acc, s) => acc + s.durationMin, 0), durationByBarber: duracionPorBarbero(svcs, ajustes) };
  });
}

/**
 * Horarios de un día donde caben TODOS. Las mismas reglas con que
 * createPublicBooking lo decide dentro del candado: «juntos» (misma hora,
 * barberos distintos) primero; si a esa hora no, «seguidas» (una tras otra
 * con el mismo barbero).
 */
async function groupSlots(env: Env, g: GrupoBot, barberId: string | null, dateISO: string): Promise<Map<string, ModoBot>> {
  const per = await duracionesGrupo(env, g);
  const shop = { id: env.shop.id, timezone: env.shop.timezone };
  const j = duracionesDelGrupo(per, "juntos");
  const s = duracionesDelGrupo(per, "seguidas");
  const juntos = await getPublicSlots({
    shop, dateISO, durationMin: j.durationMin, barberId, durationByBarber: j.durationByBarber,
    group: { personas: g.personas.length, modo: "juntos", pinnedBarberId: barberId }, now: env.now,
  });
  const seguidas = await getPublicSlots({
    shop, dateISO, durationMin: s.durationMin, barberId, durationByBarber: s.durationByBarber, group: null, now: env.now,
  });
  const outMap = new Map<string, ModoBot>();
  for (const x of juntos) outMap.set(x.time, "j");
  for (const x of seguidas) if (!outMap.has(x.time)) outMap.set(x.time, "s");
  return new Map(Array.from(outMap.entries()).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Días (de los próximos 28) con algún horario donde caben todos. */
async function groupDays(env: Env, g: GrupoBot, barberId: string | null): Promise<string[]> {
  const per = await duracionesGrupo(env, g);
  const shop = { id: env.shop.id, timezone: env.shop.timezone };
  const j = duracionesDelGrupo(per, "juntos");
  const s = duracionesDelGrupo(per, "seguidas");
  const base = { shop, fromISO: env.todayISO, days: 28, barberId, now: env.now };
  const juntos = await getOpenDays({
    ...base, durationMin: j.durationMin, durationByBarber: j.durationByBarber,
    group: { personas: g.personas.length, modo: "juntos", pinnedBarberId: barberId },
  });
  const seguidas = await getOpenDays({ ...base, durationMin: s.durationMin, durationByBarber: s.durationByBarber, group: null });
  return Array.from(new Set([...juntos, ...seguidas])).sort();
}

function sinDiasGrupo(env: Env, text: string): MotorOutput {
  return out(env, "grupo-sin-dias", text, env.settings.abilities.handoff ? [{ id: encodeId("hp"), title: "🙋 Con una persona" }] : []);
}

async function groupDayPicker(env: Env, ctx: MotorCtx, g: GrupoBot, prefix: string): Promise<MotorOutput> {
  const days = await groupDays(env, g, barberIdOf(ctx));
  if (days.length === 0) return sinDiasGrupo(env, `${prefix}${GRUPO_TEXT.noDays}`);
  const { page, more, next } = paginate(days, ctx.o % 1000);
  const rows: MotorChoice[] = page.map((d) => ({
    id: encodeId("gp", { ...ctx, d, c: null, o: 0 }),
    title: dayRowTitle(d),
    description: dayRowDescription(d, env.todayISO),
  }));
  if (more) rows.push({ id: encodeId("gp", { ...ctx, c: null, o: next }), title: "Ver más días" });
  return out(env, "grupo-dias", conGrupo(env, { ...ctx, o: 0 }, g, "¿Qué día les acomoda? Elige uno o escríbeme el día (por ejemplo «el viernes»).", prefix), rows);
}

/** Ese día ya no caben todos: los próximos días donde sí. */
async function groupFullDay(env: Env, ctx: MotorCtx, g: GrupoBot, prefix: string): Promise<MotorOutput> {
  const p = g.personas.length;
  const days = (await groupDays(env, g, barberIdOf(ctx))).filter((d) => d !== ctx.d);
  const aviso = `El ${humanDate(ctx.d as string)} ya no caben los ${p}.`;
  if (days.length === 0) return sinDiasGrupo(env, `${prefix}${aviso} ${GRUPO_TEXT.noDays}`);
  const rows: MotorChoice[] = days.slice(0, 9).map((d) => ({
    id: encodeId("gp", { ...ctx, d, c: null, o: 0 }),
    title: dayRowTitle(d),
    description: dayRowDescription(d, env.todayISO),
  }));
  return out(env, "grupo-dia-lleno", conGrupo(env, { ...ctx, o: 0 }, g, `${aviso} Estos días sí tienen lugar para todos:`, prefix, { omitDate: true }), rows);
}

/**
 * Lo que cuestan todas. Quien tiene barbero ya sabido (el elegido, o todos en
 * «seguidas» con uno elegido) va con SU precio; quien no, puede tocarle
 * cualquiera, y con precios por barbero se da el rango (del más barato al más
 * caro): el «Total» final sale con el barbero de verdad y nunca contradice lo
 * confirmado (revisión ws6-t3, hallazgo 9).
 */
async function groupTotal(env: Env, g: GrupoBot, barberId: string | null, modo: ModoBot): Promise<{ min: number; max: number } | null> {
  try {
    const ajustes = indexarAjustes(await getPublicBarberPrices(env.shop.id));
    const todos = env.barbers.map((b) => b.id);
    let min = 0;
    let max = 0;
    g.personas.forEach((x, i) => {
      const svcs = resolveServices(env, x.s);
      const fijo = barberId && (i === 0 || modo === "s") ? barberId : null;
      const precios = fijo || todos.length === 0 ? [totalConBarbero(svcs, fijo, ajustes)] : todos.map((b) => totalConBarbero(svcs, b, ajustes));
      min += Math.min(...precios);
      max += Math.max(...precios);
    });
    return { min: Math.round(min * 100) / 100, max: Math.round(max * 100) / 100 };
  } catch {
    return null;
  }
}

function lineaTotal(t: { min: number; max: number }): string {
  return t.min === t.max
    ? `💵 ${money(t.min)} en total`
    : `💵 Entre ${money(t.min)} y ${money(t.max)} en total (según el barbero que les toque)`;
}

/**
 * Pregunta lo que falte del grupo: nombres → servicio de cada quien → día →
 * hora donde caben todos → confirmar. Todo se vuelve a leer de la agenda real.
 */
async function advanceGroup(env: Env, ctx0: MotorCtx, g0: GrupoBot | null, note = ""): Promise<MotorOutput> {
  const ctx: MotorCtx = { ...ctx0 };
  const p = ctx.p ?? 0;
  const prefix = note ? `${note}\n\n` : "";
  if (env.services.length === 0) return handoff(env, "La barbería no tiene servicios cargados", MOTOR_TEXT.noServices);
  if (p < 2) return await advanceBooking(env, { ...ctx, p: undefined, c: null }, note || undefined);

  // Nombres.
  if (!g0 || g0.personas.length !== p) return askNames(env, ctx, prefix);
  const vivos = new Set(env.services.map((s) => s.id));
  let g: GrupoBot = { personas: g0.personas.map((x) => ({ ...x, s: x.s.filter((id) => vivos.has(id)) })) };
  if (g.personas[0].s.length === 0) {
    const dichos = ctx.s.filter((id) => vivos.has(id));
    if (dichos.length > 0) g = ponerServicio(g, 0, dichos);
  }
  ctx.s = g.personas[0].s.slice();

  // Servicio de cada quien.
  const falta = sinServicio(g);
  if (falta >= 0) return groupServicePicker(env, ctx, g, falta, prefix);

  // Barbero: no se pregunta (cada quien con uno distinto, o uno para todos);
  // si escribió con quién, ese atiende a la primera persona.
  if (ctx.b && ctx.b !== "any" && !env.barbers.some((b) => b.id === ctx.b)) ctx.b = null;
  if (!ctx.b) ctx.b = "any";
  const barberId = barberIdOf(ctx);

  // Día.
  let dayNote = prefix;
  if (ctx.d && ctx.d < env.todayISO) {
    ctx.d = null;
    dayNote = `${prefix}Ese día ya pasó. `;
  } else if (ctx.d && ctx.d > addIsoDays(env.todayISO, BARBER_MAX_DAYS_AHEAD)) {
    ctx.d = null;
    dayNote = `${prefix}Solo agendo hasta ${BARBER_MAX_DAYS_AHEAD} días adelante. `;
  }
  if (!ctx.d) return await groupDayPicker(env, ctx, g, dayNote);

  // Quien escribe YA tiene su cita a esa hora (el caso de Fénix): se agregan
  // los demás a la suya, en vez de pedirle un lugar que ya tiene.
  if (ctx.t) {
    const propia = await citaPropiaDelChat(env, ctx.d, ctx.t);
    if (propia) {
      const r = await confirmarAgregar(env, ctx, g, propia, prefix);
      if (r) return r;
    }
  }

  // Hora: solo donde caben TODOS.
  const libres = await groupSlots(env, g, barberId, ctx.d);
  if (libres.size === 0) return await groupFullDay(env, { ...ctx, t: null }, g, prefix);
  if (!ctx.t || !libres.has(ctx.t)) {
    const had = ctx.t;
    ctx.t = null;
    ctx.c = null;
    const intro = had ? `A las ${humanTime(had)} no caben los ${p}. ` : "";
    const picker = hourPicker(Array.from(libres.keys()), ctx.o);
    if (picker.kind === "periods") {
      const rows: MotorChoice[] = picker.periods.map((x) => ({
        id: encodeId("gp", { ...ctx, o: x.period * 1000 }),
        title: x.label,
        description: x.description,
      }));
      return out(env, "grupo-periodos", conGrupo(env, { ...ctx, o: 0 }, g, `${intro}Para el ${humanDate(ctx.d)}, ¿a qué hora del día les acomoda?`, prefix), rows);
    }
    const rows: MotorChoice[] = picker.page.map((t) => ({
      id: encodeId("gp", { ...ctx, t, c: libres.get(t) as ModoBot, o: 0 }),
      title: humanTime(t),
      description: libres.get(t) === "j" ? "Todos a la misma hora" : "Una tras otra",
    }));
    if (picker.more) rows.push({ id: encodeId("gp", { ...ctx, o: picker.nextO }), title: "Ver más horarios" });
    const per = ctx.o >= 1000 ? ` (${["", "mañana", "tarde", "noche"][Math.floor(ctx.o / 1000)]})` : "";
    return out(
      env,
      "grupo-horas",
      conGrupo(env, { ...ctx, o: 0 }, g, `${intro}Horarios donde caben los ${p} el ${humanDate(ctx.d)}${per}. ${MOTOR_TEXT.askHour}`, prefix),
      rows,
    );
  }

  // Confirmar.
  const modo = libres.get(ctx.t) as ModoBot;
  ctx.c = modo;
  ctx.o = 0;
  const total = env.settings.abilities.precios ? await groupTotal(env, g, barberId, modo) : null;
  const lines = [
    GRUPO_CONFIRM_HEADER,
    grupoBlock(ctx, g, env.services, env.barbers, { modo }),
    ...(total !== null ? [lineaTotal(total)] : []),
    "¿Las agendo?",
  ];
  return out(env, "grupo-confirmar", `${prefix}${lines.join("\n")}`, [
    // c = modo + huella de las personas: un «✅» de un resumen anterior no agenda otro grupo (hallazgo 8).
    { id: encodeId("gk", { ...ctx, c: `${modo}${huellaGrupo(g)}` }), title: "✅ Sí, agéndalas" },
    { id: encodeId("gp", { ...ctx, t: null, c: null, o: 0 }), title: "🕒 Otro horario" },
    { id: encodeId("cx"), title: "✖️ Mejor no" },
  ]);
}

/** La cita viva de quien escribe justo ese día a esa hora (null si no hay o si falla la lectura). */
async function citaPropiaDelChat(env: Env, dateISO: string, time: string): Promise<CitaPropia | null> {
  try {
    return await citaPropiaA({ shop: { id: env.shop.id, timezone: env.shop.timezone }, phone: env.phone, dateISO, time });
  } catch {
    return null;
  }
}

function acompanantesDe(g: GrupoBot): { name: string; serviceIds: string[] }[] {
  return g.personas.slice(1).map((x) => ({ name: x.name, serviceIds: x.s.slice() }));
}

function nombresConY(xs: string[]): string {
  return xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} y ${xs[xs.length - 1]}`;
}

function lineaPropia(env: Env, g: GrupoBot, propia: CitaPropia): string {
  const p = localParts(propia.startAt, env.shop.timezone);
  return (
    `📌 ${g.personas[0].name} ya tiene su cita el ${humanDate(p.dateISO)} a las ${humanTime(p.hhmm)}` +
    `${propia.barberName ? ` con ${propia.barberName}` : ""} (folio ${shortReference(propia.id)}).`
  );
}

/**
 * «Ya tienes tu cita a esa hora»: se confirma AGREGAR a los demás a ella (a la
 * misma hora con otro barbero o justo después con el mismo). null = la cita ya
 * no está; sigue el grupo normal.
 */
async function confirmarAgregar(env: Env, ctx: MotorCtx, g: GrupoBot, propia: CitaPropia, prefix: string): Promise<MotorOutput | null> {
  const r = await planAgregar({
    shop: { id: env.shop.id, timezone: env.shop.timezone },
    head: propia,
    companions: acompanantesDe(g),
    now: env.now,
  });
  if (r.ok === false && r.code === "notFound") return null;
  if (r.ok === false) return agregarNoSe(env, g, propia, r.code, prefix);
  const modo: ModoBot = r.modo === "juntos" ? "j" : "s";
  const c: MotorCtx = { ...ctx, c: modo, o: 0 };
  const otros = nombresConY(g.personas.slice(1).map((x) => x.name));
  const varios = g.personas.length > 2;
  const tz = env.shop.timezone;
  const total = env.settings.abilities.precios ? r.people.reduce((acc, x) => acc + x.total, 0) : null;
  const lines = [
    GRUPO_CONFIRM_HEADER,
    grupoBlock(c, g, env.services, env.barbers, { modo }),
    lineaPropia(env, g, propia),
    `Agrego a ${otros} a esa cita:`,
    // «➡️», nunca «• »: esas líneas son las del bloque 👥 y se leen de vuelta.
    ...r.people.map((x) => `➡️ ${x.name} — ${humanTime(localParts(x.startAt, tz).hhmm)}${x.barberName ? ` con ${x.barberName}` : ""}`),
    ...(total !== null ? [`💵 ${money(Math.round(total * 100) / 100)} más`] : []),
    varios ? "¿Los agrego?" : "¿Lo agrego?",
  ];
  return out(env, "grupo-agregar-confirmar", `${prefix}${lines.join("\n")}`, [
    { id: encodeId("gk", { ...c, c: `${modo}${huellaGrupo(g)}` }), title: varios ? "✅ Sí, agrégalos" : "✅ Sí, agrégalo" },
    { id: encodeId("cx"), title: "✖️ Mejor no" },
  ]);
}

/** No se pudo agregar a los demás: se dice claro qué quedó (su cita) y qué no (los demás). */
function agregarNoSe(env: Env, g: GrupoBot, propia: CitaPropia, code: Exclude<AgregarResult["code"], undefined>, prefix: string): MotorOutput {
  const otros = nombresConY(g.personas.slice(1).map((x) => x.name));
  const why =
    code === "taken"
      ? `Para ${otros} no hay lugar a esa hora ni justo después de tu cita.`
      : code === "enGrupo"
        ? "Tu cita ya va con otras personas apartadas."
        : code === "aprobacion"
          ? `Tu cita ya está confirmada y la barbería aprueba cada cita a mano: a ${otros} lo tiene que agregar alguien de la barbería.`
          : `A ${otros} no lo pude agregar por aquí.`;
  const handoffOk = env.settings.abilities.handoff;
  const text =
    `${prefix}${lineaPropia(env, g, propia)}\n` +
    `${why} Tu lugar sigue apartado; ${otros} todavía NO tiene lugar.\n` +
    (handoffOk ? "¿Te paso con alguien de la barbería para acomodarlo?" : "Escríbele directo a la barbería para acomodarlo, por favor.");
  const rows: MotorChoice[] = handoffOk
    ? [{ id: encodeId("hp"), title: "🙋 Sí, con una persona" }, { id: encodeId("cx"), title: "👍 Así déjalo" }]
    : [{ id: encodeId("cx"), title: "👍 Así déjalo" }];
  return out(env, "grupo-ya-tenias", text, rows);
}

/** Agrega de verdad a los acompañantes a la cita que ya tenía (dentro del candado). */
async function doAgregar(env: Env, ctx: MotorCtx, g: GrupoBot, propia: CitaPropia): Promise<MotorOutput> {
  const r = await agregarAcompanantes({
    shop: { id: env.shop.id, timezone: env.shop.timezone },
    headId: propia.id,
    phone: env.phone,
    companions: acompanantesDe(g),
    source: "WHATSAPP",
    now: env.now,
  });
  if (r.ok === false) {
    if (r.code === "notFound") return await advanceGroup(env, { ...ctx, o: 0 }, g);
    return agregarNoSe(env, g, propia, r.code, "");
  }
  const tz = env.shop.timezone;
  const p = localParts(propia.startAt, tz);
  const ref = shortReference(propia.id);
  const lista = [
    `• ${g.personas[0].name} — ${humanTime(p.hhmm)}${propia.barberName ? ` con ${propia.barberName}` : ""} (ya la tenías)`,
    ...r.people.map((x) => `• ${x.name} — ${humanTime(localParts(x.startAt, tz).hhmm)}${x.barberName ? ` con ${x.barberName}` : ""}`),
  ].join("\n");
  const extra = env.settings.abilities.precios ? ` Lo de ${nombresConY(r.people.map((x) => x.name))}: ${money(Math.round(r.people.reduce((a, x) => a + x.total, 0) * 100) / 100)}.` : "";
  const text =
    propia.status === "CONFIRMED"
      ? `✅ Listo, quedaron juntos el ${humanDate(p.dateISO)}:\n${lista}\n${extra ? `${extra.trim()} ` : ""}Su folio sigue siendo ${ref}.`
      : `📝 Listo, quedaron juntos el ${humanDate(p.dateISO)}:\n${lista}\nFalta que la barbería las confirme.${extra} Su folio sigue siendo ${ref}.`;
  env.effects.booked.push(ref);
  env.effects.summary.push(text);
  return out(env, "grupo-agregados", text);
}

function mismosServicios(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

/** Agenda TODAS las citas del grupo (las mismas reglas que la reserva en grupo de la página). */
async function doGroupBooking(env: Env, ctx: MotorCtx, g: GrupoBot | null): Promise<MotorOutput> {
  const p = ctx.p ?? 0;
  if (!g || g.personas.length !== p || sinServicio(g) >= 0 || !ctx.d || !ctx.t) return await advanceGroup(env, ctx, g);
  const barberId = barberIdOf(ctx);
  const modo: ModoBot | null = ctx.c === "j" || ctx.c === "s" ? ctx.c : null;
  if (!modo) return await advanceGroup(env, ctx, g);

  // Ya tiene su cita a esa hora: se agregan los demás a ella (nunca «ya tenías cita» callando a los demás).
  const propia = await citaPropiaDelChat(env, ctx.d, ctx.t);
  if (propia) return await doAgregar(env, ctx, g, propia);

  const shopRow = await prisma.barbershop.findUnique({
    where: { id: env.shop.id },
    select: {
      id: true, slug: true, name: true, phone: true, email: true, address: true, city: true,
      state: true, timezone: true, locale: true, logoUrl: true, plan: true, subscriptionStatus: true, isActive: true,
    },
  });
  if (!shopRow) return handoff(env, "No se encontró la barbería", MOTOR_TEXT.handoffAuto);

  const head = g.personas[0];
  const result = await createPublicBooking({
    shop: shopRow as never,
    serviceIds: head.s,
    barberId,
    dateISO: ctx.d,
    time: ctx.t,
    clientName: head.name,
    phone: env.phone,
    notes: `Agendada por el bot de WhatsApp (grupo de ${p}).`,
    now: env.now,
    source: "WHATSAPP",
    skipNotify: true,
    group: {
      mode: modo === "s" ? "seguidas" : "juntos",
      // Servicios propios solo de quien lleva otra cosa: si todos llevan lo
      // mismo, es exactamente la reserva en grupo de la página.
      companions: g.personas.slice(1).map((x) => (mismosServicios(x.s, head.s) ? x.name : { name: x.name, serviceIds: x.s })),
    },
  });

  if (result.ok === false) return await groupBookingError(env, ctx, g, result.code);

  const firm = result.status === "CONFIRMED";
  const tz = env.shop.timezone;
  const dia = humanDate(ctx.d);
  const price = env.settings.abilities.precios ? ` Total: ${money(result.total)}.` : "";
  if (result.duplicate || !result.group) {
    // Ya existía una cita de este número a esa hora (dos toques a la vez): no se creó
    // nada nuevo. Se dice claro que los demás NO quedaron (revisión ws6-t3, hallazgo 3).
    const otros = nombresConY(g.personas.slice(1).map((x) => x.name));
    const text =
      `Ya tenías apartada una cita el ${dia} a las ${humanTime(ctx.t)}${result.barberName ? ` con ${result.barberName}` : ""}. Tu folio es ${result.reference}.\n` +
      `${otros} todavía NO tiene lugar: escríbeme otra vez «somos ${g.personas.length}» para acomodarlos.`;
    return out(env, "grupo-duplicada", text);
  }
  const lista = [
    `• ${head.name} — ${humanTime(ctx.t)}${result.barberName ? ` con ${result.barberName}` : ""}`,
    ...result.group.people.map(
      (x) => `• ${x.name} — ${humanTime(localParts(new Date(x.startAt), tz).hhmm)}${x.barberName ? ` con ${x.barberName}` : ""}`,
    ),
  ].join("\n");

  const deposit = await pendingDeposit(env, result.appointmentId);
  let text: string;
  let kind = "grupo-agendada";
  if (deposit !== null) {
    const link = `${botPublicBase()}/b/${encodeURIComponent(env.shop.slug)}`;
    text =
      `⏳ Sus citas del ${dia} quedaron apartadas, pero NO están confirmadas: falta el anticipo` +
      `${deposit > 0 ? ` de ${money(deposit)}` : ""}.\n${lista}\nPáguenlo desde la página de reservas de la barbería y se confirman:\n${link}\n` +
      `${price ? `${price.trim()} ` : ""}Su folio es ${result.reference}.`;
    kind = "grupo-agendada-anticipo";
  } else {
    text = firm
      ? `✅ Sus citas quedaron confirmadas para el ${dia}:\n${lista}\n${price ? `${price.trim()} ` : ""}Su folio es ${result.reference}.`
      : `📝 Su solicitud quedó enviada para el ${dia}:\n${lista}\nFalta que la barbería la confirme.${price} Su folio es ${result.reference}.`;
  }
  env.effects.booked.push(result.reference);
  env.effects.summary.push(text);
  return out(env, kind, text);
}

async function groupBookingError(env: Env, ctx: MotorCtx, g: GrupoBot, code: string): Promise<MotorOutput> {
  switch (code) {
    case "slotTaken":
    case "pastDate":
      return await advanceGroup(
        env,
        { ...ctx, t: null, c: null, o: 0 },
        g,
        code === "slotTaken" ? "Ese horario se acaba de ocupar 😕." : "Ese horario ya pasó o es muy pronto.",
      );
    case "tooFar":
      return await advanceGroup(env, { ...ctx, d: null, t: null, c: null, o: 0 }, g);
    case "noServices":
      return await advanceGroup(env, { ...ctx, s: [], t: null, c: null, o: 0 }, { personas: g.personas.map((x) => ({ ...x, s: [] })) });
    case "badBarber":
      return await advanceGroup(env, { ...ctx, b: "any", t: null, c: null, o: 0 }, g, "Ese barbero ya no está disponible.");
    case "badGroup":
      return askNames(env, { ...ctx, c: null }, "Revisa los nombres: escríbelos solo con letras.\n\n");
    case "groupOff":
      return grupoApagado(env);
    default:
      return await bookingError(env, ctx, code);
  }
}

/** Lo que escribió a media cita del grupo, leído contra la pregunta que tenía delante. */
/** El día y la hora que trae el texto, encima de lo que ya se llevaba. */
function conDiaYHoraDelTexto(env: Env, ctx: MotorCtx, text: string): MotorCtx {
  if (!traeDiaUHora(text)) return ctx;
  const d = parseDateText(text, env.todayISO);
  const t = parseTimeText(text);
  return { ...ctx, ...(d ? { d } : {}), ...(t ? { t: t.candidates[0] } : {}) };
}

async function continueGroup(env: Env, flow: Extract<FlowContext, { kind: "group" }>): Promise<MotorOutput | null> {
  const text = env.text;
  const ctx: MotorCtx = { ...flow.ctx, o: 0 };
  const p = ctx.p ?? 0;

  // La salida, en cualquier paso: «no, solo yo», «nomás yo», «mejor uno».
  if (diceSoloYo(text)) return await salirASoloYo(env, ctx, flow.g);

  if (flow.paso === "count") {
    const n = leerCuantas(text);
    if (n === null) {
      // «mañana a las 4» no es «4 personas»: se anota el día o la hora y se vuelve a preguntar.
      if (!traeDiaUHora(text)) return null;
      return askCount(env, conDiaYHoraDelTexto(env, ctx, text), "Anotado. Y para apartar bien:");
    }
    // «2 a las 5»: el 2 son ellos y la hora se anota de una vez (vuelta 3, R2-5).
    const conDH = conDiaYHoraDelTexto(env, ctx, text);
    if (n <= 1) return await advanceBooking(env, { ...conDH, p: undefined, c: null });
    if (n > GRUPO_MAX_PERSONAS) return tooMany(env, conDH);
    if (!(await gruposListos())) return grupoApagado(env);
    return await advanceGroup(env, { ...conDH, p: n, c: null }, null);
  }

  if (flow.paso === "names" || flow.paso === "yo") {
    // Un «no» suelto no tira la cita: se pregunta si es solo para él (hallazgo 2).
    if (yesNo(text) === "no") return askSoloParaTi(env, ctx);
    // «hola», «quiero una cita», una pregunta larga: no son nombres; sigue su camino normal.
    if (detectIntent(text) !== null) return null;
  }

  if (flow.paso === "yo") {
    // «¿Y tú cómo te llamas?»: solo su nombre; los demás ya venían en 📝.
    const otros = flow.yaDichos ?? [];
    const raw = text.replace(/^\s*(me llamo|mi nombre es|yo soy|soy|yo)\s+/i, "").trim();
    const mio = limpiarNombre(raw);
    if (!mio || otros.length === 0) return askYo(env, ctx, otros, "Solo tu nombre, con letras (por ejemplo «Saúl»).\n\n");
    const names = [mio, ...otros].slice(0, GRUPO_MAX_PERSONAS);
    const g: GrupoBot = { personas: names.map((name, i) => ({ name, s: i === 0 ? ctx.s.slice() : [] })) };
    return await advanceGroup(env, { ...ctx, p: names.length, c: null }, g);
  }

  if (flow.paso === "names") {
    const leido = leerNombresDetalle(text, yoNombre(env));
    if (!leido && plain(text).split(" ").length > 8) return null;
    const tel = leido?.telefono ? "No necesito sus teléfonos: con el tuyo basta. " : "";
    if (!leido || leido.nombres.length < 2) {
      return askNames(env, ctx, `${tel}Necesito el nombre de cada una de las ${p} personas, separados por coma.\n\n`);
    }
    // Si da más (o menos) nombres que los que dijo, cuentan los nombres (hasta el tope).
    if (leido.nombres.length > GRUPO_MAX_PERSONAS) return tooMany(env, ctx);
    // «yo y Diego» y su perfil no trae un nombre que sirva: se le pregunta solo el suyo.
    const otros = leido.nombres.filter((x): x is string => !!x);
    if (otros.length !== leido.nombres.length) {
      return askYo(env, { ...ctx, p: leido.nombres.length, c: null }, otros, tel ? `${tel}\n\n` : "");
    }
    const g: GrupoBot = { personas: otros.map((name, i) => ({ name, s: i === 0 ? ctx.s.slice() : [] })) };
    return await advanceGroup(env, { ...ctx, p: otros.length, c: null }, g, tel.trim());
  }

  const g = flow.g;
  if (!g) return null;

  if (flow.paso === "service") {
    const i = sinServicio(g);
    if (i < 0) return null;
    if (i >= 1 && diceLoMismo(text)) return await advanceGroup(env, ctx, ponerServicio(g, i, GRUPO_LO_MISMO));
    const byName = matchServicesByName(text, env.services);
    if (byName.ids.length > 0) return await advanceGroup(env, ctx, ponerServicio(g, i, byName.ids));
    if (byName.candidates.length > 1) {
      return groupServicePicker(env, ctx, g, i, "", byName.candidates);
    }
    return null;
  }

  // Día, hora, «por la tarde», «con Beto» (en la lista de días u horas, o en la confirmación).
  const date = parseDateText(text, env.todayISO);
  const time = parseTimeText(text);
  const period = dayPeriod(text);
  let touched = false;
  const barber = matchBarberByName(text, env.barbers);
  if (barber) {
    ctx.b = barber.id;
    touched = true;
  } else if (saysAnyBarber(text)) {
    ctx.b = "any";
    touched = true;
  }
  if (date) {
    ctx.d = date;
    ctx.t = null;
    ctx.c = null;
    touched = true;
  }
  if (time) {
    touched = true;
    ctx.c = null;
    if (ctx.d) {
      const libres = await groupSlots(env, g, barberIdOf(ctx), ctx.d);
      let hit = time.candidates.find((c) => libres.has(c));
      // A esa hora ya tiene SU cita: advanceGroup ofrece agregar a los demás a ella.
      if (!hit) {
        for (const c of time.candidates) {
          if (await citaPropiaDelChat(env, ctx.d, c)) {
            hit = c;
            break;
          }
        }
      }
      if (!hit) return await advanceGroup(env, { ...ctx, t: null }, g, `A esa hora no caben los ${p}, pero en estos horarios sí:`);
      ctx.t = hit;
    } else {
      ctx.t = time.candidates[0];
    }
  } else if (period && ctx.d) {
    ctx.t = null;
    ctx.c = null;
    ctx.o = (period === "manana" ? 1 : period === "tarde" ? 2 : 3) * 1000;
    touched = true;
  }
  return touched ? await advanceGroup(env, ctx, g) : null;
}

/* ── Mis citas, mover y cancelar ──────────────────────────────────────── */

interface MyAppt {
  id: string;
  clientId: string | null;
  startAt: Date;
  status: string;
  barberName: string | null;
  services: string[];
}

const APPT_SELECT = {
  id: true,
  clientId: true,
  startAt: true,
  status: true,
  barber: { select: { name: true, nickname: true } },
  services: { select: { service: { select: { name: true } } } },
} as const;

function toMyAppt(r: {
  id: string;
  clientId: string | null;
  startAt: Date;
  status: string;
  barber: { name: string; nickname: string | null } | null;
  services: { service: { name: string } | null }[];
}): MyAppt {
  return {
    id: r.id,
    clientId: r.clientId,
    startAt: r.startAt,
    status: r.status,
    barberName: r.barber ? r.barber.nickname || r.barber.name : null,
    services: r.services.map((s) => s.service?.name ?? "").filter(Boolean),
  };
}

/** Citas vivas de ESTE teléfono y ESTA barbería. */
async function myUpcoming(env: Env): Promise<MyAppt[]> {
  const rows = await prisma.barberAppointment.findMany({
    where: {
      barbershopId: env.shop.id,
      OR: [{ clientPhone: env.phone }, { client: { phone: env.phone } }],
      startAt: { gte: env.now },
      status: { in: ["PENDING", "CONFIRMED"] },
    },
    orderBy: { startAt: "asc" },
    take: 12,
    select: APPT_SELECT,
  });
  return rows.map(toMyAppt);
}

/** Una cita por id, solo si es de este teléfono y esta barbería. */
async function ownAppt(env: Env, id: string | null): Promise<MyAppt | null> {
  if (!id) return null;
  const r = await prisma.barberAppointment.findFirst({
    where: {
      id,
      barbershopId: env.shop.id,
      OR: [{ clientPhone: env.phone }, { client: { phone: env.phone } }],
    },
    select: APPT_SELECT,
  });
  return r ? toMyAppt(r) : null;
}

function apptWhen(env: Env, a: MyAppt): string {
  const p = localParts(a.startAt, env.shop.timezone);
  return `${humanDate(p.dateISO)} a las ${humanTime(p.hhmm)}`;
}

function apptLine(env: Env, a: MyAppt): string {
  const state = a.status === "CONFIRMED" ? "confirmada" : "por confirmar";
  return `• ${apptWhen(env, a)} — ${a.services.join(" + ") || "Cita"}${a.barberName ? ` con ${a.barberName}` : ""} (${state})`;
}

async function showMine(env: Env): Promise<MotorOutput> {
  const rows = await myUpcoming(env);
  const a = env.settings.abilities;
  if (rows.length === 0) return out(env, "mis-citas", MOTOR_TEXT.noMine, a.agendar ? [bookChoice()] : []);
  const ops: MotorChoice[] = [];
  if (a.reagendar) ops.push({ id: encodeId("rs"), title: "🔁 Cambiar una cita" });
  if (a.cancelar) ops.push({ id: encodeId("cn"), title: "❌ Cancelar una cita" });
  if (a.agendar) ops.push(bookChoice());
  return out(env, "mis-citas", `Tus próximas citas:\n${rows.slice(0, 8).map((r) => apptLine(env, r)).join("\n")}`, ops.slice(0, 3));
}

async function pickAppointment(env: Env, kind: "rs" | "cn"): Promise<MotorOutput> {
  const rows = await myUpcoming(env);
  if (rows.length === 0) return out(env, "sin-citas", MOTOR_TEXT.noMine, env.settings.abilities.agendar ? [bookChoice()] : []);
  const next: MotorStep = kind === "rs" ? "rp" : "cp";
  if (rows.length === 1) {
    return kind === "rs"
      ? await rescheduleDays(env, { ...EMPTY_CTX, c: rows[0].id })
      : await confirmCancel(env, { ...EMPTY_CTX, c: rows[0].id });
  }
  const choices: MotorChoice[] = rows.slice(0, 10).map((r) => {
    const p = localParts(r.startAt, env.shop.timezone);
    return {
      id: encodeId(next, { c: r.id }),
      title: `${dayRowTitle(p.dateISO)} · ${humanTime(p.hhmm)}`,
      description: `${r.services.join(" + ") || "Cita"}${r.barberName ? ` · ${r.barberName}` : ""}`,
    };
  });
  return out(env, "elegir-cita", kind === "rs" ? "¿Cuál cita quieres cambiar?" : "¿Cuál cita quieres cancelar?", choices);
}

/**
 * Horas mínimas para cancelar o cambiar de ESTA barbería (Configuración,
 * ws6-t3; 0 = siempre, si no ha empezado). Se leen UNA vez por turno y son
 * las mismas que aplica «Mi cuenta» (cancelPortalAppointment / reagendar).
 */
function cancelHoursOf(env: Env): Promise<number> {
  env.cancelHours ??= readBarberCancelHours(env.shop.id);
  return env.cancelHours;
}

async function tooLate(env: Env, appt: { startAt: Date }): Promise<boolean> {
  return barberTooLateToChange(appt.startAt, env.now, await cancelHoursOf(env));
}

async function lateReply(env: Env, appt: { startAt: Date }): Promise<MotorOutput> {
  return out(env, "tarde", barberLateChangeReply(env.shop.phone, await cancelHoursOf(env), appt.startAt, env.now));
}

async function rescheduleDays(env: Env, ctx: MotorCtx): Promise<MotorOutput> {
  const appt = await ownAppt(env, ctx.c);
  if (!appt || (appt.status !== "PENDING" && appt.status !== "CONFIRMED")) {
    return out(env, "sin-citas", "Esa cita ya no se puede mover desde aquí.", mainMenu(env));
  }
  if (await tooLate(env, appt)) return await lateReply(env, appt);
  if (!appt.clientId) return handoff(env, "Cita sin ficha de cliente: no se puede mover por el bot", MOTOR_TEXT.handoffAuto);
  // Cita con acompañantes (ws6-t2): se mueve el grupo ENTERO.
  const grupoDias = await grupoDeMiCita(env, appt.id);
  if (grupoDias) return await groupMoveDays(env, ctx, appt, grupoDias);

  const r = await getRescheduleOptions({
    shop: { id: env.shop.id, timezone: env.shop.timezone },
    clientId: appt.clientId,
    appointmentId: appt.id,
    mode: "dias",
    now: env.now,
  });
  if (r.ok === false) return r.code === "tooLate" ? await lateReply(env, appt) : out(env, "sin-citas", "Esa cita ya no se puede mover desde aquí.", mainMenu(env));
  const days = r.days ?? [];
  if (days.length === 0) return handoff(env, "No hay días con lugar para mover la cita", MOTOR_TEXT.noDays);
  const { page, more, next } = paginate(days, ctx.o);
  const rows: MotorChoice[] = page.map((d) => ({
    id: encodeId("rd", { c: appt.id, d }),
    title: dayRowTitle(d),
    description: dayRowDescription(d, env.todayISO),
  }));
  if (more) rows.push({ id: encodeId("rp", { c: appt.id, o: next }), title: "Ver más días" });
  return out(env, "mover-dias", `🔁 Cita del ${apptWhen(env, appt)}\n\nTu cita es el ${apptWhen(env, appt)}. ¿A qué día la movemos? Elige uno o escríbeme el día.`, rows);
}

async function rescheduleHours(env: Env, ctx: MotorCtx): Promise<MotorOutput> {
  const appt = await ownAppt(env, ctx.c);
  if (!appt || !ctx.d) return out(env, "sin-citas", "Esa cita ya no se puede mover desde aquí.", mainMenu(env));
  if (await tooLate(env, appt)) return await lateReply(env, appt);
  if (!appt.clientId) return handoff(env, "Cita sin ficha de cliente: no se puede mover por el bot", MOTOR_TEXT.handoffAuto);
  const grupoHoras = await grupoDeMiCita(env, appt.id);
  if (grupoHoras) return await groupMoveHours(env, ctx, appt, grupoHoras);
  const r = await getRescheduleOptions({
    shop: { id: env.shop.id, timezone: env.shop.timezone },
    clientId: appt.clientId,
    appointmentId: appt.id,
    mode: "horas",
    dateISO: ctx.d,
    now: env.now,
  });
  if (r.ok === false) return r.code === "tooLate" ? await lateReply(env, appt) : await rescheduleDays(env, { ...ctx, d: null });
  const times = (r.slots ?? []).map((s) => s.time);
  if (times.length === 0) {
    return await rescheduleDays(env, { ...ctx, d: null, o: 0 });
  }
  const picker = hourPicker(times, ctx.o);
  if (picker.kind === "periods") {
    const periodRows: MotorChoice[] = picker.periods.map((p) => ({
      id: encodeId("rd", { c: appt.id, d: ctx.d, o: p.period * 1000 }),
      title: p.label,
      description: p.description,
    }));
    return out(env, "mover-periodos", `🔁 Cita del ${apptWhen(env, appt)}\n\nPara el ${humanDate(ctx.d)}, ¿a qué hora del día la movemos?`, periodRows);
  }
  const rows: MotorChoice[] = picker.page.map((t) => ({
    id: encodeId("rh", { c: appt.id, d: ctx.d, t }),
    title: humanTime(t),
    description: humanDate(ctx.d as string),
  }));
  if (picker.more) rows.push({ id: encodeId("rd", { c: appt.id, d: ctx.d, o: picker.nextO }), title: "Ver más horarios" });
  return out(env, "mover-horas", `🔁 Cita del ${apptWhen(env, appt)}\n\nHorarios libres del ${humanDate(ctx.d)}. ¿A qué hora la movemos? Elige una o escríbeme la hora.`, rows);
}

async function doReschedule(env: Env, ctx: MotorCtx): Promise<MotorOutput> {
  const appt = await ownAppt(env, ctx.c);
  if (!appt || !ctx.d || !ctx.t) return out(env, "sin-citas", "Esa cita ya no se puede mover desde aquí.", mainMenu(env));
  if (await tooLate(env, appt)) return await lateReply(env, appt);
  if (!appt.clientId) return handoff(env, "Cita sin ficha de cliente: no se puede mover por el bot", MOTOR_TEXT.handoffAuto);
  const grupoMover = await grupoDeMiCita(env, appt.id);
  if (grupoMover) return await doGroupMove(env, ctx, appt, grupoMover);

  const r = await rescheduleFromPortal({
    shop: { id: env.shop.id, timezone: env.shop.timezone, locale: env.shop.locale },
    clientId: appt.clientId,
    appointmentId: appt.id,
    dateISO: ctx.d,
    time: ctx.t,
    now: env.now,
  });
  const ref = shortReference(appt.id);
  const when = `${humanDate(ctx.d)} a las ${humanTime(ctx.t)}`;
  if (r.ok === true) {
    if (r.mode === "moved") {
      const text = `🗓️ Tu cita se movió al ${when}. Tu folio sigue siendo ${ref}.`;
      env.effects.rescheduled.push(ref);
      env.effects.summary.push(text);
      return out(env, "movida", text);
    }
    // Política manual: queda como solicitud y la cita sigue en su hora.
    const text = `📝 Pedí el cambio al ${when}. Tu cita sigue en su hora de siempre hasta que la barbería lo acepte. Tu folio es ${ref}.`;
    env.effects.rescheduled.push(ref);
    env.effects.summary.push(text);
    return out(env, "movida-solicitud", text);
  }
  switch (r.code) {
    case "taken":
      return await rescheduleHours(env, { ...ctx, t: null, o: 0 });
    case "tooLate":
      return await lateReply(env, appt);
    case "pastDate":
    case "tooFar":
    case "same":
    case "badRequest":
      return await rescheduleDays(env, { ...ctx, d: null, t: null, o: 0 });
    default:
      return out(env, "sin-citas", "Esa cita ya no se puede mover desde aquí.", mainMenu(env));
  }
}

async function confirmCancel(env: Env, ctx: MotorCtx): Promise<MotorOutput> {
  const appt = await ownAppt(env, ctx.c);
  if (!appt || (appt.status !== "PENDING" && appt.status !== "CONFIRMED")) {
    return out(env, "sin-citas", "Esa cita ya no se puede cancelar desde aquí.", mainMenu(env));
  }
  if (await tooLate(env, appt)) return await lateReply(env, appt);
  return out(env, "cancelar-confirmar", `¿Cancelo tu cita del ${apptWhen(env, appt)}${appt.services.length ? ` (${appt.services.join(" + ")})` : ""}?`, [
    { id: encodeId("cy", { c: appt.id }), title: "✅ Sí, cancelar" },
    { id: encodeId("cx"), title: "↩️ No, déjala" },
  ]);
}

async function doCancel(env: Env, ctx: MotorCtx): Promise<MotorOutput> {
  const appt = await ownAppt(env, ctx.c);
  if (!appt) return out(env, "sin-citas", "No encontré esa cita a nombre de este teléfono.", mainMenu(env));
  if (await tooLate(env, appt)) return await lateReply(env, appt);
  if (!appt.clientId) {
    // Cita del panel sin ficha: se cancela por la pertenencia del TELÉFONO (ya comprobada en ownAppt).
    const done = await cancelWithoutClient(env, appt);
    if (!done) return out(env, "sin-citas", "Esa cita ya no se puede cancelar desde aquí. Si quieres, te paso con alguien.", mainMenu(env));
    const ref = shortReference(appt.id);
    const text = `❌ Tu cita ${ref} quedó cancelada${yLasDe(done.nombres)}.`;
    env.effects.cancelled.push(ref);
    env.effects.summary.push(text);
    return out(env, "cancelada", text, env.settings.abilities.agendar ? [bookChoice()] : []);
  }
  // Sus acompañantes se cancelan con ella (cancelarAcompanantes): se dice quiénes (ws6-t2, hallazgo 10).
  const grupoCancelado = await grupoDeMiCita(env, appt.id);
  const r = await cancelPortalAppointment({
    barbershopId: env.shop.id,
    clientId: appt.clientId,
    appointmentId: appt.id,
    now: env.now,
  });
  if (r.ok === true) {
    const ref = shortReference(appt.id);
    const otros = grupoCancelado ? grupoCancelado.items.slice(1).map((x) => x.name) : [];
    const text = `❌ Tu cita ${ref} quedó cancelada${yLasDe(otros)}.`;
    env.effects.cancelled.push(ref);
    env.effects.summary.push(text);
    return out(env, "cancelada", text, env.settings.abilities.agendar ? [bookChoice()] : []);
  }
  if (r.code === "tooLate") return await lateReply(env, appt);
  return out(env, "sin-citas", "Esa cita ya no se puede cancelar desde aquí. Si quieres, te paso con alguien.", mainMenu(env));
}

/**
 * La IA libre detectó que el cliente quiere agendar, mover, cancelar o ver sus
 * citas: el turno pasa al motor (paso 3), nunca se manda un horario del modelo.
 */
export async function runMotorFlow(
  input: MotorInput,
  flow: "agendar" | "reagendar" | "cancelar" | "mis_citas",
): Promise<MotorOutput | null> {
  const env: Env = { ...input, effects: emptyMotorEffects() };
  const a = env.settings.abilities;
  switch (flow) {
    case "agendar":
      return a.agendar ? await startBooking(env, env.text) : null;
    case "reagendar":
      return a.reagendar ? await pickAppointment(env, "rs") : null;
    case "cancelar":
      return a.cancelar ? await pickAppointment(env, "cn") : null;
    case "mis_citas":
      return await showMine(env);
    default:
      return null;
  }
}

/**
 * Cancelación de una cita SIN ficha de cliente (la creó el panel con solo un
 * teléfono): cancelPortalAppointment pide el clientId, así que aquí se hace lo
 * mismo con la pertenencia por teléfono — estado, recordatorios en cola y
 * Google Calendar. Devuelve false si la cita ya no estaba viva.
 */
async function cancelWithoutClient(env: Env, appt: MyAppt): Promise<{ nombres: string[] } | null> {
  const done = await prisma.$transaction(async (tx) => {
    const res = await tx.barberAppointment.updateMany({
      where: { id: appt.id, barbershopId: env.shop.id, status: { in: ["PENDING", "CONFIRMED"] } },
      data: { status: "CANCELLED" },
    });
    if (res.count === 0) return null;
    await tx.barberMessage.updateMany({
      where: pendingReminderInvalidationWhere(env.shop.id, appt.id),
      data: reminderInvalidationData("CANCELLED"),
    });
    // Sus acompañantes se van con ella (vuelta 3: este camino los dejaba vivos).
    return cancelarAcompanantesTx(tx, env.shop.id, appt.id);
  });
  if (done) await sincronizarCitaGoogleEnSegundoPlano(env.shop.id, [appt.id, ...done.ids]);
  return done ? { nombres: done.nombres } : null;
}

/**
 * Anticipo POR PAGAR de una cita recién creada (lo escribe createPublicBooking
 * en depositAmount / depositStatus cuando resolveDepositForBooking pide uno).
 * null = sin anticipo pendiente; 0 = lo hay pero sin monto legible.
 */
async function pendingDeposit(env: Env, appointmentId: string): Promise<number | null> {
  try {
    const row = await prisma.barberAppointment.findFirst({
      where: { id: appointmentId, barbershopId: env.shop.id },
      select: { depositAmount: true, depositStatus: true },
    });
    if (!row || row.depositStatus === null || row.depositStatus === undefined) return null;
    if (row.depositStatus !== "PENDING") return null;
    const amount = row.depositAmount === null ? 0 : Number(row.depositAmount);
    return Number.isFinite(amount) ? amount : 0;
  } catch {
    return null;
  }
}

/* ── Mover una cita de grupo (ws6-t2, vuelta 2) ───────────────────────── */

/*
   «Cámbiame la cita» de quien reservó un grupo mueve a TODOS (revisión ws6-t3,
   hallazgo 4): solo se ofrecen días y horas donde cabe el grupo entero (a la
   misma hora con barberos distintos o una tras otra con el mismo) y se mueven
   todas en una sola transacción (grupo-bot.ts → moverGrupo). Si no caben, se
   dice. Con la política manual el cambio va por la barbería: no hay solicitud
   de «todo el grupo» en el panel.
*/

/** El grupo con acompañantes vivos de esta cita de quien escribe (null = cita sola, o sin las tablas). */
async function grupoDeMiCita(env: Env, appointmentId: string): Promise<GrupoParaMover | null> {
  try {
    return await grupoParaMover(env.shop.id, appointmentId);
  } catch {
    return null;
  }
}

function otrosDelGrupo(grupo: GrupoParaMover): string {
  return nombresConY(grupo.items.slice(1).map((x) => x.name).filter(Boolean)) || "sus acompañantes";
}

function grupoNoSeMueve(env: Env, grupo: GrupoParaMover): MotorOutput {
  return handoff(
    env,
    "Quiere mover una cita de grupo y la barbería aprueba los cambios a mano",
    `Tu cita va junto con ${otrosDelGrupo(grupo)}. Para moverlos a todos te paso con alguien de la barbería. 🙏`,
  );
}

async function groupMoveDays(env: Env, ctx: MotorCtx, appt: MyAppt, grupo: GrupoParaMover, note = ""): Promise<MotorOutput> {
  if (!(await puedeMoverGrupo(env.shop.id, grupo))) return grupoNoSeMueve(env, grupo);
  const n = grupo.items.length;
  const days = await diasParaGrupo({ shop: { id: env.shop.id, timezone: env.shop.timezone }, grupo, fromISO: env.todayISO, now: env.now });
  if (days.length === 0) {
    return handoff(
      env,
      "No hay días con lugar para mover la cita de grupo",
      `${note}No veo un día en las próximas semanas donde quepan los ${n} juntos. Te paso con alguien de la barbería. 🙏`,
    );
  }
  const { page, more, next } = paginate(days, ctx.o);
  const rows: MotorChoice[] = page.map((d) => ({
    id: encodeId("rd", { c: appt.id, d }),
    title: dayRowTitle(d),
    description: dayRowDescription(d, env.todayISO),
  }));
  if (more) rows.push({ id: encodeId("rp", { c: appt.id, o: next }), title: "Ver más días" });
  const when = apptWhen(env, appt);
  return out(
    env,
    "mover-grupo-dias",
    `🔁 Cita del ${when}\n\n${note}Tu cita es el ${when}, junto con ${otrosDelGrupo(grupo)}: los muevo a todos. ¿A qué día la movemos? Elige uno o escríbeme el día.`,
    rows,
  );
}

async function groupMoveHours(env: Env, ctx: MotorCtx, appt: MyAppt, grupo: GrupoParaMover, note = ""): Promise<MotorOutput> {
  if (!(await puedeMoverGrupo(env.shop.id, grupo))) return grupoNoSeMueve(env, grupo);
  if (!ctx.d) return await groupMoveDays(env, ctx, appt, grupo, note);
  const n = grupo.items.length;
  const horas = await horasParaGrupo({ shop: { id: env.shop.id, timezone: env.shop.timezone }, grupo, dateISO: ctx.d, now: env.now });
  if (horas.size === 0) {
    return await groupMoveDays(env, { ...ctx, d: null, o: 0 }, appt, grupo, `${note}El ${humanDate(ctx.d)} ya no caben los ${n}. `);
  }
  const when = apptWhen(env, appt);
  const picker = hourPicker(Array.from(horas.keys()), ctx.o);
  if (picker.kind === "periods") {
    const periodRows: MotorChoice[] = picker.periods.map((p) => ({
      id: encodeId("rd", { c: appt.id, d: ctx.d, o: p.period * 1000 }),
      title: p.label,
      description: p.description,
    }));
    return out(env, "mover-grupo-periodos", `🔁 Cita del ${when}\n\n${note}Para el ${humanDate(ctx.d)}, ¿a qué hora del día la movemos? (los ${n} juntos)`, periodRows);
  }
  const rows: MotorChoice[] = picker.page.map((t) => ({
    id: encodeId("rh", { c: appt.id, d: ctx.d, t }),
    title: humanTime(t),
    description: horas.get(t) === "juntos" ? "Todos a la misma hora" : "Una tras otra",
  }));
  if (picker.more) rows.push({ id: encodeId("rd", { c: appt.id, d: ctx.d, o: picker.nextO }), title: "Ver más horarios" });
  return out(
    env,
    "mover-grupo-horas",
    `🔁 Cita del ${when}\n\n${note}Horarios libres del ${humanDate(ctx.d)}. Ahí caben los ${n}. ¿A qué hora la movemos? Elige una o escríbeme la hora.`,
    rows,
  );
}

async function doGroupMove(env: Env, ctx: MotorCtx, appt: MyAppt, grupo: GrupoParaMover): Promise<MotorOutput> {
  if (!ctx.d || !ctx.t) return await groupMoveDays(env, { ...ctx, o: 0 }, appt, grupo);
  const r = await moverGrupo({
    shop: { id: env.shop.id, timezone: env.shop.timezone, locale: env.shop.locale },
    grupo,
    dateISO: ctx.d,
    time: ctx.t,
    now: env.now,
  });
  const ref = shortReference(appt.id);
  if (r.ok === true) {
    const tz = env.shop.timezone;
    const lista = r.people
      .map((x) => `• ${x.name} — ${humanTime(localParts(x.startAt, tz).hhmm)}${x.barberName ? ` con ${x.barberName}` : ""}`)
      .join("\n");
    const text = `🗓️ Sus citas se movieron al ${humanDate(ctx.d)}:\n${lista}\nTu folio sigue siendo ${ref}.`;
    env.effects.rescheduled.push(ref);
    env.effects.summary.push(text);
    return out(env, "movida-grupo", text);
  }
  switch (r.code) {
    case "taken":
      return await groupMoveHours(env, { ...ctx, t: null, o: 0 }, appt, grupo, `A esa hora ya no caben los ${grupo.items.length} 😕. `);
    case "aprobacion":
      return grupoNoSeMueve(env, grupo);
    case "same":
      return await groupMoveDays(env, { ...ctx, d: null, t: null, o: 0 }, appt, grupo, "Ya están a esa hora. ");
    default:
      return out(env, "sin-citas", "Esa cita cambió mientras tanto; revisa tus citas.", mainMenu(env));
  }
}
