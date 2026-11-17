"use client";

import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import toast from "react-hot-toast";
import { AlertTriangle, Cake, CalendarClock, Star, Zap } from "lucide-react";
import type { Dictionary, TVars } from "@/i18n/t";
import { makeBarberT } from "@/lib/barber/i18n";
import {
  BIRTHDAY_TEXT_MAX,
  birthdayParams,
  cleanBirthdayText,
  composeBirthdayPromo,
  renderBirthdayText,
} from "@/lib/barber/automaticos-core";
import { Banner, Btn, EmptyState, Modal, Select, Switch, TextArea, apiCall } from "../team/admin-ui";
import { formatDay, formatUsd } from "./ui";
import a from "./automaticas.module.css";

// ═══════════════════════════════════════════════════════════════════════
// Campañas → «Automáticas» (ws6-t4, 17-nov-2026).
//
// Los mensajes que salen SOLOS del cron de WhatsApp: cada uno con su
// interruptor (todos nacen apagados), lo que hace en palabras llanas, lo que
// cuesta (se confirma al encender: lo paga la barbería a Meta) y lo que ya
// salió. El servidor decide quién puede encender (campaigns.auto); aquí solo
// se pinta lo que la API devuelve.
// ═══════════════════════════════════════════════════════════════════════

export type AutoKind = "resena" | "yatetoca" | "cumple";
type Section = "review" | "rebook" | "birthday";

export interface AutoPayload {
  settings: {
    review: { enabled: boolean; url: string | null };
    rebook: { enabled: boolean };
    birthday: { enabled: boolean; text: string; bonusId: string | null };
  };
  /** Bonos de estrellas activos (premio opcional del cumpleaños). */
  bonuses: { id: string; name: string }[];
  persisted: boolean;
  history: {
    totals: {
      kind: AutoKind;
      sent: number;
      failed: number;
      pending: number;
      skipped: number;
      costUsd: number;
      returned: number;
    }[];
    recent: {
      id: string;
      kind: AutoKind;
      createdAt: string;
      clientName: string | null;
      status: "sent" | "failed" | "pending" | "skipped";
      error: string | null;
    }[];
    windowDays: number;
  };
  unitUsd: number;
  sqlFile: string;
  canEdit: boolean;
}

type K = (key: string, vars?: TVars) => string;

export function useAutoT(dict: Dictionary): K {
  return useMemo(() => {
    const t = makeBarberT(dict, "");
    const k = (key: string, vars?: TVars) => t(`barber.automaticos.${key}`, vars);
    return k;
  }, [dict]);
}

