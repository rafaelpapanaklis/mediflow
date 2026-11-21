export const dynamic = "force-dynamic";

import { notFound, redirect } from "next/navigation";
import { getEduContext } from "@/lib/edu-auth";
import { hasEduPermission } from "@/lib/edu/permissions";
import { getEduEstudianteFicha } from "@/lib/edu/estudiante";
import { listEduCasosPanel } from "@/lib/edu/casos";
import { EDU_CASOS_PANEL_EMPTY_FILTERS } from "@/lib/edu/casos-core";
import { eduVisibility } from "@/lib/edu/visibility";
import { EduDenied } from "@/components/edu/edu-denied";
import { EduPersonaLink } from "@/components/edu/persona/persona-link";

/* REVISIÓN VISUAL (ws2-t1): el estado va como ETIQUETA, igual que en Casos y
   en la ficha del paciente. Mismos tonos que `casos-screen.tsx` y que la
   pestaña Casos del paciente; es solo presentación. */
const TAG_CASO: Record<string, string> = {
  SCREENING: "edu-tag--info",
  ASSIGNED: "edu-tag--info",
  IN_TREATMENT: "edu-tag--ok",
  ON_HOLD: "edu-tag--warn",
  COMPLETED: "edu-tag--muted",
  TRANSFERRED: "edu-tag--muted",
  ABANDONED: "edu-tag--danger",
};

/**
 * SUS CASOS.
 *
 * 🔴 NO hay una consulta nueva de casos: es `listEduCasosPanel` —la MISMA de
 * /instituto/casos— acotada por `studentId`. Escribir aquí un segundo listado
 * sería un segundo sitio donde el alcance puede discrepar, y el que se audita
 * siempre es el otro.
 *
 * `incluirCerrados: true` porque esta pantalla es la HISTORIA de un alumno,
 * no su lista de trabajo del día: un caso terminado o entregado es
 * exactamente lo que hay que poder enseñar en una acreditación.
 *
 * CAJA no llega: `casos.view` no lo tiene, y el recurso "cases" le devuelve
 * "none" aunque alguien le encienda el interruptor por error.
 */
export default async function EstudianteCasosPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getEduContext();
  if (!ctx) redirect("/instituto/login");

  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
  if (!hasEduPermission(permUser, "casos.view")) {
    return (
      <EduDenied
        permission="casos.view"
        what="Los casos clínicos de este estudiante: paciente, especialidad, docente responsable y en qué van."
      />
    );
  }

  const alumno = await getEduEstudianteFicha(ctx, params.id, ctx.institution.timezone);
  if (!alumno) notFound();

  const { rows, truncated } = await listEduCasosPanel(
    ctx,
    { ...EDU_CASOS_PANEL_EMPTY_FILTERS, studentId: alumno.id, incluirCerrados: true },
    ctx.institution.timezone,
  );
  const scope = eduVisibility(ctx, "cases");

  return (
    <div className="edu-stack">
      <section className="edu-section">
        <div className="edu-section__head">
          <h2 className="edu-section__title">
            Sus casos <span className="edu-section__n">{rows.length}</span>
          </h2>
        </div>

        {scope.kind !== "all" && rows.length > 0 && (
          <p className="edu-note">Ves los casos de este estudiante que además te tocan a ti.</p>
        )}

        {truncated && (
          <p className="edu-note">
            Son más de los que caben en la pantalla. Se muestran los más recientes; el listado
            completo está en Casos, con sus filtros.
          </p>
        )}

        {rows.length === 0 ? (
          <div className="edu-empty">
            <p className="edu-empty__title">Sin casos que mostrarte</p>
            <p className="edu-empty__detail">
              Un caso se abre en la valoración: es lo que le pone paciente y especialidad a un
              estudiante.
            </p>
          </div>
        ) : (
          <div className="edu-tablewrap">
            <div className="edu-table edu-table--acad-casos-alu">
              <div className="edu-rowhead" aria-hidden="true">
                <span>Paciente</span>
                <span>Especialidad</span>
                <span>Docente</span>
                <span>Estado</span>
                <span>Abierto</span>
                <span>Cerrado</span>
              </div>
              {rows.map((c) => (
                <div key={c.id} className="edu-row">
                  <div className="edu-cell edu-cell--l-pri">
                    <span className="edu-cell__label">Paciente</span>
                    <span className="edu-cell__value edu-cell__value--strong">
                      <EduPersonaLink kind="paciente" id={c.patientId}>
                        {c.patientFolio} · {c.patientName}
                      </EduPersonaLink>
                    </span>
                  </div>
                  <div className="edu-cell edu-cell--l-linea">
                    <span className="edu-cell__label">Especialidad</span>
                    <span className="edu-cell__value">{c.programName}</span>
                  </div>
                  <div className="edu-cell edu-cell--l-linea">
                    <span className="edu-cell__label">Docente</span>
                    <span className="edu-cell__value">
                      {c.supervisorName ? (
                        <EduPersonaLink kind="docente" id={c.supervisorUserId}>
                          {c.supervisorName}
                        </EduPersonaLink>
                      ) : (
                        "Sin docente"
                      )}
                    </span>
                  </div>
                  <div className="edu-cell edu-cell--l-etq">
                    <span className="edu-cell__label">Estado</span>
                    <span className={`edu-tag ${TAG_CASO[c.status] ?? "edu-tag--muted"}`}>{c.statusLabel}</span>
                  </div>
                  <div className="edu-cell edu-cell--l-linea">
                    <span className="edu-cell__label">Abierto</span>
                    <span className="edu-cell__value">{c.openedLabel}</span>
                  </div>
                  <div className="edu-cell edu-cell--l-linea">
                    <span className="edu-cell__label">Cerrado</span>
                    <span className="edu-cell__value">{c.closedLabel ?? "—"}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
