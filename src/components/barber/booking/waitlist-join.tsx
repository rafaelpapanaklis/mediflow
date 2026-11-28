"use client";

import { useMemo, useRef, useState } from "react";
import { Check, ListPlus } from "lucide-react";
import { getBarberT } from "@/i18n/dictionaries/barber";
import { TelefonoConPais } from "@/components/barber/telefono-con-pais";
import { publicBookingPhone } from "@/lib/barber/telefono-wa";
import { BarberCaptcha, type BarberCaptchaHandle } from "@/components/barber/captcha/barber-captcha";
import { BARBER_CAPTCHA_ACTIONS } from "@/lib/barber/captcha-core";

/* ═══════════════════════════════════════════════════════════════════════
   «Apúntate en la lista de espera» dentro de la reserva pública (ws6-t4).

   Aparece en el paso del día cuando no hay hueco el día que el cliente
   quiere. Lleva lo que ya eligió (servicios y barbero, o «cualquiera») y
   pide el día, el nombre y el WhatsApp. Mismos frenos que la reserva:
   captcha, campo trampa y las reglas de nombre y teléfono del servidor.

   No devuelve ninguna liga: la liga para apartar le llega por WhatsApp a ESE
   número cuando se libera un lugar.
   ═══════════════════════════════════════════════════════════════════════ */

export function WaitlistJoin({
  slug,
  locale,
  timezone,
  serviceIds,
  barberId,
  barberLabel,
  initialDate,
  whatsappConnected,
  captchaSiteKey,
  onClose,
}: {
  slug: string;
  locale: string;
  timezone: string;
  serviceIds: string[];
  /** "any" = con cualquiera. */
  barberId: string;
  barberLabel: string;
  initialDate: string | null;
  whatsappConnected: boolean;
  captchaSiteKey: string | null;
  onClose: () => void;
}) {
  const t = useMemo(() => getBarberT(locale), [locale]);
  const captcha = useRef<BarberCaptchaHandle>(null);
  const today = useMemo(() => new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date()), [timezone]);
  const maxDay = useMemo(() => {
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 60);
    return d.toISOString().slice(0, 10);
  }, [today]);
  const [date, setDate] = useState(initialDate && initialDate >= today ? initialDate : today);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneIso, setPhoneIso] = useState("MX");
  const [website, setWebsite] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const dayLabel = (iso: string) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", {
      weekday: "long",
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    }).format(new Date(`${iso}T12:00:00Z`));

  async function submit() {
    setError(null);
    if (!date) return setError(t("barber.espera.unirse.sinDia"));
    if (name.trim().length < 2) return setError(t("barber.reserva.errores.nombreCorto"));
    if (!publicBookingPhone(phoneIso, phone)) return setError(t("barber.reserva.errores.telefonoInvalido"));
    setSending(true);
    let sentToken = false;
    try {
      const check = await captcha.current?.getToken();
      if (check && !check.ok) return;
      const captchaToken = check?.ok ? check.token : null;
      sentToken = !!captchaToken;
      const res = await fetch(`/api/barber/public/espera/${encodeURIComponent(slug)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, barberId, serviceIds, name: name.trim(), phone, phoneCountry: phoneIso, website, captchaToken }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setError(typeof data?.error === "string" ? data.error : t("barber.reserva.errores.generico"));
        return;
      }
      setDone(typeof data.date === "string" ? data.date : date);
    } catch {
      setError(t("barber.reserva.errores.sinRed"));
    } finally {
      if (sentToken) captcha.current?.reset();
      setSending(false);
    }
  }

  if (done) {
    return (
      <div className="dcb-notice" role="status" data-espera-apuntado>
        <span className="dcb-notice__icon" aria-hidden="true">
          <Check size={20} />
        </span>
        <p className="dcb-notice__title">{t("barber.espera.unirse.listoTitulo", { day: dayLabel(done) })}</p>
        <p className="dcb-notice__body">
          {whatsappConnected ? t("barber.espera.unirse.listoCuerpo") : t("barber.espera.unirse.listoCuerpoSinWa")}
        </p>
        <div className="dcb-notice__actions">
          <button type="button" className="dcb-btn dcb-btn--ghost dcb-btn--sm" onClick={onClose}>
            {t("barber.espera.unirse.volver")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="dcb-card" style={{ marginTop: 16 }} data-espera-formulario>
      <p className="dcb-section" style={{ margin: "0 0 6px" }}>
        <ListPlus size={16} style={{ verticalAlign: "-3px" }} aria-hidden="true" /> {t("barber.espera.unirse.titulo")}
      </p>
      <p className="dcb-help" style={{ marginTop: 0 }}>
        {t("barber.espera.unirse.sub", { barber: barberLabel })}
      </p>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="dcb-field">
          <span className="dcb-label">{t("barber.espera.unirse.dia")}</span>
          <input
            className="dcb-input"
            type="date"
            name="date"
            min={today}
            max={maxDay}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            required
          />
        </label>
        <label className="dcb-field">
          <span className="dcb-label">{t("barber.reserva.datos.nombre")}</span>
          <input
            className="dcb-input"
            type="text"
            name="name"
            autoComplete="name"
            maxLength={80}
            placeholder={t("barber.reserva.datos.nombrePlaceholder")}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </label>
            <div className="dcb-field">
              <label className="dcb-label" htmlFor="dcb-espera-telefono">{t("barber.reserva.datos.telefono")}</label>
              {/* El mismo selector de país que el panel, la fila y «Mi tarjeta» (t1-m5). México por omisión. */}
              <TelefonoConPais
                iso={phoneIso}
                onIsoChange={setPhoneIso}
                value={phone}
                onValueChange={setPhone}
                selectClassName="dcb-input"
                inputClassName="dcb-input"
                inputId="dcb-espera-telefono"
                countryLabel={t("barber.reserva.datos.telefonoPais")}
                placeholderMx={t("barber.reserva.datos.telefonoPlaceholder")}
                placeholderOther={t("barber.reserva.datos.telefonoPlaceholderOtro")}
              />
          <span className="dcb-help">
            {whatsappConnected ? t("barber.espera.unirse.telefonoAyuda") : t("barber.espera.unirse.telefonoAyudaSinWa")}
          </span>
            </div>
        <div className="dcb-honey" aria-hidden="true">
          <label>
            Sitio web
            <input
              type="text"
              name="website"
              tabIndex={-1}
              autoComplete="off"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
            />
          </label>
        </div>
        <BarberCaptcha
          ref={captcha}
          siteKey={captchaSiteKey}
          action={BARBER_CAPTCHA_ACTIONS.waitlist}
          locale={locale}
          labels={{ error: t("barber.reserva.captcha.error"), retry: t("barber.reserva.captcha.reintentar") }}
        />
        {error ? (
          <p className="dcb-alert dcb-alert--error" role="alert" style={{ marginTop: 10 }}>
            {error}
          </p>
        ) : null}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
          <button type="submit" className="dcb-btn dcb-btn--primary" disabled={sending} data-espera-enviar>
            {sending ? (
              <>
                <span className="dcb-spin" aria-hidden="true" /> {t("barber.reserva.datos.enviando")}
              </>
            ) : (
              t("barber.espera.unirse.enviar")
            )}
          </button>
          <button type="button" className="dcb-btn dcb-btn--ghost" onClick={onClose}>
            {t("barber.espera.unirse.cancelar")}
          </button>
        </div>
        <p className="dcb-help" style={{ marginTop: 10 }}>{t("barber.espera.unirse.nota")}</p>
      </form>
    </div>
  );
}
