"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { EduPersonaLink } from "@/components/edu/persona/persona-link";
import {
  EDU_ATRASO_DESCRIPTIONS,
  EDU_ATRASO_LABELS,
  EDU_GENERACION_TODAS,
  eduScoreLabel,
  type EduAtrasoEstado,
  type EduEvaluacionRow,
  type EduGeneracionModo,
} from "@/lib/edu/evaluacion-core";
import {
  EDU_STUDENT_STATUSES,
  EDU_STUDENT_STATUS_LABELS,
  type EduStudentStatus,
} from "@/lib/edu/types";

/**
 * /instituto/evaluacion — QUIÉN VA ATRASADO, Y POR QUÉ.
 *
 * ═══════════════════════════════════════════════════════════════════════
 * 🔴 UN SEMÁFORO ROJO SIN EXPLICACIÓN NO SIRVE PARA HABLAR CON NADIE.
 *
 * Cada fila trae, además del color, la frase que lo justifica: cuánto del
 * ciclo ha transcurrido, cuántos requisitos se esperaban a esta altura,
 * cuántos lleva y cuáles son los que más le faltan. Es lo que la dirección
 * va a leer EN VOZ ALTA delante del alumno, así que se calcula en el
 * servidor y se pinta tal cual — la pantalla no inventa una segunda
 * versión del motivo.
 *
 * La lista se ordena de peor a mejor: existe para encontrar a quien hay
 * que llamar, no para leerla entera.
 *
 * ⚠️ El ALUMNO abre esta misma pantalla y ve UNA fila, la suya. No hay una
 * versión para él: lo recorta el alcance, igual que la bandeja de
 * autorizaciones. Lo único que cambia es el texto de arriba.
 * ═══════════════════════════════════════════════════════════════════════
 */
export interface EduEvaluacionScreenProps {
  rows: EduEvaluacionRow[];
  truncated: boolean;
  maxRows: number;
  /**
   * QUÉ GENERACIÓN se está mirando, y quién lo decidió (P2-6).
   *
   * 🔴 Se pinta SIEMPRE que el servidor haya decidido por omisión. Una
   * pantalla que enseña 60 de 120 estudiantes sin decir que está filtrada
   * es la misma clase de mentira que la lista que corta en 200 y calla: la
   * dirección contaría los atrasados de una generación creyendo que son
   * los de la escuela.
   */
  generacion: { modo: EduGeneracionModo; name: string | null };
  filters: {
    programId: string | null;
    cohortId: string | null;
    todasLasGeneraciones: boolean;
    status: EduStudentStatus | null;
    semaforo: string | null;
  };
  programs: { id: string; name: string }[];
  cohorts: { id: string; name: string; programId: string; programName: string }[];
  /** true = quien mira es un alumno viendo lo suyo. Cambia el copy. */
  esAlumno: boolean;
  canManagePlan: boolean;
}

const TAG_BY_ESTADO: Record<EduAtrasoEstado, string> = {
  AL_DIA: "edu-tag--ok",
  VIGILAR: "edu-tag--warn",
  ATRASADO: "edu-tag--danger",
};

