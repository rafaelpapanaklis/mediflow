/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — NÚCLEO PURO del bot de WhatsApp.

   Aquí NO se importa prisma ni "server-only": este módulo lo carga también
   el navegador (la pantalla de /barber/whatsapp/bot usa los mismos tipos y
   la misma normalización) y las pruebas lo ejecutan sin base de datos.
   Mismo reparto que booking-core / whatsapp-core / payments-core.

   Todo lo que decide algo y se puede probar sin BD vive aquí:
   normalización de la configuración, horario de atención, detección de
   "quiero hablar con una persona", y el costo estimado de un turno de IA.
   ═══════════════════════════════════════════════════════════════════════ */

/* ── Tono ──────────────────────────────────────────────────────────── */

/** Cómo habla el bot. El vertical tutea SIEMPRE; esto cambia el registro. */
export type BarberBotTone = "relajado" | "formal";

export const BARBER_BOT_TONES: BarberBotTone[] = ["relajado", "formal"];

export function isBarberBotTone(v: unknown): v is BarberBotTone {
  return v === "relajado" || v === "formal";
}

/* ── Qué puede hacer ───────────────────────────────────────────────── */

/**
 * Cada llave es una cosa que la barbería enciende o apaga. Apagar `agendar`
 * deja al bot como informador puro (precios, horarios, dirección) — hay
 * dueños que quieren exactamente eso al principio, hasta que le agarran
 * confianza.
 */
export const BARBER_BOT_ABILITY_KEYS = [
  "agendar",
  "cancelar",
  "reagendar",
  "precios",
  "horarios",
  "ubicacion",
  // Contestar sobre los productos de la tienda (precio, si hay, liga para
  // apartar). Encendido por omisión, pero solo actúa si la barbería tiene
  // productos con «Mostrar en mi página»: sin eso el bot contesta como antes.
  "productos",
  // ws6-t6 (17-nov): interruptores del dental que la barbería no tenía.
  //   faq      → contestar con las preguntas frecuentes (gratis, sin IA).
  //   handoff  → pasar la conversación a una persona cuando el bot no puede.
  //   iaLibre  → respuesta libre con IA (Claude), la que gasta saldo.
  // Los tres nacen ENCENDIDOS: con los ajustes de hoy el bot ya hacía las
  // tres cosas, así que un ajuste viejo no cambia de comportamiento.
  "faq",
  "handoff",
  "iaLibre",
] as const;

export type BarberBotAbility = (typeof BARBER_BOT_ABILITY_KEYS)[number];

export type BarberBotAbilities = Record<BarberBotAbility, boolean>;

export const DEFAULT_BARBER_BOT_ABILITIES: BarberBotAbilities = {
  agendar: true,
  cancelar: true,
  reagendar: true,
  precios: true,
  horarios: true,
  ubicacion: true,
  productos: true,
  faq: true,
  handoff: true,
  iaLibre: true,
};

/* ── Horario en el que contesta ────────────────────────────────────── */

/**
 * `always`  → contesta a cualquier hora (default: un bot que no contesta de
 *             noche desperdicia justo los mensajes que llegan de noche).
 * `custom`  → solo dentro de la ventana, y solo los días marcados.
 *
 * Fuera de horario el bot NO se queda callado: avisa que el equipo contesta
 * mañana y deja el hilo marcado. Un cliente ignorado se va con la
 * competencia; un cliente que sabe cuándo le responden, espera.
 */
export type BarberBotHoursMode = "always" | "custom";

export interface BarberBotHours {
  mode: BarberBotHoursMode;
  /** Minuto del día (0-1439) en la zona de la barbería. */
  startMinute: number;
  endMinute: number;
  /** Días activos, 0 = domingo … 6 = sábado. */
  days: number[];
}

export const DEFAULT_BARBER_BOT_HOURS: BarberBotHours = {
  mode: "always",
  startMinute: 9 * 60,
  endMinute: 21 * 60,
  days: [0, 1, 2, 3, 4, 5, 6],
};

