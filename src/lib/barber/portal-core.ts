import { createHmac, timingSafeEqual } from "crypto";
import { canTransition } from "@/lib/barber/types";
import type { BarberAppointmentStatus } from "@/lib/barber/types";
import { barberCanChangeInTime } from "@/lib/barber/cancelar-horas-core";

/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — núcleo PURO del portal del cliente.

   Sin prisma, sin next/headers: la firma de la sesión, la política de
   cancelación y los parámetros del código de acceso. Se puede probar sin
   base de datos (src/lib/barber/__tests__/portal-core.test.ts). La capa con
   prisma y cookies es src/lib/barber/client-portal.ts, que re-exporta todo
   esto.
   ═══════════════════════════════════════════════════════════════════════ */

// ── Parámetros ──────────────────────────────────────────────────────────

export const BARBER_PORTAL_COOKIE = "dcb_portal";
/** Vida del código de acceso. Corta a propósito. */
export const PORTAL_CODE_TTL_MIN = 10;
/** Intentos fallidos contra UN código antes de quemarlo. */
export const PORTAL_CODE_MAX_ATTEMPTS = 5;
/** Códigos que un mismo cliente puede pedir dentro de la ventana. */
export const PORTAL_CODE_MAX_PER_WINDOW = 3;
export const PORTAL_CODE_WINDOW_MIN = 15;
/** Duración de la sesión del portal. */
export const PORTAL_SESSION_DAYS = 14;
/**
 * Sellos para un corte gratis. La tarjeta de lealtad (feature `loyalty`)
 * todavía no tiene dónde configurarse por barbería: cuando exista, esta
 * constante se reemplaza por ese valor y este es el único punto a tocar.
 */
export const BARBER_LOYALTY_GOAL = 10;

/** Copy ÚNICO de "pedí un código". Idéntico exista o no el cliente. */
export const PORTAL_CODE_SENT_MESSAGE =
  "Si tu número está registrado en esta barbería, te llega un código por WhatsApp.";

// ── Lista BLANCA de salida del portal ───────────────────────────────────

/**
 * Los ÚNICOS campos de la barbería que puede ver el cliente en su portal.
 * Misma idea que PUBLIC_SHOP_FIELDS en ./booking-core: lista blanca, no
 * lista negra, y probada en __tests__/salida-publica.test.ts.
 */
export const PORTAL_SHOP_FIELDS = [
  "id",
  "name",
  "slug",
  "phone",
  "address",
  "city",
  "state",
  "timezone",
  "locale",
  "logoUrl",
  "branchName",
] as const;

export interface PortalShopDTO {
  id: string;
  name: string;
  slug: string;
  phone: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  timezone: string;
  locale: string;
  logoUrl: string | null;
  branchName: string | null;
}

/** Recorta CUALQUIER fila a la lista blanca. Lo que no está, no sale. */
export function pickPortalShop(row: Record<string, unknown>): PortalShopDTO {
  const out: Record<string, unknown> = {};
  for (const key of PORTAL_SHOP_FIELDS) out[key] = row[key] ?? null;
  return out as unknown as PortalShopDTO;
}

// ── Sesión del portal (cookie firmada, sin tabla) ───────────────────────

/**
 * El vertical no tiene tabla de sesiones de cliente (y esta ola no puede
 * crearla), así que la sesión va FIRMADA en la propia cookie: HMAC-SHA256
 * sobre "v1.clientId.barbershopId.expira". Sin la llave del servidor no se
 * puede fabricar una válida, y el contenido es solo un par de ids — nada
 * secreto viaja al navegador.
 */
//
// LA LLAVE (revisión de seguridad 28-nov-2026, m2). Antes caía a
// SUPABASE_SERVICE_ROLE_KEY y, sin ella, a una llave FIJA escrita aquí: en un
// despliegue sin secretos cualquiera fabricaba la cookie de cualquier cliente.
// Ahora SIN llave no se firma nada y el portal (y el enlace de «Mi tarjeta»,
// que usa la misma) queda CERRADO. (recuperacion-cookie.ts todavía cae a la
// service-role: está fuera de esta rama, va en las notas del reporte.)
//   · BARBER_PORTAL_SECRET — la propia del portal;
//   · COOKIE_SECRET        — respaldo, la de las cookies firmadas de la casa;
//   · nunca la service-role, nunca una fija.
// BARBER_PORTAL_SECRET_ANTERIOR (opcional) solo VERIFICA: sirve para cambiar
// de llave sin tirar las cookies y los enlaces de tarjeta ya emitidos.

