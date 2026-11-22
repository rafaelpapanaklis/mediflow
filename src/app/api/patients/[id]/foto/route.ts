// Foto de perfil del paciente (ws1-t5).
//
//   POST   /api/patients/[id]/foto   multipart, campo `foto` → { fotoUrl }
//   DELETE /api/patients/[id]/foto                            → { fotoUrl: null }
//
// La foto llega YA recortada y comprimida por el navegador (~512×512, decenas de
// KB): el original nunca sale del dispositivo. Por eso pasa por aquí entera (muy
// lejos del techo de 4.5 MB del cuerpo en Vercel) y no por la subida directa al
// bucket de los estudios pesados.
//
// QUÉ SE VALIDA (todo en el servidor, nada se cree del cliente):
//   · sesión con clínica (un clinicId vacío NO filtra: se corta antes de consultar);
//   · permiso «Editar pacientes» (patients.edit), el mismo del botón Editar: 403;
//   · paciente de ESTA clínica, no borrado y visible para quien pide: si no, 404
//     (un paciente prestado de otra sede no se edita desde aquí, igual que el PATCH);
//   · el archivo por sus BYTES con el perfil LOGO_AVATAR (JPG/PNG/WebP, ≤ 5 MB,
//     decodificación real con sharp): no se mira ni la extensión ni el Content-Type;
//   · el PATH lo compone el servidor: `<clinicId de la sesión>/<patientId>/foto-perfil/…`.
//
// «Quitar» deja `photoUrl` en null y NO borra el objeto del bucket (decisión del
// gerente: el archivo se conserva). Cambiar tampoco borra la anterior.
// Cada cambio deja su fila en Movimientos del paciente.

import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-context";
import { denyIfMissingPermission } from "@/lib/auth/require-permission";
import { prisma } from "@/lib/prisma";
import { patientVisibilityAnd } from "@/lib/patient-visibility";
import { uploadFileToStorage } from "@/lib/storage";
import {
  PERFILES,
  limiteSubidasPorUsuario,
  registrarSubidaRechazada,
  validarArchivo,
} from "@/lib/uploads/validar-archivo";
import { esFotoDelPaciente, pathDeFotoNueva } from "@/lib/patients/foto-perfil-core";
import { firmarFotoDelPaciente } from "@/lib/patients/foto-perfil";
import { registrarMovimientoDelPaciente } from "@/lib/movimientos-paciente/registrar";
import { textoFotoDePerfil } from "@/lib/movimientos-paciente/textos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RUTA = "/api/patients/[id]/foto";
const PERFIL = PERFILES.LOGO_AVATAR;

type Ctx = NonNullable<Awaited<ReturnType<typeof getAuthContext>>>;