/* ── Configuración completa ────────────────────────────────────────── */

/** Una pregunta frecuente que el bot contesta tal cual, sin IA (gratis). */
export interface BarberBotFaq {
  /** Estable: lo genera quien la crea (cliente o servidor). */
  id: string;
  question: string;
  answer: string;
  enabled: boolean;
  /** 0 = primera. Se reasigna 0..n-1 al normalizar. */
  order: number;
}

export interface BarberBotSettings {
  enabled: boolean;
  tone: BarberBotTone;
  /** Cómo se presenta. Vacío = usa el nombre de la barbería. */
  botName: string;
  /**
   * Instrucciones libres para el bot (hasta 12 000 caracteres; estacionamiento,
   * políticas, estilo…). ANTES se llamaba `notes` (1 200). `normalizeBotSettings`
   * lee `instructions` y, si falta, `notes`.
   */
  instructions: string;
  /**
   * DEPRECADO — espejo de `instructions` (recortado a 1 200) para que el motor
   * de hoy (`bot.ts`: `s.notes`) siga funcionando hasta que la parte A migre
   * a `instructions`. No lo uses en código nuevo.
   */
  notes: string;
  /** Primer mensaje a quien escribe por primera vez. Vacío = el del bot. */
  greeting: string;
  /** Preguntas frecuentes (máx. 50), ordenadas por `order`. */
  faqs: BarberBotFaq[];
  /** true = el bot usa el horario de la barbería en vez de `hours`. */
  useShopHours: boolean;
  /** Aviso fuera de horario. Vacío = el aviso estándar del bot. */
  offHoursMessage: string;
  abilities: BarberBotAbilities;
  hours: BarberBotHours;
  /** Tope de gasto de IA por DÍA y por barbería, en pesos. 0 = sin IA. */
  aiDailyCapMxn: number;
}

export const BARBER_BOT_AI_CAP_MIN = 0;
export const BARBER_BOT_AI_CAP_MAX = 500;
export const BARBER_BOT_AI_CAP_DEFAULT = 20;

/**
 * DEFAULT = APAGADO. Un bot que se enciende solo contestaría en nombre de
 * una barbería que nunca lo pidió, y eso no se deshace: el cliente ya leyó.
 */
export const DEFAULT_BARBER_BOT_SETTINGS: BarberBotSettings = {
  enabled: false,
  tone: "relajado",
  botName: "",
  instructions: "",
  notes: "",
  greeting: "",
  faqs: [],
  useShopHours: false,
  offHoursMessage: "",
  abilities: { ...DEFAULT_BARBER_BOT_ABILITIES },
  hours: { ...DEFAULT_BARBER_BOT_HOURS, days: [...DEFAULT_BARBER_BOT_HOURS.days] },
  aiDailyCapMxn: BARBER_BOT_AI_CAP_DEFAULT,
};

/** Mismo tope que PERSONA_MAX_CARACTERES del bot del dental. */
export const BARBER_BOT_INSTRUCTIONS_MAX = 12_000;
/** Tope viejo de `notes`; el espejo deprecado se recorta a esto. */
const NOTES_MAX = 1200;
const BOT_NAME_MAX = 40;
export const BARBER_BOT_GREETING_MAX = 500;
export const BARBER_BOT_OFF_HOURS_MAX = 500;
export const BARBER_BOT_FAQ_MAX = 50;
export const BARBER_BOT_FAQ_QUESTION_MAX = 200;
export const BARBER_BOT_FAQ_ANSWER_MAX = 1000;

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function normalizeAbilities(raw: unknown): BarberBotAbilities {
  const out = { ...DEFAULT_BARBER_BOT_ABILITIES };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const src = raw as Record<string, unknown>;
  for (const key of BARBER_BOT_ABILITY_KEYS) {
    if (typeof src[key] === "boolean") out[key] = src[key] as boolean;
  }
  // Reagendar sin poder agendar no significa nada: mover una cita es
  // elegir un hueco nuevo. Si `agendar` está apagado, se apagan los dos.
  if (!out.agendar) out.reagendar = false;
  return out;
}

