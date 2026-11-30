"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Receipt, BellRing, BellOff, MessageCircle, CheckCircle2, Send } from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import { fmtMXNdec } from "@/lib/format";
import { textoPagadoPorAdelantado } from "@/lib/dinero/pagado-por-adelantado-texto";
import { textosDinero } from "@/lib/dinero/textos";
import { isAbortError } from "@/lib/fetch-safe";
import { useT, useLocale } from "@/i18n/i18n-provider";
import { reminderOffsetHours, type ReminderOutcome } from "@/lib/reminders/promise";
import { StartConversationModal } from "@/components/dashboard/inbox/start-conversation-modal";
import styles from "./patient-detail.module.css";

/** Cobro ya timbrado ante el SAT — se lista con ✓ "Facturado" en el card. */
export interface StampedInvoiceSummary {
  id: string;
  invoiceNumber: string;
  total: number;
}

interface SideCardsProps {
  /**
   * `total` = lo FACTURADO (suma de facturas no canceladas). `plan` (ws1-t2, F3) = costo de los planes de
   * tratamiento ACTIVOS: se enseña aparte para que «Estado de cuenta» no haga pasar lo facturado por el plan.
   */
  /** `balance` (v7) = lo que se debe de verdad; `aunNoSeDebe` (aparte): lo por hacer de planes y lo por vencer de ortodoncia. */
  /** v8: `aunNoSeDebe` es lo por hacer completo; `pagadoDeLoPorHacer`, lo ya pagado de eso; `credit`, solo el libro. */
  /** v12: `cuotasPorVencer`, las cuotas acordadas que aún no vencen (aparte, sin «ya pagados»). */
  /** ws1-t11 (28-nov): `cargando` = lo que se debe aún no es el de las facturas de ahora: «…» y nada de «Además…»; nunca un número que segundos después cambia. */
  finance: { total: number; paid: number; balance: number; credit?: number; pct: number; plan?: number; aunNoSeDebe?: number; pagadoDeLoPorHacer?: number; cuotasPorVencer?: number; cargando?: boolean; fallo?: boolean; onReintentar?: () => void };
  /* arreglos1 (M1 de t12): `fallo` = la lectura de lo que se debe falló tras sus reintentos: «—» y «No se pudo calcular lo que se debe · Reintentar» (`onReintentar`). */
  patientId: string;
  patientName: string;
  patientPhone: string | null;
  onCharge: () => void;
  /** H14: sin billing.charge no se pinta «Cobrar ahora». */
  puedeCobrar?: boolean;
  /**
   * ws1-t4 (8d): abre «Cobrar hoy» (concepto, pago recibido y saldo en un paso). Mismo
   * permiso que «Cobrar ahora»; sin la función no se pinta.
   */
  onCobrarHoy?: () => void;
  onOpenBilling: () => void; // NUEVO — abre el tab Facturación
  /**
   * ¿La sesión tiene "billing.view"? Sin el permiso el card "Estado de cuenta"
   * NO se monta (es dato de facturación, igual que la pestaña); el resto del
   * rail —reglas automáticas y WhatsApp— queda intacto.
   */
  canViewBilling?: boolean;
  /** Facturas del paciente con CFDI timbrado (canceladas excluidas). */
  stampedInvoices?: StampedInvoiceSummary[];
  /**
   * ¿La sesión tiene "inbox.send"? Es el MISMO permiso con el que el Inbox deja
   * responder, y aquí decide si se ofrece INICIAR la conversación. Lo resuelve
   * page.tsx en el server; el POST lo revalida con 403.
   */
  canStartConversation?: boolean;
  /**
   * Qué va a pasar DE VERDAD con los recordatorios de ESTE paciente. Lo resuelve
   * el server con getEffectiveReminderSettings —la MISMA config que lee el cron
   * de /api/cron/appointment-reminders— y resolveReminderOutcome. Antes esta
   * tarjeta prometía "recordatorio por WhatsApp 24h antes" a todo el mundo,
   * mirando solo si la clínica tenía WhatsApp CONECTADO: con los recordatorios
   * apagados el aviso mentía, y con otro momento configurado mentía la hora.
   * `null` solo si el server no pudo resolverlo: la tarjeta no promete nada.
   */
  reminderOutcome?: ReminderOutcome | null;
}

