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
// de los avisos de cobro del dental) por sendEmail.
//
// Cuántos correos (r1 m3, revisión ws6-t3). El candado es una fila por aviso
// en "barber_cron_alerts" (sql/barber_cron_avisos.sql):
//   · cada TIPO de fallo (corte de vencidas, despacho entero, cron del Saldo
//     IA, auto-recarga sin IVA) como mucho una vez por hora; un tipo nuevo en
//     la misma hora sí avisa;
//   · cada BARBERÍA sin despachar, una vez al DÍA (UTC): un token roto ya no
//     manda 24 correos al día, y una barbería nueva que falla sí avisa.
//   · SIN la tabla no sale correo, solo el log: en Vercel cada invocación
//     puede ser otra instancia, y un candado en memoria = un correo por pasada.
//   · La base no contesta (lo típico cuando fallan las crons): candado en
//     memoria, pero por DÍA, para no quedarse mudo justo entonces sin mandar
//     uno cada 5 min.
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

/** Un fallo de la pasada: avisa como mucho una vez por hora por tipo. */
export interface FalloCron {
  tipo: string;
  /** Para el asunto. */
  resumen: string;
  linea: string;
}

export interface AvisoCron {
  cron: CronBarber;
  fallos: FalloCron[];
  /** Barberías sin despachar: cada una avisa como mucho una vez al día. */
  tiendas: Array<{ id: string; error: string }>;
  pie: string;
}

const recorta = (s: string, n = 200) => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * El error en una línea, corto y sin datos de personas: un error de Prisma
 * puede traer valores de la consulta (correos, teléfonos). Sale solo a
 * DaleControl, pero igual se tapan.
 */
