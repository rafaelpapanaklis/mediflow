"use client";

import { useMemo, useRef, useState } from "react";
import { KeyRound, MessageCircle, UserPlus } from "lucide-react";
import { getBarberT } from "@/i18n/dictionaries/barber";
import type { PortalShopDTO } from "@/lib/barber/client-portal";
import { BarberCaptcha, type BarberCaptchaHandle } from "@/components/barber/captcha/barber-captcha";
import { BARBER_CAPTCHA_ACTIONS } from "@/lib/barber/captcha-core";
import { TelefonoConPais } from "@/components/barber/telefono-con-pais";
import { portalLoginPhone } from "@/lib/barber/telefono-wa";

/* ═══════════════════════════════════════════════════════════════════════
   Entrada al portal.

   Desde ws6-t2 (29-nov) la entrada principal es teléfono + CONTRASEÑA, con
   «Crear mi cuenta», «¿Olvidaste tu contraseña?» (código por WhatsApp +
   contraseña nueva) y, como segunda opción, «Entrar con un código por
   WhatsApp». Si el código no puede llegar (sin WhatsApp, o Meta no ha
   aprobado la plantilla del código), «¿Olvidaste tu contraseña?» no lo
   promete: dice que le pida una liga a la barbería. Sin el SQL de la contraseña (`passwordEnabled` falso) la
   pantalla es la de siempre: teléfono + código.

   Ni el login con contraseña ni el código dicen si el teléfono existe: el
   servidor contesta lo mismo en los dos casos. «Crear mi cuenta» sí dice
   «ya tienes cuenta» (lo pidió Rafael).
   ═══════════════════════════════════════════════════════════════════════ */

type Mode = "password" | "register" | "code" | "forgot";

