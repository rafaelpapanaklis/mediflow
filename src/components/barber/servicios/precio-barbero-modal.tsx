"use client";

import { useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import type { Dictionary } from "@/i18n/t";
import { useBarberT } from "@/components/barber/cash/use-barber-t";
import { fmtMoney } from "@/components/barber/cash/money";
import { Btn, ErrorText, Modal, apiCall } from "@/components/barber/team/admin-ui";
import {
  isAjusteEntradaError,
  leerAjusteEntrada,
  type AjusteBarbero,
} from "@/lib/barber/precio-barbero-core";
import s from "./servicios.module.css";

// ═══════════════════════════════════════════════════════════════════════
// «Por barbero» (idea 9): precio y minutos de UN servicio con cada barbero.
// Vacío = lo del servicio. El servidor vuelve a validar todo (misma función,
// leerAjusteEntrada) y responde con lo que quedó guardado.
// ═══════════════════════════════════════════════════════════════════════

interface Respuesta {
  ready: boolean;
  service: { id: string; name: string; price: number; durationMin: number };
  barbers: { id: string; name: string; nickname: string | null }[];
  ajustes: AjusteBarbero[];
}

type Borrador = Record<string, { price: string; durationMin: string }>;

function aBorrador(r: Respuesta): Borrador {
  const out: Borrador = {};
  for (const b of r.barbers) out[b.id] = { price: "", durationMin: "" };
  for (const a of r.ajustes) {
    out[a.barberId] = {
      price: a.price === null ? "" : String(a.price),
      durationMin: a.durationMin === null ? "" : String(a.durationMin),
    };
  }
  return out;
}

export function PrecioBarberoModal({
  dict,
  serviceId,
  labels,
  onClose,
  onSaved,
}: {
  /** Sub-árbol `barber.agendaplus`. */
  dict: Dictionary;
  serviceId: string;
  /** «Cancelar», «Guardar» y «Guardando…» del diccionario de la pantalla. */
  labels: { cancel: string; save: string; saving: string };
  onClose: () => void;
  /** Cuántos barberos quedaron con algo propio (para el chip de la lista). */
  onSaved: (serviceId: string, count: number) => void;
}) {
  const t = useBarberT(dict);
  const [data, setData] = useState<Respuesta | null>(null);
  const [draft, setDraft] = useState<Borrador>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let vivo = true;
    apiCall<Respuesta>(`/api/barber/services/${serviceId}/barberos`)
      .then((r) => {
        if (!vivo) return;
        setData(r);
        setDraft(aBorrador(r));
      })
      .catch((e) => vivo && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      vivo = false;
    };
  }, [serviceId]);

  const nombre = (b: { name: string; nickname: string | null }) => b.nickname || b.name;
  const titulo = data ? t("porBarbero.titulo", { name: data.service.name }) : t("porBarbero.cargando");

  const filas = useMemo(() => data?.barbers ?? [], [data]);

  async function guardar() {
    if (!data) return;
    setError(null);
    // Mismo filtro que el servidor, para decir CUÁL está mal antes de mandar.
    for (const b of filas) {
      const d = draft[b.id] ?? { price: "", durationMin: "" };
      const r = leerAjusteEntrada(d, data.service);
      if (isAjusteEntradaError(r)) {
        setError(t(r.error === "price" ? "porBarbero.errorPrecio" : "porBarbero.errorDuracion", { name: nombre(b) }));
        return;
      }
    }
    setSaving(true);
    try {
      const r = await apiCall<Respuesta>(`/api/barber/services/${serviceId}/barberos`, {
        method: "PUT",
        json: {
          filas: filas.map((b) => ({
            barberId: b.id,
            price: draft[b.id]?.price ?? "",
            durationMin: draft[b.id]?.durationMin ?? "",
          })),
        },
      });
      setData(r);
      setDraft(aBorrador(r));
      toast.success(t("porBarbero.guardado"));
      onSaved(serviceId, r.ajustes.length);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={titulo}
      subtitle={
        data ? t("porBarbero.sub", { price: fmtMoney(data.service.price), min: data.service.durationMin }) : undefined
      }
      onClose={onClose}
      footer={
        data && data.ready && filas.length > 0 ? (
          <>
            <Btn variant="ghost" onClick={onClose} disabled={saving}>
              {labels.cancel}
            </Btn>
            <Btn variant="primary" onClick={guardar} disabled={saving}>
              {saving ? labels.saving : labels.save}
            </Btn>
          </>
        ) : undefined
      }
    >
      {!data ? (
        error ? <ErrorText>{error}</ErrorText> : <p className={s.hint}>{t("porBarbero.cargando")}</p>
      ) : !data.ready ? (
        <p className={s.confirmBody}>{t("porBarbero.faltaActivar")}</p>
      ) : filas.length === 0 ? (
        <p className={s.confirmBody}>{t("porBarbero.sinBarberos")}</p>
      ) : (
        <>
          <table className={s.seedTable}>
            <thead>
              <tr>
                <th>{t("porBarbero.colBarbero")}</th>
                <th className={s.num}>{t("porBarbero.colPrecio")}</th>
                <th className={s.num}>{t("porBarbero.colDuracion")}</th>
              </tr>
            </thead>
            <tbody>
              {filas.map((b) => {
                const d = draft[b.id] ?? { price: "", durationMin: "" };
                return (
                  <tr key={b.id}>
                    <td>{nombre(b)}</td>
                    <td className={s.num}>
                      <input
                        className="input-new"
                        inputMode="decimal"
                        aria-label={`${t("porBarbero.colPrecio")} · ${nombre(b)}`}
                        placeholder={String(data.service.price)}
                        value={d.price}
                        style={{ width: 96, textAlign: "right" }}
                        onChange={(e) => setDraft((x) => ({ ...x, [b.id]: { ...d, price: e.target.value } }))}
                      />
                    </td>
                    <td className={s.num}>
                      <input
                        className="input-new"
                        inputMode="numeric"
                        aria-label={`${t("porBarbero.colDuracion")} · ${nombre(b)}`}
                        placeholder={String(data.service.durationMin)}
                        value={d.durationMin}
                        style={{ width: 72, textAlign: "right" }}
                        onChange={(e) =>
                          setDraft((x) => ({ ...x, [b.id]: { ...d, durationMin: e.target.value.replace(/\D/g, "") } }))
                        }
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className={s.hint} style={{ marginTop: 10 }}>{t("porBarbero.ayuda")}</p>
          <ErrorText>{error}</ErrorText>
        </>
      )}
    </Modal>
  );
}
