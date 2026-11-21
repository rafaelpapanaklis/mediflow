"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { eduRequest } from "@/components/edu/edu-http";
import { EduPersonaLink } from "@/components/edu/persona/persona-link";
import {
  EDU_APPOINTMENT_STATUS_LABELS,
  EDU_APPOINTMENT_TYPE_LABELS,
  EDU_CASE_STATUS_LABELS,
  type EduAppointmentStatus,
} from "@/lib/edu/types";
import {
  EDU_APPOINTMENT_TRANSITIONS,
  eduFormatDayShort,
  eduUtcToZoned,
  type EduAppointmentRow,
} from "@/lib/edu/agenda-core";
import {
  EDU_BLOCK_KIND_LABELS,
  eduBloqueoRangoLabel,
  eduBloqueoLinea,
  type EduBloqueoVista,
} from "@/lib/edu/agenda-bloqueos-core";

/**
 * /instituto/mi-dia — MI AGENDA: la pantalla del alumno.
 *
 * Es la pantalla más importante del vertical para quien de verdad lo usa
 * todos los días, y por eso es la más simple. Dos vistas y nada más:
 *
 *   · HOY    — las citas de hoy, en orden, con los botones grandes de lo
 *     único que hay que apuntar mientras se trabaja (llegó, se sentó, se
 *     le está trabajando, terminamos). Igual que desde la Ola 2.
 *   · SEMANA — (Ola 12) los siete días de un vistazo: qué paciente trae
 *     el jueves, en qué sillón, con qué docente y EN QUÉ VA el caso. Sin
 *     botones de estado: nadie marca "llegó" el jueves desde el lunes, y
 *     quitarlos deja la semana legible en un teléfono.
 *
 * 🔴 POR QUÉ UN ALUMNO PUEDE TOCAR LOS BOTONES DE HOY CON SOLO
 * "agenda.view": registrar lo que está pasando en el sillón no es
 * administrar la agenda. Lo que impide que mueva la cita de otro no es el
 * permiso, es el ALCANCE: el servidor busca la cita con el `where` de
 * visibilidad y una que no le toca contesta 404. Cancelar y "no llegó" sí
 * exigen agenda.manage y por eso no aparecen aquí.
 *
 * La pantalla sirve igual para un DOCENTE (la semana de sus alumnos
 * vigentes) y para la dirección, sin una sola regla nueva: las filas ya
 * venían recortadas.
 */
export interface EduMiDiaScreenProps {
  rows: EduAppointmentRow[];
  dayLabel: string;
  scopeKind: "all" | "supervised" | "own" | "none";
  /** Ola 12. "hoy" = la vista clásica con botones; "semana" = solo lectura. */
  vista: "hoy" | "semana";
  /** Los siete días de la semana (solo en vista semana), en orden. */
  days: string[];
  /** Hoy en el calendario del INSTITUTO, para resaltar su columna. */
  hoyISO: string;
  truncated: boolean;
  /**
   * H-19 · Los cierres del periodo que se está viendo.
   *
   * 🔴 POR QUÉ AQUÍ Y NO SOLO EN LA AGENDA: ésta es la pantalla que el
   * alumno abre de pie, y «hoy no hay clínica» es justo lo que necesita
   * saber ANTES de venir. Sin ella, un festivo se veía exactamente igual
   * que un día sin pacientes: una lista vacía y sin explicación.
   */
  bloqueos: EduBloqueoVista[];
  /** La zona del instituto: con ella se rotulan los rangos. */
  timezone: string;
}

/**
 * El aviso de los cierres. Va ARRIBA del todo y no al final: si el día está
 * cerrado, es lo primero —y a veces lo único— que hay que leer.
 */
