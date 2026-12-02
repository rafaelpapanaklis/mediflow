import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "crypto";
import { formatBarberPhone } from "@/lib/barber/phone-format";
import { taparLigaCuenta } from "@/lib/barber/liga-tapada";
import { PORTAL_SESSION_DAYS, portalSecretOrThrow, portalVerifySecrets } from "@/lib/barber/portal-core";
import { cleanBarberClientName } from "@/lib/barber/booking-core";

/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — «Mi cuenta» con CONTRASEÑA: lo puro (ws6-t2, 29-nov).

   Sin prisma ni next/headers: parámetros, la contraseña temporal, la regla
   de la contraseña nueva, la comparación «esta sesión es de antes del último
   cambio» y los parámetros de la plantilla de WhatsApp. La capa con base es
   ./portal-password.ts. Se prueba en __tests__/portal-password-core.test.ts.

   Lo que pidió Rafael (29-nov): usuario = el teléfono del cliente, más una
   contraseña. La cuenta vale SOLO en esa barbería (la sesión ya lleva su
   barbershopId). El autorregistro no verifica el número: riesgo aceptado.
   ═══════════════════════════════════════════════════════════════════════ */

// ── Parámetros (cada uno en UNA constante, fácil de cambiar) ────────────

/** Mínimo de la contraseña que pone el cliente (lo pidió Rafael). */
export const PORTAL_PASSWORD_MIN = 8;
/** bcrypt solo mira los primeros 72 BYTES: más allá no cuenta y se rechaza. */
export const PORTAL_PASSWORD_MAX_BYTES = 72;
/** Mismo costo que los códigos de acceso (client-portal.ts). */
export const PORTAL_PASSWORD_BCRYPT_ROUNDS = 10;

/** Largo de la temporal que genera la barbería. */
export const PORTAL_TEMP_PASSWORD_LENGTH = 8;
/**
 * 32 símbolos, todos en minúscula (se teclea en el celular sin cambiar a
 * mayúsculas) y SIN los que se confunden al dictarla: ni 0/o, ni 1/l, ni I
 * (no hay mayúsculas). 32 = 2^5: `randomInt(32)` reparte parejo. 8 símbolos
 * = 40 bits, con el tope de intentos de abajo y de vida corta (la cambia al
 * entrar).
 */
export const PORTAL_TEMP_PASSWORD_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

/**
 * Topes del login con contraseña. Por IP, como /code y /verify; y por
 * teléfono + barbería, para que probar contraseñas contra UN cliente se
 * corte aunque venga de muchas IP. Cuenta todo intento (bueno o malo).
 */
export const PORTAL_LOGIN_RL_IP = { limit: 15, windowSec: 600 } as const;
export const PORTAL_LOGIN_RL_PHONE = { limit: 8, windowSec: 900 } as const;
/** Altas desde «Crear mi cuenta», por IP. */
export const PORTAL_REGISTER_RL_IP = { limit: 10, windowSec: 600 } as const;
/** Cambiar la contraseña (con sesión) y «Olvidé mi contraseña», por IP. */
export const PORTAL_CHANGE_RL_IP = { limit: 10, windowSec: 600 } as const;
export const PORTAL_FORGOT_RL_IP = { limit: 15, windowSec: 600 } as const;
/**
 * «Crear cuenta / Restablecer» desde la ficha, por cliente: cada uno es un
 * WhatsApp que paga la barbería. 5 por hora sobra para un error de dedo.
 */
export const PORTAL_STAFF_ISSUE_RL = { limit: 5, windowSec: 3600 } as const;

/**
 * Días que sirve la TEMPORAL que manda la barbería si el cliente nunca entra
 * a cambiarla. Pasado eso ya no entra: la barbería la restablece otra vez.
 */
export const PORTAL_TEMP_PASSWORD_DAYS = 7;
/** Abrir la liga de la barbería y poner la contraseña con ella, por IP. */
export const PORTAL_LINK_RL_IP = { limit: 30, windowSec: 600 } as const;
/** Días que sirve la LIGA de un solo uso que manda la barbería (1-dic). */
export const PORTAL_LINK_DAYS = 7;
/** Intentos de «Cambiar mi contraseña» por cliente (la actual no se adivina a ráfagas). */
export const PORTAL_CHANGE_RL_CLIENT = { limit: 8, windowSec: 900 } as const;

/** ¿La temporal ya venció? (solo cuenta si es temporal). */
export function portalTempPasswordExpired(
  mustChange: boolean,
  setAtMs: number | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!mustChange || setAtMs == null || !Number.isFinite(setAtMs)) return false;
  return nowMs - setAtMs > PORTAL_TEMP_PASSWORD_DAYS * 86_400_000;
}

