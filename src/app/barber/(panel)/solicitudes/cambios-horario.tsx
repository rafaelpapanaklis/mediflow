"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, CalendarClock, Check, Phone, X } from "lucide-react";
import { formatBarberPhone } from "@/lib/barber/phone-format";
import { getBarberT } from "@/i18n/dictionaries/barber";
import { upperFirst } from "@/components/barber/upper-first";
import type { RescheduleRequestDTO } from "@/lib/barber/reagendar";
import { barberTelHref } from "@/lib/barber/telefono-wa";

/* ═══════════════════════════════════════════════════════════════════════
   «Cambios de horario» en Solicitudes (ws6-t4).

   · Por aprobar (política manual): el cliente pidió otro horario desde «Mi
     cuenta». Aceptar MUEVE la cita (si el hueco sigue libre); rechazar la
     deja a su hora. Mientras tanto la cita no se movió.
   · Recientes (7 días): los que el cliente movió solo (política automática)
     y los ya resueltos — es el aviso en el panel; no hay WhatsApp al dueño.
   ═══════════════════════════════════════════════════════════════════════ */

export function CambiosHorario({
  locale,
  timezone,
  showBranch,
  pending,
  recent,
}: {
  locale: string;
  timezone: string;
  showBranch: boolean;
  pending: RescheduleRequestDTO[];
  recent: RescheduleRequestDTO[];
}) {
  const t = useMemo(() => getBarberT(locale), [locale]);
  const k = (key: string, vars?: Record<string, string | number>) => t(`barber.espera.cambios.${key}`, vars);
  const router = useRouter();
  const intl = locale === "en" ? "en-US" : "es-MX";
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showRecent, setShowRecent] = useState(false);

  if (pending.length === 0 && recent.length === 0) return null;

  const fmt = (iso: string) =>
    upperFirst(
      new Intl.DateTimeFormat(intl, {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
        timeZone: timezone,
      }).format(new Date(iso)),
    );

  async function resolve(id: string, accion: "aceptar" | "rechazar") {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/barber/reschedule-requests/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accion }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error ?? k("error"));
        if (body?.code === "stale") router.refresh();
        return;
      }
      router.refresh();
    } catch {
      setError(k("sinRed"));
    } finally {
      setBusyId(null);
    }
  }

  const row = (r: RescheduleRequestDTO, actions: boolean) => (
    <article key={r.id} style={ROW} data-cambio={r.status}>
      <div style={{ minWidth: 0, flex: "1 1 240px" }}>
        <p style={{ fontSize: 14.5, fontWeight: 700, margin: 0 }}>
          {r.clientName}
          {!actions ? <span style={{ ...PILL, marginLeft: 8 }}>{k(`estado.${r.status}`)}</span> : null}
        </p>
        <p style={{ fontSize: 13, color: "var(--text-2)", margin: "4px 0 0", display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <s style={{ color: "var(--text-3)" }}>{fmt(r.fromStartAt)}</s>
          <ArrowRight size={13} aria-label={k("a")} />
          <b>{fmt(r.toStartAt)}</b>
        </p>
        <p style={{ fontSize: 12.5, color: "var(--text-3)", margin: "3px 0 0" }}>
          {r.barberName ?? k("cualquiera")}
          {r.services.length ? ` · ${r.services.join(" + ")}` : ""}
          {showBranch ? ` · ${r.branchLabel}` : ""}
        </p>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {r.clientPhone ? (
          <a href={barberTelHref(r.clientPhone) ?? undefined} style={{ ...SMALL_BTN, ...GHOST_BTN }}>
            <Phone size={14} /> {formatBarberPhone(r.clientPhone)}
          </a>
        ) : null}
        {actions ? (
          <>
            <button
              type="button"
              className="barber-btn-primary"
              style={SMALL_BTN}
              disabled={busyId === r.id}
              onClick={() => void resolve(r.id, "aceptar")}
              data-cambio-aceptar
            >
              <Check size={15} /> {k("aceptar")}
            </button>
            <button
              type="button"
              style={{ ...SMALL_BTN, ...GHOST_BTN }}
              disabled={busyId === r.id}
              onClick={() => void resolve(r.id, "rechazar")}
              data-cambio-rechazar
            >
              <X size={15} /> {k("rechazar")}
            </button>
          </>
        ) : null}
      </div>
    </article>
  );

  return (
    <section style={CARD} aria-label={k("titulo")} data-cambios-horario>
      <p style={{ fontSize: 15, fontWeight: 700, margin: 0, display: "flex", gap: 8, alignItems: "center" }}>
        <CalendarClock size={16} style={{ color: "var(--brand-ink)" }} /> {k("titulo")}
        {pending.length > 0 ? <span style={PILL}>{k("porAprobar", { n: pending.length })}</span> : null}
      </p>
      <p style={{ fontSize: 12.5, color: "var(--text-3)", margin: "4px 0 10px" }}>{k("sub")}</p>
      {error ? (
        <p role="alert" style={{ fontSize: 13, color: "var(--danger)", margin: "0 0 10px" }}>
          {error}
        </p>
      ) : null}
      <div style={{ display: "grid", gap: 10 }}>{pending.map((r) => row(r, true))}</div>
      {recent.length > 0 ? (
        <>
          <button
            type="button"
            style={{ ...SMALL_BTN, ...GHOST_BTN, marginTop: pending.length ? 12 : 0 }}
            aria-expanded={showRecent}
            onClick={() => setShowRecent((v) => !v)}
          >
            {showRecent ? k("ocultarRecientes") : k("verRecientes", { n: recent.length })}
          </button>
          {showRecent ? <div style={{ display: "grid", gap: 10, marginTop: 10 }}>{recent.map((r) => row(r, false))}</div> : null}
        </>
      ) : null}
    </section>
  );
}

const CARD: React.CSSProperties = {
  background: "var(--bg-elev)",
  border: "1px solid var(--border-soft)",
  borderRadius: "var(--radius-lg)",
  boxShadow: "var(--shadow-1)",
  padding: 16,
  marginBottom: 14,
};

const ROW: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  justifyContent: "space-between",
  gap: 10,
  padding: "10px 0",
  borderTop: "1px solid var(--border-soft)",
};

const PILL: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: "var(--text-2)",
  background: "var(--bg-elev-2)",
  borderRadius: 999,
  padding: "3px 9px",
  whiteSpace: "nowrap",
};

const SMALL_BTN: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  padding: "8px 12px",
  borderRadius: "var(--radius-md)",
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
  fontFamily: "inherit",
  textDecoration: "none",
  whiteSpace: "nowrap",
};

const GHOST_BTN: React.CSSProperties = {
  background: "transparent",
  border: "1px solid var(--border-strong)",
  color: "var(--text-1)",
};
