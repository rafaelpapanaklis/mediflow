// /api/invoices/[id]/pagadores — «Paga otra persona» (ws1-t10) visto desde UNA factura.
//
//   GET → { activo, patientId, personas, porPago, deLaFactura, receptorTimbrado }
//         · personas: a quién se puede elegir en «¿Quién paga?» (la lista del paciente);
//         · porPago: quién pagó cada cobro de esta factura (solo los que no pagó el paciente);
//         · deLaFactura: si TODOS los cobros los pagó la misma persona (precarga del CFDI);
//         · receptorTimbrado: a nombre de quién está el CFDI vigente de la factura completa.
//   PUT { guardianId, rfc, nombre, regimen, cp } → guarda en ESA persona los fiscales con los
//         que se acaba de timbrar (nunca en el paciente). Solo administradores, como timbrar.
//
// clinicId de la sesión; billing.view + visibilidad del paciente. Sin el SQL: activo=false,
// todo vacío, y la ficha se pinta como hoy.

import { NextResponse, type NextRequest } from "next/server";
import { getAuthContext, requireAdmin } from "@/lib/auth-context";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { prisma } from "@/lib/prisma";
import { isUsableWhereId } from "@/lib/validations";
import { esIdDePersona, guardarFiscalesEnPersona, pagadorDeLaFactura } from "@/lib/invoices/pagadores";
import {
  estadoPagadores, guardarFiscalesDePersona, pagadoresDePagosObjeto, personaDelPaciente, personasQuePaganDelPaciente, receptorTimbradoDeFactura,
} from "@/lib/invoices/pagadores-db";

export const dynamic = "force-dynamic";
const SIN_CACHE = { "Cache-Control": "no-store" };

async function facturaDeLaSesion(id: string, admin: boolean) {
  const ctx = await getAuthContext();
  if (admin) {
    const err = requireAdmin(ctx);
    if (err || !ctx) return { error: err ?? NextResponse.json({ error: "No autenticado" }, { status: 401 }) };
  } else {
    if (!ctx) return { error: NextResponse.json({ error: "No autenticado" }, { status: 401 }) };
    const denied = denyIfMissingPermission(ctx, "billing.view");
    if (denied) return { error: denied };
  }
  if (!ctx.clinicId || !isUsableWhereId(id)) return { error: NextResponse.json({ error: "Factura inválida" }, { status: 400 }) };
  const inv = await prisma.invoice.findFirst({
    where: { id, clinicId: ctx.clinicId },
    select: { id: true, patientId: true, payments: { select: { id: true, method: true } } },
  });
  if (!inv) return { error: NextResponse.json({ error: "Factura no encontrada" }, { status: 404 }) };
  if (inv.patientId) {
    const oculto = await assertPatientVisible(inv.patientId, { userId: ctx.userId, role: ctx.role, clinicId: ctx.clinicId });
    if (oculto) return { error: oculto };
  }
  return { clinicId: ctx.clinicId as string, inv };
}

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const c = await facturaDeLaSesion(id, false);
  if ("error" in c) return c.error;
  const { activo } = await estadoPagadores();
  const vacio = { activo, patientId: c.inv.patientId, personas: [], porPago: {}, deLaFactura: { tipo: "paciente" }, receptorTimbrado: null };
  if (!activo || !c.inv.patientId) return NextResponse.json(vacio, { headers: SIN_CACHE });
  const [personas, porPago, receptorTimbrado] = await Promise.all([
    personasQuePaganDelPaciente(c.clinicId, c.inv.patientId),
    pagadoresDePagosObjeto(c.clinicId, c.inv.payments.map((p) => p.id)),
    receptorTimbradoDeFactura(c.clinicId, c.inv.id),
  ]);
  return NextResponse.json(
    { activo, patientId: c.inv.patientId, personas, porPago, deLaFactura: pagadorDeLaFactura(c.inv.payments, porPago), receptorTimbrado },
    { headers: SIN_CACHE },
  );
}

export async function PUT(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const c = await facturaDeLaSesion(id, true);
  if ("error" in c) return c.error;
  const body = await req.json().catch(() => ({}));
  if (!esIdDePersona(body?.guardianId)) return NextResponse.json({ error: "Persona inválida" }, { status: 400 });
  if (!c.inv.patientId) return NextResponse.json({ error: "La factura no tiene paciente" }, { status: 400 });
  // rev1 #3 + rev2 A: solo se guarda si lo timbrado sigue siendo DE ESA PERSONA (su RFC guardado o,
  // sin él, su nombre/razón social); nunca el RFC del paciente, uno genérico ni el de un tercero.
  const persona = await personaDelPaciente(c.clinicId, c.inv.patientId, body.guardianId);
  if (!persona) return NextResponse.json({ error: "Esa persona no es de este paciente" }, { status: 404 });
  const pac = await prisma.patient.findFirst({ where: { id: c.inv.patientId, clinicId: c.clinicId }, select: { rfcPaciente: true } });
  if (!guardarFiscalesEnPersona({ timbrado: { rfc: String(body?.rfc ?? ""), nombre: String(body?.nombre ?? "") }, persona, rfcPaciente: pac?.rfcPaciente })) {
    return NextResponse.json({ error: "Lo timbrado no es de esta persona (es del paciente, de otra persona o un RFC genérico): no se guarda en ella.", code: "RECEPTOR_NO_ES_DE_LA_PERSONA" }, { status: 409 });
  }
  const r = await guardarFiscalesDePersona({
    clinicId: c.clinicId, patientId: c.inv.patientId, guardianId: body.guardianId,
    datos: { rfc: body?.rfc, nombre: body?.nombre, regimen: body?.regimen, cp: body?.cp },
  });
  if (!r.ok) return NextResponse.json({ error: r.motivo === "sin-sql" ? "Falta aplicar sql/paga-otra-persona.sql" : "Esa persona no es de este paciente" }, { status: r.motivo === "sin-sql" ? 409 : 404 });
  return NextResponse.json({ ok: true }, { headers: SIN_CACHE });
}
