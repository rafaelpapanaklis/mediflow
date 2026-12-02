// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — MEDICIÓN DE ANUNCIOS en el SERVIDOR (ws6-t2, 29-nov-2026).
// Las reglas y el porqué están en medicion-core.ts.
//
// API de Conversiones de Meta para Barber, con el MISMO cableado que el dental
// reutilizado por import (src/lib/analytics/meta-capi*.ts, sin tocarlos):
// construirEventoCapi + enviarEventosCapi (token META_CAPI_TOKEN, prueba
// META_CAPI_TEST_EVENT_CODE, 4 s de tope, nunca lanza), senalesDePeticion
// (IP, user agent, fbp, fbc) y mantenerVivo (waitUntil de Vercel).
//
//   · /api/barber/auth/register  → CompleteRegistration, en segundo plano, SOLO
//     cuando de verdad se creó la barbería. event_id = el que mandó el navegador.
//   · /api/barber/stripe/webhook → Purchase del PRIMER pago, event_id = cs_….
//     «Una sola vez» por barbería: se RECLAMA en barber_medicion_eventos
//     (sql/barber_medicion.sql) con INSERT … ON CONFLICT DO NOTHING antes de
//     mandarlo. Un envío que falla NO se reintenta (uno de menos antes que dos).
//     Sin la tabla sale igual (BARBER_MEDIR_SIN_TABLA) y manda la deduplicación
//     de Meta por event_id: todos los reenvíos de Stripe llevan el mismo cs_….
//
// La base se lee con import() perezoso dentro de los puertos reales: las pruebas
// inyectan puertos falsos y nunca cargan Prisma ni tocan la red. Sin
// "server-only" a propósito (como cash.ts): las pruebas lo importan con tsx.
// ═══════════════════════════════════════════════════════════════════════

import { construirEventoCapi, enviarEventosCapi, type DatosEventoMeta, type EventoCapi, type ResultadoCapi } from "@/lib/analytics/meta-capi";
import { META_METADATA, mantenerVivo, metadataMetaDePeticion, senalesDePeticion } from "@/lib/analytics/meta-capi.server";
import { SITE_URL } from "@/lib/seo";
import { isMissingTableError } from "@/lib/barber/db-errors";
import {
  BARBER_PRODUCTO_MEDICION,
  BARBER_VERTICAL_MEDICION,
  decidirCompraBarber,
  eventIdRegistroDeRespaldo,
  eventIdRegistroValido,
  type SesionCompraBarber,
} from "./medicion-core";

/**
 * Sin la tabla de marcas (SQL sin pegar): ¿se manda el Purchase igual? true =
 * sí, apoyándose en la deduplicación de Meta por event_id. Con los anuncios ya
 * corriendo, un primer pago sin medir cuesta más que un reenvío que Meta
 * descarta. DECISIÓN PARA RAFAEL (ver el reporte de ws6-t2).
 */
export const BARBER_MEDIR_SIN_TABLA = true;

/** Cada cuánto se vuelve a preguntar si ya existe la tabla, cuando no existía. */
export const BARBER_MEDICION_SONDA_MS = 10 * 60 * 1000;

// ── Eventos con la marca de Barber ───────────────────────────────────────

/**
 * El evento del dental (construirEventoCapi) + `content_category: "barber"` en
 * custom_data, que es lo que separa a Barber dentro del mismo píxel. El tipo del
 * dental solo describe value/currency: el objeto se amplía aquí sin tocarlo.
 */
export function eventoCapiBarber(datos: DatosEventoMeta, contentName: string = BARBER_PRODUCTO_MEDICION): EventoCapi {
  const base = construirEventoCapi(datos);
  return {
    ...base,
    custom_data: {
      ...(base.custom_data ?? {}),
      content_category: BARBER_VERTICAL_MEDICION,
      content_name: contentName,
    },
  } as unknown as EventoCapi;
}

// ── Puertos ──────────────────────────────────────────────────────────────

export type ResultadoReclamo = "reclamado" | "ya-existia" | "sin-tabla" | "error";

