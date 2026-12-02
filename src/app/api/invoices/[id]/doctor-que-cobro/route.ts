// /api/invoices/[id]/doctor-que-cobro — «Doctor que cobró» de los pagos de una factura (ws1-t11, White Smile).
//
//   GET   → { activo, doctores, sugerido, porPago, puedeCambiar, cancelada }: la lista del selector al cobrar,
//           el doctor propuesto (factura → cita de hoy → nadie) y quién cobró cada pago del historial.
//   PATCH { paymentId, doctorId } → cambia SOLO la atribución de un pago ya registrado (doctorId null =
//           «Sin asignar»). ADMIN y SUPER_ADMIN siempre; los demás solo con «Cambiar el doctor de un pago»
//           (Equipo → Permisos) — si no, 403. Vale con la factura pagada o la caja cerrada; cancelada, no.
//           Deja su fila en Movimientos: «Cambió el doctor del pago de $X del <fecha>: A → B».
//
// ⛔ SOLO PANEL: esta ruta pide sesión del equipo de la clínica (clinicId de la sesión, nunca del cliente) y
// el paciente nunca la ve (regla 5 de ws1-t11; la fija test:pago-doctor-que-cobro).

import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth-context";
import { prisma } from "@/lib/prisma";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { logMutation } from "@/lib/audit";
import { revalidateAfter } from "@/lib/cache/revalidate";
import { fechaHoraParaTexto, montoParaTexto } from "@/lib/movimientos-paciente/textos";
import { DEFAULT_INVOICE_TZ } from "@/lib/invoices/due-date";
import {
  MENSAJE_SIN_PERMISO_DOCTOR_DE_PAGO,
  PERMISO_CAMBIAR_DOCTOR_DE_PAGO,
  puedeCambiarDoctorDePago,
  textoCambioDeDoctor,
} from "@/lib/dinero/doctor-que-cobro";
import { cambiarDoctorDelPago, doctorQueCobroDeFactura } from "@/lib/dinero/doctor-que-cobro-db";
import { esIdDeLaBase } from "@/lib/validation/id";

export const dynamic = "force-dynamic";

const SIN_CACHE = { "Cache-Control": "no-store" };

async function contexto(invoiceId: string) {
  const ctx = await getAuthContext();
  if (!ctx?.clinicId) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const denied = denyIfMissingPermission(ctx, "billing.view");
  if (denied) return { error: denied };
  if (!esIdDeLaBase(invoiceId)) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  const inv = await prisma.invoice.findFirst({ where: { id: invoiceId, clinicId: ctx.clinicId }, select: { id: true, patientId: true } });
  if (!inv) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  if (inv.patientId) {
    const oculto = await assertPatientVisible(inv.patientId, { userId: ctx.userId, role: ctx.role, clinicId: ctx.clinicId });
    if (oculto) return { error: oculto };
  }
  return {
    ctx,
    inv,
    timezone: (ctx.clinic?.timezone as string | null | undefined) || DEFAULT_INVOICE_TZ,
  };
}

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const c = await contexto(params.id);
  if ("error" in c) return c.error;
  const datos = await doctorQueCobroDeFactura({
    clinicId: c.ctx.clinicId,
    invoiceId: params.id,
    timezone: c.timezone,
    puedeCambiar: puedeCambiarDoctorDePago(c.ctx),
  });
  if (!datos) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(datos, { headers: SIN_CACHE });
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const c = await contexto(params.id);
  if ("error" in c) return c.error;
  if (!puedeCambiarDoctorDePago(c.ctx)) {
    return NextResponse.json({ error: MENSAJE_SIN_PERMISO_DOCTOR_DE_PAGO, permiso: PERMISO_CAMBIAR_DOCTOR_DE_PAGO }, { status: 403 });
  }
  const body = await req.json().catch(() => null);
  const paymentId = body?.paymentId;
  if (!esIdDeLaBase(paymentId)) return NextResponse.json({ error: "Pago no encontrado" }, { status: 404 });
  if (!body || !("doctorId" in body)) return NextResponse.json({ error: "Elige el doctor que cobró (o «Sin asignar»)." }, { status: 400 });

  const r = await cambiarDoctorDelPago({ clinicId: c.ctx.clinicId, invoiceId: params.id, paymentId, pedido: body.doctorId });
  if ("error" in r) return NextResponse.json({ error: r.error }, { status: r.status });

  if (r.cambio) {
    await logMutation({
      patientId: r.patientId,
      texto: `${textoCambioDeDoctor({
        monto: montoParaTexto(r.monto),
        fecha: fechaHoraParaTexto(r.paidAt, c.timezone),
        antes: r.antes.nombre,
        despues: r.despues.nombre,
      })} (factura ${r.invoiceNumber})`,
      req,
      clinicId: c.ctx.clinicId,
      userId: c.ctx.userId,
      entityType: "invoice",
      entityId: params.id,
      action: "update",
      before: { pago: paymentId, doctorCobro: r.antes.nombre ?? "Sin asignar", doctorCobroId: r.antes.doctorId },
      after: { pago: paymentId, doctorCobro: r.despues.nombre ?? "Sin asignar", doctorCobroId: r.despues.doctorId },
    });
    revalidateAfter("invoices");
    if (r.patientId) revalidatePath(`/dashboard/patients/${r.patientId}`);
  }
  return NextResponse.json(
    { ok: true, cambio: r.cambio, pago: { doctorId: r.despues.doctorId, nombre: r.despues.nombre, guardado: true } },
    { headers: SIN_CACHE },
  );
}
