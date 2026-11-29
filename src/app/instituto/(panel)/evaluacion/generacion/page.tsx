export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getEduContext } from "@/lib/edu-auth";
import { hasEduPermission } from "@/lib/edu/permissions";
import { getEduReporteGeneracion } from "@/lib/edu/reporte-generacion";
import { eduPuedeVerReporteGeneracion } from "@/lib/edu/reporte-generacion-core";
import { EduDenied } from "@/components/edu/edu-denied";
import { EduReporteGeneracionScreen } from "@/components/edu/evaluacion/reporte-generacion-screen";

export const metadata: Metadata = {
  title: "Reporte por generación · DaleControl Institucional",
  robots: { index: false, follow: false },
};

/**
 * /instituto/evaluacion/generacion — LA GENERACIÓN ENTERA EN UNA TABLA.
 *
 * Lo ve quien hoy ve la Evaluación de toda la escuela. El permiso abre la
 * puerta de Evaluación; el ALCANCE decide si además se puede ver el total
 * (ver eduPuedeVerReporteGeneracion). No lleva opción en el menú: se entra
 * desde Evaluación.
 */
export default async function InstitutoReporteGeneracionPage(props: {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const searchParams = await props.searchParams;
  const ctx = await getEduContext();
  if (!ctx) redirect("/instituto/login");

  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
  if (!hasEduPermission(permUser, "evaluacion.view")) {
    return (
      <EduDenied
        permission="evaluacion.view"
        what="El reporte por generación: qué requisitos cumplió cada estudiante, sus horas clínicas, sus casos y su promedio."
      />
    );
  }

  if (!eduPuedeVerReporteGeneracion(ctx)) {
    return (
      <div className="edu-page">
        <header>
          <h1 className="edu-page__title">Reporte por generación</h1>
        </header>
        <div className="edu-empty">
          <p className="edu-empty__title">Este reporte es de toda la generación</p>
          <p className="edu-empty__detail">
            Lo ve la dirección. El avance que te toca está en{" "}
            <Link className="edu-link" href="/instituto/evaluacion">
              Evaluación
            </Link>
            .
          </p>
        </div>
      </div>
    );
  }

  const sp = searchParams ?? {};
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

  const page = await getEduReporteGeneracion(ctx, {
    programId: first(sp.especialidad),
    cohortId: first(sp.generacion),
  });

  return (
    <EduReporteGeneracionScreen
      generaciones={page.generaciones}
      seleccion={page.seleccion}
      encabezado={page.encabezado}
      reporte={page.reporte}
    />
  );
}
