"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  EDU_REPGEN_EXPORT_PATH,
  EDU_REPGEN_PATH,
  eduRepGenColumnaNota,
  eduRepGenSemaforoTexto,
  type EduRepGenEncabezado,
  type EduRepGenFila,
  type EduRepGenGeneracion,
  type EduRepGenReporte,
  type EduRepGenTipo,
} from "@/lib/edu/reporte-generacion-core";
import { eduHoursLabel } from "@/lib/edu/evaluacion-core";

/**
 * /instituto/evaluacion/generacion — el reporte para acreditación.
 *
 * UNA tabla. En computadora, ancha, con la columna del estudiante y los
 * títulos fijos; en el teléfono la MISMA tabla se vuelve una tarjeta por
 * estudiante (reporte-generacion.css, por el ancho de su caja); en papel,
 * carta horizontal con los títulos repetidos en cada hoja.
 *
 * La pantalla no calcula nada: pinta lo que armó el servidor.
 */
export interface EduReporteGeneracionScreenProps {
  generaciones: EduRepGenGeneracion[];
  seleccion: EduRepGenGeneracion | null;
  encabezado: EduRepGenEncabezado | null;
  reporte: EduRepGenReporte | null;
}

/**
 * 🔴 El tamaño del papel va AQUÍ y no en la hoja de estilos: un `@page` en un
 * CSS importado se queda cargado en todo el panel, y los recibos y las
 * recetas empezarían a salir acostados. Este se va con la pantalla.
 */
const PAPEL = "@page { size: letter landscape; margin: 10mm; }";

const TAG_BY_ESTADO = {
  AL_DIA: "edu-tag--ok",
  VIGILAR: "edu-tag--warn",
  ATRASADO: "edu-tag--danger",
} as const;

function plural(n: number, uno: string, varios: string): string {
  return `${n} ${n === 1 ? uno : varios}`;
}

function Tipos({ tipos }: { tipos: EduRepGenTipo[] }) {
  if (tipos.length === 0) return <span className="edu-repgen-sub">—</span>;
  return (
    <ul className="edu-repgen-tipos">
      {tipos.map((t) => (
        <li key={t.key}>
          <span>{t.name}</span> <b>{t.n}</b>
        </li>
      ))}
    </ul>
  );
}