export interface PuertosMedicionBarber {
  enviar: (eventos: EventoCapi[]) => Promise<ResultadoCapi>;
  /** Correo y teléfono de la barbería (filtro por su id: la del evento). */
  contactoBarberia: (barbershopId: string) => Promise<{ email: string | null; phone: string | null } | null>;
  /** INSERT … ON CONFLICT DO NOTHING en barber_medicion_eventos. */
  reclamar: (barbershopId: string, evento: "PURCHASE", eventId: string) => Promise<ResultadoReclamo>;
  /** event_id ya marcado para (barbería, evento); null = sin marca; "sin-tabla" = SQL sin pegar. */
  leerMarca: (barbershopId: string, evento: "PURCHASE") => Promise<string | null | "sin-tabla">;
  /**
   * Suelta una tarea para que siga DESPUÉS de responder (revisión ws6-t3, m1): el
   * webhook no espera a Meta. Por defecto mantenerVivo (waitUntil de Vercel; fuera
   * de Vercel el proceso sigue vivo solo). Las pruebas la capturan para esperarla.
   */
  segundoPlano?: (tarea: Promise<unknown>) => void;
  ahora: () => number;
}

type EstadoTabla = { existe: boolean; revisadaEn: number };
const CLAVE_TABLA = Symbol.for("dc.barber.medicion.tabla");

/**
 * ¿Existe barber_medicion_eventos? Con to_regclass, que nunca falla, y la respuesta
 * en globalThis (sobrevive a las recargas de next dev): sin la tabla no se lanza
 * ninguna consulta que la toque, y no se ensucian los logs de Postgres.
 */
async function tablaDeMarcasExiste(ahora: number): Promise<boolean> {
  const g = globalThis as unknown as Record<symbol, EstadoTabla | undefined>;
  const previo = g[CLAVE_TABLA];
  if (previo?.existe) return true;
  if (previo && ahora - previo.revisadaEn < BARBER_MEDICION_SONDA_MS) return false;
  const { prisma } = await import("@/lib/prisma");
  const filas = await prisma.$queryRaw<{ t: boolean }[]>`
    SELECT (to_regclass('public.barber_medicion_eventos') IS NOT NULL) AS "t"`;
  const existe = filas[0]?.t === true;
  g[CLAVE_TABLA] = { existe, revisadaEn: ahora };
  return existe;
}

/** La tabla desapareció (rollback del SQL): se olvida la respuesta para volver a preguntar. */
function olvidarTablaSiFalta(err: unknown): boolean {
  if (!isMissingTableError(err)) return false;
  (globalThis as unknown as Record<symbol, EstadoTabla | undefined>)[CLAVE_TABLA] = { existe: false, revisadaEn: Date.now() };
  return true;
}

export const puertosMedicionReales: PuertosMedicionBarber = {
  enviar: (eventos) =>
    enviarEventosCapi(
      eventos,
      { token: process.env.META_CAPI_TOKEN, testEventCode: process.env.META_CAPI_TEST_EVENT_CODE },
      (url, init) => fetch(url, init),
    ),
  contactoBarberia: async (barbershopId) => {
    if (!barbershopId) return null; // regla (c): sin barbería no se consulta
    const { prisma } = await import("@/lib/prisma");
    return prisma.barbershop.findFirst({ where: { id: barbershopId }, select: { email: true, phone: true } });
  },
  reclamar: async (barbershopId, evento, eventId) => {
    if (!barbershopId) return "error";
    try {
      if (!(await tablaDeMarcasExiste(Date.now()))) return "sin-tabla";
      const { prisma } = await import("@/lib/prisma");
      const n = await prisma.$executeRaw`
        INSERT INTO "barber_medicion_eventos" ("barbershop_id", "evento", "event_id")
        VALUES (${barbershopId}, ${evento}, ${eventId})
        ON CONFLICT ("barbershop_id", "evento") DO NOTHING`;
      return n > 0 ? "reclamado" : "ya-existia";
    } catch (err) {
      if (olvidarTablaSiFalta(err)) return "sin-tabla";
      console.warn("[barber medicion] no se pudo reclamar la marca:", (err as Error)?.message ?? err);
      return "error";
    }
  },
  leerMarca: async (barbershopId, evento) => {
    if (!barbershopId) return null;
    if (!(await tablaDeMarcasExiste(Date.now()))) return "sin-tabla";
    const { prisma } = await import("@/lib/prisma");
    try {
      const filas = await prisma.$queryRaw<{ event_id: string }[]>`
        SELECT "event_id" FROM "barber_medicion_eventos"
         WHERE "barbershop_id" = ${barbershopId} AND "evento" = ${evento} LIMIT 1`;
      return filas[0]?.event_id ?? null;
    } catch (err) {
      if (olvidarTablaSiFalta(err)) return "sin-tabla";
      throw err;
    }
  },
  ahora: () => Date.now(),
  segundoPlano: mantenerVivo,
};

