// GET /api/invoices/doctor-que-cobro?patientId=x[&quoteId=y][&facturaDoctorId=z][&appointmentId=c] — el
// selector «Doctor que cobró» de las ventanas que cobran ANTES de que exista la factura («Cobrar hoy», el abono
// al aceptar un presupuesto). Devuelve { activo, doctores, sugerido } con la MISMA regla de Caja que aplica el
// servidor (arreglos 1, m1): la cita con la que nace la factura → el doctor de la factura (el del presupuesto,
// o el que la pantalla ya eligió para la factura nueva) → la cita de hoy del paciente → nadie (ws1-t11).
//
// Solo lectura y solo panel: clinicId de la sesión; el paciente se valida por clínica y visibilidad antes de
// leer nada. El `facturaDoctorId` del cliente es solo una pista para proponer: si no está en la lista, no se
// propone, y al cobrar el servidor vuelve a validar lo que llegue.

import { NextResponse, type NextRequest } from "next/server";
import { getAuthContext } from "@/lib/auth-context";
import { prisma } from "@/lib/prisma";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { DEFAULT_INVOICE_TZ } from "@/lib/invoices/due-date";
import { esIdDeLaBase } from "@/lib/validation/id";
import { doctorDeLaFactura } from "@/lib/quotes/doctor-de-la-factura";
import { doctoresQueCobran, doctorSugeridoDelCobro, estadoDoctorQueCobro } from "@/lib/dinero/doctor-que-cobro-db";
import { puedeCambiarDoctorDePago } from "@/lib/dinero/doctor-que-cobro";

export const dynamic = "force-dynamic";

const SIN_CACHE = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx?.clinicId) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  const denied = denyIfMissingPermission(ctx, "billing.view");
  if (denied) return denied;

  const q = new URL(req.url).searchParams;
  const patientId = (q.get("patientId") ?? "").trim();
  if (!esIdDeLaBase(patientId)) return NextResponse.json({ error: "Falta el paciente" }, { status: 400 });
  const paciente = await prisma.patient.findFirst({ where: { id: patientId, clinicId: ctx.clinicId }, select: { id: true } });
  if (!paciente) return NextResponse.json({ error: "Paciente no encontrado" }, { status: 404 });
  const oculto = await assertPatientVisible(patientId, { userId: ctx.userId, role: ctx.role, clinicId: ctx.clinicId });
  if (oculto) return oculto;

  const { activo } = await estadoDoctorQueCobro();
  if (!activo) return NextResponse.json({ activo: false, doctores: [], sugerido: { doctorId: null, origen: null }, puedeCambiar: false }, { headers: SIN_CACHE });

  let facturaDoctorId: string | null = null;
  const quoteId = (q.get("quoteId") ?? "").trim();
  const pista = (q.get("facturaDoctorId") ?? "").trim();
  if (esIdDeLaBase(quoteId)) {
    // La misma regla con la que «Cargar» le pone doctor a la factura que nace del presupuesto.
    const quote = await prisma.quote.findFirst({ where: { id: quoteId, clinicId: ctx.clinicId, patientId }, select: { createdById: true } });
    if (quote?.createdById) {
      const esDoctor = (await prisma.user.findFirst({ where: { id: quote.createdById, clinicId: ctx.clinicId, role: "DOCTOR" }, select: { id: true } })) !== null;
      facturaDoctorId = doctorDeLaFactura(quote.createdById, esDoctor);
    }
  } else if (esIdDeLaBase(pista)) {
    facturaDoctorId = pista;
  }

  // La cita con la que nace la factura («Cobrar hoy» desde una cita): de esta clínica y de ESTE paciente.
  let citaDoctorId: string | null = null;
  const appointmentId = (q.get("appointmentId") ?? "").trim();
  if (esIdDeLaBase(appointmentId)) {
    const cita = await prisma.appointment.findFirst({ where: { id: appointmentId, clinicId: ctx.clinicId, patientId }, select: { doctorId: true } });
    citaDoctorId = cita?.doctorId ?? null;
  }

  const timezone = (ctx.clinic?.timezone as string | null | undefined) || DEFAULT_INVOICE_TZ;
  const [doctores, sugerido] = await Promise.all([
    doctoresQueCobran(ctx.clinicId),
    doctorSugeridoDelCobro({ clinicId: ctx.clinicId, citaDoctorId, facturaDoctorId, patientId, timezone }),
  ]);
  return NextResponse.json({ activo: true, doctores, sugerido, puedeCambiar: puedeCambiarDoctorDePago(ctx) }, { headers: SIN_CACHE });
}
