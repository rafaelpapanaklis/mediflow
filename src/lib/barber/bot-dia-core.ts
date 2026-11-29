/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — ¿SE PUEDE AGENDAR ESE DÍA? (núcleo puro del bot)
   ws6-t1, 25-nov-2026.

   El bot fijaba el día que pedía el cliente («¿tienes citas para hoy?» un
   domingo), preguntaba servicio y barbero, y SOLO al buscar horas descubría
   que no había nada: «El domingo 22 de noviembre ya no tiene lugar». Parecía
   que iba a agendar. Aquí se decide, ANTES de preguntar nada, si ese día:

     · la barbería no abre ese día de la semana  → «Los domingos no abrimos.»
     · la barbería cerró ese día (bloqueo de barbería completa, p. ej. un
       festivo)                                   → «El <día> no abrimos.»
     · hay turnos, pero todos los barberos tienen bloqueado el día
                                                   → «El <día> no hay barberos con lugar.»
     · abre (alguien trabaja)                      → sigue el flujo.
     · ningún barbero activo tiene NINGÚN turno (barbería recién dada de alta)
                                                   → sin aviso: no se inventa un cierre;
                                                     sigue el flujo de siempre.

   «Abre» sale de lo MISMO que usa el motor de disponibilidad (booking.ts):
   los turnos (BarberSchedule) de los barberos ACTIVOS y los bloqueos
   (BarberTimeOff; sin barbero = toda la barbería). Un barbero dado de baja o
   sin ningún turno no abre la barbería, igual que no da horas.

   Sin prisma ni "server-only": lo prueban tests planos. Los textos van en
   es y en según el idioma de la barbería (bot.{es,en}.json → chat.*).
   ═══════════════════════════════════════════════════════════════════════ */

import { barberDayWindows, hasAnySchedule, weekdayOfISO, type ScheduleLike } from "./agenda";
import { barberDayStatus, type BarberDayStatus, type TimeOffLike } from "./quien-trabaja";
import { duracionConBarbero, type AjustesPorBarbero } from "./precio-barbero-core";
import { getBarberDict } from "@/i18n/dictionaries/barber";
import { makeBarberT } from "./i18n";

export type DiaBarberia =
  /** Alguien trabaja ese día: se puede seguir. */
  | "abre"
  /** Ningún barbero activo tiene turno ese día de la semana (p. ej. domingo). */
  | "cierraSemanal"
  /** Habría turno, pero un bloqueo de TODA la barbería tapa el día (festivo, cierre). */
  | "cierraPuntual"
  /** Habría turno, pero todos los que trabajan tienen bloqueado el día (vacaciones, salidas). */
  | "sinBarberos"
  /** Ningún barbero activo tiene NINGÚN turno cargado: no se sabe cuándo abre (no se dice nada). */
  | "sinHorarios";

export interface DiaInput {
  /**
   * Ids de los barberos ACTIVOS de la sede. El motor pasa los de los turnos que
   * leyó (todos los activos, sin el tope de la lista de nombres del bot).
   */
  barberIds: string[];
  /** Turnos (pueden venir de más barberos: solo cuentan los de `barberIds`). */
  schedules: ScheduleLike[];
  /** Bloqueos que tocan el día; barberId null = toda la barbería. */
  timeOff: TimeOffLike[];
  dateISO: string;
  timezone: string;
}

