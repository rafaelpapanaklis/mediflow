"use client";

import { useMemo, useState } from "react";
import { CalendarCheck, CalendarOff, Check, MessageCircle } from "lucide-react";
import { getBarberT } from "@/i18n/dictionaries/barber";
import type { PublicBarbershopDTO, PublicContactDTO } from "@/lib/barber/booking";
import type { WaitlistLinkView } from "@/lib/barber/lista-espera";

/* ═══════════════════════════════════════════════════════════════════════
   La liga de la lista de espera (ws6-t4). Móvil primero: llega desde un
   WhatsApp.

   · «open»   → las horas que le sirven ahora; toca una y «Apartar».
   · «taken»  → el hueco que se le avisó ya lo tomaron (y no hay otro).
   · «waiting»→ sigue en la lista; le escribimos cuando se libere algo.
   · «booked» → ya apartó desde aquí.
   · «closed» → el día pasó o la barbería lo quitó de la lista.

   Si al apartar alguien se le adelanta, el servidor contesta `taken` y la
   pantalla lo dice tal cual: «ya lo tomaron».
   ═══════════════════════════════════════════════════════════════════════ */

interface Done {
  reference: string;
  status: "PENDING" | "CONFIRMED";
  startAt: string;
  barberName: string | null;
}

export function WaitlistLink({
  slug,
  token,
  shop,
  view,
  contact,
}: {
  slug: string;
  token: string;
  shop: PublicBarbershopDTO;
  view: WaitlistLinkView;
  contact: PublicContactDTO;
}) {
  const t = useMemo(() => getBarberT(shop.locale), [shop.locale]);
  const locale = shop.locale === "en" ? "en-US" : "es-MX";
  const [state, setState] = useState(view.state);
  const [times, setTimes] = useState(view.freeTimes);
  const [time, setTime] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  const day = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${view.dateISO}T12:00:00Z`));

  const waHref = contact.whatsapp ? `https://wa.me/${contact.whatsapp}` : null;

  async function apartar() {
    if (!time) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch(`/api/barber/public/espera/${encodeURIComponent(slug)}/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ time }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setDone({
          reference: data.reference,
          status: data.status,
          startAt: data.startAt,
          barberName: data.barberName ?? null,
        });
        setState("booked");
        return;
      }
      if (data?.code === "taken") {
        // Se lo llevó otro: se quita esa hora y, si no queda ninguna, «ya lo tomaron».
        const rest = times.filter((x) => x !== time);
        setTimes(rest);
        setTime(null);
        if (rest.length === 0) setState("taken");
        setError(t("barber.espera.liga.yaLoTomaron"));
        return;
      }
      if (data?.code === "closed") {
        setState("closed");
        return;
      }
      setError(typeof data?.error === "string" ? data.error : t("barber.reserva.errores.generico"));
    } catch {
      setError(t("barber.reserva.errores.sinRed"));
    } finally {
      setSending(false);
    }
  }

  if (done) {
    const when = new Intl.DateTimeFormat(locale, {
      timeZone: shop.timezone,
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(done.startAt));
    return (
      <div className="dcb-card" style={{ marginTop: 20 }} data-espera-listo>
        <span className="dcb-notice__icon" aria-hidden="true">
          <Check size={20} />
        </span>
        <h1 className="dcb-title" style={{ marginTop: 8 }}>
          {done.status === "CONFIRMED" ? t("barber.espera.liga.listoTitulo") : t("barber.espera.liga.solicitudTitulo")}
        </h1>
        <p className="dcb-sub">{when}</p>
        <ul className="dcb-summary">
          {done.barberName ? (
            <li>
              <span>{t("barber.reserva.datos.resumenBarbero")}</span>
              <b>{done.barberName}</b>
            </li>
          ) : null}
          <li>
            <span>{t("barber.espera.liga.folio")}</span>
            <b>{done.reference}</b>
          </li>
        </ul>
        {done.status === "PENDING" ? <p className="dcb-help">{t("barber.espera.liga.solicitudCuerpo")}</p> : null}
        <p style={{ marginTop: 16 }}>
          <a className="dcb-btn dcb-btn--ghost dcb-btn--sm" href={`/b/${encodeURIComponent(slug)}/mi-cuenta`}>
            {t("barber.espera.liga.verMisCitas")}
          </a>
        </p>
      </div>
    );
  }

  return (
    <section>
      <h1 className="dcb-title">{t("barber.espera.liga.titulo", { name: view.clientFirstName })}</h1>
      <p className="dcb-sub">
        {t("barber.espera.liga.sub", { day })}
        {view.barberName ? ` · ${t("barber.espera.liga.con", { barber: view.barberName })}` : ""}
        {view.services.length ? ` · ${view.services.join(", ")}` : ""}
      </p>
      {view.defaultService && view.services.length ? (
        <p className="dcb-help">{t("barber.espera.liga.servicioPorDefecto", { service: view.services[0] })}</p>
      ) : null}

      {error ? (
        <p className="dcb-alert dcb-alert--error" role="alert" style={{ marginTop: 14 }}>
          {error}
        </p>
      ) : null}

      {state === "open" ? (
        <>
          <p className="dcb-section">{t("barber.espera.liga.elige")}</p>
          <div className="dcb-times" role="group" aria-label={t("barber.espera.liga.elige")}>
            {times.map((x) => (
              <button
                key={x}
                type="button"
                className={"dcb-time" + (time === x ? " dcb-time--on" : "")}
                onClick={() => setTime(x)}
              >
                {x}
              </button>
            ))}
          </div>
          <p className="dcb-help" style={{ marginTop: 10 }}>{t("barber.espera.liga.primero")}</p>
          <button
            type="button"
            className="dcb-btn dcb-btn--primary"
            style={{ marginTop: 14, width: "100%" }}
            disabled={!time || sending}
            onClick={apartar}
            data-espera-apartar
          >
            {sending ? (
              <>
                <span className="dcb-spin" aria-hidden="true" /> {t("barber.espera.liga.apartando")}
              </>
            ) : (
              <>
                <CalendarCheck size={16} aria-hidden="true" /> {t("barber.espera.liga.apartar")}
              </>
            )}
          </button>
        </>
      ) : (
        <div className="dcb-notice" role="status" data-espera-estado={state}>
          <span className="dcb-notice__icon" aria-hidden="true">
            <CalendarOff size={20} />
          </span>
          <p className="dcb-notice__title">{t(`barber.espera.liga.estado.${state}.titulo`)}</p>
          <p className="dcb-notice__body">{t(`barber.espera.liga.estado.${state}.cuerpo`)}</p>
          <div className="dcb-notice__actions">
            <a className="dcb-btn dcb-btn--primary dcb-btn--sm" href={`/b/${encodeURIComponent(slug)}/reservar`}>
              {t("barber.espera.liga.otroDia")}
            </a>
            {waHref ? (
              <a className="dcb-btn dcb-btn--ghost dcb-btn--sm" href={waHref} target="_blank" rel="noopener noreferrer">
                <MessageCircle size={16} aria-hidden="true" /> {t("barber.reserva.fecha.escribirWhatsapp")}
              </a>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