export function EduReporteGeneracionScreen({
  generaciones,
  seleccion,
  encabezado,
  reporte,
}: EduReporteGeneracionScreenProps) {
  const router = useRouter();
  const [navegando, startNav] = useTransition();

  const especialidades = generaciones.filter(
    (g, i) => generaciones.findIndex((o) => o.programId === g.programId) === i,
  );
  const suyas = generaciones.filter((g) => g.programId === seleccion?.programId);
  const hayTabla = Boolean(reporte && reporte.filas.length > 0 && encabezado);

  const volver = seleccion
    ? `/instituto/evaluacion?especialidad=${seleccion.programId}&generacion=${seleccion.id}`
    : "/instituto/evaluacion";

  function ir(query: string) {
    startNav(() => router.replace(`${EDU_REPGEN_PATH}?${query}`, { scroll: false }));
  }

  return (
    <div className="edu-page edu-page--ancha edu-repgen">
      <style>{PAPEL}</style>

      <div className="edu-repgen-volver">
        <Link className="edu-btn edu-btn--quiet edu-btn--sm" href={volver}>
          Volver a Evaluación
        </Link>
      </div>

      <header className="edu-pagehead edu-repgen-noprint">
        <div>
          <h1 className="edu-page__title">Reporte por generación</h1>
          <p className="edu-page__lead">
            Cada estudiante de una generación contra el plan de su especialidad: requisitos, horas
            de clínica, casos y promedio.
          </p>
        </div>
        {hayTabla && seleccion && (
          <div className="edu-pagehead__actions">
            <button type="button" className="edu-btn edu-btn--ghost" onClick={() => window.print()}>
              Imprimir
            </button>
            {navegando ? (
              <button type="button" className="edu-btn edu-btn--primary" disabled>
                Descargar para Excel
              </button>
            ) : (
              <a
                className="edu-btn edu-btn--primary"
                href={`${EDU_REPGEN_EXPORT_PATH}?generacion=${seleccion.id}`}
              >
                Descargar para Excel
              </a>
            )}
          </div>
        )}
      </header>

      {generaciones.length > 0 && (
        <form className="edu-toolbar edu-repgen-noprint" onSubmit={(e) => e.preventDefault()}>
          <div className="edu-field">
            <label className="edu-field__label" htmlFor="edu-repgen-esp">
              Especialidad
            </label>
            <select
              id="edu-repgen-esp"
              className="edu-input edu-input--sm"
              value={seleccion?.programId ?? ""}
              onChange={(e) => ir(`especialidad=${e.target.value}`)}
            >
              {!seleccion && <option value="">Elige una especialidad</option>}
              {especialidades.map((g) => (
                <option key={g.programId} value={g.programId}>
                  {g.programName}
                </option>
              ))}
            </select>
          </div>
          <div className="edu-field">
            <label className="edu-field__label" htmlFor="edu-repgen-gen">
              Generación
            </label>
            <select
              id="edu-repgen-gen"
              className="edu-input edu-input--sm"
              value={seleccion?.id ?? ""}
              disabled={!seleccion}
              onChange={(e) => ir(`generacion=${e.target.value}`)}
            >
              {!seleccion && <option value="">—</option>}
              {suyas.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </div>
        </form>
      )}

      {generaciones.length === 0 ? (
        <div className="edu-empty">
          <p className="edu-empty__title">Todavía no hay generaciones</p>
          <p className="edu-empty__detail">
            Captúralas en Especialidades y generaciones y aquí aparece su reporte.
          </p>
        </div>
      ) : !seleccion || !reporte || !encabezado ? (
        <div className="edu-empty">
          <p className="edu-empty__title">No encontramos esa generación</p>
          <p className="edu-empty__detail">Elige la especialidad para ver su reporte.</p>
        </div>
      ) : reporte.filas.length === 0 ? (
        <div className="edu-empty">
          <p className="edu-empty__title">Esta generación no tiene estudiantes</p>
          <p className="edu-empty__detail">Elige otra generación o inscribe estudiantes en ella.</p>
        </div>
      ) : (
        <>
          <div className="edu-toolbar__foot edu-repgen-noprint">
            <span className="edu-count" role="status">
              {navegando
                ? "Calculando…"
                : `${plural(reporte.filas.length, "estudiante", "estudiantes")} · ${plural(
                    reporte.columnas.length,
                    "requisito",
                    "requisitos",
                  )} · datos al ${encabezado.fecha}`}
            </span>
          </div>

          {reporte.columnas.length === 0 && (
            <div className="edu-banner edu-banner--warn edu-repgen-noprint" role="status">
              <div>
                <p className="edu-banner__title">Esta especialidad no tiene requisitos capturados</p>
                <p className="edu-banner__detail">
                  La tabla enseña horas, casos y promedio. Captura el plan en Requisitos para ver
                  quién cumplió.
                </p>
              </div>
            </div>
          )}

          <Tabla encabezado={encabezado} reporte={reporte} />

          <Notas reporte={reporte} />

          <div className="edu-repgen-firma">
            <div className="edu-repgen-firma__linea" />
            <p>{encabezado.expidio}</p>
            <p>Nombre y firma de quien expide</p>
          </div>
        </>
      )}
    </div>
  );
}

function Tabla({
  encabezado,
  reporte,
}: {
  encabezado: EduRepGenEncabezado;
  reporte: EduRepGenReporte;
}) {
  const { columnas, filas, totales } = reporte;
  const anchoTotal = columnas.length + 6;

  return (
    <div className="edu-repgen-caja">
      <div
        className="edu-repgen-marco"
        role="region"
        aria-label="Tabla del reporte por generación"
        tabIndex={0}
      >
        <table
          className={`edu-repgen-tabla${columnas.length > 8 ? " edu-repgen-tabla--densa" : ""}`}
        >
          <thead>
            {/* Solo en papel, y en CADA hoja: una hoja suelta se identifica. */}
            <tr className="edu-repgen-membrete">
              <th colSpan={anchoTotal}>
                <span className="edu-repgen-membrete__escuela">{encabezado.escuela}</span>
                <span className="edu-repgen-membrete__titulo">Reporte por generación</span>
                <span className="edu-repgen-membrete__datos">
                  Especialidad: <b>{encabezado.especialidad}</b> · Generación:{" "}
                  <b>{encabezado.generacion}</b>
                  {encabezado.periodo ? ` (${encabezado.periodo})` : ""} · Fecha:{" "}
                  <b>{encabezado.fecha}</b>
                </span>
              </th>
            </tr>
            <tr>
              <th scope="col" className="edu-repgen-quien">
                Estudiante
              </th>
              {columnas.map((c) => (
                <th key={c.requirementId} scope="col" className="edu-repgen-col">
                  <span className="edu-repgen-th">{c.name}</span>
                  <span className="edu-repgen-thnota">{eduRepGenColumnaNota(c)}</span>
                </th>
              ))}
              <th scope="col" className="edu-repgen-num">
                Horas de clínica
              </th>
              <th scope="col" className="edu-repgen-num">
                Casos terminados
              </th>
              <th scope="col" className="edu-repgen-coltipos">
                Terminados por tipo
              </th>
              <th scope="col" className="edu-repgen-num">
                Promedio
              </th>
              <th scope="col">Semáforo</th>
            </tr>
          </thead>
          <tbody>
            {filas.map((f) => (
              <Fila key={f.studentId} fila={f} columnas={columnas} />
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" className="edu-repgen-quien">
                <span className="edu-repgen-nombre">Totales de la generación</span>
                <span className="edu-repgen-sub">
                  {plural(totales.estudiantes, "estudiante", "estudiantes")}
                </span>
              </th>
              {columnas.map((c, i) => (
                <td key={c.requirementId} className="edu-repgen-req">
                  <span className="edu-repgen-rotulo">{c.name}</span>
                  <span className="edu-repgen-valor">
                    <b>
                      {totales.requisitos[i].cumplieron} de {totales.estudiantes}
                    </b>
                    <span className="edu-repgen-sub">cumplieron</span>
                  </span>
                </td>
              ))}
              <td className="edu-repgen-num">
                <span className="edu-repgen-rotulo">Horas de clínica</span>
                <span className="edu-repgen-valor">
                  <b>{totales.horasLabel}</b>
                  <span className="edu-repgen-sub">
                    {totales.horasPorEstudianteLabel} por estudiante
                  </span>
                </span>
              </td>
              <td className="edu-repgen-num">
                <span className="edu-repgen-rotulo">Casos terminados</span>
                <span className="edu-repgen-valor">
                  <b>{totales.casosTerminados}</b>
                </span>
              </td>
              <td className="edu-repgen-coltipos">
                <span className="edu-repgen-rotulo">Terminados por tipo</span>
                <Tipos tipos={totales.porTipo} />
              </td>
              <td className="edu-repgen-num">
                <span className="edu-repgen-rotulo">Promedio general</span>
                <span className="edu-repgen-valor">
                  <b>
                    {totales.averageLabel
                      ? `${totales.averageLabel} / ${totales.averageScaleMax}`
                      : "—"}
                  </b>
                  <span className="edu-repgen-sub">
                    {plural(totales.gradesCount, "calificación", "calificaciones")}
                  </span>
                </span>
              </td>
              <td className="edu-repgen-semaforo">
                <span className="edu-repgen-rotulo">Semáforo (activos)</span>
                <ul className="edu-repgen-tipos">
                  {eduRepGenSemaforoTexto(totales.semaforo).map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

function Fila({
  fila: f,
  columnas,
}: {
  fila: EduRepGenFila;
  columnas: EduRepGenReporte["columnas"];
}) {
  return (
    <tr>
      <th scope="row" className="edu-repgen-quien">
        <Link className="edu-repgen-nombre" href={`/instituto/evaluacion/${f.studentId}`}>
          {f.studentName}
        </Link>
        <span className="edu-repgen-sub">
          {f.matricula} · {f.semester}º semestre
        </span>
        {f.status !== "ACTIVE" && (
          <span className="edu-repgen-sub">
            <span className="edu-tag edu-tag--muted">{f.statusLabel}</span>
            {!f.cuentaEnTotales && " no cuenta en los totales"}
          </span>
        )}
      </th>
      {columnas.map((c, i) => {
        const r = f.requisitos[i];
        return (
          <td key={c.requirementId} className="edu-repgen-req">
            <span className="edu-repgen-rotulo">{c.name}</span>
            <span className="edu-repgen-valor">
              <b>
                {r.done} de {r.required}
              </b>
              <span className={r.met ? "edu-repgen-ok" : "edu-repgen-sub"}>
                {r.met ? "Cumplido" : r.missing === 1 ? "Falta 1" : `Faltan ${r.missing}`}
              </span>
            </span>
          </td>
        );
      })}
      <td className="edu-repgen-num">
        <span className="edu-repgen-rotulo">Horas de clínica</span>
        <span className="edu-repgen-valor">
          <b>{f.horasLabel}</b>
          {f.minutosEstimados > 0 && (
            <span className="edu-repgen-sub">{eduHoursLabel(f.minutosEstimados)} estimadas</span>
          )}
        </span>
      </td>
      <td className="edu-repgen-num">
        <span className="edu-repgen-rotulo">Casos terminados</span>
        <span className="edu-repgen-valor">
          <b>{f.casosTerminados}</b>
        </span>
      </td>
      <td className="edu-repgen-coltipos">
        <span className="edu-repgen-rotulo">Terminados por tipo</span>
        <Tipos tipos={f.porTipo} />
      </td>
      <td className="edu-repgen-num">
        <span className="edu-repgen-rotulo">Promedio</span>
        <span className="edu-repgen-valor">
          <b>{f.averageLabel ? `${f.averageLabel} / ${f.averageScaleMax}` : "—"}</b>
          <span className="edu-repgen-sub">
            {f.gradesCount === 0
              ? "sin calificaciones"
              : plural(f.gradesCount, "caso calificado", "casos calificados")}
          </span>
          {f.gradesIgnored > 0 && (
            <span className="edu-repgen-sub">{f.gradesIgnored} en otra escala, fuera</span>
          )}
        </span>
      </td>
      <td className="edu-repgen-semaforo">
        <span className="edu-repgen-rotulo">Semáforo</span>
        <span
          className={`edu-tag ${f.estado ? TAG_BY_ESTADO[f.estado] : "edu-tag--muted"}`}
          title={f.motivo}
        >
          {f.estadoLabel}
        </span>
      </td>
    </tr>
  );
}

/** Cómo se leen los números. Va también en el papel: es parte del documento. */
function Notas({ reporte }: { reporte: EduRepGenReporte }) {
  const t = reporte.totales;
  return (
    <ul className="edu-repgen-notas">
      <li>
        Requisitos, horas, promedio y semáforo son los mismos de Evaluación y de la bitácora de cada
        estudiante.
      </li>
      <li>
        Las horas salen de las citas terminadas.
        {t.minutosEstimados > 0
          ? ` De las ${t.horasLabel} del total, ${eduHoursLabel(t.minutosEstimados)} se estimaron con la duración agendada por falta de registro de inicio o fin.`
          : ""}
      </li>
      <li>
        Los totales cuentan {plural(t.estudiantes, "estudiante", "estudiantes")}.
        {t.fuera > 0
          ? ` ${plural(t.fuera, "baja definitiva sale", "bajas definitivas salen")} en la tabla sin contar.`
          : ""}{" "}
        El semáforo del pie cuenta solo a {plural(t.semaforo.activos, "activo", "activos")}.
      </li>
      {t.gradesIgnored > 0 && (
        <li>
          El promedio general usa la escala más común:{" "}
          {plural(t.gradesIgnored, "calificación en otra escala quedó", "calificaciones en otra escala quedaron")}{" "}
          fuera.
        </li>
      )}
    </ul>
  );
}
