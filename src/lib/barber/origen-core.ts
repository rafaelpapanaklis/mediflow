// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — de qué anuncio llegó una barbería (ws6-t5, 29-nov).
//
// QUÉ SE GUARDA: utm_source / utm_medium / utm_campaign / utm_content, fbclid
// y gclid de la PRIMERA visita a /barberias, al blog de barber o a
// /barber/registro que traía alguno de esos parámetros. Se guarda al darse de
// alta, aunque el alta sea días después, en la tabla barber_origen
// (sql/barber_origen.sql), y se enseña en /admin/barberias/[id] como «Origen».
//
// DE DÓNDE SALE, en este orden (el primero que haya, ENTERO — no se mezclan):
//   1. «navegador»: lo que <BarberOrigenCaptura/> apuntó en localStorage en
//      esa primera visita (no se pisa después). Viaja en el cuerpo del alta.
//   2. «cookies»: las cookies que el DENTAL ya siembra en todas las páginas
//      públicas (<AdsClickCapture/> del layout raíz → /api/ads/click):
//      dc_utm1 (primer toque con UTM), dc_meta / _fbc (fbclid), dc_ads /
//      _gcl_aw (gclid). Son httpOnly de 90 días: sobreviven a Safari, que
//      borra el localStorage a los 7 días. Se reutilizan por import.
//   3. «ninguna»: se registró sin anuncio ni UTM → «Orgánico».
// Las barberías que se dieron de alta antes de esto no tienen fila → «Sin dato».
//
// Lo que llega del navegador es texto de quien armó el enlace (o de cualquiera
// que escriba el cuerpo a mano): se limpia y se acota con las MISMAS funciones
// del dental (limpiarUtm, extraerFbclid, extraerClickIds). Solo es medición:
// no da permisos ni dinero.
//
// La ETIQUETA («Meta · campaña · anuncio», «Google Ads», «Otro · fuente»,
// «Orgánico») es la del dental (origenDeClinica de @/lib/ads/origen).
//
// Módulo PURO (sin base, sin red, sin window): lo usan el navegador, el
// servidor y las pruebas.
// ═══════════════════════════════════════════════════════════════════════
import { extraerUtm, utmDeCookies, limpiarUtm } from "@/lib/ads/utm";
import { extraerFbclid, metaClickDeCookies } from "@/lib/ads/meta-click";
import { extraerClickIds, clickDeCookies, ADS_CLICK_COOKIE_MAX_AGE } from "@/lib/ads/click-ids";
import { origenDeClinica, type CanalOrigen } from "@/lib/ads/origen";

/** Llave de localStorage con la primera visita con parámetros. */
export const BARBER_ORIGEN_STORAGE_KEY = "dcb_origen1";
const VERSION = 1;
/** Mismo plazo que las cookies del dental (90 días). */
export const BARBER_ORIGEN_MAX_AGE_MS = ADS_CLICK_COOKIE_MAX_AGE * 1000;
const FUTURO_TOLERADO_MS = 24 * 60 * 60 * 1000;
const MAX_RUTA = 200;

/**
 * La primera visita tal cual se guarda en el navegador y viaja en el cuerpo
 * del alta (`origen`). Mismos nombres que los parámetros de la URL, para
 * pasarla directo por los extractores del dental.
 */
export interface PrimeraVisitaBarber {
  v: number;
  /** Epoch ms de la visita. */
  at: number;
  /** Ruta donde aterrizó (sin query). */
  path?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  fbclid?: string;
  gclid?: string;
}

export type FuenteOrigenBarber = "navegador" | "cookies" | "ninguna";

/** Lo que se escribe en barber_origen (una fila por barbería). */
export interface FilaOrigenBarber {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  fbclid: string | null;
  gclid: string | null;
  landingPath: string | null;
  /** Cuándo fue esa primera visita (null si no se sabe). */
  firstSeenAt: Date | null;
  fuente: FuenteOrigenBarber;
}

/** ¿La ruta es de las que miden el origen de barber? */
export function esRutaDeOrigenBarber(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return (
    pathname === "/barberias" ||
    pathname.startsWith("/barberias/") ||
    pathname === "/barber/registro" ||
    pathname.startsWith("/barber/registro/")
  );
}

