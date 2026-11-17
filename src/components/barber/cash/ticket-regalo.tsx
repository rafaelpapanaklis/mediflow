"use client";

import { useState } from "react";
import { Gift, X } from "lucide-react";
import type { TFunction } from "@/i18n/t";
import { normalizeGiftCardCode } from "@/lib/barber/regalo-core";
import { fmtDate, fmtMoney, fromCents, parseAmountText, toCents } from "./money";

/** La tarjeta que se eligió para pagar (saldo en el momento de consultarla). */
export interface GiftPick {
  code: string;
  balance: number;
  expiresOn: string | null;
  /** Lo que se escribió en «Pagar con la tarjeta» (pesos). */
  amountText: string;
}

/**
 * Cuánto paga la tarjeta, en centavos, e si lo escrito no vale. Tope: lo que
 * se debe del ticket y el saldo. El servidor lo vuelve a validar con la
 * tarjeta bloqueada (createSale).
 */
export function giftCentsOf(gift: GiftPick | null, dueCents: number): { cents: number; invalid: boolean; max: number } {
  if (!gift) return { cents: 0, invalid: false, max: 0 };
  const max = Math.max(0, Math.min(dueCents, toCents(gift.balance)));
  const parsed = parseAmountText(gift.amountText);
  if (parsed === null) return { cents: 0, invalid: true, max };
  const cents = toCents(parsed);
  return { cents, invalid: cents <= 0 || cents > max, max };
}

/**
 * «Tarjeta de regalo» dentro del cobro (ws6-t1 regalo): consulta el código
 * contra ESTA sede y deja escribir cuánto paga (por defecto, todo lo que
 * alcance). El resto se paga con el método del ticket.
 */
export function TicketGiftCard({
  t,
  gift,
  dueCents,
  onChange,
}: {
  t: TFunction;
  gift: GiftPick | null;
  dueCents: number;
  onChange: (g: GiftPick | null) => void;
}) {
  const [code, setCode] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function check() {
    const norm = normalizeGiftCardCode(code);
    if (!norm) {
      setError(t("regalo.badCode"));
      return;
    }
    setChecking(true);
    setError(null);
    try {
      const res = await fetch(`/api/barber/gift-cards/lookup?code=${encodeURIComponent(norm)}`, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as {
        code?: string;
        balance?: number;
        state?: string;
        expiresOn?: string | null;
        error?: string;
      };
      if (res.status === 404) return setError(t("regalo.notFound"));
      if (!res.ok) return setError(data.error ?? t("common.error"));
      if (data.state === "expired") return setError(t("regalo.expired"));
      if (data.state === "cancelled") return setError(t("regalo.cancelled"));
      if (data.state === "spent" || !data.balance) return setError(t("regalo.spent"));
      const balance = data.balance;
      const max = Math.min(dueCents, toCents(balance));
      onChange({ code: data.code ?? norm, balance, expiresOn: data.expiresOn ?? null, amountText: fromCents(max).toFixed(2) });
      setCode("");
    } catch {
      setError(t("common.error"));
    } finally {
      setChecking(false);
    }
  }

  if (gift) {
    const g = giftCentsOf(gift, dueCents);
    return (
      <div className="field-new" data-ticket-regalo="aplicada">
        <label className="field-new__label" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <Gift size={13} /> {t("regalo.applied", { code: gift.code })}
        </label>
        <div className="bcaja-hint">
          {t("regalo.balance", { amount: fmtMoney(gift.balance) })}
          {gift.expiresOn ? ` · ${t("regalo.validUntil", { date: fmtDate(`${gift.expiresOn}T12:00:00.000Z`) })}` : ""}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 4 }}>
          <input
            className="input-new"
            inputMode="decimal"
            aria-label={t("regalo.use")}
            value={gift.amountText}
            onChange={(e) => onChange({ ...gift, amountText: e.target.value })}
            aria-invalid={g.invalid || undefined}
            style={{ flex: 1, minWidth: 0 }}
          />
          <button type="button" className="btn-new btn-new--secondary btn-new--sm" onClick={() => onChange(null)} data-accion="quitar-regalo">
            <X size={13} /> {t("regalo.remove")}
          </button>
        </div>
        {g.invalid ? (
          <div className="bcaja-hint" role="alert" style={{ color: "var(--danger)" }}>
            {parseAmountText(gift.amountText) === null ? t("regalo.amountInvalid") : t("regalo.tooMuch", { amount: fmtMoney(fromCents(g.max)) })}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="field-new" data-ticket-regalo="buscar">
      <label className="field-new__label" htmlFor="ticket-regalo" style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <Gift size={13} /> {t("regalo.pay")}
      </label>
      <div style={{ display: "flex", gap: 6 }}>
        <input
          id="ticket-regalo"
          className="input-new"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void check();
            }
          }}
          placeholder="ABCD-EFGH"
          autoCapitalize="characters"
          autoComplete="off"
          maxLength={120}
          style={{ flex: 1, minWidth: 0, textTransform: "uppercase" }}
        />
        <button type="button" className="btn-new btn-new--secondary" onClick={() => void check()} disabled={checking || code.trim().length < 8}>
          {checking ? t("regalo.checking") : t("regalo.check")}
        </button>
      </div>
      {error ? (
        <div className="bcaja-hint" role="alert" style={{ color: "var(--danger)" }}>{error}</div>
      ) : (
        <div className="bcaja-hint">{t("regalo.payHint")}</div>
      )}
    </div>
  );
}
