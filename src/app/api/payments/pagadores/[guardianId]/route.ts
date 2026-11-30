// /api/payments/pagadores/[guardianId] — editar o dar de baja (lógica) a una persona
// de «Paga otra persona» (ws1-t10). Mismas puertas que el alta: sesión, permiso de
// cobrar/crear/editar facturas, paciente de esta clínica y visible, y la persona tiene
// que ser de la lista de ESE paciente.
//
//   PATCH  { patientId, …datos }   → { persona }
//   DELETE ?patientId=…            → { ok }   (deletedAt; nunca se borra la fila)

import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { logMutation } from "@/lib/audit";
import { esIdDePersona, nombreYParentesco, validarPersonaQuePaga } from "@/lib/invoices/pagadores";
import { bajaPersonaQuePaga, editarPersonaQuePaga } from "@/lib/invoices/pagadores-db";
import { pacienteDeLaSesion } from "@/lib/invoices/pagadores-sesion";

export const dynamic = "force-dynamic";
const SIN_CACHE = { "Cache-Control": "no-store" };

export async function PATCH(req: NextRequest, props: { params: Promise<{ guardianId: string }> }) {
  const { guardianId } = await props.params;
  const body = await req.json().catch(() => ({}));
  const c = await pacienteDeLaSesion(body?.patientId, "escribir");
  if ("error" in c) return c.error;
  if (!esIdDePersona(guardianId)) return NextResponse.json({ error: "Persona inválida" }, { status: 400 });
  const v = validarPersonaQuePaga(body ?? {});
  if ("error" in v) return NextResponse.json({ error: v.error, campo: v.campo }, { status: 400 });
  // rev1 (MAYOR 1): el formulario del tutor principal no manda teléfono ni correo (se quedan como están).
  const contactoEnviado = body?.telefono !== undefined || body?.correo !== undefined;
  const r = await editarPersonaQuePaga({ clinicId: c.ctx.clinicId, patientId: c.patientId, guardianId, datos: v.datos, contactoEnviado });
  if ("error" in r) return NextResponse.json({ error: r.error }, { status: r.status });
  await logMutation({
    req, clinicId: c.ctx.clinicId, userId: c.ctx.userId,
    patientId: c.patientId,
    categoria: "dinero",
    texto: `Actualizó a ${nombreYParentesco(r.persona.nombre, r.persona.parentescoTexto)} en «Paga otra persona»`,
    entityType: "ped-guardian", entityId: guardianId, action: "update",
    // Sin teléfono, correo ni RFC en la bitácora: solo si cambiaron.
    before: { fullName: r.antes?.nombre, parentesco: r.antes?.parentesco, relacion: r.antes?.relacion || null, telefonoCapturado: !!r.antes?.telefono, correoCapturado: !!r.antes?.correo, rfcCapturado: !!r.antes?.fiscales.rfc },
    after: { fullName: r.persona.nombre, parentesco: r.persona.parentesco, relacion: r.persona.relacion || null, telefonoCapturado: !!r.persona.telefono, correoCapturado: !!r.persona.correo, rfcCapturado: !!r.persona.fiscales.rfc },
  });
  revalidatePath(`/dashboard/patients/${c.patientId}`);
  return NextResponse.json({ persona: r.persona }, { headers: SIN_CACHE });
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ guardianId: string }> }) {
  const { guardianId } = await props.params;
  const c = await pacienteDeLaSesion(req.nextUrl.searchParams.get("patientId"), "escribir");
  if ("error" in c) return c.error;
  if (!esIdDePersona(guardianId)) return NextResponse.json({ error: "Persona inválida" }, { status: 400 });
  const r = await bajaPersonaQuePaga({ clinicId: c.ctx.clinicId, patientId: c.patientId, guardianId });
  if ("error" in r) return NextResponse.json({ error: r.error }, { status: r.status });
  await logMutation({
    req, clinicId: c.ctx.clinicId, userId: c.ctx.userId,
    patientId: c.patientId,
    categoria: "dinero",
    texto: `Quitó a ${nombreYParentesco(r.persona.nombre, r.persona.parentescoTexto)} de «Paga otra persona»`,
    entityType: "ped-guardian", entityId: guardianId, action: "soft_delete",
    before: { fullName: r.persona.nombre, parentesco: r.persona.parentesco, deletedAt: null },
    after: { deletedAt: new Date().toISOString() },
  });
  revalidatePath(`/dashboard/patients/${c.patientId}`);
  return NextResponse.json({ ok: true }, { headers: SIN_CACHE });
}
