export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getEduContext } from "@/lib/edu-auth";
import { hasEduPermission } from "@/lib/edu/permissions";
import { eduVisibility, EDU_VISIBILITY_NONE_DETAIL } from "@/lib/edu/visibility";
import { eduCleanId } from "@/lib/edu/agenda-core";
import { parseEduStudentStatus } from "@/lib/edu/padron-core";
import { listEduCohorts, listEduPrograms } from "@/lib/edu/padron";
import { listEduEvaluacion } from "@/lib/edu/evaluacion";
import {
  EDU_EVALUACION_MAX_ROWS,
  EDU_GENERACION_TODAS,
  parseEduSemaforo,
} from "@/lib/edu/evaluacion-core";
import { EDU_REPGEN_PATH, eduPuedeVerReporteGeneracion } from "@/lib/edu/reporte-generacion-core";
import { EduDenied } from "@/components/edu/edu-denied";
import { EduEvaluacionScreen } from "@/components/edu/evaluacion/evaluacion-screen";
import { EduEvaluacionFiltro } from "@/components/edu/evaluacion/filtro-por-calificar";
import { EduPorCalificarLista } from "@/components/edu/evaluacion/por-calificar-lista";
import { prisma } from "@/lib/prisma";
import { eduAvisosAlcanceDeSesion } from "@/lib/edu/avisos";
import { listEduPorCalificar } from "@/lib/edu/por-calificar";
import {
  EDU_EVALUACION_FILTRO_PARAM,
  EDU_EVALUACION_FILTRO_POR_CALIFICAR,
  EDU_EVALUACION_PAGINA_PARAM,
  eduPorCalificarPagina,
} from "@/lib/edu/por-calificar-core";

export const metadata: Metadata = {
  title: "Evaluación · DaleControl Institucional",
  robots: { index: false, follow: false },
};

/**
 * /instituto/evaluacion — QUIÉN VA ATRASADO, Y POR QUÉ.
 *
 * DOS CERRADURAS, como en todo el vertical:
 *  1. el PERMISO "evaluacion.view" abre la pantalla;
 *  2. el ALCANCE (visibility.ts, recurso "cases") decide las filas: la
 *     dirección ve a todos, el docente a los alumnos que supervisa HOY, y
 *     el ALUMNO se ve a sí mismo — una fila.
 *
 * 🔴 Que el alumno entre aquí es deliberado y es media ola. Si no pudiera,
 * "te faltan 3 de 8" no se lo diría nadie hasta el día que no se gradúa.
 * Lo que NO puede es calificar: eso es "evaluacion.grade", que no tiene.
 *
 * ?filtro=por-calificar (docente y dirección): en vez del avance, SOLO los
 * casos terminados sin calificar de su alcance. El estudiante no tiene el
 * filtro y, si lo teclea, ve su pantalla de siempre.
 */
