// POST /api/patient-documents/:id/sign { body? } — firma un borrador. A partir
// de aquí `body` y `encabezado` quedan congelados. Firma SOLO el doctor de la
// nota (28-nov-2026): ni quien la capturó ni el administrador.

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { logMutation } from "@/lib/audit";
import { entrar, pacienteOculto, respuestaDeFallo, leerJson, ESCRIBIR } from "../../_lib/http";
import { signNota } from "../../_lib/service";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const e = await entrar(req, ESCRIBIR, 20);
  if ("res" in e) return e.res;
  const { ctx } = e;
  const body = await leerJson(req);

  try {
    const fila = await prisma.patientDocument.findFirst({
      where: { id: params.id, clinicId: ctx.clinicId, kind: "NOTA_EVOLUCION" },
      select: { patientId: true },
    });
    if (!fila) return NextResponse.json({ error: "Nota no encontrada", code: "NOT_FOUND" }, { status: 404 });
    const oculto = await pacienteOculto(ctx, fila.patientId);
    if (oculto) return oculto;

    const r = await signNota(prisma, ctx.clinicId, params.id, { userId: ctx.userId, rol: ctx.role }, body.body, new Date());
    if (r.ok === false) return respuestaDeFallo(r);

    await logMutation({
      req,
      clinicId: ctx.clinicId,
      userId: ctx.userId,
      entityType: "record",
      entityId: r.value.id,
      action: "update",
      patientId: fila.patientId,
      before: { status: "DRAFT" },
      after: { status: "SIGNED", doctorId: r.value.doctorId, capturoId: r.value.capturoId ?? r.value.doctorId },
    });
    return NextResponse.json(r.value);
  } catch (err) {
    console.error("Sign patient document error:", err);
    return NextResponse.json({ error: "Error al firmar la nota" }, { status: 500 });
  }
}
