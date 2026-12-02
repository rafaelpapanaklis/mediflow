/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — ALTA AUTOMÁTICA de las plantillas de WhatsApp y
   AVISO cuando Meta rechaza, pausa o desactiva una. PURO (sin red ni base),
   client-safe. El servidor está en wa-plantillas-auto.ts y el estado
   guardado en wa-plantillas-estado.ts.

   Pruebas: src/lib/barber/__tests__/wa-plantillas-auto.test.ts (puras) y
   wa-plantillas-auto-integration.test.ts (Postgres real + Meta simulado).

   Por qué existe (29-nov-2026): las plantillas solo se daban de alta al
   conectar el número o con el botón de la pantalla. En la barbería de prueba
   el código de «Mi cuenta» falló con #132001 («Template name does not exist
   in the translation»): dc_barber_codigo_acceso nunca entró a su WABA, y
   nadie se enteró hasta que un cliente no pudo entrar.
   ═══════════════════════════════════════════════════════════════════════ */

import { barberWaTemplate, isBarberWaTemplateRetired, type BarberWaKind, type BarberWaTemplate } from "@/lib/barber/whatsapp-core";
import { barberTemplateRejectionKey } from "@/lib/barber/wa-plantillas-core";

/**
 * Cada cuánto, como mucho, se le pregunta a Meta por una misma WABA fuera de
 * la pasada diaria (al abrir la pantalla WhatsApp). Decisión conservadora:
 * una vez por hora. Cambiarla aquí basta.
 */
export const BARBER_WA_AUTO_THROTTLE_MS = 60 * 60 * 1000;

/** Tope de barberías por corrida del cron (las que no quepan, mañana primero). */
export const BARBER_WA_AUTO_CRON_MAX_SHOPS = 40;

/**
 * Presupuesto de tiempo del cron. Cada barbería son ~1 GET + un POST por
 * plantilla faltante (20 s de tope cada uno): con 240 s se corta muy por
 * debajo de los 300 s de maxDuration.
 */
export const BARBER_WA_AUTO_CRON_BUDGET_MS = 240_000;

/** El «dueño» del estado de las plantillas de la WABA de la plataforma. */
export const BARBER_WA_PLATFORM_SCOPE = "platform";

/**
 * Estados con los que una plantilla deja de funcionar y la barbería tiene que
 * enterarse. (REJECTED = Meta no la aprobó; PAUSED = Meta la pausó por quejas
 * o mala calidad; DISABLED = Meta la apagó.)
 */
export const BARBER_WA_ALERT_STATUSES = ["REJECTED", "PAUSED", "DISABLED"] as const;
export type BarberWaAlertStatus = (typeof BARBER_WA_ALERT_STATUSES)[number];

export function isBarberWaAlertStatus(status: unknown): status is BarberWaAlertStatus {
  return (BARBER_WA_ALERT_STATUSES as readonly string[]).includes(String(status ?? "").toUpperCase());
}

/** Los automáticos que la barbería tiene encendidos (casillas de Automáticos). */
export interface BarberAutoMessagesOn {
  review: boolean;
  rebook: boolean;
  birthday: boolean;
}

/**
 * Qué plantillas OPCIONALES (las de promoción) entran al alta automática.
 *
 * DECISIÓN CONSERVADORA (para Rafael): una de promoción se da de alta sola
 * SOLO si la barbería ya la pidió:
 *   · marcó alguna vez «Incluir también las de promoción» al pulsar «Dar de
 *     alta las que falten» (`marketingWanted`) → todas las de promoción;
 *   · tiene ENCENDIDO el automático que la usa (reseña en Google → autoReview,
 *     «Ya te toca» → autoRebook, cumpleaños → birthday) → esa;
 *   · un envío suyo falló con #132001 (`missing`) → esa: la está usando.
 * Que Meta ya tenga OTRA de promoción no cuenta: no es pedir ésta.
 */
export function optionalKindsWanted(args: {
  catalog: readonly Pick<BarberWaTemplate, "kind" | "name" | "optional">[];
  marketingWanted: boolean;
  autoOn: BarberAutoMessagesOn | null;
  missing: readonly string[];
}): BarberWaKind[] {
  const out = new Set<BarberWaKind>();
  for (const tpl of args.catalog) {
    if (!tpl.optional) continue;
    if (args.marketingWanted) out.add(tpl.kind);
    if (args.missing.includes(tpl.name)) out.add(tpl.kind);
    if (args.autoOn?.review && tpl.kind === "autoReview") out.add(tpl.kind);
    if (args.autoOn?.rebook && tpl.kind === "autoRebook") out.add(tpl.kind);
    if (args.autoOn?.birthday && tpl.kind === "birthday") out.add(tpl.kind);
  }
  return [...out];
}

