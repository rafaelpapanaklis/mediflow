// Nota de evolución como documento — lista y alta. SOLO kind = NOTA_EVOLUCION
// (eso lo garantiza el servicio). Multi-tenant: clinicId SIEMPRE de la sesión.

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { logMutation } from "@/lib/audit";
import { entrar, pacienteOculto, respuestaDeFallo, leerJson, VER, ESCRIBIR } from "./_lib/http";
import { createNota, listNotas, quedaPendiente } from "./_lib/service";
import { capturoDeLaSesion, doctorParaNotaNueva, doctorVeAlPaciente } from "./_lib/doctor";

export const dynamic = "force-dynamic";

// GET /api/patient-documents?patientId=xxx
export async function GET(req: NextRequest) {
  const e = await entrar(req, VER, 60);
  if ("res" in e) return e.res;
  const { ctx } = e;

  const patientId = new URL(req.url).searchParams.get("patientId");
  if (!patientId) return NextResponse.json({ error: "patientId requerido" }, { status: 400 });
  const oculto = await pacienteOculto(ctx, patientId);
  if (oculto) return oculto;

  try {
    return NextResponse.json(await listNotas(prisma, ctx.clinicId, patientId));
  } catch (err) {
    console.error("List patient documents error:", err);
    return NextResponse.json({ error: "Error al cargar las notas" }, { status: 500 });
  }
}

// POST /api/patient-documents { patientId, templateId?, title?, body?, sign?, doctorId?, appointmentId? }
// `templateId` es OPCIONAL: una nota se escribe en blanco y se firma sin tocar
// ninguna plantilla (ticket del 19-sep-2026). Si viene, tiene que ser una
// plantilla de nota de ESTA clínica; si no viene, `body` es obligatorio.
//
// EL DOCTOR DE LA NOTA ES EL QUE ATENDIÓ, no la sesión (28-nov-2026): el que se
// eligió (`doctorId`, validado), el de la cita (`appointmentId`, de esta clínica
// y este paciente) o el de la cita de hoy; sin cita, quien escribe si atiende.
// Quien escribe queda como «capturó». Si no es el doctor, `sign` no firma: la
// nota queda PENDIENTE de la firma del doctor.
export async function POST(req: NextRequest) {
  const e = await entrar(req, ESCRIBIR, 20);
  if ("res" in e) return e.res;
  const { ctx } = e;

  const body = await leerJson(req);
  const patientId = typeof body.patientId === "string" ? body.patientId : "";
  const templateId = typeof body.templateId === "string" && body.templateId ? body.templateId : null;
  if (!patientId) {
    return NextResponse.json({ error: "patientId requerido" }, { status: 400 });
  }
  const oculto = await pacienteOculto(ctx, patientId);
  if (oculto) return oculto;

  try {
    const ahora = new Date();
    const d = await doctorParaNotaNueva(ctx, patientId, { doctorId: body.doctorId, appointmentId: body.appointmentId }, ahora);
    if ("res" in d) return d.res;
    const capturo = capturoDeLaSesion(ctx);
    const r = await createNota(
      prisma,
      ctx.clinicId,
      { patientId, templateId, doctorId: d.doctor.doctorId, capturo, title: body.title, body: body.body, sign: body.sign === true },
      ahora,
    );
    if (r.ok === false) return respuestaDeFallo(r);
    const pendiente = quedaPendiente(r.value.doctorId, capturo);
    if (pendiente) await doctorVeAlPaciente(ctx.clinicId, patientId, r.value.doctorId);

    await logMutation({
      req,
      clinicId: ctx.clinicId,
      userId: ctx.userId,
      entityType: "record",
      entityId: r.value.id,
      action: "create",
      patientId,
      ...(pendiente
        ? { texto: `Capturó una nota de evolución para ${r.value.doctorNombre || "el doctor"} (pendiente de su firma)` }
        : {}),
      after: {
        documento: "NOTA_EVOLUCION", patientId, templateId, title: r.value.title, status: r.value.status,
        // El doctor de la nota y quien la escribió, los dos (28-nov-2026).
        doctorId: r.value.doctorId, capturoId: ctx.userId, fuenteDelDoctor: d.doctor.fuente,
        ...(pendiente ? { pendienteDeFirma: true } : {}),
      },
    });
    return NextResponse.json(r.value, { status: 201 });
  } catch (err) {
    console.error("Create patient document error:", err);
    return NextResponse.json({ error: "Error al guardar la nota" }, { status: 500 });
  }
}
