// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — Google Calendar por barbero (ws6-t1 · idea 14).
//
// Es el ÚNICO módulo de barber que toca los tokens de Google. Reglas (las
// mismas que Meta y Mercado Pago en barber):
//   · los tokens se guardan CIFRADOS (src/lib/crypto/envelope.ts); sin
//     DATA_ENCRYPTION_KEY no se guardan, y uno que no se puede abrir es
//     «vuelve a conectar», nunca un error de la página;
//   · jamás salen hacia la pantalla ni la API (el estado lleva el correo de
//     la cuenta y nada más), y jamás se escriben en un log.
//
// Solo DaleControl → Google: crear, mover y cancelar eventos que el propio
// DaleControl creó (id propio). Nunca se lista ni se lee el calendario.
//
// Cualquier cambio de una cita llama a `sincronizarCitaGoogleEnSegundoPlano`
// DESPUÉS de guardar: lee la cita como está AHORA y deja a Google igual
// (idempotente; da igual cuántas veces se llame). Nunca lanza ni tumba la
// operación del panel: si Google falla, la cita se guardó igual.
//
// Sin credenciales (BARBER_GOOGLE_*) no hace NI UNA consulta. Sin las tablas
// (sql/barber_google_calendar.sql) se calla. SQL crudo y sin `server-only`
// (precedente: mercadopago.ts) para no regenerar Prisma y que tsx lo cargue.
// ═══════════════════════════════════════════════════════════════════════

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decryptField, encryptField } from "@/lib/crypto/envelope";
import { isMissingTableError, isSchemaBehindError } from "@/lib/barber/db-errors";
import {
  BARBER_GOOGLE_BACKFILL_DAYS,
  BARBER_GOOGLE_BACKFILL_MAX,
  BARBER_GOOGLE_CALENDAR_ID,
  BARBER_GOOGLE_REFRESH_MARGIN_MS,
  BARBER_GOOGLE_TIMEOUT_MS,
  BARBER_GOOGLE_WAIT_IN_ROUTE_MS,
  GOOGLE_EVENTS_URL,
  GOOGLE_REVOKE_URL,
  GOOGLE_TOKEN_URL,
  GoogleHttpError,
  GoogleReconectarError,
  configGoogleBarber,
  correoDelIdToken,
  cuerpoEvento,
  esNoExiste,
  faltaParaGoogle,
  pasosParaCita,
  type CitaParaGoogle,
  type ConfigGoogleBarber,
  type EventoGuardado,
  type IdiomaGoogle,
  type PasoGoogle,
  type TiendaParaGoogle,
} from "@/lib/barber/google-calendar-core";

/** La tabla (o una columna) que todavía no existe: el SQL va por detrás del deploy. */
export function faltaTabla(e: unknown): boolean {
  return isMissingTableError(e) || isSchemaBehindError(e);
}

/** Marca de `last_error` para «el refresh token ya no sirve». */
export const ERROR_RECONECTAR = "reconectar";

// ── Puertos (la base) ───────────────────────────────────────────────────

export interface FilaCuentaGoogle {
  barber_id: string;
  barbershop_id: string;
  google_email: string | null;
  /** Cifrados. */
  access_token: string | null;
  refresh_token: string | null;
  token_expires_at: Date | null;
  connected_at: Date | null;
  last_error: string | null;
  last_error_at: Date | null;
  last_sync_at: Date | null;
  /** barber_users.id de quien conectó (ws6-t2 r2). Opcional: los dobles viejos no lo traen. */
  connected_by_id?: string | null;
}

export interface CitaConTienda {
  cita: CitaParaGoogle;
  tienda: TiendaParaGoogle;
  idioma: IdiomaGoogle;
}

export interface NuevaConexion {
  barberId: string;
  barbershopId: string;
  barberUserId: string;
  email: string | null;
  scope: string | null;
  /** Ya cifrados. */
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}

/**
 * Todo lo que el módulo le pide a la base. Las pruebas pasan una base en
 * memoria; la de verdad (`puertosPrisma`) es SQL crudo sobre las dos tablas
 * de sql/barber_google_calendar.sql + Prisma para la cita.
 * Cada lectura que pide una tabla que no existe LANZA el error de Prisma
 * (P2010/42P01): quien llama lo convierte en «sin tabla».
 */
