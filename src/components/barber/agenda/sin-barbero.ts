// ═══════════════════════════════════════════════════════════════════════
// Citas «sin barbero» en la vista de DÍA (ws6-t1, 27-nov-2026).
//
// La rejilla del día es una columna por barbero activo: una cita con
// barberId null (su barbero se eliminó) no caía en ninguna y desaparecía de
// la vista. Aquí se juntan para la tira de arriba de la rejilla, desde donde
// se abren y se les asigna barbero («Cambiar barbero» en el detalle).
//
// Puro (sin React ni CSS): lo prueba eliminar-barbero-integration.test.ts.
// ═══════════════════════════════════════════════════════════════════════
import { isTerminalAppointmentStatus, type BarberAppointmentDTO } from "@/lib/barber/types";

type CitaMinima = Pick<BarberAppointmentDTO, "id" | "barberId" | "status" | "startAt">;

/**
 * Las citas del día sin barbero que TODAVÍA se pueden asignar, de la más
 * temprana a la más tarde. Las terminadas (completada, no llegó, cancelada)
 * no: el detalle no deja cambiarles el barbero, la tira prometería algo
 * imposible (r1 m7). Con una silla filtrada, ninguna: no son de esa silla.
 */
export function citasSinBarbero<T extends CitaMinima>(citas: readonly T[], silla: string | null): T[] {
  if (silla) return [];
  return citas
    .filter((c) => !c.barberId && !isTerminalAppointmentStatus(c.status))
    .slice()
    .sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime());
}
