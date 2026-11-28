/**
 * La línea de arriba de la Agenda: «N visitas · Total del día $X».
 *
 * Revisión 28-nov (t1-m10): el número contaba las canceladas y el dinero no
 * («2 visitas · Total del día $180» con una cancelada). Ahora los dos salen
 * de la MISMA lista: las visitas que no se cancelaron ni quedaron en «no
 * llegó». La cabecera de cada día en Semana usa la misma regla.
 *
 * El dinero es el de los SERVICIOS (revisión r1, m9): los productos que se
 * agregan a una visita viven en su nota «Por cobrar», que la agenda no lee.
 * Por eso la línea dice «Servicios del día», no «Total del día»: el detalle
 * de la visita y Caja sí suman los productos.
 *
 * Client-safe (sin base): lo importan componentes "use client".
 */
import { sumMoney } from "@/lib/barber/money";

/** Estados que no cuentan ni como visita del día ni en el total. */
export const AGENDA_NO_CUENTAN: readonly string[] = ["CANCELLED", "NO_SHOW"];

export function cuentaEnElDia(a: { status: string }): boolean {
  return !AGENDA_NO_CUENTAN.includes(a.status);
}

export function resumenDelDia(
  appointments: readonly { status: string; services: readonly { priceAtBooking: number }[] }[],
): { visitas: number; total: number } {
  const vivas = appointments.filter(cuentaEnElDia);
  return {
    visitas: vivas.length,
    total: sumMoney(vivas.flatMap((a) => a.services.map((s) => s.priceAtBooking))),
  };
}

/** ¿Tiene sentido el «Hoy gana su primera estrella al cobrar»? No en una cancelada ni en «no llegó». */
export function visitaPuedeGanarEstrellas(status: string): boolean {
  return cuentaEnElDia({ status });
}
