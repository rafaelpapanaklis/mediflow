// Lado servidor de «Pendientes de mi firma»: con el Prisma real y la visibilidad de pacientes de la sesión.
import "server-only";
import { prisma } from "@/lib/prisma";
import { relatedPatientVisibilityAnd } from "@/lib/patient-visibility";
import { ROLES_QUE_ATIENDEN } from "@/lib/agenda/roles-que-atienden";
import { listPendientesDeFirma, type PendienteDeFirma } from "./pendientes-de-firma";

/** Solo quien atiende puede tener notas a su nombre esperando su firma. */
export function atiende(rol: string | null | undefined): boolean {
  return (ROLES_QUE_ATIENDEN as readonly string[]).includes(rol ?? "");
}

export async function pendientesDeFirmaDe(user: { id: string; role: string; clinicId: string }): Promise<PendienteDeFirma[]> {
  if (!user.clinicId || !user.id || !atiende(user.role)) return [];
  const visibilidad = relatedPatientVisibilityAnd({ userId: user.id, role: user.role, clinicId: user.clinicId });
  return listPendientesDeFirma(prisma, user.clinicId, user.id, visibilidad);
}

/** Para el aviso de Hoy: nunca lanza (un fallo no tumba la pantalla, solo calla el aviso). */
export async function cuantosPendientesDeFirma(user: { id: string; role: string; clinicId: string }): Promise<number> {
  try {
    return (await pendientesDeFirmaDe(user)).length;
  } catch (err) {
    console.error("pendientes de firma (aviso de Hoy):", err);
    return 0;
  }
}