export interface PuertosGoogle {
  leerCuenta(barberId: string): Promise<FilaCuentaGoogle | null>;
  guardarConexion(c: NuevaConexion, ahora: Date): Promise<void>;
  /**
   * Pone tokens en NULL; devuelve si había algo conectado. Con `solo` (ws6-t2
   * r2 m1), únicamente si la conexión sigue siendo la que se leyó: la conectó
   * esa cuenta y con ese refresh token (si otra persona la rehízo, no se toca).
   */
  desconectar(barberId: string, ahora: Date, solo?: { connectedById: string; refreshLeido: string }): Promise<boolean>;
  /** Guarda el access token renovado SOLO si el refresh token sigue siendo el leído. */
  guardarAccessToken(barberId: string, refreshLeido: string, access: string, expiresAt: Date, ahora: Date): Promise<boolean>;
  marcarError(barberId: string, error: string | null, ahora: Date): Promise<void>;
  /** La cita de ESA barbería (null si no existe o es de otra). */
  leerCita(barbershopId: string, appointmentId: string): Promise<CitaConTienda | null>;
  leerEvento(barbershopId: string, appointmentId: string): Promise<EventoGuardado | null>;
  guardarEvento(barbershopId: string, appointmentId: string, ev: EventoGuardado, ahora: Date): Promise<void>;
  quitarEvento(barbershopId: string, appointmentId: string): Promise<void>;
  quitarEventosDelBarbero(barberId: string): Promise<void>;
  /** Citas futuras (no canceladas) de ese barbero en esa sede, por orden. */
  citasFuturas(barbershopId: string, barberId: string, desde: Date, hasta: Date, max: number): Promise<string[]>;
  /**
   * Eventos guardados de ese barbero cuya cita EMPIEZA desde `desde` (ws6-t1,
   * eliminar barbero). Opcional para no romper los dobles que ya existen.
   */
  eventosFuturosDelBarbero?(barberId: string, desde: Date, max: number): Promise<Array<{ googleEventId: string; calendarId: string }>>;
}

type Db = typeof prisma;

