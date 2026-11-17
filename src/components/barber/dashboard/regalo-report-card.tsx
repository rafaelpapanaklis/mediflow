"use client";

import type { Dictionary } from "@/i18n/t";
import type { GiftCardReport } from "@/lib/barber/regalo-core";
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
