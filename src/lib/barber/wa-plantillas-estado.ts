import "server-only";
import { prisma } from "@/lib/prisma";
import { isMissingTableError } from "@/lib/barber/db-errors";
import {
  BARBER_WA_AUTO_THROTTLE_MS,
  isBarberWaAlertStatus,
  mergeStoredStatuses,
  sameStoredStatuses,
  readStoredStatuses,
  readStringMap,
  type DismissedAlerts,
  type StoredTemplateStatuses,
} from "@/lib/barber/wa-plantillas-auto-core";

/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — lo que se RECUERDA del alta automática de plantillas.

   Una fila por WABA en "barber_wa_plantillas_estado"
   (sql/barber_wa_plantillas_auto.sql). La llave `scope` es el barbershopId
   (número propio, OWN_WABA) o 'platform' (la WABA de DaleControl). Guarda:
     · lastRunAt       → la última pasada (el tope de 1 vez por hora);
     · missing         → plantillas que Meta dijo #132001 al mandar, para la
                         siguiente pasada (jsonb { nombre: cuándo });
     · marketingWanted → la barbería pidió alguna vez las de promoción;
     · statuses        → el último estado visto de cada plantilla (de ahí sale
                         el aviso de Inicio sin preguntarle a Meta);
     · dismissed       → los avisos que la barbería ya cerró ({ nombre: estado }).

   SIN LA TABLA (antes de que Rafael pegue el SQL) nada truena: se pregunta
   con to_regclass —que nunca falla— y la respuesta vive en globalThis 10 min,
   así no se llena el log de Postgres de «relation does not exist». Sin tabla:
   no hay tope por hora (y por eso la pantalla NO llama a Meta sola), no hay
   marcas ni avisos; el cron diario y el botón siguen funcionando.

   El `scope` SIEMPRE lo pone el servidor (la sesión o el cron). Nunca llega
   del navegador.
   ═══════════════════════════════════════════════════════════════════════ */

const TABLE_RECHECK_MS = 10 * 60 * 1000;
const PROBE = Symbol.for("dalecontrol.barber.waPlantillasEstado.probe");

type Probe = { ready: boolean; checkedAt: number };

function probeCache(): { v?: Probe } {
  const g = globalThis as unknown as Record<symbol, { v?: Probe }>;
  if (!g[PROBE]) g[PROBE] = {};
  return g[PROBE];
}

/** Solo para pruebas: olvida lo que se sabía de la tabla. */
export function __olvidarTablaPlantillas(): void {
  probeCache().v = undefined;
}

/**
 * Un error al usar la tabla: si es porque YA NO EXISTE (se deshizo el SQL),
 * se olvida el «sí existe» y las siguientes lecturas vuelven a preguntar con
 * to_regclass en vez de llenar el log de Postgres de 42P01.
 */
function onTableError(e: unknown, what: string): void {
  if (isMissingTableError(e)) {
    probeCache().v = { ready: false, checkedAt: Date.now() };
    return;
  }
  console.warn(`[barber/wa-plantillas] ${what}:`, (e as Error)?.message ?? e);
}

/** Las plantillas que ya NO están en un estado de aviso: su aviso cerrado se olvida. */
function healedNames(rows: readonly { name: string; status: string }[]): string[] {
  return rows.filter((r) => !isBarberWaAlertStatus(r.status)).map((r) => r.name);
}

/** ¿Ya existe la tabla? Nunca lanza; nunca consulta la tabla para saberlo. */
export async function plantillasEstadoReady(opts: { fresh?: boolean } = {}): Promise<boolean> {
  const cache = probeCache();
  const now = Date.now();
  if (cache.v?.ready) return true;
  if (!opts.fresh && cache.v && now - cache.v.checkedAt < TABLE_RECHECK_MS) return cache.v.ready;
  try {
    const rows = await prisma.$queryRaw<Array<{ ok: boolean }>>`
      SELECT (to_regclass('public.barber_wa_plantillas_estado') IS NOT NULL) AS "ok"
    `;
    const ready = rows[0]?.ok === true;
    cache.v = { ready, checkedAt: now };
    return ready;
  } catch {
    cache.v = { ready: false, checkedAt: now };
    return false;
  }
}

function requireScope(scope: string): string {
  if (typeof scope !== "string" || !scope.trim()) {
    // Sin dueño no se consulta: un filtro vacío leería el de cualquiera.
    throw new Error("scope requerido");
  }
  return scope;
}

export interface PlantillasEstado {
  scope: string;
  lastRunAt: Date | null;
  missing: Record<string, string>;
  marketingWanted: boolean;
  statuses: StoredTemplateStatuses;
  dismissed: DismissedAlerts;
}

type Row = {
  scope: string;
  lastRunAt: Date | null;
  missing: unknown;
  marketingWanted: boolean | null;
  statuses: unknown;
  dismissed: unknown;
};

function toEstado(row: Row): PlantillasEstado {
  return {
    scope: row.scope,
    lastRunAt: row.lastRunAt instanceof Date ? row.lastRunAt : row.lastRunAt ? new Date(row.lastRunAt) : null,
    missing: readStringMap(row.missing),
    marketingWanted: row.marketingWanted === true,
    statuses: readStoredStatuses(row.statuses),
    dismissed: readStringMap(row.dismissed),
  };
}

