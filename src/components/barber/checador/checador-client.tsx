"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { ChevronLeft, ChevronRight, Clock, History, LogIn, LogOut, Pencil, Plus } from "lucide-react";
import type { Dictionary } from "@/i18n/t";
import type { ChecadorBoard, ChecadorReport, ReportPunch } from "@/lib/barber/checador";
import { addDays, fmtDuration, fmtMinuteOfDay, type PunchKind } from "@/lib/barber/checador-core";
import { CardNew } from "@/components/ui/design-system/card-new";
import { BadgeNew } from "@/components/ui/design-system/badge-new";
import { BarberModal } from "@/components/barber/cash/modal";
import { useBarberT } from "@/components/barber/cash/use-barber-t";
import "./checador.css";

// ═══════════════════════════════════════════════════════════════════════
// /barber/checador — ws6-t5 · idea 26.
//   · Hoy: cada barbero con «Marcar entrada/salida». El Barbero solo ve su
//     tarjeta; Recepción y arriba, toda la sede (queda quién marcó).
//   · Semana: horas por día, retardos contra su horario, turnos incompletos.
//   · Dueño/Encargado: corregir/anular/agregar marcas con nota (historial) y
//     cambiar la tolerancia.
// El servidor decide todo (permisos, qué marca toca, cuentas): aquí se enseña.
// ═══════════════════════════════════════════════════════════════════════

type Editing =
  | { mode: "edit"; punch: ReportPunch; barberName: string }
  | { mode: "add"; barberId: string; barberName: string; day: string };

function timeOf(iso: string, tz: string, locale: string): string {
  return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}

function dayLabel(day: string, locale: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

async function post(url: string, body: unknown): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    return res.ok ? { ok: true } : { ok: false, error: data.error };
  } catch {
    return { ok: false };
  }
}

