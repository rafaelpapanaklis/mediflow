"use client";

import { fechaHoraCliente } from "@/lib/barber/hora-cliente";
import { useCallback, useMemo, useState } from "react";
import { CalendarPlus, KeyRound, LogOut, MessageCircle } from "lucide-react";
import { getBarberDict, getBarberT } from "@/i18n/dictionaries/barber";
import type { Dictionary } from "@/i18n/t";
import { StarsCard, StarsDetails, starsT } from "@/components/barber/stars/stars-card";
import type { PortalPayload, PortalShopDTO } from "@/lib/barber/client-portal";
import { formatBarberPhone } from "@/lib/barber/phone-format";
import { ReschedulePicker } from "./reschedule-picker";
import { PortalCambiarContrasena } from "./portal-cambiar-contrasena";

/* ═══════════════════════════════════════════════════════════════════════
   El portal del cliente ya identificado.

   Todo lo que se pinta viene de loadPortalData(), que filtra SIEMPRE por
   (clientId de la cookie firmada + barbershopId del slug). Este componente
   no manda ningún id de cliente a ningún lado: no tiene forma de pedir los
   datos de otra persona ni de otra barbería.

   Las fotos que llegan aquí son SOLO las que la barbería marcó
   visibleToClient — el filtro está en la búsqueda, no en el render.
   ═══════════════════════════════════════════════════════════════════════ */

type TabId = "estrellas" | "citas" | "visitas" | "pagos";

