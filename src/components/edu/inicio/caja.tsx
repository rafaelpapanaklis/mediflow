import Link from "next/link";
import { EDU_SLOT_TAG_BY_STATUS } from "@/lib/edu/agenda-core";
import { EDU_APPOINTMENT_STATUS_LABELS } from "@/lib/edu/types";
import { eduMoney, type EduCorte } from "@/lib/edu/dinero-core";
import type { EduInicioCaja } from "@/lib/edu/inicio";
import type { EduInicioPlan } from "@/lib/edu/inicio-core";
import {
  EduIxrBloque,
  EduIxrCifra,
  EduIxrFila,
  EduIxrLista,
  EduIxrSinDatos,
  EduIxrVacio,
} from "@/components/edu/inicio/piezas";

/**
 * EL INICIO DE CAJA: quién falta por llegar, qué se puede cobrar hoy y cómo
 * está el turno. Todo sale de pantallas que caja ya abre (Agenda, Caja y
 * Corte), con el mismo recorte por sede.
 */
export function EduInicioCajaVista({
  datos,
  plan,
  zonaInstituto,
}: {
  datos: EduInicioCaja;
  plan: Extract<EduInicioPlan, { rol: "caja" }>;
  zonaInstituto: string;
}) {
  const { llegadas, saldos, turno } = datos;
  return (
    <div className="edu-ixr edu-ixr--tres">
      {llegadas && (
        <EduIxrBloque
          id="edu-ixr-llegar"
          titulo="Por llegar"
          tono={
            !llegadas.ok ? null : llegadas.data.pasadas > 0 ? "vigilar" : null
          }
          verTodo={{ href: "/instituto/agenda", label: "Ver la agenda" }}
        >
          {!llegadas.ok ? (
            <EduIxrSinDatos href="/instituto/agenda" donde="Agenda" />
          ) : llegadas.data.total === 0 ? (
            <EduIxrVacio titulo="Hoy no hay citas">
              Cuando agendes una para hoy, aparecerá aquí.
            </EduIxrVacio>
          ) : llegadas.data.porLlegar === 0 ? (
            <EduIxrVacio titulo="No falta nadie por llegar">
              {llegadas.data.total} {llegadas.data.total === 1 ? "cita" : "citas"} hoy
              {llegadas.data.enEspera > 0 ? ` · ${llegadas.data.enEspera} en espera` : ""}.
            </EduIxrVacio>
          ) : (
            <>
              <EduIxrCifra valor={llegadas.data.porLlegar}>
                de {llegadas.data.total} {llegadas.data.total === 1 ? "cita" : "citas"} de hoy
                {llegadas.data.pasadas > 0
                  ? ` · ${llegadas.data.pasadas} ya con la hora pasada`
                  : ""}
                {llegadas.data.enEspera > 0 ? ` · ${llegadas.data.enEspera} en espera` : ""}
              </EduIxrCifra>
              <EduIxrLista>
                {llegadas.data.filas.map(({ cita, pasada }) => (
                  <EduIxrFila
                    key={cita.id}
                    href={plan.fichaPaciente ? `/instituto/pacientes/${cita.patientId}` : null}
                    nombre={cita.patientName}
                    detalle={`${cita.startLabel} · ${cita.chairName} · ${cita.studentName}`}
                    derecha={
                      pasada ? (
                        <span className="edu-tag edu-tag--warn">Ya pasó su hora</span>
                      ) : (
                        <span className={`edu-tag ${EDU_SLOT_TAG_BY_STATUS[cita.status]}`}>
                          {EDU_APPOINTMENT_STATUS_LABELS[cita.status]}
                        </span>
                      )
                    }
                  />
                ))}
              </EduIxrLista>
            </>
          )}
        </EduIxrBloque>
      )}

      {saldos && (
        <EduIxrBloque
          id="edu-ixr-saldos"
          titulo="Por cobrar hoy"
          tono={!saldos.ok ? null : saldos.data.personas > 0 ? "vigilar" : "ok"}
          verTodo={{ href: "/instituto/caja?ver=todos", label: "Ver los cobros" }}
        >
          {!saldos.ok ? (
            <EduIxrSinDatos href="/instituto/caja" donde="Caja" />
          ) : saldos.data.personas === 0 ? (
            <EduIxrVacio titulo="No hay saldos por cobrar hoy">
              Ni de quienes tienen cita hoy ni de los cobros de hoy.
            </EduIxrVacio>
          ) : (
            <>
              <EduIxrCifra valor={eduMoney(saldos.data.totalCents)}>
                {saldos.data.personas} {saldos.data.personas === 1 ? "paciente" : "pacientes"} con
                cita hoy o cobro de hoy
              </EduIxrCifra>
              <EduIxrLista>
                {saldos.data.filas.map((d) => (
                  <EduIxrFila
                    key={d.patientId}
                    href={`/instituto/caja?paciente=${encodeURIComponent(d.patientId)}&ver=todos`}
                    nombre={d.patientName}
                    detalle={`${d.citaLabel ? `Cita a las ${d.citaLabel}` : "Cobro de hoy"}${
                      d.aMeses ? " · tiene pagos a meses" : ""
                    }`}
                    derecha={<span className="edu-ixr__monto">{eduMoney(d.balanceCents)}</span>}
                  />
                ))}
              </EduIxrLista>
              {saldos.data.truncados && (
                <p className="edu-ixr__nota">
                  Hay más cobros con saldo de los que se suman aquí. Revísalos en Caja.
                </p>
              )}
            </>
          )}
        </EduIxrBloque>
      )}

      {turno && (
        <EduIxrBloque
          id="edu-ixr-turno"
          titulo="Turno de caja"
          tono={!turno.ok ? null : turno.data.session ? "ok" : "vigilar"}
          verTodo={{ href: "/instituto/caja/corte", label: "Ver el corte" }}
        >
          {!turno.ok ? (
            <EduIxrSinDatos href="/instituto/caja/corte" donde="Corte de caja" />
          ) : (
            <Turno corte={turno.data} abrir={plan.abrirTurno} zona={zonaInstituto} />
          )}
        </EduIxrBloque>
      )}
    </div>
  );
}