function normalizeDays(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [...DEFAULT_BARBER_BOT_HOURS.days];
  const set = new Set<number>();
  for (const d of raw) {
    const n = typeof d === "number" ? d : Number(d);
    if (Number.isInteger(n) && n >= 0 && n <= 6) set.add(n);
  }
  if (set.size === 0) return [];
  return Array.from(set).sort((a, b) => a - b);
}

function normalizeHours(raw: unknown): BarberBotHours {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_BARBER_BOT_HOURS, days: [...DEFAULT_BARBER_BOT_HOURS.days] };
  }
  const src = raw as Record<string, unknown>;
  const mode: BarberBotHoursMode = src.mode === "custom" ? "custom" : "always";
  const startMinute = clampInt(src.startMinute, 0, 1439, DEFAULT_BARBER_BOT_HOURS.startMinute);
  let endMinute = clampInt(src.endMinute, 0, 1440, DEFAULT_BARBER_BOT_HOURS.endMinute);
  // Una ventana invertida (21:00 → 09:00) dejaría al bot mudo todo el día
  // sin que nadie entienda por qué. Se corrige a "hasta el final del día".
  if (endMinute <= startMinute) endMinute = 1440;
  return { mode, startMinute, endMinute, days: normalizeDays(src.days) };
}

/** Texto de varias líneas: se conservan los saltos, se recorta. */
function cleanMultiline(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, "\n").trim().slice(0, max);
}

export function normalizeFaqs(raw: unknown): BarberBotFaq[] {
  if (!Array.isArray(raw)) return [];
  const out: BarberBotFaq[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const src = item as Record<string, unknown>;
    const question = cleanText(src.question, BARBER_BOT_FAQ_QUESTION_MAX);
    const answer = cleanMultiline(src.answer, BARBER_BOT_FAQ_ANSWER_MAX);
    // Una pregunta sin respuesta (o al revés) no sirve para nada.
    if (!question || !answer) continue;
    let id = cleanText(src.id, 64);
    if (!id || ids.has(id)) id = `faq-${out.length + 1}-${ids.size}`;
    while (ids.has(id)) id += "x";
    ids.add(id);
    const order = Number.isFinite(Number(src.order)) ? Number(src.order) : out.length;
    out.push({ id, question, answer, enabled: src.enabled !== false, order });
    if (out.length >= BARBER_BOT_FAQ_MAX) break;
  }
  // Orden estable por `order` y luego se reasigna 0..n-1.
  return out
    .map((f, i) => ({ f, i }))
    .sort((a, b) => a.f.order - b.f.order || a.i - b.i)
    .map(({ f }, i) => ({ ...f, order: i }));
}

/**
 * Cualquier blob (de la BD o del navegador) → configuración válida.
 * NUNCA lanza: una configuración corrupta cae a los defaults, que dejan el
 * bot apagado.
 */
