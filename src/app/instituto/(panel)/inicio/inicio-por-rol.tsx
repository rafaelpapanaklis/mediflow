import Link from "next/link";
import type { EduContext } from "@/lib/edu-auth";
import { eduTodayISO } from "@/lib/edu/agenda-core";
import { eduCampusForCharge, eduCampusLabel, eduWithCampus } from "@/lib/edu/campus-core";
import type { EduCampusScope } from "@/lib/edu/campus-core";
import { eduInicioPlan } from "@/lib/edu/inicio-core";
import { getEduInicioAlumno, getEduInicioCaja, getEduInicioDocente } from "@/lib/edu/inicio";
import { EduInicioDocenteVista, eduInicioHayPorFirmar } from "@/components/edu/inicio/docente";
import { EduInicioEstudianteVista } from "@/components/edu/inicio/estudiante";
import { EduInicioCajaVista } from "@/components/edu/inicio/caja";
import type { EduInicioVistaProps } from "./inicio-vista";

/**
 * Decide la portada de quien entra y le pide sus datos. `null` = no tiene
 * portada propia (dirección): se pinta el saludo de siempre.
 *
 * 🔴 UN SOLO BOTÓN LLENO. En el docente es «Revisar y firmar» cuando hay algo
 * esperando su firma, y entonces «Abrir mi agenda» va con borde.
 */
export async function armarInicioPorRol(
  ctx: EduContext,
  sede: EduCampusScope,
  miAgenda: boolean,
  now: Date = new Date(),
): Promise<EduInicioVistaProps["porRol"]> {
  const plan = eduInicioPlan({
    role: ctx.role,
    permissionsOverride: ctx.user.permissionsOverride,
  });
  if (!plan) return null;
  const tz = ctx.institution.timezone;

  const abrirAgenda = (lleno: boolean) =>
    miAgenda ? (
      <Link
        href="/instituto/mi-dia"
        className={`edu-btn ${lleno ? "edu-btn--primary" : "edu-btn--ghost"}`}
      >
        Abrir mi agenda
      </Link>
    ) : null;

  if (plan.rol === "docente") {
    const datos = await getEduInicioDocente(ctx, plan, tz, now);
    return {
      entrada: "Esto es lo que te toca hoy.",
      acciones: abrirAgenda(!eduInicioHayPorFirmar(datos, plan)),
      cuerpo: <EduInicioDocenteVista datos={datos} plan={plan} />,
    };
  }

  if (plan.rol === "alumno") {
    const datos = await getEduInicioAlumno(ctx, plan, tz, now);
    return {
      entrada: "Tu siguiente paciente y lo que te falta de tu plan.",
      acciones: abrirAgenda(true),
      cuerpo: (
        <EduInicioEstudianteVista
          datos={datos}
          hoyISO={eduTodayISO(tz, now)}
          fichaPaciente={plan.fichaPaciente}
        />
      ),
    };
  }

  // Caja trabaja en UN mostrador: citas y saldos recortados a la sede elegida
  // arriba, y el turno con la misma regla que la pantalla del Corte.
  const datos = await getEduInicioCaja(
    eduWithCampus(ctx, sede),
    plan,
    { agenda: sede.timezone, instituto: tz },
    eduCampusForCharge(sede),
    sede.active ? eduCampusLabel(sede.active) : null,
    now,
  );
  const donde = !sede.showPicker
    ? ""
    : sede.active
      ? ` Estás viendo ${sede.active.name}.`
      : ` Estás viendo ${sede.allLabel.toLowerCase()}.`;
  return {
    entrada: `Quién falta por llegar, qué se puede cobrar y cómo va el turno.${donde}`,
    acciones: (
      <>
        {plan.dinero && (
          <Link href="/instituto/caja" className="edu-btn edu-btn--primary">
            Ir a caja
          </Link>
        )}
        {plan.citas && (
          <Link
            href="/instituto/agenda"
            className={`edu-btn ${plan.dinero ? "edu-btn--ghost" : "edu-btn--primary"}`}
          >
            Abrir agenda
          </Link>
        )}
      </>
    ),
    cuerpo: <EduInicioCajaVista datos={datos} plan={plan} zonaInstituto={tz} />,
  };
}
