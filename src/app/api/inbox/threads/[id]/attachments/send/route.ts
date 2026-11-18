// PASO 3 del clip del Inbox (ws1-t11): mandar por WhatsApp el archivo que el
// navegador ya subió al bucket privado con la URL de ../sign.
//
// POST /api/inbox/threads/[id]/attachments/send   body: { path, name, caption? }
//   → 201 { message, sendError? }
//
// Qué hace, en orden:
//   1. Permiso (`inbox.send`) y las mismas condiciones del hilo que ../sign
//      (se repiten: entre firmar y mandar pudo cerrarse la ventana de 24 h).
//   2. El path tiene que ser de la carpeta de adjuntos de ESE hilo y de ESTA
//      clínica: nunca se manda un objeto que el servidor no mandó subir ahí.
//   3. Baja el archivo del Storage y lo valida por sus BYTES con el validador
//      compartido de subidas: tiene que ser lo que su nombre dice.
//   4. Lo sube a Meta (/media) y manda el mensaje con ese id. El token de la
//      clínica nunca sale del servidor.
//   5. Guarda el mensaje en el hilo con su adjunto. La copia del Storage se
//      queda: así el hilo lo sigue mostrando cuando Meta borre el suyo.
//
// Si Meta lo rechaza, el mensaje se guarda igual, marcado como «no llegó» con
// el código y el motivo de Meta (lo mismo que hace un texto), para que quien lo
// mandó vea qué pasó y no crea que salió.
//
// Como con un texto, mandar un archivo pausa el bot del hilo: ya lo atiende una
// persona. El bot solo contesta a mensajes ENTRANTES, y su aprendizaje ya se
// salta todo mensaje con adjunto (lib/whatsapp/bot/aprende/detectar.ts).

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getAuthContext } from "@/lib/auth-context";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { BUCKETS, esPathFirmable, getStorageObjectSize, removeFileFromStorage } from "@/lib/storage";
import { esPathBajo } from "@/lib/storage-paths";
import { storageQuotaError } from "@/lib/storage-quota";
import { registrarObjetoAlmacen } from "@/lib/storage-usage";
import { registrarSubidaRechazada, validarArchivo } from "@/lib/uploads/validar-archivo";
import { extractAuditMeta } from "@/lib/audit";
import { sendWhatsAppMedia, uploadWhatsAppMedia } from "@/lib/whatsapp";
import { WhatsAppApiError } from "@/lib/whatsapp/errors";
import {
  LIMITE_PIE_CARACTERES,
  carpetaDeAdjuntos,
  clasificarParaEnvio,
  cuerpoSinPie,
  perfilDeEnvio,
} from "@/lib/inbox/adjuntos-envio";
import { descargarDeAlmacen, hiloListoParaAdjunto } from "@/lib/inbox/adjuntos-hilo.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Bajar del Storage + subir a Meta + mandar: un video de 16 MB no cabe en 10 s.
export const maxDuration = 60;

const Body = z.object({
  path: z.string().min(1).max(400),
  name: z.string().trim().min(1).max(200),
  caption: z.string().trim().max(LIMITE_PIE_CARACTERES).optional(),
});