function Turno({ corte, abrir, zona }: { corte: EduCorte; abrir: boolean; zona: string }) {
  const fecha = new Intl.DateTimeFormat("es-MX", {
    timeZone: zona,
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const s = corte.session;
  const otros = corte.otrosTurnos;
  return (
    <>
      {s ? (
        <>
          <EduIxrCifra valor={eduMoney(corte.netCents)}>han entrado en este turno</EduIxrCifra>
          <div className="edu-ixr__cita">
            <p className="edu-ixr__nombre">
              Abierto{s.campusLabel ? ` · ${s.campusLabel}` : ""}
            </p>
            <p className="edu-ixr__sub">
              Desde el {fecha.format(new Date(s.openedAt))} por {s.openedByName}. Fondo inicial{" "}
              {eduMoney(s.openingCents)}.
            </p>
            {corte.spanDays > 1 && (
              <p className="edu-ixr__tags">
                <span className="edu-tag edu-tag--warn">Lleva {corte.spanDays} días abierto</span>
              </p>
            )}
          </div>
        </>
      ) : (
        <EduIxrVacio
          titulo={
            corte.abrirBloqueado && otros.length > 0
              ? `${otros.length} ${otros.length === 1 ? "turno abierto" : "turnos abiertos"}`
              : "No hay turno abierto"
          }
        >
          {corte.abrirBloqueado ??
            "Ábrelo antes de cobrar para que el dinero entre al corte."}
        </EduIxrVacio>
      )}
      {otros.length > 0 && (
        <EduIxrLista>
          {otros.map((t) => (
            <EduIxrFila
              key={t.id}
              nombre={t.campusLabel}
              detalle={`Abierto el ${fecha.format(new Date(t.openedAt))} por ${t.openedByName}`}
            />
          ))}
        </EduIxrLista>
      )}
      {!s && abrir && !corte.abrirBloqueado && (
        <div className="edu-ixr__pie">
          <Link href="/instituto/caja/corte" className="edu-btn edu-btn--ghost">
            Abrir turno
          </Link>
        </div>
      )}
    </>
  );
}
