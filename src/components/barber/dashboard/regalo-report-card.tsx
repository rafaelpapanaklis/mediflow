"use client";

import type { Dictionary } from "@/i18n/t";
import type { GiftCardReport } from "@/lib/barber/regalo-core";
import type { CouponReport } from "@/lib/barber/cupones-core";
import { CardNew } from "@/components/ui/design-system/card-new";
import { useBarberT } from "@/components/barber/cash/use-barber-t";
import { fmtMoney } from "./format";

/**
 * Reportes → «Tarjetas de regalo» (ws6-t1 regalo): vendidas y usadas en el
 * periodo, saldo pendiente hoy. Viaja solo con «Ver caja» y el SQL pegado.
 */
export function RegaloReportCard({ report, dict }: { report: GiftCardReport; dict: Dictionary }) {
  const t = useBarberT(dict);
  const rows: Array<{ key: string; label: string; amount: number; meta: string; hint?: string }> = [
    { key: "sold", label: t("report.sold"), amount: report.sold.total, meta: t("report.count", { count: report.sold.count }), hint: t("report.soldHint") },
    { key: "used", label: t("report.used"), amount: report.used.total, meta: t("report.uses", { count: report.used.count }), hint: t("report.usedHint") },
    { key: "outstanding", label: t("report.outstanding"), amount: report.outstanding.total, meta: t("report.count", { count: report.outstanding.count }) },
  ];
  if (report.expired.count > 0) {
    rows.push({ key: "expired", label: t("report.expired"), amount: report.expired.total, meta: t("report.count", { count: report.expired.count }) });
  }
  return (
    <CardNew title={t("report.title")}>
      <dl className="bdash-ledger" data-reporte-regalo>
        {rows.map((r) => (
          <div key={r.key} className="bdash-ledger__row" data-fila={r.key}>
            <dt>
              {r.label}
              <span className="bdash-ledger__meta">{r.meta}{r.hint ? ` · ${r.hint}` : ""}</span>
            </dt>
            <dd>{fmtMoney(r.amount)}</dd>
          </div>
        ))}
      </dl>
      <p className="bdash-note" style={{ marginTop: 10 }}>{t("report.hint")}</p>
    </CardNew>
  );
}

/**
 * Reportes → «Cupones» (ws6-t1 regalo, idea 16): tickets cobrados con cupón y
 * su descuento total en el periodo (ya va dentro de «Descuentos»).
 */
export function CuponesReportCard({ report, dict }: { report: CouponReport; dict: Dictionary }) {
  const t = useBarberT(dict);
  return (
    <CardNew title={t("cupones.report.title")}>
      {report.uses === 0 && report.reserved === 0 ? (
        <div className="bdash-empty" data-reporte-cupones="vacio">{t("cupones.report.none")}</div>
      ) : (
        <dl className="bdash-ledger" data-reporte-cupones>
          <div className="bdash-ledger__row" data-fila="usos">
            <dt>
              {t("cupones.report.uses")}
              <span className="bdash-ledger__meta">{t("cupones.report.usesCount", { count: report.uses })}</span>
            </dt>
            <dd>{report.uses}</dd>
          </div>
          <div className="bdash-ledger__row bdash-ledger__row--total" data-fila="descuento">
            <dt>{t("cupones.report.discount")}</dt>
            <dd>{fmtMoney(report.discount)}</dd>
          </div>
          {report.byCoupon.map((c) => (
            <div key={c.code} className="bdash-ledger__row" data-fila={`cupon-${c.code}`}>
              <dt>
                <span style={{ fontFamily: "monospace" }}>{c.code}</span>
                <span className="bdash-ledger__meta">{t("cupones.report.usesCount", { count: c.uses })}</span>
              </dt>
              <dd>{fmtMoney(c.discount)}</dd>
            </div>
          ))}
          {report.reserved > 0 ? (
            <div className="bdash-ledger__row" data-fila="apartados">
              <dt>{t("cupones.report.reserved")}</dt>
              <dd>{report.reserved}</dd>
            </div>
          ) : null}
        </dl>
      )}
      <p className="bdash-note" style={{ marginTop: 10 }}>{t("cupones.report.hint")}</p>
    </CardNew>
  );
}
