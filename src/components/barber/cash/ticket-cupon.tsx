"use client";

import { useState } from "react";
import { Tag, X } from "lucide-react";
import type { TFunction } from "@/i18n/t";
import { couponDiscountCents, normalizeCouponCode, type CouponKind, type CouponState } from "@/lib/barber/cupones-core";

/** El cupón del ticket: el escrito en Caja o el que la cita apartó al reservar. */
export interface CouponPick {
  code: string;
  kind: CouponKind;
  value: number;
  serviceIds: string[];
  onePerClient: boolean;
  /** Lo apartó la reserva: se aplica solo (el servidor lo pone aunque no se mande). */
  reserved: boolean;
}

/**
 * Cuánto descuenta el cupón en ESTE ticket (centavos): misma cuenta que el
 * servidor (couponDiscountCents), topada en lo que queda tras canjes y bono.
 */
export function couponCentsOf(
  pick: CouponPick | null,
  lines: Array<{ kind: "service" | "product"; id: string; cents: number }>,
  leftCents: number,
): number {
  if (!pick) return 0;
  const d = couponDiscountCents(pick, lines.filter((l) => l.kind === "service").map((l) => ({ serviceId: l.id, cents: l.cents })));
  return Math.max(0, Math.min(d.discountCents, leftCents));
}

const STATE_KEY: Partial<Record<CouponState, string>> = {
  inactive: "cupon.inactive",
  scheduled: "cupon.scheduled",
  expired: "cupon.expired",
  exhausted: "cupon.exhausted",
};

/** «Cupón» dentro del cobro (ws6-t1 regalo, idea 16). */
export function TicketCoupon({
  t,
  pick,
  hasClient,
  discountCents,
  fmt,
  onChange,
}: {
  t: TFunction;
  pick: CouponPick | null;
  hasClient: boolean;
  discountCents: number;
  fmt: (cents: number) => string;
  onChange: (p: CouponPick | null) => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function check() {
    const norm = normalizeCouponCode(code);
    if (!norm) return setError(t("cupon.notFound"));
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/barber/coupons/lookup?code=${encodeURIComponent(norm)}`, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as {
        code?: string;
        kind?: CouponKind;
        value?: number;
        serviceIds?: string[];
        onePerClient?: boolean;
        state?: CouponState;
        error?: string;
      };
      if (res.status === 404) return setError(t("cupon.notFound"));
      if (!res.ok || !data.code || !data.kind) return setError(data.error ?? t("common.error"));
      const stKey = data.state ? STATE_KEY[data.state] : undefined;
      if (stKey) return setError(t(stKey));
      onChange({ code: data.code, kind: data.kind, value: data.value ?? 0, serviceIds: data.serviceIds ?? [], onePerClient: data.onePerClient === true, reserved: false });
      setCode("");
    } catch {
      setError(t("common.error"));
    } finally {
      setBusy(false);
    }
  }

  if (pick) {
    const warn = pick.onePerClient && !hasClient && !pick.reserved ? t("cupon.needsClient") : discountCents <= 0 ? t("cupon.notApplicable") : null;
    return (
      <div className="field-new" data-ticket-cupon="aplicado">
        <label className="field-new__label" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <Tag size={13} /> {t("cupon.applied", { code: pick.code })}
          {discountCents > 0 ? <span className="bcaja-muted"> · −{fmt(discountCents)}</span> : null}
        </label>
        {pick.reserved ? (
          <div className="bcaja-hint">{t("cupon.reserved")}</div>
        ) : (
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <span className="bcaja-hint" style={{ flex: 1 }}>{t("cupon.hint")}</span>
            <button type="button" className="btn-new btn-new--secondary btn-new--sm" onClick={() => onChange(null)}>
              <X size={13} /> {t("cupon.remove")}
            </button>
          </div>
        )}
        {warn ? <div className="bcaja-hint" role="alert" style={{ color: "var(--danger)" }}>{warn}</div> : null}
      </div>
    );
  }

  return (
    <div className="field-new" data-ticket-cupon="buscar">
      <label className="field-new__label" htmlFor="ticket-cupon" style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <Tag size={13} /> {t("cupon.label")}
      </label>
      <div style={{ display: "flex", gap: 6 }}>
        <input
          id="ticket-cupon"
          className="input-new"
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void check();
            }
          }}
          placeholder={t("cupon.placeholder")}
          autoCapitalize="characters"
          autoComplete="off"
          maxLength={20}
          style={{ flex: 1, minWidth: 0, textTransform: "uppercase" }}
        />
        <button type="button" className="btn-new btn-new--secondary" onClick={() => void check()} disabled={busy || code.trim().length < 3}>
          {busy ? t("cupon.checking") : t("cupon.check")}
        </button>
      </div>
      {error ? <div className="bcaja-hint" role="alert" style={{ color: "var(--danger)" }}>{error}</div> : null}
    </div>
  );
}