function limpiarRuta(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const r = v.replace(/[\u0000-\u001f\u007f]/g, "").trim().split(/[?#]/)[0].slice(0, MAX_RUTA);
  return r.startsWith("/") ? r : undefined;
}

function enVentana(at: unknown, ahora: number): at is number {
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return false;
  const edad = ahora - at;
  return edad <= BARBER_ORIGEN_MAX_AGE_MS && edad >= -FUTURO_TOLERADO_MS;
}

function tieneAlgo(p: PrimeraVisitaBarber): boolean {
  return !!(p.utm_source || p.utm_medium || p.utm_campaign || p.utm_content || p.fbclid || p.gclid);
}

/**
 * Normaliza una primera visita (de la URL, de localStorage o del cuerpo del
 * alta). null si no trae ningún parámetro, si está fuera de los 90 días o si
 * no tiene forma. Nunca lanza.
 */
export function limpiarPrimeraVisita(crudo: unknown, ahora: number = Date.now()): PrimeraVisitaBarber | null {
  try {
    if (!crudo || typeof crudo !== "object" || Array.isArray(crudo)) return null;
    const o = crudo as Record<string, unknown>;
    if (o.v !== VERSION) return null;
    const at = typeof o.at === "number" ? Math.floor(o.at) : NaN;
    if (!enVentana(at, ahora)) return null;
    const utm = extraerUtm(o);
    const out: PrimeraVisitaBarber = { v: VERSION, at };
    const path = limpiarRuta(o.path);
    if (path) out.path = path;
    if (utm.source) out.utm_source = utm.source;
    if (utm.medium) out.utm_medium = utm.medium;
    if (utm.campaign) out.utm_campaign = utm.campaign;
    if (utm.content) out.utm_content = utm.content;
    const fbclid = extraerFbclid(o);
    if (fbclid) out.fbclid = fbclid;
    const gclid = extraerClickIds(o).gclid;
    if (gclid) out.gclid = gclid;
    return tieneAlgo(out) ? out : null;
  } catch {
    return null;
  }
}

/** La visita que describe esta URL (null si no trae UTM, fbclid ni gclid). */
export function visitaDeUrl(
  pathname: string,
  search: URLSearchParams,
  ahora: number = Date.now(),
): PrimeraVisitaBarber | null {
  const crudo: Record<string, unknown> = { v: VERSION, at: ahora, path: pathname };
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "fbclid", "gclid"]) {
    const v = search.get(k);
    if (v !== null) crudo[k] = v;
  }
  return limpiarPrimeraVisita(crudo, ahora);
}

/** Parsea lo guardado en localStorage. null si no hay, está roto o caducó. */
export function parsearPrimeraVisita(raw: string | null | undefined, ahora: number = Date.now()): PrimeraVisitaBarber | null {
  if (!raw) return null;
  try {
    return limpiarPrimeraVisita(JSON.parse(raw), ahora);
  } catch {
    return null;
  }
}

/**
 * Qué escribir en localStorage al llegar a una página: el valor nuevo, o null
 * si no hay nada que escribir (la URL no trae parámetros, o ya había una
 * primera visita vigente: la primera NO se pisa).
 */
export function primeraVisitaParaGuardar(
  guardada: string | null | undefined,
  pathname: string,
  search: URLSearchParams,
  ahora: number = Date.now(),
): string | null {
  if (parsearPrimeraVisita(guardada, ahora)) return null;
  const nueva = visitaDeUrl(pathname, search, ahora);
  return nueva ? JSON.stringify(nueva) : null;
}

function filaVacia(fuente: FuenteOrigenBarber): FilaOrigenBarber {
  return {
    utmSource: null, utmMedium: null, utmCampaign: null, utmContent: null,
    fbclid: null, gclid: null, landingPath: null, firstSeenAt: null, fuente,
  };
}

/** Lo que dicen las cookies del dental (primer UTM, fbclid y gclid vigentes). null si no hay nada. */
export function origenDeCookies(
  leerCookie: (nombre: string) => string | null | undefined,
  ahora: number = Date.now(),
): FilaOrigenBarber | null {
  const { primero } = utmDeCookies(leerCookie, ahora);
  const meta = metaClickDeCookies(leerCookie, ahora);
  const google = clickDeCookies(leerCookie, ahora);
  const gclid = google?.ids.gclid ?? null;
  if (!primero && !meta && !gclid) return null;
  const fechas = [primero?.at, meta?.at, gclid ? google?.at : undefined].filter(
    (x): x is number => typeof x === "number" && x > 0,
  );
  return {
    utmSource: primero?.utm.source ?? null,
    utmMedium: primero?.utm.medium ?? null,
    utmCampaign: primero?.utm.campaign ?? null,
    utmContent: primero?.utm.content ?? null,
    fbclid: meta?.fbclid ?? null,
    gclid,
    landingPath: null,
    firstSeenAt: fechas.length ? new Date(Math.min(...fechas)) : null,
    fuente: "cookies",
  };
}

