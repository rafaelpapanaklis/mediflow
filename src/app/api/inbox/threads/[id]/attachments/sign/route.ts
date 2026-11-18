// PASO 1 del clip del Inbox (ws1-t11): pedir permiso para subir un archivo que
// se va a mandar por WhatsApp.
//
// POST /api/inbox/threads/[id]/attachments/sign   body: { name, size }
//   → { path, token, signedUrl, tipo, maxBytes }
//
// El navegador NO manda el binario aquí: con la URL firmada lo sube directo al
// bucket privado (paso 2) y luego llama a ../send (paso 3), que es quien lo
// revisa byte a byte, lo sube a Meta y manda el mensaje.
//
// Aquí se corta TODO lo que se puede saber antes de subir: permiso de enviar,
// que el hilo sea de WhatsApp con la ventana de 24 h abierta, que el tipo sea de
// los que Meta deja mandar y que no pase de su tope. El peso que llega es el que
// DICE el navegador; ../send lo vuelve a medir en el Storage.

import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth-context";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { storageQuotaError } from "@/lib/storage-quota";
import { limiteSubidasPorUsuario, tieneExtensionPeligrosa } from "@/lib/uploads/validar-archivo";
import { clasificarParaEnvio, rutaDeAdjunto } from "@/lib/inbox/adjuntos-envio";
import { firmarSubidaDeAdjunto, hiloListoParaAdjunto } from "@/lib/inbox/adjuntos-hilo.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  name: z.string().trim().min(1).max(200),
  size: z.number().int().positive(),
});

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const ctx = await getAuthContext();
    if (!ctx) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    // El mismo permiso que mandar un texto.
    const denied = denyIfMissingPermission(ctx, "inbox.send");
    if (denied) return denied;

    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
    const { name, size } = parsed.data;

    if (!limiteSubidasPorUsuario(`dental:inbox-adjunto:${ctx.userId}`)) {
      return NextResponse.json({ error: "too_many_uploads" }, { status: 429 });
    }
    if (tieneExtensionPeligrosa(name)) {
      return NextResponse.json({ error: "attachment_type" }, { status: 400 });
    }
    const clase = clasificarParaEnvio({ nombre: name, bytes: size });
    if (clase.ok === false) {
      return NextResponse.json(
        { error: clase.motivo === "tamano" ? "attachment_too_large" : "attachment_type", maxBytes: clase.maxBytes },
        { status: clase.motivo === "tamano" ? 413 : 400 },
      );
    }

    const listo = await hiloListoParaAdjunto(ctx, params.id, new Date());
    if (listo.ok === false) {
      return "respuesta" in listo
        ? listo.respuesta
        : NextResponse.json({ error: listo.error }, { status: listo.status });
    }

    // La copia que se queda en el Storage cuenta para el almacenamiento del plan.
    const sinCupo = await storageQuotaError(ctx.clinicId, size);
    if (sinCupo) return sinCupo;

    // El path lo compone SIEMPRE el servidor con la clínica de la sesión.
    const path = rutaDeAdjunto(ctx.clinicId, listo.hilo.id, randomUUID(), name);
    const firma = await firmarSubidaDeAdjunto(path);

    return NextResponse.json({ path, ...firma, tipo: clase.tipo, maxBytes: clase.maxBytes });
  } catch (err) {
    console.error("[POST inbox/threads/:id/attachments/sign]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
