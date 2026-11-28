"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { type Dictionary, type TVars } from "@/i18n/t";
import { makeBarberT } from "@/lib/barber/i18n";
import { Banner, Btn, ErrorText, Field, SwitchRow, TextInput, apiCall, useSaving } from "../team/admin-ui";
import type { SaldoIaPanelDTO } from "@/lib/barber/saldo-ia-panel";
import { desgloseRecargaSaldoIa, SALDO_IA_IVA_PCT } from "@/lib/barber/saldo-ia-iva-core";
import s from "./saldo-ia.module.css";

/* ═══════════════════════════════════════════════════════════════════════
   /barber/saldo-ia — el monedero del bot (ws6-t8). Solo el Dueño.

   Ordenada por lo que pregunta el dueño: ¿cuánto tengo? · ¿cómo recargo? ·
   ¿y si se me olvida? (auto-recarga y aviso) · ¿en qué se fue?

   Los montos NO están escritos aquí: los límites y las sugerencias vienen
   del servidor (saldo-ia-core.ts), igual que el saldo. El navegador solo
   pide; el servidor decide cuánto y a qué barbería.
   ═══════════════════════════════════════════════════════════════════════ */

const Dict = createContext<Dictionary | null>(null);
type T = (key: string, vars?: TVars) => string;

function useSaldoT(): T {
  const dict = useContext(Dict);
  return useMemo(() => makeBarberT(dict ?? {}, "barber.saldoIa"), [dict]);
}

export interface SaldoIaScreenProps {
  dict: Dictionary;
  locale: string;
  timezone?: string | null;
  inicial: SaldoIaPanelDTO;
}

export function SaldoIaScreen(props: SaldoIaScreenProps) {
  return (
    <Dict.Provider value={props.dict}>
      <Pantalla {...props} />
    </Dict.Provider>
  );
}

function usePesos(locale: string) {
  return useMemo(() => {
    const f = new Intl.NumberFormat(locale === "en" ? "en-US" : "es-MX", { style: "currency", currency: "MXN" });
    return (cents: number) => f.format((Number(cents) || 0) / 100);
  }, [locale]);
}