/** Mismo piso que env.ts le pone a COOKIE_SECRET: una llave más corta no cuenta. */
export const PORTAL_SECRET_MIN_LENGTH = 16;

type PortalEnv = Record<string, string | undefined>;

function llaveUtil(v: string | undefined): string | null {
  const s = (v ?? "").trim();
  return s.length >= PORTAL_SECRET_MIN_LENGTH ? s : null;
}

/** La llave que FIRMA, o null = portal cerrado. */
export function portalSecret(env: PortalEnv = process.env): string | null {
  return llaveUtil(env.BARBER_PORTAL_SECRET) ?? llaveUtil(env.COOKIE_SECRET);
}

/**
 * El valor TAL CUAL de la variable, si es útil y difiere del recortado.
 * Lo emitido hasta el 28-nov se firmó con el valor crudo (sin `trim`): si en
 * Vercel quedó con un salto de línea o un espacio al final (`echo … | vercel
 * env add`), solo el crudo lo verifica (revisión r1 de seguridad, m2).
 */
function crudoUtil(v: string | undefined): string | null {
  return llaveUtil(v) !== null && v !== llaveUtil(v) ? (v as string) : null;
}

/**
 * Las llaves que VERIFICAN. Vacía = cerrado. En orden: la actual (recortada,
 * la única que firma) y, para lo ya emitido, `COOKIE_SECRET` tal cual si es
 * ella la que firma, y la anterior recortada y tal cual. Sin repetidas.
 */
export function portalVerifySecrets(env: PortalEnv = process.env): string[] {
  const actual = portalSecret(env);
  if (!actual) return [];
  const desdeCookie = llaveUtil(env.BARBER_PORTAL_SECRET) === null;
  const todas = [
    actual,
    desdeCookie ? crudoUtil(env.COOKIE_SECRET) : null,
    llaveUtil(env.BARBER_PORTAL_SECRET_ANTERIOR),
    crudoUtil(env.BARBER_PORTAL_SECRET_ANTERIOR),
  ];
  return [...new Set(todas.filter((k): k is string => k !== null))];
}

/** ¿Hay con qué firmar? Sin llave, el portal no manda códigos ni abre sesiones. */
export function portalAbierto(env: PortalEnv = process.env): boolean {
  return portalSecret(env) !== null;
}

/** Lo que oye el cliente si el portal está cerrado por falta de llave. */
export const PORTAL_CLOSED_MESSAGE =
  "«Mi cuenta» no está disponible por ahora. Escríbele a la barbería para cualquier cambio en tu cita.";

export class BarberPortalCerradoError extends Error {
  constructor() {
    super("Portal de barber cerrado: falta BARBER_PORTAL_SECRET (o COOKIE_SECRET)");
    this.name = "BarberPortalCerradoError";
  }
}

/** La llave que firma, o lanza: nadie firma con algo inventado. */
export function portalSecretOrThrow(env: PortalEnv = process.env): string {
  const s = portalSecret(env);
  if (!s) throw new BarberPortalCerradoError();
  return s;
}

function signWith(key: string, payload: string): string {
  return createHmac("sha256", key).update(payload).digest("hex");
}

function sign(payload: string): string {
  return signWith(portalSecretOrThrow(), payload);
}

export interface PortalSession {
  clientId: string;
  barbershopId: string;
  expiresAt: Date;
}

/** Arma el valor de la cookie. */
export function packPortalSession(
  clientId: string,
  barbershopId: string,
  now: Date = new Date(),
): { value: string; expiresAt: Date } {
  const expiresAt = new Date(now.getTime() + PORTAL_SESSION_DAYS * 86_400_000);
  const payload = `v1.${clientId}.${barbershopId}.${expiresAt.getTime()}`;
  return { value: `${payload}.${sign(payload)}`, expiresAt };
}

/**
 * Lee y valida el valor de la cookie. Null ante cualquier duda: firma que no
 * cuadra, versión desconocida, caducada o formato raro.
 */
