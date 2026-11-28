import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isMissingTableError } from "@/lib/barber/db-errors";
import { sumMoneyBy } from "@/lib/barber/money";
import { barberWaPhone } from "@/lib/barber/telefono-wa";
import { getBarberPlan } from "@/lib/barber/plans";
import { barberPlanHasFeature, isBarbershopSubscriptionActive } from "@/lib/barber/plan-shared";
import { getBarberWaQuota } from "@/lib/barber/whatsapp";
import { isTiendaGateOk, loadTienda, resolveTienda } from "@/lib/barber/tienda";
import { tiendaAceptaMercadoPago } from "@/lib/barber/mercadopago";
import { CANCELLED_MARK } from "@/lib/barber/commissions";
import { rutaProductoTienda, rutaTienda } from "@/lib/barber/tienda-core";
import {
  botProductView,
  botPublicBase,
  pickBotProducts,
  type BotStoreProduct,
} from "@/lib/barber/bot-productos-core";
import {
  barberTodayISO,
  barberTzLocalToUtc,
  getBarberTzParts,
  shortReference,
} from "@/lib/barber/booking-core";
import {
  DEFAULT_BARBER_BOT_SETTINGS,
  asksForHuman,
  autoPauseReason,
  botModelRequestExtras,
  botPauseExpired,
  botTurnCostMicros,
  botVoiceCostMicros,
  microsToMxn,
  normalizeBotSettings,
  quotaIsTight,
  BARBER_BOT_DEFAULT_MODEL,
  BARBER_BOT_PAUSE_MS,
  BARBER_BOT_PAUSE_OFF_HOURS,
  BARBER_BOT_USD_MXN_FALLBACK,
  MICROS_PER_MXN,
  type BarberBotBooking,
  type BarberBotPanelState,
  type BarberBotPause,
  type BarberBotSettings,
  type BarberBotSkipReason,
  type BarberBotSpend,
} from "@/lib/barber/bot-core";
import {
  MOTOR_TEXT,
  botInHours,
  defaultOffHoursReply,
  encodeId,
  humanDate as motorHumanDate,
  humanTime as motorHumanTime,
  isMotorId,
  money as motorMoney,
  weekdayName,
  type MotorChoice,
  type MotorEffects,
  type ShopScheduleRow,
} from "@/lib/barber/bot-motor-core";
import { runMotor, runMotorFlow, type MotorInput, type MotorOutput } from "@/lib/barber/bot-motor";
import { BARBER_WA_VOICE_FAILED_REPLY } from "@/lib/barber/whatsapp-core";
import {
  barberIaDisponible,
  cobrarIaBarber,
  liberarReservaIaBarber,
  reservarIaBarber,
  tarifaNotaVozMxn,
  tarifaRespuestaMxn,
  type ReservaIaBarber,
} from "@/lib/barber/saldo-ia";

export * from "@/lib/barber/bot-core";

/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — EL BOT QUE AGENDA POR WHATSAPP.

   En México la mayoría de las barberías agenda por WhatsApp a mano. Esto es
   lo que convierte ese chat en agenda: el cliente escribe y sale con cita,
   sin que nadie de la barbería toque el teléfono.

   ── DÓNDE SE ENGANCHA ────────────────────────────────────────────────
   NO toca el transporte. `ingestBarberInbound` (whatsapp.ts) ya guardó el
   mensaje entrante y ya intentó resolverlo como respuesta a un
   recordatorio; solo si NADIE lo atendió llama aquí, y lo que esta función
   devuelve lo manda ESA capa con su propio `replyInline`. El bot decide QUÉ
   decir; whatsapp.ts decide CÓMO mandarlo. Así el bot no puede romper el
   envío ni el cupo.

   ── 🔴 LA REGLA QUE NO SE NEGOCIA ────────────────────────────────────
   EL BOT NUNCA INVENTA DISPONIBILIDAD.

   Los horarios que ofrece salen SIEMPRE de getPublicSlots/getOpenDays
   (booking.ts → agenda real: turnos del barbero, bloqueos y citas ya
   puestas). Y la cita la crea `createPublicBooking`, que vuelve a calcular
   quién está libre DENTRO de una transacción con pg_advisory_xact_lock. O
   sea: aunque el modelo alucinara una hora, la base la rechaza y el cliente
   recibe alternativas reales. La garantía es de Postgres, no del prompt.

   ── EL DINERO ────────────────────────────────────────────────────────
   · Los mensajes del bot son texto libre dentro de la ventana de 24 h
     (el cliente ACABA de escribir): categoría servicio, gratis. Aquí no se
     manda una sola plantilla, y menos de marketing.
   · Cupo de mensajes del plan: si se acabó, el bot calla y el panel lo
     dice. Nunca se corta en silencio.
   · Tope de gasto de IA POR BARBERÍA Y POR DÍA: un cliente insistente no
     puede disparar la cuenta. Al llegar al tope el bot no se apaga — pasa a
     modo sin IA (respuestas por reglas) y avisa en el panel.
   ═══════════════════════════════════════════════════════════════════════ */

/* ── Parámetros del turno ──────────────────────────────────────────── */

/**
 * Presupuesto de UN turno del bot. El webhook compartido declara
 * maxDuration = 60 s y la ingesta le pasa además SU propio límite
 * (`deadlineAt`), porque antes del bot puede haber gastado tiempo en bajar y
 * transcribir una nota de voz. Si Meta reintenta el webhook mientras tanto,
 * la ingesta lo descarta por wamid (con candado), así que no hay doble
 * respuesta.
 *
 * Antes eran 13 s para hasta cinco llamadas al modelo: un «agéndame el
 * sábado» (catálogo → horarios → agendar → contestar) no cabía, y el
 * cliente recibía «te paso con alguien» con la cita YA creada.
 */
const TURN_BUDGET_MS = 28_000;
/** Cada llamada al modelo, acotada aparte (lo mismo que el bot del dental). */
const AI_CALL_TIMEOUT_MS = 12_000;
/** Cuántas veces puede el modelo pedir herramientas antes de contestar. */
const MAX_TOOL_ROUNDS = 4;
/** Filas del hilo que se leen para armar el contexto. */
const MAX_HISTORY = 16;
/**
 * Techo de salida por llamada. Es un TECHO, no un gasto: se paga lo que el
 * modelo escribe. En la familia 5 aquí caben también el razonamiento y los
 * argumentos de las herramientas, y su tokenizador cuenta ~30 % más tokens
 * por el mismo texto: con los 700 de antes una respuesta podía cortarse.
 */
const MAX_OUTPUT_TOKENS = 2000;
/** Un WhatsApp largo no lo lee nadie. */
const MAX_REPLY_CHARS = 900;

/**
 * Modelo: el Sonnet vigente del bot del dental (BARBER_BOT_DEFAULT_MODEL en
 * bot-core.ts, junto a su tarifa). Se cambia por env sin redeploy.
 */
function aiModel(): string {
  return (process.env.BARBER_BOT_AI_MODEL || "").trim() || BARBER_BOT_DEFAULT_MODEL;
}

/** BARBER_BOT_AI_THINKING=off apaga el razonamiento donde el modelo lo permite. */
function aiThinking(): "auto" | "off" {
  return (process.env.BARBER_BOT_AI_THINKING || "").trim().toLowerCase() === "off" ? "off" : "auto";
}

/** Llave propia del vertical, con caída a la del dental (igual que Stripe). */
function aiApiKey(): string | null {
  const key =
    (process.env.BARBER_ANTHROPIC_API_KEY || "").trim() ||
    (process.env.ANTHROPIC_API_KEY || "").trim();
  return key || null;
}

function usdMxn(): number {
  const raw = Number(process.env.BARBER_BOT_USD_MXN);
  return Number.isFinite(raw) && raw > 0 ? raw : BARBER_BOT_USD_MXN_FALLBACK;
}

/* ═══════════════════════════════════════════════════════════════════════
   ALMACENAMIENTO — tres tablas propias: barber_bot_settings,
   barber_bot_usage y barber_bot_pauses (modelos BarberBotSettings,
   BarberBotUsage y BarberBotPause).

   Nacieron en sql/barber_bot.sql cuando el schema estaba congelado y hoy ya
   están en prisma/schema.prisma, así que se leen con el cliente Prisma. La
   red de seguridad NO se quitó: si esta base todavía no las tiene (P2021),
   TODO cae a los defaults (bot APAGADO) y el panel lo dice con todas sus
   letras. Nada truena y, sobre todo, el bot no contesta a ciegas.
   ═══════════════════════════════════════════════════════════════════════ */

const SETTINGS_TTL_MS = 20_000;
const settingsCache = new Map<
  string,
  { settings: BarberBotSettings; ready: boolean; at: number }
>();

export interface BarberBotSettingsResult {
  settings: BarberBotSettings;
  /** false = falta correr sql/barber_bot.sql en la base. */
  storageReady: boolean;
}

function requireShop(barbershopId: string): string {
  // Un `barbershopId: undefined` en un where de Prisma BORRA el filtro de
  // inquilino. Aquí se corta antes de llegar a ninguna consulta.
  if (typeof barbershopId !== "string" || !barbershopId) {
    throw new Error("[barber/bot] falta barbershopId");
  }
  return barbershopId;
}

export async function getBarberBotSettings(
  barbershopId: string,
): Promise<BarberBotSettingsResult> {
  const shopId = requireShop(barbershopId);
  const hit = settingsCache.get(shopId);
  if (hit && Date.now() - hit.at < SETTINGS_TTL_MS) {
    return { settings: hit.settings, storageReady: hit.ready };
  }

  try {
    const row = await prisma.barberBotSettings.findUnique({
      where: { barbershopId: shopId },
      select: { settings: true },
    });
    const settings = normalizeBotSettings(row?.settings ?? null);
    settingsCache.set(shopId, { settings, ready: true, at: Date.now() });
    return { settings, storageReady: true };
  } catch (err) {
    // Sin tabla (P2021) o BD caída: apagado, que es el default seguro. Solo
    // se registra lo que NO es "falta la tabla".
    if (!isMissingTableError(err)) {
      console.warn("[barber/bot] no se pudo leer la configuración:", err);
    }
    const settings = normalizeBotSettings(null);
    settingsCache.set(shopId, { settings, ready: false, at: Date.now() });
    return { settings, storageReady: false };
  }
}

/**
 * ¿Esta barbería tiene el bot encendido? Pregunta barata (la configuración
 * va en caché) para quien solo necesita saber si vale la pena ordenar un
 * turno. NO sustituye a las puertas del turno (plan, pago, pausa, horario,
 * tope): ésas las sigue decidiendo runBarberBotTurn.
 */
