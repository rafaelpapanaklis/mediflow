"use client";

import type { CSSProperties } from "react";
import { ordenarFacturas } from "@/lib/invoices/orden-facturas";
import { Plus, Receipt, CheckCircle2, Clock } from "lucide-react";
import { KpiCard } from "@/components/ui/design-system/kpi-card";
import { CardNew } from "@/components/ui/design-system/card-new";
import { BadgeNew } from "@/components/ui/design-system/badge-new";
import { ButtonNew } from "@/components/ui/design-system/button-new";
import { InvoiceCfdiBadge } from "@/components/dashboard/billing/invoice-cfdi-badge";
import {
  invoiceStatusBadge,
  isVoidedInvoice,
  isChargeableInvoice,
} from "@/components/dashboard/billing/invoice-status";
import { fmtMXNdec } from "@/lib/format";
import { textoPagadoPorAdelantado } from "@/lib/dinero/pagado-por-adelantado-texto";
import { formatDate } from "@/lib/utils";
import { useT } from "@/i18n/i18n-provider";
import { PagosMigradosCard } from "./pagos-migrados-card";
import { GastosLaboratorioMigradosCard } from "./gastos-laboratorio-migrados-card";
import { CuotasMigradasCard } from "./cuotas-migradas-card";
import { CitasMigradasCard } from "./citas-migradas-card";
import styles from "./patient-detail.module.css";

/**
 * Forma mínima de la factura que este tab pinta. El monolito de la ficha
 * recibe las facturas del server component y las pasa tal cual; los callbacks
 * devuelven el MISMO objeto (referencia intacta), así el parent puede abrir
 * el detalle/pago con la fila completa aunque aquí solo se tipen los campos
 * que la tabla lee.
 */
export interface PatientBillingInvoice {
  id: string;
  invoiceNumber: string;
  status: string;
  total: number;
  paid: number;
  balance: number;
  createdAt: string | Date;
  cfdiUuid?: string | null;
}

interface BillingTabProps {
  /** ws1-t6: alimenta la tarjeta "Pagos anteriores (migrados)", de solo lectura, debajo de las facturas. */
  patientId: string;
  invoices: PatientBillingInvoice[];
  /** Totales YA calculados por el parent (los mismos del rail — sin queries nuevas). */
  /** `balance` (v7) = lo que se debe de verdad; `aunNoSeDebe` (aparte): lo por hacer de planes y lo por vencer de ortodoncia. */
  /** ws1-t11 (28-nov): `cargando` = lo que se debe aún no es el de las facturas de ahora: «…» y nada de «Además…»; nunca un número que segundos después cambia. */
  summary: { total: number; paid: number; balance: number; aunNoSeDebe?: number; pagadoDeLoPorHacer?: number; cuotasPorVencer?: number; cargando?: boolean; fallo?: boolean; onReintentar?: () => void };
  /* arreglos1 (M1 de t12): `fallo` = la lectura de lo que se debe falló tras sus reintentos: «—» y «No se pudo calcular lo que se debe · Reintentar» (`onReintentar`). */
  facturApiEnabled: boolean;
  onNewInvoice: () => void;
  /** Click en la fila — abre el InvoiceDetailModal. */
  onOpenInvoice: (inv: PatientBillingInvoice) => void;
  /** "Cobrar" por fila — abre el PaymentModal directo (DRAFT confirma primero). */
  onChargeInvoice: (inv: PatientBillingInvoice) => void;
  /** Badge CFDI "Timbrar" — abre el detalle con el formulario SAT desplegado. */
  onStampInvoice: (inv: PatientBillingInvoice) => void;
  /** H14: qué acciones de cobro ve la sesión. Sin la prop, todas. */
  permisosCobro?: { cobrar: boolean; timbrar: boolean; enviar: boolean; editar?: boolean };
  /**
   * N6 (MAPA-pacientes §9): esta pestaña siempre se monta junto al rail
   * (SideCards) — mismo `RAIL_TABS` en patient-detail-client.tsx — y el rail
   * ya trae su propia tarjeta "Estado de cuenta" con estos MISMOS `summary`.
   * El mini-resumen de abajo los repetía en tres cajas grandes, así que con
   * la bandera encendida se deja de pintar aquí; `summary` se sigue
   * recibiendo por compat mientras la bandera no llega a todas las clínicas.
   */
  redesignOn?: boolean;
}