/** Quién puso la contraseña cuando fue el propio cliente (portalPasswordSetBy). */
export const PORTAL_PASSWORD_SET_BY_CLIENT = "cliente";

// ── Textos que salen tal cual del servidor (la pantalla traduce por `code`) ──

/** UNO solo para «no existe», «contraseña mal», «sin contraseña» y bloqueado. */
export const PORTAL_LOGIN_INVALID_MESSAGE =
  "Teléfono o contraseña incorrectos. Si aún no tienes contraseña, toca «Crear mi cuenta».";
export const PORTAL_REGISTER_EXISTS_MESSAGE =
  "Ya tienes cuenta. Entra con tu contraseña o pide a la barbería que te mande una liga para entrar.";
/** Bloqueado (o cualquier otra negativa que no se explica): neutro. */
export const PORTAL_REGISTER_NEUTRAL_MESSAGE =
  "No pudimos crear tu cuenta. Escríbele a la barbería.";

// ── Contraseña temporal ─────────────────────────────────────────────────

/** `rand(n)` → entero en [0, n). Por omisión, el CSPRNG de node. */
export function generatePortalTempPassword(rand: (n: number) => number = (n) => randomInt(n)): string {
  let out = "";
  for (let i = 0; i < PORTAL_TEMP_PASSWORD_LENGTH; i++) {
    out += PORTAL_TEMP_PASSWORD_ALPHABET[rand(PORTAL_TEMP_PASSWORD_ALPHABET.length)];
  }
  return out;
}

// ── La contraseña nueva ─────────────────────────────────────────────────

export type PortalPasswordProblem = "short" | "long" | "mismatch";

/**
 * null = sirve. Solo el largo (lo que pidió Rafael: mínimo 8) y que la
 * confirmación coincida. No se recorta: un espacio al final es parte de la
 * contraseña, igual al ponerla que al entrar.
 */
export function portalPasswordProblem(password: unknown, confirm?: unknown): PortalPasswordProblem | null {
  const p = typeof password === "string" ? password : "";
  if (Array.from(p).length < PORTAL_PASSWORD_MIN) return "short";
  if (Buffer.byteLength(p, "utf8") > PORTAL_PASSWORD_MAX_BYTES) return "long";
  if (confirm !== undefined && confirm !== p) return "mismatch";
  return null;
}

/**
 * El nombre del alta: la MISMA regla que la reserva (cleanBarberClientName:
 * solo letras, sin ligas ni símbolos), porque ese nombre acaba en las
 * plantillas que la barbería le mande después.
 */
export function portalRegisterName(raw: unknown): string | null {
  return cleanBarberClientName(raw);
}

// ── Sesiones de antes del último cambio ─────────────────────────────────

/**
 * La cookie del portal (portal-core.ts) no guarda cuándo se emitió, pero sí
 * cuándo vence, y vence SIEMPRE a PORTAL_SESSION_DAYS de emitirse. Así se
 * reconstruye la emisión sin cambiar el formato de la cookie (y sin tirar
 * las sesiones ya emitidas).
 *
 * ⚠️ Si algún día cambia PORTAL_SESSION_DAYS, las cookies emitidas con el
 * valor viejo se leerían con la emisión corrida: al ALARGARLO, una sesión
 * de antes de un «Restablecer» podría parecer posterior. Ese día, poner una
 * versión en la cookie.
 */
export function portalSessionIssuedAtMs(expiresAt: Date): number {
  return expiresAt.getTime() - PORTAL_SESSION_DAYS * 86_400_000;
}

/**
 * ¿La sesión se abrió ANTES de que se pusiera o cambiara la contraseña?
 * Entonces ya no vale: cambiar o restablecer la contraseña saca a todas las
 * sesiones viejas de ese cliente. La sesión que se abre en la MISMA petición
 * que el cambio se arma después de guardarlo, así que su emisión es ≥.
 */
export function portalSessionPredatesPassword(expiresAt: Date, passwordSetAtMs: number | null | undefined): boolean {
  if (passwordSetAtMs == null || !Number.isFinite(passwordSetAtMs)) return false;
  return portalSessionIssuedAtMs(expiresAt) < passwordSetAtMs;
}