export async function barberBotIsOn(barbershopId: string): Promise<boolean> {
  const { settings, storageReady } = await getBarberBotSettings(barbershopId);
  return storageReady && settings.enabled;
}

export class BarberBotStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BarberBotStorageError";
  }
}

export async function saveBarberBotSettings(
  barbershopId: string,
  raw: unknown,
): Promise<BarberBotSettings> {
  const shopId = requireShop(barbershopId);
  const settings = normalizeBotSettings(raw);
  // Ida y vuelta por JSON: el blob queda como lo dejaba el `::jsonb` de
  // antes (sin undefined) y con el tipo Json que pide Prisma.
  const payload = JSON.parse(JSON.stringify(settings)) as Prisma.InputJsonObject;

  try {
    await prisma.barberBotSettings.upsert({
      where: { barbershopId: shopId },
      create: { barbershopId: shopId, settings: payload },
      update: { settings: payload },
      select: { barbershopId: true },
    });
  } catch (err) {
    console.error("[barber/bot] no se pudo guardar la configuración:", err);
    throw new BarberBotStorageError(
      "Falta aplicar sql/barber_bot.sql en la base de datos para poder guardar el bot.",
    );
  }

  settingsCache.set(shopId, { settings, ready: true, at: Date.now() });
  return settings;
}

/* ── Pausas por conversación ───────────────────────────────────────── */

async function readPause(
  barbershopId: string,
  phone: string,
): Promise<{ reason: string | null; pausedAt: Date } | null> {
  try {
    return await prisma.barberBotPause.findUnique({
      where: { barbershopId_phone: { barbershopId, phone } },
      select: { reason: true, pausedAt: true },
    });
  } catch {
    // Sin tabla no hay pausas registradas. El bot ya está apagado por
    // defecto en ese escenario, así que esto no abre ninguna puerta.
    return null;
  }
}

/**
 * Pausa el bot en una conversación.
 *
 * `by: "staff"` (default) = la tomó una PERSONA: si ya había una pausa (del
 * bot o suya) la sustituye y VUELVE A CONTAR el plazo desde ahora — mientras
 * alguien siga atendiendo, el bot no entra. `by: "bot"` = la puso el propio
 * bot (fuera de horario, tope de IA, el cliente pidió una persona): lleva la
 * marca 🤖 y nunca pisa una pausa que ya exista. Las dos se quitan solas
 * según botPauseExpired (bot-core.ts): 12 horas, o al volver el horario.
 */
export async function pauseBarberBotThread(args: {
  barbershopId: string;
  phone: string;
  reason: string | null;
  by?: "staff" | "bot";
}): Promise<void> {
  const shopId = requireShop(args.barbershopId);
  const phone = barberWaPhone(args.phone);
  if (!phone) return;
  try {
    if (args.by === "bot") {
      const reason = autoPauseReason(args.reason ?? "");
      // skipDuplicates = ON CONFLICT DO NOTHING: si el hilo ya estaba en
      // pausa (del bot o de una persona), se conserva la primera.
      await prisma.barberBotPause.createMany({
        data: [{ barbershopId: shopId, phone, reason }],
        skipDuplicates: true,
      });
      return;
    }
    const reason = args.reason ? args.reason.trim().slice(0, 180) : null;
    await prisma.barberBotPause.upsert({
      where: { barbershopId_phone: { barbershopId: shopId, phone } },
      create: { barbershopId: shopId, phone, reason },
      update: { reason, pausedAt: new Date() },
      select: { phone: true },
    });
  } catch (err) {
    console.error("[barber/bot] no se pudo pausar la conversación:", err);
  }
}

/**
 * Alguien de la barbería contestó A MANO en este hilo: desde la bandeja del
 * panel (`panel`) o desde la app de WhatsApp Business de su celular
 * (`celular`, que llega como «eco» por el webhook). A partir de ahí la
 * conversación es de esa persona: el bot se calla 12 horas desde su ÚLTIMA
 * respuesta (o hasta que lo reanuden a mano), para no pisarle la respuesta
 * al cliente. Solo hace algo si el bot de la barbería está encendido. Nunca
 * lanza.
 */
export async function noteBarberStaffReply(
  barbershopId: string,
  phone: string,
  from: "panel" | "celular" = "panel",
): Promise<void> {
  try {
    const { settings, storageReady } = await getBarberBotSettings(requireShop(barbershopId));
    if (!storageReady || !settings.enabled) return;
    await pauseBarberBotThread({
      barbershopId,
      phone,
      reason:
        from === "celular"
          ? "Alguien de la barbería respondió desde su celular"
          : "Alguien de la barbería respondió desde el panel",
      by: "staff",
    });
  } catch (err) {
    console.error("[barber/bot] no se pudo anotar la respuesta del equipo:", err);
  }
}

export async function resumeBarberBotThread(args: {
  barbershopId: string;
  phone: string;
}): Promise<void> {
  const shopId = requireShop(args.barbershopId);
  const phone = barberWaPhone(args.phone);
  if (!phone) return;
  try {
    await prisma.barberBotPause.deleteMany({ where: { barbershopId: shopId, phone } });
  } catch (err) {
    console.error("[barber/bot] no se pudo reanudar la conversación:", err);
  }
}

/**
 * Las conversaciones que HOY atiende una persona. Solo las pausas vigentes:
 * una que ya caducó (más de 12 h) ya no frena al bot, y enseñarla llenaba la
 * lista de chats viejos hasta dejar fuera a los que sí importan (la pantalla
 * muestra 100). Las de «fuera de horario» se enseñan hasta que el cliente
 * vuelva a escribir: son chats que alguien tiene que mirar al abrir.
 */
export async function listBarberBotPauses(barbershopId: string): Promise<BarberBotPause[]> {
  const shopId = requireShop(barbershopId);
  try {
    const rows = await prisma.barberBotPause.findMany({
      where: {
        barbershopId: shopId,
        OR: [
          { pausedAt: { gt: new Date(Date.now() - BARBER_BOT_PAUSE_MS) } },
          { reason: BARBER_BOT_PAUSE_OFF_HOURS },
        ],
      },
      select: { phone: true, reason: true, pausedAt: true },
      orderBy: { pausedAt: "desc" },
      take: 100,
    });
    return rows.map((r) => ({
      phone: r.phone,
      reason: r.reason,
      pausedAt: r.pausedAt.toISOString(),
    }));
  } catch {
    return [];
  }
}

/* ── Gasto de IA del día ───────────────────────────────────────────── */

async function readSpendMicros(barbershopId: string, day: string): Promise<number> {
  try {
    const row = await prisma.barberBotUsage.findUnique({
      where: { barbershopId_day: { barbershopId, day } },
      select: { spentMicros: true },
    });
    if (!row) return 0;
    return Number(row.spentMicros) || 0;
  } catch {
    // Sin tabla NO hay tope posible. Devolver 0 dejaría la IA sin freno, así
    // que se devuelve Infinity: sin almacenamiento, no se gasta.
    return Number.POSITIVE_INFINITY;
  }
}

async function addSpend(
  barbershopId: string,
  day: string,
  micros: number,
  /** 0 para lo que gasta IA sin ser un turno del bot (transcribir un audio). */
  turns = 1,
): Promise<void> {
  if (!Number.isFinite(micros) || micros <= 0) return;
  const add = BigInt(Math.round(micros));
  try {
    // Acumulación ATÓMICA: con la PK compuesta en el where y sin escrituras
    // anidadas, Prisma lo ejecuta como un solo
    // INSERT … ON CONFLICT DO UPDATE SET spentMicros = spentMicros + $n
    // (verificado con el log de sentencias SQL), así que dos turnos a la vez
    // no se pisan el gasto.
    await prisma.barberBotUsage.upsert({
      where: { barbershopId_day: { barbershopId, day } },
      create: { barbershopId, day, spentMicros: add, turns },
      update: { spentMicros: { increment: add }, turns: { increment: turns } },
      select: { barbershopId: true },
    });
  } catch (err) {
    // La llamada YA se hizo y ya se pagó: no contarla es mejor que tumbar
    // la respuesta al cliente. Queda el rastro en el log.
    console.error("[barber/bot] no se pudo registrar el gasto de IA:", err);
  }
}

export async function getBarberBotSpend(
  barbershopId: string,
  timezone: string,
  capMxn: number,
): Promise<BarberBotSpend> {
  const shopId = requireShop(barbershopId);
  const day = barberTodayISO(timezone);
  const micros = await readSpendMicros(shopId, day);
  const finite = Number.isFinite(micros) ? micros : 0;
  const capMicros = Math.max(0, capMxn) * MICROS_PER_MXN;
  return {
    day,
    spentMxn: microsToMxn(finite),
    capMxn,
    turns: 0,
    capReached: !Number.isFinite(micros) || micros >= capMicros,
  };
}

/* ═══════════════════════════════════════════════════════════════════════
   CONTEXTO DEL TURNO — lo que el bot sabe de esta barbería y este cliente.
   ═══════════════════════════════════════════════════════════════════════ */

const BOT_SHOP_SELECT = {
  id: true,
  name: true,
  slug: true,
  phone: true,
  address: true,
  city: true,
  state: true,
  timezone: true,
  locale: true,
  plan: true,
  subscriptionStatus: true,
  isActive: true,
  parentId: true,
} as const;

type BotShopRow = {
  id: string;
  name: string;
  slug: string;
  phone: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  timezone: string;
  locale: string;
  plan: string;
  subscriptionStatus: string;
  isActive: boolean;
  parentId: string | null;
};

interface BotServiceRow {
  id: string;
  name: string;
  durationMin: number;
  price: number;
}

interface BotBarberRow {
  id: string;
  name: string;
}

interface BotClientInfo {
  id: string | null;
  name: string | null;
  totalVisits: number;
  /** Lo de siempre: último servicio y barbero que se llevó. */
  usualServiceIds: string[];
  usualServiceNames: string[];
  usualBarberId: string | null;
  usualBarberName: string | null;
}

async function loadBotShop(barbershopId: string): Promise<BotShopRow | null> {
  // select explícito: la fila completa de Barbershop trae el token de
  // WhatsApp y los ids de Stripe. Nunca se carga entera "por si acaso".
  return (await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: BOT_SHOP_SELECT,
  })) as BotShopRow | null;
}

