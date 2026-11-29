import { visitasConHojas } from "@/lib/orthodontics/visitas-con-hojas";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { PatientPortalClient } from "./portal-client";
import { dateISOInTz, timeHHMMInTz, durationMinutes } from "@/lib/agenda/legacy-helpers";
import { signMaybeUrls } from "@/lib/storage";
import { soloDeSuClinica } from "@/lib/storage-paths";
import type { Metadata } from "next";
import { loQueAunNoSeDebeDeFacturas } from "@/lib/dinero/lo-que-se-debe.server";
import { debeEnElPortal, pendienteDeFacturaEnElPortal, seDebeEnElPortal } from "@/lib/dinero/debe-en-el-portal";

interface Props { params: Promise<{ token: string }> }

export const metadata: Metadata = { title: "Mi Portal — DaleControl" };

export default async function PatientPortalPage(props: Props) {
  const params = await props.params;
  // Minimización de datos (NOM-024/LFPDPPP): select explícito de SOLO lo que
  // el portal renderiza. Sin spreads del modelo completo — eso filtraba al
  // HTML público notes internas, SOAP completo (aun con isPrivate), CURP/RFC,
  // portalToken y tokens de telemedicina.
  //
  // M8 (auditoría 30-sep-2026): el portal se rige por lo que la clínica YA
  // borró. `deletedAt` del paciente (baja ARCO / archivado) → 404, igual que su
  // API gemela `/api/portal/[token]`; y los archivos y consentimientos
  // borrados por la clínica (soft-delete) no se listan ni se firman: una
  // radiografía subida al paciente equivocado y borrada seguía visible, con URL
  // firmada, para el titular de la liga.
  const patient = await prisma.patient.findFirst({
    where: { portalToken: params.token, deletedAt: null },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      patientNumber: true,
      email: true,
      phone: true,
      dob: true,
      bloodType: true,
      allergies: true,
      chronicConditions: true,
      // Solo para validar expiración server-side; NO se serializa al cliente.
      portalTokenExpiry: true,
      clinic: {
        select: {
          id: true, name: true, logoUrl: true, phone: true,
          specialty: true, address: true, city: true, timezone: true,
        },
      },
      appointments: {
        orderBy: { startsAt: "desc" },
        take: 20,
        select: {
          id: true, type: true, status: true, startsAt: true, endsAt: true,
          doctor: { select: { firstName: true, lastName: true, color: true } },
        },
      },
      records: {
        orderBy: { visitDate: "desc" },
        take: 10,
        select: {
          id: true, visitDate: true,
          doctor: { select: { firstName: true, lastName: true } },
        },
      },
      invoices: {
        orderBy: { createdAt: "desc" },
        select: {
          id: true, status: true, total: true, paid: true,
          balance: true, createdAt: true,
        },
      },
      files: {
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: {
          id: true, name: true, url: true, category: true, clinicId: true,
          mimeType: true, createdAt: true, notes: true, takenAt: true,
        },
      },
      consentForms: {
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        select: {
          id: true, procedure: true, signedAt: true,
          expiresAt: true, signatureUrl: true, content: true,
        },
      },
    },
  });

  if (!patient) notFound();

  // Check token not expired
  if (patient.portalTokenExpiry && new Date(patient.portalTokenExpiry) < new Date()) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4 text-white text-center">
        <div>
          <div className="text-5xl mb-4">⏰</div>
          <h1 className="text-2xl font-bold mb-2">Enlace expirado</h1>
          <p className="text-slate-400">Solicita un nuevo enlace a tu clínica.</p>
        </div>
      </div>
    );
  }

  // El bucket patient-files es privado: las URLs guardadas se firman
  // on-demand con TTL corto (como /api/consent), todas en UN round-trip.
  // Auditoría cloudflare (v2-m1): solo se firma lo que vive bajo la carpeta de la clínica de la fila; una
  // fila plantada antes del arreglo con `cB/…` o `signatures/cB/…` sale vacía en vez de firmada.
  const signed = await signMaybeUrls([
    ...patient.files.map((f) => soloDeSuClinica(f.url, f.clinicId)),
    ...patient.consentForms.map((c) => c.signatureUrl),
  ]);
  const fileUrls = signed.slice(0, patient.files.length);
  const signatureUrls = signed.slice(patient.files.length);

  const tz = patient.clinic.timezone;
  const citasCompletadas = patient.appointments.filter((a) => a.status === "COMPLETED");
  // Hojas de control firmadas (tolera que las tablas de ortodoncia no estén): si falla, solo las citas.
  const hojasFirmadas = await prisma.orthoTreatmentCard
    .findMany({
      where: { patientId: patient.id, clinicId: patient.clinic.id, status: "SIGNED", deletedAt: null },
      select: { appointmentId: true, visitDate: true },
      take: 200,
    })
    .catch(() => [] as { appointmentId: string | null; visitDate: Date }[]);
  const visitasTotales = visitasConHojas({
    citasCompletadas: citasCompletadas.map((a) => ({ id: a.id, startsAt: a.startsAt })),
    hojasFirmadas,
    zona: tz,
  });
  const serialized = {
    firstName: patient.firstName,
    lastName: patient.lastName,
    patientNumber: patient.patientNumber,
    email: patient.email,
    phone: patient.phone,
    bloodType: patient.bloodType,
    allergies: patient.allergies,
    chronicConditions: patient.chronicConditions,
    dob: patient.dob?.toISOString() ?? null,
    clinic: patient.clinic,
    appointments: patient.appointments.map(a => ({
      id:           a.id,
      type:         a.type,
      status:       a.status,
      date:         dateISOInTz(a.startsAt, tz),
      startTime:    timeHHMMInTz(a.startsAt, tz),
      endTime:      timeHHMMInTz(a.endsAt,   tz),
      durationMins: durationMinutes(a.startsAt, a.endsAt),
      startsAt:     a.startsAt.toISOString(),
      endsAt:       a.endsAt.toISOString(),
      doctor:       a.doctor,
    })),
    // H19: «Visitas» cuenta también los controles de ortodoncia FIRMADOS que no son ya una cita
    // completada (sin cita, o cuya cita nadie marcó como atendida). Ver `visitasConHojas`.
    visitasExtra: Math.max(0, visitasTotales - citasCompletadas.length),
    records: patient.records.map(r => ({
      id:        r.id,
      visitDate: r.visitDate instanceof Date ? r.visitDate.toISOString() : String(r.visitDate),
      doctor:    r.doctor,
    })),
    invoices: patient.invoices.map(i => ({
      id:        i.id,
      status:    i.status,
      total:     i.total,
      paid:      i.paid,
      balance:   i.balance,
      createdAt: i.createdAt.toISOString(),
    })),
    files: patient.files.map((f, idx) => ({
      id:        f.id,
      name:      f.name,
      url:       fileUrls[idx] || "",
      category:  f.category,
      mimeType:  f.mimeType,
      notes:     f.notes,
      createdAt: f.createdAt.toISOString(),
      takenAt:   f.takenAt?.toISOString() ?? null,
    })),
    consentForms: patient.consentForms.map((c, idx) => ({
      id:           c.id,
      procedure:    c.procedure,
      content:      c.content,
      signedAt:     c.signedAt?.toISOString() ?? null,
      expiresAt:    c.expiresAt.toISOString(),
      signatureUrl: signatureUrls[idx] || null,
    })),
  };

  // arreglos1 (m2 de t12): «Saldo pendiente» / «Pendiente» = lo que se debe, con la MISMA regla que el portal
  // con cuenta (api/paciente/summary): facturas por cobrar (sin borradores) menos lo que aún no se debe.
  // Antes el cliente sumaba el saldo de todo lo no cancelado: a Diego le decía $25,000 y no $5,000.
  const porCobrar = patient.invoices.filter(seDebeEnElPortal);
  const noSeDebe = await loQueAunNoSeDebeDeFacturas(porCobrar.map((i) => ({ id: i.id, clinicId: patient.clinic.id })));
  const saldoQueSeDebe = debeEnElPortal(porCobrar, noSeDebe);

  // rev2 m1: cada factura de «Pagos» dice su «Pendiente» con la MISMA regla (y aparte lo por hacer).
  const invoices = serialized.invoices.map((i) => ({ ...i, ...pendienteDeFacturaEnElPortal(i, noSeDebe) }));

  return <PatientPortalClient patient={{ ...serialized, invoices, saldoQueSeDebe } as any} />;
}