export function normalizeBotSettings(raw: unknown): BarberBotSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ...DEFAULT_BARBER_BOT_SETTINGS,
      faqs: [],
      abilities: { ...DEFAULT_BARBER_BOT_ABILITIES },
      hours: { ...DEFAULT_BARBER_BOT_HOURS, days: [...DEFAULT_BARBER_BOT_HOURS.days] },
    };
  }
  const src = raw as Record<string, unknown>;
  // `instructions` manda; un ajuste viejo solo trae `notes` y pasa tal cual.
  const instructions =
    typeof src.instructions === "string"
      ? cleanMultiline(src.instructions, BARBER_BOT_INSTRUCTIONS_MAX)
      : typeof src.notes === "string"
        ? cleanMultiline(src.notes, BARBER_BOT_INSTRUCTIONS_MAX)
        : "";
  return {
    enabled: src.enabled === true,
    tone: isBarberBotTone(src.tone) ? src.tone : DEFAULT_BARBER_BOT_SETTINGS.tone,
    botName: cleanText(src.botName, BOT_NAME_MAX),
    instructions,
    notes: instructions.slice(0, NOTES_MAX),
    greeting: cleanMultiline(src.greeting, BARBER_BOT_GREETING_MAX),
    faqs: normalizeFaqs(src.faqs),
    useShopHours: src.useShopHours === true,
    offHoursMessage: cleanMultiline(src.offHoursMessage, BARBER_BOT_OFF_HOURS_MAX),
    abilities: normalizeAbilities(src.abilities),
    hours: normalizeHours(src.hours),
    aiDailyCapMxn: clampInt(
      src.aiDailyCapMxn,
      BARBER_BOT_AI_CAP_MIN,
      BARBER_BOT_AI_CAP_MAX,
      BARBER_BOT_AI_CAP_DEFAULT,
    ),
  };
}

/**
 * ¿El bot contesta AHORA?
 *
 * `minuteOfDay` y `weekday` vienen ya resueltos en la zona de la barbería
 * (quien llama usa getBarberTzParts): esta función es pura de verdad y no
 * conoce husos horarios.
 */
export function botAnswersNow(
  hours: BarberBotHours,
  weekday: number,
  minuteOfDay: number,
): boolean {
  if (hours.mode === "always") return true;
  if (!hours.days.includes(weekday)) return false;
  return minuteOfDay >= hours.startMinute && minuteOfDay < hours.endMinute;
}

/* ── "Quiero hablar con una persona" ───────────────────────────────── */

/**
 * Detección por reglas ANTES de gastar un peso en IA. No pretende ser
 * exhaustiva — el modelo también puede pedir el pase — pero cubre lo que la
 * gente escribe de verdad cuando ya se hartó del bot.
 */
// Un determinante suelto entre el verbo y la persona: en México se escribe
// "pásame con EL barbero" mucho más que "con UN barbero", y sin esto la
// frase más común de todas se colaba al modelo como si fuera una cita.
const DET = "(?:un[ao]?|el|la|los|las|mi|algun[ao]?)\\s+";
// A quién pide: incluye `alguien` ("pásame con alguien").
const QUIEN = "(?:persona|humano|alguien|asesor|encargad|due[ñn]|staff)";
// `barber` cubre "barbero" y "barbería" sin tocar "barba". 🔴 SOLO cuenta
// detrás de «hablar con» / «pásame con»: «quiero con el barbero Luis mañana a
// las 5», «necesito barbero para hoy» o «quiero mi barbero de siempre» son
// alguien pidiendo CITA, y antes apagaban al bot 12 horas en ese chat.
const QUIEN_O_BARBERO = "(?:persona|humano|alguien|asesor|encargad|due[ñn]|barber|staff)";
const PASAME = "(?:p[aá]sa(?:r)?(?:me|nos)?|com[uú]n[ií]ca(?:r)?(?:me|nos)?|transfier[eo]|transfi[eé]re(?:me|nos)|transferir(?:me)?)";

const HANDOFF_PATTERNS: RegExp[] = [
  new RegExp(`\\bhablar\\s+con\\s+(?:${DET})?${QUIEN_O_BARBERO}`, "i"),
  new RegExp(`\\b${PASAME}\\s+con\\s+(?:${DET})?${QUIEN_O_BARBERO}`, "i"),
  new RegExp(`\\b(?:${PASAME}|quiero|necesito)\\s+(?:con\\s+)?(?:${DET})?${QUIEN}`, "i"),
  /\bpersona\s+real\b/i,
  /\bno\s+(quiero|me\s+sirve)\s+(hablar\s+con\s+)?(un\s+)?(bot|robot|m[aá]quina)/i,
  /\b(eres|es)\s+un\s+(bot|robot)\b/i,
  /\boperador[ae]?\b/i,
  /\bat(e|é)nci[oó]n\s+a\s+clientes?\b/i,
];