/** Sesión + permiso + paciente de la clínica. Devuelve la respuesta de corte o el paciente. */
async function pacienteEditable(
  id: string,
): Promise<{ corte: NextResponse } | { ctx: Ctx; paciente: { id: string; clinicId: string; photoUrl: string | null } }> {
  const ctx = await getAuthContext();
  if (!ctx) return { corte: NextResponse.json({ error: "No autenticado" }, { status: 401 }) };
  if (!ctx.clinicId || !ctx.userId) {
    return { corte: NextResponse.json({ error: "Sin clínica activa" }, { status: 403 }) };
  }

  const sinPermiso = denyIfMissingPermission(ctx, "patients.edit");
  if (sinPermiso) return { corte: sinPermiso };

  const paciente = await prisma.patient.findFirst({
    where: {
      id,
      clinicId: ctx.clinicId,
      deletedAt: null,
      AND: patientVisibilityAnd({ userId: ctx.userId, role: ctx.role, clinicId: ctx.clinicId }),
    },
    select: { id: true, clinicId: true, photoUrl: true },
  });
  if (!paciente) {
    return { corte: NextResponse.json({ error: "Paciente no encontrado" }, { status: 404 }) };
  }
  return { ctx, paciente };
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const r = await pacienteEditable(id);
  if ("corte" in r) return r.corte;
  const { ctx, paciente } = r;

  if (!limiteSubidasPorUsuario(`dental:foto-paciente:${ctx.userId}`)) {
    return NextResponse.json({ error: "Demasiadas subidas. Espera unos minutos." }, { status: 429 });
  }

  let archivo: FormDataEntryValue | null = null;
  try {
    archivo = (await req.formData()).get("foto");
  } catch {
    return NextResponse.json({ error: "Cuerpo inválido" }, { status: 400 });
  }
  if (!archivo || typeof archivo === "string" || archivo.size === 0) {
    return NextResponse.json({ error: "Falta la foto" }, { status: 400 });
  }
  // Corte barato antes de leer los bytes (validarArchivo lo vuelve a medir).
  if (archivo.size > PERFIL.maxBytes) {
    return NextResponse.json(
      { error: `La foto pesa demasiado (máx ${Math.round(PERFIL.maxBytes / (1024 * 1024))} MB).`, code: "FILE_TOO_LARGE" },
      { status: 413 },
    );
  }

  const nombre = archivo.name || "foto";
  const bytes = await archivo.arrayBuffer();
  const v = await validarArchivo({ bytes, nombreOriginal: nombre, perfil: PERFIL });
  if (v.ok === false) {
    await registrarSubidaRechazada({
      clinicId: ctx.clinicId,
      userId: ctx.userId,
      patientId: paciente.id,
      ruta: RUTA,
      motivo: v.motivo,
      codigo: v.codigo,
      nombreOriginal: nombre,
    });
    return NextResponse.json(
      { error: v.motivo, code: v.codigo },
      { status: v.codigo === "demasiado_grande" ? 413 : 400 },
    );
  }

  // El path SIEMPRE con el clinicId de la sesión (= el de la fila: se filtró por él).
  const path = pathDeFotoNueva(ctx.clinicId, paciente.id, v.extensionReal);
  if (!path || !esFotoDelPaciente(path, ctx.clinicId, paciente.id)) {
    console.error("[foto-paciente] path inválido para", { clinicId: ctx.clinicId, patientId: paciente.id });
    return NextResponse.json({ error: "No se pudo guardar la foto" }, { status: 500 });
  }

  try {
    await uploadFileToStorage(path, bytes, v.mimeReal);
  } catch (e) {
    console.error("[foto-paciente] storage:", e);
    return NextResponse.json({ error: "No se pudo subir la foto. Intenta de nuevo." }, { status: 502 });
  }

  // clinicId también en el UPDATE (defensa en profundidad): nunca toca otra clínica.
  const { count } = await prisma.patient.updateMany({
    where: { id: paciente.id, clinicId: ctx.clinicId },
    data: { photoUrl: path },
  });
  if (count === 0) return NextResponse.json({ error: "Paciente no encontrado" }, { status: 404 });

  await registrarMovimientoDelPaciente({
    clinicId: ctx.clinicId,
    userId: ctx.userId,
    patientId: paciente.id,
    entityType: "patient",
    entityId: paciente.id,
    action: "update",
    categoria: "perfil",
    texto: textoFotoDePerfil.guardada(!!paciente.photoUrl),
    cambios: { photoUrl: { before: paciente.photoUrl, after: path } },
    req,
  });

  const fotoUrl = await firmarFotoDelPaciente({ id: paciente.id, clinicId: ctx.clinicId, photoUrl: path });
  return NextResponse.json({ fotoUrl });
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const r = await pacienteEditable(id);
  if ("corte" in r) return r.corte;
  const { ctx, paciente } = r;

  // Ya no tenía foto: nada que cambiar ni que anotar.
  if (!paciente.photoUrl) return NextResponse.json({ fotoUrl: null });

  const { count } = await prisma.patient.updateMany({
    where: { id: paciente.id, clinicId: ctx.clinicId },
    data: { photoUrl: null },
  });
  if (count === 0) return NextResponse.json({ error: "Paciente no encontrado" }, { status: 404 });

  // El objeto del bucket se CONSERVA (no se llama a removeFileFromStorage).
  await registrarMovimientoDelPaciente({
    clinicId: ctx.clinicId,
    userId: ctx.userId,
    patientId: paciente.id,
    entityType: "patient",
    entityId: paciente.id,
    action: "update",
    categoria: "perfil",
    texto: textoFotoDePerfil.quitada(),
    cambios: { photoUrl: { before: paciente.photoUrl, after: null } },
    req,
  });

  return NextResponse.json({ fotoUrl: null });
}
