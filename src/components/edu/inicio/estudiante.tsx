import Link from "next/link";
import {
  EDU_SLOT_TAG_BY_STATUS,
  eduFormatDayShort,
  eduShiftDayISO,
  type EduAppointmentRow,
} from "@/lib/edu/agenda-core";
import { EDU_APPOINTMENT_STATUS_LABELS, EDU_APPOINTMENT_TYPE_LABELS } from "@/lib/edu/types";
import { EDU_ATRASO_LABELS, eduScoreLabel, type EduAtrasoEstado } from "@/lib/edu/evaluacion-core";
import type { EduInicioAlumno, EduInicioBloque } from "@/lib/edu/inicio";
import {
  EDU_INICIO_MAX_REQUISITOS_AGENDA,
  eduInicioDiaLabel,
  type EduInicioAvance,
  type EduInicioRequisito,
} from "@/lib/edu/inicio-core";
import {
  EduIxrBloque,
  EduIxrCifra,
  EduIxrSinDatos,
  EduIxrVacio,
} from "@/components/edu/inicio/piezas";

/**
 * «LO QUE TE FALTA» y la próxima cita del estudiante. La misma pieza en dos
 * sitios: completa en su Inicio y resumida arriba de Mi agenda.
 *
 * Los números son los de su bitácora académica (la misma cuenta, de
 * evaluacion-core.ts): aquí solo se pintan.
 */

const TAG_POR_ESTADO: Record<EduAtrasoEstado, string> = {
  AL_DIA: "edu-tag--ok",
  VIGILAR: "edu-tag--warn",
  ATRASADO: "edu-tag--danger",
};

const TONO_POR_ESTADO = { AL_DIA: "ok", VIGILAR: "vigilar", ATRASADO: "actuar" } as const;

function diaDe(cita: EduAppointmentRow, hoyISO: string): string {
  return eduInicioDiaLabel(
    cita.dayISO,
    hoyISO,
    eduShiftDayISO(hoyISO, 1),
    eduFormatDayShort(cita.dayISO),
  );
}

/** La tarjeta de la próxima cita, en el Inicio. */
function ProximaCita({
  bloque,
  hoyISO,
  fichaPaciente,
}: {
  bloque: EduInicioBloque<EduAppointmentRow | null>;
  hoyISO: string;
  fichaPaciente: boolean;
}) {
  const cita = bloque.ok ? bloque.data : null;
  return (
    <EduIxrBloque
      id="edu-ixr-proxima"
      titulo="Tu próxima cita"
      verTodo={{ href: "/instituto/mi-dia?vista=semana", label: "Ver tu semana" }}
    >
      {!bloque.ok ? (
        <EduIxrSinDatos href="/instituto/mi-dia" donde="Mi agenda" />
      ) : !cita ? (
        <EduIxrVacio titulo="No tienes citas próximas">
          Cuando recepción te agende un paciente, aparecerá aquí con su hora y su sillón.
        </EduIxrVacio>
      ) : (
        <>
          <EduIxrCifra valor={cita.startLabel}>
            {diaDe(cita, hoyISO)} · termina a las {cita.endLabel}
          </EduIxrCifra>
          <div className="edu-ixr__cita">
            <p className="edu-ixr__nombre">
              {fichaPaciente ? (
                <Link href={`/instituto/pacientes/${cita.patientId}`} className="edu-link">
                  {cita.patientName}
                </Link>
              ) : (
                cita.patientName
              )}
            </p>
            <p className="edu-ixr__sub">
              {cita.chairName} · {cita.chairCampusName} ·{" "}
              {cita.supervisorName ? `supervisa ${cita.supervisorName}` : "sin docente asignado"}
            </p>
            <p className="edu-ixr__tags">
              <span className={`edu-tag ${EDU_SLOT_TAG_BY_STATUS[cita.status]}`}>
                {EDU_APPOINTMENT_STATUS_LABELS[cita.status]}
              </span>
              <span className="edu-tag edu-tag--plana">
                {EDU_APPOINTMENT_TYPE_LABELS[cita.type]}
              </span>
            </p>
          </div>
        </>
      )}
    </EduIxrBloque>
  );
}

/** Un requisito y su barra: la misma pieza de la bitácora académica, con la
 *  marca de lo que se espera a esta altura del ciclo. */
