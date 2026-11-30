"use client";

import { fechaPanel } from "@/lib/formato-fecha-panel";
import { Calendar, CheckCircle2, Clock, CreditCard, Edit, Hourglass, ListChecks, Pill, Plus, Trash2 } from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import { useLocale, useT } from "@/i18n/i18n-provider";
import { resumenDeDescripcion } from "@/components/dashboard/plan-tratamiento-rediseno/plan-clinico";
import { lineaDelCasoTraducida, type ResumenOrtoParaFicha } from "@/lib/orthodontics/resumen-para-ficha";
import { RaizExpediente } from "./raiz";
import { CuentaDelPlan, cuentaConAlgo, type CuentasDelPaciente } from "./cuenta-del-plan";
import { ConvertirEnPresupuesto, type PresupuestoDelPlan } from "@/components/dashboard/plan-a-presupuesto/convertir-en-presupuesto";
import { AgendarLoPendiente } from "@/components/dashboard/plan-a-agenda/agendar-lo-pendiente";
import { ProcedimientosDelPlan, useFilasDePlanes } from "./procedimientos-del-plan";
import type { PlanConCuenta } from "@/lib/treatments/sin-doble-cobro";
import type { CitaElegidaParaLaNota } from "@/lib/treatments/cita-del-hecho";
import s from "./expediente.module.css";

/**
 * Plan de tratamiento, con el diseño nuevo. La MISMA información que el
 * apartado de siempre (patient-detail-client.tsx, «TAB: PLAN DE
 * TRATAMIENTO»): los tres contadores, y por cada plan su nombre, doctor,
 * descripción, estado, avance en sesiones, costo, intervalo, pendientes y
 * próxima fecha, con Editar y Eliminar para quien puede. Solo cambia la
 * ropa: las ventanas de Nuevo/Ver/Editar plan siguen siendo las del padre y
 * se abren por los mismos callbacks.
 *
 * Las sesiones HECHAS son las que tienen `completedAt` (N8, MAPA-pacientes
 * §9), igual que el camino viejo hace ya con la bandera encendida.
 */

export interface PlanTratamientoProps {
  tratamientos: any[];
  puedeEditar: boolean;
  onNuevo: () => void;
  onVer: (plan: any) => void;
  onEditar: (plan: any) => void;
  onEliminar: (plan: any) => void;
  /**
   * El caso de ortodoncia del paciente, ya resumido (`resumenOrtoParaFicha`).
   * Solo llega con el módulo y los permisos; sin eso es `null` y aquí no se
   * pinta nada de ortodoncia. El caso NO es un plan general: no entra en los
   * contadores ni en la lista, va en su propia fila con la puerta a su pestaña.
   */
  casoOrtodoncia?: ResumenOrtoParaFicha | null;
  onAbrirCaso?: () => void;
  /**
   * ws1-t12 · fase 2: la cuenta de cada plan (GET /api/treatments/cuentas), solo con `billing.view`.
   * `undefined` = no se pide (sin permiso): no se pinta nada de dinero más que el costo de siempre.
   */
  cuentas?: CuentasDelPaciente | null;
  cargandoCuentas?: boolean;
  /** «Abonar al plan»: abre «Cobrar hoy», que abona a la nota del plan. */
  onCobrarPlan?: () => void;
  /** v7: «Cerrar plan» cambió estas notas; la ficha relee cuentas y facturas sin esperar al refresco. */
  onCuentaCambio?: (invoiceIds: string[]) => void;
  /** v14: la cuenta de un plan tal como la devolvió «Hecho», «Deshacer» o «Cerrar plan» (se pinta al momento). */
  onCuentaNueva?: (cuenta: PlanConCuenta) => void;
  /**
   * v11 (27-oct): «Hecho» desde la tarjeta del plan. `patientId` para leer sus filas; `puedeMarcarHecho`
   * = `treatments.edit` o SUPER_ADMIN (el servidor lo vuelve a mirar, y al doctor lo acota a sus planes);
   * `refresco` cambia cuando la ficha relee planes y cuentas.
   */
  patientId?: string;
  puedeMarcarHecho?: boolean;
  refresco?: unknown;
  /** v17: «Hecho» en una cita sin nota clínica → escribirla (solo si quien marca puede escribir notas). v18: ligada a esa cita. */
  onEscribirNota?: (cita: CitaElegidaParaLaNota) => void;
  /**
   * v17 (decisión 3 de Rafael): «Convertir en presupuesto» también en la tarjeta, junto a «Abonar al plan».
   * Solo llega con `billing.create` + `treatments.view` (lo de hoy); abre el presupuesto creado o el que ya había.
   */
  onAbrirPresupuesto?: (q: PresupuestoDelPlan) => void;
  /** El doctor solo convierte SUS planes (el servidor no le encuentra los de otro): sin botón en los ajenos. */
  usuario?: { id: string; esDoctor: boolean };
}

