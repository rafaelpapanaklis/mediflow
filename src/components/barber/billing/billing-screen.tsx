"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Info, Loader2, XCircle } from "lucide-react";
import { makeBarberT } from "@/lib/barber/i18n";
import { barberPlanRank } from "@/lib/barber/plan-shared";
import { DaleControlWhatsappLink } from "../contacto/dalecontrol-whatsapp";
import { BillingModal } from "./modal";
import { PlanCards } from "./plan-cards";
import { SubscriptionPanel } from "./subscription-panel";
import { InvoicesTable } from "./invoices-table";
import { AvisoCorreo } from "./aviso-correo";
import type { AvisoDeCorreo } from "@/lib/barber/correo-confirmacion-core";
import { medirCompraBarberNavegador } from "@/lib/barber/medicion-navegador";
import {
  BARBER_IVA_PCT_UI,
  barberAhorroAnual,
  barberCambioBloqueado,
  barberCicloParaReactivar,
  barberDesgloseConIva,
  billingStatusKey,
  formatBarberCents,
  formatBarberDate,
  yearlyToMonthlyCents,
  type BarberBillingIntervalUI,
  type BarberBillingSummary,
  type BarberChangePreviewDTO,
  type BarberGateDTO,
  type BarberPlanCardDTO,
  type Dictionary,
} from "./shared";

type NoticeTone = "ok" | "warn" | "danger" | "info";
export interface NoticeAction {
  label: string;
  href: string;
  external?: boolean;
  /** WhatsApp a DaleControl: se pinta con el glifo y el verde (DaleControlWhatsappLink). */
  whatsapp?: boolean;
}
interface Notice {
  tone: NoticeTone;
  text: string;
  /** El primero se pinta como botón principal. */
  actions?: NoticeAction[];
}

/** A quién escribirle cuando algo falla. Lo arma la página (server). */
export interface BarberBillingSupport {
  /** /barber/soporte — exenta del candado de pago. */
  path: string;
  /** wa.me del WhatsApp oficial de DaleControl, con el mensaje ya escrito. */
  whatsappUrl: string;
  /** El número como se lee (dalecontrolWhatsappDisplay(); aquí no se repite). */
  whatsappNumber: string;
}

/** Suspendida después de pagar: solo su plan (o uno mayor) la reactiva. */
export interface BarberReactivacionUI {
  planId: BarberPlanCardDTO["id"];
  planName: string;
  /** Día de México en que terminó lo pagado ("AAAA-MM-DD"); null sin registro. */
  paidThroughDay: string | null;
}

interface CheckoutReturn {
  result: "success" | "cancel" | null;
  sessionId: string | null;
}

async function postJson(url: string, body?: unknown): Promise<{ ok: boolean; status: number; data: any }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

const ICON: Record<NoticeTone, typeof Info> = {
  ok: CheckCircle2,
  warn: AlertTriangle,
  danger: XCircle,
  info: Info,
};

/**
 * Pantalla de suscripción (cliente). Recibe TODO ya resuelto por el servidor
 * (planes de la tabla en centavos, gate, resumen de Stripe) y solo orquesta
 * acciones: contratar (Checkout), cambiar de plan (preview → confirmar),
 * cancelar/reanudar, portal de tarjeta y la confirmación al volver de Stripe.
 */