export function puertosPrisma(db: Db = prisma): PuertosGoogle {
  return {
    async leerCuenta(barberId) {
      if (!barberId) return null;
      const filas = await db.$queryRaw<FilaCuentaGoogle[]>(Prisma.sql`
        SELECT barber_id, barbershop_id, google_email, access_token, refresh_token, token_expires_at,
               connected_at, last_error, last_error_at, last_sync_at, connected_by_id
          FROM barber_google_calendar_accounts
         WHERE barber_id = ${barberId}
      `);
      return filas[0] ?? null;
    },

    async guardarConexion(c, ahora) {
      await db.$executeRaw(Prisma.sql`
        INSERT INTO barber_google_calendar_accounts
          (barber_id, barbershop_id, connected_by_id, google_email, access_token, refresh_token,
           token_expires_at, scope, connected_at, disconnected_at, last_error, last_error_at, updated_at)
        VALUES
          (${c.barberId}, ${c.barbershopId}, ${c.barberUserId}, ${c.email}, ${c.accessToken}, ${c.refreshToken},
           ${c.expiresAt}, ${c.scope}, ${ahora}, NULL, NULL, NULL, ${ahora})
        ON CONFLICT (barber_id) DO UPDATE SET
          barbershop_id    = EXCLUDED.barbershop_id,
          connected_by_id  = EXCLUDED.connected_by_id,
          google_email     = EXCLUDED.google_email,
          access_token     = EXCLUDED.access_token,
          refresh_token    = EXCLUDED.refresh_token,
          token_expires_at = EXCLUDED.token_expires_at,
          scope            = EXCLUDED.scope,
          connected_at     = EXCLUDED.connected_at,
          disconnected_at  = NULL,
          last_error       = NULL,
          last_error_at    = NULL,
          updated_at       = EXCLUDED.updated_at
      `);
    },

    async desconectar(barberId, ahora, solo) {
      const n = await db.$executeRaw(Prisma.sql`
        UPDATE barber_google_calendar_accounts
           SET access_token = NULL, refresh_token = NULL, token_expires_at = NULL,
               disconnected_at = ${ahora}, last_error = NULL, last_error_at = NULL, updated_at = ${ahora}
         WHERE barber_id = ${barberId} AND refresh_token IS NOT NULL
           ${solo ? Prisma.sql`AND connected_by_id = ${solo.connectedById} AND refresh_token = ${solo.refreshLeido}` : Prisma.empty}
      `);
      return n > 0;
    },

    async guardarAccessToken(barberId, refreshLeido, access, expiresAt, ahora) {
      const n = await db.$executeRaw(Prisma.sql`
        UPDATE barber_google_calendar_accounts
           SET access_token = ${access}, token_expires_at = ${expiresAt}, updated_at = ${ahora}
         WHERE barber_id = ${barberId} AND refresh_token = ${refreshLeido}
      `);
      return n === 1;
    },

    async marcarError(barberId, error, ahora) {
      if (error === null) {
        await db.$executeRaw(Prisma.sql`
          UPDATE barber_google_calendar_accounts
             SET last_error = NULL, last_error_at = NULL, last_sync_at = ${ahora}
           WHERE barber_id = ${barberId}
        `);
        return;
      }
      await db.$executeRaw(Prisma.sql`
        UPDATE barber_google_calendar_accounts
           SET last_error = ${error.slice(0, 300)}, last_error_at = ${ahora}
         WHERE barber_id = ${barberId}
      `);
    },

    async leerCita(barbershopId, appointmentId) {
      if (!barbershopId || !appointmentId) return null; // regla (c): sin tenant no se consulta
      const a = await db.barberAppointment.findFirst({
        where: { id: appointmentId, barbershopId },
        select: {
          id: true,
          barbershopId: true,
          barberId: true,
          status: true,
          startAt: true,
          endAt: true,
          clientName: true,
          client: { select: { name: true } },
          services: { select: { service: { select: { name: true } } }, orderBy: { createdAt: "asc" } },
          barbershop: { select: { name: true, timezone: true, address: true, locale: true } },
        },
      });
      if (!a) return null;
      const clientName = a.client?.name ?? a.clientName ?? null;
      return {
        cita: {
          id: a.id,
          barbershopId: a.barbershopId,
          barberId: a.barberId,
          status: String(a.status),
          startAt: a.startAt,
          endAt: a.endAt,
          clientName,
          services: a.services.map((s) => s.service?.name ?? "").filter(Boolean),
        },
        tienda: { name: a.barbershop.name, timezone: a.barbershop.timezone, address: a.barbershop.address },
        idioma: a.barbershop.locale === "en" ? "en" : "es",
      };
    },

    async leerEvento(barbershopId, appointmentId) {
      if (!barbershopId || !appointmentId) return null;
      const filas = await db.$queryRaw<{ barber_id: string; google_event_id: string; calendar_id: string }[]>(Prisma.sql`
        SELECT barber_id, google_event_id, calendar_id
          FROM barber_google_calendar_events
         WHERE appointment_id = ${appointmentId} AND barbershop_id = ${barbershopId}
      `);
      const f = filas[0];
      return f ? { barberId: f.barber_id, googleEventId: f.google_event_id, calendarId: f.calendar_id } : null;
    },

    async guardarEvento(barbershopId, appointmentId, ev, ahora) {
      await db.$executeRaw(Prisma.sql`
        INSERT INTO barber_google_calendar_events
          (appointment_id, barbershop_id, barber_id, google_event_id, calendar_id, synced_at)
        VALUES (${appointmentId}, ${barbershopId}, ${ev.barberId}, ${ev.googleEventId}, ${ev.calendarId}, ${ahora})
        ON CONFLICT (appointment_id) DO UPDATE SET
          barber_id = EXCLUDED.barber_id,
          google_event_id = EXCLUDED.google_event_id,
          calendar_id = EXCLUDED.calendar_id,
          synced_at = EXCLUDED.synced_at
      `);
    },

    async quitarEvento(barbershopId, appointmentId) {
      await db.$executeRaw(Prisma.sql`
        DELETE FROM barber_google_calendar_events
         WHERE appointment_id = ${appointmentId} AND barbershop_id = ${barbershopId}
      `);
    },

    async quitarEventosDelBarbero(barberId) {
      await db.$executeRaw(Prisma.sql`
        DELETE FROM barber_google_calendar_events WHERE barber_id = ${barberId}
      `);
    },

    async citasFuturas(barbershopId, barberId, desde, hasta, max) {
      if (!barbershopId || !barberId) return [];
      const filas = await db.barberAppointment.findMany({
        where: { barbershopId, barberId, startAt: { gte: desde, lt: hasta }, status: { not: "CANCELLED" } },
        select: { id: true },
        orderBy: { startAt: "asc" },
        take: max,
      });
      return filas.map((f) => f.id);
    },

    async eventosFuturosDelBarbero(barberId, desde, max) {
      if (!barberId) return [];
      const filas = await db.$queryRaw<Array<{ google_event_id: string; calendar_id: string | null }>>(Prisma.sql`
        SELECT e.google_event_id, e.calendar_id
          FROM barber_google_calendar_events e
          JOIN barber_appointments a ON a.id = e.appointment_id
         WHERE e.barber_id = ${barberId} AND a."startAt" >= ${desde}
         ORDER BY a."startAt" ASC
         LIMIT ${max}
      `);
      return filas.map((f) => ({ googleEventId: f.google_event_id, calendarId: f.calendar_id || BARBER_GOOGLE_CALENDAR_ID }));
    },
  };
}

// ── Dependencias (las pruebas cambian red, reloj y base) ────────────────

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface DepsGoogle {
  puertos: PuertosGoogle;
  fetch: FetchLike;
  ahora: () => Date;
  config: () => ConfigGoogleBarber | null;
  timeoutMs: number;
}

export const depsReales: DepsGoogle = {
  puertos: puertosPrisma(),
  fetch: (url, init) => fetch(url, init),
  ahora: () => new Date(),
  config: () => configGoogleBarber(),
  timeoutMs: BARBER_GOOGLE_TIMEOUT_MS,
};

function deps(over?: Partial<DepsGoogle>): DepsGoogle {
  return over ? { ...depsReales, ...over } : depsReales;
}

// ── Red ─────────────────────────────────────────────────────────────────