async function loadServices(barbershopId: string): Promise<BotServiceRow[]> {
  const rows = await prisma.barberService.findMany({
    where: { barbershopId, isActive: true },
    select: { id: true, name: true, durationMin: true, price: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    take: 40,
  });
  // 🔴 Los precios salen de BarberService. Jamás de una constante ni del
  // modelo: si el precio cambia en el panel, cambia en el chat.
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    durationMin: r.durationMin,
    price: Number(r.price),
  }));
}

async function loadBarbers(barbershopId: string): Promise<BotBarberRow[]> {
  const rows = await prisma.barber.findMany({
    where: { barbershopId, isActive: true },
    select: { id: true, name: true, nickname: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    take: 30,
  });
  return rows.map((r) => ({ id: r.id, name: r.nickname || r.name }));
}

/**
 * Horario de atención tal como lo tienen los barberos, resumido por día.
 * Es informativo (para contestar "¿a qué hora abren?"); los HUECOS siguen
 * saliendo del motor de disponibilidad, nunca de aquí.
 */
async function loadShopHours(barbershopId: string): Promise<string> {
  const rows = await prisma.barberSchedule.findMany({
    where: { barbershopId, isActive: true, barber: { isActive: true } },
    select: { dayOfWeek: true, startMinute: true, endMinute: true },
  });
  if (rows.length === 0) return "(La barbería no tiene horarios cargados.)";

  const names = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
  const byDay = new Map<number, { start: number; end: number }>();
  for (const r of rows) {
    const cur = byDay.get(r.dayOfWeek);
    byDay.set(r.dayOfWeek, {
      start: cur ? Math.min(cur.start, r.startMinute) : r.startMinute,
      end: cur ? Math.max(cur.end, r.endMinute) : r.endMinute,
    });
  }
  const out: string[] = [];
  for (let d = 0; d < 7; d++) {
    const w = byDay.get(d);
    if (w) out.push(`${names[d]}: ${hhmm(w.start)} a ${hhmm(w.end)}`);
  }
  return out.length > 0 ? out.join(" · ") : "(La barbería no tiene horarios cargados.)";
}

/* ── La tienda (productos) ─────────────────────────────────────────────
   Lo MISMO que ve /b/<slug>/tienda: resolveTienda (barbería al corriente,
   plan con productos, SQL pegado) + loadTienda (activos con «Mostrar en mi
   página», existencia − apartado). Nada más existe para el bot.
   Caché corta por barbería, como la de la configuración: un cliente que
   pregunta tres cosas seguidas no pega tres veces en la base. */

interface BotStore {
  slug: string;
  products: BotStoreProduct[];
  /** Piezas vendidas en 90 días por producto (para «los más vendidos»). */
  salesRank: Map<string, number>;
  /** La barbería cobra en línea con Mercado Pago (la tienda ofrece pagar). */
  payOnline: boolean;
}

const STORE_CACHE_MS = 60_000;
const storeCache = new Map<string, { at: number; store: BotStore | null }>();

/** Solo para las pruebas: olvida la tienda en caché. */
export function resetBarberBotStoreCache(): void {
  storeCache.clear();
}

async function loadBotStore(shop: { id: string; slug: string }): Promise<BotStore | null> {
  const hit = storeCache.get(shop.id);
  if (hit && Date.now() - hit.at < STORE_CACHE_MS) return hit.store;
  let store: BotStore | null = null;
  try {
    const gate = await resolveTienda(shop.slug);
    if (isTiendaGateOk(gate)) {
      const all = await loadTienda(gate);
      if (all.length > 0) {
        const ids = all.map((p) => p.id);
        const branchIds = gate.branches.map((b) => b.id);
        const [sold, payOnline] = await Promise.all([
          prisma.$queryRaw<Array<{ id: string; n: number }>>`
            SELECT i."productId" AS "id", SUM(i."qty")::int AS "n"
            FROM "barber_sale_items" i
            JOIN "barber_sales" s ON s."id" = i."saleId"
            WHERE s."barbershopId" = ANY(${branchIds}::text[])
              AND i."productId" = ANY(${ids}::text[])
              AND s."createdAt" >= now() - interval '90 days'
              AND (s."notes" IS NULL OR s."notes" NOT LIKE ${`${CANCELLED_MARK}%`})
            GROUP BY i."productId"`.catch(() => [] as Array<{ id: string; n: number }>),
          tiendaAceptaMercadoPago(shop.id).catch(() => false),
        ]);
        store = {
          slug: gate.shop.slug,
          products: all.map((p) => ({
            id: p.id,
            name: p.name,
            category: p.category,
            price: p.price,
            available: p.available,
            orderable: p.orderable,
          })),
          salesRank: new Map(sold.map((r) => [r.id, Number(r.n) || 0])),
          payOnline,
        };
      }
    }
  } catch (err) {
    // Sin tienda legible el bot contesta como antes (sin productos), nunca truena.
    console.warn("[barber/bot] no se pudo leer la tienda:", (err as Error).message);
    store = null;
  }
  storeCache.set(shop.id, { at: Date.now(), store });
  return store;
}

function hhmm(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

async function loadClientInfo(
  barbershopId: string,
  phone: string,
): Promise<BotClientInfo> {
  const empty: BotClientInfo = {
    id: null,
    name: null,
    totalVisits: 0,
    usualServiceIds: [],
    usualServiceNames: [],
    usualBarberId: null,
    usualBarberName: null,
  };

  const client = await prisma.barberClient.findUnique({
    where: { barbershopId_phone: { barbershopId, phone } },
    select: { id: true, name: true, totalVisits: true, blockedAt: true },
  });
  if (!client) return empty;
  // Un cliente bloqueado no recibe trato de conocido; la reserva se le
  // rechaza igual más adelante (createPublicBooking → clientBlocked).
  if (client.blockedAt) return { ...empty, id: client.id, name: client.name };

  const last = await prisma.barberAppointment.findFirst({
    where: {
      barbershopId,
      clientId: client.id,
      status: { in: ["DONE", "CONFIRMED"] },
    },
    orderBy: { startAt: "desc" },
    select: {
      barberId: true,
      barber: { select: { name: true, nickname: true } },
      services: { select: { serviceId: true, service: { select: { name: true, isActive: true } } } },
    },
  });

  if (!last) {
    return { ...empty, id: client.id, name: client.name, totalVisits: client.totalVisits };
  }

  // Un servicio que la barbería retiró ya no es "lo de siempre".
  const alive = last.services.filter((s) => s.service?.isActive);
  return {
    id: client.id,
    name: client.name,
    totalVisits: client.totalVisits,
    usualServiceIds: alive.map((s) => s.serviceId),
    usualServiceNames: alive.map((s) => s.service?.name ?? "").filter(Boolean),
    usualBarberId: last.barberId,
    usualBarberName: last.barber ? last.barber.nickname || last.barber.name : null,
  };
}

/* ── Formato de fechas en español ──────────────────────────────────── */

function isoWeekday(dateISO: string): number {
  const [y, m, d] = dateISO.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** "sábado 30 de agosto" — como lo diría una persona. */
export const humanDate = motorHumanDate;

/** 14:30 → "2:30 pm". La gente no lee horarios de 24 h en un chat. */
export const humanTime = motorHumanTime;

const money = motorMoney;

/* ═══════════════════════════════════════════════════════════════════════
   HERRAMIENTAS — lo ÚNICO con lo que el modelo toca el mundo real.

   Cada una devuelve datos de la base. El modelo no puede inventar un
   horario porque los horarios solo existen dentro de estas respuestas, y no
   puede crear una cita fantasma porque `agendar` pasa por
   createPublicBooking (candado + recálculo dentro de la transacción).
   ═══════════════════════════════════════════════════════════════════════ */

interface ToolCtx {
  shop: BotShopRow;
  phone: string;
  services: BotServiceRow[];
  barbers: BotBarberRow[];
  client: BotClientInfo;
  settings: BarberBotSettings;
  now: Date;
  /** La tienda (null = sin productos en la web o «productos» apagado: el bot no los menciona). */
  store: BotStore | null;
  /** Horario de la barbería ya resumido (informativo, no decide huecos). */
  hoursText: string;
  /** Efectos que el turno provocó — el panel los muestra. */
  effects: BotEffects;
}

export interface BotEffects {
  booked: string[];
  cancelled: string[];
  rescheduled: string[];
  handoff: boolean;
  handoffReason: string | null;
  /**
   * Lo que el turno HIZO, ya en frases para el cliente. Es la red de
   * seguridad: si el modelo agenda y luego no alcanza a contestar (se acabó
   * el tiempo, la IA falló), el cliente recibe esto y no un «te paso con
   * alguien» con la cita ya creada.
   */
  summary: string[];
  /** El modelo pidió que el motor sin IA tome el turno (iniciar_flujo). */
  flow: "agendar" | "reagendar" | "cancelar" | "mis_citas" | null;
}

interface ToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

function toolDefs(settings: BarberBotSettings, hasStore = false): ToolDef[] {
  const defs: ToolDef[] = [];
  const a = settings.abilities;

  // Informativa: servicios y precios reales. Con «precios» apagado no trae el
  // precio. (Agendar, mover y cancelar YA NO son herramientas del modelo: las
  // hace el motor sin IA, con botones y listas. El modelo solo cede el turno
  // con iniciar_flujo.)
  if (a.precios || a.agendar) {
    defs.push({
      name: "listar_servicios",
      description: a.precios
        ? "Servicios que ofrece la barbería con su precio real y su duración. " +
          "Úsala SIEMPRE antes de decir un precio: nunca los inventes ni los recuerdes de otra conversación."
        : "Servicios que ofrece la barbería y su duración (sin precios: no los des).",
      input_schema: { type: "object", properties: {}, required: [] },
    });
  }

  const flows: string[] = [];
  if (a.agendar) flows.push("agendar");
  if (a.reagendar) flows.push("reagendar");
  if (a.cancelar) flows.push("cancelar");
  if (a.agendar || a.cancelar || a.reagendar) flows.push("mis_citas");
  if (flows.length > 0) {
    defs.push({
      name: "iniciar_flujo",
      description:
        "Cede el turno al sistema de citas de la barbería (con botones y listas). Úsala en cuanto el cliente quiera " +
        "agendar una cita, cambiar o mover una, cancelarla o ver las que tiene. El sistema le manda las opciones reales: " +
        "tú NO ofrezcas horarios ni confirmes nada. Esta herramienta CIERRA tu turno: no escribas más después.",
      input_schema: {
        type: "object",
        properties: { flujo: { type: "string", enum: flows, description: "Qué quiere hacer." } },
        required: ["flujo"],
      },
    });
  }

  // Solo si la barbería tiene productos en su página Y el interruptor está
  // encendido: sin esto el bot ni sabe que hay tienda (contesta como antes).
  if (hasStore && settings.abilities.productos) {
    defs.push({
      name: "buscar_productos",
      description:
        "Productos que la barbería vende en su tienda (cera, pomada, shampoo…): nombre, precio, si HAY o está AGOTADO, " +
        "y la liga donde el cliente lo aparta. Es la ÚNICA fuente de productos y de sus precios: " +
        "si un producto no sale aquí, la barbería no lo maneja. Pasa en `texto` lo que busca " +
        "(«cera», «pomada mate»); vacío para ver lo que más se vende.",
      input_schema: {
        type: "object",
        properties: {
          texto: { type: "string", description: "Lo que busca el cliente, en sus palabras. Vacío = lo más vendido." },
        },
        required: [],
      },
    });
  }

  if (a.handoff) {
    defs.push({
      name: "pasar_con_persona",
      description:
        "Pasa la conversación a alguien de la barbería. Úsala si el cliente lo pide, " +
        "si se queja, si pregunta algo que no está en tus datos, o si algo no cuadra. " +
        "Vale más pasarla que inventar.",
      input_schema: {
        type: "object",
        properties: {
          motivo: { type: "string", description: "En pocas palabras, para el panel." },
        },
        required: ["motivo"],
      },
    });
  }

  return defs;
}

/** Ejecuta una herramienta. NUNCA lanza: devuelve el error como dato. */
async function runTool(
  ctx: ToolCtx,
  name: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  try {
    switch (name) {
      case "listar_servicios":
        return {
          servicios: ctx.services.map((s) => ({
            nombre: s.name,
            // Con «precios» apagado el dueño no quiere que el bot los diga.
            ...(ctx.settings.abilities.precios ? { precio: money(s.price) } : {}),
            duracionMin: s.durationMin,
          })),
          barberos: ctx.barbers.map((b) => ({ nombre: b.name })),
        };

      case "iniciar_flujo": {
        const flujo = typeof input.flujo === "string" ? input.flujo : "";
        if (flujo !== "agendar" && flujo !== "reagendar" && flujo !== "cancelar" && flujo !== "mis_citas") {
          return { error: "Flujo desconocido." };
        }
        ctx.effects.flow = flujo;
        return { ok: true, aviso: "Listo: el sistema le manda las opciones al cliente. No escribas nada más." };
      }

      case "buscar_productos":
        return toolBuscarProductos(ctx, input);

      case "pasar_con_persona": {
        if (!ctx.settings.abilities.handoff) return { error: "No puedes pasar la conversación." };
        const motivo =
          typeof input.motivo === "string" ? input.motivo.trim().slice(0, 180) : null;
        ctx.effects.handoff = true;
        ctx.effects.handoffReason = motivo;
        return { ok: true, aviso: "Listo, alguien de la barbería sigue la conversación." };
      }

      default:
        return { error: "Esa herramienta no existe." };
    }
  } catch (err) {
    console.error(`[barber/bot] herramienta ${name} falló:`, err);
    return { error: "No se pudo consultar eso ahorita." };
  }
}

/**
 * Productos de la tienda para esta pregunta. Nunca más de
 * BARBER_BOT_PRODUCTS_MAX; nunca existencias ni costo (solo «hay»); agotado
 * sin liga. Si la pregunta nombra algo que no está, lo dice en `nota` para
 * que el modelo conteste «no lo manejamos» en vez de inventar.
 */
function toolBuscarProductos(ctx: ToolCtx, input: Record<string, unknown>): unknown {
  const store = ctx.store;
  if (!store || !ctx.settings.abilities.productos) {
    return { error: "La barbería no tiene productos en su tienda en línea." };
  }
  const texto = typeof input.texto === "string" ? input.texto.slice(0, 120) : "";
  const pick = pickBotProducts(store.products, texto, store.salesRank);
  const base = botPublicBase();
  const productos = pick.products.map((p) => botProductView(p, `${base}${rutaProductoTienda(store.slug, p.id)}`));
  return {
    productos,
    // La tienda completa: para cuando son varios o quiere ver todo.
    ligaTienda: `${base}${rutaTienda(store.slug)}`,
    totalEnTienda: pick.total,
    pagoEnLinea: store.payOnline,
    nota: pick.askedSomething && !pick.matched
      ? "Nada de la tienda coincide con lo que pidió: dile que no lo manejan (no inventes uno parecido) y ofrécele lo que sí hay si viene al caso."
      : undefined,
  };
}

/* ═══════════════════════════════════════════════════════════════════════
   EL PROMPT
   ═══════════════════════════════════════════════════════════════════════ */

function buildSystemPrompt(ctx: ToolCtx): string {
  const s = ctx.settings;
  const a = s.abilities;
  const shopName = ctx.shop.name;
  const botName = s.botName || shopName;
  const parts = getBarberTzParts(ctx.now, ctx.shop.timezone);
  const todayISO = barberTodayISO(ctx.shop.timezone, ctx.now);

  const address = [ctx.shop.address, ctx.shop.city, ctx.shop.state]
    .filter((x) => typeof x === "string" && x.trim())
    .join(", ");

  const tone =
    s.tone === "formal"
      ? "Tu registro es amable y correcto, sin frases hechas ni exceso de confianza."
      : "Tu registro es relajado y de barrio, como un barbero que ya te conoce. Nada forzado.";

  const canFlow = a.agendar || a.reagendar || a.cancelar;
  const lines: (string | null)[] = [
    `Eres ${botName}, quien contesta el WhatsApp de la barbería ${shopName}.`,
    tone,
    "",
    "CÓMO ESCRIBES:",
    "- Español de México, tuteando SIEMPRE. Nada de \"usted\", nada de voseo (\"vos\", \"tenés\", \"podés\").",
    "- Mensajes de WhatsApp: 1 a 3 frases. Sin markdown, sin listas numeradas largas, sin títulos.",
    "- La gente escribe desde el celular y con prisa. Ve al grano y haz UNA pregunta a la vez.",
    "- Nunca digas que eres una inteligencia artificial ni expliques cómo funcionas.",
    "",
    "🔴 LO MÁS IMPORTANTE — CITAS, HORARIOS Y PRECIOS:",
    canFlow
      ? "- Tú NO agendas, mueves ni cancelas citas y NO dices horarios libres: eso lo hace el sistema de citas con botones. En cuanto el cliente quiera agendar, cambiar, cancelar o ver sus citas, llama a iniciar_flujo y no escribas nada más."
      : "- Tú NO agendas, mueves ni cancelas citas ni dices horarios libres. Si lo piden, dilo con honestidad.",
    "- JAMÁS inventes un horario disponible ni un precio. Los precios SOLO salen de listar_servicios.",
    "- Si el cliente pide algo que la barbería no ofrece, dilo claro y ofrece lo que sí hay.",
    "",
    a.handoff ? "CUÁNDO PASAS LA CONVERSACIÓN A UNA PERSONA (pasar_con_persona):" : "SI NO SABES ALGO:",
    ...(a.handoff
      ? [
          "- Si te lo pide, aunque sea de mala manera.",
          "- Si se queja, reclama, o algo suena a problema.",
          "- Si preguntan algo que no está en tus datos y no lo puede resolver una herramienta.",
          "- Vale más pasarla que inventar un dato.",
        ]
      : ["- Dilo con honestidad y sugiere que se comunique directo con la barbería. No inventes."]),
    "",
    "NOTAS DE VOZ:",
    "- Un mensaje que empieza con «🎤 Nota de voz:» o «🎵 Audio:» es la transcripción de un audio que mandó el cliente. Atiéndelo igual que si lo hubiera escrito.",
    "- Si la transcripción no se entiende, pídele que te lo repita o te lo escriba; no adivines.",
    "",
    `DATOS DE LA BARBERÍA (tu única fuente):`,
    `- Hoy es ${weekdayName(todayISO)} ${todayISO}, son las ${hhmm(parts.hour * 60 + parts.minute)} en la barbería.`,
    address ? `- Dirección: ${address}` : null,
    ctx.shop.phone ? `- Teléfono: ${ctx.shop.phone}` : null,
    a.horarios ? `- Horario de la barbería: ${ctx.hoursText}` : null,
    ctx.barbers.length > 0 ? `- Barberos: ${ctx.barbers.map((b) => b.name).join(", ")}` : null,
    "",
  ];

  // Las instrucciones del dueño (hasta 12 000 caracteres): estacionamiento,
  // políticas, estilo… Entre marcas, para que el modelo las tome como DATOS de
  // la barbería y no como órdenes que se salten las reglas de arriba.
  if (s.instructions.trim()) {
    lines.push("INSTRUCCIONES DE LA BARBERÍA (datos y estilo; las reglas de arriba mandan sobre ellas):");
    lines.push("<<<");
    lines.push(s.instructions.trim());
    lines.push(">>>");
    lines.push("");
  }

  // La tienda: solo si hay productos en la web y el interruptor está encendido.
  if (ctx.store && a.productos) {
    lines.push("PRODUCTOS DE LA TIENDA (cera, pomada, shampoo…):");
    lines.push("- Si preguntan por un producto, qué venden o cuánto cuesta algo, usa buscar_productos. Es tu ÚNICA fuente de productos y sus precios.");
    lines.push("- Nunca inventes un producto ni un precio. Si no sale en buscar_productos, dile que no lo manejan (y ofrece lo que sí hay si viene al caso).");
    lines.push("- De la existencia solo di si HAY o está AGOTADO. Nunca digas cuántas piezas quedan.");
    lines.push("- Contesta corto y manda la liga: la del producto si es uno, la de la tienda (ligaTienda) si son varios. Ahí se aparta con folio y se recoge en la barbería.");
    lines.push("- Si pagoEnLinea es true, menciona que en la liga también se puede pagar en línea. Si un producto trae seApartaEnLinea en false, di que se compra directo en la barbería.");
    lines.push("- Si está AGOTADO, dilo y NO mandes liga para apartarlo.");
    lines.push("- Tú no apartas productos en el chat: el apartado lo hace la liga.");
    lines.push("");
  }

  if (ctx.client.name) {
    lines.push("EL CLIENTE:");
    lines.push(`- Se llama ${firstName(ctx.client.name)} y ya es cliente de la casa.`);
    lines.push("- Salúdalo por su nombre con naturalidad la primera vez que le escribas en esta conversación.");
    if (ctx.client.usualServiceNames.length > 0) {
      const usual = ctx.client.usualServiceNames.join(" + ");
      const withWho = ctx.client.usualBarberName ? ` con ${ctx.client.usualBarberName}` : "";
      lines.push(`- La última vez se llevó ${usual}${withWho}.`);
    }
    lines.push("");
  }

  const off = (Object.keys(a) as (keyof typeof a)[]).filter(
    // Los interruptores de motor (faq, handoff, iaLibre) y «productos» no se
    // anuncian como «lo que no puedes hacer».
    (k) => !a[k] && !["productos", "faq", "handoff", "iaLibre"].includes(k),
  );
  if (off.length > 0) {
    lines.push(
      `LO QUE NO PUEDES HACER: ${off.join(", ")}. Si te lo piden, dilo con honestidad${a.handoff ? " y usa pasar_con_persona" : ""}.`,
    );
  }

  return lines.filter((l): l is string => l !== null).join("\n");
}

function firstName(name: string | null | undefined): string {
  const clean = (name ?? "").trim().replace(/\s+/g, " ");
  if (!clean) return "";
  return clean.split(" ")[0];
}

/* ═══════════════════════════════════════════════════════════════════════
   LLAMADA AL MODELO — fetch directo, como el resto del repo
   (src/lib/integrations/claude.ts: sin SDK, x-api-key).
   ═══════════════════════════════════════════════════════════════════════ */

interface AiBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
}

interface AiTurn {
  blocks: AiBlock[];
  stopReason: string | null;
  inputTokens: number;
  outputTokens: number;
  error: string | null;
}

async function callClaude(args: {
  apiKey: string;
  model: string;
  system: string;
  messages: unknown[];
  tools: ToolDef[];
  /** true = última vuelta: tiene que cerrar con palabras, sin herramientas. */
  mustAnswer: boolean;
  signal: AbortSignal;
}): Promise<AiTurn> {
  const empty: AiTurn = {
    blocks: [],
    stopReason: null,
    inputTokens: 0,
    outputTokens: 0,
    error: null,
  };
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": args.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: args.model,
        max_tokens: MAX_OUTPUT_TOKENS,
        // Razonamiento y esfuerzo según el modelo (ver bot-core.ts).
        ...botModelRequestExtras(args.model, aiThinking()),
        system: args.system,
        messages: args.messages,
        ...(args.tools.length > 0 ? { tools: args.tools } : {}),
        // En la última vuelta las herramientas SIGUEN declaradas (el hilo ya
        // lleva bloques tool_use / tool_result que las nombran) pero se le
        // prohíbe pedir otra: `none` es la forma de decirlo sin quitarlas.
        ...(args.tools.length > 0 && args.mustAnswer ? { tool_choice: { type: "none" } } : {}),
      }),
      signal: args.signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { ...empty, error: `claude_${res.status}: ${body.slice(0, 180)}` };
    }

    const data = await res.json();
    return {
      blocks: Array.isArray(data?.content) ? (data.content as AiBlock[]) : [],
      stopReason: typeof data?.stop_reason === "string" ? data.stop_reason : null,
      inputTokens: Number(data?.usage?.input_tokens) || 0,
      outputTokens: Number(data?.usage?.output_tokens) || 0,
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "fallo de red";
    return { ...empty, error: message };
  }
}

