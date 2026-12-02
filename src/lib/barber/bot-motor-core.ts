/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — NÚCLEO PURO del MOTOR del bot (ws6-t3, 17-nov-2026).

   Sin prisma ni "server-only": lo prueban tests planos. Aquí vive todo lo que
   decide algo sin tocar la base:

     · el CÓDIGO de los ids de botón/fila (`bot:bk:<paso>:…`). Barber no guarda
       estado por conversación, así que lo ya elegido (servicio, barbero, día…)
       viaja DENTRO del id de cada opción: un toque trae todo lo que hace falta
       para seguir, y cada paso se vuelve a validar contra la agenda real;
     · leer lo que escribe el cliente (intención, fecha, hora, servicio, sí/no);
     · coincidencia de preguntas frecuentes (copiada del dental, no importada);
     · armado de listas y botones dentro de los límites de Meta;
     · horario del bot (el suyo o el de la barbería) y textos fijos.

   Se COPIA del bot del dental (src/lib/whatsapp/bot/booking-parse.ts,
   menu-agenda-core.ts, engine.ts) lo que sirve a una barbería; nunca se importa.
   ═══════════════════════════════════════════════════════════════════════ */

import {
  BARBER_BOT_OPTION_ID_PREFIX,
  botAnswersNow,
  type BarberBotFaq,
  type BarberBotHours,
  type BarberBotSettings,
} from "@/lib/barber/bot-core";
import { addIsoDays, isValidIsoDate } from "@/lib/barber/booking-core";
import { GRUPO_MAX_PERSONAS } from "@/lib/barber/grupo-core";

/* ── Opciones con id propio ──────────────────────────────────────────── */

/** Una opción que el cliente toca. Con `id` propio el toque dice qué paso sigue. */
export interface MotorChoice {
  id?: string;
  title: string;
  description?: string;
}

/** Lo que el motor hizo en el turno (para el panel y para el puente). */
export interface MotorEffects {
  booked: string[];
  cancelled: string[];
  rescheduled: string[];
  /** Frases ya dichas al cliente (red de seguridad si algo posterior falla). */
  summary: string[];
  handoff: boolean;
  handoffReason: string | null;
}

export function emptyMotorEffects(): MotorEffects {
  return { booked: [], cancelled: [], rescheduled: [], summary: [], handoff: false, handoffReason: null };
}

/* ── Ids de botón: bot:bk:<paso>:<s>:<b>:<d>:<t>:<c>:<o>[:g<p>] ───────── */

export const MOTOR_ID_PREFIX = `${BARBER_BOT_OPTION_ID_PREFIX}bk:` as const;

/**
 * Pasos. El id dice QUÉ SIGUE a partir de lo elegido:
 *   nb nueva cita · mi mis citas · rs elegir cita para mover · cn elegir cita para cancelar
 *   sv servicio elegido · br barbero elegido · dy día elegido · hr hora elegida · ok confirmar · ch otro horario
 *   wl lista de espera · rp/rd/rh mover (cita / día / hora) · cp/cy/cx cancelar (cita / sí / no)
 *   hp hablar con una persona
 *   VARIAS PERSONAS (ws6-t2): gp seguir con el grupo (cuántos, día, periodo, página) ·
 *   gs servicio de una persona del grupo · gk agendar las citas del grupo
 */
export type MotorStep =
  | "nb" | "mi" | "rs" | "cn"
  | "sv" | "br" | "dy" | "hr" | "ok" | "ch" | "wl"
  | "rp" | "rd" | "rh"
  | "cp" | "cy" | "cx"
  | "hp"
  | "gp" | "gs" | "gk";

const STEPS: readonly MotorStep[] = [
  "nb", "mi", "rs", "cn", "sv", "br", "dy", "hr", "ok", "ch", "wl", "rp", "rd", "rh", "cp", "cy", "cx", "hp",
  "gp", "gs", "gk",
];

export interface MotorCtx {
  /** Ids de servicio ya elegidos (máx. 3). */
  s: string[];
  /** Id del barbero, "any" = cualquiera, null = aún no se pregunta. */
  b: string | null;
  /** Día elegido (AAAA-MM-DD). */
  d: string | null;
  /** Hora elegida (HH:MM). */
  t: string | null;
  /** Id de la cita que se mueve o cancela. */
  c: string | null;
  /** Periodo (millares: 1 mañana, 2 tarde, 3 noche) + desplazamiento de la lista («ver más»). */
  o: number;
  /**
   * Cuántas personas (ws6-t2): 0 = una sola, la cita de siempre (el id no
   * cambia ni un carácter); 1-4 = las que eligió en «¿Cuántas personas son?».
   * Los NOMBRES y servicios de cada una no caben en el id: viajan en el texto
   * del último mensaje del bot (bloque 👥, ver grupoBlock / parseGrupoContext).
   */
  p?: number;
}

export const EMPTY_CTX: MotorCtx = { s: [], b: null, d: null, t: null, c: null, o: 0 };
export const MOTOR_MAX_SERVICES = 3;
/** Tope de Meta para el id de una fila. */
const ID_MAX = 200;

const SAFE_ID = /^[A-Za-z0-9_-]{1,40}$/;

export function encodeId(step: MotorStep, ctx: Partial<MotorCtx> = {}): string {
  const s = (ctx.s ?? []).slice(0, MOTOR_MAX_SERVICES).join(".") || "-";
  const t = ctx.t ? ctx.t.replace(":", "") : "-";
  const p = ctx.p && ctx.p >= 1 && ctx.p <= GRUPO_MAX_PERSONAS ? `:g${ctx.p}` : "";
  const id = `${MOTOR_ID_PREFIX}${step}:${s}:${ctx.b ?? "-"}:${ctx.d ?? "-"}:${t}:${ctx.c ?? "-"}:${ctx.o ?? 0}${p}`;
  return id.length > ID_MAX ? id.slice(0, ID_MAX) : id;
}

export function isMotorId(id: unknown): id is string {
  return typeof id === "string" && id.startsWith(MOTOR_ID_PREFIX);
}

/** null = id mal formado (un toque viejo o inventado): el motor lo ignora. */
export function decodeId(id: unknown): { step: MotorStep; ctx: MotorCtx } | null {
  if (!isMotorId(id)) return null;
  const parts = id.slice(MOTOR_ID_PREFIX.length).split(":");
  if (parts.length !== 7 && parts.length !== 8) return null;
  const [step, s, b, d, t, c, o, g] = parts;
  let p = 0;
  if (g !== undefined) {
    const m = /^g(\d)$/.exec(g);
    if (!m || Number(m[1]) < 1 || Number(m[1]) > GRUPO_MAX_PERSONAS) return null;
    p = Number(m[1]);
  }
  if (!STEPS.includes(step as MotorStep)) return null;
  const services = s === "-" ? [] : s.split(".");
  if (services.length > MOTOR_MAX_SERVICES || services.some((x) => !SAFE_ID.test(x))) return null;
  if (b !== "-" && !SAFE_ID.test(b)) return null;
  if (d !== "-" && !isValidIsoDate(d)) return null;
  if (t !== "-" && !/^\d{4}$/.test(t)) return null;
  if (c !== "-" && !SAFE_ID.test(c)) return null;
  const offset = Number(o);
  // o = periodo*1000 + desplazamiento (periodo 0 = sin elegir, 1-3 = mañana/tarde/noche)
  if (!Number.isInteger(offset) || offset < 0 || offset > 3999 || offset % 1000 > 200) return null;
  let time: string | null = null;
  if (t !== "-") {
    const hh = Number(t.slice(0, 2));
    const mm = Number(t.slice(2));
    if (hh > 23 || mm > 59) return null;
    time = `${t.slice(0, 2)}:${t.slice(2)}`;
  }
  const ctx: MotorCtx = { s: services, b: b === "-" ? null : b, d: d === "-" ? null : d, t: time, c: c === "-" ? null : c, o: offset };
  if (p > 0) ctx.p = p;
  return { step: step as MotorStep, ctx };
}

/* ── Texto ───────────────────────────────────────────────────────────── */

