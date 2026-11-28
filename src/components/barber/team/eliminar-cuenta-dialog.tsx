"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Trash2 } from "lucide-react";
import {
  confirmaEliminar,
  GRUPOS_REGISTRO,
  PALABRA_ELIMINAR,
  type DestinoAcceso,
  type ImpactoEliminarCuenta,
} from "@/lib/barber/eliminar-cuenta-core";
import { adminStyles as s, apiCall, Banner, Btn, ErrorText, Field, Modal, TextInput, useSaving, type AdminT } from "./admin-ui";

// ═══════════════════════════════════════════════════════════════════════
// «Eliminar cuenta» de Equipo (ws6-t2, 28-nov-2026) — el diálogo.
//
// Mismo molde que «Eliminar barbero»: conteos REALES (GET
// /api/barber/team/members/[id]), qué se borra y qué se queda, y no deja
// eliminar hasta escribir «eliminar» (sin distinguir mayúsculas, sin los
// espacios de los lados). El servidor vuelve a revisar la palabra, el
// permiso y las reglas (dueño, uno mismo, último administrador): esto es la
// cortesía, no el candado.
// ═══════════════════════════════════════════════════════════════════════

export interface CuentaEliminada {
  id: string;
  name: string;
  barbero: { id: string; name: string } | null;
  acceso: DestinoAcceso;
  /** r1 M1: Google Calendar desconectados. */
  google: number;
  /** r2: su Mercado Pago (si lo había conectado). */
  mercadoPago: "desconectado" | "retiro" | "pendiente" | null;
}

