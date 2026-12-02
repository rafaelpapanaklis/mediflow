import "server-only";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { PortalSession } from "@/lib/barber/portal-core";
import {
  PORTAL_PASSWORD_BCRYPT_ROUNDS,
  PORTAL_PASSWORD_SET_BY_CLIENT,
  PORTAL_LINK_DAYS,
  generatePortalLinkSecret,
  generatePortalTempPassword,
  hashPortalLinkSecret,
  isPortalLinkHash,
  packPortalLink,
  portalLinkSecretMatches,
  portalSessionPredatesPassword,
  portalTempPasswordExpired,
  readPortalLink,
} from "@/lib/barber/portal-password-core";

/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — «Mi cuenta» con CONTRASEÑA: la capa con base (ws6-t2).

   FUNCIONA SIN EL SQL. Las cuatro columnas nuevas de barber_clients
   (sql/barber_portal_contrasena.sql) NO están en schema.prisma a propósito:
   con el campo en el modelo, toda lectura de BarberClient sin `select`
   pediría la columna y reventaría (P2022) en producción hasta que Rafael
   pegue el SQL. Por eso todo lo de aquí va por SQL crudo, y ANTES se
   pregunta si las columnas existen (information_schema, que nunca falla),
   recordándolo en globalThis: sin las columnas no se consulta nada de ellas
   y «Mi cuenta» se queda con el código por WhatsApp, como hoy.

   LO QUE GARANTIZA
   · La contraseña NUNCA se guarda ni se loguea en claro: solo el hash bcrypt.
   · Entrar con contraseña devuelve el MISMO { ok: false } para «no existe»,
     «contraseña mal», «sin contraseña» y «bloqueado», con el mismo costo
     (se compara contra un hash de relleno cuando no hay con qué).
   · Cada escritura filtra por id Y barbershopId (nunca un undefined: se
     corta antes).
   · Poner, cambiar o restablecer la contraseña guarda la hora: las sesiones
     abiertas antes dejan de valer (portalSessionPasswordCheck).
   ═══════════════════════════════════════════════════════════════════════ */

// ── ¿Ya se pegó el SQL? ─────────────────────────────────────────────────

const COLUMNAS = [
  "portalPasswordHash",
  "portalPasswordMustChange",
  "portalPasswordSetAt",
  "portalPasswordSetBy",
] as const;

/** Sin las columnas, cada cuánto se vuelve a preguntar (pantallas y rutas). */
const REPREGUNTA_MS = 10 * 60_000;
/**
 * Para VALIDAR SESIONES se vuelve a preguntar más seguido: si Rafael pega el
 * SQL y otra instancia ya restablece contraseñas, ésta no puede seguir
 * aceptando sesiones viejas 10 minutos.
 */
const REPREGUNTA_SESION_MS = 60_000;
/** Tope de la pregunta a information_schema. */
const SONDA_LIMITE_MS = 5_000;
const SONDA = Symbol.for("dalecontrol.barber.portalPassword.columnas");

/** «si» = están; «no» = faltan (el SQL no se ha pegado); «error» = no se pudo preguntar. */
type Respuesta = "si" | "no" | "error";

interface Sonda {
  listo: boolean;
  at: number;
  enCurso: Promise<Respuesta> | null;
}

function sonda(): Sonda | undefined {
  return (globalThis as Record<symbol, Sonda | undefined>)[SONDA];
}
function guardarSonda(s: Sonda): void {
  (globalThis as Record<symbol, Sonda | undefined>)[SONDA] = s;
}

/** Solo para las pruebas: olvidar lo que se sabe de las columnas. */
export function olvidarSondaPortalPassword(): void {
  (globalThis as Record<symbol, Sonda | undefined>)[SONDA] = undefined;
}

/**
 * ¿Existen las columnas de la contraseña? «si» se recuerda para siempre
 * (nadie las quita). «no» se recuerda `maxAgeMs` (10 min por omisión) o
 * hasta que se pide `fresh` (la barbería toca justo «Crear cuenta»). Un
 * ERROR de la base NO se recuerda: la siguiente petición vuelve a preguntar.
 */