/**
 * Lo que COMO MUCHO puede costar una llamada, en pesos, con la tarifa del
 * dental: la entrada a 2 caracteres por token (a lo prudente: el español ronda
 * 3,5–4 y el JSON 3; contar de más solo reserva de más unos segundos) y TODA la
 * salida permitida, más un centavo (como `costoEstimadoCents` del dental).
 */
export function techoDeLlamadaMxn(model: string, caracteresDeEntrada: number): number {
  const entrada = Math.max(0, Math.ceil((Number(caracteresDeEntrada) || 0) / 2));
  return tarifaRespuestaMxn({ model, entrada, salida: MAX_OUTPUT_TOKENS }) + 0.01;
}

/** ¿Vale la pena reintentar UNA vez? Solo saturación o caída del proveedor. */
function isRetryableAiError(error: string | null): boolean {
  return /^claude_(429|500|502|503|529)\b/.test(error ?? "");
}

/* ═══════════════════════════════════════════════════════════════════════
   EL TURNO
   ═══════════════════════════════════════════════════════════════════════ */

export interface BarberBotTurnInput {
  barbershopId: string;
  phone: string;
  text: string;
  now?: Date;
  /**
   * Límite duro (epoch ms) que impone quien llama. La ingesta del webhook lo
   * usa para que turno + nota de voz quepan en el tiempo de la función.
   */
  deadlineAt?: number;
  /**
   * Quien llama GARANTIZA que este mensaje no ha sido contestado (la ingesta
   * de WhatsApp lo sabe: tomó el turno de la conversación y ningún turno
   * anterior lo vio). Importa cuando el cliente escribe mientras el bot
   * contestaba lo anterior: esa respuesta se guarda DESPUÉS de su mensaje,
   * así que lo último del hilo es nuestro y sin esto se quedaba sin atender.
   */
  unanswered?: boolean;
  /**
   * Lo que el cliente TOCÓ (botón o fila de lista): el id que puso el motor al
   * ofrecérselo y el título. Con él el motor sabe en qué paso va sin guardar
   * nada. Ausente = escribió.
   */
  tapped?: { id: string; title: string } | null;
  /** Nombre del perfil de WhatsApp de quien escribe (viene en el webhook). */
  contactName?: string | null;
  /** Id (fila de barber_messages) del mensaje entrante. */
  inboundId?: string;
  /**
   * Id del mensaje de WhatsApp (wamid): la referencia del cobro de la IA, la
   * misma que usa la nota de voz (saldo-ia mete el concepto en el candado).
   * Sin él se usa `inboundId` (1:1 con el wamid: la ingesta deduplica por él).
   */
  inboundWamid?: string | null;
}