const ESTADO_PLAN: Record<string, { labelKey: string; tono: string }> = {
  ACTIVE:    { labelKey: "patients.treatmentStatus.active",    tono: "etiquetaExito" },
  COMPLETED: { labelKey: "patients.treatmentStatus.completed", tono: "etiquetaNeutra" },
  ABANDONED: { labelKey: "patients.treatmentStatus.abandoned", tono: "etiquetaPeligro" },
  PAUSED:    { labelKey: "patients.treatmentStatus.paused",    tono: "etiquetaAlerta" },
};

/**
 * La ventana nueva escribe en `description` el plan clínico entero (varias
 * líneas que empiezan con «▸ »). En la tarjeta caben el diagnóstico (si lo
 * hay) y TODAS sus fases con su subtotal (ws1-t10: antes, sin diagnóstico,
 * salía solo «Fase I · Higiénica — $…»); el plan completo se lee al abrirlo.
 * Una descripción de las de antes (una frase) se pinta tal cual.
 */
function ResumenDescripcion({ descripcion }: { descripcion: string }) {
  const { texto, fases } = resumenDeDescripcion(descripcion);
  return (
    <>
      {texto && <div className={s.planDescripcion}>{texto}</div>}
      {fases.length > 0 && (
        <div className={`${s.planDescripcion} ${s.planFases}`} data-fases-del-plan>
          {fases.map((f, i) => <span key={i}>{f}</span>)}
        </div>
      )}
    </>
  );
}

const sesionesHechas = (sesiones: any[] | undefined) =>
  (sesiones ?? []).filter((x: any) => x.completedAt).length;

