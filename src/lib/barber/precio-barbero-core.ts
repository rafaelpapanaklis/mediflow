// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — PRECIO Y DURACIÓN POR BARBERO, núcleo PURO (idea 9,
// ws6-t8, 17-nov-2026).
//
// Decisión de Rafael: «opcional por servicio×barbero; si no hay, el del
// servicio. La reserva pública muestra el precio del barbero elegido y
// "desde $X" con "cualquiera". Caja usa el precio del barbero que atiende».
//
// Un AJUSTE es «este barbero cobra / tarda distinto en este servicio». Cada
// mitad es opcional (null = lo del servicio). Sin ajustes —o sin la tabla de
// sql/barber_precio_barbero.sql— todo sale igual que antes: el precio y la
// duración del catálogo. Esa es la regla que protegen las pruebas.
//
// Client-safe (sin prisma, sin "server-only"): lo usan la reserva pública,
// el diálogo de la agenda y el ticket de Caja para enseñar la MISMA cifra
// que después cobra el servidor.
// ═══════════════════════════════════════════════════════════════════════
import { sumMoneyBy, toCents } from "@/lib/barber/money";

export interface AjusteBarbero {
  serviceId: string;
  barberId: string;
  /** null = cobra el precio del servicio. */
  price: number | null;
  /** null = tarda lo del servicio. */
  durationMin: number | null;
}

/** Ajustes indexados por servicio y barbero. */
export type AjustesPorBarbero = ReadonlyMap<string, AjusteBarbero>;

export const AJUSTES_VACIOS: AjustesPorBarbero = new Map();

/** Topes: los mismos que la agenda (5 min a 8 h, escalón de 5) y el schema. */
export const AJUSTE_DURACION_MIN = 5;
export const AJUSTE_DURACION_MAX = 480;
export const AJUSTE_DURACION_PASO = 5;
export const AJUSTE_PRECIO_MAX = 99_999.99;

export function claveAjuste(serviceId: string, barberId: string): string {
  return `${serviceId}|${barberId}`;
}

/** Lista → índice. Un renglón sin precio ni duración no cuenta. */
export function indexarAjustes(rows: readonly AjusteBarbero[] | null | undefined): AjustesPorBarbero {
  const out = new Map<string, AjusteBarbero>();
  for (const r of rows ?? []) {
    if (!r || (r.price === null && r.durationMin === null)) continue;
    out.set(claveAjuste(r.serviceId, r.barberId), r);
  }
  return out;
}

function ajusteDe(
  ajustes: AjustesPorBarbero,
  serviceId: string,
  barberId: string | null | undefined,
): AjusteBarbero | null {
  if (!barberId) return null;
  return ajustes.get(claveAjuste(serviceId, barberId)) ?? null;
}

/**
 * Precio que cobra ESTE barbero por el servicio. Sin barbero (o sin ajuste
 * de precio) es el del catálogo, TAL CUAL llegó (Decimal de Prisma o número):
 * así quien no usa la función no ve ni un centavo de diferencia.
 */
export function precioConBarbero<P>(
  service: { id: string; price: P },
  barberId: string | null | undefined,
  ajustes: AjustesPorBarbero,
): P | number {
  const a = ajusteDe(ajustes, service.id, barberId);
  return a && a.price !== null ? a.price : service.price;
}

/** ¿Este barbero tiene un precio PROPIO para el servicio? */
export function tienePrecioPropio(
  serviceId: string,
  barberId: string | null | undefined,
  ajustes: AjustesPorBarbero,
): boolean {
  const a = ajusteDe(ajustes, serviceId, barberId);
  return !!a && a.price !== null;
}

/** Minutos que tarda ESTE barbero en el servicio. */
export function duracionConBarbero(
  service: { id: string; durationMin: number },
  barberId: string | null | undefined,
  ajustes: AjustesPorBarbero,
): number {
  const a = ajusteDe(ajustes, service.id, barberId);
  return a && a.durationMin !== null ? a.durationMin : Number(service.durationMin) || 0;
}

/** Duración total de varios servicios con ese barbero. */
export function duracionTotalConBarbero(
  services: readonly { id: string; durationMin: number }[],
  barberId: string | null | undefined,
  ajustes: AjustesPorBarbero,
): number {
  return services.reduce((acc, s) => acc + duracionConBarbero(s, barberId, ajustes), 0);
}

