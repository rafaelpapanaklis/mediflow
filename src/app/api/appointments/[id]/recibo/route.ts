// GET /api/appointments/[id]/recibo — «Ver recibo» de una cita terminada en la Agenda (ws1-t11, arreglo 6
// aprobado por Rafael el 24-nov-2026): lo que se cobró en esa visita. La nota ligada a la cita, las notas del
// paciente de ese día y los abonos de ese día (la regla en `lib/agenda/recibo-de-la-visita.ts`), con su estado
// («pagada», «con_saldo», «sin_cobro»), que decide el botón grande del panel de la cita.
//
// El mismo permiso que GET /api/invoices/by-appointment (lo que «Ver recibo» llamaba antes): `billing.view`.
// Clínica de la sesión, nunca del cliente, y visibilidad del paciente (404 si no lo puede ver). Solo lectura.

import { NextResponse, type NextRequest } from "next/server";
import { getAuthContext } from "@/lib/auth-context";
import { prisma } from "@/lib/prisma";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { esIdDeLaBase, MENSAJE_ID_INVALIDO } from "@/lib/validation/id";
import { zonaDeClinica } from "@/lib/movimientos-paciente/zona";
import { reciboDeLaVisita } from "@/lib/agenda/recibo-de-la-visita.server";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getAuthContext();
  if (!ctx?.clinicId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = denyIfMissingPermission(ctx, "billing.view");
  if (denied) return denied;
  const id = String(params?.id ?? "").trim();
  if (!id || !esIdDeLaBase(id)) return NextResponse.json({ error: MENSAJE_ID_INVALIDO }, { status: 400 });

  const cita = await prisma.appointment.findFirst({
    where: { id, clinicId: ctx.clinicId },
    select: { id: true, patientId: true, startsAt: true },
  });
  if (!cita) return NextResponse.json({ error: "Cita no encontrada" }, { status: 404 });
  if (cita.patientId) {
    const oculto = await assertPatientVisible(cita.patientId, { userId: ctx.userId, role: ctx.role, clinicId: ctx.clinicId });
    if (oculto) return oculto;
  }
  try {
    return NextResponse.json(await reciboDeLaVisita(ctx.clinicId, cita, await zonaDeClinica(ctx.clinicId)));
  } catch (e) {
    console.error("[/api/appointments/:id/recibo]", e);
    return NextResponse.json({ error: "No se pudo leer el recibo de la visita." }, { status: 500 });
  }
}
