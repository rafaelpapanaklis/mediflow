"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { EduModal } from "@/components/edu/edu-modal";
import { eduRequest } from "@/components/edu/edu-http";
import {
  eduCorteMethodsVisibles,
  eduCorteTerminalCents,
  eduMoney,
  type EduCashSessionRow,
  type EduCorte,
  type EduCorteGrupo,
} from "@/lib/edu/dinero-core";
import { EDU_PAYMENT_METHOD_LABELS } from "@/lib/edu/types";

/**
 * /instituto/caja/corte — EL CORTE DEL TURNO.
 *
 * ═══════════════════════════════════════════════════════════════════════
 * 🔴 UN CORTE ES DE TURNO, NO DE DÍA. La ventana va de la apertura a
 * ahora. Si nadie corta en tres días, la ventana son tres días — y esta
 * pantalla lo DICE, con las fechas escritas, en vez de titular "hoy" unos
 * datos que no son de hoy.
 *
 * Es la lección que costó un bug en el producto dental: la lista y los
 * totales salían de la ventana del turno y la pantalla los llamaba "ventas
 * del día". Cuando el turno cruzaba la medianoche, todo el mundo leía mal
 * el mismo número.
 * ═══════════════════════════════════════════════════════════════════════
 */
export interface EduCorteScreenProps {
  /** Diseño A · la frase de la cabecera: la arma la página y se pinta aquí. */
  lead: ReactNode;
  corte: EduCorte;
  /** Fechas ya formateadas EN EL SERVIDOR, en la zona del instituto. */
  labels: {
    openedAt: string | null;
    previous: Record<string, { openedAt: string; closedAt: string }>;
    /** Los turnos abiertos en otras sedes, con su hora ya escrita. */
    otros: Record<string, string>;
  };
  canCorte: boolean;
}

