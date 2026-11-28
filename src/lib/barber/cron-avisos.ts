// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — las crons que fallan AVISAN (ws6-t5 · m1 + idea 1).
//
// Antes, un fallo del despacho de WhatsApp (*/5) o del cron del Saldo IA solo
// dejaba un console.error: si el corte de vencidas fallaba, las barberías
// vencidas seguían abiertas; si una barbería no se despachaba (token roto…),
// sus clientes no recibían recordatorios y nadie se enteraba. Vercel Cron no
// reintenta.
//
// Ahora la pasada cuenta sus fallos, los devuelve en la respuesta y, si hubo
// alguno, manda UN correo a DaleControl con lo que ya existe: el buzón de
// avisos de plataforma (ADMIN_NOTIFY_EMAIL, o hola@dalecontrol.com, el mismo
// de los avisos de cobro del dental) por sendEmail. Como mucho uno por hora y
// por cron: el candado es una fila de "barber_cron_alerts"
// (sql/barber_cron_avisos.sql); sin esa tabla, en memoria del proceso.
//
// WhatsApp a DaleControl: no hay hoy un número de plataforma que MANDE
// mensajes (BARBER_WA_PLATFORM_SENDER está apagado y no hay plantilla para
// avisos internos), así que el aviso va por correo.
//
// NUNCA lanza: un correo que no sale no puede tumbar la cron.
// Sin "server-only" a propósito: las pruebas lo cargan con tsx.
// ═══════════════════════════════════════════════════════════════════════

export type CronBarber = "dispatch" | "saldo-ia";

export interface FallosDispatch {
  /** El corte de suscripciones vencidas tronó (las vencidas siguen abiertas). */
  corteFallo: string | null;
  /** Barberías que no se pudieron despachar en esta pasada. */
  tiendasConError: Array<{ id: string; error: string }>;
  /** El despacho entero tronó (500). */
  despachoFallo: string | null;
}

export interface AvisoCron {
  cron: CronBarber;
  asunto: string;
  lineas: string[];
}

const recorta = (s: string, n = 200) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function mensajeDeError(e: unknown): string {
  return recorta(String((e as Error)?.message ?? e ?? "error").replace(/\s+/g, " ").trim() || "error");
}

/** El aviso del despacho, o null si la pasada salió limpia. Puro. */
export function avisoDeDispatch(f: FallosDispatch): AvisoCron | null {
  const lineas: string[] = [];
  if (f.corteFallo) {
    lineas.push(`⚠️ El corte de suscripciones vencidas FALLÓ: las barberías vencidas siguen abiertas. Error: ${f.corteFallo}`);
  }
  if (f.despachoFallo) {
    lineas.push(`⚠️ El despacho de WhatsApp FALLÓ entero: no salió ningún recordatorio en esta pasada. Error: ${f.despachoFallo}`);
  }
  if (f.tiendasConError.length > 0) {
    lineas.push(`⚠️ ${f.tiendasConError.length} barbería(s) sin despachar (sus clientes no reciben recordatorios):`);
    for (const t of f.tiendasConError.slice(0, 10)) lineas.push(`  · ${t.id}: ${t.error}`);
    if (f.tiendasConError.length > 10) lineas.push(`  · … y ${f.tiendasConError.length - 10} más`);
  }
  if (lineas.length === 0) return null;
  const partes = [
    f.corteFallo ? "corte de vencidas falló" : null,
    f.despachoFallo ? "despacho falló" : null,
    f.tiendasConError.length > 0 ? `${f.tiendasConError.length} barbería(s) sin despachar` : null,
  ].filter(Boolean);
  lineas.push("Revisa los logs de /api/barber/whatsapp/dispatch en Vercel. Este aviso sale como mucho una vez por hora.");
  return { cron: "dispatch", asunto: `[DaleControl Barber] dispatch: ${partes.join(", ")}`, lineas };
}