export function ChecadorClient({
  dict,
  locale,
  board,
  report,
  weekNavBase,
}: {
  dict: Dictionary;
  locale: string;
  board: ChecadorBoard;
  report: ChecadorReport | null;
  /** /barber/checador (la semana va en ?week=). */
  weekNavBase: string;
}) {
  const t = useBarberT(dict);
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [form, setForm] = useState<{ kind: PunchKind; day: string; time: string; note: string }>({ kind: "IN", day: "", time: "", note: "" });
  const [formError, setFormError] = useState<string | null>(null);
  const [tolerance, setTolerance] = useState(String(report?.tolerance ?? board.tolerance));
  const tz = board.tz;

  if (!board.ready) {
    return (
      <div className="bcaja-page">
        <Head t={t} />
        <div className="bcaja-alert bcaja-alert--warning" role="status" data-checador-falta>
          <strong>{t("checador.pendingTitle")}</strong> {board.access.correct ? t("checador.pendingOwner") : t("checador.pendingStaff")}
        </div>
      </div>
    );
  }

  async function doPunch(barberId: string, expected: PunchKind, isOwn: boolean) {
    setBusy(barberId);
    const r = await post("/api/barber/checador/marcar", { barberId: isOwn ? undefined : barberId, expected });
    setBusy(null);
    if (r.ok) {
      toast.success(expected === "IN" ? t("checador.doneIn") : t("checador.doneOut"));
    } else {
      toast.error(r.error || t("checador.error"));
    }
    router.refresh();
  }

  function openEdit(punch: ReportPunch, barberName: string) {
    setEditing({ mode: "edit", punch, barberName });
    setForm({ kind: punch.kind, day: punch.day, time: punch.time, note: "" });
    setFormError(null);
  }

  function openAdd(barberId: string, barberName: string, day: string) {
    setEditing({ mode: "add", barberId, barberName, day });
    setForm({ kind: "IN", day, time: "", note: "" });
    setFormError(null);
  }

  async function saveEdit(action: "edit" | "void" | "add") {
    if (!editing) return;
    if (form.note.trim().length < 3) {
      setFormError(t("checador.noteRequired"));
      return;
    }
    if (action !== "void" && !/^\d{1,2}:\d{2}$/.test(form.time.trim())) {
      setFormError(t("checador.timeRequired"));
      return;
    }
    setBusy("edit");
    const body =
      action === "add" && editing.mode === "add"
        ? { action, barberId: editing.barberId, kind: form.kind, day: form.day, time: form.time.trim(), note: form.note }
        : editing.mode === "edit"
          ? action === "void"
            ? { action, punchId: editing.punch.id, note: form.note }
            : { action, punchId: editing.punch.id, kind: form.kind, day: form.day, time: form.time.trim(), note: form.note }
          : null;
    const r = body ? await post("/api/barber/checador/corregir", body) : { ok: false };
    setBusy(null);
    if (!r.ok) {
      setFormError(("error" in r && r.error) || t("checador.error"));
      return;
    }
    toast.success(t("checador.saved"));
    setEditing(null);
    router.refresh();
  }

  async function saveTolerance() {
    setBusy("tol");
    const r = await post("/api/barber/checador/corregir", { action: "tolerance", minutes: tolerance.trim() });
    setBusy(null);
    if (r.ok) toast.success(t("checador.saved"));
    else toast.error(r.error || t("checador.error"));
    router.refresh();
  }

  const nameOf = (id: string) => report?.barbers.find((b) => b.id === id)?.name ?? board.barbers.find((b) => b.id === id)?.name ?? "—";

  return (
    <div className="bcaja-page" data-checador>
      <Head t={t} />

      {/* ── Hoy ─────────────────────────────────────────────────────── */}
      <CardNew title={t("checador.today")}>
        {board.ownMissing ? (
          <p className="bcaja-hint" style={{ margin: 0 }}>{t("checador.notLinked")}</p>
        ) : board.barbers.length === 0 ? (
          <p className="bcaja-hint" style={{ margin: 0 }}>{t("checador.noBarbers")}</p>
        ) : (
          <div className="bchk-grid">
            {board.barbers.map((b) => {
              const isOwn = board.access.ownBarberId === b.id;
              return (
                <div key={b.id} className="bchk-card" data-checador-barbero={b.id}>
                  <div className="bchk-card__top">
                    <span className="bchk-name">{b.name}</span>
                    {b.inside ? (
                      <BadgeNew tone="success" dot>{t("checador.inside")}</BadgeNew>
                    ) : (
                      <BadgeNew tone="neutral">{t("checador.outside")}</BadgeNew>
                    )}
                  </div>
                  <div className="bcaja-hint">
                    {b.lastAt && b.lastKind
                      ? t(b.lastKind === "IN" ? "checador.lastIn" : "checador.lastOut", { time: timeOf(b.lastAt, tz, locale) })
                      : t("checador.noPunchToday")}
                    {b.lastBy ? ` · ${t("checador.by", { name: b.lastBy })}` : ""}
                  </div>
                  <div className="bcaja-hint">
                    {b.startToday !== null ? t("checador.startsAt", { time: fmtMinuteOfDay(b.startToday) }) : t("checador.offToday")}
                    {b.lateToday > 0 ? (
                      <>
                        {" · "}
                        <span style={{ color: "var(--warning)" }}>{t("checador.lateBy", { min: b.lateToday })}</span>
                      </>
                    ) : null}
                    {b.minutesToday > 0 ? ` · ${fmtDuration(b.minutesToday)}` : ""}
                  </div>
                  {b.canPunch ? (
                    <button
                      type="button"
                      className={`btn-new bchk-punch ${b.next === "IN" ? "barber-btn-primary" : "btn-new--ghost"}`}
                      disabled={busy !== null}
                      onClick={() => doPunch(b.id, b.next, isOwn)}
                      data-marcar={b.next}
                    >
                      {b.next === "IN" ? <LogIn size={16} /> : <LogOut size={16} />}{" "}
                      {busy === b.id ? t("checador.saving") : b.next === "IN" ? t("checador.punchIn") : t("checador.punchOut")}
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
        {board.access.punchAll && !board.access.correct ? (
          <p className="bcaja-hint" style={{ margin: "12px 0 0" }}>{t("checador.punchForHint")}</p>
        ) : null}
      </CardNew>

      {/* ── Semana ──────────────────────────────────────────────────── */}
      {report ? (
        <CardNew title={t("checador.week")}>
          <div className="bcaja-toolbar" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
            <div className="bcaja-period">
              <button type="button" className="icon-btn-new" aria-label={t("checador.prevWeek")} title={t("checador.prevWeek")} onClick={() => router.push(`${weekNavBase}?week=${addDays(report.weekStart, -7)}`)}>
                <ChevronLeft size={16} />
              </button>
              <span style={{ fontWeight: 600 }}>
                {dayLabel(report.days[0], locale)} – {dayLabel(report.days[6], locale)}
              </span>
              <button
                type="button"
                className="icon-btn-new"
                aria-label={t("checador.nextWeek")}
                title={t("checador.nextWeek")}
                disabled={addDays(report.weekStart, 7) > board.today}
                onClick={() => router.push(`${weekNavBase}?week=${addDays(report.weekStart, 7)}`)}
              >
                <ChevronRight size={16} />
              </button>
            </div>
            <span className="bcaja-hint">{t("checador.toleranceNow", { min: report.tolerance })}</span>
          </div>

          {report.ownMissing ? (
            <p className="bcaja-hint" style={{ margin: 0 }}>{t("checador.notLinked")}</p>
          ) : report.weeks.length === 0 ? (
            <p className="bcaja-hint" style={{ margin: 0 }}>{t("checador.emptyWeek")}</p>
          ) : (
            <div className="bchk-week">
              {report.weeks.map((w) => {
                const name = nameOf(w.barberId);
                const punchesOf = (day: string) => report.punches.filter((p) => p.barberId === w.barberId && p.day === day);
                return (
                  <section key={w.barberId} className="bchk-barber" data-checador-semana={w.barberId}>
                    <div className="bchk-barber__head">
                      <span className="bchk-name">{name}</span>
                      <span className="bcaja-hint" style={{ fontSize: 13 }}>
                        <Clock size={13} style={{ verticalAlign: "-2px" }} /> {fmtDuration(w.minutes)}
                        {w.lateCount > 0 ? ` · ${t("checador.lateCount", { count: w.lateCount, min: w.lateMinutes })}` : ""}
                        {w.incomplete > 0 ? ` · ${t("checador.incompleteCount", { n: w.incomplete })}` : ""}
                      </span>
                    </div>
                    {w.days.length === 0 ? (
                      <p className="bcaja-hint" style={{ margin: 0, padding: "10px 14px" }}>{t("checador.emptyBarberWeek")}</p>
                    ) : (
                      w.days.map((d) => (
                        <div key={d.day} className="bchk-day">
                          <strong>{dayLabel(d.day, locale)}</strong>
                          <span>
                            {d.firstIn !== null ? fmtMinuteOfDay(d.firstIn) : "—"} → {d.open ? t("checador.stillIn") : d.lastOut !== null ? fmtMinuteOfDay(d.lastOut % 1440) : "—"}
                            {d.scheduledStart !== null ? <span className="bcaja-hint" style={{ display: "block" }}>{t("checador.scheduleFrom", { time: fmtMinuteOfDay(d.scheduledStart) })}</span> : null}
                          </span>
                          <span className="bcaja-num">{d.minutes > 0 ? fmtDuration(d.minutes) : "—"}</span>
                          <span>
                            {d.lateMin > 0 ? <BadgeNew tone="warning">{t("checador.lateBy", { min: d.lateMin })}</BadgeNew> : null}
                            {d.firstIn === null && d.lastOut === null && d.scheduledStart !== null ? <BadgeNew tone="neutral">{t("checador.noPunch")}</BadgeNew> : null}
                            {d.incomplete > 0 ? <BadgeNew tone="danger">{t("checador.incomplete")}</BadgeNew> : null}
                          </span>
                          {(punchesOf(d.day).length > 0 || board.access.correct) && (
                            <div className="bchk-punches">
                              {punchesOf(d.day).map((p) => {
                                const label = `${p.kind === "IN" ? t("checador.in") : t("checador.out")} ${p.time}${p.byOther && p.byName ? ` · ${p.byName}` : ""}${p.manual ? ` · ${t("checador.manual")}` : ""}`;
                                return board.access.correct && !p.voided ? (
                                  <button key={p.id} type="button" className="bchk-pill" onClick={() => openEdit(p, name)} title={t("checador.correct")}>
                                    <Pencil size={11} /> {label}
                                  </button>
                                ) : (
                                  <span key={p.id} className={`bchk-pill${p.voided ? " bchk-pill--void" : ""}`}>{label}</span>
                                );
                              })}
                              {board.access.correct ? (
                                <button type="button" className="bchk-pill" onClick={() => openAdd(w.barberId, name, d.day)}>
                                  <Plus size={11} /> {t("checador.addPunch")}
                                </button>
                              ) : null}
                            </div>
                          )}
                        </div>
                      ))
                    )}
                    {board.access.correct ? (
                      <div style={{ padding: "8px 14px" }}>
                        <button type="button" className="bchk-pill" onClick={() => openAdd(w.barberId, name, board.today < report.days[6] ? board.today : report.days[6])}>
                          <Plus size={11} /> {t("checador.addPunchOther")}
                        </button>
                      </div>
                    ) : null}
                  </section>
                );
              })}
            </div>
          )}
        </CardNew>
      ) : null}

      {/* ── Dueño/Encargado: tolerancia + historial ────────────────── */}
      {report && board.access.correct ? (
        <CardNew title={t("checador.settings")}>
          <div className="bchk-tol">
            <div className="field-new" style={{ margin: 0 }}>
              <label className="field-new__label" htmlFor="bchk-tol">{t("checador.tolerance")}</label>
              <input id="bchk-tol" className="input-new" inputMode="numeric" value={tolerance} onChange={(e) => setTolerance(e.target.value)} />
            </div>
            <button type="button" className="btn-new btn-new--ghost" disabled={busy !== null} onClick={saveTolerance}>{t("checador.save")}</button>
          </div>
          <p className="bcaja-hint">{t("checador.toleranceHint")}</p>
          <h3 style={{ fontSize: 14, margin: "16px 0 8px", display: "flex", alignItems: "center", gap: 6 }}>
            <History size={14} /> {t("checador.history")}
          </h3>
          {report.edits.length === 0 ? (
            <p className="bcaja-hint" style={{ margin: 0 }}>{t("checador.historyEmpty")}</p>
          ) : (
            <ul className="bchk-hist" style={{ padding: 0, margin: 0 }}>
              {report.edits.map((e) => (
                <li key={e.id}>
                  <strong>{nameOf(e.barberId)}</strong> · {t(`checador.action_${e.action}`)}
                  {e.oldAt ? ` · ${t("checador.before")} ${e.oldKind === "OUT" ? t("checador.out") : t("checador.in")} ${timeOf(e.oldAt, tz, locale)}` : ""}
                  {e.newAt ? ` · ${t("checador.after")} ${e.newKind === "OUT" ? t("checador.out") : t("checador.in")} ${timeOf(e.newAt, tz, locale)}` : ""}
                  <div className="bcaja-hint">
                    «{e.note}» — {e.userName ?? "—"}, {dayLabel(e.createdAt.slice(0, 10), locale)} {timeOf(e.createdAt, tz, locale)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardNew>
      ) : null}

      <BarberModal
        open={editing !== null}
        title={editing?.mode === "add" ? t("checador.addTitle", { name: editing.barberName }) : t("checador.editTitle", { name: editing?.barberName ?? "" })}
        onClose={() => setEditing(null)}
        closeLabel={t("checador.cancel")}
        footer={
          <>
            {editing?.mode === "edit" ? (
              <button type="button" className="btn-new btn-new--ghost" style={{ color: "var(--danger)" }} disabled={busy !== null} onClick={() => saveEdit("void")}>
                {t("checador.void")}
              </button>
            ) : null}
            <button type="button" className="btn-new btn-new--ghost" onClick={() => setEditing(null)} disabled={busy !== null}>{t("checador.cancel")}</button>
            <button type="button" className="btn-new barber-btn-primary" disabled={busy !== null} onClick={() => saveEdit(editing?.mode === "add" ? "add" : "edit")}>
              {busy === "edit" ? t("checador.saving") : t("checador.save")}
            </button>
          </>
        }
      >
        <div className="bcaja-form">
          {formError ? <div className="bcaja-alert bcaja-alert--danger" role="alert">{formError}</div> : null}
          <div className="field-new">
            <label className="field-new__label" htmlFor="bchk-kind">{t("checador.kind")}</label>
            <select id="bchk-kind" className="input-new" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value === "OUT" ? "OUT" : "IN" })}>
              <option value="IN">{t("checador.in")}</option>
              <option value="OUT">{t("checador.out")}</option>
            </select>
          </div>
          <div className="field-new">
            <label className="field-new__label" htmlFor="bchk-day">{t("checador.day")}</label>
            <input id="bchk-day" type="date" className="input-new" value={form.day} max={board.today} onChange={(e) => setForm({ ...form, day: e.target.value })} />
          </div>
          <div className="field-new">
            <label className="field-new__label" htmlFor="bchk-time">{t("checador.time")}</label>
            <input id="bchk-time" type="time" className="input-new" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} />
          </div>
          <div className="field-new">
            <label className="field-new__label" htmlFor="bchk-note">{t("checador.note")}</label>
            <input id="bchk-note" className="input-new" maxLength={300} value={form.note} placeholder={t("checador.notePlaceholder")} onChange={(e) => setForm({ ...form, note: e.target.value })} />
            <div className="bcaja-hint">{t("checador.noteHint")}</div>
          </div>
        </div>
      </BarberModal>
    </div>
  );
}

function Head({ t }: { t: (k: string, v?: Record<string, string | number>) => string }) {
  return (
    <div className="bcaja-head">
      <div>
        <h1 className="bcaja-head__title">{t("checador.title")}</h1>
        <p className="bcaja-head__sub">{t("checador.subtitle")}</p>
      </div>
    </div>
  );
}