export function asksForHuman(text: string): boolean {
  const t = (text ?? "").trim();
  if (!t) return false;
  return HANDOFF_PATTERNS.some((re) => re.test(t));
}

/* ── Costo de la IA ────────────────────────────────────────────────── */

/**
 * Precio del modelo en dólares por millón de tokens. Se usa SOLO para
 * estimar el gasto y respetar el tope diario; no es una factura.
 *
 * Si el modelo se cambia por env a uno que no esté aquí, se cobra con la
 * tarifa más CARA de la tabla: preferimos frenar de más que gastar de más.
 */
export interface BarberBotModelPrice {
  inputPerMTokUsd: number;
  outputPerMTokUsd: number;
}

export const BARBER_BOT_MODEL_PRICES: Record<string, BarberBotModelPrice> = {
  "claude-haiku-4-5": { inputPerMTokUsd: 1, outputPerMTokUsd: 5 },
  "claude-sonnet-4-6": { inputPerMTokUsd: 3, outputPerMTokUsd: 15 },
  // Sonnet 5: 2 / 10 USD por millón (la misma tarifa que tiene el bot del
  // dental en src/lib/ai-billing/pricing-core.ts). Aquí decía 3 / 15, la de
  // Sonnet 4.6: el tope diario se habría agotado un 50 % antes de tiempo.
  "claude-sonnet-5": { inputPerMTokUsd: 2, outputPerMTokUsd: 10 },
  "claude-sonnet-5-5": { inputPerMTokUsd: 2, outputPerMTokUsd: 10 },
  "claude-opus-5": { inputPerMTokUsd: 5, outputPerMTokUsd: 25 },
};

/**
 * Modelo por defecto del bot: el Sonnet que usa HOY el bot del dental
 * (CHAT_MODEL en src/lib/whatsapp/bot/ai.ts). Se cambia sin redeploy con
 * BARBER_BOT_AI_MODEL; si el que se ponga no está en la tabla de arriba, el
 * tope diario lo cobra con la tarifa más cara (frena de más, nunca de menos).
 */
export const BARBER_BOT_DEFAULT_MODEL = "claude-sonnet-5";

/**
 * Lo que hay que mandar ADEMÁS en la petición según el modelo.
 *
 * En la familia 5, si no se manda `thinking` el modelo razona en modo
 * adaptativo con esfuerzo ALTO: más latencia y más tokens de los que pide
 * una respuesta de WhatsApp de tres frases, dentro de un webhook que tiene
 * los segundos contados. Se deja el razonamiento adaptativo (con
 * herramientas el modelo decide mejor cuándo consultarlas que con el
 * razonamiento apagado) pero con el esfuerzo al mínimo.
 *
 * `thinking: "off"` (env BARBER_BOT_AI_THINKING=off) lo apaga del todo en
 * los modelos que lo permiten; Sonnet 5.5 no acepta `disabled`, así que ahí
 * se queda en adaptativo. Los modelos 4.x no reciben nada: corren sin
 * razonamiento, igual que hasta ahora.
 */
export function botModelRequestExtras(
  model: string,
  thinking: "auto" | "off" = "auto",
): Record<string, unknown> {
  const m = (model ?? "").trim();
  if (!/^claude-(sonnet|opus|haiku)-5(-|$)/.test(m)) return {};
  const canDisable = m === "claude-sonnet-5" || m === "claude-opus-5";
  if (thinking === "off" && canDisable) return { thinking: { type: "disabled" } };
  return { thinking: { type: "adaptive" }, output_config: { effort: "low" } };
}

const MOST_EXPENSIVE: BarberBotModelPrice = { inputPerMTokUsd: 5, outputPerMTokUsd: 25 };

