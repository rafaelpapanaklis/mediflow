"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Banknote, CheckCircle2, Copy, CreditCard, Landmark, MessageCircle, Minus, Plus, Printer, Star, Trash2, type LucideIcon } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import type { Dictionary } from "@/i18n/t";
import type { CheckoutContext, ClientLookup, PendingAppointment, SaleRow } from "@/lib/barber/cash";
import type { BonusPublic, SaleStarsOutcome, StarBonus, StarsView } from "@/lib/barber/stars-core";
import type { StarsCardChargeResult } from "@/lib/barber/tarjeta-cobro-core";
import type { SaleDraftRow } from "@/lib/barber/sale-drafts";
import { StarsCard, bonusWhatText, starsT } from "@/components/barber/stars/stars-card";
import type { BarberPaymentMethod } from "@/lib/barber/types";
import { loyaltyRedeemText } from "./loyalty-redeem-text";
import { BarberModal } from "./modal";
import { useBarberT } from "./use-barber-t";
import { fmtMoney, fmtTime, fromCents, parseAmountText, ticketDiscountCents, toCents, PAYMENT_METHOD_KEYS, type TicketDiscountMode } from "./money";
import { formatBarberPhone } from "@/lib/barber/phone-format";
import { TicketNewClient } from "./ticket-new-client";
import { TicketGiftCard, giftCentsOf, type GiftPick } from "./ticket-regalo";
import { TicketCoupon, couponCentsOf, type CouponPick } from "./ticket-cupon";
import { indexarAjustes, precioConBarbero } from "@/lib/barber/precio-barbero-core";
import { DEFAULT_DISCOUNT_COMMISSION_MODE, type DiscountCommissionMode } from "@/lib/barber/descuento-comision-core";

const DISCOUNT_COMMISSION_MODES: DiscountCommissionMode[] = ["FINAL_PRICE", "SHOP_ABSORBS"];

interface Line {
  key: string;
  kind: "service" | "product";
  id: string;
  name: string;
  qty: number;
  /** Precio unitario en pesos (del catálogo o congelado de la cita). */
  unitPrice: number;
  frozen: boolean;
  stock: number | null;
  /** Línea de un pedido de la tienda: precio del pedido, cantidad fija, no se quita. */
  order?: boolean;
}

/** Pedido de la tienda que este ticket entrega (sin pagar: se cobra aquí). */
export interface TicketProductOrder {
  id: string;
  folio: string;
  clientId: string | null;
  items: Array<{ productId: string; name: string; unitPrice: number; qty: number }>;
}

let lineSeq = 0;
const nextKey = () => `l${++lineSeq}`;

/** Las líneas de una nota «Por cobrar» con los precios de HOY del catálogo. */
function draftLines(draft: SaleDraftRow, checkout: CheckoutContext): Line[] {
  const out: Line[] = [];
  for (const l of draft.lines) {
    if (l.kind === "service") {
      const svc = checkout.services.find((x) => x.id === l.id);
      if (svc) out.push({ key: nextKey(), kind: "service", id: svc.id, name: svc.name, qty: l.qty, unitPrice: svc.price, frozen: false, stock: null });
    } else {
      const p = checkout.products.find((x) => x.id === l.id);
      if (p && p.stock > 0) out.push({ key: nextKey(), kind: "product", id: p.id, name: p.name, qty: Math.min(l.qty, p.stock), unitPrice: p.price, frozen: false, stock: p.stock });
    }
  }
  return out;
}

const METHODS: Array<{ value: BarberPaymentMethod; Icon: LucideIcon }> = [
  { value: "CASH", Icon: Banknote },
  { value: "CARD", Icon: CreditCard },
  { value: "SPEI", Icon: Landmark },
];

const TIP_FIXED = [20, 50, 100];
const TIP_PCT = [10, 15];

/** Lo que devuelve POST /api/barber/sales: el ticket + el resumen de estrellas. */
type ChargedSale = SaleRow & { stars?: SaleStarsOutcome | null; starsCard?: StarsCardChargeResult | null };

/** El catálogo de Caja → lo que pinta la tarjeta (sin importar nada del servidor). */
function toPublic(b: StarBonus): BonusPublic {
  return {
    id: b.id,
    name: b.name,
    cost: b.cost,
    what: {
      kind: b.kind,
      serviceName: b.kind === "service" ? b.serviceName : null,
      amount: b.kind === "amount" ? b.amount : null,
      percent: b.kind === "percent" ? b.percent : null,
      text: b.kind === "other" ? b.description : null,
    },
  };
}

type TipMode = { kind: "none" } | { kind: "fixed"; amount: number } | { kind: "pct"; pct: number } | { kind: "custom" };