function conTope(d: DepsGoogle, init: RequestInit): RequestInit {
  const t = (AbortSignal as unknown as { timeout?: (ms: number) => AbortSignal }).timeout;
  return t ? { ...init, signal: t(d.timeoutMs) } : init;
}

async function errorDe(res: Response): Promise<GoogleHttpError> {
  let reason: string | null = null;
  try {
    const j = (await res.json()) as {
      error?: string | { message?: string; errors?: { reason?: string }[]; status?: string };
      error_description?: string;
    };
    if (typeof j?.error === "string") reason = j.error;
    else if (j?.error) reason = j.error.errors?.[0]?.reason ?? j.error.status ?? null;
  } catch {
    /* sin cuerpo JSON */
  }
  return new GoogleHttpError(res.status, reason);
}

export interface TokensGoogle {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  scope: string | null;
  idToken: string | null;
}

async function pedirTokens(d: DepsGoogle, form: Record<string, string>): Promise<TokensGoogle> {
  const res = await d.fetch(GOOGLE_TOKEN_URL, conTope(d, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  }));
  if (!res.ok) throw await errorDe(res);
  const j = (await res.json()) as Record<string, unknown>;
  if (typeof j.access_token !== "string" || !j.access_token) throw new GoogleHttpError(502, "sin_access_token");
  return {
    accessToken: j.access_token,
    refreshToken: typeof j.refresh_token === "string" && j.refresh_token ? j.refresh_token : null,
    expiresIn: typeof j.expires_in === "number" && j.expires_in > 0 ? j.expires_in : 3600,
    scope: typeof j.scope === "string" ? j.scope : null,
    idToken: typeof j.id_token === "string" ? j.id_token : null,
  };
}

/** Canjea el `code` del callback (con el verifier de PKCE). */
export async function canjearCodigo(
  code: string,
  verifier: string,
  over?: Partial<DepsGoogle>,
): Promise<TokensGoogle> {
  const d = deps(over);
  const cfg = d.config();
  if (!cfg) throw new Error("Google sin configurar");
  return pedirTokens(d, {
    code,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: cfg.redirectUri,
    grant_type: "authorization_code",
    code_verifier: verifier,
  });
}

/** Descifra; null si falta la llave, cambió o el dato está roto (se loguea SIN el dato). */
function abrir(valor: string | null | undefined, barberId: string): string | null {
  if (!valor) return null;
  try {
    return decryptField(valor);
  } catch {
    console.error(`[barber-google] token ilegible (barbero ${barberId}): ¿falta o cambió DATA_ENCRYPTION_KEY?`);
    return null;
  }
}

/** ¿La cuenta puede escribir? (tiene tokens y no está marcada para reconectar) */
export function cuentaUtil(fila: FilaCuentaGoogle | null): boolean {
  return !!fila?.refresh_token && fila.last_error !== ERROR_RECONECTAR;
}

/**
 * Un access token listo para usar. Renueva si le queda menos de un minuto o
 * si `forzar` (Google contestó 401). LANZA GoogleReconectarError si el
 * refresh token ya no sirve (y lo deja marcado para que la tarjeta pida
 * reconectar), o GoogleHttpError si Google falló por otra cosa.
 */
async function tokenDe(d: DepsGoogle, fila: FilaCuentaGoogle, forzar = false): Promise<string> {
  const barberId = fila.barber_id;
  const refresh = abrir(fila.refresh_token, barberId);
  if (!refresh) {
    await d.puertos.marcarError(barberId, ERROR_RECONECTAR, d.ahora());
    throw new GoogleReconectarError("token ilegible");
  }
  const ahora = d.ahora();
  const access = abrir(fila.access_token, barberId);
  const vence = fila.token_expires_at?.getTime() ?? 0;
  if (!forzar && access && vence - ahora.getTime() > BARBER_GOOGLE_REFRESH_MARGIN_MS) return access;

  const cfg = d.config();
  if (!cfg) throw new Error("Google sin configurar");
  let nuevos: TokensGoogle;
  try {
    nuevos = await pedirTokens(d, {
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: refresh,
      grant_type: "refresh_token",
    });
  } catch (e) {
    // invalid_grant = revocado, contraseña cambiada, 6 meses sin uso, app en
    // modo «Testing» (7 días)… Solo se arregla volviendo a conectar. Un 401
    // `invalid_client` NO es del barbero (credenciales de DaleControl mal
    // puestas): no se le marca «reconectar», se registra como fallo.
    if (e instanceof GoogleHttpError && e.reason === "invalid_grant") {
      await d.puertos.marcarError(barberId, ERROR_RECONECTAR, d.ahora());
      throw new GoogleReconectarError(e.reason ?? String(e.status));
    }
    throw e;
  }
  const expira = new Date(ahora.getTime() + nuevos.expiresIn * 1000);
  const cifrado = encryptField(nuevos.accessToken);
  if (cifrado && fila.refresh_token) {
    // Solo si sigue la MISMA conexión (si el barbero reconectó a la vez, gana la suya).
    await d.puertos.guardarAccessToken(barberId, fila.refresh_token, cifrado, expira, ahora).catch(() => false);
  }
  return nuevos.accessToken;
}