/**
 * La fila a guardar en el alta: la primera visita del navegador si llegó y es
 * válida; si no, las cookies del dental; si no, «ninguna» (orgánico). Nunca lanza.
 */
export function elegirOrigenDeAlta(
  cuerpo: unknown,
  leerCookie: (nombre: string) => string | null | undefined,
  ahora: number = Date.now(),
): FilaOrigenBarber {
  try {
    const p = limpiarPrimeraVisita(cuerpo, ahora);
    if (p) {
      return {
        utmSource: p.utm_source ?? null,
        utmMedium: p.utm_medium ?? null,
        utmCampaign: p.utm_campaign ?? null,
        utmContent: p.utm_content ?? null,
        fbclid: p.fbclid ?? null,
        gclid: p.gclid ?? null,
        landingPath: p.path ?? null,
        firstSeenAt: new Date(p.at),
        fuente: "navegador",
      };
    }
    return origenDeCookies(leerCookie, ahora) ?? filaVacia("ninguna");
  } catch {
    return filaVacia("ninguna");
  }
}

// ── Para /admin/barberias/[id] ────────────────────────────────────────────

/** Lo que se lee de barber_origen (columnas tal cual). */
export interface FilaOrigenBarberLeida {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  fbclid: string | null;
  gclid: string | null;
  landingPath: string | null;
  firstSeenAt: Date | string | null;
  fuente: string | null;
  createdAt: Date | string | null;
}

/** Serializable: viaja al componente de cliente. Sin los ids de clic completos. */
export interface OrigenAnuncioBarberDTO {
  /** "sin-dato" = barbería de antes de medir (o sin el SQL): no hay fila. */
  canal: CanalOrigen | "sin-dato";
  /** «Meta · campaña · anuncio», «Google Ads», «Otro · fuente», «Orgánico» o «Sin dato». */
  etiqueta: string;
  detalle: {
    utmSource: string | null;
    utmMedium: string | null;
    utmCampaign: string | null;
    utmContent: string | null;
    conFbclid: boolean;
    conGclid: boolean;
    landingPath: string | null;
    /** ISO de la primera visita. */
    primeraVisita: string | null;
    /** ISO de cuando se guardó (el alta). */
    guardadoAt: string | null;
    fuente: FuenteOrigenBarber | null;
  } | null;
}

export const ORIGEN_SIN_DATO: OrigenAnuncioBarberDTO = { canal: "sin-dato", etiqueta: "Sin dato", detalle: null };

const aIso = (v: Date | string | null | undefined): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const txt = (v: unknown): string | null => (typeof v === "string" ? limpiarUtm(v) ?? null : null);

export function dtoOrigenAnuncio(f: FilaOrigenBarberLeida | null | undefined): OrigenAnuncioBarberDTO {
  if (!f) return ORIGEN_SIN_DATO;
  const o = origenDeClinica({
    fbclid: txt(f.fbclid),
    gclid: txt(f.gclid),
    utmSourceFirst: txt(f.utmSource),
    utmMediumFirst: txt(f.utmMedium),
    utmCampaignFirst: txt(f.utmCampaign),
    utmContentFirst: txt(f.utmContent),
  });
  const fuente = f.fuente === "navegador" || f.fuente === "cookies" || f.fuente === "ninguna" ? f.fuente : null;
  return {
    canal: o.canal,
    etiqueta: o.etiqueta,
    detalle: {
      utmSource: txt(f.utmSource),
      utmMedium: txt(f.utmMedium),
      utmCampaign: txt(f.utmCampaign),
      utmContent: txt(f.utmContent),
      conFbclid: !!txt(f.fbclid),
      conGclid: !!txt(f.gclid),
      landingPath: txt(f.landingPath),
      primeraVisita: aIso(f.firstSeenAt),
      guardadoAt: aIso(f.createdAt),
      fuente,
    },
  };
}
