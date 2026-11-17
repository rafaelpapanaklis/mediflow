"use client";

import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { AlertTriangle, CalendarDays, ExternalLink, Unplug } from "lucide-react";
import { Banner, Btn, Chip, ErrorText, Modal, apiCall } from "@/components/barber/team/admin-ui";
import type { useBarberT } from "@/components/barber/cash/use-barber-t";
import {
  BARBER_GOOGLE_ANCHOR,
  BARBER_GOOGLE_CONNECT_PATH,
  BARBER_GOOGLE_DISCONNECT_PATH,
  MOTIVOS_GOOGLE,
} from "@/lib/barber/google-calendar-rutas";
import s from "./configuracion.module.css";

// ═══════════════════════════════════════════════════════════════════════
// Configuración → «Tu Google Calendar» (ws6-t1 · idea 14).
//
// La ve SOLO quien es barbero (ficha ligada) con `google.own`, y solo si
// DaleControl tiene las credenciales de Google de barber: sin ellas el
// servidor ni siquiera la manda. Conectar es un ENLACE (sale a Google y
// vuelve con ?google=…); desconectar pide confirmación.
// ═══════════════════════════════════════════════════════════════════════

type T = ReturnType<typeof useBarberT>;

/** Lo mismo que EstadoGoogleBarber del servidor (sin importar el módulo de servidor aquí). */
export interface EstadoGoogleCalendar {
  platformReady: boolean;
  storageReady: boolean;
  connected: boolean;
  needsReconnect: boolean;
  email: string | null;
  connectedAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  lastSyncAt: string | null;
}

function fechaCorta(iso: string | null, locale: string, timeZone: string): string | null {
  if (!iso) return null;
  try {
    return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone,
    }).format(new Date(iso));
  } catch {
    return null;
  }
}

