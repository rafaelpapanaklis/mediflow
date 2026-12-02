import { randomInt } from "crypto";
import { formatBarberPhone } from "@/lib/barber/phone-format";
import { PORTAL_SESSION_DAYS } from "@/lib/barber/portal-core";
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
  "Ya tienes cuenta. Entra con tu contraseña o pide a la barbería que te la restablezca.";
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
  if (code === 190) return "sin_whatsapp";
  return "error";
}

/**
 * Quita la contraseña de cualquier texto que se vaya a guardar (el mensaje
 * de error de Meta que queda en barber_messages.errorMessage). Meta no suele
 * repetir los parámetros, pero si algún día lo hace, no se guarda.
 */
export function scrubPortalSecret(text: string, secret: string): string {
  if (!secret) return text;
  return text.split(secret).join("••••••••");
}