/** ¿Qué pasa en la barbería ese día? (solo turnos y bloqueos; las citas no cuentan aquí). */
export function diaDeLaBarberia(input: DiaInput): DiaBarberia {
  // Sin ningún turno en ningún día no hay «cierre» que anunciar: es que aún no los cargaron.
  if (!input.barberIds.some((id) => hasAnySchedule(input.schedules, id))) return "sinHorarios";
  const dow = weekdayOfISO(input.dateISO);
  const conTurno = input.barberIds.filter((id) => barberDayWindows(input.schedules, id, dow).length > 0);
  if (conTurno.length === 0) return "cierraSemanal";

  const status = (timeOff: TimeOffLike[], barberId: string): BarberDayStatus =>
    barberDayStatus({ schedules: input.schedules, timeOff, barberId, dateISO: input.dateISO, timezone: input.timezone });

  if (conTurno.some((id) => status(input.timeOff, id) === "works")) return "abre";
  // Nadie trabaja. ¿Es por un cierre de la barbería entera? Sin esos bloqueos, alguien trabajaría.
  const propios = input.timeOff.filter((t) => t.barberId !== null);
  return conTurno.some((id) => status(propios, id) === "works") ? "cierraPuntual" : "sinBarberos";
}

/** ¿Ese barbero trabaja ese día? «unknown» = no tiene ningún turno cargado (no se le puede agendar). */
export function barberoEseDia(input: Omit<DiaInput, "barberIds"> & { barberId: string }): BarberDayStatus {
  return barberDayStatus(input);
}

/**
 * Los barberos que el bot puede ofrecer: activos y con algún turno (sin
 * turno, el motor de disponibilidad nunca les da hora). Con día, solo los que
 * trabajan ESE día. Respeta el orden de `barbers`.
 */
export function barberosParaOfrecer<T extends { id: string }>(
  barbers: readonly T[],
  schedules: ScheduleLike[],
  timeOff: TimeOffLike[],
  dateISO: string | null,
  timezone: string,
): T[] {
  return barbers.filter((b) =>
    dateISO
      ? barberDayStatus({ schedules, timeOff, barberId: b.id, dateISO, timezone }) === "works"
      : hasAnySchedule(schedules, b.id),
  );
}

/**
 * La duración MÁS CORTA con la que cada barbero puede atender algo, entre
 * los servicios activos, con sus duraciones propias (idea 9). Sirve para
 * saber, SIN el servicio, si a alguien todavía le cabe algo ese día: con el
 * «más corto del catálogo» se negaba un día con hueco cuando un barbero tarda
 * más que el catálogo justo en ese servicio.
 *
 * `durationMin` = el más corto del catálogo (lo usan los barberos sin
 * duraciones propias); `durationByBarber` = el mínimo de cada barbero que sí
 * tiene alguna. Mismo formato que loadBookingDurations / getPublicSlots.
 */
export function duracionMinimaPorBarbero(
  services: readonly { id: string; durationMin: number }[],
  ajustes: AjustesPorBarbero,
): { durationMin: number; durationByBarber: Map<string, number> } {
  const durationMin = services.reduce((m, s) => Math.min(m, Number(s.durationMin) || Infinity), Infinity);
  const conPropias = new Set<string>();
  for (const a of Array.from(ajustes.values())) if (a.durationMin !== null) conPropias.add(a.barberId);
  const durationByBarber = new Map<string, number>();
  for (const b of Array.from(conPropias)) {
    const min = services.reduce((m, s) => Math.min(m, duracionConBarbero(s, b, ajustes) || Infinity), Infinity);
    if (Number.isFinite(min)) durationByBarber.set(b, min);
  }
  return { durationMin: Number.isFinite(durationMin) ? durationMin : 0, durationByBarber };
}

/* ── Textos (es / en) ─────────────────────────────────────────────────── */

export type BotLocale = "es" | "en";

export function botLocale(locale: string | null | undefined): BotLocale {
  return locale === "en" ? "en" : "es";
}

function chatT(locale: BotLocale) {
  return makeBarberT(getBarberDict(locale), "barber.bot.chat");
}

const MESES_ES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];
const DIAS_ES = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

/** «domingo 22 de noviembre» / «Sunday, November 22». */
export function fechaHumana(dateISO: string, locale: BotLocale): string {
  const [y, m, d] = dateISO.split("-").map(Number);
  if (!y || !m || !d) return dateISO;
  const dow = weekdayOfISO(dateISO);
  if (locale === "en") {
    return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(
      new Date(Date.UTC(y, m - 1, d)),
    );
  }
  return `${DIAS_ES[dow]} ${d} de ${MESES_ES[m - 1]}`;
}

