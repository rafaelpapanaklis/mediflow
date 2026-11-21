"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { EduModal } from "@/components/edu/edu-modal";
import { eduRequest } from "@/components/edu/edu-http";
import { EduPersonaLink } from "@/components/edu/persona/persona-link";
import { EDU_SLOT_TAG_BY_STATUS } from "@/components/edu/clinica/mi-dia-screen";
import {
  EduPacienteSelector,
  type EduPacienteOpcion,
} from "@/components/edu/clinica/paciente-selector";
import { EDU_APPOINTMENT_STATUS_LABELS } from "@/lib/edu/types";
import {
  eduFormatDayShort,
  type EduAppointmentRow,
  type EduStudentOption,
  type EduSupervisorOption,
} from "@/lib/edu/agenda-core";

/**
 * /instituto/agenda/tamizaje — LA VALORACIÓN INICIAL.
 *
 * Es la puerta de entrada de la clínica: aquí un paciente deja de ser "el
 * señor que llegó" y pasa a ser el caso de alguien. Esta pantalla hace UNA
 * cosa — asignar el paciente a un alumno y abrir su EduCase — y por eso no
 * tiene ni tabla ni filtros.
 *
 * Se entra de dos maneras, porque las dos ocurren de verdad:
 *  · desde una CITA de tamizaje ya agendada (lo normal: el paciente está
 *    sentado y alguien lo está valorando);
 *  · desde un paciente registrado sin cita, porque la valoración a veces
 *    pasa en el pasillo y obligar a agendarla primero haría que nadie la
 *    registrara.
 *
 * Exige "casos.assign" (dirección y docentes): decidir quién trata a quién
 * es la decisión académica de esta ola, no un trámite de recepción.
 */
export interface EduTamizajeScreenProps {
  pendientes: EduAppointmentRow[];
  patients: { id: string; folio: string; name: string; status: string }[];
  /** Si la primera página de pacientes se quedó corta. Lo dice el servidor
   *  (`listEduPatientOptions`) y llega hasta el desplegable, que es quien
   *  ofrece el buscador para llegar al resto. */
  patientsTruncated: boolean;
  students: EduStudentOption[];
  supervisors: EduSupervisorOption[];
  programs: { id: string; name: string; code: string }[];
}