// ── La LIGA de un solo uso (ws6-t2, 1-dic) ──────────────────────────────
//
// Meta rechazó la plantilla con usuario + clave (INCORRECT_CATEGORY: una
// credencial solo puede ir en AUTHENTICATION, que no admite texto propio).
// Ahora «Crear cuenta» y «Restablecer» mandan una LIGA: el cliente la abre y
// pone su contraseña.
//
// El token = <cliente>.<vence>.<secreto>.<firma>:
//   · la firma (HMAC con la llave del portal) cubre también la BARBERÍA, que
//     no viaja en el token: la de una no cuadra en otra;
//   · el secreto son 192 bits al azar; en la base solo queda su hash, en
//     portalPasswordHash con «debe cambiarla», en el lugar de la clave
//     temporal de antes (por eso no hace falta SQL nuevo);
//   · el hash cubre también el TELÉFONO de la ficha (tampoco viaja): corregir
//     un teléfono mal puesto mata la liga que se fue al equivocado;
//   · todo en hexadecimal: WhatsApp no corta la liga ni lee «_» como formato;
//   · un solo uso: al poner la contraseña ese hash se reemplaza. Mandar otra
//     liga también lo reemplaza: solo vale la última.

/** Marca de «esto no es una contraseña: es el hash del secreto de una liga». */
const PORTAL_LINK_HASH_PREFIX = "liga1:";

/** ¿Lo guardado en portalPasswordHash es una liga pendiente (no una contraseña)? */
export function isPortalLinkHash(hash: string | null | undefined): boolean {
  return typeof hash === "string" && hash.startsWith(PORTAL_LINK_HASH_PREFIX);
}

export function generatePortalLinkSecret(): string {
  return randomBytes(24).toString("hex");
}

/** Con qué teléfono se emitió (para saber, sin el secreto, si la liga ya murió). */
function portalLinkPhoneTag(phone: string): string {
  return createHash("sha256").update(`tel|${phone}`).digest("hex").slice(0, 16);
}

/**
 * Lo único que se guarda: «liga1:<hash del secreto + teléfono>:<teléfono>».
 * SHA-256 y no bcrypt: el secreto es de 192 bits al azar (no se adivina por
 * fuerza bruta) y abrir la liga no debe costar CPU.
 */
export function hashPortalLinkSecret(secret: string, phone: string): string {
  const main = createHash("sha256").update(`${secret}|${phone}`).digest("hex");
  return `${PORTAL_LINK_HASH_PREFIX}${main}:${portalLinkPhoneTag(phone)}`;
}

/** ¿El secreto y el teléfono ACTUAL corresponden a lo guardado? En tiempo constante. */
export function portalLinkSecretMatches(secret: string, phone: string, stored: string | null | undefined): boolean {
  if (!secret || !phone || !isPortalLinkHash(stored)) return false;
  const a = Buffer.from(hashPortalLinkSecret(secret, phone));
  const b = Buffer.from(stored as string);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Qué sabe la ficha de la liga de este cliente. */
export type PortalLinkState = "none" | "pending" | "expired";

/**
 * ¿Le sirve todavía la liga que se le mandó? «expired» = ya pasaron los 7 días
 * o se le cambió el teléfono después de mandarla.
 */
export function portalLinkState(
  row: { hash: string | null; phone: string; setAtMs: number | null } | null | undefined,
  nowMs: number = Date.now(),
): PortalLinkState {
  if (!row || !isPortalLinkHash(row.hash)) return "none";
  if (portalTempPasswordExpired(true, row.setAtMs, nowMs)) return "expired";
  return (row.hash as string).endsWith(`:${portalLinkPhoneTag(row.phone)}`) ? "pending" : "expired";
}

function portalLinkMac(key: string, barbershopId: string, clientId: string, exp: string, secret: string): string {
  return createHmac("sha256", key)
    .update(`liga1|${barbershopId}|${clientId}|${exp}|${secret}`)
    .digest("hex")
    .slice(0, 40);
}

/** Arma el token (sin llave del portal, lanza: nadie firma con algo inventado). */
export function packPortalLink(args: { barbershopId: string; clientId: string; secret: string; expiresAt: Date }): string {
  const exp = args.expiresAt.getTime().toString(36);
  const mac = portalLinkMac(portalSecretOrThrow(), args.barbershopId, args.clientId, exp, args.secret);
  return `${args.clientId}.${exp}.${args.secret}.${mac}`;
}

/**
 * Lee el token PARA ESTA BARBERÍA. null ante cualquier duda: forma rara,
 * firma que no cuadra (o de otra barbería), vencido o portal sin llave. Que
 * siga sin usarse lo decide la base (portal-password.ts).
 */
export function readPortalLink(
  token: unknown,
  barbershopId: string,
  nowMs: number = Date.now(),
): { clientId: string; secret: string } | null {
  if (typeof token !== "string" || token.length > 300 || !barbershopId) return null;
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [clientId, exp, secret, mac] = parts;
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(clientId)) return null;
  if (!/^[0-9a-z]{6,12}$/.test(exp)) return null;
  if (!/^[0-9a-f]{48}$/.test(secret)) return null;
  if (!/^[0-9a-f]{40}$/.test(mac)) return null;
  const given = Buffer.from(mac);
  let ok = false;
  for (const key of portalVerifySecrets()) {
    const expected = Buffer.from(portalLinkMac(key, barbershopId, clientId, exp, secret));
    if (expected.length === given.length && timingSafeEqual(expected, given)) ok = true;
  }
  if (!ok) return null;
  const expiresAtMs = parseInt(exp, 36);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) return null;
  return { clientId, secret };
}