export function EliminarCuentaDialog({
  memberId,
  memberName,
  t,
  onClose,
  onDeleted,
}: {
  memberId: string;
  memberName: string;
  t: AdminT;
  onClose: () => void;
  onDeleted: (hecho: CuentaEliminada) => void;
}) {
  const [impacto, setImpacto] = useState<ImpactoEliminarCuenta | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [texto, setTexto] = useState("");
  const { saving, error, run } = useSaving();

  useEffect(() => {
    let vivo = true;
    apiCall<{ impacto: ImpactoEliminarCuenta }>(`/api/barber/team/members/${encodeURIComponent(memberId)}`)
      .then((r) => {
        if (vivo) setImpacto(r.impacto);
      })
      .catch((e: unknown) => {
        if (vivo) setLoadError(e instanceof Error ? e.message : t("common.genericError"));
      });
    return () => {
      vivo = false;
    };
  }, [memberId, t]);

  const name = impacto?.member.name ?? memberName;
  const bloqueo = impacto?.bloqueo ?? null;
  const listo = confirmaEliminar(texto) && impacto !== null && !bloqueo && !saving;

  async function eliminar() {
    if (!listo || !impacto) return;
    await run(async () => {
      const r = await apiCall<{
        acceso: DestinoAcceso;
        barbero: { id: string; name: string } | null;
        google?: number;
        mercadoPago?: "desconectado" | "retiro" | "pendiente" | null;
      }>(
        `/api/barber/team/members/${encodeURIComponent(memberId)}`,
        { method: "DELETE", json: { confirmacion: texto } },
      );
      onDeleted({
        id: memberId,
        name,
        barbero: r.barbero ?? impacto.barbero,
        acceso: r.acceso,
        google: r.google ?? 0,
        mercadoPago: r.mercadoPago ?? null,
      });
    });
  }

  const grupos = impacto ? GRUPOS_REGISTRO.filter((g) => impacto.registros[g] > 0) : [];

  return (
    <Modal
      title={t("team.delete.title", { name })}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Btn>
          <Btn variant="dangerSolid" onClick={() => void eliminar()} disabled={!listo} data-accion="eliminar-cuenta-final">
            <Trash2 size={15} aria-hidden />
            {saving ? t("team.delete.deleting") : t("team.delete.confirm")}
          </Btn>
        </>
      }
    >
      <Banner tone="danger">
        <strong>{t("team.delete.forever")}</strong>
      </Banner>
      <ErrorText>{error ?? loadError}</ErrorText>

      {impacto === null && !loadError ? <p className={s.hint}>{t("team.delete.loading")}</p> : null}

      {impacto ? (
        <>
          {bloqueo ? (
            <div className={s.deleteBlock} role="alert" data-prueba="bloqueo">
              <Banner tone="danger" icon={<AlertTriangle size={16} aria-hidden />}>
                <strong>{t(`team.delete.block${bloqueo}`)}</strong>
              </Banner>
            </div>
          ) : null}

          <div className={s.deleteBlock}>
            <span className={s.deleteBlockTitle}>{t("team.delete.countsTitle", { name })}</span>
            {grupos.length === 0 ? (
              <p className={s.hint}>{t("team.delete.nothing")}</p>
            ) : (
              <ul className={s.deleteList} data-prueba="conteos">
                {grupos.map((g) => (
                  <li key={g}>{t(`team.delete.g.${g}`, { count: impacto.registros[g] })}</li>
                ))}
              </ul>
            )}
          </div>

          <div className={s.deleteBlock}>
            <span className={s.deleteBlockTitle}>{t("team.delete.goneTitle")}</span>
            <p className={s.hint}>{t("team.delete.gone", { email: impacto.member.email })}</p>
            {impacto.sedesExtra > 0 ? (
              <p className={s.hint}>{t("team.delete.goneBranches", { count: impacto.sedesExtra })}</p>
            ) : null}
            {/* r1 M1: el Google Calendar que ESTA cuenta conectó para una ficha (su Google personal). */}
            {impacto.google?.length > 0 ? (
              <p className={s.hint} data-prueba="google-se-desconecta">
                <strong>{t("team.delete.goneGoogle", { count: impacto.google.length, barbers: impacto.google.join(", ") })}</strong>
              </p>
            ) : null}
            {/* r2 (decisión de Rafael): su Mercado Pago; si es con el que la barbería cobra hoy, destacado. */}
            {impacto.mercadoPago ? (
              impacto.mercadoPago.cobro ? (
                <div data-prueba="mp-se-desconecta" data-cobro="si">
                  <Banner tone="danger" icon={<AlertTriangle size={16} aria-hidden />}>
                    <strong>{t("team.delete.goneMpCobro")}</strong> {t("team.delete.goneMp")}
                  </Banner>
                </div>
              ) : (
                <p className={s.hint} data-prueba="mp-se-desconecta" data-cobro="no">
                  <strong>{t("team.delete.goneMp")}</strong>
                </p>
              )
            ) : null}
            {/* r3 (m1 de t3): pagos en curso con su cuenta; se registran igual. */}
            {impacto.mercadoPago && impacto.mercadoPago.pedidosEnCurso > 0 ? (
              <p className={s.hint} data-prueba="mp-pedidos-en-curso">
                {t("team.delete.goneMpOrders", { count: impacto.mercadoPago.pedidosEnCurso })}
              </p>
            ) : null}
          </div>

          <div className={s.deleteBlock}>
            <span className={s.deleteBlockTitle}>{t("team.delete.keptTitle")}</span>
            <p className={s.hint}>{t("team.delete.kept", { name })}</p>
            {impacto.barbero ? (
              <p className={s.hint} data-prueba="barbero-se-queda">
                <strong>{t("team.delete.keptBarber", { barber: impacto.barbero.name })}</strong>
              </p>
            ) : null}
          </div>

          {bloqueo ? null : (
            <div className={s.deleteBlock}>
              <Field label={t("team.delete.typeLabel")}>
                {(id) => (
                  <TextInput
                    id={id}
                    value={texto}
                    onChange={(e) => setTexto(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void eliminar();
                    }}
                    placeholder={t("team.delete.typePlaceholder")}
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