export function botModelPrice(model: string): BarberBotModelPrice {
  return BARBER_BOT_MODEL_PRICES[model] ?? MOST_EXPENSIVE;
}

/**
 * Tipo de cambio para convertir el costo (que Anthropic cobra en dólares) al
 * peso en que la barbería fija su tope. Es una CONSTANTE de referencia, no
 * una cotización: se puede mover con BARBER_BOT_USD_MXN sin redeploy del
 * código. Un tipo de cambio desfasado mueve el tope, nunca la factura real.
 */
export const BARBER_BOT_USD_MXN_FALLBACK = 18;

/** 1 peso = 1e6 micros. Un turno cuesta fracciones de centavo. */
export const MICROS_PER_MXN = 1_000_000;

/**
 * Costo estimado de un turno, en micros de peso.
 *
 * Se redondea HACIA ARRIBA: mil turnos que redondearan a la baja regalarían
 * un pedazo del tope, y el tope es justo lo que protege a la barbería.
 */
export function botTurnCostMicros(args: {
  model: string;
  inputTokens: number;
  outputTokens: number;
  usdMxn: number;
}): number {
  const price = botModelPrice(args.model);
  const inTok = Math.max(0, args.inputTokens || 0);
  const outTok = Math.max(0, args.outputTokens || 0);
  const usd =
    (inTok / 1_000_000) * price.inputPerMTokUsd + (outTok / 1_000_000) * price.outputPerMTokUsd;
  const rate = args.usdMxn > 0 ? args.usdMxn : BARBER_BOT_USD_MXN_FALLBACK;
  return Math.ceil(usd * rate * MICROS_PER_MXN);
}

/**
 * Whisper cobra por MINUTO de audio (0.006 USD en whisper-1, la misma cifra
 * que usa el dictado del dental en src/lib/integrations/whisper-tarifa.ts).
 */
export const BARBER_BOT_WHISPER_USD_PER_MIN = 0.006;

/**
 * Costo de transcribir una nota de voz, en micros de peso. Cuenta contra el
 * MISMO tope diario de IA de la barbería que las respuestas del bot
 * (barber_bot_usage): aquí no hay saldo aparte. Mínimo 1 micro: ningún audio
 * sale gratis del contador.
 */
export function botVoiceCostMicros(seconds: number, usdMxn: number): number {
  const secs = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const rate = usdMxn > 0 ? usdMxn : BARBER_BOT_USD_MXN_FALLBACK;
  const usd = (secs / 60) * BARBER_BOT_WHISPER_USD_PER_MIN;
  return Math.max(1, Math.ceil(usd * rate * MICROS_PER_MXN));
}

/** Micros → pesos con 2 decimales, para enseñarlo en el panel. */
export function microsToMxn(micros: number): number {
  return Math.round((micros / MICROS_PER_MXN) * 100) / 100;
}

/* ── Estado del cupo de mensajes ───────────────────────────────────── */

/**
 * Cuándo avisar en el panel que el cupo de WhatsApp se está acabando. No
 * corta nada: solo pinta el aviso. El corte real lo decide el envío.
 */
export const BARBER_BOT_QUOTA_WARN_RATIO = 0.85;

export function quotaIsTight(used: number, limit: number): boolean {
  if (limit < 0) return false; // -1 = ilimitado
  if (limit === 0) return true;
  return used / limit >= BARBER_BOT_QUOTA_WARN_RATIO;
}

/* ── Pausas: cuáles se quitan solas ────────────────────────────────── */

/**
 * Marca de las pausas que puso EL BOT (no una persona). Va al principio del
 * motivo, que es lo que el panel enseña: «🤖 Escribió fuera del horario».
 */
export const BARBER_BOT_AUTO_PAUSE_PREFIX = "🤖 ";

/** Pausa por haber escrito fuera del horario del bot. */
export const BARBER_BOT_PAUSE_OFF_HOURS = `${BARBER_BOT_AUTO_PAUSE_PREFIX}Escribió fuera del horario del bot`;

