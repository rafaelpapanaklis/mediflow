"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { Banner, Btn } from "../team/admin-ui";

/**
 * Aviso de plantillas que Meta RECHAZÓ, PAUSÓ o DESACTIVÓ (ws6-t5, 29-nov).
 * Va en Inicio y arriba de la pantalla WhatsApp.
 *
 * Se pinta solo: pide /api/barber/whatsapp/plantillas/avisos, que ya trae los
 * textos en el idioma de la barbería (Inicio no carga el diccionario de
 * WhatsApp) y NO le pregunta a Meta: sale de lo último que se vio. Sin
 * avisos, sin permiso (403) o con cualquier error, no pinta nada.
 *
 * Un aviso por plantilla y estado: quien puede editar la configuración lo
 * cierra, y no vuelve hasta que esa plantilla cambie a otro estado malo.
 */
interface RenderedAlert {
  id: string;
  name: string;
  status: string;
  title: string;
  template: string;
  impact: string;
  action: string;
  reason: string | null;
}

interface Payload {
  alerts: RenderedAlert[];
  canDismiss: boolean;
  labels: { open: string; dismiss: string; reasonLabel: string };
}

export function PlantillasAvisos({
  /** Cambiarlo vuelve a pedir los avisos (p. ej. tras una pasada de alta). */
  refreshKey = 0,
  /** false = no enseñar la liga a la pantalla WhatsApp (ya se está en ella). */
  showLink = true,
}: {
  refreshKey?: number;
  showLink?: boolean;
}) {
  const [data, setData] = useState<Payload | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/barber/whatsapp/plantillas/avisos", { cache: "no-store" });
      if (!res.ok) return setData(null);
      const json = (await res.json()) as Payload;
      setData(Array.isArray(json?.alerts) ? json : null);
    } catch {
      setData(null);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  async function dismiss(id: string) {
    setBusy(id);
    try {
      const res = await fetch("/api/barber/whatsapp/plantillas/avisos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (res.ok) setData((d) => (d ? { ...d, alerts: d.alerts.filter((a) => a.id !== id) } : d));
    } finally {
      setBusy(null);
    }
  }

  if (!data || data.alerts.length === 0) return null;

  return (
    <div data-wa-plantillas-avisos={data.alerts.length} style={{ display: "grid", gap: 10, marginBottom: 16 }}>
      {data.alerts.map((a) => (
        <div key={a.id} data-wa-plantilla-aviso={a.id}>
          <Banner
            tone="danger"
            icon={<AlertTriangle size={16} />}
            title={a.title}
            action={
              data.canDismiss ? (
                <Btn variant="ghost" size="sm" onClick={() => void dismiss(a.id)} disabled={busy === a.id}>
                  {data.labels.dismiss}
                </Btn>
              ) : undefined
            }
          >
            <p style={{ margin: 0 }}>{a.impact}</p>
            {a.reason ? (
              <p style={{ margin: "4px 0 0" }}>
                {data.labels.reasonLabel}: {a.reason}
              </p>
            ) : null}
            <p style={{ margin: "4px 0 0" }}>{a.action}</p>
            {showLink ? (
              <p style={{ margin: "6px 0 0" }}>
                <Link href="/barber/whatsapp" style={{ fontWeight: 600, textDecoration: "underline" }}>
                  {data.labels.open}
                </Link>
              </p>
            ) : null}
          </Banner>
        </div>
      ))}
    </div>
  );
}