function AvisoBloqueos({
  bloqueos,
  timezone,
  vista,
}: {
  bloqueos: EduBloqueoVista[];
  timezone: string;
  vista: "hoy" | "semana";
}) {
  if (bloqueos.length === 0) return null;
  return (
    <div className="edu-banner edu-banner--warn" role="status">
      <div>
        <p className="edu-banner__title">
          {bloqueos.length === 1
            ? `${EDU_BLOCK_KIND_LABELS[bloqueos[0].kind]}: ${bloqueos[0].reason}`
            : `Hay ${bloqueos.length} bloqueos ${vista === "semana" ? "esta semana" : "hoy"}`}
        </p>
        <div className="edu-banner__detail">
          {bloqueos.map((b) => (
            <p key={b.id} className="edu-slot-aviso__linea">
              {eduBloqueoRangoLabel(b.startsAt, b.endsAt, timezone)} · {eduBloqueoLinea(b)}
            </p>
          ))}
          <p className="edu-slot-aviso__pie">
            Un bloqueo cierra la agenda para lo que venga:{" "}
            <strong>las citas que ya estaban siguen aquí</strong> y hay que reagendarlas a mano. Si
            alguna de las de abajo cae dentro, avisa a recepción.
          </p>
        </div>
      </div>
    </div>
  );
}

/**
 * Diseño A · el estado de una cita se lee con DOS señales: el tono y el
 * punto. Punto hueco = «todavía no» (Agendada, En el sillón); lleno = «ya»
 * (Llegó, En tratamiento). Lo usa también Valoración, que es la misma
 * tarjeta.
 */
export const EDU_SLOT_TAG_BY_STATUS: Record<EduAppointmentStatus, string> = {
  SCHEDULED: "edu-tag--info edu-tag--hueca",
  CHECKED_IN: "edu-tag--info",
  IN_CHAIR: "edu-tag--warn edu-tag--hueca",
  IN_PROGRESS: "edu-tag--warn",
  COMPLETED: "edu-tag--ok",
  CANCELLED: "edu-tag--muted",
  NO_SHOW: "edu-tag--danger",
};

/** Los estados que se pueden mover desde aquí: los CLÍNICOS. Cancelar y
 *  dar por no presentado son decisiones administrativas y viven en la
 *  agenda, no en la pantalla de quien está trabajando. */
function botonesDe(status: EduAppointmentStatus): EduAppointmentStatus[] {
  return (EDU_APPOINTMENT_TRANSITIONS[status] ?? []).filter(
    (s) => s !== "CANCELLED" && s !== "NO_SHOW",
  );
}

/** "En qué va": el caso del que cuelga la cita, en una línea. */
function casoDe(a: EduAppointmentRow): string | null {
  if (!a.caseProgramName || !a.caseStatus) return null;
  return `Caso de ${a.caseProgramName}: ${EDU_CASE_STATUS_LABELS[a.caseStatus].toLowerCase()}`;
}

