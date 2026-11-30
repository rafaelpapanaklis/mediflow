"use client";

import { useMemo } from "react";
import {
  Activity,
  CalendarDays,
  IdCard,
  ListChecks,
  Receipt,
  Wallet,
} from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import { fmtMXNdec } from "@/lib/format";
import { textoPagadoPorAdelantado } from "@/lib/dinero/pagado-por-adelantado-texto";
import { isVoidedInvoice } from "@/components/dashboard/billing/invoice-status";
import { useLocale, useT } from "@/i18n/i18n-provider";
import { textosDinero } from "@/lib/dinero/textos";
import { lineaDelCasoTraducida, type ResumenOrtoParaFicha } from "@/lib/orthodontics/resumen-para-ficha";
import { nombreDeProfesional } from "@/lib/nombre-profesional";
import { fechaCorta, fechaConAno, diasHasta } from "./fechas";
import { etiquetaDeCobro } from "./cobros";

/**
 * N-03 (segunda auditoría de uso): lo que de una factura CANCELADA pasó al
 * saldo a favor del paciente (anticipo de una cita cancelada). Es dinero que
 * SÍ se recibió: la ficha decía «$0 pagado · Sin cobros registrados».
 */
function pasoASaldoAFavor(inv: any): number {
  if (!isVoidedInvoice(inv) || !Array.isArray(inv?.payments)) return 0;
  const c = inv.payments
    .filter((p: any) => p?.method === "refund" && p?.refundMethod === "saldo_a_favor")
    .reduce((acc: number, p: any) => acc + Math.round((Number(p.amount) || 0) * 100), 0);
  return c / 100;
}
import s from "./rediseno.module.css";
import { resumenDePlanesActivos, useTextosPlanesActivos } from "./planes-activos";

/**
 * La portada de la ficha, rediseñada.
 *
 * Rafael pidió estas cinco tarjetas por su nombre y todas a la vista, sin
 * bajar: **información del paciente · cobros · citas · estado de cuenta ·
 * tratamiento activo**. Lo que había era una línea de tiempo enorme a la
 * izquierda, una caja de «Antecedentes» a la derecha y el dinero escondido en
 * una columna lateral.
 *
 * El rail derecho NO se monta en esta pantalla con el rediseño encendido: su
 * «Estado de cuenta» es una de las cinco tarjetas, y tenerlo dos veces en el
 * mismo alto era justo lo que hacía que la pantalla se sintiera llena de
 * ruido. Los movimientos (la línea de tiempo) siguen aquí, pero DEBAJO de las
 * cinco: quien abre la ficha viene a ver el estado del paciente, no su
 * historial completo — para eso está Historia clínica.
 */

export interface ResumenProps {
  patient: {
    phone?: string | null;
    email?: string | null;
    bloodType?: string | null;
    insuranceProvider?: string | null;
    notes?: string | null;
    emergencyContactName?: string | null;
    emergencyContactPhone?: string | null;
    emergencyContactRelation?: string | null;
    source?: string | null;
  };
  /** `total` = lo facturado; `plan` (ws1-t2, F3) = costo de los planes de tratamiento ACTIVOS, aparte. */
  /**
   * `saldo` (v7) = lo que se DEBE de verdad: la suma de saldos menos `aunNoSeDebe` (lo aceptado en planes
   * sin hacer y lo de ortodoncia que aún no vence, GET /api/patients/[id]/lo-que-aun-no-se-debe), que se
   * dice aparte, completo (v8: el «Por hacer» de la Cuenta del plan); `pagadoDeLoPorHacer` = de eso, lo ya
   * pagado por adelantado. `credito` = saldo a favor: solo el libro (`patient_credits`).
   */
  /** ws1-t11 (28-nov): `cargando` = lo que se debe aún no es el de las facturas de ahora: «…» y nada de «Además…»; nunca un número que segundos después cambia. */
  finanzas: { total: number; pagado: number; saldo: number; credito: number; plan?: number; aunNoSeDebe?: number; pagadoDeLoPorHacer?: number; cuotasPorVencer?: number; cargando?: boolean; fallo?: boolean; onReintentar?: () => void };
  /* arreglos1 (M1 de t12): `fallo` = la lectura de lo que se debe falló tras sus reintentos: «—» y «No se pudo calcular lo que se debe · Reintentar» (`onReintentar`). */
  citas: any[];
  facturas: any[];
  tratamientos: any[];
  /**
   * El caso de ortodoncia del paciente, ya resumido (`resumenOrtoParaFicha`).
   * Solo llega cuando la sede tiene el módulo y quien mira puede verlo; sin
   * eso es `null` y esta pantalla no pinta nada de ortodoncia.
   */
  casoOrtodoncia?: ResumenOrtoParaFicha | null;
  /** Consultas firmadas del paciente — alimenta el contador de visitas. */
  canViewBilling: boolean;
  canEditPatient: boolean;
  onCobrar: () => void;
  onAgendar: () => void;
  onEditar: () => void;
  onIrA: (tab: string) => void;
  /** La línea de tiempo y la tira de fotos, que ya existen y no se rehacen. */
  movimientos: React.ReactNode;
}

