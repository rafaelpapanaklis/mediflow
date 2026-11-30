// POST /api/patient-documents/:id/aclaracion { body } — NOTA ACLARATORIA de una
// nota de evolución FIRMADA (28-nov-2026). Es una nota nueva que apunta a la
// original; la original no se toca (NOM-004 5.11: sin enmendaduras). Se firma en
// el acto a nombre de quien la escribe si es el doctor de la original o está en
// la agenda; si no (rev1, m5), queda pendiente de la firma del doctor de la
// original, con quien la escribió como «capturó».

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { logMutation } from "@/lib/audit";
import { entrar, pacienteOculto, respuestaDeFallo, leerJson, ESCRIBIR } from "../../_lib/http";
import { crearAclaracion, NOTA_KIND } from "../../_lib/service";
import { capturoDeLaSesion, doctorVeAlPaciente } from "../../_lib/doctor";
import { firmaAclaracionAlInstante } from "@/lib/clinical/doctor-de-la-nota";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const e = await entrar(req, ESCRIBIR, 20);
  if ("res" in e) return e.res;
  const { ctx } = e;
  const body = await leerJson(req);

  try {
    const fila = await prisma.patientDocument.findFirst({
      where: { id: params.id, clinicId: ctx.clinicId, kind: NOTA_KIND },
      select: { patientId: true },
    });
    if (!fila) return NextResponse.json({ error: "Nota no encontrada", code: "NOT_FOUND" }, { status: 404 });
    const oculto = await pacienteOculto(ctx, fila.patientId);
    if (oculto) return oculto;

    // En la agenda, o DOCTOR o SUPER_ADMIN activo → la firma al instante (rev2, menor 1).
    const puedeFirmarAlInstante = await firmaAclaracionAlInstante(prisma, ctx.clinicId, ctx.userId);
    const r = await crearAclaracion(
      prisma, ctx.clinicId, params.id,
      { ...capturoDeLaSesion(ctx), userId: ctx.userId, puedeFirmarAlInstante }, body.body, new Date(),
    );
    if (r.ok === false) return respuestaDeFallo(r);
    if (r.value.pendiente) await doctorVeAlPaciente(ctx.clinicId, fila.patientId, r.value.doctorId);

    await logMutation({
      req,
      clinicId: ctx.clinicId,
      userId: ctx.userId,
      entityType: "record",
      entityId: r.value.id,
      action: "create",
      patientId: fila.patientId,
      texto: r.value.pendiente
        ? `Capturó una nota aclaratoria para ${r.value.doctorNombre || "el doctor de la nota"} (pendiente de su firma)`
        : "Agregó una nota aclaratoria a una nota de evolución firmada",
      after: {
        documento: "NOTA_EVOLUCION", aclaraA: params.id, status: r.value.status,
        doctorId: r.value.doctorId, capturoId: ctx.userId, pendienteDeFirma: r.value.pendiente,
      },
    });
    return NextResponse.json(r.value, { status: 201 });
  } catch (err) {
    console.error("Aclaración de nota de evolución:", err);
    return NextResponse.json({ error: "Error al guardar la nota aclaratoria" }, { status: 500 });
  }
}
