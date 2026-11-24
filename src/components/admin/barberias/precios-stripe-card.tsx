"use client";

// /admin/barberias — «Preparar precios en Stripe» (ws6-t2, 23-nov-2026).
//
// Un botón que deja en Stripe el precio vigente de los 3 planes barber
// (mensual, y anual si la fila de barber_plan_configs trae priceYearly) sin
// esperar a la primera compra, y enseña por plan: id del precio, monto,
// moneda y si está activo. Idempotente: pulsarlo dos veces no duplica nada
// (POST /api/admin/barberias/precios-stripe → ensureBarberStripePrice).
// También enseña si la tasa de IVA está lista: sin ella no se cobra ningún plan.
import { useState } from "react";
import toast from "react-hot-toast";
import { Tag } from "lucide-react";
import { CardNew } from "@/components/ui/design-system/card-new";
import { BadgeNew } from "@/components/ui/design-system/badge-new";
import { ButtonNew } from "@/components/ui/design-system/button-new";
import type { BarberPrecioPreparado, BarberTasaIvaEstado } from "@/lib/barber/billing";

interface Respuesta {
  precios: BarberPrecioPreparado[];
  iva: BarberTasaIvaEstado;
}

function monto(cents: number | null, currency: string | null): string {
  if (cents === null) return "—";
  const pesos = Math.floor(Math.abs(cents) / 100).toLocaleString("es-MX");
  const cent = String(Math.abs(cents) % 100).padStart(2, "0");
  return `${cents < 0 ? "-" : ""}$${pesos}.${cent} ${currency ?? ""}`.trim();
}

export function PreciosStripeCard() {
  const [busy, setBusy] = useState(false);
  const [datos, setDatos] = useState<Respuesta | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function preparar() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/barberias/precios-stripe", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = typeof data?.error === "string" ? data.error : `Error ${res.status}`;
        setError(msg);
        toast.error(msg);
        return;
      }
      setDatos(data as Respuesta);
      const fallas = (data as Respuesta).precios.filter((p) => !p.ok).length;
      if (fallas > 0) toast.error(`${fallas} precio(s) no se pudieron preparar`);
      else toast.success("Precios listos en Stripe");
    } catch {
      setError("No hubo respuesta del servidor.");
      toast.error("No hubo respuesta del servidor.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dcba-section">
      <CardNew>
        <div className="dcba-cardtitle" style={{ justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Tag size={14} />
            Precios de los planes en Stripe
          </span>
          <ButtonNew size="sm" variant="secondary" onClick={preparar} disabled={busy}>
            {busy ? "Preparando…" : "Preparar precios en Stripe"}
          </ButtonNew>
        </div>
        <p className="dcba-note" style={{ marginTop: 4 }}>
          Crea (o reutiliza) el precio de cada plan con el monto de barber_plan_configs, sin esperar a la primera
          compra. Puedes pulsarlo las veces que quieras: no duplica precios. Los montos son SIN IVA; el 16 % lo
          suma la tasa de IVA en cada cobro.
        </p>

        {error && (
          <p className="dcba-note" style={{ color: "var(--danger, #b91c1c)", marginTop: 8 }}>
            {error}
          </p>
        )}

        {datos && (
          <>
            <div style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span className="dcba-note">IVA:</span>
              {datos.iva.listo ? (
                <BadgeNew tone="success">
                  {datos.iva.modo === "automatico"
                    ? "Stripe Tax (automático)"
                    : `Tasa ${datos.iva.taxRateId} · ${datos.iva.percentage} % exclusiva`}
                </BadgeNew>
              ) : (
                <BadgeNew tone="danger">No listo</BadgeNew>
              )}
              {datos.iva.aviso && <span className="dcba-note">{datos.iva.aviso}</span>}
            </div>
            <div className="dcba-tablewrap" style={{ marginTop: 10 }}>
              <table className="table-new">
                <thead>
                  <tr>
                    <th>Plan</th>
                    <th>Ciclo</th>
                    <th>Id del precio</th>
                    <th>Monto</th>
                    <th>Moneda</th>
                    <th>Activo</th>
                  </tr>
                </thead>
                <tbody>
                  {datos.precios.map((p) => (
                    <tr key={`${p.planId}-${p.interval}`}>
                      <td>{p.planName}</td>
                      <td>{p.interval === "year" ? "Anual" : "Mensual"}</td>
                      {p.ok ? (
                        <>
                          <td>
                            <code>{p.priceId}</code>
                            {p.nuevo ? <span className="dcba-note"> · nuevo</span> : null}
                          </td>
                          <td>{monto(p.unitAmountCents, null)}</td>
                          <td>{p.currency ?? "—"}</td>
                          <td>{p.active === null ? "—" : p.active ? "Sí" : "No"}</td>
                        </>
                      ) : (
                        <td colSpan={4} style={{ color: "var(--danger, #b91c1c)" }}>
                          {p.error}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </CardNew>
    </div>
  );
}
