/**
 * «TE PIDIERON CAMBIOS» en Casos · la parte PURA (sin base, sin Next).
 *
 * Qué se enseña en el renglón de un caso con algo devuelto y a dónde lleva
 * tocarlo. CUÁLES son esos casos no se decide aquí: lo decide la regla del
 * contador del menú (avisos-core.ts → eduAvisosCasosDevueltos).
 */
import { eduAvisoNombre, eduAvisoObjeto, type EduAvisoFilaDecision } from "@/lib/edu/avisos-core";
import { eduAnclaNota } from "@/lib/edu/ancla-core";
import { eduFormatDayShort, eduSafeTimeZone, eduUtcToZoned } from "@/lib/edu/agenda-core";

export interface EduCasoDevolucion {
  /** Id de la autorización devuelta. */
  id: string;
  /** «Te devolvieron el plan de tratamiento». */
  titulo: string;
  /** «Paulina Herrera · 27 nov». */
  quien: string;
  /** Lo que escribió el docente, entero. */
  comentario: string | null;
  /** Lo más cerca de donde se corrige que la app permite. */
  destino: { href: string; label: string };
  /** La ficha del caso (historial y «Enviar a autorización»), si el destino
   *  no es ya esa. */
  caso: { href: string; label: string } | null;
}

/**
 * A dónde se va a corregir:
 *   · una nota (plan, procedimiento, alta) → esa nota en el expediente;
 *   · una receta → la pestaña Recetas;
 *   · una sesión, o sin permiso para lo anterior → la ficha del caso.
 */
export function eduCasoDevueltoDestino(
  f: Pick<EduAvisoFilaDecision, "targetType" | "targetId">,
  caseId: string,
  patientId: string,
  puede: (permiso: string) => boolean,
): { href: string; label: string } {
  const base = `/instituto/pacientes/${encodeURIComponent(patientId)}`;
  if (f.targetType === "EduRecord" && puede("expediente.view")) {
    return {
      href: `${base}/expediente?caso=${encodeURIComponent(caseId)}#${eduAnclaNota(f.targetId)}`,
      label: "Abrir la nota",
    };
  }
  if (f.targetType === "EduPrescription" && puede("recetas.view")) {
    return { href: `${base}/recetas`, label: "Abrir la receta" };
  }
  return { href: `${base}/casos`, label: "Ver el caso" };
}

/** Lo que viaja a la pantalla, por id de caso. */
export function eduCasosDevueltosVista(
  devueltos: Map<string, EduAvisoFilaDecision[]>,
  puede: (permiso: string) => boolean,
  timeZone: string,
): Record<string, EduCasoDevolucion[]> {
  const tz = eduSafeTimeZone(timeZone);
  const out: Record<string, EduCasoDevolucion[]> = {};
  for (const [caseId, filas] of Array.from(devueltos.entries())) {
    out[caseId] = filas.map((f) => {
      const patientId = (f.case as NonNullable<EduAvisoFilaDecision["case"]>).patientId;
      const destino = eduCasoDevueltoDestino(f, caseId, patientId, puede);
      const fichaCaso = `/instituto/pacientes/${encodeURIComponent(patientId)}/casos`;
      const dia = f.decidedAt ? eduFormatDayShort(eduUtcToZoned(f.decidedAt, tz).dayISO) : null;
      return {
        id: f.id,
        titulo: `Te devolvieron ${eduAvisoObjeto(f.stage)}`,
        quien: [eduAvisoNombre(f.decidedBy, "Tu docente"), dia].filter(Boolean).join(" · "),
        comentario: (f.decisionNote ?? "").trim() || null,
        destino,
        caso: destino.href === fichaCaso ? null : { href: fichaCaso, label: "Ver el caso" },
      };
    });
  }
  return out;
}

/** Los casos con algo devuelto van primero; dentro de cada grupo se conserva
 *  el orden que traía la lista. */
export function eduCasosDevueltosPrimero<T extends { id: string }>(
  rows: T[],
  devueltos: Record<string, unknown>,
): T[] {
  const marcados = rows.filter((r) => Object.prototype.hasOwnProperty.call(devueltos, r.id));
  if (marcados.length === 0) return rows;
  return [...marcados, ...rows.filter((r) => !Object.prototype.hasOwnProperty.call(devueltos, r.id))];
}