/** El aviso del cron del Saldo IA que tronó. Puro. */
export function avisoDeSaldoIa(error: string): AvisoCron {
  return {
    cron: "saldo-ia",
    asunto: "[DaleControl Barber] el cron del Saldo IA falló",
    lineas: [
      `⚠️ El cron del Saldo IA FALLÓ: auto-recargas pendientes, avisos de saldo bajo y limpieza de reservas no corrieron. Error: ${error}`,
      "Revisa los logs de /api/barber/saldo-ia/cron en Vercel. Este aviso sale como mucho una vez por hora.",
    ],
  };
}

/** «dispatch:2026-11-28T09» — la hora UTC del aviso. */
export function claveDeAviso(cron: CronBarber, ahora: Date): string {
  return `${cron}:${ahora.toISOString().slice(0, 13)}`;
}

export function destinoAvisoCron(env: Record<string, string | undefined> = process.env): string {
  return env.ADMIN_NOTIFY_EMAIL?.trim() || "hola@dalecontrol.com";
}

type Db = {
  $queryRaw: <T = unknown>(q: TemplateStringsArray, ...v: unknown[]) => Promise<T>;
};

export interface DepsAvisoCron {
  db: Db | null;
  enviar: (m: { to: string; subject: string; html: string; text: string }) => Promise<unknown>;
  ahora: () => Date;
}

/** Candado en memoria (sin la tabla): clave → ya avisado en este proceso. */
const avisadosEnMemoria = new Set<string>();
/** Solo pruebas. */
export function __olvidarAvisosCron(): void {
  avisadosEnMemoria.clear();
}

async function reclamar(db: Db | null, clave: string, aviso: AvisoCron): Promise<boolean> {
  if (db) {
    try {
      const hay = await db.$queryRaw<Array<{ ok: boolean }>>`SELECT to_regclass('public.barber_cron_alerts') IS NOT NULL AS "ok"`;
      if (hay[0]?.ok === true) {
        const filas = await db.$queryRaw<Array<{ key: string }>>`
          INSERT INTO "barber_cron_alerts" ("key", "cron", "detail")
          VALUES (${clave}, ${aviso.cron}, ${recorta(aviso.asunto, 300)})
          ON CONFLICT ("key") DO NOTHING
          RETURNING "key"`;
        return filas.length === 1;
      }
    } catch (e) {
      // Sin base no hay candado compartido: se cae al de memoria.
      console.error("[barber/cron-avisos] candado en base:", mensajeDeError(e));
    }
  }
  if (avisadosEnMemoria.has(clave)) return false;
  avisadosEnMemoria.add(clave);
  return true;
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Manda el aviso si esta hora todavía no salió uno de ese cron. true = se
 * mandó. Nunca lanza.
 */
export async function avisarFalloCron(aviso: AvisoCron | null, deps?: Partial<DepsAvisoCron>): Promise<boolean> {
  if (!aviso) return false;
  try {
    const d = await depsCompletas(deps);
    const clave = claveDeAviso(aviso.cron, d.ahora());
    // El log SIEMPRE (con o sin correo): es lo que se busca en Vercel.
    console.error(`[barber/cron-avisos] ${aviso.asunto}`, aviso.lineas.join(" | "));
    if (!(await reclamar(d.db, clave, aviso))) return false;
    await d.enviar({
      to: destinoAvisoCron(),
      subject: aviso.asunto,
      html: aviso.lineas.map((l) => `<p>${esc(l)}</p>`).join(""),
      text: aviso.lineas.join("\n"),
    });
    return true;
  } catch (e) {
    console.error("[barber/cron-avisos] no se pudo avisar:", mensajeDeError(e));
    return false;
  }
}

async function depsCompletas(deps?: Partial<DepsAvisoCron>): Promise<DepsAvisoCron> {
  const db = deps && "db" in deps ? deps.db ?? null : ((await import("@/lib/prisma")).prisma as unknown as Db);
  const enviar = deps?.enviar ?? (await import("@/lib/email")).sendEmail;
  return { db, enviar: enviar as DepsAvisoCron["enviar"], ahora: deps?.ahora ?? (() => new Date()) };
}
