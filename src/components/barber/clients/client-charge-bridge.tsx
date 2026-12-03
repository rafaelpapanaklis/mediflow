"use client";

// ═══════════════════════════════════════════════════════════════════════
// PUENTE ficha del cliente → caja («Nuevo cobro») e Inicio → caja («Cobrar»,
// sin cliente puesto: clientId null, el mismo ticket vacío de Caja → Cobrar).
//
// Igual que el de la agenda (agenda/charge-bridge.tsx): el cobro NO se
// reimplementa. Se monta el MISMO TicketModal de /barber/caja con el cliente
// ya puesto, así que el ticket sale por createSale y entra al corte, Inicio,
// Reportes, comisiones y estrellas exactamente como uno hecho en Caja.
//
//   1. pide el contexto de cobro (con ?clientId=, que trae a este cliente con
//      sus estrellas y bonos frescos);
//   2. abre el TicketModal con `initialClient`.
//
// NUNCA pide abrir caja ni fondo (Rafael, 2-dic-2026): si no hay turno, el
// servidor abre uno solo al cobrar (src/lib/barber/turno-auto.ts).
// ═══════════════════════════════════════════════════════════════════════
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { Dictionary } from "@/i18n/t";
import { makeBarberT } from "@/lib/barber/i18n";
import type { CheckoutContext, ClientLookup, SaleRow } from "@/lib/barber/cash";
import type { SaleDraftRow } from "@/lib/barber/sale-drafts";
import { TicketModal } from "@/components/barber/cash/ticket-modal";
import { Modal, clientStyles as s } from "./ui";

type Phase = "loading" | "error" | "ticket";

const checkoutUrl = (clientId: string | null) =>
  `/api/barber/sales/checkout-context${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`;

export function ClientChargeBridge({
  clientId,
  clientName,
  cajaDict,
  starsDict,
  cobrosDict,
  locale,
  timezone,
  draft = null,
  onDraftSaved,
  onClose,
  onCharged,
}: {
  /** null = ticket vacío, como Caja → «Cobrar» (el cliente es opcional). */
  clientId: string | null;
  clientName: string;
  /** Sub-árbol barber.caja (lo hablan los modales de dinero). */
  cajaDict: Dictionary;
  /** Sub-árbol barber.estrellas (bonos y «+1 estrella» al cobrar). */
  starsDict?: Dictionary;
  /** Sub-árbol barber.cobros (los textos de este puente). */
  cobrosDict: Dictionary;
  locale: string;
  timezone: string;
  /** Nota «Por cobrar» que se abre para cobrarla o editarla. */
  draft?: SaleDraftRow | null;
  /** Se guardó (o se volvió a guardar) como «Por cobrar». */
  onDraftSaved?: () => void;
  onClose: () => void;
  onCharged: (sale: SaleRow) => void;
}) {
  const t = useMemo(() => makeBarberT(cobrosDict), [cobrosDict]);
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState<string | null>(null);
  const [checkout, setCheckout] = useState<CheckoutContext | null>(null);
  const [client, setClient] = useState<ClientLookup | null>(null);

  const load = useCallback(async () => {
    setPhase("loading");
    setError(null);
    try {
      const ctxRes = await fetch(checkoutUrl(clientId), { cache: "no-store" });
      if (!ctxRes.ok) {
        const body = (await ctxRes.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? null);
        setPhase("error");
        return;
      }
      const ctx = (await ctxRes.json()) as CheckoutContext & { client?: ClientLookup | null };
      setCheckout(ctx);
      setClient(ctx.client ?? null);
      setPhase("ticket");
    } catch {
      setPhase("error");
    }
  }, [clientId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Al cobrar, el catálogo se vuelve a pedir (existencias, bonos): «Otro
  // ticket» sale al día, como en Caja, que recarga sus datos. Si falla, se
  // queda el que había: createSale revisa todo otra vez.
  const charged = useCallback(
    (sale: SaleRow) => {
      onCharged(sale);
      if (clientId) return;
      void fetch(checkoutUrl(null), { cache: "no-store" })
        .then(async (r) => (r.ok ? setCheckout((await r.json()) as CheckoutContext) : undefined))
        .catch(() => undefined);
    },
    [clientId, onCharged],
  );

  if (phase === "ticket" && checkout) {
    return (
      <TicketModal
        dict={cajaDict}
        starsDict={starsDict}
        locale={locale}
        checkout={checkout}
        appointment={null}
        initialClient={client}
        draft={draft}
        onDraftSaved={onDraftSaved}
        tz={timezone}
        onClose={onClose}
        onCharged={charged}
      />
    );
  }

  const title = clientName ? `${t("newCharge")} · ${clientName}` : t("newCharge");

  if (phase === "loading") {
    return (
      <Modal title={title} onClose={onClose} closeLabel="×">
        <p className={s.hint}>{t("loadingCharge")}</p>
      </Modal>
    );
  }

  return (
    <Modal
      title={title}
      onClose={onClose}
      closeLabel="×"
      footer={
        <Link href="/barber/caja" className={`${s.btn} barber-btn-primary`}>
          {t("goCaja")}
        </Link>
      }
    >
      <p className={s.errorText} role="alert">{error ?? t("error")}</p>
    </Modal>
  );
}
