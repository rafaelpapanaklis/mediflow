"use client";

// ═══════════════════════════════════════════════════════════════════════
// La cita abierta desde la Agenda — propuesta B del mockup (ws6-t8), que
// eligió Rafael el 15-nov-2026: VENTANA centrada en escritorio (cliente a la
// izquierda, visita a la derecha, el recorrido cruzando arriba) y HOJA que
// sube desde abajo en celular (pestañas Visita / Cliente, la acción que
// sigue abajo, al alcance del pulgar).
//
// Lo que NO cambió (y no se debe romper):
//   · Los botones de estado NO se inventan: salen de nextStatuses() del
//     contrato (src/lib/barber/types.ts) y se vuelven a filtrar con
//     canTransition(). El primero del flujo lineal es la acción grande.
//   · Rol Barbero (sin agenda.edit): solo «En silla» y «Completada» en SUS
//     visitas (own-visits.ts); el servidor aplica la misma regla.
//   · Una solicitud web/bot sin aceptar NO se «confirma»: se ACEPTA por el
//     camino de Solicitudes (avisa al cliente).
//   · COMPLETAR ENCADENA CON EL COBRO (el puente a Caja de agenda-client).
//   · Cancelar pide confirmación.
//
// Lo nuevo del lado del servidor es de ws6-t5 (contrato fijo, ver
// cita-core.ts). Cada botón que depende de una ruta suya pregunta antes si
// la ruta existe (OPTIONS) y, si no, NO se pinta: nunca un error en pantalla.
// ═══════════════════════════════════════════════════════════════════════
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Ban,
  Bell,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Hourglass,
  MessageCircle,
  MoreHorizontal,
  Package,
  Plus,
  Repeat,
  Scissors,
  Signpost,
  UserCheck,
  UserX,
  Wallet,
  X,
} from "lucide-react";
import {
  canTransition,
  isTerminalAppointmentStatus,
  nextStatuses,
  type BarberAppointmentDTO,
  type BarberAppointmentStatus,
  type BarberDTO,
} from "@/lib/barber/types";
import {
  BARBER_MAX_APPOINTMENT_MIN,
  appointmentMinutes,
  formatMXN,
  formatMinutes,
  minuteToLabel,
  shopMinuteOfDay,
} from "@/lib/barber/agenda";
import { totalDeLaCita, type CitaVenta } from "@/lib/barber/cita-total";
import type { AppointmentDraftItem } from "@/lib/barber/appointment-draft";
import { isOwnVisitStatus } from "@/lib/barber/own-visits";
import { isBarberUnacceptedRequest } from "@/lib/barber/whatsapp-core";
import { barberColor, initials } from "./agenda-ui";
import type { AppointmentDialogFocus } from "./appointment-dialog";
import { citaSteps, depositBody, routeSupports, usualReturnWeeks, type CitaDTO } from "./cita-core";
import {
  CancelPanel,
  ClientColumn,
  DepositPanel,
  NextVisit,
  ProductPanel,
  VisitNote,
  VisitPhotos,
  errorOf,
  readJson,
  useClientInfo,
  type T,
} from "./cita-piezas";
import { AlcanceCancelar, RepetirPanel, SerieLinea, haySiguientes, useSerie } from "./serie-panel";
import { AlcanceGrupo, GrupoLinea, hayOtrosVivos, useGrupo } from "./grupo-panel";
import css from "./cita.module.css";
import { barberWaPhone } from "@/lib/barber/telefono-wa";


export interface AppointmentDetailProps {
  appointment: BarberAppointmentDTO;
  timezone: string;
  branchId: string;
  locale?: string;
  canEdit: boolean;
  /**
   * Rol Barbero (sin agenda.edit): id de SU ficha de barbero. En sus propias
   * visitas puede marcar «En silla» y «Completada»; nada más. null = no aplica.
   */
  ownBarberId?: string | null;
  /** clients.view: sin él, ni liga a la ficha ni datos del cliente. */
  canViewClients: boolean;
  /** clients.edit: subir fotos de la visita. */
  canEditClients?: boolean;
  /** cash.manage + el plan incluye caja. */
  canCharge: boolean;
  /** Ticket vivo de esta visita, si ya pasó por caja. */
  /** Ticket vivo de la visita, con sus líneas (QA push10 f2). */
  sale: CitaVenta | null;
  /** Barberos (para el avatar y el nombre en «su próxima»). */
  barbers?: BarberDTO[];
  t: T;
  onClose: () => void;
  /** Abre el diálogo de editar (con el foco en un campo, si se pide). */
  onEdit: (focus?: AppointmentDialogFocus) => void;
  /** «Repetir esta cita»: «Nueva visita» con todo copiado. */
  onRepeat?: () => void;
  onChanged: (appointment: BarberAppointmentDTO, note?: string | null) => void;
  /** Una visita NUEVA creada desde aquí («su próxima»). */
  onCreated?: (appointment: BarberAppointmentDTO, note: string) => void;
  /** Aviso flotante de la agenda. */
  onToast?: (message: string, tone?: "ok" | "bad") => void;
  /** Volver a leer la agenda (p. ej. «Ya llegó» confirmó también al grupo). */
  onReload?: () => void;
  /** Abre el puente de cobro para esta visita. */
  onCharge: () => void;
  /** requests.manage: puede aceptar solicitudes web/bot. */
  canAcceptRequests?: boolean;
  /** Acepta la solicitud por el camino de Solicitudes (avisa al cliente). */
  onAcceptRequest?: () => void;
}

/** Estados que representan "seguir adelante" (el flujo lineal del contrato). */
const FORWARD: BarberAppointmentStatus[] = ["CONFIRMED", "IN_PROGRESS", "DONE"];
const PLUS_MIN = 15;
const DRAG_CLOSE_PX = 96;

