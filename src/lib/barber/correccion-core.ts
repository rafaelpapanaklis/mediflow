// ═══════════════════════════════════════════════════════════════════════
// CORREGIR un ticket de un turno que se CERRÓ SOLO (ws6-t2, vuelta 3).
// Decisión de Rafael (2-dic-2026). Parte PURA: quién, hasta cuándo y qué
// queda escrito.
//
//   · Solo turnos AUTOMÁTICOS cerrados solos: nadie los contó. Un turno a mano
//     —o uno automático que alguien contó— ya cerrado no se corrige.
//   · Solo el rol DUEÑO (OWNER). Un Encargado con todos los permisos marcados
//     no: los permisos se prestan uno por uno, el rol no. «Ver como» tampoco.
//   · 7 días desde el cierre del turno, y siempre con motivo.
//   · El «esperado» del turno se recalcula en la misma transacción y la
//     corrección queda escrita en la nota del turno: se ve en su detalle, en
//     el corte impreso y en el CSV de Cortes.
// ═══════════════════════════════════════════════════════════════════════
import { isAutoClosedSession } from "@/lib/barber/turno-auto-core";

export const CORRECTION_DAYS = 7;
const CORRECTION_MS = CORRECTION_DAYS * 86_400_000;

/** ¿Puede esta persona corregir turnos cerrados solos? (rol Dueño, y no en «Ver como»). */
export function puedeCorregirCerrados(p: { role: string; verComo?: unknown }): boolean {
  return p.role === "OWNER" && !p.verComo;
}

/** "si" | "vencido" (pasaron los 7 días) | "no" (abierto, a mano o contado). */
export type Corregible = "si" | "vencido" | "no";

export function turnoCorregible(
  s: { notes: string | null; closedAt: Date | string | null; countedAmount: unknown },
  now: Date,
): Corregible {
  if (s.closedAt === null || !isAutoClosedSession(s)) return "no";
  return now.getTime() - new Date(s.closedAt).getTime() <= CORRECTION_MS ? "si" : "vencido";
}

/** Una sola línea: la nota del turno se lee por líneas (turno-auto-core.ts). */
export function unaLinea(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

const METODO: Record<string, string> = { CASH: "Efectivo", CARD: "Tarjeta", SPEI: "Transferencia", STRIPE: "En línea" };
const metodo = (m: string) => METODO[m] ?? m;

export interface Correccion {
  /** Ya en la zona de la barbería. */
  cuando: string;
  quien: string;
  ticket: { folio: string; que: string; total: string; metodo: string };
  accion: { k: "cancelar" } | { k: "metodo"; a: string };
  motivo: string;
  esperadoAntes: string;
  esperadoDespues: string;
}

/** La línea que se añade a la nota del turno. */
export function lineaDeCorreccion(c: Correccion): string {
  const t = c.ticket;
  const que = `${t.folio} (${t.que}, $${t.total}`;
  const hizo =
    c.accion.k === "cancelar"
      ? `canceló el ticket ${que}, ${metodo(t.metodo)})`
      : `cambió el ticket ${que}) de ${metodo(t.metodo)} a ${metodo(c.accion.a)}`;
  return unaLinea(
    `Corrección ${c.cuando} · ${c.quien} ${hizo}. Motivo: ${c.motivo}. Esperado: $${c.esperadoAntes} → $${c.esperadoDespues}.`,
  );
}

export const CORRECTION_MESSAGES = {
  soloDueno: `El turno de ese ticket se cerró solo. Solo el dueño puede corregirlo, en los ${CORRECTION_DAYS} días después de que se cerró.`,
  vencido: `Ya pasaron más de ${CORRECTION_DAYS} días desde que se cerró el turno de ese ticket: no se puede corregir. Regístralo en un turno nuevo con una nota.`,
} as const;