/**
 * El aviso de entrada para un día en que no se agenda. «Los domingos no
 * abrimos.» / «El jueves 24 de diciembre no abrimos.» / «El lunes 30 de
 * noviembre no hay barberos con lugar.» null = el día abre (o no hay turnos
 * cargados: no se inventa un cierre).
 */
export function avisoDelDia(dia: DiaBarberia, dateISO: string, locale: BotLocale): string | null {
  if (dia === "abre" || dia === "sinHorarios") return null;
  const t = chatT(locale);
  if (dia === "cierraSemanal") return t(`closedWeekly.${weekdayOfISO(dateISO)}`);
  if (dia === "cierraPuntual") return t("closedDay", { day: fechaHumana(dateISO, locale) });
  return t("noBarbers", { day: fechaHumana(dateISO, locale) });
}

/** «El sábado 28 de noviembre ya no tiene lugar.» (abre, pero no queda ningún hueco para nadie). */
export function avisoDiaLleno(dateISO: string, locale: BotLocale): string {
  return chatT(locale)("dayFull", { day: fechaHumana(dateISO, locale) });
}

/** «Barbero Alexis no trabaja el domingo 22 de noviembre.» / «… no tiene horario para citas por aquí.» */
export function avisoBarbero(nombre: string, status: BarberDayStatus, dateISO: string | null, locale: BotLocale): string {
  const t = chatT(locale);
  if (status === "unknown" || !dateISO) return t("barberNoSchedule", { name: nombre });
  return t("barberOff", { name: nombre, day: fechaHumana(dateISO, locale) });
}

/** Día lleno sin otros días con lugar pero con lista de espera: «Si quieres, te aviso si se libera.» */
export function soloListaDeEspera(locale: BotLocale): string {
  return chatT(locale)("waitlistOnly");
}

/** Lo que sigue al aviso: la lista de días con lugar (o que no hay ninguno). */
export function siguenDias(hay: boolean, locale: BotLocale): string {
  return chatT(locale)(hay ? "otherDays" : "noOtherDays");
}

/** «¿Con quién quieres tu cita?» tras decir que el elegido no trabaja. */
export function otroBarbero(locale: BotLocale): string {
  return chatT(locale)("pickOtherBarber");
}

/** Fila «Otro día con <nombre>». */
export function otroDiaCon(nombre: string, locale: BotLocale): string {
  return chatT(locale)("otherDayWith", { name: nombre });
}

/* ── No repetir idéntico ─────────────────────────────────────────────── */

/** Lo que el bot guardó en la bandeja: el texto + «🔘 Opciones: …» al final (whatsapp.ts). */
function sinLineaDeOpciones(body: string): string {
  const i = body.lastIndexOf("\n🔘 ");
  return (i >= 0 ? body.slice(0, i) : body).trim();
}

/**
 * Si el cliente repite la pregunta y la respuesta saldría IDÉNTICA a la
 * última, se le antepone «Como te decía:» (y a la siguiente «Te lo dejo de
 * nuevo:», alternando): nunca dos mensajes iguales seguidos. `tercera` =
 * ya iba la segunda vez seguida (para ofrecer una persona).
 */
export function sinEco(
  reply: string,
  lastBotText: string | null | undefined,
  locale: BotLocale,
): { reply: string; tercera: boolean } {
  const last = lastBotText ? sinLineaDeOpciones(lastBotText) : "";
  if (!last) return { reply, tercera: false };
  const t = chatT(locale);
  const lead1 = t("repeatLead1");
  const lead2 = t("repeatLead2");
  const base = reply.trim();
  if (last === base || last === `${lead2}\n\n${base}`) return { reply: `${lead1}\n\n${base}`, tercera: last !== base };
  if (last === `${lead1}\n\n${base}`) return { reply: `${lead2}\n\n${base}`, tercera: true };
  return { reply, tercera: false };
}