function Barra({ r }: { r: EduInicioRequisito }) {
  const pct = r.requiredCount > 0 ? Math.min(100, (r.doneCount / r.requiredCount) * 100) : 0;
  return (
    <div className="edu-progreso" role="presentation">
      <span className="edu-progreso__bar" style={{ width: `${pct}%` }} />
      {r.expectedCount > 0 && r.requiredCount > 0 && (
        <span
          className="edu-progreso__meta"
          style={{ left: `${Math.min(100, (r.expectedCount / r.requiredCount) * 100)}%` }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}

/** La frase de cómo va, en segunda persona. */
function fraseDeRitmo(a: EduInicioAvance): string {
  if (a.fraccion === null) {
    return "A tu generación le faltan fechas: todavía no se puede saber si vas al día.";
  }
  const pct = Math.round(a.fraccion * 100);
  if (a.esperados <= 0) {
    return `Ha pasado el ${pct} % del ciclo y todavía no se te exige nada. Llevas ${a.hechos} de ${a.totales}.`;
  }
  return `Ha pasado el ${pct} % del ciclo: a esta altura se esperan ${eduScoreLabel(
    Math.round(a.esperados * 100),
  )} y llevas ${a.hechos} de ${a.totales}.`;
}

/**
 * Lo que acompaña a la cifra grande: requisitos por cumplir de los que su
 * semestre ya exige, y cuántos más vienen después. Nunca una suma de casos
 * entre requisitos (un caso cuenta para varios).
 */
function fraseDePendientes(a: EduInicioAvance, corta: boolean): string {
  const n = a.requisitosPorCumplir;
  const despues = a.pendientes - n;
  const base =
    n === 1
      ? "requisito por cumplir de los que tu semestre ya exige"
      : "requisitos por cumplir de los que tu semestre ya exige";
  if (corta) return n === 1 ? "requisito por cumplir" : "requisitos por cumplir";
  if (despues <= 0) return base;
  return `${base} · ${despues} más se ${despues === 1 ? "exige" : "exigen"} en semestres siguientes`;
}

/**
 * La cifra y cómo va. `corta` (arriba de Mi agenda) deja la etiqueta junto al
 * número y se ahorra la frase: en el teléfono cada renglón empuja las citas
 * de hoy hacia abajo.
 */
function Cabeza({ a, corta = false }: { a: EduInicioAvance; corta?: boolean }) {
  const etiqueta = a.estado ? (
    <span className={`edu-tag ${TAG_POR_ESTADO[a.estado]}`}>{EDU_ATRASO_LABELS[a.estado]}</span>
  ) : null;
  return (
    <>
      <div className="edu-ixr__resumen">
        {a.pendientes === 0 ? (
          <EduIxrCifra valor={`${a.hechos} de ${a.totales}`}>
            Cumpliste todos los requisitos de tu plan.
          </EduIxrCifra>
        ) : (
          <EduIxrCifra valor={a.requisitosPorCumplir}>
            {fraseDePendientes(a, corta)}
          </EduIxrCifra>
        )}
        {corta && etiqueta}
      </div>
      {!corta && (
        <p className="edu-ixr__ritmo">
          {etiqueta}
          <span>{fraseDeRitmo(a)}</span>
        </p>
      )}
    </>
  );
}

function SinProcedimiento({ n }: { n: number }) {
  if (n <= 0) return null;
  return (
    <p className="edu-ixr__nota">
      {n === 1
        ? "1 caso tuyo no tiene procedimiento capturado"
        : `${n} casos tuyos no tienen procedimiento capturado`}{" "}
      y no cuenta para los requisitos que piden uno. Pídele a tu docente que lo capture.
    </p>
  );
}

function vacioDeAvance(a: EduInicioAvance | null) {
  if (!a) {
    return (
      <EduIxrVacio titulo="Tu cuenta todavía no tiene ficha de estudiante">
        Pídele a la dirección que te inscriba para ver tu avance.
      </EduIxrVacio>
    );
  }
  return (
    <EduIxrVacio titulo="Tu especialidad todavía no tiene requisitos">
      Cuando la dirección los capture, aquí verás cuánto llevas de cada uno.
    </EduIxrVacio>
  );
}

/** «Lo que te falta» completo: todos los requisitos, lo pendiente primero. */
function LoQueTeFalta({
  bloque,
}: {
  bloque: EduInicioBloque<EduInicioAvance | null>;
}) {
  const a = bloque.ok ? bloque.data : null;
  const href = a ? `/instituto/evaluacion/${a.studentId}` : "/instituto/evaluacion";
  const hay = a !== null && a.requisitos.length > 0;
  return (
    <EduIxrBloque
      id="edu-ixr-falta"
      titulo="Lo que te falta"
      tono={hay && a.estado ? TONO_POR_ESTADO[a.estado] : null}
      verTodo={{ href, label: "Ver mi bitácora" }}
    >
      {!bloque.ok ? (
        <EduIxrSinDatos href="/instituto/evaluacion" donde="Evaluación" />
      ) : !hay ? (
        vacioDeAvance(a)
      ) : (
        <>
          <Cabeza a={a} />
          <div className="edu-ixr__reqs">
            {a.requisitos.map((r) => (
              <div key={r.requirementId} className={`edu-req ${r.met ? "edu-req--ok" : ""}`}>
                <div className="edu-req__head">
                  <span className="edu-req__name">{r.name}</span>
                  <span className="edu-req__num">
                    {r.doneCount} de {r.requiredCount}
                  </span>
                </div>
                <Barra r={r} />
                <p className="edu-req__detail">{r.detail}</p>
              </div>
            ))}
          </div>
          <SinProcedimiento n={a.sinProcedimiento} />
          {/* Mismo permiso (evaluacion.view) y mismo alcance propio que la
              entrada «Mi portafolio» del menú: este bloque solo existe así. */}
          <p className="edu-ixr__nota">
            Para presentar tus casos, abre{" "}
            <Link href="/instituto/portafolio" className="edu-link">
              Mi portafolio
            </Link>
            .
          </p>
        </>
      )}
    </EduIxrBloque>
  );
}

/** El Inicio del estudiante: primero lo que viene, luego lo que le falta. */
export function EduInicioEstudianteVista({
  datos,
  hoyISO,
  fichaPaciente,
}: {
  datos: EduInicioAlumno;
  hoyISO: string;
  fichaPaciente: boolean;
}) {
  return (
    <div className="edu-ixr">
      {datos.proxima && (
        <ProximaCita bloque={datos.proxima} hoyISO={hoyISO} fichaPaciente={fichaPaciente} />
      )}
      {datos.avance && <LoQueTeFalta bloque={datos.avance} />}
    </div>
  );
}

/**
 * Arriba de Mi agenda: la próxima cita en un renglón y los requisitos más
 * pendientes, sin empujar las citas de hoy fuera de la pantalla del teléfono.
 */
export function EduMiAgendaAvance({
  datos,
  hoyISO,
}: {
  datos: EduInicioAlumno;
  hoyISO: string;
}) {
  const proxima = datos.proxima?.ok ? datos.proxima.data : null;
  const bloque = datos.avance;
  const a = bloque?.ok ? bloque.data : null;
  const pendientes = a ? a.requisitos.filter((r) => !r.met) : [];
  const arriba = pendientes.slice(0, EDU_INICIO_MAX_REQUISITOS_AGENDA);
  const resto = pendientes.length - arriba.length;
  const hay = a !== null && a.requisitos.length > 0;

  if (!bloque && !datos.proxima) return null;

  return (
    <div className="edu-ixr">
      {datos.proxima && (
        <p className="edu-ixr__proxima">
          <strong>Tu próxima cita:</strong>{" "}
          {!datos.proxima.ok
            ? "no pudimos cargarla."
            : proxima
              ? `${diaDe(proxima, hoyISO)} ${proxima.startLabel} · ${proxima.patientName} · ${proxima.chairName}`
              : "todavía no tienes ninguna agendada."}
        </p>
      )}
      {bloque && (
        <EduIxrBloque
          id="edu-ixr-falta"
          titulo="Lo que te falta"
          tono={hay && a.estado ? TONO_POR_ESTADO[a.estado] : null}
          verTodo={{
            href: a ? `/instituto/evaluacion/${a.studentId}` : "/instituto/evaluacion",
            label: "Ver mi avance",
          }}
        >
          {!bloque.ok ? (
            <EduIxrSinDatos href="/instituto/evaluacion" donde="Evaluación" />
          ) : !hay ? (
            vacioDeAvance(a)
          ) : (
            <>
              <Cabeza a={a} corta />
              {arriba.length > 0 && (
                <ul className="edu-ixr__lista">
                  {arriba.map((r) => (
                    <li key={r.requirementId} className="edu-ixr__mini">
                      <div className="edu-req__head">
                        <span className="edu-req__name">{r.name}</span>
                        <span className="edu-req__num">
                          {r.doneCount} de {r.requiredCount}
                        </span>
                      </div>
                      <Barra r={r} />
                      {r.aunNoSeExige && (
                        <span className="edu-ixr__sub">
                          Se exige a partir de {r.semesterFrom}º semestre.
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {resto > 0 && (
                <p className="edu-ixr__nota">
                  Y {resto} {resto === 1 ? "requisito más" : "requisitos más"}.
                </p>
              )}
              <SinProcedimiento n={a.sinProcedimiento} />
            </>
          )}
        </EduIxrBloque>
      )}
    </div>
  );
}
