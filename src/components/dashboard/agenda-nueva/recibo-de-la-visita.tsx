"use client";

/**
 * «Recibo de la visita» (ws1-t11, arreglo 6 aprobado por Rafael el 24-nov-2026). Lo abre «Ver recibo» del panel de
 * una cita terminada en la Agenda. Antes ese botón buscaba solo la nota ligada a la cita y, si no la había (la nota
 * que se cobra con «Cobrar hoy» desde el expediente no se liga a la cita), abría «Cobrar hoy» con la nota de TODO
 * el plan, aunque la visita ya estuviera pagada.
 *
 * Aquí: lo que se cobró en esa visita (GET /api/appointments/[id]/recibo — la regla en
 * `lib/agenda/recibo-de-la-visita.ts`): cada nota con sus pagos de la visita, su comprobante en PDF (el mismo de
 * Facturación, /api/invoices/[id]/print) y, si aún debe algo, «Cobrar esta nota». Si no se cobró nada, lo dice y
 * ofrece «Cobrar» (el cobro de siempre del panel).
 *
 * No envía nada a nadie ni crea nada: solo enseña. Cobrar es siempre la ventana de cobro de siempre.
 */

import * as Dialog from "@radix-ui/react-dialog";
import { CreditCard, FileText, Printer, X } from "lucide-react";
import { useT } from "@/i18n/i18n-provider";
import { fmtMXNdec } from "@/lib/format";
import { formatTimeInTz } from "@/lib/agenda/date-ranges";
import { fechaCorta } from "@/lib/agenda-nueva/fechas";
import { diaEnTz } from "@/lib/agenda-nueva/geometria";
import { metodoCanonico } from "@/lib/dinero/metodo-pago";
import type { ReciboDeLaVisita } from "@/lib/agenda/recibo-de-la-visita";
import s from "./recibo-de-la-visita.module.css";

/** Lo que contesta GET /api/appointments/[id]/recibo. */
export interface ReciboRespuesta extends ReciboDeLaVisita {
  /** Las notas completas, para abrirlas con `InvoiceDetailModal`. */
  facturas: Array<{ id: string } & Record<string, unknown>>;
}

const METODO: Record<string, string> = {
  cash: "clinical.invoiceDetail.methodCash",
  debit: "clinical.invoiceDetail.methodDebit",
  credit: "clinical.invoiceDetail.methodCredit",
  transfer: "clinical.invoiceDetail.methodTransfer",
  check: "clinical.invoiceDetail.methodCheck",
  other: "clinical.invoiceDetail.methodOther",
  mercadopago: "clinical.invoiceDetail.methodMercadoPago",
  anticipo: "clinical.invoiceDetail.methodAnticipo",
};

