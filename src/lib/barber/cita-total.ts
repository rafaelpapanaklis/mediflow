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

// ── La visita YA cobrada (QA push10 f2) ────────────────────────────────
// Después de cobrar, «Servicios y cobro» enseña lo que trae el ticket (con
// productos, descuento, anticipo y propina), no los servicios de la reserva:
// si no, decía «Total $200» con «Ya se cobró: $270» arriba.

export interface CitaVentaLinea {
  description: string;
  qty: number;
  /** qty × precio unitario, en pesos. Negativo = descuento o anticipo aplicado. */
  amount: number;
  kind: "service" | "product" | "other";
}

export interface CitaVenta {
  saleId: string;
  /** Lo cobrado (con propina), igual que el ticket. */
  total: number;
  /** Las líneas del ticket. Sin dato (respuesta vieja) = no se enseñan. */
  items?: CitaVentaLinea[];
  tip?: number;
}
