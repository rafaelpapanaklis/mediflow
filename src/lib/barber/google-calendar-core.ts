// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — Google Calendar por barbero (ws6-t1 · idea 14): lo PURO.
//
// Cada barbero conecta SU cuenta de Google desde Configuración («Tu Google
// Calendar») y DaleControl le escribe ahí sus citas: crear, mover, cancelar.
// Solo de DaleControl → Google; nunca se lee su calendario.
//
// Nada de aquí toca la base ni la red: variables de entorno, URLs de Google,
// la cookie del ida y vuelta del OAuth, el id del evento y su cuerpo. Lo de la
// base y la red vive en google-calendar.ts.
//
// Credenciales PROPIAS de barber (BARBER_GOOGLE_*): las del dental
// (GOOGLE_CLIENT_ID, GOOGLE_REDIRECT_URI…) aquí NO se leen, ni siquiera de
// respaldo. Sin las de barber, la tarjeta no aparece.
// ═══════════════════════════════════════════════════════════════════════

import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { BARBER_GOOGLE_API_BASE, BARBER_GOOGLE_CALLBACK_PATH } from "@/lib/barber/google-calendar-rutas";

// ── Rutas (en google-calendar-rutas.ts, sin imports, para el navegador) ─

export * from "@/lib/barber/google-calendar-rutas";

export const BARBER_GOOGLE_COOKIE = "dcb_google_oauth";
export const BARBER_GOOGLE_COOKIE_PATH = BARBER_GOOGLE_API_BASE;
export const BARBER_GOOGLE_COOKIE_MAX_AGE_S = 600;

// ── Google ──────────────────────────────────────────────────────────────

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
export const GOOGLE_EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars";

/**
 * El permiso de Calendar que se pide: `calendar.events` = crear, cambiar y
 * borrar eventos. Con él DaleControl PODRÍA leer eventos, pero el código solo
 * llama a insert/patch/delete de los eventos que él mismo creó (id propio).
 * `openid` + `email` solo para enseñar en la tarjeta qué cuenta quedó.
 */
export const BARBER_GOOGLE_SCOPE_EVENTS = "https://www.googleapis.com/auth/calendar.events";
export const BARBER_GOOGLE_SCOPES = ["openid", "email", BARBER_GOOGLE_SCOPE_EVENTS] as const;

/** Calendario donde se escriben las citas: el principal de la cuenta del barbero. */
export const BARBER_GOOGLE_CALENDAR_ID = "primary";

/** Tope de cada llamada a Google: una Google lenta no deja colgada la ruta. */
export const BARBER_GOOGLE_TIMEOUT_MS = 8_000;
/** Cuánto espera una ruta a Google antes de contestar (el resto sigue solo). */
export const BARBER_GOOGLE_WAIT_IN_ROUTE_MS = 1_500;
/** El access token se renueva si le queda menos de esto. */
export const BARBER_GOOGLE_REFRESH_MARGIN_MS = 60_000;
/** Al conectar se suben las citas futuras de estos días (y no más de N). */
export const BARBER_GOOGLE_BACKFILL_DAYS = 60;
export const BARBER_GOOGLE_BACKFILL_MAX = 200;

// ── Variables de entorno ────────────────────────────────────────────────

/** Variables que la función necesita (para la pantalla de diagnóstico y el reporte). */
export const BARBER_GOOGLE_ENV = [
  "BARBER_GOOGLE_CLIENT_ID",
  "BARBER_GOOGLE_CLIENT_SECRET",
  "DATA_ENCRYPTION_KEY",
] as const;