export default async function InstitutoEvaluacionPage(
  props: {
    searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
  }
) {
  const searchParams = await props.searchParams;
  const ctx = await getEduContext();
  if (!ctx) redirect("/instituto/login");

  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
  if (!hasEduPermission(permUser, "evaluacion.view")) {
    return (
      <EduDenied
        permission="evaluacion.view"
        what="El avance académico: qué requisitos lleva cada estudiante, cuántas horas clínicas y cómo va contra lo esperado."
      />
    );
  }

  const scope = eduVisibility(ctx, "cases");
  if (scope.kind === "none") {
    return (
      <div className="edu-page">
        <header>
          <h1 className="edu-page__title">Evaluación</h1>
        </header>
        <div className="edu-empty">
          <p className="edu-empty__title">Aquí no hay nada que mostrarte</p>
          <p className="edu-empty__detail">{EDU_VISIBILITY_NONE_DETAIL.cases}</p>
        </div>
      </div>
    );
  }

  const sp = searchParams ?? {};
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

  const conFiltro = scope.kind !== "own";
  // El «(N)» sin el filtro puesto es el del menú, que el armazón ya pidió: la
  // pantalla de siempre no gana ninguna consulta. Dirección no lleva contador.
  const conCuenta = conFiltro && eduAvisosAlcanceDeSesion(ctx, permUser).sinCalificar;

  if (conFiltro && first(sp[EDU_EVALUACION_FILTRO_PARAM]) === EDU_EVALUACION_FILTRO_POR_CALIFICAR) {
    const pendientes = await listEduPorCalificar(
      prisma,
      ctx,
      eduPorCalificarPagina(first(sp[EDU_EVALUACION_PAGINA_PARAM])),
      ctx.institution.timezone,
    );
    return (
      <div className="edu-page">
        <header className="edu-pagehead">
          <div>
            <h1 className="edu-page__title">Evaluación</h1>
            <p className="edu-page__lead">
              {scope.kind === "all"
                ? "Los casos terminados de la escuela que todavía no tienen calificación."
                : "Los casos terminados de tus estudiantes que todavía no tienen calificación."}
            </p>
          </div>
          {eduPuedeVerReporteGeneracion(ctx) && (
            <div className="edu-pagehead__actions">
              <Link className="edu-btn edu-btn--ghost" href={EDU_REPGEN_PATH}>
                Reporte por generación
              </Link>
            </div>
          )}
        </header>

        <EduEvaluacionFiltro activo total={pendientes.total} conCuenta={conCuenta} />

        <EduPorCalificarLista
          datos={pendientes}
          canGrade={hasEduPermission(permUser, "evaluacion.grade")}
          todaLaEscuela={scope.kind === "all"}
        />
      </div>
    );
  }

  // 🔴 EL PARÁMETRO `generacion` TIENE TRES FORMAS, Y LA AUSENCIA ES UNA
  // DE ELLAS (P2-6):
  //
  //   ausente        → la generación VIGENTE, que la resuelve el loader
  //   "todas"        → la escuela entera, decisión explícita
  //   <id de cohort> → esa generación
  //
  // El valor `todas` no puede chocar con un id: `eduCleanId` deja pasar
  // cualquier [A-Za-z0-9_-], pero un id de EduCohort es un cuid de 25
  // caracteres. Se comprueba ANTES de limpiar el id para que el orden sea
  // el mismo lea quien lea este código.
  const generacionRaw = (first(sp.generacion) ?? "").trim();
  const todasLasGeneraciones = generacionRaw === EDU_GENERACION_TODAS;

  const filters = {
    programId: eduCleanId(first(sp.especialidad)),
    cohortId: todasLasGeneraciones ? null : eduCleanId(generacionRaw),
    todasLasGeneraciones,
    status: parseEduStudentStatus(first(sp.estado)),
    semaforo: parseEduSemaforo(first(sp.semaforo)),
  };

  const esAlumno = ctx.role === "ALUMNO";
  const canManagePlan = hasEduPermission(permUser, "requisitos.manage");

  // El reporte por generación es de la escuela entera: el enlace solo le sale
  // a quien lo puede abrir. Se lleva la especialidad y la generación puestas.
  const reporteQuery = new URLSearchParams();
  if (filters.programId) reporteQuery.set("especialidad", filters.programId);
  if (filters.cohortId) reporteQuery.set("generacion", filters.cohortId);
  const qsReporte = reporteQuery.toString();
  const reporteHref = qsReporte ? `${EDU_REPGEN_PATH}?${qsReporte}` : EDU_REPGEN_PATH;

  // El alumno no ve filtros, así que tampoco se le cargan las listas: dos
  // consultas de menos en la pantalla que más se abre desde un teléfono.
  const [page, programs, cohorts] = await Promise.all([
    listEduEvaluacion(ctx, {
      programId: filters.programId,
      cohortId: filters.cohortId,
      // 🔴 AQUÍ VIVE EL DEFAULT DE PRODUCTO, y no dentro del loader: esta
      // misma función la reusa el tablero de Dirección para hablar de la
      // escuela completa, y meterle el recorte por dentro habría cambiado
      // sus números sin que nadie lo pidiera. La pantalla que se abre
      // sesenta veces al día arranca en la generación vigente; quien
      // necesita el padrón entero lo pide con ?generacion=todas.
      generacion: filters.todasLasGeneraciones ? "todas" : "vigente",
      status: filters.status,
      estado: filters.semaforo,
    }),
    esAlumno ? Promise.resolve([]) : listEduPrograms(ctx),
    esAlumno ? Promise.resolve([]) : listEduCohorts(ctx),
  ]);

  return (
    <div className="edu-page">
      <header className="edu-pagehead">
        <div>
          <h1 className="edu-page__title">Evaluación</h1>
          <p className="edu-page__lead">
            {esAlumno
              ? "Lo que llevas y lo que te falta para cerrar, contra lo que se espera a esta altura del ciclo. Los números salen de tus casos: no los teclea nadie."
              : "Cada estudiante contra lo que se espera a esta altura del ciclo, y por qué. El avance se cuenta de sus casos —no hay ningún contador guardado que se pueda desincronizar."}
          </p>
        </div>
        {eduPuedeVerReporteGeneracion(ctx) && (
          <div className="edu-pagehead__actions">
            <Link className="edu-btn edu-btn--ghost" href={reporteHref}>
              Reporte por generación
            </Link>
          </div>
        )}
      </header>

      {conFiltro && <EduEvaluacionFiltro activo={false} total={null} conCuenta={conCuenta} />}

      <EduEvaluacionScreen
        rows={page.rows}
        truncated={page.truncated}
        maxRows={EDU_EVALUACION_MAX_ROWS}
        generacion={page.generacion}
        filters={filters}
        programs={programs.map((p) => ({ id: p.id, name: p.name }))}
        cohorts={cohorts.map((c) => ({
          id: c.id,
          name: c.name,
          programId: c.programId,
          programName: c.programName,
        }))}
        esAlumno={esAlumno}
        canManagePlan={canManagePlan}
      />
    </div>
  );
}
