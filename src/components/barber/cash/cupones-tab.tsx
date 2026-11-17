"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Pencil, Plus } from "lucide-react";
import type { Dictionary } from "@/i18n/t";
import type { CouponDTO } from "@/lib/barber/cupones";
import { couponValueLabel, validateCouponInput, type CouponKind } from "@/lib/barber/cupones-core";
import { BadgeNew } from "@/components/ui/design-system/badge-new";
import { BarberModal } from "./modal";
import { useBarberT } from "./use-barber-t";
import { fmtDate, fmtMoney } from "./money";

const STATE_TONE: Record<CouponDTO["state"], "success" | "neutral" | "warning" | "danger" | "info"> = {
  active: "success",
  inactive: "neutral",
  scheduled: "info",
  expired: "warning",
  exhausted: "danger",
};

interface ListResponse {
  ready: boolean;
  coupons: CouponDTO[];
  services: Array<{ id: string; name: string }>;
  canManage: boolean;
}

/** «2026-12-31» → texto corto (es un día, sin zona). */
function dayLabel(day: string): string {
  return fmtDate(`${day}T12:00:00.000Z`, "UTC");
}

type TF = ReturnType<typeof useBarberT>;

function validity(t: TF, c: Pick<CouponDTO, "startsOn" | "endsOn">): string {
  if (c.startsOn && c.endsOn) return t("cupones.range", { from: dayLabel(c.startsOn), to: dayLabel(c.endsOn) });
  if (c.startsOn) return t("cupones.from", { date: dayLabel(c.startsOn) });
  if (c.endsOn) return t("cupones.until", { date: dayLabel(c.endsOn) });
  return t("cupones.always");
}

/**
 * Pestaña «Cupones» de Caja (ws6-t1 regalo, idea 16): la lista con usos y
 * lo descontado; quien tiene «Crear y editar cupones» los da de alta, edita
 * y pausa. Aplicarlos es en el cobro (y en la reserva pública).
 */