export function ReciboDeLaVisitaVentana({
  paciente,
  zona,
  recibo,
  onClose,
  onAbrirNota,
  onCobrar,
}: {
  paciente: string;
  zona: string;
  /** `"cargando"` mientras llega; `"error"` si no se pudo leer. */
  recibo: ReciboRespuesta | "cargando" | "error";
  onClose: () => void;
  /** Abre la nota (con el cobro abierto si `cobrar`). */
  onAbrirNota: (factura: ReciboRespuesta["facturas"][number], cobrar: boolean) => void;
  /** «Cobrar» cuando no se cobró nada. Sin él (sin permiso), no se ofrece. */
  onCobrar?: () => void;
}) {
  const t = useT();
  const listo = typeof recibo === "object" ? recibo : null;
  const metodo = (m: string) => {
    if (m === "refund") return t("agenda.recibo.devolucion");
    const k = METODO[metodoCanonico(m)];
    return k ? t(k) : m;
  };
  const chip = (n: ReciboDeLaVisita["notas"][number]) => {
    if (n.status === "DRAFT") return <span className={`${s.chip} ${s.chipOtro}`}>{t("agenda.recibo.borrador")}</span>;
    if (n.debe > 0.005) return <span className={`${s.chip} ${s.chipDebe}`}>{t("agenda.recibo.debe", { monto: fmtMXNdec(n.debe) })}</span>;
    return <span className={`${s.chip} ${s.chipPagada}`}>{t("agenda.recibo.pagada")}</span>;
  };

  return (
    <Dialog.Root open onOpenChange={(abierto) => { if (!abierto) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.velo} />
        <Dialog.Content className={s.caja} aria-describedby={undefined} data-recibo-visita={listo?.estado ?? recibo}>
          <div className={s.cabecera}>
            <div>
              <Dialog.Title className={s.titulo}>{t("agenda.recibo.titulo")}</Dialog.Title>
              <p className={s.subtitulo}>
                {t("agenda.recibo.subtitulo", { paciente, dia: listo ? fechaCorta(listo.dia) : "…" })}
              </p>
            </div>
            <button type="button" className={s.cerrarX} onClick={onClose} aria-label={t("agenda.recibo.cerrar")}>
              <X size={18} strokeWidth={2} />
            </button>
          </div>

          {recibo === "cargando" && <p className={s.cargando} role="status">{t("agenda.recibo.cargando")}</p>}
          {recibo === "error" && <p className={s.vacio} role="alert">{t("agenda.recibo.error")}</p>}

          {/* Nada cobrado: lo dice claro (con o sin notas de ese día que todavía no deben nada). */}
          {listo && listo.estado === "sin_cobro" && (
            <p className={s.vacio} data-recibo-nada>
              <strong>{t("agenda.recibo.nadaTitulo")}</strong>
              {listo.notas.length === 0 && t("agenda.recibo.nadaAyuda", { paciente })}
            </p>
          )}

          {listo && listo.notas.length > 0 && (
            <>
              <ul className={s.notas}>
                {listo.notas.map((n) => {
                  const pagos = listo.pagos.filter((p) => p.invoiceId === n.id);
                  const factura = listo.facturas.find((f) => f.id === n.id);
                  return (
                    <li key={n.id} className={s.nota} data-recibo-nota={n.invoiceNumber}>
                      <div className={s.notaCabeza}>
                        <span className={s.folio}>{n.invoiceNumber}</span>
                        {chip(n)}
                        <span className={s.monto}>{fmtMXNdec(n.total)}</span>
                      </div>
                      {pagos.length > 0 ? (
                        <ul className={s.pagos}>
                          {pagos.map((p) => (
                            <li key={p.id} className={s.pago}>
                              <span>
                                {metodo(p.method)} ·{" "}
                                {/* Un pago de otro día (el anticipo, o lo pagado después) lleva su fecha. */}
                                {diaEnTz(p.paidAt, zona) === listo.dia ? "" : `${fechaCorta(diaEnTz(p.paidAt, zona))} `}
                                {formatTimeInTz(p.paidAt, zona)}
                              </span>
                              <span className={s.monto}>{fmtMXNdec(p.monto)}</span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className={s.subtitulo}>{t("agenda.recibo.sinPagosHoy")}</p>
                      )}
                      <div className={s.notaAcciones}>
                        <a className={s.boton} href={`/api/invoices/${encodeURIComponent(n.id)}/print`} target="_blank" rel="noopener noreferrer">
                          <Printer size={16} strokeWidth={2} aria-hidden />
                          {t("agenda.recibo.comprobante")}
                        </a>
                        {factura && (
                          n.debe > 0.005 && n.status !== "DRAFT" ? (
                            <button type="button" className={s.botonPrincipal} onClick={() => onAbrirNota(factura, true)}>
                              <CreditCard size={16} strokeWidth={2} aria-hidden />
                              {t("agenda.recibo.cobrarNota")}
                            </button>
                          ) : (
                            <button type="button" className={s.boton} onClick={() => onAbrirNota(factura, false)}>
                              <FileText size={16} strokeWidth={2} aria-hidden />
                              {t("agenda.recibo.abrirNota")}
                            </button>
                          )
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              <div className={s.totales}>
                <div className={s.fila}>
                  <span>{t("agenda.recibo.totalCobrado")}</span>
                  <strong className={s.monto} data-recibo-cobrado={listo.cobrado}>{fmtMXNdec(listo.cobrado)}</strong>
                </div>
                {listo.debe > 0.005 && (
                  <div className={`${s.fila} ${s.filaDebe}`}>
                    <span>{t("agenda.recibo.faltaCobrar")}</span>
                    <span className={s.monto}>{fmtMXNdec(listo.debe)}</span>
                  </div>
                )}
              </div>
            </>
          )}

          <div className={s.pie}>
            <button type="button" className={s.boton} onClick={onClose}>
              {t("agenda.recibo.cerrar")}
            </button>
            {listo && listo.estado === "sin_cobro" && onCobrar && (
              <button type="button" className={s.botonPrincipal} onClick={onCobrar} data-recibo-cobrar>
                <CreditCard size={16} strokeWidth={2} aria-hidden />
                {t("agenda.recibo.cobrar")}
              </button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