export function EduEvaluacionScreen({
  rows,
  truncated,
  maxRows,
  generacion,
  filters,
  programs,
  cohorts,
  esAlumno,
  canManagePlan,
}: EduEvaluacionScreenProps) {
  const router = useRouter();
  const [navigating, startNav] = useTransition();

  // 🔴 OLA C · H-83 — EL DEFAULT DE GENERACIÓN TAMBIÉN ES UN FILTRO.
  //
  // Con la lista vacía y `hayFiltros` en false se pintaba «Todavía no hay
  // estudiantes que medir» —el vacío de una escuela recién montada— y se
  // volvía ANTES de pintar el aviso de generación y el enlace «mira todas
  // las generaciones». Con 120 alumnos activos y una generación recién
  // capturada todavía vacía, la dirección leía un mensaje falso y no tenía
  // NINGÚN control en pantalla para salir: la única salida era teclear
  // `?generacion=todas` a mano.
  //
  // El servidor filtra por la generación vigente aunque nadie la haya
  // elegido, así que eso ES un filtro puesto y aquí se cuenta como tal.
  const hayFiltros = Boolean(
    filters.programId ||
      filters.cohortId ||
      filters.todasLasGeneraciones ||
      filters.status ||
      filters.semaforo,
  ) || generacion.modo === "vigente" || generacion.modo === "elegida";

  type EduEvalParam = "especialidad" | "generacion" | "estado" | "semaforo";

  /**
   * La URL con los filtros de ahora MÁS el cambio.
   *
   * 🔴 Es una función aparte y no código dentro de `aplicar` porque los
   * avisos de generación ofrecen el mismo salto como ENLACE de verdad
   * (`<Link>`): así "todas las generaciones" se puede abrir en otra
   * pestaña, copiar y mandar. Un `<button onClick>` que navega no se puede
   * hacer ninguna de las tres cosas, y esta es justo la vista que alguien
   * manda por correo para una acreditación.
   */
  function urlCon(next: Partial<Record<EduEvalParam, string>>): string {
    const actual: Record<string, string> = {};
    if (filters.programId) actual.especialidad = filters.programId;
    // "" = la vigente (el parámetro se cae de la URL); EDU_GENERACION_TODAS
    // = la escuela entera; cualquier otra cosa = ese cohort.
    if (filters.todasLasGeneraciones) actual.generacion = EDU_GENERACION_TODAS;
    else if (filters.cohortId) actual.generacion = filters.cohortId;
    if (filters.status) actual.estado = filters.status;
    if (filters.semaforo) actual.semaforo = filters.semaforo;

    const params = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...actual, ...next })) {
      if (v) params.set(k, v);
    }
    const qs = params.toString();
    return qs ? `/instituto/evaluacion?${qs}` : "/instituto/evaluacion";
  }

  function aplicar(next: Partial<Record<EduEvalParam, string>>) {
    const url = urlCon(next);
    startNav(() => {
      router.replace(url, { scroll: false });
    });
  }

  const generacionesVisibles = filters.programId
    ? cohorts.filter((c) => c.programId === filters.programId)
    : cohorts;

  // 🔴 OLA C · H-88 — LOS KPI CUENTAN A LOS ACTIVOS.
  //
  // Una baja definitiva y un egresado siguen en su generación, así que se
  // les mide igual y salen en rojo: «Atrasados: 7» cuando los atrasados que
  // se pueden llamar por teléfono son 4. Un KPI existe para decidir a quién
  // llamar. Las filas NO se esconden —el semáforo de un egresado es su
  // historia y la lista lo sigue enseñando con su estado—, lo que cambia es
  // el número de arriba, que ahora dice sobre quiénes está contando.
  const medibles = rows.filter((r) => r.status === "ACTIVE");
  const noMedibles = rows.length - medibles.length;
  const cuenta = {
    atrasados: medibles.filter((r) => r.estado === "ATRASADO").length,
    vigilar: medibles.filter((r) => r.estado === "VIGILAR").length,
    alDia: medibles.filter((r) => r.estado === "AL_DIA").length,
    sinCalcular: medibles.filter((r) => r.estado === null).length,
  };

  /**
   * Diseño A · cada contador es además el ATAJO a su filtro: tocarlo deja en
   * la lista solo a los que van así, y volver a tocarlo lo quita. Es el
   * mismo filtro «Cómo va» de la barra (mismo parámetro, misma URL), no uno
   * nuevo. «Fuera de la cuenta» no filtra: no es un semáforo.
   */
  function kpi(valor: string, rotulo: string, n: number, tono: string, nota: string | null) {
    const puesto = filters.semaforo === valor;
    return (
      <button
        type="button"
        className={`edu-kpi edu-ev-kpi ${tono}`}
        aria-pressed={puesto}
        onClick={() => aplicar({ semaforo: puesto ? "" : valor })}
      >
        <span className="edu-kpi__label">{rotulo}</span>
        <span className="edu-kpi__value">{n}</span>
        {nota && <span className="edu-kpi__note">{nota}</span>}
      </button>
    );
  }

  if (rows.length === 0 && !hayFiltros) {
    return (
      <div className="edu-empty">
        <p className="edu-empty__title">
          {esAlumno ? "Todavía no hay nada que medirte" : "Todavía no hay estudiantes que medir"}
        </p>
        <p className="edu-empty__detail">
          {esAlumno
            ? "Cuando la dirección capture los requisitos de tu especialidad, aquí verás cuántos llevas y cuántos te faltan."
            : canManagePlan
              ? "Da de alta estudiantes en Estudiantes y captura los requisitos de cada especialidad en Requisitos. El avance se cuenta solo: no hay nada que teclear."
              : "Todavía no tienes estudiantes asignados. Cuando la dirección te asigne un grupo, aparecerá aquí."}
        </p>
      </div>
    );
  }

  return (
    <>
      {!esAlumno && rows.length > 0 && (
        <div className="edu-kpis edu-ev-kpis">
          {kpi("ATRASADO", "Atrasados", cuenta.atrasados, "edu-ev-kpi--danger", "Van muy por debajo de lo esperado.")}
          {kpi("VIGILAR", "Vigilar", cuenta.vigilar, "edu-ev-kpi--warn", "Alcanzan si no se descuidan.")}
          {kpi("AL_DIA", "Al día", cuenta.alDia, "edu-ev-kpi--ok", null)}
          {cuenta.sinCalcular > 0 &&
            kpi(
              "SIN_CALCULAR",
              "Sin calcular",
              cuenta.sinCalcular,
              "edu-ev-kpi--muted",
              "A su generación le faltan fechas. Captúralas en Especialidades y generaciones.",
            )}
          {noMedibles > 0 && (
            <div className="edu-kpi edu-ev-kpi edu-ev-kpi--muted">
              <span className="edu-kpi__label">Fuera de la cuenta</span>
              <span className="edu-kpi__value">{noMedibles}</span>
              <span className="edu-kpi__note">
                Bajas y egresados. Siguen en la lista con su estado, pero no se cuentan arriba: a
                quien ya no está no se le puede llamar.
              </span>
            </div>
          )}
        </div>
      )}

      {!esAlumno && (
        <form className="edu-toolbar" onSubmit={(e) => e.preventDefault()}>
          <div className="edu-field">
            <label className="edu-field__label" htmlFor="edu-ev-esp">
              Especialidad
            </label>
            <select
              id="edu-ev-esp"
              className="edu-input edu-input--sm"
              value={filters.programId ?? ""}
              onChange={(e) => aplicar({ especialidad: e.target.value, generacion: "" })}
            >
              <option value="">Todas</option>
              {programs.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="edu-field">
            <label className="edu-field__label" htmlFor="edu-ev-gen">
              Generación
            </label>
            <select
              id="edu-ev-gen"
              className="edu-input edu-input--sm"
              value={filters.todasLasGeneraciones ? EDU_GENERACION_TODAS : (filters.cohortId ?? "")}
              onChange={(e) => aplicar({ generacion: e.target.value })}
            >
              {/* La opción vacía es el DEFAULT, y se llama por su nombre.
                  Decía "Todas" y era mentira desde que el servidor filtra
                  por la vigente: el selector habría contradicho a la
                  pantalla. */}
              <option value="">
                {generacion.name ? `Vigente (${generacion.name})` : "La vigente"}
              </option>
              {generacionesVisibles.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {c.programName}
                </option>
              ))}
              <option value={EDU_GENERACION_TODAS}>Todas las generaciones</option>
            </select>
          </div>

          <div className="edu-field">
            <label className="edu-field__label" htmlFor="edu-ev-sem">
              Cómo va
            </label>
            <select
              id="edu-ev-sem"
              className="edu-input edu-input--sm"
              value={filters.semaforo ?? ""}
              onChange={(e) => aplicar({ semaforo: e.target.value })}
            >
              <option value="">Todos</option>
              <option value="ATRASADO">Atrasado</option>
              <option value="VIGILAR">Vigilar</option>
              <option value="AL_DIA">Al día</option>
              <option value="SIN_CALCULAR">Sin calcular</option>
            </select>
          </div>

          <div className="edu-field">
            <label className="edu-field__label" htmlFor="edu-ev-est">
              Estado del estudiante
            </label>
            <select
              id="edu-ev-est"
              className="edu-input edu-input--sm"
              value={filters.status ?? ""}
              onChange={(e) => aplicar({ estado: e.target.value })}
            >
              <option value="">Todos</option>
              {EDU_STUDENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {EDU_STUDENT_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </div>

          {hayFiltros && (
            <button
              type="button"
              className="edu-btn edu-btn--quiet edu-btn--sm"
              onClick={() =>
                startNav(() => router.replace("/instituto/evaluacion", { scroll: false }))
              }
            >
              Limpiar
            </button>
          )}
        </form>
      )}

      {generacion.modo === "vigente" && generacion.name && (
        <div className="edu-banner" role="status">
          <div>
            <p className="edu-banner__title">
              Estás viendo la generación {generacion.name}, la vigente.
            </p>
            <p className="edu-banner__detail">
              El avance no se guarda: se cuenta al abrir esta pantalla, leyendo los casos, las
              citas terminadas y las calificaciones de cada estudiante. Por eso arranca en la
              generación vigente y no en el padrón entero. Elige otra en el selector, o{" "}
              <Link className="edu-link" href={urlCon({ generacion: EDU_GENERACION_TODAS })}>
                mira todas las generaciones
              </Link>{" "}
              — tarda más, y es la vista que se exporta para una acreditación.
            </p>
          </div>
        </div>
      )}

      {generacion.modo === "todas" && (
        <div className="edu-banner" role="status">
          <div>
            <p className="edu-banner__title">Todas las generaciones, incluidas las cerradas.</p>
            <p className="edu-banner__detail">
              Es la vista completa y la más lenta: cada estudiante se cuenta con toda su
              historia. Vuelve a{" "}
              <Link className="edu-link" href={urlCon({ generacion: "" })}>
                la generación vigente
              </Link>{" "}
              cuando termines.
            </p>
          </div>
        </div>
      )}

      <div className="edu-toolbar__foot">
        <span className="edu-count">
          {navigating
            ? "Calculando…"
            : `${rows.length} ${rows.length === 1 ? "estudiante" : "estudiantes"}${
                truncated ? ` (se muestran los primeros ${maxRows})` : ""
              }${generacion.name ? ` · generación ${generacion.name}` : ""}`}
        </span>
      </div>
      {/* 🔴 OLA C · H-87 — EL FILTRO «CÓMO VA» SE APLICA DESPUÉS DEL TOPE.
          El corte de {maxRows} se hace por matrícula y semestre, que no
          tienen nada que ver con el semáforo: filtrar "Atrasado" descarta
          alumnos ANTES de mirar cómo van, y los atrasados de las últimas
          matrículas no salen. No se puede arreglar en la consulta —el
          semáforo se calcula con los casos, las citas y los requisitos de
          cada uno—, así que se DICE, que es lo que el contador de arriba no
          conseguía decir. */}
      {truncated && filters.semaforo && !navigating && (
        <p className="edu-note">
          Ojo: el semáforo se calcula DESPUÉS de cortar en {maxRows} estudiantes, así que estos son
          los que están así <strong>entre los primeros {maxRows}</strong>, no todos. Acota por
          especialidad o por generación para que quepan todos y el número sea el de verdad.
        </p>
      )}

      {rows.length === 0 ? (
        <div className="edu-empty">
          <p className="edu-empty__title">Ningún estudiante coincide</p>
          <p className="edu-empty__detail">
            {generacion.modo === "vigente"
              ? `Prueba con menos filtros, o con otra generación: estás viendo la ${generacion.name}.`
              : "Prueba con menos filtros."}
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
          <div className="edu-table edu-table--evaluacion">
            <div className="edu-rowhead" aria-hidden="true">
              <span>Estudiante</span>
              <span>Especialidad</span>
              <span>Cómo va</span>
              <span>Avance</span>
              <span className="edu-rowhead__num">Horas</span>
              <span className="edu-rowhead__num">Promedio</span>
              <span />
            </div>

            {rows.map((r) => (
              <div key={r.studentId} className="edu-row">
                <div className="edu-cell edu-cell--l-pri">
                  <span className="edu-cell__label">Estudiante</span>
                  <span className="edu-cell__value edu-cell__value--strong">
                    <EduPersonaLink kind="estudiante" id={r.studentId}>
                      {r.studentName}
                    </EduPersonaLink>
                  </span>
                  <span className="edu-cell__sub">
                    {r.matricula} · {r.semester}º semestre ·{" "}
                    {EDU_STUDENT_STATUS_LABELS[r.status as EduStudentStatus] ?? r.status}
                  </span>
                </div>

                <div className="edu-cell edu-cell--l-oculta">
                  <span className="edu-cell__label">Especialidad</span>
                  <span className="edu-cell__value">{r.programName}</span>
                  <span className="edu-cell__sub">{r.cohortName}</span>
                </div>

                <div className="edu-cell edu-cell--l-etq">
                  <span className="edu-cell__label">Cómo va</span>
                  {r.estado ? (
                    <span
                      className={`edu-tag ${TAG_BY_ESTADO[r.estado]}`}
                      title={EDU_ATRASO_DESCRIPTIONS[r.estado]}
                    >
                      {EDU_ATRASO_LABELS[r.estado]}
                    </span>
                  ) : (
                    <span className="edu-tag edu-tag--muted">Sin calcular</span>
                  )}
                </div>

                <div className="edu-cell edu-cell--l-linea edu-ev-avance">
                  <span className="edu-cell__label">Avance</span>
                  <span className="edu-ev-avance__fila">
                    <span className="edu-progreso edu-ev-avance__barra" role="presentation">
                      <span
                        className="edu-progreso__bar"
                        style={{
                          width: `${r.totales > 0 ? Math.min(100, (r.hechos / r.totales) * 100) : 0}%`,
                        }}
                      />
                      {r.fraccion !== null && r.totales > 0 && r.esperados > 0 && (
                        // La marca de lo ESPERADO a esta altura del ciclo: la
                        // misma que lleva cada requisito en la bitácora.
                        <span
                          className="edu-progreso__meta"
                          style={{ left: `${Math.min(100, (r.esperados / r.totales) * 100)}%` }}
                          aria-hidden="true"
                        />
                      )}
                    </span>
                    <span className="edu-cell__value edu-ev-avance__n">
                      {r.hechos} de {r.totales}
                    </span>
                  </span>
                  {r.fraccion !== null && (
                    <span className="edu-cell__sub">
                      se esperan {eduScoreLabel(Math.round(r.esperados * 100))} · {Math.round(r.fraccion * 100)} % del ciclo
                    </span>
                  )}
                </div>

                <div className="edu-cell edu-cell--num">
                  <span className="edu-cell__label">Horas clínicas</span>
                  <span className="edu-cell__value">{r.hoursLabel}</span>
                </div>

                <div className="edu-cell edu-cell--num">
                  <span className="edu-cell__label">Promedio</span>
                  <span className="edu-cell__value">
                    {r.averageLabel ? `${r.averageLabel} / ${r.averageScaleMax}` : "—"}
                  </span>
                  <span className="edu-cell__sub">
                    {r.gradesCount === 0
                      ? "sin calificaciones"
                      : `${r.gradesCount} ${r.gradesCount === 1 ? "caso calificado" : "casos calificados"}`}
                  </span>
                </div>

                {/* 🔴 EL PORQUÉ, en la misma tarjeta y siempre visible. Un
                    tooltip o un "ver detalle" lo dejaría sin leer justo
                    cuando hace falta: al hablar con el alumno. */}
                <div className="edu-cell edu-cell--wide edu-ev-porque">
                  <p className="edu-motivo">{r.motivo}</p>
                </div>

                <div className="edu-cell__actions">
                  <Link
                    href={`/instituto/evaluacion/${r.studentId}`}
                    className="edu-btn edu-btn--quiet edu-btn--sm"
                  >
                    Ver bitácora
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
