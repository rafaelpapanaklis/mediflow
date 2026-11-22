import { revocarEnlacesDeOtroEmail } from "@/lib/patient-portal/link";
import { NextRequest, NextResponse } from "next/server";
import { Prisma, PatientStatus, type Role } from "@prisma/client";
import { getAuthContext, buildPatientWhere } from "@/lib/auth-context";
import { prisma } from "@/lib/prisma";
import { getPatientVisibility, sharedRecordScope, ownPrivateRecordsOnly } from "@/lib/branches";
import { parsePatientUpdate } from "@/lib/patients/patient-update-core";
import { parsePatientGender } from "@/lib/patients/patient-search-core";
import { validateCurpRecord } from "@/lib/validators/curp";
import {
  normalizeVisibleUserIds,
  patientVisibilityAnd,
  ensureUserCanSeePatient,
} from "@/lib/patient-visibility";
import { logAudit, logMutation } from "@/lib/audit";
import { sincronizarCitaEnSegundoPlano } from "@/lib/agenda/google-sync";
import { revalidateAfter } from "@/lib/cache/revalidate";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { hasPermission } from "@/lib/auth/permissions";
import { stripPatientSecrets } from "@/lib/patient-secrets";
import { getPatientDeleteBlockers } from "@/lib/patient-deletion";
import { APPT_AUTO_TYPE } from "@/lib/reminders/config";
import { WA_REMINDER_PENDING_STATUSES } from "@/lib/whatsapp/reminder-status";
import { linkOrphanThreadsToPatient } from "@/lib/whatsapp/inbox-log";
import { marcarPendienteEnTx } from "@/lib/anticipos/cita-cancelada.server";
import { firmarFotoDelPaciente } from "@/lib/patients/foto-perfil";

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Auditoría cloudflare nº12 (B7): la ficha entera pide «Ver pacientes». Todos los roles de fábrica
  // lo tienen; cierra a quien el dueño se lo quitó a mano. Antes de consultar: no revela si existe.
  const sinVer = denyIfMissingPermission(ctx, "patients.view");
  if (sinVer) return sinVer;

  // MULTI-CLÍNICA · FASE 2 — la ficha se puede LEER desde una sede vinculada.
  // Con el flag apagado, clinicIds = [ctx.clinicId] y esto es la query de hoy.
  const visibility = await getPatientVisibility(ctx.clinicId);

  // El doctor de cada cita/nota va con `select` MÍNIMO, nunca `doctor: true`:
  // la fila completa de User carga totpSecret, recoveryCodes, cajaPinHash,
  // googleRefreshToken y stripeAccountId, y aquí se serializaba al navegador
  // repetida por CADA cita y CADA nota del paciente (P1-9).
  const doctorPublic = { select: { id: true, firstName: true, lastName: true } } as const;

  // Notas privadas (P1-N2): `sharedRecordScope` sólo excluye las privadas de
  // OTRA sede; para una clínica sola devuelve `{ clinicId }` pelado y esta ruta
  // entregaba el SOAP privado de cualquier doctor a cualquiera que abriera la
  // ficha — recepción incluida. `ownPrivateRecordsOnly` es la otra mitad del
  // filtro, la de la sede propia: la privada la ve sólo su autor.
  const ownPrivateOnly = ownPrivateRecordsOnly(ctx.userId);

  // OJO con la sobrecarga: `hasPermission(role, key)` mira SÓLO el default del
  // rol y se salta `permissionsOverride` (es el bug P1-7 que ya se cerró en
  // /api/records). La forma correcta es la de objeto, la misma que usa la ficha
  // SSR. `ctx.role` viene tipado como string del contexto de auth.
  const quien = { role: ctx.role as Role, permissionsOverride: ctx.permissionsOverride ?? [] };
  // Auditoría cloudflare nº12 / H6: sin «Ver agenda» las citas no se leen (`take: 0`) ni viajan; sin
  // «Ver cobros», lo mismo con facturas y pagos. Con los permisos de fábrica todos los roles tienen las dos.
  const verAgenda = hasPermission(quien, "agenda.view");
  const verCobros = hasPermission(quien, "billing.view");

  // Use buildPatientWhere so doctors can only see their own patients
  const patient = await prisma.patient.findFirst({
    where: { ...buildPatientWhere(ctx, {}, visibility.clinicIds), id: params.id },
    include: {
      // Citas y facturas SIEMPRE de la sede activa, aunque el paciente venga
      // prestado: cada sucursal agenda y cobra por separado. Para un paciente
      // propio el filtro no cambia nada.
      appointments: { where: { clinicId: ctx.clinicId }, orderBy: { startsAt: "desc" }, include: { doctor: doctorPublic }, ...(verAgenda ? {} : { take: 0 }) },
      // El expediente SÍ viaja: es el contenido clínico que se comparte. El
      // scope explícito es defensa en profundidad — hoy medicalRecord.clinicId
      // SIEMPRE coincide con el del paciente (todos los writers lo validan),
      // así que para un paciente propio es no-op; queda puesto para que el día
      // que exista una escritura sobre paciente prestado esto no se vuelva una
      // fuga transitiva. Además excluye notas privadas de sedes ajenas.
      records:      { where: { AND: [sharedRecordScope(ctx.clinicId, visibility.clinicIds), ownPrivateOnly] }, orderBy: { visitDate: "desc" }, include: { doctor: doctorPublic } },
      invoices:     { where: { clinicId: ctx.clinicId }, include: { payments: true }, ...(verCobros ? {} : { take: 0 }) },
    },
  });
  if (!patient) return NextResponse.json({ error: "Paciente no encontrado" }, { status: 404 });

  // Permiso de expediente (P1-N2), mismo criterio que la ficha SSR con
  // "billing.view": sin "Ver expediente clínico" la ficha del paciente se sigue
  // abriendo (datos de contacto, citas, facturación) pero el SOAP no viaja. Se
  // vacía en vez de responder 403 porque esta ruta sirve la ficha ENTERA:
  // negarla completa dejaría sin trabajar a quien sí puede ver al paciente.
  const records = hasPermission(quien, "medicalRecord.view") ? patient.records : [];
  // Lo mismo con las facturas y sus pagos (nº12) y con las citas (H6): sin su permiso no viajan.
  const invoices = verCobros ? patient.invoices : [];
  const appointments = verAgenda ? patient.appointments : [];
  // ws1-t5: la foto de perfil, firmada y solo si el path es de la carpeta de SU clínica.
  const fotoUrl = await firmarFotoDelPaciente(patient);

  return NextResponse.json({
    ...stripPatientSecrets(patient),
    records,
    invoices,
    appointments,
    fotoUrl,
    originClinicName:
      patient.clinicId === ctx.clinicId
        ? null
        : visibility.otherClinicNames[patient.clinicId] ?? null,
  });
}

