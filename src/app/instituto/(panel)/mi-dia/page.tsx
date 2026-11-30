export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { getEduContext } from "@/lib/edu-auth";
import { hasEduPermission } from "@/lib/edu/permissions";
import {
  eduDayRange,
  eduFormatDayLong,
  eduShiftDayISO,
  eduTodayISO,
  eduWeekDays,
  parseEduDayISO,
} from "@/lib/edu/agenda-core";
import { listEduAgenda, listEduToday } from "@/lib/edu/agenda";
import { listEduBloqueos } from "@/lib/edu/agenda-bloqueos";
import { eduVisibility, EDU_VISIBILITY_NONE_DETAIL } from "@/lib/edu/visibility";
import { EduDenied } from "@/components/edu/edu-denied";
import { EduMiDiaScreen } from "@/components/edu/clinica/mi-dia-screen";
import { EduMiAgendaAvance } from "@/components/edu/inicio/estudiante";
import { getEduInicioAlumno } from "@/lib/edu/inicio";
import { eduInicioPlan } from "@/lib/edu/inicio-core";

export const metadata: Metadata = {
  title: "Mi agenda · DaleControl Institucional",
  robots: { index: false, follow: false },
};

/**
 * /instituto/mi-dia — MI AGENDA: lo que ve un alumno al llegar al piso
 * clínico. Desde la Ola 12 es su pantalla de ENTRADA (el router lo manda
 * aquí, no a Inicio) y gana la vista de SEMANA: un alumno necesita saber
 * qué trae el jueves, no solo lo de esta tarde. La ruta sigue siendo
 * /mi-dia — renombrarla rompería los enlaces guardados.
 *
 * EXIGE "agenda.view". Es la misma llave que la agenda completa, y sin
 * embargo no enseñan lo mismo: el ALCANCE (src/lib/edu/visibility.ts)
 * recorta las filas por rol. Un alumno ve las suyas, un docente las de sus
 * alumnos VIGENTES y la dirección el día entero.
 *
 * "Hoy" es hoy EN EL INSTITUTO, no en el servidor: si el servidor corre en
 * UTC y la escuela está en Tijuana, entre las cinco de la tarde y la
 * medianoche los dos "hoy" son días distintos, y esta pantalla abriría en
 * el día equivocado justo cuando el turno vespertino la está usando.
 *
 * ⚠️ Sin filtro por SEDE a propósito (decisión de la Ola 11): el día de
 * una persona es su día completo, ruede por el campus que ruede.
 */