async function enviarUno(evento: EventoCapi, puertos: PuertosMedicionBarber): Promise<ResultadoCapi> {
  try {
    return await puertos.enviar([evento]);
  } catch {
    return "error";
  }
}

// ── 2. CompleteRegistration ──────────────────────────────────────────────

type ConCabeceras = { headers: { get(nombre: string): string | null } };
type ConCookies = { cookies?: { get(nombre: string): { value: string } | undefined } };

/** CompleteRegistration del servidor para la barbería recién creada. Nunca lanza. */
export async function enviarRegistroBarberMeta(
  input: {
    barbershopId: string;
    eventId: string;
    email: string | null;
    phone: string | null;
    senales: { ip?: string | null; userAgent?: string | null; fbp?: string | null; fbc?: string | null };
    url?: string | null;
  },
  puertos: PuertosMedicionBarber = puertosMedicionReales,
): Promise<ResultadoCapi> {
  try {
    if (!input.barbershopId || !input.eventId) return "sin-datos";
    return await enviarUno(
      eventoCapiBarber({
        eventName: "CompleteRegistration",
        eventId: input.eventId,
        eventTime: Math.floor(puertos.ahora() / 1000),
        eventSourceUrl: input.url || `${SITE_URL}/barber/registro`,
        email: input.email,
        phone: input.phone,
        ...input.senales,
      }),
      puertos,
    );
  } catch {
    return "error";
  }
}

/**
 * Lo que llama el alta DESPUÉS de crear la barbería (y solo entonces). No alarga
 * la respuesta: el envío sigue en segundo plano. `eventIdDelNavegador` es el que
 * mandó el formulario (mismo que su píxel); si no sirve, uno del servidor.
 * Devuelve el event_id usado. Nunca lanza.
 */
export function enviarRegistroBarberMetaEnSegundoPlano(
  input: {
    barbershopId: string;
    eventIdDelNavegador: unknown;
    email: string | null;
    phone: string | null;
    req: ConCabeceras & ConCookies;
  },
  puertos: PuertosMedicionBarber = puertosMedicionReales,
): string {
  const eventId = eventIdRegistroValido(input.eventIdDelNavegador) ?? eventIdRegistroDeRespaldo(input.barbershopId);
  try {
    if (!input.barbershopId) return eventId;
    const referer = input.req.headers.get("referer");
    const url = referer && referer.startsWith("http") ? referer.split("?")[0] : null;
    const senales = senalesDePeticion(input.req, (n) => input.req.cookies?.get(n)?.value ?? null);
    mantenerVivo(
      enviarRegistroBarberMeta(
        { barbershopId: input.barbershopId, eventId, email: input.email, phone: input.phone, senales, url },
        puertos,
      ),
    );
  } catch {
    // medir nunca rompe un alta
  }
  return eventId;
}

// ── 3. Purchase del primer pago ──────────────────────────────────────────

/**
 * Señales del navegador que abrió el checkout (IP, user agent, fbp, fbc), para la
 * metadata de la SESIÓN de Stripe: el webhook no tiene navegador y con ellas el
 * Purchase sale como evento de sitio web y casa con la persona. Mismas claves que
 * el dental (META_METADATA). Se leen de la petición en curso (next/headers); fuera
 * de una petición (pruebas, scripts) devuelve {}. Nunca lanza.
 */
export async function metadataMedicionDeLaPeticion(): Promise<Record<string, string>> {
  try {
    const { headers, cookies } = await import("next/headers");
    const h = await headers();
    const c = await cookies();
    return metadataMetaDePeticion({ headers: h }, (n) => c.get(n)?.value ?? null);
  } catch {
    return {};
  }
}