/** Una llamada a Calendar con el token del barbero; un 401 renueva UNA vez y reintenta. */
async function llamarCalendar(
  d: DepsGoogle,
  fila: FilaCuentaGoogle,
  method: "POST" | "PATCH" | "DELETE",
  url: string,
  body?: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const una = async (token: string) =>
    d.fetch(url, conTope(d, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }));
  let res = await una(await tokenDe(d, fila));
  if (res.status === 401) res = await una(await tokenDe(d, fila, true));
  if (!res.ok) throw await errorDe(res);
  if (res.status === 204) return null;
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const urlEventos = (calendarId: string) => `${GOOGLE_EVENTS_URL}/${encodeURIComponent(calendarId)}/events`;
const urlEvento = (calendarId: string, eventId: string) =>
  `${urlEventos(calendarId)}/${encodeURIComponent(eventId)}`;
// Nunca se avisa a invitados (no hay): sendUpdates=none.
const SIN_AVISOS = "?sendUpdates=none";

// ── Sincronizar una cita ────────────────────────────────────────────────

export type ResultadoSyncGoogle =
  | { estado: "ok"; pasos: PasoGoogle["tipo"][] }
  | { estado: "omitido"; motivo: "plataforma" | "sin_tabla" | "sin_cambios" }
  | { estado: "fallo"; motivo: "reconectar" | "google" | "interno" };

/** Crea el evento con el id propio; si ya existe (409), lo pone al día. Devuelve el id con el que quedó. */
async function crearEvento(
  d: DepsGoogle,
  fila: FilaCuentaGoogle,
  eventId: string,
  cuerpo: Record<string, unknown>,
): Promise<string> {
  const cal = BARBER_GOOGLE_CALENDAR_ID;
  try {
    await llamarCalendar(d, fila, "POST", urlEventos(cal) + SIN_AVISOS, {
      id: eventId,
      ...cuerpo,
      reminders: { useDefault: true },
    });
    return eventId;
  } catch (e) {
    if (!(e instanceof GoogleHttpError) || e.status !== 409) throw e;
  }
  try {
    await llamarCalendar(d, fila, "PATCH", urlEvento(cal, eventId) + SIN_AVISOS, cuerpo);
    return eventId;
  } catch (e) {
    if (!esNoExiste(e)) throw e;
  }
  // El id quedó «usado» en Google por un evento ya purgado: uno nuevo con id de Google.
  const r = await llamarCalendar(d, fila, "POST", urlEventos(cal) + SIN_AVISOS, {
    ...cuerpo,
    reminders: { useDefault: true },
  });
  const id = typeof r?.id === "string" ? r.id : null;
  if (!id) throw new GoogleHttpError(502, "sin_id");
  return id;
}

/**
 * Deja Google igual que la cita AHORA (la crea, la mueve o la borra). Nunca
 * lanza. `barbershopId` sale SIEMPRE del servidor (sesión o la propia fila
 * de la cita), nunca del cliente.
 */