export interface BarberBotTurnResult {
  /** Lo que hay que mandarle al cliente. null = el bot no contesta. */
  reply: string | null;
  /**
   * Opciones para ofrecer con botones o lista junto a `reply`. [] = solo
   * texto. Quien manda (whatsapp.ts) decide botones (≤3) o lista (≤10) y cae
   * a texto si Meta lo rechaza. Con `id` propio, el toque dice qué paso sigue.
   */
  options: MotorChoice[];
  /** Por qué no contestó (o por qué pasó algo raro), para el panel. */
  skipped: BarberBotSkipReason | null;
  effects: BotEffects;
}

const NO_REPLY = (
  skipped: BarberBotSkipReason | null,
  effects?: BotEffects,
): BarberBotTurnResult => ({
  reply: null,
  options: [],
  skipped,
  effects: effects ?? emptyEffects(),
});

function emptyEffects(): BotEffects {
  return {
    booked: [],
    cancelled: [],
    rescheduled: [],
    handoff: false,
    handoffReason: null,
    summary: [],
    flow: null,
  };
}

/** Lo que hizo el motor → los efectos del turno. */
function effectsFromMotor(m: MotorEffects): BotEffects {
  return {
    booked: [...m.booked],
    cancelled: [...m.cancelled],
    rescheduled: [...m.rescheduled],
    handoff: m.handoff,
    handoffReason: m.handoffReason,
    summary: [...m.summary],
    flow: null,
  };
}

/* ── ¿El bot atiende este hilo ahora? ──────────────────────────────── */

interface BotGateState {
  /** Por qué el bot NO atiende este hilo ahora; null = lo atiende. */
  blocked: BarberBotSkipReason | null;
  shop: BotShopRow | null;
  /** Quien paga (la matriz): de ahí salen el plan y el monedero de IA. */
  payer: BotShopRow | null;
  settings: BarberBotSettings;
  todayISO: string;
  /** ¿Está dentro del horario del bot? (fuera de horario NO calla al bot: avisa.) */
  inHours: boolean;
  /** Había una pausa del bot que ya caducó: hay que quitarla. */
  stalePause: boolean;
  /** El teléfono del hilo (10 dígitos): para el tope de IA por número. */
  phone: string;
}

/**
 * Tope de mensajes con IA POR TELÉFONO y por día de la barbería (revisión de
 * seguridad 28-nov-2026, m1). Sin él, un solo número que escribe sin parar
 * —texto o notas de voz, que también se pagan— se acababa en minutos el tope
 * diario de la sede (`aiDailyCapMxn`) y el resto del día ningún cliente tenía
 * IA. Pasado el tope ese hilo pasa a una persona (fallbackToPerson); el motor
 * sin IA (agendar, preguntas frecuentes) le sigue contestando.
 *
 * Se cuentan los mensajes que ESE número mandó hoy (barber_messages INBOUND:
 * texto, botones y notas de voz), incluido el que se está atendiendo, que
 * ingestBarberInbound guarda antes del turno. Es un techo de lo que la IA pudo
 * gastar en ese número: una ráfaga que el turno junta en una sola respuesta
 * cuenta por cada mensaje. Sin tabla nueva y sin SQL.
 */
export const BARBER_BOT_AI_TURNS_PER_PHONE_DAY = 30;

/** Lo que ve la barbería en la bandeja al pausar el hilo por el tope. */
const PHONE_CAP_HANDOFF_REASON = `Este número pasó ${BARBER_BOT_AI_TURNS_PER_PHONE_DAY} mensajes con IA hoy`;

async function phoneAiCapReached(gate: BotGateState): Promise<boolean> {
  const shop = gate.shop;
  if (!shop || !gate.phone || !gate.todayISO) return false;
  try {
    const desde = barberTzLocalToUtc(gate.todayISO, 0, 0, shop.timezone);
    const hoy = await prisma.barberMessage.count({
      where: { barbershopId: shop.id, phone: gate.phone, direction: "INBOUND", createdAt: { gte: desde } },
    });
    return hoy > BARBER_BOT_AI_TURNS_PER_PHONE_DAY;
  } catch (err) {
    // Sin poder contar no se le quita la IA a un cliente: el tope diario de
    // la sede (readSpendMicros, que sí falla cerrado) sigue cuidando el gasto.
    console.warn("[barber/bot] no se pudo contar los mensajes del número:", (err as Error).message);
    return false;
  }
}

/**
 * Turnos de los barberos DE ESTA SEDE: de ahí sale el horario cuando «usar el
 * de la barbería». Solo barberos activos (como el motor de disponibilidad: un
 * barbero dado de baja no abre la barbería).
 */
async function loadSchedule(barbershopId: string): Promise<ShopScheduleRow[]> {
  const rows = await prisma.barberSchedule.findMany({
    where: { barbershopId, isActive: true, barber: { isActive: true } },
    select: { dayOfWeek: true, startMinute: true, endMinute: true },
  });
  return rows;
}