// ── ¿Ya existe la ruta de ws6-t5? Se pregunta UNA vez por pestaña ─────
type RouteKey = "status" | "arrived" | "remind" | "draftItems" | "deposit";
const ROUTE_PATH: Record<RouteKey, string> = {
  status: "status",
  arrived: "arrived",
  remind: "remind",
  draftItems: "draft-items",
  deposit: "deposit",
};
const probes = new Map<RouteKey, Promise<{ status: number; allow: string | null }>>();
function probeRoute(key: RouteKey, appointmentId: string) {
  let p = probes.get(key);
  if (!p) {
    p = fetch(`/api/barber/appointments/${appointmentId}/${ROUTE_PATH[key]}`, { method: "OPTIONS" })
      .then((r) => ({ status: r.status, allow: r.headers.get("allow") }))
      .catch(() => ({ status: 0, allow: null }));
    probes.set(key, p);
    // Un fallo de red no se queda pegado para toda la sesión.
    void p.then((r) => {
      if (r.status === 0) probes.delete(key);
    });
  }
  return p;
}
interface Routes {
  cancelReason: boolean;
  arrived: boolean;
  remind: boolean;
  draftItems: boolean;
  deposit: boolean;
}
const NO_ROUTES: Routes = { cancelReason: false, arrived: false, remind: false, draftItems: false, deposit: false };

function useServerRoutes(appointmentId: string): Routes {
  const [routes, setRoutes] = useState<Routes>(NO_ROUTES);
  useEffect(() => {
    let alive = true;
    void Promise.all([
      probeRoute("status", appointmentId),
      probeRoute("arrived", appointmentId),
      probeRoute("remind", appointmentId),
      probeRoute("draftItems", appointmentId),
      probeRoute("deposit", appointmentId),
    ]).then(([status, arrived, remind, draft, deposit]) => {
      if (!alive) return;
      setRoutes({
        cancelReason: routeSupports(status.status, status.allow, "PATCH"),
        arrived: routeSupports(arrived.status, arrived.allow, "POST"),
        remind: routeSupports(remind.status, remind.allow, "POST"),
        draftItems: routeSupports(draft.status, draft.allow, "POST"),
        deposit: routeSupports(deposit.status, deposit.allow, "POST"),
      });
    });
    return () => {
      alive = false;
    };
  }, [appointmentId]);
  return routes;
}

/**
 * Los productos que se agregaron a ESTA visita (la nota «Por cobrar» ligada a
 * ella; GET /draft-items). Revisión 28-nov (t1-M2): antes el detalle no los
 * leía y el total, «Por cobrar» y «Completar y cobrar» seguían con el precio
 * viejo. Sin la ruta, sin el plan de productos o con la visita ya cobrada: [].
 */
