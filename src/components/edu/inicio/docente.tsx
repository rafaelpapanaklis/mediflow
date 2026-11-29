import Link from "next/link";
import { EDU_SLOT_TAG_BY_STATUS, type EduAppointmentRow } from "@/lib/edu/agenda-core";
import { EDU_APPOINTMENT_STATUS_LABELS } from "@/lib/edu/types";
import { EDU_ATRASO_LABELS, eduScoreLabel } from "@/lib/edu/evaluacion-core";
import type { EduInicioDocente } from "@/lib/edu/inicio";
import {
  EDU_INICIO_MAX_FILAS,
  EDU_INICIO_MAX_FILAS_DIA,
  type EduInicioPlan,
} from "@/lib/edu/inicio-core";
import {
  EduIxrBloque,
  EduIxrCifra,
  EduIxrFila,
  EduIxrLista,
  EduIxrSinDatos,
  EduIxrVacio,
} from "@/components/edu/inicio/piezas";

const TAG_POR_ESPERA = { ok: "edu-tag--muted", warn: "edu-tag--warn", late: "edu-tag--danger" };

/**
 * ¿Hay algo que este docente tenga que firmar ya? Lo pregunta la cabecera de
 * la portada: con firmas esperando, EL botón lleno es el de firmar y «Abrir
 * mi agenda» baja de peso (un solo botón lleno por pantalla).
 */
export function eduInicioHayPorFirmar(
  datos: EduInicioDocente,
  plan: Extract<EduInicioPlan, { rol: "docente" }>,
): boolean {
  return plan.puedeFirmar && Boolean(datos.firmas?.ok && datos.firmas.data.total > 0);
}

/**
 * EL INICIO DEL DOCENTE: por firmar, por calificar, quién va atrasado y quién
 * está en el sillón. Ese orden es el del celular, de arriba abajo.
 */