export function PortalClient({
  slug,
  shop,
  initial,
  password = null,
}: {
  slug: string;
  shop: PortalShopDTO;
  initial: PortalPayload;
  /**
   * «Cambiar mi contraseña» (ws6-t2). null = sin el SQL de la contraseña: no
   * se enseña. `has`: ¿ya tiene una? (si entró con código y nunca puso, no
   * se le pide la actual). `min`: PORTAL_PASSWORD_MIN.
   */
  password?: { has: boolean; min: number } | null;
}) {
  const t = useMemo(() => getBarberT(shop.locale), [shop.locale]);
  const st = useMemo(
    () => starsT(((getBarberDict(shop.locale).barber as Dictionary).estrellas ?? {}) as Dictionary),
    [shop.locale],
  );
  const locale = shop.locale === "en" ? "en-US" : "es-MX";

  const [data, setData] = useState<PortalPayload>(initial);
  const [tab, setTab] = useState<TabId>("citas");
  const starsOn = Boolean(initial.stars?.enabled);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);
  // Tras poner la primera, ya la tiene: la siguiente vez se pide la actual.
  const [hasPassword, setHasPassword] = useState(password?.has === true);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // La cita a la que se le está eligiendo otro horario (ws6-t4).
  const [rescheduleId, setRescheduleId] = useState<string | null>(null);

  const money = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "MXN",
        maximumFractionDigits: 0,
      }),
    [locale],
  );

  // m16 (ws6-t1): la hora con la forma del panel.
  const fmtWhen = useCallback(
    (iso: string) => fechaHoraCliente(iso, shop.timezone, shop.locale),
    [shop.locale, shop.timezone],
  );

  const fmtDay = useCallback(
    (iso: string) =>
      new Intl.DateTimeFormat(locale, {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: shop.timezone,
      }).format(new Date(iso)),
    [locale, shop.timezone],
  );

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/barber/portal/${slug}/data`, { cache: "no-store" });
      if (res.status === 401) {
        window.location.reload(); // la sesión venció mientras estaba abierto
        return;
      }
      const fresh = await res.json().catch(() => null);
      if (res.ok && fresh) setData(fresh as PortalPayload);
    } catch {
      // Sin red: se queda con lo que ya tiene en pantalla.
    }
  }, [slug]);

  const act = async (id: string, accion: "cancelar" | "reagendar") => {
    setError(null);
    setNotice(null);
    setBusyId(id);
    try {
      const res = await fetch(`/api/barber/portal/${slug}/citas/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accion }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error ?? t("barber.reserva.errores.generico"));
        return;
      }
      if (accion === "reagendar") setNotice(t("barber.reserva.portal.citas.reagendarEnviado"));
      await refresh();
    } catch {
      setError(t("barber.reserva.errores.sinRed"));
    } finally {
      setBusyId(null);
      setConfirmId(null);
    }
  };

  const logout = async () => {
    try {
      await fetch(`/api/barber/portal/${slug}/session`, { method: "DELETE" });
    } catch {
      // Aunque falle la llamada, se recarga: la pantalla no puede quedarse
      // atorada en "cerrando sesión".
    }
    window.location.reload();
  };

  const waHref = shop.phone
    ? `https://wa.me/52${shop.phone.replace(/\D/g, "").slice(-10)}`
    : null;

  const stamps = Array.from({ length: data.client.loyaltyGoal }, (_, i) => i);

  return (
    <div>
      <header className="dcb-head" style={{ justifyContent: "space-between" }}>
        <div>
          <h1 className="dcb-head__name">
            {t("barber.reserva.portal.hola", { nombre: data.client.name.split(" ")[0] })}
          </h1>
          <p className="dcb-head__meta">{shop.branchName ? `${shop.name} · ${shop.branchName}` : shop.name}</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
          {password && !changingPassword ? (
            <button
              type="button"
              className="dcb-btn dcb-btn--ghost dcb-btn--sm"
              onClick={() => setChangingPassword(true)}
              data-portal-accion="cambiar-contrasena"
            >
              <KeyRound size={15} /> {t("barber.reserva.portalCuenta.cambiar.abrir")}
            </button>
          ) : null}
          <button type="button" className="dcb-btn dcb-btn--ghost dcb-btn--sm" onClick={() => void logout()}>
            <LogOut size={15} /> {t("barber.reserva.portal.nav.salir")}
          </button>
        </div>
      </header>

      {password && changingPassword ? (
        <PortalCambiarContrasena
          slug={slug}
          shop={shop}
          mode="voluntario"
          passwordMin={password.min}
          askCurrent={hasPassword}
          onCancel={() => setChangingPassword(false)}
          onDone={() => setHasPassword(true)}
        />
      ) : null}

      {error ? (
        <p className="dcb-alert dcb-alert--error" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? <p className="dcb-alert dcb-alert--ok">{notice}</p> : null}

      {/* ── Mis estrellas ───────────────────────────────────────────── */}
      {data.stars?.enabled ? (
        <div style={{ margin: "0 0 18px" }}>
          <StarsCard view={data.stars} t={st} audience="client" locale={shop.locale} />
        </div>
      ) : data.stars ? null : (
      <section className="dcb-loyalty">
        <p className="dcb-section" style={{ margin: 0 }}>
          {t("barber.reserva.portal.lealtad.title")}
        </p>
        <p style={{ margin: "6px 0 0", fontSize: 16, fontWeight: 700 }}>
          {data.client.freeCutReady
            ? t("barber.reserva.portal.lealtad.listo")
            : t("barber.reserva.portal.lealtad.falta", {
                n: Math.max(0, data.client.loyaltyGoal - data.client.loyaltyCount),
              })}
        </p>
        <p className="dcb-help" style={{ margin: "4px 0 0" }}>
          {t("barber.reserva.portal.lealtad.progreso", {
            n: data.client.loyaltyCount,
            meta: data.client.loyaltyGoal,
          })}
          {data.client.freeCutReady ? ` · ${t("barber.reserva.portal.lealtad.comoFunciona")}` : ""}
        </p>
        <div className="dcb-loyalty__stamps" aria-hidden="true">
          {stamps.map((i) => (
            <span
              key={i}
              className={
                "dcb-loyalty__stamp" + (i < data.client.loyaltyCount ? " dcb-loyalty__stamp--on" : "")
              }
            />
          ))}
        </div>
      </section>
      )}

      {/* ── Membresía ───────────────────────────────────────────────── */}
      {data.membership ? (
        <section className="dcb-card" style={{ marginBottom: 18 }}>
          <p className="dcb-section" style={{ margin: "0 0 8px" }}>
            {t("barber.reserva.portal.membresia.title")}
          </p>
          <div className="dcb-kv">
            <span>{data.membership.name}</span>
            <b>{t("barber.reserva.portal.membresia.vigencia", { fecha: fmtDay(data.membership.endAt) })}</b>
          </div>
          <div className="dcb-kv">
            <span>
              {data.membership.cutsLeft === null
                ? t("barber.reserva.portal.membresia.cortesIlimitados")
                : t("barber.reserva.portal.membresia.cortes", { count: data.membership.cutsLeft })}
            </span>
            <b>{data.membership.status === "ACTIVE" ? "✓" : "—"}</b>
          </div>
        </section>
      ) : null}

      {/* ── Pestañas ────────────────────────────────────────────────── */}
      <div className="dcb-tabs" role="tablist">
        {((starsOn ? ["citas", "estrellas", "visitas", "pagos"] : ["citas", "visitas", "pagos"]) as TabId[]).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={"dcb-tab" + (tab === id ? " dcb-tab--on" : "")}
            onClick={() => setTab(id)}
          >
            {id === "estrellas" ? st("card.title") : t(`barber.reserva.portal.nav.${id}`)}
          </button>
        ))}
      </div>

      {/* ── Próximas citas ──────────────────────────────────────────── */}
      {tab === "citas" ? (
        <section>
          {data.upcoming.length === 0 ? (
            <div className="dcb-empty">
              <p style={{ margin: "0 0 14px" }}>{t("barber.reserva.portal.citas.vacio")}</p>
              <a className="dcb-btn dcb-btn--primary" href={`/b/${slug}/reservar`}>
                <CalendarPlus size={16} /> {t("barber.reserva.portal.citas.reservar")}
              </a>
            </div>
          ) : (
            <>
              {data.upcoming.map((a) => (
                <article className="dcb-appt" key={a.id}>
                  <div className="dcb-appt__row">
                    <div>
                      <p className="dcb-appt__when">{fmtWhen(a.startAt)}</p>
                      <p className="dcb-appt__meta">
                        {a.barberName
                          ? t("barber.reserva.portal.citas.conBarbero", { barbero: a.barberName })
                          : t("barber.reserva.confirmacion.cualquierBarbero")}
                        {" · "}
                        {a.services.map((s) => s.name).join(" + ")}
                      </p>
                      {a.deposit ? (
                        <p className="dcb-appt__meta">
                          {t("barber.reserva.portal.citas.anticipo")}: {money.format(a.deposit.amount)}
                        </p>
                      ) : null}
                    </div>
                    <span style={{ textAlign: "right", flex: "0 0 auto" }}>
                      <span
                        className={
                          "dcb-badge " +
                          (a.status === "CONFIRMED" ? "dcb-badge--ok" : "dcb-badge--pending")
                        }
                      >
                        {t(`barber.reserva.portal.citas.estado.${a.status}`)}
                      </span>
                      <b style={{ display: "block", marginTop: 6, fontSize: 15 }}>
                        {money.format(a.total)}
                      </b>
                    </span>
                  </div>

                  <div className="dcb-appt__actions">
                    {a.canCancel ? (
                      confirmId === a.id ? (
                        <>
                          <button
                            type="button"
                            className="dcb-btn dcb-btn--primary dcb-btn--sm"
                            disabled={busyId === a.id}
                            onClick={() => void act(a.id, "cancelar")}
                          >
                            {busyId === a.id
                              ? t("barber.reserva.portal.citas.cancelando")
                              : t("barber.reserva.portal.citas.confirmarCancelar")}
                          </button>
                          <button
                            type="button"
                            className="dcb-btn dcb-btn--ghost dcb-btn--sm"
                            onClick={() => setConfirmId(null)}
                          >
                            ✕
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="dcb-btn dcb-btn--ghost dcb-btn--sm"
                          onClick={() => setConfirmId(a.id)}
                        >
                          {t("barber.reserva.portal.citas.cancelar")}
                        </button>
                      )
                    ) : (
                      <span className="dcb-help">{t("barber.reserva.portal.citas.noSePuedeCancelar")}</span>
                    )}

                    {/* Cambiar horario de verdad (ws6-t4): misma regla que cancelar. */}
                    {a.canReschedule && rescheduleId !== a.id ? (
                      <button
                        type="button"
                        className="dcb-btn dcb-btn--ghost dcb-btn--sm"
                        disabled={busyId === a.id}
                        onClick={() => {
                          setError(null);
                          setNotice(null);
                          setRescheduleId(a.id);
                        }}
                        data-reagendar-abrir
                      >
                        {t("barber.espera.reagendar.abrir")}
                      </button>
                    ) : null}

                    {waHref ? (
                      <a
                        className="dcb-btn dcb-btn--ghost dcb-btn--sm"
                        href={waHref}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <MessageCircle size={15} /> {t("barber.reserva.portal.citas.escribirWhatsapp")}
                      </a>
                    ) : null}
                  </div>
                  {a.pendingReschedule ? (
                    <p className="dcb-help" style={{ marginTop: 8 }} data-reagendar-pendiente>
                      {t("barber.espera.reagendar.pendiente", { when: fmtWhen(a.pendingReschedule) })}
                    </p>
                  ) : null}
                  {rescheduleId === a.id ? (
                    <ReschedulePicker
                      slug={slug}
                      appointmentId={a.id}
                      locale={shop.locale}
                      timezone={shop.timezone}
                      needsApproval={data.policy.rescheduleNeedsApproval === true}
                      onCancel={() => setRescheduleId(null)}
                      onDone={(mode, startAt) => {
                        setRescheduleId(null);
                        setNotice(
                          mode === "moved"
                            ? t("barber.espera.reagendar.movida", { when: fmtWhen(startAt) })
                            : mode === "requested"
                              ? t("barber.espera.reagendar.pedida", { when: fmtWhen(startAt) })
                              : t("barber.reserva.portal.citas.reagendarEnviado"),
                        );
                        void refresh();
                      }}
                    />
                  ) : null}
                </article>
              ))}
              <a className="dcb-btn dcb-btn--primary" href={`/b/${slug}/reservar`} style={{ marginTop: 8 }}>
                <CalendarPlus size={16} /> {t("barber.reserva.portal.citas.reservar")}
              </a>
            </>
          )}
        </section>
      ) : null}

      {/* ── Estrellas: bonos, regla e historial ─────────────────────── */}
      {tab === "estrellas" && data.stars ? (
        <section>
          <StarsDetails
            view={data.stars}
            t={st}
            audience="client"
            locale={shop.locale}
            timezone={shop.timezone}
          />
        </section>
      ) : null}

      {/* ── Historial de visitas ────────────────────────────────────── */}
      {tab === "visitas" ? (
        <section>
          {data.history.length === 0 && data.gallery.length === 0 ? (
            <p className="dcb-empty">{t("barber.reserva.portal.visitas.vacio")}</p>
          ) : null}

          {data.history.map((v) => (
            <article className="dcb-appt" key={v.id}>
              <div className="dcb-appt__row">
                <div>
                  <p className="dcb-appt__when">{fmtDay(v.startAt)}</p>
                  <p className="dcb-appt__meta">
                    {v.barberName
                      ? t("barber.reserva.portal.citas.conBarbero", { barbero: v.barberName })
                      : ""}
                    {v.barberName && v.services.length ? " · " : ""}
                    {v.services.map((s) => s.name).join(" + ")}
                  </p>
                </div>
                <span className="dcb-badge dcb-badge--neutral">{money.format(v.total)}</span>
              </div>
              {v.photos.length > 0 ? (
                <>
                  <p className="dcb-help" style={{ marginTop: 10 }}>
                    {t("barber.reserva.portal.visitas.fotos")}
                  </p>
                  <div className="dcb-photos">
                    {v.photos.map((p) => (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img key={p.id} src={p.url} alt="" loading="lazy" />
                    ))}
                  </div>
                </>
              ) : null}
            </article>
          ))}

          {data.gallery.length > 0 ? (
            <>
              <p className="dcb-section">{t("barber.reserva.portal.visitas.galeria")}</p>
              <div className="dcb-photos">
                {data.gallery.map((p) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={p.id} src={p.url} alt="" loading="lazy" />
                ))}
              </div>
            </>
          ) : null}
        </section>
      ) : null}

      {/* ── Pagos ───────────────────────────────────────────────────── */}
      {tab === "pagos" ? (
        <section>
          {data.payments.length === 0 ? (
            <p className="dcb-empty">{t("barber.reserva.portal.pagos.vacio")}</p>
          ) : (
            data.payments.map((p) => (
              <article className="dcb-appt" key={p.id}>
                <div className="dcb-appt__row">
                  <p className="dcb-appt__when" style={{ textTransform: "none" }}>
                    {fmtDay(p.createdAt)}
                  </p>
                  <span className="dcb-badge dcb-badge--neutral">{money.format(p.total)}</span>
                </div>
                {p.items.map((it, i) => (
                  <div className="dcb-kv" key={`${p.id}-${i}`}>
                    <span>
                      {it.discount ? t("barber.reserva.portal.pagos.descuento") : it.description}
                      {it.qty > 1 ? ` ×${it.qty}` : ""}
                    </span>
                    <b>{money.format(it.unitPrice * it.qty)}</b>
                  </div>
                ))}
                {p.tip > 0 ? (
                  <div className="dcb-kv">
                    <span>{t("barber.reserva.portal.pagos.propina")}</span>
                    <b>{money.format(p.tip)}</b>
                  </div>
                ) : null}
              </article>
            ))
          )}
        </section>
      ) : null}

      <p className="dcb-foot">
        {shop.address ? `${shop.address} · ` : ""}
        {formatBarberPhone(data.client.phone)}
      </p>
    </div>
  );
}
