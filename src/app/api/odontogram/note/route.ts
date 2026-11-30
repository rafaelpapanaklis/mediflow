import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  ensurePatientInClinic,
  getDbUser,
  isMissingTableError,
  puedeEscribirOdontograma,
} from "@/lib/odontogram/api-auth";
import { sesionDistinta } from "@/lib/odontogram/sesion-pestana";
import { registrarMovimientoDelPaciente } from "@/lib/movimientos-paciente/registrar";
import { textoDeNota } from "@/lib/movimientos-paciente/catalogo";

export const dynamic = "force-dynamic";

/** conditionId reservado para la nota clínica por diente (surface=null). */
const NOTE_CONDITION = "__note__";

const NoteSchema = z.object({
  patientId: z.string().min(1),
  toothNumber: z.number().int().min(11).max(85),
  note: z.string().max(2000),
});

const DeleteSchema = z.object({
  patientId: z.string().min(1),
  toothNumber: z.number().int().min(11).max(85),
});

function jsonError(message: string, status: number, extra?: Record<string, unknown>) {
  return NextResponse.json({ error: message, ...(extra ?? {}) }, { status });
}

function unexpectedError(err: unknown) {
  if (isMissingTableError(err)) {
    return jsonError("schema_not_migrated", 503, {
      hint: "La tabla odontogram_entries no existe o falta la migración. Aplica sql/odontogram-v2.sql en Supabase.",
    });
  }
  console.error("[/api/odontogram/note] unexpected error", err);
  return jsonError("internal_error", 500, {
    reason: err instanceof Error ? err.message : "unknown",
  });
}

/**
 * ws1-t12 — la nota por diente queda en los movimientos del paciente, sin el texto de la nota.
 * ws1-t9 (24-nov-2026): con el diente, «Escribió una nota en el 46», como el resto de las acciones
 * del odontograma (`textoDeNota`). Las filas de antes guardaron la frase sin diente y se quedan así.
 */
async function anotarNota(
  req: NextRequest,
  dbUser: { id: string; clinicId: string },
  patientId: string,
  texto: string,
  action: "update" | "delete",
): Promise<void> {
  await registrarMovimientoDelPaciente({
    clinicId: dbUser.clinicId,
    userId: dbUser.id,
    patientId,
    entityType: "odontogram",
    entityId: patientId,
    action,
    texto,
    req,
  });
}

/** Borra la nota por diente (entry reservada conditionId="__note__"). */
async function clearNote(patientId: string, toothNumber: number) {
  await prisma.odontogramEntry.deleteMany({
    where: { patientId, toothNumber, surface: null, conditionId: NOTE_CONDITION },
  });
}

/**
 * PUT /api/odontogram/note — define la nota clínica del diente. Hay una nota por
 * diente (surface=null, conditionId="__note__"). Un note vacío la borra.
 */
export async function PUT(req: NextRequest) {
  try {
    const dbUser = await getDbUser();
    if (!dbUser) return jsonError("unauthorized", 401);
    // N4-O2: la pestaña dice de qué sesión es lo que manda; si la cookie es de
    // otra (otro usuario u otra sede en otra pestaña), no se escribe nada
    if (sesionDistinta(req.headers, dbUser)) return jsonError("otra_sesion", 409);
    // PAC-05: la nota por diente es texto clínico. Mismo rol que el resto del
    // odontograma; recepción y solo-lectura no la escriben.
    if (!puedeEscribirOdontograma(dbUser)) return jsonError("forbidden", 403);

    const body = await req.json().catch(() => null);
    const parsed = NoteSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "invalid_payload", issues: parsed.error.issues },
        { status: 400 },
      );
    }
    const { patientId, toothNumber } = parsed.data;
    // Visibilidad incluida (Ola 3) — misma regla que el resto del odontograma.
    if (!(await ensurePatientInClinic(patientId, { userId: dbUser.id, role: dbUser.role, clinicId: dbUser.clinicId }))) {
      return jsonError("patient_not_found", 404);
    }

    const note = parsed.data.note.trim();
    if (!note) {
      await clearNote(patientId, toothNumber);
      await anotarNota(req, dbUser, patientId, textoDeNota(toothNumber, true), "delete");
      return NextResponse.json({ ok: true, note: null });
    }

    // La nota va en surface NULL, que la unique no cubre (en Postgres dos NULL
    // no chocan): sin candado, dos guardados a la vez (autoguardado en dos
    // pestañas, o un reintento) crearían dos notas del mismo diente. Misma
    // clave que el PUT de diente completo de /api/odontogram.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`odontogram:${patientId}:${toothNumber}:${NOTE_CONDITION}`}))`;
      const existing = await tx.odontogramEntry.findFirst({
        where: { patientId, toothNumber, surface: null, conditionId: NOTE_CONDITION },
        select: { id: true },
      });
      if (existing) {
        await tx.odontogramEntry.update({
          where: { id: existing.id },
          data: { notes: note },
        });
      } else {
        await tx.odontogramEntry.create({
          data: {
            patientId,
            toothNumber,
            surface: null,
            conditionId: NOTE_CONDITION,
            notes: note,
          },
        });
      }
    });
    await anotarNota(req, dbUser, patientId, textoDeNota(toothNumber, false), "update");
    return NextResponse.json({ ok: true, note });
  } catch (err) {
    return unexpectedError(err);
  }
}

/** DELETE /api/odontogram/note — quita la nota del diente. */
export async function DELETE(req: NextRequest) {
  try {
    const dbUser = await getDbUser();
    if (!dbUser) return jsonError("unauthorized", 401);
    // N4-O2: la pestaña dice de qué sesión es lo que manda; si la cookie es de
    // otra (otro usuario u otra sede en otra pestaña), no se escribe nada
    if (sesionDistinta(req.headers, dbUser)) return jsonError("otra_sesion", 409);
    // PAC-05: borrar la nota clínica de un diente, igual que escribirla.
    if (!puedeEscribirOdontograma(dbUser)) return jsonError("forbidden", 403);

    const body = await req.json().catch(() => null);
    const parsed = DeleteSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "invalid_payload", issues: parsed.error.issues },
        { status: 400 },
      );
    }
    if (!(await ensurePatientInClinic(parsed.data.patientId, { userId: dbUser.id, role: dbUser.role, clinicId: dbUser.clinicId }))) {
      return jsonError("patient_not_found", 404);
    }
    await clearNote(parsed.data.patientId, parsed.data.toothNumber);
    await anotarNota(req, dbUser, parsed.data.patientId, textoDeNota(parsed.data.toothNumber, true), "delete");
    return NextResponse.json({ ok: true });
  } catch (err) {
    return unexpectedError(err);
  }
}