export function EduInicioDocenteVista({
  datos,
  plan,
}: {
  datos: EduInicioDocente;
  plan: Extract<EduInicioPlan, { rol: "docente" }>;
}) {
  const { firmas, porCalificar, atrasados, hoy } = datos;
  return (
    <div className="edu-ixr edu-ixr--dos">
      {firmas && (
        <EduIxrBloque
          id="edu-ixr-firmas"
          titulo={plan.puedeFirmar ? "Por firmar" : "Esperando firma"}
          tono={
            !firmas.ok
              ? null
              : firmas.data.total === 0
                ? "ok"
                : firmas.data.urgentes > 0 ||
                    firmas.data.filas.some((f) => f.waitSeverity === "late")
                  ? "actuar"
                  : "vigilar"
          }
          verTodo={{ href: "/instituto/autorizaciones" }}
        >
          {!firmas.ok ? (
            <EduIxrSinDatos href="/instituto/autorizaciones" donde="Autorizaciones" />
          ) : firmas.data.total === 0 ? (
            <EduIxrVacio titulo="No tienes nada por firmar">
              Cuando un estudiante tuyo mande algo a autorizar, aparecerá aquí.
            </EduIxrVacio>
          ) : (
            <>
              <EduIxrCifra valor={`${firmas.data.total}${firmas.data.truncada ? "+" : ""}`}>
                {firmas.data.total === 1 ? "autorización esperando" : "autorizaciones esperando"}
                {firmas.data.urgentes > 0
                  ? ` · ${firmas.data.urgentes} de urgencia`
                  : ""}
              </EduIxrCifra>
              <EduIxrLista>
                {firmas.data.filas.map((f) => (
                  <EduIxrFila
                    key={f.id}
                    href="/instituto/autorizaciones"
                    nombre={f.patientName}
                    detalle={`${f.stageLabel} · ${f.studentName}`}
                    derecha={
                      <span
                        className={`edu-tag ${
                          f.isEmergency ? "edu-tag--danger" : TAG_POR_ESPERA[f.waitSeverity]
                        }`}
                      >
                        {f.isEmergency ? `Urgencia · ${f.waitedLabel}` : f.waitedLabel}
                      </span>
                    }
                  />
                ))}
              </EduIxrLista>
              {plan.puedeFirmar && (
                <div className="edu-ixr__pie">
                  <Link href="/instituto/autorizaciones" className="edu-btn edu-btn--primary">
                    Revisar y firmar
                  </Link>
                </div>
              )}
            </>
          )}
        </EduIxrBloque>
      )}

      {porCalificar && (
        <EduIxrBloque
          id="edu-ixr-calificar"
          titulo="Por calificar"
          tono={!porCalificar.ok ? null : porCalificar.data.total === 0 ? "ok" : "vigilar"}
          verTodo={{ href: "/instituto/evaluacion" }}
        >
          {!porCalificar.ok ? (
            <EduIxrSinDatos href="/instituto/evaluacion" donde="Evaluación" />
          ) : porCalificar.data.total === 0 ? (
            <EduIxrVacio titulo="No tienes casos por calificar">
              Cuando un estudiante tuyo termine un caso, aparecerá aquí para que lo califiques.
            </EduIxrVacio>
          ) : (
            <>
              <EduIxrCifra valor={porCalificar.data.total}>
                {porCalificar.data.total === 1
                  ? "caso terminado sin calificar"
                  : "casos terminados sin calificar"}
              </EduIxrCifra>
              <EduIxrLista>
                {porCalificar.data.filas.map((c) => (
                  <EduIxrFila
                    key={c.caseId}
                    href={`/instituto/evaluacion/${c.studentId}`}
                    nombre={c.studentName}
                    detalle={`${c.procedimiento} · ${c.patientName}${
                      c.cerradoLabel ? ` · cerrado el ${c.cerradoLabel}` : ""
                    }`}
                    derecha={<span className="edu-ixr__ir">Calificar</span>}
                  />
                ))}
              </EduIxrLista>
            </>
          )}
        </EduIxrBloque>
      )}

      {atrasados && (
        <EduIxrBloque
          id="edu-ixr-atrasados"
          titulo="Van atrasados"
          tono={
            !atrasados.ok
              ? null
              : atrasados.data.atrasados > 0
                ? "actuar"
                : atrasados.data.vigilar > 0
                  ? "vigilar"
                  : atrasados.data.estudiantes > 0
                    ? "ok"
                    : null
          }
          verTodo={{
            // Con el estado «Activo» puesto, la lista que se abre trae
            // exactamente a los que se cuentan aquí.
            href:
              atrasados.ok && atrasados.data.atrasados > 0
                ? "/instituto/evaluacion?semaforo=ATRASADO&estado=ACTIVE"
                : "/instituto/evaluacion",
          }}
        >
          {!atrasados.ok ? (
            <EduIxrSinDatos href="/instituto/evaluacion" donde="Evaluación" />
          ) : atrasados.data.estudiantes === 0 ? (
            <EduIxrVacio titulo="No tienes estudiantes activos a tu cargo">
              Cuando la dirección te asigne alguno, aquí verás cómo van.
            </EduIxrVacio>
          ) : (
            <>
              {atrasados.data.atrasados === 0 ? (
                <EduIxrVacio titulo="Ninguno de tus estudiantes va atrasado">
                  {atrasados.data.estudiantes}{" "}
                  {atrasados.data.estudiantes === 1
                    ? "estudiante activo"
                    : "estudiantes activos"}{" "}
                  a tu cargo.
                </EduIxrVacio>
              ) : (
                <>
                  <EduIxrCifra valor={atrasados.data.atrasados}>
                    de tus {atrasados.data.estudiantes}{" "}
                    {atrasados.data.estudiantes === 1
                      ? "estudiante activo"
                      : "estudiantes activos"}
                  </EduIxrCifra>
                  <EduIxrLista>
                    {atrasados.data.filas.map((a) => (
                      <EduIxrFila
                        key={a.studentId}
                        href={`/instituto/evaluacion/${a.studentId}`}
                        nombre={a.studentName}
                        detalle={`${a.matricula} · lleva ${a.hechos} de ${a.totales} · se esperaban ${eduScoreLabel(
                          Math.round(a.esperados * 100),
                        )}`}
                        derecha={
                          <span className="edu-tag edu-tag--danger">
                            {EDU_ATRASO_LABELS.ATRASADO}
                          </span>
                        }
                      />
                    ))}
                  </EduIxrLista>
                </>
              )}
              {(atrasados.data.vigilar > 0 || atrasados.data.sinCalcular > 0) && (
                <p className="edu-ixr__nota">
                  {atrasados.data.vigilar > 0 && (
                    <Link
                      href="/instituto/evaluacion?semaforo=VIGILAR&estado=ACTIVE"
                      className="edu-link"
                    >
                      {atrasados.data.vigilar} por vigilar
                    </Link>
                  )}
                  {atrasados.data.vigilar > 0 && atrasados.data.sinCalcular > 0 ? " · " : ""}
                  {atrasados.data.sinCalcular > 0
                    ? `${atrasados.data.sinCalcular} sin calcular: a su generación le faltan fechas`
                    : ""}
                </p>
              )}
            </>
          )}
        </EduIxrBloque>
      )}

      {hoy && (
        <EduIxrBloque
          id="edu-ixr-hoy"
          titulo="En el sillón ahora"
          verTodo={{ href: "/instituto/mi-dia", label: "Ver el día" }}
        >
          {!hoy.ok ? (
            <EduIxrSinDatos href="/instituto/mi-dia" donde="Mi agenda" />
          ) : hoy.data.total === 0 ? (
            <EduIxrVacio titulo="Tus estudiantes no tienen citas hoy">
              En Mi agenda puedes revisar la semana.
            </EduIxrVacio>
          ) : (
            <>
              {hoy.data.enSillon.length === 0 ? (
                <EduIxrVacio titulo="Nadie de los tuyos está en el sillón">
                  {resumenDelDia(hoy.data.total, hoy.data.terminadas)}
                </EduIxrVacio>
              ) : (
                <>
                  <EduIxrCifra valor={hoy.data.enSillon.length}>
                    {resumenDelDia(hoy.data.total, hoy.data.terminadas)}
                  </EduIxrCifra>
                  <EduIxrLista>
                    {hoy.data.enSillon.slice(0, EDU_INICIO_MAX_FILAS_DIA).map((c) => (
                      <FilaCita key={c.id} cita={c} ficha={plan.fichaPaciente} />
                    ))}
                  </EduIxrLista>
                  {hoy.data.enSillon.length > EDU_INICIO_MAX_FILAS_DIA && (
                    <p className="edu-ixr__nota">
                      Y {hoy.data.enSillon.length - EDU_INICIO_MAX_FILAS_DIA} más en Mi agenda.
                    </p>
                  )}
                </>
              )}
              {hoy.data.pendientes.length > 0 && (
                <>
                  <h3 className="edu-ixr__sub2">
                    Siguen hoy
                    <span className="edu-section__n">{hoy.data.pendientes.length}</span>
                  </h3>
                  <EduIxrLista>
                    {hoy.data.pendientes.slice(0, EDU_INICIO_MAX_FILAS).map((c) => (
                      <FilaCita key={c.id} cita={c} ficha={plan.fichaPaciente} />
                    ))}
                  </EduIxrLista>
                </>
              )}
            </>
          )}
          {plan.clinica && (
            <p className="edu-ixr__nota">
              <Link href="/instituto/clinica" className="edu-link">
                Ver la clínica en vivo
              </Link>
            </p>
          )}
        </EduIxrBloque>
      )}
    </div>
  );
}

function resumenDelDia(total: number, terminadas: number): string {
  return `${total} ${total === 1 ? "cita" : "citas"} de tus estudiantes hoy · ${terminadas} ${
    terminadas === 1 ? "terminada" : "terminadas"
  }`;
}

function FilaCita({ cita, ficha }: { cita: EduAppointmentRow; ficha: boolean }) {
  return (
    <EduIxrFila
      href={ficha ? `/instituto/pacientes/${cita.patientId}` : null}
      nombre={cita.patientName}
      detalle={`${cita.startLabel} · ${cita.chairName} · ${cita.studentName}`}
      derecha={
        <span className={`edu-tag ${EDU_SLOT_TAG_BY_STATUS[cita.status]}`}>
          {EDU_APPOINTMENT_STATUS_LABELS[cita.status]}
        </span>
      }
    />
  );
}