const MONEY_CELL: CSSProperties = {
  textAlign: "right",
  fontVariantNumeric: "tabular-nums",
};

export function BillingTab({
  patientId,
  invoices,
  summary,
  facturApiEnabled,
  onNewInvoice,
  onOpenInvoice,
  onChargeInvoice,
  onStampInvoice,
  permisosCobro,
  redesignOn = false,
}: BillingTabProps) {
  const t = useT();

  return (
    <div>
      {/* Mini-resumen — mismos datos que el card "Estado de cuenta" del rail.
          Duplicado (N6): con la bandera encendida no se pinta aquí, solo en
          el rail. Se deja el bloque para las clínicas sin la bandera. */}
      {!redesignOn && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
            gap: 14,
            marginBottom: 14,
          }}
        >
          <KpiCard label={t("patients.sideCards.treatmentTotal")} value={fmtMXNdec(summary.total)} icon={Receipt} />
          <KpiCard label={t("patients.sideCards.paid")} value={fmtMXNdec(summary.paid)} icon={CheckCircle2} />
          <KpiCard label={t("patients.sideCards.pendingBalance")} value={summary.fallo ? "—" : summary.cargando ? "…" : fmtMXNdec(summary.balance)} icon={Clock} />
        </div>
      )}
      {!redesignOn && summary.fallo && (
        <p style={{ margin: "-6px 0 14px", fontSize: 12, color: "var(--text-3)" }} data-debe-sin-calcular>
          {t("patients.sideCards.noSeCalculoDebe")}
          {summary.onReintentar && (
            <> · <button type="button" className="underline" onClick={summary.onReintentar}>{t("patients.sideCards.reintentar")}</button></>
          )}
        </p>
      )}
      {!redesignOn && !summary.cargando && !summary.fallo && (summary.aunNoSeDebe ?? 0) > 0.005 && (
        <p style={{ margin: "-6px 0 14px", fontSize: 12, color: "var(--text-3)" }} data-aun-no-se-debe>
          {t("patients.sideCards.aunNoSeDebe", { monto: fmtMXNdec(summary.aunNoSeDebe ?? 0) })}
        </p>
      )}
      {!redesignOn && !summary.cargando && !summary.fallo && (summary.cuotasPorVencer ?? 0) > 0.005 && (
        <p style={{ margin: "-6px 0 14px", fontSize: 12, color: "var(--text-3)" }} data-cuotas-por-vencer>
          {t("patients.sideCards.cuotasPorVencer", { monto: fmtMXNdec(summary.cuotasPorVencer ?? 0) })}
        </p>
      )}
      {/* v16 (t5 de la v15, m1): «Pagado por adelantado» en su propia línea, después de las cuotas (ya no
          « · » detrás de «Además…»: suma también el adelanto de las notas a plazos, que no está ahí). Con
          Debe, el texto de la tarjeta («… sobre lo hecho»). */}
      {!redesignOn && !summary.cargando && !summary.fallo && (summary.pagadoDeLoPorHacer ?? 0) > 0.005 && (
        <p style={{ margin: "-6px 0 14px", fontSize: 12, color: "var(--text-3)" }} data-pagado-de-lo-por-hacer>
          {textoPagadoPorAdelantado(t, summary.pagadoDeLoPorHacer ?? 0, summary.balance)}
        </p>
      )}

      <CardNew
        noPad
        title={t("patients.billing.title")}
        action={
          <ButtonNew variant="primary" icon={<Plus size={14} />} onClick={onNewInvoice}>
            {t("clinical.emptyStates.invoicesNewCta")}
          </ButtonNew>
        }
      >
        {invoices.length === 0 ? (
          <div style={{ padding: "48px 24px", textAlign: "center", color: "var(--text-3)", fontSize: 13 }}>
            {t("patients.billing.empty")}
          </div>
        ) : (
          <div className={styles.tableScrollB}>
            <table className="table-new">
              <thead>
                <tr>
                  <th>{t("patients.billing.colInvoice")}</th>
                  <th>{t("common.date")}</th>
                  <th style={{ textAlign: "right" }}>{t("patients.billing.colAmount")}</th>
                  <th style={{ textAlign: "right" }}>{t("patients.billing.colPaid")}</th>
                  <th style={{ textAlign: "right" }}>{t("patients.billing.colBalance")}</th>
                  <th>{t("common.status")}</th>
                  <th>{t("billing.billingClient.thCfdi")}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {/* QA de Rafael #11: orden estable, la más reciente primero (desempate por folio). */}
                {ordenarFacturas(invoices).map((inv) => {
                  const badge = invoiceStatusBadge(inv.status);
                  // Cancelar NO pone balance a 0 en BD: la columna Saldo
                  // mostraría deuda en una fila que dice "Cancelada" — se
                  // muestra "—" porque no hay nada que cobrar.
                  const voided = isVoidedInvoice(inv);
                  return (
                    <tr key={inv.id} onClick={() => onOpenInvoice(inv)} style={{ cursor: "pointer" }}>
                      <td className="mono" style={{ color: "var(--text-2)", fontWeight: 600 }}>
                        {inv.invoiceNumber}
                      </td>
                      <td className="mono" style={{ color: "var(--text-2)" }}>
                        {formatDate(inv.createdAt)}
                      </td>
                      <td className="mono" style={{ ...MONEY_CELL, color: "var(--text-1)" }}>
                        {fmtMXNdec(inv.total)}
                      </td>
                      <td className="mono" style={{ ...MONEY_CELL, color: "var(--success)" }}>
                        {fmtMXNdec(inv.paid)}
                      </td>
                      <td
                        className="mono"
                        style={{
                          ...MONEY_CELL,
                          color: !voided && inv.balance > 0 ? "var(--warning)" : "var(--text-3)",
                        }}
                      >
                        {voided ? "—" : fmtMXNdec(inv.balance)}
                      </td>
                      <td>
                        <BadgeNew tone={badge.tone} dot>{t(badge.labelKey)}</BadgeNew>
                      </td>
                      {/* CFDI — mismo indicador que la lista de Caja: ✓ "Facturado
                          (CFDI)" si ya se timbró, "Timbrar" si el SAT está
                          configurado, o el estado neutro. */}
                      <td onClick={(e) => e.stopPropagation()}>
                        <InvoiceCfdiBadge
                          cfdiUuid={inv.cfdiUuid}
                          facturApiEnabled={facturApiEnabled}
                          onStamp={voided || permisosCobro?.timbrar === false ? undefined : () => onStampInvoice(inv)}
                        />
                      </td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }} onClick={(e) => e.stopPropagation()}>
                        {isChargeableInvoice(inv) && permisosCobro?.cobrar !== false && (
                          <ButtonNew variant="ghost" size="sm" onClick={() => onChargeInvoice(inv)}>
                            {t("patients.billing.rowCharge")}
                          </ButtonNew>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardNew>

      <div style={{ marginTop: 14 }}>
        <PagosMigradosCard patientId={patientId} />
      </div>
      <div style={{ marginTop: 14 }}>
        <GastosLaboratorioMigradosCard patientId={patientId} />
      </div>
      <div style={{ marginTop: 14 }}>
        <CuotasMigradasCard patientId={patientId} />
      </div>
      <div style={{ marginTop: 14 }}>
        <CitasMigradasCard patientId={patientId} />
      </div>
    </div>
  );
}
