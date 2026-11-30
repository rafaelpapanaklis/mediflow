"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import {
  EDU_CASO_ESPERA_TAG,
  eduCasosPanelQuery,
  eduHasCasosPanelFilters,
  type EduCasosPanelFilters,
  type EduCasosPanelRow,
} from "@/lib/edu/casos-core";
import type { EduCasoDevolucion } from "@/lib/edu/casos-devueltos-core";
import { EDU_CASE_STATUSES, EDU_CASE_STATUS_LABELS, type EduCaseStatus } from "@/lib/edu/types";
import { EduPersonaLink } from "@/components/edu/persona/persona-link";

/**
 * /instituto/casos — TODOS los casos de la clínica, en una tabla.
 *
 * Los FILTROS viajan en la URL, no en un useState (el patrón de la agenda
 * y de la lista de pacientes): "los de endodoncia atorados en firma" se
 * comparte pegando el enlace, sobrevive a un refresh, y el filtrado ocurre
 * EN LA BASE. Este componente solo escribe la query string y pinta lo que
 * el server ya recortó — no decide ni una fila.
 *
 * ⚠️ Las OPCIONES de los filtros también vienen recortadas del server
 * (la lección del P1-4): un docente recibe solo SUS alumnos vigentes como
 * opciones; un alumno no recibe lista (sus casos ya son suyos) ni filtro
 * de docente. Que un select no aparezca no es un hueco: es el alcance.
 */
export interface EduCasosScreenProps {
  rows: EduCasosPanelRow[];
  truncated: boolean;
  maxRows: number;
  filters: EduCasosPanelFilters;
  /** true = quien mira NO ve la clínica entera (alumno/docente): la
   *  pantalla lo dice para que nadie lea 12 filas como el total. */
  recortado: boolean;
  programas: { id: string; name: string; isActive: boolean }[];
  alumnos: { id: string; matricula: string; name: string }[];
  docentes: { id: string; name: string; isActive: boolean }[];
  /**
   * 🔴 OLA C · H-44 — si los desplegables de filtro se quedaron cortos.
   * Los dos se cortan en {EDU_CLINICA_MAX_ROWS} y no lo decían, mientras la
   * LISTA sí avisa cuando se corta: quien no encontraba a su alumno concluía
   * que no tenía casos.
   */
  alumnosTruncados: boolean;
  docentesTruncados: boolean;
  /** Por id de caso: lo que el docente devolvió y sigue sin reenviarse. Solo
   *  llega lleno para el estudiante; la lista ya viene con esos primero. */
  devueltos?: Record<string, EduCasoDevolucion[]>;
}

const TAG_BY_CASE_STATUS: Record<EduCaseStatus, string> = {
  SCREENING: "edu-tag--info",
  ASSIGNED: "edu-tag--info",
  IN_TREATMENT: "edu-tag--ok",
  ON_HOLD: "edu-tag--warn",
  COMPLETED: "edu-tag--muted",
  TRANSFERRED: "edu-tag--muted",
  ABANDONED: "edu-tag--danger",
};

