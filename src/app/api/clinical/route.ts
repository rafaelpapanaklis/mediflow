import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth-context";
import { logMutation } from "@/lib/audit";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { getVisiblePatientClinicIds, sharedRecordScope, ownPrivateRecordsOnly } from "@/lib/branches";
import {
  sumInvoiceItems,
  computeInvoiceTotal,
  itemLineTotal,
  clinicInvoiceTaxDefaults,
  round2,
} from "@/lib/invoice-totals";
import {
  EMPTY_NOTE_ERROR,
  isClinicalNoteEmpty,
  normalizeNoteStatus,
  sinClavesDeRastro,
} from "@/lib/clinical/note-validation";
import { resolveNoteAppointmentId, sanitizeAppointmentId } from "@/lib/clinical/note-appointment-link";
import {
  esBorradorAdoptable,
  fusionarConElBorrador,
  specialtyDataAdoptada,
  type NotaLigadaALaCita,
} from "@/lib/clinical/borrador-de-la-cita";
import { calendarDayRangeUtc, todayInTz } from "@/lib/agenda/time-utils";
import { doctorDeFacturaNueva } from "@/lib/invoices/doctor-de-factura.server";
import {
  nextInvoiceNumber,
  withInvoiceNumberRetry,
} from "@/lib/invoices/next-invoice-number";
import { procedimientosParaElBorrador } from "@/lib/treatments/sin-doble-cobro.server";
import { citaParaLaNota } from "@/lib/treatments/cita-del-hecho.server";
import { nombreDe, resolverDoctorDeLaNota } from "@/lib/clinical/doctor-de-la-nota";
import { ensureUserCanSeePatient } from "@/lib/patient-visibility";

export const dynamic = "force-dynamic";

// NOM-004: misma validación de payload que /api/clinical-notes para no aceptar
// expedientes sin paciente. specialtyData se sanea aparte (status/signedAt).
const CreateSchema = z.object({
  patientId: z.string().min(1),
  // La cita a la que la ficha propone ligar la nota. z.any() a propósito: un
  // valor raro aquí se IGNORA (se guarda sin ligar), no tumba la nota con un 400.
  appointmentId: z.any().optional(),
  subjective: z.string().nullable().optional(),
  objective: z.string().nullable().optional(),
  assessment: z.string().nullable().optional(),
  plan: z.string().nullable().optional(),
  diagnoses: z.any().optional(),
  vitals: z.record(z.any()).nullable().optional(),
  specialtyData: z.record(z.any()).nullable().optional(),
  autoInvoice: z.boolean().optional(),
  // v18 (t5 de la v17, m2): «Marcar y escribir la nota» de la tarjeta del plan — `appointmentId` es la cita
  // ELEGIDA al marcar «Hecho» y la nota se liga a ella aunque sea de otro día u otro doctor (reglas en
  // `citaParaLaNota`). Sin esto, la regla de siempre (`resolveNoteAppointmentId`).
  citaElegida: z.boolean().optional(),
  // 28-nov-2026: el DOCTOR de la consulta (selector «Doctor» de la nota). Ausente = el cliente no tiene
  // selector (formularios de otras especialidades): el doctor sale de la cita; sin cita, la sesión (como
  // antes). `null`/"" = el selector está vacío → hay que elegirlo (400). z.any(): lo valida el servidor.
  doctorId: z.any().optional(),
});

// Contexto vía el helper CENTRAL (getAuthContext): misma resolución
// cookie→clínica que la copia local que había aquí, pero aplicando el gate
// de plan vencido que las copias locales se saltaban. ctx.user es la fila
// User (include clinic) con permissionsOverride normalizado.
async function getDbUser() {
  const ctx = await getAuthContext();
  return ctx?.user ?? null;
}