export function GoogleCalendarCard({
  t,
  initial,
  locale,
  timeZone,
}: {
  t: T;
  initial: EstadoGoogleCalendar;
  locale: string;
  /** Zona de la barbería: la fecha sale igual en el servidor y en el navegador. */
  timeZone: string;
}) {
  const [estado, setEstado] = useState<EstadoGoogleCalendar>(initial);
  const [aviso, setAviso] = useState<string | null>(null);
  const [confirmar, setConfirmar] = useState(false);
  const [trabajando, setTrabajando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Vuelta del OAuth: ?google=conectado | cancelado | error&motivo=…
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const g = q.get("google");
    if (!g) return;
    if (g === "conectado") {
      toast.success(t("configuracion.google.connectedToast"));
    } else if (g === "cancelado") {
      setAviso(t("configuracion.google.cancelled"));
    } else {
      const motivo = q.get("motivo");
      const llave = (MOTIVOS_GOOGLE as readonly string[]).includes(motivo ?? "") ? motivo : "generic";
      setAviso(t(`configuracion.google.errors.${llave}`));
    }
    q.delete("google");
    q.delete("motivo");
    const resto = q.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${resto ? `?${resto}` : ""}${window.location.hash}`);
    // Solo al montar: la URL de vuelta se lee una vez.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function conectar() {
    setTrabajando(true);
    window.location.assign(BARBER_GOOGLE_CONNECT_PATH);
  }

  async function desconectar() {
    setTrabajando(true);
    setError(null);
    try {
      const r = await apiCall<{ status: EstadoGoogleCalendar }>(BARBER_GOOGLE_DISCONNECT_PATH, { method: "POST" });
      setEstado(r.status);
      setConfirmar(false);
      toast.success(t("configuracion.google.disconnectedToast"));
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      setError(msg.includes("Ver como barbería") || msg.includes("viewing as this barbershop")
        ? t("configuracion.google.errors.ver_como")
        : t("configuracion.google.disconnectError"));
    } finally {
      setTrabajando(false);
    }
  }

  const conectada = estado.connected || estado.needsReconnect;
  const desde = fechaCorta(estado.connectedAt, locale, timeZone);
  const puedeConectar = estado.storageReady && estado.platformReady && !trabajando;
  const cuenta = estado.email || t("configuracion.google.accountFallback");

  const pie = conectada ? (
    <>
      {estado.needsReconnect ? (
        <Btn variant="primary" onClick={conectar} disabled={!puedeConectar} data-barber-google="reconectar">
          <ExternalLink size={15} aria-hidden="true" /> {t("configuracion.google.reconnect")}
        </Btn>
      ) : null}
      <Btn variant="danger" onClick={() => setConfirmar(true)} disabled={trabajando} data-barber-google="desconectar">
        <Unplug size={15} aria-hidden="true" /> {t("configuracion.google.disconnect")}
      </Btn>
    </>
  ) : (
    <Btn variant="primary" onClick={conectar} disabled={!puedeConectar} data-barber-google="conectar">
      <ExternalLink size={15} aria-hidden="true" /> {t("configuracion.google.connect")}
    </Btn>
  );

  return (
    <section id={BARBER_GOOGLE_ANCHOR} className={s.card} aria-label={t("configuracion.google.title")}>
      <div className={s.cardHead}>
        <div className={s.cardIcon}>
          <CalendarDays size={18} />
        </div>
        <div style={{ minWidth: 0 }}>
          <h2 className={s.cardTitle}>{t("configuracion.google.title")}</h2>
          <p className={s.cardSub}>{t("configuracion.google.sub")}</p>
        </div>
      </div>

      <div className={s.cardBody}>
        {aviso ? (
          <Banner tone="danger" icon={<AlertTriangle size={16} />}>
            {aviso}
          </Banner>
        ) : null}
        {!estado.storageReady ? (
          <Banner icon={<AlertTriangle size={16} />}>
            {t("configuracion.google.sqlPending", { file: "sql/barber_google_calendar.sql" })}
          </Banner>
        ) : null}

        {conectada ? (
          <>
            <div className={s.urlBox} data-barber-google-cuenta="">
              <div style={{ minWidth: 0, flex: "1 1 auto" }}>
                <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text-1)", overflowWrap: "anywhere" }}>
                  {cuenta}
                </div>
              </div>
              {estado.needsReconnect ? (
                <Chip tone="danger">{t("configuracion.google.chipReconnect")}</Chip>
              ) : (
                <Chip tone="brand">{t("configuracion.google.chipConnected")}</Chip>
              )}
            </div>
            {estado.needsReconnect ? (
              <Banner tone="danger" icon={<AlertTriangle size={16} />}>
                {t("configuracion.google.needsReconnect")}
              </Banner>
            ) : estado.lastError ? (
              <Banner icon={<AlertTriangle size={16} />}>{t("configuracion.google.lastError")}</Banner>
            ) : (
              <p className={s.hint}>
                {desde
                  ? t("configuracion.google.connectedSince", { date: desde })
                  : t("configuracion.google.connectedNote")}
              </p>
            )}
          </>
        ) : (
          <p className={s.hint} style={{ fontSize: 13, color: "var(--text-2)" }}>
            {t("configuracion.google.howItWorks")}
          </p>
        )}
        <p className={s.hint}>{t("configuracion.google.privacyNote")}</p>
      </div>

      <div className={s.cardFoot}>{pie}</div>

      {confirmar ? (
        <Modal
          title={t("configuracion.google.confirmTitle")}
          onClose={() => (trabajando ? undefined : setConfirmar(false))}
          footer={
            <>
              <ErrorText>{error}</ErrorText>
              <Btn onClick={() => setConfirmar(false)} disabled={trabajando}>
                {t("configuracion.google.confirmCancel")}
              </Btn>
              <Btn variant="danger" onClick={desconectar} disabled={trabajando}>
                {trabajando ? t("configuracion.google.disconnecting") : t("configuracion.google.confirmYes")}
              </Btn>
            </>
          }
        >
          <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.5, color: "var(--text-1)" }}>
            {t("configuracion.google.confirmBody", { account: cuenta })}
          </p>
        </Modal>
      ) : null}
    </section>
  );
}
