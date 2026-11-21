export const dynamic = "force-dynamic";

import { notFound, redirect } from "next/navigation";
import { getEduContext } from "@/lib/edu-auth";
import { hasEduPermission } from "@/lib/edu/permissions";
import { getEduDocenteFicha, listEduDocenteCitas } from "@/lib/edu/docente";
import { EDU_ESTUDIANTE_MAX_FILAS } from "@/lib/edu/estudiante-core";
import { eduFormatDayShort } from "@/lib/edu/agenda-core";
import { eduVisibility } from "@/lib/edu/visibility";
import {
  EDU_APPOINTMENT_STATUS_LABELS,
  EDU_APPOINTMENT_TYPE_LABELS,
  type EduAppointmentStatus,
} from "@/lib/edu/types";
import { EduDenied } from "@/components/edu/edu-denied";
import { EduPersonaLink } from "@/components/edu/persona/persona-link";

/**
 * Diseño A · el estado de una cita se dice con la etiqueta de la guía: punto
 * HUECO = «todavía no», lleno = «ya».
 */
const TAG_CITA: Record<EduAppointmentStatus, string> = {
  SCHEDULED: "edu-tag--info edu-tag--hueca",
  CHECKED_IN: "edu-tag--info",
  IN_CHAIR: "edu-tag--warn edu-tag--hueca",
  IN_PROGRESS: "edu-tag--warn",
  COMPLETED: "edu-tag--ok",
  CANCELLED: "edu-tag--muted",
  NO_SHOW: "edu-tag--danger",
};


/**
 * LA AGENDA QUE SUPERVISA.
 *
 * Historial, no calendario: el renglón no es un botón ni se arrastra, así que
 * los nombres se enlazan directo (a diferencia de /instituto/agenda).
 *
 * ⚠️ Son las citas donde ÉL figura como supervisor, no todas las de sus
 * alumnos: cubrir el turno de un compañero es un caso real, y las dos
 * preguntas tienen respuestas distintas.
 */
export default async function DocenteAgendaPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await getEduContext();
  if (!ctx) redirect("/instituto/login");

  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
  // 🔴 DOS permisos, no uno. `docentes.view` es la puerta de la FICHA (quién
  // es esta persona) y el de abajo la de ESTA pestaña. Que el layout ya
  // exigiera el primero no basta: una página que se apoya en su layout para
  // cerrar la puerta es una página abierta el día que alguien la mueve de
  // sitio, y ALUMNO lleva casos.view y agenda.view por defecto.
  if (!hasEduPermission(permUser, "docentes.view")) notFound();
  if (!hasEduPermission(permUser, "agenda.view")) {
    return (
      <EduDenied
        permission="agenda.view"
        what="Las citas que supervisa este docente: cuándo, con qué estudiante y en qué acabaron."
      />
    );
  }

  const docente = await getEduDocenteFicha(ctx, params.id, ctx.institution.timezone);
  if (!docente) notFound();

  const { rows, truncated } = await listEduDocenteCitas(ctx, docente.id, ctx.institution.timezone);
  const scope = eduVisibility(ctx, "appointments");

  return (
    <div className="edu-stack">
      <section className="edu-section">
        <div className="edu-section__head">
          <h2 className="edu-section__title">
            Citas que supervisa <span className="edu-section__n">{rows.length}</span>
          </h2>
        </div>

        {scope.kind !== "all" && rows.length > 0 && (
          <p className="edu-note">Ves las citas de este docente que además te tocan a ti.</p>
        )}

        {truncated && (
          <p className="edu-note">
            Son más de {EDU_ESTUDIANTE_MAX_FILAS}. Se muestran las {EDU_ESTUDIANTE_MAX_FILAS} más
            recientes.
          </p>
        )}

        {rows.length === 0 ? (
          <div className="edu-empty">
            <p className="edu-empty__title">Sin citas que mostrarte</p>
            <p className="edu-empty__detail">
              No figura como supervisor en ninguna cita que te toque.
            </p>
          </div>
        ) : (
          <div className="edu-tablewrap">
            <div className="edu-table edu-table--acad-agenda-doc">
              <div className="edu-rowhead" aria-hidden="true">
                <span>Día</span>
                <span>Hora</span>
                <span>Paciente</span>
                <span>Estudiante</span>
                <span>Sillón</span>
                <span>Tipo</span>
                <span>Estado</span>
              </div>
              {rows.map((a) => (
                <div key={a.id} className="edu-row">
                  {/* El día viene YA calculado en la zona del instituto
                      (dayISO): formatear el instante aquí lo pintaría en la
                      del navegador. */}
                  <div className="edu-cell edu-cell--l-linea">
                    <span className="edu-cell__label">Día</span>
                    <span className="edu-cell__value">{eduFormatDayShort(a.dayISO)}</span>
                  </div>
                  <div className="edu-cell edu-cell--l-linea">
                    <span className="edu-cell__label">Hora</span>
                    <span className="edu-cell__value">
                      {a.startLabel}–{a.endLabel}
                    </span>
                  </div>
                  <div className="edu-cell edu-cell--l-pri">
                    <span className="edu-cell__label">Paciente</span>
                    <span className="edu-cell__value edu-cell__value--strong">
                      <EduPersonaLink kind="paciente" id={a.patientId}>
                        {a.patientName}
                      </EduPersonaLink>
                    </span>
                  </div>
                  <div className="edu-cell edu-cell--l-linea">
                    <span className="edu-cell__label">Estudiante</span>
                    <span className="edu-cell__value">
                      <EduPersonaLink kind="estudiante" id={a.studentId}>
                        {a.studentMatricula} · {a.studentName}
                      </EduPersonaLink>
                    </span>
                  </div>
                  <div className="edu-cell edu-cell--l-linea">
                    <span className="edu-cell__label">Sillón</span>
                    <span className="edu-cell__value">
                      {a.chairNumber} · {a.chairName}
                    </span>
                  </div>
                  <div className="edu-cell edu-cell--l-oculta">
                    <span className="edu-cell__label">Tipo</span>
                    <span className="edu-cell__value">{EDU_APPOINTMENT_TYPE_LABELS[a.type]}</span>
                  </div>
                  <div className="edu-cell edu-cell--l-etq">
                    <span className="edu-cell__label">Estado</span>
                    <span className={`edu-tag ${TAG_CITA[a.status]}`}>
                      {EDU_APPOINTMENT_STATUS_LABELS[a.status]}
                    </span>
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
