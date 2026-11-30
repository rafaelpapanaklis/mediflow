// GET /api/paciente/summary — Implementa A5. Respuesta: PacienteSummaryResponse.
// · getPatientPortalContext() | 401.
// · patientIds = ctx.links.map(l => l.patientId). Si 0 links → respuesta vacía
//   válida (clinics: [], upcoming: [], pendingByClinic: [], pendingTotal: 0).
// · clinics: patientAccountLink → include patient { select id, patientNumber,
//   clinic { id, name, slug, logoUrl, city, phone } } → mapear a PacienteClinica.
// · upcoming: appointment.findMany({ patientId in, startsAt >= now,
//   status notIn [CANCELLED, NO_SHOW] }, orderBy startsAt asc, take 5,
//   select paciente-safe: id, clinicId, type, status, startsAt, endsAt,
//   doctor { firstName, lastName } → doctorName).
// · pendingByClinic: invoice.groupBy o findMany({ patientId in, status in
//   [PENDING, PARTIAL, OVERDUE] }, select clinicId, balance) y sumar en JS.
// · Máximo 3-4 queries; NUNCA exponer campos fuera del contrato (types.ts).
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { loQueAunNoSeDebeDeFacturas } from "@/lib/dinero/lo-que-se-debe.server";
import { ESTADOS_QUE_SE_DEBEN_EN_EL_PORTAL, exigibleDeFactura } from "@/lib/dinero/debe-en-el-portal";
import { getPatientPortalContext, pacienteUnauthorized } from "@/lib/patient-portal/guard";
import { hayQueNombrarAlPaciente } from "@/lib/patient-portal/ortodoncia-portal";
import type {
  PacienteCita,
  PacienteClinica,
  PacienteSummaryResponse,
} from "@/lib/patient-portal/types";
import { nombreDelDoctor } from "@/lib/reminders/doctor-del-mensaje";

export const dynamic = "force-dynamic";

const round2 = (n: number) => Math.round(n * 100) / 100;

export async function GET() {
  try {
    const ctx = await getPatientPortalContext();
    if (!ctx) return pacienteUnauthorized();

    // ctx.links es la fuente de verdad multi-tenant (cuenta ↔ expedientes).
    const patientIds = ctx.links.map((l) => l.patientId);

    if (patientIds.length === 0) {
      const empty: PacienteSummaryResponse = {
        me: ctx.account,
        clinics: [],
        upcoming: [],
        pendingByClinic: [],
        pendingTotal: 0,
      };
      return NextResponse.json(empty);
    }

    const now = new Date();
    const [links, appointments, invoices] = await Promise.all([
      // Clínicas vinculadas (solo pacientes no borrados).
      prisma.patientAccountLink.findMany({
        // Seguridad (auditoría «cloudflare», nº7): solo los expedientes que el guard dejó
        // pasar (ctx.links: siguen con el email de esta cuenta). Mismo criterio que el
        // guard, sin repetirlo en SQL (revisión t12, m3).
        where: { accountId: ctx.account.id, patientId: { in: ctx.links.map((l) => l.patientId) }, patient: { deletedAt: null } },
        select: {
          clinicId: true,
          patient: {
            select: {
              id: true,
              patientNumber: true,
              clinic: {
                select: {
                  id: true,
                  name: true,
                  slug: true,
                  logoUrl: true,
                  city: true,
                  phone: true,
                },
              },
            },
          },
        },
      }),
      // Próximas 5 citas — select paciente-safe (sin notes, price ni tokens tele).
      prisma.appointment.findMany({
        where: {
          patientId: { in: patientIds },
          startsAt: { gte: now },
          status: { notIn: ["CANCELLED", "NO_SHOW"] },
        },
        orderBy: { startsAt: "asc" },
        take: 5,
        select: {
          id: true,
          clinicId: true,
          type: true,
          status: true,
          startsAt: true,
          endsAt: true,
          doctor: { select: { firstName: true, lastName: true } },
          // ws1-t5 (93): de quién es la cita, cuando la cuenta lleva a varios.
          patient: { select: { firstName: true, lastName: true } },
        },
      }),
      // Saldo pendiente: solo clinicId + balance (sin items ni notes).
      prisma.invoice.findMany({
        where: {
          patientId: { in: patientIds },
          // La misma regla que el portal por enlace (arreglos1 m2): `debe-en-el-portal.ts`.
          status: { in: [...ESTADOS_QUE_SE_DEBEN_EN_EL_PORTAL] },
        },
        select: { id: true, clinicId: true, balance: true },
      }),
    ]);
    // Lo que debe DE VERDAD (26-oct, Rafael): de un plan de tratamiento, lo hecho menos lo pagado; de
    // ortodoncia «Precio total a plazos», lo vencido. Lo aceptado y sin hacer no es un saldo.
    const noSeDebe = await loQueAunNoSeDebeDeFacturas(invoices);
    const exigible = (inv: { id: string; balance: number }) => exigibleDeFactura(inv, noSeDebe);

    const clinics: PacienteClinica[] = links.map((l) => ({
      clinicId: l.clinicId,
      clinicName: l.patient.clinic.name,
      clinicSlug: l.patient.clinic.slug,
      logoUrl: l.patient.clinic.logoUrl,
      city: l.patient.clinic.city,
      phone: l.patient.clinic.phone,
      patientId: l.patient.id,
      patientNumber: l.patient.patientNumber,
    }));

    const nombrar = hayQueNombrarAlPaciente(links.map((l) => ({ patientId: l.patient.id })));

    const upcoming: PacienteCita[] = appointments.map((a) => ({
      id: a.id,
      clinicId: a.clinicId,
      type: a.type,
      status: a.status,
      startsAt: a.startsAt.toISOString(),
      endsAt: a.endsAt.toISOString(),
      // null en una cita «Sin doctor» (ws1-t10): la interfaz omite «Con …».
      doctorName: nombreDelDoctor(a.doctor),
      ...(nombrar ? { patientName: `${a.patient.firstName} ${a.patient.lastName}`.trim() } : {}),
    }));

    // Suma de balances por clínica en JS (redondeo a 2 decimales).
    const pendingMap = new Map<string, number>();
    for (const inv of invoices) {
      pendingMap.set(inv.clinicId, (pendingMap.get(inv.clinicId) || 0) + exigible(inv));
    }
    const pendingByClinic = Array.from(pendingMap.entries()).map(([clinicId, amount]) => ({
      clinicId,
      amount: round2(amount),
    }));
    const pendingTotal = round2(
      invoices.reduce((sum, inv) => sum + exigible(inv), 0)
    );

    const response: PacienteSummaryResponse = {
      me: ctx.account,
      clinics,
      upcoming,
      pendingByClinic,
      pendingTotal,
    };
    return NextResponse.json(response);
  } catch (error) {
    console.error("[paciente/summary] error:", error);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