export async function GET(req: NextRequest) {
  const dbUser = await getDbUser();
  if (!dbUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // NOM-004 PERMISOS-CONSISTENCIA: leer el expediente requiere permiso explícito
  // (igual que /api/records GET); antes solo pedía sesión.
  const denied = denyIfMissingPermission(dbUser, "medicalRecord.view");
  if (denied) return denied;
  const patientId = req.nextUrl.searchParams.get("patientId");
  if (!patientId) return NextResponse.json({ error: "patientId required" }, { status: 400 });
  // Visibilidad por paciente: el where de abajo filtra por patientId + sede(s), así
  // que sin este gate se leía el expediente de un restringido con solo su id.
  // Scoped a la sede activa (con PATIENT_SHARING off = comportamiento actual; la
  // interacción visibilidad×sedes-compartidas queda como follow-up al encender flag).
  const hidden = await assertPatientVisible(patientId, {
    userId: dbUser.id,
    role: dbUser.role,
    clinicId: dbUser.clinicId,
  });
  if (hidden) return hidden;
  // MULTI-CLÍNICA · FASE 2 — consultas/expediente legibles desde una sede
  // vinculada. Sólo LECTURA: el POST de más abajo sigue creando y validando
  // contra dbUser.clinicId (una consulta nace siempre en la sede activa).
  const visibleClinicIds = await getVisiblePatientClinicIds(dbUser.clinicId);
  // `&id=` (rev1, m3): UNA consulta de este paciente, con las mismas reglas de arriba. «Abrir» desde
  // «Pendientes de mi firma» la pide cuando no viene entre las 20 últimas de la ficha.
  const unaSola = req.nextUrl.searchParams.get("id");
  const records = await prisma.medicalRecord.findMany({
    // sharedRecordScope excluye las notas privadas de las sedes AJENAS: cruzando
    // la frontera "esta nota es mía" no se puede decidir (los ids de doctor son
    // por clínica), así que se cierra. Y `ownPrivateRecordsOnly` hace lo propio
    // DENTRO de la sede: con una clínica sola sharedRecordScope es `{clinicId}`
    // pelado y esta ruta devolvía las privadas de cualquier doctor (P1-N2).
    // Los dos en el mismo AND: cada uno puede ocupar `OR` y se pisarían.
    where: {
      AND: [sharedRecordScope(dbUser.clinicId, visibleClinicIds), ownPrivateRecordsOnly(dbUser.id)],
      patientId,
      ...(unaSola ? { id: unaSola } : {}),
    },
    include: { doctor: { select: { id: true, firstName: true, lastName: true } } },
    orderBy: { visitDate: "desc" },
  });
  return NextResponse.json(records);
}

export async function POST(req: NextRequest) {
  const dbUser = await getDbUser();
  if (!dbUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // NOM-004 PERMISOS-CONSISTENCIA: mismo permiso que /api/clinical-notes para
  // crear/firmar notas. Antes esta ruta solo exigía sesión.
  const denied = denyIfMissingPermission(dbUser, "medicalRecord.edit");
  if (denied) return denied;

  const parsed = CreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const data = parsed.data;

  // Tenant + visibilidad por paciente en un solo query (barrido Ola 3): el GET
  // de esta ruta ya asserta — el POST hacía el findFirst pelado que prohíbe la
  // regla dura de patient-visibility.ts. 404 uniforme (patient_not_found).
  const visDenied = await assertPatientVisible(data.patientId, {
    userId: dbUser.id,
    role: dbUser.role,
    clinicId: dbUser.clinicId,
  });
  if (visDenied) return visDenied;

  // NOM-004 INALTERABILIDAD: la nota nace SIEMPRE con status y el cliente no
  // puede forjar la firma. Strippeamos status/signedAt del payload — el servidor
  // decide el status y sella signedAt. (Antes nacía sin status y aceptaba
  // status/signedAt arbitrarios del cliente vía specialtyData.)
  const incomingSpec = (data.specialtyData ?? {}) as Record<string, unknown>;
  // `appointmentId` tampoco se acepta por specialtyData: solo entra el que el
  // servidor valida más abajo. Si no, bastaba mandarlo por aquí para saltarse
  // la comprobación de clínica y paciente.
  const {
    status: _ignoredStatus,
    signedAt: _ignoredSignedAt,
    appointmentId: _ignoredAppointmentId,
    ...specSinControl
  } = incomingSpec;
  // rev1 (M4) / rev2: las claves de RASTRO («quién capturó», «absorbida», «pendiente desde», «quién cerró») las
  // escribe SOLO el servidor. Desde el cliente servían para borrar el rastro de una pendiente (sale de la bandeja)
  // o para darle permiso de edición a otro.
  const cleanSpec = sinClavesDeRastro(specSinControl);
  let status = normalizeNoteStatus(incomingSpec.status);

  // NOM-004 CAMPOS-OBLIGATORIOS: no permitir que una nota NAZCA firmada vacía.
  if (
    status === "SIGNED" &&
    isClinicalNoteEmpty({
      subjective: data.subjective,
      objective: data.objective,
      assessment: data.assessment,
      plan: data.plan,
      specialtyData: cleanSpec,
    })
  ) {
    return NextResponse.json({ error: EMPTY_NOTE_ERROR }, { status: 422 });
  }

  // EL DOCTOR DE LA CONSULTA ES EL QUE ATENDIÓ, no la sesión (28-nov-2026, caso White Smile): el elegido en
  // el selector (validado), el de la cita pedida o el de la cita de hoy; sin cita, quien escribe si atiende.
  // Quien escribe queda como «capturó» en specialtyData. Si no es el doctor, «Guardar y firmar» la deja
  // PENDIENTE de la firma del doctor (DRAFT): solo él la firma.
  const tzClinica = (dbUser as any).clinic?.timezone || "America/Mexico_City";
  const doctorPedidoVacio = data.doctorId === null || data.doctorId === "";
  // Sin selector (formularios que no mandan `doctorId`): la sesión, EXACTAMENTE como antes, sin leer nada más.
  const resuelto = data.doctorId === undefined
    ? { ok: true as const, value: { doctorId: dbUser.id as string | null, fuente: "quien-escribe" as const, appointmentId: null as string | null } }
    : await resolverDoctorDeLaNota(prisma, {
    clinicId: dbUser.clinicId,
    patientId: data.patientId,
    sesionUserId: dbUser.id,
    timezone: tzClinica,
    ahora: new Date(),
    appointmentId: data.appointmentId,
    doctorIdPedido: doctorPedidoVacio ? undefined : data.doctorId,
  });
  if (resuelto.ok === false) {
    return NextResponse.json({ error: "doctor_invalido", reason: "Ese doctor no es válido en esta clínica" }, { status: 400 });
  }
  if (!resuelto.value.doctorId && (doctorPedidoVacio || data.doctorId !== undefined)) {
    return NextResponse.json({ error: "doctor_required", reason: "Elige el doctor que atendió al paciente" }, { status: 400 });
  }
  // Sin selector y sin nadie que atienda: la sesión, como antes de este cambio.
  const doctorDeLaNota: string = resuelto.value.doctorId ?? dbUser.id;
  const capturoOtro = doctorDeLaNota !== dbUser.id;
  if (capturoOtro && status === "SIGNED") status = "DRAFT";
  // Si la escribe su propio doctor, un «capturó» heredado del borrador adoptado se limpia (`undefined` no se
  // guarda en el JSON): el autor de lo que se firma es él.
  const capturo = capturoOtro
    ? { capturadoPorId: dbUser.id, capturadoPorNombre: nombreDe(dbUser) }
    : { capturadoPorId: undefined, capturadoPorNombre: undefined };

  // LA NOTA LIGADA A SU CITA. Mismo sitio que /api/clinical-notes
  // (specialtyData.appointmentId), pero aquí un id que no cuadra se IGNORA en
  // vez de devolver 404: perder la nota por un id viejo sería peor. El servidor
  // no se fía del cliente: lee él las citas de HOY (día natural en la zona de la
  // clínica) de ESTE paciente en ESTA clínica, y solo liga si hay exactamente
  // una y es la que se pidió. Una cita de otra clínica o de otro paciente no
  // sale en esa lectura; con dos citas el mismo día no se adivina. Tampoco se
  // liga a la cita de otro doctor, a una que aún queda lejos, ni a una que ya
  // tiene nota (ver note-appointment-link.ts).
  let appointmentId: string | null = null;
  let borradorDeLaCita: NotaLigadaALaCita | null = null;
  const citaPedida = sanitizeAppointmentId(data.appointmentId);
  if (citaPedida && data.citaElegida === true) {
    // v18 (t5 de la v17, m2): ENLACE EXPLÍCITO — la cita que se eligió al marcar «Hecho» (puede ser de otro
    // día u otro doctor). `citaParaLaNota` exige esta clínica y este paciente, algo del plan hecho en ella y
    // que no sea la consulta de hoy, aún sin terminar, de otro doctor. Una cita, una nota:
    //   · sin nota ligada → esta;
    //   · un borrador de quien escribe → se adopta (como «Nueva consulta»);
    //   · un borrador VACÍO de otro doctor → no se toca (no se le cambia el autor); esta va ligada aparte;
    //   · una nota con contenido → esta va suelta, como siempre.
    try {
      const timezone = (dbUser as any).clinic?.timezone || "America/Mexico_City";
      const r = await citaParaLaNota({ clinicId: dbUser.clinicId, patientId: data.patientId, appointmentId: citaPedida, quienEscribe: doctorDeLaNota, timezone });
      if (r.ok) {
        const yaLigada = await prisma.medicalRecord.findFirst({
          where: { clinicId: dbUser.clinicId, patientId: data.patientId, specialtyData: { path: ["appointmentId"], equals: citaPedida } },
          select: { id: true, doctorId: true, subjective: true, objective: true, assessment: true, plan: true, specialtyData: true },
          orderBy: { createdAt: "desc" },
        });
        if (!yaLigada) appointmentId = citaPedida;
        else if (esBorradorAdoptable(yaLigada) && yaLigada.doctorId === doctorDeLaNota) {
          borradorDeLaCita = yaLigada;
          appointmentId = citaPedida;
        } else if (esBorradorAdoptable(yaLigada) && isClinicalNoteEmpty(yaLigada)) appointmentId = citaPedida;
      }
    } catch (err) {
      // Ligar es un extra: si la lectura falla, la nota se guarda sin ligar.
      console.error("Error linking clinical note to the chosen appointment:", err);
    }
  } else if (citaPedida) {
    try {
      const timezone = (dbUser as any).clinic?.timezone || "America/Mexico_City";
      const day = calendarDayRangeUtc(todayInTz(timezone), timezone);
      const todays = await prisma.appointment.findMany({
        where: {
          clinicId: dbUser.clinicId,
          patientId: data.patientId,
          startsAt: { gte: day.startUtc, lt: day.endUtc },
        },
        select: { id: true, status: true, doctorId: true, startsAt: true },
        take: 20,
      });
      // La cita se liga si es del DOCTOR DE LA NOTA (no de quien escribe): la asistente que captura la
      // consulta del Dr. X la deja ligada a la cita del Dr. X.
      const candidate = resolveNoteAppointmentId(data.appointmentId, todays, {
        doctorId: doctorDeLaNota,
        now: new Date(),
      });
      // Una cita, una nota. Si esa cita ya tiene la suya:
      //   · un BORRADOR (lo creó «Iniciar consulta») → esta consulta lo ADOPTA y se escribe en él
      //     (ws1-t8, revisión de ws1-t9 fallo 1: antes quedaban una firmada suelta + el borrador vacío,
      //     y «Completar consulta» daba 422);
      //   · una nota firmada (el paciente volvió por la tarde) → esta va suelta, como siempre.
      const alreadyLinked = candidate
        ? await prisma.medicalRecord.findFirst({
            where: {
              clinicId: dbUser.clinicId,
              patientId: data.patientId,
              specialtyData: { path: ["appointmentId"], equals: candidate },
            },
            select: { id: true, doctorId: true, subjective: true, objective: true, assessment: true, plan: true, specialtyData: true },
            orderBy: { createdAt: "desc" },
          })
        : null;
      // rev2 (menor 5): igual que con la cita elegida — se adopta el borrador del DOCTOR DE LA NOTA (o uno sin
      // doctor). El de otro doctor no se le quita: vacío, esta va ligada aparte; con texto, esta va suelta.
      const esDelDoctor = !!alreadyLinked && (!alreadyLinked.doctorId || alreadyLinked.doctorId === doctorDeLaNota);
      if (candidate && esBorradorAdoptable(alreadyLinked) && esDelDoctor) borradorDeLaCita = alreadyLinked;
      const ajenoVacio = !!alreadyLinked && !esDelDoctor && esBorradorAdoptable(alreadyLinked) && isClinicalNoteEmpty(alreadyLinked);
      appointmentId = candidate && (!alreadyLinked || borradorDeLaCita || ajenoVacio) ? candidate : null;
    } catch (err) {
      // Ligar es un extra: si la lectura falla, la nota se guarda sin ligar.
      console.error("Error resolving appointment for clinical note:", err);
    }
  }

  const finalSpec = {
    ...cleanSpec,
    ...capturo,
    status,
    ...(appointmentId ? { appointmentId } : {}),
    ...(status === "SIGNED" ? { signedAt: new Date().toISOString() } : {}),
  };

  // El borrador de «Iniciar consulta» se ADOPTA: mismo registro (mismo id, misma cita), con lo que el doctor
  // ya hubiera escrito en la barra de consulta delante de lo de «Nueva consulta». El id viene de una lectura
  // filtrada por clinicId + patientId de la sesión, así que el update no puede caer en otra clínica.
  if (borradorDeLaCita && appointmentId) {
    const borrador = borradorDeLaCita;
    const record = await prisma.medicalRecord.update({
      where: { id: borrador.id },
      data: {
        // El borrador de la cita YA es del doctor de la cita: no se reescribe con la sesión.
        doctorId: doctorDeLaNota,
        ...fusionarConElBorrador(borrador, data),
        ...(data.diagnoses !== undefined ? { diagnoses: data.diagnoses } : {}),
        ...(data.vitals ? { vitals: data.vitals } : {}),
        // rev2 (menor 6): si la escribe su propio doctor, el «capturó» heredado se limpia SOLO si el borrador estaba
        // vacío (el de «Iniciar consulta» que abrió otra persona); si otra persona escribió en él, se queda.
        specialtyData: specialtyDataAdoptada(borrador.specialtyData, { ...cleanSpec, ...(capturoOtro || isClinicalNoteEmpty(borrador) ? capturo : {}) }, {
          status,
          appointmentId,
          ...(status === "SIGNED" ? { signedAt: new Date().toISOString() } : {}),
        }) as any,
      },
      include: { doctor: { select: { id: true, firstName: true, lastName: true } } },
    });
    await logMutation({
      req,
      clinicId: dbUser.clinicId,
      userId: dbUser.id,
      entityType: "record",
      entityId: record.id,
      action: "update",
      patientId: record.patientId,
      texto: status === "SIGNED"
        ? "Guardó y firmó la nota de la consulta"
        : capturoOtro
          ? `Capturó la nota de la consulta para ${nombreDe(record.doctor) || "el doctor"} (pendiente de su firma)`
          : "Guardó la nota de la consulta",
      before: { status: "DRAFT", appointmentId },
      after: { status, appointmentId, doctorId: doctorDeLaNota, capturoId: dbUser.id },
    });
    if (capturoOtro) await elDoctorVeAlPaciente(dbUser.clinicId, record.patientId, doctorDeLaNota);
    return finishCreate(dbUser, data, cleanSpec, record);
  }

  const record = await prisma.medicalRecord.create({
    data: { clinicId: dbUser.clinicId, patientId: data.patientId, doctorId: doctorDeLaNota,
      visitDate: new Date(), subjective: data.subjective ?? null, objective: data.objective ?? null,
      assessment: data.assessment ?? null, plan: data.plan ?? null, diagnoses: data.diagnoses,
      vitals: data.vitals ?? undefined, specialtyData: finalSpec },
    include: { doctor: { select: { id: true, firstName: true, lastName: true } } },
  });

  // NOM-004 AUDITORIA: la creación del expediente (y, si nace firmada, la firma)
  // deja rastro. clinicId SIEMPRE de la sesión (multi-tenant).
  await logMutation({
    req,
    clinicId: dbUser.clinicId,
    userId: dbUser.id,
    entityType: "record",
    entityId: record.id,
    action: "create",
    ...(capturoOtro
      ? { texto: `Capturó la nota de la consulta para ${nombreDe(record.doctor) || "el doctor"} (pendiente de su firma)` }
      : {}),
    after: {
      patientId: record.patientId,
      doctorId: record.doctorId,
      capturoId: dbUser.id,
      fuenteDelDoctor: resuelto.value.fuente,
      status,
      appointmentId,
      subjective: record.subjective,
      objective: record.objective,
      assessment: record.assessment,
      plan: record.plan,
    },
  });

  if (capturoOtro) await elDoctorVeAlPaciente(dbUser.clinicId, record.patientId, doctorDeLaNota);

  return finishCreate(dbUser, data, cleanSpec, record);
}

/** El doctor de una consulta capturada por otra persona tiene que poder abrirla para firmarla. */
async function elDoctorVeAlPaciente(clinicId: string, patientId: string, doctorId: string) {
  try {
    await ensureUserCanSeePatient(prisma, patientId, doctorId, clinicId);
  } catch (err) {
    console.error("ensureUserCanSeePatient (consulta):", err);
  }
}

// Lo que sigue a guardar la nota, sea nueva o el borrador adoptado: factura borrador de los
// procedimientos, revalidación y respuesta (misma forma en los dos caminos).
async function finishCreate(
  dbUser: NonNullable<Awaited<ReturnType<typeof getDbUser>>>,
  data: z.infer<typeof CreateSchema>,
  cleanSpec: Record<string, unknown>,
  record: any,
) {
  // ── Auto-create draft invoice from procedures (if any had prices) ──────────
  let draftInvoice = null;
  // ws1-t12 · fase 2 (P5): lo que es de un plan de tratamiento del paciente se cobra en la nota del
  // plan (decisión de Rafael, 20-oct-2026), no en este borrador: aquí se queda solo lo de fuera.
  let procedimientosDelPlan: string[] = [];
  if (data.autoInvoice && Array.isArray((cleanSpec as any).procedures) && (cleanSpec as any).procedures.length > 0) {
    try {
      const todos = (cleanSpec as any).procedures as Array<{ id?: string; name: string; price: number; quantity: number }>;
      let procedures = todos;
      try {
        const apartado = await procedimientosParaElBorrador(dbUser.clinicId, data.patientId, todos);
        procedures = apartado.procedures;
        procedimientosDelPlan = apartado.delPlan;
        // La consulta recuerda qué filas apartó: otra consulta no las vuelve a usar para no cobrar lo suyo.
        if (apartado.filaIds.length > 0 && record?.id) {
          await prisma.medicalRecord.updateMany({
            where: { id: record.id, clinicId: dbUser.clinicId },
            data: { specialtyData: { ...(record.specialtyData ?? {}), planItemsApartados: apartado.filaIds } as any },
          });
        }
      } catch (err) {
        // Sin poder leer el plan, el borrador sale como siempre (es un BORRADOR: se confirma a mano).
        console.error("[clinical] no se pudo leer el plan del paciente para el borrador:", err);
      }

      // `procedures` viaja dentro de specialtyData (z.record(z.any())): NADA lo
      // valida. Se sanea aquí con la MISMA regla que itemQuantity() del
      // timbrado (cantidad finita >0, si no 1): una cantidad negativa o NaN
      // guardaba un importe de línea negativo/roto mientras la guarda calcula
      // con 1 → descuadre garantizado (409 al timbrar) y `balance` negativo.
      const items = procedures
        .map((p) => {
          const rawQty = Number(p?.quantity);
          const quantity = isFinite(rawQty) && rawQty > 0 ? rawQty : 1;
          const unitPrice = round2(p?.price);
          return {
            description: typeof p?.name === "string" ? p.name.trim() : "",
            quantity,
            unitPrice,
            total: itemLineTotal({ quantity, unitPrice }),
          };
        })
        .filter((it) => it.description.length > 0 && it.unitPrice > 0);

      if (items.length > 0) {
        // Aritmética canónica (invoice-totals), la misma que verifica el
        // timbrado: subtotal = Σ round2(qty × unitPrice).
        const subtotal = sumInvoiceItems(items);
        const { taxRate, taxIncluded } = clinicInvoiceTaxDefaults((dbUser as any).clinic?.cfdiTaxMode);
        const { total } = computeInvoiceTotal(subtotal, 0, taxRate, taxIncluded);
        // El doctor (ws1-t2, F10): el de la cita de la nota y, sin cita, quien firma la nota.
        const { doctorId } = await doctorDeFacturaNueva({
          clinicId: dbUser.clinicId,
          patientId: data.patientId,
          // La cita ligada vive en specialtyData (ver finalSpec en POST).
          appointmentId: typeof record?.specialtyData?.appointmentId === "string" ? record.specialtyData.appointmentId : null,
          autorDeNota: record?.doctorId ?? null,
          timezone: (dbUser as any).clinic?.timezone ?? null,
        });

        // Folio por MÁXIMO emitido con reintento ante carrera (P0-2). El
        // generador anterior parseaba TODOS los dígitos del último folio por
        // createdAt: de un "INV-2026-0007" fabricaba "MF-20260008" y arruinaba
        // la numeración de la clínica para siempre.
        draftInvoice = await withInvoiceNumberRetry(async () =>
          prisma.invoice.create({
            data: {
              clinicId: dbUser.clinicId,
              patientId: data.patientId,
              invoiceNumber: await nextInvoiceNumber(dbUser.clinicId),
              items: items as any,
              subtotal,
              discount: 0,
              total,
              paid: 0,
              balance: total,
              status: "DRAFT",
              taxRate,
              taxIncluded,
              doctorId,
              notes: `Auto-generada desde expediente clínico del ${new Date().toLocaleDateString("es-MX")}`,
            },
          }),
        );
      }
    } catch (err) {
      console.error("Error creating draft invoice:", err);
      // Don't fail the clinical record creation if invoice fails
    }
  }

  revalidatePath("/dashboard/clinical");
  revalidatePath("/dashboard/patients");
  revalidatePath("/dashboard/billing");
  return NextResponse.json({ ...record, draftInvoice, procedimientosDelPlan }, { status: 201 });
}