function useDraftItems(appointmentId: string, branchId: string, enabled: boolean) {
  const [items, setItems] = useState<AppointmentDraftItem[]>([]);
  useEffect(() => {
    if (!enabled) {
      setItems([]);
      return;
    }
    const controller = new AbortController();
    void fetch(`/api/barber/appointments/${appointmentId}/draft-items?branchId=${encodeURIComponent(branchId)}`, {
      signal: controller.signal,
    })
      .then((r) => (r.ok ? (r.json() as Promise<{ items?: AppointmentDraftItem[] }>) : null))
      .then((d) => {
        if (!controller.signal.aborted) setItems(Array.isArray(d?.items) ? d!.items : []);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [appointmentId, branchId, enabled]);
  return { items, setItems };
}


// ═══════════════════════════════════════════════════════════════════════
export function AppointmentDetail(props: AppointmentDetailProps) {
  const { t, timezone } = props;
  const appt = props.appointment as CitaDTO;
  const intlLocale = props.locale === "en" ? "en-US" : "es-MX";
  const toast = props.onToast ?? (() => undefined);

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"visit" | "client">("visit");
  const [menuOpen, setMenuOpen] = useState(false);
  const [sub, setSub] = useState<null | "cancel" | "deposit" | "product" | "repeat">(null);
  // Citas que se repiten (idea 11): la serie de esta cita y, al cancelar,
  // si es «solo esta» o «esta y las siguientes».
  const serie = useSerie(appt.id, props.branchId);
  const [alcance, setAlcance] = useState<"esta" | "siguientes">("esta");
  const conSiguientes = haySiguientes(serie.serie, appt.id);
  // Reserva en grupo (idea 12): las citas ligadas y «solo esta / todo el grupo».
  const grupo = useGrupo(appt.id, props.branchId);
  const [alcanceGrupo, setAlcanceGrupo] = useState<"esta" | "grupo">("esta");
  const conGrupo = hayOtrosVivos(grupo.grupo, appt.id);
  const [showNext, setShowNext] = useState(appt.status === "IN_PROGRESS" || appt.status === "DONE");
  const nextRef = useRef<HTMLDivElement | null>(null);

  const routes = useServerRoutes(appt.id);
  const client = useClientInfo(appt.clientId, props.canViewClients);

  // ── Estado y acción que sigue (misma regla que antes) ────────────────
  const statusLabel = t(`barber.agenda.cita.steps.${appt.status}`);
  const options = nextStatuses(appt.status).filter((s) => canTransition(appt.status, s));
  const isOwnVisit = Boolean(props.ownBarberId) && appt.barberId === props.ownBarberId;
  const canAdvance = (s: BarberAppointmentStatus) => props.canEdit || (isOwnVisit && isOwnVisitStatus(s));
  const isRequest = isBarberUnacceptedRequest(appt);
  // Solicitud que venció sin respuesta (su hora llegó y seguía pendiente): ya
  // no se acepta (el servidor la rechaza con 409 EXPIRED). Se lee al pintar.
  const requestExpired = isRequest && new Date(appt.startAt).getTime() < Date.now();
  const primary = isRequest
    ? null
    : (options.find((s) => FORWARD.includes(s) && canAdvance(s)) ?? null);
  const terminal = isTerminalAppointmentStatus(appt.status);
  const canCancel = props.canEdit && options.includes("CANCELLED");
  const canNoShow = props.canEdit && options.includes("NO_SHOW");

  const minutes = appointmentMinutes(appt);
  // Productos agregados desde la visita: se listan, se pueden quitar y suman.
  const draft = useDraftItems(appt.id, props.branchId, routes.draftItems && !props.sale);
  const draftItems = props.sale ? [] : draft.items;
  // Ya cobrada: las líneas y el total del TICKET, no los de la reserva (QA push10 f2).
  const saleLines = props.sale?.items ?? null;
  const total = props.sale ? props.sale.total : totalDeLaCita(appt.services, draftItems);
  const deposit = appt.deposit ?? (appt.depositStatus ? { status: appt.depositStatus, amount: appt.depositAmount } : null);
  const depositPaid = deposit && deposit.status === "PAID" && deposit.amount ? deposit.amount : 0;
  const depositPending = deposit && deposit.status === "PENDING" && deposit.amount ? deposit.amount : 0;
  const due = Math.max(0, total - depositPaid);
  const chargeable =
    props.canCharge && !props.sale && appt.status !== "CANCELLED" && appt.status !== "NO_SHOW";

  const startMinute = shopMinuteOfDay(new Date(appt.startAt), timezone);
  const startLabel = minuteToLabel(startMinute);
  const endLabel = minuteToLabel(shopMinuteOfDay(new Date(appt.endAt), timezone));
  const dayLabel = new Intl.DateTimeFormat(intlLocale, {
    timeZone: timezone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date(appt.startAt));
  const servicesLabel = appt.services.map((s) => s.serviceName).join(" + ");
  const barberName = appt.barberName || t("barber.agenda.card.noBarber");
  const clientLabel = appt.clientName || t("barber.agenda.card.noClient");
  // El teléfono como se guarda: 10 dígitos de México o «+lada» de otro país
  // (revisión r1: antes se cortaba a los últimos 10 dígitos y un turista
  // salía con un número mexicano en «Llamar» y en el chat).
  const phoneDigits = barberWaPhone(appt.clientPhone ?? "") ?? "";
  const steps = citaSteps(appt.status);

  const preWait = appt.status === "PENDING" || appt.status === "CONFIRMED";
  const canMarkArrived = props.canEdit && routes.arrived && preWait;
  const canRemind = props.canEdit && routes.remind && preWait && phoneDigits !== "";
  const canAddProduct = props.canCharge && routes.draftItems && !props.sale && !["CANCELLED", "NO_SHOW"].includes(appt.status);
  const canDeposit = props.canCharge && routes.deposit && !terminal && !props.sale && depositPaid === 0;
  const canNextVisit = props.canEdit && Boolean(appt.clientName || appt.clientId) && appt.status !== "CANCELLED";

  // ── Cliente: visitas, ritmo, preferencias ─────────────────────────────
  const detail = client.detail;
  const totalVisits = appt.client?.totalVisits ?? detail?.client.totalVisits ?? null;
  const realVisits = useMemo(() => {
    if (!detail) return [] as { at: string; barberName: string | null }[];
    return detail.history.entries
      .filter((e) => e.id !== appt.id && (e.kind === "sale" || (e.kind === "appointment" && e.status === "DONE")))
      .map((e) => ({ at: e.at, barberName: e.barberName }));
  }, [detail, appt.id]);
  const usual = useMemo(() => usualReturnWeeks(realVisits.map((v) => v.at), timezone), [realVisits, timezone]);
  const lastVisit = useMemo(() => {
    const before = realVisits.filter((v) => new Date(v.at).getTime() < new Date(appt.startAt).getTime());
    before.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
    return before[0] ?? null;
  }, [realVisits, appt.startAt]);
  const isNewClient = totalVisits === 0;

  // ── Acciones ──────────────────────────────────────────────────────────
  const generic = t("barber.agenda.queue.errors.generic");

  /** Vuelve a leer la visita (tras una acción de ws6-t5 que no la devuelva). */
  const refresh = useCallback(
    async (note?: string | null) => {
      const res = await fetch(`/api/barber/appointments/${appt.id}`);
      if (!res.ok) return;
      const data = await readJson(res);
      if (data.appointment) props.onChanged(data.appointment as BarberAppointmentDTO, note);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [appt.id, props.onChanged],
  );

  const move = async (to: BarberAppointmentStatus, reason?: string | null) => {
    if (!canTransition(appt.status, to)) return;
    setBusy(to);
    setError(null);
    try {
      // El motivo viaja solo si ws6-t5 ya montó el PATCH; si no, el POST de
      // siempre (sin motivo).
      const withReason = to === "CANCELLED" && routes.cancelReason;
      const res = await fetch(`/api/barber/appointments/${appt.id}/status`, {
        method: withReason ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          withReason ? { to, reason: reason ?? null, branchId: props.branchId } : { to, branchId: props.branchId },
        ),
      });
      const data = await readJson(res);
      if (!res.ok) {
        setError(errorOf(data, generic));
        return;
      }
      const updated = data.appointment as BarberAppointmentDTO | undefined;
      const note =
        typeof data.remindersInvalidated === "number" && data.remindersInvalidated > 0
          ? t("barber.agenda.move.remindersCancelled")
          : null;
      setSub(null);
      if (updated) props.onChanged(updated, note);
      else await refresh(note);
      // Completar y cobrar son UN solo movimiento del mostrador.
      if (to === "DONE" && props.canCharge) props.onCharge();
    } catch {
      setError(generic);
    } finally {
      setBusy(null);
    }
  };

  /** «Esta y las siguientes» (idea 11): cancela esta y las que vienen de la serie. */
  const cancelSerie = (reason: string | null) => cancelVarias("serie", reason);
  /** «Todo el grupo» (idea 12): cancela las citas vivas del grupo, esta incluida. */
  const cancelGrupo = (reason: string | null) => cancelVarias("grupo", reason);

  const cancelVarias = async (ruta: "serie" | "grupo", reason: string | null) => {
    setBusy("CANCELLED");
    setError(null);
    try {
      const res = await fetch(`/api/barber/appointments/${appt.id}/${ruta}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accion: "cancelar", reason, branchId: props.branchId }),
      });
      const data = await readJson(res);
      if (!res.ok) {
        setError(errorOf(data, generic));
        return;
      }
      const n = Array.isArray(data.cancelled) ? data.cancelled.length : 0;
      const note = t("barber.agendaplus.repetir.canceladas", { count: n });
      setSub(null);
      void serie.reload();
      void grupo.reload();
      const fresh = await fetch(`/api/barber/appointments/${appt.id}`).then((r) => (r.ok ? readJson(r) : null));
      const updated = (fresh?.appointment as BarberAppointmentDTO | undefined) ?? appt;
      // onCreated recarga TODA la agenda: las siguientes también se ven canceladas.
      if (props.onCreated) props.onCreated(updated, note);
      else props.onChanged(updated, note);
    } catch {
      setError(generic);
    } finally {
      setBusy(null);
    }
  };

  const patch = async (key: string, body: Record<string, unknown>, okNote: string) => {
    setBusy(key);
    setError(null);
    try {
      const res = await fetch(`/api/barber/appointments/${appt.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, branchId: props.branchId }),
      });
      const data = await readJson(res);
      if (!res.ok) {
        // 409 = no cabe: el motivo del servidor, tal cual.
        setError(errorOf(data, generic));
        return false;
      }
      props.onChanged(data.appointment as BarberAppointmentDTO, okNote);
      return true;
    } catch {
      setError(generic);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const plus15 = () =>
    void patch(
      "plus15",
      { durationMin: minutes + PLUS_MIN },
      t("barber.agenda.cita.facts.plus15Saved", { duration: formatMinutes(minutes + PLUS_MIN) }),
    );

  const postAction = async (key: RouteKey, method: "POST" | "DELETE", body?: Record<string, unknown>) => {
    setBusy(key);
    setError(null);
    try {
      const res = await fetch(`/api/barber/appointments/${appt.id}/${ROUTE_PATH[key]}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(body ?? {}), branchId: props.branchId }),
      });
      const data = await readJson(res);
      if (!res.ok) {
        setError(errorOf(data, generic));
        return null;
      }
      return data;
    } catch {
      setError(generic);
      return null;
    } finally {
      setBusy(null);
    }
  };

  const toggleArrived = async () => {
    setMenuOpen(false);
    const data = await postAction("arrived", appt.arrivedAt ? "DELETE" : "POST");
    if (!data) return;
    // «Ya llegó» confirma sola una visita pendiente (t1-m3): el servidor lo dice en `confirmed`.
    const note = appt.arrivedAt
      ? null
      : Number(data.groupConfirmed) > 0
        ? t("barber.agenda.cita.actions.arrivedConfirmedGroup")
        : data.confirmed === true
          ? t("barber.agenda.cita.actions.arrivedConfirmed")
          : t("barber.agenda.cita.actions.arrivedSaved");
    if (data.appointment) props.onChanged(data.appointment as BarberAppointmentDTO, note);
    else await refresh(note);
    // En grupo (revisión r1, M2): los acompañantes también cambiaron.
    if (Number(data.groupConfirmed) > 0) props.onReload?.();
  };

  const remind = async () => {
    setMenuOpen(false);
    const data = await postAction("remind", "POST");
    if (!data) return;
    if (data.sent) toast(t("barber.agenda.cita.actions.remindSent"));
    else if (data.queued) toast(t("barber.agenda.cita.actions.remindQueued"));
    else toast(t("barber.agenda.cita.actions.remindNot", { reason: String(data.reason ?? "—") }), "bad");
  };

  /** Quita un producto de la nota de la visita (DELETE /draft-items). */
  const removeProduct = async (productId: string, name: string) => {
    const data = await postAction("draftItems", "DELETE", { productId });
    if (!data) return;
    draft.setItems(Array.isArray(data.items) ? (data.items as AppointmentDraftItem[]) : []);
    toast(t("barber.agenda.cita.product.removed", { product: name }));
  };

  const openNext = () => {
    setMenuOpen(false);
    setShowNext(true);
    setTab("visit");
    window.setTimeout(() => nextRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }), 30);
  };

  // ── Cerrar: Esc, botón, velo, y arrastrar la hoja hacia abajo ────────
  const winRef = useRef<HTMLDivElement | null>(null);
  const downOnVelo = useRef(false);
  const close = props.onClose;
  useEffect(() => {
    const back = document.activeElement;
    winRef.current?.focus();
    return () => {
      if (back instanceof HTMLElement) back.focus();
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (menuOpen) setMenuOpen(false);
      else if (sub) setSub(null);
      else close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen, sub, close]);

  const drag = useRef<{ y: number; dy: number; id: number } | null>(null);
  const onDragStart = (e: React.PointerEvent) => {
    // Solo la hoja (celular) se arrastra, y nunca desde un botón.
    if (!winRef.current || winRef.current.getBoundingClientRect().width > 720) return;
    if ((e.target as HTMLElement).closest("button, a, input, textarea, select")) return;
    drag.current = { y: e.clientY, dy: 0, id: e.pointerId };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onDragMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId || !winRef.current) return;
    d.dy = Math.max(0, e.clientY - d.y);
    winRef.current.style.transform = `translateY(${d.dy}px)`;
  };
  const onDragEnd = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (d.dy > DRAG_CLOSE_PX) {
      close();
      return;
    }
    if (winRef.current) winRef.current.style.transform = "";
  };

  // ── Pie: la acción que sigue ──────────────────────────────────────────
  let go: React.ReactNode = null;
  if (isRequest && requestExpired) {
    go = null; // venció sin respuesta: ni aceptar ni confirmar (ver el aviso de arriba)
  } else if (isRequest && props.canEdit) {
    go =
      props.canAcceptRequests && props.onAcceptRequest ? (
        <button
          type="button"
          className={css.go}
          data-accept-request=""
          onClick={props.onAcceptRequest}
          disabled={busy !== null}
        >
          <CheckCircle2 size={18} /> {t("barber.agenda.request.accept")}
        </button>
      ) : (
        <Link href="/barber/solicitudes" className={css.go}>
          {t("barber.agenda.request.view")}
        </Link>
      );
  } else if (primary) {
    const money = primary === "DONE" && chargeable;
    go = (
      <button
        type="button"
        className={`${css.go} ${money ? css.goMoney : ""}`}
        onClick={() => void move(primary)}
        disabled={busy !== null}
      >
        {primary === "IN_PROGRESS" ? <Scissors size={18} /> : primary === "DONE" ? <Wallet size={18} /> : <CheckCircle2 size={18} />}
        {money
          ? t("barber.agenda.cita.actions.completeAndCharge", { amount: formatMXN(due) })
          : t(`barber.agenda.cita.go.${primary}`)}
      </button>
    );
  } else if (chargeable && terminal) {
    go = (
      <button type="button" className={`${css.go} ${css.goMoney}`} onClick={props.onCharge} disabled={busy !== null}>
        <Wallet size={18} /> {t("barber.agenda.cita.actions.charge", { amount: formatMXN(due) })}
      </button>
    );
  } else if (canNextVisit && (appt.status === "DONE" || props.sale)) {
    go = (
      <button type="button" className={css.go} onClick={openNext} disabled={busy !== null}>
        <CalendarPlus size={18} /> {t("barber.agenda.cita.actions.nextVisit")}
      </button>
    );
  }

  // ── Menú «Más»: lo raro ───────────────────────────────────────────────
  const menuVisit: { key: string; icon: React.ReactNode; label: string; onClick: () => void }[] = [];
  if (canRemind) menuVisit.push({ key: "remind", icon: <Bell size={16} />, label: t("barber.agenda.cita.actions.remind"), onClick: () => void remind() });
  if (props.canEdit && props.onRepeat) menuVisit.push({ key: "repeat", icon: <Repeat size={16} />, label: t("barber.agenda.cita.actions.repeat"), onClick: () => { setMenuOpen(false); props.onRepeat?.(); } });
  if (props.canEdit && serie.ready && !serie.serie && appt.barberId && appt.status !== "CANCELLED" && appt.status !== "NO_SHOW") {
    menuVisit.push({ key: "repeatEvery", icon: <Repeat size={16} />, label: t("barber.agendaplus.repetir.menu"), onClick: () => { setMenuOpen(false); setSub("repeat"); } });
  }
  if (canNextVisit && !showNext) menuVisit.push({ key: "next", icon: <CalendarPlus size={16} />, label: t("barber.agenda.cita.actions.nextVisit"), onClick: openNext });
  if (canDeposit) menuVisit.push({ key: "deposit", icon: <Wallet size={16} />, label: t("barber.agenda.cita.actions.deposit"), onClick: () => { setMenuOpen(false); setSub("deposit"); } });
  if (canMarkArrived && appt.arrivedAt) menuVisit.push({ key: "arrivedUndo", icon: <UserX size={16} />, label: t("barber.agenda.cita.actions.arrivedUndo"), onClick: () => void toggleArrived() });
  const hasMenu = menuVisit.length > 0 || canCancel;

  const moreButton = (extraClass: string) =>
    hasMenu ? (
      <div className={extraClass}>
        <button
          type="button"
          className={css.btn}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
          aria-label={t("barber.agenda.cita.more")}
        >
          <span className={css.moreLabel}>{t("barber.agenda.cita.more")}</span>
          <MoreHorizontal size={16} />
        </button>
      </div>
    ) : null;

  const tc: T = (key, vars) => t(`barber.clientes.${key}`, vars);

  return (
    <div
      className={css.velo}
      role="presentation"
      onPointerDown={(e) => {
        downOnVelo.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && downOnVelo.current) close();
      }}
    >
      <div
        ref={winRef}
        className={css.win}
        role="dialog"
        aria-modal="true"
        aria-label={appt.clientName ? t("barber.agenda.cita.title", { name: appt.clientName }) : t("barber.agenda.cita.titleNoClient")}
        tabIndex={-1}
        data-cita-ventana=""
      >
        <div
          className={css.grab}
          aria-hidden="true"
          title={t("barber.agenda.cita.grab")}
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          onPointerCancel={onDragEnd}
        />

        {/* ── Cabecera ── */}
        <div
          className={css.head}
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          onPointerCancel={onDragEnd}
        >
          <div className={css.headMain}>
            <div className={css.headRow}>
              <span className={css.pill} data-status={appt.status}>
                {statusLabel}
              </span>
              <span className={css.headClientMobile}>
                {clientLabel}
                {isNewClient ? <span> · {t("barber.agenda.cita.client.new").toLowerCase()}</span> : null}
              </span>
            </div>
            <div className={css.headRow}>
              <h2 className={css.headWhen}>
                {startLabel} – {endLabel}
              </h2>
              <span className={css.headWho}>
                {appt.barberId ? (
                  <span className={css.av} style={{ background: barberColor(appt.barberId) }} aria-hidden="true">
                    {initials(barberName)}
                  </span>
                ) : null}
                {barberName}
              </span>
            </div>
            <p className={css.headDay}>
              {dayLabel}
              {servicesLabel ? ` · ${servicesLabel}` : ""}
            </p>
          </div>
          <div className={css.headActs}>
            {moreButton(css.moreHead)}
            <button type="button" className={css.iconBtn} onClick={close} aria-label={t("barber.agenda.actions.close")}>
              <X size={18} />
            </button>
          </div>

          {steps ? (
            <ol className={css.track} aria-label={t("barber.agenda.detail.status")}>
              {steps.map((s) => (
                <li key={s.status} data-state={s.state} aria-current={s.state === "now" ? "step" : undefined}>
                  {t(`barber.agenda.cita.steps.${s.status}`)}
                  {s.state === "now" ? <span className={css.trackNow}>{t("barber.agenda.cita.stepNow")}</span> : null}
                </li>
              ))}
            </ol>
          ) : (
            <div className={`${css.banner} ${css.bannerBad}`}>
              {appt.status === "CANCELLED" ? <Ban size={16} /> : <UserX size={16} />}
              {appt.status === "CANCELLED"
                ? appt.cancelReason
                  ? t("barber.agenda.cita.cancelledWith", { reason: appt.cancelReason })
                  : t("barber.agenda.cita.cancelled")
                : t("barber.agenda.cita.noShow")}
            </div>
          )}

          {isRequest ? (
            <div className={`${css.banner} ${css.bannerWait}`} data-solicitud={requestExpired ? "vencida" : "pendiente"}>
              <Hourglass size={16} /> {requestExpired ? t("barber.agenda.request.expired") : t("barber.agenda.request.pending")}
            </div>
          ) : null}
          {appt.arrivedAt && preWait ? (
            <div className={`${css.banner} ${css.bannerWait}`}>
              <UserCheck size={16} />
              {t("barber.agenda.cita.arrivedAt", {
                time: minuteToLabel(shopMinuteOfDay(new Date(appt.arrivedAt), timezone)),
              })}
            </div>
          ) : null}
          {props.sale ? (
            <div className={`${css.banner} ${css.bannerOk}`}>
              <CheckCircle2 size={16} />
              <span>
                {t("barber.agenda.cita.money.paidBanner", { amount: formatMXN(props.sale.total) })}{" "}
                <Link href={`/barber/caja/ticket/${props.sale.saleId}`} className={css.lnk} target="_blank">
                  {t("barber.agenda.detail.viewTicket")}
                </Link>
              </span>
            </div>
          ) : null}
          {serie.serie ? <SerieLinea serie={serie.serie} appointmentId={appt.id} t={t} /> : null}
          {grupo.grupo ? (
            <GrupoLinea grupo={grupo.grupo} appointmentId={appt.id} timezone={timezone} t={t} />
          ) : null}

          <div className={css.tabs} role="tablist">
            {(["visit", "client"] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                className={css.tab}
                aria-selected={tab === k}
                onClick={() => setTab(k)}
              >
                {t(`barber.agenda.cita.tabs.${k}`)}
              </button>
            ))}
          </div>
        </div>

        {/* ── Cuerpo ── */}
        <div className={css.body} data-tab={tab}>
          <ClientColumn
            appt={appt}
            info={client}
            canViewClients={props.canViewClients}
            phoneDigits={phoneDigits}
            totalVisits={totalVisits}
            usual={usual}
            lastVisit={lastVisit}
            timezone={timezone}
            intlLocale={intlLocale}
            t={t}
          />

          <div className={css.vis}>
            {error ? (
              <div className={css.errorBox} role="alert">
                {error}
              </div>
            ) : null}

            <div className={css.facts}>
              <div className={css.fact}>
                <Signpost size={16} />
                <span className={css.factK}>{t("barber.agenda.cita.facts.barber")}</span>
                <span className={css.factV}>{barberName}</span>
                {props.canEdit && !terminal ? (
                  <span className={css.factActs}>
                    <button type="button" className={css.lnk} onClick={() => props.onEdit("barber")} disabled={busy !== null}>
                      {t("barber.agenda.cita.facts.changeBarber")}
                    </button>
                  </span>
                ) : null}
              </div>
              <div className={css.fact}>
                <Clock size={16} />
                <span className={css.factK}>{t("barber.agenda.cita.facts.time")}</span>
                <span className={css.factV}>
                  {startLabel} <small>· {formatMinutes(minutes)}</small>
                </span>
                {props.canEdit && !terminal ? (
                  <span className={css.factActs}>
                    <button type="button" className={css.lnk} onClick={() => props.onEdit("time")} disabled={busy !== null}>
                      {t("barber.agenda.cita.facts.moveTime")}
                    </button>
                    <button
                      type="button"
                      className={css.lnk}
                      onClick={plus15}
                      disabled={busy !== null || minutes + PLUS_MIN > BARBER_MAX_APPOINTMENT_MIN}
                      title={t("barber.agenda.cita.facts.plus15Title")}
                    >
                      {busy === "plus15" ? t("barber.agenda.modal.saving") : t("barber.agenda.cita.facts.plus15")}
                    </button>
                  </span>
                ) : null}
              </div>
              <div className={css.fact}>
                <MessageCircle size={16} />
                <span className={css.factK}>{t("barber.agenda.cita.facts.source")}</span>
                <span className={css.factV}>{t(`barber.agenda.detail.sources.${appt.source}`)}</span>
              </div>
            </div>

            {/* Servicios con su precio CONGELADO al reservar. */}
            <section className={css.blk}>
              <div className={css.blkHead}>
                <span className={css.grow}>{t("barber.agenda.cita.money.title")}</span>
              </div>
              <div className={css.lines}>
                {saleLines ? (
                  <>
                    {saleLines.map((l, i) => (
                      <div key={i} className={css.line} data-linea-del-ticket={l.kind}>
                        {l.kind === "product" ? <Package size={16} /> : l.kind === "service" ? <Scissors size={16} /> : <Wallet size={16} />}
                        <span className={css.lineN}>
                          {l.qty > 1 ? `${l.qty} × ` : ""}
                          {l.description}
                        </span>
                        <span className={css.lineP}>{l.amount < 0 ? `−${formatMXN(-l.amount)}` : formatMXN(l.amount)}</span>
                      </div>
                    ))}
                    {(props.sale?.tip ?? 0) > 0 ? (
                      <div className={css.line} data-linea-del-ticket="tip">
                        <Wallet size={16} />
                        <span className={css.lineN}>{t("barber.agenda.cita.money.tip")}</span>
                        <span className={css.lineP}>{formatMXN(props.sale?.tip ?? 0)}</span>
                      </div>
                    ) : null}
                  </>
                ) : appt.services.length === 0 ? (
                  <p className={css.muted}>{t("barber.agenda.card.noServices")}</p>
                ) : (
                  appt.services.map((s) => (
                    <div key={s.id} className={css.line}>
                      <Scissors size={16} />
                      <span className={css.lineN}>{s.serviceName}</span>
                      <span className={css.lineP}>{formatMXN(s.priceAtBooking)}</span>
                    </div>
                  ))
                )}
                {/* Productos agregados desde la visita (nota «Por cobrar»): entran al ticket. */}
                {draftItems.map((p) => (
                  <div key={p.productId} className={css.line} data-producto-de-la-visita={p.productId}>
                    <Package size={16} />
                    <span className={css.lineN}>
                      {p.qty > 1 ? `${p.qty} × ` : ""}
                      {p.name}
                      {p.unavailable ? <small> · {t("barber.agenda.cita.product.unavailable")}</small> : null}
                      {/* Sin existencias suficientes: el cobro lo rechazaría (revisión r1, m3). */}
                      {!p.unavailable && p.stock < p.qty ? (
                        <small data-sin-existencias> · {t("barber.agenda.cita.product.shortStock", { stock: Math.max(0, p.stock) })}</small>
                      ) : null}
                    </span>
                    <span className={css.lineP}>{p.unavailable ? "—" : formatMXN(p.unitPrice * p.qty)}</span>
                    {canAddProduct ? (
                      <button
                        type="button"
                        className={css.lnk}
                        onClick={() => void removeProduct(p.productId, p.name)}
                        disabled={busy !== null}
                        aria-label={t("barber.agenda.cita.product.removeLabel", { product: p.name })}
                      >
                        {t("barber.agenda.cita.product.remove")}
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
              {(props.canEdit && !terminal) || canAddProduct ? (
                <div className={css.lineAdd}>
                  {props.canEdit && !terminal ? (
                    <button type="button" className={css.lnk} onClick={() => props.onEdit("services")} disabled={busy !== null}>
                      <Plus size={15} /> {t("barber.agenda.cita.money.change")}
                    </button>
                  ) : null}
                  {canAddProduct ? (
                    <button type="button" className={css.lnk} onClick={() => setSub("product")} disabled={busy !== null}>
                      <Package size={15} /> {t("barber.agenda.cita.money.addProduct")}
                    </button>
                  ) : null}
                </div>
              ) : null}
              <div className={css.sum}>
                <span>{t("barber.agenda.detail.total")}</span>
                <span className={css.sumR}>{formatMXN(total)}</span>
                {/* Ya cobrada: el anticipo ya va como línea del ticket. */}
                {depositPaid > 0 && !props.sale ? (
                  <>
                    <span className={css.sumDep}>{t("barber.agenda.cita.money.deposit")}</span>
                    <span className={`${css.sumR} ${css.sumDep}`}>−{formatMXN(depositPaid)}</span>
                  </>
                ) : null}
                {depositPending > 0 && !props.sale ? (
                  <>
                    <span>{t("barber.agenda.cita.money.depositPending")}</span>
                    <span className={css.sumR}>{formatMXN(depositPending)}</span>
                  </>
                ) : null}
                {!props.sale ? (
                  <>
                    <span className={css.sumTot}>{t("barber.agenda.cita.money.due")}</span>
                    <span className={`${css.sumR} ${css.sumTot}`}>{formatMXN(due)}</span>
                  </>
                ) : null}
              </div>
              {chargeable && terminal ? <p className={css.small}>{t("barber.agenda.detail.chargeSkipHint")}</p> : null}
            </section>

            {canNextVisit && showNext ? (
              <div ref={nextRef}>
                <NextVisit
                  appt={appt}
                  usual={usual}
                  timezone={timezone}
                  branchId={props.branchId}
                  intlLocale={intlLocale}
                  barbers={props.barbers ?? []}
                  onRepeat={props.onRepeat}
                  onCreated={props.onCreated}
                  t={t}
                />
              </div>
            ) : null}

            <VisitNote
              key={appt.id}
              appt={appt}
              canEdit={props.canEdit}
              busy={busy}
              onSave={(notes) => patch("notes", { notes }, t("barber.agenda.cita.note.saved"))}
              t={t}
            />

            {appt.clientId && props.canViewClients ? (
              <VisitPhotos
                appointmentId={appt.id}
                clientId={appt.clientId}
                canUpload={Boolean(props.canEditClients) && appt.status !== "CANCELLED"}
                t={t}
                tc={tc}
                onMessage={(m) => toast(m)}
              />
            ) : null}
          </div>
        </div>

        {/* ── Pie ── */}
        <div className={css.foot}>
          {canMarkArrived && !appt.arrivedAt && appt.barberName ? (
            <p className={css.footNote}>{t("barber.agenda.cita.foot.waiting", { barber: appt.barberName })}</p>
          ) : canMarkArrived && !appt.arrivedAt ? (
            <p className={css.footNote}>{t("barber.agenda.cita.foot.waitingNoBarber")}</p>
          ) : (
            <span className={css.grow} />
          )}
          {canNoShow ? (
            <button
              type="button"
              className={`${css.btn} ${css.alt}`}
              onClick={() => void move("NO_SHOW")}
              disabled={busy !== null}
            >
              <UserX size={16} /> {t("barber.agenda.cita.actions.noShow")}
            </button>
          ) : null}
          {canMarkArrived && !appt.arrivedAt ? (
            <button
              type="button"
              className={`${css.btn} ${css.alt}`}
              onClick={() => void toggleArrived()}
              disabled={busy !== null}
            >
              <UserCheck size={16} /> {t("barber.agenda.cita.actions.arrived")}
            </button>
          ) : null}
          {moreButton(css.moreFoot)}
          {go}
        </div>

        {/* ── Menú «Más» ── */}
        {menuOpen ? (
          <>
            <div className={css.menuVelo} onClick={() => setMenuOpen(false)} aria-hidden="true" />
            <div className={css.menu} role="menu">
              {menuVisit.length > 0 ? (
                <div className={css.menuG}>
                  <p>{t("barber.agenda.cita.moreGroupVisit")}</p>
                  {menuVisit.map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      role="menuitem"
                      className={css.menuItem}
                      onClick={m.onClick}
                      disabled={busy !== null}
                    >
                      {m.icon} {m.label}
                    </button>
                  ))}
                </div>
              ) : null}
              {canCancel ? (
                <div className={css.menuG}>
                  <p>{t("barber.agenda.cita.moreGroupStatus")}</p>
                  <button
                    type="button"
                    role="menuitem"
                    className={`${css.menuItem} ${css.menuDanger}`}
                    onClick={() => {
                      setMenuOpen(false);
                      setSub("cancel");
                    }}
                    disabled={busy !== null}
                  >
                    <Ban size={16} /> {t("barber.agenda.cita.actions.cancel")}
                  </button>
                </div>
              ) : null}
            </div>
          </>
        ) : null}

        {/* ── Paneles encima ── */}
        {sub === "cancel" ? (
          <CancelPanel
            error={error}
            name={clientLabel}
            withReason={routes.cancelReason}
            busy={busy !== null}
            onBack={() => setSub(null)}
            onConfirm={(reason) =>
              void (conGrupo && alcanceGrupo === "grupo"
                ? cancelGrupo(reason)
                : conSiguientes && alcance === "siguientes"
                  ? cancelSerie(reason)
                  : move("CANCELLED", reason))
            }
            extra={
              conSiguientes || conGrupo ? (
                <>
                  {conGrupo ? <AlcanceGrupo value={alcanceGrupo} onChange={setAlcanceGrupo} t={t} /> : null}
                  {conSiguientes ? <AlcanceCancelar value={alcance} onChange={setAlcance} t={t} /> : null}
                </>
              ) : undefined
            }
            t={t}
          />
        ) : null}
        {sub === "repeat" ? (
          <RepetirPanel
            appointment={appt}
            timezone={timezone}
            branchId={props.branchId}
            locale={props.locale}
            t={t}
            onBack={() => setSub(null)}
            onDone={(note) => {
              setSub(null);
              void serie.reload();
              // Recarga la agenda para que aparezcan las nuevas.
              if (props.onCreated) props.onCreated(appt, note);
              else toast(note);
            }}
          />
        ) : null}
        {sub === "deposit" ? (
          <DepositPanel
            error={error}
            max={total > 0 ? total : null}
            busy={busy !== null}
            onBack={() => setSub(null)}
            onConfirm={async (amount, method) => {
              const data = await postAction("deposit", "POST", depositBody(amount, method));
              if (!data) return;
              setSub(null);
              const note = t("barber.agenda.cita.deposit.saved", { amount: formatMXN(amount) });
              if (data.appointment) props.onChanged(data.appointment as BarberAppointmentDTO, note);
              else await refresh(note);
            }}
            t={t}
          />
        ) : null}
        {sub === "product" ? (
          <ProductPanel
            error={error}
            busy={busy !== null}
            onBack={() => setSub(null)}
            onConfirm={async (product, qty) => {
              const data = await postAction("draftItems", "POST", { productId: product.id, qty });
              if (!data) return;
              // La respuesta trae la nota ya con el producto: se ve y suma al instante.
              if (Array.isArray(data.items)) draft.setItems(data.items as AppointmentDraftItem[]);
              setSub(null);
              toast(t("barber.agenda.cita.product.added", { product: product.name }));
            }}
            t={t}
          />
        ) : null}
      </div>
    </div>
  );
}