/**
 * ¿Le toca una pasada a esta WABA? Nunca antes de `throttleMs` desde la
 * última. (El candado real está en la base: este cálculo solo decide si vale
 * la pena intentarlo.)
 */
export function autoRunDue(lastRunAt: Date | null, now: Date, throttleMs = BARBER_WA_AUTO_THROTTLE_MS): boolean {
  if (!lastRunAt || Number.isNaN(lastRunAt.getTime())) return true;
  return now.getTime() - lastRunAt.getTime() >= throttleMs;
}

/**
 * En qué orden recorre el cron: primero las que tienen algo marcado por un
 * #132001, luego las que nunca pasaron, luego la pasada más vieja. Así, si
 * hay más barberías que el tope, ninguna se queda siempre al final.
 */
export function orderShopsForCron<T extends { id: string; lastRunAt: Date | null; missingCount: number }>(
  shops: readonly T[],
): T[] {
  return [...shops].sort((a, b) => {
    if ((a.missingCount > 0) !== (b.missingCount > 0)) return a.missingCount > 0 ? -1 : 1;
    const ta = a.lastRunAt?.getTime() ?? -Infinity;
    const tb = b.lastRunAt?.getTime() ?? -Infinity;
    if (ta !== tb) return ta < tb ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * ¿Le llegaría al cliente el código de acceso a «Mi cuenta» (plantilla
 * AUTHENTICATION)? Solo con la plantilla APROBADA en lo último que dijo Meta, y
 * sin un #132001 («no existe») pendiente de atender. Sin nada guardado no se
 * promete un código: Meta no deja crear esa plantilla en muchas cuentas
 * (wa-plantillas-core.ts → authLocked).
 */
export function portalCodeTemplateApproved(estado: {
  statuses: StoredTemplateStatuses;
  missing: Record<string, string>;
}): boolean {
  const name = barberWaTemplate("portalCode").name;
  if (estado.missing[name]) return false;
  return String(estado.statuses[name]?.status ?? "").toUpperCase() === "APPROVED";
}

/**
 * ¿SE SABE que con esa plantilla no se puede mandar? (Meta la tiene en otro
 * estado que Aprobada, o dijo #132001.) Sin dato guardado no se sabe: false.
 */
export function templateKnownUnsendable(
  estado: { statuses: StoredTemplateStatuses; missing: Record<string, string> },
  name: string,
): boolean {
  if (estado.missing[name]) return true;
  const status = String(estado.statuses[name]?.status ?? "").toUpperCase();
  return status !== "" && status !== "APPROVED";
}

/* ───────────────────────────── el aviso ─────────────────────────────── */

/** El último estado visto de cada plantilla (por nombre), tal como se guarda. */
export type StoredTemplateStatuses = Record<string, { status: string; reason?: string | null; at?: string | null; /** La que le puso Meta. */ category?: string | null }>;

/** Por nombre: el estado con el que la barbería YA cerró el aviso. */
export type DismissedAlerts = Record<string, string>;

export interface BarberTemplateAlert {
  /** Identifica el aviso: `<nombre>:<estado>`. Un aviso por plantilla y estado. */
  id: string;
  name: string;
  kind: BarberWaKind;
  status: BarberWaAlertStatus;
  /** Motivo de rechazo de Meta (ABUSIVE_CONTENT…), si lo hay. */
  reason: string | null;
  /** Desde cuándo se vio así (ISO), si se sabe. */
  since: string | null;
}

export function barberTemplateAlertId(name: string, status: string): string {
  return `${name}:${String(status).toUpperCase()}`;
}

/**
 * Los avisos que hay que enseñar: una plantilla del catálogo cuyo último
 * estado visto es Rechazada / En pausa / Desactivada, y cuyo aviso (esa
 * plantilla con ESE estado) la barbería no ha cerrado. Si el estado cambia
 * (de En pausa a Desactivada) es otro aviso; si se arregla (Aprobada), el
 * aviso cerrado se olvida (wa-plantillas-estado.ts) y una recaída vuelve a
 * avisar. Nunca uno por día: el aviso es el mismo mientras el estado no cambie.
 */
export function barberTemplateAlerts(args: {
  catalog: readonly Pick<BarberWaTemplate, "kind" | "name">[];
  statuses: StoredTemplateStatuses;
  dismissed: DismissedAlerts;
}): BarberTemplateAlert[] {
  const out: BarberTemplateAlert[] = [];
  for (const tpl of args.catalog) {
    // Superada por otra (ws6-t2, 1-dic): aunque Meta la tenga rechazada en esa
    // cuenta, ya no la usa nada y no hay qué hacer con ella.
    if (isBarberWaTemplateRetired(tpl.name)) continue;
    const seen = args.statuses[tpl.name];
    if (!seen) continue;
    const status = String(seen.status ?? "").toUpperCase();
    if (!isBarberWaAlertStatus(status)) continue;
    if (String(args.dismissed[tpl.name] ?? "").toUpperCase() === status) continue;
    out.push({
      id: barberTemplateAlertId(tpl.name, status),
      name: tpl.name,
      kind: tpl.kind,
      status,
      reason: status === "REJECTED" && typeof seen.reason === "string" && seen.reason ? seen.reason : null,
      since: typeof seen.at === "string" ? seen.at : null,
    });
  }
  return out;
}

/**
 * Lee lo que viene guardado (jsonb) sin fiarse: cualquier forma rara se
 * descarta. Nunca lanza.
 */
export function readStoredStatuses(raw: unknown): StoredTemplateStatuses {
  const out: StoredTemplateStatuses = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [name, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    if (typeof o.status !== "string") continue;
    out[name] = {
      status: o.status.toUpperCase(),
      reason: typeof o.reason === "string" ? o.reason : null,
      at: typeof o.at === "string" ? o.at : null,
      ...(typeof o.category === "string" && o.category ? { category: o.category.toUpperCase() } : {}),
    };
  }
  return out;
}

export function readStringMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

/**
 * El estado nuevo a guardar a partir de lo que dijo Meta. Conserva la fecha
 * `at` de las que no cambiaron (así «desde cuándo» no se mueve cada día).
 */
export function mergeStoredStatuses(
  prev: StoredTemplateStatuses,
  now: Date,
  rows: readonly { name: string; status: string; reason?: string | null; metaCategory?: string | null }[],
): StoredTemplateStatuses {
  const out: StoredTemplateStatuses = {};
  for (const r of rows) {
    const status = String(r.status ?? "").toUpperCase() || "MISSING";
    const before = prev[r.name];
    out[r.name] = {
      status,
      reason: r.reason ?? null,
      at: before && before.status === status && before.at ? before.at : now.toISOString(),
      ...(r.metaCategory ? { category: r.metaCategory.toUpperCase() } : {}),
    };
  }
  return out;
}

/** ¿Mismos estados? Sin importar el orden de las llaves (jsonb las reordena). */
export function sameStoredStatuses(a: StoredTemplateStatuses, b: StoredTemplateStatuses): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => {
    const x = a[k];
    const y = b[k];
    return !!y && x.status === y.status && (x.reason ?? null) === (y.reason ?? null) && (x.at ?? null) === (y.at ?? null) && (x.category ?? null) === (y.category ?? null);
  });
}

/** Las llaves de texto del aviso (barber.whatsapp.plantillasAviso.*). */
export function barberTemplateAlertKeys(alert: Pick<BarberTemplateAlert, "kind" | "status">): {
  title: string;
  impact: string;
  impactFallback: string;
  action: string;
} {
  return {
    title: `plantillasAviso.title.${alert.status}`,
    impact: `plantillasAviso.impact.${alert.kind}`,
    impactFallback: "plantillasAviso.impact.other",
    action: `plantillasAviso.action.${alert.status}`,
  };
}

export interface RenderedTemplateAlert {
  id: string;
  name: string;
  status: string;
  title: string;
  template: string;
  impact: string;
  action: string;
  reason: string | null;
}

/**
 * El aviso ya en palabras (lo pinta Inicio, que no carga el diccionario de
 * WhatsApp). `t` es el del vertical con la raíz `barber.`.
 */
export function renderBarberTemplateAlerts(
  alerts: BarberTemplateAlert[],
  t: (key: string, vars?: Record<string, string | number>) => string,
): RenderedTemplateAlert[] {
  const P = "barber.whatsapp.";
  const tr = (key: string, fallback?: string, vars?: Record<string, string | number>) => {
    const v = t(P + key, vars);
    if (v !== P + key || !fallback) return v;
    return t(P + fallback, vars);
  };
  return alerts.map((a) => {
    const keys = barberTemplateAlertKeys(a);
    const kindKey = `templates.kind.${a.kind}`;
    // Una plantilla que todavía no tiene nombre bonito (otra rama la sumó al
    // catálogo): se enseña su nombre técnico.
    const template = t(P + kindKey) === P + kindKey ? a.name : t(P + kindKey);
    return {
      id: a.id,
      name: a.name,
      status: a.status,
      title: tr(keys.title, undefined, { template }),
      template,
      impact: tr(keys.impact, keys.impactFallback),
      action: tr(keys.action),
      reason: a.reason ? tr(barberTemplateRejectionKey(a.reason), undefined, { code: a.reason }) : null,
    };
  });
}