export async function PUT(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Verify patient belongs to clinic first — y que el usuario PUEDA verlo: sin
  // esto, un doctor fuera de la lista podría editar (y así descubrir) a un
  // paciente restringido que ni siquiera aparece en su lista. 404, no 403: un
  // 403 confirmaría que el paciente existe.
  const exists = await prisma.patient.findFirst({
    where: { id: params.id, clinicId: ctx.clinicId, AND: patientVisibilityAnd(ctx) },
  });
  if (!exists) return NextResponse.json({ error: "Paciente no encontrado" }, { status: 404 });

  // Permiso granular (P1-3): "Editar pacientes". Tras el 404 de visibilidad
  // para no revelar existencia con un 403.
  const deniedPerm = denyIfMissingPermission(ctx, "patients.edit");
  if (deniedPerm) return deniedPerm;

  try {
    const body = await req.json();
    // PAC-01 — `parsePatientUpdate` valida con el MISMO patientSchema de antes y
    // además construye el payload del update. Lo que cambió es la semántica del
    // campo AUSENTE: ya no se rellena con `[]` / "OTHER", así que editar el
    // teléfono no borra alergias, padecimientos crónicos ni medicación actual.
    // Ver src/lib/patients/patient-update-core.ts.
    const { parsed: data, data: updateData } = parsePatientUpdate(body);

    // Visibilidad: SOLO admin la cambia después de creado. patientSchema no
    // incluye el campo (zod lo descarta), así que se lee del body crudo.
    // A un no-admin se le IGNORA en silencio en vez de rechazar el PUT: el
    // modal de edición manda el formulario completo y bloquear todo el guardado
    // por un campo que su UI ni muestra sería un fallo raro de diagnosticar.
    let visibleUserIds: string[] | undefined;
    if (body && Object.prototype.hasOwnProperty.call(body, "visibleUserIds") && ctx.isAdmin) {
      visibleUserIds = await normalizeVisibleUserIds(body.visibleUserIds, {
        userId: ctx.userId,
        role: ctx.role,
        clinicId: ctx.clinicId,
      });
    }

    // NOM-024 — validar coherencia curp/curpStatus/passportNo si vienen.
    if (data.curpStatus !== undefined) {
      const check = validateCurpRecord({
        curp: data.curp ?? null,
        curpStatus: data.curpStatus,
        passportNo: data.passportNo ?? null,
      });
      if (check.ok === false) return NextResponse.json({ error: check.error }, { status: 400 });
    }

    await prisma.patient.update({
      where: { id: params.id },
      data: {
        ...(updateData as any),
        ...(visibleUserIds !== undefined && { visibleUserIds }),
      },
    });
    // Seguridad (auditoría «cloudflare», nº7): si cambió el email, fuera los
    // enlaces del portal de cuentas con otro email. Si esto falla, el guard del
    // portal ya filtra esos enlaces; no se convierte la edición en un error.
    if ("email" in (updateData as Record<string, unknown>)) {
      await revocarEnlacesDeOtroEmail({ patientId: params.id, clinicId: ctx.clinicId }).catch((e) => {
        console.error("[api/patients][PUT] revocar enlaces del portal falló (el guard los filtra):", e);
      });
    }
    const updated = await prisma.patient.findUnique({ where: { id: params.id } });

    await logMutation({
      req,
      clinicId: ctx.clinicId,
      userId: ctx.userId,
      entityType: "patient",
      entityId: params.id,
      action: "update",
      before: exists as any,
      after: updated as any,
    });

    // Segundo ORIGEN del hilo huérfano: el teléfono se captura o se CORRIGE
    // después del alta (venía mal escrito, o el paciente dio otro número). El
    // hilo de WhatsApp que ya existía con ese número sigue con patientId = null
    // y nadie lo vuelve a mirar → la ficha abre el Inbox vacío. Al guardar la
    // edición es justo cuando se puede reparar.
    //
    // Se usa el teléfono YA GUARDADO (`updated`), no el del body: el body puede
    // traer el campo ausente/undefined y el update dejarlo intacto, y buscar por
    // lo que el cliente mandó enlazaría hilos del número equivocado.
    //
    // Best-effort con su propio try/catch: el paciente ya se guardó y este
    // enlace jamás puede convertir una edición correcta en un 400.
    if (updated?.phone) {
      try {
        await linkOrphanThreadsToPatient({
          clinicId: ctx.clinicId,
          patientId: params.id,
          phone: updated.phone,
        });
      } catch (e) {
        console.error("[api/patients][PUT] enlace de hilos de WhatsApp falló (ignorado):", e);
      }
    }

    revalidateAfter("patients");
    return NextResponse.json(stripPatientSecrets(updated));
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
}

/**
 * PATCH — actualización PARCIAL. Solo toca los campos enviados, contra una
 * whitelist segura. Lo usa la lista de pacientes para el toggle de etiquetas
 * (VIP), cambiar status, reasignar doctor, etc. El PUT exige el formulario
 * completo; sin este handler esas acciones caían en 405 y fallaban en silencio.
 */
export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Scope multi-tenant: el paciente DEBE pertenecer a la clínica de la
  // sesión. clinicId SIEMPRE de la sesión, nunca del body. Y además debe ser
  // VISIBLE para este usuario (mismo criterio que el GET): si no lo ve, para
  // él no existe → 404.
  const exists = await prisma.patient.findFirst({
    where: { id: params.id, clinicId: ctx.clinicId, AND: patientVisibilityAnd(ctx) },
  });
  if (!exists) return NextResponse.json({ error: "Paciente no encontrado" }, { status: 404 });

  // Permiso granular (P1-3): "Editar pacientes" cubre todo el PATCH parcial.
  // Archivar (status: ARCHIVED) exige ADEMÁS patients.delete más abajo.
  const deniedEdit = denyIfMissingPermission(ctx, "patients.edit");
  if (deniedEdit) return deniedEdit;

  let body: Record<string, unknown>;
  try {
    const raw = await req.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error();
    body = raw as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Cuerpo inválido" }, { status: 400 });
  }
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k);

  // Whitelist de campos editables vía PATCH. NO incluye clinicId, id,
  // patientNumber, portalToken ni CURP. Los datos fiscales del receptor CFDI
  // (rfcPaciente/razonSocialPac/regimenFiscalPac/cpPaciente) SÍ se aceptan aquí:
  // se guardan al timbrar una factura para reusarlos la próxima vez.
  const data: Prisma.PatientUncheckedUpdateInput = {};
  const set = (k: string, v: unknown) => { (data as Record<string, unknown>)[k] = v; };

  try {
    for (const k of ["email", "phone", "bloodType", "address", "notes", "familyHistory", "personalNonPathologicalHistory", "emergencyContactName", "emergencyContactPhone", "emergencyContactRelation"] as const) {
      if (!has(k)) continue;
      const v = body[k];
      if (v !== null && typeof v !== "string") throw new Error(`Campo ${k} inválido`);
      set(k, v === null || v === "" ? null : v);
    }
    // Datos fiscales del receptor CFDI (nullable). Se normalizan con trim.
    for (const k of ["rfcPaciente", "razonSocialPac", "regimenFiscalPac", "cpPaciente"] as const) {
      if (!has(k)) continue;
      const v = body[k];
      if (v !== null && typeof v !== "string") throw new Error(`Campo ${k} inválido`);
      const trimmed = typeof v === "string" ? v.trim() : v;
      set(k, trimmed === null || trimmed === "" ? null : trimmed);
    }
    for (const k of ["firstName", "lastName"] as const) {
      if (!has(k)) continue;
      const v = body[k];
      if (typeof v !== "string" || !v.trim()) throw new Error(`Campo ${k} inválido`);
      set(k, v.trim());
    }
    for (const k of ["tags", "allergies", "chronicConditions", "currentMedications"] as const) {
      if (!has(k)) continue;
      const v = body[k];
      if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Error(`Campo ${k} inválido`);
      set(k, v);
    }
    if (has("isChild")) {
      if (typeof body.isChild !== "boolean") throw new Error("isChild inválido");
      data.isChild = body.isChild;
    }
    if (has("dob")) {
      if (body.dob === null || body.dob === "") {
        data.dob = null;
      } else {
        const d = new Date(body.dob as string);
        if (isNaN(d.getTime())) throw new Error("dob inválido");
        data.dob = d;
      }
    }
    if (has("gender")) {
      // El enum `Gender` es M | F | OTHER (prisma/schema.prisma). Esta lista
      // decía ["MALE","FEMALE","OTHER"], que es el reverso exacto de lo que
      // hace falta: rechazaba con 400 los únicos valores que la base guarda
      // ("M"/"F" — editar un paciente mandándole su propio género fallaba) y
      // dejaba pasar "MALE", que después reventaba el `patient.update` con
      // PrismaClientValidationError FUERA de este try → 500 sin cuerpo.
      // Mismo criterio que el filtro de la lista (parseGenderFilter, hallazgo
      // 31): se aceptan los alias históricos y se NORMALIZA al valor del enum
      // antes de escribir, en vez de guardarlos tal cual.
      const g = parsePatientGender(body.gender);
      if (!g) throw new Error("gender inválido");
      data.gender = g;
    }
    if (has("status")) {
      if (!["ACTIVE", "INACTIVE", "ARCHIVED"].includes(body.status as string)) throw new Error("status inválido");
      // Archivar exige "patients.delete", igual que el handler DELETE. Antes era
      // `ctx.isAdmin` a secas: el permiso del modal de equipo existía pero no
      // mandaba (no se le podía conceder a una recepcionista ni retirar a un
      // admin). Por default ADMIN/SUPER_ADMIN lo tienen, así que el archivado
      // masivo de la lista de pacientes sigue funcionando igual que hoy.
      if (body.status === "ARCHIVED") {
        const deniedArchive = denyIfMissingPermission(ctx, "patients.delete");
        if (deniedArchive) return deniedArchive;
      }
      data.status = body.status as PatientStatus;
    }
    if (has("primaryDoctorId")) {
      const pid = body.primaryDoctorId;
      if (pid === null || pid === "") {
        data.primaryDoctorId = null;
      } else if (typeof pid === "string") {
        // El doctor asignado debe pertenecer a la misma clínica (multi-tenant).
        const doc = await prisma.user.findFirst({
          where: { id: pid, clinicId: ctx.clinicId, isActive: true },
          select: { id: true },
        });
        if (!doc) throw new Error("Doctor inválido");
        data.primaryDoctorId = pid;
      } else {
        throw new Error("primaryDoctorId inválido");
      }
    }
    // Visibilidad: cambiarla después de creado es SOLO de admin. A un no-admin
    // se le ignora el campo (no se rechaza el PATCH entero: el resto del body
    // es legítimo y este handler lo usa la lista para cosas como el toggle VIP).
    if (has("visibleUserIds") && ctx.isAdmin) {
      data.visibleUserIds = await normalizeVisibleUserIds(body.visibleUserIds, {
        userId: ctx.userId,
        role: ctx.role,
        clinicId: ctx.clinicId,
      });
    }
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Cuerpo inválido" }, { status: 400 });
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "Nada que actualizar" }, { status: 400 });
  }

  // Auto-inclusión en la MISMA transacción que el update: si le asignamos el
  // paciente a un doctor que NO está en una lista restringida, se agrega. Si no,
  // existiría "el doctor es el titular de un paciente que no puede ver".
  // El orden importa: primero el update (que puede traer una lista NUEVA del
  // admin) y después la auto-inclusión, para que lea la lista ya actualizada.
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.patient.update({ where: { id: params.id }, data });
    // Seguridad (auditoría «cloudflare», nº7): mismo paso que el update.
    if (has("email")) await revocarEnlacesDeOtroEmail({ patientId: params.id, clinicId: ctx.clinicId }, tx);
    const newDoctorId = typeof data.primaryDoctorId === "string" ? data.primaryDoctorId : null;
    const autoIncluded = newDoctorId
      ? await ensureUserCanSeePatient(tx, params.id, newDoctorId, ctx.clinicId)
      : null;
    return autoIncluded ? { ...row, visibleUserIds: autoIncluded } : row;
  });

  // P2/Ola 4: archivar por PATCH (el camino del archivado masivo de la lista)
  // también cancela citas futuras y limpia recordatorios, igual que el DELETE.
  // Idempotente: re-archivar no encuentra citas activas y no toca nada.
  let cancelledFutureAppointments = 0;
  if (data.status === "ARCHIVED") {
    cancelledFutureAppointments = await cancelFutureAppointmentsForPatient(
      params.id,
      ctx.clinicId,
      await quienDeLaSesion(ctx.userId, ctx.clinicId),
    );
  }

  await logMutation({
    req,
    clinicId: ctx.clinicId,
    userId: ctx.userId,
    entityType: "patient",
    entityId: params.id,
    action: "update",
    before: exists as any,
    after: (cancelledFutureAppointments > 0
      ? { ...(updated as any), cancelledFutureAppointments }
      : updated) as any,
  });

  // Mismo cierre de origen que en el PUT: si acaban de darle (o corregirle) el
  // teléfono, sus hilos de WhatsApp huérfanos se enlazan a la ficha.
  //
  // Sólo cuando el body TRAÍA la clave "phone": este handler lo usa la lista de
  // pacientes para el toggle de VIP, cambiar status o reasignar doctor, y en
  // ninguno de esos casos el número cambió — dos consultas extra por cada click
  // en una estrellita no arreglarían nada. El teléfono se lee de la fila
  // resultante, no del body, por lo mismo que en el PUT.
  if (has("phone") && (updated as any)?.phone) {
    try {
      await linkOrphanThreadsToPatient({
        clinicId: ctx.clinicId,
        patientId: params.id,
        phone: (updated as any).phone,
      });
    } catch (e) {
      console.error("[api/patients][PATCH] enlace de hilos de WhatsApp falló (ignorado):", e);
    }
  }

  revalidateAfter("patients");
  if (cancelledFutureAppointments > 0) revalidateAfter("appointments");
  return NextResponse.json(stripPatientSecrets(updated));
}