async function preguntarColumnas(opts: { fresh?: boolean; maxAgeMs?: number } = {}): Promise<Respuesta> {
  const s = sonda();
  if (s?.listo) return "si";
  if (s?.enCurso) return s.enCurso;
  const maxAge = opts.maxAgeMs ?? REPREGUNTA_MS;
  if (s && !opts.fresh && Date.now() - s.at < maxAge) return "no";
  const enCurso = (async (): Promise<Respuesta> => {
    let reloj: ReturnType<typeof setTimeout> | undefined;
    try {
      // Con tiempo límite: una consulta colgada no deja a todas las páginas
      // de la instancia esperando a `enCurso` para siempre.
      const limite = new Promise<never>((_, reject) => {
        reloj = setTimeout(() => reject(new Error("sonda de columnas: más de 5 s")), SONDA_LIMITE_MS);
      });
      const rows = await Promise.race([limite, prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'barber_clients'
          AND column_name IN ('portalPasswordHash', 'portalPasswordMustChange', 'portalPasswordSetAt', 'portalPasswordSetBy')`]);
      return Number(rows[0]?.n ?? 0) === COLUMNAS.length ? "si" : "no";
    } catch (e) {
      console.warn("[barber/portal-password] no se pudo preguntar por las columnas:", (e as Error).message);
      return "error";
    } finally {
      if (reloj) clearTimeout(reloj);
    }
  })();
  guardarSonda({ listo: false, at: s?.at ?? 0, enCurso });
  const r = await enCurso;
  if (r === "error") guardarSonda(s ? { ...s, enCurso: null } : { listo: false, at: 0, enCurso: null });
  else guardarSonda({ listo: r === "si", at: Date.now(), enCurso: null });
  return r;
}

/** ¿Hay contraseñas? Ante un error de la base, no (la pantalla queda con el código). */
export async function portalPasswordReady(opts: { fresh?: boolean } = {}): Promise<boolean> {
  return (await preguntarColumnas(opts)) === "si";
}

// ── Lecturas ────────────────────────────────────────────────────────────

/** Hash de relleno: el camino «no hay con qué comparar» cuesta lo mismo. */
const DUMMY_HASH = "$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy";

export interface PortalPasswordRow {
  id: string;
  name: string;
  phone: string;
  portalEnabled: boolean;
  blockedAt: Date | null;
  hash: string | null;
  mustChange: boolean;
  setAtMs: number | null;
}

function aFila(r: Record<string, unknown> | undefined): PortalPasswordRow | null {
  if (!r) return null;
  const ms = r.setAtMs == null ? null : Math.round(Number(r.setAtMs));
  return {
    id: String(r.id),
    name: String(r.name ?? ""),
    phone: String(r.phone ?? ""),
    portalEnabled: r.portalEnabled === true,
    blockedAt: r.blockedAt instanceof Date ? r.blockedAt : r.blockedAt ? new Date(String(r.blockedAt)) : null,
    hash: typeof r.hash === "string" && r.hash ? r.hash : null,
    mustChange: r.mustChange === true,
    setAtMs: Number.isFinite(ms) ? ms : null,
  };
}

// La hora va SIEMPRE en UTC, como la escribe Prisma en sus DateTime, sin
// depender del TimeZone de la sesión de Postgres: se escribe con
// `<iso>::timestamptz AT TIME ZONE 'UTC'` y se lee como milisegundos epoch
// del mismo modo.
const SELECT_FILA = Prisma.sql`
  SELECT id, name, phone, "portalEnabled", "blockedAt",
         "portalPasswordHash" AS hash,
         "portalPasswordMustChange" AS "mustChange",
         (EXTRACT(EPOCH FROM ("portalPasswordSetAt" AT TIME ZONE 'UTC')) * 1000)::float8 AS "setAtMs"
  FROM barber_clients`;

/** El cliente de ESTA barbería con ese teléfono (o null). Exige el SQL. */
export async function readPortalPasswordByPhone(barbershopId: string, phone: string): Promise<PortalPasswordRow | null> {
  if (!barbershopId || !phone) return null;
  const rows = await prisma.$queryRaw<Record<string, unknown>[]>`
    ${SELECT_FILA} WHERE "barbershopId" = ${barbershopId} AND phone = ${phone} LIMIT 1`;
  return aFila(rows[0]);
}

/** El cliente por id, SIEMPRE dentro de su barbería (o null). Exige el SQL. */
export async function readPortalPasswordById(barbershopId: string, clientId: string): Promise<PortalPasswordRow | null> {
  if (!barbershopId || !clientId) return null;
  const rows = await prisma.$queryRaw<Record<string, unknown>[]>`
    ${SELECT_FILA} WHERE id = ${clientId} AND "barbershopId" = ${barbershopId} LIMIT 1`;
  return aFila(rows[0]);
}

// ── Escritura ───────────────────────────────────────────────────────────

/**
 * Guarda el hash y la hora del cambio (y enciende el portal del cliente).
 * Nunca sobre un bloqueado. `onlyIfNone`: solo si todavía no tenía
 * contraseña (el autorregistro: dos altas a la vez no se pisan).
 * `onlyIfHash`: solo si lo guardado sigue siendo EXACTAMENTE eso (la liga de
 * un solo uso: dos envíos a la vez, gana uno; y cambiar la contraseña: un
 * «Restablecer» que cae a medio cambio manda). `onlyIfPhone`: solo si la ficha
 * sigue con ese teléfono. `onlyIfEnabled`: solo con el portal encendido.
 * Devuelve cuántas filas cambió (0 o 1).
 */
async function writePassword(args: {
  barbershopId: string;
  clientId: string;
  hash: string;
  mustChange: boolean;
  setBy: string;
  at: Date;
  onlyIfNone?: boolean;
  onlyIfHash?: string;
  onlyIfPhone?: string;
  onlyIfEnabled?: boolean;
}): Promise<number> {
  if (!args.barbershopId || !args.clientId) return 0;
  const iso = args.at.toISOString();
  return prisma.$executeRaw`
    UPDATE barber_clients SET
      "portalPasswordHash" = ${args.hash},
      "portalPasswordMustChange" = ${args.mustChange},
      "portalPasswordSetAt" = (${iso}::timestamptz AT TIME ZONE 'UTC'),
      "portalPasswordSetBy" = ${args.setBy},
      "portalEnabled" = true,
      "updatedAt" = (${iso}::timestamptz AT TIME ZONE 'UTC')
    WHERE id = ${args.clientId}
      AND "barbershopId" = ${args.barbershopId}
      AND "blockedAt" IS NULL
      ${args.onlyIfNone ? Prisma.sql`AND "portalPasswordHash" IS NULL` : Prisma.empty}
      ${args.onlyIfHash !== undefined ? Prisma.sql`AND "portalPasswordHash" = ${args.onlyIfHash}` : Prisma.empty}
      ${args.onlyIfPhone !== undefined ? Prisma.sql`AND phone = ${args.onlyIfPhone}` : Prisma.empty}
      ${args.onlyIfEnabled ? Prisma.sql`AND "portalEnabled" = true` : Prisma.empty}`;
}

async function markLogin(barbershopId: string, clientId: string): Promise<void> {
  await prisma.barberClient
    .updateMany({ where: { id: clientId, barbershopId }, data: { lastPortalLoginAt: new Date() } })
    .catch(() => {});
}

// ── Sesión: ¿sigue valiendo después del último cambio? ──────────────────

export interface PortalPasswordSessionCheck {
  valid: boolean;
  /** Entró con la temporal de la barbería: antes de nada, la cambia. */
  mustChange: boolean;
}

/**
 * Lo que getPortalSession le pregunta a la base. Sin el SQL: vale como hoy.
 * Con él, deja de valer si el cliente ya no existe en ESA barbería o si la
 * sesión se abrió antes del último cambio de contraseña. Ante un error de
 * la base, NO vale (cerrado por omisión): la página pinta la entrada.
 */
export async function portalSessionPasswordCheck(session: PortalSession): Promise<PortalPasswordSessionCheck> {
  // Cerrado por omisión: si no se pudo preguntar por las columnas, la sesión
  // no se da por buena (podría ser una que un «Restablecer» ya sacó).
  const columnas = await preguntarColumnas({ maxAgeMs: REPREGUNTA_SESION_MS });
  if (columnas === "no") return { valid: true, mustChange: false };
  if (columnas === "error") return { valid: false, mustChange: false };
  try {
    const row = await readPortalPasswordById(session.barbershopId, session.clientId);
    if (!row || row.blockedAt) return { valid: false, mustChange: false };
    if (portalSessionPredatesPassword(session.expiresAt, row.setAtMs)) return { valid: false, mustChange: false };
    return { valid: true, mustChange: row.hash !== null && row.mustChange };
  } catch (e) {
    console.warn("[barber/portal-password] no se pudo validar la sesión:", (e as Error).message);
    return { valid: false, mustChange: false };
  }
}

// ── Entrar con contraseña ───────────────────────────────────────────────

export interface PortalPasswordLoginResult {
  ok: boolean;
  clientId?: string;
  name?: string;
  mustChange?: boolean;
  /**
   * Con qué hora se FIRMA la sesión (packPortalSession). Es la de ANTES de la
   * primera lectura (r2 · m1): un «Restablecer» que se guarde en cualquier
   * momento después —durante el bcrypt, la re-lectura o el markLogin— queda
   * con `setAt` posterior y la sesión nace ya inválida. Firmar con la hora
   * de salida dejaba un hueco del tamaño de esos viajes a la base.
   */
  issuedAt?: Date;
}

/**
 * Teléfono + contraseña. TODO lo que falla devuelve { ok: false } y cuesta
 * un bcrypt.compare, haya o no con qué comparar.
 */
export async function loginWithPortalPassword(args: {
  barbershopId: string;
  phone: string;
  password: string;
}): Promise<PortalPasswordLoginResult> {
  const password = typeof args.password === "string" ? args.password : "";
  // ANTES de leer: ver `issuedAt`.
  const issuedAt = new Date();
  const row = await readPortalPasswordByPhone(args.barbershopId, args.phone);
  const usable =
    row !== null &&
    row.portalEnabled &&
    !row.blockedAt &&
    row.hash !== null &&
    // Una liga pendiente no es una contraseña: nadie entra tecleando su secreto
    // (y cuesta lo mismo que «no existe»: se compara con el hash de relleno).
    !isPortalLinkHash(row.hash) &&
    // La temporal de la barbería vence si nunca se cambió (PORTAL_TEMP_PASSWORD_DAYS).
    !portalTempPasswordExpired(row.mustChange, row.setAtMs);
  const match = await bcrypt.compare(password, usable ? (row!.hash as string) : DUMMY_HASH);
  if (!usable || !match || !password) return { ok: false };
  // Mientras bcrypt comparaba (~100 ms) pudo caer un «Restablecer» o un
  // cambio: si el hash ya no es el comparado, este login no vale (si no, la
  // sesión saldría con fecha posterior al cambio y lo sobreviviría).
  const again = await readPortalPasswordById(args.barbershopId, row!.id);
  if (!again || again.hash !== row!.hash || again.blockedAt) return { ok: false };
  await markLogin(args.barbershopId, row!.id);
  return { ok: true, clientId: row!.id, name: row!.name, mustChange: row!.mustChange, issuedAt };
}

// ── Crear mi cuenta (autorregistro) ─────────────────────────────────────

export type PortalRegisterFailure = "exists" | "blocked";

export interface PortalRegisterResult {
  ok: boolean;
  reason?: PortalRegisterFailure;
  clientId?: string;
  name?: string;
  /**
   * La hora de firma: la MISMA que se guardó como `setAt` de su contraseña
   * (emisión == setAt → vale, la comparación es estricta). Así la regla es
   * una sola para todo: se firma con la hora del último estado que se vio o
   * se escribió, nunca con una posterior.
   */
  issuedAt?: Date;
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

/**
 * «Crear mi cuenta» con teléfono + nombre + contraseña, en ESTA barbería:
 *   · ya es cliente y no tiene contraseña → se la pone a ESE cliente (no hay
 *     duplicado: @@unique(barbershopId, phone)); el nombre curado por la
 *     barbería no se pisa;
 *   · ya tiene contraseña → "exists";
 *   · no existe → se da de alta (mismo alta que la reserva: create + P2002)
 *     con el portal encendido;
 *   · bloqueado → "blocked" (la ruta lo dice neutro).
 */
export async function registerPortalAccount(args: {
  barbershopId: string;
  phone: string;
  name: string;
  password: string;
}): Promise<PortalRegisterResult> {
  const { barbershopId, phone } = args;
  if (!barbershopId || !phone) return { ok: false, reason: "blocked" };

  let row = await readPortalPasswordByPhone(barbershopId, phone);
  if (row?.blockedAt) return { ok: false, reason: "blocked" };
  if (row?.hash) return { ok: false, reason: "exists" };

  const hash = await bcrypt.hash(args.password, PORTAL_PASSWORD_BCRYPT_ROUNDS);

  if (!row) {
    try {
      await prisma.barberClient.create({
        data: { barbershopId, name: args.name, phone, portalEnabled: true },
        select: { id: true },
      });
    } catch (e) {
      // Otra alta del mismo teléfono ganó la carrera (otra pestaña, una
      // reserva a la vez): se sigue con la fila que quedó.
      if (!isUniqueViolation(e)) throw e;
    }
    row = await readPortalPasswordByPhone(barbershopId, phone);
    if (!row) throw new Error("No se encontró el cliente recién dado de alta");
    if (row.blockedAt) return { ok: false, reason: "blocked" };
    if (row.hash) return { ok: false, reason: "exists" };
  }

  const at = new Date();
  const changed = await writePassword({
    barbershopId,
    clientId: row.id,
    hash,
    mustChange: false,
    setBy: PORTAL_PASSWORD_SET_BY_CLIENT,
    at,
    onlyIfNone: true,
  });
  if (changed === 0) {
    // Entre la lectura y la escritura alguien le puso contraseña (o lo bloqueó).
    const now = await readPortalPasswordById(barbershopId, row.id);
    return { ok: false, reason: now?.blockedAt ? "blocked" : "exists" };
  }
  await markLogin(barbershopId, row.id);
  return { ok: true, clientId: row.id, name: row.name, issuedAt: at };
}

// ── Cambiar la contraseña (con sesión) ──────────────────────────────────

export type PortalChangeFailure = "session" | "current" | "same";

export interface PortalChangeResult {
  ok: boolean;
  reason?: PortalChangeFailure;
  /** Hora de firma de la sesión nueva = `setAt` guardado (ver PortalRegisterResult). */
  issuedAt?: Date;
}

/**
 * Con la temporal (mustChange) no se pide la actual: acaba de entrar con
 * ella. Sin temporal, sí. En los dos casos la nueva no puede ser la misma
 * que ya tenía. Guardarla saca a las demás sesiones del cliente. Solo escribe
 * si lo guardado sigue siendo lo que se leyó: si a medio cambio la barbería
 * restableció (bcrypt tarda ~200 ms), gana la barbería y esta sesión no vale.
 *
 * Con una LIGA sin abrir (o vencida) decide de CUÁNDO es la sesión: si se abrió
 * antes de emitirla, la barbería acaba de restablecer y no vale; si es
 * posterior —entró con el código de WhatsApp—, pone su contraseña y la liga
 * queda anulada (el hash que la sostenía se reemplaza).
 */
export async function changePortalPassword(args: {
  barbershopId: string;
  clientId: string;
  /** Vencimiento de la sesión con la que se pide (de ahí sale cuándo se abrió). */
  sessionExpiresAt: Date;
  password: string;
  current?: string | null;
}): Promise<PortalChangeResult> {
  const row = await readPortalPasswordById(args.barbershopId, args.clientId);
  if (!row || row.blockedAt) return { ok: false, reason: "session" };
  // La ruta ya validó la sesión, pero pudo caer un «Restablecer» desde entonces:
  // se repite sobre la fila que se va a pisar.
  if (portalSessionPredatesPassword(args.sessionExpiresAt, row.setAtMs)) return { ok: false, reason: "session" };
  if (row.hash && !row.mustChange) {
    const current = typeof args.current === "string" ? args.current : "";
    if (!current || !(await bcrypt.compare(current, row.hash))) return { ok: false, reason: "current" };
  }
  if (row.hash && (await bcrypt.compare(args.password, row.hash))) return { ok: false, reason: "same" };
  const hash = await bcrypt.hash(args.password, PORTAL_PASSWORD_BCRYPT_ROUNDS);
  const at = new Date();
  const changed = await writePassword({
    barbershopId: args.barbershopId,
    clientId: args.clientId,
    hash,
    mustChange: false,
    setBy: PORTAL_PASSWORD_SET_BY_CLIENT,
    at,
    ...(row.hash === null ? { onlyIfNone: true } : { onlyIfHash: row.hash }),
  });
  return changed === 0 ? { ok: false, reason: "session" } : { ok: true, issuedAt: at };
}

/**
 * «Olvidé mi contraseña»: la ruta YA canjeó el código de WhatsApp
 * (verifyPortalCode) y aquí solo se pone la nueva. Si no tenía, la estrena.
 * Devuelve la hora de firma de la sesión (= `setAt` guardado), o null si no
 * se guardó.
 */
export async function setPortalPasswordAfterCode(args: {
  barbershopId: string;
  clientId: string;
  password: string;
}): Promise<Date | null> {
  const hash = await bcrypt.hash(args.password, PORTAL_PASSWORD_BCRYPT_ROUNDS);
  const at = new Date();
  const changed = await writePassword({
    barbershopId: args.barbershopId,
    clientId: args.clientId,
    hash,
    mustChange: false,
    setBy: PORTAL_PASSWORD_SET_BY_CLIENT,
    at,
  });
  return changed > 0 ? at : null;
}

// ── Desde la ficha: la LIGA para entrar (ws6-t2, 1-dic) ─────────────────

export interface PortalLinkIssueResult {
  ok: boolean;
  reason?: PortalStaffIssueFailure;
  /** El token EN CLARO: solo vive en esta respuesta; se guarda su hash. */
  token?: string;
  /** Ya tenía una contraseña (una liga pendiente no cuenta). */
  hadPassword?: boolean;
  phone?: string;
  name?: string;
}

/**
 * Emite la liga de un solo uso. Guarda SOLO el hash de su secreto donde iba
 * el de la clave temporal, con «debe cambiarla»: la contraseña que tuviera
 * deja de servir y se cierran sus sesiones (igual que «Restablecer» hasta
 * hoy), y cualquier liga anterior deja de valer. Si después se cambia el
 * teléfono de la ficha, la liga muere. El alcance (rol Barbero:
 * solo sus clientes) lo comprueba la ruta antes con findBarberClient.
 */
export async function issuePortalLink(args: {
  barbershopId: string;
  clientId: string;
  byUserId: string;
  now?: Date;
}): Promise<PortalLinkIssueResult> {
  const row = await readPortalPasswordById(args.barbershopId, args.clientId);
  if (!row) return { ok: false, reason: "not_found" };
  if (row.blockedAt) return { ok: false, reason: "blocked" };
  const at = args.now ?? new Date();
  const secret = generatePortalLinkSecret();
  // Se firma ANTES de escribir: sin llave del portal lanza y no toca nada.
  const token = packPortalLink({
    barbershopId: args.barbershopId,
    clientId: row.id,
    secret,
    expiresAt: new Date(at.getTime() + PORTAL_LINK_DAYS * 86_400_000),
  });
  const changed = await writePassword({
    barbershopId: args.barbershopId,
    clientId: row.id,
    hash: hashPortalLinkSecret(secret, row.phone),
    mustChange: true,
    setBy: args.byUserId || "panel",
    at,
    // El teléfono entra en el hash: si lo cambian a la vez, no se emite.
    onlyIfPhone: row.phone,
  });
  if (changed === 0) {
    // Entre la lectura y la escritura cambió algo: se dice qué.
    const now = await readPortalPasswordById(args.barbershopId, row.id);
    if (!now) return { ok: false, reason: "not_found" };
    return { ok: false, reason: now.blockedAt ? "blocked" : "phone_changed" };
  }
  return {
    ok: true,
    token,
    hadPassword: row.hash !== null && !isPortalLinkHash(row.hash),
    phone: row.phone,
    name: row.name,
  };
}

/**
 * El cliente al que pertenece una liga VIVA de esta barbería, o null para
 * todo lo demás (otra barbería, vencida, usada, reemplazada, bloqueado, portal
 * apagado): quien la abre no aprende por qué. No la gasta.
 */
export async function findPortalLinkClient(args: {
  barbershopId: string;
  token: unknown;
  now?: Date;
}): Promise<PortalPasswordRow | null> {
  const nowMs = (args.now ?? new Date()).getTime();
  const link = readPortalLink(args.token, args.barbershopId, nowMs);
  if (!link) return null;
  const row = await readPortalPasswordById(args.barbershopId, link.clientId);
  if (!row || row.blockedAt || !row.portalEnabled || !row.mustChange) return null;
  if (!portalLinkSecretMatches(link.secret, row.phone, row.hash)) return null;
  // Doble llave del vencimiento: además de la fecha firmada, la de la base.
  if (portalTempPasswordExpired(true, row.setAtMs, nowMs)) return null;
  return row;
}

export interface PortalLinkRedeemResult {
  ok: boolean;
  clientId?: string;
  name?: string;
  /** Hora de firma de la sesión = `setAt` guardado (ver PortalRegisterResult). */
  issuedAt?: Date;
}

/**
 * Gasta la liga: pone la contraseña del cliente. Atómico —el UPDATE exige que
 * lo guardado siga siendo el hash de ESTA liga—, así que dos envíos a la vez
 * o una liga reemplazada a media petición no la usan dos veces.
 */
export async function redeemPortalLink(args: {
  barbershopId: string;
  token: unknown;
  password: string;
  now?: Date;
}): Promise<PortalLinkRedeemResult> {
  const row = await findPortalLinkClient(args);
  if (!row || !row.hash) return { ok: false };
  const hash = await bcrypt.hash(args.password, PORTAL_PASSWORD_BCRYPT_ROUNDS);
  const at = args.now ?? new Date();
  const changed = await writePassword({
    barbershopId: args.barbershopId,
    clientId: row.id,
    hash,
    mustChange: false,
    setBy: PORTAL_PASSWORD_SET_BY_CLIENT,
    at,
    onlyIfHash: row.hash,
    onlyIfPhone: row.phone,
    onlyIfEnabled: true,
  });
  if (changed === 0) return { ok: false };
  await markLogin(args.barbershopId, row.id);
  return { ok: true, clientId: row.id, name: row.name, issuedAt: at };
}

// ── La clave temporal (hasta el 1-dic; ya no se manda) ──────────────────
// Meta no deja mandarla (ver la liga, arriba). Se conserva: las temporales ya
// emitidas siguen entrando hasta que venzan.

export type PortalStaffIssueFailure =
  | "not_found"
  | "blocked"
  /** Solo la liga: le cambiaron el teléfono justo al emitirla. */
  | "phone_changed";

export interface PortalStaffIssueResult {
  ok: boolean;
  reason?: PortalStaffIssueFailure;
  /** La temporal EN CLARO: solo vive en esta respuesta, no se guarda. */
  password?: string;
  hadPassword?: boolean;
  phone?: string;
  name?: string;
}

/**
 * Genera la temporal, guarda SOLO su hash con «debe cambiarla» y devuelve la
 * temporal para mandarla (o enseñarla una vez). El alcance (rol Barbero:
 * solo sus clientes) lo comprueba la ruta antes con findBarberClient.
 */
export async function issuePortalTempPassword(args: {
  barbershopId: string;
  clientId: string;
  byUserId: string;
}): Promise<PortalStaffIssueResult> {
  const row = await readPortalPasswordById(args.barbershopId, args.clientId);
  if (!row) return { ok: false, reason: "not_found" };
  if (row.blockedAt) return { ok: false, reason: "blocked" };
  const password = generatePortalTempPassword();
  const hash = await bcrypt.hash(password, PORTAL_PASSWORD_BCRYPT_ROUNDS);
  const changed = await writePassword({
    barbershopId: args.barbershopId,
    clientId: row.id,
    hash,
    mustChange: true,
    setBy: args.byUserId || "panel",
    at: new Date(),
  });
  if (changed === 0) return { ok: false, reason: "blocked" };
  return { ok: true, password, hadPassword: row.hash !== null, phone: row.phone, name: row.name };
}
