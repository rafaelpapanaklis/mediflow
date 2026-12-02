import "server-only";
import { prisma } from "@/lib/prisma";
import { BARBER_WA_TEMPLATES } from "@/lib/barber/whatsapp-core";
import {
  barberWaTemplateScope,
  platformBarberWaCredentials,
  platformSenderEnabled,
  provisionBarberTemplates,
  provisionBarberTemplatesWith,
  type BarberProvisionResult,
} from "@/lib/barber/whatsapp";
import { explainBarberTemplateFailure, isBarberTemplateAccountLimit, type BarberTemplateFailureKey } from "@/lib/barber/wa-plantillas-core";
import {
  BARBER_WA_AUTO_CRON_BUDGET_MS,
  BARBER_WA_AUTO_CRON_MAX_SHOPS,
  BARBER_WA_AUTO_THROTTLE_MS,
  BARBER_WA_PLATFORM_SCOPE,
  barberTemplateAlerts,
  optionalKindsWanted,
  orderShopsForCron,
  type BarberAutoMessagesOn,
  type BarberTemplateAlert,
} from "@/lib/barber/wa-plantillas-auto-core";
import {
  claimPlantillasRun,
  finishPlantillasRun,
  plantillasEstadoReady,
  readPlantillasEstado,
  readPlantillasEstados,
  type PlantillasEstado,
} from "@/lib/barber/wa-plantillas-estado";

/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — ALTA AUTOMÁTICA de plantillas (servidor).

   Tres puertas, una sola regla (runForScope):
     · el CRON diario (/api/barber/whatsapp/plantillas/cron, de madrugada en
       México): cada barbería con número propio (OWN_WABA) y, con
       BARBER_WA_PLATFORM_SENDER=1, la WABA de la plataforma UNA vez;
     · la PANTALLA WhatsApp: al abrirla, si toca (1 vez por hora por WABA);
     · un envío que falla con #132001 deja la plantilla ANOTADA (whatsapp.ts →
       markPlantillasMissing) y la siguiente pasada la incluye.

   Qué se da de alta: las del catálogo que no son opcionales, y de las de
   promoción solo las que la barbería ya pidió (optionalKindsWanted).

   IDEMPOTENTE: provisionBarberTemplates* lee primero lo que Meta ya tiene y
   solo pide lo que falta; «ya existe» no es error. Con la lista de Meta caída
   NO se pide nada (stopIfListFails). La pasada se RECLAMA en la base
   (claimPlantillasRun): dos pasadas a la vez sobre la misma WABA no llaman a
   Meta dos veces.
   ═══════════════════════════════════════════════════════════════════════ */

export type AutoSource = "cron" | "screen";

export interface AutoRunSummary {
  scope: string;
  /** false = no se llamó a Meta (y `skipped` dice por qué). */
  ran: boolean;
  skipped?: "throttled" | "noTable" | "notConnected" | "platform" | "inactive" | "notFound";
  ok?: boolean;
  reason?: string | null;
  created: string[];
  /** Con lo que dijo Meta (código, subcódigo, texto): queda en lastResult. */
  failed: AutoRunFailure[];
  /**
   * Las que Meta todavía no habilita en esa cuenta (código de acceso). No son
   * fallidas: ni cuentan en el cron ni se arreglan reconectando.
   */
  limited: AutoRunFailure[];
  partial?: boolean;
}

export interface AutoRunFailure {
  name: string;
  key: BarberTemplateFailureKey;
  code: number | null;
  subcode: number | null;
  /** Lo que dijo Meta (sale solo de sus campos de error: nunca el token). */
  meta: string;
}

/** Sin llamar a Meta. */
function skippedRun(scope: string, skipped: NonNullable<AutoRunSummary["skipped"]>): AutoRunSummary {
  return { scope, ran: false, skipped, created: [], failed: [], limited: [] };
}

function summarize(scope: string, r: BarberProvisionResult): AutoRunSummary {
  const all = r.failed.map((f): AutoRunFailure => {
    const ex = explainBarberTemplateFailure(f);
    return { name: f.name, key: ex.key, code: f.code ?? null, subcode: f.subcode ?? null, meta: (ex.raw || f.error).slice(0, 400) };
  });
  return {
    scope,
    ran: true,
    ok: r.ok,
    reason: r.reason ?? null,
    created: r.created,
    failed: all.filter((f) => !isBarberTemplateAccountLimit(f.key)),
    limited: all.filter((f) => isBarberTemplateAccountLimit(f.key)),
    ...(r.partial ? { partial: true } : {}),
  };
}

