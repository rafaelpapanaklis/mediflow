// «Guardar en el expediente» (ws1-t11): pasa a la ficha de un paciente un
// archivo que llegó (o salió) por WhatsApp.
//
// GET  /api/inbox/attachments/[messageId]/save?i=N
//   → { patient, destinos, permisos, savedTo }   lo que el diálogo necesita saber
// POST /api/inbox/attachments/[messageId]/save
//   body: { i, destino, category? | photoType?, stage?, patientId?, again? }
//   → 201 { savedTo }
//
// CÓMO GUARDA: no escribe en la ficha por su cuenta. Baja el archivo (de
// nuestro Storage si lo mandó el panel; de Meta, con el token de la clínica, si
// lo mandó el paciente) y se lo pasa a la MISMA subida que usa la ficha:
//   · "archivo"      → POST /api/xrays
//   · "foto-clinica" → uploadClinicalPhotoAction
//   · "modelo-3d"    → POST /api/patients/[id]/models-3d
// Por eso el permiso, la validación del contenido, la cuota de almacenamiento,
// el bucket, la tabla y el renglón en Movimientos son exactamente los de subirlo
// a mano, y en la ficha se ve igual. El navegador nunca ve el token ni el archivo.
//
// A QUIÉN: si la conversación está ligada a un paciente, a ESE (lo que mande el
// navegador en `patientId` se ignora). Si no lo está, al que se elija, siempre
// de la clínica de la sesión y visible para quien guarda.
//
// DOS VECES NO: al guardar se marca el adjunto (`attachments[i].savedTo`). Un
// segundo intento responde 409 con dónde quedó; solo con `again: true` (el
// usuario ya vio el aviso y confirmó) se guarda otra copia.

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getAuthContext, type AuthContext } from "@/lib/auth-context";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { assertPatientVisible } from "@/lib/patient-visibility";
import { decryptField } from "@/lib/crypto/envelope";
import { esPathDeLaClinica } from "@/lib/storage";
import { getWhatsAppMediaMeta } from "@/lib/whatsapp";
import { WhatsAppApiError } from "@/lib/whatsapp/errors";
import { sinPermisoClinico } from "@/lib/clinical-shared/auth/guard";
import { pickAttachment, type StoredMedia } from "@/app/api/whatsapp/media/media-response";
import { descargarDeAlmacen } from "@/lib/inbox/adjuntos-hilo.server";
import {
  DESTINOS_EXPEDIENTE,
  claseDeAdjunto,
  destinosPara,
  leerMarcaGuardado,
  nombreParaGuardar,
  validarPeticionGuardar,
  type DestinoExpediente,
  type MarcaGuardado,
} from "@/lib/inbox/guardar-en-expediente";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Bajar de Meta + validar + subir (y, en un modelo 3D, convertir): margen.
export const maxDuration = 60;

/** Lo más grande que se baja para guardar (el tope de un documento en WhatsApp). */
const MAX_BYTES = 100 * 1024 * 1024;

interface Params { params: Promise<{ messageId: string }> }

const Body = z.object({
  i: z.number().int().min(0).max(50).optional().default(0),
  destino: z.enum(DESTINOS_EXPEDIENTE),
  category: z.string().max(40).nullish(),
  photoType: z.string().max(40).nullish(),
  stage: z.string().max(20).nullish(),
  patientId: z.string().min(1).max(60).nullish(),
  again: z.boolean().optional().default(false),
});

/** ¿Puede esta persona subir a ese destino? Mismos permisos que la subida de la ficha. */
function puedeDestino(ctx: AuthContext, destino: DestinoExpediente): boolean {
  if (destino === "foto-clinica") return sinPermisoClinico(ctx, "editar") === null;
  return denyIfMissingPermission(ctx, "xrays.upload") === null;
}

/** El mensaje y su adjunto, acotados a la clínica de la sesión y a la visibilidad del paciente del hilo. */
async function cargar(ctx: AuthContext, messageId: string, rawIndex: string | null) {
  const message = await prisma.inboxMessage.findFirst({
    where: { id: messageId, isInternal: false, thread: { clinicId: ctx.clinicId } },
    select: {
      id: true,
      attachments: true,
      thread: {
        select: {
          patientId: true,
          patient: { select: { id: true, firstName: true, lastName: true } },
          clinic: { select: { waAccessToken: true } },
        },
      },
    },
  });
  if (!message) return { error: NextResponse.json({ error: "not_found" }, { status: 404 }) } as const;
  if (message.thread.patientId) {
    const oculto = await assertPatientVisible(message.thread.patientId, {
      userId: ctx.userId,
      role: ctx.role,
      clinicId: ctx.clinicId,
    });
    if (oculto) return { error: oculto } as const;
  }
  const stored = pickAttachment(message.attachments, rawIndex);
  if (!stored) return { error: NextResponse.json({ error: "not_found" }, { status: 404 }) } as const;
  const index = rawIndex === null || rawIndex === "" ? 0 : Number(rawIndex);
  const lista = message.attachments as unknown[];
  const crudo = lista[index] as Record<string, unknown>;
  return { message, stored, index, lista, savedTo: leerMarcaGuardado(crudo.savedTo) } as const;
}

