"use client";

// ═══════════════════════════════════════════════════════════════════════
// Citas que se repiten (idea 11, ws6-t8): el panel «Repetir cada…» del
// detalle de la cita, la línea «se repite cada 2 semanas · 3 de 8» y la
// pregunta «solo esta / esta y las siguientes» al cancelar.
//
// El navegador solo ENSEÑA las fechas; quién choca lo decide el servidor
// (POST /api/barber/appointments/[id]/serie) con el mismo juez de la agenda.
// ═══════════════════════════════════════════════════════════════════════
import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Repeat, X } from "lucide-react";
import type { BarberAppointmentDTO } from "@/lib/barber/types";
import {
  REPETIR_SEMANAS_MAX,
  REPETIR_SEMANAS_MIN,
  REPETIR_VECES_MAX,
  REPETIR_VECES_MIN,
  fechasDeRepeticion,
} from "@/lib/barber/repetir-core";
import { SubPanel, errorOf, type T } from "./cita-piezas";
import css from "./cita.module.css";

export interface SerieInfo {
  id: string;
  everyWeeks: number;
  timesRequested: number;
  items: { appointmentId: string; position: number; startAt: string; status: string }[];
}

/** La serie de la cita (o null) y si las tablas existen. Se pide una vez por cita. */
export function useSerie(appointmentId: string, branchId: string) {
  const [state, setState] = useState<{ ready: boolean; serie: SerieInfo | null }>({ ready: false, serie: null });
  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/barber/appointments/${appointmentId}/serie?branchId=${encodeURIComponent(branchId)}`);
      if (!res.ok) return;
      const data = (await res.json().catch(() => null)) as { ready?: boolean; serie?: SerieInfo | null } | null;
      setState({ ready: data?.ready === true, serie: data?.serie ?? null });
    } catch {
      /* sin red: la cita se ve como siempre */
    }
  }, [appointmentId, branchId]);
  useEffect(() => {
    void load();
  }, [load]);
  return { ...state, reload: load };
}

/** ¿Hay piezas vivas DESPUÉS de esta? (para ofrecer «esta y las siguientes»). */
export function haySiguientes(serie: SerieInfo | null, appointmentId: string): boolean {
  if (!serie) return false;
  const me = serie.items.find((i) => i.appointmentId === appointmentId);
  if (!me) return false;
  const t0 = new Date(me.startAt).getTime();
  return serie.items.some(
    (i) => i.appointmentId !== appointmentId && new Date(i.startAt).getTime() > t0 && (i.status === "PENDING" || i.status === "CONFIRMED"),
  );
}

export function SerieLinea({ serie, appointmentId, t }: { serie: SerieInfo; appointmentId: string; t: T }) {
  const idx = serie.items.findIndex((i) => i.appointmentId === appointmentId);
  return (
    <div className={`${css.banner} ${css.bannerWait}`}>
      <Repeat size={16} />
      {t("barber.agendaplus.repetir.linea", {
        weeks: serie.everyWeeks,
        n: idx >= 0 ? idx + 1 : 1,
        total: serie.items.length,
      })}
    </div>
  );
}

/** «Solo esta» / «esta y las siguientes», dentro del panel de cancelar. */
export function AlcanceCancelar({
  value,
  onChange,
  t,
}: {
  value: "esta" | "siguientes";
  onChange: (v: "esta" | "siguientes") => void;
  t: T;
}) {
  return (
    <div className={css.field} role="radiogroup" aria-label={t("barber.agendaplus.repetir.cancelarTitulo")}>
      {t("barber.agendaplus.repetir.cancelarTitulo")}
      <div className={css.chips}>
        {(["esta", "siguientes"] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            className={css.chip}
            aria-checked={value === k}
            aria-pressed={value === k}
            onClick={() => onChange(k)}
          >
            {t(`barber.agendaplus.repetir.cancelar.${k}`)}
          </button>
        ))}
      </div>
    </div>
  );
}

interface Resultado {
  created: { id: string; startAt: string }[];
  skipped: { startAt: string; issue: string; message: string }[];
}

export function RepetirPanel(props: {
  appointment: BarberAppointmentDTO;
  timezone: string;
  branchId: string;
  locale?: string;
  t: T;
  onBack: () => void;
  /** Terminó (se crearon citas): la agenda recarga con este aviso. */
  onDone: (note: string) => void;
}) {
  const { appointment: appt, timezone, t } = props;
  const [weeks, setWeeks] = useState(2);
  const [times, setTimes] = useState(4);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Resultado | null>(null);

  const fmt = useMemo(
    () =>
      new Intl.DateTimeFormat(props.locale === "en" ? "en-US" : "es-MX", {
        timeZone: timezone,
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
      }),
    [props.locale, timezone],
  );
  const preview = useMemo(
    () => fechasDeRepeticion({ startAt: appt.startAt, endAt: appt.endAt, timezone, everyWeeks: weeks, times }),
    [appt.startAt, appt.endAt, timezone, weeks, times],
  );

  async function crear() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/barber/appointments/${appt.id}/serie`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accion: "crear", everyWeeks: weeks, times, branchId: props.branchId }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        setError(errorOf(data, t("barber.agenda.queue.errors.generic")));
        return;
      }
      setResult({
        created: Array.isArray(data.created) ? (data.created as Resultado["created"]) : [],
        skipped: Array.isArray(data.skipped) ? (data.skipped as Resultado["skipped"]) : [],
      });
    } catch {
      setError(t("barber.agenda.queue.errors.generic"));
    } finally {
      setBusy(false);
    }
  }

  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

  if (result) {
    const note = t("barber.agendaplus.repetir.hecho", { count: result.created.length });
    return (
      <SubPanel title={t("barber.agendaplus.repetir.titulo")} onBack={() => props.onDone(note)}>
        <p className={css.muted}>{note}</p>
        {result.skipped.length > 0 ? (
          <>
            <p className={css.muted}>
              <b>{t("barber.agendaplus.repetir.saltadas", { count: result.skipped.length })}</b>
            </p>
            <ul className={css.muted} style={{ paddingLeft: 18, margin: 0 }}>
              {result.skipped.map((s) => (
                <li key={s.startAt}>
                  <X size={12} aria-hidden="true" /> {fmt.format(new Date(s.startAt))} — {s.message}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <div className={css.subFoot}>
          <button type="button" className={`${css.btn} ${css.go}`} onClick={() => props.onDone(note)}>
            <Check size={14} /> {t("barber.agendaplus.repetir.listo")}
          </button>
        </div>
      </SubPanel>
    );
  }

  return (
    <SubPanel title={t("barber.agendaplus.repetir.titulo")} onBack={props.onBack} error={error}>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <label className={css.field}>
          {t("barber.agendaplus.repetir.cada")}
          <select className={css.select} value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
            {range(REPETIR_SEMANAS_MIN, REPETIR_SEMANAS_MAX).map((w) => (
              <option key={w} value={w}>
                {t("barber.agendaplus.repetir.semanas", { count: w })}
              </option>
            ))}
          </select>
        </label>
        <label className={css.field}>
          {t("barber.agendaplus.repetir.veces")}
          <select className={css.select} value={times} onChange={(e) => setTimes(Number(e.target.value))}>
            {range(REPETIR_VECES_MIN, REPETIR_VECES_MAX).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className={css.muted}>{t("barber.agendaplus.repetir.ayuda")}</p>
      <ul className={css.muted} style={{ paddingLeft: 18, margin: 0, maxHeight: 180, overflowY: "auto" }}>
        {preview.map((f) => (
          <li key={f.position}>{fmt.format(f.startAt)}</li>
        ))}
      </ul>
      <div className={css.subFoot}>
        <button type="button" className={css.btn} onClick={props.onBack} disabled={busy}>
          {t("barber.agenda.cita.cancel.back")}
        </button>
        <button type="button" className={`${css.btn} ${css.go}`} onClick={() => void crear()} disabled={busy}>
          <Repeat size={14} /> {busy ? t("barber.agendaplus.repetir.creando") : t("barber.agendaplus.repetir.crear", { count: times })}
        </button>
      </div>
    </SubPanel>
  );
}
