/**
 * «Ya llegó» confirma la visita (Rafael, 28-nov-2026; revisión t1-m3).
 *
 * Pieza pura: a qué estado pasa una visita cuando se marca que el cliente ya
 * está en la sala. PENDIENTE → CONFIRMADA (también una solicitud web/bot sin
 * aceptar: el cliente ya llegó). Cualquier otro estado no cambia (null).
 * La usa /api/barber/appointments/[id]/arrived.
 */
import { canTransition, type BarberAppointmentStatus } from "@/lib/barber/types";

export function statusAlLlegar(status: string): BarberAppointmentStatus | null {
  if (status !== "PENDING") return null;
  return canTransition("PENDING", "CONFIRMED") ? "CONFIRMED" : null;
}