export async function GET(req: NextRequest, props: Params) {
  const params = await props.params;
  try {
    const ctx = await getAuthContext();
    if (!ctx) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    const denied = denyIfMissingPermission(ctx, "inbox.view");
    if (denied) return denied;

    const c = await cargar(ctx, params.messageId, req.nextUrl.searchParams.get("i"));
    if ("error" in c) return c.error;

    const clase = claseDeAdjunto(c.stored);
    const destinos = destinosPara(clase);
    const p = c.message.thread.patient;
    return NextResponse.json({
      patient: p ? { id: p.id, firstName: p.firstName, lastName: p.lastName } : null,
      clase,
      destinos,
      permisos: Object.fromEntries(destinos.map((d) => [d, puedeDestino(ctx, d)])),
      savedTo: c.savedTo,
    });
  } catch (err) {
    console.error("[GET inbox/attachments/:messageId/save]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

type Lectura = { bytes: Buffer } | { error: string; status: number };

/** Baja el archivo: de nuestra copia si existe; si no, de Meta con el token de la clínica. */
async function leerArchivo(stored: StoredMedia, clinicId: string, accessToken: string | null): Promise<Lectura> {
  if (stored.storageKey) {
    if (!esPathDeLaClinica(stored.storageKey, clinicId)) return { error: "not_found", status: 404 };
    const propio = await descargarDeAlmacen(stored.storageKey);
    return propio ? { bytes: propio } : { error: "not_found", status: 404 };
  }
  if (!stored.mediaId) return { error: "not_found", status: 404 };
  // La clínica desconectó WhatsApp: sin token no hay a quién pedírselo.
  if (!accessToken) return { error: "whatsapp_not_connected", status: 503 };
  // null = Meta ya lo borró (los guarda ~30 días).
  const meta = await getWhatsAppMediaMeta(accessToken, stored.mediaId);
  if (!meta) return { error: "expired", status: 410 };
  if (meta.fileSize > MAX_BYTES) return { error: "attachment_too_large", status: 413 };
  const res = await fetch(meta.url, {
    headers: {
      Authorization: `Bearer ${decryptField(accessToken) ?? accessToken}`,
      // Mismo User-Agent que el proxy de media: sin uno, el CDN de Meta devuelve HTML.
      "User-Agent": "curl/8.4.0",
    },
    signal: AbortSignal.timeout(45_000),
  });
  if (res.status === 404 || res.status === 410) return { error: "expired", status: 410 };
  if (!res.ok) return { error: "upstream", status: 502 };
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > MAX_BYTES) return { error: "attachment_too_large", status: 413 };
  return { bytes };
}

/** Cabeceras que la subida de la ficha usa para su bitácora (IP y navegador de quien guarda). */
function cabecerasDeAuditoria(req: NextRequest): Headers {
  const h = new Headers();
  for (const name of ["x-forwarded-for", "x-real-ip", "cf-connecting-ip", "user-agent"]) {
    const v = req.headers.get(name);
    if (v) h.set(name, v);
  }
  return h;
}

export async function POST(req: NextRequest, props: Params) {
  const params = await props.params;
  try {
    const ctx = await getAuthContext();
    if (!ctx) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    const denied = denyIfMissingPermission(ctx, "inbox.view");
    if (denied) return denied;

    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
    const body = parsed.data;

    const c = await cargar(ctx, params.messageId, String(body.i));
    if ("error" in c) return c.error;

    // Qué es y a dónde puede ir.
    const clase = claseDeAdjunto(c.stored);
    // Objeto explícito: con "strict": false zod infiere todos los campos como opcionales.
    const eleccion = validarPeticionGuardar(clase, {
      destino: body.destino as DestinoExpediente,
      category: body.category,
      photoType: body.photoType,
      stage: body.stage,
    });
    if (eleccion.ok === false) return NextResponse.json({ error: eleccion.error }, { status: 400 });

    // El permiso de subir a la ficha, ANTES de bajar nada. (La subida lo vuelve a exigir.)
    if (!puedeDestino(ctx, eleccion.destino)) {
      return NextResponse.json({ error: "no_permission" }, { status: 403 });
    }

    // Ya guardado: se avisa dónde, y solo se repite si el usuario lo confirmó.
    if (c.savedTo && !body.again) {
      return NextResponse.json({ error: "already_saved", savedTo: c.savedTo }, { status: 409 });
    }

    // A qué paciente: el del hilo manda; sin paciente ligado, el elegido.
    const patientId = c.message.thread.patientId ?? body.patientId ?? null;
    if (!patientId) return NextResponse.json({ error: "patient_required" }, { status: 400 });
    if (!c.message.thread.patientId) {
      const paciente = await prisma.patient.findFirst({
        where: { id: patientId, clinicId: ctx.clinicId },
        select: { id: true },
      });
      if (!paciente) return NextResponse.json({ error: "patient_not_found" }, { status: 404 });
      const oculto = await assertPatientVisible(patientId, {
        userId: ctx.userId,
        role: ctx.role,
        clinicId: ctx.clinicId,
      });
      if (oculto) return oculto;
    }

    let leido: Lectura;
    try {
      leido = await leerArchivo(c.stored, ctx.clinicId, c.message.thread.clinic.waAccessToken);
    } catch (err) {
      if (!(err instanceof WhatsAppApiError)) throw err;
      console.error("[inbox/attachments/save] Meta rechazó la consulta:", err.message);
      leido = { error: "upstream", status: 502 };
    }
    if ("error" in leido) return NextResponse.json({ error: leido.error }, { status: leido.status });

    const nombre = nombreParaGuardar(c.stored.filename, c.stored.mime, clase);
    const archivo = new File([new Uint8Array(leido.bytes)], nombre, {
      type: (c.stored.mime ?? "").split(";")[0].trim() || "application/octet-stream",
    });

    // La subida de la ficha, tal cual. Su error (tipo no permitido, sin cupo,
    // sin permiso…) ya viene redactado para la persona: se devuelve como llegó.
    let recordId: string | null = null;
    let detalle: string | null = null;
    if (eleccion.destino === "foto-clinica") {
      const { uploadClinicalPhotoAction } = await import("@/app/actions/clinical-shared/photos");
      const form = new FormData();
      form.set("file", archivo);
      form.set("patientId", patientId);
      form.set("module", "general");
      form.set("photoType", eleccion.photoType);
      form.set("stage", eleccion.stage);
      form.set("notes", "Recibida por WhatsApp");
      const r = await uploadClinicalPhotoAction(form);
      if (r.ok === false) {
        return NextResponse.json({ error: "save_rejected", detalle: r.error }, { status: 400 });
      }
      recordId = r.data.id;
      detalle = eleccion.photoType;
    } else {
      const form = new FormData();
      form.set("file", archivo);
      let res: Response;
      if (eleccion.destino === "archivo") {
        form.set("patientId", patientId);
        form.set("category", eleccion.category);
        form.set("notes", "Recibido por WhatsApp");
        const { POST: subirArchivo } = await import("@/app/api/xrays/route");
        res = await subirArchivo(
          new NextRequest(new URL("/api/xrays", req.url), {
            method: "POST",
            body: form,
            headers: cabecerasDeAuditoria(req),
          }),
        );
        detalle = eleccion.category;
      } else {
        const { POST: subirModelo } = await import("@/app/api/patients/[id]/models-3d/route");
        res = await subirModelo(
          new NextRequest(new URL(`/api/patients/${patientId}/models-3d`, req.url), {
            method: "POST",
            body: form,
            headers: cabecerasDeAuditoria(req),
          }),
          { params: Promise.resolve({ id: patientId }) },
        );
      }
      const json = (await res.json().catch(() => ({}))) as { id?: unknown; error?: unknown };
      if (!res.ok) {
        return NextResponse.json(
          { error: "save_rejected", detalle: typeof json.error === "string" ? json.error : null },
          { status: res.status >= 400 && res.status < 500 ? res.status : 502 },
        );
      }
      recordId = typeof json.id === "string" ? json.id : null;
    }

    // Marca en el adjunto. Se relee la lista por si otro adjunto del mismo
    // mensaje se guardó mientras tanto.
    const marca: MarcaGuardado = {
      destino: eleccion.destino,
      patientId,
      detalle,
      recordId,
      at: new Date().toISOString(),
    };
    const fresco = await prisma.inboxMessage.findUnique({ where: { id: c.message.id }, select: { attachments: true } });
    const lista = Array.isArray(fresco?.attachments) ? [...(fresco.attachments as unknown[])] : [...c.lista];
    const actual = lista[c.index];
    if (actual && typeof actual === "object" && !Array.isArray(actual)) {
      lista[c.index] = { ...(actual as Record<string, unknown>), savedTo: marca };
      await prisma.inboxMessage.update({ where: { id: c.message.id }, data: { attachments: lista as object[] } });
    }

    return NextResponse.json({ savedTo: marca }, { status: 201 });
  } catch (err) {
    console.error("[POST inbox/attachments/:messageId/save]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
