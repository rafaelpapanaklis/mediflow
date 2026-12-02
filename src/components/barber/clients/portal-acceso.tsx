"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, KeyRound } from "lucide-react";
import { Field, Modal, clientStyles as s, type BarberT } from "./ui";

/* ═══════════════════════════════════════════════════════════════════════
   «Crear cuenta en Mi cuenta» / «Restablecer contraseña» (ws6-t2, 29-nov).

   Desde la ficha, con el permiso de editar clientes. El servidor emite una
   LIGA de un solo uso (7 días) para que el cliente ponga su contraseña, guarda
   solo el hash de su secreto y la manda por WhatsApp (1-dic: Meta no deja
   mandar una clave). Si el WhatsApp no salió, la respuesta trae la liga UNA
   sola vez: se enseña aquí con «Copiar» para que la barbería se la mande
   ella. Al cerrar el diálogo se pierde (no vive en ningún otro lado).
   ═══════════════════════════════════════════════════════════════════════ */

export interface PortalAccesoEstado {
  disponible: boolean;
  tieneContrasena: boolean;
  debeCambiarla: boolean;
  /** Ya se le mandó una liga y todavía no la usa. */
  ligaPendiente?: boolean;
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

/**
 * Una sola forma con todo opcional: con `strict: false` TypeScript no estrecha
 * una unión por `enviado`.
 */
interface Resultado {
  enviado: boolean;
  motivo?: string;
  liga?: string;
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
  const [copiado, setCopiado] = useState<"liga" | "mensaje" | "fallo" | null>(null);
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
      if (!data.enviado && typeof data.liga !== "string") {
        setError(t("portalAcceso.errores.generico"));
        return;
      }
      setResultado(
        data.enviado
          ? { enviado: true }
          : { enviado: false, motivo: String(data.motivo ?? "error"), liga: String(data.liga) },
      );
      onDone();
    } catch {
      setError(t("portalAcceso.errores.generico"));
    } finally {
      setBusy(false);
    }
  };

  const mensaje = (liga: string) =>
    t("portalAcceso.mensaje", {
      name: clientName.trim().split(/\s+/)[0] || clientName,
      shop: shopName,
      link: liga,
    });

  const copiar = async (que: "liga" | "mensaje", liga: string) => {
    try {
      await navigator.clipboard.writeText(que === "liga" ? liga : mensaje(liga));
      setCopiado(que);
    } catch {
      setCopiado("fallo");
    }
  };

  const title = modoReset
    ? t("portalAcceso.titleRestablecer", { name: clientName })
    : t("portalAcceso.titleCrear", { name: clientName });

  // Con la liga a la vista, cerrar sin copiarla la pierde para siempre (y la
  // contraseña de antes ya no sirve): se pregunta. Mientras manda, no se cierra.
  const cerrarConDatos = () => {
    if (copiado === "liga" || copiado === "mensaje" || window.confirm(t("portalAcceso.confirmarCerrar"))) onClose();
  };

  // ── Paso 2: lo que pasó ───────────────────────────────────────────────
  if (resultado) {
    const conDatos = !resultado.enviado && !!resultado.liga;
    const liga = resultado.liga ?? "";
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
        {!conDatos ? (
          <p className={s.sectionSub} role="status" data-portal-acceso="enviado">
            {t("portalAcceso.enviado", { phone: phoneLabel })}
          </p>
        ) : (
          <div data-portal-acceso="manual" style={{ display: "grid", gap: 12 }}>
            <p className={s.errorText} role="alert">
              {t("portalAcceso.noEnviado", { motivo: t(`portalAcceso.motivos.${resultado.motivo}`) })}
            </p>
            <p className={s.sectionSub}>{t("portalAcceso.mandaTu")}</p>
            <Field label={t("portalAcceso.liga")} htmlFor="pa-liga">
              <input id="pa-liga" className={s.input} readOnly value={liga} onFocus={(e) => e.currentTarget.select()} />
            </Field>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <button type="button" className={s.btn} onClick={() => void copiar("liga", liga)} data-accion="copiar-liga">
                <Copy size={14} aria-hidden="true" />
                {copiado === "liga" ? t("portalAcceso.copiado") : t("portalAcceso.copiarLiga")}
              </button>
              <button type="button" className={`${s.btn} ${s.btnGhost}`} onClick={() => void copiar("mensaje", liga)} data-accion="copiar-acceso">
                {copiado === "mensaje" ? t("portalAcceso.copiado") : t("portalAcceso.copiar")}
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
