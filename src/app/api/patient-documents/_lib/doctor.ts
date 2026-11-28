// Lo común de las rutas de la nota de evolución sobre EL DOCTOR de la nota
// (28-nov-2026): resolverlo para una nota nueva, quién la escribe («capturó») y
// que el doctor pueda ver al paciente para firmarla.

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import type { AuthContext } from "@/lib/auth-context";
import { ensureUserCanSeePatient } from "@/lib/patient-visibility";
import { nombreDe, resolverDoctorDeLaNota, type DoctorDeLaNota } from "@/lib/clinical/doctor-de-la-nota";
import type { Capturo } from "./service";

/** Quien escribe la nota (la sesión). */
export function capturoDeLaSesion(ctx: AuthContext): Capturo {
  return { id: ctx.userId, nombre: nombreDe(ctx.user) };
}

export function zonaDeLaClinica(ctx: AuthContext): string {
  return (ctx.clinic as { timezone?: string | null } | null)?.timezone || "America/Mexico_City";
}

/** El doctor de una nota nueva; `{ res }` = 400 por un doctorId que no vale. */
export async function doctorParaNotaNueva(
  ctx: AuthContext,
  patientId: string,
  pedido: { doctorId?: unknown; appointmentId?: unknown },
  ahora: Date,
): Promise<{ res: Response } | { doctor: DoctorDeLaNota }> {
  const r = await resolverDoctorDeLaNota(prisma, {
    clinicId: ctx.clinicId,
    patientId,
    sesionUserId: ctx.userId,
    timezone: zonaDeLaClinica(ctx),
    ahora,
    appointmentId: pedido.appointmentId,
    doctorIdPedido: pedido.doctorId,
  });
  if (r.ok === false) {
    return {
      res: NextResponse.json(
        { error: "Ese doctor no es válido en esta clínica", code: "DOCTOR_INVALIDO" },
        { status: 400 },
      ),
    };
  }
  return { doctor: r.value };
}

/**
 * El doctor de la nota tiene que poder abrirla para firmarla: si el paciente
 * tiene la visibilidad restringida y él no está, se le agrega (lo mismo que
 * hace «Completar consulta» al asignar el doctor de una cita).
 */
export async function doctorVeAlPaciente(clinicId: string, patientId: string, doctorId: string): Promise<void> {
  try {
    await ensureUserCanSeePatient(prisma, patientId, doctorId, clinicId);
  } catch (err) {
    // No impide guardar: el dueño puede darle acceso a mano.
    console.error("ensureUserCanSeePatient (nota de evolución):", err);
  }
}
