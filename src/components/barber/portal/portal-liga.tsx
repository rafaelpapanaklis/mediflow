"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KeyRound } from "lucide-react";
import { getBarberT } from "@/i18n/dictionaries/barber";
import type { PortalShopDTO } from "@/lib/barber/client-portal";
import { takePortalLinkToken } from "./portal-liga-token";

/* ═══════════════════════════════════════════════════════════════════════
   La liga de un solo uso (ws6-t2, 1-dic): el cliente la abre desde el
   WhatsApp de su barbería, pone su contraseña y queda dentro.

   El token vive SOLO en la memoria de esta pantalla. Al abrir se comprueba
   sin gastarlo; se gasta al guardar la contraseña. Si se recarga la página ya
   no está: hay que volver a tocar la liga del mensaje.
   ═══════════════════════════════════════════════════════════════════════ */

type Estado = "revisando" | "lista" | "muerta" | "sinRed" | "espera" | "cerrado" | "entrando";

export function PortalLiga({ slug, shop, passwordMin = 8 }: { slug: string; shop: PortalShopDTO; passwordMin?: number }) {
  const t = useMemo(() => getBarberT(shop.locale), [shop.locale]);
  const L = "barber.reserva.portalCuenta.liga.";
  const token = useRef("");
  const [estado, setEstado] = useState<Estado>("revisando");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const post = useCallback(
    async (body: Record<string, unknown>) => {
      const res = await fetch(`/api/barber/portal/${slug}/liga`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify(body),
      });
      return { res, data: await res.json().catch(() => null) };
    },
    [slug],
  );

  const revisar = useCallback(async () => {
    setError(null);
    if (!token.current) {
      setEstado("muerta");
      return;
    }
    setEstado("revisando");
    const pedido = token.current;
    try {
      const { res, data } = await post({ token: pedido });
      // Se tocó otra liga mientras tanto: manda la última.
      if (pedido !== token.current) return;
      if (res.ok && data?.ok) {
        setName(typeof data.name === "string" ? data.name : "");
        setEstado("lista");
      } else if (res.status === 410) {
        setEstado("muerta");
      } else if (res.status === 429) {
        setEstado("espera");
      } else if (res.status === 404 || res.status === 503) {
        setEstado("cerrado");
      } else {
        setEstado("sinRed");
      }
    } catch {
      if (pedido === token.current) setEstado("sinRed");
    }
  }, [post]);

  useEffect(() => {
    const tomar = () => {
      const nuevo = takePortalLinkToken();
      // Sin token nuevo se conserva el que ya se tenía (el efecto corre dos
      // veces en desarrollo, y el primero ya lo tomó).
      if (nuevo) token.current = nuevo;
      void revisar();
    };
    tomar();
    const alCambiar = () => {
      if (window.location.hash.length > 1) tomar();
    };
    window.addEventListener("hashchange", alCambiar);
    return () => window.removeEventListener("hashchange", alCambiar);
  }, [revisar]);

  const guardar = async () => {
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
      const { res, data } = await post({ token: token.current, password, confirm });
      if (res.ok && data?.ok) {
        setEstado("entrando");
        // Cookie nueva puesta por el servidor. `replace`: «atrás» no vuelve a
        // una liga ya gastada.
        window.location.replace(`/b/${slug}/mi-cuenta`);
        return;
      }
      if (res.status === 410) {
        setEstado("muerta");
        return;
      }
      const code = data?.code as string | undefined;
      setError(
        res.status === 429
          ? t(`${L}esperaGuardar`)
          : code === "PASSWORD_SHORT"
          ? t("barber.reserva.portalCuenta.errores.corta", { min: passwordMin })
          : code === "PASSWORD_LONG"
            ? t("barber.reserva.portalCuenta.errores.larga")
            : code === "PASSWORD_MISMATCH"
              ? t("barber.reserva.portalCuenta.errores.distintas")
              : code === "PORTAL_CLOSED"
                ? t("barber.reserva.portal.login.cerrado")
                : t("barber.reserva.errores.generico"),
      );
    } catch {
      setError(t("barber.reserva.errores.sinRed"));
    } finally {
      setBusy(false);
    }
  };

  const campo = (id: string, label: string, value: string, onChange: (v: string) => void, toggle = false) => (
    <div className="dcb-field">
      <label className="dcb-label" htmlFor={id}>
        {label}
      </label>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          id={id}
          className="dcb-input"
          type={show ? "text" : "password"}
          autoComplete="new-password"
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

  if (estado === "muerta" || estado === "cerrado" || estado === "sinRed" || estado === "espera") {
    return (
      <section className="dcb-card" style={{ marginTop: 18 }} data-portal-liga={estado}>
        <h1 className="dcb-title" style={{ marginTop: 0 }}>
          {t(estado === "muerta" ? `${L}muertaTitle` : estado === "cerrado" ? `${L}cerradoTitle` : estado === "espera" ? `${L}esperaTitle` : `${L}sinRedTitle`)}
        </h1>
        <p className="dcb-sub">
          {estado === "muerta"
            ? t(`${L}muertaSub`, { shop: shop.name })
            : estado === "cerrado"
              ? t("barber.reserva.portal.login.cerrado")
              : t(estado === "espera" ? `${L}esperaSub` : "barber.reserva.errores.sinRed")}
        </p>
        {estado !== "sinRed" && estado !== "espera" && shop.phone ? (
          <p className="dcb-sub">
            <a href={`tel:${shop.phone.replace(/[^\d+]/g, "")}`}>{shop.phone}</a>
          </p>
        ) : null}
        {estado === "sinRed" || estado === "espera" ? (
          <button type="button" className="dcb-btn dcb-btn--primary" onClick={() => void revisar()}>
            {t(`${L}reintentar`)}
          </button>
        ) : (
          <a className="dcb-btn dcb-btn--primary" href={`/b/${slug}/mi-cuenta`}>
            {t(`${L}irAMiCuenta`)}
          </a>
        )}
      </section>
    );
  }

  if (estado !== "lista") {
    return (
      <section className="dcb-card" style={{ marginTop: 18 }} data-portal-liga={estado} aria-busy="true">
        <p className="dcb-sub" role="status" style={{ margin: 0 }}>
          <span className="dcb-spin" aria-hidden="true" /> {t(estado === "entrando" ? `${L}entrando` : `${L}revisando`)}
        </p>
      </section>
    );
  }

  return (
    <section className="dcb-card" style={{ marginTop: 18 }} data-portal-liga="lista">
      <h1 className="dcb-title" style={{ marginTop: 0 }}>
        {t(`${L}title`, { name })}
      </h1>
      <p className="dcb-sub">{t(`${L}sub`, { shop: shop.name })}</p>
      {error ? (
        <p className="dcb-alert dcb-alert--error" role="alert">
          {error}
        </p>
      ) : null}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void guardar();
        }}
      >
        {campo("dcb-liga-contrasena", t("barber.reserva.portalCuenta.registro.password", { min: passwordMin }), password, setPassword, true)}
        {campo("dcb-liga-confirmar", t("barber.reserva.portalCuenta.registro.confirm"), confirm, setConfirm)}
        <button type="submit" className="dcb-btn dcb-btn--primary" disabled={busy}>
          {busy ? (
            <>
              <span className="dcb-spin" aria-hidden="true" />
              {t("barber.reserva.portalCuenta.olvide.guardando")}
            </>
          ) : (
            <>
              <KeyRound size={16} />
              {t("barber.reserva.portalCuenta.olvide.guardar")}
            </>
          )}
        </button>
      </form>
    </section>
  );
}
