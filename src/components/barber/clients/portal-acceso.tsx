"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, KeyRound } from "lucide-react";
import { Field, Modal, clientStyles as s, type BarberT } from "./ui";

/* ═══════════════════════════════════════════════════════════════════════
   «Crear cuenta en Mi cuenta» / «Restablecer contraseña» (ws6-t2, 29-nov).

   Desde la ficha, con el permiso de editar clientes. El servidor genera una
   contraseña TEMPORAL, guarda solo su hash y la manda por WhatsApp. Si el
   WhatsApp no salió, la respuesta trae usuario + temporal + liga UNA sola
   vez: se enseñan aquí con «Copiar» para que la barbería se los mande ella.
   Al cerrar el diálogo se pierden (no viven en ningún otro lado).
   ═══════════════════════════════════════════════════════════════════════ */

export interface PortalAccesoEstado {
  disponible: boolean;
  tieneContrasena: boolean;
  debeCambiarla: boolean;
  bloqueado: boolean;
}

/** Lee si se puede y si ya tiene contraseña. null mientras carga o sin permiso. */
export function usePortalAcceso(clientId: string, enabled: boolean) {
  const [estado, setEstado] = useState<PortalAccesoEstado | null>(null);
  const refresh = useCallback(async () => {
    if (!enabled) return;
    try {
      const res = await fetch(`/api/barber/clients/${encodeURIComponent(clientId)}/portal-acceso`, { cache: "no-store" });
      if (!res.ok) {
        setEstado(null);
        return;
      }
      setEstado((await res.json()) as PortalAccesoEstado);
    } catch {
      setEstado(null);
    }
  }, [clientId, enabled]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return { estado, refresh };
}

interface Credenciales {
  usuario: string;
  contrasena: string;
  liga: string;
}

/**
 * Una sola forma con todo opcional: con `strict: false` TypeScript no estrecha
 * una unión por `enviado`.
 */
interface Resultado {
  enviado: boolean;
  motivo?: string;
  credenciales?: Credenciales;
}

export function PortalAccesoModal({
  clientId,
  clientName,
  shopName,
  phoneLabel,
  reset,
  t,
  onClose,
  onDone,
}: {
  clientId: string;
  clientName: string;
  shopName: string;
  /** El teléfono ya formateado, para «se lo mandamos al …». */
  phoneLabel: string;
  /** true = ya tiene contraseña: «Restablecer». */
  reset: boolean;
  t: BarberT;
  onClose: () => void;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [copiado, setCopiado] = useState<"ok" | "fallo" | null>(null);
  // Fijo desde que se abre: al terminar, la ficha refresca y `reset` cambia.
  const [modoReset] = useState(reset);

  const enviar = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/barber/clients/${encodeURIComponent(clientId)}/portal-acceso`, {
        method: "POST",
        cache: "no-store",
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        const code = typeof data?.code === "string" ? data.code : "";
        const known = ["NOT_READY", "BLOCKED", "RATE", "PORTAL_CLOSED"].includes(code);
        setError(known ? t(`portalAcceso.errores.${code}`) : t("portalAcceso.errores.generico"));
        return;
      }
      if (!data.enviado && !data.credenciales) {
        setError(t("portalAcceso.errores.generico"));
        return;
      }
      setResultado(
        data.enviado
          ? { enviado: true }
          : { enviado: false, motivo: String(data.motivo ?? "error"), credenciales: data.credenciales as Credenciales },
      );
      onDone();
    } catch {
      setError(t("portalAcceso.errores.generico"));
    } finally {
      setBusy(false);
    }
  };

  const mensaje = (c: Credenciales) =>
    t("portalAcceso.mensaje", {
      name: clientName.trim().split(/\s+/)[0] || clientName,
      shop: shopName,
      user: c.usuario,
      password: c.contrasena,
      link: c.liga,
    });

  const copiar = async (c: Credenciales) => {
    try {
      await navigator.clipboard.writeText(mensaje(c));
      setCopiado("ok");
    } catch {
      setCopiado("fallo");
    }
  };

  const title = modoReset
    ? t("portalAcceso.titleRestablecer", { name: clientName })
    : t("portalAcceso.titleCrear", { name: clientName });

  // Con la temporal a la vista, cerrar sin copiarla la pierde para siempre
  // (ya no sirve la de antes): se pregunta. Mientras manda, no se cierra.
  const cerrarConDatos = () => {
    if (copiado === "ok" || window.confirm(t("portalAcceso.confirmarCerrar"))) onClose();
  };

  // ── Paso 2: lo que pasó ───────────────────────────────────────────────
  if (resultado) {
    const conDatos = !resultado.enviado && !!resultado.credenciales;
    return (
      <Modal
        title={title}
        onClose={conDatos ? cerrarConDatos : onClose}
        closeLabel={t("portalAcceso.cerrar")}
        footer={
          <button type="button" className={`${s.btn} barber-btn-primary`} onClick={conDatos ? cerrarConDatos : onClose}>
            {t("portalAcceso.cerrar")}
          </button>
        }
      >
        {resultado.enviado || !resultado.credenciales ? (
          <p className={s.sectionSub} role="status" data-portal-acceso="enviado">
            {t("portalAcceso.enviado", { phone: phoneLabel })}
          </p>
        ) : (
          <div data-portal-acceso="manual" style={{ display: "grid", gap: 12 }}>
            <p className={s.errorText} role="alert">
              {t("portalAcceso.noEnviado", { motivo: t(`portalAcceso.motivos.${resultado.motivo}`) })}
            </p>
            <p className={s.sectionSub}>{t("portalAcceso.mandaTu")}</p>
            <Field label={t("portalAcceso.usuario")} htmlFor="pa-usuario">
              <input id="pa-usuario" className={s.input} readOnly value={resultado.credenciales.usuario} />
            </Field>
            <Field label={t("portalAcceso.contrasena")} htmlFor="pa-contrasena">
              <input
                id="pa-contrasena"
                className={s.input}
                readOnly
                value={resultado.credenciales.contrasena}
                style={{ fontFamily: "var(--font-mono, ui-monospace, monospace)", letterSpacing: "0.08em" }}
              />
            </Field>
            <Field label={t("portalAcceso.liga")} htmlFor="pa-liga">
              <input id="pa-liga" className={s.input} readOnly value={resultado.credenciales.liga} />
            </Field>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <button type="button" className={s.btn} onClick={() => void copiar(resultado.credenciales)} data-accion="copiar-acceso">
                <Copy size={14} aria-hidden="true" />
                {copiado === "ok" ? t("portalAcceso.copiado") : t("portalAcceso.copiar")}
              </button>
              {copiado === "fallo" ? <span className={s.errorText}>{t("portalAcceso.copiarFallo")}</span> : null}
            </div>
          </div>
        )}
      </Modal>
    );
  }

  // ── Paso 1: confirmar ─────────────────────────────────────────────────
  return (
    <Modal
      title={title}
      onClose={busy ? () => {} : onClose}
      closeLabel={t("form.cancel")}
      footer={
        <>
          <button type="button" className={`${s.btn} ${s.btnGhost}`} onClick={onClose} disabled={busy}>
            {t("form.cancel")}
          </button>
          <button
            type="button"
            className={`${s.btn} barber-btn-primary`}
            onClick={() => void enviar()}
            disabled={busy}
            data-accion="confirmar-acceso"
          >
            <KeyRound size={14} aria-hidden="true" />
            {busy
              ? t("portalAcceso.enviando")
              : modoReset
                ? t("portalAcceso.confirmarRestablecer")
                : t("portalAcceso.confirmarCrear")}
          </button>
        </>
      }
    >
      <p className={s.sectionSub}>{modoReset ? t("portalAcceso.explicaRestablecer") : t("portalAcceso.explicaCrear")}</p>
      {error ? (
        <p className={s.errorText} role="alert">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}