export function TicketModal({
  dict,
  starsDict,
  locale = "es",
  checkout,
  appointment,
  initialClient = null,
  draft = null,
  onDraftSaved,
  productOrder = null,
  tz,
  onClose,
  onCharged,
}: {
  dict: Dictionary;
  /** Sub-árbol barber.estrellas. */
  starsDict?: Dictionary;
  locale?: string;
  checkout: CheckoutContext;
  appointment: PendingAppointment | null;
  /** Cliente ya puesto (el «Nuevo cobro» de su ficha). */
  initialClient?: ClientLookup | null;
  /** Nota «Por cobrar» que se abre para editarla o cobrarla. */
  draft?: SaleDraftRow | null;
  /** Se guardó como «Por cobrar» (el modal se cierra). */
  onDraftSaved?: () => void;
  /** Pedido de la tienda que se entrega y cobra con este ticket. */
  productOrder?: TicketProductOrder | null;
  tz: string;
  onClose: () => void;
  onCharged: (sale: SaleRow) => void;
}) {
  const t = useBarberT(dict);
  const st = useMemo(() => starsT(starsDict ?? {}), [starsDict]);
  const [bonusId, setBonusId] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [barberId, setBarberId] = useState<string>(
    appointment?.barberId ?? draft?.barberId ?? (checkout.barbers.length === 1 ? checkout.barbers[0].id : ""),
  );
  const [client, setClient] = useState<ClientLookup | null>(appointment?.client ?? initialClient);
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<ClientLookup[]>([]);
  // Texto cuya búsqueda YA contestó (para decir «nadie coincide» solo cuando es verdad).
  const [searched, setSearched] = useState("");
  const [lines, setLines] = useState<Line[]>(() =>
    productOrder && !appointment
      ? productOrder.items.map((it) => ({ key: nextKey(), kind: "product" as const, id: it.productId, name: it.name, qty: it.qty, unitPrice: it.unitPrice, frozen: true, stock: null, order: true }))
      : draft && !appointment
      ? draftLines(draft, checkout)
      : [
          ...(appointment?.services ?? []).map((s): Line => ({
            key: nextKey(),
            kind: "service",
            id: s.serviceId,
            name: s.name,
            qty: 1,
            unitPrice: s.priceAtBooking,
            frozen: true,
            stock: null,
          })),
          // Productos agregados desde la cita (cita «B»): el ticket ya los trae.
          ...(appointment?.draft?.items ?? []).flatMap((i): Line[] => {
            const p = checkout.products.find((x) => x.id === i.productId);
            if (!p || p.stock <= 0) return [];
            return [{ key: nextKey(), kind: "product", id: p.id, name: p.name, qty: Math.min(i.qty, p.stock), unitPrice: p.price, frozen: false, stock: p.stock }];
          }),
        ],
  );
  // Precio por barbero (idea 9): las líneas de servicio que NO vienen
  // congeladas de la cita se cobran a lo que cobra el barbero elegido, igual
  // que en createSale(). Cambiar de barbero las re-precia.
  const ajustes = useMemo(() => indexarAjustes(checkout.barberPrices ?? []), [checkout.barberPrices]);
  const precioDe = (s: { id: string; price: number }) => Number(precioConBarbero(s, barberId || null, ajustes));
  useEffect(() => {
    if (ajustes.size === 0) return;
    setLines((prev) =>
      prev.map((l) => {
        if (l.kind !== "service" || l.frozen) return l;
        const svc = checkout.services.find((x) => x.id === l.id);
        return svc ? { ...l, unitPrice: Number(precioConBarbero(svc, barberId || null, ajustes)) } : l;
      }),
    );
  }, [barberId, ajustes, checkout.services]);
  const [addServiceId, setAddServiceId] = useState("");
  const [addProductId, setAddProductId] = useState("");
  const [discountText, setDiscountText] = useState(draft?.payload.discountPct ?? draft?.payload.discount ?? "");
  // Descuento en pesos o en %: el SERVIDOR hace la cuenta (createSale, discountPct); aquí solo se ve y se valida.
  const [discountMode, setDiscountMode] = useState<TicketDiscountMode>(draft?.payload.discountPct ? "pct" : "amount");
  // ¿A quién le pega el descuento? (ws6-t5 · M1): por defecto «Sobre el precio final».
  const [discountCommission, setDiscountCommission] = useState<DiscountCommissionMode>(
    draft?.payload.discountCommission === "SHOP_ABSORBS" ? "SHOP_ABSORBS" : DEFAULT_DISCOUNT_COMMISSION_MODE,
  );
  // «10%» escrito con el selector en $: el selector pasa solo a % y el texto se queda sin el signo, así se manda
  // discountPct y el % lo convierte el servidor (unión pase 8, opción (a) del gerente: un solo cálculo).
  function onDiscountText(value: string) {
    if (/%\s*$/.test(value)) {
      setDiscountMode("pct");
      setDiscountText(value.replace(/\s*%\s*$/, ""));
      return;
    }
    setDiscountText(value);
  }
  const [tipMode, setTipMode] = useState<TipMode>({ kind: "none" });
  const [tipText, setTipText] = useState("");
  const [method, setMethod] = useState<BarberPaymentMethod>("CASH");
  // Tarjeta de regalo con que se paga una parte (ws6-t1 regalo).
  const [gift, setGift] = useState<GiftPick | null>(null);
  // Cupón (ws6-t1 regalo, idea 16): el que apartó la cita al reservar, o el que se escriba aquí.
  const [coupon, setCoupon] = useState<CouponPick | null>(
    appointment?.coupon ? { ...appointment.coupon, onePerClient: false, reserved: true } : null,
  );
  const [notes, setNotes] = useState(draft?.payload.notes ?? "");
  const [savingDraft, setSavingDraft] = useState(false);
  const [loyaltyKey, setLoyaltyKey] = useState<string | null>(null);
  const [membershipKey, setMembershipKey] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ChargedSale | null>(null);

  // Búsqueda de clientes (debounce corto).
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setSuggestions([]);
      return;
    }
    const handle = setTimeout(async () => {
      try {
        const res = await fetch(`/api/barber/sales/clients?q=${encodeURIComponent(q)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { clients: ClientLookup[] };
        setSuggestions(data.clients);
        setSearched(q);
      } catch {
        /* silencioso: es solo autocompletar */
      }
    }, 250);
    return () => clearTimeout(handle);
  }, [query]);

  const serviceLines = lines.filter((l) => l.kind === "service" && l.qty === 1);
  // Bonos que este cliente YA puede canjear (lo decidió el servidor al buscarlo).
  const readyBonuses = useMemo(
    () => (client ? checkout.bonuses.filter((b) => (client.availableBonusIds ?? []).includes(b.id)) : []),
    [client, checkout.bonuses],
  );
  const bonus = readyBonuses.find((b) => b.id === bonusId) ?? null;
  // Un bono de servicio fijo solo va contra ESE servicio; el de siempre, contra cualquiera.
  const bonusLines = bonus?.kind === "service"
    ? serviceLines.filter((l) => l.key !== membershipKey && (!bonus.serviceId || l.id === bonus.serviceId))
    : [];
  const bonusNeedsService = Boolean(bonus?.kind === "service" && bonusLines.length === 0);
  const loyaltyAvailable = readyBonuses.length > 0 && lines.length > 0;
  const membershipAvailable = Boolean(client?.activeMembership) && serviceLines.length > 0;
  // Qué queda gratis con un bono de servicio (el texto de siempre de la caja).
  const loyaltyText = loyaltyRedeemText(t, {
    stamps: bonus?.cost ?? checkout.loyaltyTarget,
    reward: bonus?.name ?? checkout.loyaltyReward,
    serviceName: bonus?.kind === "service" && loyaltyKey ? lines.find((l) => l.key === loyaltyKey)?.name : null,
  });

  // Si desaparece el cliente o la línea, el canje se apaga solo.
  useEffect(() => {
    if (bonusId && !readyBonuses.some((b) => b.id === bonusId)) setBonusId(null);
    if (loyaltyKey && (!bonus || bonus.kind !== "service" || !bonusLines.some((l) => l.key === loyaltyKey))) {
      setLoyaltyKey(bonus?.kind === "service" ? bonusLines[0]?.key ?? null : null);
    } else if (!loyaltyKey && bonus?.kind === "service" && bonusLines.length > 0) {
      setLoyaltyKey(bonusLines[0].key);
    }
    if (membershipKey && (!membershipAvailable || !lines.some((l) => l.key === membershipKey && l.kind === "service" && l.qty === 1))) setMembershipKey(null);
  }, [lines, loyaltyAvailable, membershipAvailable, loyaltyKey, membershipKey, bonusId, bonus, bonusLines, readyBonuses]);

  // Anticipo PAGADO de la cita (lo manda el servidor en `appointment.deposit`).
  // Aquí solo se PINTA: quien lo descuenta de verdad es createSale, dentro
  // de la transacción del cobro y con la misma cuenta (después del descuento
  // y sin dejar el ticket en negativo).
  const depositPaidCents = appointment?.deposit ? toCents(appointment.deposit.amount) : 0;

  const totals = useMemo(() => {
    const gross = lines.reduce((s, l) => {
      const covered = l.key === loyaltyKey || l.key === membershipKey;
      return s + (covered ? 0 : toCents(l.unitPrice) * l.qty);
    }, 0);
    // Bono de descuento: misma cuenta que el servidor (antes del descuento normal).
    let bonusOff = 0;
    if (bonus?.kind === "amount") bonusOff = Math.min(toCents(bonus.amount ?? 0), gross);
    else if (bonus?.kind === "percent") bonusOff = Math.round((gross * (bonus.percent ?? 0)) / 100);
    const grossAfterBonus0 = gross - bonusOff;
    // Cupón: sobre los servicios a los que aplica (sin los cubiertos), antes del descuento a mano.
    const couponOff = couponCentsOf(
      coupon,
      lines
        .filter((l) => l.key !== loyaltyKey && l.key !== membershipKey)
        .map((l) => ({ kind: l.kind, id: l.id, cents: toCents(l.unitPrice) * l.qty })),
      grossAfterBonus0,
    );
    const grossAfterBonus = grossAfterBonus0 - couponOff;
    const disc = ticketDiscountCents(grossAfterBonus, discountText, discountMode);
    const discount = disc.cents;
    // Lo que vale el servicio ya con descuento: base de la propina en %.
    const due = grossAfterBonus - discount;
    const deposit = Math.min(depositPaidCents, due);
    const subtotal = due - deposit;
    let tip = 0;
    if (tipMode.kind === "fixed") tip = toCents(tipMode.amount);
    else if (tipMode.kind === "pct") tip = Math.round((due * tipMode.pct) / 100);
    else if (tipMode.kind === "custom") {
      const p = parseAmountText(tipText);
      tip = p === null ? 0 : toCents(p);
    }
    return { gross, bonusOff, couponOff, discount, deposit, depositRest: depositPaidCents - deposit, subtotal, tip, total: subtotal + tip, discountInvalid: disc.invalid, discountReason: disc.reason, discountCapped: disc.capped };
  }, [lines, loyaltyKey, membershipKey, discountText, discountMode, tipMode, tipText, depositPaidCents, bonus, coupon]);

  function addService() {
    const s = checkout.services.find((x) => x.id === addServiceId);
    if (!s) return;
    setLines((prev) => [...prev, { key: nextKey(), kind: "service", id: s.id, name: s.name, qty: 1, unitPrice: precioDe(s), frozen: false, stock: null }]);
    setAddServiceId("");
  }
  function addProduct() {
    const p = checkout.products.find((x) => x.id === addProductId);
    if (!p || p.stock <= 0) return;
    setLines((prev) => {
      const existing = prev.find((l) => l.kind === "product" && l.id === p.id && !l.order);
      if (existing) {
        return prev.map((l) => (l.key === existing.key ? { ...l, qty: Math.min(l.qty + 1, p.stock) } : l));
      }
      return [...prev, { key: nextKey(), kind: "product", id: p.id, name: p.name, qty: 1, unitPrice: p.price, frozen: false, stock: p.stock }];
    });
    setAddProductId("");
  }
  function changeQty(key: string, delta: number) {
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== key) return l;
        const max = l.stock ?? 99;
        return { ...l, qty: Math.max(1, Math.min(max, l.qty + delta)) };
      }),
    );
  }
  function removeLine(key: string) {
    setLines((prev) => prev.filter((l) => l.key !== key));
  }

  const tipInvalid = tipMode.kind === "custom" && parseAmountText(tipText) === null;
  const tipNeedsBarber = totals.tip > 0 && !barberId;
  // Lo que paga la tarjeta de regalo: tope en lo que se debe (con propina) y en su saldo.
  const giftPay = giftCentsOf(gift, totals.total);
  const canSubmit = lines.length > 0 && !submitting && !totals.discountInvalid && !tipInvalid && !tipNeedsBarber && !bonusNeedsService && !giftPay.invalid && !(coupon && coupon.onePerClient && !coupon.reserved && !client);

  async function submit() {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const body = {
        appointmentId: appointment?.id ?? null,
        clientId: client?.id ?? null,
        barberId: barberId || null,
        items: lines.map((l) => ({ kind: l.kind, id: l.id, qty: l.qty })),
        // En % viaja el porcentaje: el servidor lo convierte con su redondeo.
        discount: discountMode === "amount" ? fromCents(totals.discount) : null,
        discountPct: discountMode === "pct" && totals.discount > 0 ? discountText.trim() : null,
        discountCommission: totals.discount > 0 && checkout.features.commissions ? discountCommission : null,
        tip: fromCents(totals.tip),
        paymentMethod: method,
        redeemBonusId: bonus ? bonus.id : null,
        redeemLoyaltyItemIndex: bonus?.kind === "service" && loyaltyKey ? lines.findIndex((l) => l.key === loyaltyKey) : null,
        membershipItemIndex: membershipKey ? lines.findIndex((l) => l.key === membershipKey) : null,
        // La nota «Por cobrar» que este ticket salda (se marca en la misma transacción).
        draftId: draft?.id ?? appointment?.draft?.id ?? null,
        // Versión de la nota de la visita que se cargó: si alguien la cambia
        // mientras se cobra, el servidor no cobra lo viejo (ws6-t6 r1, m4).
        draftVersion: draft?.id ? null : (appointment?.draft?.version ?? null),
        // El pedido de la tienda que este ticket entrega (ídem, una sola vez).
        productOrderId: productOrder?.id ?? null,
        // La parte que paga la tarjeta de regalo (el servidor la gasta con la tarjeta bloqueada).
        giftCard: gift && giftPay.cents > 0 ? { code: gift.code, amount: fromCents(giftPay.cents).toFixed(2) } : null,
        // El cupón escrito aquí; el apartado al reservar lo pone el servidor solo.
        couponCode: coupon && !coupon.reserved ? coupon.code : null,
        notes: notes.trim() || null,
      };
      const res = await fetch("/api/barber/sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as ChargedSale & { error?: string; code?: string };
      if (!res.ok) {
        if (data.code === "OUT_OF_STOCK") setError(`${t("ticket.errorStock")} ${data.error ?? ""}`.trim());
        else setError(data.error ?? t("common.error"));
        return;
      }
      setResult(data);
      onCharged(data);
    } catch {
      setError(t("common.error"));
    } finally {
      setSubmitting(false);
    }
  }

  // «Guardar sin cobrar»: la nota guarda QUÉ se cobrará, no importes. No
  // toca el corte, ingresos, comisiones ni estrellas (eso lo hace el cobro).
  const canSaveDraft = checkout.draftsReady === true && Boolean(client) && !appointment && !productOrder && Boolean(onDraftSaved);
  async function saveDraft() {
    if (!client || lines.length === 0 || totals.discountInvalid || savingDraft) return;
    setSavingDraft(true);
    setError(null);
    try {
      const res = await fetch("/api/barber/sales/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: draft?.id ?? null,
          clientId: client.id,
          payload: {
            items: lines.map((l) => ({ kind: l.kind, id: l.id, qty: l.qty })),
            barberId: barberId || null,
            discount: discountMode === "amount" && totals.discount > 0 ? fromCents(totals.discount).toFixed(2) : null,
            discountPct: discountMode === "pct" && totals.discount > 0 ? discountText.trim() : null,
            discountCommission: totals.discount > 0 && discountCommission === "SHOP_ABSORBS" ? "SHOP_ABSORBS" : null,
            notes: notes.trim() || null,
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? t("common.error"));
        return;
      }
      onDraftSaved?.();
      onClose();
    } catch {
      setError(t("common.error"));
    } finally {
      setSavingDraft(false);
    }
  }

  function resetForAnother() {
    setResult(null);
    setLines([]);
    setClient(null);
    setQuery("");
    setDiscountText("");
    setTipMode({ kind: "none" });
    setTipText("");
    setNotes("");
    setLoyaltyKey(null);
    setBonusId(null);
    setLinkCopied(false);
    setMembershipKey(null);
    setGift(null);
    setCoupon(null);
    setError(null);
  }

  const title = appointment ? t("ticket.fromAppointment", { time: fmtTime(appointment.startAt, tz) }) : productOrder ? t("ticket.fromOrder", { folio: productOrder.folio }) : t("ticket.title");

  if (result) {
    const out = result.stars ?? null;
    const cardUrl = out?.cardPath && typeof window !== "undefined" ? `${window.location.origin}${out.cardPath}` : null;
    // ws6-t1: ¿le llegó sola por WhatsApp, o queda el botón para mandarla a mano?
    const envio = result.starsCard ?? null;
    // La tarjeta dibujada con lo que dijo el servidor (sin otra llamada).
    const miniView: StarsView | null = out
      ? {
          enabled: true,
          firstName: out.firstName,
          stars: out.stars,
          slots: out.next ? out.next.cost : Math.max(out.stars, 1),
          next: out.next
            ? {
                bonus: checkout.bonuses.map(toPublic).find((b) => b.name === out.next!.name && b.cost === out.next!.cost) ?? {
                  id: "next", name: out.next.name, cost: out.next.cost,
                  what: { kind: "other", serviceName: null, amount: null, percent: null, text: null },
                },
                remaining: out.next.remaining,
              }
            : null,
          available: [],
          catalog: checkout.bonuses.map(toPublic),
          history: [],
          usedCount: 0,
        }
      : null;
    return (
      <BarberModal open title={t("ticket.success")} onClose={onClose} closeLabel={t("common.close")}>
        <div className="bcaja-success">
          <div className="bcaja-success__icon"><CheckCircle2 size={28} /></div>
          <div className="bcaja-success__amount">{fmtMoney(result.total)}</div>
          <div className="bcaja-hint">{t("ticket.successBody", { amount: fmtMoney(result.total), method: t(PAYMENT_METHOD_KEYS[result.paymentMethod]) })}</div>
          {result.newSessionAfterCut ? (
            <div className="bcaja-alert bcaja-alert--warning" role="status" data-cobro-tras-corte style={{ textAlign: "left" }}>
              {t("ticket.afterCut", { time: fmtTime(result.newSessionAfterCut, tz) })}
            </div>
          ) : null}
          {(result.giftCardPaid ?? 0) > 0 ? (
            <div className="bcaja-hint" data-pagado-regalo>{t("regalo.paidWith", { amount: fmtMoney(result.giftCardPaid) })}</div>
          ) : null}
          {out && miniView ? (
            <div data-estrellas-cobro style={{ width: "100%", maxWidth: 420, margin: "10px auto 0", textAlign: "left", display: "grid", gap: 8 }}>
              <div className="bcaja-alert bcaja-alert--info" role="status" style={{ fontWeight: 700 }}>
                {out.gained > 0
                  ? out.next
                    ? st("caja.gained", { name: out.firstName, count: out.stars, total: out.next.cost })
                    : st("caja.gainedNoGoal", { name: out.firstName, count: out.stars })
                  : st("caja.noStar")}
                {out.reached.length > 0 ? <div style={{ marginTop: 4 }}>{st("caja.reached", { bonus: out.reached.join(", ") })}</div> : null}
                {out.used ? (
                  <div style={{ marginTop: 4, fontWeight: 500 }}>{st("caja.used", { bonus: out.used.name, count: out.used.stars, left: out.stars })}</div>
                ) : null}
              </div>
              <StarsCard view={miniView} t={st} audience="staff" locale={locale} />
              {cardUrl ? (
                <div style={{ display: "grid", justifyItems: "center", gap: 6, marginTop: 4 }}>
                  <div className="bcaja-hint" style={{ fontWeight: 600 }}>{st("caja.showCard")}</div>
                  <div style={{ borderRadius: 12, overflow: "hidden", lineHeight: 0 }}>
                    <QRCodeSVG value={cardUrl} size={148} level="M" marginSize={2} />
                  </div>
                  <button
                    type="button"
                    className="btn-new btn-new--secondary btn-new--sm"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(cardUrl);
                        setLinkCopied(true);
                      } catch {
                        /* sin portapapeles: el QR sigue en pantalla */
                      }
                    }}
                  >
                    <Copy size={13} /> {linkCopied ? st("staff.copied") : st("staff.copy")}
                  </button>
                </div>
              ) : null}
              {envio?.status === "sent" ? (
                <div className="bcaja-alert bcaja-alert--success" role="status" data-tarjeta-envio="sent">
                  {st("caja.cardSentWa", { name: out.firstName })}
                </div>
              ) : envio?.status === "queued" ? (
                <div className="bcaja-hint" data-tarjeta-envio="queued" style={{ textAlign: "center" }}>
                  {st("caja.cardQueuedWa", { name: out.firstName })}
                </div>
              ) : envio?.status === "manual" && envio.manualHref ? (
                <div style={{ display: "grid", justifyItems: "center", gap: 4 }} data-tarjeta-envio="manual">
                  <a
                    href={envio.manualHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-new btn-new--secondary btn-new--sm"
                    data-accion="mandar-su-tarjeta"
                  >
                    <MessageCircle size={13} /> {st("caja.sendCardManual")}
                  </a>
                  <div className="bcaja-hint" style={{ textAlign: "center" }}>
                    {st(envio.reason === "outsideWindow" ? "caja.sendCardManualHintFree" : "caja.sendCardManualHint")}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center", marginTop: 8 }}>
            <Link href={`/barber/caja/ticket/${result.id}`} className="btn-new btn-new--secondary" target="_blank">
              <Printer size={14} /> {t("ticket.printTicket")}
            </Link>
            {!appointment && (
              <button type="button" className="btn-new btn-new--secondary" onClick={resetForAnother}>
                {t("ticket.newTicket")}
              </button>
            )}
            <button type="button" className="btn-new barber-btn-primary" onClick={onClose}>{t("ticket.done")}</button>
          </div>
        </div>
      </BarberModal>
    );
  }

  return (
    <BarberModal
      open
      wide
      title={title}
      onClose={onClose}
      closeLabel={t("common.close")}
      footer={
        <>
          <button type="button" className="btn-new btn-new--ghost" onClick={onClose} disabled={submitting}>{t("common.cancel")}</button>
          {canSaveDraft && (
            <button
              type="button"
              className="btn-new btn-new--secondary"
              onClick={saveDraft}
              disabled={savingDraft || submitting || lines.length === 0 || totals.discountInvalid}
              data-accion="guardar-sin-cobrar"
            >
              {savingDraft ? t("ticket.savingDraft") : t("ticket.saveDraft")}
            </button>
          )}
          <button type="button" className="btn-new barber-btn-primary" onClick={submit} disabled={!canSubmit}>
            {submitting ? t("ticket.charging") : t("ticket.confirm", { amount: fmtMoney(fromCents(totals.total)) })}
          </button>
        </>
      }
    >
      <div className="bcaja-form">
        {error && <div className="bcaja-alert bcaja-alert--danger" role="alert">{error}</div>}

        {depositPaidCents > 0 && (
          <div className="bcaja-alert bcaja-alert--info">
            {t("ticket.depositNotice", { amount: fmtMoney(fromCents(depositPaidCents)) })}
          </div>
        )}

        <div className="bcaja-form__grid">
          {/* Barbero */}
          <div className="field-new">
            <label className="field-new__label">{t("ticket.barber")}</label>
            <select className="input-new" value={barberId} onChange={(e) => setBarberId(e.target.value)}>
              <option value="">{t("ticket.barberNone")}</option>
              {checkout.barbers.map((b) => (
                <option key={b.id} value={b.id}>{b.nickname || b.name}</option>
              ))}
            </select>
            {/* Un ticket es de UN barbero (comisión y propina van a él): decisión D5, lógica L2. */}
            <div className="bcaja-hint" data-ticket-un-barbero>{t("ticket.barberOneHint")}</div>
          </div>

          {/* Cliente */}
          <div className="field-new">
            <label className="field-new__label">{t("ticket.client")}</label>
            {client ? (
              <div className="bcaja-client">
                <div style={{ minWidth: 0 }}>
                  <div className="bcaja-client__name">{client.name}</div>
                  <div className="bcaja-client__meta">
                    {formatBarberPhone(client.phone)}
                    {/* Sellos y premio: los de ESTA barbería (umbral, premio y encendido). */}
                    {checkout.loyaltyEnabled ? ` · ${st("caja.starsShort", { count: client.loyaltyCount })}` : ""}
                    {readyBonuses.length > 0 ? ` · ${t("ticket.loyaltyEligible", { reward: readyBonuses.map((b) => b.name).join(", ") })}` : ""}
                    {client.activeMembership
                      ? ` · ${t("ticket.membershipActive", { name: client.activeMembership.name })} (${client.activeMembership.cutsLeft === null ? t("ticket.membershipUnlimited") : t("ticket.membershipCutsLeft", { count: client.activeMembership.cutsLeft })})`
                      : ""}
                    {/* Próximo periodo ya pagado (D1): sus cortes se usan cuando empiece. */}
                    {client.nextMembershipPeriod
                      ? ` · ${t("ticket.membershipNext", { date: new Date(client.nextMembershipPeriod.startAt).toLocaleDateString("es-MX", { day: "numeric", month: "short", timeZone: "America/Mexico_City" }) })}`
                      : ""}
                  </div>
                </div>
                <button type="button" className="btn-new btn-new--ghost btn-new--sm" onClick={() => setClient(null)}>{t("ticket.clientClear")}</button>
              </div>
            ) : appointment?.clientName && !appointment.clientId ? (
              <div className="bcaja-client"><div className="bcaja-client__name">{appointment.clientName}</div></div>
            ) : (
              <div style={{ position: "relative" }}>
                <input className="input-new" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("ticket.clientSearch")} autoComplete="off" />
                {suggestions.length > 0 && (
                  <div className="bcaja-suggest">
                    {suggestions.map((c) => (
                      <button key={c.id} type="button" className="bcaja-suggest__item" onClick={() => { setClient(c); setQuery(""); setSuggestions([]); }}>
                        <div className="bcaja-client__name">{c.name}</div>
                        <div className="bcaja-client__meta">{formatBarberPhone(c.phone)}{checkout.loyaltyEnabled ? ` · ${st("caja.starsShort", { count: c.loyaltyCount })}` : ""}</div>
                      </button>
                    ))}
                  </div>
                )}
                {query.trim().length >= 2 && searched === query.trim() && suggestions.length === 0 ? (
                  <TicketNewClient
                    key={searched}
                    t={t}
                    query={searched}
                    onPicked={(c) => { setClient(c); setQuery(""); setSuggestions([]); setSearched(""); }}
                  />
                ) : null}
              </div>
            )}
          </div>
        </div>

        {/* Líneas */}
        <div className="field-new">
          <label className="field-new__label">{t("ticket.lines")}</label>
          {lines.length === 0 ? (
            <div className="bcaja-hint">{t("ticket.empty")}</div>
          ) : (
            <div className="bcaja-lines">
              {lines.map((l) => {
                const covered = l.key === loyaltyKey || l.key === membershipKey;
                return (
                  <div key={l.key} className="bcaja-line">
                    <div style={{ minWidth: 0 }}>
                      <div className="bcaja-line__name">{l.name}</div>
                      <div className="bcaja-line__hint">
                        {covered ? t("ticket.free") : fmtMoney(l.unitPrice)}
                        {l.order ? ` · ${t("ticket.orderPrice", { folio: productOrder?.folio ?? "" })}` : l.frozen ? ` · ${t("ticket.frozenPrice")}` : ""}
                        {l.stock !== null ? ` · ${t("ticket.stockLeft", { count: l.stock })}` : ""}
                      </div>
                    </div>
                    {l.order ? (
                      <span className="bcaja-qty"><span className="bcaja-qty__n">×{l.qty}</span></span>
                    ) : (
                    <div className="bcaja-qty">
                      <button type="button" className="bcaja-qty__btn" onClick={() => changeQty(l.key, -1)} disabled={l.qty <= 1} aria-label="−"><Minus size={12} /></button>
                      <span className="bcaja-qty__n">{l.qty}</span>
                      <button type="button" className="bcaja-qty__btn" onClick={() => changeQty(l.key, 1)} disabled={l.stock !== null && l.qty >= l.stock} aria-label="+"><Plus size={12} /></button>
                    </div>
                    )}
                    <span className="bcaja-line__price">{fmtMoney(covered ? 0 : l.unitPrice * l.qty)}</span>
                    {l.order ? <span aria-hidden="true" style={{ width: 28 }} /> : (
                    <button type="button" className="icon-btn-new" onClick={() => removeLine(l.key)} aria-label={t("ticket.remove")} title={t("ticket.remove")}><Trash2 size={13} /></button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="bcaja-form__grid">
          <div className="field-new">
            <label className="field-new__label">{t("ticket.addService")}</label>
            <div style={{ display: "flex", gap: 6 }}>
              <select className="input-new" value={addServiceId} onChange={(e) => setAddServiceId(e.target.value)}>
                <option value="">—</option>
                {checkout.services.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} · {fmtMoney(precioDe(s))}</option>
                ))}
              </select>
              <button type="button" className="btn-new btn-new--secondary" onClick={addService} disabled={!addServiceId} aria-label={t("ticket.addServiceBtn")} title={t("ticket.addServiceBtn")}><Plus size={14} /></button>
            </div>
          </div>
          <div className="field-new">
            <label className="field-new__label">{t("ticket.addProduct")}</label>
            {checkout.features.products && checkout.products.length === 0 ? (
              <div className="bcaja-hint">{t("ticket.noProductsYet")}</div>
            ) : checkout.features.products ? (
              <div style={{ display: "flex", gap: 6 }}>
                <select className="input-new" value={addProductId} onChange={(e) => setAddProductId(e.target.value)}>
                  <option value="">—</option>
                  {checkout.products.filter((p) => !productOrder || !productOrder.items.some((it) => it.productId === p.id)).map((p) => (
                    <option key={p.id} value={p.id} disabled={p.stock <= 0}>
                      {p.name} · {fmtMoney(p.price)} · {p.stock <= 0 ? t("ticket.outOfStock") : t("ticket.stockLeft", { count: p.stock })}
                    </option>
                  ))}
                </select>
                <button type="button" className="btn-new btn-new--secondary" onClick={addProduct} disabled={!addProductId} aria-label={t("ticket.addProductBtn")} title={t("ticket.addProductBtn")}><Plus size={14} /></button>
              </div>
            ) : (
              <div className="bcaja-hint">{t("ticket.noProductsInPlan")}</div>
            )}
          </div>
        </div>

        {/* Canjes */}
        {(loyaltyAvailable || membershipAvailable) && (
          <div className="bcaja-form__grid">
            {loyaltyAvailable && (
              <div className="field-new" data-bono>
                <label className="field-new__label" htmlFor="ticket-bono" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Star size={13} /> {st("caja.applyBonus")}
                </label>
                <select
                  id="ticket-bono"
                  className="input-new"
                  value={bonusId ?? ""}
                  onChange={(e) => {
                    setBonusId(e.target.value || null);
                    setLoyaltyKey(null);
                  }}
                >
                  <option value="">{st("caja.bonusNone")}</option>
                  {readyBonuses.map((b) => (
                    <option key={b.id} value={b.id}>{st("caja.bonusOption", { bonus: b.name, count: b.cost })}</option>
                  ))}
                </select>
                {bonus ? (
                  <div className="bcaja-hint" style={{ marginTop: 4 }}>{bonusWhatText(st, toPublic(bonus).what, locale)}</div>
                ) : null}
                {bonus?.kind === "service" && bonusLines.length > 1 && loyaltyKey ? (
                  <select className="input-new" style={{ marginTop: 6 }} value={loyaltyKey} onChange={(e) => setLoyaltyKey(e.target.value)} aria-label={st("caja.applyTo")}>
                    {bonusLines.map((l) => <option key={l.key} value={l.key}>{l.name}</option>)}
                  </select>
                ) : null}
                {bonusNeedsService ? (
                  <div className="bcaja-alert bcaja-alert--info" style={{ marginTop: 6 }}>{st("caja.needsService", { service: bonus?.serviceName ?? "" })}</div>
                ) : null}
                {bonus?.kind === "service" && loyaltyText.effect ? <div className="bcaja-hint" style={{ marginTop: 4 }}>{loyaltyText.effect}</div> : null}
                {bonus?.kind === "other" && bonus.description ? (
                  <div className="bcaja-hint" style={{ marginTop: 4 }}>{st("caja.bonusGift", { text: bonus.description })}</div>
                ) : null}
              </div>
            )}
            {membershipAvailable && (
              <div className="field-new">
                <label className="field-new__label" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <input type="checkbox" checked={membershipKey !== null} onChange={(e) => setMembershipKey(e.target.checked ? (serviceLines.find((l) => l.key !== loyaltyKey)?.key ?? null) : null)} />
                  {t("ticket.membershipUse")}
                </label>
                {membershipKey && (
                  <select className="input-new" value={membershipKey} onChange={(e) => setMembershipKey(e.target.value)} aria-label={t("ticket.membershipApplyTo")}>
                    {serviceLines.filter((l) => l.key !== loyaltyKey).map((l) => <option key={l.key} value={l.key}>{l.name}</option>)}
                  </select>
                )}
              </div>
            )}
          </div>
        )}

        <div className="bcaja-form__grid">
          {/* Descuento */}
          <div className="field-new">
            <label className="field-new__label" htmlFor="ticket-discount">{t("ticket.discount")}</label>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <div className="bcaja-chips" role="radiogroup" aria-label={t("ticket.discountMode")}>
                <button type="button" role="radio" aria-checked={discountMode === "amount"} className={`bcaja-chip ${discountMode === "amount" ? "bcaja-chip--on" : ""}`} onClick={() => setDiscountMode("amount")}>$</button>
                <button type="button" role="radio" aria-checked={discountMode === "pct"} className={`bcaja-chip ${discountMode === "pct" ? "bcaja-chip--on" : ""}`} onClick={() => setDiscountMode("pct")}>%</button>
              </div>
              <input id="ticket-discount" className="input-new" inputMode="decimal" value={discountText} onChange={(e) => onDiscountText(e.target.value)} placeholder={discountMode === "pct" ? "0" : "0.00"} aria-invalid={totals.discountInvalid || undefined} style={{ flex: 1, minWidth: 0 }} />
            </div>
            {totals.discountInvalid ? (
              <div className="bcaja-hint" role="alert" style={{ color: "var(--danger)" }}>
                {t(totals.discountReason === "percent" ? "ticket.discountPercentMax" : "ticket.discountInvalid")}
              </div>
            ) : totals.discountCapped ? (
              <div className="bcaja-hint" role="status">{t("ticket.discountCapped")}</div>
            ) : (
              <div className="bcaja-hint">
                {discountMode === "pct" && totals.discount > 0
                  ? t("ticket.discountPctApplied", { amount: fmtMoney(fromCents(totals.discount)) })
                  : t("ticket.discountHint")}
              </div>
            )}
            {/* Sin Comisiones en el plan no hay a quién le pegue: no se pregunta (va «Sobre el precio final»). */}
            {checkout.features.commissions && totals.discount > 0 && !totals.discountInvalid && (
              <div data-descuento-comision style={{ marginTop: 8 }}>
                <div className="field-new__label" id="ticket-discount-commission">{t("ticket.discountCommission")}</div>
                <div className="bcaja-chips" role="radiogroup" aria-labelledby="ticket-discount-commission">
                  {DISCOUNT_COMMISSION_MODES.map((m) => (
                    <button key={m} type="button" role="radio" aria-checked={discountCommission === m} className={`bcaja-chip ${discountCommission === m ? "bcaja-chip--on" : ""}`} onClick={() => setDiscountCommission(m)}>
                      {t(`ticket.discountCommission${m}`)}
                    </button>
                  ))}
                </div>
                <div className="bcaja-hint">{t(`ticket.discountCommissionHint${discountCommission}`)}</div>
              </div>
            )}
          </div>

          {/* Propina */}
          {checkout.features.tips && (
            <div className="field-new">
              <label className="field-new__label">{t("ticket.tip")}</label>
              <div className="bcaja-chips">
                <button type="button" className={`bcaja-chip ${tipMode.kind === "none" ? "bcaja-chip--on" : ""}`} onClick={() => setTipMode({ kind: "none" })}>{t("ticket.tipNone")}</button>
                {TIP_FIXED.map((a) => (
                  <button key={a} type="button" className={`bcaja-chip ${tipMode.kind === "fixed" && tipMode.amount === a ? "bcaja-chip--on" : ""}`} onClick={() => setTipMode({ kind: "fixed", amount: a })}>{fmtMoney(a)}</button>
                ))}
                {TIP_PCT.map((p) => (
                  <button key={p} type="button" className={`bcaja-chip ${tipMode.kind === "pct" && tipMode.pct === p ? "bcaja-chip--on" : ""}`} onClick={() => setTipMode({ kind: "pct", pct: p })}>{p}%</button>
                ))}
                <button type="button" className={`bcaja-chip ${tipMode.kind === "custom" ? "bcaja-chip--on" : ""}`} onClick={() => setTipMode({ kind: "custom" })}>{t("ticket.tipCustom")}</button>
              </div>
              {tipMode.kind === "custom" && (
                <input className="input-new" inputMode="decimal" value={tipText} onChange={(e) => setTipText(e.target.value)} placeholder="0.00" aria-invalid={tipInvalid || undefined} style={{ marginTop: 6 }} />
              )}
              {tipInvalid ? <div className="bcaja-hint" role="alert" style={{ color: "var(--danger)" }}>{t("ticket.tipInvalid")}</div> : <div className="bcaja-hint">{tipNeedsBarber ? t("ticket.tipNeedsBarber") : t("ticket.tipHint")}</div>}
            </div>
          )}
        </div>

        {/* Cupón (ws6-t1 regalo, idea 16): solo con el SQL pegado y sin pedido pagado en línea. */}
        {(checkout.couponsReady || coupon?.reserved) && !productOrder ? (
          <TicketCoupon t={t} pick={coupon} hasClient={Boolean(client)} discountCents={totals.couponOff} fmt={(c) => fmtMoney(fromCents(c))} onChange={setCoupon} />
        ) : null}

        {/* Tarjeta de regalo (ws6-t1 regalo): solo con el SQL pegado y sin pedido pagado en línea. */}
        {checkout.giftCardsReady && !productOrder ? (
          <TicketGiftCard t={t} gift={gift} dueCents={totals.total} onChange={setGift} />
        ) : null}

        {/* Método */}
        <div className="field-new">
          <label className="field-new__label">{t("ticket.paymentMethod")}</label>
          <div className="bcaja-seg" role="radiogroup">
            {METHODS.map(({ value, Icon }) => (
              <button key={value} type="button" role="radio" aria-checked={method === value} className={`bcaja-seg__btn ${method === value ? "bcaja-seg__btn--on" : ""}`} onClick={() => setMethod(value)}>
                <Icon size={15} /> {t(PAYMENT_METHOD_KEYS[value])}
              </button>
            ))}
          </div>
        </div>

        <div className="field-new">
          <label className="field-new__label">{t("ticket.notes")}</label>
          <input className="input-new" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
        </div>

        {/* Totales */}
        <div className="bcaja-totals">
          {totals.bonusOff > 0 && bonus && (
            <div className="bcaja-totals__row"><span>{st("caja.bonusDiscount", { bonus: bonus.name })}</span><span>−{fmtMoney(fromCents(totals.bonusOff))}</span></div>
          )}
          {totals.couponOff > 0 && coupon && (
            <div className="bcaja-totals__row" data-total-cupon><span>{t("cupon.applied", { code: coupon.code })}</span><span>−{fmtMoney(fromCents(totals.couponOff))}</span></div>
          )}
          {totals.discount > 0 && (
            <div className="bcaja-totals__row"><span>{t("common.discount")}</span><span>−{fmtMoney(fromCents(totals.discount))}</span></div>
          )}
          {totals.deposit > 0 && (
            <div className="bcaja-totals__row"><span>{t("ticket.depositApplied")}</span><span>−{fmtMoney(fromCents(totals.deposit))}</span></div>
          )}
          {depositPaidCents > 0 && totals.depositRest > 0 && (
            <div className="bcaja-hint">{t("ticket.depositRest", { amount: fmtMoney(fromCents(totals.depositRest)) })}</div>
          )}
          <div className="bcaja-totals__row"><span>{t("ticket.subtotal")}</span><span>{fmtMoney(fromCents(totals.subtotal))}</span></div>
          {totals.tip > 0 && (
            <div className="bcaja-totals__row"><span>{t("common.tip")}</span><span>{fmtMoney(fromCents(totals.tip))}</span></div>
          )}
          <div className="bcaja-totals__row bcaja-totals__row--big"><span>{t("ticket.total")}</span><span>{fmtMoney(fromCents(totals.total))}</span></div>
          {gift && giftPay.cents > 0 && !giftPay.invalid ? (
            <>
              <div className="bcaja-totals__row" data-total-regalo><span>{t("regalo.applied", { code: gift.code })}</span><span>−{fmtMoney(fromCents(giftPay.cents))}</span></div>
              <div className="bcaja-totals__row bcaja-totals__row--big">
                <span>{giftPay.cents >= totals.total ? t("regalo.allCovered") : t(PAYMENT_METHOD_KEYS[method])}</span>
                <span>{fmtMoney(fromCents(totals.total - giftPay.cents))}</span>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </BarberModal>
  );
}