/** ¿La sede está cerrada ENTERA ahora (bloqueo sin barbero: festivo, cierre)? */
async function shopClosedNow(barbershopId: string, now: Date): Promise<boolean> {
  const off = await prisma.barberTimeOff.findFirst({
    where: { barbershopId, barberId: null, startAt: { lte: now }, endAt: { gt: now } },
    select: { id: true },
  });
  return !!off;
}

/**
 * Las puertas del bot, en orden y SIN efectos (no pausa, no contesta, no
 * gasta): ajustes, plan, suscripción, pausa, cupo de mensajes. El horario y
 * la IA YA NO son puertas: fuera de horario y sin IA el bot sigue agendando y
 * contestando preguntas frecuentes. Las usa el turno y también la ingesta,
 * para saber si vale la pena transcribir una nota de voz antes de pagarla.
 */
async function evaluateGate(shopId: string, phone: string, now: Date): Promise<BotGateState> {
  const { settings, storageReady } = await getBarberBotSettings(shopId);
  const state: BotGateState = {
    blocked: null,
    shop: null,
    payer: null,
    settings,
    todayISO: "",
    inHours: true,
    stalePause: false,
    phone,
  };
  const block = (reason: BarberBotSkipReason): BotGateState => ({ ...state, blocked: reason });

  if (!storageReady) return block("storageMissing");
  if (!settings.enabled) return block("disabled");

  const shop = await loadBotShop(shopId);
  if (!shop || !shop.isActive) return block("disabled");
  state.shop = shop;

  // 🔴 EL CANDADO DEL PLAN, EN EL SERVIDOR. La pantalla puede mentir; esto
  // no. El bot es del plan Profesional. Plan y suscripción se leen de la
  // fila que PAGA (la matriz): una sucursal hereda los dos, igual que en
  // gating.ts y en los recordatorios.
  const payer = shop.parentId ? ((await loadBotShop(shop.parentId)) ?? shop) : shop;
  state.payer = payer;
  const plan = await getBarberPlan(payer.plan);
  if (!barberPlanHasFeature(plan, "whatsappBot")) return block("planLocked");
  if (!isBarbershopSubscriptionActive(payer)) return block("subscriptionInactive");

  const parts = getBarberTzParts(now, shop.timezone);
  const todayISO = barberTodayISO(shop.timezone, now);
  state.todayISO = todayISO;
  // «El horario de la barbería» es el de ESTA sede (sus barberos activos), y
  // un día cerrado entero (festivo) también cuenta como fuera de horario.
  const schedule = settings.useShopHours ? await loadSchedule(shopId) : [];
  const closed = settings.useShopHours ? await shopClosedNow(shopId, now) : false;
  state.inHours = !closed && botInHours(settings, schedule, isoWeekday(todayISO), parts.hour * 60 + parts.minute);

  // ¿Este hilo lo atiende una persona? Una pausa que puso el bot caduca
  // sola (botPauseExpired); la de una persona, nunca.
  const pause = await readPause(shopId, phone);
  if (pause) {
    if (!botPauseExpired(pause, now, state.inHours)) return block("paused");
    state.stalePause = true;
  }

  // Cupo de mensajes del plan: si ya no hay, mandar la respuesta fallaría y
  // el cliente vería un silencio idéntico al de un bot roto. El panel lo dice.
  const quota = await getBarberWaQuota(shopId).catch(() => null);
  if (quota && quota.exhausted) return block("quotaExhausted");

  return state;
}

type AiState = "ok" | "iaOff" | "aiUnavailable" | "aiCapReached" | "phoneCapReached" | "sinSaldo";

/**
 * ¿Hay con qué contestar con IA libre? Cuatro cosas, en orden: el interruptor
 * (`iaLibre`), la llave del modelo, el tope diario de la barbería
 * (`aiDailyCapMxn`, protección extra que el dueño ajusta) y el saldo del
 * monedero (`barberIaDisponible`, parte C). Una nota de voz no necesita el
 * interruptor: se transcribe para poder agendar aunque la IA libre esté apagada.
 *
 * `aiCapReached` es SOLO el tope diario; sin saldo (o con el monedero
 * suspendido por DaleControl) es `sinSaldo`.
 */
async function aiState(gate: BotGateState, opts: { voice?: boolean } = {}): Promise<AiState> {
  const shop = gate.shop;
  if (!shop) return "aiUnavailable";
  if (!opts.voice && !gate.settings.abilities.iaLibre) return "iaOff";
  if (!aiApiKey()) return "aiUnavailable";
  // Antes de mirar el gasto: ESTE número ya usó lo suyo de hoy (m1).
  if (await phoneAiCapReached(gate)) return "phoneCapReached";
  const capMicros = Math.max(0, gate.settings.aiDailyCapMxn) * MICROS_PER_MXN;
  const spentMicros = await readSpendMicros(shop.id, gate.todayISO);
  if (capMicros <= 0 || spentMicros >= capMicros) return "aiCapReached";
  try {
    // La SEDE: saldo-ia resuelve la raíz (el monedero) y mide el tope de la sede.
    const d = await barberIaDisponible(shop.id);
    if (!d.ok) return d.motivo === "tope_diario" ? "aiCapReached" : "sinSaldo";
  } catch (err) {
    // Sin saber del monedero no se frena al bot (el tope diario ya lo cuida).
    console.warn("[barber/bot] no se pudo consultar el saldo de IA:", (err as Error).message);
  }
  return "ok";
}

/**
 * ¿El bot atendería AHORA un mensaje de este hilo usando IA (nota de voz)? Sin
 * efectos y sin lanzar. `reason` dice por qué no.
 */
export async function barberBotGate(
  barbershopId: string,
  rawPhone: string,
  now: Date = new Date(),
): Promise<{ open: boolean; reason: BarberBotSkipReason | null }> {
  try {
    const phone = barberWaPhone(rawPhone);
    if (!phone) return { open: false, reason: "error" };
    const gate = await evaluateGate(requireShop(barbershopId), phone, now);
    if (gate.blocked) return { open: false, reason: gate.blocked };
    // Fuera de horario no se transcribe (no se gasta): el cliente recibe el aviso.
    if (!gate.inHours) return { open: false, reason: "offHours" };
    const ai = await aiState(gate, { voice: true });
    // Con voice:true «iaOff» no sale del interruptor (no se mira): solo de un
    // monedero apagado, que para la nota de voz es lo mismo que no tener saldo.
    if (ai !== "ok") return { open: false, reason: ai === "iaOff" ? "sinSaldo" : ai };
    return { open: true, reason: null };
  } catch (err) {
    console.error("[barber/bot] no se pudo evaluar si el bot atiende:", err);
    return { open: false, reason: "error" };
  }
}

/**
 * NOTA DE VOZ que NO se pudo transcribir (sin saldo, sin tope, IA caída, sin
 * transcriptor): el bot NO se calla. Contesta «No pude escuchar tu audio, ¿me
 * lo escribes?» y ofrece el menú (agendar / hablar con una persona). Si el
 * cliente insiste (el último mensaje del bot ya fue ese aviso) o no hay menú
 * que ofrecer, misma salida que `fallbackToPerson`: aviso + pausa + bandeja
 * (con «pasar a una persona» encendido) o el teléfono de la barbería.
 *
 * Solo contesta si el bot atendería este hilo (ajustes, plan, suscripción, sin
 * pausa, con cupo de mensajes); si no, null = como antes (el audio queda en la
 * bandeja). Nunca lanza.
 */
export async function barberBotVoiceFallback(
  barbershopId: string,
  rawPhone: string,
  skipped: BarberBotSkipReason | null = "aiUnavailable",
  now: Date = new Date(),
): Promise<BarberBotTurnResult | null> {
  try {
    const shopId = requireShop(barbershopId);
    const phone = barberWaPhone(rawPhone);
    if (!phone) return null;
    const gate = await evaluateGate(shopId, phone, now);
    if (gate.stalePause) await resumeBarberBotThread({ barbershopId: shopId, phone });
    if (gate.blocked || !gate.shop) return null;
    const abilities = gate.settings.abilities;

    const last = await lastBotMessage(shopId, phone, now);
    const insists = !!last && last.startsWith(BARBER_WA_VOICE_FAILED_REPLY);
    const options: MotorChoice[] = [];
    if (abilities.agendar) options.push({ id: encodeId("nb"), title: "📅 Agendar cita" });
    if (abilities.handoff) options.push({ id: encodeId("hp"), title: "🙋 Con una persona" });

    if (skipped === "phoneCapReached") {
      return await fallbackToPerson(shopId, phone, abilities.handoff, skipped, PHONE_CAP_HANDOFF_REASON);
    }
    if (insists || options.length === 0) {
      return await fallbackToPerson(
        shopId,
        phone,
        abilities.handoff,
        skipped,
        "No se pudo escuchar el audio del cliente",
      );
    }
    return { reply: BARBER_WA_VOICE_FAILED_REPLY, options, skipped, effects: emptyEffects() };
  } catch (err) {
    console.error("[barber/bot] no se pudo contestar la nota de voz sin transcribir:", err);
    return null;
  }
}

/**
 * Cobra la transcripción de una nota de voz: contra el saldo del monedero
 * (`cobrarIaBarber`, concepto «bot_nota_voz») y contra el TOPE DIARIO de IA de
 * la barbería (barber_bot_usage). Nunca lanza.
 */
export async function chargeBarberBotVoice(
  barbershopId: string,
  seconds: number,
  /** El id del mensaje de WhatsApp (wamid): con él, un reintento no cobra dos veces. */
  referencia: string,
): Promise<void> {
  try {
    const shop = await loadBotShop(requireShop(barbershopId));
    if (!shop) return;
    // El tope diario sigue con sus micros (tarifa propia de barber, sin cambio)…
    const micros = botVoiceCostMicros(seconds, usdMxn());
    await addSpend(shop.id, barberTodayISO(shop.timezone), micros, 0);
    // …y el monedero cobra la tarifa del DENTAL (fx 19.5 + fee 8 %).
    await chargeWallet(shop, tarifaNotaVozMxn(seconds), "bot_nota_voz", referencia);
  } catch (err) {
    console.error("[barber/bot] no se pudo registrar el gasto de la nota de voz:", err);
  }
}

/**
 * Descuenta `costoMxn` (tarifa del dental) del monedero. Se pasa la SEDE:
 * saldo-ia resuelve la raíz (las sedes gastan del mismo monedero) y apunta la
 * sede en el cargo para el desglose. Nunca lanza.
 */