/** Estados de cita, los NUEVE que existen (la ficha vieja conoce cinco y
 *  pinta los otros cuatro como «Pendiente», en amarillo).
 *
 *  La agenda nueva dice lo MISMO de cada estado (`src/lib/agenda-nueva/estados.ts`):
 *  el mismo nombre, y el mismo color allí donde la agenda tiene ese color —
 *  ámbar solo para el paciente que espera en la sala, rojo solo para el que no
 *  vino—. La única diferencia es «Agendada»: aquí violeta, allí la tarjeta
 *  blanca de borde punteado del diseño. `PENDING` es legacy y el servidor lo
 *  trata como SCHEDULED, así que se llama «Agendada» igual que en la agenda.
 *  Un candado en `src/lib/agenda-nueva/__tests__/estados.test.ts` compara este
 *  mapa con el de Citas (patient-detail-client.tsx) y con el de la agenda. */
const ESTADO_CITA: Record<string, { key: string; tono: string }> = {
  PENDING: { key: "pacientesRediseno.cita.agendada", tono: "etiquetaVioleta" },
  SCHEDULED: { key: "pacientesRediseno.cita.agendada", tono: "etiquetaVioleta" },
  CONFIRMED: { key: "pacientesRediseno.cita.confirmada", tono: "etiquetaExito" },
  CHECKED_IN: { key: "pacientesRediseno.cita.registrado", tono: "etiquetaAlerta" },
  IN_CHAIR: { key: "pacientesRediseno.cita.enSillon", tono: "etiquetaVioleta" },
  IN_PROGRESS: { key: "pacientesRediseno.cita.enConsulta", tono: "etiquetaVioleta" },
  COMPLETED: { key: "pacientesRediseno.cita.completada", tono: "etiquetaNeutra" },
  CHECKED_OUT: { key: "pacientesRediseno.cita.salio", tono: "etiquetaNeutra" },
  CANCELLED: { key: "pacientesRediseno.cita.cancelada", tono: "etiquetaNeutra" },
  NO_SHOW: { key: "pacientesRediseno.cita.noAsistio", tono: "etiquetaPeligro" },
};

const CANCELADAS = ["CANCELLED", "NO_SHOW"];

function Tarjeta({
  icono: Icono,
  tonoIcono,
  titulo,
  enlace,
  children,
}: {
  icono: typeof Wallet;
  tonoIcono?: string;
  titulo: string;
  enlace?: { texto: string; onClick: () => void };
  children: React.ReactNode;
}) {
  return (
    <section className={s.tarjeta}>
      <header className={s.tarjetaCabeza}>
        <span className={[s.tarjetaIcono, tonoIcono ?? ""].filter(Boolean).join(" ")}>
          <Icono size={15} strokeWidth={1.75} aria-hidden />
        </span>
        <h2 className={s.tarjetaTitulo}>{titulo}</h2>
        {enlace && (
          <button type="button" className={s.tarjetaEnlace} onClick={enlace.onClick}>
            {enlace.texto}
          </button>
        )}
      </header>
      <div className={s.tarjetaCuerpo}>{children}</div>
    </section>
  );
}

