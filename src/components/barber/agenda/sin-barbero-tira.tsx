"use client";

import { UserX } from "lucide-react";
import { minuteToLabel, shopMinuteOfDay } from "@/lib/barber/agenda";
import { BARBER_APPOINTMENT_STATUS_UI, type BarberAppointmentDTO } from "@/lib/barber/types";
import { agendaCss as css } from "./agenda-ui";

// ═══════════════════════════════════════════════════════════════════════
// La tira «N citas sin barbero este día» de la vista de día (ws6-t1).
// Cada cita es un botón que abre su detalle; ahí «Barbero» la reasigna con
// el mismo PATCH de siempre. Si no hay ninguna, no se pinta nada.
// ═══════════════════════════════════════════════════════════════════════

export function SinBarberoTira({
  citas,
  timezone,
  t,
  onOpen,
}: {
  /** Ya filtradas con citasSinBarbero(). */
  citas: BarberAppointmentDTO[];
  timezone: string;
  t: (key: string, vars?: Record<string, string | number>) => string;
  onOpen: (cita: BarberAppointmentDTO) => void;
}) {
  if (citas.length === 0) return null;
  return (
    <section className={css.noticeBox} style={{ marginBottom: 12 }} aria-label={t("barber.agenda.state.sinBarbero.title", { count: citas.length })} data-prueba="sin-barbero">
      <p style={{ margin: 0, fontWeight: 700, color: "var(--text-1)", display: "flex", alignItems: "center", gap: 6 }}>
        <UserX size={15} aria-hidden />
        {t("barber.agenda.state.sinBarbero.title", { count: citas.length })}
      </p>
      <p style={{ margin: "2px 0 8px" }}>{t("barber.agenda.state.sinBarbero.hint")}</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {citas.map((c) => {
          const hora = minuteToLabel(shopMinuteOfDay(new Date(c.startAt), timezone));
          const cliente = c.clientName || t("barber.agenda.card.noClient");
          return (
            <button
              key={c.id}
              type="button"
              className={css.chair}
              data-cita={c.id}
              aria-label={t("barber.agenda.state.sinBarbero.open", { time: hora, client: cliente })}
              onClick={() => onOpen(c)}
            >
              <span className={css.legendSwatch} data-status={c.status} aria-hidden />
              {hora} · {cliente} · {BARBER_APPOINTMENT_STATUS_UI[c.status].label}
            </button>
          );
        })}
      </div>
    </section>
  );
}