/**
 * Cuánto dura una pausa que puso el bot si nadie de la barbería toma la
 * conversación. Mismo plazo que decidió Rafael para el bot del dental el
 * 1-oct-2026 (HANDOFF_REACTIVAR_MS en src/lib/whatsapp/bot/handoff.ts).
 */
export const BARBER_BOT_PAUSE_MS = 12 * 60 * 60 * 1000;

export function isAutoBotPause(reason: string | null | undefined): boolean {
  return typeof reason === "string" && reason.startsWith(BARBER_BOT_AUTO_PAUSE_PREFIX);
}

/** Motivo de una pausa del bot, ya con su marca. */
export function autoPauseReason(text: string): string {
  let clean = (text ?? "").replace(/\s+/g, " ").trim();
  // Idempotente: un motivo que ya trae la marca no la lleva dos veces.
  while (clean.startsWith(BARBER_BOT_AUTO_PAUSE_PREFIX.trim())) {
    clean = clean.slice(BARBER_BOT_AUTO_PAUSE_PREFIX.trim().length).trim();
  }
  return `${BARBER_BOT_AUTO_PAUSE_PREFIX}${clean.slice(0, 170) || "El bot pasó la conversación"}`;
}

/**
 * ¿Esta pausa ya no cuenta y el bot puede volver a contestar?
 *
 * 🔴 Antes TODA pausa era para siempre: bastaba que un cliente escribiera
 * una noche fuera de horario, o que la IA tardara una vez, para que el bot
 * no le volviera a contestar jamás hasta que alguien lo reanudara a mano en
 * el panel. En una semana el bot se habría apagado solo, cliente por
 * cliente.
 *
 *   · Pausa del bot por FUERA DE HORARIO → se acaba cuando el bot vuelve a
 *       estar en horario.
 *   · CUALQUIER otra pausa → 12 horas desde que se puso (BARBER_BOT_PAUSE_MS),
 *       sea del bot (pidió una persona, tope de IA, la IA no respondió) o de
 *       una PERSONA (tomó el chat, contestó desde el panel o desde su
 *       celular). Decisión de Rafael, la misma que en el dental: si cada
 *       respuesta del dueño desde su teléfono pausara para siempre, en dos
 *       semanas el bot estaría apagado para casi todos los clientes.
 *
 * Cada respuesta nueva de una persona VUELVE A CONTAR las 12 horas (la
 * pausa se reescribe con la hora de esa respuesta), así que mientras alguien
 * siga atendiendo el chat, el bot no entra. «Reanudar» a mano la quita antes.
 */
export function botPauseExpired(
  pause: { reason: string | null; pausedAt: Date },
  now: Date,
  botInHoursNow: boolean,
): boolean {
  if (pause.reason === BARBER_BOT_PAUSE_OFF_HOURS) return botInHoursNow;
  return now.getTime() - pause.pausedAt.getTime() >= BARBER_BOT_PAUSE_MS;
}

/* ── Opciones que el bot ofrece con botones o lista ────────────────── */

/** Una opción que el cliente puede tocar en vez de escribir. */
export interface BarberBotOption {
  /** Lo que ve en el botón o en la fila (y lo que nos llega si la toca). */
  title: string;
  /** Solo listas: segunda línea gris de la fila. */
  description?: string;
}

/** Tope de Meta: una lista admite 10 filas en total. */
export const BARBER_BOT_OPTIONS_MAX = 10;

/**
 * Prefijo del id de cada opción. Es lo que le dice a la ingesta que ese
 * toque es la respuesta a una pregunta DEL BOT (y no, por ejemplo, un
 * «Sí» al recordatorio de una visita).
 */
export const BARBER_BOT_OPTION_ID_PREFIX = "bot:";

export function isBarberBotOptionId(id: unknown): boolean {
  return typeof id === "string" && id.startsWith(BARBER_BOT_OPTION_ID_PREFIX);
}

