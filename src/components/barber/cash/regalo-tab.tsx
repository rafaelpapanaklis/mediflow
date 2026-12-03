"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import toast from "react-hot-toast";
import { Banknote, Copy, CreditCard, Gift, Landmark, MessageCircle, Plus, Printer, Settings2, Trash2, type LucideIcon } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import type { Dictionary } from "@/i18n/t";
import type { BarberPaymentMethod } from "@/lib/barber/types";
import type { GiftCardMoveRow, GiftCardRow, GiftCardSettings } from "@/lib/barber/regalo";
import { giftAmountCents, GIFT_CARD_MAX_PRESETS, GIFT_CARD_TEXT_MAX } from "@/lib/barber/regalo-core";
import { BadgeNew } from "@/components/ui/design-system/badge-new";
import { BarberModal } from "./modal";
import { useBarberT } from "./use-barber-t";
import { fmtDate, fmtDateTime, fmtMoney, PAYMENT_METHOD_KEYS } from "./money";

const METHODS: Array<{ value: BarberPaymentMethod; Icon: LucideIcon }> = [
  { value: "CASH", Icon: Banknote },
  { value: "CARD", Icon: CreditCard },
  { value: "SPEI", Icon: Landmark },
];

const STATE_TONE: Record<GiftCardRow["state"], "success" | "neutral" | "warning" | "danger"> = {
  active: "success",
  spent: "neutral",
  expired: "warning",
  cancelled: "danger",
};

interface ListResponse {
  ready: boolean;
  cards: GiftCardRow[];
  settings: GiftCardSettings | null;
  canSell: boolean;
  canManage: boolean;
}

/** «2026-12-31» → texto corto (sin zona: es un día). */
function dayLabel(day: string): string {
  return fmtDate(`${day}T12:00:00.000Z`, "UTC");
}

/**
 * Pestaña «Tarjetas de regalo» de Caja (ws6-t1 regalo): lista, vender
 * (ticket de mostrador; sin turno se abre uno solo), ver una tarjeta con su historia,
 * imprimir/mandar por WhatsApp (liga wa.me) y los montos fijos.
 */
