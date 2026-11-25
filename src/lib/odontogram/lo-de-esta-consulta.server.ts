// «Tratamientos detectados» solo con lo de ESTA consulta (ws1-t11, arreglo 7) — lo que lee la base. La regla está
// en `lo-de-esta-consulta.ts` (pura).
//
// Toda consulta lleva el paciente (y la de notas, el `clinicId` de la sesión): sin ellos se corta antes de
// consultar. Si algo no se puede leer, LANZA: «Completar consulta» lo atrapa y esa vez no propone nada, en vez de
// proponer cobros que pueden ser de otro día o estar ya cobrados.

import { prisma } from "@/lib/prisma";
import { columnaEstadoExiste, leerEstadosConFecha } from "./estado-db";
import { lineasComoFilas, lugaresTocadosDesde } from "./lo-de-esta-consulta";
import { filasDelPaciente } from "@/lib/treatments/sin-doble-cobro.server";
import type { FilaParaEmparejar } from "@/lib/treatments/sin-doble-cobro";

const NOTE_CONDITION = "__note__";

/**
 * Los lugares (diente, cara, condición) de las marcas del paciente puestas o cambiadas de rojo/azul desde `desde`.
 * La sonda del estado es ESTRICTA (como la del cobro): sin saber si hay `estadoDesde`, lanza.
 */
export async function marcasTocadasDesde(patientId: string, desde: Date): Promise<Set<string>> {
  if (!patientId) throw new Error("lo-de-esta-consulta: patientId ausente — se corta antes de consultar");
  const filas = await prisma.odontogramEntry.findMany({
    where: { patientId, conditionId: { not: NOTE_CONDITION } },
    select: { id: true, toothNumber: true, surface: true, conditionId: true, createdAt: true },
  });
  const estados = (await columnaEstadoExiste({ estricta: true }))
    ? await leerEstadosConFecha(prisma, patientId)
    : new Map<string, { desde: string | null }>();
  return lugaresTocadosDesde(
    filas.map((f) => ({ ...f, surface: f.surface ?? null, estadoDesde: estados.get(f.id)?.desde ?? null })),
    desde,
  );
}

/**
 * Las líneas de las notas de cobro de ESTA visita: las no canceladas del paciente creadas desde `desde`, más la
 * ligada a la cita. Las notas de un plan de tratamiento no cuentan: lo del plan lo aparta la ventana con sus filas
 * («Del plan: ¿qué se hizo hoy?») y tiene que seguir viéndolo para marcarlo hecho.
 */
export async function lineasYaFacturadasEnLaVisita(args: {
  clinicId: string;
  patientId: string;
  appointmentId: string;
  desde: Date;
}): Promise<FilaParaEmparejar[]> {
  const { clinicId, patientId, appointmentId, desde } = args;
  if (!clinicId || !patientId) throw new Error("lo-de-esta-consulta: clinicId o patientId ausente — se corta antes de consultar");
  const notas = await prisma.invoice.findMany({
    where: {
      clinicId,
      patientId,
      status: { not: "CANCELLED" },
      OR: [{ createdAt: { gte: desde } }, { appointmentId }],
    },
    select: { id: true, items: true },
  });
  if (notas.length === 0) return [];
  const notasDePlan = new Set((await filasDelPaciente(clinicId, patientId)).map((f) => f.invoiceId).filter((id): id is string => !!id));
  return lineasComoFilas(notas.filter((n) => !notasDePlan.has(n.id)));
}