export async function sincronizarCitaGoogle(
  barbershopId: string,
  appointmentId: string,
  over?: Partial<DepsGoogle>,
): Promise<ResultadoSyncGoogle> {
  const d = deps(over);
  if (!d.config()) return { estado: "omitido", motivo: "plataforma" };
  if (!barbershopId || !appointmentId) return { estado: "omitido", motivo: "sin_cambios" };
  const p = d.puertos;
  try {
    let guardado: EventoGuardado | null;
    try {
      guardado = await p.leerEvento(barbershopId, appointmentId);
    } catch (e) {
      if (faltaTabla(e)) return { estado: "omitido", motivo: "sin_tabla" };
      throw e;
    }
    const leida = await p.leerCita(barbershopId, appointmentId);
    const cita = leida?.cita ?? null;

    const cuentas = new Map<string, FilaCuentaGoogle | null>();
    const cuenta = async (barberId: string) => {
      if (!cuentas.has(barberId)) cuentas.set(barberId, await p.leerCuenta(barberId));
      return cuentas.get(barberId) ?? null;
    };
    if (cita?.barberId) await cuenta(cita.barberId);
    const pasos = pasosParaCita(cita, guardado, (id) => cuentaUtil(cuentas.get(id) ?? null));
    if (pasos.length === 0) return { estado: "omitido", motivo: "sin_cambios" };

    const hechos: PasoGoogle["tipo"][] = [];
    for (const paso of pasos) {
      const fila = await cuenta(paso.barberId);
      try {
        if (paso.tipo === "borrar") {
          if (cuentaUtil(fila)) {
            try {
              await llamarCalendar(d, fila!, "DELETE", urlEvento(paso.calendarId, paso.googleEventId) + SIN_AVISOS);
            } catch (e) {
              if (!esNoExiste(e)) throw e; // ya no estaba: lo que se quería
            }
          }
          // Sin Google conectado no hay con qué borrarlo: se olvida el vínculo.
          await p.quitarEvento(barbershopId, appointmentId);
        } else if (leida) {
          const cuerpo = cuerpoEvento(leida.cita, leida.tienda, leida.idioma);
          let id = paso.googleEventId;
          if (paso.tipo === "actualizar") {
            try {
              await llamarCalendar(d, fila!, "PATCH", urlEvento(paso.calendarId, id) + SIN_AVISOS, cuerpo);
            } catch (e) {
              if (!esNoExiste(e)) throw e;
              id = await crearEvento(d, fila!, id, cuerpo);
            }
          } else {
            id = await crearEvento(d, fila!, id, cuerpo);
          }
          await p.guardarEvento(barbershopId, appointmentId, {
            barberId: paso.barberId,
            googleEventId: id,
            calendarId: BARBER_GOOGLE_CALENDAR_ID,
          }, d.ahora());
        }
        hechos.push(paso.tipo);
        // Solo si de verdad se habló con SU Google: una cuenta en «reconectar»
        // a la que solo se le olvidó un vínculo sigue en «reconectar».
        if (cuentaUtil(fila)) {
          await p.marcarError(paso.barberId, null, d.ahora()).catch(() => undefined);
        }
      } catch (e) {
        if (e instanceof GoogleReconectarError) return { estado: "fallo", motivo: "reconectar" };
        const msg = e instanceof GoogleHttpError ? e.message : "error de red";
        console.error(`[barber-google] cita ${appointmentId} (${paso.tipo}) falló: ${msg}`);
        await p.marcarError(paso.barberId, msg, d.ahora()).catch(() => undefined);
        return { estado: "fallo", motivo: e instanceof GoogleHttpError ? "google" : "interno" };
      }
    }
    return { estado: "ok", pasos: hechos };
  } catch (e) {
    if (faltaTabla(e)) return { estado: "omitido", motivo: "sin_tabla" };
    console.error(`[barber-google] cita ${appointmentId}: ${(e as Error)?.message ?? e}`);
    return { estado: "fallo", motivo: "interno" };
  }
}

/** Mantiene viva la función de Vercel hasta que termine `tarea`, aunque ya haya contestado. */
function mantenerVivo(tarea: Promise<unknown>): void {
  try {
    // Lo mismo que `waitUntil` de @vercel/functions, sin la dependencia.
    const ctx = (globalThis as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } } | undefined>)[
      Symbol.for("@vercel/request-context")
    ]?.get?.();
    ctx?.waitUntil?.(tarea);
  } catch {
    /* fuera de Vercel no hay contexto: el proceso sigue vivo solo */
  }
}

/**
 * Lo que llaman las rutas DESPUÉS de guardar una cita (alta, mover, cambio de
 * barbero, cancelar…). Espera a Google como mucho ~1.5 s y el resto sigue en
 * segundo plano. Sin credenciales vuelve al instante sin consultar nada.
 * Nunca lanza. Varias citas (p. ej. una reserva de grupo): en orden.
 */
export async function sincronizarCitaGoogleEnSegundoPlano(
  barbershopId: string | null | undefined,
  appointmentIds: string | readonly (string | null | undefined)[],
  opts: { esperarMs?: number } & { deps?: Partial<DepsGoogle> } = {},
): Promise<void> {
  try {
    const d = deps(opts.deps);
    if (!barbershopId || !d.config()) return;
    const ids = (Array.isArray(appointmentIds) ? appointmentIds : [appointmentIds]).filter(
      (x): x is string => typeof x === "string" && x.length > 0,
    );
    if (ids.length === 0) return;
    const tarea = (async () => {
      for (const id of ids) await sincronizarCitaGoogle(barbershopId, id, opts.deps);
    })().catch(() => undefined);
    mantenerVivo(tarea);
    let t: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        tarea,
        new Promise<void>((res) => {
          t = setTimeout(res, opts.esperarMs ?? BARBER_GOOGLE_WAIT_IN_ROUTE_MS);
        }),
      ]);
    } finally {
      if (t) clearTimeout(t);
    }
  } catch {
    /* nunca tumba a quien llama */
  }
}

/**
 * Al conectar: sube las citas futuras del barbero (60 días, máx. 200), una
 * por una. Idempotente (id propio por cita): repetirlo no duplica.
 */