/**
 * La liga completa. El token va DESPUÉS del «#»: el navegador no lo manda al
 * servidor, así que no queda en registros de visitas, en el Referer ni en la
 * vista previa de WhatsApp (que abre la dirección sin gastarla).
 */
export function portalLinkUrl(origin: string, slug: string, token: string): string {
  return `${portalAccountUrl(origin, slug)}/entrar#${token}`;
}

/**
 * Las 3 variables de dc_barber_cuenta_liga, EN ORDEN (Meta sustituye por
 * posición): cliente, barbería, liga.
 */
export function portalLinkWaParams(args: { clientName: string; shopName: string; url: string }): string[] {
  return [portalGreetingName(args.clientName), args.shopName, args.url];
}

// ── Lo que se le manda (o se le enseña a la barbería) ──────────────────

/** El «usuario» tal como se lee: el teléfono con espacios (999 260 2093). */
export function portalUserLabel(phone: string): string {
  return formatBarberPhone(phone) || phone;
}

/** Solo el primer nombre en el saludo («Hola Luis»), como las otras plantillas. */
export function portalGreetingName(name: string | null | undefined): string {
  const first = String(name ?? "").trim().split(/\s+/)[0] ?? "";
  return first || "cliente";
}

/** La liga a «Mi cuenta» de ESA barbería. `origin` sin «/» final. */
export function portalAccountUrl(origin: string, slug: string): string {
  return `${origin.replace(/\/+$/, "")}/b/${encodeURIComponent(slug)}/mi-cuenta`;
}

/**
 * Las 5 variables de dc_barber_acceso_cuenta, EN ORDEN (Meta sustituye por
 * posición): cliente, barbería, usuario, clave temporal, liga.
 */
export function portalAccessWaParams(args: {
  clientName: string;
  shopName: string;
  phone: string;
  password: string;
  url: string;
}): string[] {
  return [
    portalGreetingName(args.clientName),
    args.shopName,
    portalUserLabel(args.phone),
    args.password,
    args.url,
  ];
}

/** Por qué no salió el WhatsApp con el acceso (la pantalla lo traduce). */
export type PortalAccessWaMotivo =
  | "telefono" // el número no sirve para WhatsApp
  | "sin_whatsapp" // la barbería no tiene WhatsApp conectado
  | "sin_cupo" // se acabaron los mensajes del mes
  | "plantilla" // Meta: la plantilla no existe, no está aprobada o la rechazó
  | "no_entregable" // Meta: ese número no recibe WhatsApp
  | "limite_meta" // Meta: no lo entregó por sus topes de mensajes a ese cliente
  | "error"; // cualquier otra cosa

/** Códigos de Meta que significan «la plantilla no está lista». */
export const PORTAL_ACCESS_TEMPLATE_ERROR_CODES: readonly number[] = [
  132000, // parámetros que no cuadran con la aprobada
  132001, // no existe en ese idioma (no se dio de alta)
  132005, // texto traducido demasiado largo
  132007, // incumple la política de formato
  132012, // formato de parámetros
  132015, // pausada
  132016, // desactivada
];

/** Un error de Meta → el motivo que ve la barbería. */
export function portalAccessMotivoFromWaCode(code: number | null | undefined): PortalAccessWaMotivo {
  if (code == null) return "error";
  if (PORTAL_ACCESS_TEMPLATE_ERROR_CODES.includes(code)) return "plantilla";
  if (code === 131026) return "no_entregable";
  if (code === 131049 || code === 131050) return "limite_meta";
  if (code === 190) return "sin_whatsapp";
  return "error";
}

/** El código de Meta que quedó en errorMessage («(#131026) …»), o null. */
export function portalAccessCodeFromError(errorMessage: string | null | undefined): number | null {
  const m = /#(\d{3,6})/.exec(errorMessage ?? "");
  return m ? Number(m[1]) : null;
}

/**
 * Quita la contraseña de cualquier texto que se vaya a guardar (el mensaje
 * de error de Meta que queda en barber_messages.errorMessage). Meta no suele
 * repetir los parámetros, pero si algún día lo hace, no se guarda. La liga se
 * tapa aunque venga recortada («entrar#cmx40pb…»).
 */
export function scrubPortalSecret(text: string, secret: string): string {
  const clean = secret ? text.split(secret).join("••••••••") : text;
  return taparLigaCuenta(clean).replace(/entrar(#|%23)\S+/gi, "entrar$1•••");
}
