"use client";

// /admin/barberias/[id] — «Saldo IA» de la barbería (ws6-t8, 17-nov-2026).
//
// Lo mismo que la tarjeta «Saldo de IA» de la ficha de clínica del dental
// (clinic-ai-wallet-card.tsx), para el monedero de barber: saldo, regalo,
// recargas y consumo de 30 días; y lo que solo DaleControl hace: confirmar o
// rechazar avisos SPEI, ajustar a mano (± con motivo, tope del dental) y
// suspender o reactivar. Si [id] es una sucursal, se ve el de su matriz (el
// monedero es de la raíz). Los datos los pide a /api/admin/barberias/[id]/saldo-ia.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Wallet } from "lucide-react";
import { CardNew } from "@/components/ui/design-system/card-new";
import { BadgeNew } from "@/components/ui/design-system/badge-new";
import { ButtonNew } from "@/components/ui/design-system/button-new";
import type { SaldoIaPanelDTO, SpeiPendienteDTO } from "@/lib/barber/saldo-ia-panel";
import { shortDate } from "./shared";

type Datos = SaldoIaPanelDTO & { speiPendientes: SpeiPendienteDTO[] };

const VIA: Record<string, string> = {
  STRIPE: "Tarjeta",
  STRIPE_AUTO: "Recarga automática",
  MERCADOPAGO: "Mercado Pago",
  SPEI: "SPEI",
  GIFT: "Regalo de bienvenida",
  ADMIN: "Ajuste de DaleControl",
  USAGE: "Consumo",
};
const ESTADO: Record<string, string> = { PENDING: "En revisión", PAID: "Abonada", FAILED: "Falló", CANCELED: "Rechazada" };
const CONCEPTO: Record<string, string> = { bot_respuesta: "Respuestas con IA", bot_nota_voz: "Notas de voz" };

function pesos(cents: number): string {
  return ((Number(cents) || 0) / 100).toLocaleString("es-MX", { style: "currency", currency: "MXN" });
}

function nuevaClave(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Date.now());
}

