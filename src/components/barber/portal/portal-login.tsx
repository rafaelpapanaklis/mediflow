"use client";

import { useMemo, useRef, useState } from "react";
import { MessageCircle } from "lucide-react";
import { getBarberT } from "@/i18n/dictionaries/barber";
import type { PortalShopDTO } from "@/lib/barber/client-portal";
import { BarberCaptcha, type BarberCaptchaHandle } from "@/components/barber/captcha/barber-captcha";
import { BARBER_CAPTCHA_ACTIONS } from "@/lib/barber/captcha-core";
import { TelefonoConPais } from "@/components/barber/telefono-con-pais";
import { portalLoginPhone } from "@/lib/barber/telefono-wa";

/* ═══════════════════════════════════════════════════════════════════════
   Entrada al portal: teléfono + código de un solo uso. SIN contraseña.

   Este componente NUNCA sabe si el teléfono existe: el servidor contesta
   exactamente lo mismo en los dos casos, así que la pantalla siempre avanza
   a "escribe tu código". Es a propósito — es lo que impide usar el portal
   como directorio para averiguar quién es cliente de la barbería.
   ═══════════════════════════════════════════════════════════════════════ */

export function PortalLogin({
  slug,
  shop,
  codeTtlMin,
  captchaSiteKey = null,
}: {
  slug: string;
  shop: PortalShopDTO;
  codeTtlMin: number;
  /** Llave del SITIO de Turnstile (servidor). null = sin captcha, como antes. */
  captchaSiteKey?: string | null;
}) {
  const t = useMemo(() => getBarberT(shop.locale), [shop.locale]);
  const captcha = useRef<BarberCaptchaHandle>(null);

  const [phase, setPhase] = useState<"phone" | "code">("phone");
  const [phone, setPhone] = useState("");
  // El mismo selector de país que la reserva (revisión r1, m1): un turista
  // entra con el número con el que reservó. México por omisión.
  const [phoneIso, setPhoneIso] = useState("MX");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const codeRef = useRef<HTMLInputElement | null>(null);

  const askCode = async (resend = false) => {
    setError(null);
    setNotice(null);
    if (!portalLoginPhone(phoneIso, phone)) {
      setError(t("barber.reserva.errores.telefonoInvalido"));
      return;
    }
    setBusy(true);
    let sentToken = false;
    try {
      // Cada código es un WhatsApp: el captcha va antes de pedirlo (también
      // al «reenviar»).
      const check = await captcha.current?.getToken();
      // Sin token: el aviso con «Reintentar» lo pinta el propio captcha.
      if (check && !check.ok) return;
      const captchaToken = check?.ok ? check.token : null;
      sentToken = !!captchaToken;
      const res = await fetch(`/api/barber/portal/${slug}/code`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, phoneCountry: phoneIso, captchaToken }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(
          data?.code === "PORTAL_CLOSED"
            ? t("barber.reserva.portal.login.cerrado")
            : data?.error ?? t("barber.reserva.errores.generico"),
        );
        return;
      }
      setNotice(data?.message ?? null);
      setPhase("code");
      setCode("");
      if (!resend) window.setTimeout(() => codeRef.current?.focus(), 60);
    } catch {
      setError(t("barber.reserva.errores.sinRed"));
    } finally {
      // Token de un solo uso: el «reenviar» necesita uno nuevo.
      if (sentToken) captcha.current?.reset();
      setBusy(false);
    }
  };

  const enter = async () => {
    setError(null);
    if (code.replace(/\D/g, "").length !== 6) {
      setError(t("barber.reserva.portal.login.invalido"));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/barber/portal/${slug}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, phoneCountry: phoneIso, code }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setError(
          data?.code === "PORTAL_CLOSED"
            ? t("barber.reserva.portal.login.cerrado")
            : data?.error ?? t("barber.reserva.portal.login.invalido"),
        );
        setCode("");
        return;
      }
      // La sesión vive en una cookie httpOnly: solo el servidor puede leerla,
      // así que se recarga para que la página se pinte ya identificada.
      window.location.reload();
    } catch {
      setError(t("barber.reserva.errores.sinRed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="dcb-card" style={{ marginTop: 18 }}>
      <h1 className="dcb-title" style={{ marginTop: 0 }}>
        {phase === "phone"
          ? t("barber.reserva.portal.login.title")
          : t("barber.reserva.portal.login.codigoTitle")}
      </h1>
      <p className="dcb-sub">
        {phase === "phone"
          ? t("barber.reserva.portal.login.sub")
          : t("barber.reserva.portal.login.codigoSub", { min: codeTtlMin })}
      </p>

      {error ? (
        <p className="dcb-alert dcb-alert--error" role="alert">
          {error}
        </p>
      ) : null}
      {notice && phase === "code" ? <p className="dcb-alert dcb-alert--info">{notice}</p> : null}

      {phase === "phone" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void askCode();
          }}
        >
          <div className="dcb-field">
            <label className="dcb-label" htmlFor="dcb-portal-telefono">
              {t("barber.reserva.portal.login.telefono")}
            </label>
            <TelefonoConPais
              iso={phoneIso}
              onIsoChange={setPhoneIso}
              value={phone}
              onValueChange={setPhone}
              selectClassName="dcb-input"
              inputClassName="dcb-input"
              inputId="dcb-portal-telefono"
              countryLabel={t("barber.reserva.datos.telefonoPais")}
              placeholderMx={t("barber.reserva.portal.login.telefonoPlaceholder")}
              placeholderOther={t("barber.reserva.datos.telefonoPlaceholderOtro")}
            />
          </div>
          <button type="submit" className="dcb-btn dcb-btn--primary" disabled={busy}>
            {busy ? (
              <>
                <span className="dcb-spin" aria-hidden="true" />
                {t("barber.reserva.portal.login.enviando")}
              </>
            ) : (
              <>
                <MessageCircle size={16} />
                {t("barber.reserva.portal.login.pedirCodigo")}
              </>
            )}
          </button>
        </form>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void enter();
          }}
        >
          <label className="dcb-field">
            <span className="dcb-sr">{t("barber.reserva.portal.login.codigo")}</span>
            <input
              ref={codeRef}
              className="dcb-input dcb-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              enterKeyHint="go"
              maxLength={6}
              placeholder="······"
              aria-label={t("barber.reserva.portal.login.codigo")}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              required
            />
          </label>
          <button type="submit" className="dcb-btn dcb-btn--primary" disabled={busy}>
            {busy ? (
              <>
                <span className="dcb-spin" aria-hidden="true" />
                {t("barber.reserva.portal.login.entrando")}
              </>
            ) : (
              t("barber.reserva.portal.login.entrar")
            )}
          </button>

          <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6 }}>
            <button type="button" className="dcb-link" onClick={() => void askCode(true)} disabled={busy}>
              {t("barber.reserva.portal.login.reenviar")}
            </button>
            <button
              type="button"
              className="dcb-link"
              onClick={() => {
                setPhase("phone");
                setCode("");
                setError(null);
                setNotice(null);
              }}
            >
              {t("barber.reserva.portal.login.cambiarNumero")}
            </button>
          </div>
        </form>
      )}

      {/* Fuera de los dos formularios: sigue vivo para el «reenviar». */}
      <BarberCaptcha
        ref={captcha}
        siteKey={captchaSiteKey}
        action={BARBER_CAPTCHA_ACTIONS.portalCode}
        locale={shop.locale}
        labels={{
          error: t("barber.reserva.captcha.error"),
          retry: t("barber.reserva.captcha.reintentar"),
        }}
        fallback={
          <p className="dcb-alert dcb-alert--info" role="status">
            {shop.phone ? (
              <>
                {t("barber.reserva.captcha.ayudaPortal")}{" "}
                <a href={`tel:${shop.phone.replace(/[^\d+]/g, "")}`}>{shop.phone}</a>
              </>
            ) : (
              t("barber.reserva.captcha.ayudaPortalSinTelefono")
            )}
          </p>
        }
      />
    </section>
  );
}
