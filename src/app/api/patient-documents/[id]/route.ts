// Una nota de evolución: leerla tal y como se guardó, o editar su borrador.

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { entrar, pacienteOculto, respuestaDeFallo, leerJson, VER, ESCRIBIR } from "../_lib/http";
import { getNotaParaEditar, NOTA_KIND, reasignarDoctorNota, updateNotaDraft } from "../_lib/service";
import { esDoctorQueAtiende } from "@/lib/clinical/doctor-de-la-nota";
import { doctorVeAlPaciente } from "../_lib/doctor";
import { logMutation } from "@/lib/audit";

export const dynamic = "force-dynamic";

// La nota se busca por (id, clinicId) y DESPUÉS se comprueba la visibilidad de
// SU paciente: con solo el id no se puede leer la nota de un paciente restringido.
async function notaVisible(ctx: Parameters<typeof pacienteOculto>[0], id: string) {
  const fila = await prisma.patientDocument.findFirst({
    where: { id, clinicId: ctx.clinicId, kind: "NOTA_EVOLUCION" },
    select: { patientId: true },
  });
  if (!fila) return NextResponse.json({ error: "Nota no encontrada", code: "NOT_FOUND" }, { status: 404 });
  return pacienteOculto(ctx, fila.patientId);
}

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const e = await entrar(req, VER, 60);
  if ("res" in e) return e.res;
  const { ctx } = e;
  try {
    const oculto = await notaVisible(ctx, params.id);
    if (oculto) return oculto;
    // Lo firmado (y lo ajeno) sale tal cual se guardó; solo el borrador propio
    // lleva la cabecera de hoy, que es la que se congelará al firmar.
    const nota = await getNotaParaEditar(prisma, ctx.clinicId, params.id, { userId: ctx.userId, rol: ctx.role }, new Date());
    if (!nota) return NextResponse.json({ error: "Nota no encontrada", code: "NOT_FOUND" }, { status: 404 });
    return NextResponse.json(nota);
  } catch (err) {
    console.error("Get patient document error:", err);
    return NextResponse.json({ error: "Error al abrir la nota" }, { status: 500 });
  }
}

// PATCH { body } — solo borradores. Lo firmado no se reescribe. Lo edita su
// doctor o quien la capturó (28-nov-2026; rev1 M6: el administrador ya no).
// PATCH { doctorId } — el DUEÑO (SUPER_ADMIN) cambia el doctor de una nota
// PENDIENTE (nunca de una firmada). El nuevo doctor se valida: activo, de la
// clínica y que atienda.
export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const e = await entrar(req, ESCRIBIR, 30);
  if ("res" in e) return e.res;
  const { ctx } = e;
  const body = await leerJson(req);
  try {
    const oculto = await notaVisible(ctx, params.id);
    if (oculto) return oculto;
    if (body.doctorId !== undefined) {
      // El doctor ANTERIOR, para la bitácora (rev1, m2).
      const antes = await prisma.patientDocument.findFirst({
        where: { id: params.id, clinicId: ctx.clinicId, kind: NOTA_KIND },
        select: { doctorId: true },
      });
      if (!(await esDoctorQueAtiende(prisma, ctx.clinicId, body.doctorId))) {
        return NextResponse.json({ error: "Ese doctor no es válido en esta clínica", code: "DOCTOR_INVALIDO" }, { status: 400 });
      }
      const re = await reasignarDoctorNota(
        prisma, ctx.clinicId, params.id, { userId: ctx.userId, rol: ctx.role }, body.doctorId as string, new Date(),
      );
      if (re.ok === false) return respuestaDeFallo(re);
      const fila = await prisma.patientDocument.findFirst({ where: { id: params.id, clinicId: ctx.clinicId }, select: { patientId: true } });
      if (fila && re.value.doctorId !== ctx.userId) await doctorVeAlPaciente(ctx.clinicId, fila.patientId, re.value.doctorId);
      await logMutation({
        req,
        clinicId: ctx.clinicId,
        userId: ctx.userId,
        entityType: "record",
        entityId: re.value.id,
        action: "update",
        patientId: fila?.patientId ?? null,
        texto: `Cambió el doctor de una nota pendiente a ${re.value.doctorNombre || "otro doctor"}`,
        before: { documento: "NOTA_EVOLUCION", doctorId: antes?.doctorId ?? null },
        after: { documento: "NOTA_EVOLUCION", doctorId: re.value.doctorId },
      });
      return NextResponse.json(re.value);
    }
    const r = await updateNotaDraft(prisma, ctx.clinicId, params.id, { userId: ctx.userId, rol: ctx.role }, body.body, new Date());
    if (r.ok === false) return respuestaDeFallo(r);
    await logMutation({
      req,
      clinicId: ctx.clinicId,
      userId: ctx.userId,
      entityType: "record",
      entityId: r.value.id,
      action: "update",
      before: { documento: "NOTA_EVOLUCION", borrador: "anterior" },
      after: {
        documento: "NOTA_EVOLUCION", borrador: "editado", largo: r.value.body.length,
        doctorId: r.value.doctorId, editoId: ctx.userId,
      },
    });
    return NextResponse.json(r.value);
  } catch (err) {
    console.error("Update patient document error:", err);
    return NextResponse.json({ error: "Error al guardar la nota" }, { status: 500 });
  }
}