export function AutomaticasPanel({
  dict,
  locale,
  waConnected,
}: {
  /** Diccionario COMPLETO (raíz): las llaves se piden con su ruta entera. */
  dict: Dictionary;
  locale: string;
  waConnected: boolean;
}) {
  const k = useAutoT(dict);
  const [data, setData] = useState<AutoPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ section: Section; name: string; template: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await apiCall<AutoPayload>("/api/barber/campaigns/automaticas"));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : k("error"));
    }
  }, [k]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(section: Section, enabled: boolean) {
    setBusy(true);
    try {
      const r = await apiCall<AutoPayload>("/api/barber/campaigns/automaticas", {
        method: "PATCH",
        json: { section, enabled },
      });
      setData((d) => (d ? { ...d, settings: r.settings, persisted: r.persisted } : d));
      toast.success(k("saved"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : k("error"));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  if (error) return <Banner tone="danger">{error}</Banner>;
  if (!data) return <p className={a.muted}>{k("loading")}</p>;

  const locked = !data.persisted || !data.canEdit || busy;
  const price = formatUsd(data.unitUsd);
  const review = data.settings.review;

  return (
    <div className={a.wrap}>
      <header className={a.head}>
        <h2 className={a.title}>{k("title")}</h2>
        <p className={a.lead}>{k("lead")}</p>
      </header>

      {!data.persisted ? (
        <Banner icon={<AlertTriangle size={16} />}>{k("sqlPending", { file: data.sqlFile })}</Banner>
      ) : null}
      {data.persisted && !data.canEdit ? <Banner>{k("noEdit")}</Banner> : null}
      {!waConnected ? (
        <Banner tone="danger" action={<a className={a.link} href="/barber/whatsapp">{k("connect")}</a>}>
          {k("noWhatsapp")}
        </Banner>
      ) : null}

      {/* El costo SIEMPRE a la vista, encendido o apagado. */}
      <p className={a.cost} role="note" data-auto-costo>
        {k("cost", { price })} {k("quiet")}
      </p>

      <div className={a.cards}>
        <AutoCard
          icon={<Star size={18} />}
          name={k("review.name")}
          what={k("review.what")}
          on={review.enabled}
          stateLabel={review.enabled ? k("on") : k("off")}
          toggleLabel={k("review.toggle")}
          disabled={locked || (!review.enabled && !review.url)}
          onToggle={(next) =>
            next
              ? setConfirm({ section: "review", name: k("review.name"), template: "dc_barber_resena_google" })
              : void save("review", false)
          }
        >
          {review.url ? (
            <p className={a.small}>
              <span className={a.mono}>{review.url}</span>
            </p>
          ) : (
            <p className={a.small}>
              {k("review.needUrl")}{" "}
              <a className={a.link} href="/barber/configuracion#resena-google">
                {k("review.goConfig")}
              </a>
            </p>
          )}
          <p className={a.small}>
            {k("template", { name: "dc_barber_resena_google" })}{" "}
            <a className={a.link} href="/barber/whatsapp">
              {k("templateLink")}
            </a>
          </p>
        </AutoCard>

        <AutoCard
          icon={<CalendarClock size={18} />}
          name={k("rebook.name")}
          what={k("rebook.what")}
          on={data.settings.rebook.enabled}
          stateLabel={data.settings.rebook.enabled ? k("on") : k("off")}
          toggleLabel={k("rebook.toggle")}
          disabled={locked}
          onToggle={(next) =>
            next
              ? setConfirm({ section: "rebook", name: k("rebook.name"), template: "dc_barber_ya_te_toca" })
              : void save("rebook", false)
          }
        >
          <p className={a.small}>{k("rebook.limits")}</p>
          <p className={a.small}>
            {k("template", { name: "dc_barber_ya_te_toca" })}{" "}
            <a className={a.link} href="/barber/whatsapp">
              {k("templateLink")}
            </a>
          </p>
        </AutoCard>

        <AutoCard
          icon={<Cake size={18} />}
          name={k("birthday.name")}
          what={k("birthday.what")}
          on={data.settings.birthday.enabled}
          stateLabel={data.settings.birthday.enabled ? k("on") : k("off")}
          toggleLabel={k("birthday.toggle")}
          disabled={locked}
          onToggle={(next) =>
            next
              ? setConfirm({ section: "birthday", name: k("birthday.name"), template: "dc_barber_cumpleanos" })
              : void save("birthday", false)
          }
        >
          <BirthdayForm
            k={k}
            initial={data.settings.birthday}
            bonuses={data.bonuses}
            locked={locked}
            onSaved={(settings) => setData((d) => (d ? { ...d, settings } : d))}
          />
          <p className={a.small}>
            {k("template", { name: "dc_barber_cumpleanos" })}{" "}
            <a className={a.link} href="/barber/whatsapp">
              {k("templateLink")}
            </a>
          </p>
        </AutoCard>
      </div>

      <History data={data} k={k} locale={locale} />

      {confirm ? (
        <Modal
          title={k("confirm.title", { name: confirm.name })}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Btn variant="ghost" onClick={() => setConfirm(null)} disabled={busy}>
                {k("confirm.cancel")}
              </Btn>
              <Btn variant="primary" onClick={() => void save(confirm.section, true)} disabled={busy} data-auto-confirmar>
                {k("confirm.ok")}
              </Btn>
            </>
          }
        >
          <p className={a.small}>{k("confirm.body")}</p>
          <p className={a.cost}>{k("cost", { price })}</p>
          <p className={a.small}>{k("template", { name: confirm.template })}</p>
        </Modal>
      ) : null}
    </div>
  );
}

function AutoCard({
  icon,
  name,
  what,
  on,
  stateLabel,
  toggleLabel,
  disabled,
  onToggle,
  children,
}: {
  icon: ReactNode;
  name: string;
  what: string;
  on: boolean;
  stateLabel: string;
  toggleLabel: string;
  disabled: boolean;
  onToggle: (next: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <section className={[a.card, on ? a.cardOn : ""].filter(Boolean).join(" ")} aria-label={name}>
      <div className={a.cardHead}>
        <div className={a.cardIcon}>{icon}</div>
        <div className={a.cardTitleBox}>
          <h3 className={a.cardTitle}>{name}</h3>
          <span className={[a.pill, on ? a.pillOn : ""].filter(Boolean).join(" ")}>{stateLabel}</span>
        </div>
        <Switch checked={on} onChange={onToggle} label={toggleLabel} disabled={disabled} />
      </div>
      <p className={a.what}>{what}</p>
      {children}
    </section>
  );
}

/** Texto + premio del cumpleaños, con vista previa. Se guarda con su botón. */
function BirthdayForm({
  k,
  initial,
  bonuses,
  locked,
  onSaved,
}: {
  k: K;
  initial: AutoPayload["settings"]["birthday"];
  bonuses: AutoPayload["bonuses"];
  locked: boolean;
  onSaved: (settings: AutoPayload["settings"]) => void;
}) {
  const [text, setText] = useState(initial.text);
  const [bonusId, setBonusId] = useState(initial.bonusId ?? "");
  const [saving, setSaving] = useState(false);
  const textId = useId();
  const bonusSelectId = useId();
  // Un bono guardado que ya se apagó no está en la lista: se ofrece «sin premio».
  const bonusKnown = bonusId === "" || bonuses.some((b) => b.id === bonusId);
  const dirty = cleanBirthdayText(text) !== initial.text || (bonusId || null) !== initial.bonusId;
  const prize = bonuses.find((b) => b.id === bonusId)?.name ?? null;
  const promo = composeBirthdayPromo(text, prize)
    .replace(/\{nombre\}/g, "Luis")
    .replace(/\{premio\}/g, prize ?? "")
    .replace(/\{\w+\}/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const preview = renderBirthdayText(birthdayParams({ firstName: "Luis", shopName: k("birthday.yourShop"), promo }));

  async function saveForm() {
    setSaving(true);
    try {
      const r = await apiCall<AutoPayload>("/api/barber/campaigns/automaticas", {
        method: "PATCH",
        json: { section: "birthday", text, bonusId: bonusId || null },
      });
      onSaved(r.settings);
      setText(r.settings.birthday.text);
      setBonusId(r.settings.birthday.bonusId ?? "");
      toast.success(k("saved"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : k("error"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={a.form}>
      <label className={a.label} htmlFor={textId}>
        {k("birthday.text")}
      </label>
      <TextArea
        id={textId}
        rows={2}
        maxLength={BIRTHDAY_TEXT_MAX}
        value={text}
        disabled={locked || saving}
        onChange={(e) => setText(e.target.value)}
        data-cumple-texto
      />
      <p className={a.small}>{k("birthday.textHint")}</p>
      <label className={a.label} htmlFor={bonusSelectId}>
        {k("birthday.prize")}
      </label>
      <Select
        id={bonusSelectId}
        value={bonusKnown ? bonusId : ""}
        disabled={locked || saving}
        onChange={(e) => setBonusId(e.target.value)}
        data-cumple-premio
      >
        <option value="">{k("birthday.noPrize")}</option>
        {bonuses.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </Select>
      <p className={a.small}>{bonuses.length ? k("birthday.prizeHint") : k("birthday.noBonuses")}</p>
      <div className={a.preview}>
        <span className={a.label}>{k("birthday.preview")}</span>
        <p className={a.previewText}>{preview}</p>
      </div>
      <div className={a.row}>
        <Btn variant="primary" size="sm" onClick={() => void saveForm()} disabled={locked || saving || !dirty}>
          {k("birthday.save")}
        </Btn>
      </div>
    </div>
  );
}

function History({ data, k, locale }: { data: AutoPayload; k: K; locale: string }) {
  const { totals, recent, windowDays } = data.history;
  const any = totals.some((t) => t.sent + t.failed + t.pending + t.skipped > 0);
  return (
    <section className={a.history} aria-label={k("history.title")}>
      <header className={a.head}>
        <h2 className={a.title}>{k("history.title")}</h2>
        <p className={a.lead}>{k("history.lead", { days: windowDays })}</p>
      </header>
      {!any ? (
        <EmptyState icon={<Zap size={22} />} title={k("history.empty")} />
      ) : (
        <>
          <div className={a.tableWrap}>
            <table className={a.table}>
              <thead>
                <tr>
                  <th scope="col" />
                  <th scope="col" className={a.num}>{k("history.sent")}</th>
                  <th scope="col" className={a.num}>{k("history.failed")}</th>
                  <th scope="col" className={a.num}>{k("history.pending")}</th>
                  <th scope="col" className={a.num}>{k("history.skipped")}</th>
                  <th scope="col" className={a.num}>{k("history.cost")}</th>
                  <th scope="col" className={a.num}>{k("history.returned")}</th>
                </tr>
              </thead>
              <tbody>
                {totals.map((t) => (
                  <tr key={t.kind}>
                    <th scope="row">{k(`history.kind.${t.kind}`)}</th>
                    <td className={a.num}>{t.sent}</td>
                    <td className={a.num}>{t.failed || ""}</td>
                    <td className={a.num}>{t.pending || ""}</td>
                    <td className={a.num}>{t.skipped || ""}</td>
                    <td className={a.num}>{formatUsd(t.costUsd)}</td>
                    <td className={a.num}>{t.returned}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3 className={a.subTitle}>{k("history.recent")}</h3>
          <ul className={a.recent}>
            {recent.map((r) => (
              <li key={r.id} className={a.recentRow}>
                <span className={a.recentName}>{r.clientName || k("history.noName")}</span>
                <span className={a.recentMeta}>
                  {k(`history.kind.${r.kind}`)} · {formatDay(r.createdAt, locale)}
                </span>
                <span className={[a.status, a[`status_${r.status}`]].filter(Boolean).join(" ")} title={r.error ?? undefined}>
                  {k(`history.status.${r.status}`)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