export async function subirCitasFuturas(
  barbershopId: string,
  barberId: string,
  over?: Partial<DepsGoogle>,
): Promise<{ subidas: number; fallos: number }> {
  const d = deps(over);
  let subidas = 0;
  let fallos = 0;
  try {
    const desde = d.ahora();
    const hasta = new Date(desde.getTime() + BARBER_GOOGLE_BACKFILL_DAYS * 86_400_000);
    const ids = await d.puertos.citasFuturas(barbershopId, barberId, desde, hasta, BARBER_GOOGLE_BACKFILL_MAX);
    for (const id of ids) {
      const r = await sincronizarCitaGoogle(barbershopId, id, over);
      if (r.estado === "ok") subidas++;
      else if (r.estado === "fallo") {
        fallos++;
        if (r.motivo === "reconectar") break;
      }
    }
  } catch (e) {
    console.error(`[barber-google] no se subieron las citas del barbero ${barberId}: ${(e as Error)?.message ?? e}`);
  }
  return { subidas, fallos };
}

export function subirCitasFuturasEnSegundoPlano(barbershopId: string, barberId: string): void {
  mantenerVivo(subirCitasFuturas(barbershopId, barberId));
}

// ── Conectar y desconectar ──────────────────────────────────────────────

export class BarberGoogleStorageError extends Error {
  constructor() {
    super("Falta aplicar sql/barber_google_calendar.sql en la base de datos.");
    this.name = "BarberGoogleStorageError";
  }
}

/**
 * Guarda la conexión recién autorizada (cifrada). LANZA si no hay llave de
 * cifrado, si Google no dio refresh token o si falta la tabla: el callback
 * lo convierte en «no se pudo conectar». Reconectar con OTRA cuenta
 * reemplaza la anterior.
 */
export async function guardarConexionGoogle(
  args: { barberId: string; barbershopId: string; barberUserId: string; tokens: TokensGoogle },
  over?: Partial<DepsGoogle>,
): Promise<void> {
  const d = deps(over);
  if (!args.barberId || !args.barbershopId) throw new Error("barbero requerido");
  if (!args.tokens.refreshToken) throw new Error("Google no devolvió refresh token");
  const access = encryptField(args.tokens.accessToken);
  const refresh = encryptField(args.tokens.refreshToken);
  if (!access || !refresh) throw new Error("no se pudo cifrar el token");
  const ahora = d.ahora();
  try {
    await d.puertos.guardarConexion({
      barberId: args.barberId,
      barbershopId: args.barbershopId,
      barberUserId: args.barberUserId,
      email: correoDelIdToken(args.tokens.idToken),
      scope: args.tokens.scope,
      accessToken: access,
      refreshToken: refresh,
      expiresAt: new Date(ahora.getTime() + args.tokens.expiresIn * 1000),
    }, ahora);
  } catch (e) {
    if (faltaTabla(e)) throw new BarberGoogleStorageError();
    throw e;
  }
}

/**
 * Desconecta: revoca en Google (si se puede; si no, igual se borra aquí),
 * borra los tokens y olvida qué evento era de qué cita. Los eventos que ya
 * están en su Google SE QUEDAN (son suyos); los cambios nuevos ya no llegan.
 * Devuelve si había algo conectado.
 */
export async function desconectarGoogle(
  barberId: string,
  over?: Partial<DepsGoogle>,
  /** ws6-t2 r2 m1: solo si la conectó ESTA cuenta (barber_users.id); si no, no se toca. */
  soloSiLaConecto?: string,
): Promise<boolean> {
  const d = deps(over);
  if (!barberId) return false;
  let fila: FilaCuentaGoogle | null;
  try {
    fila = await d.puertos.leerCuenta(barberId);
  } catch (e) {
    if (faltaTabla(e)) return false;
    throw e;
  }
  if (!fila?.refresh_token) return false;
  if (soloSiLaConecto && fila.connected_by_id !== soloSiLaConecto) return false;
  const refresh = abrir(fila.refresh_token, barberId);
  if (refresh) {
    try {
      await d.fetch(GOOGLE_REVOKE_URL, conTope(d, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: refresh }).toString(),
      }));
    } catch {
      /* Google caído: el token se borra de aquí igual */
    }
  }
  const ahora = d.ahora();
  const habia = await d.puertos.desconectar(
    barberId,
    ahora,
    soloSiLaConecto ? { connectedById: soloSiLaConecto, refreshLeido: fila.refresh_token } : undefined,
  );
  // Si la conexión ya era otra (la rehízo alguien entre la lectura y aquí), sus eventos no se tocan.
  if (habia || !soloSiLaConecto) await d.puertos.quitarEventosDelBarbero(barberId).catch(() => undefined);
  return habia;
}

/** Tope de eventos que se quitan de su Google al eliminarlo (cada uno es una llamada). */
export const BARBER_GOOGLE_RETIRAR_MAX = 100;

/** Lo que hace falta para retirar a un barbero de Google DESPUÉS de borrarlo (r2 m5). */
export interface RetiroGoogle {
  fila: FilaCuentaGoogle;
  /** Eventos de sus citas FUTURAS (las pasadas se quedan en su calendario). */
  eventos: Array<{ googleEventId: string; calendarId: string }>;
}