function Vacio({ icono: Icono, titulo, pista }: { icono: typeof Wallet; titulo: string; pista?: string }) {
  return (
    <div className={s.vacio}>
      <span className={s.vacioIcono}>
        <Icono size={17} strokeWidth={1.75} aria-hidden />
      </span>
      <span className={s.vacioTitulo}>{titulo}</span>
      {pista && <span className={s.vacioPista}>{pista}</span>}
    </div>
  );
}

export function Resumen({
  patient,
  finanzas,
  citas,
  facturas,
  tratamientos,
  casoOrtodoncia = null,
  canViewBilling,
  canEditPatient,
  onCobrar,
  onAgendar,
  onEditar,
  onIrA,
  movimientos,
}: ResumenProps) {
  const t = useT();
  const txReembolso = textosDinero(useLocale()).reembolso;

  // La ficha recibe las citas de la MÁS LEJANA a la más vieja (el server las
  // pide `startsAt: desc`). Buscar «la próxima» sobre esa lista sin ordenarla
  // devolvía la cita más lejana en el tiempo: con una cita el 20-oct y otra el
  // 30-nov, la tarjeta marcaba como próxima la de noviembre.
  //
  // Se ordena por `startsAt`, que trae la HORA, y no por el día: con dos citas
  // el mismo día (09:00 y 17:00) ordenar por días las deja empatadas, y como
  // `sort` es estable el empate conservaba el orden de llegada — o sea, la de
  // las 17:00 salía como «la próxima» y la de las 09:00 no salía en ninguna
  // parte. Ese es justo el día que peor puede salir: el que tiene dos citas.
  const instante = (c: any): number => {
    const t = new Date(c.startsAt ?? c.date).getTime();
    return isNaN(t) ? 0 : t;
  };

  const futuras = useMemo(
    () =>
      citas
        .filter((c) => {
          const d = diasHasta(c.date);
          return d !== null && d >= 0 && CANCELADAS.indexOf(c.status) === -1;
        })
        .slice()
        .sort((a, b) => instante(a) - instante(b)),
    [citas],
  );

  const proxima = futuras[0] ?? null;

  // Las demás citas futuras (las de hoy más tarde, la de la semana que viene)
  // se siguen pintando: antes solo se enseñaba la primera y el resto se perdía.
  const otrasFuturas = useMemo(() => futuras.slice(1, 3), [futuras]);

  const anteriores = useMemo(
    () =>
      citas
        .filter((c) => {
          const d = diasHasta(c.date);
          return d !== null && d < 0;
        })
        .slice()
        .sort((a, b) => instante(b) - instante(a))
        .slice(0, 3),
    [citas],
  );

  // Progreso REAL del plan: sesiones con fecha de realizado, no sesiones
  // creadas. Contando las creadas, un plan de 18 con 4 hechas dice «18/18».
  const plan = useMemo(() => {
    const activo = tratamientos.find((p: any) => p.status === "ACTIVE") ?? null;
    if (!activo) return null;
    const sesiones: any[] = Array.isArray(activo.sessions) ? activo.sessions : [];
    const hechas = sesiones.filter((x) => !!x.completedAt).length;
    const total = activo.totalSessions ?? sesiones.length;
    return {
      nombre: activo.name as string,
      hechas,
      total,
      pct: total > 0 ? Math.min(100, Math.round((hechas / total) * 100)) : 0,
      proxima: activo.nextExpectedDate as string | null,
      // `totalCost`, que es como se llama la columna. Con `cost` (que no
      // existe) la fila del costo no se pintaba nunca, y `any[]` hacía que
      // `tsc` no dijera nada.
      costo: typeof activo.totalCost === "number" ? activo.totalCost : null,
    };
  }, [tratamientos]);
  // C-75 (auditoría de uso): con dos planes activos la tarjeta lo dice y da el total, como el estado de cuenta.
  const planesActivos = useMemo(() => resumenDePlanesActivos(tratamientos), [tratamientos]);
  const txPlanes = useTextosPlanesActivos();

  // El caso de ortodoncia cuenta como tratamiento del paciente mientras esté
  // ABIERTO (por colocar, en curso, pausado o en retención). Terminado o
  // abandonado ya no es «tratamiento activo». Antes esta tarjeta solo miraba
  // los planes generales y a un paciente en el mes 2 de 18 le decía «Sin
  // tratamiento activo».
  const casoOrto = casoOrtodoncia && casoOrtodoncia.abierto ? casoOrtodoncia : null;
  const avanceCasoOrto =
    casoOrto && casoOrto.enCurso && casoOrto.mesesTotales > 0
      ? Math.min(100, Math.round((casoOrto.mesActual / casoOrto.mesesTotales) * 100))
      : null;

  const cobros = useMemo(
    () =>
      (facturas || [])
        // Las CANCELADAS fuera, igual que en los totales de la ficha: cancelar
        // NO pone el saldo a cero, así que una factura anulada de $5,000 se
        // pintaba «Pendiente» al lado de un «Estado de cuenta» que decía «sin
        // saldo». Es el mismo defecto que ya costó una vez (MF-0151).
        // N-03: la cancelada cuyo dinero quedó a favor SÍ es un cobro recibido.
        .filter((inv: any) => !isVoidedInvoice(inv) || pasoASaldoAFavor(inv) > 0)
        .slice()
        // Por TIEMPO, no por texto: `createdAt` llega como Date y compararlo
        // en cadena ordenaba por el nombre del día de la semana («Fri» antes
        // que «Mon»), así que los «últimos tres» eran tres cualesquiera.
        .sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 3),
    [facturas],
  );

  const pct = finanzas.total > 0 ? Math.round((finanzas.pagado / finanzas.total) * 100) : 0;
  // F4 de la tercera auditoría (resto de N-03): sin nada facturado vigente, «$0 pagado de
  // $0 facturado · 0 %» contradecía la lista de Cobros de la paciente que SÍ pagó (y su
  // dinero pasó a saldo a favor). Se dice qué pasó, sin barra ni porcentaje.
  const pasadoASaldo = useMemo(
    () => (facturas || []).reduce((acc: number, inv: any) => acc + Math.round(pasoASaldoAFavor(inv) * 100), 0) / 100,
    [facturas],
  );
  const sinCargosVigentes = finanzas.total <= 0;
  const emergencia = [
    patient.emergencyContactName,
    patient.emergencyContactPhone,
    patient.emergencyContactRelation,
  ]
    .filter(Boolean)
    .join(" · ");

  const filaCita = (c: any, esProxima: boolean) => {
    const estado = ESTADO_CITA[c.status] ?? ESTADO_CITA.PENDING;
    // Nombre y apellido, sin «Dr/a.»: no hay campo de tratamiento ni de género
    // y no se adivina por el nombre. Igual que la Agenda.
    const doctor = nombreDeProfesional(c.doctor) || null;
    return (
      <div
        key={c.id}
        className={[s.listaFila, esProxima ? s.listaFilaProxima : ""].filter(Boolean).join(" ")}
      >
        <span
          className={[s.listaPunto, esProxima ? s.listaPuntoProxima : ""].filter(Boolean).join(" ")}
          aria-hidden
        />
        <span className={s.listaCuerpo}>
          <span className={s.listaTitulo}>
            {fechaConAno(c.date)}
            {c.startTime ? ` · ${c.startTime}` : ""}
          </span>
          <span className={s.listaSub}>
            {[c.type, doctor].filter(Boolean).join(" · ") || "—"}
          </span>
        </span>
        <span className={[s.etiqueta, (s as any)[estado.tono]].filter(Boolean).join(" ")}>
          {t(estado.key)}
        </span>
      </div>
    );
  };

  return (
    <div className={s.columna}>
      <div className={s.rejilla3}>
        {/* ── 1. Información del paciente ─────────────────────────── */}
        <Tarjeta
          icono={IdCard}
          titulo={t("pacientesRediseno.resumen.informacion")}
          enlace={canEditPatient ? { texto: t("common.edit"), onClick: onEditar } : undefined}
        >
          <div className={s.filas}>
            <div className={s.fila}>
              <span className={s.filaEtiqueta}>{t("pacientesRediseno.resumen.telefono")}</span>
              <span className={s.filaValor}>{patient.phone || "—"}</span>
            </div>
            <div className={s.fila}>
              <span className={s.filaEtiqueta}>{t("pacientesRediseno.resumen.correo")}</span>
              <span className={s.filaValor}>{patient.email || "—"}</span>
            </div>
            <div className={s.fila}>
              <span className={s.filaEtiqueta}>{t("patients.summary.bloodType")}</span>
              <span className={s.filaValor}>
                {patient.bloodType || (
                  <span className={s.filaValorApagado}>{t("patients.summary.notRegistered")}</span>
                )}
              </span>
            </div>
            <div className={s.fila}>
              <span className={s.filaEtiqueta}>{t("patients.summary.insurance")}</span>
              <span className={s.filaValor}>
                {patient.insuranceProvider || (
                  <span className={s.filaValorApagado}>{t("patients.summary.noInsurance")}</span>
                )}
              </span>
            </div>
            <div className={s.fila}>
              <span className={s.filaEtiqueta}>{t("patients.summary.emergencyContact")}</span>
              <span className={s.filaValor}>
                {emergencia || <span className={s.filaValorApagado}>—</span>}
              </span>
            </div>
            {patient.notes ? (
              <div className={s.fila}>
                <span className={s.filaEtiqueta}>{t("common.notes")}</span>
                <span className={s.filaValor}>{patient.notes}</span>
              </div>
            ) : null}
          </div>
        </Tarjeta>

        {/* ── 2. Estado de cuenta ─────────────────────────────────── */}
        <Tarjeta
          icono={Wallet}
          tonoIcono={finanzas.cargando || finanzas.fallo ? undefined : finanzas.saldo > 0 ? s.tarjetaIconoPeligro : s.tarjetaIconoExito}
          titulo={t("pacientesRediseno.resumen.estadoCuenta")}
          enlace={
            canViewBilling
              ? { texto: t("pacientesRediseno.resumen.verFacturacion"), onClick: () => onIrA("facturacion") }
              : undefined
          }
        >
          {canViewBilling ? (
            <>
              <div
                className={[
                  s.importeGrande,
                  finanzas.cargando || finanzas.fallo ? "" : finanzas.saldo > 0 ? s.importeDeuda : s.importePagado,
                ].join(" ")}
                aria-busy={finanzas.cargando || undefined}
                data-saldo-pendiente
              >
                {/* v15 (t5 de la v14, M2): todas las cifras del bloque con centavos, como la Cuenta del plan. */}
                {finanzas.fallo ? "—" : finanzas.cargando ? "…" : fmtMXNdec(finanzas.saldo)}
              </div>
              <div className={s.pie} style={{ marginTop: 3 }}>
                <span>
                  {finanzas.cargando || finanzas.fallo || finanzas.saldo > 0
                    ? t("pacientesRediseno.resumen.saldoPendiente")
                    : t("pacientesRediseno.resumen.sinSaldo")}
                </span>
              </div>
              {finanzas.fallo && (
                <div className={s.pie} style={{ marginTop: 3 }} data-debe-sin-calcular>
                  <span>
                    {t("patients.sideCards.noSeCalculoDebe")}
                    {finanzas.onReintentar && (
                      <> · <button type="button" className="underline" onClick={finanzas.onReintentar}>{t("patients.sideCards.reintentar")}</button></>
                    )}
                  </span>
                </div>
              )}
              {!finanzas.cargando && !finanzas.fallo && (finanzas.aunNoSeDebe ?? 0) > 0.005 && (
                <div className={s.pie} style={{ marginTop: 3 }} data-aun-no-se-debe>
                  <span>{t("patients.sideCards.aunNoSeDebe", { monto: fmtMXNdec(finanzas.aunNoSeDebe ?? 0) })}</span>
                </div>
              )}
              {/* v12 (t5, m1): con cuotas acordadas manda la mensualidad: aparte, lo que aún no vence (lo que falta pagar).
                  v15: su adelanto ya va sumado en «Pagado por adelantado» de arriba, como en la tarjeta. */}
              {!finanzas.cargando && !finanzas.fallo && (finanzas.cuotasPorVencer ?? 0) > 0.005 && (
                <div className={s.pie} style={{ marginTop: 3 }} data-cuotas-por-vencer>
                  <span>{t("patients.sideCards.cuotasPorVencer", { monto: fmtMXNdec(finanzas.cuotasPorVencer ?? 0) })}</span>
                </div>
              )}
              {/* v16 (t5 de la v15, m1): después de las cuotas, en su línea (no es parte de «Además…»); con Debe, el
                  texto de la tarjeta («… sobre lo hecho»). */}
              {!finanzas.cargando && !finanzas.fallo && (finanzas.pagadoDeLoPorHacer ?? 0) > 0.005 && (
                <div className={s.pie} style={{ marginTop: 3 }} data-pagado-de-lo-por-hacer>
                  <span>{textoPagadoPorAdelantado(t, finanzas.pagadoDeLoPorHacer ?? 0, finanzas.saldo)}</span>
                </div>
              )}
              {sinCargosVigentes ? (
                <div className={s.pie} style={{ marginTop: 6 }} data-sin-cargos>
                  <span>
                    {pasadoASaldo > 0
                      ? txReembolso.sinCargosConSaldo(fmtMXNdec(pasadoASaldo))
                      : txReembolso.sinCargos}
                  </span>
                </div>
              ) : (
                <>
                  <div className={s.barra} aria-hidden>
                    <div
                      className={[s.barraRelleno, finanzas.saldo > 0 ? "" : s.barraRellenoExito]
                        .filter(Boolean)
                        .join(" ")}
                      style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                    />
                  </div>
                  <div className={s.pie}>
                    <span>
                      {t("pacientesRediseno.resumen.pagadoDeTotal", {
                        pagado: fmtMXNdec(finanzas.pagado),
                        total: fmtMXNdec(finanzas.total),
                      })}
                    </span>
                    <span className={s.importe}>{pct}%</span>
                  </div>
                </>
              )}
              {(finanzas.plan ?? 0) > 0 && (
                <div className={s.pie} style={{ marginTop: 6 }}>
                  <span>{t("patients.sideCards.activePlans")}</span>
                  <span className={s.importe}>{fmtMXNdec(finanzas.plan ?? 0)}</span>
                </div>
              )}
              {finanzas.credito > 0 && (
                <div className={s.pie} style={{ marginTop: 6 }}>
                  <span>{t("pacientesRediseno.resumen.saldoAFavor")}</span>
                  <span className={`${s.importe} ${s.importePagado}`}>
                    {fmtMXNdec(finanzas.credito)}
                  </span>
                </div>
              )}
              {/* Sin botón de cobro aquí, a propósito: «Cobrar $X» ya está en
                  la cabecera, en verde y en su sitio de siempre — el tercero de
                  los tres botones que no se tocan. Repetirlo a dos centímetros
                  hacía dudar de si eran dos cobros distintos. Esta tarjeta
                  cuenta el estado; la acción vive donde la gente la busca. */}
            </>
          ) : (
            <Vacio
              icono={Wallet}
              titulo={t("pacientesRediseno.resumen.sinPermisoDinero")}
            />
          )}
        </Tarjeta>

        {/* ── 3. Tratamiento activo ───────────────────────────────── */}
        <Tarjeta
          icono={ListChecks}
          titulo={t("pacientesRediseno.resumen.tratamientoActivo")}
          enlace={{ texto: t("pacientesRediseno.resumen.verPlan"), onClick: () => onIrA("tratamiento") }}
        >
          {plan ? (
            <>
              <div className={s.filaValor} style={{ textAlign: "left", fontSize: 15, marginBottom: 2 }}>
                {plan.nombre}
              </div>
              <div className={s.pie}>
                <span>
                  {t("pacientesRediseno.resumen.sesionesHechas", {
                    hechas: plan.hechas,
                    total: plan.total,
                  })}
                </span>
                <span className={s.importe}>{plan.pct}%</span>
              </div>
              <div className={s.barra} aria-hidden>
                <div className={s.barraRelleno} style={{ width: `${plan.pct}%` }} />
              </div>
              <div className={s.filas} style={{ marginTop: 8 }}>
                <div className={s.fila}>
                  <span className={s.filaEtiqueta}>{t("pacientesRediseno.resumen.proximaSesion")}</span>
                  <span className={s.filaValor}>
                    {plan.proxima ? fechaConAno(plan.proxima) : "—"}
                  </span>
                </div>
                {plan.costo !== null && (
                  <div className={s.fila}>
                    <span className={s.filaEtiqueta}>{t("pacientesRediseno.resumen.costoPlan")}</span>
                    <span className={`${s.filaValor} ${s.importe}`}>{fmtMXNdec(plan.costo)}</span>
                  </div>
                )}
                {planesActivos.otros > 0 && (
                  <div className={s.fila} data-planes-activos>
                    <span className={s.filaEtiqueta}>
                      {txPlanes.masPlanes(planesActivos.otros)} · {txPlanes.totalActivos}
                    </span>
                    <span className={`${s.filaValor} ${s.importe}`}>{fmtMXNdec(planesActivos.totalCosto)}</span>
                  </div>
                )}
                {/* Plan general Y caso de ortodoncia: el plan manda, como
                    siempre, y el caso va debajo en una línea con su puerta. */}
                {casoOrto && (
                  <div className={s.fila}>
                    <span className={s.filaEtiqueta}>
                      {t("pacientesRediseno.casoOrto.titulo")}
                      {" · "}
                      {lineaDelCasoTraducida(casoOrto, t, { conFase: false })}
                    </span>
                    <button type="button" className={s.tarjetaEnlace} onClick={() => onIrA("ortodoncia")}>
                      {t("pacientesRediseno.casoOrto.abrir")}
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : casoOrto ? (
            <>
              <div className={s.filaValor} style={{ textAlign: "left", fontSize: 15, marginBottom: 2 }}>
                {t("pacientesRediseno.casoOrto.titulo")}
              </div>
              <div className={s.pie}>
                <span>{lineaDelCasoTraducida(casoOrto, t)}</span>
                {avanceCasoOrto !== null && <span className={s.importe}>{avanceCasoOrto}%</span>}
              </div>
              {avanceCasoOrto !== null && (
                <div className={s.barra} aria-hidden>
                  <div className={s.barraRelleno} style={{ width: `${avanceCasoOrto}%` }} />
                </div>
              )}
              <button
                type="button"
                className={s.boton}
                style={{ marginTop: 12 }}
                onClick={() => onIrA("ortodoncia")}
              >
                {t("pacientesRediseno.casoOrto.abrir")}
              </button>
            </>
          ) : (
            <Vacio
              icono={ListChecks}
              titulo={t("pacientesRediseno.resumen.sinTratamiento")}
              pista={t("pacientesRediseno.resumen.sinTratamientoPista")}
            />
          )}
        </Tarjeta>
      </div>

      <div className={s.rejilla2}>
        {/* ── 4. Citas ────────────────────────────────────────────── */}
        <Tarjeta
          icono={CalendarDays}
          titulo={t("pacientesRediseno.resumen.citas")}
          enlace={{ texto: t("pacientesRediseno.resumen.verTodas"), onClick: () => onIrA("agenda") }}
        >
          {proxima || anteriores.length > 0 ? (
            <div className={s.lista}>
              {proxima && filaCita(proxima, true)}
              {otrasFuturas.map((c) => filaCita(c, false))}
              {anteriores.slice(0, Math.max(1, 3 - otrasFuturas.length)).map((c) => filaCita(c, false))}
            </div>
          ) : (
            <Vacio icono={CalendarDays} titulo={t("pacientesRediseno.resumen.sinCitas")} />
          )}
          <button
            type="button"
            className={s.boton}
            style={{ marginTop: 12, alignSelf: "flex-start" }}
            onClick={onAgendar}
          >
            <CalendarDays size={14} strokeWidth={1.75} aria-hidden />
            {proxima
              ? t("pacientesRediseno.resumen.reagendar")
              : t("pacientesRediseno.resumen.agendar")}
          </button>
        </Tarjeta>

        {/* ── 5. Cobros ───────────────────────────────────────────── */}
        <Tarjeta
          icono={Receipt}
          titulo={t("pacientesRediseno.resumen.cobros")}
          enlace={
            canViewBilling
              ? { texto: t("pacientesRediseno.resumen.verFacturacion"), onClick: () => onIrA("facturacion") }
              : undefined
          }
        >
          {!canViewBilling ? (
            <Vacio icono={Receipt} titulo={t("pacientesRediseno.resumen.sinPermisoDinero")} />
          ) : cobros.length > 0 ? (
            <div className={s.lista}>
              {cobros.map((inv: any) => {
                // La etiqueta la decide la MISMA función que en Facturación
                // (el estado de la factura), no el saldo: una factura a medio
                // pagar es «Parcial» aquí y allá.
                const etiqueta = etiquetaDeCobro(inv);
                const aFavor = pasoASaldoAFavor(inv);
                const pagada = etiqueta.saldada || aFavor > 0;
                return (
                  <div key={inv.id} className={s.listaFila}>
                    <span
                      className={`${s.listaPunto} ${pagada ? s.listaPuntoExito : s.listaPuntoDeuda}`}
                      aria-hidden
                    />
                    <span className={s.listaCuerpo}>
                      <span className={s.listaTitulo}>{inv.invoiceNumber}</span>
                      <span className={s.listaSub}>{fechaCorta(inv.createdAt)}</span>
                    </span>
                    <span className={`${s.listaDerecha} ${s.importe}`}>
                      {formatCurrency(aFavor > 0 ? aFavor : inv.total ?? 0)}
                      <span
                        className={[s.etiqueta, (s as any)[aFavor > 0 ? "etiquetaExito" : etiqueta.clase]].filter(Boolean).join(" ")}
                        style={{ marginLeft: 8 }}
                      >
                        {aFavor > 0 ? txReembolso.pasoASaldo : t(etiqueta.labelKey)}
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <Vacio icono={Receipt} titulo={t("pacientesRediseno.resumen.sinCobros")} />
          )}
        </Tarjeta>
      </div>

      {/* Los movimientos del paciente — debajo de las cinco tarjetas. */}
      <Tarjeta
        icono={Activity}
        titulo={t("pacientesRediseno.resumen.movimientos")}
        enlace={{ texto: t("pacientesRediseno.resumen.verHistoria"), onClick: () => onIrA("historia") }}
      >
        {movimientos}
      </Tarjeta>
    </div>
  );
}