/** Máximo de cobros timbrados listados; el resto se resume en un enlace. */
const MAX_STAMPED_ROWS = 3;

/** Un mensaje del hilo de WhatsApp, tal cual lo devuelve la API. */
interface RecentWaMessage {
  id: string;
  direction: "IN" | "OUT";
  body: string;
  sentAt: string;
  /** Envío automático de la plataforma (recordatorio, reseña, aviso…). */
  isSystem: boolean;
}

/** Cuántos mensajes caben en el rail sin estirar la tarjeta. */
const WA_RECENT_LIMIT = 4;

/**
 * "cargando" hasta que responde; "noAccess" solo con 403 (sin permiso de Inbox
 * o paciente restringido); "ready" para todo lo demás — un fallo de red se
 * degrada a "sin mensajes" en silencio, sin toast: es una tarjeta secundaria.
 */
type WaCardState = "idle" | "loading" | "ready" | "noAccess";

/**
 * Hora corta en formato de México (3:05 p.m.). Un solo formatter para toda la
 * lista. Se construye a nivel de módulo sin riesgo de desajuste de hidratación
 * porque estas filas SOLO se pintan tras el fetch del cliente.
 */
const WA_TIME_FMT = new Intl.DateTimeFormat("es-MX", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

export function SideCards({
  finance,
  patientId,
  patientName,
  patientPhone,
  puedeCobrar = true,
  onCobrarHoy,
  onOpenBilling,
  canViewBilling = false,
  stampedInvoices = [],
  canStartConversation = false,
  reminderOutcome = null,
}: SideCardsProps) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const stampedShown = stampedInvoices.slice(0, MAX_STAMPED_ROWS);
  const txReembolso = textosDinero(locale).reembolso;
  const sinCargosVigentes = finance.total <= 0 && finance.balance <= 0;
  const stampedRest  = stampedInvoices.length - stampedShown.length;
  const firstName = patientName.split(" ")[0] ?? "";
  const [composeOpen, setComposeOpen] = useState(false);

  // ── Reglas automáticas: la verdad, no la promesa ────────────────────────
  // `willSend` es el veredicto completo (interruptor + canal + conexión de
  // WhatsApp + dato de contacto del paciente); `reason` dice cuál de los cuatro
  // cortes falló para poder nombrarlo. Sin outcome no se promete nada.
  const remindersOn = reminderOutcome?.willSend === true;
  const reminderLine = buildReminderLine(reminderOutcome, firstName, t, locale);

  // ── WhatsApp recientes ──────────────────────────────────────────────────
  // La tarjeta era ESTÁTICA: pintaba siempre "Sin mensajes recientes" porque
  // nunca pedía nada. Ahora los mensajes salen de /api/inbox/patient-recent,
  // que además encuentra los hilos que le tocan al paciente por teléfono
  // aunque el enlace hilo↔paciente falte.
  const [waState, setWaState] = useState<WaCardState>(patientPhone ? "loading" : "idle");
  const [waMessages, setWaMessages] = useState<RecentWaMessage[]>([]);

  useEffect(() => {
    // Sin teléfono no puede haber conversación: ni se pide.
    if (!patientPhone) {
      setWaMessages([]);
      setWaState("idle");
      return;
    }

    const ctrl = new AbortController();
    let cancelled = false;
    setWaState("loading");

    fetch(
      `/api/inbox/patient-recent?patientId=${encodeURIComponent(patientId)}&limit=${WA_RECENT_LIMIT}`,
      { signal: ctrl.signal },
    )
      .then(async (res) => {
        if (cancelled) return;
        if (res.status === 403) {
          setWaMessages([]);
          setWaState("noAccess");
          return;
        }
        if (!res.ok) {
          setWaMessages([]);
          setWaState("ready");
          return;
        }
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        setWaMessages(Array.isArray(json?.messages) ? (json.messages as RecentWaMessage[]) : []);
        setWaState("ready");
      })
      .catch((err: unknown) => {
        // Cancelar no es fallar (no se toca estado). Un error de red tampoco
        // se grita: la tarjeta se queda con su texto de "sin mensajes".
        if (cancelled || isAbortError(err)) return;
        setWaMessages([]);
        setWaState("ready");
      });

    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [patientId, patientPhone]);

  return (
    <aside className={styles.sidePanel} aria-label={t("patients.sideCards.panelAria")}>
      {/* Estado de cuenta — solo con permiso "billing.view" */}
      {canViewBilling && (
        <section className={styles.sideCard}>
          <header
            className={styles.sideCardHead}
            style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}
          >
            <h3 className={styles.sideCardTitle}>
              <Receipt size={13} strokeWidth={1.75} aria-hidden /> {t("patients.sideCards.accountStatement")}
            </h3>
            <button type="button" className={styles.sideCardLink} onClick={onOpenBilling}>
              {t("patients.sideCards.viewBilling")} →
            </button>
          </header>
          {(finance.plan ?? 0) > 0 && (
            <div className={styles.financeRow}>
              <span>{t("patients.sideCards.activePlans")}</span>
              <strong>{fmtMXNdec(finance.plan ?? 0)}</strong>
            </div>
          )}
          {/* F4 (comprobación final, ws1-t5): sin nada facturado vigente no se pinta
              «Pagado $0 · 0 % de lo facturado está pagado» (contradecía a quien pagó y su
              dinero pasó a saldo a favor): se dice que no hay cargos. */}
          {sinCargosVigentes ? (
            <div className={styles.financeBarLabel} data-sin-cargos>
              {(finance.credit ?? 0) > 0 ? txReembolso.sinCargosConCredito : txReembolso.sinCargos}
            </div>
          ) : (
            <>
              <div className={styles.financeRow}>
                <span>{t("patients.sideCards.treatmentTotal")}</span>
                <strong>{fmtMXNdec(finance.total)}</strong>
              </div>
              <div className={`${styles.financeRow} ${styles.success}`}>
                <span>{t("patients.sideCards.paid")}</span>
                <strong>{fmtMXNdec(finance.paid)}</strong>
              </div>
              <div className={`${styles.financeRow} ${!finance.cargando && !finance.fallo && finance.balance > 0 ? styles.danger : ""}`} aria-busy={finance.cargando || undefined} data-saldo-pendiente>
                <span>{t("patients.sideCards.pendingBalance")}</span>
                <strong>{finance.fallo ? "—" : finance.cargando ? "…" : fmtMXNdec(finance.balance)}</strong>
              </div>
              {finance.fallo && (
                <div className={styles.financeRow} data-debe-sin-calcular>
                  <span>
                    {t("patients.sideCards.noSeCalculoDebe")}
                    {finance.onReintentar && (
                      <> · <button type="button" className="underline" onClick={finance.onReintentar}>{t("patients.sideCards.reintentar")}</button></>
                    )}
                  </span>
                </div>
              )}
              {!finance.cargando && !finance.fallo && (finance.aunNoSeDebe ?? 0) > 0.005 && (
                <div className={styles.financeRow} data-aun-no-se-debe>
                  <span>{t("patients.sideCards.aunNoSeDebe", { monto: fmtMXNdec(finance.aunNoSeDebe ?? 0) })}</span>
                </div>
              )}
              {!finance.cargando && !finance.fallo && (finance.cuotasPorVencer ?? 0) > 0.005 && (
                <div className={styles.financeRow} data-cuotas-por-vencer>
                  <span>{t("patients.sideCards.cuotasPorVencer", { monto: fmtMXNdec(finance.cuotasPorVencer ?? 0) })}</span>
                </div>
              )}
              {/* v16 (t5 de la v15, m1): después de las cuotas, en su línea; con Debe, el texto de la tarjeta. */}
              {!finance.cargando && !finance.fallo && (finance.pagadoDeLoPorHacer ?? 0) > 0.005 && (
                <div className={styles.financeRow} data-pagado-de-lo-por-hacer>
                  <span>{textoPagadoPorAdelantado(t, finance.pagadoDeLoPorHacer ?? 0, finance.balance)}</span>
                </div>
              )}
            </>
          )}
          {(finance.credit ?? 0) > 0 && (
            <div className={`${styles.financeRow} ${styles.success}`}>
              <span>{t("patients.sideCards.creditBalance")}</span>
              <strong>{fmtMXNdec(finance.credit ?? 0)}</strong>
            </div>
          )}
          {!sinCargosVigentes && (
            <>
              <div className={styles.financeBar}>
                <div className={styles.financeBarFill} style={{ width: `${finance.pct}%` }} />
              </div>
              <div className={styles.financeBarLabel}>{t("patients.sideCards.pctCovered", { pct: finance.pct })}</div>
            </>
          )}

          {/* CFDI — un ✓ "Facturado" por cobro timbrado, para no tener que abrir
              la pestaña para saber cuáles ya se facturaron ante el SAT. */}
          {stampedShown.length > 0 && (
            <div style={{ marginTop: 10 }}>
              {stampedShown.map((inv) => (
                <div key={inv.id} className={`${styles.financeRow} ${styles.success}`}>
                  <span
                    style={{
                      display: "inline-flex", alignItems: "center", gap: 5,
                      minWidth: 0, color: "var(--success)",
                    }}
                  >
                    <CheckCircle2 size={12} strokeWidth={2.25} style={{ flexShrink: 0 }} aria-hidden />
                    {t("patients.sideCards.invoiced")}
                    <span
                      className="mono"
                      style={{ color: "var(--text-3)", fontSize: 11, overflow: "hidden", textOverflow: "ellipsis" }}
                    >
                      {inv.invoiceNumber}
                    </span>
                  </span>
                  <strong>{formatCurrency(inv.total)}</strong>
                </div>
              ))}
              {stampedRest > 0 && (
                <button
                  type="button"
                  className={styles.sideCardLink}
                  style={{ fontSize: 11, marginTop: 6 }}
                  onClick={onOpenBilling}
                >
                  {t("patients.sideCards.moreInvoiced", { count: stampedRest })}
                </button>
              )}
            </div>
          )}

          {/* C-29 (auditoría de uso): los dos botones en su propio bloque, con aire
              entre ellos (se leían pegados: «Cobrar ahora · $40,500Cobrar hoy»). */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {/* C-29 (segunda auditoría): «Cobrar ahora · $X» repetía al «Cobrar $X» de la
              cabecera (la misma factura, la misma ventana): se quitó. Quedan tres
              cobros distintos: cabecera (lo pendiente), «Cobrar» de cada factura y
              «Cobrar hoy» (un concepto nuevo). */}
          {/* ws1-t4 (8d): lo de HOY (un concepto nuevo) en un paso. Con saldo pendiente va
              debajo de «Cobrar ahora», en secundario; sin saldo es el botón principal. */}
          {onCobrarHoy && puedeCobrar && (
            <button
              type="button"
              className={`${styles.sideBtn} ${finance.cargando || finance.fallo || finance.balance > 0 ? "" : styles.primary} ${styles.fullWidth}`}
              onClick={onCobrarHoy}
              title={t("cobrarHoy.abrirAyuda")}
            >
              {t("cobrarHoy.abrir")}
            </button>
          )}
          </div>
        </section>
      )}

      {/* Reglas automáticas — dice lo que VA A PASAR, no lo que el producto
          sabe hacer. El texto sale de reminderOutcome, que replica los cortes
          del cron sobre la config efectiva de la clínica; la tarjeta solo deja
          de vestirse de "IA activa" (sin el degradado de marca) cuando no va a
          salir nada. */}
      <section className={`${styles.sideCard} ${remindersOn ? styles.aiCard : ""}`}>
        <header className={styles.reminderHead}>
          <h3 className={styles.sideCardTitle}>
            {remindersOn ? (
              <BellRing size={13} strokeWidth={1.75} aria-hidden />
            ) : (
              <BellOff size={13} strokeWidth={1.75} aria-hidden />
            )}{" "}
            {t("patients.sideCards.autoRules")}
          </h3>
          <span
            className={`${styles.reminderPill} ${
              remindersOn ? styles.reminderPillOn : styles.reminderPillOff
            }`}
          >
            {t(
              remindersOn
                ? "patients.sideCards.reminderStateOn"
                : "patients.sideCards.reminderStateOff",
            )}
          </span>
        </header>
        <p className={styles.aiText}>{reminderLine}</p>
        {reminderOutcome?.reason === "disabled" && (
          <p className={styles.reminderHint}>{t("patients.sideCards.reminderOffHint")}</p>
        )}
      </section>

      {/* WhatsApp recientes */}
      <section className={styles.sideCard}>
        <header className={styles.sideCardHead}>
          <h3 className={styles.sideCardTitle}>
            <MessageCircle size={13} strokeWidth={1.75} aria-hidden /> {t("patients.sideCards.recentWhatsApp")}
          </h3>
        </header>
        {!patientPhone ? (
          <div className={styles.waEmpty}>{t("patients.sideCards.noPhone")}</div>
        ) : waState === "loading" ? (
          <div className={styles.waEmpty}>{t("patients.sideCards.waLoading")}</div>
        ) : waState === "noAccess" ? (
          <div className={styles.waEmpty}>{t("patients.sideCards.waNoAccess")}</div>
        ) : waMessages.length === 0 ? (
          <div className={styles.waEmpty}>
            {t("patients.sideCards.noRecentMessages", { name: firstName })}
          </div>
        ) : (
          <ul className={styles.waList}>
            {waMessages.map((m) => (
              <li
                key={m.id}
                className={`${styles.waMsg} ${m.direction === "IN" ? styles.waMsgIn : ""} ${
                  m.isSystem ? styles.waMsgSystem : ""
                }`}
              >
                <span className={styles.waWho}>
                  {m.direction === "IN"
                    ? t("patients.sideCards.waFromPatient", { name: firstName })
                    : t("patients.sideCards.waFromClinic")}
                </span>
                {/* El rail recorta a una línea: el texto completo, en el title. */}
                <span className={styles.waBody} title={m.body}>
                  {m.body}
                </span>
                <span className={styles.waTime}>{WA_TIME_FMT.format(new Date(m.sentAt))}</span>
              </li>
            ))}
          </ul>
        )}
        {/* INICIAR la conversación — el hueco que faltaba. Hasta ahora, sin
            conversación previa esta tarjeta era un callejón sin salida: decía
            "sin mensajes" y "Abrir chat" llevaba a un Inbox vacío. La clínica no
            tenía NINGUNA forma de escribirle primero a un paciente.

            Solo aparece cuando de verdad se puede y hace falta:
              · con teléfono (sin él no hay WhatsApp posible);
              · sin acceso denegado al Inbox;
              · sin mensajes todavía — si ya hay conversación, "Abrir chat" es
                el camino y ofrecer las dos cosas sería ruido;
              · con permiso de envío ("inbox.send"), el mismo que deja responder.
            Qué se le puede mandar (y si la clínica tiene plantillas aprobadas)
            lo resuelve el modal contra el servidor: aquí no se adivina nada. */}
        {patientPhone && waState === "ready" && waMessages.length === 0 && canStartConversation && (
          <button
            type="button"
            className={`${styles.sideBtn} ${styles.primary} ${styles.fullWidth}`}
            onClick={() => setComposeOpen(true)}
          >
            <Send size={12} strokeWidth={2.25} aria-hidden />
            {t("patients.sideCards.startConversation")}
          </button>
        )}

        {/* Sin acceso al Inbox el enlace no lleva a ningún lado: se esconde. */}
        {patientPhone && waState !== "noAccess" && (
          <Link
            href={`/dashboard/inbox?patientId=${encodeURIComponent(patientId)}`}
            className={`${styles.sideBtn} ${styles.fullWidth}`}
            style={{ textDecoration: "none" }}
          >
            {t("patients.sideCards.openChat")}
          </Link>
        )}
      </section>

      {/* El modal se monta solo cuando se pide: su GET consulta citas y saldo, y
          no tiene por qué correr en cada apertura de la ficha. */}
      {composeOpen && (
        <StartConversationModal
          open={composeOpen}
          onOpenChange={setComposeOpen}
          patient={{ id: patientId, name: patientName, phone: patientPhone }}
          lockPatient
          /* Tras enviar, a la conversación. Se llega por ?patientId= y no por el
             id del hilo a propósito: el Inbox ya sabe abrir el hilo más reciente
             de un paciente al llegar así —y el que se acaba de enviar lo es—,
             así que no hace falta una segunda forma de llegar al mismo sitio.
             También cubre el caso en que el hilo no se pudo resolver. */
          onSent={() => router.push(`/dashboard/inbox?patientId=${encodeURIComponent(patientId)}`)}
          onOpenThread={() => router.push(`/dashboard/inbox?patientId=${encodeURIComponent(patientId)}`)}
        />
      )}
    </aside>
  );
}

/**
 * El renglón de "Reglas automáticas" a partir del veredicto del server.
 *
 * Los momentos se pintan en el orden en que los manda el cron (descendente:
 * "48 h, 24 h y 2 h antes"). Intl.ListFormat pone la conjunción del idioma
 * activo; si el runtime no la trae, cae a comas y se sigue entendiendo.
 */
function buildReminderLine(
  outcome: ReminderOutcome | null,
  name: string,
  t: ReturnType<typeof useT>,
  locale: string,
): string {
  if (!outcome) return t("patients.sideCards.reminderUnknown");

  if (outcome.reason === "disabled") {
    return t("patients.sideCards.reminderOff", { name });
  }
  // Único caso que llega aquí: la clínica manda por WhatsApp y no está
  // conectado (con canal de correo SIEMPRE hay canal, así que no hay "noChannel").
  if (outcome.reason === "noChannel") {
    return t("patients.sideCards.reminderNoWhatsapp", { name });
  }
  if (outcome.reason === "noContact") {
    const key =
      outcome.wanted.length > 1
        ? "reminderNoContact"
        : outcome.wanted[0] === "email"
        ? "reminderNoEmail"
        : "reminderNoPhone";
    return t(`patients.sideCards.${key}`, { name });
  }

  const parts = outcome.offsets.map((min) => {
    const h = reminderOffsetHours(min);
    return h !== null
      ? t("patients.sideCards.reminderHours", { h })
      : t("patients.sideCards.reminderMinutes", { m: min });
  });
  let when: string;
  try {
    when = new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(parts);
  } catch {
    when = parts.join(", ");
  }

  const key =
    outcome.channels.length > 1
      ? "reminderOnBoth"
      : outcome.channels[0] === "email"
      ? "reminderOnEmail"
      : "reminderOnWhatsapp";
  return t(`patients.sideCards.${key}`, { name, when });
}