export default async function InstitutoMiDiaPage(
  props: {
    searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
  }
) {
  const searchParams = await props.searchParams;
  const ctx = await getEduContext();
  if (!ctx) redirect("/instituto/login");

  const permUser = { role: ctx.role, permissionsOverride: ctx.user.permissionsOverride };
  if (!hasEduPermission(permUser, "agenda.view")) {
    return (
      <EduDenied
        permission="agenda.view"
        what="Mi agenda enseña tus citas: a quién te toca atender, en qué sillón, a qué hora y con qué docente."
      />
    );
  }

  const scope = eduVisibility(ctx, "appointments");
  const now = new Date();
  const tz = ctx.institution.timezone;

  // ── 🔴 H-14 · EL DOCENTE LLEGA A VALORACIÓN ──────────────────────────
  // `casos.assign` lo llevan por defecto DIRECCION y DOCENTE, y el ÚNICO
  // enlace a /instituto/agenda/tamizaje de todo el repo vivía en la Agenda
  // completa… que redirige a Mi agenda a todo alcance recortado ANTES de
  // pintarlo. Resultado: el docente tenía la llave y nunca llegaba a la
  // puerta, así que la valoración inicial —que en una escuela real hace el
  // docente de guardia, no el director— solo la abría dirección, o quien
  // supiera teclear la URL exacta.
  //
  // El enlace se pinta por PERMISO, no por rol: si una escuela le enciende
  // `casos.assign` a alguien más por override, también lo ve.
  const puedeValorar = hasEduPermission(permUser, "casos.assign");

  if (scope.kind === "none") {
    return (
      <div className="edu-page">
        <header>
          <h1 className="edu-page__title">Mi agenda</h1>
        </header>
        <div className="edu-empty">
          <p className="edu-empty__title">Aquí no hay citas que mostrarte</p>
          <p className="edu-empty__detail">{EDU_VISIBILITY_NONE_DETAIL.appointments}</p>
        </div>
      </div>
    );
  }

  const vistaParam = searchParams?.vista;
  const semana = (Array.isArray(vistaParam) ? vistaParam[0] : vistaParam) === "semana";
  const diaParam = searchParams?.dia;
  const hoyISO = eduTodayISO(tz, now);
  const dayISO =
    parseEduDayISO(Array.isArray(diaParam) ? diaParam[0] : diaParam) ?? hoyISO;

  // La vista de HOY y la de SEMANA usan la MISMA consulta con el MISMO
  // recorte (listEduAgenda): la semana no es una pantalla nueva, es el
  // mismo día siete veces.
  const page = semana
    ? await listEduAgenda(
        ctx,
        {
          view: "semana",
          dayISO,
          chairId: null,
          programId: null,
          studentId: null,
          type: null,
          status: null,
          // Mi agenda no tiene filtros: es el día de quien pregunta, y el
          // recorte ya lo hizo visibility.ts. Las llaves nuevas de la
          // rejilla viajan en null / por defecto.
          supervisorUserId: null,
          q: null,
          mode: "rejilla",
        },
        tz,
        now,
      )
    : null;
  const hoy = semana ? null : await listEduToday(ctx, tz, now);

  // ── 🔴 OLA C·2 · H-19 — MI DÍA ENSEÑA LOS CIERRES ────────────────────
  // Es la pantalla que el alumno abre de pie en el piso clínico, y "hoy no
  // hay clínica" es exactamente lo que necesita saber ANTES de venir. Sin
  // esto, un festivo se veía igual que un día sin pacientes agendados: una
  // lista vacía sin explicación.
  //
  // El periodo es el MISMO que las citas de esta vista (hoy, o la semana).
  // Sin filtro de sede a propósito, igual que el resto de esta pantalla: el
  // día de una persona es su día completo, ruede por el campus que ruede —
  // y cada línea dice a qué alcanza, así que no engaña.
  const diasVista = semana ? eduWeekDays(dayISO) : [hoy!.dayISO];
  const rangoVista = eduDayRange(diasVista[0], tz, diasVista.length);
  const bloqueos = rangoVista
    ? await listEduBloqueos(ctx, {
        desde: rangoVista.from.toISOString(),
        hasta: rangoVista.to.toISOString(),
      })
    : [];

  const semanaBase = `/instituto/mi-dia?vista=semana`;

  // ── «Lo que te falta», arriba de la agenda del ESTUDIANTE ────────────
  // Solo para el alcance «lo tuyo»: es su avance contra los requisitos y su
  // próxima cita, con la misma cuenta que su bitácora. Cada parte se cae
  // sola (inicio.ts): si falla, la agenda se pinta igual.
  // 🔴 Solo en la vista de HOY (ws2-t3 · 11): la semana no lo pinta y no
  // tiene por qué pagar su cuenta (próxima cita + todo su avance).
  const plan = eduInicioPlan(permUser);
  const miAvance =
    !semana && scope.kind === "own" && plan?.rol === "alumno"
      ? await getEduInicioAlumno(ctx, plan, tz, now)
      : null;

  return (
    <div className="edu-page">
      <header className="edu-pagehead">
        <div>
          <h1 className="edu-page__title">
            {ctx.user.firstName ? `Hola, ${ctx.user.firstName}` : "Mi agenda"}
          </h1>
          <p className="edu-page__lead">
            {scope.kind === "own"
              ? semana
                ? "Tu semana: qué paciente traes cada día, en qué sillón y con qué docente."
                : "Lo que te toca hoy. Marca aquí cuando el paciente llegue y cuando lo sientes en el sillón."
              : scope.kind === "supervised"
                ? semana
                  ? "La semana de los estudiantes que supervisas."
                  : "El día de los estudiantes que supervisas hoy."
                : semana
                  ? "La semana completa de la clínica."
                  : "El día completo de la clínica."}
          </p>
        </div>
        <div className="edu-pagehead__actions">
          {/* H-14: el acceso a Valoración de quien tiene casos.assign. Va
              PRIMERO y con el estilo de acción, no de navegación: es lo que
              se abre cuando llega un paciente nuevo al piso. */}
          {puedeValorar && (
            <Link
              href="/instituto/agenda/tamizaje"
              className="edu-btn edu-btn--ghost"
              title="La valoración inicial: a qué estudiante se le asigna el paciente que acaba de llegar y con qué docente."
            >
              Valoración
            </Link>
          )}
          {/* El toggle Hoy | Semana son ENLACES, no un useState: se puede
              compartir "mi semana" y sobrevive al refresh del teléfono. */}
          <div className="edu-seg edu-semana__vista" role="group" aria-label="Vista">
            <Link
              href="/instituto/mi-dia"
              className={`edu-seg__btn ${semana ? "" : "edu-seg__btn--on"}`}
              aria-current={semana ? undefined : "page"}
            >
              Hoy
            </Link>
            <Link
              href={semanaBase}
              className={`edu-seg__btn ${semana ? "edu-seg__btn--on" : ""}`}
              aria-current={semana ? "page" : undefined}
            >
              Semana
            </Link>
          </div>
        </div>
      </header>

      {miAvance && <EduMiAgendaAvance datos={miAvance} hoyISO={hoyISO} />}

      {semana && (
        <div className="edu-semana__nav">
          <Link
            href={`${semanaBase}&dia=${eduShiftDayISO(dayISO, -7)}`}
            className="edu-btn edu-btn--ghost edu-btn--sm"
          >
            <ChevronLeft size={16} aria-hidden="true" />
            Semana anterior
          </Link>
          {dayISO !== hoyISO && (
            <Link href={semanaBase} className="edu-btn edu-btn--ghost edu-btn--sm">
              Esta semana
            </Link>
          )}
          <Link
            href={`${semanaBase}&dia=${eduShiftDayISO(dayISO, 7)}`}
            className="edu-btn edu-btn--ghost edu-btn--sm"
          >
            Semana siguiente
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
        </div>
      )}

      <EduMiDiaScreen
        rows={semana ? page!.rows : hoy!.rows}
        dayLabel={semana ? "" : eduFormatDayLong(hoy!.dayISO)}
        scopeKind={scope.kind}
        vista={semana ? "semana" : "hoy"}
        days={semana ? page!.days : []}
        hoyISO={hoyISO}
        truncated={semana ? page!.truncated : false}
        bloqueos={bloqueos}
        timezone={tz}
      />
    </div>
  );
}