export interface ConfigGoogleBarber {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

type Env = Record<string, string | undefined>;

function baseApp(env: Env): string | null {
  const base = (env.NEXT_PUBLIC_APP_URL ?? env.NEXT_PUBLIC_SITE_URL ?? "").trim();
  return base ? base.replace(/\/+$/, "") : null;
}

/**
 * La redirect URI: BARBER_GOOGLE_REDIRECT_URI si está (tiene que ser IDÉNTICA
 * a la registrada en Google Cloud), si no el dominio de la app + el callback.
 */
export function redirectUriBarber(env: Env = process.env): string | null {
  const fija = env.BARBER_GOOGLE_REDIRECT_URI?.trim();
  if (fija) return fija;
  const base = baseApp(env);
  return base ? `${base}${BARBER_GOOGLE_CALLBACK_PATH}` : null;
}

export function cifradoListo(env: Env = process.env): boolean {
  return /^[0-9a-fA-F]{64}$/.test(env.DATA_ENCRYPTION_KEY ?? "");
}

/** Lo que falta para que DaleControl pueda conectar Google en barber ([] = listo). */
export function faltaParaGoogle(env: Env = process.env): string[] {
  const falta: string[] = [];
  if (!env.BARBER_GOOGLE_CLIENT_ID?.trim()) falta.push("BARBER_GOOGLE_CLIENT_ID");
  if (!env.BARBER_GOOGLE_CLIENT_SECRET?.trim()) falta.push("BARBER_GOOGLE_CLIENT_SECRET");
  if (!cifradoListo(env)) falta.push("DATA_ENCRYPTION_KEY");
  if (!redirectUriBarber(env)) falta.push("BARBER_GOOGLE_REDIRECT_URI");
  return falta;
}

/** null = sin credenciales completas: la tarjeta no se enseña y nada se sincroniza. */
export function configGoogleBarber(env: Env = process.env): ConfigGoogleBarber | null {
  if (faltaParaGoogle(env).length > 0) return null;
  return {
    clientId: env.BARBER_GOOGLE_CLIENT_ID!.trim(),
    clientSecret: env.BARBER_GOOGLE_CLIENT_SECRET!.trim(),
    redirectUri: redirectUriBarber(env)!,
  };
}

// ── OAuth: ida y vuelta ─────────────────────────────────────────────────

export function aleatorioUrl(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

/** PKCE S256: el challenge del verifier. */
export function retoPkce(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/**
 * URL a la que se manda al barbero. `access_type=offline` + `prompt=consent`
 * para que Google SIEMPRE devuelva refresh token (sin él, la conexión moriría
 * a la hora). `include_granted_scopes=false`: solo lo que aquí se pide.
 */
export function urlDeAutorizacion(cfg: ConfigGoogleBarber, state: string, verifier: string): string {
  const q = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    scope: BARBER_GOOGLE_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
    state,
    code_challenge: retoPkce(verifier),
    code_challenge_method: "S256",
  });
  return `${GOOGLE_AUTH_URL}?${q.toString()}`;
}

/** Lo que viaja en la cookie httpOnly mientras el barbero está en Google. */
export interface IdaGoogleBarber {
  state: string;
  verifier: string;
  barbershopId: string;
  barberUserId: string;
  barberId: string;
}

export function empacarIda(ida: IdaGoogleBarber): string {
  return Buffer.from(JSON.stringify(ida), "utf8").toString("base64url");
}

export function desempacarIda(valor: string | null | undefined): IdaGoogleBarber | null {
  if (!valor) return null;
  try {
    const o = JSON.parse(Buffer.from(valor, "base64url").toString("utf8")) as Partial<IdaGoogleBarber>;
    const campos = [o.state, o.verifier, o.barbershopId, o.barberUserId, o.barberId];
    if (campos.every((c) => typeof c === "string" && c.length > 0)) {
      return {
        state: o.state!,
        verifier: o.verifier!,
        barbershopId: o.barbershopId!,
        barberUserId: o.barberUserId!,
        barberId: o.barberId!,
      };
    }
  } catch {
    /* cookie rota = sin ida */
  }
  return null;
}

/** Comparación del `state` en tiempo constante. */
export function mismoState(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** ¿Google concedió el permiso de eventos? (al autorizar se puede desmarcar). */
export function permisoConcedido(scope: string | null | undefined): boolean {
  if (typeof scope !== "string" || !scope.trim()) return false;
  return scope.split(/\s+/).includes(BARBER_GOOGLE_SCOPE_EVENTS);
}

/** Correo de la cuenta a partir del id_token (solo se lee `email`; Google ya lo firmó y vino por TLS de su token endpoint). */
export function correoDelIdToken(idToken: string | null | undefined): string | null {
  if (!idToken) return null;
  const partes = idToken.split(".");
  if (partes.length < 2) return null;
  try {
    const o = JSON.parse(Buffer.from(partes[1], "base64url").toString("utf8")) as { email?: unknown };
    return typeof o.email === "string" && o.email.includes("@") ? o.email.slice(0, 320) : null;
  } catch {
    return null;
  }
}

// ── Evento ──────────────────────────────────────────────────────────────

/**
 * Id del evento en Google: determinista por (barbero, cita). Un reintento o
 * dos sincronizaciones a la vez dan 409 en vez de un duplicado. Google exige
 * base32hex (a-v, 0-9), 5–1024 caracteres: el hex de un hash lo cumple. Lleva
 * al barbero dentro: si la cita pasa a otro barbero, en su calendario es otro
 * evento (y el del primero se borra).
 */
export function idEventoBarber(barberId: string, appointmentId: string): string {
  return "dcb" + createHash("sha256").update(`${barberId}:${appointmentId}`).digest("hex").slice(0, 40);
}

/** Estados en los que la cita YA NO debe estar en el Google del barbero. */
const ESTADOS_FUERA = new Set(["CANCELLED"]);

export interface CitaParaGoogle {
  id: string;
  barbershopId: string;
  barberId: string | null;
  status: string;
  startAt: Date;
  endAt: Date;
  clientName: string | null;
  services: string[];
  notes?: string | null;
}

export interface TiendaParaGoogle {
  name: string;
  timezone: string | null;
  address?: string | null;
}

/** ¿Esta cita debe vivir en el Google de su barbero? */
export function citaVaAGoogle(cita: Pick<CitaParaGoogle, "status" | "barberId"> | null): boolean {
  return !!cita && !!cita.barberId && !ESTADOS_FUERA.has(cita.status);
}

export type IdiomaGoogle = "es" | "en";

const TEXTOS = {
  es: {
    cliente: "Cliente",
    servicios: "Servicios",
    sinNombre: "Cliente",
    pendiente: "por confirmar",
    pie: "Cita de DaleControl. Para moverla o cancelarla, hazlo en DaleControl: los cambios hechos aquí no se copian de vuelta.",
  },
  en: {
    cliente: "Client",
    servicios: "Services",
    sinNombre: "Client",
    pendiente: "pending",
    pie: "DaleControl appointment. To move or cancel it, do it in DaleControl: changes made here are not copied back.",
  },
} as const;

/**
 * Cuerpo del evento. Solo nombre del cliente y servicios (nada de teléfono,
 * notas ni precios: el calendario personal del barbero no es el panel).
 * Sin invitados: Google no le manda correo a nadie.
 */
export function cuerpoEvento(
  cita: CitaParaGoogle,
  tienda: TiendaParaGoogle,
  idioma: IdiomaGoogle = "es",
): Record<string, unknown> {
  const tx = TEXTOS[idioma] ?? TEXTOS.es;
  const nombre = (cita.clientName ?? "").trim() || tx.sinNombre;
  const servicios = cita.services.map((s) => s.trim()).filter(Boolean);
  const pendiente = cita.status === "PENDING" ? ` (${tx.pendiente})` : "";
  const summary = `${nombre}${servicios.length ? ` · ${servicios.join(", ")}` : ""}${pendiente}`.slice(0, 250);
  const lineas = [
    `${tx.cliente}: ${nombre}`,
    servicios.length ? `${tx.servicios}: ${servicios.join(", ")}` : null,
    tienda.name ? tienda.name : null,
    "",
    tx.pie,
  ].filter((l): l is string => l !== null);
  const tz = tienda.timezone || "America/Mexico_City";
  return {
    summary,
    description: lineas.join("\n").slice(0, 2000),
    ...(tienda.address ? { location: tienda.address.slice(0, 500) } : {}),
    start: { dateTime: cita.startAt.toISOString(), timeZone: tz },
    end: { dateTime: cita.endAt.toISOString(), timeZone: tz },
    status: "confirmed",
    // Para reconocer en Google de qué barbería y cita es cada evento.
    extendedProperties: {
      private: { dalecontrolBarbershopId: cita.barbershopId, dalecontrolAppointmentId: cita.id },
    },
  };
}

// ── Qué hacer con una cita ──────────────────────────────────────────────

/** Dónde está HOY la cita en Google (fila de barber_google_calendar_events). */
export interface EventoGuardado {
  barberId: string;
  googleEventId: string;
  calendarId: string;
}

export type PasoGoogle =
  | { tipo: "borrar"; barberId: string; googleEventId: string; calendarId: string }
  | { tipo: "crear"; barberId: string; googleEventId: string }
  | { tipo: "actualizar"; barberId: string; googleEventId: string; calendarId: string };

/**
 * Los pasos para dejar Google igual que la cita AHORA:
 *  · ya no va (cancelada, sin barbero, el barbero no tiene Google) y estaba → borrar;
 *  · cambió de barbero → borrar del primero y crear en el nuevo;
 *  · mismo barbero y ya estaba → actualizar (hora, servicios, estado);
 *  · no estaba → crear.
 * `conectado(barberId)` dice si ESE barbero tiene Google conectado.
 */
export function pasosParaCita(
  cita: Pick<CitaParaGoogle, "id" | "status" | "barberId"> | null,
  guardado: EventoGuardado | null,
  conectado: (barberId: string) => boolean,
): PasoGoogle[] {
  const pasos: PasoGoogle[] = [];
  const destino = cita && citaVaAGoogle(cita) && conectado(cita.barberId!) ? cita.barberId! : null;
  if (guardado && guardado.barberId !== destino) {
    pasos.push({ tipo: "borrar", ...guardado });
  }
  if (destino && cita) {
    if (guardado && guardado.barberId === destino) {
      pasos.push({ tipo: "actualizar", ...guardado });
    } else {
      pasos.push({ tipo: "crear", barberId: destino, googleEventId: idEventoBarber(destino, cita.id) });
    }
  }
  return pasos;
}

// ── Errores de Google ───────────────────────────────────────────────────

export class GoogleHttpError extends Error {
  readonly status: number;
  readonly reason: string | null;
  constructor(status: number, reason: string | null, message?: string) {
    super(message ?? `Google respondió ${status}${reason ? ` (${reason})` : ""}`);
    this.name = "GoogleHttpError";
    this.status = status;
    this.reason = reason;
  }
}

/** El refresh token ya no sirve (lo revocaron, cambió la contraseña, 6 meses sin uso…): hay que reconectar. */
export class GoogleReconectarError extends Error {
  constructor(motivo: string) {
    super(`La conexión con Google ya no sirve: ${motivo}`);
    this.name = "GoogleReconectarError";
  }
}

export function esNoExiste(err: unknown): boolean {
  return err instanceof GoogleHttpError && (err.status === 404 || err.status === 410);
}