export function PlanTratamiento({
  tratamientos: tratamientosDelServidor, puedeEditar, onNuevo, onVer, onEditar, onEliminar, casoOrtodoncia = null, onAbrirCaso,
  cuentas, cargandoCuentas, onCobrarPlan, onCuentaCambio, onCuentaNueva, patientId, puedeMarcarHecho = false, refresco,
  onEscribirNota, onAbrirPresupuesto, usuario,
}: PlanTratamientoProps) {
  const t = useT();
  const locale = useLocale();
  const filasDePlanes = useFilasDePlanes(patientId, refresco);

  // Abierto = por colocar, en curso, pausado o en retención. Un caso terminado
  // o abandonado se consulta en su pestaña; aquí ya no es un tratamiento vivo.
  const casoOrto = casoOrtodoncia && casoOrtodoncia.abierto ? casoOrtodoncia : null;

  // v7 (QA de t12): tras «Cerrar plan» la cuenta recién leída ya dice que el plan está cancelado, y el
  // plan del servidor llega después (con el refresco). Mientras, manda la cuenta: no se queda «Activo».
  const tratamientos = tratamientosDelServidor.map((p: any) =>
    cuentas?.get(p.id)?.estado === "ABANDONED" && p.status !== "ABANDONED" ? { ...p, status: "ABANDONED" } : p,
  );

  const activos = tratamientos.filter((p: any) => p.status === "ACTIVE");
  const pendientesTotal = activos.reduce(
    (acc: number, p: any) => acc + Math.max(0, (p.totalSessions || 0) - sesionesHechas(p.sessions)),
    0,
  );
  const completados = tratamientos.filter((p: any) => p.status === "COMPLETED").length;

  return (
    <RaizExpediente>
      <div className={s.columna}>
        <header className={s.cabecera}>
          <span className={s.cabeceraIcono}>
            <ListChecks size={16} strokeWidth={1.75} aria-hidden />
          </span>
          <h2 className={`${s.titulo} ${s.tituloConAccionAncha}`}>{t("planTratamiento.lista.titulo")}</h2>
          {puedeEditar && (
            <div className={s.acciones}>
              <button type="button" className={`${s.boton} ${s.botonPrincipal}`} onClick={onNuevo}>
                <Plus size={14} strokeWidth={2} aria-hidden />
                {t("planTratamiento.lista.nuevo")}
              </button>
            </div>
          )}
        </header>

        {tratamientos.length > 0 && (
          <div className={s.kpis}>
            <div className={s.kpi}>
              <span className={s.kpiIcono}><Hourglass size={16} strokeWidth={1.75} aria-hidden /></span>
              <div>
                <div className={s.kpiCifra}>{pendientesTotal}</div>
                <div className={s.kpiEtiqueta}>{t("patients.treatment.pendingSessions")}</div>
              </div>
            </div>
            <div className={s.kpi}>
              <span className={`${s.kpiIcono} ${s.kpiIconoExito}`}><Clock size={16} strokeWidth={1.75} aria-hidden /></span>
              <div>
                <div className={s.kpiCifra}>{activos.length}</div>
                <div className={s.kpiEtiqueta}>{t("patients.treatment.active")}</div>
              </div>
            </div>
            <div className={s.kpi}>
              <span className={`${s.kpiIcono} ${s.kpiIconoNeutro}`}><CheckCircle2 size={16} strokeWidth={1.75} aria-hidden /></span>
              <div>
                <div className={s.kpiCifra}>{completados}</div>
                <div className={s.kpiEtiqueta}>{t("patients.treatment.completed")}</div>
              </div>
            </div>
          </div>
        )}

        {casoOrto && (
          <section className={s.tarjeta} style={{ padding: "14px 18px" }}>
            <div className={s.planCabeza} style={{ marginBottom: 0, alignItems: "center" }}>
              <div>
                <div className={s.planNombre}>{t("pacientesRediseno.casoOrto.titulo")}</div>
                <div className={s.planSub}>{lineaDelCasoTraducida(casoOrto, t)}</div>
              </div>
              {onAbrirCaso && (
                <div className={s.planLado}>
                  <button type="button" className={`${s.boton} ${s.botonChico}`} onClick={onAbrirCaso}>
                    {t("pacientesRediseno.casoOrto.abrir")}
                  </button>
                </div>
              )}
            </div>
          </section>
        )}

        {tratamientos.length === 0 ? (
          <section className={s.tarjeta}>
            <div className={s.vacio}>
              <span className={s.vacioIcono}><Pill size={17} strokeWidth={1.75} aria-hidden /></span>
              {/* Con caso de ortodoncia, el paciente SÍ tiene tratamiento: lo
                  que no tiene son planes generales, y eso es lo que se dice. */}
              <div className={s.vacioTitulo}>
                {casoOrto ? t("pacientesRediseno.casoOrto.sinPlanesGenerales") : t("planTratamiento.lista.vacio")}
              </div>
              {puedeEditar && (
                <button type="button" className={s.enlace} onClick={onNuevo}>
                  {t("planTratamiento.lista.crearPrimero")}
                </button>
              )}
            </div>
          </section>
        ) : tratamientos.map((plan: any) => {
          const hechas = sesionesHechas(plan.sessions);
          const pct = plan.totalSessions > 0 ? Math.round((hechas / plan.totalSessions) * 100) : 0;
          const pendientes = Math.max(0, (plan.totalSessions || 0) - hechas);
          const estado = ESTADO_PLAN[plan.status] ?? ESTADO_PLAN.ACTIVE;
          const cuentaDelPlan = cuentas?.get(plan.id);
          // v17 (decisión 3): «Convertir en presupuesto» a la vista. No sale si el plan ya tiene nota de cobro
          // (ya está aceptado: no se crean dos caminos de cobro), ni cerrado o terminado, ni mientras no se sabe
          // (cuentas cargando). Con un presupuesto vivo (borrador, presentado o aceptado) la ventana ofrece
          // abrirlo en vez de crear otro, como hoy. El componente y el permiso son los de «Ver plan».
          const conPresupuesto = !!onAbrirPresupuesto
            && plan.status !== "ABANDONED" && plan.status !== "COMPLETED"
            && !(cuentas === null && cargandoCuentas)
            && !(cuentaDelPlan && cuentaDelPlan.notas.length > 0)
            && !(usuario?.esDoctor && plan.doctorId !== usuario.id);
          const botonPresupuesto = conPresupuesto ? (
            <ConvertirEnPresupuesto
              planId={plan.id}
              planCosto={Number(plan.totalCost) || 0}
              onAbrirPresupuesto={onAbrirPresupuesto!}
              claseBoton={`${s.boton} ${s.botonChico}`}
            />
          ) : null;
          // Va dentro de «Cuenta del plan» cuando esta se pinta; si no (sin ver dinero, plan sin cifras), en su fila.
          const presupuestoEnLaCuenta = cuentas !== undefined && cuentaConAlgo(cuentaDelPlan);
          return (
            <div
              key={plan.id}
              role="button"
              tabIndex={0}
              onClick={() => onVer(plan)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onVer(plan); } }}
              className={`${s.tarjeta} ${s.plan}`}
            >
              <div className={s.planCabeza}>
                <div>
                  <div className={s.planNombre}>{plan.name}</div>
                  <div className={s.planSub}>
                    {t("patients.doctorPrefix")} {plan.doctor?.firstName} {plan.doctor?.lastName}
                  </div>
                  {plan.description && <ResumenDescripcion descripcion={plan.description} />}
                </div>
                <div className={s.planLado}>
                  <span className={`${s.etiqueta} ${(s as Record<string, string>)[estado.tono]}`}>{t(estado.labelKey)}</span>
                  {puedeEditar && (
                    <>
                      <button
                        type="button"
                        className={s.icono}
                        onClick={(e) => { e.stopPropagation(); onEditar(plan); }}
                        aria-label={t("patients.treatment.editAria", { name: plan.name })}
                        title={t("patients.treatment.editBtn")}
                      >
                        <Edit size={15} strokeWidth={1.75} aria-hidden />
                      </button>
                      <button
                        type="button"
                        className={`${s.icono} ${s.iconoPeligro}`}
                        onClick={(e) => { e.stopPropagation(); onEliminar(plan); }}
                        aria-label={t("patients.treatment.deletePlanAria", { name: plan.name })}
                        title={t("patients.treatment.deletePlanTitle")}
                      >
                        <Trash2 size={15} strokeWidth={1.75} aria-hidden />
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className={s.progreso}>
                <div className={s.barra}>
                  <div
                    className={`${s.barraRelleno} ${plan.status === "COMPLETED" ? s.barraRellenoExito : ""}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <span className={s.progresoCifra}>{hechas}/{plan.totalSessions}</span>
              </div>

              <div className={s.planDatos}>
                <span className={s.planDato}>
                  <CreditCard size={12} strokeWidth={1.75} aria-hidden /> {formatCurrency(plan.totalCost)}
                </span>
                <span className={s.planDato}>
                  <Calendar size={12} strokeWidth={1.75} aria-hidden /> {t("patients.treatment.everyDays", { days: plan.sessionIntervalDays })}
                </span>
                {pendientes > 0 && plan.status === "ACTIVE" && (
                  <span className={`${s.planDato} ${s.planDatoActivo}`}>
                    <Hourglass size={12} strokeWidth={1.75} aria-hidden /> {t("patients.treatment.pendingCount", { count: pendientes })}
                  </span>
                )}
                {plan.nextExpectedDate && (
                  <span className={s.planDato}>
                    <Clock size={12} strokeWidth={1.75} aria-hidden /> {t("patients.treatment.next", { date: fechaPanel(plan.nextExpectedDate, null, locale) })}
                  </span>
                )}
              </div>
              {/* Un plan cancelado conserva su nota: su saldo se sigue viendo (y abonando). */}
              {cuentas !== undefined && (
                <CuentaDelPlan cuenta={cuentaDelPlan} cargando={cargandoCuentas && !cuentas} onCobrar={onCobrarPlan} puedeCerrar={puedeEditar} onCambio={onCuentaCambio} onCuenta={onCuentaNueva} presupuesto={presupuestoEnLaCuenta ? botonPresupuesto : null} />
              )}
              {botonPresupuesto && !presupuestoEnLaCuenta && (
                <div className={s.planAgendar} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} data-presupuesto-plan={plan.id}>
                  {botonPresupuesto}
                </div>
              )}
              {/* v11: los procedimientos, con «Hecho» y «Deshacer» (lo hecho pasa a «Debe» al momento). */}
              <ProcedimientosDelPlan
                planId={plan.id}
                estadoDelPlan={plan.status}
                filas={filasDePlanes.filas.get(plan.id)}
                puede={puedeMarcarHecho}
                debeSigueLoHecho={!!cuentas?.get(plan.id) && !cuentas.get(plan.id)!.aCuotas}
                onFilas={(filas) => filasDePlanes.poner(plan.id, filas)}
                onCuenta={onCuentaNueva}
                onCambio={() => onCuentaCambio?.([])}
                onEscribirNota={onEscribirNota}
              />
              {/* Fase 2 · C: «Agendar lo pendiente» (se esconde solo). La tarjeta entera abre el plan:
                  ni el clic ni el teclado de aquí (ni de la hoja que abre) llegan a ella. */}
              {plan.status === "ACTIVE" && (
                <div className={s.planAgendar} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                  <AgendarLoPendiente planId={plan.id} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </RaizExpediente>
  );
}
