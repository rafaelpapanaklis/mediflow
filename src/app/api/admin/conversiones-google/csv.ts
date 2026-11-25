// CSV de conversiones para Google Ads («Importar conversiones de clics») — ws1-t5.
//
// QUÉ ES: las PRIMERAS CONTRATACIONES de los últimos 90 días que tienen un gclid
// guardado (clinic_ads_clicks, lo siembra el alta) y que NO pasaron por
// /dashboard/suspended/success. Esa página ya manda «Pago completado» desde el
// navegador; las demás formas de pagar (SPEI directo, SPEI/OXXO de Stripe, link
// generado en /admin, Payment Link a mano, pago manual) no avisan a Google, y este
// archivo es la manera de que Rafael se lo diga subiéndolo a mano.
//
// SOLO LECTURA: un SELECT. No escribe ni marca nada; bajar el CSV dos veces da lo
// mismo, y subir dos veces el mismo clic con la misma hora Google lo ignora.
//
// FORMATO (plantilla oficial «Importar conversiones de clics», verificada el 25-nov-2026
// en support.google.com/google-ads/answer/7014069):
//   fila 1  Parameters:TimeZone=-0600
//   fila 2  Google Click ID,Conversion Name,Conversion Time,Conversion Value,Conversion Currency
//   filas   <gclid>,Pago completado (importado),2026-11-16 12:54:00-06:00,25.00,MXN
// La zona va en la fila de parámetros Y en cada hora (Google acepta cualquiera de las dos,
// o las dos si coinciden): México no tiene horario de verano desde 2022, así que -06:00 es fijo.
//
// VALOR SIN IVA: igual que la conversión del navegador (amount_total − amount_tax).
// `subscription_invoices.amount` es lo COBRADO (con IVA 16 % si la clínica se registró
// desde IVA_FECHA_CORTE; sin IVA si es de antes: ver iva-cobro.ts), así que aquí se le
// quita el IVA con la misma aritmética entera que usa el cobro (ivaDeSubtotalCents).
// Las clínicas anteriores al corte no llevaban IVA en su primera contratación: su monto
// pasa tal cual.

import { Prisma } from "@prisma/client";
import { GADS_PAGO_COMPLETADO_IMPORTADO_NOMBRE } from "@/lib/gtag";
import { sqlSinActivacionManual } from "@/lib/billing/pagos-reales";
import { IVA_FECHA_CORTE, ivaDeSubtotalCents } from "@/lib/billing/iva-cobro";

/** Ventana: Google acepta importar conversiones hasta 90 días después del clic. */
export const DIAS_CONVERSIONES_GOOGLE = 90;

/** México no tiene horario de verano desde 2022: el desfase es fijo. */
export const DESFASE_MX_MIN = -6 * 60;
export const ZONA_CSV = "-06:00";
export const ZONA_PARAMETRO = "-0600";

export const FILA_PARAMETROS = `Parameters:TimeZone=${ZONA_PARAMETRO}`;
export const FILA_CABECERA = "Google Click ID,Conversion Name,Conversion Time,Conversion Value,Conversion Currency";

/** Ruta que hace la medición en el navegador; quien pasó por ella ya fue contado por la etiqueta. */
export const RUTA_EXITO = "/dashboard/suspended/success";

/** Lo que devuelve la consulta, una fila por clínica. */
export interface FilaConversion {
  clinicId: string;
  gclid: string;
  /** Cuándo dio el clic (la cookie); null si no se guardó. */
  clickedAt: Date | string | null;
  clinicCreatedAt: Date | string;
  paidAt: Date | string;
  /** Lo cobrado (CON IVA si la clínica es posterior al corte). */
  amount: number | string;
  currency: string | null;
}

export interface DbConversiones {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
}

const aFecha = (v: Date | string): Date => (v instanceof Date ? v : new Date(v));

/** Pesos → centavos enteros (Prisma devuelve Float/Decimal; evita 0.1 + 0.2). */
function aCentavos(monto: number | string): number {
  const n = typeof monto === "number" ? monto : Number(monto);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

/**
 * Centavos SIN IVA de un total cobrado CON IVA 16 %: el subtotal s tal que s + IVA(s) = total.
 * Si ningún entero cuadra exacto (monto tecleado a mano), el más cercano.
 */
export function subtotalDeTotalConIva(totalCents: number): number {
  const base = Math.round((totalCents * 100) / 116);
  let mejor = base;
  for (const s of [base, base - 1, base + 1]) {
    if (s + ivaDeSubtotalCents(s) === totalCents) return s;
    if (Math.abs(s + ivaDeSubtotalCents(s) - totalCents) < Math.abs(mejor + ivaDeSubtotalCents(mejor) - totalCents)) mejor = s;
  }
  return mejor;
}

/** Valor de la conversión en pesos SIN IVA, con dos decimales. «0.00» si el monto no es válido. */
export function valorSinIva(monto: number | string, clinicCreatedAt: Date | string): string {
  const total = aCentavos(monto);
  if (total <= 0) return "0.00";
  const conIva = aFecha(clinicCreatedAt).getTime() >= IVA_FECHA_CORTE.getTime();
  const centavos = conIva ? subtotalDeTotalConIva(total) : total;
  return (centavos / 100).toFixed(2);
}

/** «2026-11-16 12:54:00-06:00»: la hora del pago en la zona de México, con su desfase. */
export function horaConversion(paidAt: Date | string): string {
  const d = new Date(aFecha(paidAt).getTime() + DESFASE_MX_MIN * 60_000);
  const iso = d.toISOString(); // 2026-11-16T12:54:00.000Z, ya corrido a hora de México
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}${ZONA_CSV}`;
}

/** Campo CSV: comillas solo si lleva coma, comilla o salto de línea. */
export function campoCsv(valor: string): string {
  return /[",\r\n]/.test(valor) ? `"${valor.replace(/"/g, '""')}"` : valor;
}