export function EduMiDiaScreen({
  rows,
  dayLabel,
  scopeKind,
  vista,
  days,
  hoyISO,
  truncated,
  bloqueos,
  timezone,
}: EduMiDiaScreenProps) {
  const router = useRouter();
  const [, startNav] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  // "Tu paciente en el sillón": el que está sentado ahora mismo. Se saca
  // arriba porque es la única pregunta que alguien de pie tiene de verdad.
  const enSillon = rows.filter((r) => r.status === "IN_CHAIR" || r.status === "IN_PROGRESS");
  const resto = rows.filter((r) => !enSillon.includes(r));

  async function mover(row: EduAppointmentRow, status: EduAppointmentStatus) {
    setError(null);
    setBusyId(row.id);
    try {
      await eduRequest(`/api/instituto/agenda/${row.id}/estado`, {
        method: "PATCH",
        body: { status },
      });
      setFlash(`${row.patientName}: ${EDU_APPOINTMENT_STATUS_LABELS[status].toLowerCase()}.`);
      startNav(() => router.refresh());
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cambiar el estado.");
    } finally {
      setBusyId(null);
    }
  }

  // Diseño A · UN botón lleno por pantalla: el siguiente estado de la cita
  // que toca AHORA (la que está en el sillón; si no hay ninguna, la primera
  // del día que todavía se puede mover). En las demás tarjetas el siguiente
  // estado va suave, y el segundo camino de una misma tarjeta, con borde.
  const laQueToca =
    vista === "hoy"
      ? (enSillon.find((r) => botonesDe(r.status).length > 0) ??
        resto.find((r) => botonesDe(r.status).length > 0) ??
        null)
      : null;

  function tarjeta(a: EduAppointmentRow, destacada: boolean, conBotones: boolean) {
    const botones = conBotones ? botonesDe(a.status) : [];
    const caso = casoDe(a);
    return (
      <article
        key={a.id}
        className={`edu-slot ${destacada ? "edu-slot--ahora" : ""} ${
          a.status === "COMPLETED" ? "edu-slot--done" : ""
        } ${a.status === "CANCELLED" || a.status === "NO_SHOW" ? "edu-slot--off" : ""}`}
      >
        <div className="edu-slot__cuando">
          <span className="edu-slot__time">
            {a.startLabel}–{a.endLabel}
          </span>
          <span className="edu-slot__sillon">{a.chairName}</span>
        </div>

        <div className="edu-slot__cuerpo">
          <span className="edu-slot__name">
            <EduPersonaLink kind="paciente" id={a.patientId}>
              {a.patientName}
            </EduPersonaLink>
          </span>
          <span className="edu-slot__meta">
            Folio {a.patientFolio}
            {scopeKind === "own" ? null : (
              <>
                {" · "}
                <EduPersonaLink kind="estudiante" id={a.studentId}>
                  {a.studentMatricula} {a.studentName}
                </EduPersonaLink>
              </>
            )}
            {" · "}
            {a.supervisorName ? (
              <>
                supervisa{" "}
                <EduPersonaLink kind="docente" id={a.supervisorUserId}>
                  {a.supervisorName}
                </EduPersonaLink>
              </>
            ) : (
              "sin docente asignado"
            )}
          </span>
          {/* Ola 12 · en qué va el caso, de un golpe. Una cita suelta lo
              dice también: "sin caso" es información, no un hueco. */}
          <span className="edu-slot__meta">{caso ?? "Sin caso enganchado todavía"}</span>
          {a.notes && <span className="edu-slot__nota">{a.notes}</span>}

          <span className="edu-slot__tags">
            <span className={`edu-tag ${EDU_SLOT_TAG_BY_STATUS[a.status]}`}>
              {EDU_APPOINTMENT_STATUS_LABELS[a.status]}
            </span>
            <span className="edu-tag edu-tag--plana">{EDU_APPOINTMENT_TYPE_LABELS[a.type]}</span>
          </span>
        </div>

        {botones.length > 0 && (
          <div className="edu-slot__acc">
            {botones.map((s, i) => (
              <button
                key={s}
                type="button"
                className={`edu-btn ${
                  i > 0
                    ? "edu-btn--ghost"
                    : laQueToca?.id === a.id
                      ? "edu-btn--primary"
                      : "edu-btn--tonal"
                }`}
                onClick={() => mover(a, s)}
                disabled={busyId === a.id}
              >
                {EDU_APPOINTMENT_STATUS_LABELS[s]}
              </button>
            ))}
          </div>
        )}
      </article>
    );
  }

  // ── VISTA SEMANA (Ola 12): un bloque por día, solo lectura ────────────
  if (vista === "semana") {
    const porDia = new Map<string, EduAppointmentRow[]>();
    for (const r of rows) {
      const lista = porDia.get(r.dayISO) ?? [];
      lista.push(r);
      porDia.set(r.dayISO, lista);
    }
    // Los cierres, agrupados por día de calendario del instituto, para
    // marcar la sección de cada día que esté cerrado.
    const bloqueosPorDia = new Map<string, EduBloqueoVista[]>();
    for (const b of bloqueos) {
      const zi = eduUtcToZoned(new Date(b.startsAt), timezone);
      const zf = eduUtcToZoned(new Date(b.endsAt), timezone);
      for (const d of days) {
        // El extremo derecho es exclusivo: un bloqueo que acaba a las 00:00
        // del jueves NO cierra el jueves.
        if (d < zi.dayISO) continue;
        if (d > zf.dayISO || (d === zf.dayISO && zf.minuteOfDay === 0)) continue;
        const lista = bloqueosPorDia.get(d) ?? [];
        lista.push(b);
        bloqueosPorDia.set(d, lista);
      }
    }

    return (
      <>
        <AvisoBloqueos bloqueos={bloqueos} timezone={timezone} vista="semana" />
        {truncated && (
          <div className="edu-banner edu-banner--warn">
            <div>
              <p className="edu-banner__title">La semana tiene más citas de las que caben</p>
              <p className="edu-banner__detail">
                Se muestran las primeras. Abre un día concreto en «Hoy» para verlo completo.
              </p>
            </div>
          </div>
        )}
        {rows.length === 0 ? (
          <div className="edu-empty">
            <p className="edu-empty__title">Esta semana no hay nada agendado</p>
            <p className="edu-empty__detail">
              {scopeKind === "own"
                ? "Cuando recepción te agende pacientes, aparecerán aquí día por día."
                : "Cuando haya citas esta semana, aparecerán aquí día por día."}
            </p>
          </div>
        ) : (
          <div className="edu-semana">
            {days.map((d) => {
              const delDia = porDia.get(d) ?? [];
              const esHoy = d === hoyISO;
              // Un día sin citas se pinta CHIQUITO, no se esconde: "el
              // jueves no traes nada" también es la respuesta.
              return (
                <section key={d} className={`edu-semana__dia ${esHoy ? "edu-semana__dia--hoy" : ""}`}>
                  <h2 className="edu-semana__titulo">
                    <span className="edu-semana__fecha">{eduFormatDayShort(d)}</span>
                    {esHoy ? " · hoy" : ""}
                    {delDia.length > 0 && <span className="edu-section__n">{delDia.length}</span>}
                  </h2>
                  {/* Un día cerrado se DICE, aunque tenga citas: «sin citas»
                      y «ese día no hay clínica» son dos respuestas
                      distintas, y solo una obliga a llamar a alguien. */}
                  {(bloqueosPorDia.get(d) ?? []).map((b) => (
                    <p key={b.id} className="edu-note">
                      <strong>{EDU_BLOCK_KIND_LABELS[b.kind]}:</strong> {b.reason}
                    </p>
                  ))}
                  {delDia.length === 0 ? (
                    <p className="edu-semana__sin">Sin citas.</p>
                  ) : (
                    <div className="edu-slot-lista">{delDia.map((a) => tarjeta(a, false, false))}</div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </>
    );
  }

  // ── VISTA HOY: la clásica, con botones ────────────────────────────────
  return (
    <>
      {flash && (
        <div className="edu-banner edu-alert--ok" role="status">
          <div>
            <p className="edu-banner__title">{flash}</p>
          </div>
        </div>
      )}
      {error && (
        <div className="edu-alert" role="alert">
          {error}
        </div>
      )}

      <AvisoBloqueos bloqueos={bloqueos} timezone={timezone} vista="hoy" />

      <p className="edu-slot-dia">{dayLabel}</p>

      {rows.length === 0 ? (
        <div className="edu-empty">
          <p className="edu-empty__title">Hoy no tienes nada agendado</p>
          <p className="edu-empty__detail">
            {scopeKind === "own"
              ? "Cuando recepción te agende un paciente, aparecerá aquí con su hora y su sillón. Revisa «Semana» para ver lo que viene."
              : "Cuando haya citas para hoy, aparecerán aquí en orden."}
          </p>
        </div>
      ) : (
        <>
          {enSillon.length > 0 && (
            <section className="edu-section">
              <h2 className="edu-section__title">
                En el sillón ahora
                <span className="edu-section__n">{enSillon.length}</span>
              </h2>
              <div className="edu-slot-lista">{enSillon.map((a) => tarjeta(a, true, true))}</div>
            </section>
          )}

          <section className="edu-section">
            <h2 className="edu-section__title">
              {enSillon.length > 0 ? "El resto del día" : "Tus citas de hoy"}
              <span className="edu-section__n">{resto.length}</span>
            </h2>
            {resto.length === 0 ? (
              <p className="edu-note">Nada más por hoy.</p>
            ) : (
              <div className="edu-slot-lista">{resto.map((a) => tarjeta(a, false, true))}</div>
            )}
          </section>
        </>
      )}
    </>
  );
}