export function SaldoIaCard({ barbershopId }: { barbershopId: string }) {
  const [datos, setDatos] = useState<Datos | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [ajuste, setAjuste] = useState("");
  const [nota, setNota] = useState("");
  // Clave de idempotencia del formulario: el doble clic no ajusta dos veces.
  const [clave, setClave] = useState(nuevaClave);
  const url = `/api/admin/barberias/${encodeURIComponent(barbershopId)}/saldo-ia`;

  const cargar = useCallback(async () => {
    try {
      const r = await fetch(url, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error ?? "No se pudo leer el Saldo IA");
      setDatos(j as Datos);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [url]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const accion = async (body: Record<string, unknown>, confirmar?: string) => {
    if (confirmar && !window.confirm(confirmar)) return;
    setOcupado(true);
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new Error(j?.error ?? "No se pudo completar");
      await cargar();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setOcupado(false);
    }
  };

  const centsAjuste = useMemo(() => Math.round(Number(ajuste) * 100), [ajuste]);

  return (
    <CardNew noPad>
      <div style={{ padding: "14px 16px 0", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div className="dcba-cardtitle">
          <Wallet size={14} />
          Saldo IA del bot
        </div>
        {datos?.listo ? (
          datos.status === "SUSPENDED" ? <BadgeNew tone="danger">Suspendido</BadgeNew> : <BadgeNew tone="success">Activo</BadgeNew>
        ) : null}
      </div>

      {error ? (
        <p className="dcba-note" style={{ padding: "0 16px" }}>
          {error}
        </p>
      ) : null}

      {!datos ? (
        <p className="dcba-note" style={{ padding: "0 16px 16px" }}>
          Cargando…
        </p>
      ) : !datos.listo ? (
        <div className="dcba-warn" style={{ margin: "0 16px 16px" }}>
          <span>Falta pegar sql/barber_saldo_ia.sql: el bot funciona como antes (con su tope diario) y no hay monedero.</span>
        </div>
      ) : (
        <div style={{ padding: "0 16px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
            <div>
              <div className="dcba-label">Saldo actual</div>
              <div className="dcba-cifra">{pesos(datos.saldoCents)}</div>
              <div className="dcba-note">{datos.regalo.dadoEn ? `Regalo de ${pesos(datos.regalo.cents)} dado` : "Regalo aún no dado"}</div>
            </div>
            <div>
              <div className="dcba-label">Consumo 30 días</div>
              <div className="dcba-cifra">{pesos(datos.consumo.totalCents)}</div>
              <div className="dcba-note">
                {datos.consumo.porConcepto.map((c) => `${CONCEPTO[c.concepto] ?? c.concepto}: ${pesos(c.cents)}`).join(" · ") || "Sin consumo"}
              </div>
            </div>
            <div>
              <div className="dcba-label">Recarga automática</div>
              <div className="dcba-cifra">{datos.autoRecarga.activa ? pesos(datos.autoRecarga.montoCents) : "Apagada"}</div>
              <div className="dcba-note">
                {datos.autoRecarga.tarjeta ? `Tarjeta ${datos.autoRecarga.tarjeta.brand ?? ""} ${datos.autoRecarga.tarjeta.last4 ?? ""}` : "Sin tarjeta"}
                {datos.autoRecarga.fallos > 0 ? ` · ${datos.autoRecarga.fallos} fallo(s)` : ""}
              </div>
            </div>
          </div>

          {datos.speiPendientes.length > 0 ? (
            <div>
              <div className="dcba-label">Avisos SPEI por confirmar</div>
              <table className="table-new">
                <tbody>
                  {datos.speiPendientes.map((p) => (
                    <tr key={p.id}>
                      <td>{shortDate(p.createdAt)}</td>
                      <td>{p.referencia ?? "—"}</td>
                      <td style={{ textAlign: "right" }} data-spei-total>
                        {pesos(p.totalCents)}
                        {p.totalCents !== p.amountCents ? <div className="dcba-note">saldo {pesos(p.amountCents)} + IVA</div> : null}
                      </td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <ButtonNew
                          size="sm"
                          variant="primary"
                          disabled={ocupado}
                          onClick={() =>
                            void accion(
                              { accion: "confirmar_spei", topupId: p.id },
                              `¿Confirmas que llegó la transferencia de ${pesos(p.totalCents)} (${p.referencia ?? "sin referencia"})? Se abonan ${pesos(p.amountCents)} al saldo.`,
                            )
                          }
                        >
                          Confirmar
                        </ButtonNew>{" "}
                        <ButtonNew
                          size="sm"
                          variant="ghost"
                          disabled={ocupado}
                          onClick={() => {
                            const motivo = window.prompt("Motivo del rechazo (lo ve la barbería):") ?? "";
                            if (motivo.trim()) void accion({ accion: "rechazar_spei", topupId: p.id, motivo });
                          }}
                        >
                          Rechazar
                        </ButtonNew>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          <div>
            <div className="dcba-label">Recargas</div>
            {datos.recargas.length === 0 ? (
              <p className="dcba-note">Sin recargas.</p>
            ) : (
              <table className="table-new">
                <tbody>
                  {datos.recargas.slice(0, 10).map((r) => (
                    <tr key={r.id}>
                      <td>{shortDate(r.paidAt ?? r.createdAt)}</td>
                      <td>{VIA[r.via] ?? r.via}</td>
                      <td>{ESTADO[r.status] ?? r.status}</td>
                      <td style={{ textAlign: "right" }}>{pesos(r.amountCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end" }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, flex: "1 1 120px" }}>
              <span className="dcba-label">Ajuste (± pesos)</span>
              <input className="input-new" type="number" value={ajuste} onChange={(e) => setAjuste(e.target.value)} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, flex: "3 1 220px" }}>
              <span className="dcba-label">Motivo</span>
              <input className="input-new" value={nota} maxLength={200} onChange={(e) => setNota(e.target.value)} />
            </label>
            <ButtonNew
              disabled={ocupado || !Number.isInteger(centsAjuste) || centsAjuste === 0 || nota.trim().length < 3}
              onClick={async () => {
                const ok = await accion(
                  { accion: "ajustar", cents: centsAjuste, nota, clave },
                  `¿${centsAjuste > 0 ? "Abonar" : "Descontar"} ${pesos(Math.abs(centsAjuste))} al Saldo IA?`,
                );
                if (ok) {
                  setAjuste("");
                  setNota("");
                  setClave(nuevaClave());
                }
              }}
            >
              Ajustar saldo
            </ButtonNew>
            <ButtonNew
              variant={datos.status === "SUSPENDED" ? "primary" : "danger"}
              disabled={ocupado}
              onClick={() =>
                void accion(
                  { accion: datos.status === "SUSPENDED" ? "reactivar" : "suspender" },
                  datos.status === "SUSPENDED"
                    ? "¿Reactivar el Saldo IA? El bot vuelve a poder contestar con IA."
                    : "¿Suspender el Saldo IA? El bot sigue agendando y con las preguntas frecuentes; lo demás pasa a una persona.",
                )
              }
            >
              {datos.status === "SUSPENDED" ? "Reactivar" : "Suspender"}
            </ButtonNew>
          </div>
        </div>
      )}
    </CardNew>
  );
}