/** Los ids de clic de Google son base64url; cualquier otra cosa no se sube (rompería la importación). */
const GCLID_RE = /^[A-Za-z0-9_-]{10,255}$/;

export interface ResultadoCsv {
  csv: string;
  /** Filas de datos (sin las dos de cabecera). */
  filas: number;
  /** Descartadas por no poder subirse: gclid raro, pago antes del clic, moneda distinta de MXN, monto 0. */
  descartadas: number;
}

/**
 * Puro: de las filas de la base al texto del CSV. Descarta (y cuenta) las que Google rechazaría:
 * gclid con forma inválida, pago ANTES del clic, moneda distinta de MXN o valor 0.
 */
export function armarCsv(filas: FilaConversion[]): ResultadoCsv {
  const lineas: string[] = [FILA_PARAMETROS, FILA_CABECERA];
  let descartadas = 0;
  for (const f of filas) {
    const gclid = (f.gclid ?? "").trim();
    const pago = aFecha(f.paidAt);
    const clic = f.clickedAt ? aFecha(f.clickedAt) : null;
    const valor = valorSinIva(f.amount, f.clinicCreatedAt);
    const moneda = (f.currency ?? "MXN").toUpperCase();
    if (
      !GCLID_RE.test(gclid) ||
      Number.isNaN(pago.getTime()) ||
      (clic && !Number.isNaN(clic.getTime()) && clic.getTime() > pago.getTime()) ||
      moneda !== "MXN" ||
      valor === "0.00"
    ) {
      descartadas++;
      continue;
    }
    lineas.push(
      [gclid, GADS_PAGO_COMPLETADO_IMPORTADO_NOMBRE, horaConversion(pago), valor, "MXN"].map(campoCsv).join(","),
    );
  }
  return { csv: `${lineas.join("\n")}\n`, filas: lineas.length - 2, descartadas };
}

/**
 * Lee de la base las primeras contrataciones de los últimos 90 días con gclid y sin paso por la página de éxito.
 * Solo SELECT. Una fila por clínica (la primera factura REAL pagada: sin activaciones manuales de $0 ni el
 * excedente de CFDI). Más reciente al final. Lanza si la lectura falla (la ruta responde 503; no se inventa un CSV vacío).
 */
export async function leerConversionesGoogle(db: DbConversiones, ahora: Date = new Date()): Promise<FilaConversion[]> {
  const desde = new Date(ahora.getTime() - DIAS_CONVERSIONES_GOOGLE * 86_400_000);
  // Mismo nombre que en embudo-captacion.ts: el vigilante de pagos-reales.test.ts reconoce el filtro por él.
  const SIN_ACTIVACION_MANUAL = Prisma.raw(sqlSinActivacionManual("s"));
  return db.$queryRaw<FilaConversion[]>`
    SELECT c.id AS "clinicId", k.gclid AS gclid, k."clickedAt" AS "clickedAt",
           c."createdAt" AS "clinicCreatedAt", p."paidAt" AS "paidAt", p.amount AS amount, p.currency AS currency
    FROM (
      SELECT DISTINCT ON (s."clinicId") s."clinicId", s.amount, s.currency, s."paidAt"
      FROM subscription_invoices s
      WHERE s.status = 'paid' AND s.amount > 0 AND s."paidAt" IS NOT NULL
        AND s.method IS DISTINCT FROM 'cfdi_overage' AND ${SIN_ACTIVACION_MANUAL}
      ORDER BY s."clinicId", s."paidAt" ASC, s.id ASC
    ) p
    JOIN clinics c ON c.id = p."clinicId"
    JOIN clinic_ads_clicks k ON k."clinicId" = c.id AND k.gclid IS NOT NULL AND k.gclid <> ''
    WHERE p."paidAt" >= ${desde}
      AND NOT EXISTS (
        SELECT 1 FROM analytics_events e WHERE e."clinicId" = c.id AND e.path = ${RUTA_EXITO}
      )
    ORDER BY p."paidAt" ASC`;
}

/** Nombre del archivo: la fecha de HOY en México, para que cada descarga se distinga. */
export function nombreArchivoCsv(ahora: Date = new Date()): string {
  const d = new Date(ahora.getTime() + DESFASE_MX_MIN * 60_000);
  return `conversiones-google-ads-${d.toISOString().slice(0, 10)}.csv`;
}