export function mensajeDeError(e: unknown): string {
  const crudo = String((e as Error)?.message ?? e ?? "error")
    .replace(/[^\s@"'<>()]+@[^\s@"'<>()]+\.[A-Za-z]{2,}/g, "[correo]")
    .replace(/\+?\d(?:\s?\d){7,}/g, "[número]")
    .replace(/\s+/g, " ")
    .trim();
  return recorta(crudo || "error");
}

const PIE_DISPATCH =
  "Revisa los logs de /api/barber/whatsapp/dispatch en Vercel. Cada fallo avisa como mucho una vez por hora; cada barbería sin despachar, una vez al día.";
const PIE_SALDO = "Revisa los logs de /api/barber/saldo-ia/cron en Vercel. Este aviso sale como mucho una vez por hora.";

/** El aviso del despacho, o null si la pasada salió limpia. Puro. */
export function avisoDeDispatch(f: FallosDispatch): AvisoCron | null {
  const fallos: FalloCron[] = [];
  if (f.corteFallo) {
    fallos.push({
      tipo: "corte",
      resumen: "corte de vencidas falló",
      linea: `⚠️ El corte de suscripciones vencidas FALLÓ: las barberías vencidas siguen abiertas. Error: ${f.corteFallo}`,
    });
  }
  if (f.despachoFallo) {
    fallos.push({
      tipo: "despacho",
      resumen: "despacho falló",
      linea: `⚠️ El despacho de WhatsApp FALLÓ entero: no salió ningún recordatorio en esta pasada. Error: ${f.despachoFallo}`,
    });
  }
  if (fallos.length === 0 && f.tiendasConError.length === 0) return null;
  return { cron: "dispatch", fallos, tiendas: f.tiendasConError, pie: PIE_DISPATCH };
}

/** El aviso del cron del Saldo IA que tronó. Puro. */
export function avisoDeSaldoIa(error: string): AvisoCron {
  return {
    cron: "saldo-ia",
    fallos: [
      {
        tipo: "cron",
        resumen: "el cron del Saldo IA falló",
        linea: `⚠️ El cron del Saldo IA FALLÓ: auto-recargas pendientes, avisos de saldo bajo y limpieza de reservas no corrieron. Error: ${error}`,
      },
    ],
    tiendas: [],
    pie: PIE_SALDO,
  };
}

/**
 * r1 m4: la auto-recarga no cobra porque falta (o está mal) la configuración
 * del IVA. Es de toda la plataforma (no de una barbería). Puro.
 */
export function avisoDeAutoRecargaSinIva(code: string | null): AvisoCron {
  return {
    cron: "saldo-ia",
    fallos: [
      {
        tipo: "sin-iva",
        resumen: "la auto-recarga no cobra: falta configurar el IVA",
        linea: `⚠️ La recarga automática del Saldo IA NO se está cobrando: falta configurar el IVA en Stripe (${code ?? "sin código"}). Las barberías con recarga automática se quedan sin saldo y su bot pasa todo a una persona. Revisa STRIPE_IVA_TAX_RATE_ID / BARBER_STRIPE_IVA_TAX_RATE_ID en Vercel.`,
      },
    ],
    tiendas: [],
    pie: PIE_SALDO,
  };
}

const horaUtc = (d: Date) => d.toISOString().slice(0, 13);
const diaUtc = (d: Date) => d.toISOString().slice(0, 10);

/** «dispatch:corte:2026-11-28T09» — un tipo de fallo, por hora UTC. */
export function claveDeFallo(cron: CronBarber, tipo: string, ahora: Date): string {
  return `${cron}:${tipo}:${horaUtc(ahora)}`;
}

/** «dispatch:tienda:<id>:2026-11-28» — una barbería sin despachar, por día UTC. */
export function claveDeTienda(cron: CronBarber, id: string, ahora: Date): string {
  return `${cron}:tienda:${id}:${diaUtc(ahora)}`;
}

/**
 * El correo con SOLO lo que todavía no se avisó (lo que ganó su candado), o
 * null si ya se avisó todo. Puro.
 */
export function componerCorreo(
  aviso: AvisoCron,
  fallos: FalloCron[] = aviso.fallos,
  tiendas: AvisoCron["tiendas"] = aviso.tiendas,
): { asunto: string; lineas: string[] } | null {
  if (fallos.length === 0 && tiendas.length === 0) return null;
  const lineas = fallos.map((x) => x.linea);
  if (tiendas.length > 0) {
    lineas.push(`⚠️ ${tiendas.length} barbería(s) sin despachar (sus clientes no reciben recordatorios):`);
    for (const t of tiendas.slice(0, 10)) lineas.push(`  · ${t.id}: ${t.error}`);
    if (tiendas.length > 10) lineas.push(`  · … y ${tiendas.length - 10} más`);
  }
  lineas.push(aviso.pie);
  const partes = [...fallos.map((x) => x.resumen), tiendas.length > 0 ? `${tiendas.length} barbería(s) sin despachar` : null].filter(Boolean);
  return { asunto: `[DaleControl Barber] ${aviso.cron}: ${partes.join(", ")}`, lineas };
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

/** Candado en memoria (solo si la base no contesta): clave del DÍA → ya avisado en este proceso. */
const avisadosEnMemoria = new Set<string>();
/** Solo pruebas. */
export function __olvidarAvisosCron(): void {
  avisadosEnMemoria.clear();
}

interface Pieza {
  clave: string;
  /** La del candado en memoria: por día, para no mandar uno por pasada. */
  claveDia: string;
}

/** Las claves que ganó ESTE proceso, o "sin-tabla". */
async function reclamar(db: Db | null, cron: CronBarber, piezas: Pieza[]): Promise<Set<string> | "sin-tabla"> {
  if (db) {
    try {
      const hay = await db.$queryRaw<Array<{ ok: boolean }>>`SELECT to_regclass('public.barber_cron_alerts') IS NOT NULL AS "ok"`;
      if (hay[0]?.ok !== true) return "sin-tabla";
      const claves = piezas.map((p) => p.clave);
      const filas = await db.$queryRaw<Array<{ key: string }>>`
        INSERT INTO "barber_cron_alerts" ("key", "cron", "detail")
        SELECT k, ${cron}, NULL FROM unnest(${claves}::text[]) AS k
        ON CONFLICT ("key") DO NOTHING
        RETURNING "key"`;
      return new Set(filas.map((r) => r.key));
    } catch (e) {
      // La base no contesta: candado en memoria, por día.
      console.error("[barber/cron-avisos] candado en base:", mensajeDeError(e));
    }
  }
  const ganadas = new Set<string>();
  for (const p of piezas) {
    if (avisadosEnMemoria.has(p.claveDia)) continue;
    avisadosEnMemoria.add(p.claveDia);
    ganadas.add(p.clave);
  }
  return ganadas;
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Manda el aviso con lo que todavía no se avisó (ver la cabecera). true = se
 * mandó un correo. Nunca lanza.
 */
export async function avisarFalloCron(aviso: AvisoCron | null, deps?: Partial<DepsAvisoCron>): Promise<boolean> {
  if (!aviso) return false;
  try {
    const d = await depsCompletas(deps);
    const ahora = d.ahora();
    const completo = componerCorreo(aviso);
    if (!completo) return false;
    // El log SIEMPRE (con o sin correo): es lo que se busca en Vercel.
    console.error(`[barber/cron-avisos] ${completo.asunto}`, completo.lineas.join(" | "));
    const fallos = aviso.fallos.map((x) => ({ x, clave: claveDeFallo(aviso.cron, x.tipo, ahora), claveDia: `${aviso.cron}:${x.tipo}:${diaUtc(ahora)}` }));
    const tiendas = aviso.tiendas.map((x) => {
      const clave = claveDeTienda(aviso.cron, x.id, ahora);
      return { x, clave, claveDia: clave };
    });
    const ganadas = await reclamar(d.db, aviso.cron, [...fallos, ...tiendas]);
    if (ganadas === "sin-tabla") {
      console.error("[barber/cron-avisos] SIN_TABLA: no sale correo hasta pegar sql/barber_cron_avisos.sql (solo queda este log).");
      return false;
    }
    const correo = componerCorreo(
      aviso,
      fallos.filter((p) => ganadas.has(p.clave)).map((p) => p.x),
      tiendas.filter((p) => ganadas.has(p.clave)).map((p) => p.x),
    );
    if (!correo) return false;
    await d.enviar({
      to: destinoAvisoCron(),
      subject: correo.asunto,
      html: correo.lineas.map((l) => `<p>${esc(l)}</p>`).join(""),
      text: correo.lineas.join("\n"),
    });
    return true;
  } catch (e) {
    console.error("[barber/cron-avisos] no se pudo avisar:", mensajeDeError(e));
    return false;
  }
}

/** Solo pruebas: lo que usan las llamadas SIN deps (p. ej. la auto-recarga sin IVA). */
let depsDePrueba: Partial<DepsAvisoCron> | null = null;
export function __depsAvisoCron(d: Partial<DepsAvisoCron> | null): void {
  depsDePrueba = d;
}

async function depsCompletas(deps?: Partial<DepsAvisoCron>): Promise<DepsAvisoCron> {
  deps = deps ?? depsDePrueba ?? undefined;
  const db = deps && "db" in deps ? deps.db ?? null : ((await import("@/lib/prisma")).prisma as unknown as Db);
  const enviar = deps?.enviar ?? (await import("@/lib/email")).sendEmail;
  return { db, enviar: enviar as DepsAvisoCron["enviar"], ahora: deps?.ahora ?? (() => new Date()) };
}