export function fold(text: string): string {
  return (text ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Para comparar: sin acentos ni puntuación. */
export function plain(text: string): string {
  return fold(text).replace(/[^a-z0-9ñ\s]/g, " ").replace(/\s+/g, " ").trim();
}

/* ── Intención ───────────────────────────────────────────────────────── */

export type MotorIntent =
  | "greeting" | "book" | "reschedule" | "cancel" | "mine"
  | "hours" | "address" | "services";

const GREETING_WORDS =
  /^(hola+|holi+|buenas|buenos dias|buen dia|buenas tardes|buenas noches|hey|ey|que onda|que tal|saludos|menu|inicio|ayuda|ola|hello|hi)$/;

export function isPureGreeting(text: string): boolean {
  const n = plain(text);
  if (!n) return false;
  if (GREETING_WORDS.test(n)) return true;
  // «hola buenas tardes», «hola, buen día», «buenas tardes barbería»
  const words = n.split(" ");
  if (words.length > 4) return false;
  const rest = words.filter((w) => !/^(hola+|holi+|buenas|buenos|buen|dias|dia|tardes|noches|hey|que|tal|onda|saludos|a|todos|amigos|barberia|barber)$/.test(w));
  return rest.length === 0;
}

const RE_RESCHEDULE =
  /(reagendar|reprogramar|recorrer (mi|la) cita|(cambiar|mover|modificar|pasar|adelantar|atrasar|posponer)( de)? (mi|la|una) (cita|hora|visita|horario)|cambiar (el|mi) (dia|horario)|cambiar mi hora)/;
const RE_CANCEL =
  /(cancelar|cancela(?:la|lo|me|mela|melo)?\b|cancelo\b|anular|ya no (voy a )?(puedo|podre|voy)|no (voy a )?(poder )?(ir|asistir|llegar)|dar de baja (mi|la) cita)/;
const RE_MINE =
  /(mis citas|mi cita|cuando es mi cita|que citas tengo|tengo (alguna )?cita|a que hora (es|era) mi cita|ver mi cita|consultar mi cita|mi proxima cita)/;
const RE_BOOK =
  /(agendar|agendame|agendarme|agendo\b|agende\b|reservar|reserva\b|apartar (una |mi )?(cita|lugar|hora)|sacar (una )?cita|(quiero|quisiera|necesito|ocupo|busco|me gustaria|puedo|podria|se puede|quiero hacer|vengo por) (sacar |hacer |pedir |tener |agendar |apartar )?(una |un )?(cita|corte|barba|lugar|espacio|turno)|nueva cita|hacer (una )?cita|pedir (una )?cita|(hay|tienes|tienen|tiene|habra|tendras|tendran|tendra) (algun |algo de |un |una )?(espacio|lugar|cupo|disponibilidad|cita|turno)s?|disponibilidad|horarios? (libres?|disponibles?)|(me|nos) (pueden|podrian|puede|podria) (atender|recibir))/;
/**
 * «¿tienes lugar de estacionamiento?», «hay espacio para dejar la bici?»,
 * «¿tienen lugar para cobrar con tarjeta?»: «lugar/espacio/cupo» que habla de
 * OTRA cosa no es pedir cita (va a la IA). Lista NEGATIVA, buscada en TODA la
 * frase, para «hay / tienes / tienen / tendrás» por igual (ws6-t1, revisión r2-r3).
 *
 * Ante la duda ES cita: mandar una pregunta de estacionamiento al menú de cita
 * cuesta poco; mandar una cita de verdad a la IA (o, con la IA apagada, a una
 * persona y con el bot en pausa) no. Por eso:
 *   · «¿tienes espacio para niños?» o «¿tienes lugar para que me atiendan?» son cita;
 *   · CUALQUIER señal de cita (día, hora, número, servicio, «cita/agendar») la
 *     rescata aunque mencione algo de la lista: «¿hay lugar hoy? voy en carro»;
 *   · «esperar» y «trabajo» solo cuentan pegados a «lugar/espacio para|donde|de»
 *     («lugar para esperar», «espacio de trabajo»), no en «¿o tengo que esperar?»;
 *   · cosas, pagos y estacionar solo cuentan LIGADOS a «lugar/espacio/cupo» en la
 *     misma oración (r4): «¿hay lugar? pago con tarjeta» o «¿tienen lugar después
 *     de clases?» son cita.
 *
 * Cada patrón lleva un ejemplo: la prueba de contrapeso (bot-motor-core.test)
 * los recorre TODOS y exige que, con día y hora, la frase siga siendo cita.
 */
export const NO_CITA_PATRONES: ReadonlyArray<{ patron: string; ejemplo: string; alcance: "ligado" | "frase" }> = [
  // estacionarse
  { patron: "\\bestacion\\w*", ejemplo: "tienes lugar de estacionamiento", alcance: "ligado" },
  { patron: "\\baparcar\\w*", ejemplo: "hay lugar para aparcar", alcance: "ligado" },
  { patron: "\\bparque\\w*", ejemplo: "tienes lugar para parquearme", alcance: "ligado" },
  // dejar, guardar o cargar COSAS («dejarme listo para una boda» sí es cita)
  { patron: "\\bdejar (mi|mis|el|la|los|las|un|una|tu|su)\\b", ejemplo: "hay espacio para dejar mi mochila", alcance: "ligado" },
  { patron: "\\bguardar\\w*", ejemplo: "tienes lugar para guardar mis cosas", alcance: "ligado" },
  { patron: "\\bcargar\\w*", ejemplo: "tienes lugar donde cargar mi cel", alcance: "ligado" },
  // cosas que no son una persona por atender
  { patron: "\\bbicis?\\b", ejemplo: "tienes espacio para mi bici", alcance: "ligado" },
  { patron: "\\bbicicletas?\\b", ejemplo: "hay lugar para la bicicleta", alcance: "ligado" },
  { patron: "\\bcarros?\\b", ejemplo: "hay lugar para el carro", alcance: "ligado" },
  { patron: "\\bcoches?\\b", ejemplo: "hay espacio para el coche", alcance: "ligado" },
  { patron: "\\bautos?\\b", ejemplo: "tienen espacio para dos autos", alcance: "ligado" },
  { patron: "\\bmotos?\\b", ejemplo: "hay lugar para la moto", alcance: "ligado" },
  { patron: "\\bcamionetas?\\b", ejemplo: "hay espacio para meter la camioneta", alcance: "ligado" },
  { patron: "\\bperr(o|os|ito|itos)\\b", ejemplo: "tienes lugar para mi perro", alcance: "ligado" },
  { patron: "\\bmascotas?\\b", ejemplo: "hay espacio para mi mascota", alcance: "ligado" },
  { patron: "\\b(cel|celular)\\b", ejemplo: "hay lugar para cargar el celular", alcance: "ligado" },
  { patron: "\\bpatinetas?\\b", ejemplo: "tienes espacio para mi patineta", alcance: "ligado" },
  { patron: "\\bcarriolas?\\b", ejemplo: "hay espacio para la carriola", alcance: "ligado" },
  { patron: "\\bscooters?\\b", ejemplo: "hay lugar para el scooter", alcance: "ligado" },
  { patron: "\\bmochilas?\\b", ejemplo: "tienes lugar para la mochila", alcance: "ligado" },
  { patron: "\\bsillas? de ruedas\\b", ejemplo: "tienen espacio para una silla de ruedas", alcance: "ligado" },
  // pagos
  { patron: "\\btarjetas?\\b", ejemplo: "tienes lugar para cobrar con tarjeta", alcance: "ligado" },
  { patron: "\\btransferencias?\\b", ejemplo: "hay lugar para pagar con transferencia", alcance: "ligado" },
  { patron: "\\befectivo\\b", ejemplo: "tienes espacio para efectivo", alcance: "ligado" },
  { patron: "\\bpagar\\w*", ejemplo: "tienes lugar para pagar", alcance: "ligado" },
  { patron: "\\bcobrar\\w*", ejemplo: "tienes espacio para cobrar", alcance: "ligado" },
  // otra conversación: platicar, colaborar, rentar, cursos, vender, trabajo
  { patron: "\\bplaticar\\b", ejemplo: "tienes espacio para platicar de una colaboracion", alcance: "ligado" },
  { patron: "\\bhablar\\b", ejemplo: "tienes un espacio para hablar de negocios", alcance: "ligado" },
  { patron: "\\bcolabora(r|cion\\w*)\\b", ejemplo: "hay espacio para una colaboracion", alcance: "frase" },
  { patron: "\\brentar\\w*|\\brentas?\\b", ejemplo: "tienes espacio en tu local para rentar una silla", alcance: "frase" },
  { patron: "\\bcursos?\\b", ejemplo: "hay cupo en el curso de barberia", alcance: "ligado" },
  { patron: "\\bvender\\w*", ejemplo: "tienes lugar para vender mis productos", alcance: "frase" },
  { patron: "\\b(empleo|vacantes?|busco trabajo|busco chamba)\\b", ejemplo: "tienes espacio para un barbero mas busco trabajo", alcance: "frase" },
  // «esperar» y «trabajo» SOLO pegados a lugar/espacio («¿o tengo que esperar?» es cita)
  { patron: "\\b(lugar|espacio|cupo)s? (para|donde|de) (esperar\\w*|trabajar|trabajo)\\b", ejemplo: "hay lugar para esperar adentro", alcance: "frase" },
];
const RE_LUGAR = /\b(lugar|espacio|cupo)s?\b/;
const alt = (alcance: "ligado" | "frase") =>
  NO_CITA_PATRONES.filter((x) => x.alcance === alcance).map((x) => `(?:${x.patron})`).join("|");
/** Lo de otra conversación (colaborar, rentar, vender, empleo, «lugar para esperar»): en cualquier parte. */
const RE_NO_CITA_FRASE = new RegExp(alt("frase"));
/**
 * Cosas, pagos, estacionar, platicar…: solo LIGADOS a «lugar/espacio/cupo» en la MISMA oración, por
 * «para / donde / de / en» («hay lugar para mi bici», «lugar de estacionamiento», «espacio en tu local
 * para…»). Suelto o en otra oración («¿hay lugar? pago con tarjeta», «tienes espacio? este es mi cel»), es cita.
 */
const RE_NO_CITA_LIGADO = new RegExp(
  `\\b(?:lugar|espacio|cupo)s?(?: [a-z0-9ñ]+){0,3}? (?:para|pa|donde|de|en)(?: [a-z0-9ñ]+){0,3}? (?:${alt("ligado")})`,
);
/** Cualquier señal de cita: la frase es cita aunque mencione algo de la lista negativa. */
const RE_SENAL_DE_CITA = new RegExp(
  [
    "\\b(agendar\\w*|agendame|reservar\\w*|citas?|apartar\\w*|turnos?)\\b",
    // servicios genéricos (detectIntent no tiene el catálogo a mano)
    "\\b(cortes?|cortarme|corten|barbas?|fade|degradado|afeitad\\w*|rasurad\\w*|delineado|cerquillo|tintes?|pelarme)\\b",
    // día u hora
    "\\b(hoy|manana|pasado|ahorita|al rato|temprano|tarde|noche|lunes|martes|miercoles|jueves|viernes|sabado|domingo|semana|finde|a las)\\b",
    "\\b\\d",
  ].join("|"),
);

/** Las oraciones de un mensaje, cada una ya en texto plano («¿hay lugar? pago con tarjeta» → 2). */
function oraciones(text: string): string[] {
  return fold(text)
    .split(/[¿?¡!.;\n]+/)
    .map((x) => plain(x))
    .filter(Boolean);
}

/** ¿Menciona algo de la lista negativa LIGADO a «lugar/espacio/cupo» (o de otra conversación)? Sin mirar el rescate. */
export function mencionaNoCita(text: string): boolean {
  return RE_NO_CITA_FRASE.test(plain(text)) || oraciones(text).some((o) => RE_NO_CITA_LIGADO.test(o));
}

/** «lugar/espacio/cupo» que habla de otra cosa (estacionar, la bici, pagar con tarjeta…) y sin señal de cita: va a la IA. */
export function lugarQueNoEsCita(text: string): boolean {
  const n = plain(text);
  return RE_LUGAR.test(n) && mencionaNoCita(text) && !RE_SENAL_DE_CITA.test(n);
}

/** Un verbo o sustantivo de cita junto a «varias personas»: es pedir lugar (ws6-t2). */
const RE_PIDE_GRUPO = /\b(apart\w*|agend\w*|reserv\w*|lugar\w*|espacio\w*|cupos?|citas?|turnos?|atender|atiendan|atienden|chance|chanza)\b/;

const RE_HOURS = /(a que hora (abren|cierran|abre|cierra|atienden)|horario(s)?( de atencion)?\b|hasta que hora|abren (hoy|los|el|manana)|estan abiertos|cuando abren)/;
const RE_ADDRESS = /(donde (estan|queda|se ubican|los encuentro)|direccion|ubicacion|como llego|me mandas la ubicacion|su ubicacion)/;
const RE_SERVICES = /(que servicios|cuanto (cuesta|cuestan|cobran|sale)|precios?|lista de precios|tarifas?|cuanto es (el|un) corte|que ofrecen|catalogo)/;

/**
 * Qué quiere el cliente, por reglas (sin IA, sin costo). Orden: lo que
 * CAMBIA una cita gana sobre «agendar» («cambiar mi cita» no es una cita
 * nueva) y «cancelar» gana sobre «mis citas».
 */
export function detectIntent(text: string): MotorIntent | null {
  const n = plain(text);
  if (!n) return null;
  if (RE_RESCHEDULE.test(n)) return "reschedule";
  if (RE_CANCEL.test(n)) return "cancel";
  if (RE_MINE.test(n) && !RE_BOOK.test(n)) return "mine";
  if (RE_BOOK.test(n) && !lugarQueNoEsCita(text)) return "book";
  // Varias personas (ws6-t2): «me apartas dos lugares a las 5», «somos 3, ¿tienen lugar?».
  if (RE_PIDE_GRUPO.test(n) && detectarPersonas(text) !== null) return "book";
  // «somos 2 a las 5», «yo y mi carnal mañana»: un NÚMERO claro de personas con
  // día u hora también es pedir lugar (vuelta 2; antes se iba a la IA).
  if (typeof detectarPersonas(text) === "number" && traeDiaUHora(text)) return "book";
  if (isPureGreeting(text)) return "greeting";
  // Información: solo preguntas cortas (una frase larga es conversación para la IA).
  if (n.split(" ").length <= 9) {
    if (RE_HOURS.test(n)) return "hours";
    if (RE_ADDRESS.test(n)) return "address";
    if (RE_SERVICES.test(n)) return "services";
  }
  return null;
}

/* ── Un «sí» ESCRITO a la confirmación ───────────────────────────────── */

/** Primera línea del resumen que el motor manda antes de agendar. */
export const CONFIRM_HEADER = "Va tu cita así:";
/** Primera parte de la pregunta de cancelar. */
export const CANCEL_ASK = "¿Cancelo tu cita del ";

/**
 * Lee de vuelta el resumen que ESTE motor mandó («Va tu cita así: ✂️ … 👤 … 🗓️ …»)
 * para poder agendar cuando el cliente escribe «sí» en vez de tocar el botón.
 * Solo entiende lo que el propio motor escribe; todo se vuelve a validar al agendar.
 */
export function parseConfirmSummary(
  body: string,
  services: readonly { id: string; name: string }[],
  barbers: readonly { id: string; name: string }[],
  todayISO: string,
): MotorCtx | null {
  if (!body || !body.includes(CONFIRM_HEADER)) return null;
  const text = body.slice(body.indexOf(CONFIRM_HEADER));
  const svcLine = /✂️\s*(.+)/.exec(text)?.[1]?.trim();
  const barberLine = /👤\s*(.+)/.exec(text)?.[1]?.trim() ?? "";
  const when = /🗓️\s*(.+?),\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)/.exec(text);
  if (!svcLine || !when) return null;
  const names = svcLine.split(" + ").map((n) => n.trim());
  let ids = names
    .map((n) => services.find((s) => s.name === n)?.id)
    .filter((id): id is string => !!id);
  // «Corte + Facial» es UN servicio (Fénix): si partir en « + » no cuadra,
  // se lee contra los nombres enteros del catálogo (revisión ws6-t3, hallazgo 1).
  if (ids.length !== names.length) ids = leerServiciosPintados(svcLine, services) ?? [];
  if (ids.length === 0) return null;
  const d = parseDateText(when[1], todayISO);
  if (!d) return null;
  let h = Number(when[2]) % 12;
  if (when[4] === "pm") h += 12;
  const t = `${pad2(h)}:${when[3] ?? "00"}`;
  const who = /^con (.+)$/.exec(barberLine)?.[1];
  const barber = who && who !== "el primer barbero libre" ? barbers.find((b) => b.name === who) : null;
  return { s: ids.slice(0, MOTOR_MAX_SERVICES), b: barber ? barber.id : "any", d, t, c: null, o: 0 };
}

/* ── Escribir A MEDIAS de una cita: leer el selector anterior ──────────── */

/**
 * Cada selector de la cita (servicio, barbero, día, hora…) lleva arriba lo ya
 * elegido, con las mismas marcas del resumen final:
 *   ✂️ Corte de caballero
 *   👤 con Beto
 *   🗓️ miércoles 18 de noviembre[, 5 pm]
 * Así, si el cliente teclea «mañana» o «con Beto» en vez de tocar una fila, el
 * motor sabe en qué paso iba SIN guardar nada: lee de vuelta el último mensaje
 * del bot (parseFlowContext).
 */
export function flowContextBlock(
  ctx: Pick<MotorCtx, "s" | "b" | "d" | "t">,
  services: readonly { id: string; name: string }[],
  barbers: readonly { id: string; name: string }[],
  opts: { omitDate?: boolean } = {},
): string {
  const lines: string[] = [];
  const names = ctx.s
    .map((id) => services.find((s) => s.id === id)?.name)
    .filter((n): n is string => !!n);
  if (names.length > 0) lines.push(`✂️ ${names.join(" + ")}`);
  if (ctx.b) {
    const who = ctx.b === "any" ? null : barbers.find((b) => b.id === ctx.b)?.name;
    lines.push(`👤 ${who ? `con ${who}` : "con el primer barbero libre"}`);
  }
  if (ctx.d && !opts.omitDate) {
    lines.push(`🗓️ ${humanDate(ctx.d)}${ctx.t ? `, ${humanTime(ctx.t)}` : ""}`);
  }
  return lines.join("\n");
}

/** Marcas de las preguntas de los selectores (se leen de vuelta con includes). */
export const FLOW_MARKS = {
  bookService: "¿Qué servicio quieres?",
  bookBarber: "¿Con quién quieres tu cita?",
  bookDay: "¿Qué día te acomoda?",
  bookPeriod: "¿a qué hora del día te acomoda?",
  bookHour: "¿A qué hora? Elige",
  bookFull: "ya no tiene lugar",
  /** La lista de días con lugar tras un día cerrado, sin barberos o lleno (bot-dia-core, es y en). */
  bookOtherDays: "Estos días sí tienen lugar",
  bookOtherDaysEn: "These days do have openings",
  rsPick: "¿Cuál cita quieres cambiar?",
  cnPick: "¿Cuál cita quieres cancelar?",
  rsDay: "¿A qué día la movemos?",
  rsPeriod: "¿a qué hora del día la movemos?",
  rsHour: "¿A qué hora la movemos?",
} as const;

/** El texto de «No te entendí» que antecede al mismo selector repetido. */
export const NOT_UNDERSTOOD = "No te entendí, elige una opción de la lista.";

export type FlowContext =
  | { kind: "book"; ctx: MotorCtx }
  /** Mover una cita: `when` = «jueves 19 de noviembre a las 5 pm» (la cita), `d` = día ya elegido. */
  | { kind: "move"; when: string | null; d: string | null; step: "day" | "hour" }
  | { kind: "pick"; action: "rs" | "cn" }
  /** Varias personas (ws6-t2): `ctx.p` = cuántas, `g` = nombres y servicios ya dichos (null = aún no). */
  | { kind: "group"; ctx: MotorCtx; g: GrupoBot | null; paso: GrupoPaso; yaDichos?: string[] };

/**
 * ¿Lo último que mandó el bot era un selector de la cita? Devuelve en qué
 * quedó. null = no era un selector (o ya pasó de largo). Todo se vuelve a
 * validar contra la agenda real al continuar.
 */
export function parseFlowContext(
  body: string | null | undefined,
  services: readonly { id: string; name: string }[],
  barbers: readonly { id: string; name: string }[],
  todayISO: string,
): FlowContext | null {
  const text = body ?? "";
  if (!text) return null;
  // Varias personas (ws6-t2): su bloque 👥 o la pregunta de cuántos son.
  const grupo = parseGrupoContext(text, services, barbers, todayISO);
  if (grupo) return grupo;
  // Mover va antes: sus preguntas contienen «¿A qué hora…» como las de agendar.
  if (text.includes(FLOW_MARKS.rsPick)) return { kind: "pick", action: "rs" };
  if (text.includes(FLOW_MARKS.cnPick)) return { kind: "pick", action: "cn" };

  const moveDay = text.includes(FLOW_MARKS.rsDay);
  const moveHour = text.includes(FLOW_MARKS.rsHour) || text.includes(FLOW_MARKS.rsPeriod);
  if (moveDay || moveHour) {
    const when = /🔁 Cita del (.+)/.exec(text)?.[1]?.trim() ?? null;
    const dText = /(?:Horarios libres del|Para el) ([^.,\n(]+?)(?:\s*\(|[.,]|\s*¿)/.exec(text)?.[1] ?? "";
    return { kind: "move", when, d: dText ? parseDateText(dText, todayISO) : null, step: moveHour ? "hour" : "day" };
  }

  const isBook =
    text.includes(CONFIRM_HEADER) ||
    text.includes(FLOW_MARKS.bookService) ||
    text.includes(FLOW_MARKS.bookBarber) ||
    text.includes(FLOW_MARKS.bookDay) ||
    text.includes(FLOW_MARKS.bookPeriod) ||
    text.includes(FLOW_MARKS.bookHour) ||
    text.includes(FLOW_MARKS.bookFull) ||
    text.includes(FLOW_MARKS.bookOtherDays) ||
    text.includes(FLOW_MARKS.bookOtherDaysEn);
  if (!isBook) return null;

  const ctx: MotorCtx = { ...EMPTY_CTX };
  const svcLine = /✂️\s*(.+)/.exec(text)?.[1]?.trim();
  if (svcLine) {
    const names = svcLine.split(" + ");
    let ids = names
      .map((n) => services.find((s) => s.name === n.trim())?.id)
      .filter((id): id is string => !!id);
    if (ids.length !== names.length) ids = leerServiciosPintados(svcLine, services) ?? ids;
    ctx.s = ids.slice(0, MOTOR_MAX_SERVICES);
  }
  const barberLine = /👤\s*(.+)/.exec(text)?.[1]?.trim();
  if (barberLine) {
    const who = /^con (.+)$/.exec(barberLine)?.[1];
    const barber = who && who !== "el primer barbero libre" ? barbers.find((b) => b.name === who) : null;
    ctx.b = barber ? barber.id : "any";
  }
  const when = /🗓️\s*([^,\n]+)(?:,\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm))?/.exec(text);
  if (when) {
    const d = parseDateText(when[1], todayISO);
    if (d) {
      ctx.d = d;
      if (when[2] && when[4]) {
        let h = Number(when[2]) % 12;
        if (when[4] === "pm") h += 12;
        ctx.t = `${pad2(h)}:${when[3] ?? "00"}`;
      }
    }
  }
  // «Horarios libres del … (tarde).»: el periodo ya elegido, para repetir la MISMA lista.
  const per = /Horarios libres del [^\n]*?\((mañana|tarde|noche)\)/.exec(text)?.[1];
  if (per) ctx.o = (per === "mañana" ? 1 : per === "tarde" ? 2 : 3) * 1000;
  // «Para el jueves 19 de noviembre, ¿a qué hora…» / «Horarios libres del …»: el día del selector de horas.
  if (!ctx.d) {
    const dText = /(?:Horarios libres del|Para el) ([^.,\n(]+?)(?:\s*\(|[.,]|\s*¿)/.exec(text)?.[1];
    const d = dText ? parseDateText(dText, todayISO) : null;
    if (d) ctx.d = d;
  }
  return { kind: "book", ctx };
}

/* ── Sí / no ─────────────────────────────────────────────────────────── */

export function yesNo(text: string): "si" | "no" | null {
  // Sin acentos ni puntuación y sin «gracias / porfa» al final.
  const n = plain(text).replace(/\s+(gracias|porfa|por favor)$/, "").trim();
  if (!n) return null;
  // Un «sí» o un «no» de verdad es LA FRASE entera. «sí pero a las 6», «no el
  // viernes» o «no, mejor a las 6» son OTRA petición (cambiar día u hora), no
  // una confirmación ni una negativa: se dejan pasar a continueFlow.
  if (/^(si+|sip|simon|sale|va|ok|okay|claro|dale|correcto|confirmo|confirmar|de acuerdo|esta bien|adelante|perfecto|aja|claro que si|va que va|si agendala|si agendalo|si confirmo|si dale|si claro|si correcto|si de acuerdo|si adelante|si ok|si va|si sale|si esta bien|si perfecto)$/.test(n)) return "si";
  if (/^(no+|nel|nop|nope|mejor no|no mejor no|dejalo|olvidalo|nada|cancela|cancelar|cancelala|cancelalo|no quiero|ya no|ya no quiero|no por ahora|no dejala|no dejalo|no la agendes|no agendes)$/.test(n)) return "no";
  return null;
}

/* ── Fechas ──────────────────────────────────────────────────────────── */

const MONTHS: Record<string, number> = {
  enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8,
  septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12,
  ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, sep: 9, sept: 9, oct: 10, nov: 11, dic: 12,
};
const WEEKDAYS: Record<string, number> = {
  domingo: 0, lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6,
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function weekdayOf(dateISO: string): number {
  const [y, m, d] = dateISO.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function realDate(y: number, m: number, d: number): boolean {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Una fecha sin año que quedó MUCHO en el pasado se lee del año que viene. */
const DIAS_PARA_PASAR_AL_ANO_SIGUIENTE = 60;

function withImplicitYear(todayISO: string, month: number, day: number): string | null {
  const year = Number(todayISO.slice(0, 4));
  if (!realDate(year, month, day)) return null;
  const thisYear = `${year}-${pad2(month)}-${pad2(day)}`;
  if (thisYear >= todayISO) return thisYear;
  const ago = Math.round((Date.parse(`${todayISO}T00:00:00Z`) - Date.parse(`${thisYear}T00:00:00Z`)) / 86_400_000);
  if (ago > DIAS_PARA_PASAR_AL_ANO_SIGUIENTE && realDate(year + 1, month, day)) {
    return `${year + 1}-${pad2(month)}-${pad2(day)}`;
  }
  return thisYear; // pasó hace poco: el flujo dirá «ese día ya pasó»
}

/** «el 20»: el día 20 de este mes si falta o es hoy; si no, el del mes que viene. */
function nextDayOfMonth(todayISO: string, day: number): string | null {
  if (day < 1 || day > 31) return null;
  let y = Number(todayISO.slice(0, 4));
  let m = Number(todayISO.slice(5, 7));
  for (let i = 0; i < 13; i++) {
    if (realDate(y, m, day)) {
      const iso = `${y}-${pad2(m)}-${pad2(day)}`;
      if (iso >= todayISO) return iso;
    }
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return null;
}

const NUM_WORDS: Record<string, number> = {
  un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
};

/**
 * Fecha que dijo el cliente → AAAA-MM-DD, o null. `todayISO` es el «hoy» de
 * la barbería (quien llama lo resuelve con su zona horaria).
 */
export function parseDateText(text: string, todayISO: string): string | null {
  const t = plain(text);
  if (!t) return null;

  // 20/11, 20-11, 20/11/2026
  const num = fold(text).match(/\b(\d{1,2})\s*[/-]\s*(\d{1,2})(?:\s*[/-]\s*(\d{2,4}))?\b/);
  if (num) {
    const day = Number(num[1]);
    const month = Number(num[2]);
    if (num[3]) {
      let year = Number(num[3]);
      if (year < 100) year += 2000;
      return realDate(year, month, day) ? `${year}-${pad2(month)}-${pad2(day)}` : null;
    }
    if (month >= 1 && month <= 12) return withImplicitYear(todayISO, month, day);
  }

  // «20 de noviembre», «noviembre 20»
  const dm = t.match(/\b(\d{1,2})\s*(?:de\s+)?([a-z]{3,10})\b/);
  if (dm && MONTHS[dm[2]]) return withImplicitYear(todayISO, MONTHS[dm[2]], Number(dm[1]));
  const md = t.match(/\b([a-z]{3,10})\s+(\d{1,2})\b/);
  if (md && MONTHS[md[1]]) return withImplicitYear(todayISO, MONTHS[md[1]], Number(md[2]));

  if (/\bpasado manana\b/.test(t)) return addIsoDays(todayISO, 2);
  if (/\bhoy\b/.test(t)) return todayISO;
  // «mañana» como día, no como turno («en la mañana», «por la mañana»).
  if (/(?<!\b(?:la|las|de|en|por)\s)\bmanana\b/.test(t)) return addIsoDays(todayISO, 1);

  const todayDow = weekdayOf(todayISO);
  for (const name of Object.keys(WEEKDAYS)) {
    if (!new RegExp(`\\b${name}s?\\b`).test(t)) continue;
    const target = WEEKDAYS[name];
    if (/\b(proxima|siguiente|otra)\s+semana\b|\bsemana\s+que\s+viene\b/.test(t)) {
      const mondayNext = 7 - ((todayDow + 6) % 7);
      return addIsoDays(todayISO, mondayNext + ((target + 6) % 7));
    }
    let delta = (target - todayDow + 7) % 7;
    if (delta === 0) delta = 7;
    return addIsoDays(todayISO, delta);
  }

  const en = t.match(/\b(?:en|dentro de)\s+(\d{1,2}|un|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\s+(dias?|semanas?)\b/);
  if (en) {
    const n = /^\d+$/.test(en[1]) ? Number(en[1]) : (NUM_WORDS[en[1]] ?? 0);
    if (n > 0) return addIsoDays(todayISO, en[2].startsWith("semana") ? n * 7 : n);
  }
  if (/\bsemana que viene\b|\bproxima semana\b/.test(t)) return addIsoDays(todayISO, 7);

  const solo = t.match(/\b(?:el|dia)\s+(\d{1,2})\b(?!\s*(?::|am\b|pm\b|hrs?\b|horas?\b))/);
  if (solo) return nextDayOfMonth(todayISO, Number(solo[1]));
  return null;
}

/* ── Horas ───────────────────────────────────────────────────────────── */

export interface TimeAsk {
  /** Horas «HH:MM» posibles, la más probable primero («a las 5» → 17:00 y 05:00). */
  candidates: string[];
  /** true = lo dijo con am/pm o en 24 h: no hay otra lectura. */
  exact: boolean;
}

/** Hora que dijo («a las 5», «5 pm», «17:30», «5 y media», «medio día»). */
export function parseTimeText(text: string): TimeAsk | null {
  // Se conservan los «:» (5:30) y se juntan «a.m.» / «p. m.» en am / pm.
  const t = fold(text)
    .replace(/\b([ap])\s?\.?\s?m\b\.?/g, "$1m")
    .replace(/[^a-z0-9ñ:\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return null;
  if (/\b(medio ?dia|mediodia)\b/.test(t)) return { candidates: ["12:00"], exact: true };

  const afternoon = /\b(tarde|noche|pm|p m)\b/.test(t);
  const morning = /\b(am|a m)\b|\b(en la|por la|de la) manana\b/.test(t);

  let h: number | null = null;
  let m = 0;
  let exact = false;

  const hm = t.match(/\b(\d{1,2})\s*[:h]\s*(\d{2})\b/);
  const ap = t.match(/\b(\d{1,2})\s*(?:am|pm|a m|p m)\b/);
  const alas = t.match(/\ba\s+las?\s+(\d{1,2})(?:\s+y\s+(media|cuarto)|\s+con\s+(\d{2}))?\b|\blas?\s+(\d{1,2})\s+y\s+(media|cuarto)\b/);
  const hrs = t.match(/\b(\d{1,2})\s*(?:hrs?|horas)\b/);
  if (hm) {
    h = Number(hm[1]);
    m = Number(hm[2]);
    exact = h >= 13 || /\b(am|pm)\b/.test(t);
  } else if (ap) {
    h = Number(ap[1]);
    exact = true;
  } else if (alas) {
    h = Number(alas[1] ?? alas[4]);
    const word = alas[2] ?? alas[5];
    if (word === "media") m = 30;
    else if (word === "cuarto") m = 15;
    else if (alas[3]) m = Number(alas[3]);
  } else if (hrs) {
    h = Number(hrs[1]);
    exact = h >= 13;
  }
  if (h === null || h < 0 || h > 23 || m < 0 || m > 59) return null;

  const out = (hh: number) => `${pad2(hh)}:${pad2(m)}`;
  if (h >= 13 || h === 0) return { candidates: [out(h)], exact: true };
  if (/\b(pm|p m)\b/.test(t) || (afternoon && !morning && !/\b(am|a m)\b/.test(t))) {
    return { candidates: [out(h === 12 ? 12 : h + 12)], exact: true };
  }
  if (/\b(am|a m)\b/.test(t) || morning) {
    return { candidates: [out(h === 12 ? 0 : h)], exact: true };
  }
  if (exact) return { candidates: [out(h)], exact: true };
  if (h === 12) return { candidates: [out(12)], exact: false };
  // Sin am/pm: una barbería abre de día. 1-7 → tarde primero; 8-11 → mañana primero.
  return { candidates: h <= 7 ? [out(h + 12), out(h)] : [out(h), out(h + 12)], exact: false };
}

/** «por la tarde» / «en la mañana» sin hora concreta. */
export function dayPeriod(text: string): "manana" | "tarde" | "noche" | null {
  const t = plain(text);
  if (/\b(en la|por la|de la|a la) tarde\b|\bpor la tarde\b/.test(t)) return "tarde";
  if (/\b(en la|por la|de la) noche\b/.test(t)) return "noche";
  if (/\b(en la|por la|de la|a la) manana\b|\btemprano\b/.test(t)) return "manana";
  return null;
}

/* ── Servicios y barberos por nombre ─────────────────────────────────── */

const STOP = new Set(["para", "con", "una", "uno", "los", "las", "del", "por", "que", "mas", "sin"]);

function nameTokens(name: string): string[] {
  return plain(name)
    .split(" ")
    .filter((w) => w.length >= 4 && !STOP.has(w));
}

/**
 * Servicios que nombró. `ids` = los que quedan sin duda (nombre completo
 * dentro del texto, o la única coincidencia); `candidates` = varios que
 * podrían ser, para preguntarle cuál.
 */
export function matchServicesByName<T extends { id: string; name: string }>(
  text: string,
  services: readonly T[],
): { ids: string[]; candidates: T[] } {
  const t = plain(text);
  if (!t) return { ids: [], candidates: [] };
  const full: T[] = [];
  const partial: T[] = [];
  for (const s of services) {
    const name = plain(s.name);
    if (name && new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(t)) {
      full.push(s);
      continue;
    }
    const tokens = nameTokens(s.name);
    if (tokens.some((tok) => new RegExp(`\\b${tok}(s|es)?\\b`).test(t))) partial.push(s);
  }
  if (full.length > 0) {
    // «corte de caballero» contiene a «corte»: el más específico gana.
    const best = full.filter((a) => !full.some((b) => b !== a && plain(b.name).includes(plain(a.name))));
    return { ids: best.slice(0, MOTOR_MAX_SERVICES).map((s) => s.id), candidates: [] };
  }
  if (partial.length === 1) return { ids: [partial[0].id], candidates: [] };
  if (partial.length > 1) return { ids: [], candidates: partial };
  return { ids: [], candidates: [] };
}

export function matchBarberByName<T extends { id: string; name: string }>(
  text: string,
  barbers: readonly T[],
): T | null {
  const t = plain(text);
  const hits = barbers.filter((b) => {
    const tokens = plain(b.name).split(" ").filter((w) => w.length >= 3);
    return tokens.some((tok) => new RegExp(`\\b${tok}\\b`).test(t));
  });
  return hits.length === 1 ? hits[0] : null;
}

/** «con cualquiera», «el que sea» */
export function saysAnyBarber(text: string): boolean {
  return /\b(cualquiera|el que sea|quien sea|me da igual|no importa)\b/.test(plain(text));
}

/* ── Preguntas frecuentes ────────────────────────────────────────────── */

/** Un texto así de corto NO puede «estar contenido» en una pregunta. */
function enoughQuery(n: string): boolean {
  return n.split(" ").length >= 2 || n.length >= 6;
}

/** Contención o solapamiento de palabras clave (≥ 60 %), como matchFaq del dental. */
export function matchFaq(text: string, faqs: readonly BarberBotFaq[]): BarberBotFaq | null {
  const n = plain(text);
  if (!n) return null;
  let best: BarberBotFaq | null = null;
  let bestScore = 0;
  for (const faq of faqs) {
    if (!faq.enabled) continue;
    const q = plain(faq.question);
    if (!q) continue;
    if (n.includes(q) || (enoughQuery(n) && q.includes(n))) return faq;
    const words = q.split(" ").filter((w) => w.length >= 4);
    if (words.length === 0) continue;
    const hits = words.filter((w) => n.includes(w)).length;
    const score = hits / words.length;
    if (score > bestScore) {
      bestScore = score;
      best = faq;
    }
  }
  return bestScore >= 0.6 ? best : null;
}

/* ── Horario del bot ─────────────────────────────────────────────────── */

export interface ShopScheduleRow {
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
}

/**
 * ¿El bot está «en horario» ahora? Con `useShopHours`, cuando algún barbero
 * trabaja (sin turnos cargados no se le puede decir «cerrado» a nadie: abierto).
 */
export function botInHours(
  settings: Pick<BarberBotSettings, "hours" | "useShopHours">,
  schedule: readonly ShopScheduleRow[],
  weekday: number,
  minuteOfDay: number,
): boolean {
  if (settings.useShopHours) {
    if (schedule.length === 0) return true;
    return schedule.some((r) => r.dayOfWeek === weekday && minuteOfDay >= r.startMinute && minuteOfDay < r.endMinute);
  }
  return botAnswersNow(settings.hours as BarberBotHours, weekday, minuteOfDay);
}

/** Texto por defecto del aviso fuera de horario. */
export function defaultOffHoursReply(canBook: boolean): string {
  return (
    "¡Hola! Ahorita no estamos en línea. En cuanto abramos te contestamos por aquí. 🙏" +
    (canBook ? " Si quieres, mientras tanto puedo ayudarte a agendar tu cita: escríbeme «quiero una cita»." : "")
  );
}

/* ── Formato en español ──────────────────────────────────────────────── */

const WEEKDAYS_ES = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MONTHS_ES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

export function weekdayName(dateISO: string): string {
  return WEEKDAYS_ES[weekdayOf(dateISO)];
}

/** "sábado 30 de agosto" */
export function humanDate(dateISO: string): string {
  const [y, m, d] = dateISO.split("-").map(Number);
  if (!y || !m || !d) return dateISO;
  return `${WEEKDAYS_ES[weekdayOf(dateISO)]} ${d} de ${MONTHS_ES[m - 1]}`;
}

/** 14:30 → "2:30 pm" */
export function humanTime(hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? "");
  if (!m) return hhmm;
  const h24 = Number(m[1]);
  const mm = Number(m[2]);
  const suffix = h24 < 12 ? "am" : "pm";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return mm === 0 ? `${h12} ${suffix}` : `${h12}:${pad2(mm)} ${suffix}`;
}

/** Título corto de una fila de día: "Mié 18 nov" (≤ 24). */
export function dayRowTitle(dateISO: string): string {
  const [, m, d] = dateISO.split("-").map(Number);
  const wd = WEEKDAYS_ES[weekdayOf(dateISO)];
  return `${wd.charAt(0).toUpperCase()}${wd.slice(1, 3)} ${d} ${MONTHS_ES[m - 1].slice(0, 3)}`;
}

export function dayRowDescription(dateISO: string, todayISO: string): string | undefined {
  if (dateISO === todayISO) return "Hoy";
  if (dateISO === addIsoDays(todayISO, 1)) return "Mañana";
  return humanDate(dateISO);
}

export function money(value: number): string {
  return `$${Math.round(value)}`;
}

/* ── Listas paginadas ────────────────────────────────────────────────── */

/** Meta admite 10 filas: 9 de datos + «Ver más» cuando no caben. */
export const ROWS_PER_PAGE = 9;

export function paginate<T>(items: readonly T[], offset: number): { page: T[]; more: boolean; next: number } {
  const start = Math.max(0, Math.min(offset, items.length));
  if (items.length - start <= 10) return { page: items.slice(start), more: false, next: start };
  return { page: items.slice(start, start + ROWS_PER_PAGE), more: true, next: start + ROWS_PER_PAGE };
}

export type DayPeriod = 1 | 2 | 3;

const PERIOD_LABEL: Record<DayPeriod, string> = { 1: "🌅 Mañana", 2: "☀️ Tarde", 3: "🌙 Noche" };

export function periodOfTime(hhmm: string): DayPeriod {
  const h = Number(hhmm.slice(0, 2));
  return h < 12 ? 1 : h < 18 ? 2 : 3;
}

export type HourPicker =
  | { kind: "periods"; periods: { period: DayPeriod; label: string; description: string }[] }
  | { kind: "rows"; page: string[]; more: boolean; nextO: number };

/**
 * Qué se le enseña de las horas libres. Con 9 o menos: todas. Con más (la
 * rejilla de 15 min da ~40 al día): primero «mañana / tarde / noche» (solo los
 * periodos que tienen lugar) y dentro del periodo, la lista con «Ver más».
 * `o` = periodo × 1000 + desplazamiento.
 */
export function hourPicker(times: readonly string[], o: number): HourPicker {
  const period = Math.floor(o / 1000);
  const offset = o % 1000;
  let pool = [...times];
  if (pool.length > ROWS_PER_PAGE) {
    if (period === 0) {
      const periods = ([1, 2, 3] as DayPeriod[])
        .map((p) => ({ p, ts: pool.filter((t) => periodOfTime(t) === p) }))
        .filter((x) => x.ts.length > 0);
      if (periods.length > 1) {
        return {
          kind: "periods",
          periods: periods.map((x) => ({
            period: x.p,
            label: PERIOD_LABEL[x.p],
            description: `${humanTime(x.ts[0])} a ${humanTime(x.ts[x.ts.length - 1])}`,
          })),
        };
      }
    } else {
      const inPeriod = pool.filter((t) => periodOfTime(t) === period);
      if (inPeriod.length > 0) pool = inPeriod;
    }
  }
  // Una rejilla de 15 min llena la lista de horas casi iguales: con más de 9 se
  // enseñan las :00 y :30 (las demás se piden escribiendo la hora).
  if (pool.length > ROWS_PER_PAGE) {
    const thin = pool.filter((t) => t.endsWith(":00") || t.endsWith(":30"));
    if (thin.length > 0) pool = thin;
  }
  const { page, more, next } = paginate(pool, offset);
  return { kind: "rows", page, more, nextO: (period || 0) * 1000 + next };
}

/* ── Textos fijos ────────────────────────────────────────────────────── */

export const MOTOR_TEXT = {
  noServices: "Ahorita no tengo servicios cargados para agendar. Te paso con alguien de la barbería. 🙏",
  noDays: "Por ahora no veo lugar en los próximos días. Te paso con alguien de la barbería para ver qué se puede. 🙏",
  noMine: "No encontré citas próximas con este número. ¿Quieres agendar una?",
  bookingOff: "Por aquí ya no agendo citas. Te paso con alguien de la barbería. 🙏",
  stale: "Esa opción ya no aplica. Empecemos de nuevo: ¿qué necesitas?",
  handoff: "Claro que sí. Ya le avisé a alguien de la barbería y te escribe en un momento por aquí. 🙌",
  handoffAuto: "Déjame paso esto con alguien de la barbería para no darte mal la información. Te escriben en un momento. 🙏",
  noHandoff: "Eso no lo tengo a la mano. Para eso mejor comunícate directo con la barbería.",
  askService: "¿Qué servicio quieres?",
  askBarber: "¿Con quién quieres tu cita?",
  askDay: "¿Qué día te acomoda? Elige uno o escríbeme el día (por ejemplo «el viernes»).",
  askHour: "¿A qué hora? Elige una o escríbeme la hora.",
} as const;

/** Respuesta al cliente cuyo número está bloqueado, sin decirlo así. */
export const BLOCKED_REPLY = "Para agendar contigo mejor te atiende alguien de la barbería. Te escriben en un momento. 🙏";

/* ═══════════════════════════════════════════════════════════════════════
   VARIAS PERSONAS (ws6-t2, 1-dic-2026)

   «Me puedes apartar dos lugares a las 5», «somos 3», «para mí y mi hijo»: el
   bot pregunta cuántos son (si no lo dijo claro), el nombre y el servicio de
   cada quien, y agenda TODAS las citas juntas con createPublicBooking y su
   grupo (barber_appointment_groups), como la página de reservas.

   Sin estado en la base, igual que el resto del motor: el id del botón lleva
   cuántas personas son (`:g<p>`); los nombres y servicios no caben ahí y
   viajan en el texto del mensaje del bot, en el bloque 👥:
     👥 2 personas:
     • Carlos — Corte de caballero
     • Juan
   que se lee de vuelta en el turno siguiente (parseGrupoContext).
   ═══════════════════════════════════════════════════════════════════════ */

const NUM_PALABRA: Record<string, number> = {
  un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
};
const NUM = "(\\d{1,2}|un|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)";
function numDe(w: string | undefined): number {
  if (!w) return 0;
  return /^\d+$/.test(w) ? Number(w) : (NUM_PALABRA[w] ?? 0);
}

/** Lo que no es una hora ni una fecha detrás del número («para 2 pm», «somos 2:30», «para 2 de diciembre»). */
const NO_ES_HORA = "(?! ?(\\d|de |de$|am\\b|pm\\b|hrs?\\b|horas?\\b|y media|y cuarto))";

/** «dos lugares», «3 personas», «2 espacios» → cuenta personas. */
const RE_N_PERSONAS = new RegExp(
  `\\b${NUM} (personas?|lugares|lugar|espacios?|cupos?|gentes?|adultos?|chavos?|chavas?|ninos?|ninas?|morros?|morras?|hombres?|caballeros?|clientes?|chamacos?|cuates?)\\b`,
);
/** «somos 3», «vamos 2», «seríamos cuatro». */
const RE_SOMOS = new RegExp(`\\b(somos|seremos|seriamos|vamos a ser|venimos|vendremos|iremos|vamos|llegamos|llegaremos) ${NUM}\\b${NO_ES_HORA}`);
/** «¿tienes lugar para dos?», «una cita para 3 a las 5», «hay chance pa 2». */
const RE_PARA_N = new RegExp(
  `\\b(lugar|lugares|espacio|espacios|cupo|cupos|cita|citas|turno|turnos|chance|chanza|oportunidad) (?:de )?(?:para|pa) ${NUM}\\b${NO_ES_HORA}`,
);
/**
 * «para los dos», «somos los tres», «los dos vamos», «ambos queremos»: SOLO
 * con algo que diga personas alrededor. «corte y barba, los dos», «quiero los
 * dos servicios», «cualquiera de los dos» o «ambos me gustan» hablan de
 * servicios, días o barberos: NO son grupo (revisión ws6-t3, hallazgo 2).
 */
const RE_LOS_N: readonly RegExp[] = [
  /\b(?:para|pa|a|somos|seremos|seriamos|vamos|venimos|vendremos|iremos|llegamos|llegaremos) (?:los )?(dos|tres|cuatro|ambos|ambas)\b(?! (servicios?|dias?|horarios?|horas?|cortes?|opciones|barberos?|citas?|turnos?|de|am|pm)\b)/,
  /\blos (dos|tres|cuatro) (?:vamos|venimos|vendriamos|queremos|quisieramos|iriamos|llegamos|llegariamos|necesitamos|ocupamos|nos queremos|nos vamos)\b/,
  /\b(ambos|ambas) (?:vamos|venimos|queremos|quisieramos|iriamos|llegamos|necesitamos|ocupamos)\b/,
];
function leerLosN(n: string): number | null {
  for (const re of RE_LOS_N) {
    const m = re.exec(n);
    if (!m) continue;
    // «cualquiera de los dos» nunca llega aquí (lleva «de», no «para/somos»), pero por si acaso.
    if (/\bcualquiera de$/.test(n.slice(0, m.index).trim())) continue;
    const w = m[1];
    return w === "ambos" || w === "ambas" ? 2 : numDe(w);
  }
  return null;
}

const PARIENTE =
  "(hijos?|hijas?|hermanos?|hermanas?|amigos?|amigas?|papas?|papa|padres?|mamas?|mama|esposos?|esposas?|novios?|novias?|" +
  "primos?|primas?|sobrinos?|sobrinas?|tios?|tias?|abuelos?|abuelas?|nietos?|nietas?|compas?|compadres?|cunados?|cunadas?|" +
  "suegros?|suegras?|chamacos?|chamacas?|nenes?|nenas?|bebes?|parejas?|socios?|vecinos?|vecinas?|carnal|carnales|morros?|chavos?|" +
  "jefes?|jefas?|hijastros?|hijastras?|peques?|pequenos?|senora|senoras|senor|senores|bro|bros|brother|morras?|chavas?|camaradas?|cuates?)";
const RE_PARIENTE_PALABRA = new RegExp(`^${PARIENTE}$`);
/** «mi hijo», «mis dos hijos», «un amigo», «otro primo». */
const RE_ACOMPANANTE = new RegExp(
  `\\b(mi|mis|un|una|otro|otra|su|sus)(?: ${NUM})? ${PARIENTE}\\b`,
  "g",
);
/** Número sin «un/una/uno» (esos ya los cuenta RE_ACOMPANANTE): «y 2 amigos», «con tres primos». */
const NUM_VARIOS = "(\\d{1,2}|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)";
const RE_Y_N_PARIENTES = new RegExp(`\\b(?:y|con) ${NUM_VARIOS} ${PARIENTE}\\b`, "g");
/** «yo y otro», «yo y otra persona», «para mí y alguien más». */
const RE_YO_Y_OTRO = new RegExp(
  `\\b(?:yo|mi) y (?:otro|otra|otra persona|otro mas|alguien mas|uno mas|una mas)\\b(?! (?:mas )?${PARIENTE}\\b)` +
    // «yo y otro horario», «para mí y otro día»: no es otra persona (vuelta 3, R2-6).
    `(?! (?:mas )?(?:horarios?|horas?|dias?|fechas?|servicios?|cortes?|barberos?|turnos?|lugar|lado|momento|rato|tipo|estilo|color|precio|cosa|semana|mes)\\b)`,
);
/**
 * Lo que YA PASÓ («la otra vez fui yo y mi hijo», «fuimos los dos», «vinimos
 * con mi papá»): cuenta una historia, no pide lugar para varios (vuelta 3,
 * R2-6). Con esto solo valen «somos N» y «para N», que sí son de ahora.
 */
const RE_PASADO = /\b(fui|fuimos|fue|fueron|vine|vinimos|vino|vinieron|estuve|estuvimos|estuvo|nos atendio|nos atendieron|me atendio|la otra vez|la vez pasada|la ultima vez)\b/;
/** «2 cortes», «tres servicios»: ¿una persona o varias? Se pregunta. */
const RE_N_SERVICIOS = /(?<!\b(?:los|las|ambos) )\b(2|3|4|dos|tres|cuatro) (cortes|cortecitos|servicios|barbas|rasurados|afeitados|fades|degradados|citas|turnos)\b/;
/** «para nosotros», «mi familia»: varias, sin número. Se pregunta. */
const RE_VARIOS_SIN_NUMERO = /\b(para nosotros|para nosotras|nosotros|nosotras|para todos|mi familia|la familia|para ellos|los ninos|las ninas)\b/;

/** «hijos», «papas» (papás): plural, sin decir cuántos. */
function esPlural(palabra: string): boolean {
  return palabra.endsWith("s");
}

/** ¿Habla de sí mismo («para mí», «a mí», «yo», «conmigo»)? «para mi hijo» NO (es posesivo). */
function hablaDeSiMismo(n: string): boolean {
  if (/\b(yo|conmigo|mi persona|un servidor)\b/.test(n)) return true;
  const re = /\b(para|pa|a) mi\b(?: (\S+))?(?: (\S+))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(n))) {
    const w1 = m[2];
    const w2 = m[3];
    if (!w1) return true;
    if (RE_PARIENTE_PALABRA.test(w1)) continue;
    if (numDe(w1) > 0 && w2 && RE_PARIENTE_PALABRA.test(w2)) continue;
    return true;
  }
  return false;
}

/** Valor de una cuenta de personas: un número o «hay que preguntar». */
export type CuantasPersonas = number | "preguntar";

/**
 * ¿Pide lugar para VARIAS personas? Por reglas, sin IA:
 *   · número claro → ese número (puede pasar de 4: quien llama dice el tope);
 *   · varias sin número claro («2 cortes», «para mí y mis hijos», «para
 *     nosotros», «voy con mi hijo») → "preguntar";
 *   · una sola persona o nada que ver → null (la cita de siempre).
 * Contraprueba: «dos cortes de pelo para mí» es UNA persona (null).
 */
export function detectarPersonas(text: string): CuantasPersonas | null {
  const n = plain(text);
  if (!n) return null;
  // «dos lugares de estacionamiento», «espacio para dos autos»: no es cita.
  if (mencionaNoCita(text.replace(/lugares/gi, "lugar").replace(/espacios/gi, "espacio"))) return null;

  // 1. Número explícito de personas.
  const pasado = RE_PASADO.test(n);
  const explicitos: number[] = [];
  for (const re of pasado ? [RE_SOMOS, RE_PARA_N] : [RE_N_PERSONAS, RE_SOMOS, RE_PARA_N]) {
    const m = re.exec(n);
    if (!m) continue;
    const v = numDe(re === RE_N_PERSONAS ? m[1] : m[2]);
    if (v > 0) explicitos.push(v);
  }
  const losN = pasado ? null : leerLosN(n);
  if (losN) explicitos.push(losN);

  // 2. Acompañantes nombrados («mi hijo», «mis dos hermanos»), con o sin quien escribe.
  const yo = hablaDeSiMismo(n);
  let acompanantes = 0;
  let sinCuenta = false;
  let conAlguien = false;
  for (const m of pasado ? [] : Array.from(n.matchAll(RE_ACOMPANANTE))) {
    const v = numDe(m[2]);
    if (v > 0) acompanantes += v;
    else if (esPlural(m[3]) && m[1] !== "un" && m[1] !== "una" && m[1] !== "otro" && m[1] !== "otra") sinCuenta = true;
    else acompanantes += 1;
    if (m.index !== undefined && /\bcon $/.test(n.slice(Math.max(0, m.index - 4), m.index))) conAlguien = true;
  }
  if (!pasado) {
    for (const m of Array.from(n.matchAll(RE_Y_N_PARIENTES))) acompanantes += numDe(m[1]);
    if (RE_YO_Y_OTRO.test(n)) acompanantes += 1;
  }
  let porAcompanantes: CuantasPersonas | null = null;
  if (sinCuenta) porAcompanantes = "preguntar";
  else if (acompanantes > 0 && yo) porAcompanantes = acompanantes + 1;
  else if (acompanantes >= 2) porAcompanantes = acompanantes;
  else if (acompanantes === 1 && conAlguien) porAcompanantes = "preguntar";

  // 3. Decidir.
  const distintos = Array.from(new Set(explicitos));
  if (distintos.length > 1) return "preguntar";
  const e = distintos[0];
  if (e !== undefined && e >= 2) {
    if (typeof porAcompanantes === "number" && porAcompanantes !== e) return "preguntar";
    return e;
  }
  if (e === 1) return typeof porAcompanantes === "number" || porAcompanantes === "preguntar" ? "preguntar" : null;
  if (porAcompanantes !== null) return porAcompanantes;

  // 4. Varias, pero sin decir cuántas: se pregunta (salvo «… para mí», que es una).
  if (RE_N_SERVICIOS.test(n) || RE_VARIOS_SIN_NUMERO.test(n)) return yo ? null : "preguntar";
  return null;
}

/**
 * La respuesta a «¿Cuántas personas son?» escrita: «2», «tres», «somos 3»,
 * «solo yo» → 1. null = no dijo un número.
 */
export function leerCuantas(text: string): number | null {
  const n = plain(text);
  if (!n) return null;
  if (diceSoloYo(text) || /\b(solo|nada mas|nomas|namas) (yo|para mi)\b|\byo solo\b|\bsolo mi\b|\buna persona\b|\bsoy yo\b|\bsolamente yo\b/.test(n)) return 1;
  const d = detectarPersonas(text);
  if (typeof d === "number") return d;
  if (n.split(" ").length > 6) return null;
  // «mañana a las 4», «el sábado a las 3», «el 15»: es un día o una hora, no
  // cuántos son (revisión ws6-t3, hallazgo 6). Quien llama los guarda y vuelve
  // a preguntar. Pero «2 a las 5», «3 mañana»: el número que queda SIN el día
  // ni la hora sí es cuántos (vuelta 3, R2-5).
  if (traeDiaUHora(text)) {
    const resto = sinDiaNiHora(n);
    const m = new RegExp(`^(?:somos |seriamos |seremos |son |seran |para )?${NUM}(?: personas?| lugares?| gentes?)?$`).exec(resto);
    const v = numDe(m?.[1]);
    return v > 0 ? v : null;
  }
  const m = new RegExp(`\\b${NUM}\\b`).exec(n);
  const v = numDe(m?.[1]);
  return v > 0 ? v : null;
}

/**
 * El texto (ya `plain`: sin acentos ni signos, «6:30» llega como «6 30») sin lo
 * que es día u hora: «2 a las 5» → «2», «mañana a las 4» → «», «3 el sábado en
 * la tarde» → «3». Para leer cuántos son.
 */
function sinDiaNiHora(n: string): string {
  const HORA_COLA = "(?:\\s*(?:am|pm|a\\.?m\\.?|p\\.?m\\.?|hrs?|horas|en punto|y media|y cuarto|de la (?:manana|tarde|noche)))*";
  return n
    .replace(new RegExp(`\\b(?:(?:como|tipo|sobre|para|por|a eso de)\\s+)?(?:a\\s+)?las?\\s+(?:\\d{1,2}(?:\\s\\d{2}\\b)?|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)\\b${HORA_COLA}`, "g"), " ")
    .replace(/\b\d{1,2}\s*(?:am|pm|hrs?)\b/g, " ")
    .replace(/\b(?:(?:para|el|este|esta|el proximo|este proximo)\s+)?(?:hoy|manana|pasado manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/g, " ")
    .replace(/\b(?:para\s+)?el\s+\d{1,2}(?:\s+de\s+[a-z]+)?\b/g, " ")
    .replace(/\b(?:en|por)\s+la\s+(?:manana|tarde|noche)\b/g, " ")
    .replace(/[,.!?¿¡]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** ¿El texto trae un día o una hora («mañana», «el 15», «a las 4», «5 pm»)? */
export function traeDiaUHora(text: string): boolean {
  if (parseTimeText(text)) return true;
  // La fecha de referencia da igual: solo importa si ALGO se lee como día.
  return parseDateText(text, "2026-01-07") !== null;
}

/**
 * «no, solo yo», «nomás yo», «mejor solo yo», «solo uno», «mejor uno», «1
 * persona»: dentro del grupo, la salida a la cita de UNA persona (revisión
 * ws6-t3, hallazgo 2). Un «yo» o un «uno» pelados NO cuentan (pueden ser
 * parte de los nombres).
 */
export function diceSoloYo(text: string): boolean {
  const n0 = plain(text).replace(/\s+(porfa|por favor|gracias)$/, "").trim();
  if (!n0) return false;
  if (/^(?:(?:no|nel|nop)\s+)?(?:yo solo|yo sola|yo nada mas|yo nomas|yo namas|yo solito|yo solita)$/.test(n0)) return true;
  const n = n0.replace(/\s+(nada mas|nomas|namas|solito|solita)$/, "").trim();
  if (!n) return false;
  const cola = "(yo|yo solo|yo sola|yo nada mas|yo nomas|para mi|a mi|uno|una|1|una persona|1 persona|un lugar|1 lugar|un solo lugar|una cita|una sola persona|mi persona|soy yo|yo solito|yo solita)";
  const re = new RegExp(
    `^(?:(?:no|nel|ah|oh|ok|perdon|disculpa|nop|este)\\s+)?(?:(?:pues|mejor|en realidad|siempre)\\s+)*(?:solo|nada mas|nomas|namas|solamente|unicamente|nomas para|solo para|nada mas para)\\s+${cola}$`,
  );
  if (re.test(n)) return true;
  return /^(?:(?:no|nel|nop)\s+)?(?:mejor|pues|en realidad)\s+(?:uno|una|1|una persona|1 persona|yo solo|yo sola|yo nada mas|yo nomas|nada mas yo|solo yo)$/.test(n)
    || /^(?:(?:no|nel|nop)\s+)?(?:yo solo|yo sola|yo nada mas|yo nomas|soy yo solo|nada mas soy yo|solo soy yo|una persona|1 persona|una sola persona)$/.test(n);
}

/** Lo que nunca es un nombre de persona («sí», «no sé», «cita»…). */
const NO_ES_NOMBRE = new Set([
  "si", "no", "ok", "okay", "va", "sale", "hola", "gracias", "no se", "nose", "nada", "cita", "citas", "corte", "cortes",
  "barba", "lugar", "lugares", "mi", "mis", "el", "la", "los", "las", "para", "yo", "ninguno", "nadie", "todos", "otro",
  "mejor no", "ya no", "no gracias", "olvidalo", "dejalo", "cancela", "cancelar", "menu", "ayuda",
]);

/** Un nombre tal como se guarda: letras, espacios, apóstrofo, guion y punto; mayúscula inicial. null = no es nombre. */
export function limpiarNombre(raw: string): string | null {
  // Ni teléfonos, ni ligas, ni correos: viaja en la agenda y en los mensajes de la barbería.
  if (/[\d@:]|www\.|\.[a-z]{2,4}\b/i.test(raw ?? "")) return null;
  const t = (raw ?? "")
    .normalize("NFC")
    .replace(/[^\p{L}\s'.-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.'-]+|[.'-]+$/g, "")
    .trim();
  if (t.length < 2 || t.length > 40) return null;
  if (t.split(" ").length > 4) return null;
  if (NO_ES_NOMBRE.has(plain(t))) return null;
  return t
    .split(" ")
    .map((w) => (w ? w.charAt(0).toLocaleUpperCase("es") + w.slice(1) : w))
    .join(" ");
}

/**
 * Los nombres que escribió («Carlos, Juan», «yo y mi hijo Pedro», «Carlos y
 * Juan»). «yo» = `yo` (el nombre de quien escribe). null = algún pedazo no se
 * entiende como nombre (se le vuelve a pedir).
 */
export function leerNombres(text: string, yo: string | null): string[] | null {
  const r = leerNombresDetalle(text, yo);
  if (!r || r.nombres.some((x) => x === null)) return null;
  return r.nombres as string[];
}

/** El nombre del perfil para «yo»: «Juan23» → «Juan»; «📱» o un correo → null. */
export function nombreDeYo(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (/@|www\.|\.[a-z]{2,4}\b/i.test(raw)) return null;
  return limpiarNombre(raw.replace(/[\d:_]+/g, " "));
}

/** Teléfonos dentro del texto («Saúl, Diego 963 347 4730»): no se necesitan. */
const RE_TELEFONO = /(?:\+?\d[\d\s().-]{6,}\d)/g;

export interface NombresLeidos {
  /** Uno por persona, en orden. null = el de quien escribe («yo») y no se sabe cómo se llama. */
  nombres: (string | null)[];
  /** Venía un teléfono en el texto (se quitó). */
  telefono: boolean;
}

/**
 * Como leerNombres, pero sin rendirse con lo que tiene arreglo (revisión
 * ws6-t3, hallazgo 7): «yo» sin un nombre de perfil válido queda null (se le
 * pregunta solo ese), «De saul y diego» pierde el «de», y los teléfonos se
 * quitan (y se avisa). null = algún pedazo no se entiende como nombre.
 */
export function leerNombresDetalle(text: string, yo: string | null): NombresLeidos | null {
  let t = (text ?? "").replace(/^\s*(🎤 Nota de voz:|🎵 Audio:)\s*/u, "").trim();
  const sinTel = t.replace(RE_TELEFONO, " ");
  const telefono = sinTel !== t;
  t = sinTel.replace(/[ \t]+/g, " ").replace(/[\s,;]+$/, "").trim();
  t = t.replace(/^(se llaman|sus nombres son|los nombres son|nombres?:?|ellos son|somos|son|seríamos|seriamos)\s+/i, "");
  // «De saul y diego», «el de Juan», «para Saúl y Diego»: el «de» no es parte del nombre.
  // «Del Río», «De la Cruz», «De los Santos» sí lo son: apellidos (vuelta 3, R2-6).
  t = t.replace(/^(?:el de|la de|los de|las de|de(?!\s+(?:la|las|los)\s)|para(?!\s+m[ií](?:\s|,|$)))\s+/i, "");
  const piezas = t
    .split(/\s*(?:,|;|\n|\/|&|\s+y\s+|\s+e\s+)\s*/i)
    .map((x) => x.trim())
    .filter(Boolean);
  if (piezas.length === 0) return null;
  const out: (string | null)[] = [];
  for (const pieza of piezas) {
    let palabras = pieza.split(/\s+/);
    const low = () => palabras.map((w) => plain(w));
    // «yo», «yo soy Carlos», «a mí», «para mí»
    if (/^(yo|a mi|para mi|pa mi|mi persona|yo mismo|yo misma)$/.test(low().join(" "))) {
      out.push(nombreDeYo(yo));
      continue;
    }
    if (low()[0] === "yo") palabras = palabras.slice(low()[1] === "soy" ? 2 : 1);
    // «para mi hijo Pedro», «mi hermano Juan», «el Juan»
    if (["para", "a", "con"].includes(low()[0] ?? "")) palabras = palabras.slice(1);
    if (["mi", "mis", "el", "la", "su"].includes(low()[0] ?? "") && RE_PARIENTE_PALABRA.test(low()[1] ?? "")) palabras = palabras.slice(2);
    else if (["mi", "el", "la"].includes(low()[0] ?? "") && palabras.length >= 2) palabras = palabras.slice(1);
    else if (RE_PARIENTE_PALABRA.test(low()[0] ?? "") && palabras.length >= 2) palabras = palabras.slice(1);
    if (low()[0] === "de" && palabras.length >= 2 && !["la", "las", "los"].includes(low()[1] ?? "")) palabras = palabras.slice(1);
    const name = limpiarNombre(palabras.join(" "));
    if (!name) return null;
    out.push(name);
  }
  return { nombres: out, telefono };
}

/* ── El bloque 👥 ─────────────────────────────────────────────────────── */

export interface PersonaBot {
  name: string;
  /** Sus servicios ([] = aún no se le pregunta). */
  s: string[];
}

export interface GrupoBot {
  personas: PersonaBot[];
}

export type GrupoPaso = "count" | "names" | "yo" | "service" | "confirm" | "other";
/** Cómo caben: «j» a la misma hora con barberos distintos, «s» una tras otra con el mismo. */
export type ModoBot = "j" | "s";

export const GRUPO_CONFIRM_HEADER = "Van sus citas así:";

export const GRUPO_MARKS = {
  count: "¿Cuántas personas son?",
  names: "¿Cómo se llaman?",
  service: "¿Qué servicio para ",
  /** Dijo «yo» y su perfil no trae un nombre que sirva: se le pregunta solo el suyo. */
  yo: "¿Y tú cómo te llamas?",
} as const;

/**
 * Entre los servicios de una persona en el bloque 👥 (y en ✂️ del grupo). Un
 * signo que ningún nombre pintado puede traer: «Corte + Facial» es UN servicio
 * de Fénix y con « + » el bloque se leía como dos (revisión ws6-t3, hallazgo 1).
 * Si un nombre trajera «➕», se pinta como «+» (nombreEnBloque).
 */
export const GRUPO_SEP = " ➕ ";

/** El nombre de un servicio tal como va en el bloque (sin el separador dentro). */
export function nombreEnBloque(name: string): string {
  return name.replace(/➕/gu, "+").trim();
}

/**
 * Los servicios que pinta el bloque, leídos de vuelta contra el catálogo.
 * Con «➕»: cada pedazo es un nombre entero. Sin él (un mensaje de antes, o el
 * ✂️ de una persona, que sigue con « + »): primero el texto entero como UN
 * servicio y, si no, partiendo en « + » de modo que cada pedazo sea un nombre
 * del catálogo (los más largos primero). null = algo no está en el catálogo.
 */
export function leerServiciosPintados(
  raw: string,
  services: readonly { id: string; name: string }[],
): string[] | null {
  const txt = raw.trim();
  if (!txt) return [];
  const idDe = (x: string) => services.find((s) => nombreEnBloque(s.name) === x.trim())?.id;
  if (txt.includes("➕")) {
    const ids = txt.split("➕").map(idDe);
    return ids.some((x) => !x) ? null : (ids as string[]);
  }
  const nombres = Array.from(new Set(services.map((s) => nombreEnBloque(s.name)))).sort((a, b) => b.length - a.length);
  const partir = (rest: string): string[] | null => {
    if (!rest) return [];
    for (const n of nombres) {
      if (rest === n) return [idDe(n) as string];
      if (rest.startsWith(`${n} + `)) {
        const tail = partir(rest.slice(n.length + 3));
        if (tail) return [idDe(n) as string, ...tail];
      }
    }
    return null;
  };
  return partir(txt);
}

/**
 * Huella corta de las personas y sus servicios: el botón «✅ Sí, agéndalas»
 * la lleva y, si el resumen de ahora es OTRO (lo rehízo con los mismos
 * números), el toque viejo no agenda (revisión ws6-t3, hallazgo 8).
 */
export function huellaGrupo(g: GrupoBot): string {
  const raw = g.personas.map((x) => `${x.name}=${x.s.join(".")}`).join("|");
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(36).padStart(7, "0").slice(-7);
}

/** La huella en el `o` de un botón de servicio (1-200; 0 = botón de antes, sin huella). */
export function huellaCorta(g: GrupoBot): number {
  return (parseInt(huellaGrupo(g), 36) % 200) + 1;
}

export const GRUPO_LINEA_MODO: Record<ModoBot, string> = {
  j: "💈 A la misma hora, cada quien con un barbero distinto",
  s: "💈 Una tras otra, con el mismo barbero",
};

/** «🟰 Lo mismo para todos»: el id de servicio que significa «el de la primera persona, para todos los que faltan». */
export const GRUPO_LO_MISMO = "todos";

/** Ejemplo de nombres para la pregunta («Carlos, Juan»). */
export function ejemploNombres(p: number): string {
  return ["Carlos", "Juan", "Pedro", "Luis"].slice(0, Math.max(2, Math.min(p, 4))).join(", ");
}

/**
 * Lo ya elegido de un grupo, para anteponer a cada pregunta (y leerlo de
 * vuelta): 👥 personas con su servicio, 👤 barbero elegido, 🗓️ día y hora (o
 * 🕒 la hora que dijo sin día) y, al confirmar, 💈 cómo caben.
 */
export function grupoBlock(
  ctx: MotorCtx,
  g: GrupoBot | null,
  services: readonly { id: string; name: string }[],
  barbers: readonly { id: string; name: string }[],
  opts: { modo?: ModoBot | null; omitDate?: boolean; yaDichos?: string[] } = {},
): string {
  const lines: string[] = [];
  const p = ctx.p ?? 0;
  if (p >= 2) {
    lines.push(g ? `👥 ${p} personas:` : `👥 ${p} personas`);
    for (const x of g?.personas ?? []) {
      const names = x.s.map((id) => services.find((s) => s.id === id)?.name).filter((v): v is string => !!v).map(nombreEnBloque);
      lines.push(`• ${x.name}${names.length > 0 ? ` — ${names.join(GRUPO_SEP)}` : ""}`);
    }
  }
  if (!g) {
    // Sin nombres todavía: el servicio que ya dijo (será el de la primera persona).
    const names = ctx.s.map((id) => services.find((s) => s.id === id)?.name).filter((v): v is string => !!v).map(nombreEnBloque);
    if (names.length > 0) lines.push(`✂️ ${names.join(GRUPO_SEP)}`);
    // Dijo «yo y Diego» sin nombre propio que sirva: los demás ya dichos.
    if (opts.yaDichos && opts.yaDichos.length > 0) lines.push(`📝 ${opts.yaDichos.join(", ")}`);
  }
  if (ctx.b && ctx.b !== "any") {
    const who = barbers.find((b) => b.id === ctx.b)?.name;
    if (who) lines.push(`👤 con ${who}`);
  }
  if (ctx.d && !opts.omitDate) lines.push(`🗓️ ${humanDate(ctx.d)}${ctx.t ? `, ${humanTime(ctx.t)}` : ""}`);
  else if (ctx.t) lines.push(`🕒 ${humanTime(ctx.t)}`);
  if (opts.modo) lines.push(GRUPO_LINEA_MODO[opts.modo]);
  return lines.join("\n");
}

function leerHora12(h: string, mm: string | undefined, ampm: string): string {
  let hh = Number(h) % 12;
  if (ampm === "pm") hh += 12;
  return `${pad2(hh)}:${mm ?? "00"}`;
}

/**
 * ¿Lo último del bot era un paso del grupo? (su bloque 👥 o «¿Cuántas personas
 * son?»). Devuelve lo elegido; todo se vuelve a validar contra la agenda.
 */
export function parseGrupoContext(
  text: string,
  services: readonly { id: string; name: string }[],
  barbers: readonly { id: string; name: string }[],
  todayISO: string,
): FlowContext | null {
  const head = /👥 (\d) personas(:?)/u.exec(text);
  const isCount = text.includes(GRUPO_MARKS.count);
  if (!head && !isCount) return null;
  const ctx: MotorCtx = { ...EMPTY_CTX };
  let g: GrupoBot | null = null;
  if (head) {
    const p = Number(head[1]);
    if (p < 2 || p > GRUPO_MAX_PERSONAS) return null;
    ctx.p = p;
    if (head[2] === ":") {
      const personas: PersonaBot[] = [];
      for (const line of text.split("\n")) {
        if (!line.startsWith("• ")) continue;
        const cut = line.indexOf(" — ");
        const rawName = cut >= 0 ? line.slice(2, cut) : line.slice(2);
        const rawSvc = cut >= 0 ? line.slice(cut + 3) : "";
        const name = limpiarNombre(rawName ?? "");
        if (!name) return null;
        const ids = rawSvc ? leerServiciosPintados(rawSvc, services) : [];
        if (!ids) return null;
        personas.push({ name, s: ids.slice(0, MOTOR_MAX_SERVICES) });
      }
      if (personas.length === p) g = { personas };
    }
    if (g && g.personas[0].s.length > 0) ctx.s = g.personas[0].s.slice();
  }
  let yaDichos: string[] = [];
  if (!g) {
    const svcLine = /✂️\s*(.+)/u.exec(text)?.[1]?.trim();
    if (svcLine) ctx.s = (leerServiciosPintados(svcLine, services) ?? []).slice(0, MOTOR_MAX_SERVICES);
    const dichos = /📝\s*(.+)/u.exec(text)?.[1]?.trim();
    if (dichos) {
      const ns = dichos.split(",").map((x) => limpiarNombre(x));
      if (ns.every((x): x is string => !!x)) yaDichos = ns as string[];
    }
  }
  const who = /👤 con (.+)/u.exec(text)?.[1]?.trim();
  if (who) {
    const barber = barbers.find((b) => b.name === who);
    if (barber) ctx.b = barber.id;
  }
  const when = /🗓️\s*([^,\n]+)(?:,\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm))?/u.exec(text);
  if (when) {
    const d = parseDateText(when[1], todayISO);
    if (d) {
      ctx.d = d;
      if (when[2] && when[4]) ctx.t = leerHora12(when[2], when[3], when[4]);
    }
  }
  const sola = /🕒\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)/u.exec(text);
  if (sola && !ctx.t) ctx.t = leerHora12(sola[1], sola[2], sola[3]);
  if (text.includes(GRUPO_LINEA_MODO.j)) ctx.c = "j";
  else if (text.includes(GRUPO_LINEA_MODO.s)) ctx.c = "s";
  const paso: GrupoPaso = text.includes(GRUPO_CONFIRM_HEADER)
    ? "confirm"
    : text.includes(GRUPO_MARKS.yo)
      ? "yo"
      : text.includes(GRUPO_MARKS.names)
        ? "names"
        : isCount
          ? "count"
          : text.includes(GRUPO_MARKS.service)
            ? "service"
            : "other";
  return { kind: "group", ctx, g, paso, ...(yaDichos.length > 0 ? { yaDichos } : {}) };
}

/** La primera persona del grupo que todavía no tiene servicio (-1 = todas tienen). */
export function sinServicio(g: GrupoBot): number {
  return g.personas.findIndex((x) => x.s.length === 0);
}

/**
 * Pone el servicio de la persona `i`. `GRUPO_LO_MISMO` = los de la primera
 * persona para ella y TODAS las que faltan («🟰 Lo mismo para todos»).
 */
export function ponerServicio(g: GrupoBot, i: number, ids: string[] | typeof GRUPO_LO_MISMO): GrupoBot {
  const personas = g.personas.map((x) => ({ ...x, s: x.s.slice() }));
  if (ids === GRUPO_LO_MISMO) {
    const base = personas[0]?.s ?? [];
    if (base.length === 0) return { personas };
    for (let k = Math.max(1, i); k < personas.length; k++) if (personas[k].s.length === 0) personas[k].s = base.slice();
    return { personas };
  }
  if (personas[i]) personas[i].s = ids.slice(0, MOTOR_MAX_SERVICES);
  return { personas };
}

/** «lo mismo», «igual», «lo mismo para todos», «todos igual». */
export function diceLoMismo(text: string): boolean {
  return /^(lo mismo|el mismo|igual|lo mismo para todos|el mismo para todos|todos lo mismo|todos igual|igual para todos|lo mismo que (el|ella|el otro|la otra)|tambien|tambien lo mismo|igual que el|igual que ella)$/.test(
    plain(text).replace(/\s+(porfa|por favor|gracias)$/, ""),
  );
}
