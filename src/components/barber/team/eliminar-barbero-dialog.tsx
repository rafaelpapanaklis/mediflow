"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Trash2 } from "lucide-react";
import Link from "next/link";
import { confirmaEliminar, PALABRA_ELIMINAR, type ImpactoEliminarBarbero } from "@/lib/barber/eliminar-barbero-core";
import { fmtMoney } from "@/components/barber/cash/money";
import { adminStyles as s, apiCall, Banner, Btn, ErrorText, Field, Modal, TextInput, useSaving, type AdminT } from "./admin-ui";

// ═══════════════════════════════════════════════════════════════════════
// «Eliminar barbero» (ws6-t1, 27-nov-2026) — el diálogo de confirmación.
//
// Enseña los conteos REALES (GET /api/barber/team/barbers/[id]), qué se borra
// y qué solo se desenlaza, y no deja borrar hasta escribir «eliminar» (sin
// distinguir mayúsculas, sin los espacios de los lados). El servidor vuelve
// a revisar la palabra y el permiso: esto es la cortesía, no el candado.
// ═══════════════════════════════════════════════════════════════════════

export interface BarberoEliminado {
  id: string;
  name: string;
  citasProximas: number;
}

export function EliminarBarberoDialog({
  barberId,
  barberName,
  t,
  onClose,
  onDeleted,
}: {
  barberId: string;
  barberName: string;
  t: AdminT;
  onClose: () => void;
  onDeleted: (hecho: BarberoEliminado) => void;
}) {
  const [impacto, setImpacto] = useState<ImpactoEliminarBarbero | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [texto, setTexto] = useState("");
  const { saving, error, run } = useSaving();

  useEffect(() => {
    let vivo = true;
    apiCall<{ impacto: ImpactoEliminarBarbero }>(`/api/barber/team/barbers/${encodeURIComponent(barberId)}`)
      .then((r) => {
        if (vivo) setImpacto(r.impacto);
      })
      .catch((e: unknown) => {
        if (vivo) setLoadError(e instanceof Error ? e.message : t("common.genericError"));
      });
    return () => {
      vivo = false;
    };
  }, [barberId, t]);

  const name = impacto?.barber.name ?? barberName;
  // r1 m6: con comisiones o sueldos, sin el permiso de comisiones no se puede (el servidor da 403 igual).
  const faltaPermiso = impacto !== null && impacto.requierePermisoComisiones && !impacto.puedeComisiones;
  // M1: con dinero y sin sql/barber_eliminar_barbero.sql, el servidor se niega (409): aquí tampoco.
  const faltaSql = impacto !== null && impacto.necesitaSql === true;
  // QA push10 f3: si no se puede, no se pide «escribe eliminar» ni se enseña el botón (como «Eliminar cuenta»).
  const bloqueado = faltaPermiso || faltaSql;
  const listo = confirmaEliminar(texto) && impacto !== null && !bloqueado && !saving;

  async function eliminar() {
    if (!listo || !impacto) return;
    await run(async () => {
      await apiCall(`/api/barber/team/barbers/${encodeURIComponent(barberId)}`, {
        method: "DELETE",
        json: { confirmacion: texto },
      });
      onDeleted({ id: barberId, name, citasProximas: impacto.citasProximas });
    });
  }

  return (
    <Modal
      title={t("barbers.delete.title", { name })}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Btn>
          {bloqueado ? null : (
            <Btn variant="dangerSolid" onClick={() => void eliminar()} disabled={!listo} data-accion="eliminar-barbero-final">
              <Trash2 size={15} aria-hidden />
              {saving ? t("barbers.delete.deleting") : t("barbers.delete.confirm")}
            </Btn>
          )}
        </>
      }
    >
      <Banner tone="danger">
        <strong>{t("barbers.delete.forever")}</strong>
      </Banner>
      <ErrorText>{error ?? loadError}</ErrorText>

      {impacto === null && !loadError ? <p className={s.hint}>{t("barbers.delete.loading")}</p> : null}

      {impacto ? (
        <>
          {faltaPermiso ? (
            <div className={s.deleteBlock} role="alert" data-prueba="falta-permiso">
              <Banner tone="danger" icon={<AlertTriangle size={16} aria-hidden />}>
                <strong>{t("barbers.delete.needsCommissions")}</strong>
              </Banner>
            </div>
          ) : null}
          {faltaSql ? (
            <div className={s.deleteBlock} role="alert" data-prueba="falta-sql">
              <Banner tone="danger" icon={<AlertTriangle size={16} aria-hidden />}>
                <strong>{t("barbers.delete.needsSql")}</strong>
              </Banner>
            </div>
          ) : null}
          {/* M1: lo que la barbería le debe, en rojo y con el monto. No bloquea: se paga después. */}
          {impacto.comisionPendiente > 0 ? (
            <div className={s.deleteBlock} role="alert" data-prueba="comision-pendiente">
              <Banner tone="danger" icon={<AlertTriangle size={16} aria-hidden />}>
                <strong>{t("barbers.delete.pendingCommission", { amount: fmtMoney(impacto.comisionPendiente), name })}</strong>
              </Banner>
            </div>
          ) : null}
          {impacto.citasProximas > 0 ? (
            <div className={s.deleteBlock} role="alert">
              <Banner tone="danger" icon={<AlertTriangle size={16} aria-hidden />}>
                <strong>{t("barbers.delete.upcomingWarn", { count: impacto.citasProximas })}</strong>{" "}
                <Link href="/barber/agenda" className={s.deleteAgendaLink}>
                  {t("barbers.delete.goAgenda")} →
                </Link>
              </Banner>
            </div>
          ) : null}

          <div className={s.deleteBlock}>
            <span className={s.deleteBlockTitle}>{t("barbers.delete.countsTitle", { name })}</span>
            <ul className={s.deleteList} data-prueba="conteos">
              <li>{t("barbers.delete.upcoming", { count: impacto.citasProximas })}</li>
              <li>{t("barbers.delete.past", { count: impacto.citasPasadas })}</li>
              <li>{t("barbers.delete.clients", { count: impacto.clientes })}</li>
              <li>{t("barbers.delete.sales", { count: impacto.ventas })}</li>
              <li>{t("barbers.delete.commissions", { count: impacto.comisiones })}</li>
              {impacto.sueldos > 0 ? <li>{t("barbers.delete.salaries", { count: impacto.sueldos })}</li> : null}
            </ul>
          </div>

          <div className={s.deleteBlock}>
            <span className={s.deleteBlockTitle}>{t("barbers.delete.goneTitle")}</span>
            <p className={s.hint}>{t("barbers.delete.gone")}</p>
          </div>

          <div className={s.deleteBlock}>
            <span className={s.deleteBlockTitle}>{t("barbers.delete.keptTitle")}</span>
            <p className={s.hint}>{t("barbers.delete.kept")}</p>
            {impacto.accesos.length > 0 ? (
              <p className={s.hint}>
                {t("barbers.delete.access", {
                  count: impacto.accesos.length,
                  emails: impacto.accesos.map((a) => a.email).join(", "),
                })}
              </p>
            ) : null}
          </div>

          {bloqueado ? null : (
            <div className={s.deleteBlock} data-prueba="escribe-eliminar">
              <Field label={t("barbers.delete.typeLabel")}>
                {(id) => (
                  <TextInput
                    id={id}
                    value={texto}
                    onChange={(e) => setTexto(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void eliminar();
                    }}
                    placeholder={t("barbers.delete.typePlaceholder")}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    data-palabra={PALABRA_ELIMINAR}
                    disabled={saving}
                  />
                )}
              </Field>
            </div>
          )}
        </>
      ) : null}
    </Modal>
  );
}