export function EduCasosScreen({
  rows,
  truncated,
  maxRows,
  filters,
  recortado,
  programas,
  alumnos,
  docentes,
  alumnosTruncados,
  docentesTruncados,
  devueltos = {},
}: EduCasosScreenProps) {
  const router = useRouter();
  const [navigating, startNav] = useTransition();
  // Solo el BUSCADOR tiene estado local (se aplica con Enter o la lupa,
  // como en la lista de pacientes); los demás filtros escriben la URL al
  // cambiar.
  const [q, setQ] = useState(filters.q ?? "");
  /**
   * 🔴 OLA C · H-43 — UN 413 DEL EXPORT NO PUEDE DEJARTE MIRANDO JSON.
   *
   * El botón era un `<a href>` a la API. Cuando el rango no cabe, el
   * endpoint responde JSON con 413 y el navegador NAVEGA a esa ruta: la
   * pantalla desaparece con sus filtros y lo que queda es un blob de texto
   * en la barra de direcciones. El banner promete que «lo dice con el
   * número», y lo decía en un blob.
   *
   * Ahora se pide con fetch: si sale bien, el archivo se descarga igual; si
   * no, el mensaje se lee AQUÍ, con la lista y los filtros intactos.
   */
  const [exportando, setExportando] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  async function exportar(url: string) {
    if (exportando) return;
    setExportando(true);
    setExportError(null);
    try {
      const res = await fetch(url);
      if (!res.ok) {
        let detalle = `El servidor contestó ${res.status}.`;
        try {
          const j = (await res.json()) as { error?: string };
          if (j?.error) detalle = j.error;
        } catch {
          // Un cuerpo que no es JSON no aporta nada legible: se queda el
          // código, que al menos se puede reportar.
        }
        setExportError(detalle);
        return;
      }
      const blob = await res.blob();
      const nombre =
        res.headers.get("content-disposition")?.match(/filename="?([^"]+)"?/)?.[1] ?? "casos.csv";
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = nombre;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(href);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "No se pudo exportar.");
    } finally {
      setExportando(false);
    }
  }

  const hayFiltros = eduHasCasosPanelFilters(filters);

  function irCon(next: EduCasosPanelFilters) {
    const qs = eduCasosPanelQuery(next);
    startNav(() => {
      router.replace(qs ? `/instituto/casos?${qs}` : "/instituto/casos", { scroll: false });
    });
  }

  const exportQs = eduCasosPanelQuery(filters);

  return (
    <>
      <form
        className="edu-toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          irCon({ ...filters, q: q.trim() || null });
        }}
      >
        <div className="edu-field">
          <label className="edu-field__label" htmlFor="edu-casos-q">
            Buscar
          </label>
          <div className="edu-input-wrap">
            <input
              id="edu-casos-q"
              className="edu-input edu-input--sm"
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Paciente, folio o matrícula"
              autoComplete="off"
            />
            <button type="submit" className="edu-reveal" aria-label="Buscar">
              <Search size={17} />
            </button>
          </div>
        </div>

        <div className="edu-field">
          <label className="edu-field__label" htmlFor="edu-casos-estado">
            Estado
          </label>
          <select
            id="edu-casos-estado"
            className="edu-input edu-input--sm"
            value={filters.status ?? ""}
            onChange={(e) =>
              irCon({ ...filters, status: (e.target.value || null) as EduCaseStatus | null })
            }
          >
            <option value="">{filters.incluirCerrados ? "Todos" : "Todos los abiertos"}</option>
            {/* 🔴 OLA C · H-40 — "En valoración" (SCREENING) NO se ofrece.
                Es un estado que el producto no puede producir: las dos
                creaciones de caso escriben ASSIGNED y solo la semilla de
                demo pone SCREENING. El filtro devolvía cero SIEMPRE, y quien
                lo probaba concluía que el filtro estaba roto. El estado
                sigue existiendo en el modelo y esas filas se siguen viendo
                en "Todos"; lo que se quita es la opción que no lleva a
                ningún sitio. */}
            {EDU_CASE_STATUSES.filter((s) => s !== "SCREENING").map((s) => (
              <option key={s} value={s}>
                {EDU_CASE_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </div>

        <div className="edu-field">
          <label className="edu-field__label" htmlFor="edu-casos-esp">
            Especialidad
          </label>
          <select
            id="edu-casos-esp"
            className="edu-input edu-input--sm"
            value={filters.programId ?? ""}
            onChange={(e) => irCon({ ...filters, programId: e.target.value || null })}
          >
            <option value="">Todas</option>
            {programas.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.isActive ? "" : " (inactiva)"}
              </option>
            ))}
          </select>
        </div>

        {alumnos.length > 0 && (
          <div className="edu-field">
            <label className="edu-field__label" htmlFor="edu-casos-alumno">
              Estudiante
            </label>
            <select
              id="edu-casos-alumno"
              className="edu-input edu-input--sm"
              value={filters.studentId ?? ""}
              onChange={(e) => irCon({ ...filters, studentId: e.target.value || null })}
            >
              <option value="">Todos</option>
              {alumnos.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.matricula} · {a.name}
                </option>
              ))}
            </select>
            {alumnosTruncados && (
              <span className="edu-field__hint">
                Se listan los primeros {alumnos.length} por matrícula, no todos. Si no encuentras a
                alguien, acota antes por especialidad.
              </span>
            )}
          </div>
        )}

        {docentes.length > 0 && (
          <div className="edu-field">
            <label className="edu-field__label" htmlFor="edu-casos-docente">
              Docente
            </label>
            <select
              id="edu-casos-docente"
              className="edu-input edu-input--sm"
              value={filters.supervisorUserId ?? ""}
              onChange={(e) => irCon({ ...filters, supervisorUserId: e.target.value || null })}
            >
              <option value="">Todos</option>
              {docentes.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.isActive ? "" : " (baja)"}
                </option>
              ))}
            </select>
            {docentesTruncados && (
              <span className="edu-field__hint">
                Se listan los primeros {docentes.length}, no todos.
              </span>
            )}
          </div>
        )}

        <div className="edu-field">
          <label className="edu-field__label" htmlFor="edu-casos-desde">
            Abiertos del
          </label>
          <input
            id="edu-casos-desde"
            className="edu-input edu-input--sm"
            type="date"
            value={filters.desdeISO ?? ""}
            onChange={(e) => irCon({ ...filters, desdeISO: e.target.value || null })}
          />
        </div>

        <div className="edu-field">
          <label className="edu-field__label" htmlFor="edu-casos-hasta">
            al
          </label>
          <input
            id="edu-casos-hasta"
            className="edu-input edu-input--sm"
            type="date"
            value={filters.hastaISO ?? ""}
            onChange={(e) => irCon({ ...filters, hastaISO: e.target.value || null })}
          />
        </div>

        <div className="edu-field">
          <label className="edu-field__label" htmlFor="edu-casos-cerrados">
            Mostrar
          </label>
          <select
            id="edu-casos-cerrados"
            className="edu-input edu-input--sm"
            value={filters.incluirCerrados ? "1" : ""}
            onChange={(e) => irCon({ ...filters, incluirCerrados: e.target.value === "1" })}
          >
            <option value="">Solo abiertos</option>
            <option value="1">También cerrados</option>
          </select>
        </div>

        {hayFiltros && (
          <button
            type="button"
            className="edu-btn edu-btn--quiet edu-btn--sm"
            onClick={() => {
              setQ("");
              startNav(() => router.replace("/instituto/casos", { scroll: false }));
            }}
          >
            Limpiar
          </button>
        )}
      </form>

      {exportError && (
        <div className="edu-alert" role="alert">
          {exportError}
        </div>
      )}

      <div className="edu-toolbar__foot">
        <span className="edu-count">
          {navigating
            ? "Buscando…"
            : `${rows.length} ${rows.length === 1 ? "caso" : "casos"}${
                truncated ? ` (se muestran los primeros ${maxRows})` : ""
              }${recortado ? " · los que te tocan" : ""}`}
        </span>
        {rows.length > 0 && (
          // Exportar es LEER: mismo endpoint de guard + alcance, MISMOS
          // filtros (la query string es idéntica a la de la pantalla).
          //
          // El botón YA NO SE ESCONDE cuando la lista sale cortada. El
          // export tiene su propio techo, mucho más alto que el de la
          // pantalla (EDU_CASOS_EXPORT_MAX_ROWS), justamente porque
          // llevarse TODO es para lo que existe: quien marca "incluir
          // cerrados" está armando el reporte de una acreditación, no
          // leyendo la lista. Esconderlo dejaba a la escuela sin export en
          // cuanto pasaba de 300 casos.
          <button
            type="button"
            className="edu-btn edu-btn--ghost edu-btn--sm"
            disabled={exportando}
            onClick={() =>
              exportar(`/api/instituto/casos/export${exportQs ? `?${exportQs}` : ""}`)
            }
          >
            {exportando ? "Preparando…" : "Exportar CSV"}
          </button>
        )}
      </div>

      {truncated && (
        <div className="edu-banner edu-banner--warn" role="status">
          <div>
            <p className="edu-banner__title">Se muestran los primeros {maxRows}, no todos.</p>
            <p className="edu-banner__detail">
              Acota por especialidad, estado o fechas para ver el resto en pantalla.{" "}
              <strong>El CSV sí sale completo:</strong> el export tiene su propio techo, mucho más
              alto que el de esta lista, porque llevarse todo es justo para lo que existe. Solo se
              niega si ni siquiera ahí cabe — y entonces lo dice con el número.
            </p>
          </div>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="edu-empty">
          <p className="edu-empty__title">
            {hayFiltros ? "Ningún caso coincide" : "Todavía no hay casos"}
          </p>
          <p className="edu-empty__detail">
            {hayFiltros
              ? "Prueba con menos filtros, o elige «También cerrados» si buscas uno terminado o transferido."
              : "Un caso se abre en la valoración: es lo que le pone estudiante y especialidad a un paciente. En cuanto exista uno que te toque, sale aquí."}
          </p>
        </div>
      ) : (
        <div className="edu-tablewrap">
          {/* `edu-tablewrap` no es decoración: es lo que hace que esta lista se
             mida a SÍ MISMA (`@container`) en vez de a la ventana, y lo que
             hace que se DESPLACE en vez de recortar si algún día no cabe.
             Sin él, la forma renglón de esta tabla no se estrena nunca:
             desde la Ola B su umbral vive en un `@container`, no en un
             `@media`. */}
          <div className="edu-table edu-table--casos">
            <div className="edu-rowhead" aria-hidden="true">
              <span>Paciente</span>
              <span>Estudiante</span>
              <span>Docente</span>
              <span>Especialidad</span>
              <span>Abierto</span>
              <span>Estado</span>
              <span>Esperando</span>
            </div>

            {rows.map((c) => {
              const cerrado = c.espera.kind === "cerrado";
              const cambios = devueltos[c.id] ?? null;
              // Con algo devuelto, «nada pendiente» o «falta mandar el plan»
              // contradirían la marca: lo que toca es corregir. Una firma
              // pendiente o una puerta ya firmada de OTRA cosa sí se dicen.
              const suCorreccion =
                cambios !== null && (c.espera.kind === "nada" || c.espera.kind === "falta");
              return (
                <div key={c.id} className={`edu-row ${cerrado ? "edu-row--off" : ""}`}>
                  <div className="edu-cell edu-cell--l-pri">
                    <span className="edu-cell__label">Paciente</span>
                    <span className="edu-cell__value edu-cell__value--strong">
                      {/* 🔴 H-25 · UN ENLACE QUE LLEVA A UN 404 NO SE PINTA.
                          El alumno que rota conserva sus casos en esta lista
                          —son su historia académica y `eduCaseScopeWhere` los
                          deja a propósito— pero PIERDE el paciente: el caso
                          quedó TRANSFERRED y `eduPatientScopeWhere` lo
                          descarta, también a propósito y documentado. Lo que
                          no estaba decidido es que el nombre siguiera siendo
                          un enlace: se pulsaba y salía un 404, sin decir por
                          qué, sobre las notas que él mismo firmó.

                          Se apaga solo con la vista RECORTADA (alumno y
                          docente). Dirección y caja ven la clínica entera y
                          el enlace les sirve igual.

                          ⚠️ Falso negativo conocido: para un DOCENTE cuyo
                          alumno traspasó el caso a OTRO alumno suyo, el
                          paciente sí sigue en su alcance y aquí pierde el
                          atajo — llega desde Pacientes. Falla del lado
                          cerrado, que es la preferencia escrita del vertical
                          (ver visibility.ts): mejor un atajo de menos que un
                          enlace que miente. */}
                      {recortado && c.status === "TRANSFERRED" ? (
                        <span title="Traspasaste este caso: el paciente ya no está en tu alcance.">
                          {c.patientName}
                        </span>
                      ) : (
                        /* A la pestaña Casos de su ficha: ahí están el detalle
                           del gate y las acciones. */
                        <Link
                          href={cambios?.[0]?.destino.href ?? `/instituto/pacientes/${c.patientId}/casos`}
                          className="edu-link"
                        >
                          {c.patientName}
                        </Link>
                      )}
                    </span>
                    <span className="edu-cell__sub">Folio {c.patientFolio}</span>
                    {cambios && (
                      <span className="edu-tag edu-tag--warn edu-pend-marca">Te pidieron cambios</span>
                    )}
                  </div>

                  <div className="edu-cell edu-cell--l-linea">
                    <span className="edu-cell__label">Estudiante</span>
                    <span className="edu-cell__value">
                      <EduPersonaLink kind="estudiante" id={c.studentId}>
                        {c.studentName}
                      </EduPersonaLink>
                    </span>
                    <span className="edu-cell__sub">{c.studentMatricula}</span>
                  </div>

                  <div className="edu-cell edu-cell--l-oculta">
                    <span className="edu-cell__label">Docente</span>
                    <span className="edu-cell__value">
                      <EduPersonaLink kind="docente" id={c.supervisorUserId}>
                        {c.supervisorName ?? "Sin responsable designado"}
                      </EduPersonaLink>
                    </span>
                  </div>

                  <div className="edu-cell edu-cell--l-linea">
                    <span className="edu-cell__label">Especialidad</span>
                    <span className="edu-cell__value">{c.programName}</span>
                    <span className="edu-cell__sub">
                      {[c.cohortName, `${c.semester}º sem.`].filter(Boolean).join(" · ")}
                    </span>
                  </div>

                  <div className="edu-cell edu-cell--l-oculta">
                    <span className="edu-cell__label">Abierto</span>
                    <span className="edu-cell__value">{c.openedLabel}</span>
                    {c.closedLabel && <span className="edu-cell__sub">cerró {c.closedLabel}</span>}
                  </div>

                  <div className="edu-cell edu-cell--l-etq">
                    <span className="edu-cell__label">Estado</span>
                    <span className={`edu-tag ${TAG_BY_CASE_STATUS[c.status]}`}>
                      {c.statusLabel}
                    </span>
                  </div>

                  <div className="edu-cell edu-cell--l-linea edu-casos-espera">
                    <span className="edu-cell__label">Esperando</span>
                    {cerrado ? (
                      <span className="edu-cell__value">—</span>
                    ) : suCorreccion ? (
                      <span className="edu-cell__value">Tu corrección</span>
                    ) : (
                      <span className={`edu-tag ${EDU_CASO_ESPERA_TAG[c.espera.kind]}`}>
                        {c.espera.label}
                      </span>
                    )}
                    {/* 🔴 OLA C · H-41 — la ruta de urgencia deja rastro.
                        Marcar «es urgencia y ya procedí» salta la firma
                        previa, y no había una sola pantalla donde contar
                        cuántas veces pasó. Va también en el CSV. */}
                    {c.urgencias > 0 && (
                      <span className="edu-cell__sub">
                        {c.urgencias} {c.urgencias === 1 ? "firma pedida" : "firmas pedidas"} por
                        urgencia
                      </span>
                    )}
                  </div>

                  {cambios && (
                    <div className="edu-cell edu-cell--wide edu-pend-devs">
                      {cambios.map((d) => (
                        <div key={d.id} className="edu-pend-dev">
                          <p className="edu-pend-dev__titulo">
                            <strong>{d.titulo}</strong> · {d.quien}
                          </p>
                          {d.comentario && <p className="edu-pend-dev__nota">“{d.comentario}”</p>}
                          <div className="edu-actions">
                            <Link href={d.destino.href} className="edu-btn edu-btn--quiet edu-btn--sm">
                              {d.destino.label}
                            </Link>
                            {d.caso && (
                              <Link href={d.caso.href} className="edu-btn edu-btn--quiet edu-btn--sm">
                                {d.caso.label}
                              </Link>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}
