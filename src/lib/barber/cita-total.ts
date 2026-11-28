/**
 * El TOTAL de una visita sin cobrar = sus servicios (precio congelado al
 * reservar) + los productos que se le agregaron desde la cita (la nota «Por
 * cobrar» ligada a ella; cita «B»). Revisión 28-nov (t1-M2): el detalle de la
 * visita y «Citas por cobrar» de Caja enseñaban solo los servicios y el
 * ticket cobraba también los productos. Aquí la cuenta es UNA para los dos.
 *
 * Un producto que ya no está a la venta (`unavailable`) no entra: el ticket
 * tampoco lo trae (Caja solo arma la nota con productos activos).
 *
 * Client-safe: sin Prisma ni base (lo importan componentes "use client").
 */
import { sumMoney, toCents } from "@/lib/barber/money";

export interface CitaServicioPrecio {
  priceAtBooking: number;
}

export interface CitaProductoLinea {
  qty: number;
  unitPrice: number;
  unavailable?: boolean;
}

/** Lo que suman los productos de la nota (qty × precio de hoy), en pesos. */
export function totalProductosCita(items: readonly CitaProductoLinea[]): number {
  return sumMoney(
    items
      .filter((i) => !i.unavailable && i.qty > 0)
      .map((i) => (toCents(i.unitPrice) * Math.floor(i.qty)) / 100),
  );
}

/** Servicios + productos de la visita. */
export function totalDeLaCita(
  services: readonly CitaServicioPrecio[],
  items: readonly CitaProductoLinea[] = [],
): number {
  return sumMoney([...services.map((s) => s.priceAtBooking), totalProductosCita(items)]);
}