export function readPortalSession(raw: string | undefined | null): PortalSession | null {
  if (!raw) return null;
  const idx = raw.lastIndexOf(".");
  if (idx < 1) return null;
  const payload = raw.slice(0, idx);
  const mac = raw.slice(idx + 1);
  // Sin llave no hay sesión que valga (portal cerrado). Con la anterior
  // puesta, una cookie firmada con ella sigue sirviendo hasta que caduque.
  const llaves = portalVerifySecrets();
  if (llaves.length === 0) return null;
  let cuadra = false;
  try {
    const a = Buffer.from(mac);
    for (const llave of llaves) {
      const b = Buffer.from(signWith(llave, payload));
      if (a.length === b.length && timingSafeEqual(a, b)) cuadra = true;
    }
  } catch {
    return null;
  }
  if (!cuadra) return null;
  const [version, clientId, barbershopId, expMs] = payload.split(".");
  if (version !== "v1" || !clientId || !barbershopId) return null;
  const expiresAt = new Date(Number(expMs));
  if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) return null;
  return { clientId, barbershopId, expiresAt };
}

export function portalCookieOptions(expiresAt: Date) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    expires: expiresAt,
  };
}

// ── Política de cancelación ─────────────────────────────────────────────

/**
 * ¿La cita todavía se puede cancelar desde el portal? Dos condiciones: que
 * la máquina de estados del vertical permita la transición y que falten MÁS
 * de `hours` horas — las que eligió la barbería en Configuración (0 = basta
 * con que no haya empezado). La regla es la de cancelar-horas-core.ts, la
 * misma que usa el bot. Un cambio de última hora se habla con la barbería.
 *
 * `hours` es OBLIGATORIO a propósito: antes era una constante fija de 2 h y
 * un llamador que se olvidara de pasarla aplicaría una regla que la
 * barbería no eligió.
 */
export function canClientCancel(
  status: BarberAppointmentStatus,
  startAt: Date,
  now: Date,
  hours: number,
): boolean {
  if (!canTransition(status, "CANCELLED")) return false;
  return barberCanChangeInTime(startAt, now, hours);
}

// ── «Quiero cambiar mi hora»: la nota en la cita ────────────────────────

/**
 * Cuántas peticiones de reagendar del cliente se guardan en la nota de UNA
 * cita (las más recientes). Sirve para que la nota no crezca sin fin; lo
 * que escribió el personal no cuenta contra esto y nunca se recorta.
 */
export const PORTAL_RESCHEDULE_NOTES_MAX = 3;
/** Largo máximo del texto libre de cada petición. */
export const PORTAL_RESCHEDULE_MESSAGE_MAX = 240;

const RESCHEDULE_LINE = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\] El cliente pidió reagendar/;

/**
 * Añade a la nota de la cita la línea «[fecha] El cliente pidió reagendar…»
 * SIN tocar lo que escribió la barbería.
 *
 * Antes: cada petición se pegaba al final y se guardaba `notes.slice(-4000)`;
 * con ~17 peticiones el recorte se comía, por el PRINCIPIO, las notas del
 * personal. Ahora las líneas del cliente se reconocen por su forma, se
 * guardan solo las PORTAL_RESCHEDULE_NOTES_MAX más recientes y el resto de
 * la nota (lo del personal) se conserva entero y en su orden.
 *
 * El texto del cliente va en UNA línea (sin saltos): con un salto podía
 * fabricar una línea que pareciera del personal.
 */
export function appendRescheduleRequest(
  notes: string | null | undefined,
  message: string | null | undefined,
  now: Date,
): string {
  const stamp = now.toISOString().slice(0, 16).replace("T", " ");
  const extra = (message ?? "").replace(/\s+/g, " ").trim().slice(0, PORTAL_RESCHEDULE_MESSAGE_MAX);
  const line = `[${stamp}] El cliente pidió reagendar${extra ? `: ${extra}` : "."}`;

  const lines = (notes ?? "").split("\n");
  const staff = lines.filter((l) => !RESCHEDULE_LINE.test(l));
  const requests = lines.filter((l) => RESCHEDULE_LINE.test(l));
  const kept = requests.concat(line).slice(-PORTAL_RESCHEDULE_NOTES_MAX);

  const staffText = staff.join("\n").replace(/\s+$/, "");
  return staffText ? `${staffText}\n${kept.join("\n")}` : kept.join("\n");
}
