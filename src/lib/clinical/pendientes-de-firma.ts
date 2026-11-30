// Bandeja «Pendientes de mi firma» (28-nov-2026, caso White Smile): las notas que OTRA persona escribió a
// nombre de este doctor y que esperan su firma. Dos fuentes:
//   · notas de evolución (patient_documents, kind NOTA_EVOLUCION): borrador con «capturó» ≠ el doctor;
//   · consultas (medical_records): borrador (specialtyData.status = "DRAFT") con algo escrito (los vacíos de
//     «Iniciar consulta» no son una nota que firmar) y, o bien capturadoPorId ≠ el doctor, o bien
//     `pendienteDesde` (rev2: otra persona cerró la cita —«Completar consulta» o la hoja de ortodoncia— y su
//     propio borrador quedó pendiente de su firma).
// Los borradores PROPIOS del doctor no salen aquí: los tiene en la ficha de cada paciente.
// clinicId y doctorId SIEMPRE de la sesión. La visibilidad de pacientes la pasa quien llama.

import type { PrismaClient } from "@prisma/client";
import { isClinicalNoteEmpty } from "@/lib/clinical/note-validation";
import { listPendientesNota } from "@/app/api/patient-documents/_lib/service";

export type PendientesDb = Pick<PrismaClient, "patientDocument" | "medicalRecord" | "documentTemplate" | "patient" | "clinic" | "user">;

export interface PendienteDeFirma {
  tipo: "nota" | "consulta";
  id: string;
  patientId: string;
  pacienteNombre: string;
  titulo: string;
  /** ISO: cuándo se capturó. */
  creada: string;
  capturoNombre: string | null;
  /** A dónde lleva «Abrir»: la ficha del paciente en la pestaña de la nota. */
  href: string;
}

export const MAX_CONSULTAS_PENDIENTES = 200;

function exigir(nombre: string, valor: string): void {
  if (typeof valor !== "string" || valor.length === 0) {
    throw new Error(`pendientes-de-firma: ${nombre} ausente — se corta antes de consultar`);
  }
}

/**
 * ¿Esta consulta borrador espera la firma de `doctorId`? Con contenido y, o bien la capturó otra persona, o bien
 * otra persona CERRÓ su cita dejándola pendiente (rev2, MAYOR 2: `pendienteDesde`, aunque sea su propio borrador).
 */
export function consultaPendienteDe(
  r: { doctorId: string; subjective?: string | null; objective?: string | null; assessment?: string | null; plan?: string | null; specialtyData: unknown },
  doctorId: string,
): boolean {
  const spec = (r.specialtyData ?? {}) as Record<string, unknown>;
  if (r.doctorId !== doctorId || spec.status !== "DRAFT") return false;
  const capturo = typeof spec.capturadoPorId === "string" ? spec.capturadoPorId : null;
  const cerradaPorOtro = typeof spec.pendienteDesde === "string" && spec.pendienteDesde.length > 0;
  if (!cerradaPorOtro && (!capturo || capturo === doctorId)) return false;
  // Absorbida en la nota firmada de la hoja: ya no espera nada.
  if (typeof spec.absorbidaEnNota === "string" && spec.absorbidaEnNota) return false;
  // «Quién capturó» no es contenido de la nota: sin quitarlo, un borrador vacío parecería escrito.
  const { capturadoPorId: _c, capturadoPorNombre: _n, ...contenido } = spec;
  return !isClinicalNoteEmpty({
    subjective: r.subjective, objective: r.objective, assessment: r.assessment, plan: r.plan, specialtyData: contenido,
  });
}

/** Tandas de lectura de las consultas capturadas por otro (rev1, M5). */
export const TANDAS_CONSULTAS = 5;

