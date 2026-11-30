// GET /api/patient-documents/preview?patientId=[&templateId=] — la hoja con la
// que arranca el editor: la cabecera que va a llevar y QUÉ LE FALTA (cédula,
// logo), para avisar ANTES de firmar. Sin `templateId` es la hoja EN BLANCO; con
// él, la plantilla ya rellenada con los datos de hoy. No guarda nada.

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { entrar, pacienteOculto, respuestaDeFallo, ESCRIBIR } from "../_lib/http";
import { previewNota } from "../_lib/service";
import { capturoDeLaSesion, doctorParaNotaNueva } from "../_lib/doctor";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const e = await entrar(req, ESCRIBIR, 60);
  if ("res" in e) return e.res;
  const { ctx } = e;

  const q = new URL(req.url).searchParams;
  const patientId = q.get("patientId") ?? "";
  const templateId = q.get("templateId") || null;
  // 28-nov-2026: la cabecera es la del DOCTOR que atendió (o el elegido en el selector), no la de la sesión.
  const doctorIdPedido = q.get("doctorId") || undefined;
  const appointmentId = q.get("appointmentId") || undefined;
  if (!patientId) {
    return NextResponse.json({ error: "patientId requerido" }, { status: 400 });
  }
  const oculto = await pacienteOculto(ctx, patientId);
  if (oculto) return oculto;

  try {
    const ahora = new Date();
    const d = await doctorParaNotaNueva(ctx, patientId, { doctorId: doctorIdPedido, appointmentId }, ahora);
    if ("res" in d) return d.res;
    const r = await previewNota(
      prisma, ctx.clinicId,
      { patientId, templateId, doctorId: d.doctor.doctorId, capturo: capturoDeLaSesion(ctx) },
      ahora,
    );
    // `doctor`: quién quedó y de dónde salió (para el selector). Sin doctor, la hoja va sin él.
    return r.ok === false ? respuestaDeFallo(r) : NextResponse.json({ ...r.value, doctor: d.doctor });
  } catch (err) {
    console.error("Preview patient document error:", err);
    return NextResponse.json({ error: "Error al preparar la nota" }, { status: 500 });
  }
}