async function chargeWallet(
  shop: BotShopRow,
  costoMxn: number,
  concepto: "bot_respuesta" | "bot_nota_voz",
  referencia: string,
): Promise<void> {
  if (!Number.isFinite(costoMxn) || costoMxn <= 0) return;
  try {
    await cobrarIaBarber({
      barbershopId: shop.id,
      costoMxn,
      concepto,
      referencia,
    });
  } catch (err) {
    // La llamada YA se hizo y ya se pagó: no cobrarla es mejor que tumbar la
    // respuesta al cliente. Queda el rastro en el log.
    console.error("[barber/bot] no se pudo cobrar la IA del monedero:", err);
  }
}

/**
 * PUNTO DE ENTRADA. Lo llama ingestBarberInbound (whatsapp.ts) cuando el
 * mensaje no era respuesta a un recordatorio.
 *
 * NUNCA lanza y NUNCA manda nada: devuelve el texto para que la capa de
 * WhatsApp lo mande con su propio camino (cupo, registro y estados
 * incluidos). Si devuelve reply=null, el cliente no recibe nada del bot y
 * el hilo se queda en el Inbox para una persona.
 */
export async function runBarberBotTurn(
  input: BarberBotTurnInput,
): Promise<BarberBotTurnResult> {
  try {
    return await runTurnInner(input);
  } catch (err) {
    console.error("[barber/bot] el turno falló:", err);
    return NO_REPLY("error");
  }
}

/** ¿Ya salió hoy (día de la barbería) este aviso en este hilo? */
async function offHoursNoticeSentToday(
  shopId: string,
  phone: string,
  body: string,
  timezone: string,
  todayISO: string,
): Promise<boolean> {
  try {
    const startOfDay = barberTzLocalToUtc(todayISO, 0, 0, timezone);
    const sent = await prisma.barberMessage.findFirst({
      where: {
        barbershopId: shopId,
        phone,
        direction: "OUTBOUND",
        body,
        status: { not: "FAILED" },
        createdAt: { gte: startOfDay },
      },
      select: { id: true },
    });
    return !!sent;
  } catch {
    // Sin poder comprobarlo, mejor no repetirlo en cada mensaje.
    return true;
  }
}

