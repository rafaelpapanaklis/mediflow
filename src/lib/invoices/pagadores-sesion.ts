// «Paga otra persona» (ws1-t10): la puerta común de las rutas de /api/payments/pagadores.
// Sesión (clinicId de la sesión, nunca del cliente), permiso, paciente de ESTA clínica y
// visibilidad por paciente, en ese orden, antes de tocar nada.

import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-context";
import { denyIfMissingAnyPermission, denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { prisma } from "@/lib/prisma";
import { esIdDePersona } from "./pagadores";

/** Quien cobra elige y da de alta (también desde el cobro); quien crea o edita facturas, también. */
export const PERMISOS_ESCRIBIR_PAGADORES = ["billing.charge", "billing.create", "billing.edit"] as const;

export async function pacienteDeLaSesion(patientId: unknown, permiso: "leer" | "escribir") {
  const ctx = await getAuthContext();
  if (!ctx?.clinicId) return { error: NextResponse.json({ error: "No autenticado" }, { status: 401 }) };
  const denied = permiso === "leer"
    ? denyIfMissingPermission(ctx, "billing.view")
    : denyIfMissingAnyPermission(ctx, [...PERMISOS_ESCRIBIR_PAGADORES]);
  if (denied) return { error: denied };
  if (!esIdDePersona(patientId)) return { error: NextResponse.json({ error: "Paciente inválido" }, { status: 400 }) };
  const paciente = await prisma.patient.findFirst({ where: { id: patientId, clinicId: ctx.clinicId }, select: { id: true } });
  if (!paciente) return { error: NextResponse.json({ error: "Paciente no encontrado" }, { status: 404 }) };
  const oculto = await assertPatientVisible(paciente.id, { userId: ctx.userId, role: ctx.role, clinicId: ctx.clinicId });
  if (oculto) return { error: oculto };
  return { ctx: { clinicId: ctx.clinicId as string, userId: ctx.userId as string }, patientId: paciente.id };
}
