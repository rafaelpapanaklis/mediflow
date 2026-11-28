"use client";

import { TelefonoConPais } from "@/components/barber/telefono-con-pais";
import { publicBookingPhone } from "@/lib/barber/telefono-wa";
import { horaCliente, NBSP } from "@/lib/barber/hora-cliente";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CalendarOff, Check, ChevronLeft, MapPin, MessageCircle, Phone, Scissors } from "lucide-react";
import { getBarberT } from "@/i18n/dictionaries/barber";
import type {
  PublicBarberDTO,
  PublicBarbershopDTO,
  PublicContactDTO,
  PublicServiceDTO,
} from "@/lib/barber/booking";
import { formatoPrecioReserva } from "@/lib/barber/precio-reserva";
import {
  duracionTotalConBarbero,
  indexarAjustes,
  precioConBarbero,
  rangoDePrecio,
  totalConBarbero,
  type AjusteBarbero,
} from "@/lib/barber/precio-barbero-core";
import { GRUPO_MAX_PERSONAS, qsGrupo, type ModoGrupo } from "@/lib/barber/grupo-core";
import { BookingDone, type BookingConfirmation } from "./booking-done";
import { WaitlistJoin } from "./waitlist-join";
import { BarberCaptcha, type BarberCaptchaHandle } from "@/components/barber/captcha/barber-captcha";
import { BARBER_CAPTCHA_ACTIONS } from "@/lib/barber/captcha-core";

/* ═══════════════════════════════════════════════════════════════════════
   El embudo de reserva. MÓVIL PRIMERO: casi todo el tráfico llega desde
   Instagram en un celular.

   Servicio → barbero → día y hora → nombre y WhatsApp → listo.
   Sin registro, sin contraseña, sin descargar nada.

   Pasos que se saltan solos (cada pantalla de más es gente que se cae):
   · con UN solo barbero no se pregunta con quién;
   · con ?barbero=<id> (la liga que se comparte por WhatsApp o en la bio de
     Instagram) el barbero viene elegido de fábrica.

   Los horarios SIEMPRE se piden al servidor: el navegador nunca calcula
   disponibilidad. Y aunque los pinte, quien decide es la base al crear la
   cita (ver createPublicBooking).
   ═══════════════════════════════════════════════════════════════════════ */

type StepId = "servicio" | "barbero" | "fecha" | "datos";

interface SlotDTO {
  time: string;
  available: number;
}

export interface BookingFlowProps {
  slug: string;
  shop: PublicBarbershopDTO;
  services: PublicServiceDTO[];
  barbers: PublicBarberDTO[];
  /**
   * Precio y minutos PROPIOS de algunos barberos (idea 9). Vacío o ausente =
   * todos cobran lo del servicio. Solo pinta: el precio de verdad lo congela
   * el servidor con el barbero que atiende.
   */
  barberPrices?: AjusteBarbero[];
  /**
   * Reserva en grupo (idea 12): true = se pregunta «¿cuántas personas?» (hasta
   * 4). false/ausente (sin sql/barber_reserva_grupo.sql) = como siempre.
   */
  groupEnabled?: boolean;
  /** WhatsApp y teléfono de la barbería, para cuando aquí no se puede apartar. */
  contact: PublicContactDTO;
  /** ¿La barbería tiene WhatsApp conectado? Lo resuelve el servidor. Sin él no se
   *  promete ningún mensaje de WhatsApp. Sin dato (undefined) = como siempre. */
  whatsappConnected?: boolean;
  /** Barbero fijado por la liga directa (?barbero=). */
  pinnedBarberId: string | null;
  /** Servicio ya elegido por la liga directa (?servicio=). */
  pinnedServiceId?: string | null;
  /**
   * Llave del SITIO de Cloudflare Turnstile, resuelta en el servidor. null =
   * captcha apagado (faltan las variables): se reserva como siempre.
   */
  captchaSiteKey?: string | null;
  /** La sede tiene algún cupón activo (ws6-t1 regalo): se pide el código al final. */
  couponsEnabled?: boolean;
  /**
   * ¿La barbería tiene encendida la lista de espera? (ws6-t4) Con ella, en el
   * paso del día se ofrece «Apúntate» cuando no hay lugar. Lo decide el
   * servidor; sin dato, apagada.
   */
  waitlistEnabled?: boolean;
}

const ANY = "any";

/**
 * "Todavía no hay horarios en línea" — honesto y con salida. NUNCA se pinta
 * como "no hay lugar": el cliente se va creyendo que la barbería está llena
 * y la barbería pierde la cita sin enterarse. Reproducido en producción con
 * una barbería recién publicada.
 */
function NoScheduleNotice(props: {
  title: string;
  body: string;
  waHref: string | null;
  telHref: string | null;
  waLabel: string;
  telLabel: string;
  noContact: string;
  /** Acciones propias del embudo (van antes que las de contacto). */
  children?: ReactNode;
}) {
  const hasContact = !!props.waHref || !!props.telHref;
  const contactIsPrimary = !props.children;
  return (
    <div className="dcb-notice" role="status">
      <span className="dcb-notice__icon" aria-hidden="true">
        <CalendarOff size={20} />
      </span>
      <p className="dcb-notice__title">{props.title}</p>
      <p className="dcb-notice__body">{props.body}</p>
      <div className="dcb-notice__actions">
        {props.children}
        {props.waHref ? (
          <a
            className={"dcb-btn dcb-btn--sm " + (contactIsPrimary ? "dcb-btn--primary" : "dcb-btn--ghost")}
            href={props.waHref}
            target="_blank"
            rel="noopener noreferrer"
          >
            <MessageCircle size={16} aria-hidden="true" /> {props.waLabel}
          </a>
        ) : null}
        {props.telHref ? (
          <a className="dcb-btn dcb-btn--ghost dcb-btn--sm" href={props.telHref}>
            <Phone size={16} aria-hidden="true" /> {props.telLabel}
          </a>
        ) : null}
      </div>
      {!hasContact ? <p className="dcb-notice__body">{props.noContact}</p> : null}
    </div>
  );
}