/**
 * Lo que el modelo pidió ofrecer → opciones válidas. Quita vacías y
 * repetidas (Meta rechaza dos títulos iguales) y corta en 10. Con menos de
 * dos no hay nada entre qué elegir: devuelve [] y el mensaje sale como
 * texto normal.
 */
export function normalizeBotOptions(raw: unknown): BarberBotOption[] {
  if (!Array.isArray(raw)) return [];
  const out: BarberBotOption[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const src: Record<string, unknown> =
      typeof item === "string"
        ? { titulo: item }
        : item && typeof item === "object" && !Array.isArray(item)
          ? (item as Record<string, unknown>)
          : {};
    const title = cleanText(src.titulo ?? src.title, 60);
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const description = cleanText(src.descripcion ?? src.description, 72);
    out.push(description ? { title, description } : { title });
    if (out.length >= BARBER_BOT_OPTIONS_MAX) break;
  }
  return out.length >= 2 ? out : [];
}

/* ── Lo que el panel recibe (client-safe, sin prisma) ───────────────── */

/** Una conversación que atiende una persona, no el bot. */
export interface BarberBotPause {
  phone: string;
  reason: string | null;
  pausedAt: string;
}

/** Gasto de IA del día contra el tope de la barbería. */
export interface BarberBotSpend {
  day: string;
  spentMxn: number;
  capMxn: number;
  turns: number;
  /** true = hoy ya no se llama al modelo. */
  capReached: boolean;
}

/** Una cita que cerró el bot (BarberAppointment con source WHATSAPP). */
export interface BarberBotBooking {
  id: string;
  reference: string;
  startAt: string;
  status: string;
  clientName: string | null;
  clientPhone: string | null;
  barberName: string | null;
  services: string[];
  total: number;
  createdAt: string;
}

/** Todo lo que pinta /barber/whatsapp/bot. */
export interface BarberBotPanelState {
  settings: BarberBotSettings;
  /** false = falta correr sql/barber_bot.sql. */
  storageReady: boolean;
  /** false = no hay llave de IA configurada en el entorno. */
  aiConfigured: boolean;
  aiModel: string;
  spend: BarberBotSpend;
  quota: { used: number; limit: number; tight: boolean };
  pauses: BarberBotPause[];
  bookings: BarberBotBooking[];
}

/* ── Motivos por los que el bot NO contestó ────────────────────────── */

/**
 * Se registran para que el panel pueda explicar el silencio. "No contestó"
 * sin motivo es lo que hace que un dueño desconfíe del bot y lo apague.
 */
export type BarberBotSkipReason =
  | "disabled"
  | "planLocked"
  | "subscriptionInactive"
  | "notConnected"
  | "storageMissing"
  | "paused"
  | "offHours"
  | "quotaExhausted"
  | "handoff"
  | "aiCapReached"
  | "phoneCapReached"
  | "sinSaldo"
  | "aiUnavailable"
  | "error";

export const BARBER_BOT_SKIP_LABELS: Record<BarberBotSkipReason, string> = {
  disabled: "El bot está apagado.",
  planLocked: "El bot es del plan Profesional.",
  subscriptionInactive: "La suscripción no está activa.",
  notConnected: "La barbería no tiene WhatsApp conectado.",
  storageMissing: "Falta aplicar sql/barber_bot.sql.",
  paused: "Esta conversación la atiende una persona.",
  offHours: "Llegó fuera del horario del bot.",
  quotaExhausted: "Se acabó el cupo de mensajes del plan.",
  handoff: "El cliente pidió hablar con una persona.",
  aiCapReached: "Se alcanzó el tope de gasto de IA del día.",
  phoneCapReached: "Este número pasó el tope de mensajes con IA del día.",
  sinSaldo: "Se acabó el Saldo IA.",
  aiUnavailable: "La IA no está configurada o no respondió.",
  error: "Hubo un error al procesar el mensaje.",
};