export function EduTamizajeScreen({
  pendientes,
  patients,
  patientsTruncated,
  students,
  supervisors,
  programs,
}: EduTamizajeScreenProps) {
  const router = useRouter();
  const [, startNav] = useTransition();
  const [abierto, setAbierto] = useState<EduAppointmentRow | "libre" | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  return (
    <>
      {flash && (
        <div className="edu-banner edu-alert--ok" role="status">
          <div>
            <p className="edu-banner__title">{flash}</p>
          </div>
        </div>
      )}

      <div className="edu-toolbar__foot">
        <span className="edu-count">
          {pendientes.length} {pendientes.length === 1 ? "valoración agendada" : "valoraciones agendadas"}
        </span>
        <button
          type="button"
          className="edu-btn edu-btn--primary"
          onClick={() => {
            setFlash(null);
            setAbierto("libre");
          }}
        >
          Valorar sin cita
        </button>
      </div>

      {pendientes.length === 0 ? (
        <div className="edu-empty">
          <p className="edu-empty__title">No hay valoraciones agendadas</p>
          <p className="edu-empty__detail">
            Aquí salen las citas de tipo <strong>Valoración</strong> de los próximos días.
            Recepción las agenda desde la Agenda; si ya valoraste a alguien sin cita, usa
            &quot;Valorar sin cita&quot;.
          </p>
        </div>
      ) : (
        <div className="edu-slot-lista">
          {pendientes.map((a) => (
            <article key={a.id} className="edu-slot">
              <div className="edu-slot__cuando">
                <span className="edu-slot__time">
                  {a.startLabel}–{a.endLabel}
                </span>
                <span className="edu-slot__sillon edu-slot__dia">{eduFormatDayShort(a.dayISO)}</span>
                <span className="edu-slot__sillon">{a.chairName}</span>
              </div>
              <div className="edu-slot__cuerpo">
                <span className="edu-slot__name">
                  <EduPersonaLink kind="paciente" id={a.patientId}>
                    {a.patientName}
                  </EduPersonaLink>
                </span>
                <span className="edu-slot__meta">
                  Folio {a.patientFolio} · valora{" "}
                  <EduPersonaLink kind="estudiante" id={a.studentId}>
                    {a.studentMatricula}
                  </EduPersonaLink>
                  {a.caseId ? " · ya tiene caso abierto" : ""}
                </span>
                <span className="edu-slot__tags">
                  <span className={`edu-tag ${EDU_SLOT_TAG_BY_STATUS[a.status]}`}>
                    {EDU_APPOINTMENT_STATUS_LABELS[a.status]}
                  </span>
                </span>
              </div>
              <div className="edu-slot__acc">
                <button
                  type="button"
                  className="edu-btn edu-btn--tonal"
                  onClick={() => {
                    setFlash(null);
                    setAbierto(a);
                  }}
                >
                  Asignar y abrir caso
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {abierto && (
        <FormularioTamizaje
          cita={abierto === "libre" ? null : abierto}
          patients={patients}
          patientsTruncated={patientsTruncated}
          students={students}
          supervisors={supervisors}
          programs={programs}
          onClose={() => setAbierto(null)}
          onDone={(mensaje) => {
            setAbierto(null);
            setFlash(mensaje);
            startNav(() => router.refresh());
          }}
        />
      )}
    </>
  );
}

function FormularioTamizaje({
  cita,
  patients,
  patientsTruncated,
  students,
  supervisors,
  programs,
  onClose,
  onDone,
}: {
  cita: EduAppointmentRow | null;
  patients: { id: string; folio: string; name: string; status: string }[];
  patientsTruncated: boolean;
  students: EduStudentOption[];
  supervisors: EduSupervisorOption[];
  programs: { id: string; name: string; code: string }[];
  onClose: () => void;
  onDone: (mensaje: string) => void;
}) {
  const [patientId, setPatientId] = useState(cita?.patientId ?? "");
  /** El elegido EN EL DESPLEGABLE. Hace falta aparte porque desde que hay
   *  buscador el paciente puede venir de una búsqueda y NO estar en
   *  `patients`, que es solo la primera página que pintó el servidor: sin
   *  esto el mensaje de cierre decía "El paciente quedó asignado". */
  const [pacienteElegido, setPacienteElegido] = useState<EduPacienteOpcion | null>(null);
  const [studentId, setStudentId] = useState("");
  const [programId, setProgramId] = useState("");
  const [supervisorUserId, setSupervisorUserId] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const alumno = students.find((s) => s.id === studentId) ?? null;
  const supervisorEfectivo = supervisorUserId || alumno?.supervisorUserId || "";
  const nombrePaciente =
    cita?.patientName ??
    pacienteElegido?.name ??
    patients.find((p) => p.id === patientId)?.name ??
    "El paciente";

  async function guardar() {
    setError(null);
    setBusy(true);
    try {
      await eduRequest("/api/instituto/tamizaje", {
        method: "POST",
        body: {
          // Cuando hay cita, el paciente sale de LA CITA en el servidor: no
          // se manda desde aquí para que no puedan discrepar.
          appointmentId: cita?.id,
          patientId: cita ? undefined : patientId,
          studentId,
          programId,
          supervisorUserId: supervisorEfectivo || null,
          notes: notes.trim() || null,
        },
      });
      onDone(`${nombrePaciente} quedó asignado y su caso está abierto.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo abrir el caso.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <EduModal
      title="Valoración"
      subtitle={
        cita ? (
          <>
            <EduPersonaLink kind="paciente" id={cita.patientId}>
              {cita.patientName}
            </EduPersonaLink>{" "}
            · folio {cita.patientFolio}
          </>
        ) : (
          "Valoración sin cita: elige el paciente que valoraste."
        )
      }
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="edu-btn edu-btn--ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button
            type="button"
            className="edu-btn edu-btn--primary"
            onClick={guardar}
            disabled={busy || (!cita && !patientId) || !studentId || !programId}
          >
            {busy ? "Abriendo…" : "Asignar y abrir caso"}
          </button>
        </>
      }
    >
      {error && (
        <div className="edu-alert" role="alert">
          {error}
        </div>
      )}

      {!cita && (
        /* El MISMO desplegable con buscador que la agenda (H-06): sin él
           solo salían los 300 primeros por folio, los más antiguos, y a un
           paciente registrado hoy no se le podía abrir su caso desde aquí. */
        <EduPacienteSelector
          id="edu-tz-paciente"
          value={patientId}
          onChange={(pid, opcion) => {
            setPatientId(pid);
            setPacienteElegido(opcion);
          }}
          iniciales={patients}
          inicialesTruncadas={patientsTruncated}
        />
      )}

      <div className="edu-formgrid edu-formgrid--2">
        <div className="edu-field">
          <label className="edu-field__label" htmlFor="edu-tz-programa">
            Especialidad
          </label>
          <select
            id="edu-tz-programa"
            className="edu-input"
            value={programId}
            onChange={(e) => setProgramId(e.target.value)}
          >
            <option value="">Elige…</option>
            {programs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.code})
              </option>
            ))}
          </select>
          <span className="edu-field__hint">
            Un paciente puede tener un caso por especialidad, pero solo uno abierto en cada
            una.
          </span>
        </div>

        <div className="edu-field">
          <label className="edu-field__label" htmlFor="edu-tz-alumno">
            Estudiante que lo va a tratar
          </label>
          <select
            id="edu-tz-alumno"
            className="edu-input"
            value={studentId}
            onChange={(e) => {
              setStudentId(e.target.value);
              setSupervisorUserId("");
            }}
          >
            <option value="">Elige…</option>
            {students
              .filter((s) => !programId || s.programId === programId)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.matricula} · {s.name}
                </option>
              ))}
          </select>
          <span className="edu-field__hint">
            {programId
              ? "Solo los estudiantes de esa especialidad."
              : "Elige antes la especialidad para acotar la lista."}
          </span>
        </div>
      </div>

      <div className="edu-field">
        <label className="edu-field__label" htmlFor="edu-tz-sup">
          Docente responsable
        </label>
        <select
          id="edu-tz-sup"
          className="edu-input"
          value={supervisorEfectivo}
          onChange={(e) => setSupervisorUserId(e.target.value)}
        >
          <option value="">Sin docente asignado</option>
          {supervisors.map((s) => (
            <option key={s.id} value={s.id} disabled={!s.isActive}>
              {s.name}
              {s.isActive ? "" : " (baja)"}
            </option>
          ))}
        </select>
        <span className="edu-field__hint">
          {alumno?.supervisorName ? (
            <>
              Se propone el titular vigente de {alumno.matricula}:{" "}
              <EduPersonaLink kind="docente" id={alumno.supervisorUserId}>
                {alumno.supervisorName}
              </EduPersonaLink>
              . Queda guardado como el responsable del caso en este momento; quién ve el caso
              lo sigue decidiendo la asignación vigente estudiante–docente.
            </>
          ) : (
            "Este estudiante no tiene titular vigente. El caso se puede abrir igual y el docente se pone después."
          )}
        </span>
      </div>

      <div className="edu-field">
        <label className="edu-field__label" htmlFor="edu-tz-notas">
          Qué se encontró en la valoración
        </label>
        <textarea
          id="edu-tz-notas"
          className="edu-input"
          rows={3}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Lo que justifica la asignación. La historia clínica completa va en el expediente."
        />
      </div>
    </EduModal>
  );
}
