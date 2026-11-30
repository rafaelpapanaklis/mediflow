import Link from "next/link";
import { EduPersonaLink } from "@/components/edu/persona/persona-link";
import { eduAnclaCaso } from "@/lib/edu/ancla-core";
import {
  EDU_POR_CALIFICAR_POR_PAGINA,
  eduPorCalificarHref,
  type EduPorCalificarPagina,
} from "@/lib/edu/por-calificar-core";

/**
 * Evaluación con el filtro «Por calificar»: un renglón por caso terminado sin
 * calificar, cada uno con su enlace a la bitácora del estudiante, en ese
 * caso, que es donde se califica.
 */
export function EduPorCalificarLista({
  datos,
  canGrade,
  todaLaEscuela,
}: {
  datos: EduPorCalificarPagina;
  canGrade: boolean;
  /** Dirección: la lista es de la escuela, no «tuya». */
  todaLaEscuela: boolean;
}) {
  const { total, pagina, paginas, filas } = datos;

  if (total === 0) {
    return (
      <div className="edu-empty">
        <p className="edu-empty__title">
          {todaLaEscuela ? "No hay casos por calificar" : "No tienes casos por calificar"}
        </p>
        <p className="edu-empty__detail">
          {todaLaEscuela
            ? "Cuando un estudiante termine un caso, aparecerá aquí hasta que se califique."
            : "Cuando un estudiante tuyo termine un caso, aparecerá aquí para que lo califiques."}
        </p>
      </div>
    );
  }

  const desde = (pagina - 1) * EDU_POR_CALIFICAR_POR_PAGINA + 1;

  return (
    <>
      <div className="edu-toolbar__foot">
        <span className="edu-count">
          {total} {total === 1 ? "caso" : "casos"} por calificar
          {paginas > 1 ? ` · se muestran del ${desde} al ${desde + filas.length - 1}` : ""}
          {total > 1 ? " · primero el que lleva más tiempo" : ""}
        </span>
      </div>

      <div className="edu-tablewrap">
        <div className="edu-table edu-table--porcalificar">
          <div className="edu-rowhead" aria-hidden="true">
            <span>Estudiante</span>
            <span>Procedimiento</span>
            <span>Paciente</span>
            <span>Terminado</span>
            <span />
          </div>
          {filas.map((c) => (
            <div key={c.caseId} className="edu-row">
              <div className="edu-cell edu-cell--l-pri">
                <span className="edu-cell__label">Estudiante</span>
                <span className="edu-cell__value edu-cell__value--strong">
                  <EduPersonaLink kind="estudiante" id={c.studentId}>
                    {c.studentName}
                  </EduPersonaLink>
                </span>
                <span className="edu-cell__sub">{c.matricula}</span>
              </div>

              <div className="edu-cell edu-cell--l-linea">
                <span className="edu-cell__label">Procedimiento</span>
                <span className="edu-cell__value">
                  {c.procedimiento ?? <em className="edu-sin">sin capturar</em>}
                </span>
                <span className="edu-cell__sub">{c.programName}</span>
              </div>

              <div className="edu-cell edu-cell--l-linea">
                <span className="edu-cell__label">Paciente</span>
                <span className="edu-cell__value">
                  <EduPersonaLink kind="paciente" id={c.patientId}>
                    {c.patientName}
                  </EduPersonaLink>
                </span>
                <span className="edu-cell__sub">{c.patientFolio}</span>
              </div>

              <div className="edu-cell edu-cell--l-linea">
                <span className="edu-cell__label">Terminado</span>
                <span className="edu-cell__value">{c.terminadoLabel ?? "—"}</span>
              </div>

              <div className="edu-cell__actions">
                <Link
                  href={`/instituto/evaluacion/${encodeURIComponent(c.studentId)}#${eduAnclaCaso(c.caseId)}`}
                  className="edu-btn edu-btn--quiet edu-btn--sm"
                  prefetch={false}
                >
                  {canGrade ? "Calificar" : "Ver bitácora"}
                </Link>
              </div>
            </div>
          ))}
        </div>
      </div>

      {paginas > 1 && (
        <nav className="edu-actions" aria-label="Páginas">
          {pagina > 1 && (
            <Link href={eduPorCalificarHref(pagina - 1)} className="edu-btn edu-btn--ghost edu-btn--sm">
              Anteriores
            </Link>
          )}
          <span className="edu-count">
            Página {pagina} de {paginas}
          </span>
          {pagina < paginas && (
            <Link href={eduPorCalificarHref(pagina + 1)} className="edu-btn edu-btn--ghost edu-btn--sm">
              Siguientes
            </Link>
          )}
        </nav>
      )}
    </>
  );
}