function emptyEstado(scope: string): PlantillasEstado {
  return { scope, lastRunAt: null, missing: {}, marketingWanted: false, statuses: {}, dismissed: {} };
}

/** El estado de UNA WABA. Sin tabla o sin fila: vacío. Nunca lanza. */
export async function readPlantillasEstado(scope: string): Promise<PlantillasEstado> {
  const key = requireScope(scope);
  if (!(await plantillasEstadoReady())) return emptyEstado(key);
  try {
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT "scope", "lastRunAt", "missing", "marketingWanted", "statuses", "dismissed"
      FROM "barber_wa_plantillas_estado" WHERE "scope" = ${key} LIMIT 1
    `;
    return rows[0] ? toEstado(rows[0]) : emptyEstado(key);
  } catch (e) {
    onTableError(e, `no se pudo leer el estado (${key})`);
    return emptyEstado(key);
  }
}

/** El estado de varias WABA de una vez (el cron). Sin tabla: {}. */
export async function readPlantillasEstados(scopes: string[]): Promise<Map<string, PlantillasEstado>> {
  const out = new Map<string, PlantillasEstado>();
  const keys = scopes.filter((s) => typeof s === "string" && s.trim());
  if (keys.length === 0 || !(await plantillasEstadoReady())) return out;
  try {
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT "scope", "lastRunAt", "missing", "marketingWanted", "statuses", "dismissed"
      FROM "barber_wa_plantillas_estado" WHERE "scope" = ANY(${keys}::text[])
    `;
    for (const r of rows) out.set(r.scope, toEstado(r));
  } catch (e) {
    onTableError(e, "no se pudieron leer los estados");
  }
  return out;
}

/**
 * RECLAMA la pasada de esta WABA: solo una a la vez y nunca dos en menos de
 * `throttleMs`. Atómico (INSERT … ON CONFLICT … WHERE): dos pestañas que
 * abren la pantalla a la vez no llaman a Meta dos veces.
 *
 *   "claimed"  → es tuya, adelante;
 *   "throttled"→ ya hubo una hace menos de throttleMs;
 *   "noTable"  → no hay dónde recordar (sin el SQL): quien llama decide.
 */
export async function claimPlantillasRun(
  scope: string,
  opts: { now?: Date; throttleMs?: number } = {},
): Promise<"claimed" | "throttled" | "noTable"> {
  const key = requireScope(scope);
  if (!(await plantillasEstadoReady())) return "noTable";
  const now = opts.now ?? new Date();
  const limit = new Date(now.getTime() - (opts.throttleMs ?? BARBER_WA_AUTO_THROTTLE_MS));
  try {
    const rows = await prisma.$queryRaw<Array<{ scope: string }>>`
      INSERT INTO "barber_wa_plantillas_estado" ("scope", "lastRunAt", "updatedAt")
      VALUES (${key}, ${now}, ${now})
      ON CONFLICT ("scope") DO UPDATE
        SET "lastRunAt" = EXCLUDED."lastRunAt", "updatedAt" = EXCLUDED."updatedAt"
        WHERE "barber_wa_plantillas_estado"."lastRunAt" IS NULL
           OR "barber_wa_plantillas_estado"."lastRunAt" <= ${limit}
      RETURNING "scope"
    `;
    return rows.length > 0 ? "claimed" : "throttled";
  } catch (e) {
    onTableError(e, `no se pudo reclamar la pasada (${key})`);
    // Sin poder anotar la pasada no se arriesga una llamada por visita.
    return "throttled";
  }
}

/**
 * Lo que dejó la pasada: los estados que dijo Meta, el resumen, y quita las
 * marcas #132001 de las plantillas que ya se atendieron. Nunca lanza.
 */
export async function finishPlantillasRun(
  scope: string,
  args: {
    now?: Date;
    statuses: readonly { name: string; status: string; reason?: string | null }[] | null;
    handled: readonly string[];
    result: unknown;
  },
): Promise<void> {
  const key = requireScope(scope);
  if (!(await plantillasEstadoReady())) return;
  const now = args.now ?? new Date();
  try {
    const prev = await readPlantillasEstado(key);
    const statuses = args.statuses ? mergeStoredStatuses(prev.statuses, now, args.statuses) : prev.statuses;
    const handled = [...new Set(args.handled)];
    const healed = args.statuses ? healedNames(args.statuses) : [];
    await prisma.$executeRaw`
      INSERT INTO "barber_wa_plantillas_estado" ("scope", "lastRunAt", "statuses", "lastResult", "updatedAt")
      VALUES (${key}, ${now}, ${JSON.stringify(statuses)}::jsonb, ${JSON.stringify(args.result ?? null)}::jsonb, ${now})
      ON CONFLICT ("scope") DO UPDATE
        SET "statuses" = EXCLUDED."statuses",
            "lastResult" = EXCLUDED."lastResult",
            "missing" = "barber_wa_plantillas_estado"."missing" - ${handled}::text[],
            "dismissed" = "barber_wa_plantillas_estado"."dismissed" - ${healed}::text[],
            "updatedAt" = EXCLUDED."updatedAt"
    `;
  } catch (e) {
    onTableError(e, `no se pudo guardar la pasada (${key})`);
  }
}

