"use client";

import { useState, useTransition, type ComponentType } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { PlusCircle } from "lucide-react";
import toast from "react-hot-toast";
import type { Dictionary } from "@/i18n/t";
import type { ClientChargeBridge } from "@/components/barber/clients/client-charge-bridge";
import { RefreshButton } from "./refresh-button";

/** Lo que necesita el ticket de Caja para abrirse desde Inicio (null = no puede cobrar). */
export interface InicioCobro {
  cajaDict: Dictionary;
  starsDict: Dictionary;
  cobrosDict: Dictionary;
  locale: string;
  timezone: string;
}

/**
 * «Cobrar» + «Actualizar» del encabezado de Inicio. Cobrar abre AHÍ MISMO el
 * ticket de Caja → «Cobrar» (el mismo puente que usan Caja y la ficha, sin
 * cliente puesto), y al cobrar Inicio se refresca.
 *
 * El ticket se carga al pulsar: Inicio no pesa más para quien no cobra.
 */
export function InicioAcciones({
  cobro,
  labels,
}: {
  cobro: InicioCobro | null;
  labels: { charge: string; opening: string; chargeError: string; refresh: string; refreshing: string };
}) {
  const router = useRouter();
  const [refreshing, start] = useTransition();
  const refresh = () => start(() => router.refresh());
  const [Bridge, setBridge] = useState<ComponentType<Parameters<typeof ClientChargeBridge>[0]> | null>(null);
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(false);

  async function abrir() {
    if (opening) return;
    if (Bridge) {
      setOpen(true);
      return;
    }
    setOpening(true);
    try {
      const m = await import("@/components/barber/clients/client-charge-bridge");
      setBridge(() => m.ClientChargeBridge);
      setOpen(true);
    } catch {
      // Se perdió la conexión: el botón sigue ahí para reintentar.
      toast.error(labels.chargeError);
    } finally {
      setOpening(false);
    }
  }

  return (
    <>
      {cobro && (
        <button
          type="button"
          className="btn-new btn-new--sm barber-btn-primary bdash-btn-icon"
          onClick={() => void abrir()}
          aria-busy={opening}
          data-accion="cobrar-inicio"
        >
          <PlusCircle size={14} aria-hidden />
          {opening ? labels.opening : labels.charge}
        </button>
      )}
      <RefreshButton label={labels.refresh} busyLabel={labels.refreshing} pending={refreshing} onRefresh={refresh} />
      {/* Hijo directo de #main-content, como los diálogos de las demás
          pantallas: .bdash-page tiene container-type y atraparía el velo. */}
      {cobro && open && Bridge
        ? createPortal(
            <Bridge
              clientId={null}
              clientName=""
              cajaDict={cobro.cajaDict}
              starsDict={cobro.starsDict}
              cobrosDict={cobro.cobrosDict}
              locale={cobro.locale}
              timezone={cobro.timezone}
              onClose={() => setOpen(false)}
              onCharged={refresh}
            />,
            document.getElementById("main-content") ?? document.body,
          )
        : null}
    </>
  );
}