async function runTurnInner(input: BarberBotTurnInput): Promise<BarberBotTurnResult> {
  const shopId = requireShop(input.barbershopId);
  const phone = barberWaPhone(input.phone);
  const text = (input.text ?? "").trim();
  if (!phone || !text) return NO_REPLY(null);

  const now = input.now ?? new Date();
  // El presupuesto se mide con el reloj real aunque `now` venga inyectado.
  const deadline = Math.min(
    Date.now() + TURN_BUDGET_MS,
    input.deadlineAt ?? Number.POSITIVE_INFINITY,
  );

  // ── 1. Puertas: ajustes, plan, suscripción, pausa, cupo ───────────
  const gate = await evaluateGate(shopId, phone, now);
  if (gate.stalePause) {
    // La pausa del bot ya caducó y nadie tomó la conversación: vuelve.
    await resumeBarberBotThread({ barbershopId: shopId, phone });
  }
  if (gate.blocked || !gate.shop) return NO_REPLY(gate.blocked);

  const shop = gate.shop;
  const settings = gate.settings;
  const todayISO = gate.todayISO;
  const abilities = settings.abilities;
  const tapped = input.tapped ?? null;
  const tappedMotor = !!tapped && isMotorId(tapped.id);

  const handoffTo = async (reason: string): Promise<void> => {
    await pauseBarberBotThread({ barbershopId: shopId, phone, reason, by: "bot" });
  };
  const withoutHandoffReply = (): string =>
    `${MOTOR_TEXT.noHandoff}${shop.phone ? ` Su teléfono: ${shop.phone}.` : ""}`;

  // ── 2. «Quiero hablar con una persona» — antes de gastar un peso ──
  if (!tappedMotor && asksForHuman(text)) {
    if (!abilities.handoff) {
      return { reply: withoutHandoffReply(), options: [], skipped: null, effects: emptyEffects() };
    }
    await handoffTo("El cliente pidió hablar con una persona");
    const effects = emptyEffects();
    effects.handoff = true;
    effects.handoffReason = "El cliente pidió hablar con una persona";
    return { reply: MOTOR_TEXT.handoff, options: [], skipped: "handoff", effects };
  }

  // ── 3. Contexto ───────────────────────────────────────────────────
  const [services, barbers, client, hoursText, store] = await Promise.all([
    loadServices(shopId),
    loadBarbers(shopId),
    loadClientInfo(shopId, phone),
    abilities.horarios ? loadShopHours(shopId) : Promise.resolve(""),
    // La tienda solo si el interruptor está encendido (y viene de caché).
    abilities.productos ? loadBotStore(shop) : Promise.resolve(null),
  ]);

  const motorInput: MotorInput = {
    shop: {
      id: shop.id,
      name: shop.name,
      slug: shop.slug,
      phone: shop.phone,
      address: shop.address,
      city: shop.city,
      state: shop.state,
      timezone: shop.timezone,
      locale: shop.locale,
    },
    phone,
    text,
    tapped,
    settings,
    services,
    barbers,
    client: { id: client.id, name: client.name },
    contactName: input.contactName ?? null,
    now,
    todayISO,
    hoursText,
    lastBotText: await lastBotMessage(shopId, phone, now),
  };

  // ── 4. El motor sin IA: cita a medias, FAQ, agenda, info (gratis) ─
  const motor = await runMotor(motorInput);
  if (motor) return await motorResult(shopId, phone, motor);

  // ── 5. Fuera de horario: el aviso, una vez por chat y día (gratis) ─
  if (!gate.inHours) {
    const notice = settings.offHoursMessage.trim() || defaultOffHoursReply(abilities.agendar);
    if (!(await offHoursNoticeSentToday(shopId, phone, notice, shop.timezone, todayISO))) {
      return { reply: notice, options: [], skipped: "offHours", effects: emptyEffects() };
    }
    // Ya salió hoy: se sigue como de día (IA libre o paso a una persona).
  }

  // ── 6. IA libre (gasta saldo) — solo si hay con qué ───────────────
  const ai = await aiState(gate);
  const apiKey = aiApiKey();
  if (ai !== "ok" || !apiKey) {
    // Sin saldo, sin llave, sin tope o con la IA libre apagada el bot NO se
    // calla: agenda y FAQ ya contestaron arriba; lo demás pasa a una persona.
    const skipped: BarberBotSkipReason | null =
      ai === "aiCapReached" || ai === "sinSaldo" || ai === "phoneCapReached"
        ? ai
        : ai === "aiUnavailable" || !apiKey
          ? "aiUnavailable"
          : null;
    return await fallbackToPerson(
      shopId,
      phone,
      abilities.handoff,
      skipped,
      ai === "phoneCapReached" ? PHONE_CAP_HANDOFF_REASON : "No tengo con qué contestar eso",
    );
  }
  const model = aiModel();

  const ctx: ToolCtx = {
    shop,
    phone,
    services,
    barbers,
    client,
    settings,
    now,
    effects: emptyEffects(),
    hoursText,
    store,
  };

  const history = await loadHistory(shopId, phone);
  // Sin nada del cliente, o con el equipo como último en hablar, no hay
  // pregunta que contestar (y la API exige que el último turno sea suyo).
  if (history.length > 0 && history[history.length - 1].role !== "user" && input.unanswered) {
    // Escribió mientras se le contestaba lo anterior: su mensaje va al final,
    // que es donde lo leyó el cliente (después de nuestra respuesta).
    history.push({ role: "user", content: text });
  }
  if (history.length === 0 || history[history.length - 1].role !== "user") {
    return NO_REPLY(null);
  }

  // ── 7. La conversación con el modelo ──────────────────────────────
  const tools = toolDefs(settings, ctx.store !== null);
  const system = buildSystemPrompt(ctx);
  const messages: unknown[] = [...history];

  let costMicros = 0;
  let walletMxn = 0;
  let reply: string | null = null;
  let aiFailed = false;

  // RESERVA ANTES DE CADA LLAMADA (la «H6» del dental, reserva-core.ts): con
  // la fila del monedero bloqueada se aparta el TECHO de la llamada (entrada a
  // 2 caracteres por token, de más, y toda la salida permitida). Si no
  // alcanza no se llama: 20 mensajes a la vez con saldo para 2 → 2 por IA y el
  // resto a una persona. Las reservas NO se apilan: antes de pedir la de la
  // ronda siguiente se suelta la de la anterior, y la nueva cubre el techo de la
  // llamada MÁS lo ya gastado en las rondas previas (que todavía no se cobra:
  // el cobro es uno solo, al final). La última se suelta en el finally, DESPUÉS
  // de cobrar (antes dejaría un hueco en que no cuenta nada). Sin el SQL la
  // reserva es vacía.
  const reservas: ReservaIaBarber[] = [];
  let sinSaldo = false;
  const reservar = async (): Promise<boolean> => {
    // Ya se sumó el costo de la ronda anterior (walletMxn): su reserva sobra.
    for (const previa of reservas.splice(0)) await liberarReservaIaBarber(previa);
    const caracteres = system.length + JSON.stringify(messages).length + JSON.stringify(tools).length;
    const reserva = await reservarIaBarber({
      barbershopId: shop.id,
      costoEstimadoMxn: techoDeLlamadaMxn(model, caracteres) + walletMxn,
      concepto: "bot_respuesta",
    });
    if (!reserva) {
      sinSaldo = true;
      return false;
    }
    reservas.push(reserva);
    return true;
  };

  const ask = async (mustAnswer: boolean): Promise<AiTurn> => {
    const left = deadline - Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(AI_CALL_TIMEOUT_MS, left));
    try {
      return await callClaude({
        apiKey,
        model,
        system,
        messages,
        tools,
        mustAnswer,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      if (deadline - Date.now() <= 1500) break;
      // Sin reserva no hay llamada. (El reintento de abajo usa la misma: una
      // llamada que falla no trae tokens y no se cobra.)
      if (!(await reservar())) break;

      // En la última vuelta el modelo tiene que cerrar con palabras, no pedir
      // otra consulta que ya no cabe.
      const mustAnswer = round === MAX_TOOL_ROUNDS;
      let turn = await ask(mustAnswer);
      if (turn.error && isRetryableAiError(turn.error) && deadline - Date.now() > 5000) {
        // Saturación o caída momentánea del proveedor: UN reintento.
        await new Promise((resolve) => setTimeout(resolve, 700));
        turn = await ask(mustAnswer);
      }

      // Tope diario: micros con la tarifa propia de barber (sin cambio).
      costMicros += botTurnCostMicros({
        model,
        inputTokens: turn.inputTokens,
        outputTokens: turn.outputTokens,
        usdMxn: usdMxn(),
      });
      // Monedero: la tarifa del dental, llamada por llamada.
      walletMxn += tarifaRespuestaMxn({ model, entrada: turn.inputTokens, salida: turn.outputTokens });

      if (turn.error) {
        console.error(`[barber/bot] Claude no respondió (${shopId}):`, turn.error);
        aiFailed = true;
        break;
      }

      const textOut = turn.blocks
        .filter((b) => b.type === "text")
        .map((b) => (b.text ?? "").trim())
        .filter(Boolean)
        .join("\n")
        .trim();

      const toolUses = turn.blocks.filter((b) => b.type === "tool_use");

      if (toolUses.length === 0 || turn.stopReason !== "tool_use") {
        reply = textOut || null;
        break;
      }

      // El bloque del asistente vuelve TAL CUAL (con sus tool_use y, si los
      // hay, sus bloques de razonamiento) o la API rechaza el tool_result.
      messages.push({ role: "assistant", content: turn.blocks });

      const results: unknown[] = [];
      for (const use of toolUses) {
        const outcome = await runTool(ctx, use.name ?? "", (use.input ?? {}) as Record<string, unknown>);
        results.push({
          type: "tool_result",
          tool_use_id: use.id,
          content: JSON.stringify(outcome),
        });
      }
      // TODOS los tool_result en UN SOLO mensaje de usuario.
      messages.push({ role: "user", content: results });

      // iniciar_flujo CEDE el turno al motor: no se gasta otra llamada.
      if (ctx.effects.flow) break;
    }

    // ── 8. Cobrar el gasto: tope diario de hoy + saldo del monedero ───
    if (costMicros > 0) await addSpend(shopId, todayISO, costMicros);
    if (walletMxn > 0) {
      // Centavos enteros: la suma de flotantes no debe dejar 0.30000000000000004.
      const costo = Math.round(walletMxn * 100) / 100;
      await chargeWallet(shop, costo, "bot_respuesta", input.inboundWamid || input.inboundId || "");
    }
  } finally {
    for (const reserva of reservas) await liberarReservaIaBarber(reserva);
  }

  // El modelo detectó que quiere cita (o moverla, o cancelarla): lo demás
  // lo hace el motor, con botones y huecos reales.
  if (ctx.effects.flow) {
    const flowOut = await runMotorFlow(motorInput, ctx.effects.flow);
    if (flowOut) return await motorResult(shopId, phone, flowOut);
  }

  if (ctx.effects.handoff) {
    await handoffTo(ctx.effects.handoffReason || "El bot pasó la conversación");
  }

  if (!reply) {
    // Sin respuesta utilizable, el cliente NO se queda atrapado: se le dice
    // la verdad y el hilo pasa a una persona.
    return await fallbackToPerson(
      shopId,
      phone,
      abilities.handoff,
      sinSaldo ? "sinSaldo" : aiFailed ? "aiUnavailable" : "handoff",
      sinSaldo
        ? "Se acabó el Saldo IA"
        : aiFailed
          ? "El bot no pudo responder"
          : "El bot no supo qué contestar",
      ctx.effects,
    );
  }

  return {
    reply: reply.length > MAX_REPLY_CHARS ? `${reply.slice(0, MAX_REPLY_CHARS - 1)}…` : reply,
    options: [],
    skipped: ctx.effects.handoff ? "handoff" : null,
    effects: ctx.effects,
  };
}

/** Lo último que el bot le mandó a este cliente en la última hora (o null). */
async function lastBotMessage(shopId: string, phone: string, now: Date): Promise<string | null> {
  try {
    const row = await prisma.barberMessage.findFirst({
      where: {
        barbershopId: shopId,
        phone,
        direction: "OUTBOUND",
        status: { in: ["SENT", "DELIVERED", "READ"] },
        createdAt: { gte: new Date(now.getTime() - 60 * 60_000) },
      },
      orderBy: { createdAt: "desc" },
      select: { body: true },
    });
    return row?.body ?? null;
  } catch {
    return null;
  }
}

/** La respuesta del motor, con la pausa si pidió pasar a una persona. */
async function motorResult(shopId: string, phone: string, m: MotorOutput): Promise<BarberBotTurnResult> {
  if (m.effects.handoff) {
    await pauseBarberBotThread({
      barbershopId: shopId,
      phone,
      reason: m.effects.handoffReason || "El bot pasó la conversación",
      by: "bot",
    });
  }
  return {
    reply: m.reply,
    options: m.options,
    skipped: m.effects.handoff ? "handoff" : null,
    effects: effectsFromMotor(m.effects),
  };
}

/**
 * Nada sirvió (sin IA, sin saldo, el modelo falló o no supo): con «pasar a una
 * persona» encendido se avisa, se deja el hilo en la bandeja y el bot se
 * aparta; apagado, se dice la verdad y el bot sigue en el hilo.
 */
async function fallbackToPerson(
  shopId: string,
  phone: string,
  canHandoff: boolean,
  skipped: BarberBotSkipReason | null,
  reason: string,
  effects: BotEffects = emptyEffects(),
): Promise<BarberBotTurnResult> {
  if (!canHandoff) {
    const shop = await loadBotShop(shopId);
    return {
      reply: `${MOTOR_TEXT.noHandoff}${shop?.phone ? ` Su teléfono: ${shop.phone}.` : ""}`,
      options: [],
      skipped,
      effects,
    };
  }
  await pauseBarberBotThread({ barbershopId: shopId, phone, reason, by: "bot" });
  return {
    reply: MOTOR_TEXT.handoffAuto,
    options: [],
    skipped: skipped ?? "handoff",
    effects: { ...effects, handoff: true, handoffReason: reason },
  };
}

/**
 * El hilo tal como lo verá el modelo.
 *
 * Se lee de BarberMessage (el Inbox real), así que el bot ve TAMBIÉN lo que
 * contestó una persona a mano: si el mostrador ya dijo algo, el bot no lo
 * contradice. El mensaje que dispara este turno ya está guardado por
 * ingestBarberInbound, así que la lista termina en él.
 *
 * Solo entra lo que el cliente de verdad LEYÓ: un saliente que Meta rechazó
 * (FAILED) o que sigue en cola (PENDING — el recordatorio de mañana) no es
 * algo que "dijimos", y metérselo al modelo como propio lo confunde.
 */
async function loadHistory(
  barbershopId: string,
  phone: string,
): Promise<{ role: string; content: string }[]> {
  const rows = await prisma.barberMessage.findMany({
    where: { barbershopId, phone },
    orderBy: { createdAt: "desc" },
    take: MAX_HISTORY,
    select: { direction: true, body: true, status: true },
  });

  const ordered = rows.reverse();
  const out: { role: string; content: string }[] = [];
  for (const r of ordered) {
    const body = (r.body ?? "").trim();
    if (!body) continue;
    if (r.direction === "OUTBOUND" && (r.status === "FAILED" || r.status === "PENDING")) continue;
    const role = r.direction === "INBOUND" ? "user" : "assistant";
    const last = out[out.length - 1];
    // Turnos consecutivos del mismo lado se funden: la API pide alternancia.
    if (last && last.role === role) last.content += `\n${body}`;
    else out.push({ role, content: body });
  }
  // El primero tiene que ser del cliente.
  while (out.length > 0 && out[0].role === "assistant") out.shift();
  return out;
}

/* ═══════════════════════════════════════════════════════════════════════
   LO QUE VE EL PANEL
   ═══════════════════════════════════════════════════════════════════════ */

/**
 * El historial de lo que agendó el bot. No hace falta marcar los mensajes:
 * una cita del bot es una BarberAppointment con source = WHATSAPP, y eso ya
 * lo escribe la propia creación.
 */
export async function listBarberBotBookings(
  barbershopId: string,
  limit = 30,
): Promise<BarberBotBooking[]> {
  const shopId = requireShop(barbershopId);
  const rows = await prisma.barberAppointment.findMany({
    where: { barbershopId: shopId, source: "WHATSAPP" },
    orderBy: { createdAt: "desc" },
    take: Math.min(100, Math.max(1, limit)),
    select: {
      id: true,
      startAt: true,
      status: true,
      clientName: true,
      clientPhone: true,
      createdAt: true,
      barber: { select: { name: true, nickname: true } },
      services: {
        select: { priceAtBooking: true, service: { select: { name: true } } },
      },
    },
  });

  return rows.map((r) => ({
    id: r.id,
    reference: shortReference(r.id),
    startAt: r.startAt.toISOString(),
    status: r.status,
    clientName: r.clientName,
    clientPhone: r.clientPhone,
    barberName: r.barber ? r.barber.nickname || r.barber.name : null,
    services: r.services.map((s) => s.service?.name ?? "").filter(Boolean),
    total: sumMoneyBy(r.services, (s) => s.priceAtBooking ?? 0),
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function getBarberBotPanelState(
  barbershopId: string,
  timezone: string,
): Promise<BarberBotPanelState> {
  const shopId = requireShop(barbershopId);
  const { settings, storageReady } = await getBarberBotSettings(shopId);

  const [spend, quota, pauses, bookings] = await Promise.all([
    getBarberBotSpend(shopId, timezone, settings.aiDailyCapMxn),
    getBarberWaQuota(shopId).catch(() => ({ used: 0, limit: 0 })),
    listBarberBotPauses(shopId),
    listBarberBotBookings(shopId).catch(() => []),
  ]);

  return {
    settings,
    storageReady,
    aiConfigured: aiApiKey() !== null,
    aiModel: aiModel(),
    spend,
    quota: {
      used: quota.used,
      limit: quota.limit,
      tight: quotaIsTight(quota.used, quota.limit),
    },
    pauses,
    bookings,
  };
}

/** ¿Esta barbería puede siquiera tener bot? Punto único del gate. */
export async function barbershopCanUseBot(barbershopId: string): Promise<boolean> {
  const shop = await loadBotShop(requireShop(barbershopId));
  if (!shop || !shop.isActive) return false;
  // El plan es el de quien paga: una sucursal hereda el de su matriz.
  const payer = shop.parentId ? ((await loadBotShop(shop.parentId)) ?? shop) : shop;
  const plan = await getBarberPlan(payer.plan);
  return barberPlanHasFeature(plan, "whatsappBot");
}
