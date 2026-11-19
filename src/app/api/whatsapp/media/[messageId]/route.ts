import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthContext } from "@/lib/auth-context";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { decryptField } from "@/lib/crypto/envelope";
import { createSignedFileUrl, esPathDeLaClinica } from "@/lib/storage";
import { getWhatsAppMediaMeta } from "@/lib/whatsapp";
import { WhatsAppApiError } from "@/lib/whatsapp/errors";
import { buildMediaHeaders, pickAttachment, resolveContentType, upstreamFailure } from "@/app/api/whatsapp/media/media-response";

// Proxy para VER en el panel lo que el paciente mandó por WhatsApp (foto, nota
// de voz, video, PDF), SIN guardar nada en Supabase: se lee de Meta y se
// transmite tal cual.
//
// POR QUÉ un proxy y no un enlace directo: la URL que da Meta
// (lookaside.fbsbx.com) SOLO abre si mandas el token de la clínica en la
// cabecera. En un `<img src>` saldría rota — y el token NUNCA sale al navegador.
//
// POR QUÉ se indexa por messageId y NO por mediaId: con el mediaId en la URL,
// cualquiera con un id ajeno sacaría el archivo de OTRA clínica usando nuestro
// token; con el messageId el filtro por clinicId (de la sesión) lo impide de
// raíz, y encima pasa por la visibilidad del paciente del hilo.
//
// Parámetros (ws1-t11, visor de archivos del Inbox):
//   ?i=N      qué adjunto del mensaje (0 por defecto).
//   ?dl=1     botón «Descargar»: fuerza la descarga aunque el tipo se pueda pintar.
//
// Lo que la clínica MANDÓ desde el panel (clip del Inbox) tiene además una copia
// en nuestro Storage (`storageKey`): se sirve esa, que no caduca, con el mismo
// permiso y por esta misma ruta. Nunca se entrega la URL firmada al navegador:
// se transmite desde aquí, para que un PDF siga abriéndose en el visor (mismo
// origen) y el tipo sea el que se validó al guardarlo.
//
//   ?probe=1  no transmite nada: solo dice si el archivo sigue en Meta, de qué
//             tipo es y cuánto pesa. El visor lo pide antes de abrir un PDF para
//             poder decir «caducó» en vez de enseñar un recuadro en blanco.
// Qué tipo se sirve, en línea o descarga y con qué nombre: ../media-response.ts.

export const dynamic = "force-dynamic";
// Se transmiten videos: 10 s no alcanzan.
export const maxDuration = 60;

interface Params { params: Promise<{ messageId: string }> }

