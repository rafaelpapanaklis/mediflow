"use client";

// ═══════════════════════════════════════════════════════════════════════
// Reserva en grupo (idea 12, ws6-t8) en el detalle de la cita: la línea
// «Grupo de 3 · Ana con Luis, 10:00…» y la pregunta «solo esta / todo el
// grupo» al cancelar.
// ═══════════════════════════════════════════════════════════════════════
import { useCallback, useEffect, useState } from "react";
import { Users } from "lucide-react";
import { minuteToLabel, shopMinuteOfDay } from "@/lib/barber/agenda";
import type { T } from "./cita-piezas";
import css from "./cita.module.css";

export interface GrupoInfo {
  id: string;
  mode: "juntos" | "seguidas";
  items: {
    appointmentId: string;
    position: number;
    clientName: string | null;
    barberName: string | null;
    startAt: string;
    status: string;
  }[];
}

export function useGrupo(appointmentId: string, branchId: string) {
  const [grupo, setGrupo] = useState<GrupoInfo | null>(null);
  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/barber/appointments/${appointmentId}/grupo?branchId=${encodeURIComponent(branchId)}`);
      if (!res.ok) return;
      const data = (await res.json().catch(() => null)) as { grupo?: GrupoInfo | null } | null;
      setGrupo(data?.grupo ?? null);
    } catch {
      /* sin red: la cita se ve como siempre */
    }
  }, [appointmentId, branchId]);
  useEffect(() => {
    void load();
  }, [load]);
  return { grupo, reload: load };
}

/** ¿Quedan OTRAS citas vivas en el grupo? (para ofrecer «todo el grupo»). */
export function hayOtrosVivos(grupo: GrupoInfo | null, appointmentId: string): boolean {
  return Boolean(
    grupo?.items.some(
      (i) => i.appointmentId !== appointmentId && (i.status === "PENDING" || i.status === "CONFIRMED"),
    ),
  );
}

export function GrupoLinea({
  grupo,
  appointmentId,
  timezone,
  t,
}: {
  grupo: GrupoInfo;
  appointmentId: string;
  timezone: string;
  t: T;
}) {
  const head = grupo.items[0];
  const otros = grupo.items.filter((i) => i.appointmentId !== appointmentId);
  return (
    <div className={`${css.banner} ${css.bannerWait}`}>
      <Users size={16} />
      <span>
        {t(grupo.mode === "juntos" ? "barber.agendaplus.grupo.lineaJuntos" : "barber.agendaplus.grupo.lineaSeguidas", {
          count: grupo.items.length,
          name: head?.clientName ?? "—",
        })}
        {otros.length > 0 ? " · " : ""}
        {otros
          .map((o) =>
            t("barber.agendaplus.grupo.persona", {
              name: o.clientName ?? "—",
              barber: o.barberName ?? "—",
              time: minuteToLabel(shopMinuteOfDay(new Date(o.startAt), timezone)),
            }),
          )
          .join(" · ")}
      </span>
    </div>
  );
}

export function AlcanceGrupo({
  value,
  onChange,
  t,
}: {
  value: "esta" | "grupo";
  onChange: (v: "esta" | "grupo") => void;
  t: T;
}) {
  return (
    <div className={css.field} role="radiogroup" aria-label={t("barber.agendaplus.grupo.cancelarTitulo")}>
      {t("barber.agendaplus.grupo.cancelarTitulo")}
      <div className={css.chips}>
        {(["esta", "grupo"] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            className={css.chip}
            aria-checked={value === k}
            aria-pressed={value === k}
            onClick={() => onChange(k)}
          >
            {t(`barber.agendaplus.grupo.cancelar.${k}`)}
          </button>
        ))}
      </div>
    </div>
  );
}