/**
 * ¿El navegador puede medir ESTA compra? Tope de «una vez por barbería» también
 * para el píxel, GA4 y Google Ads (revisión ws6-t2, hallazgo 2): si la barbería
 * ya tiene marcado su primer pago con OTRA sesión (dos pestañas pagadas), esta no
 * se mide. Sin marca todavía (el webhook no ha llegado) o con la misma sesión, sí:
 * comparten event_id con el Purchase del webhook y Meta los junta. Solo lee; el
 * reclamo es del webhook. Sin tabla o con error de base: true (como el dental).
 */
export async function navegadorPuedeMedirCompra(
  barbershopId: string,
  transactionId: string,
  puertos: Pick<PuertosMedicionBarber, "leerMarca"> = puertosMedicionReales,
): Promise<boolean> {
  try {
    if (!barbershopId || !transactionId) return false;
    const marca = await puertos.leerMarca(barbershopId, "PURCHASE");
    return marca === null || marca === "sin-tabla" || marca === transactionId;
  } catch {
    return true;
  }
}

/** "enviando" = marca reclamada y el envío a Meta ya va en segundo plano. */
export type ResultadoPrimerPago = "enviando" | "error" | "no-aplica" | "ya-medido";

/**
 * Purchase de Meta por el PRIMER pago de la barbería, desde el webhook de Stripe
 * (checkout.session.completed / async_payment_succeeded, ya aplicada la
 * suscripción). `barbershopId` es la matriz que resolvió el webhook, nunca la
 * metadata sola. Nunca lanza.
 *
 * Vuelta 2 (revisión ws6-t3, m1): lo ÚNICO que se espera es el reclamo de la
 * marca (un INSERT, lo que da el «una sola vez»). La lectura del contacto y el
 * envío a Meta (hasta 4 s) se sueltan con `puertos.segundoPlano`: el webhook le
 * contesta a Stripe y revalida la web de la barbería sin esperar a Meta. Si Meta
 * tarda o falla, la marca ya está puesta: no hay segundo intento (uno de menos
 * antes que dos iguales), igual que antes.
 */
export async function medirPrimerPagoBarber(
  sesion: unknown,
  barbershopId: string,
  puertos: PuertosMedicionBarber = puertosMedicionReales,
): Promise<ResultadoPrimerPago> {
  try {
    const s = sesion as SesionCompraBarber | null;
    const compra = decidirCompraBarber(s, barbershopId);
    if (!compra || !s) return "no-aplica";

    const reclamo = await puertos.reclamar(barbershopId, "PURCHASE", compra.transactionId).catch(() => "error" as const);
    if (reclamo === "ya-existia") return "ya-medido";
    // Sin poder reclamar (error de base) no se arriesga un segundo envío… salvo que
    // simplemente falte la tabla y Rafael haya elegido medir igual.
    if (reclamo === "error") return "error";
    if (reclamo === "sin-tabla" && !BARBER_MEDIR_SIN_TABLA) return "no-aplica";

    const meta = s.metadata ?? {};
    const envio = (async (): Promise<ResultadoCapi> => {
      const contacto = await puertos.contactoBarberia(barbershopId).catch(() => null);
      return enviarUno(
        eventoCapiBarber(
          {
            eventName: "Purchase",
            eventId: compra.transactionId,
            eventTime: Math.floor(puertos.ahora() / 1000),
            eventSourceUrl: `${SITE_URL}/barber/suscripcion`,
            email: contacto?.email || s.customer_details?.email || null,
            phone: contacto?.phone || s.customer_details?.phone || null,
            ip: meta[META_METADATA.ip] || null,
            userAgent: meta[META_METADATA.ua] || null,
            fbp: meta[META_METADATA.fbp] || null,
            fbc: meta[META_METADATA.fbc] || null,
            value: compra.valueMxn,
            currency: compra.currency,
          },
          compra.planId ? `${BARBER_PRODUCTO_MEDICION} ${compra.planId}` : BARBER_PRODUCTO_MEDICION,
        ),
        puertos,
      );
    })().catch(() => "error" as const); // jamás un rechazo suelto
    try {
      (puertos.segundoPlano ?? mantenerVivo)(envio);
    } catch {
      // sin waitUntil: la promesa sigue corriendo igual
    }
    return "enviando";
  } catch {
    return "error";
  }
}