export function EduCorteScreen({ lead, corte, labels, canCorte }: EduCorteScreenProps) {
  const router = useRouter();
  const [, startNav] = useTransition();
  const [abrir, setAbrir] = useState(false);
  const [cerrar, setCerrar] = useState(false);
  const [fondo, setFondo] = useState(false);
  /** El corte cerrado que se está reimprimiendo, si hay. */
  const [reimprimir, setReimprimir] = useState<EduCashSessionRow | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  function recargar(mensaje: string) {
    setFlash(mensaje);
    startNav(() => router.refresh());
  }

  const { session, methods, expectedCashCents, netCents, refundedCents } = corte;
  // Los renglones que se pintan: los cobrables siempre (también en cero) y
  // el legado "Tarjeta (sin especificar)" solo si de verdad hubo
  // movimientos con él — un renglón permanente en cero de algo que ya
  // nadie puede elegir es ruido en la hoja que se firma.
  const visibles = eduCorteMethodsVisibles(methods);
  // La TERMINAL: débito + crédito + el legado, en neto. Es el número que
  // se compara contra el corte que imprime la terminal bancaria, y que
  // desde que hay dos renglones de tarjeta habría que sumar de cabeza.
  const terminalCents = eduCorteTerminalCents(methods);

  return (
    <>
      {/* ── Diseño A · LA CABECERA, con las acciones de la pantalla ─────
          Con turno abierto la llena es «Cerrar turno»; «Corregir fondo» y
          «Volver a Caja» van con borde. Sin turno, la llena es el «Abrir
          turno» del estado vacío de abajo, así que aquí solo queda volver. */}
      <header className="edu-pagehead">
        <div>
          <h1 className="edu-page__title">Corte de caja</h1>
          <p className="edu-page__lead">{lead}</p>
        </div>
        <div className="edu-pagehead__actions">
          <Link href="/instituto/caja" className="edu-btn edu-btn--ghost">
            Volver a Caja
          </Link>
          {session && canCorte && (
            <>
              {/* 🔴 H-51 · CORREGIR EL FONDO. «Fondo con "1000" en vez de
                  "100": todo el turno espera $900 de más», y no había
                  dónde arreglarlo salvo cerrar con un descuadre falso.
                  Solo mientras el turno está ABIERTO: un corte firmado
                  no se reescribe. */}
              <button type="button" className="edu-btn edu-btn--ghost" onClick={() => setFondo(true)}>
                Corregir fondo
              </button>
              <button type="button" className="edu-btn edu-btn--primary" onClick={() => setCerrar(true)}>
                Cerrar turno
              </button>
            </>
          )}
        </div>
      </header>

      {flash && (
        <div className="edu-banner edu-alert--ok" role="status">
          <div>
            <p className="edu-banner__title">{flash}</p>
          </div>
        </div>
      )}

      {/* ══ 🔴 Ola C · H-09 · LOS TURNOS ABIERTOS EN OTRAS SEDES ═══════
          Desde que el turno es POR SEDE, «no hay turno abierto» dejó de
          ser una sola cosa: puede no haberlo aquí y llevar seis horas
          abierto en el campus de al lado. Sin este aviso, quien abre caja
          en Sur se entera al cuadrar — que es tarde. */}
      {corte.otrosTurnos.length > 0 && (
        <div className="edu-banner edu-banner--warn" role="status">
          <div>
            <p className="edu-banner__title">
              {corte.otrosTurnos.length === 1
                ? "Hay otro turno de caja abierto"
                : `Hay ${corte.otrosTurnos.length} turnos de caja abiertos en otras sedes`}
            </p>
            <p className="edu-banner__detail">
              {corte.otrosTurnos
                .map((t) => `${t.campusLabel}: lo abrió ${t.openedByName} el ${labels.otros[t.id] ?? "—"}`)
                .join(" · ")}
              . Cada sede cuadra el suyo: lo que ves aquí es solo tu cajón.
            </p>
          </div>
        </div>
      )}

      {!session ? (
        <div className="edu-empty">
          <p className="edu-empty__title">
            {corte.campusLabel
              ? `No hay ningún turno de caja abierto en ${corte.campusLabel}`
              : "No hay ningún turno de caja abierto"}
          </p>
          <p className="edu-empty__detail">
            Abre uno al empezar el día o el turno, con el fondo que haya en el cajón. Se puede
            cobrar sin turno abierto —el corte no es un peaje— pero esos cobros no entran en ningún
            corte.
          </p>
          {/* 🔴 DESHABILITADO **CON MOTIVO**, nunca un botón que no hace
              nada: con varias sedes y ninguna elegida, el servidor rebota
              porque un fondo de caja es el de UN cajón. Se dice aquí, con
              la frase entera, en vez de dejar que el clic falle. */}
          {canCorte &&
            (corte.abrirBloqueado ? (
              <>
                <button
                  type="button"
                  className="edu-btn edu-btn--primary edu-btn--sm"
                  disabled
                  aria-describedby="edu-turno-bloqueo"
                >
                  Abrir turno
                </button>
                <p className="edu-note" id="edu-turno-bloqueo">
                  {corte.abrirBloqueado}
                </p>
              </>
            ) : (
              <button
                type="button"
                className="edu-btn edu-btn--primary edu-btn--sm"
                onClick={() => setAbrir(true)}
              >
                Abrir turno
              </button>
            ))}
        </div>
      ) : (
        <>
          <div className="edu-caja-turno">
            <div className="edu-caja-turno__txt">
              <p className="edu-caja-turno__tit">
                {/* 🔴 H-09 · DE QUÉ SEDE ES ESTE TURNO, en el título. Un
                    turno SIN sede no es un hueco: es «el turno del
                    instituto», el que recoge lo que cobran todas las sedes
                    y el que son todos los anteriores a esta ola. Quien
                    cuadra tiene que poder distinguirlos de un vistazo,
                    porque el arqueo de uno y el del otro no significan lo
                    mismo. */}
                Turno {session.campusLabel ? `de ${session.campusLabel}` : "del instituto"} abierto
                el {labels.openedAt}
              </p>
              <p className="edu-caja-turno__det">
                Lo abrió {session.openedByName} con {eduMoney(session.openingCents)} de fondo.
                {/* H-54 · la nota de la apertura, a la vista mientras el
                    turno está vivo: es donde se explica el fondo raro. */}
                {session.notes ? ` Nota: ${session.notes}` : ""}
                {!session.campusLabel && corte.otrosTurnos.length === 0 && corte.porSede.length > 1 && (
                  <>
                    {" "}
                    <strong>
                      Este turno no es de una sede: está recogiendo lo que cobran todas. Ciérralo y
                      a partir del siguiente cada sede tendrá el suyo.
                    </strong>
                  </>
                )}
                {corte.spanDays > 1 && (
                  <>
                    {" "}
                    <strong>
                      Este turno lleva {corte.spanDays} días naturales abiertos: lo que ves NO es
                      &quot;lo de hoy&quot;.
                    </strong>
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="edu-kpis edu-caja-cifras">
            <div className="edu-kpi">
              <span className="edu-kpi__label">Efectivo esperado en el cajón</span>
              <span className="edu-kpi__value">{eduMoney(expectedCashCents)}</span>
              <span className="edu-kpi__note">
                Fondo {eduMoney(session.openingCents)} + efectivo cobrado − efectivo devuelto
              </span>
            </div>
            <div className="edu-kpi">
              <span className="edu-kpi__label">Entró en el turno (todos los métodos)</span>
              <span className="edu-kpi__value">{eduMoney(netCents)}</span>
              {refundedCents > 0 && (
                <span className="edu-kpi__note">
                  Ya descontadas {eduMoney(refundedCents)} de devoluciones
                </span>
              )}
            </div>
            <div className="edu-kpi">
              <span className="edu-kpi__label">Cobros emitidos</span>
              <span className="edu-kpi__value">{corte.chargeCount}</span>
              <span className="edu-kpi__note">
                {eduMoney(corte.chargedCents)} · quedan {eduMoney(corte.pendingCents)} por cobrar
              </span>
            </div>
          </div>

          <section className="edu-section">
            <div className="edu-section__head">
              <div>
                <h2 className="edu-section__title">Por método de pago</h2>
                <p className="edu-section__lead">
                  Lo cobrado y lo devuelto van en columnas distintas a propósito: un solo neto
                  esconde que hubo que devolver dinero, que es justo lo que la dirección pregunta.
                </p>
              </div>
            </div>

            <div className="edu-tablewrap">
              {/* `edu-tablewrap` no es decoración: es lo que hace que esta lista se
                 mida a SÍ MISMA (`@container`) en vez de a la ventana, y lo que
                 hace que se DESPLACE en vez de recortar si algún día no cabe.
                 Sin él, la forma renglón de esta tabla no se estrena nunca:
                 desde la Ola B su umbral vive en un `@container`, no en un
                 `@media`. */}
              <div className="edu-table edu-table--corte">
                <div className="edu-rowhead" aria-hidden="true">
                  <span>Método</span>
                  <span className="edu-rowhead__num">Movimientos</span>
                  <span className="edu-rowhead__num">Cobrado</span>
                  <span className="edu-rowhead__num">Devuelto</span>
                  <span className="edu-rowhead__num">Neto</span>
                </div>

                {visibles.map((m) => (
                  <div className="edu-row" key={m.method}>
                    <div className="edu-cell edu-cell--l-pri">
                      <span className="edu-cell__label">Método</span>
                      <span className="edu-cell__value edu-cell__value--strong">
                        {EDU_PAYMENT_METHOD_LABELS[m.method]}
                      </span>
                    </div>
                    <div className="edu-cell edu-cell--num">
                      <span className="edu-cell__label">Movimientos</span>
                      <span className="edu-cell__value">{m.count}</span>
                    </div>
                    <div className="edu-cell edu-cell--num">
                      <span className="edu-cell__label">Cobrado</span>
                      <span className="edu-cell__value edu-precio">{eduMoney(m.chargedCents)}</span>
                    </div>
                    <div className="edu-cell edu-cell--num">
                      <span className="edu-cell__label">Devuelto</span>
                      <span className="edu-cell__value edu-precio">
                        {m.refundedCents > 0 ? `−${eduMoney(m.refundedCents)}` : "—"}
                      </span>
                    </div>
                    <div className="edu-cell edu-cell--num">
                      <span className="edu-cell__label">Neto</span>
                      <span className="edu-cell__value edu-precio">{eduMoney(m.netCents)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="edu-totales">
              <div className="edu-totales__fila edu-totales__fila--fuerte">
                <span>Terminal (débito + crédito)</span>
                <span className="edu-precio">{eduMoney(terminalCents)}</span>
              </div>
              <p className="edu-note">
                Para cuadrar contra el corte que imprime la terminal bancaria. El efectivo
                esperado del cajón NO incluye esto: una tarjeta no mete un peso en el cajón.
              </p>
            </div>
          </section>

          {/* ══ 🔴 H-09 · DOS SEDES, UN TURNO. DICHO CON LETRAS ══════════
              El turno de caja es del INSTITUTO y no de la sede
              (EduCashSession no tiene columna de sede), así que cuando dos
              mostradores cobran a la vez los dos sellan sus pagos con el
              MISMO turno y el "efectivo esperado" de arriba es el de LOS
              DOS CAJONES. La cajera que cuenta solo el suyo cerraba con
              "Faltaron $8,400" todos los días y no había nada en pantalla
              que lo explicara: la limitación estaba escrita en el código,
              no donde se cuadra el cajón.
              Mientras no exista esa columna, esto es lo que sí se puede
              decir: de quién es cada peso, derivándolo de la SEDE DEL COBRO
              (EduCharge.campusId, que sí está sellada). */}
          {corte.porSede.length > 0 && (
            <section className="edu-section">
              <div className="edu-section__head">
                <div>
                  <h2 className="edu-section__title">De qué sede es el dinero de este turno</h2>
                  <p className="edu-section__lead">
                    Este turno es del <strong>instituto</strong>, no de una sede: mientras esté
                    abierto, todo lo que cobre cualquier mostrador entra aquí. El{" "}
                    <strong>efectivo esperado de arriba es el de todos los cajones juntos</strong>,
                    así que no cierres el turno contando solo el tuyo — o cuentan los dos, o se
                    cierra cuando la otra sede haya terminado. Abajo, cuánto puso cada una
                    (derivado de la sede en la que se emitió cada cobro).
                  </p>
                </div>
              </div>

              <div className="edu-tablewrap">
                <div className="edu-table edu-table--corte">
                  <div className="edu-rowhead" aria-hidden="true">
                    <span>Sede</span>
                    <span className="edu-rowhead__num">Movimientos</span>
                    <span className="edu-rowhead__num">Efectivo neto</span>
                    <span className="edu-rowhead__num">Todos los métodos</span>
                  </div>
                  {corte.porSede.map((s) => (
                    <div className="edu-row" key={s.key || "sin-sede"}>
                      <div className="edu-cell edu-cell--l-pri">
                        <span className="edu-cell__label">Sede</span>
                        <span className="edu-cell__value edu-cell__value--strong">{s.label}</span>
                      </div>
                      <div className="edu-cell edu-cell--num">
                        <span className="edu-cell__label">Movimientos</span>
                        <span className="edu-cell__value">{s.count}</span>
                      </div>
                      <div className="edu-cell edu-cell--num">
                        <span className="edu-cell__label">Efectivo neto</span>
                        <span className="edu-cell__value edu-precio">
                          {eduMoney(s.cashNetCents)}
                        </span>
                      </div>
                      <div className="edu-cell edu-cell--num">
                        <span className="edu-cell__label">Todos los métodos</span>
                        <span className="edu-cell__value edu-precio">{eduMoney(s.netCents)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <p className="edu-note">
                El <strong>fondo de apertura no se reparte</strong>: es uno solo y es del turno, así
                que estas columnas son solo el movimiento, sin fondo. La solución de verdad —un
                turno por sede— pide una columna nueva en la base y no se hace en esta ola.
              </p>
            </section>
          )}

          {/* ══ 🔴 H-60 · QUIÉN COBRÓ QUÉ ═══════════════════════════════
              Con dos cajeras en el mismo turno —que es lo único que el
              sistema permite, ver arriba— el corte enseñaba "Efectivo: 14
              movimientos, $8,300" y los nombres de quien abrió y quien
              cerró, y faltaban $600 de nadie. `EduPayment.receivedByUserId`
              estaba guardado desde la Ola 5 y no llegaba a la pantalla. */}
          {corte.porCajero.length > 0 && (
            <section className="edu-section">
              <div className="edu-section__head">
                <div>
                  <h2 className="edu-section__title">Quién cobró qué</h2>
                  <p className="edu-section__lead">
                    Un descuadre con nombre se resuelve preguntando; uno sin nombre, no se resuelve.
                  </p>
                </div>
              </div>

              <div className="edu-tablewrap">
                <div className="edu-table edu-table--corte">
                  <div className="edu-rowhead" aria-hidden="true">
                    <span>Cajero</span>
                    <span className="edu-rowhead__num">Movimientos</span>
                    <span className="edu-rowhead__num">Efectivo neto</span>
                    <span className="edu-rowhead__num">Todos los métodos</span>
                  </div>
                  {corte.porCajero.map((c) => (
                    <div className="edu-row" key={c.key}>
                      <div className="edu-cell edu-cell--l-pri">
                        <span className="edu-cell__label">Cajero</span>
                        <span className="edu-cell__value edu-cell__value--strong">{c.label}</span>
                      </div>
                      <div className="edu-cell edu-cell--num">
                        <span className="edu-cell__label">Movimientos</span>
                        <span className="edu-cell__value">{c.count}</span>
                      </div>
                      <div className="edu-cell edu-cell--num">
                        <span className="edu-cell__label">Efectivo neto</span>
                        <span className="edu-cell__value edu-precio">
                          {eduMoney(c.cashNetCents)}
                        </span>
                      </div>
                      <div className="edu-cell edu-cell--num">
                        <span className="edu-cell__label">Todos los métodos</span>
                        <span className="edu-cell__value edu-precio">{eduMoney(c.netCents)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}
        </>
      )}

      {corte.previous.length > 0 && (
        <section className="edu-section">
          <div className="edu-section__head">
            <div>
              <h2 className="edu-section__title">Turnos cerrados</h2>
              <p className="edu-section__lead">
                Lo esperado y la diferencia quedaron congelados al cerrar: un pago registrado
                después no cambia un corte ya firmado. Debajo de cada diferencia va la nota que
                se escribió al abrir y al cerrar.{" "}
                {/* 🔴 H-53 · LA REIMPRESIÓN, QUE EL CÓDIGO YA PROMETÍA.
                    «De los turnos cerrados solo quedan los últimos 10, sin
                    detalle y sin reimpresión — y el código promete la
                    reimpresión»: la fila no tenía ni un botón. Ahora el
                    desglose por método se CONGELA al cerrar y «Reimprimir»
                    lo LEE; no lo recalcula, que es lo que haría que el
                    papel cambiara con el tiempo. */}
                <strong>Reimprimir</strong> saca el corte tal como salió, leyendo el desglose que
                se congeló al cerrar.
              </p>
            </div>
          </div>

          <div className="edu-tablewrap">
            {/* `edu-tablewrap` no es decoración: es lo que hace que esta lista se
               mida a SÍ MISMA (`@container`) en vez de a la ventana, y lo que
               hace que se DESPLACE en vez de recortar si algún día no cabe.
               Sin él, la forma renglón de esta tabla no se estrena nunca:
               desde la Ola B su umbral vive en un `@container`, no en un
               `@media`. */}
            <div className="edu-table edu-table--turnos">
              <div className="edu-rowhead" aria-hidden="true">
                <span>Abierto</span>
                <span>Cerrado</span>
                <span className="edu-rowhead__num">Esperado</span>
                <span className="edu-rowhead__num">Contado</span>
                <span>Diferencia</span>
                <span>Corte</span>
              </div>

              {corte.previous.map((s) => {
                const l = labels.previous[s.id];
                const dif = s.differenceCents ?? 0;
                return (
                  <div className="edu-row" key={s.id}>
                    <div className="edu-cell">
                      <span className="edu-cell__label">Abierto</span>
                      <span className="edu-cell__value">{l?.openedAt ?? "—"}</span>
                      <span className="edu-cell__sub">
                        {s.openedByName}
                        {" · "}
                        {s.campusLabel ?? "Sin sede (turno del instituto)"}
                      </span>
                    </div>
                    <div className="edu-cell">
                      <span className="edu-cell__label">Cerrado</span>
                      <span className="edu-cell__value">{l?.closedAt ?? "—"}</span>
                      <span className="edu-cell__sub">{s.closedByName ?? "—"}</span>
                    </div>
                    <div className="edu-cell edu-cell--num">
                      <span className="edu-cell__label">Esperado</span>
                      <span className="edu-cell__value edu-precio">{eduMoney(s.expectedCents)}</span>
                    </div>
                    <div className="edu-cell edu-cell--num">
                      <span className="edu-cell__label">Contado</span>
                      <span className="edu-cell__value edu-precio">{eduMoney(s.countedCents)}</span>
                    </div>
                    <div className="edu-cell edu-cell--l-linea">
                      <span className="edu-cell__label">Diferencia</span>
                      <span
                        className={`edu-tag ${dif === 0 ? "edu-tag--ok" : dif > 0 ? "edu-tag--info" : "edu-tag--danger"}`}
                      >
                        {dif === 0 ? "Cuadró" : dif > 0 ? `Sobró ${eduMoney(dif)}` : `Faltó ${eduMoney(-dif)}`}
                      </span>
                      {/* 🔴 H-54 · LA NOTA, LEÍDA. El cierre la pide con
                          insistencia ("un descuadre con explicación es un
                          dato; sin explicación, es una pregunta abierta"),
                          el servidor la concatena con cuidado con la de la
                          apertura… y no la pintaba NADIE. La cajera escribía
                          "faltaron $50: se pagó un taxi de la escuela",
                          cerraba, y esa frase no se podía volver a leer. */}
                      {s.notes && <span className="edu-cell__sub">{s.notes}</span>}
                    </div>
                    <div className="edu-cell edu-cell__actions">
                      <span className="edu-cell__label">Corte</span>
                      {/* Deshabilitado CON MOTIVO: un turno cerrado antes
                          de esta ola no tiene desglose congelado que
                          reimprimir, y decirlo es más honesto que sacar
                          una hoja con ceros que parecen datos. */}
                      {s.desglose ? (
                        <button
                          type="button"
                          className="edu-btn edu-btn--quiet edu-btn--sm"
                          onClick={() => setReimprimir(s)}
                        >
                          Reimprimir
                        </button>
                      ) : (
                        // El texto corto va en la celda (la pista mide
                        // 116 px, regla 7) y la frase entera en el
                        // `title`: se puede leer, y no empuja la rejilla.
                        <span
                          className="edu-cell__sub"
                          title="Este turno se cerró antes de que el corte guardara su desglose por método, así que no hay nada que reimprimir."
                        >
                          Sin desglose guardado
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {abrir && (
        <AbrirTurno
          onClose={() => setAbrir(false)}
          onDone={() => {
            setAbrir(false);
            recargar("Turno abierto. Lo que se cobre desde ahora entra en este corte.");
          }}
        />
      )}

      {fondo && session && (
        <CorregirFondo
          sessionId={session.id}
          actualCents={session.openingCents}
          onClose={() => setFondo(false)}
          onDone={(mensaje) => {
            setFondo(false);
            recargar(mensaje);
          }}
        />
      )}

      {reimprimir && (
        <ReimprimirCorte
          sesion={reimprimir}
          labels={labels.previous[reimprimir.id]}
          onClose={() => setReimprimir(null)}
        />
      )}

      {cerrar && session && (
        <CerrarTurno
          esperado={expectedCashCents}
          // 🔴 H-09 · el desglose por sede viaja al arqueo: quien cuenta el
          // cajón tiene que saber que el esperado incluye el de la otra.
          porSede={corte.porSede}
          onClose={() => setCerrar(false)}
          onDone={(mensaje) => {
            setCerrar(false);
            recargar(mensaje);
          }}
        />
      )}
    </>
  );
}

function AbrirTurno({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [fondo, setFondo] = useState("0.00");
  const [notas, setNotas] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function abrir() {
    setError(null);
    setBusy(true);
    try {
      await eduRequest("/api/instituto/caja/corte", {
        method: "POST",
        body: { openingCents: fondo, notes: notas.trim() || null },
      });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo abrir el turno.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <EduModal
      title="Abrir turno de caja"
      subtitle="El fondo es lo que hay en el cajón antes de cobrarle a nadie."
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
            onClick={abrir}
            disabled={busy}
          >
            {busy ? "Abriendo…" : "Abrir turno"}
          </button>
        </>
      }
    >
      {error && (
        <div className="edu-alert" role="alert">
          {error}
        </div>
      )}

      <div className="edu-field">
        <label className="edu-field__label" htmlFor="edu-turno-fondo">
          Fondo de caja
        </label>
        <input
          id="edu-turno-fondo"
          className="edu-input"
          inputMode="decimal"
          value={fondo}
          onChange={(e) => setFondo(e.target.value)}
        />
        <span className="edu-field__hint">
          Si el cajón empieza vacío, deja 0. Este número entra en el esperado del arqueo.
        </span>
      </div>

      <div className="edu-field">
        <label className="edu-field__label" htmlFor="edu-turno-notas">
          Nota (opcional)
        </label>
        <input
          id="edu-turno-notas"
          className="edu-input"
          value={notas}
          onChange={(e) => setNotas(e.target.value)}
          autoComplete="off"
        />
      </div>
    </EduModal>
  );
}

function CerrarTurno({
  esperado,
  porSede,
  onClose,
  onDone,
}: {
  esperado: number;
  /** H-09 · más de un renglón = el esperado es el de varios cajones. */
  porSede: EduCorteGrupo[];
  onClose: () => void;
  onDone: (mensaje: string) => void;
}) {
  // 🔴 El contado arranca VACÍO, no con el esperado. Prellenarlo con lo que
  // debería haber convierte el arqueo en un clic y el descuadre deja de
  // existir: la única forma de que ese número signifique algo es que
  // alguien cuente los billetes y lo escriba.
  const [contado, setContado] = useState("");
  const [notas, setNotas] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const contadoCents = centavos(contado);
  const dif = contado.trim() === "" ? null : contadoCents - esperado;

  async function cerrar() {
    setError(null);
    setBusy(true);
    try {
      const res = await eduRequest<{ differenceCents: number }>("/api/instituto/caja/corte", {
        method: "PATCH",
        body: { countedCents: contado, notes: notas.trim() || null },
      });
      const d = res.differenceCents;
      onDone(
        d === 0
          ? "Turno cerrado y el cajón cuadró."
          : d > 0
            ? `Turno cerrado. Sobraron ${eduMoney(d)}.`
            : `Turno cerrado. Faltaron ${eduMoney(-d)}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cerrar el turno.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <EduModal
      title="Cerrar turno de caja"
      subtitle="Cuenta el efectivo del cajón y escríbelo. El esperado ya está calculado."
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
            onClick={cerrar}
            disabled={busy || contado.trim() === ""}
          >
            {busy ? "Cerrando…" : "Cerrar turno"}
          </button>
        </>
      }
    >
      {error && (
        <div className="edu-alert" role="alert">
          {error}
        </div>
      )}

      {/* 🔴 H-09 · EL ARQUEO NO LE PUEDE PEDIR A UNA SEDE EL EFECTIVO DE
          LAS DOS SIN DECIRLO. El turno es del instituto y el esperado suma
          los dos mostradores: sin este aviso, quien contaba su cajón
          cerraba con "Faltaron $8,400" todos los días. */}
      {porSede.length > 1 && (
        <div className="edu-banner edu-banner--warn" role="alert">
          <div>
            <p className="edu-banner__title">
              En este turno cobraron {porSede.length} sedes: el esperado es el de TODOS los cajones
            </p>
            <p className="edu-banner__detail">
              {porSede
                .map((s) => `${s.label}: ${eduMoney(s.cashNetCents)} de efectivo`)
                .join(" · ")}
              . El fondo de apertura ({eduMoney(esperado - porSede.reduce((a, s) => a + s.cashNetCents, 0))}
              ) es uno solo y es del turno. Cuenta los dos cajones antes de escribir el total, o
              cierra el turno cuando la otra sede haya terminado: si escribes solo el tuyo, el corte
              dirá que falta dinero que sí está.
            </p>
          </div>
        </div>
      )}

      <div className="edu-totales">
        <div className="edu-totales__fila edu-totales__fila--fuerte">
          <span>Efectivo esperado</span>
          <span className="edu-precio">{eduMoney(esperado)}</span>
        </div>
      </div>

      <div className="edu-field">
        <label className="edu-field__label" htmlFor="edu-cierre-contado">
          Efectivo contado
        </label>
        <input
          id="edu-cierre-contado"
          className="edu-input"
          inputMode="decimal"
          value={contado}
          onChange={(e) => setContado(e.target.value)}
          placeholder="0.00"
          autoComplete="off"
        />
        <span className="edu-field__hint">
          Cuenta los billetes. Si escribes el esperado sin contar, el arqueo no sirve para nada.
        </span>
      </div>

      {dif !== null && (
        <p className={`edu-dif ${dif === 0 ? "edu-dif--ok" : dif < 0 ? "edu-dif--mal" : ""}`}>
          {dif === 0
            ? "Cuadra."
            : dif > 0
              ? `Sobran ${eduMoney(dif)}.`
              : `Faltan ${eduMoney(-dif)}.`}
        </p>
      )}

      <div className="edu-field">
        <label className="edu-field__label" htmlFor="edu-cierre-notas">
          Nota del cierre (opcional)
        </label>
        <textarea
          id="edu-cierre-notas"
          className="edu-input"
          rows={2}
          value={notas}
          onChange={(e) => setNotas(e.target.value)}
          placeholder="Faltaron $50: se pagó un taxi de la escuela."
        />
        <span className="edu-field__hint">
          Se suma a la nota de la apertura; no la pisa. Un descuadre con explicación es un dato; sin
          explicación, es una pregunta abierta.
        </span>
      </div>
    </EduModal>
  );
}

/** Centavos para el aviso que se pinta mientras se teclea. El servidor
 *  vuelve a leer y a calcular la diferencia que se guarda. */
function centavos(texto: string): number {
  const limpio = texto.replace(/[^\d.]/g, "");
  if (!limpio) return 0;
  const [ent, dec = ""] = limpio.split(".");
  const n = Number(ent || "0") * 100 + Number((dec + "00").slice(0, 2));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}


/**
 * 🔴 H-51 · CORREGIR EL FONDO DE UN TURNO ABIERTO.
 *
 * El fondo se teclea al abrir la caja y hasta esta ola no se podía tocar:
 * un «1000» donde iban «100» dejaba todo el turno esperando $900 de más y
 * el único camino era cerrar con un descuadre falso, que queda escrito
 * para siempre en un corte firmado.
 *
 * 🔴 EL MOTIVO ES OBLIGATORIO y se guarda en las notas del turno con el
 * importe anterior: un fondo que cambia sin rastro es un fondo que se
 * puede acomodar al final del día para que el arqueo cuadre. El servidor
 * lo exige igual — esto solo evita el viaje.
 */
function CorregirFondo({
  sessionId,
  actualCents,
  onClose,
  onDone,
}: {
  sessionId: string;
  actualCents: number;
  onClose: () => void;
  onDone: (mensaje: string) => void;
}) {
  const [monto, setMonto] = useState("");
  const [motivo, setMotivo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const listo = monto.trim() !== "" && motivo.trim().length >= 3;

  async function guardar() {
    setError(null);
    setBusy(true);
    try {
      const res = await eduRequest<{ openingCents: number; anteriorCents: number }>(
        "/api/instituto/caja/corte/fondo",
        {
          method: "PATCH",
          body: { sessionId, openingCents: monto, reason: motivo.trim() },
        },
      );
      onDone(
        `Fondo corregido: ${eduMoney(res.anteriorCents)} → ${eduMoney(res.openingCents)}. El esperado del arqueo ya lo tiene en cuenta.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo corregir el fondo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <EduModal
      title="Corregir el fondo del turno"
      subtitle="Solo mientras el turno está abierto. Un corte cerrado no se reescribe."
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
            disabled={busy || !listo}
          >
            {busy ? "Guardando…" : "Corregir fondo"}
          </button>
        </>
      }
    >
      {error && (
        <div className="edu-alert" role="alert">
          {error}
        </div>
      )}

      <div className="edu-totales">
        <div className="edu-totales__fila">
          <span>Fondo que está guardado</span>
          <span className="edu-precio">{eduMoney(actualCents)}</span>
        </div>
      </div>

      <div className="edu-field">
        <label className="edu-field__label" htmlFor="edu-fondo-monto">
          Fondo correcto
        </label>
        <input
          id="edu-fondo-monto"
          className="edu-input"
          inputMode="decimal"
          value={monto}
          onChange={(e) => setMonto(e.target.value)}
          placeholder="0.00"
          autoComplete="off"
        />
        <span className="edu-field__hint">
          Es lo que había en el cajón ANTES de cobrarle a nadie. Cambiarlo mueve el efectivo
          esperado del arqueo, nada más: ni un cobro ni un pago se tocan.
        </span>
      </div>

      <div className="edu-field">
        <label className="edu-field__label" htmlFor="edu-fondo-motivo">
          Por qué se corrige
        </label>
        <input
          id="edu-fondo-motivo"
          className="edu-input"
          value={motivo}
          onChange={(e) => setMotivo(e.target.value)}
          placeholder="Se tecleó 1000 en vez de 100 al abrir."
          autoComplete="off"
        />
        <span className="edu-field__hint">
          Se guarda en las notas del turno con el importe anterior y con tu nombre. Sin explicación,
          un fondo que cambia no se puede distinguir de uno que se acomodó para cuadrar.
        </span>
      </div>
    </EduModal>
  );
}

/**
 * 🔴 H-53 · REIMPRIMIR UN CORTE CERRADO, DESDE EL DESGLOSE CONGELADO.
 *
 * «El código promete la reimpresión (`dinero-core.ts:615-616` dice
 * literalmente "para poder reimprimir un corte"); la fila no tiene ni un
 * botón. El desglose por método no se guarda: se pierde al cerrar.»
 *
 * 🔴 ESTO NO RECALCULA NADA. Todo lo que se pinta salió de la fila del
 * turno: el esperado, lo contado, la diferencia y los renglones por
 * método que se congelaron en `methodBreakdown` al cerrar. Recalcularlo
 * haría que el papel cambiara si mañana alguien registra un pago con
 * fecha vieja — que es justo lo que el congelado existe para impedir.
 */
function ReimprimirCorte({
  sesion,
  labels,
  onClose,
}: {
  sesion: EduCashSessionRow;
  labels: { openedAt: string; closedAt: string } | undefined;
  onClose: () => void;
}) {
  const d = sesion.desglose;
  const dif = sesion.differenceCents ?? 0;

  return (
    <EduModal
      title={`Corte del turno · ${labels?.closedAt ?? "cerrado"}`}
      subtitle="Tal como se congeló al cerrar. No se recalcula: se lee."
      onClose={onClose}
      footer={
        <>
          <button type="button" className="edu-btn edu-btn--ghost" onClick={onClose}>
            Cerrar
          </button>
          <button
            type="button"
            className="edu-btn edu-btn--primary"
            onClick={() => {
              if (typeof window !== "undefined") window.print();
            }}
          >
            Imprimir
          </button>
        </>
      }
    >
      <div className="edu-totales">
        <div className="edu-totales__fila">
          <span>Sede</span>
          <span>{sesion.campusLabel ?? "Sin sede (turno del instituto)"}</span>
        </div>
        <div className="edu-totales__fila">
          <span>Abierto</span>
          <span>
            {labels?.openedAt ?? "—"} · {sesion.openedByName}
          </span>
        </div>
        <div className="edu-totales__fila">
          <span>Cerrado</span>
          <span>
            {labels?.closedAt ?? "—"} · {sesion.closedByName ?? "—"}
          </span>
        </div>
        <div className="edu-totales__fila">
          <span>Fondo de apertura</span>
          <span className="edu-precio">{eduMoney(sesion.openingCents)}</span>
        </div>
        <div className="edu-totales__fila">
          <span>Efectivo esperado</span>
          <span className="edu-precio">{eduMoney(sesion.expectedCents)}</span>
        </div>
        <div className="edu-totales__fila">
          <span>Efectivo contado</span>
          <span className="edu-precio">{eduMoney(sesion.countedCents)}</span>
        </div>
        <div className="edu-totales__fila edu-totales__fila--fuerte">
          <span>Diferencia</span>
          <span className="edu-precio">
            {dif === 0 ? "Cuadró" : dif > 0 ? `Sobró ${eduMoney(dif)}` : `Faltó ${eduMoney(-dif)}`}
          </span>
        </div>
      </div>

      {d ? (
        <div className="edu-tablewrap">
          {/* `edu-tablewrap`: esta lista se mide a SÍ MISMA (`@container`)
             y se DESPLAZA si no cabe, en vez de recortar. */}
          <div className="edu-table edu-table--corte">
            <div className="edu-rowhead" aria-hidden="true">
              <span>Método</span>
              <span>Movimientos</span>
              <span>Cobrado</span>
              <span>Devuelto</span>
              <span>Neto</span>
            </div>
            {d.renglones.map((r) => (
              <div className="edu-row" key={r.method}>
                <div className="edu-cell">
                  <span className="edu-cell__label">Método</span>
                  <span className="edu-cell__value edu-cell__value--strong">
                    {EDU_PAYMENT_METHOD_LABELS[r.method] ?? r.method}
                  </span>
                </div>
                <div className="edu-cell">
                  <span className="edu-cell__label">Movimientos</span>
                  <span className="edu-cell__value">{r.count}</span>
                </div>
                <div className="edu-cell">
                  <span className="edu-cell__label">Cobrado</span>
                  <span className="edu-cell__value edu-precio">{eduMoney(r.chargedCents)}</span>
                </div>
                <div className="edu-cell">
                  <span className="edu-cell__label">Devuelto</span>
                  <span className="edu-cell__value edu-precio">
                    {r.refundedCents > 0 ? `−${eduMoney(r.refundedCents)}` : "—"}
                  </span>
                </div>
                <div className="edu-cell">
                  <span className="edu-cell__label">Neto</span>
                  <span className="edu-cell__value edu-precio">{eduMoney(r.netCents)}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="edu-note">
          Este turno se cerró antes de que el corte guardara su desglose por método, así que no hay
          nada que reimprimir salvo las cifras de arriba. Los turnos cerrados a partir de ahora sí
          lo guardan.
        </p>
      )}

      {d && (
        <div className="edu-totales">
          <div className="edu-totales__fila edu-totales__fila--fuerte">
            <span>Neto de todos los métodos</span>
            <span className="edu-precio">{eduMoney(d.netoTotalCents)}</span>
          </div>
        </div>
      )}

      {sesion.notes && (
        <p className="edu-note">
          <strong>Notas del turno:</strong> {sesion.notes}
        </p>
      )}
    </EduModal>
  );
}
