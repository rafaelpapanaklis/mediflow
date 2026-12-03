"use client";

import { useCallback, useEffect, useRef, useState, useTransition, type ComponentType } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { PlusCircle } from "lucide-react";
import toast from "react-hot-toast";
import type { Dictionary } from "@/i18n/t";
import { makeBarberT } from "@/lib/barber/i18n";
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

const ticketHost = () => document.getElementById("main-content") ?? document.body;

const RETRY_MS = 5000;
const RETRIES = 24; // 2 minutos

/**
 * Refresca cuando el servidor contesta. Con la red caída, router.refresh() de
 * Next acaba en una recarga del navegador: página en blanco y el ticket a
 * medias perdido. Por eso primero se comprueba, y si no hay red se reintenta.
 */
function useRefreshWhenOnline(refresh: () => void): () => void {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const run = useRef(0);
  const stop = useCallback(() => {
    run.current += 1;
    if (timer.current) clearTimeout(timer.current);
  }, []);
  useEffect(() => stop, [stop]);
  return useCallback(() => {
    stop();
    const mine = run.current;
    const probar = async (quedan: number) => {
      const hay = await fetch("/icon.png", { method: "HEAD", cache: "no-store" }).then(() => true, () => false);
      if (run.current !== mine) return;
      if (hay) refresh();
      else if (quedan > 0) timer.current = setTimeout(() => void probar(quedan - 1), RETRY_MS);
    };
    void probar(RETRIES);
  }, [refresh, stop]);
}

/**
 * «Cobrar» + «Actualizar» del encabezado de Inicio. Cobrar abre AHÍ MISMO el
 * ticket de Caja → «Cobrar» (el mismo puente que usan Caja y la ficha, sin
 * cliente puesto), y al cobrar Inicio se refresca.
 *
 * El ticket se carga al pulsar: Inicio no pesa más para quien no cobra.
 *
 * Si la ventana se cierra mientras cobra, el cobro sigue: al confirmarse se
 * avisa con un toast. Al cerrar, y tras un error (el servidor pudo guardar
 * aunque se cayera la red), Inicio también se refresca.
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
  const refresh = useCallback(() => start(() => router.refresh()), [router]);
  const refreshWhenOnline = useRefreshWhenOnline(refresh);
  const [Bridge, setBridge] = useState<ComponentType<Parameters<typeof ClientChargeBridge>[0]> | null>(null);
  // Número de la ventana abierta (0 = cerrada): un cobro de una ventana que ya
  // se cerró no se confunde con el de la que se abrió después.
  const [open, setOpen] = useState(0);
  const openRef = useRef(0);
  const seq = useRef(0);
  const mostrar = useCallback((n: number) => {
    openRef.current = n;
    setOpen(n);
  }, []);
  useEffect(() => () => void (openRef.current = 0), []);
  const [opening, setOpening] = useState(false);

  async function abrir() {
    if (opening) return;
    if (Bridge) {
      mostrar(++seq.current);
      return;
    }
    setOpening(true);
    try {
      const m = await import("@/components/barber/clients/client-charge-bridge");
      setBridge(() => m.ClientChargeBridge);
      mostrar(++seq.current);
    } catch {
      // Se perdió la conexión: el botón sigue ahí para reintentar.
      toast.error(labels.chargeError);
    } finally {
      setOpening(false);
    }
  }

  function cerrar() {
    mostrar(0);
    refreshWhenOnline();
  }

  function cobrado(n: number) {
    if (openRef.current !== n && cobro) toast.success(makeBarberT(cobro.cajaDict)("ticket.success"));
    refresh();
  }

  // El ticket enseña su error dentro del diálogo y no avisa a nadie más.
  useEffect(() => {
    if (!open) return;
    const host = ticketHost();
    let hubo = false;
    const mirar = new MutationObserver(() => {
      const hay = host.querySelector('[role="dialog"] .bcaja-alert--danger') !== null;
      if (hay && !hubo) refreshWhenOnline();
      hubo = hay;
    });
    mirar.observe(host, { childList: true, subtree: true });
    return () => mirar.disconnect();
  }, [open, refreshWhenOnline]);

  return (
    <>
      {cobro && (
        <button
          type="button"
          className="btn-new btn-new--sm barber-btn-primary bdash-btn-icon bdash-cobrar"
          onClick={() => void abrir()}
          aria-busy={opening}
          title={labels.charge}
          data-accion="cobrar-inicio"
        >
          <PlusCircle size={14} aria-hidden />
          <span className="bdash-cobrar__txt">{opening ? labels.opening : labels.charge}</span>
        </button>
      )}
      <RefreshButton label={labels.refresh} busyLabel={labels.refreshing} pending={refreshing} onRefresh={refresh} />
      {/* Hijo directo de #main-content, como los diálogos de las demás
          pantallas: .bdash-page tiene container-type y atraparía el velo. */}
      {cobro && open && Bridge
        ? createPortal(
            <Bridge
              key={open}
              clientId={null}
              clientName=""
              cajaDict={cobro.cajaDict}
              starsDict={cobro.starsDict}
              cobrosDict={cobro.cobrosDict}
              locale={cobro.locale}
              timezone={cobro.timezone}
              onClose={cerrar}
              onCharged={() => cobrado(open)}
            />,
            ticketHost(),
          )
        : null}
    </>
  );
}