export function PortalLogin({
  slug,
  shop,
  codeTtlMin,
  captchaSiteKey = null,
  passwordEnabled = false,
  codeEnabled = true,
  passwordMin = 8,
}: {
  slug: string;
  shop: PortalShopDTO;
  codeTtlMin: number;
  /** Llave del SITIO de Turnstile (servidor). null = sin captcha, como antes. */
  captchaSiteKey?: string | null;
  /** ¿Ya está el SQL de la contraseña? Sin él, solo el código (como antes). */
  passwordEnabled?: boolean;
  /** ¿Le llegaría el código por WhatsApp de esta barbería (con WhatsApp y la plantilla aprobada)? */
  codeEnabled?: boolean;
  /** Mínimo de la contraseña (PORTAL_PASSWORD_MIN, del servidor). */
  passwordMin?: number;
}) {
  const t = useMemo(() => getBarberT(shop.locale), [shop.locale]);
  const captcha = useRef<BarberCaptchaHandle>(null);

  const [mode, setMode] = useState<Mode>(passwordEnabled ? "password" : "code");
  const [phase, setPhase] = useState<"phone" | "code">("phone");
  const [phone, setPhone] = useState("");
  // El mismo selector de país que la reserva (revisión r1, m1): un turista
  // entra con el número con el que reservó. México por omisión.
  const [phoneIso, setPhoneIso] = useState("MX");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const codeRef = useRef<HTMLInputElement | null>(null);

  const go = (next: Mode) => {
    setMode(next);
    setPhase("phone");
    setCode("");
    setPassword("");
    setConfirm("");
    setError(null);
    setNotice(null);
  };

  /** Lo que dice el servidor, traducido por `code` cuando hay con qué. */
  const serverError = (data: { code?: string; error?: string } | null, fallback: string): string => {
    switch (data?.code) {
      case "PORTAL_CLOSED":
        return t("barber.reserva.portal.login.cerrado");
      case "CODE_OFF":
        return t("barber.reserva.portalCuenta.olvide.sinCodigo");
      case "INVALID":
        return mode === "password" ? t("barber.reserva.portalCuenta.login.invalido") : t("barber.reserva.portal.login.invalido");
      case "RATE":
        return codeEnabled
          ? t("barber.reserva.portalCuenta.login.muchos")
          : t("barber.reserva.portalCuenta.login.muchosSinCodigo");
      case "EXISTS":
        return t("barber.reserva.portalCuenta.registro.existe");
      case "NEUTRAL":
        return t("barber.reserva.portalCuenta.registro.neutral");
      case "NAME":
        return t("barber.reserva.portalCuenta.registro.nombreInvalido");
      case "PHONE":
        return t("barber.reserva.errores.telefonoInvalido");
      case "PASSWORD_SHORT":
        return t("barber.reserva.portalCuenta.errores.corta", { min: passwordMin });
      case "PASSWORD_LONG":
        return t("barber.reserva.portalCuenta.errores.larga");
      case "PASSWORD_MISMATCH":
        return t("barber.reserva.portalCuenta.errores.distintas");
      default:
        return data?.error ?? fallback;
    }
  };

  /** La misma regla que el servidor, para avisar antes de mandar. */
  const localPasswordError = (withConfirm: boolean): string | null => {
    if (Array.from(password).length < passwordMin) return t("barber.reserva.portalCuenta.errores.corta", { min: passwordMin });
    if (withConfirm && confirm !== password) return t("barber.reserva.portalCuenta.errores.distintas");
    return null;
  };

  /** Token del captcha, o `false` si el captcha no dejó pasar (ya pinta su aviso). */
  const captchaToken = async (): Promise<string | null | false> => {
    const check = await captcha.current?.getToken();
    if (check && !check.ok) return false;
    return check?.ok ? check.token : null;
  };

  const post = async (path: string, body: Record<string, unknown>) => {
    const res = await fetch(`/api/barber/portal/${slug}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    return { res, data };
  };

  // ── Código por WhatsApp (entrar o recuperar) ──────────────────────────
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
      const token = await captchaToken();
      // Sin token: el aviso con «Reintentar» lo pinta el propio captcha.
      if (token === false) return;
      sentToken = !!token;
      const { res, data } = await post("code", { phone, phoneCountry: phoneIso, captchaToken: token });
      if (!res.ok) {
        setError(serverError(data, t("barber.reserva.errores.generico")));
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

  const enterWithCode = async () => {
    setError(null);
    if (code.replace(/\D/g, "").length !== 6) {
      setError(t("barber.reserva.portal.login.invalido"));
      return;
    }
    setBusy(true);
    try {
      const { res, data } = await post("verify", { phone, phoneCountry: phoneIso, code });
      if (!res.ok || !data?.ok) {
        setError(serverError(data, t("barber.reserva.portal.login.invalido")));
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

  const resetWithCode = async () => {
    setError(null);
    if (code.replace(/\D/g, "").length !== 6) {
      setError(t("barber.reserva.portal.login.invalido"));
      return;
    }
    const local = localPasswordError(true);
    if (local) {
      setError(local);
      return;
    }
    setBusy(true);
    try {
      const { res, data } = await post("olvide", { phone, phoneCountry: phoneIso, code, password, confirm });
      if (!res.ok || !data?.ok) {
        setError(serverError(data, t("barber.reserva.portal.login.invalido")));
        if (data?.code === "INVALID") setCode("");
        return;
      }
      window.location.reload();
    } catch {
      setError(t("barber.reserva.errores.sinRed"));
    } finally {
      setBusy(false);
    }
  };

  // ── Contraseña ────────────────────────────────────────────────────────
  const enterWithPassword = async () => {
    setError(null);
    if (!portalLoginPhone(phoneIso, phone)) {
      setError(t("barber.reserva.errores.telefonoInvalido"));
      return;
    }
    if (!password) {
      setError(t("barber.reserva.portalCuenta.login.invalido"));
      return;
    }
    setBusy(true);
    let sentToken = false;
    try {
      const token = await captchaToken();
      if (token === false) return;
      sentToken = !!token;
      const { res, data } = await post("login", { phone, phoneCountry: phoneIso, password, captchaToken: token });
      if (!res.ok || !data?.ok) {
        setError(serverError(data, t("barber.reserva.portalCuenta.login.invalido")));
        setPassword("");
        return;
      }
      window.location.reload();
    } catch {
      setError(t("barber.reserva.errores.sinRed"));
    } finally {
      if (sentToken) captcha.current?.reset();
      setBusy(false);
    }
  };

  const register = async () => {
    setError(null);
    if (!portalLoginPhone(phoneIso, phone)) {
      setError(t("barber.reserva.errores.telefonoInvalido"));
      return;
    }
    if (name.trim().length < 2) {
      setError(t("barber.reserva.portalCuenta.registro.nombreInvalido"));
      return;
    }
    const local = localPasswordError(true);
    if (local) {
      setError(local);
      return;
    }
    setBusy(true);
    let sentToken = false;
    try {
      const token = await captchaToken();
      if (token === false) return;
      sentToken = !!token;
      const { res, data } = await post("registro", {
        phone,
        phoneCountry: phoneIso,
        name,
        password,
        confirm,
        captchaToken: token,
      });
      if (!res.ok || !data?.ok) {
        setError(serverError(data, t("barber.reserva.errores.generico")));
        return;
      }
      window.location.reload();
    } catch {
      setError(t("barber.reserva.errores.sinRed"));
    } finally {
      if (sentToken) captcha.current?.reset();
      setBusy(false);
    }
  };

  // ── Piezas ────────────────────────────────────────────────────────────
  const phoneField = (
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
  );

  const passwordField = (id: string, label: string, value: string, onChange: (v: string) => void, autoComplete: string, toggle = false) => (
    <div className="dcb-field">
      <label className="dcb-label" htmlFor={id}>
        {label}
      </label>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          id={id}
          className="dcb-input"
          type={showPassword ? "text" : "password"}
          autoComplete={autoComplete}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          style={{ flex: "1 1 auto", minWidth: 0 }}
          required
        />
        {toggle ? (
          <button
            type="button"
            className="dcb-link"
            onClick={() => setShowPassword((v) => !v)}
            aria-pressed={showPassword}
            aria-controls={id}
          >
            {showPassword ? t("barber.reserva.portalCuenta.login.ocultar") : t("barber.reserva.portalCuenta.login.mostrar")}
          </button>
        ) : null}
      </div>
    </div>
  );

  const spin = (label: string) => (
    <>
      <span className="dcb-spin" aria-hidden="true" />
      {label}
    </>
  );

  const codeInput = (
    <label className="dcb-field">
      <span className="dcb-sr">{t("barber.reserva.portal.login.codigo")}</span>
      <input
        ref={codeRef}
        className="dcb-input dcb-code"
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        enterKeyHint={mode === "forgot" ? "next" : "go"}
        maxLength={6}
        placeholder="······"
        aria-label={t("barber.reserva.portal.login.codigo")}
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
        required
      />
    </label>
  );

  const links = (items: ({ key: string; label: string; onClick: () => void } | null)[]) => {
    const shown = items.filter((x): x is { key: string; label: string; onClick: () => void } => x !== null);
    if (shown.length === 0) return null;
    return (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 8, marginTop: 10 }}>
        {shown.map((l) => (
          <button key={l.key} type="button" className="dcb-link" onClick={l.onClick} disabled={busy} data-portal-link={l.key}>
            {l.label}
          </button>
        ))}
      </div>
    );
  };

  // ── Título y subtítulo por modo ───────────────────────────────────────
  const title =
    mode === "password"
      ? t("barber.reserva.portalCuenta.login.title")
      : mode === "register"
        ? t("barber.reserva.portalCuenta.registro.title")
        : mode === "forgot"
          ? phase === "phone"
            ? t("barber.reserva.portalCuenta.olvide.title")
            : t("barber.reserva.portalCuenta.olvide.codigoTitle")
          : phase === "phone"
            ? t("barber.reserva.portal.login.title")
            : t("barber.reserva.portal.login.codigoTitle");
  const sub =
    mode === "password"
      ? t("barber.reserva.portalCuenta.login.sub")
      : mode === "register"
        ? t("barber.reserva.portalCuenta.registro.sub")
        : mode === "forgot"
          ? !codeEnabled
            ? t("barber.reserva.portalCuenta.olvide.sinCodigo")
            : phase === "phone"
            ? t("barber.reserva.portalCuenta.olvide.sub")
            : t("barber.reserva.portalCuenta.olvide.codigoSub", { min: codeTtlMin })
          : phase === "phone"
            ? // «Sin contraseñas» ya no es verdad cuando las hay.
              passwordEnabled
              ? t("barber.reserva.portalCuenta.login.codigoSub")
              : t("barber.reserva.portal.login.sub")
            : t("barber.reserva.portal.login.codigoSub", { min: codeTtlMin });

  return (
    <section className="dcb-card" style={{ marginTop: 18 }} data-portal-modo={mode}>
      <h1 className="dcb-title" style={{ marginTop: 0 }}>
        {title}
      </h1>
      <p className="dcb-sub">{sub}</p>

      {error ? (
        <p className="dcb-alert dcb-alert--error" role="alert">
          {error}
        </p>
      ) : null}
      {notice && phase === "code" ? <p className="dcb-alert dcb-alert--info">{notice}</p> : null}

      {mode === "password" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void enterWithPassword();
          }}
        >
          {phoneField}
          {passwordField(
            "dcb-portal-contrasena",
            t("barber.reserva.portalCuenta.login.password"),
            password,
            setPassword,
            "current-password",
            true,
          )}
          <button type="submit" className="dcb-btn dcb-btn--primary" disabled={busy}>
            {busy ? spin(t("barber.reserva.portalCuenta.login.entrando")) : (
              <>
                <KeyRound size={16} />
                {t("barber.reserva.portalCuenta.login.entrar")}
              </>
            )}
          </button>
          {links([
            { key: "olvide", label: t("barber.reserva.portalCuenta.login.olvide"), onClick: () => go("forgot") },
            { key: "crear", label: t("barber.reserva.portalCuenta.login.crear"), onClick: () => go("register") },
            codeEnabled ? { key: "codigo", label: t("barber.reserva.portalCuenta.login.conCodigo"), onClick: () => go("code") } : null,
          ])}
        </form>
      ) : mode === "register" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void register();
          }}
        >
          {phoneField}
          <div className="dcb-field">
            <label className="dcb-label" htmlFor="dcb-portal-nombre">
              {t("barber.reserva.portalCuenta.registro.nombre")}
            </label>
            <input
              id="dcb-portal-nombre"
              className="dcb-input"
              type="text"
              autoComplete="name"
              maxLength={80}
              placeholder={t("barber.reserva.portalCuenta.registro.nombrePlaceholder")}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          {passwordField(
            "dcb-portal-contrasena-nueva",
            t("barber.reserva.portalCuenta.registro.password", { min: passwordMin }),
            password,
            setPassword,
            "new-password",
            true,
          )}
          {passwordField(
            "dcb-portal-contrasena-confirmar",
            t("barber.reserva.portalCuenta.registro.confirm"),
            confirm,
            setConfirm,
            "new-password",
          )}
          <button type="submit" className="dcb-btn dcb-btn--primary" disabled={busy}>
            {busy ? spin(t("barber.reserva.portalCuenta.registro.creando")) : (
              <>
                <UserPlus size={16} />
                {t("barber.reserva.portalCuenta.registro.crear")}
              </>
            )}
          </button>
          {links([{ key: "entrar", label: t("barber.reserva.portalCuenta.registro.yaTengo"), onClick: () => go("password") }])}
        </form>
      ) : mode === "forgot" && !codeEnabled ? (
        // El código no le llegaría: no se promete (ws6-t2, 1-dic).
        <div data-portal-sin-codigo="si">
          {shop.phone ? (
            <p className="dcb-sub">
              <a href={`tel:${shop.phone.replace(/[^\d+]/g, "")}`}>{shop.phone}</a>
            </p>
          ) : null}
          {links([{ key: "contrasena", label: t("barber.reserva.portalCuenta.olvide.volver"), onClick: () => go("password") }])}
        </div>
      ) : phase === "phone" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void askCode();
          }}
        >
          {phoneField}
          <button type="submit" className="dcb-btn dcb-btn--primary" disabled={busy}>
            {busy ? spin(t("barber.reserva.portal.login.enviando")) : (
              <>
                <MessageCircle size={16} />
                {mode === "forgot" ? t("barber.reserva.portalCuenta.olvide.pedir") : t("barber.reserva.portal.login.pedirCodigo")}
              </>
            )}
          </button>
          {mode === "forgot" ? (
            <p className="dcb-sub" style={{ marginTop: 10 }}>
              {t("barber.reserva.portalCuenta.olvide.noLlega")}
            </p>
          ) : null}
          {passwordEnabled
            ? links([{ key: "contrasena", label: mode === "forgot" ? t("barber.reserva.portalCuenta.olvide.volver") : t("barber.reserva.portalCuenta.login.conContrasena"), onClick: () => go("password") }])
            : null}
        </form>
      ) : mode === "forgot" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void resetWithCode();
          }}
        >
          {codeInput}
          {passwordField(
            "dcb-portal-contrasena-nueva",
            t("barber.reserva.portalCuenta.cambiar.nueva", { min: passwordMin }),
            password,
            setPassword,
            "new-password",
            true,
          )}
          {passwordField(
            "dcb-portal-contrasena-confirmar",
            t("barber.reserva.portalCuenta.cambiar.confirm"),
            confirm,
            setConfirm,
            "new-password",
          )}
          <button type="submit" className="dcb-btn dcb-btn--primary" disabled={busy}>
            {busy ? spin(t("barber.reserva.portalCuenta.olvide.guardando")) : t("barber.reserva.portalCuenta.olvide.guardar")}
          </button>
          <p className="dcb-sub" style={{ marginTop: 10 }}>
            {t("barber.reserva.portalCuenta.olvide.noLlega")}
          </p>
          <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6 }}>
            <button type="button" className="dcb-link" onClick={() => void askCode(true)} disabled={busy}>
              {t("barber.reserva.portal.login.reenviar")}
            </button>
            <button type="button" className="dcb-link" onClick={() => go("password")}>
              {t("barber.reserva.portalCuenta.olvide.volver")}
            </button>
          </div>
        </form>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void enterWithCode();
          }}
        >
          {codeInput}
          <button type="submit" className="dcb-btn dcb-btn--primary" disabled={busy}>
            {busy ? spin(t("barber.reserva.portal.login.entrando")) : t("barber.reserva.portal.login.entrar")}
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

      {/* Fuera de los formularios: sigue vivo para el «reenviar» y entre modos. */}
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