/**
 * Archivar un paciente NO debe dejar sus citas futuras vivas (P2/Ola 4): antes
 * seguían ocupando el hueco del doctor, contaban en KPIs y les seguían saliendo
 * recordatorios de WhatsApp. Cancela las citas futuras no-terminales con motivo
 * y borra sus recordatorios (APPT_AUTO completos —también SENT, por el dedupe—
 * y cualquier otro tipo aún pendiente). Best-effort en los recordatorios: un
 * fallo ahí no revierte el archivado (la cola además re-checa status terminal
 * antes de enviar, así que una fila huérfana no dispara mensajes).
 */
/** Quién archiva, para la marca de la factura (nombre legible) y la bitácora. */
async function quienDeLaSesion(userId: string, clinicId: string): Promise<{ userId: string; nombre: string }> {
  const u = await prisma.user.findFirst({ where: { id: userId, clinicId }, select: { firstName: true, lastName: true, email: true } });
  return { userId, nombre: u ? `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.email : userId };
}

async function cancelFutureAppointmentsForPatient(
  patientId: string,
  clinicId: string,
  quien: { userId: string; nombre: string },
): Promise<number> {
  const now = new Date();
  const future = await prisma.appointment.findMany({
    where: {
      patientId,
      clinicId,
      startsAt: { gt: now },
      status: { notIn: ["CANCELLED", "NO_SHOW", "COMPLETED", "CHECKED_OUT"] },
    },
    select: { id: true },
  });
  if (future.length === 0) return 0;
  const ids = future.map((a) => a.id);

  // H15 (decisión A de Rafael, ws1-t4): cada factura con dinero pagado de esas
  // citas queda «pendiente de decidir», igual que al cancelar una cita, y en
  // la MISMA transacción que la cancelación: o se cancelan y se marcan, o nada.
  const marcadas = await prisma.$transaction(async (tx) => {
    await tx.appointment.updateMany({
      where: { id: { in: ids }, clinicId },
      data: { status: "CANCELLED", cancelledAt: now, cancelReason: "Paciente archivado" },
    });
    const conDinero = await tx.invoice.findMany({
      where: { clinicId, appointmentId: { in: ids }, status: { not: "CANCELLED" }, paid: { gt: 0 } },
      select: { id: true },
    });
    const hechas: { invoiceId: string; monto: number }[] = [];
    for (const f of conDinero) {
      const m = await marcarPendienteEnTx(tx, { clinicId, invoiceId: f.id, quien: `${quien.nombre} (paciente archivado)`, ahora: now });
      if (m) hechas.push(m);
    }
    return hechas;
  });
  for (const m of marcadas) {
    await logAudit({
      clinicId, userId: quien.userId, entityType: "invoice", entityId: m.invoiceId, action: "update",
      changes: { dineroCitaCancelada: { before: null, after: { decision: "pendiente", monto: m.monto, motivo: "paciente archivado" } } },
    });
  }

  // Google Calendar: esas citas ya están canceladas, sus eventos se borran (de a
  // 5, para no saturar el pool). No lanza y no alarga la respuesta más de un instante.
  for (let i = 0; i < ids.length; i += 5) {
    await Promise.all(ids.slice(i, i + 5).map((id) => sincronizarCitaEnSegundoPlano(clinicId, id, { esperarMs: 500 })));
  }

  try {
    await prisma.whatsAppReminder.deleteMany({
      where: {
        appointmentId: { in: ids },
        OR: [
          { type: APPT_AUTO_TYPE },
          { status: { in: WA_REMINDER_PENDING_STATUSES } },
        ],
      },
    });
  } catch (err) {
    console.error("[patients DELETE/PATCH] limpieza de recordatorios falló (ignorado):", err);
  }

  return ids.length;
}

/**
 * DELETE — DOS modos, ambos detrás del permiso "patients.delete":
 *
 *   DELETE /api/patients/:id              → ARCHIVA (status = ARCHIVED).
 *                                           Comportamiento histórico, intacto.
 *   DELETE /api/patients/:id?mode=hard    → BORRADO DEFINITIVO de la fila.
 *
 * El borrado definitivo solo procede si el paciente no tiene NADA que obligue a
 * conservarlo. El criterio está invertido (P0-1): sólo puede desaparecer lo que
 * está en la allowlist explícita de @/lib/patient-deletion-policy —citas,
 * presupuestos, planes de pago, lo operativo—; todo lo demás que cuelgue del
 * paciente bloquea, incluidas las especialidades completas (Ortodoncia,
 * Pediatría, Periodoncia, Endodoncia, Implantes) y su saldo a favor. Si lo tiene
 * responde 409 con `{ blocked: true, reasons: [{ type, count }] }` para que la
 * UI lo explique en español y ofrezca archivar.
 */
export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Permiso granular, NO `ctx.isAdmin`: así el toggle "Archivar/eliminar
  // pacientes" del modal de equipo manda de verdad sobre quién puede hacerlo.
  const denied = denyIfMissingPermission(ctx, "patients.delete");
  if (denied) return denied;

  const hardDelete = req.nextUrl.searchParams.get("mode") === "hard";

  // Scope multi-tenant + visibilidad por paciente, mismo criterio que PUT/PATCH:
  // si no es de esta clínica, o este usuario no lo puede ver, para él no existe
  // → 404. Nunca 403 con datos: un 403 confirmaría que el paciente existe.
  const before = await prisma.patient.findFirst({
    where: { id: params.id, clinicId: ctx.clinicId, AND: patientVisibilityAnd(ctx) },
    select: { id: true, firstName: true, lastName: true, patientNumber: true, status: true },
  });
  if (!before) return NextResponse.json({ error: "Paciente no encontrado" }, { status: 404 });

  // ── Modo ARCHIVAR (default) ────────────────────────────────────────────
  if (!hardDelete) {
    await prisma.patient.updateMany({
      where: { id: params.id, clinicId: ctx.clinicId },
      data:  { status: "ARCHIVED" },
    });

    // P2/Ola 4: sus citas futuras se cancelan (con motivo) y sus
    // recordatorios pendientes se limpian — ver helper arriba.
    const cancelledFutureAppointments = await cancelFutureAppointmentsForPatient(
      params.id,
      ctx.clinicId,
      await quienDeLaSesion(ctx.userId, ctx.clinicId),
    );

    await logMutation({
      req,
      clinicId: ctx.clinicId,
      userId: ctx.userId,
      entityType: "patient",
      entityId: params.id,
      action: "delete",
      texto: cancelledFutureAppointments > 0
        ? `Archivó al paciente y canceló ${cancelledFutureAppointments} ${cancelledFutureAppointments === 1 ? "cita futura" : "citas futuras"}`
        : "Archivó al paciente",
      before: before as any,
      after: { archived: true, cancelledFutureAppointments } as any,
    });

    revalidateAfter("patients");
    if (cancelledFutureAppointments > 0) revalidateAfter("appointments");
    return NextResponse.json({ success: true, archived: true, cancelledFutureAppointments });
  }

  // ── Modo BORRADO DEFINITIVO ────────────────────────────────────────────
  const reasons = await getPatientDeleteBlockers(params.id, ctx.clinicId);
  if (reasons.length > 0) {
    return NextResponse.json({ blocked: true, reasons }, { status: 409 });
  }

  // La bitácora se escribe ANTES del DELETE, a propósito. AuditLog cuelga de
  // clinicId/userId (entityId es un string suelto, sin FK al paciente), así que
  // la fila sobrevive al borrado; pero el snapshot `before` solo se puede leer
  // mientras el paciente exista. Contrapartida asumida: si el DELETE de abajo
  // falla por una FK que el precheck no vio, queda un registro de intento.
  // Preferimos un log de más a un borrado sin rastro (conservación NOM-024).
  await logMutation({
    req,
    clinicId: ctx.clinicId,
    userId: ctx.userId,
    entityType: "patient",
    entityId: params.id,
    action: "delete",
    texto: "Eliminó al paciente definitivamente",
    before: { ...before, hardDelete: true } as any,
  });

  try {
    // El borrado va en transacción: el `deleteMany` repite el scope de clínica
    // (defensa en profundidad) y las filas hijas las arrastra la BD en cascada
    // — el schema no declara relationMode, así que las FK son reales. Las 5
    // tablas con Restrict revientan aquí si el precheck se quedó corto.
    // timeout holgado: sin facturas el expediente igual puede traer cientos de
    // citas/notas/fotos colgando, y la cascada las borra todas en el mismo statement.
    await prisma.$transaction(
      async (tx) => {
        await tx.patient.deleteMany({ where: { id: params.id, clinicId: ctx.clinicId } });
      },
      { timeout: 20000 },
    );
  } catch (err: any) {
    // P2003 = foreign key constraint, P2014 = relación requerida. Algo quedó
    // colgando que el precheck no cubre: se responde como bloqueo (409) para
    // que la UI lo explique, en vez de un 500 sin sentido para el usuario.
    if (err?.code === "P2003" || err?.code === "P2014") {
      return NextResponse.json(
        { blocked: true, reasons: [{ type: "related", count: 0 }] },
        { status: 409 },
      );
    }
    throw err;
  }

  revalidateAfter("patients");
  return NextResponse.json({ success: true, deleted: true });
}