export function CuponesTab({ dict, cajaDict }: { dict: Dictionary; cajaDict: Dictionary }) {
  const t = useBarberT(dict);
  const tc = useBarberT(cajaDict);
  const [data, setData] = useState<ListResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const [editing, setEditing] = useState<CouponDTO | "new" | null>(null);
  const reload = useCallback(() => setTick((x) => x + 1), []);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    fetch("/api/barber/coupons", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const json = (await res.json()) as ListResponse;
        if (alive) setData(json);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [tick]);

  if (failed && !data) {
    return (
      <div className="bcaja-alert bcaja-alert--danger" role="alert" data-cupones="error">
        {t("cupones.loadError")}{" "}
        <button type="button" className="btn-new btn-new--secondary btn-new--sm" onClick={reload}>{t("cupones.retry")}</button>
      </div>
    );
  }
  if (!data) return <p className="bcaja-hint" style={{ padding: 18 }}>{tc("common.loading")}</p>;
  if (!data.ready) return <div className="bcaja-alert bcaja-alert--info" data-cupones="sql-pendiente">{t("cupones.sqlPending")}</div>;

  const serviceName = new Map(data.services.map((s) => [s.id, s.name]));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }} data-cupones="lista">
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
        <p className="bcaja-hint" style={{ margin: 0, flex: "1 1 240px" }}>{t("cupones.intro")}</p>
        {data.canManage && (
          <button type="button" className="btn-new barber-btn-primary" onClick={() => setEditing("new")} data-accion="nuevo-cupon">
            <Plus size={14} /> {t("cupones.new")}
          </button>
        )}
      </div>
      {data.coupons.length === 0 ? (
        <p className="bcaja-hint" style={{ margin: 0, padding: 18, textAlign: "center" }} data-cupones="vacio">{t("cupones.empty")}</p>
      ) : (
        <div className="bcaja-table-wrap">
          <table className="table-new bcaja-hist">
            <thead>
              <tr>
                <th>{t("cupones.col.code")}</th>
                <th>{t("cupones.col.discount")}</th>
                <th>{t("cupones.col.validity")}</th>
                <th className="bcaja-num">{t("cupones.col.uses")}</th>
                <th className="bcaja-num">{t("cupones.col.total")}</th>
                <th>{t("cupones.col.state")}</th>
                {data.canManage && <th />}
              </tr>
            </thead>
            <tbody>
              {data.coupons.map((c) => (
                <tr key={c.id} data-cupon={c.code}>
                  <td data-label={t("cupones.col.code")}>
                    <strong style={{ fontFamily: "monospace" }}>{c.code}</strong>
                    {c.note ? <span className="bcaja-muted" style={{ display: "block", fontSize: 11.5 }}>{c.note}</span> : null}
                  </td>
                  <td data-label={t("cupones.col.discount")}>
                    {couponValueLabel(c.kind, c.value)}
                    <span className="bcaja-muted" style={{ display: "block", fontSize: 11.5 }}>
                      {c.serviceIds.length === 0
                        ? t("cupones.allServices")
                        : c.serviceIds.length <= 2
                          ? c.serviceIds.map((id) => serviceName.get(id) ?? "—").join(", ")
                          : t("cupones.servicesCount", { count: c.serviceIds.length })}
                      {c.onePerClient ? ` · ${t("cupones.onePerClient")}` : ""}
                    </span>
                  </td>
                  <td data-label={t("cupones.col.validity")}>{validity(t, c)}</td>
                  <td className="bcaja-num" data-label={t("cupones.col.uses")}>{c.maxUses !== null ? t("cupones.usesOf", { uses: c.uses, max: c.maxUses }) : c.uses}</td>
                  <td className="bcaja-num" data-label={t("cupones.col.total")}>{fmtMoney(c.discountTotal)}</td>
                  <td data-label={t("cupones.col.state")}><BadgeNew tone={STATE_TONE[c.state]}>{t(`cupones.state.${c.state}`)}</BadgeNew></td>
                  {data.canManage && (
                    <td>
                      <button type="button" className="icon-btn-new" title={t("cupones.edit")} aria-label={t("cupones.edit")} onClick={() => setEditing(c)}>
                        <Pencil size={13} />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <CouponModal
          t={t}
          tc={tc}
          coupon={editing === "new" ? null : editing}
          services={data.services}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function CouponModal({
  t,
  tc,
  coupon,
  services,
  onClose,
  onSaved,
}: {
  t: TF;
  tc: TF;
  coupon: CouponDTO | null;
  services: Array<{ id: string; name: string }>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [code, setCode] = useState(coupon?.code ?? "");
  const [kind, setKind] = useState<CouponKind>(coupon?.kind ?? "PERCENT");
  const [value, setValue] = useState(coupon ? String(coupon.value) : "");
  const [startsOn, setStartsOn] = useState(coupon?.startsOn ?? "");
  const [endsOn, setEndsOn] = useState(coupon?.endsOn ?? "");
  const [maxUses, setMaxUses] = useState(coupon?.maxUses !== null && coupon?.maxUses !== undefined ? String(coupon.maxUses) : "");
  const [onePerClient, setOnePerClient] = useState(coupon?.onePerClient ?? true);
  const [serviceIds, setServiceIds] = useState<string[]>(coupon?.serviceIds ?? []);
  const [isActive, setIsActive] = useState(coupon?.isActive ?? true);
  const [note, setNote] = useState(coupon?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const payload = { code, kind, value, startsOn: startsOn || null, endsOn: endsOn || null, maxUses: maxUses || null, onePerClient, serviceIds, isActive, note };
  const check = validateCouponInput(payload);

  async function save() {
    if (!check.ok) return setError(check.error ?? tc("common.error"));
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(coupon ? `/api/barber/coupons/${encodeURIComponent(coupon.id)}` : "/api/barber/coupons", {
        method: coupon ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(json.error ?? tc("common.error"));
        return;
      }
      toast.success(t("cupones.form.saved"));
      onSaved();
    } catch {
      setError(tc("common.error"));
    } finally {
      setBusy(false);
    }
  }

  const toggleService = (id: string) => setServiceIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  return (
    <BarberModal
      open
      title={coupon ? t("cupones.form.titleEdit") : t("cupones.form.titleNew")}
      onClose={onClose}
      closeLabel={tc("common.close")}
      footer={
        <>
          <button type="button" className="btn-new btn-new--ghost" onClick={onClose}>{t("cupones.form.cancel")}</button>
          <button type="button" className="btn-new barber-btn-primary" onClick={() => void save()} disabled={busy} data-accion="guardar-cupon">
            {busy ? tc("common.saving") : t("cupones.form.save")}
          </button>
        </>
      }
    >
      <div className="bcaja-form" data-cupones="formulario">
        <div className="field-new">
          <label className="field-new__label" htmlFor="cupon-codigo">{t("cupones.form.code")}</label>
          <input id="cupon-codigo" className="input-new" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={20} autoCapitalize="characters" style={{ fontFamily: "monospace" }} />
          <div className="bcaja-hint">{t("cupones.form.codeHint")}</div>
        </div>
        <div className="bcaja-form__grid">
          <div className="field-new">
            <label className="field-new__label">{t("cupones.form.kind")}</label>
            <div className="bcaja-chips" role="radiogroup" aria-label={t("cupones.form.kind")}>
              <button type="button" role="radio" aria-checked={kind === "PERCENT"} className={`bcaja-chip ${kind === "PERCENT" ? "bcaja-chip--on" : ""}`} onClick={() => setKind("PERCENT")}>{t("cupones.form.percent")}</button>
              <button type="button" role="radio" aria-checked={kind === "AMOUNT"} className={`bcaja-chip ${kind === "AMOUNT" ? "bcaja-chip--on" : ""}`} onClick={() => setKind("AMOUNT")}>{t("cupones.form.amount")}</button>
            </div>
          </div>
          <div className="field-new">
            <label className="field-new__label" htmlFor="cupon-valor">{t("cupones.form.value")}</label>
            <input id="cupon-valor" className="input-new" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder={kind === "PERCENT" ? "10" : "50.00"} />
          </div>
        </div>
        <div className="bcaja-form__grid">
          <div className="field-new">
            <label className="field-new__label" htmlFor="cupon-desde">{t("cupones.form.startsOn")}</label>
            <input id="cupon-desde" className="input-new" type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
          </div>
          <div className="field-new">
            <label className="field-new__label" htmlFor="cupon-hasta">{t("cupones.form.endsOn")}</label>
            <input id="cupon-hasta" className="input-new" type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />
          </div>
        </div>
        <div className="field-new">
          <label className="field-new__label" htmlFor="cupon-usos">{t("cupones.form.maxUses")}</label>
          <input id="cupon-usos" className="input-new" inputMode="numeric" value={maxUses} onChange={(e) => setMaxUses(e.target.value.replace(/\D/g, ""))} />
          <div className="bcaja-hint">{t("cupones.form.maxUsesHint")}</div>
        </div>
        <label className="field-new__label" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input type="checkbox" checked={onePerClient} onChange={(e) => setOnePerClient(e.target.checked)} />
          {t("cupones.form.onePerClient")}
        </label>
        <div className="field-new">
          <label className="field-new__label">{t("cupones.form.services")}</label>
          <div style={{ display: "grid", gap: 4, maxHeight: 180, overflowY: "auto" }}>
            {services.map((s) => (
              <label key={s.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input type="checkbox" checked={serviceIds.includes(s.id)} onChange={() => toggleService(s.id)} />
                {s.name}
              </label>
            ))}
          </div>
          <div className="bcaja-hint">{t("cupones.form.servicesHint")}</div>
        </div>
        <div className="field-new">
          <label className="field-new__label" htmlFor="cupon-nota">{t("cupones.form.note")}</label>
          <input id="cupon-nota" className="input-new" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
        </div>
        <label className="field-new__label" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
          {t("cupones.form.active")}
        </label>
        {error && <div className="bcaja-alert bcaja-alert--danger" role="alert">{error}</div>}
      </div>
    </BarberModal>
  );
}
