// ws6-t5 · M1 + idea 2: el renglón del descuento en el detalle de la comisión
// y en el recibo del barbero. Puro (client-safe).
//   «Descuento del ticket: −$100.00 (parte del servicio −$40.00)»
//   «Descuento del ticket: −$100.00 · no afecta al barbero (lo absorbe la barbería)»
import type { TicketDiscountInfo } from "@/lib/barber/descuento-comision-core";
import { fmtMoney } from "@/components/barber/cash/money";
import type { TFunction } from "@/i18n/t";

type T = TFunction;

export function entryDiscountText(d: TicketDiscountInfo, t: T): string {
  if (d.mode === "SHOP_ABSORBS") return t("comisiones.entryDiscountShop", { amount: fmtMoney(d.amount) });
  return t("comisiones.entryDiscount", { amount: fmtMoney(d.amount), share: fmtMoney(d.serviceShare) });
}