export function BillingScreen({
  locale,
  dict,
  canManage,
  plans,
  gate,
  summary,
  checkout,
  chosenPlanId = null,
  chosenInterval = "month",
  support,
  reactivacion = null,
  firstContract = true,
  correo = null,
}: {
  locale: string;
  dict: Dictionary;
  canManage: boolean;
  plans: BarberPlanCardDTO[];
  gate: BarberGateDTO;
  summary: BarberBillingSummary;
  checkout: CheckoutReturn;
  /** Plan elegido en la portada (viaja en ?plan= por registro y entrada). */
  chosenPlanId?: BarberPlanCardDTO["id"] | null;
  /** Ciclo elegido en la portada (?ciclo=anual → "year"; lo demás, mensual). */
  chosenInterval?: BarberBillingIntervalUI;
  support: BarberBillingSupport;
  /** Suspendida después de pagar (decisión #10). null = elige cualquier plan. */
  reactivacion?: BarberReactivacionUI | null;
  /** ¿Primera contratación? Solo ahí el servidor aplica el precio del primer mes. */
  firstContract?: boolean;
  /** «Confirma tu correo» del alta (m4 de la revisión r1): qué aviso va arriba. */
  correo?: AvisoDeCorreo;
}) {
  const t = useMemo(() => makeBarberT(dict), [dict]);
  const router = useRouter();

  const [notice, setNotice] = useState<Notice | null>(() =>
    checkout.result === "cancel" ? { tone: "info", text: t("barber.suscripcion.alerts.checkoutCanceled") } : null,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(checkout.result === "success" && Boolean(checkout.sessionId));
  const [changeTarget, setChangeTarget] = useState<BarberPlanCardDTO | null>(null);
  // Ciclo destino del cambio (ws6-t2): el de la tarjeta; si difiere del de la suscripción, es mensual ↔ anual.
  const [changeInterval, setChangeInterval] = useState<BarberBillingIntervalUI | null>(null);
  const [preview, setPreview] = useState<BarberChangePreviewDTO | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  // Aviso dentro del modal cuando la simulación caducó y se rehízo (m4).
  const [previewNote, setPreviewNote] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  // Antes de ir a Stripe: el cobro con el IVA desglosado (ws6-t2).
  const [contractTarget, setContractTarget] = useState<{ plan: BarberPlanCardDTO; interval: BarberBillingIntervalUI } | null>(null);
  const stoppedRef = useRef(false);

  // Las dos salidas de TODO error de cobro (G4): antes el mensaje decía
  // «escríbenos a soporte» sin enlace ni teléfono, y con la suscripción sin
  // pagar Soporte ni siquiera salía en el menú.
  const supportActions = useMemo<NoticeAction[]>(
    () => [
      { label: t("barber.suscripcion.support.goToSupport"), href: support.path },
      {
        label: t("barber.suscripcion.support.whatsapp", { number: support.whatsappNumber }),
        href: support.whatsappUrl,
        external: true,
        whatsapp: true,
      },
    ],
    [support, t],
  );

  const statusKey = billingStatusKey(gate.subscriptionStatus);
  const sub = summary.subscription;
  const hasLive = sub?.live === true;
  const lockedInterval: BarberBillingIntervalUI | null = hasLive && sub ? sub.interval : null;
  // Cancelación programada (M2) o pago pendiente (m3): no se ofrece ningún cambio.
  const cambioBloqueado = hasLive ? barberCambioBloqueado(sub) : null;

  // ¿La barbería tiene un plan CONTRATADO? Se responde con el estado de la BD
  // y no con `summary.subscription`, que viaja null sin permiso `billing.manage`
  // (ver la página). `Barbershop.plan` trae @default(BASICO): una barbería
  // recién registrada YA llega con el plan de entrada en la columna sin haber
  // pagado nada, y la insignia "Tu plan actual" lo daba por bueno mientras el
  // botón de al lado decía "Contratar". Solo gobierna la insignia: el botón ya
  // miraba `hasLive` y no cambia.
  //  · "pending"  = pending_payment / incomplete / paused → nunca cerró un cobro.
  //  · "canceled" = canceled / incomplete_expired        → ya no paga.
  const subscribed =
    statusKey === "active" || statusKey === "trialing" || statusKey === "pastDue";

  // ── Al volver de Stripe Checkout: confirmar contra Stripe y esperar ──
  useEffect(() => {
    if (checkout.result !== "success" || !checkout.sessionId) return;
    stoppedRef.current = false;
    let attempts = 0;
    const run = async () => {
      if (stoppedRef.current) return;
      try {
        const { data } = await postJson("/api/barber/billing/confirm", { sessionId: checkout.sessionId });
        if (data?.active) {
          // Medición (ws6-t2): primer pago → purchase (GA4), «Pago completado»
          // (Google Ads) y Purchase (píxel). Solo si el servidor mandó `medicion`.
          medirCompraBarberNavegador(data?.medicion);
          setConfirming(false);
          setNotice({
            tone: "ok",
            text: t("barber.suscripcion.alerts.confirmed"),
            actions: [{ label: t("barber.suscripcion.alerts.goToPanel"), href: "/barber" }],
          });
          router.replace("/barber/suscripcion");
          router.refresh();
          return;
        }
      } catch {
        /* reintenta abajo */
      }
      attempts += 1;
      if (attempts >= 10) {
        setConfirming(false);
        setNotice({ tone: "warn", text: t("barber.suscripcion.alerts.confirmSlow"), actions: supportActions });
        return;
      }
      setTimeout(run, 3000);
    };
    run();
    return () => {
      stoppedRef.current = true;
    };
    // Solo al montar con el retorno de Stripe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const failWith = useCallback(
    (data: any, fallbackKey = "barber.suscripcion.errors.generic") => {
      const code = data?.code;
      // Le falta un paso, no es una falla: aviso informativo y sin «Escríbenos a
      // soporte». El checkout ya le mandó otra liga.
      if (code === "EMAIL_NOT_CONFIRMED") {
        setNotice({
          tone: "info",
          text: t("barber.suscripcion.errors.emailNotConfirmed"),
        });
        return;
      }
      if (code === "STRIPE_NOT_CONFIGURED") {
        setNotice({ tone: "warn", text: t("barber.suscripcion.errors.notConfigured"), actions: supportActions });
        return;
      }
      if (code === "ALREADY_SUBSCRIBED") {
        setNotice({
          tone: "info",
          text: t("barber.suscripcion.errors.alreadySubscribed"),
          actions: data?.openInvoiceUrl
            ? [{ label: t("barber.suscripcion.hero.payOpenInvoice"), href: data.openInvoiceUrl, external: true }]
            : undefined,
        });
        return;
      }
      if (code === "CANCEL_SCHEDULED") {
        setNotice({ tone: "warn", text: t("barber.suscripcion.errors.cancelScheduled") });
        return;
      }
      if (code === "PAYMENT_PENDING") {
        setNotice({
          tone: "warn",
          text: t("barber.suscripcion.errors.paymentPending"),
          actions: data?.openInvoiceUrl
            ? [{ label: t("barber.suscripcion.hero.payOpenInvoice"), href: data.openInvoiceUrl, external: true }]
            : undefined,
        });
        return;
      }
      if (code === "SUBSCRIPTION_CHANGED") {
        setNotice({ tone: "info", text: t("barber.suscripcion.errors.subscriptionChanged") });
        return;
      }
      if (code === "UPGRADE_PAYMENT_FAILED") {
        const reason = typeof data?.reason === "string" ? data.reason : "declined";
        setNotice({
          tone: "danger",
          text: `${data?.error ?? ""} ${t(`barber.suscripcion.charge.${reason}`)}`.trim(),
          actions: supportActions,
        });
        return;
      }
      setNotice({
        tone: "danger",
        text: typeof data?.error === "string" ? data.error : t(fallbackKey),
        actions: supportActions,
      });
    },
    [supportActions, t],
  );

  /** Falla de red o respuesta ilegible: el aviso genérico, con sus salidas. */
  const failGeneric = useCallback(() => {
    setNotice({ tone: "danger", text: t("barber.suscripcion.errors.generic"), actions: supportActions });
  }, [supportActions, t]);

  // ── Acciones ─────────────────────────────────────────────────────────
  /** Contratar / reactivar: primero el resumen con IVA; el pago, desde el modal. */
  const contract = useCallback(
    (planId: BarberPlanCardDTO["id"], interval: BarberBillingIntervalUI) => {
      const plan = plans.find((p) => p.id === planId);
      if (!plan) return;
      setNotice(null);
      setContractTarget({ plan, interval });
    },
    [plans],
  );

  const goToCheckout = useCallback(async () => {
    if (!contractTarget) return;
    const { plan, interval } = contractTarget;
    setBusy(`plan:${plan.id}`);
    setNotice(null);
    try {
      const { ok, data } = await postJson("/api/barber/billing/checkout", { plan: plan.id, interval });
      if (ok && data?.url) {
        window.location.href = data.url;
        return;
      }
      setContractTarget(null);
      failWith(data);
    } catch {
      setContractTarget(null);
      failGeneric();
    } finally {
      setBusy(null);
    }
  }, [contractTarget, failGeneric, failWith]);

  const openChange = useCallback(
    async (plan: BarberPlanCardDTO, interval?: BarberBillingIntervalUI | null, note: string | null = null) => {
      setChangeTarget(plan);
      setChangeInterval(interval ?? null);
      setPreview(null);
      setPreviewError(null);
      setPreviewNote(note);
      try {
        const { ok, data } = await postJson("/api/barber/billing/change-plan/preview", {
          plan: plan.id,
          ...(interval ? { interval } : {}),
        });
        if (ok) setPreview(data as BarberChangePreviewDTO);
        else if (data?.code === "CANCEL_SCHEDULED") setPreviewError(t("barber.suscripcion.errors.cancelScheduled"));
        else if (data?.code === "PAYMENT_PENDING") setPreviewError(t("barber.suscripcion.errors.paymentPending"));
        else if (data?.code === "SUBSCRIPTION_NOT_ACTIVE") setPreviewError(t("barber.suscripcion.plans.changeBlockedInactive"));
        else setPreviewError(typeof data?.error === "string" ? data.error : t("barber.suscripcion.errors.generic"));
      } catch {
        setPreviewError(t("barber.suscripcion.errors.generic"));
      }
    },
    [t],
  );

  const closeChange = useCallback(() => {
    if (busy === "change") return;
    setChangeTarget(null);
    setChangeInterval(null);
    setPreview(null);
    setPreviewError(null);
    setPreviewNote(null);
  }, [busy]);

  const confirmChange = useCallback(async () => {
    if (!changeTarget) return;
    setBusy("change");
    try {
      const { ok, data } = await postJson("/api/barber/billing/change-plan", {
        plan: changeTarget.id,
        ...(changeInterval ? { interval: changeInterval } : {}),
        // m4: el mismo instante con el que se calculó lo que el modal enseña.
        ...(typeof preview?.prorationDate === "number" ? { prorationDate: preview.prorationDate } : {}),
      });
      if (!ok && data?.code === "PREVIEW_EXPIRED") {
        // La simulación caducó (modal abierto mucho rato): se rehace y se pide confirmar otra vez.
        setBusy(null);
        await openChange(changeTarget, changeInterval, t("barber.suscripcion.change.refreshed"));
        return;
      }
      if (ok) {
        setNotice({
          tone: "ok",
          text: t(
            data?.chargedNow ? "barber.suscripcion.alerts.changeDoneCharged" : "barber.suscripcion.alerts.changeDone",
            { plan: changeTarget.name },
          ),
        });
        setChangeTarget(null);
        setPreview(null);
        router.refresh();
      } else {
        setChangeTarget(null);
        setPreview(null);
        failWith(data);
      }
    } catch {
      failGeneric();
    } finally {
      setBusy(null);
    }
  }, [changeInterval, changeTarget, failGeneric, failWith, openChange, preview, router, t]);

  const openPortal = useCallback(async () => {
    setBusy("portal");
    try {
      const { ok, data } = await postJson("/api/barber/billing/portal");
      if (ok && data?.url) {
        window.location.href = data.url;
        return;
      }
      failWith(data);
    } catch {
      failGeneric();
    } finally {
      setBusy(null);
    }
  }, [failGeneric, failWith]);

  const doCancel = useCallback(async () => {
    setBusy("cancel");
    try {
      const { ok, data } = await postJson("/api/barber/billing/cancel");
      if (ok) {
        setCancelOpen(false);
        setNotice({
          tone: "info",
          text: data?.currentPeriodEndAt
            ? t("barber.suscripcion.alerts.cancelDone", { date: formatBarberDate(data.currentPeriodEndAt, locale) })
            : t("barber.suscripcion.alerts.cancelDoneNoDate"),
        });
        router.refresh();
      } else {
        setCancelOpen(false);
        failWith(data);
      }
    } catch {
      failGeneric();
    } finally {
      setBusy(null);
    }
  }, [failGeneric, failWith, locale, router, t]);

  const doResume = useCallback(async () => {
    setBusy("resume");
    try {
      const { ok, data } = await postJson("/api/barber/billing/resume");
      if (ok) {
        setNotice({ tone: "ok", text: t("barber.suscripcion.alerts.resumeDone") });
        router.refresh();
      } else failWith(data);
    } catch {
      failGeneric();
    } finally {
      setBusy(null);
    }
  }, [failGeneric, failWith, router, t]);

  /** ¿Este plan queda por debajo del que tenía? (no reactiva; el servidor también lo frena) */
  const bajoReactivacion = (planId: BarberPlanCardDTO["id"]) =>
    reactivacion !== null && barberPlanRank(planId) < barberPlanRank(reactivacion.planId);

  // ── Avisos de estado ─────────────────────────────────────────────────
  // ¿El aviso de estado de abajo ya trae «Ir a Soporte» + WhatsApp? (suspendida
  // por reactivar, pago vencido, cobro sin conectar). Mismas ramas que stateAlert.
  const estadoTraeSoporte =
    !confirming &&
    (reactivacion !== null ||
      statusKey === "pastDue" ||
      ((statusKey === "pending" || statusKey === "unknown") && canManage && !summary.configured));

  const stateAlert = (() => {
    if (confirming) return null;
    if (reactivacion) {
      const body = reactivacion.paidThroughDay
        ? t("barber.suscripcion.reactivar.body", {
            // Mediodía UTC: el mismo día de México en cualquier zona del navegador.
            date: formatBarberDate(`${reactivacion.paidThroughDay}T12:00:00Z`, locale),
            plan: reactivacion.planName,
          })
        : t("barber.suscripcion.reactivar.bodyNoDate", { plan: reactivacion.planName });
      const paga = plans.find((p) => p.id === reactivacion.planId && p.isActive) ?? null;
      // Idea 4: se ofrece el ciclo que tenía (anual si pagaba anual y el plan lo sigue teniendo).
      const cicloPaga = paga ? barberCicloParaReactivar(sub, paga) : "month";
      return (
        <Alert tone="danger" title={t("barber.suscripcion.reactivar.title")} body={body}>
          {!canManage && <p className="dcbb-alert__body" style={{ marginTop: 6 }}>{t("barber.suscripcion.hero.onlyOwner")}</p>}
          {canManage && summary.configured && (
            <div className="dcbb-alert__actions">
              {sub?.openInvoiceUrl ? (
                <a className="dcbb-btn barber-btn-primary" href={sub.openInvoiceUrl} target="_blank" rel="noopener noreferrer">
                  {t("barber.suscripcion.hero.payOpenInvoice")}
                </a>
              ) : !hasLive && paga ? (
                <button
                  type="button"
                  className="dcbb-btn barber-btn-primary"
                  disabled={busy !== null}
                  onClick={() => contract(paga.id, cicloPaga)}
                >
                  {busy === `plan:${paga.id}` ? <Loader2 size={15} className="dcbb-spin" aria-hidden /> : null}
                  {t(cicloPaga === "year" ? "barber.suscripcion.reactivar.payYearly" : "barber.suscripcion.reactivar.pay", {
                    plan: reactivacion.planName,
                  })}
                </button>
              ) : null}
              {hasLive && (
                <button type="button" className="dcbb-btn" disabled={busy !== null} onClick={openPortal}>
                  {t("barber.suscripcion.hero.manageCard")}
                </button>
              )}
            </div>
          )}
          {/* Como «Cuenta suspendida» del dental: además de pagar, ticket y WhatsApp a DaleControl. */}
          <NoticeActions actions={supportActions} sinPrincipal />
        </Alert>
      );
    }
    if (statusKey === "pastDue") {
      return (
        <Alert tone="danger" title={t("barber.suscripcion.alerts.pastDueTitle")} body={t("barber.suscripcion.alerts.pastDueBody")}>
          {canManage && summary.configured && (
            <div className="dcbb-alert__actions">
              {sub?.openInvoiceUrl && (
                <a className="dcbb-btn barber-btn-primary" href={sub.openInvoiceUrl} target="_blank" rel="noopener noreferrer">
                  {t("barber.suscripcion.hero.payOpenInvoice")}
                </a>
              )}
              <button type="button" className="dcbb-btn" disabled={busy !== null} onClick={openPortal}>
                {t("barber.suscripcion.hero.manageCard")}
              </button>
            </div>
          )}
          <NoticeActions actions={supportActions} sinPrincipal />
        </Alert>
      );
    }
    if (statusKey === "canceled") {
      return <Alert tone="info" title={t("barber.suscripcion.alerts.canceledTitle")} body={t("barber.suscripcion.alerts.canceledBody")} />;
    }
    if (statusKey === "pending" || statusKey === "unknown") {
      return (
        <Alert tone="warn" title={t("barber.suscripcion.alerts.pendingTitle")} body={t("barber.suscripcion.alerts.pendingBody")}>
          {!canManage && <p className="dcbb-alert__body" style={{ marginTop: 6 }}>{t("barber.suscripcion.hero.onlyOwner")}</p>}
          {canManage && !summary.configured && (
            <>
              <p className="dcbb-alert__body" style={{ marginTop: 6 }}>{t("barber.suscripcion.hero.notConfigured")}</p>
              <NoticeActions actions={supportActions} />
            </>
          )}
        </Alert>
      );
    }
    return null;
  })();

  // ── El plan que ya se eligió en la portada ───────────────────────────
  // Quien pulsó «Empezar con Profesional» no tiene que volver a buscarlo
  // entre tres tarjetas: sale arriba, con su precio (de la tabla) y un solo
  // botón. No se pinta si ya es su plan, ni mientras se confirma un pago.
  const chosen = chosenPlanId
    ? plans.find((p) => p.id === chosenPlanId && p.isActive && !bajoReactivacion(p.id)) ?? null
    : null;
  // Anual en la portada (ws6-t2): el primer «Contratar» va en anual, si el plan
  // tiene anual en la tabla; si no, mensual como siempre. Con suscripción viva
  // no cambia nada: el cambio sigue en su ciclo y el anual se elige en la tarjeta.
  const chosenYearlyCents = !hasLive && chosen && chosenInterval === "year" ? chosen.priceYearlyCents : null;
  const chosenCycle: BarberBillingIntervalUI = chosenYearlyCents !== null ? "year" : "month";
  const chosenAlert =
    chosen && !(subscribed && chosen.id === gate.planId) && !confirming && checkout.result !== "success" ? (
      <Alert
        tone="info"
        title={t(chosenYearlyCents !== null ? "barber.suscripcion.chosen.titleYearly" : "barber.suscripcion.chosen.title", {
          plan: chosen.name,
        })}
        body={
          hasLive
            ? t("barber.suscripcion.chosen.bodyChange", { current: gate.planName })
            : chosenYearlyCents !== null
              ? t("barber.suscripcion.chosen.bodyContractYearly", {
                  amount: formatBarberCents(chosenYearlyCents, "MXN", locale),
                  total: formatBarberCents(barberDesgloseConIva(chosenYearlyCents).totalCents, "MXN", locale),
                  pct: barberAhorroAnual(chosen.priceMonthlyCents, chosenYearlyCents).pct,
                })
              : t("barber.suscripcion.chosen.bodyContract", {
                  amount: formatBarberCents(chosen.priceMonthlyCents, "MXN", locale),
                  total: formatBarberCents(barberDesgloseConIva(chosen.priceMonthlyCents).totalCents, "MXN", locale),
                })
        }
      >
        {!canManage && <p className="dcbb-alert__body" style={{ marginTop: 6 }}>{t("barber.suscripcion.hero.onlyOwner")}</p>}
        {canManage && summary.configured && cambioBloqueado === "cancel" && (
          <div className="dcbb-alert__actions">
            <button type="button" className="dcbb-btn barber-btn-primary" disabled={busy !== null} onClick={doResume}>
              {busy === "resume" ? <Loader2 size={15} className="dcbb-spin" aria-hidden /> : null}
              {t("barber.suscripcion.plans.resume")}
            </button>
          </div>
        )}
        {canManage && summary.configured && !cambioBloqueado && (
          <div className="dcbb-alert__actions">
            <button
              type="button"
              className="dcbb-btn barber-btn-primary"
              disabled={busy !== null}
              onClick={() => (hasLive ? openChange(chosen, lockedInterval) : contract(chosen.id, chosenCycle))}
            >
              {busy === `plan:${chosen.id}` ? <Loader2 size={15} className="dcbb-spin" aria-hidden /> : null}
              {t(
                hasLive
                  ? "barber.suscripcion.chosen.change"
                  : chosenCycle === "year"
                    ? "barber.suscripcion.chosen.contractYearly"
                    : "barber.suscripcion.chosen.contract",
                { plan: chosen.name },
              )}
            </button>
          </div>
        )}
      </Alert>
    ) : null;

  const overLimitAlerts = (["barbers", "branches"] as const)
    .filter((key) => gate.limits[key].overLimit)
    .map((key) => (
      <Alert
        key={key}
        tone="warn"
        title={t("barber.suscripcion.alerts.overLimitTitle")}
        body={t(key === "barbers" ? "barber.suscripcion.alerts.overLimitBarbers" : "barber.suscripcion.alerts.overLimitBranches", {
          used: gate.limits[key].used,
          max: gate.limits[key].max,
          plan: gate.planName,
        })}
      />
    ));

  const NoticeIcon = notice ? ICON[notice.tone] : null;
  const changeTitleId = "dcbb-change-title";
  const cancelTitleId = "dcbb-cancel-title";
  const previewChargeNow = preview && (preview.chargesNow ?? preview.direction === "upgrade");
  // Ciclo destino si cambia (mensual ↔ anual). Antes de la simulación se deduce de lo pedido.
  const previewCycle: BarberBillingIntervalUI | null = preview
    ? preview.intervalChange
      ? preview.interval
      : null
    : changeInterval && lockedInterval && changeInterval !== lockedInterval
      ? changeInterval
      : null;
  // m5: cambian plan Y ciclo a la vez → textos propios que dicen las dos cosas.
  const planTambien = previewCycle !== null && changeTarget !== null && changeTarget.id !== gate.planId;
  const contractTitleId = "dcbb-contract-title";

  // Resumen del cobro de la contratación: lo mismo que el servidor manda a Stripe
  // (precio de la tabla; primer mes solo en la primera contratación mensual) + IVA 16 %.
  const contractSummary = (() => {
    if (!contractTarget) return null;
    const { plan, interval } = contractTarget;
    const regularCents = interval === "year" ? plan.priceYearlyCents : plan.priceMonthlyCents;
    if (regularCents === null) return null;
    const promo =
      interval === "month" &&
      firstContract &&
      plan.firstMonthCents !== null &&
      plan.firstMonthCents < plan.priceMonthlyCents;
    const hoy = barberDesgloseConIva(promo ? (plan.firstMonthCents as number) : regularCents);
    const renueva = barberDesgloseConIva(regularCents);
    const ahorro = interval === "year" ? barberAhorroAnual(plan.priceMonthlyCents, regularCents) : null;
    return { plan, interval, promo, hoy, renueva, ahorro };
  })();

  return (
    <div className="dcbb-root">
      <header className="dcbb-header">
        <h1 className="dcbb-title">{t("barber.suscripcion.title")}</h1>
        <p className="dcbb-subtitle">{t("barber.suscripcion.subtitle")}</p>
      </header>

      {confirming && (
        <div className="dcbb-alert" role="status" aria-live="polite">
          <Loader2 size={18} className="dcbb-alert__icon dcbb-spin" aria-hidden />
          <p className="dcbb-alert__title">{t("barber.suscripcion.alerts.confirming")}</p>
        </div>
      )}

      {notice && NoticeIcon && (
        <div className={`dcbb-alert dcbb-alert--${notice.tone === "info" ? "" : notice.tone}`.trim()} role="status" aria-live="polite">
          <NoticeIcon size={18} className="dcbb-alert__icon" aria-hidden />
          <div style={{ minWidth: 0, flex: 1 }}>
            <p className="dcbb-alert__body" style={{ color: "var(--text-1)" }}>{notice.text}</p>
            {notice.actions && (
              // Un solo juego de salidas: si el aviso de estado ya las trae, este no las repite.
              <NoticeActions actions={accionesDelAviso(notice.actions, supportActions, estadoTraeSoporte)} />
            )}
          </div>
        </div>
      )}

      {correo && <AvisoCorreo aviso={correo} t={t} />}

      {stateAlert}
      {chosenAlert}
      {overLimitAlerts}

      <SubscriptionPanel
        t={t}
        locale={locale}
        gate={gate}
        summary={summary}
        canManage={canManage}
        busy={busy}
        onPortal={openPortal}
        onCancel={() => setCancelOpen(true)}
        onResume={doResume}
      />

      <PlanCards
        t={t}
        locale={locale}
        plans={plans}
        currentPlanId={gate.planId}
        canManage={canManage}
        configured={summary.configured}
        hasLiveSubscription={hasLive}
        firstContract={firstContract}
        subscribed={subscribed}
        lockedInterval={lockedInterval}
        // El ciclo que de verdad se ofrece arriba: anual solo si el plan elegido lo tiene.
        initialInterval={chosenCycle === "year" ? "year" : null}
        busyPlan={busy?.startsWith("plan:") ? busy.slice(5) : null}
        minPlan={reactivacion ? { id: reactivacion.planId, name: reactivacion.planName } : null}
        cambioBloqueado={cambioBloqueado}
        currentTaxed={hasLive && sub ? sub.taxed ?? null : null}
        resumeBusy={busy !== null}
        onResume={doResume}
        onContract={contract}
        onChange={openChange}
      />

      {canManage && summary.configured && (
        <InvoicesTable t={t} locale={locale} invoices={summary.invoices} failed={summary.failedAttempts} />
      )}

      {/* Cambio de plan: preview → confirmar */}
      <BillingModal open={changeTarget !== null} titleId={changeTitleId} onClose={closeChange}>
        {changeTarget && (
          <>
            <h2 id={changeTitleId} className="dcbb-modal__title">
              {t(
                previewCycle === "year"
                  ? planTambien
                    ? "barber.suscripcion.change.titlePlanToYearly"
                    : "barber.suscripcion.change.titleToYearly"
                  : previewCycle === "month"
                    ? planTambien
                      ? "barber.suscripcion.change.titlePlanToMonthly"
                      : "barber.suscripcion.change.titleToMonthly"
                    : "barber.suscripcion.change.title",
                { plan: changeTarget.name },
              )}
            </h2>
            {!preview && !previewError && (
              <p className="dcbb-modal__body">
                <Loader2 size={14} className="dcbb-spin" aria-hidden style={{ display: "inline", verticalAlign: "-2px", marginRight: 6 }} />
                {t("barber.suscripcion.change.loading")}
              </p>
            )}
            {previewError && <p className="dcbb-modal__body" style={{ color: "#b91c1c" }}>{previewError}</p>}
            {previewNote && <p className="dcbb-modal__body" role="status">{previewNote}</p>}
            {preview && (
              <>
                <p className="dcbb-modal__body">
                  {t(
                    previewCycle === "year"
                      ? planTambien
                        ? "barber.suscripcion.change.planToYearlyExplain"
                        : "barber.suscripcion.change.toYearlyExplain"
                      : previewCycle === "month"
                        ? planTambien
                          ? "barber.suscripcion.change.planToMonthlyExplain"
                          : "barber.suscripcion.change.toMonthlyExplain"
                        : preview.direction === "upgrade"
                          ? "barber.suscripcion.change.upgradeExplain"
                          : "barber.suscripcion.change.downgradeExplain",
                    { plan: changeTarget.name, from: gate.planName },
                  )}
                </p>
                {previewChargeNow && preview.unavailable && (
                  <p className="dcbb-modal__body">{t("barber.suscripcion.change.unavailable")}</p>
                )}
                {previewChargeNow && !preview.unavailable && (
                  <>
                    <ul className="dcbb-modal__lines">
                      {preview.lines.map((line, i) => (
                        <li key={i} className="dcbb-modal__line">
                          <span>
                            {line.kind === "credit"
                              ? t("barber.suscripcion.change.creditLine")
                              : line.kind === "charge"
                                ? t("barber.suscripcion.change.chargeLine", { plan: changeTarget.name })
                                : previewCycle
                                  ? t(
                                      previewCycle === "year"
                                        ? "barber.suscripcion.change.newPeriodYear"
                                        : "barber.suscripcion.change.newPeriodMonth",
                                      { plan: changeTarget.name },
                                    )
                                : line.description ?? "—"}
                          </span>
                          <span>{formatBarberCents(line.amountCents, preview.currency, locale)}</span>
                        </li>
                      ))}
                    </ul>
                    {preview.taxNowCents !== null && preview.taxNowCents > 0 && (
                      <ul className="dcbb-modal__lines">
                        <li className="dcbb-modal__line">
                          <span>{t("barber.suscripcion.change.taxLine", { pct: preview.ivaPct })}</span>
                          <span>{formatBarberCents(preview.taxNowCents, preview.currency, locale)}</span>
                        </li>
                      </ul>
                    )}
                    <div className="dcbb-modal__total">
                      <span>{t("barber.suscripcion.change.upgradeNow")}</span>
                      <span>{formatBarberCents(preview.amountDueNowCents, preview.currency, locale)}</span>
                    </div>
                    {preview.creditLeftCents > 0 && (
                      <p className="dcbb-modal__body">
                        {t("barber.suscripcion.change.creditLeft", {
                          amount: formatBarberCents(preview.creditLeftCents, preview.currency, locale),
                        })}
                      </p>
                    )}
                  </>
                )}
                <p className="dcbb-modal__body">
                  {preview.nextBillingDate
                    ? t("barber.suscripcion.change.nextCharge", {
                        date: formatBarberDate(preview.nextBillingDate, locale),
                        amount: formatBarberCents(preview.nextAmountCents, preview.currency, locale),
                        total: formatBarberCents(preview.nextTotalCents, preview.currency, locale),
                      })
                    : t("barber.suscripcion.change.nextChargeNoDate", {
                        amount: formatBarberCents(preview.nextAmountCents, preview.currency, locale),
                        total: formatBarberCents(preview.nextTotalCents, preview.currency, locale),
                      })}
                </p>
                {preview.limitWarnings.length > 0 && (
                  <div className="dcbb-alert dcbb-alert--warn">
                    <AlertTriangle size={16} className="dcbb-alert__icon" aria-hidden />
                    <p className="dcbb-alert__body">
                      {t("barber.suscripcion.change.limitsWarning", {
                        plan: changeTarget.name,
                        details: preview.limitWarnings
                          .map((w) =>
                            t("barber.suscripcion.change.limitDetail", {
                              used: w.used,
                              max: w.max,
                              noun: t(`barber.suscripcion.limits.${w.key}.noun`),
                            }),
                          )
                          .join(" · "),
                      })}
                    </p>
                  </div>
                )}
              </>
            )}
            <div className="dcbb-modal__actions">
              <button type="button" className="dcbb-btn" onClick={closeChange} disabled={busy === "change"}>
                {t("barber.suscripcion.change.back")}
              </button>
              <button
                type="button"
                className="dcbb-btn barber-btn-primary"
                onClick={confirmChange}
                disabled={!preview || busy === "change"}
              >
                {busy === "change" ? <Loader2 size={15} className="dcbb-spin" aria-hidden /> : null}
                {preview && previewChargeNow && !preview.unavailable
                  ? t("barber.suscripcion.change.confirmCharge", {
                      amount: formatBarberCents(preview.amountDueNowCents, preview.currency, locale),
                    })
                  : t("barber.suscripcion.change.confirm")}
              </button>
            </div>
          </>
        )}
      </BillingModal>

      {/* Contratar / reactivar: el cobro con IVA desglosado ANTES de ir a Stripe */}
      <BillingModal
        open={contractSummary !== null}
        titleId={contractTitleId}
        onClose={() => !busy?.startsWith("plan:") && setContractTarget(null)}
      >
        {contractSummary && (
          <>
            <h2 id={contractTitleId} className="dcbb-modal__title">
              {t("barber.suscripcion.contractModal.title", { plan: contractSummary.plan.name })}
            </h2>
            <p className="dcbb-modal__body">{t("barber.suscripcion.contractModal.body")}</p>
            <ul className="dcbb-modal__lines">
              <li className="dcbb-modal__line">
                <span>
                  {t(
                    contractSummary.promo
                      ? "barber.suscripcion.contractModal.lineFirstMonth"
                      : contractSummary.interval === "year"
                        ? "barber.suscripcion.contractModal.lineYear"
                        : "barber.suscripcion.contractModal.lineMonth",
                    { plan: contractSummary.plan.name },
                  )}
                </span>
                <span>{formatBarberCents(contractSummary.hoy.subtotalCents, "MXN", locale)}</span>
              </li>
              <li className="dcbb-modal__line">
                <span>{t("barber.suscripcion.contractModal.tax", { pct: BARBER_IVA_PCT_UI })}</span>
                <span>{formatBarberCents(contractSummary.hoy.ivaCents, "MXN", locale)}</span>
              </li>
            </ul>
            {contractSummary.ahorro && (
              <p className="dcbb-modal__body">
                {t("barber.suscripcion.contractModal.yearlyEquivalent", {
                  amount: formatBarberCents(yearlyToMonthlyCents(contractSummary.renueva.subtotalCents), "MXN", locale),
                  saving: formatBarberCents(contractSummary.ahorro.ahorroCents, "MXN", locale),
                  pct: contractSummary.ahorro.pct,
                })}
              </p>
            )}
            <div className="dcbb-modal__total">
              <span>{t("barber.suscripcion.contractModal.total")}</span>
              <span>{formatBarberCents(contractSummary.hoy.totalCents, "MXN", locale)}</span>
            </div>
            <p className="dcbb-modal__body">
              {t(
                contractSummary.interval === "year"
                  ? "barber.suscripcion.contractModal.renewYear"
                  : "barber.suscripcion.contractModal.renewMonth",
                {
                  amount: formatBarberCents(contractSummary.renueva.subtotalCents, "MXN", locale),
                  total: formatBarberCents(contractSummary.renueva.totalCents, "MXN", locale),
                },
              )}
            </p>
            <div className="dcbb-modal__actions">
              <button
                type="button"
                className="dcbb-btn"
                onClick={() => setContractTarget(null)}
                disabled={busy?.startsWith("plan:") ?? false}
              >
                {t("barber.suscripcion.contractModal.back")}
              </button>
              <button
                type="button"
                className="dcbb-btn barber-btn-primary"
                onClick={goToCheckout}
                disabled={busy !== null}
              >
                {busy?.startsWith("plan:") ? <Loader2 size={15} className="dcbb-spin" aria-hidden /> : null}
                {t("barber.suscripcion.contractModal.confirm", {
                  total: formatBarberCents(contractSummary.hoy.totalCents, "MXN", locale),
                })}
              </button>
            </div>
          </>
        )}
      </BillingModal>

      {/* Cancelación al fin del periodo */}
      <BillingModal open={cancelOpen} titleId={cancelTitleId} onClose={() => busy !== "cancel" && setCancelOpen(false)}>
        <h2 id={cancelTitleId} className="dcbb-modal__title">{t("barber.suscripcion.cancelModal.title")}</h2>
        <p className="dcbb-modal__body">
          {sub?.currentPeriodEndAt
            ? t("barber.suscripcion.cancelModal.body", { date: formatBarberDate(sub.currentPeriodEndAt, locale) })
            : t("barber.suscripcion.cancelModal.bodyNoDate")}
        </p>
        <div className="dcbb-modal__actions">
          <button type="button" className="dcbb-btn" onClick={() => setCancelOpen(false)} disabled={busy === "cancel"}>
            {t("barber.suscripcion.cancelModal.keep")}
          </button>
          <button type="button" className="dcbb-btn dcbb-btn--danger" onClick={doCancel} disabled={busy === "cancel"}>
            {busy === "cancel" ? <Loader2 size={15} className="dcbb-spin" aria-hidden /> : null}
            {t("barber.suscripcion.cancelModal.confirm")}
          </button>
        </div>
      </BillingModal>
    </div>
  );
}

/**
 * Botones de un aviso pasajero (un cobro que falló, etc.). Si el aviso de
 * estado de la pantalla ya pinta «Ir a Soporte» + WhatsApp, se quitan de aquí
 * para que no salgan dos juegos iguales; las demás acciones se quedan.
 */
export function accionesDelAviso(
  actions: NoticeAction[],
  supportActions: NoticeAction[],
  estadoTraeSoporte: boolean,
): NoticeAction[] {
  if (!estadoTraeSoporte) return actions;
  const soporte = new Set(supportActions.map((a) => a.href));
  return actions.filter((a) => !soporte.has(a.href));
}

/** Botones de un aviso. El primero es el principal. */
/** `sinPrincipal`: junto a un botón de pagar, ninguna de estas va en caramelo. */
function NoticeActions({ actions, sinPrincipal = false }: { actions: NoticeAction[]; sinPrincipal?: boolean }) {
  if (actions.length === 0) return null;
  return (
    <div className="dcbb-alert__actions">
      {actions.map((a, i) =>
        a.whatsapp ? (
          <DaleControlWhatsappLink key={a.href} href={a.href}>
            {a.label}
          </DaleControlWhatsappLink>
        ) : (
          <a
            key={a.href}
            className={`dcbb-btn ${i === 0 && !sinPrincipal ? "barber-btn-primary" : ""}`.trim()}
            href={a.href}
            {...(a.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          >
            {a.label}
          </a>
        ),
      )}
    </div>
  );
}

function Alert({
  tone,
  title,
  body,
  children,
}: {
  tone: "ok" | "warn" | "danger" | "info";
  title: string;
  body: string;
  children?: React.ReactNode;
}) {
  const Icon = ICON[tone];
  return (
    <div className={`dcbb-alert ${tone === "info" ? "" : `dcbb-alert--${tone}`}`.trim()} role="status">
      <Icon size={18} className="dcbb-alert__icon" aria-hidden />
      <div style={{ minWidth: 0, flex: 1 }}>
        <p className="dcbb-alert__title">{title}</p>
        <p className="dcbb-alert__body">{body}</p>
        {children}
      </div>
    </div>
  );
}
