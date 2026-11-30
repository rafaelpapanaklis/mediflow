"use client";

import { useMemo, useState } from "react";
import { KeyRound } from "lucide-react";
import { getBarberT } from "@/i18n/dictionaries/barber";
import type { PortalShopDTO } from "@/lib/barber/client-portal";

/* ═══════════════════════════════════════════════════════════════════════
   Poner o cambiar la contraseña de «Mi cuenta» (ws6-t2).

   · temporal: entró con la contraseña que le mandó la barbería. La página no
     le enseña NADA más hasta que ponga la suya (el servidor tampoco: con la
     temporal pendiente, getPortalSession devuelve «sin sesión»). No se le
     pide la actual: acaba de entrar con ella.
   · voluntario: desde su portal, «Cambiar mi contraseña». Se pide la actual
     si ya tenía una (quien entró con código y nunca puso una, no la tiene).
   ═══════════════════════════════════════════════════════════════════════ */

export function PortalCambiarContrasena({
  slug,
  shop,
  mode,
  passwordMin = 8,
  askCurrent = true,
  onCancel,
  onDone,
}: {
  slug: string;
  shop: PortalShopDTO;
  mode: "temporal" | "voluntario";
  passwordMin?: number;
  /** voluntario: ¿pedir la actual? (no si nunca puso contraseña). */
  askCurrent?: boolean;
  onCancel?: () => void;
  onDone?: () => void;
}) {
  const t = useMemo(() => getBarberT(shop.locale), [shop.locale]);
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const withCurrent = mode === "voluntario" && askCurrent;

  const save = async () => {
    setError(null);
    if (Array.from(password).length < passwordMin) {
      setError(t("barber.reserva.portalCuenta.errores.corta", { min: passwordMin }));
      return;
    }
    if (confirm !== password) {
      setError(t("barber.reserva.portalCuenta.errores.distintas"));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/barber/portal/${slug}/cambiar-contrasena`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, confirm, ...(withCurrent ? { current } : {}) }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        const code = data?.code as string | undefined;
        setError(
          code === "CURRENT"
            ? t("barber.reserva.portalCuenta.errores.actual")
            : code === "SAME"
              ? t("barber.reserva.portalCuenta.errores.igual")
              : code === "SESSION"
                ? t("barber.reserva.portalCuenta.errores.sesion")
                : code === "PASSWORD_SHORT"
                  ? t("barber.reserva.portalCuenta.errores.corta", { min: passwordMin })
                  : code === "PASSWORD_LONG"
                    ? t("barber.reserva.portalCuenta.errores.larga")
                    : code === "PASSWORD_MISMATCH"
                      ? t("barber.reserva.portalCuenta.errores.distintas")
                      : code === "PORTAL_CLOSED"
                        ? t("barber.reserva.portal.login.cerrado")
                        : data?.error ?? t("barber.reserva.errores.generico"),
        );
        if (code === "SESSION") window.setTimeout(() => window.location.reload(), 1500);
        return;
      }
      if (mode === "temporal") {
        // Cookie nueva puesta por el servidor: se recarga y ya entra al portal.
        window.location.reload();
        return;
      }
      setDone(true);
      setCurrent("");
      setPassword("");
      setConfirm("");
      onDone?.();
    } catch {
      setError(t("barber.reserva.errores.sinRed"));
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    try {
      await fetch(`/api/barber/portal/${slug}/session`, { method: "DELETE" });
    } finally {
      window.location.reload();
    }
  };

  const field = (id: string, label: string, value: string, onChange: (v: string) => void, autoComplete: string, toggle = false) => (
    <div className="dcb-field">
      <label className="dcb-label" htmlFor={id}>
        {label}
      </label>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          id={id}
          className="dcb-input"
          type={show ? "text" : "password"}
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
          <button type="button" className="dcb-link" onClick={() => setShow((v) => !v)} aria-pressed={show} aria-controls={id}>
            {show ? t("barber.reserva.portalCuenta.login.ocultar") : t("barber.reserva.portalCuenta.login.mostrar")}
          </button>
        ) : null}
      </div>
    </div>
  );

  return (
    <section className="dcb-card" style={{ marginTop: mode === "temporal" ? 18 : 12 }} data-portal-cambiar={mode}>
      <h1 className="dcb-title" style={{ marginTop: 0 }}>
        {mode === "temporal" ? t("barber.reserva.portalCuenta.cambiar.titleTemporal") : t("barber.reserva.portalCuenta.cambiar.title")}
      </h1>
      {mode === "temporal" ? (
        <p className="dcb-sub">{t("barber.reserva.portalCuenta.cambiar.subTemporal", { shop: shop.name })}</p>
      ) : null}

      {error ? (
        <p className="dcb-alert dcb-alert--error" role="alert">
          {error}
        </p>
      ) : null}
      {done ? (
        <p className="dcb-alert dcb-alert--info" role="status">
          {t("barber.reserva.portalCuenta.cambiar.listo")}
        </p>
      ) : null}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {withCurrent
          ? field("dcb-portal-contrasena-actual", t("barber.reserva.portalCuenta.cambiar.actual"), current, setCurrent, "current-password")
          : null}
        {field(
          "dcb-portal-contrasena-nueva",
          t("barber.reserva.portalCuenta.cambiar.nueva", { min: passwordMin }),
          password,
          setPassword,
          "new-password",
          true,
        )}
        {field("dcb-portal-contrasena-confirmar", t("barber.reserva.portalCuenta.cambiar.confirm"), confirm, setConfirm, "new-password")}
        <button type="submit" className="dcb-btn dcb-btn--primary" disabled={busy}>
          {busy ? (
            <>
              <span className="dcb-spin" aria-hidden="true" />
              {t("barber.reserva.portalCuenta.cambiar.guardando")}
            </>
          ) : (
            <>
              <KeyRound size={16} />
              {t("barber.reserva.portalCuenta.cambiar.guardar")}
            </>
          )}
        </button>
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
          {mode === "temporal" ? (
            <button type="button" className="dcb-link" onClick={() => void logout()} disabled={busy}>
              {t("barber.reserva.portalCuenta.cambiar.salir")}
            </button>
          ) : onCancel ? (
            <button type="button" className="dcb-link" onClick={onCancel} disabled={busy}>
              {t("barber.reserva.portalCuenta.cambiar.cancelar")}
            </button>
          ) : null}
        </div>
      </form>
    </section>
  );
}