/** Los automáticos encendidos de la barbería. null si no se pudo leer. */
async function autoMessagesOn(barbershopId: string): Promise<BarberAutoMessagesOn | null> {
  try {
    const auto = await import("@/lib/barber/automaticos");
    const { settings } = await auto.readAutoMessages(barbershopId);
    return {
      review: settings.review.enabled === true,
      rebook: settings.rebook.enabled === true,
      birthday: settings.birthday.enabled === true,
    };
  } catch {
    return null;
  }
}

/**
 * Las anotadas que esta pasada ya atendió: todas, salvo que se cortara por
 * tiempo (entonces solo las que quedaron pedidas o ya estaban). Una que Meta
 * vuelve a rechazar se desanota igual: NO se reintenta en bucle; si sigue
 * haciendo falta, el siguiente #132001 la vuelve a anotar.
 */
function handledMarks(estado: PlantillasEstado, r: BarberProvisionResult): string[] {
  // Sin lista de Meta (o sin credenciales) no se atendió nada: quedan anotadas.
  if (!r.ok || !r.templates) return [];
  const marked = Object.keys(estado.missing);
  if (!r.partial) return marked;
  const present = new Set((r.templates ?? []).filter((t) => t.status !== "MISSING").map((t) => t.name));
  return marked.filter((n) => present.has(n) || r.created.includes(n));
}

/**
 * UNA pasada sobre la WABA de una barbería. Nunca lanza.
 *
 * `source: "screen"` solo corre si hay dónde anotar la pasada (sin el SQL no
 * hay tope por hora, y no se le pregunta a Meta en cada visita) y nunca sobre
 * la WABA de la plataforma (esa la atiende el cron).
 */
export async function runBarberTemplateAutoForShop(
  barbershopId: string,
  opts: { source: AutoSource; now?: Date; throttleMs?: number; deadline?: number },
): Promise<AutoRunSummary> {
  if (!barbershopId) return skippedRun("", "notFound");
  try {
    const shop = await prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { id: true, isActive: true, whatsappSenderMode: true, wabaId: true, phoneNumberId: true, whatsappToken: true },
    });
    if (!shop) return skippedRun(barbershopId, "notFound");
    const scope = barberWaTemplateScope(shop);
    if (!shop.isActive) return skippedRun(scope, "inactive");
    if (scope === BARBER_WA_PLATFORM_SCOPE) return skippedRun(scope, "platform");
    if (!shop.wabaId || !shop.phoneNumberId || !shop.whatsappToken) return skippedRun(scope, "notConnected");

    const claim = await claimPlantillasRun(scope, { now: opts.now, throttleMs: opts.throttleMs });
    if (claim === "throttled") return skippedRun(scope, "throttled");
    if (claim === "noTable" && opts.source === "screen") return skippedRun(scope, "noTable");

    const estado = await readPlantillasEstado(scope);
    const optionalKinds = optionalKindsWanted({
      catalog: BARBER_WA_TEMPLATES,
      marketingWanted: estado.marketingWanted,
      autoOn: await autoMessagesOn(shop.id),
      missing: Object.keys(estado.missing),
    });
    const r = await provisionBarberTemplates(shop.id, { optionalKinds, stopIfListFails: true, deadline: opts.deadline });
    const summary = summarize(scope, r);
    // provisionBarberTemplates ya guardó los estados que dijo Meta.
    await finishPlantillasRun(scope, { now: opts.now, statuses: null, handled: handledMarks(estado, r), result: { source: opts.source, ...summary } });
    return summary;
  } catch (e) {
    console.error(`[barber/wa-plantillas] pasada de ${barbershopId} falló:`, (e as Error)?.message ?? e);
    return { scope: barbershopId, ran: true, ok: false, reason: "error", created: [], failed: [], limited: [] };
  }
}

/** La pasada sobre la WABA de la PLATAFORMA (solo el cron). Nunca lanza. */
export async function runBarberTemplateAutoForPlatform(
  opts: { now?: Date; throttleMs?: number; deadline?: number } = {},
): Promise<AutoRunSummary | null> {
  if (!platformSenderEnabled()) return null;
  const scope = BARBER_WA_PLATFORM_SCOPE;
  try {
    const creds = platformBarberWaCredentials();
    if (!creds) return skippedRun(scope, "notConnected");
    const claim = await claimPlantillasRun(scope, { now: opts.now, throttleMs: opts.throttleMs });
    if (claim === "throttled") return skippedRun(scope, "throttled");
    const estado = await readPlantillasEstado(scope);
    const optionalKinds = optionalKindsWanted({
      catalog: BARBER_WA_TEMPLATES,
      marketingWanted: estado.marketingWanted,
      autoOn: null,
      missing: Object.keys(estado.missing),
    });
    const r = await provisionBarberTemplatesWith(creds, { optionalKinds, stopIfListFails: true, deadline: opts.deadline });
    const summary = summarize(scope, r);
    await finishPlantillasRun(scope, {
      now: opts.now,
      statuses: r.templates ?? null,
      handled: handledMarks(estado, r),
      result: { source: "cron", ...summary },
    });
    return summary;
  } catch (e) {
    console.error("[barber/wa-plantillas] pasada de la plataforma falló:", (e as Error)?.message ?? e);
    return { scope, ran: true, ok: false, reason: "error", created: [], failed: [], limited: [] };
  }
}

