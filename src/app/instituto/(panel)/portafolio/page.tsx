export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getEduContext } from "@/lib/edu-auth";
import { hasEduPermission } from "@/lib/edu/permissions";
import { getEduPortafolioPropio } from "@/lib/edu/portafolio";
import { eduVisibility } from "@/lib/edu/visibility";
import { EduDenied } from "@/components/edu/edu-denied";

export const metadata: Metadata = {
  title: "Portafolio · DaleControl Institucional",
  robots: { index: false, follow: false },
};

/**
 * «Mi portafolio» del menú del estudiante. No pinta nada propio: averigua
 * cuál es SU ficha y lo lleva a ella. Quien no es estudiante no tiene «su»
 * portafolio: el de cada estudiante se abre desde su ficha.
 */
export default async function InstitutoPortafolioPropioPage() {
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

  const propio = await getEduPortafolioPropio(ctx);
  if (propio) redirect(`/instituto/portafolio/${propio}`);

  // Una cuenta de estudiante (alcance propio) sin ficha: no tiene a quién
  // abrir. Se le dice lo mismo que en su Inicio, no lo de la dirección.
  if (eduVisibility(ctx, "cases").kind === "own") {
    return (
      <div className="edu-page">
        <header>
          <h1 className="edu-page__title">Mi portafolio</h1>
        </header>
        <div className="edu-empty">
          <p className="edu-empty__title">Tu cuenta todavía no tiene ficha de estudiante</p>
          <p className="edu-empty__detail">
            Pídele a la dirección que te inscriba para armar tu portafolio.
          </p>
        </div>
      </div>
    );
  }

  const vePadron = hasEduPermission(permUser, "padron.view");
  return (
    <div className="edu-page">
      <header>
        <h1 className="edu-page__title">Portafolio</h1>
      </header>
      <div className="edu-empty">
        <p className="edu-empty__title">El portafolio se abre desde la ficha de cada estudiante</p>
        <p className="edu-empty__detail">
          Entra a Estudiantes, abre a quien quieras ver y elige «Portafolio».
        </p>
        {vePadron && (
          <p>
            <Link href="/instituto/padron" className="edu-btn edu-btn--ghost">
              Ir a Estudiantes
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}