export function BookingFlow({
  slug,
  shop,
  services,
  barbers,
  barberPrices,
  groupEnabled = false,
  contact,
  whatsappConnected = true,
  pinnedBarberId,
  pinnedServiceId = null,
  captchaSiteKey = null,
  couponsEnabled = false,
  waitlistEnabled = false,
}: BookingFlowProps) {
  const t = useMemo(() => getBarberT(shop.locale), [shop.locale]);
  // «Apúntate en la lista de espera» abierto en el paso del día (ws6-t4).
  const [waitlistOpen, setWaitlistOpen] = useState(false);
  const captcha = useRef<BarberCaptchaHandle>(null);

  // Con un solo barbero no hay nada que preguntar; con la liga directa,
  // tampoco.
  const singleBarberId = barbers.length === 1 ? barbers[0].id : null;
  const fixedBarberId = pinnedBarberId ?? singleBarberId;

  const steps = useMemo<StepId[]>(
    () => (fixedBarberId ? ["servicio", "fecha", "datos"] : ["servicio", "barbero", "fecha", "datos"]),
    [fixedBarberId],
  );

  const [stepIndex, setStepIndex] = useState(0);
  const step = steps[stepIndex];

  // Con la liga de un servicio, arranca ya palomeado (se puede quitar o sumar otro).
  const [selectedServices, setSelectedServices] = useState<string[]>(
    pinnedServiceId && services.some((s) => s.id === pinnedServiceId) ? [pinnedServiceId] : [],
  );
  const [barberId, setBarberId] = useState<string>(fixedBarberId ?? ANY);
  const [dateISO, setDateISO] = useState<string | null>(null);
  const [time, setTime] = useState<string | null>(null);

  const [openDays, setOpenDays] = useState<string[] | null>(null);
  const [slots, setSlots] = useState<SlotDTO[] | null>(null);
  const [loadingDays, setLoadingDays] = useState(false);
  const [loadingSlots, setLoadingSlots] = useState(false);

  // ── Reserva en grupo (idea 12) ─────────────────────────────────────────
  // «juntos» (misma hora, barberos distintos) solo si hay barberos para todos.
  const [personas, setPersonas] = useState(1);
  const [modo, setModo] = useState<ModoGrupo>("juntos");
  const [companions, setCompanions] = useState<string[]>([]);
  const juntosPosible = barbers.length >= personas;
  const modoEfectivo: ModoGrupo = juntosPosible ? modo : "seguidas";
  const enGrupo = groupEnabled && personas > 1;

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneIso, setPhoneIso] = useState("MX");
  // Lo mismo que validará el servidor (telefono-wa.ts): México o «+lada».
  const phoneOk = publicBookingPhone(phoneIso, phone);
  const [notes, setNotes] = useState("");
  const [website, setWebsite] = useState(""); // campo trampa
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Sin captcha, la barbería llegó al tope de reservas en línea de hoy (dailyCap).
  const [capReached, setCapReached] = useState(false);
  const [done, setDone] = useState<BookingConfirmation | null>(null);
  // Cupón (ws6-t1 regalo): vista previa; se aparta de verdad al reservar.
  const [couponText, setCouponText] = useState("");
  const [coupon, setCoupon] = useState<{ code: string; discount: number; totalAfter: number } | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [couponBusy, setCouponBusy] = useState(false);

  const topRef = useRef<HTMLDivElement | null>(null);
  const daysReq = useRef(0);
  const slotsReq = useRef(0);

  const chosen = useMemo(
    () => services.filter((s) => selectedServices.indexOf(s.id) >= 0),
    [services, selectedServices],
  );
  // Cupón (ws6-t1 regalo): otros servicios u otro barbero (idea 9: otro
  // precio) = otro descuento; el cupón se vuelve a aplicar.
  const servicesKey = selectedServices.join(",");
  useEffect(() => {
    setCoupon(null);
  }, [servicesKey, barberId]);

  const applyCoupon = async () => {
    const code = couponText.trim();
    if (!code) return;
    setCouponBusy(true);
    setCouponError(null);
    try {
      const qs = new URLSearchParams({ code, services: servicesKey });
      if (phoneOk) qs.set("phone", phoneOk);
      // Con barbero elegido, el descuento sale sobre SU precio (idea 9); con «cualquiera», sobre el del catálogo.
      if (barberId !== ANY) qs.set("barber", barberId);
      const res = await fetch(`/api/barber/public/booking/${slug}/coupon?${qs.toString()}`, { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setCoupon(null);
        setCouponError(data?.error ?? t("barber.regalo.cupones.reserva.error"));
        return;
      }
      setCoupon({ code: data.code, discount: data.discount, totalAfter: data.totalAfter });
    } catch {
      setCouponError(t("barber.reserva.errores.sinRed"));
    } finally {
      setCouponBusy(false);
    }
  };

  // ── Sin horarios cargados: decir la verdad, no "está llena" ────────────
  // Los días vacíos tienen dos causas que se leen distinto: de verdad no
  // hay hueco en el rango (raro) o nadie ha cargado horario todavía (una
  // barbería recién publicada). El servidor ya dice quién tiene horario.
  const anyBarberScheduled = barbers.some((b) => b.hasSchedule);
  const chosenBarber = barberId === ANY ? null : barbers.find((b) => b.id === barberId) ?? null;

  // ── Precio y minutos por barbero (idea 9) ──────────────────────────────
  // Con barbero elegido, lo suyo. Con «cualquiera», el rango entre quienes
  // pueden atender (los que tienen horario): si no todos cobran igual se
  // enseña «desde $X» y el precio final llega con la confirmación.
  const ajustes = useMemo(() => indexarAjustes(barberPrices ?? []), [barberPrices]);
  const elegibles = useMemo(() => {
    const conHorario = barbers.filter((b) => b.hasSchedule).map((b) => b.id);
    return conHorario.length > 0 ? conHorario : barbers.map((b) => b.id);
  }, [barbers]);
  const precioFijo = chosenBarber ? chosenBarber.id : null;
  const variaEntreBarberos = rangoDePrecio(chosen, elegibles, ajustes).varia;
  const totalPrice = precioFijo
    ? totalConBarbero(chosen, precioFijo, ajustes)
    : rangoDePrecio(chosen, elegibles, ajustes).min;
  const totalMin = duracionTotalConBarbero(chosen, precioFijo, ajustes);
  const chosenBarberNoSchedule = chosenBarber !== null && !chosenBarber.hasSchedule;
  const waHref = contact.whatsapp
    ? `https://wa.me/${contact.whatsapp}?text=${encodeURIComponent(
        t("barber.reserva.fecha.whatsappTexto", { shop: shop.name }),
      )}`
    : null;
  const telHref = contact.phone ? `tel:${contact.phone.replace(/[^\d+]/g, "")}` : null;
  const contactLabels = {
    waLabel: t("barber.reserva.fecha.escribirWhatsapp"),
    telLabel: t("barber.reserva.fecha.llamar"),
    noContact: t("barber.reserva.fecha.sinContacto"),
  };

  const money = useMemo(() => formatoPrecioReserva(shop.locale === "en" ? "en-US" : "es-MX"), [shop.locale]);
  /** Precio de una lista de servicios: el del barbero, o «desde» si varía. */
  const precioDe = (list: PublicServiceDTO[]): string => {
    if (precioFijo) return money.format(totalConBarbero(list, precioFijo, ajustes));
    const r = rangoDePrecio(list, elegibles, ajustes);
    return r.varia ? t("barber.agendaplus.reserva.desde", { price: money.format(r.min) }) : money.format(r.min);
  };
  /** En grupo: «$150 × 3» (cada quien paga lo de su barbero; el total llega al confirmar). */
  const precioTotal = (list: PublicServiceDTO[]): string =>
    enGrupo ? t("barber.agendaplus.grupo.porPersonas", { price: precioDe(list), n: personas }) : precioDe(list);
  // El modo del grupo va en `grupo`: en `modo` pisaba el «dias»/«horas» de la petición (QA push10 F1).
  const grupoQs = (): Record<string, string> => qsGrupo(enGrupo, personas, modoEfectivo);

  // ── Carga de días con lugar ────────────────────────────────────────────
  const loadDays = useCallback(async () => {
    if (selectedServices.length === 0) return;
    const req = ++daysReq.current;
    setLoadingDays(true);
    try {
      const qs = new URLSearchParams({
        modo: "dias",
        servicios: selectedServices.join(","),
        barbero: barberId,
        dias: "28",
        ...grupoQs(),
      });
      const res = await fetch(`/api/barber/public/booking/${slug}/slots?${qs}`, {
        cache: "no-store",
      });
      const data = await res.json().catch(() => null);
      if (req !== daysReq.current) return; // llegó una respuesta vieja
      setOpenDays(res.ok && Array.isArray(data?.days) ? data.days : []);
    } catch {
      if (req === daysReq.current) setOpenDays([]);
    } finally {
      if (req === daysReq.current) setLoadingDays(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, selectedServices, barberId, enGrupo, personas, modoEfectivo]);

  const loadSlots = useCallback(
    async (day: string) => {
      const req = ++slotsReq.current;
      setLoadingSlots(true);
      setSlots(null);
      try {
        const qs = new URLSearchParams({
          modo: "horas",
          fecha: day,
          servicios: selectedServices.join(","),
          barbero: barberId,
          ...grupoQs(),
        });
        const res = await fetch(`/api/barber/public/booking/${slug}/slots?${qs}`, {
          cache: "no-store",
        });
        const data = await res.json().catch(() => null);
        if (req !== slotsReq.current) return;
        setSlots(res.ok && Array.isArray(data?.slots) ? data.slots : []);
      } catch {
        if (req === slotsReq.current) setSlots([]);
      } finally {
        if (req === slotsReq.current) setLoadingSlots(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [slug, selectedServices, barberId, enGrupo, personas, modoEfectivo],
  );

  // Al llegar al paso de fecha se piden los días. Si cambia el servicio o el
  // barbero, la selección anterior deja de valer.
  useEffect(() => {
    if (step !== "fecha") return;
    setDateISO(null);
    setTime(null);
    setSlots(null);
    setWaitlistOpen(false);
    void loadDays();
  }, [step, loadDays]);

  useEffect(() => {
    if (topRef.current) topRef.current.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [stepIndex, done]);

  // ── Navegación ────────────────────────────────────────────────────────
  const canAdvance = (() => {
    if (step === "servicio") return selectedServices.length > 0;
    if (step === "barbero") return true;
    if (step === "fecha") return !!dateISO && !!time;
    return false;
  })();

  const goNext = () => {
    setError(null);
    if (!canAdvance) return;
    setStepIndex((i) => Math.min(i + 1, steps.length - 1));
  };

  const goBack = () => {
    setError(null);
    setStepIndex((i) => Math.max(0, i - 1));
  };

  const toggleService = (id: string) => {
    setSelectedServices((prev) =>
      prev.indexOf(id) >= 0 ? prev.filter((x) => x !== id) : prev.concat(id),
    );
  };

  // ── Envío ─────────────────────────────────────────────────────────────
  const submit = async () => {
    setError(null);
    if (name.trim().length < 2) return setError(t("barber.reserva.errores.nombreCorto"));
    if (!phoneOk) {
      return setError(t("barber.reserva.errores.telefonoInvalido"));
    }
    if (!dateISO || !time) return setError(t("barber.reserva.errores.sinHora"));
    const acompanantes = enGrupo ? companions.slice(0, personas - 1).map((c) => (c ?? "").trim()) : [];
    if (enGrupo && (acompanantes.length !== personas - 1 || acompanantes.some((c) => c.length < 2))) {
      return setError(t("barber.agendaplus.grupo.faltaNombre"));
    }

    setSending(true);
    let sentToken = false;
    try {
      // Captcha: casi siempre el token ya está listo cuando la persona
      // termina de escribir. Si no, se espera un momento aquí mismo.
      const check = await captcha.current?.getToken();
      // Sin token: el aviso con «Reintentar» lo pinta el propio captcha.
      if (check && !check.ok) return;
      const captchaToken = check?.ok ? check.token : null;
      sentToken = !!captchaToken;
      const res = await fetch(`/api/barber/public/booking/${slug}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceIds: selectedServices,
          barberId,
          date: dateISO,
          time,
          name: name.trim(),
          phone,
          phoneCountry: phoneIso,
          notes: notes.trim() || null,
          website,
          captchaToken,
          couponCode: coupon?.code ?? null,
          ...(enGrupo ? { group: { mode: modoEfectivo, companions: acompanantes } } : {}),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        // Tope del día: no es un error que se corrija reintentando; se pinta
        // el aviso con WhatsApp y teléfono de la barbería.
        if (data?.code === "dailyCap") {
          setCapReached(true);
          return;
        }
        // El cupón dejó de valer entre la vista previa y la reserva: se quita y se dice por qué.
        if (data?.code === "couponInvalid") {
          setCoupon(null);
          setCouponError(data?.error ?? t("barber.regalo.cupones.reserva.error"));
          return;
        }
        setError(data?.error ?? t("barber.reserva.errores.generico"));
        // El horario se lo llevó alguien más: de vuelta a elegir hora, con
        // la lista ya refrescada.
        if (data?.code === "slotTaken" || data?.code === "badBarber") {
          setTime(null);
          setStepIndex(steps.indexOf("fecha"));
          if (dateISO) void loadSlots(dateISO);
        }
        return;
      }
      setDone({
        reference: data.reference,
        status: data.status,
        startAt: data.startAt,
        endAt: data.endAt,
        barberName: data.barberName ?? null,
        services: data.services ?? [],
        total: data.coupon?.totalAfter ?? data.total ?? totalPrice,
        duplicate: !!data.duplicate,
        clientName: name.trim(),
        group: data.group ?? null,
      });
    } catch {
      setError(t("barber.reserva.errores.sinRed"));
    } finally {
      // El token es de UN solo uso: para el siguiente intento, uno nuevo.
      if (sentToken) captcha.current?.reset();
      setSending(false);
    }
  };

  if (done) {
    return (
      <div ref={topRef}>
        <BookingDone
          slug={slug}
          shop={shop}
          confirmation={done}
          whatsappConnected={whatsappConnected}
        />
      </div>
    );
  }

  if (capReached) {
    return (
      <div ref={topRef}>
        <NoScheduleNotice
          title={t("barber.reserva.tope.titulo")}
          body={
            contact.phone
              ? t("barber.reserva.tope.cuerpoConTelefono", { phone: contact.phone })
              : t("barber.reserva.tope.cuerpo")
          }
          waHref={waHref}
          telHref={telHref}
          {...contactLabels}
        />
      </div>
    );
  }

  const stepLabel: Record<StepId, string> = {
    servicio: t("barber.reserva.pasos.servicio"),
    barbero: t("barber.reserva.pasos.barbero"),
    fecha: t("barber.reserva.pasos.fecha"),
    datos: t("barber.reserva.pasos.datos"),
  };

  return (
    <div ref={topRef}>
      <ol className="dcb-steps" aria-hidden="true">
        {steps.map((s, i) => (
          <li
            key={s}
            className={
              "dcb-steps__item" +
              (i < stepIndex ? " dcb-steps__item--done" : i === stepIndex ? " dcb-steps__item--now" : "")
            }
          />
        ))}
      </ol>
      <p className="dcb-steps__label">
        {t("barber.reserva.pasos.de", { n: stepIndex + 1, total: steps.length })} ·{" "}
        {stepLabel[step]}
      </p>

      {error ? (
        <p className="dcb-alert dcb-alert--error" role="alert" style={{ marginTop: 14 }}>
          {error}
        </p>
      ) : null}

      {/* ── Paso 1: servicio ─────────────────────────────────────────── */}
      {step === "servicio" ? (
        <section>
          <h1 className="dcb-title">{t("barber.reserva.servicio.title")}</h1>
          <p className="dcb-sub">{t("barber.reserva.servicio.sub")}</p>
          {services.length === 0 ? (
            <p className="dcb-empty">{t("barber.reserva.servicio.vacio")}</p>
          ) : (
            <div className="dcb-options dcb-options--two">
              {services.map((s) => {
                const on = selectedServices.indexOf(s.id) >= 0;
                return (
                  <button
                    key={s.id}
                    type="button"
                    className="dcb-option"
                    aria-pressed={on}
                    onClick={() => toggleService(s.id)}
                  >
                    <span className="dcb-option__check" aria-hidden="true">
                      <Check size={14} strokeWidth={3} />
                    </span>
                    <span className="dcb-option__body">
                      <span className="dcb-option__name">{s.name}</span>
                      <span className="dcb-option__meta">
                        {t("barber.reserva.servicio.minutos", { min: duracionTotalConBarbero([s], precioFijo, ajustes) })}
                        {s.description ? ` · ${s.description}` : ""}
                      </span>
                    </span>
                    <span className="dcb-option__price">{precioDe([s])}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* ── Reserva en grupo (idea 12) ── */}
          {groupEnabled && services.length > 0 ? (
            <>
              <p className="dcb-section">{t("barber.agendaplus.grupo.cuantas")}</p>
              <div className="dcb-times" role="group" aria-label={t("barber.agendaplus.grupo.cuantas")}>
                {Array.from({ length: GRUPO_MAX_PERSONAS }, (_, i) => i + 1).map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={"dcb-time" + (personas === n ? " dcb-time--on" : "")}
                    aria-pressed={personas === n}
                    onClick={() => setPersonas(n)}
                  >
                    {n}
                  </button>
                ))}
              </div>
              {personas > 1 ? (
                <>
                  <div className="dcb-options" style={{ marginTop: 10 }}>
                    {(["juntos", "seguidas"] as const).map((m) => {
                      const disabled = m === "juntos" && !juntosPosible;
                      return (
                        <button
                          key={m}
                          type="button"
                          className={"dcb-option" + (modoEfectivo === m ? " dcb-option--on" : "")}
                          aria-pressed={modoEfectivo === m}
                          disabled={disabled}
                          onClick={() => setModo(m)}
                        >
                          <span className="dcb-option__body">
                            <span className="dcb-option__name">{t(`barber.agendaplus.grupo.modo.${m}`)}</span>
                            <span className="dcb-option__meta">
                              {disabled
                                ? t("barber.agendaplus.grupo.juntosNo", { n: personas })
                                : t(`barber.agendaplus.grupo.modoSub.${m}`)}
                            </span>
                          </span>
                          <span className="dcb-option__check" aria-hidden="true">
                            <Check size={14} strokeWidth={3} />
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="dcb-help">{t("barber.agendaplus.grupo.mismosServicios")}</p>
                </>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}

      {/* ── Paso 2: barbero ──────────────────────────────────────────── */}
      {step === "barbero" ? (
        <section>
          <h1 className="dcb-title">{t("barber.reserva.barbero.title")}</h1>
          <p className="dcb-sub">
            {enGrupo
              ? t(`barber.agendaplus.grupo.barbero.${modoEfectivo}`)
              : t("barber.reserva.barbero.sub")}
          </p>
          {barbers.length === 0 ? (
            <p className="dcb-empty">{t("barber.reserva.barbero.vacio")}</p>
          ) : (
            <div className="dcb-options">
              <button
                type="button"
                className={"dcb-option" + (barberId === ANY ? " dcb-option--on" : "")}
                onClick={() => setBarberId(ANY)}
              >
                <span className="dcb-option__avatar dcb-option__avatar--fallback" aria-hidden="true">
                  <Scissors size={18} />
                </span>
                <span className="dcb-option__body">
                  <span className="dcb-option__name">{t("barber.reserva.barbero.cualquiera")}</span>
                  <span className="dcb-option__meta">
                    {t("barber.reserva.barbero.cualquieraSub")}
                  </span>
                </span>
                <span className="dcb-option__check" aria-hidden="true">
                  <Check size={14} strokeWidth={3} />
                </span>
              </button>

              {barbers.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className={"dcb-option" + (barberId === b.id ? " dcb-option--on" : "")}
                  onClick={() => setBarberId(b.id)}
                >
                  {b.photoUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img className="dcb-option__avatar" src={b.photoUrl} alt="" />
                  ) : (
                    <span className="dcb-option__avatar dcb-option__avatar--fallback" aria-hidden="true">
                      {b.name.charAt(0).toUpperCase()}
                    </span>
                  )}
                  <span className="dcb-option__body">
                    <span className="dcb-option__name">{b.nickname || b.name}</span>
                    {b.bio ? <span className="dcb-option__meta">{b.bio}</span> : null}
                    {/* Lógica L3: se avisa ANTES de elegirlo, no en el paso de la fecha. */}
                    {!b.hasSchedule ? (
                      <span className="dcb-option__meta">{t("barber.reserva.barbero.sinHorarioCorto")}</span>
                    ) : null}
                  </span>
                  {/* Precio propio de este barbero por lo elegido (idea 9): solo si no todos cobran igual. */}
                  {variaEntreBarberos ? (
                    <span className="dcb-option__price">{money.format(totalConBarbero(chosen, b.id, ajustes))}</span>
                  ) : null}
                  <span className="dcb-option__check" aria-hidden="true">
                    <Check size={14} strokeWidth={3} />
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {/* ── Paso 3: día y hora ───────────────────────────────────────── */}
      {step === "fecha" ? (
        <section>
          <h1 className="dcb-title">{t("barber.reserva.fecha.title")}</h1>
          <p className="dcb-sub">{t("barber.reserva.fecha.sub")}</p>

          {loadingDays ? (
            <p className="dcb-empty">
              <span className="dcb-spin" aria-hidden="true" /> {t("barber.reserva.fecha.cargando")}
            </p>
          ) : openDays && openDays.length === 0 ? (
            !anyBarberScheduled ? (
              <NoScheduleNotice
                title={t("barber.reserva.fecha.sinHorario")}
                body={t("barber.reserva.fecha.sinHorarioBody")}
                waHref={waHref}
                telHref={telHref}
                {...contactLabels}
              />
            ) : chosenBarberNoSchedule ? (
              <NoScheduleNotice
                title={t("barber.reserva.fecha.sinHorarioBarbero", {
                  barbero: chosenBarber.nickname || chosenBarber.name,
                })}
                body={t("barber.reserva.fecha.sinHorarioBarberoBody")}
                waHref={waHref}
                telHref={telHref}
                {...contactLabels}
              >
                <button
                  type="button"
                  className="dcb-btn dcb-btn--primary dcb-btn--sm"
                  onClick={() => setBarberId(ANY)}
                >
                  {t("barber.reserva.fecha.conCualquiera")}
                </button>
                {steps.indexOf("barbero") >= 0 ? (
                  <button
                    type="button"
                    className="dcb-btn dcb-btn--ghost dcb-btn--sm"
                    onClick={() => setStepIndex(steps.indexOf("barbero"))}
                  >
                    {t("barber.reserva.fecha.otroBarbero")}
                  </button>
                ) : null}
              </NoScheduleNotice>
            ) : (
              <p className="dcb-empty">{t("barber.reserva.fecha.sinDias")}</p>
            )
          ) : (
            <div className="dcb-days" role="group" aria-label={t("barber.reserva.fecha.title")}>
              {(openDays ?? []).map((day) => (
                <button
                  key={day}
                  type="button"
                  className={"dcb-day" + (dateISO === day ? " dcb-day--on" : "")}
                  onClick={() => {
                    setDateISO(day);
                    setTime(null);
                    void loadSlots(day);
                  }}
                >
                  <span className="dcb-day__dow">{dayLabel(day, shop.locale, shop.timezone, t)}</span>
                  <span className="dcb-day__num">{Number(day.slice(8, 10))}</span>
                  <span className="dcb-day__mon">{monthLabel(day, shop.locale)}</span>
                </button>
              ))}
            </div>
          )}

          {dateISO ? (
            <>
              <p className="dcb-section">{t("barber.reserva.fecha.horaTitle")}</p>
              {loadingSlots ? (
                <p className="dcb-empty">
                  <span className="dcb-spin" aria-hidden="true" />{" "}
                  {t("barber.reserva.fecha.cargando")}
                </p>
              ) : slots && slots.length === 0 ? (
                <p className="dcb-empty">{t("barber.reserva.fecha.sinHoras")}</p>
              ) : (
                <div className="dcb-times">
                  {(slots ?? []).map((s) => (
                    <button
                      key={s.time}
                      type="button"
                      className={"dcb-time" + (time === s.time ? " dcb-time--on" : "")}
                      onClick={() => setTime(s.time)}
                    >
                      {/* m16: la forma del panel. En el botón SÍ puede bajar «p. m.» al segundo
                          renglón (a 320 px no cabe en uno); dentro de «p. m.» nunca. */}
                      {horaCliente(s.time, shop.locale).replace(NBSP, " ")}
                      {s.available === 1 && barberId === ANY ? (
                        <span className="dcb-time__tag">{t("barber.reserva.fecha.ultimo")}</span>
                      ) : null}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : null}

          {/* Lista de espera (ws6-t4): solo con horarios cargados (si nadie
              tiene horario, «apúntate» sería prometer algo que no llega). */}
          {waitlistEnabled && anyBarberScheduled && !chosenBarberNoSchedule && !loadingDays && openDays ? (
            waitlistOpen ? (
              <WaitlistJoin
                slug={slug}
                locale={shop.locale}
                timezone={shop.timezone}
                serviceIds={selectedServices}
                barberId={barberId}
                barberLabel={
                  chosenBarber ? chosenBarber.nickname || chosenBarber.name : t("barber.reserva.barbero.cualquiera")
                }
                initialDate={dateISO}
                whatsappConnected={whatsappConnected}
                captchaSiteKey={captchaSiteKey}
                onClose={() => setWaitlistOpen(false)}
              />
            ) : (
              <p className="dcb-help" style={{ marginTop: 16 }}>
                {t("barber.espera.unirse.invitacion")}{" "}
                <button type="button" className="dcb-link" onClick={() => setWaitlistOpen(true)} data-espera-abrir>
                  {t("barber.espera.unirse.abrir")}
                </button>
              </p>
            )
          ) : null}
        </section>
      ) : null}

      {/* ── Paso 4: datos ────────────────────────────────────────────── */}
      {step === "datos" ? (
        <section>
          <h1 className="dcb-title">{t("barber.reserva.datos.title")}</h1>
          <p className="dcb-sub">{t("barber.reserva.datos.sub")}</p>

          <div className="dcb-card" style={{ marginBottom: 18 }}>
            <p className="dcb-section" style={{ margin: "0 0 10px" }}>
              {t("barber.reserva.datos.resumen")}
            </p>
            <ul className="dcb-summary">
              {chosen.map((s) => (
                <li key={s.id}>
                  <span>{s.name}</span>
                  <b>{precioFijo ? money.format(Number(precioConBarbero(s, precioFijo, ajustes))) : precioDe([s])}</b>
                </li>
              ))}
              <li>
                <span>{t("barber.reserva.datos.resumenBarbero")}</span>
                <b>{chosenBarber ? chosenBarber.nickname ?? chosenBarber.name : t("barber.reserva.barbero.cualquiera")}</b>
              </li>
              {coupon ? (
                <li data-cupon-aplicado>
                  <span>{t("barber.regalo.cupones.reserva.applied", { code: coupon.code, amount: money.format(coupon.discount) })}</span>
                  <b>−{money.format(coupon.discount)}</b>
                </li>
              ) : null}
              {enGrupo ? (
                <li>
                  <span>{t("barber.agendaplus.grupo.resumen", { n: personas })}</span>
                  <b>{t(`barber.agendaplus.grupo.modo.${modoEfectivo}`)}</b>
                </li>
              ) : null}
              <li className="dcb-summary__total">
                <span>{whenLabel(dateISO, time, shop.locale)}</span>
                {/* Con cupón: el total con descuento solo cuando el precio ya es seguro (barbero elegido o todos cobran igual) y es una persona; si no, «desde» / «× N» y el cupón en su línea. */}
                <b>{coupon && !enGrupo && (precioFijo || !variaEntreBarberos) ? money.format(coupon.totalAfter) : precioTotal(chosen)}</b>
              </li>
            </ul>
            {coupon ? <p className="dcb-help" style={{ margin: "8px 0 0" }}>{t("barber.regalo.cupones.reserva.note")}</p> : null}
          </div>

          {couponsEnabled ? (
            <div className="dcb-field" data-cupon-reserva>
              <span className="dcb-label">{t("barber.regalo.cupones.reserva.label")}</span>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="dcb-input"
                  type="text"
                  name="coupon"
                  autoComplete="off"
                  autoCapitalize="characters"
                  maxLength={20}
                  placeholder={t("barber.regalo.cupones.reserva.placeholder")}
                  value={coupon ? coupon.code : couponText}
                  disabled={!!coupon}
                  onChange={(e) => {
                    setCouponText(e.target.value);
                    setCouponError(null);
                  }}
                  style={{ flex: 1, minWidth: 0, textTransform: "uppercase" }}
                />
                {coupon ? (
                  <button type="button" className="dcb-btn dcb-btn--ghost dcb-btn--sm" onClick={() => { setCoupon(null); setCouponText(""); }}>
                    {t("barber.regalo.cupones.reserva.remove")}
                  </button>
                ) : (
                  <button type="button" className="dcb-btn dcb-btn--ghost dcb-btn--sm" onClick={() => void applyCoupon()} disabled={couponBusy || couponText.trim().length < 3}>
                    {couponBusy ? t("barber.regalo.cupones.reserva.checking") : t("barber.regalo.cupones.reserva.apply")}
                  </button>
                )}
              </div>
              {couponError ? <span className="dcb-help" role="alert" style={{ color: "var(--danger, #b42318)" }}>{couponError}</span> : null}
            </div>
          ) : null}

          {/* noValidate: el aviso lo da submit() en el idioma de la barbería
              («Escribe tu nombre.»), no la burbuja del navegador, que con el
              celular en inglés salía «Please fill out this field» (QA A). */}
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <label className="dcb-field">
              <span className="dcb-label">{t("barber.reserva.datos.nombre")}</span>
              <input
                className="dcb-input"
                type="text"
                name="name"
                autoComplete="name"
                enterKeyHint="next"
                maxLength={80}
                placeholder={t("barber.reserva.datos.nombrePlaceholder")}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </label>

            <div className="dcb-field">
              <label className="dcb-label" htmlFor="dcb-telefono">{t("barber.reserva.datos.telefono")}</label>
              {/* El mismo selector de país que el panel, la fila y «Mi tarjeta» (t1-m5). México por omisión. */}
              <TelefonoConPais
                iso={phoneIso}
                onIsoChange={setPhoneIso}
                value={phone}
                onValueChange={setPhone}
                selectClassName="dcb-input"
                inputClassName="dcb-input"
                inputId="dcb-telefono"
                countryLabel={t("barber.reserva.datos.telefonoPais")}
                placeholderMx={t("barber.reserva.datos.telefonoPlaceholder")}
                placeholderOther={t("barber.reserva.datos.telefonoPlaceholderOtro")}
              />
              <span className="dcb-help">{whatsappConnected
                  ? t("barber.reserva.datos.telefonoAyuda")
                  : t("barber.reserva.datos.telefonoAyudaSinWa")}</span>
            </div>

            {/* Acompañantes (idea 12): solo el nombre; el teléfono es el tuyo. */}
            {enGrupo
              ? Array.from({ length: personas - 1 }, (_, i) => (
                  <label className="dcb-field" key={`acompanante-${i}`}>
                    <span className="dcb-label">{t("barber.agendaplus.grupo.acompanante", { n: i + 2 })}</span>
                    <input
                      className="dcb-input"
                      type="text"
                      autoComplete="off"
                      maxLength={80}
                      value={companions[i] ?? ""}
                      onChange={(e) =>
                        setCompanions((prev) => {
                          const next = prev.slice();
                          next[i] = e.target.value;
                          return next;
                        })
                      }
                    />
                  </label>
                ))
              : null}
            {enGrupo ? <p className="dcb-help">{t("barber.agendaplus.grupo.telefonoTuyo")}</p> : null}

            <label className="dcb-field">
              <span className="dcb-label">{t("barber.reserva.datos.notas")}</span>
              <textarea
                className="dcb-textarea"
                name="notes"
                maxLength={500}
                placeholder={t("barber.reserva.datos.notasPlaceholder")}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>

            {/* Campo trampa: invisible para una persona, irresistible para un bot. */}
            <div className="dcb-honey" aria-hidden="true">
              <label>
                Sitio web
                <input
                  type="text"
                  name="website"
                  tabIndex={-1}
                  autoComplete="off"
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                />
              </label>
            </div>

            {/* Captcha: casi nunca se ve; Cloudflare solo pinta una casilla si duda. */}
            <BarberCaptcha
              ref={captcha}
              siteKey={captchaSiteKey}
              action={BARBER_CAPTCHA_ACTIONS.booking}
              locale={shop.locale}
              labels={{
                error: t("barber.reserva.captcha.error"),
                retry: t("barber.reserva.captcha.reintentar"),
              }}
              fallback={
                <NoScheduleNotice
                  title={t("barber.reserva.captcha.ayudaTitulo")}
                  body={t("barber.reserva.captcha.ayudaCuerpo")}
                  waHref={waHref}
                  telHref={telHref}
                  {...contactLabels}
                />
              }
            />

            <button type="submit" className="dcb-btn dcb-btn--primary" disabled={sending}>
              {sending ? (
                <>
                  <span className="dcb-spin" aria-hidden="true" />
                  {t("barber.reserva.datos.enviando")}
                </>
              ) : (
                t("barber.reserva.datos.enviar")
              )}
            </button>
            <p className="dcb-help" style={{ textAlign: "center", marginTop: 10 }}>
              {whatsappConnected
                ? t("barber.reserva.datos.aviso")
                : t("barber.reserva.datos.avisoSinWa")}
            </p>
          </form>
        </section>
      ) : null}

      {/* ── Barra de acción ──────────────────────────────────────────── */}
      {step !== "datos" ? (
        <div className="dcb-bar">
          <div className="dcb-bar__row">
            {stepIndex > 0 ? (
              <button
                type="button"
                className="dcb-btn dcb-btn--ghost dcb-btn--sm"
                onClick={goBack}
                aria-label={t("barber.reserva.pasos.de", { n: stepIndex, total: steps.length })}
              >
                <ChevronLeft size={16} />
              </button>
            ) : null}
            <div className="dcb-bar__total">
              <b>{chosen.length > 0 ? precioTotal(chosen) : "—"}</b>
              <span>
                {chosen.length > 0
                  ? t("barber.reserva.servicio.minutos", { min: totalMin })
                  : t("barber.reserva.errores.sinServicio")}
              </span>
            </div>
            <button
              type="button"
              className="dcb-btn dcb-btn--primary"
              onClick={goNext}
              disabled={!canAdvance}
            >
              {t("barber.reserva.pasos.continuar")}
            </button>
          </div>
        </div>
      ) : (
        <div style={{ marginTop: 16 }}>
          <button type="button" className="dcb-link" onClick={goBack}>
            <ChevronLeft size={14} style={{ verticalAlign: "-2px" }} /> {stepLabel.fecha}
          </button>
        </div>
      )}

      {shop.address ? (
        <p className="dcb-foot">
          <MapPin size={12} style={{ verticalAlign: "-2px" }} /> {shop.address}
        </p>
      ) : null}
    </div>
  );
}

/* ── Formato de fechas ─────────────────────────────────────────────────
   Una fecha "YYYY-MM-DD" es un día del calendario, no un instante: se
   formatea anclándola al mediodía UTC y leyéndola en UTC. Así no se corre
   un día según dónde esté el celular de quien reserva. */

function dateAtNoonUtc(dateISO: string): Date {
  return new Date(`${dateISO}T12:00:00Z`);
}

function dayLabel(
  dateISO: string,
  locale: string,
  timezone: string,
  t: (k: string) => string,
): string {
  // "Hoy" es hoy EN LA BARBERÍA, no donde esté el celular de quien reserva.
  // en-CA da directo el formato YYYY-MM-DD.
  const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date());
  if (dateISO === hoy) return t("barber.reserva.fecha.hoy");
  return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", {
    weekday: "short",
    timeZone: "UTC",
  })
    .format(dateAtNoonUtc(dateISO))
    .replace(".", "");
}

function monthLabel(dateISO: string, locale: string): string {
  return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", {
    month: "short",
    timeZone: "UTC",
  })
    .format(dateAtNoonUtc(dateISO))
    .replace(".", "");
}

function whenLabel(dateISO: string | null, time: string | null, locale: string): string {
  if (!dateISO || !time) return "";
  const day = new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(dateAtNoonUtc(dateISO));
  return `${day} · ${horaCliente(time, locale)}`;
}