/**
 * Guarda el estado que se acaba de leer de Meta (la pantalla lo lee en vivo
 * en cada visita): así Inicio avisa sin preguntarle a Meta. No toca la marca
 * de la última pasada. Nunca lanza.
 */
export async function recordPlantillasStatuses(
  scope: string,
  rows: readonly { name: string; status: string; reason?: string | null; metaCategory?: string | null }[],
  now: Date = new Date(),
): Promise<void> {
  if (!scope || !(await plantillasEstadoReady())) return;
  try {
    const prev = await readPlantillasEstado(scope);
    const statuses = mergeStoredStatuses(prev.statuses, now, rows);
    // Sin cambios no se escribe (la pantalla lee de Meta en cada visita).
    const healed = healedNames(rows).filter((n) => n in prev.dismissed);
    if (sameStoredStatuses(statuses, prev.statuses) && healed.length === 0) return;
    await prisma.$executeRaw`
      INSERT INTO "barber_wa_plantillas_estado" ("scope", "statuses", "updatedAt")
      VALUES (${scope}, ${JSON.stringify(statuses)}::jsonb, ${now})
      ON CONFLICT ("scope") DO UPDATE
        SET "statuses" = EXCLUDED."statuses",
            "dismissed" = "barber_wa_plantillas_estado"."dismissed" - ${healed}::text[],
            "updatedAt" = EXCLUDED."updatedAt"
    `;
  } catch (e) {
    onTableError(e, `no se pudo guardar el estado (${scope})`);
  }
}

/**
 * Meta contestó #132001 («no existe») al mandar estas plantillas: se anotan
 * para la siguiente pasada. Solo escribe si alguna NO estaba ya anotada (una
 * cola que espera cada 5 min no escribe cada 5 min). No dispara nada: la
 * pasada siguiente (cron o pantalla, con su tope) la da de alta. Nunca lanza.
 */
export async function markPlantillasMissing(scope: string, names: readonly string[], now: Date = new Date()): Promise<void> {
  const list = [...new Set(names.filter((n) => typeof n === "string" && n))];
  if (!scope || list.length === 0) return;
  if (!(await plantillasEstadoReady())) return;
  const patch = JSON.stringify(Object.fromEntries(list.map((n) => [n, now.toISOString()])));
  try {
    await prisma.$executeRaw`
      INSERT INTO "barber_wa_plantillas_estado" ("scope", "missing", "updatedAt")
      VALUES (${scope}, ${patch}::jsonb, ${now})
      ON CONFLICT ("scope") DO UPDATE
        SET "missing" = ${patch}::jsonb || "barber_wa_plantillas_estado"."missing",
            "updatedAt" = EXCLUDED."updatedAt"
        WHERE NOT jsonb_exists_all("barber_wa_plantillas_estado"."missing", ${list}::text[])
    `;
  } catch (e) {
    onTableError(e, `no se pudo anotar la faltante (${scope})`);
  }
}

/** La barbería pidió las de promoción (casilla marcada al dar de alta). Nunca lanza. */
export async function setPlantillasMarketingWanted(scope: string, now: Date = new Date()): Promise<void> {
  if (!scope || !(await plantillasEstadoReady())) return;
  try {
    await prisma.$executeRaw`
      INSERT INTO "barber_wa_plantillas_estado" ("scope", "marketingWanted", "updatedAt")
      VALUES (${scope}, true, ${now})
      ON CONFLICT ("scope") DO UPDATE
        SET "marketingWanted" = true, "updatedAt" = EXCLUDED."updatedAt"
        WHERE "barber_wa_plantillas_estado"."marketingWanted" IS DISTINCT FROM true
    `;
  } catch (e) {
    onTableError(e, `no se pudo guardar la casilla (${scope})`);
  }
}

/**
 * La barbería cerró el aviso de ESTA plantilla con ESTE estado. Si después
 * cambia de estado, sale otro aviso. Devuelve false si no hay dónde guardarlo.
 */
export async function dismissPlantillaAlert(
  scope: string,
  name: string,
  status: string,
  now: Date = new Date(),
): Promise<boolean> {
  const key = requireScope(scope);
  if (!name || !status) return false;
  if (!(await plantillasEstadoReady({ fresh: true }))) return false;
  const patch = JSON.stringify({ [name]: String(status).toUpperCase() });
  try {
    await prisma.$executeRaw`
      INSERT INTO "barber_wa_plantillas_estado" ("scope", "dismissed", "updatedAt")
      VALUES (${key}, ${patch}::jsonb, ${now})
      ON CONFLICT ("scope") DO UPDATE
        SET "dismissed" = "barber_wa_plantillas_estado"."dismissed" || ${patch}::jsonb,
            "updatedAt" = EXCLUDED."updatedAt"
    `;
    return true;
  } catch (e) {
    onTableError(e, `no se pudo cerrar el aviso (${key})`);
    return false;
  }
}
