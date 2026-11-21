export const dynamic = "force-dynamic";

import { notFound, redirect } from "next/navigation";
import { getEduContext } from "@/lib/edu-auth";
import { hasEduPermission } from "@/lib/edu/permissions";
import { getEduEstudianteFicha, listEduEstudiantePacientes } from "@/lib/edu/estudiante";
import { EDU_ESTUDIANTE_MAX_PACIENTES } from "@/lib/edu/estudiante-core";
import { eduVisibility } from "@/lib/edu/visibility";
import { EduDenied } from "@/components/edu/edu-denied";
import { EduPersonaLink } from "@/components/edu/persona/persona-link";

/**
 * PACIENTES ATENDIDOS — el recorrido que pidió Rafael, y tiene que salir de
 * una: nombre del estudiante → esta tabla → clic en un paciente → su
 * expediente.
 *
 * La columna "Por qué" no es adorno. Un paciente entra aquí por tres vías
 * distintas y no significan lo mismo: tener un CASO suyo es llevarlo, tener
 * una CITA puede ser una sola valoración, y "lo trajo" es haberlo referido
 * sin haberlo tratado necesariamente. Fundirlas en "atendió a 34" contaría
 * como trabajo clínico gente a la que solo mandó a la clínica.
 *
 * 🔴 LO QUE SE VE AQUÍ NO ES "TODOS SUS PACIENTES": es el cruce de los suyos
 * con los que le tocan a QUIEN MIRA. Un docente que abre la ficha de un
 * alumno suyo no ve por ella pacientes que ese alumno atendió bajo otro
 * titular. Abrir la carpeta de alguien no es heredar su llavero — y la
 * pantalla lo dice en vez de fingir que ése es todo su historial.
 */
export default async function EstudiantePacientesPage(
  props: {
    params: Promise<{ id: string }>;
    searchParams?: Promise<{ q?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const ctx = await getEduContext();
  if (!ctx) redirect("/instituto/login");

  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
  // 🔴 Cada página vuelve a exigir SU permiso. Que el layout haya dejado
  // pasar con padron.view no abre los pacientes.
  if (!hasEduPermission(permUser, "pacientes.view")) {
    return (
      <EduDenied
        permission="pacientes.view"
        what="Los pacientes que ha atendido este estudiante, con folio, edad y última visita."
      />
    );
  }

  const alumno = await getEduEstudianteFicha(ctx, params.id, ctx.institution.timezone);
  if (!alumno) notFound();

  const q = typeof searchParams?.q === "string" ? searchParams.q : null;
  const page = await listEduEstudiantePacientes(ctx, alumno.id, ctx.institution.timezone, { q });
  const scope = eduVisibility(ctx, "patients");

  return (
    <div className="edu-stack">
      <section className="edu-section">
        <div className="edu-section__head">
          <h2 className="edu-section__title">
            Pacientes atendidos <span className="edu-section__n">{page.rows.length}</span>
          </h2>
        </div>

        {scope.kind !== "all" && page.rows.length > 0 && (
          <p className="edu-note">
            Ves los pacientes de este estudiante que además te tocan a ti. Si atendió a alguien
            bajo otro docente, no sale aquí.
          </p>
        )}

        {page.truncated && (
          <p className="edu-note">
            Son más de {EDU_ESTUDIANTE_MAX_PACIENTES}. Se muestran los {EDU_ESTUDIANTE_MAX_PACIENTES}{" "}
            de última visita más reciente; busca por nombre o folio para acotar.
          </p>
        )}

        {page.rows.length === 0 ? (
          <div className="edu-empty">
            <p className="edu-empty__title">
              {q ? "Nadie coincide con esa búsqueda" : "Todavía no ha atendido a nadie"}
            </p>
            <p className="edu-empty__detail">
              {q
                ? "Prueba con el folio o con parte del nombre."
                : "Un paciente aparece aquí en cuanto tiene un caso, una cita o el origen marcado con este estudiante."}
            </p>
          </div>
        ) : (
          <div className="edu-tablewrap">
            <div className="edu-table edu-table--acad-pacientes-alu">
              <div className="edu-rowhead" aria-hidden="true">
                <span>Folio</span>
                <span>Paciente</span>
                <span className="edu-rowhead__num">Edad</span>
                <span>Por qué</span>
                <span className="edu-rowhead__num">Citas</span>
                <span>Casos</span>
                <span>Última visita</span>
              </div>
              {page.rows.map((p) => (
                <div key={p.patientId} className="edu-row">
                  <div className="edu-cell edu-cell--l-linea">
                    <span className="edu-cell__label">Folio</span>
                    <span className="edu-cell__value">{p.folio}</span>
                  </div>
                  <div className="edu-cell edu-cell--l-pri">
                    <span className="edu-cell__label">Paciente</span>
                    <span className="edu-cell__value edu-cell__value--strong">
                      {/* 🔴 EL CLIC QUE PIDIÓ RAFAEL: de aquí al expediente. */}
                      <EduPersonaLink kind="paciente" id={p.patientId}>
                        {p.name}
                      </EduPersonaLink>
                    </span>
                  </div>
                  <div className="edu-cell edu-cell--num edu-cell--l-oculta">
                    <span className="edu-cell__label">Edad</span>
                    <span className="edu-cell__value">{p.ageYears === null ? "—" : `${p.ageYears}`}</span>
                  </div>
                  <div className="edu-cell edu-cell--l-etq">
                    <span className="edu-cell__label">Por qué</span>
                    <span className="edu-tag edu-tag--plana">
                      {[
                        p.porCaso ? "Caso" : null,
                        p.porCita ? "Cita" : null,
                        p.porReferido ? "Lo trajo" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </div>
                  <div className="edu-cell edu-cell--num edu-cell--l-linea">
                    <span className="edu-cell__label">Citas</span>
                    <span className="edu-cell__value">{p.citas}</span>
                  </div>
                  <div className="edu-cell edu-cell--l-linea">
                    <span className="edu-cell__label">Casos</span>
                    <span className="edu-cell__value">
                      {p.casosAbiertos > 0 ? `${p.casosAbiertos} abierto` : "—"}
                      {p.casosCerrados > 0 ? ` · ${p.casosCerrados} cerrado` : ""}
                    </span>
                  </div>
                  <div className="edu-cell edu-cell--l-linea">
                    <span className="edu-cell__label">Última visita</span>
                    <span className="edu-cell__value">{p.ultimaVisitaLabel ?? "Sin visitas"}</span>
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