export function RegaloTab({
  dict,
  cajaDict,
  tz,
  hasOpenSession,
  opensAlone,
  canCharge,
  onChanged,
}: {
  /** Sub-árbol barber.regalo. */
  dict: Dictionary;
  /** Sub-árbol barber.caja (métodos de pago y textos comunes). */
  cajaDict: Dictionary;
  tz: string;
  hasOpenSession: boolean;
  /** Sin turno, cobrar abre uno solo (false en «Ver como»). */
  opensAlone: boolean;
  /** cash.manage: sin él no se cobra (la venta crea un ticket). */
  canCharge: boolean;
  onChanged: () => void;
}) {
  const t = useBarberT(dict);
  const tc = useBarberT(cajaDict);
  const [data, setData] = useState<ListResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState("");
  const [tick, setTick] = useState(0);
  const [selling, setSelling] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [sold, setSold] = useState<{ card: GiftCardRow; saleId: string; waHref: string } | null>(null);
  const reload = useCallback(() => setTick((x) => x + 1), []);

  useEffect(() => {
    let alive = true;
    const handle = setTimeout(() => {
      setFailed(false);
      fetch(`/api/barber/gift-cards${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`, { cache: "no-store" })
        .then(async (res) => {
          if (!res.ok) throw new Error(String(res.status));
          const json = (await res.json()) as ListResponse;
          if (alive) setData(json);
        })
        .catch(() => alive && setFailed(true));
    }, q ? 250 : 0);
    return () => {
      alive = false;
      clearTimeout(handle);
    };
  }, [q, tick]);

  if (failed && !data) {
    return (
      <div className="bcaja-alert bcaja-alert--danger" role="alert" data-regalo="error">
        {t("loadError")}{" "}
        <button type="button" className="btn-new btn-new--secondary btn-new--sm" onClick={reload}>{t("retry")}</button>
      </div>
    );
  }
  if (!data) return <p className="bcaja-hint" style={{ padding: 18 }}>{tc("common.loading")}</p>;
  if (!data.ready) {
    return <div className="bcaja-alert bcaja-alert--info" data-regalo="sql-pendiente">{t("sqlPending")}</div>;
  }

  const canSell = data.canSell && canCharge;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }} data-regalo="lista">
      <p className="bcaja-hint" style={{ margin: 0 }}>{t("intro")}</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <input className="input-new" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} aria-label={t("search")} style={{ flex: "1 1 200px", minWidth: 0 }} maxLength={60} />
        {data.canManage && (
          <button type="button" className="btn-new btn-new--secondary" onClick={() => setSettingsOpen(true)} data-accion="montos-fijos">
            <Settings2 size={14} /> {t("settings")}
          </button>
        )}
        {canSell && (
          <button type="button" className="btn-new barber-btn-primary" onClick={() => setSelling(true)} data-accion="vender-tarjeta">
            <Gift size={14} /> {t("sell")}
          </button>
        )}
      </div>

      {data.cards.length === 0 ? (
        <p className="bcaja-hint" style={{ margin: 0, padding: 18, textAlign: "center" }} data-regalo="vacio">{q ? t("emptySearch") : t("empty")}</p>
      ) : (
        <div className="bcaja-table-wrap">
          <table className="table-new bcaja-hist">
            <thead>
              <tr>
                <th>{t("col.code")}</th>
                <th>{t("col.for")}</th>
                <th className="bcaja-num">{t("col.amount")}</th>
                <th className="bcaja-num">{t("col.balance")}</th>
                <th>{t("col.state")}</th>
                <th>{t("col.expires")}</th>
                <th>{t("col.sold")}</th>
              </tr>
            </thead>
            <tbody>
              {data.cards.map((c) => (
                <tr key={c.id} data-tarjeta={c.code}>
                  <td data-label={t("col.code")}>
                    <button type="button" className="btn-new btn-new--ghost btn-new--sm" style={{ fontFamily: "monospace", fontWeight: 700 }} onClick={() => setOpenId(c.id)}>
                      {c.code}
                    </button>
                  </td>
                  <td data-label={t("col.for")}>{c.recipientName ?? c.buyerName ?? "—"}</td>
                  <td className="bcaja-num" data-label={t("col.amount")}>{fmtMoney(c.amount)}</td>
                  <td className="bcaja-num" data-label={t("col.balance")}><strong>{fmtMoney(c.balance)}</strong></td>
                  <td data-label={t("col.state")}><BadgeNew tone={STATE_TONE[c.state]}>{t(`state.${c.state}`)}</BadgeNew></td>
                  <td data-label={t("col.expires")}>{c.expiresOn ? dayLabel(c.expiresOn) : t("noExpiry")}</td>
                  <td data-label={t("col.sold")}>{fmtDateTime(c.createdAt, tz)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selling && data.settings && (
        <SellModal
          t={t}
          tc={tc}
          settings={data.settings}
          canSellNow={hasOpenSession || opensAlone}
          onClose={() => setSelling(false)}
          onSold={(out) => {
            setSelling(false);
            setSold(out);
            reload();
            onChanged();
          }}
        />
      )}
      {sold && <SoldModal t={t} tc={tc} out={sold} onClose={() => setSold(null)} />}
      {openId && <DetailModal t={t} tc={tc} id={openId} tz={tz} canManage={data.canManage} onClose={() => setOpenId(null)} onSaved={reload} />}
      {settingsOpen && data.settings && (
        <SettingsModal
          t={t}
          tc={tc}
          settings={data.settings}
          onClose={() => setSettingsOpen(false)}
          onSaved={() => {
            setSettingsOpen(false);
            reload();
          }}
        />
      )}
    </div>
  );
}

type TF = ReturnType<typeof useBarberT>;

function SellModal({
  t,
  tc,
  settings,
  canSellNow,
  onClose,
  onSold,
}: {
  t: TF;
  tc: TF;
  settings: GiftCardSettings;
  canSellNow: boolean;
  onClose: () => void;
  onSold: (out: { card: GiftCardRow; saleId: string; waHref: string }) => void;
}) {
  const [preset, setPreset] = useState<number | null>(settings.presets[0] ?? null);
  const [custom, setCustom] = useState("");
  const [method, setMethod] = useState<BarberPaymentMethod>("CASH");
  const [recipientName, setRecipientName] = useState("");
  const [recipientPhone, setRecipientPhone] = useState("");
  const [message, setMessage] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const usingCustom = preset === null;
  const cents = usingCustom ? giftAmountCents(custom) : Math.round((preset ?? 0) * 100);
  const amountInvalid = cents === null || cents <= 0;
  const canSubmit = canSellNow && !amountInvalid && !busy;

  async function submit() {
    if (!canSubmit || cents === null) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/barber/gift-cards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: (cents / 100).toFixed(2),
          paymentMethod: method,
          recipientName: recipientName.trim() || null,
          recipientPhone: recipientPhone.trim() || null,
          message: message.trim() || null,
          expiresOn: expiresOn || null,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { card?: GiftCardRow; saleId?: string; waHref?: string; error?: string; code?: string };
      if (!res.ok || !json.card || !json.saleId) {
        setError(json.code === "NO_OPEN_SESSION" ? t("sellModal.noSession") : json.error ?? tc("common.error"));
        return;
      }
      onSold({ card: json.card, saleId: json.saleId, waHref: json.waHref ?? "" });
    } catch {
      setError(tc("common.error"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <BarberModal
      open
      title={t("sellModal.title")}
      onClose={onClose}
      closeLabel={tc("common.close")}
      footer={
        <>
          <button type="button" className="btn-new btn-new--ghost" onClick={onClose}>{t("sellModal.cancel")}</button>
          <button type="button" className="btn-new barber-btn-primary" onClick={() => void submit()} disabled={!canSubmit} data-accion="cobrar-tarjeta">
            {busy ? tc("common.saving") : t("sellModal.submit", { amount: fmtMoney(cents ? cents / 100 : 0) })}
          </button>
        </>
      }
    >
      <div className="bcaja-form" data-regalo="vender">
        {!canSellNow && <div className="bcaja-alert bcaja-alert--warning" role="status">{t("sellModal.noSession")}</div>}
        <div className="field-new">
          <label className="field-new__label">{t("sellModal.amount")}</label>
          {settings.presets.length > 0 && (
            <div className="bcaja-chips" role="radiogroup" aria-label={t("sellModal.amount")}>
              {settings.presets.map((p) => (
                <button key={p} type="button" role="radio" aria-checked={preset === p} className={`bcaja-chip ${preset === p ? "bcaja-chip--on" : ""}`} onClick={() => setPreset(p)}>
                  {fmtMoney(p)}
                </button>
              ))}
              {settings.allowCustom && (
                <button type="button" role="radio" aria-checked={usingCustom} className={`bcaja-chip ${usingCustom ? "bcaja-chip--on" : ""}`} onClick={() => setPreset(null)}>
                  {t("sellModal.custom")}
                </button>
              )}
            </div>
          )}
          {usingCustom && (
            <input className="input-new" inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="500.00" aria-invalid={(custom !== "" && amountInvalid) || undefined} style={{ marginTop: 6 }} autoFocus />
          )}
          {usingCustom && custom !== "" && amountInvalid ? (
            <div className="bcaja-hint" role="alert" style={{ color: "var(--danger)" }}>{t("sellModal.amountInvalid")}</div>
          ) : !settings.allowCustom ? (
            <div className="bcaja-hint">{t("sellModal.fixedOnly")}</div>
          ) : null}
        </div>
        <div className="field-new">
          <label className="field-new__label">{t("sellModal.method")}</label>
          <div className="bcaja-seg" role="radiogroup">
            {METHODS.map(({ value, Icon }) => (
              <button key={value} type="button" role="radio" aria-checked={method === value} className={`bcaja-seg__btn ${method === value ? "bcaja-seg__btn--on" : ""}`} onClick={() => setMethod(value)}>
                <Icon size={15} /> {tc(PAYMENT_METHOD_KEYS[value])}
              </button>
            ))}
          </div>
        </div>
        <div className="bcaja-form__grid">
          <div className="field-new">
            <label className="field-new__label" htmlFor="regalo-para">{t("sellModal.recipientName")}</label>
            <input id="regalo-para" className="input-new" value={recipientName} onChange={(e) => setRecipientName(e.target.value)} maxLength={GIFT_CARD_TEXT_MAX} />
          </div>
          <div className="field-new">
            <label className="field-new__label" htmlFor="regalo-cel">{t("sellModal.recipientPhone")}</label>
            <input id="regalo-cel" className="input-new" inputMode="tel" value={recipientPhone} onChange={(e) => setRecipientPhone(e.target.value)} maxLength={20} placeholder="55 1234 5678" />
          </div>
        </div>
        <div className="field-new">
          <label className="field-new__label" htmlFor="regalo-msg">{t("sellModal.message")}</label>
          <input id="regalo-msg" className="input-new" value={message} onChange={(e) => setMessage(e.target.value)} maxLength={GIFT_CARD_TEXT_MAX} />
        </div>
        <div className="field-new">
          <label className="field-new__label" htmlFor="regalo-vence">{t("sellModal.expiresOn")}</label>
          <input id="regalo-vence" className="input-new" type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
          <div className="bcaja-hint">{t("sellModal.expiresHint")}</div>
        </div>
        <div className="bcaja-alert bcaja-alert--info">{t("sellModal.notRevenue")}</div>
        {error && <div className="bcaja-alert bcaja-alert--danger" role="alert">{error}</div>}
      </div>
    </BarberModal>
  );
}

function SoldModal({ t, tc, out, onClose }: { t: TF; tc: TF; out: { card: GiftCardRow; saleId: string; waHref: string }; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <BarberModal open title={t("done.title")} onClose={onClose} closeLabel={tc("common.close")}>
      <div className="bcaja-success" data-regalo="vendida">
        <div className="bcaja-hint">{t("done.body", { amount: fmtMoney(out.card.amount) })}</div>
        <div style={{ fontSize: 26, fontWeight: 800, letterSpacing: 2, fontFamily: "monospace", margin: "8px 0" }} data-codigo>{out.card.code}</div>
        <div style={{ borderRadius: 12, overflow: "hidden", lineHeight: 0 }}>
          <QRCodeSVG value={out.card.code} size={148} level="M" marginSize={2} />
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center", marginTop: 10 }}>
          <Link href={`/barber/caja/ticket/${out.saleId}`} className="btn-new btn-new--secondary" target="_blank">
            <Printer size={14} /> {t("done.print")}
          </Link>
          {out.waHref ? (
            <a href={out.waHref} target="_blank" rel="noopener noreferrer" className="btn-new btn-new--secondary" data-accion="regalo-whatsapp">
              <MessageCircle size={14} /> {t("done.whatsapp")}
            </a>
          ) : null}
          <button
            type="button"
            className="btn-new btn-new--secondary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(out.card.code);
                setCopied(true);
              } catch {
                /* sin portapapeles: el código sigue en pantalla */
              }
            }}
          >
            <Copy size={14} /> {copied ? t("done.copied") : t("done.copy")}
          </button>
          <button type="button" className="btn-new barber-btn-primary" onClick={onClose}>{t("done.close")}</button>
        </div>
        <div className="bcaja-hint" style={{ marginTop: 8 }}>{t("done.whatsappHint")}</div>
      </div>
    </BarberModal>
  );
}

function DetailModal({
  t,
  tc,
  id,
  tz,
  canManage,
  onClose,
  onSaved,
}: {
  t: TF;
  tc: TF;
  id: string;
  tz: string;
  canManage: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [data, setData] = useState<{ card: GiftCardRow; moves: GiftCardMoveRow[]; waHref: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [expiry, setExpiry] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch(`/api/barber/gift-cards/${encodeURIComponent(id)}`, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const json = (await res.json()) as { card: GiftCardRow; moves: GiftCardMoveRow[]; waHref: string };
        if (!alive) return;
        setData(json);
        setExpiry(json.card.expiresOn ?? "");
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [id]);

  async function saveExpiry() {
    setSaving(true);
    try {
      const res = await fetch(`/api/barber/gift-cards/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expiresOn: expiry || null }),
      });
      const json = (await res.json().catch(() => ({}))) as { card?: GiftCardRow; error?: string };
      if (!res.ok || !json.card) {
        toast.error(json.error ?? tc("common.error"));
        return;
      }
      setData((d) => (d ? { ...d, card: json.card! } : d));
      toast.success(t("detail.expirySaved"));
      onSaved();
    } catch {
      toast.error(tc("common.error"));
    } finally {
      setSaving(false);
    }
  }

  const c = data?.card ?? null;
  return (
    <BarberModal open title={c ? t("detail.title", { code: c.code }) : t("tab")} onClose={onClose} closeLabel={t("detail.close")}>
      {failed ? (
        <div className="bcaja-alert bcaja-alert--danger" role="alert">{t("loadError")}</div>
      ) : !c || !data ? (
        <p className="bcaja-hint">{tc("common.loading")}</p>
      ) : (
        <div className="bcaja-form" data-regalo="detalle">
          <div className="bcaja-totals">
            <div className="bcaja-totals__row"><span>{t("col.amount")}</span><span>{fmtMoney(c.amount)}</span></div>
            <div className="bcaja-totals__row bcaja-totals__row--big"><span>{t("col.balance")}</span><span>{fmtMoney(c.balance)}</span></div>
            <div className="bcaja-totals__row"><span>{t("col.state")}</span><span><BadgeNew tone={STATE_TONE[c.state]}>{t(`state.${c.state}`)}</BadgeNew></span></div>
            {c.recipientName && <div className="bcaja-totals__row"><span>{t("col.for")}</span><span>{c.recipientName}</span></div>}
            {c.buyerName && <div className="bcaja-totals__row"><span>{t("detail.buyer")}</span><span>{c.buyerName}</span></div>}
          </div>
          <div className="bcaja-hint">{t("detail.soldBy", { date: fmtDateTime(c.createdAt, tz), name: c.createdByName ?? "—" })}</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {c.saleId && (
              <Link href={`/barber/caja/ticket/${c.saleId}`} className="btn-new btn-new--secondary btn-new--sm" target="_blank">
                <Printer size={13} /> {t("done.print")}
              </Link>
            )}
            {c.state === "active" && data.waHref && (
              <a href={data.waHref} target="_blank" rel="noopener noreferrer" className="btn-new btn-new--secondary btn-new--sm">
                <MessageCircle size={13} /> {t("done.whatsapp")}
              </a>
            )}
          </div>

          <div className="field-new">
            <label className="field-new__label">{t("detail.history")}</label>
            {data.moves.length === 0 ? (
              <div className="bcaja-hint">{t("detail.noMoves")}</div>
            ) : (
              <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4 }}>
                {data.moves.map((m) => (
                  <li key={m.id} className="bcaja-totals__row" data-mov-regalo={m.kind}>
                    <span>
                      {fmtDateTime(m.createdAt, tz)} · {m.kind === "USE" ? t("detail.use") : t("detail.restore")}
                      {m.userName ? <span className="bcaja-muted"> · {m.userName}</span> : null}
                      {m.saleId ? (
                        <>
                          {" · "}
                          <Link href={`/barber/caja/ticket/${m.saleId}`} target="_blank">{t("detail.ticket")}</Link>
                        </>
                      ) : null}
                    </span>
                    <span>{m.kind === "USE" ? "−" : "+"}{fmtMoney(m.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {canManage && c.status === "ACTIVE" ? (
            <div className="field-new">
              <label className="field-new__label" htmlFor="regalo-detalle-vence">{t("detail.expiry")}</label>
              <div style={{ display: "flex", gap: 6 }}>
                <input id="regalo-detalle-vence" className="input-new" type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
                <button type="button" className="btn-new btn-new--secondary" onClick={() => void saveExpiry()} disabled={saving || expiry === (c.expiresOn ?? "")}>
                  {saving ? tc("common.saving") : t("detail.saveExpiry")}
                </button>
              </div>
              <div className="bcaja-hint">{c.expiresOn ? dayLabel(c.expiresOn) : t("noExpiry")} · {t("sellModal.expiresHint")}</div>
            </div>
          ) : (
            <div className="bcaja-hint">{t("col.expires")}: {c.expiresOn ? dayLabel(c.expiresOn) : t("noExpiry")}</div>
          )}
          {c.status === "ACTIVE" && <div className="bcaja-hint">{t("detail.cancelHint")}</div>}
        </div>
      )}
    </BarberModal>
  );
}

function SettingsModal({
  t,
  tc,
  settings,
  onClose,
  onSaved,
}: {
  t: TF;
  tc: TF;
  settings: GiftCardSettings;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [rows, setRows] = useState<string[]>(settings.presets.map((p) => String(p)));
  const [allowCustom, setAllowCustom] = useState(settings.allowCustom);
  const [busy, setBusy] = useState(false);
  const invalid = useMemo(() => rows.some((r) => r.trim() !== "" && giftAmountCents(r) === null), [rows]);

  async function save() {
    setBusy(true);
    try {
      const presets = rows.map((r) => r.trim()).filter(Boolean);
      const res = await fetch("/api/barber/gift-cards/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ presets, allowCustom }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(json.error ?? t("settingsModal.invalid"));
        return;
      }
      toast.success(t("settingsModal.saved"));
      onSaved();
    } catch {
      toast.error(tc("common.error"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <BarberModal
      open
      title={t("settingsModal.title")}
      onClose={onClose}
      closeLabel={tc("common.close")}
      footer={
        <>
          <button type="button" className="btn-new btn-new--ghost" onClick={onClose}>{tc("common.cancel")}</button>
          <button type="button" className="btn-new barber-btn-primary" onClick={() => void save()} disabled={busy || invalid}>
            {busy ? tc("common.saving") : t("settingsModal.save")}
          </button>
        </>
      }
    >
      <div className="bcaja-form" data-regalo="montos">
        <div className="bcaja-hint">{t("settingsModal.hint")}</div>
        {rows.map((r, i) => (
          <div key={i} style={{ display: "flex", gap: 6 }}>
            <input
              className="input-new"
              inputMode="decimal"
              value={r}
              onChange={(e) => setRows((prev) => prev.map((x, k) => (k === i ? e.target.value : x)))}
              aria-invalid={(r.trim() !== "" && giftAmountCents(r) === null) || undefined}
              style={{ flex: 1, minWidth: 0 }}
            />
            <button type="button" className="icon-btn-new" aria-label={tc("ticket.remove")} title={tc("ticket.remove")} onClick={() => setRows((prev) => prev.filter((_, k) => k !== i))}>
              <Trash2 size={13} />
            </button>
          </div>
        ))}
        {rows.length < GIFT_CARD_MAX_PRESETS && (
          <button type="button" className="btn-new btn-new--secondary btn-new--sm" onClick={() => setRows((prev) => [...prev, ""])} style={{ alignSelf: "flex-start" }}>
            <Plus size={13} /> {t("settingsModal.add")}
          </button>
        )}
        {invalid && <div className="bcaja-hint" role="alert" style={{ color: "var(--danger)" }}>{t("settingsModal.invalid")}</div>}
        <label className="field-new__label" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input type="checkbox" checked={allowCustom || rows.every((r) => !r.trim())} disabled={rows.every((r) => !r.trim())} onChange={(e) => setAllowCustom(e.target.checked)} />
          {t("settingsModal.allowCustom")}
        </label>
      </div>
    </BarberModal>
  );
}