/**
 * Los borradores del doctor que CAPTURÓ OTRA PERSONA (rev1, M5). El «capturó» va EN LA CONSULTA, no después
 * del `take`: antes, 200 borradores propios más viejos (los vacíos de «Iniciar consulta») llenaban la ventana
 * y la bandeja quedaba ciega. `string_contains: ""` sobre la ruta JSON = «la clave existe y es texto». Lo que
 * no se puede filtrar en SQL es «tiene contenido» (vive también dentro del JSON): por eso se lee en tandas,
 * de la más vieja a la más nueva, y el vacío se descarta aquí; el tope (TANDAS × 200) solo lo alcanzaría una
 * pila de borradores VACÍOS capturados por otros.
 */
async function consultasCapturadasPorOtro(
  db: PendientesDb, clinicId: string, doctorId: string, visibilidad: Record<string, unknown>[],
) {
  const where = {
    clinicId,
    doctorId,
    AND: [
      { specialtyData: { path: ["status"], equals: "DRAFT" } },
      {
        OR: [
          { specialtyData: { path: ["capturadoPorId"], string_contains: "" } },
          // rev2 (MAYOR 2): su propio borrador, pero otra persona cerró la cita y quedó pendiente de su firma.
          { specialtyData: { path: ["pendienteDesde"], string_contains: "" } },
        ],
      },
      ...visibilidad,
    ],
  };
  const select = {
    id: true, patientId: true, doctorId: true, createdAt: true, specialtyData: true,
    subjective: true, objective: true, assessment: true, plan: true,
    patient: { select: { firstName: true, lastName: true } },
  } as const;
  const juntas: Awaited<ReturnType<typeof leer>> = [];
  async function leer(tanda: number) {
    return db.medicalRecord.findMany({
      where,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      skip: tanda * MAX_CONSULTAS_PENDIENTES,
      take: MAX_CONSULTAS_PENDIENTES,
      select,
    });
  }
  for (let tanda = 0; tanda < TANDAS_CONSULTAS; tanda++) {
    const filas = await leer(tanda);
    juntas.push(...filas.filter((r) => r.patientId && consultaPendienteDe(r, doctorId)));
    if (filas.length < MAX_CONSULTAS_PENDIENTES || juntas.length >= MAX_CONSULTAS_PENDIENTES) break;
  }
  return juntas.slice(0, MAX_CONSULTAS_PENDIENTES);
}

export async function listPendientesDeFirma(
  db: PendientesDb,
  clinicId: string,
  doctorId: string,
  visibilidad: Record<string, unknown>[] = [],
): Promise<PendienteDeFirma[]> {
  exigir("clinicId", clinicId);
  exigir("doctorId", doctorId);
  const [notas, consultas] = await Promise.all([
    listPendientesNota(db, clinicId, doctorId, visibilidad),
    consultasCapturadasPorOtro(db, clinicId, doctorId, visibilidad),
  ]);
  const deNotas: PendienteDeFirma[] = notas.map((n) => ({
    tipo: "nota",
    id: n.id,
    patientId: n.patientId,
    pacienteNombre: n.pacienteNombre,
    titulo: n.title,
    creada: n.createdAt.toISOString(),
    capturoNombre: n.capturoNombre,
    href: `/dashboard/patients/${encodeURIComponent(n.patientId)}?tab=nota-evolucion&nota=${encodeURIComponent(n.id)}`,
  }));
  const deConsultas: PendienteDeFirma[] = consultas
    .map((r) => {
      const spec = (r.specialtyData ?? {}) as Record<string, unknown>;
      return {
        tipo: "consulta" as const,
        id: r.id,
        patientId: r.patientId as string,
        pacienteNombre: `${r.patient?.firstName ?? ""} ${r.patient?.lastName ?? ""}`.trim(),
        titulo: "Nota de la consulta",
        creada: r.createdAt.toISOString(),
        capturoNombre: typeof spec.capturadoPorNombre === "string" && spec.capturadoPorNombre.trim() ? spec.capturadoPorNombre : null,
        href: `/dashboard/patients/${encodeURIComponent(r.patientId as string)}?tab=historial-consultas&nota=${encodeURIComponent(r.id)}`,
      };
    });
  // Las más viejas primero: son las que más urgen.
  return [...deNotas, ...deConsultas].sort((a, b) => a.creada.localeCompare(b.creada));
}