function fecha(iso: string, locale: string, timeZone?: string | null): string {
  if (!iso) return "";
  try {
    return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

type Retorno = "ok" | "pending" | "cancelled" | "error" | "card" | "cardCancelled" | null;

function Pantalla({ locale, timezone, inicial }: SaldoIaScreenProps) {
  const t = useSaldoT();
  const pesos = usePesos(locale);
  const [estado, setEstado] = useState<SaldoIaPanelDTO>(inicial);
  const [retorno, setRetorno] = useState<Retorno>(null);
  const { saving, error, setError, run } = useSaving();

  const recargar = async () => {
    const nuevo = await apiCall<SaldoIaPanelDTO>("/api/barber/saldo-ia");
    setEstado(nuevo);
  };

  // Vuelta de Stripe / Mercado Pago: se confirma con el servidor (mismo
  // candado que el webhook) y se limpia la URL para que recargar la página
  // no lo repita.
  const hecho = useRef(false);
  useEffect(() => {
    if (hecho.current) return;
    hecho.current = true;
    const q = new URLSearchParams(window.location.search);
    const recarga = q.get("recarga");
    const tarjeta = q.get("tarjeta");
    const sesion = q.get("sesion");
    if (!recarga && !tarjeta) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (recarga === "cancelada") return setRetorno("cancelled");
    if (recarga === "error") return setRetorno("error");
    if (recarga === "pendiente") return setRetorno("pending");
    if (tarjeta === "cancelada") return setRetorno("cardCancelled");
    void (async () => {
      try {
        if (sesion) {
          const r = await apiCall<{ tipo: string; abonado?: boolean; guardada?: boolean }>("/api/barber/saldo-ia/stripe/confirmar", {
            method: "POST",
            json: { sesion },
          });
          setRetorno(r.tipo === "tarjeta" ? "card" : r.tipo === "pendiente" ? "pending" : "ok");
        } else {
          // Sin sesión de Stripe = vuelta de Mercado Pago: el abono lo hace su aviso.
          setRetorno(tarjeta ? "card" : "pending");
        }
        await recargar();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!estado.listo) {
    return (
      <div className={s.page}>
        <Encabezado t={t} />
        <Banner>{t("notReady")}</Banner>
      </div>
    );
  }

  const cero = estado.saldoCents <= 0;
  return (
    <div className={s.page}>
      <Encabezado t={t} />

      {retorno ? <Banner tone={retorno === "error" ? "danger" : undefined}>{t(`returns.${retorno}`)}</Banner> : null}
      {estado.status === "SUSPENDED" ? <Banner tone="danger">{t("suspended")}</Banner> : null}
      {estado.saldoBajo && estado.status !== "SUSPENDED" ? <Banner>{t("low")}</Banner> : null}
      {estado.autoRecarga.detenidaPorFallos ? (
        <Banner tone="danger">{t("autoStopped", { count: estado.autoRecarga.fallos })}</Banner>
      ) : null}
      {error ? <ErrorText>{error}</ErrorText> : null}

      <div className={s.grid}>
        {/* ── ¿Cuánto tengo? ─────────────────────────────────────── */}
        <section className={s.card}>
          <h2 className={s.cardTitle}>{t("balance.title")}</h2>
          <p className={s.balance} data-low={estado.saldoBajo ? "true" : "false"} data-zero={cero ? "true" : "false"}>
            {pesos(estado.saldoCents)}
          </p>
          <p className={s.hint}>
            {estado.regalo.dadoEn
              ? t("balance.gift", { amount: pesos(estado.regalo.cents) })
              : t("balance.giftPending", { amount: pesos(estado.regalo.cents) })}
          </p>
          <p className={s.hint}>{t("balance.empty")}</p>
          <p className={s.hint}>{t("balance.shared")}</p>
        </section>

        <Recargar estado={estado} t={t} pesos={pesos} onError={setError} />

        <AutoRecarga estado={estado} t={t} pesos={pesos} saving={saving} run={run} onCambio={setEstado} />

        <AvisoBajo estado={estado} t={t} saving={saving} run={run} onCambio={setEstado} />

        <Consumo estado={estado} t={t} pesos={pesos} />

        <Historial estado={estado} t={t} pesos={pesos} locale={locale} timezone={timezone} />
      </div>
    </div>
  );
}

function Encabezado({ t }: { t: T }) {
  return (
    <header className={s.header}>
      <div>
        <Link href="/barber/whatsapp" className={s.back}>
          <ArrowLeft size={13} aria-hidden />
          {t("back")}
        </Link>
        <h1 className={s.title}>{t("title")}</h1>
        <p className={s.subtitle}>{t("subtitle")}</p>
      </div>
    </header>
  );
}

/* ── ¿Cómo recargo? ─────────────────────────────────────────────────── */

function Recargar({
  estado,
  t,
  pesos,
  onError,
}: {
  estado: SaldoIaPanelDTO;
  t: T;
  pesos: (c: number) => string;
  onError: (m: string | null) => void;
}) {
  const sugeridas = estado.limites.sugeridasCents;
  const [elegido, setElegido] = useState<number>(sugeridas[1] ?? sugeridas[0] ?? estado.limites.minCents);
  const [otro, setOtro] = useState("");
  const [yendo, setYendo] = useState(false);
  const [spei, setSpei] = useState(false);
  const [rastreo, setRastreo] = useState("");
  const [avisado, setAvisado] = useState(false);

  const monto = otro.trim() ? Math.round(Number(otro) * 100) : elegido;
  const valido = Number.isInteger(monto) && monto >= estado.limites.minCents && monto <= estado.limites.maxCents;
  const limites = { min: pesos(estado.limites.minCents), max: pesos(estado.limites.maxCents) };
  // ws6-t5 · D2: la recarga es + IVA; el total se ve ANTES de pagar.
  const desglose = valido ? desgloseRecargaSaldoIa(monto) : null;
  const m = estado.metodos;
  const hayMetodo = m.tarjeta || m.mercadoPago || m.spei.disponible;
  const bloqueado = estado.status === "SUSPENDED";

  const ir = async (url: string) => {
    if (!valido) return onError(t("topup.invalid", limites));
    onError(null);
    setYendo(true);
    try {
      const r = await apiCall<{ url?: string; initPoint?: string }>(url, { method: "POST", json: { amountCents: monto } });
      const destino = r.url ?? r.initPoint;
      if (destino) window.location.assign(destino);
      else setYendo(false);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
      setYendo(false);
    }
  };

  const avisarSpei = async () => {
    if (!valido) return onError(t("topup.invalid", limites));
    onError(null);
    setYendo(true);
    try {
      await apiCall("/api/barber/saldo-ia/spei", { method: "POST", json: { amountCents: monto, referencia: rastreo } });
      setAvisado(true);
      setRastreo("");
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setYendo(false);
    }
  };

  return (
    <section className={s.card}>
      <h2 className={s.cardTitle}>{t("topup.title")}</h2>
      <p className={s.hint}>{t("topup.plusIva", { pct: SALDO_IA_IVA_PCT })}</p>
      {!hayMetodo ? <p className={s.hint}>{t("topup.noMethods")}</p> : null}
      <div className={s.amounts} role="group" aria-label={t("topup.amountLabel")}>
        {sugeridas.map((c) => (
          <button
            key={c}
            type="button"
            className={s.amount}
            aria-pressed={!otro.trim() && elegido === c}
            onClick={() => {
              setElegido(c);
              setOtro("");
            }}
          >
            {pesos(c)}
          </button>
        ))}
      </div>
      <Field label={t("topup.other")} hint={t("topup.limits", limites)}>
        {(id) => (
          <TextInput
            id={id}
            type="number"
            inputMode="decimal"
            min={estado.limites.minCents / 100}
            max={estado.limites.maxCents / 100}
            value={otro}
            onChange={(e) => setOtro(e.target.value)}
          />
        )}
      </Field>
      {desglose ? (
        <p className={s.hint} data-recarga-total aria-live="polite">
          {t("topup.breakdown", { saldo: pesos(desglose.saldoCents), pct: SALDO_IA_IVA_PCT, iva: pesos(desglose.ivaCents), total: pesos(desglose.totalCents) })}
        </p>
      ) : null}
      <div className={s.actions}>
        {m.tarjeta ? (
          <Btn variant="primary" disabled={yendo || bloqueado || !valido} onClick={() => void ir("/api/barber/saldo-ia/stripe/checkout")}>
            {yendo ? t("topup.redirecting") : t("topup.card")}
          </Btn>
        ) : null}
        {m.mercadoPago ? (
          <Btn disabled={yendo || bloqueado || !valido} onClick={() => void ir("/api/barber/saldo-ia/mercadopago/checkout")}>
            {t("topup.mp")}
          </Btn>
        ) : null}
        {m.spei.disponible ? (
          <Btn variant="ghost" disabled={bloqueado} onClick={() => setSpei((v) => !v)} aria-expanded={spei}>
            {t("topup.spei")}
          </Btn>
        ) : null}
      </div>
      {spei && m.spei.disponible ? (
        <div className={s.card} style={{ padding: 14 }}>
          <h3 className={s.cardTitle} style={{ fontSize: 14 }}>{t("spei.title")}</h3>
          <p className={s.hint}>{t("spei.intro", { total: desglose ? pesos(desglose.totalCents) : "—", saldo: desglose ? pesos(desglose.saldoCents) : "—" })}</p>
          <dl className={s.speiBox}>
            <dt>{t("spei.beneficiary")}</dt>
            <dd>{m.spei.beneficiario}</dd>
            {m.spei.banco ? (
              <>
                <dt>{t("spei.bank")}</dt>
                <dd>{m.spei.banco}</dd>
              </>
            ) : null}
            <dt>{t("spei.clabe")}</dt>
            <dd>{m.spei.clabe}</dd>
            {m.spei.referencia ? (
              <>
                <dt>{t("spei.reference")}</dt>
                <dd>{m.spei.referencia}</dd>
              </>
            ) : null}
          </dl>
          {avisado ? (
            <Banner>{t("spei.sent")}</Banner>
          ) : (
            <div className={s.row2}>
              <Field label={t("spei.trackingLabel")}>
                {(id) => <TextInput id={id} value={rastreo} maxLength={60} onChange={(e) => setRastreo(e.target.value)} />}
              </Field>
              <Btn variant="primary" disabled={yendo || !valido || rastreo.trim().length < 4} onClick={() => void avisarSpei()}>
                {t("spei.send", { amount: desglose ? pesos(desglose.totalCents) : "—" })}
              </Btn>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

/** «$200.00 de saldo + IVA = $232.00 por recarga» (ws6-t5 · D2). */
function autoHint(cents: number, t: T, pesos: (c: number) => string): string {
  if (!Number.isInteger(cents) || cents <= 0) return pesos(0);
  const d = desgloseRecargaSaldoIa(cents);
  return t("auto.amountHint", { amount: pesos(d.saldoCents), total: pesos(d.totalCents) });
}

/* ── ¿Y si se me olvida? ────────────────────────────────────────────── */

type Run = (fn: () => Promise<void>) => Promise<boolean>;

function AutoRecarga({
  estado,
  t,
  pesos,
  saving,
  run,
  onCambio,
}: {
  estado: SaldoIaPanelDTO;
  t: T;
  pesos: (c: number) => string;
  saving: boolean;
  run: Run;
  onCambio: (e: SaldoIaPanelDTO) => void;
}) {
  const a = estado.autoRecarga;
  const [monto, setMonto] = useState(String((a.montoCents || estado.limites.sugeridasCents[1] || 0) / 100));
  const [umbral, setUmbral] = useState(String(a.umbralCents / 100));
  const [guardado, setGuardado] = useState(false);

  const guardar = (extra?: { autoRecarga?: boolean }) =>
    void run(async () => {
      const r = await apiCall<SaldoIaPanelDTO>("/api/barber/saldo-ia", {
        method: "PATCH",
        json: { montoCents: Math.round(Number(monto) * 100), umbralCents: Math.round(Number(umbral) * 100), ...(extra ?? {}) },
      });
      onCambio(r);
      setGuardado(true);
    });

  const tarjeta = () =>
    void run(async () => {
      const r = await apiCall<{ url: string }>("/api/barber/saldo-ia/stripe/tarjeta", { method: "POST" });
      window.location.assign(r.url);
    });

  const quitar = () => {
    if (!window.confirm(t("auto.removeConfirm"))) return;
    void run(async () => {
      await apiCall("/api/barber/saldo-ia/stripe/tarjeta", { method: "DELETE" });
      onCambio(await apiCall<SaldoIaPanelDTO>("/api/barber/saldo-ia"));
    });
  };

  return (
    <section className={s.card}>
      <h2 className={s.cardTitle}>{t("auto.title")}</h2>
      <p className={s.hint}>{t("auto.hint")}</p>
      {a.tarjeta ? (
        <div className={s.item}>
          <span className={s.itemTitle}>
            {t("auto.card", { brand: (a.tarjeta.brand ?? "").toUpperCase(), last4: a.tarjeta.last4 ?? "••••" })}
          </span>
          <span className={s.actions}>
            {estado.metodos.tarjeta ? (
              <Btn size="sm" variant="ghost" disabled={saving} onClick={tarjeta}>
                {t("auto.changeCard")}
              </Btn>
            ) : null}
            <Btn size="sm" variant="ghost" disabled={saving} onClick={quitar}>
              {t("auto.removeCard")}
            </Btn>
          </span>
        </div>
      ) : (
        <div className={s.item}>
          <span className={s.itemSub}>{t("auto.noCard")}</span>
          {estado.metodos.tarjeta ? (
            <Btn size="sm" disabled={saving} onClick={tarjeta}>
              {t("auto.saveCard")}
            </Btn>
          ) : null}
        </div>
      )}
      <SwitchRow
        title={t("auto.switch")}
        hint={a.activa ? (a.enPausaPorIva ? t("auto.pausedIva") : t("auto.switchOn")) : t("auto.switchOff")}
        checked={a.activa}
        disabled={saving || !a.tarjeta || estado.status === "SUSPENDED"}
        onChange={(next) => guardar({ autoRecarga: next })}
      />
      <div className={s.campos}>
        <Field label={t("auto.amountLabel")} hint={autoHint(Math.round(Number(monto) * 100), t, pesos)}>
          {(id) => (
            <TextInput
              id={id}
              type="number"
              inputMode="numeric"
              min={estado.limites.minCents / 100}
              max={estado.limites.maxCents / 100}
              value={monto}
              onChange={(e) => {
                setMonto(e.target.value);
                setGuardado(false);
              }}
            />
          )}
        </Field>
        <Field label={t("auto.thresholdLabel")} hint={pesos(Math.round(Number(umbral) * 100))}>
          {(id) => (
            <TextInput
              id={id}
              type="number"
              inputMode="numeric"
              min={0}
              max={estado.limites.umbralMaxCents / 100}
              value={umbral}
              onChange={(e) => {
                setUmbral(e.target.value);
                setGuardado(false);
              }}
            />
          )}
        </Field>
      </div>
      {a.enPausaPorIva ? (
        <p className={s.hint} role="status" data-auto-pausa-iva>
          {t("auto.pausedIvaHint")}
        </p>
      ) : null}
      {a.ultimoError && a.fallos > 0 ? <p className={s.hint}>{t("auto.lastError", { error: a.ultimoError })}</p> : null}
      <div className={s.actions}>
        <Btn disabled={saving} onClick={() => guardar()}>
          {saving ? t("saving") : guardado ? t("saved") : t("save")}
        </Btn>
      </div>
    </section>
  );
}

function AvisoBajo({
  estado,
  t,
  saving,
  run,
  onCambio,
}: {
  estado: SaldoIaPanelDTO;
  t: T;
  saving: boolean;
  run: Run;
  onCambio: (e: SaldoIaPanelDTO) => void;
}) {
  const [valor, setValor] = useState(String(estado.avisoSaldoBajoCents / 100));
  const [guardado, setGuardado] = useState(false);
  return (
    <section className={s.card}>
      <h2 className={s.cardTitle}>{t("alert.title")}</h2>
      <p className={s.hint}>{t("alert.hint")}</p>
      <div className={s.row2}>
        <Field label={t("alert.label")}>
          {(id) => (
            <TextInput
              id={id}
              type="number"
              inputMode="numeric"
              min={0}
              max={estado.limites.umbralMaxCents / 100}
              value={valor}
              onChange={(e) => {
                setValor(e.target.value);
                setGuardado(false);
              }}
            />
          )}
        </Field>
        <Btn
          disabled={saving}
          onClick={() =>
            void run(async () => {
              const r = await apiCall<SaldoIaPanelDTO>("/api/barber/saldo-ia", {
                method: "PATCH",
                json: { avisoSaldoBajoCents: Math.round(Number(valor) * 100) },
              });
              onCambio(r);
              setGuardado(true);
            })
          }
        >
          {saving ? t("saving") : guardado ? t("saved") : t("save")}
        </Btn>
      </div>
    </section>
  );
}

/* ── ¿En qué se fue? ────────────────────────────────────────────────── */

function Consumo({ estado, t, pesos }: { estado: SaldoIaPanelDTO; t: T; pesos: (c: number) => string }) {
  const c = estado.consumo;
  const max = Math.max(1, ...c.porDia.map((d) => d.cents));
  return (
    <section className={`${s.card} ${s.wide}`}>
      <h2 className={s.cardTitle}>{t("usage.title", { days: c.dias })}</h2>
      {c.totalCents <= 0 ? (
        <p className={s.hint}>{t("usage.empty")}</p>
      ) : (
        <>
          <div className={s.total}>
            <span>{t("usage.total")}</span>
            <strong>{pesos(c.totalCents)}</strong>
          </div>
          <ul className={s.list}>
            {c.porConcepto.map((r) => (
              <li key={r.concepto} className={s.item}>
                <span className={s.itemMain}>
                  <span className={s.itemTitle}>{t(`concept.${r.concepto}`)}</span>
                  <span className={s.itemSub}>{t("usage.times", { count: r.veces })}</span>
                </span>
                <span className={s.money}>{pesos(r.cents)}</span>
              </li>
            ))}
          </ul>
          {c.noCobradoCents > 0 ? <p className={s.hint}>{t("usage.notCharged", { amount: pesos(c.noCobradoCents) })}</p> : null}
          {c.porDia.length > 1 ? (
            <>
              <p className={s.sub}>{t("usage.byDay")}</p>
              <div className={s.bars} aria-hidden>
                {c.porDia.map((d) => (
                  <span key={d.dia} className={s.bar} style={{ height: `${Math.max(4, (d.cents / max) * 100)}%` }} title={`${d.dia}: ${pesos(d.cents)}`} />
                ))}
              </div>
            </>
          ) : null}
          {c.porSede.length > 1 ? (
            <>
              <p className={s.sub}>{t("usage.byBranch")}</p>
              <ul className={s.list}>
                {c.porSede.map((r) => (
                  <li key={r.sedeId} className={s.item}>
                    <span className={s.itemTitle}>{r.nombre}</span>
                    <span className={s.money}>{pesos(r.cents)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
    </section>
  );
}

function Historial({
  estado,
  t,
  pesos,
  locale,
  timezone,
}: {
  estado: SaldoIaPanelDTO;
  t: T;
  pesos: (c: number) => string;
  locale: string;
  timezone?: string | null;
}) {
  return (
    <>
      <section className={s.card}>
        <h2 className={s.cardTitle}>{t("history.topups")}</h2>
        {estado.recargas.length === 0 ? (
          <p className={s.hint}>{t("history.topupsEmpty")}</p>
        ) : (
          <ul className={s.list}>
            {estado.recargas.map((r) => (
              <li key={r.id} className={s.item}>
                <span className={s.itemMain}>
                  <span className={s.itemTitle}>{t(`via.${r.via}`)}</span>
                  <span className={s.itemSub}>
                    {fecha(r.paidAt ?? r.createdAt, locale, timezone)}
                    {r.speiReference ? ` · ${r.speiReference}` : ""}
                  </span>
                </span>
                <span className={s.pill} data-status={r.status}>
                  {t(`status.${r.status}`)}
                </span>
                <span className={s.money} data-sign="+">
                  {pesos(r.amountCents)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className={s.card}>
        <h2 className={s.cardTitle}>{t("history.moves")}</h2>
        {estado.movimientos.length === 0 ? (
          <p className={s.hint}>{t("history.movesEmpty")}</p>
        ) : (
          <ul className={s.list}>
            {estado.movimientos.map((m) => (
              <li key={m.id} className={s.item}>
                <span className={s.itemMain}>
                  <span className={s.itemTitle}>{m.tipo === "CHARGE" && m.concepto ? t(`concept.${m.concepto}`) : t(`via.${m.via}`)}</span>
                  <span className={s.itemSub}>{fecha(m.createdAt, locale, timezone)}</span>
                </span>
                <span className={s.money} data-sign={m.amountCents > 0 ? "+" : "-"}>
                  {m.amountCents > 0 ? "+" : ""}
                  {pesos(m.amountCents)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
