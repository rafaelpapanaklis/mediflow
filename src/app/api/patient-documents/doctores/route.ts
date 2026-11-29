// GET /api/patient-documents/doctores?patientId=[&appointmentId=] — el selector
// «Doctor» de la nota (28-nov-2026): quién RECIBE CITAS en la clínica (la misma
// lista que la Agenda, ADMIN/SUPER_ADMIN que atienden incluidos) y el doctor que
// la nota propone (el de la cita, el de la cita de hoy o quien escribe si atiende).
// Lo usan la nota de evolución y la consulta dental.

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { entrar, pacienteOculto, ESCRIBIR } from "../_lib/http";
import { doctoresDeLaNota } from "@/lib/clinical/doctor-de-la-nota";
import { doctorParaNotaNueva } from "../_lib/doctor";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const e = await entrar(req, ESCRIBIR, 60);
  if ("res" in e) return e.res;
  const { ctx } = e;
  const q = new URL(req.url).searchParams;
  const patientId = q.get("patientId") ?? "";
  if (!patientId) return NextResponse.json({ error: "patientId requerido" }, { status: 400 });
  const oculto = await pacienteOculto(ctx, patientId);
  if (oculto) return oculto;
  try {
    const d = await doctorParaNotaNueva(ctx, patientId, { appointmentId: q.get("appointmentId") || undefined }, new Date());
    if ("res" in d) return d.res;
    // La agenda + la propia sesión y el sugerido si atienden aunque no estén en la agenda (rev1, B1).
    const doctores = await doctoresDeLaNota(prisma, ctx.clinicId, [ctx.userId, d.doctor.doctorId]);
    return NextResponse.json({ doctores, sugerido: d.doctor, sesionUserId: ctx.userId, sesionRol: ctx.role });
  } catch (err) {
    console.error("Doctores de la nota:", err);
    return NextResponse.json({ error: "Error al cargar los doctores" }, { status: 500 });
  }
}