export async function GET(req: NextRequest, props: Params) {
  const params = await props.params;
  try {
    // 1) Sesión. El clinicId sale SIEMPRE de aquí, nunca de la URL.
    const ctx = await getAuthContext();
    if (!ctx) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

    // 2) Mismo permiso que leer el hilo.
    const denied = denyIfMissingPermission(ctx, "inbox.view");
    if (denied) return denied;

    // 3) El mensaje, POR SU ID y acotado a la clínica de la sesión.
    const message = await prisma.inboxMessage.findFirst({
      where: { id: params.messageId, thread: { clinicId: ctx.clinicId } },
      select: {
        id: true,
        attachments: true,
        thread: {
          select: {
            patientId: true,
            clinic: { select: { waPhoneNumberId: true, waAccessToken: true } },
          },
        },
      },
    });
    if (!message) return NextResponse.json({ error: "not_found" }, { status: 404 });

    // 4) Visibilidad por paciente: 404 si está oculto (no revela que existe).
    if (message.thread.patientId) {
      const hidden = await assertPatientVisible(message.thread.patientId, {
        userId: ctx.userId,
        role: ctx.role,
        clinicId: ctx.clinicId,
      });
      if (hidden) return hidden;
    }

    // 5) El adjunto pedido (?i=, 0 por defecto). Sin mediaId no hay nada que
    //    servir: los adjuntos que manda el panel llevan `url`, no `mediaId`.
    const stored = pickAttachment(message.attachments, req.nextUrl.searchParams.get("i"));
    if (!stored) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const download = req.nextUrl.searchParams.get("dl") === "1";
    const probe = req.nextUrl.searchParams.get("probe") === "1";

    // 5b) Nuestra copia (lo que mandó el panel). El path lo escribió el
    //     servidor al enviar, pero igual se exige que sea de ESTA clínica.
    if (stored.storageKey) {
      if (!esPathDeLaClinica(stored.storageKey, ctx.clinicId)) {
        return NextResponse.json({ error: "not_found" }, { status: 404 });
      }
      if (probe) {
        return NextResponse.json(
          { ok: true, mime: stored.mime, size: stored.size },
          { headers: { "cache-control": "private, max-age=300" } },
        );
      }
      const range = req.headers.get("range");
      const propio = await fetch(await createSignedFileUrl(stored.storageKey, 120), {
        headers: range ? { Range: range } : {},
      });
      if (!propio.ok) {
        if (propio.status === 404 || propio.status === 400) {
          return NextResponse.json({ error: "not_found" }, { status: 404 });
        }
        console.error(`[whatsapp/media] Storage respondió ${propio.status} al leer la copia de ${message.id}`);
        return NextResponse.json({ error: "upstream" }, { status: 502 });
      }
      return new Response(propio.body, {
        status: propio.status,
        headers: buildMediaHeaders({
          upstream: propio.headers,
          metaMime: stored.mime,
          stored,
          download,
          forceType: stored.mime,
        }),
      });
    }

    const mediaId = stored.mediaId as string;

    const accessToken = message.thread.clinic.waAccessToken;
    if (!accessToken) {
      // La clínica se desconectó de WhatsApp: sin token no hay forma de pedirle
      // el archivo a Meta. No es "caducó", es "no se puede ahora".
      return NextResponse.json({ error: "whatsapp_not_connected" }, { status: 503 });
    }

    // 6) URL de descarga. null = el archivo ya no existe en Meta (los borra a
    //    los ~30 días): 410 Gone, para que la UI lo diga en vez de pintar un
    //    ícono roto.
    const meta = await getWhatsAppMediaMeta(accessToken, mediaId);
    if (!meta) return NextResponse.json({ error: "expired" }, { status: 410 });

    // 6b) Solo preguntar: el archivo existe, es de este tipo y pesa esto. No se
    //     descarga nada de Meta (la consulta de arriba ya es toda la respuesta).
    if (probe) {
      return NextResponse.json(
        {
          ok: true,
          mime: resolveContentType({
            upstream: null,
            metaMime: meta.mimeType,
            storedMime: stored.mime,
            filename: stored.filename,
          }),
          size: meta.fileSize > 0 ? meta.fileSize : null,
        },
        { headers: { "cache-control": "private, max-age=300" } },
      );
    }

    // 7) Descarga desde Meta con el token (descifrado igual que en lib/whatsapp)
    //    y REENVIANDO el `Range` del navegador. El Range no es opcional: un
    //    `<video>` pide rangos para poder adelantar; si se respondiera siempre
    //    200 con el archivo entero, adelantar no funcionaría y Safari (o sea,
    //    todos los iPhone de la clínica) directamente no reproduce.
    //    Sin timeout a propósito: una señal abortaría la transmisión de un video
    //    largo a la mitad; el techo real es maxDuration.
    const token = decryptField(accessToken) ?? accessToken;
    const range = req.headers.get("range");
    const upstream = await fetch(meta.url, {
      headers: {
        Authorization: `Bearer ${token}`,
        // User-Agent explícito: a algunos clientes HTTP (undici entre ellos) el
        // CDN de Meta les devuelve una página HTML en vez del archivo si no
        // llevan uno; el de curl es el del ejemplo oficial de descarga.
        "User-Agent": "curl/8.4.0",
        ...(range ? { Range: range } : {}),
      },
    });

    if (!upstream.ok) {
      // La URL de descarga es efímera (~5 min) y el archivo puede haber caducado
      // entre el paso 6 y este: mismo 410 para la UI.
      const failure = upstreamFailure(upstream.status);
      if (failure.status === 502) {
        console.error(`[whatsapp/media] Meta respondió ${upstream.status} al descargar ${mediaId}`);
      }
      return NextResponse.json({ error: failure.error }, { status: failure.status });
    }

    // 8) Se propaga el status tal cual (200 o 206 con su Content-Range) y se
    //    copian solo las cabeceras que hacen falta. private: es PHI, nunca en
    //    cachés compartidas.
    const headers = buildMediaHeaders({
      upstream: upstream.headers,
      metaMime: meta.mimeType,
      stored,
      download,
    });

    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (err) {
    if (err instanceof WhatsAppApiError) {
      // Token revocado, 5xx de Meta…: no es culpa del archivo ni del usuario.
      console.error("[whatsapp/media] Meta rechazó la consulta:", err.message);
      return NextResponse.json({ error: "upstream" }, { status: 502 });
    }
    console.error("[GET whatsapp/media/:messageId]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
