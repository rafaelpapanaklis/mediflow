export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getEduContext } from "@/lib/edu-auth";
import { hasEduPermission } from "@/lib/edu/permissions";
import { eduVisibility, EDU_VISIBILITY_NONE_DETAIL } from "@/lib/edu/visibility";
import { getEduPortafolio } from "@/lib/edu/portafolio";
import { EduDenied } from "@/components/edu/edu-denied";
import { EduPortafolioScreen } from "@/components/edu/portafolio/portafolio-screen";
// La hoja de esta función se carga con SU pantalla y no desde el armazón:
// así no se toca el layout que comparten todas las demás.
import "../../../tema/funcion-portafolio.css";

export const metadata: Metadata = {
  title: "Portafolio · DaleControl Institucional",
  robots: { index: false, follow: false },
};

/**
 * EL PORTAFOLIO DE UN ESTUDIANTE.
 *
 * Quién entra:
 *   · el ESTUDIANTE, al suyo y solo al suyo (llega por «Mi portafolio»);
 *   · DIRECCIÓN, al de cualquiera, desde la ficha del estudiante;
 *   · el DOCENTE, al de los estudiantes que supervisa hoy;
 *   · CAJA no: no trae `evaluacion.view` y su alcance sobre casos es nulo.
 *
 * 🔴 El permiso es el de la bitácora académica (`evaluacion.view`) y el
 * alcance lo aplica `getEduPortafolio` por dentro: un id que no te toca se
 * ve igual que uno que no existe.
 */
export default async function InstitutoPortafolioPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await props.params;
  // «Incluir comentarios del docente»: los comentarios se piden al servidor
  // al marcar la casilla; sin ella no viajan al navegador.
  const busqueda = await props.searchParams;
  const incluirComentarios = busqueda?.comentarios === "1";
  const ctx = await getEduContext();
  if (!ctx) redirect("/instituto/login");

  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
  if (!hasEduPermission(permUser, "evaluacion.view")) {
    return (
      <EduDenied
        permission="evaluacion.view"
        what="El portafolio de un estudiante: sus casos con fotos de antes y después, sus calificaciones y sus horas."
      />
    );
  }

  const scope = eduVisibility(ctx, "cases");
  if (scope.kind === "none") {
    return (
      <div className="edu-page">
        <header>
          <h1 className="edu-page__title">Portafolio</h1>
        </header>
        <div className="edu-empty">
          <p className="edu-empty__title">Aquí no hay nada que mostrarte</p>
          <p className="edu-empty__detail">{EDU_VISIBILITY_NONE_DETAIL.cases}</p>
        </div>
      </div>
    );
  }

  const data = await getEduPortafolio(ctx, params.id, {
    escuela: {
      name: ctx.institution.name,
      city: ctx.institution.city,
      state: ctx.institution.state,
      logoUrl: ctx.institution.logoUrl,
    },
    timeZone: ctx.institution.timezone,
    puedeVerFotos: hasEduPermission(permUser, "estudios.view"),
    incluirComentarios,
  });
  if (!data) notFound();

  // A dónde vuelve quien no es el dueño: a la ficha si la puede abrir, y si
  // no a la bitácora académica, que es de donde pudo llegar.
  const volver = data.esPropio
    ? null
    : hasEduPermission(permUser, "padron.view")
      ? { href: `/instituto/estudiantes/${data.studentId}`, label: "Ficha del estudiante" }
      : { href: `/instituto/evaluacion/${data.studentId}`, label: "Bitácora académica" };

  return <EduPortafolioScreen data={data} volver={volver} />;
}
