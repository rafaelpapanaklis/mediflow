// POST /api/patient-documents/:id/aclaracion { body } — NOTA ACLARATORIA de una
// nota de evolución FIRMADA (28-nov-2026). Es una nota nueva, firmada en el acto
// por quien tiene la sesión (su autor), que apunta a la original; la original
// no se toca (NOM-004 5.11: sin enmendaduras). Sirve para aclarar las notas
// que quedaron a nombre equivocado antes de este cambio.

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { logMutation } from "@/lib/audit";
import { entrar, pacienteOculto, respuestaDeFallo, leerJson, ESCRIBIR } from "../../_lib/http";
import { crearAclaracion, NOTA_KIND } from "../../_lib/service";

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

    const r = await crearAclaracion(prisma, ctx.clinicId, params.id, { userId: ctx.userId }, body.body, new Date());
    if (r.ok === false) return respuestaDeFallo(r);

    await logMutation({
      req,
      clinicId: ctx.clinicId,
      userId: ctx.userId,
      entityType: "record",
      entityId: r.value.id,
      action: "create",
      patientId: fila.patientId,
      texto: "Agregó una nota aclaratoria a una nota de evolución firmada",
      after: { documento: "NOTA_EVOLUCION", aclaraA: params.id, status: "SIGNED", autorId: ctx.userId },
    });
    return NextResponse.json(r.value, { status: 201 });
  } catch (err) {
    console.error("Aclaración de nota de evolución:", err);
    return NextResponse.json({ error: "Error al guardar la nota aclaratoria" }, { status: 500 });
  }
}