/** Total en dinero de varios servicios con ese barbero (centavos exactos). */
export function totalConBarbero(
  services: readonly { id: string; price: unknown }[],
  barberId: string | null | undefined,
  ajustes: AjustesPorBarbero,
): number {
  return sumMoneyBy(services, (s) => precioConBarbero(s, barberId, ajustes) as number);
}

/**
 * Duración de los servicios para CADA barbero que tiene algún ajuste de
 * duración en ellos. El que no aparece tarda lo del catálogo: quien calcula
 * huecos usa `mapa.get(barbero) ?? duracionDelCatalogo`.
 */
export function duracionPorBarbero(
  services: readonly { id: string; durationMin: number }[],
  ajustes: AjustesPorBarbero,
): Map<string, number> {
  const ids = new Set(services.map((s) => s.id));
  const barberos = new Set<string>();
  for (const a of Array.from(ajustes.values())) {
    if (a.durationMin !== null && ids.has(a.serviceId)) barberos.add(a.barberId);
  }
  const out = new Map<string, number>();
  for (const b of Array.from(barberos)) out.set(b, duracionTotalConBarbero(services, b, ajustes));
  return out;
}

export interface RangoDePrecio {
  min: number;
  max: number;
  /** true = no todos cobran lo mismo: se enseña «desde $min». */
  varia: boolean;
}

/**
 * Lo que cuestan los servicios entre los barberos que pueden atender
 * («cualquiera»). Con la lista vacía, el precio del catálogo.
 */
export function rangoDePrecio(
  services: readonly { id: string; price: unknown }[],
  barberIds: readonly string[],
  ajustes: AjustesPorBarbero,
): RangoDePrecio {
  const base = totalConBarbero(services, null, ajustes);
  if (barberIds.length === 0) return { min: base, max: base, varia: false };
  let min = Infinity;
  let max = -Infinity;
  for (const b of barberIds) {
    const v = totalConBarbero(services, b, ajustes);
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { min, max, varia: toCents(min) !== toCents(max) };
}

// ── Lo que escribe la pantalla de Servicios ─────────────────────────────

export type AjusteEntradaError = "price" | "duration";

export interface AjusteEntradaOk {
  ok: true;
  /** null en los dos = «quitar el ajuste» (se borra el renglón). */
  price: number | null;
  durationMin: number | null;
}
export interface AjusteEntradaErr {
  ok: false;
  error: AjusteEntradaError;
}

/** Guarda de tipo (el repo compila con strict:false: no estrecha por `ok`). */
export function isAjusteEntradaError(r: AjusteEntradaOk | AjusteEntradaErr): r is AjusteEntradaErr {
  return r.ok === false;
}

function vacio(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "");
}

/**
 * Lee lo que escribió el dueño. Vacío = «lo del servicio». Precio de 0 a
 * 99,999.99 con hasta 2 decimales; duración de 5 en 5 entre 5 y 480 min.
 * Un valor IGUAL al del servicio se guarda como vacío: así, si mañana sube el
 * corte, ese barbero sube con él.
 */
export function leerAjusteEntrada(
  raw: { price?: unknown; durationMin?: unknown },
  servicio: { price: unknown; durationMin: number },
): AjusteEntradaOk | AjusteEntradaErr {
  let price: number | null = null;
  if (!vacio(raw.price)) {
    const txt = typeof raw.price === "string" ? raw.price.replace(/[$,\s]/g, "") : raw.price;
    const n = typeof txt === "number" ? txt : typeof txt === "string" && /^\d+(\.\d{1,2})?$/.test(txt) ? Number(txt) : NaN;
    if (!Number.isFinite(n) || n < 0 || n > AJUSTE_PRECIO_MAX || Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) {
      return { ok: false, error: "price" };
    }
    price = toCents(servicio.price as never) === toCents(n) ? null : Math.round(n * 100) / 100;
  }
  let durationMin: number | null = null;
  if (!vacio(raw.durationMin)) {
    const n = typeof raw.durationMin === "number" ? raw.durationMin : Number(String(raw.durationMin).trim());
    if (
      !Number.isInteger(n) ||
      n < AJUSTE_DURACION_MIN ||
      n > AJUSTE_DURACION_MAX ||
      n % AJUSTE_DURACION_PASO !== 0
    ) {
      return { ok: false, error: "duration" };
    }
    durationMin = n === Number(servicio.durationMin) ? null : n;
  }
  return { ok: true, price, durationMin };
}