/**
 * Al ELIMINAR a un barbero, paso 1 (ws6-t1 r2 m5): SOLO lee de la base su
 * conexión y los eventos de sus citas futuras, ANTES de la transacción (en ella
 * se borran esas filas). No habla con Google: si el borrado falla después, el
 * barbero se queda con su Google intacto. null = no tiene conexión. Nunca lanza.
 */
export async function prepararRetiroDeGoogle(barberId: string, over?: Partial<DepsGoogle>): Promise<RetiroGoogle | null> {
  const d = deps(over);
  if (!barberId) return null;
  try {
    const fila = await d.puertos.leerCuenta(barberId);
    if (!fila?.refresh_token) return null;
    const eventos =
      cuentaUtil(fila) && d.puertos.eventosFuturosDelBarbero
        ? await d.puertos.eventosFuturosDelBarbero(barberId, d.ahora(), BARBER_GOOGLE_RETIRAR_MAX)
        : [];
    return { fila, eventos };
  } catch (e) {
    if (!faltaTabla(e)) console.warn("[barber/google] no se pudo leer su Google:", (e as Error)?.message ?? e);
    return null;
  }
}

/**
 * Paso 2, DESPUÉS del commit: quita de su Google Calendar las citas futuras
 * (llevan nombre y teléfono del cliente) y revoca el acceso (r1 m4). Nunca
 * lanza: si Google falla, el barbero ya está eliminado. Devuelve cuántos
 * eventos se quitaron allá.
 */
export async function ejecutarRetiroDeGoogle(prep: RetiroGoogle | null, over?: Partial<DepsGoogle>): Promise<number> {
  if (!prep) return 0;
  const d = deps(over);
  let quitados = 0;
  if (cuentaUtil(prep.fila)) {
    for (const ev of prep.eventos) {
      try {
        await llamarCalendar(d, prep.fila, "DELETE", urlEvento(ev.calendarId, ev.googleEventId) + SIN_AVISOS);
        quitados++;
      } catch (e) {
        if (esNoExiste(e)) continue; // ya no estaba: nada que quitar
        if (e instanceof GoogleReconectarError) break; // sin permiso ya: no insistir
        // Otro fallo de Google en uno: se intenta el siguiente.
      }
    }
  }
  const refresh = abrir(prep.fila.refresh_token, prep.fila.barber_id);
  if (refresh) {
    try {
      await d.fetch(GOOGLE_REVOKE_URL, conTope(d, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: refresh }).toString(),
      }));
    } catch {
      /* Google caído: sus filas ya se borraron con él */
    }
  }
  return quitados;
}

// ── Estado para la pantalla (sin secretos) ──────────────────────────────

export interface EstadoGoogleBarber {
  /** DaleControl tiene BARBER_GOOGLE_* y la llave de cifrado. Sin esto la tarjeta NO se pinta. */
  platformReady: boolean;
  /** false = sql/barber_google_calendar.sql aún no está pegado. */
  storageReady: boolean;
  connected: boolean;
  /** Hubo conexión, pero Google ya no acepta el token: «vuelve a conectar». */
  needsReconnect: boolean;
  email: string | null;
  connectedAt: string | null;
  /** Último fallo al escribir en Google (que no sea «reconectar»). */
  lastError: string | null;
  lastErrorAt: string | null;
  lastSyncAt: string | null;
}

export async function estadoGoogleBarber(
  barberId: string | null | undefined,
  over?: Partial<DepsGoogle>,
): Promise<EstadoGoogleBarber> {
  const d = deps(over);
  const vacio: EstadoGoogleBarber = {
    platformReady: !!d.config(),
    storageReady: true,
    connected: false,
    needsReconnect: false,
    email: null,
    connectedAt: null,
    lastError: null,
    lastErrorAt: null,
    lastSyncAt: null,
  };
  if (!vacio.platformReady || !barberId) return vacio;
  let fila: FilaCuentaGoogle | null;
  try {
    fila = await d.puertos.leerCuenta(barberId);
  } catch (e) {
    if (faltaTabla(e)) return { ...vacio, storageReady: false };
    throw e;
  }
  if (!fila?.refresh_token) return vacio;
  const legible = abrir(fila.refresh_token, barberId) !== null;
  const reconectar = !legible || fila.last_error === ERROR_RECONECTAR;
  return {
    ...vacio,
    connected: !reconectar,
    needsReconnect: reconectar,
    email: fila.google_email,
    connectedAt: fila.connected_at?.toISOString() ?? null,
    lastError: reconectar ? null : fila.last_error,
    lastErrorAt: reconectar ? null : fila.last_error_at?.toISOString() ?? null,
    lastSyncAt: fila.last_sync_at?.toISOString() ?? null,
  };
}

/** ¿Se enseña la tarjeta? Solo con la plataforma lista (sin credenciales no aparece). */
export function plataformaGoogleLista(): boolean {
  return faltaParaGoogle().length === 0;
}
