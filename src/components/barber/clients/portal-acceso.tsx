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

   2-dic: antes de apagar nada se revisa si el WhatsApp va a salir (si ya se
   sabe que no, se dice y se puede cancelar); y si Meta la aceptó pero no la
   entregó, o venció, se puede sacar OTRA para copiar.
   ═══════════════════════════════════════════════════════════════════════ */

export interface PortalAccesoEstado {
  disponible: boolean;
  tieneContrasena: boolean;
  debeCambiarla: boolean;
  /** Ya se le mandó una liga y todavía no la usa. */
  ligaPendiente?: boolean;
  /** La que se le mandó ya no sirve (pasaron los 7 días o cambió su teléfono). */
  ligaVencida?: boolean;
  /** Meta la aceptó y después no la entregó: por qué. */
  sinEntregar?: string | null;
  /** Solo con `?revisar=1`: por qué se sabe ya que no va a salir. */
  noSale?: string | null;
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
  motivo?: string | null;
  liga?: string;
}

const MOTIVOS = ["telefono", "sin_whatsapp", "sin_cupo", "plantilla", "no_entregable", "limite_meta", "error"];
const motivoConocido = (m: unknown): string => (MOTIVOS.includes(String(m)) ? String(m) : "error");

type Aviso = { tipo: "sinEntregar" | "vencida" | "pendiente"; motivo?: string };

/** Qué pasó con la liga que se le mandó antes (null = nada que decir). */
export function avisoDeLiga(estado: PortalAccesoEstado | null | undefined): Aviso | null {
  if (!estado) return null;
  if (estado.sinEntregar) return { tipo: "sinEntregar", motivo: estado.sinEntregar };
  if (estado.ligaVencida) return { tipo: "vencida" };
  return estado.ligaPendiente ? { tipo: "pendiente" } : null;
}

export function PortalAccesoModal({
  clientId,
  clientName,
  shopName,
  phoneLabel,
  reset,
  estado,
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
  estado: PortalAccesoEstado | null;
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
  const [aviso] = useState(() => avisoDeLiga(estado));
  // ¿Se sabe ya que el WhatsApp no va a salir? undefined = revisando.
  const [noSale, setNoSale] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    let vivo = true;
    fetch(`/api/barber/clients/${encodeURIComponent(clientId)}/portal-acceso?revisar=1`, {
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    })
      .then(async (res) => (res.ok ? ((await res.json()) as PortalAccesoEstado) : null))
      .catch(() => null)
      // Sin respuesta no se frena: el servidor lo vuelve a revisar al confirmar.
      .then((data) => {
        if (vivo) setNoSale(data?.noSale ?? null);
      });
    return () => {
      vivo = false;
    };
  }, [clientId]);

  const enviar = async (modo: "enviar" | "copiar") => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/barber/clients/${encodeURIComponent(clientId)}/portal-acceso`, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modo }),
      });
      const data = await res.json().catch(() => null);
      if (data?.code === "NO_SALE") {
        // No se tocó nada: se avisa y decide la barbería.
        setNoSale(motivoConocido(data.motivo));
        return;
      }
      if (!res.ok || !data?.ok) {
        const code = typeof data?.code === "string" ? data.code : "";
        const known = ["NOT_READY", "BLOCKED", "RATE", "PORTAL_CLOSED", "PHONE_CHANGED"].includes(code);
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
          : { enviado: false, motivo: modo === "copiar" ? null : motivoConocido(data.motivo), liga: String(data.liga) },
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
            {t("portalAcceso.enviado", { phone: phoneLabel })} {t("portalAcceso.siNoLlega")}
          </p>
        ) : (
          <div data-portal-acceso="manual" style={{ display: "grid", gap: 12 }}>
            {resultado.motivo ? (
              <p className={s.errorText} role="alert">
                {t("portalAcceso.noEnviado", { motivo: t(`portalAcceso.motivos.${resultado.motivo}`) })}
              </p>
            ) : null}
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
  const revisando = noSale === undefined;
  const aMano = !!noSale;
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
            onClick={() => void enviar(aMano ? "copiar" : "enviar")}
            disabled={busy || revisando}
            data-accion="confirmar-acceso"
          >
            {aMano ? <Copy size={14} aria-hidden="true" /> : <KeyRound size={14} aria-hidden="true" />}
            {busy
              ? aMano
                ? t("portalAcceso.sacando")
                : t("portalAcceso.enviando")
              : revisando
                ? t("portalAcceso.revisando")
                : aMano
                  ? modoReset
                    ? t("portalAcceso.confirmarRestablecerCopiar")
                    : t("portalAcceso.confirmarCopiar")
                  : modoReset
                    ? t("portalAcceso.confirmarRestablecer")
                    : aviso
                      ? t("portalAcceso.confirmarOtra")
                      : t("portalAcceso.confirmarCrear")}
          </button>
        </>
      }
    >
      {aviso ? (
        <p className={aviso.tipo === "pendiente" ? s.sectionSub : s.errorText} data-portal-acceso={aviso.tipo}>
          {t(`portalAcceso.aviso.${aviso.tipo}`, {
            motivo: aviso.motivo ? t(`portalAcceso.motivos.${motivoConocido(aviso.motivo)}`) : "",
          })}
        </p>
      ) : null}
      {aMano ? (
        <p className={s.errorText} role="alert" data-portal-acceso="no-sale">
          {t("portalAcceso.noVaASalir", { motivo: t(`portalAcceso.motivos.${motivoConocido(noSale)}`) })}
        </p>
      ) : null}
      <p className={s.sectionSub}>
        {t(`portalAcceso.${modoReset ? "explicaRestablecer" : "explicaCrear"}${aMano ? "Copiar" : ""}`)}
      </p>
      {/* En el cuerpo y no en el pie: tres botones no caben en un celular. */}
      {aviso && !aMano ? (
        <p style={{ margin: 0 }}>
          <button
            type="button"
            className={s.btn}
            onClick={() => void enviar("copiar")}
            disabled={busy || revisando}
            data-accion="liga-nueva-copiar"
          >
            <Copy size={14} aria-hidden="true" />
            {t("portalAcceso.copiarNueva")}
          </button>
        </p>
      ) : null}
      {error ? (
        <p className={s.errorText} role="alert">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}
