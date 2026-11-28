import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { CardNew } from "@/components/ui/design-system/card-new";
import type { TFunction } from "@/i18n/t";
import type { InicioMoney } from "@/lib/barber/stats";
import { fmtMoney } from "./format";

/**
 * Inicio — «Vendido hoy» (ws6-t5 · anexo, decisión de Rafael 28-nov-2026:
 * «que "hoy" no traiga gastos, solo lo generado/vendido»).
 *
 * Antes la tarjeta abría en «−$150.00 · Te queda hoy» sin una sola venta: le
 * restaba al día el sueldo prorrateado, la renta de silla, las comisiones y
 * los gastos. Ahora enseña SOLO lo vendido hoy (ventas y servicios cobrados,
 * sin propinas) y, aparte, las propinas, que son de los barberos.
 *
 * Lo que NO cambia: la cuenta de Reportes y de Caja (semana, mes, «Te queda»
 * con gastos y lo de los barberos) sigue igual; el servidor sigue mandando
 * esas cifras (getDineroPeriodo), solo que esta tarjeta ya no las pinta.
 */
export function VendidoHoyCard({ m, t }: { m: InicioMoney; t: TFunction }) {
  const k = (key: string, vars?: Record<string, string | number>) => t(`barber.inicio.${key}`, vars);
  const sold = typeof m.income === "number" ? fmtMoney(m.income) : "—";
  return (
    <CardNew
      title={k("money.titleSold")}
      action={
        <Link href="/barber/caja" className="bdash-link">
          {k("cash.goCash")} <ArrowRight size={14} aria-hidden />
        </Link>
      }
    >
      <div className="bdash-big" data-vendido-hoy>
        <Money value={sold} />
      </div>
      <div className="bdash-big__label">
        {k("money.sold")} · {k("money.soldHint")}
      </div>
      {m.unavailable && (
        <div className="bdash-callout bdash-callout--warning" role="status" style={{ marginTop: 10 }}>
          <span className="bdash-callout__text">{k("money.unavailable")}</span>
        </div>
      )}
      <div className="bdash-foot">
        <span>{m.tips === null ? k("money.tipsApartNone") : k("money.tipsApart", { amount: fmtMoney(m.tips) })}</span>
        <span>{k("money.onlineNotIncluded")}</span>
      </div>
    </CardNew>
  );
}

function Money({ value }: { value: string }) {
  const m = /^(.*?)([.,]\d{2})$/.exec(value);
  if (!m) return <>{value}</>;
  return (
    <>
      {m[1]}
      <small className="bdash-cents">{m[2]}</small>
    </>
  );
}