/** Quita del Storage un archivo que no se va a mandar. Nunca rompe la respuesta. */
async function descartar(path: string) {
  try {
    await removeFileFromStorage(path);
  } catch (err) {
    console.error("[inbox/attachments/send] no se pudo quitar el archivo rechazado:", err);
  }
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const ctx = await getAuthContext();
    if (!ctx) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    const denied = denyIfMissingPermission(ctx, "inbox.send");
    if (denied) return denied;

    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
    const { path, name } = parsed.data;
    const caption = parsed.data.caption || "";

    const now = new Date();
    const listo = await hiloListoParaAdjunto(ctx, params.id, now);
    if (listo.ok === false) {
      return "respuesta" in listo
        ? listo.respuesta
        : NextResponse.json({ error: listo.error }, { status: listo.status });
    }
    const hilo = listo.hilo;

    // 2) Solo lo que este servidor mandó subir a la carpeta de este hilo.
    if (!esPathFirmable(path) || !esPathBajo(path, carpetaDeAdjuntos(ctx.clinicId, hilo.id))) {
      return NextResponse.json({ error: "invalid_path" }, { status: 400 });
    }

    // El peso REAL, medido en el Storage (el del navegador era solo una pista).
    const size = await getStorageObjectSize(path);
    if (size === null) return NextResponse.json({ error: "upload_not_found" }, { status: 400 });
    const clase = clasificarParaEnvio({ nombre: name, bytes: size });
    const perfil = perfilDeEnvio(name);
    if (clase.ok === false || !perfil) {
      await descartar(path);
      const grande = clase.ok === false && clase.motivo === "tamano";
      return NextResponse.json(
        { error: grande ? "attachment_too_large" : "attachment_type", maxBytes: clase.ok === false ? clase.maxBytes : null },
        { status: grande ? 413 : 400 },
      );
    }
    const sinCupo = await storageQuotaError(ctx.clinicId, size);
    if (sinCupo) {
      await descartar(path);
      return sinCupo;
    }

    // 3) Los bytes mandan: tiene que SER lo que su nombre dice.
    const bytes = await descargarDeAlmacen(path);
    if (!bytes) return NextResponse.json({ error: "upload_not_found" }, { status: 400 });
    const validado = await validarArchivo({ bytes, nombreOriginal: name, perfil });
    if (validado.ok === false) {
      const { ipAddress, userAgent } = extractAuditMeta(req);
      await registrarSubidaRechazada({
        clinicId: ctx.clinicId,
        userId: ctx.userId,
        patientId: hilo.patientId ?? undefined,
        ruta: "/api/inbox/threads/[id]/attachments/send",
        motivo: validado.motivo,
        codigo: validado.codigo,
        nombreOriginal: name,
        ipAddress,
        userAgent,
      });
      await descartar(path);
      return NextResponse.json({ error: "attachment_invalid", detalle: validado.motivo }, { status: 400 });
    }

    // 4) A Meta: primero el archivo, luego el mensaje que lo referencia.
    let mediaId: string | null = null;
    let externalId: string | null = null;
    let fallo: { code: number | null; title: string; message: string } | null = null;
    try {
      mediaId = await uploadWhatsAppMedia(hilo.waPhoneNumberId, hilo.waAccessToken, {
        buffer: bytes,
        filename: validado.nombreSaneado,
        mimeType: clase.metaMime,
      });
      const meta = await sendWhatsAppMedia(hilo.waPhoneNumberId, hilo.waAccessToken, hilo.phone, {
        type: clase.tipo,
        mediaId,
        caption: caption || undefined,
        filename: validado.nombreSaneado,
      });
      externalId = meta?.messages?.[0]?.id ?? null;
    } catch (err) {
      const mensaje = err instanceof Error ? err.message : "send_failed";
      fallo = {
        code: err instanceof WhatsAppApiError ? err.code : null,
        title: (err instanceof WhatsAppApiError ? err.title : null) ?? mensaje,
        message: mensaje,
      };
      console.error("[inbox/attachments/send] Meta rechazó el archivo:", mensaje);
    }

    // 5) El mensaje queda en el hilo, con su adjunto. `storageKey` es la copia
    //    nuestra (la que sirve el proxy de media); `mediaId`, la de Meta.
    const message = await prisma.inboxMessage.create({
      data: {
        threadId: hilo.id,
        direction: "OUT",
        body: caption || cuerpoSinPie(clase.tipo, validado.nombreSaneado),
        attachments: [
          {
            kind: clase.tipo,
            storageKey: path,
            name: validado.nombreSaneado,
            mime: clase.metaMime,
            size,
            ...(mediaId ? { mediaId } : {}),
          },
        ],
        sentById: ctx.userId,
        sentAt: now,
        externalId,
        ...(fallo
          ? { deliveryStatus: "FAILED", errorCode: fallo.code, errorTitle: fallo.title.slice(0, 300) }
          : {}),
      },
      select: {
        id: true,
        direction: true,
        body: true,
        attachments: true,
        sentAt: true,
        isInternal: true,
        externalId: true,
        deliveryStatus: true,
        deliveredAt: true,
        readAt: true,
        errorCode: true,
        errorTitle: true,
        sentBy: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    await registrarObjetoAlmacen({
      clinicId: ctx.clinicId,
      kind: "INBOX",
      bucket: BUCKETS.PATIENT_FILES,
      path,
      sizeBytes: size,
    });

    // Una persona contestó: el bot se pausa, igual que con un texto.
    await prisma.inboxThread.update({
      where: { id: hilo.id },
      data: { lastMessageAt: now, botActive: false },
    });

    return NextResponse.json({ message, sendError: fallo?.message ?? undefined }, { status: 201 });
  } catch (err) {
    console.error("[POST inbox/threads/:id/attachments/send]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
