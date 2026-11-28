"use client";

import { useState } from "react";
import { CheckCircle2, Info } from "lucide-react";
import type { TFunction } from "@/i18n/t";
import type { AvisoDeCorreo } from "@/lib/barber/correo-confirmacion-core";

/**
 * «Confirma tu correo» en Suscripción (revisión r1 de seguridad, m4).
 *
 *   · confirmado → aviso verde: ya puede elegir plan.
 *   · pendiente  → aviso informativo con SU correo y «Mandar otra liga» (y,
 *     si volvió con una liga vencida o ya usada, se le dice).
 *
 * Es un paso que falta, no una falla: sin rojo ni botones de soporte.
 */
export function AvisoCorreo({ aviso, t }: { aviso: NonNullable<AvisoDeCorreo>; t: TFunction }) {
  const [estado, setEstado] = useState<"" | "mandando" | "mandada" | "espera" | "sinRed">("");

  if (aviso.estado === "confirmado") {
    return (
      <div className="dcbb-alert dcbb-alert--ok" role="status" aria-live="polite">
        <CheckCircle2 size={18} className="dcbb-alert__icon" aria-hidden />
        <p className="dcbb-alert__body" style={{ color: "var(--text-1)" }}>
          {t("barber.suscripcion.correo.confirmado")}
        </p>
      </div>
    );
  }

  const mandar = async () => {
    setEstado("mandando");
    try {
      const res = await fetch("/api/barber/auth/confirmar-correo", { method: "POST" });
      const data = (await res.json().catch(() => null)) as { sent?: boolean; pending?: boolean } | null;
      if (data?.pending === false) {
        // Ya estaba confirmado (otra pestaña, otro dispositivo): la página lo dirá al recargar.
        window.location.reload();
        return;
      }
      setEstado(data?.sent ? "mandada" : "espera");
    } catch {
      setEstado("sinRed");
    }
  };

  const nota =
    estado === "mandada"
      ? t("barber.suscripcion.correo.reenviada", { email: aviso.email })
      : estado === "espera"
        ? t("barber.suscripcion.correo.espera")
        : estado === "sinRed"
          ? t("barber.suscripcion.correo.sinRed")
          : null;

  return (
    <div className="dcbb-alert" role="status" aria-live="polite">
      <Info size={18} className="dcbb-alert__icon" aria-hidden />
      <div style={{ minWidth: 0, flex: 1 }}>
        {aviso.ligaVencida && (
          <p className="dcbb-alert__body" style={{ color: "var(--text-1)" }}>
            {t("barber.suscripcion.correo.ligaVencida")}
          </p>
        )}
        <p className="dcbb-alert__body" style={{ color: "var(--text-1)" }}>
          {t("barber.suscripcion.correo.pendiente", { email: aviso.email })}
        </p>
        {nota && (
          <p className="dcbb-alert__body" style={{ color: "var(--text-1)" }}>
            {nota}
          </p>
        )}
        <div className="dcbb-alert__actions">
          <button type="button" className="dcbb-btn" onClick={mandar} disabled={estado === "mandando"}>
            {estado === "mandando" ? t("barber.suscripcion.correo.reenviando") : t("barber.suscripcion.correo.reenviar")}
          </button>
        </div>
      </div>
    </div>
  );
}
