// Lo que comparten las dos rutas del clip del Inbox (firmar la subida y
// mandar): comprobar que a ESE hilo se le puede mandar un archivo ahora mismo,
// y hablar con el Storage. Solo servidor.
//
// Las condiciones son las mismas que para un texto libre (ver
// api/inbox/threads/[id]/messages): hilo de la clínica de la sesión, paciente
// visible para quien envía, WhatsApp por Meta conectado, teléfono y ventana de
// 24 h abierta. Fuera de la ventana Meta solo deja plantillas.

import { createClient as createAdmin } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { BUCKETS, createSignedFileUrl } from "@/lib/storage";
import { isWithin24hWindow, resolveWhatsappSendChannel } from "@/lib/inbox/send-core";

export type RechazoHilo =
  | "not_found"
  | "channel_no_attachments"
  | "whatsapp_not_connected"
  | "missing_patient_phone"
  | "out_of_24h_window";

export type HiloParaAdjunto = {
  id: string;
  clinicId: string;
  patientId: string | null;
  botActive: boolean;
  waPhoneNumberId: string;
  waAccessToken: string;
  /** A dónde sale: el teléfono del paciente del hilo. */
  phone: string;
};

export type ResultadoHilo =
  | { ok: true; hilo: HiloParaAdjunto }
  | { ok: false; status: number; error: RechazoHilo }
  /** El paciente del hilo no es visible para quien envía: la respuesta ya viene hecha (404). */
  | { ok: false; respuesta: Response };

export async function hiloListoParaAdjunto(
  ctx: { userId: string; role: string; clinicId: string },
  threadId: string,
  now: Date,
): Promise<ResultadoHilo> {
  const thread = await prisma.inboxThread.findFirst({
    where: { id: threadId, clinicId: ctx.clinicId },
    select: {
      id: true,
      clinicId: true,
      channel: true,
      patientId: true,
      botActive: true,
      clinic: {
        select: {
          waConnected: true,
          waPhoneNumberId: true,
          waAccessToken: true,
          twilioAccountSid: true,
          twilioAuthToken: true,
          twilioWhatsappNumber: true,
        },
      },
      patient: { select: { phone: true } },
    },
  });
  if (!thread) return { ok: false, status: 404, error: "not_found" };

  if (thread.patientId) {
    const oculto = await assertPatientVisible(thread.patientId, {
      userId: ctx.userId,
      role: ctx.role,
      clinicId: ctx.clinicId,
    });
    if (oculto) return { ok: false, respuesta: oculto };
  }

  // Email, formulario y portal no tienen envío de archivos.
  if (thread.channel !== "WHATSAPP") return { ok: false, status: 400, error: "channel_no_attachments" };
  // Solo por Meta Cloud API: el respaldo Twilio (legado) no sube media.
  if (resolveWhatsappSendChannel(thread.clinic).channel !== "meta") {
    return { ok: false, status: 409, error: "whatsapp_not_connected" };
  }
  const phone = thread.patient?.phone?.trim();
  if (!phone) return { ok: false, status: 400, error: "missing_patient_phone" };

  const lastIn = await prisma.inboxMessage.findFirst({
    where: { threadId: thread.id, direction: "IN" },
    orderBy: { sentAt: "desc" },
    select: { sentAt: true },
  });
  if (!isWithin24hWindow(lastIn?.sentAt ?? null, now)) {
    return { ok: false, status: 409, error: "out_of_24h_window" };
  }

  return {
    ok: true,
    hilo: {
      id: thread.id,
      clinicId: thread.clinicId,
      patientId: thread.patientId,
      botActive: thread.botActive,
      waPhoneNumberId: thread.clinic.waPhoneNumberId ?? "",
      waAccessToken: thread.clinic.waAccessToken ?? "",
      phone,
    },
  };
}

/**
 * URL firmada para que el navegador suba el archivo DIRECTO al bucket privado.
 * El binario no pasa por el servidor en la subida: el cuerpo de una petición en
 * Vercel se corta muy por debajo de lo que pesa un video (mismo motivo y mismo
 * mecanismo que api/patients/[id]/uploads/sign).
 */
export async function firmarSubidaDeAdjunto(path: string): Promise<{ signedUrl: string; token: string }> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Storage no configurado");
  const { data, error } = await createAdmin(url, key, { auth: { persistSession: false } })
    .storage.from(BUCKETS.PATIENT_FILES)
    // upsert: es la única forma de que un reintento sobre el mismo path funcione.
    .createSignedUploadUrl(path, { upsert: true });
  if (error || !data) throw new Error(`No se pudo preparar la subida: ${error?.message ?? "sin datos"}`);
  return { signedUrl: data.signedUrl, token: data.token };
}

/** Baja un objeto del bucket privado (servidor a servidor). null si no existe. */
export async function descargarDeAlmacen(path: string): Promise<Buffer | null> {
  const res = await fetch(await createSignedFileUrl(path, 120), { signal: AbortSignal.timeout(45_000) });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`Storage respondió ${res.status} al leer ${path}`);
  return Buffer.from(await res.arrayBuffer());
}