export interface AutoCronResult {
  /** Barberías con número propio conectado. */
  candidates: number;
  /** Las que esta corrida alcanzó a ver (tope + tiempo). */
  visited: number;
  /** Las que de verdad llamaron a Meta. */
  ran: number;
  created: number;
  failed: number;
  partial: boolean;
  storageReady: boolean;
  platform: AutoRunSummary | null;
  shops: AutoRunSummary[];
}

/**
 * La corrida del cron. Tope de barberías (BARBER_WA_AUTO_CRON_MAX_SHOPS) y de
 * tiempo; primero las anotadas por #132001 y las de pasada más vieja.
 * Nunca lanza por una barbería: una que falla no frena a las demás.
 */
export async function runBarberTemplateAutoCron(
  opts: { now?: Date; budgetMs?: number; maxShops?: number; throttleMs?: number } = {},
): Promise<AutoCronResult> {
  const started = Date.now();
  const deadline = started + (opts.budgetMs ?? BARBER_WA_AUTO_CRON_BUDGET_MS);
  const maxShops = opts.maxShops ?? BARBER_WA_AUTO_CRON_MAX_SHOPS;
  const throttleMs = opts.throttleMs ?? BARBER_WA_AUTO_THROTTLE_MS;

  const found = await prisma.barbershop.findMany({
    where: {
      isActive: true,
      whatsappSenderMode: "OWN_WABA",
      wabaId: { not: null },
      phoneNumberId: { not: null },
      whatsappToken: { not: null },
    },
    select: { id: true },
    orderBy: { id: "asc" },
    take: 500,
  });
  const estados = await readPlantillasEstados(found.map((s) => s.id));
  const ordered = orderShopsForCron(
    found.map((s) => {
      const e = estados.get(s.id);
      return { id: s.id, lastRunAt: e?.lastRunAt ?? null, missingCount: e ? Object.keys(e.missing).length : 0 };
    }),
  ).slice(0, maxShops);

  const shops: AutoRunSummary[] = [];
  let partial = found.length > ordered.length;
  for (const s of ordered) {
    if (Date.now() >= deadline) {
      partial = true;
      break;
    }
    const r = await runBarberTemplateAutoForShop(s.id, { source: "cron", now: opts.now, throttleMs, deadline });
    if (r.partial) partial = true;
    shops.push(r);
  }

  const platform =
    Date.now() < deadline ? await runBarberTemplateAutoForPlatform({ now: opts.now, throttleMs, deadline }) : null;
  if (platform?.partial) partial = true;

  const all = [...shops, ...(platform ? [platform] : [])];
  return {
    candidates: found.length,
    visited: shops.length,
    ran: all.filter((r) => r.ran).length,
    created: all.reduce((n, r) => n + r.created.length, 0),
    failed: all.reduce((n, r) => n + r.failed.length, 0),
    partial,
    storageReady: await plantillasEstadoReady(),
    platform,
    shops,
  };
}

/* ───────────────────────────── el aviso ─────────────────────────────── */

/**
 * Los avisos de UNA barbería, desde lo último que se vio en Meta (sin
 * llamarle). Solo las de número propio: las de la plataforma son de
 * DaleControl y la barbería no puede hacer nada con ellas. Nunca lanza.
 */
export async function loadBarberTemplateAlerts(barbershopId: string): Promise<{
  alerts: BarberTemplateAlert[];
  storageReady: boolean;
}> {
  if (!barbershopId) return { alerts: [], storageReady: false };
  try {
    if (!(await plantillasEstadoReady())) return { alerts: [], storageReady: false };
    const shop = await prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { id: true, whatsappSenderMode: true, wabaId: true, whatsappToken: true },
    });
    if (!shop || !shop.wabaId || !shop.whatsappToken) return { alerts: [], storageReady: true };
    const scope = barberWaTemplateScope(shop);
    if (scope === BARBER_WA_PLATFORM_SCOPE) return { alerts: [], storageReady: true };
    const estado = await readPlantillasEstado(scope);
    return {
      alerts: barberTemplateAlerts({ catalog: BARBER_WA_TEMPLATES, statuses: estado.statuses, dismissed: estado.dismissed }),
      storageReady: true,
    };
  } catch (e) {
    console.warn(`[barber/wa-plantillas] avisos de ${barbershopId}:`, (e as Error)?.message ?? e);
    return { alerts: [], storageReady: false };
  }
}
