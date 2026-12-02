"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock } from "lucide-react";
import { getBarberT } from "@/i18n/dictionaries/barber";

/* ═══════════════════════════════════════════════════════════════════════
   «Cambiar horario» en «Mi cuenta» (ws6-t4).

   Días con lugar → horas libres → «Cambiar a este horario». Los horarios los
   da el servidor (misma duración y barbero de la cita, sin contarla a ella
   como ocupada); quien decide al final es la base, con su candado.

   Con la política automática la cita se MUEVE; con la manual queda como
   solicitud y la cita sigue a su hora hasta que la barbería acepte. La
   pantalla lo dice ANTES de confirmar.
   ═══════════════════════════════════════════════════════════════════════ */

export function ReschedulePicker({
  slug,
  appointmentId,
  locale,
  timezone,
  needsApproval,
  onDone,
  onCancel,
}: {
  slug: string;
  appointmentId: string;
  locale: string;
  timezone: string;
  needsApproval: boolean;
  onDone: (mode: "moved" | "requested" | "noted", startAt: string) => void;
  onCancel: () => void;
}) {
  const t = useMemo(() => getBarberT(locale), [locale]);
  const k = (key: string, vars?: Record<string, string | number>) => t(`barber.espera.reagendar.${key}`, vars);
  const intl = locale === "en" ? "en-US" : "es-MX";
  const base = `/api/barber/portal/${encodeURIComponent(slug)}/citas/${encodeURIComponent(appointmentId)}`;

  const [days, setDays] = useState<string[] | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [slots, setSlots] = useState<string[] | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** La cita es de quien reservó un grupo: los demás se mueven con ella (ws6-t2, vuelta 3). */
  const [grupo, setGrupo] = useState<string[] | null>(null);
  const slotsReq = useRef(0);
  const lista = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} ${k("y")} ${xs[xs.length - 1]}`);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`${base}/horarios?modo=dias`, { cache: "no-store" });
        const data = await res.json().catch(() => null);
        if (!alive) return;
        if (res.status === 409) {
          const otros = Array.isArray(data?.grupo) ? (data.grupo as string[]) : [];
          setError(data?.code === "grupoManual" ? k("grupoManual", { otros: lista(otros) }) : k("tarde"));
          setDays([]);
          return;
        }
        if (Array.isArray(data?.grupo) && data.grupo.length > 0) setGrupo(data.grupo as string[]);
        setDays(res.ok && Array.isArray(data?.days) ? data.days : []);
      } catch {
        if (alive) {
          setDays([]);
          setError(t("barber.reserva.errores.sinRed"));
        }
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  async function pickDay(d: string) {
    setDay(d);
    setTime(null);
    setSlots(null);
    const req = ++slotsReq.current;
    try {
      const res = await fetch(`${base}/horarios?modo=horas&fecha=${encodeURIComponent(d)}`, { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (req !== slotsReq.current) return;
      setSlots(res.ok && Array.isArray(data?.slots) ? data.slots.map((s: { time: string }) => s.time) : []);
    } catch {
      if (req === slotsReq.current) setSlots([]);
    }
  }

  async function confirm() {
    if (!day || !time) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch(base, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accion: "reagendar", fecha: day, hora: time }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        onDone(data.mode, data.startAt);
        return;
      }
      setError(typeof data?.error === "string" ? data.error : t("barber.reserva.errores.generico"));
      if (data?.code === "taken" || data?.code === "grupoTaken") void pickDay(day);
    } catch {
      setError(t("barber.reserva.errores.sinRed"));
    } finally {
      setSending(false);
    }
  }

  const dayLabel = (iso: string) => {
    const d = new Date(`${iso}T12:00:00Z`);
    return {
      dow: new Intl.DateTimeFormat(intl, { weekday: "short", timeZone: "UTC" }).format(d).replace(".", ""),
      num: Number(iso.slice(8, 10)),
      mon: new Intl.DateTimeFormat(intl, { month: "short", timeZone: "UTC" }).format(d).replace(".", ""),
    };
  };
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date());

  return (
    <div className="dcb-card" style={{ marginTop: 12 }} data-reagendar>
      <p className="dcb-section" style={{ margin: "0 0 4px" }}>
        <CalendarClock size={15} style={{ verticalAlign: "-3px" }} aria-hidden="true" /> {k("titulo")}
      </p>
      <p className="dcb-help" style={{ marginTop: 0 }}>
        {grupo ? k("subGrupo", { otros: lista(grupo) }) : needsApproval ? k("subSolicitud") : k("subMover")}
      </p>

      {error ? (
        <p className="dcb-alert dcb-alert--error" role="alert" style={{ marginTop: 8 }}>
          {error}
        </p>
      ) : null}

      {days === null ? (
        <p className="dcb-empty">
          <span className="dcb-spin" aria-hidden="true" /> {t("barber.reserva.fecha.cargando")}
        </p>
      ) : days.length === 0 ? (
        error ? null : <p className="dcb-empty">{k("sinDias")}</p>
      ) : (
        <div className="dcb-days" role="group" aria-label={k("titulo")}>
          {days.map((d) => {
            const l = dayLabel(d);
            return (
              <button
                key={d}
                type="button"
                className={"dcb-day" + (day === d ? " dcb-day--on" : "")}
                onClick={() => void pickDay(d)}
              >
                <span className="dcb-day__dow">{d === today ? t("barber.reserva.fecha.hoy") : l.dow}</span>
                <span className="dcb-day__num">{l.num}</span>
                <span className="dcb-day__mon">{l.mon}</span>
              </button>
            );
          })}
        </div>
      )}

      {day ? (
        slots === null ? (
          <p className="dcb-empty">
            <span className="dcb-spin" aria-hidden="true" /> {t("barber.reserva.fecha.cargando")}
          </p>
        ) : slots.length === 0 ? (
          <p className="dcb-empty">{t("barber.reserva.fecha.sinHoras")}</p>
        ) : (
          <div className="dcb-times" style={{ marginTop: 10 }}>
            {slots.map((s) => (
              <button
                key={s}
                type="button"
                className={"dcb-time" + (time === s ? " dcb-time--on" : "")}
                onClick={() => setTime(s)}
              >
                {s}
              </button>
            ))}
          </div>
        )
      ) : null}

      <div className="dcb-appt__actions" style={{ marginTop: 12 }}>
        <button
          type="button"
          className="dcb-btn dcb-btn--primary dcb-btn--sm"
          disabled={!day || !time || sending}
          onClick={() => void confirm()}
          data-reagendar-confirmar
        >
          {sending ? k("guardando") : needsApproval ? k("pedir") : k("mover")}
        </button>
        <button type="button" className="dcb-btn dcb-btn--ghost dcb-btn--sm" onClick={onCancel}>
          {k("cancelar")}
        </button>
      </div>
    </div>
  );
}
