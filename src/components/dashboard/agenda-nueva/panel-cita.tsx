"use client";

/**
 * El panel lateral de la cita (420 px). Se abre al pulsar una tarjeta y la
 * agenda se angosta; sin ventanas modales, como pide el diseño.
 *
 * ⛔ Este panel NO inventa reglas. Cada acción llama a lo que ya existe:
 *   · cambiar de estado → `patchAppointmentStatus` (PATCH /api/appointments/:id/status)
 *   · qué estados caben → `possibleTransitions` (la máquina de estados real)
 *   · cancelar          → el mismo PATCH con motivo, tras `confirmWithReason`
 *   · editar            → `AgendaEditAppointmentModal`, el MISMO del panel de siempre
 *                         (con la ropa del diseño nuevo, `ropa.ts`; misma lógica)
 *   · reagendar         → `useNewAppointmentDialog()`, igual que el panel de siempre
 *                         (y como allí, solo en canceladas y no asistidas)
 *   · WhatsApp          → POST /api/whatsapp/send
 *   · cobrar            → GET /api/invoices/by-appointment/:id + `InvoiceDetailModal`
 *   · ver recibo        → GET /api/appointments/:id/recibo + `ReciboDeLaVisitaVentana` (ws1-t11)
 * El servidor revalida permisos y transiciones en todos los casos; los
 * booleanos de `permissions` solo esconden lo que la API va a rechazar.
 */

import { Fragment, startTransition, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import toast from "react-hot-toast";
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CalendarClock,
  Check,
  CreditCard,
  DoorOpen,
  ExternalLink,
  FileText,
  MessageCircle,
  Pencil,
  Receipt,
  RotateCcw,
  SkipForward,
  UserPlus,
  UserX,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import { useAgenda } from "@/components/dashboard/agenda/agenda-provider";
import { useNewAppointmentDialog } from "@/components/dashboard/new-appointment/new-appointment-provider";
import { InvoiceDetailModal } from "@/components/dashboard/billing/invoice-detail-modal";
import { ModalPedirAnticipo } from "@/components/dashboard/billing/modal-pedir-anticipo";
// ws1-t4 (8d): una cita terminada SIN nota se cobra en un paso (concepto + pago).
import { CobrarHoy } from "@/components/dashboard/cobrar-hoy/cobrar-hoy";
// ws1-t11 (arreglo 6): «Ver recibo» enseña lo que se cobró en la visita, no «Cobrar hoy».
import { ReciboDeLaVisitaVentana, type ReciboRespuesta } from "./recibo-de-la-visita";
import { botonDeCitaTerminada } from "@/lib/agenda/recibo-de-la-visita";
import { AgendaEditAppointmentModal } from "@/components/dashboard/agenda/agenda-edit-appointment-modal";
import { RanuraCita } from "@/components/specialties/orthodontics/agenda/RanuraCita";
// ws1-t10: indicaciones de cuidado y constancia de asistencia de la cita.
import { RanuraIndicaciones } from "@/components/indicaciones/ranura-indicaciones";
// v17 (decisión 2 de Rafael): «En esta cita: resina $700 (hecha) · Debe hoy $700».
import { EnEstaCita } from "@/components/dashboard/plan-a-agenda/en-esta-cita";
import { esCitaOrtoConHoja } from "@/lib/orthodontics/agenda-constants";
import { ocultarAnticipoPorMensualidad } from "@/lib/orthodontics/anticipo-control";
import { paramsDeReagendar, type DatosDeReagendar } from "@/components/dashboard/plan-a-agenda/agendar-plan-datos";
import { patchAppointmentStatus, rescheduleAppointment } from "@/lib/agenda/mutations";
import { preguntaAntesDelEstado, usePedirDoctor, type DoctorElegible } from "@/components/dashboard/agenda/elegir-doctor-cita";
import { enviarConAvisoDeSobreagenda, type AvisoSobreagenda } from "@/lib/agenda/agenda-flexible";
import { ConfirmarSobreagenda } from "./confirmar-sobreagenda";
import { possibleTransitions } from "@/lib/agenda/transitions";
import { useAyudaDelPaso } from "@/lib/agenda/ayuda-de-pasos";
import { formatTimeInTz } from "@/lib/agenda/date-ranges";
import type { Role } from "@prisma/client";
import type { AgendaAppointmentDTO, AppointmentStatus } from "@/lib/agenda/types";
import { aCitaVista, type CitaVista } from "@/lib/agenda-nueva/vista-modelo";
import { citaContada, ESTADO_LEGACY_PENDIENTE, estadoNormalizado } from "@/lib/agenda-nueva/estados";
import { fechaCorta } from "@/lib/agenda-nueva/fechas";
import { diaEnTz } from "@/lib/agenda-nueva/geometria";
import { useAgendaNueva } from "./contexto-agenda-nueva";
import { useMinuto } from "./usar-minuto";
import { ROPA_EDITAR_CITA } from "./ropa";
import s from "./agenda-nueva.module.css";
import { ORIGEN_WALK_IN, origenCorto, subtituloDeLaCita, textoDuracion } from "@/lib/agenda-nueva/origen-cita";
import { plazoApartadoEnPalabras } from "@/lib/agenda-nueva/plazo-apartado";
import { cancelarCitaEnServidor, useCancelarCita, type RespuestaCancelarCita } from "./cancelar-con-dinero";
import { AvisoGoogleCita } from "./google-calendario";
import { mensajeDeError } from "@/lib/errores/mensaje-de-error";
import { useT } from "@/i18n/i18n-provider";

/* ═══ Flujo de la cita ══════════════════════════════════════════════════
   El diseño enseña cinco pasos: Confirmada → Llegó → En consulta → Atendida
   → Cobrada. Los cuatro primeros son estados reales del sistema. El quinto
   no: «cobrada» vive en la factura, no en la cita, y saberlo costaría una
   consulta por cita. Se sustituye por «Salió» (CHECKED_OUT), que sí es un
   estado real y es el final del pipeline. Queda anotado en el reporte.

   Los pasos llevan el NOMBRE del estado, el mismo del chip de arriba y el de
   la ficha del paciente («Registrado», «Completada»), no el del prototipo
   («Llegó», «Atendida»): en el mismo panel, el chip diciendo «Completada» y
   el paso resaltado diciendo «Atendida» se leen como dos cosas distintas.
   ═══════════════════════════════════════════════════════════════════════ */

// «Registrado» es el nombre del estado en toda la app (ficha y chip, estados.test); el botón que lleva a él
// dice ahora «Registrar llegada» (ws1-t1, N-47: el paso y el botón usaban verbos distintos).
const PASOS = ["Confirmada", "Registrado", "En consulta", "Completada", "Salió"] as const;
/** ws1-t1 (N-44): una cita de la fila de espera nunca se confirmó: su primer paso dice de dónde vino. */
const PASOS_WALK_IN = ["Sin cita (fila)", "Registrado", "En consulta", "Completada", "Salió"] as const;

/**
 * Dónde cae cada estado en el recorrido de cinco pasos.
 *
 *  · `hechos` — cuántos pasos están COMPLETADOS (se pintan en verde).
 *  · `actual` — el paso que describe el estado de AHORA, resaltado en morado;
 *    `-1` si el estado no «está» en ningún paso, solo los ha dejado atrás.
 *
 * Son dos números y no uno porque no es lo mismo «ya llegó» que «está
 * esperando»: con un solo número, un paciente en la sala de espera resaltaba
 * el paso «En consulta» con el subtítulo «llegó 11:04 · espera 24 min» debajo,
 * que se contradice consigo mismo. Es el mismo reparto que hace el prototipo.
 */
const RECORRIDO: Record<AppointmentStatus, { hechos: number; actual: number }> = {
  SCHEDULED: { hechos: 0, actual: -1 },
  CONFIRMED: { hechos: 1, actual: -1 },
  // Llegó y está esperando: «Registrado» es el paso en el que está, no uno pasado.
  CHECKED_IN: { hechos: 1, actual: 1 },
  // Ya está dentro, pero la consulta no ha empezado.
  IN_CHAIR: { hechos: 2, actual: -1 },
  IN_PROGRESS: { hechos: 2, actual: 2 },
  COMPLETED: { hechos: 4, actual: -1 },
  CHECKED_OUT: { hechos: 5, actual: -1 },
  // Las dos terminales se salen del carril: el panel enseña un aviso, no pasos.
  CANCELLED: { hechos: -1, actual: -1 },
  NO_SHOW: { hechos: -1, actual: -1 },
};

interface AccionEstado {
  etiqueta: string;
  icono: LucideIcon;
  destino: AppointmentStatus;
}

/** Cómo se llama y con qué ícono se pinta cada destino posible. */
const ACCIONES: Partial<Record<AppointmentStatus, Omit<AccionEstado, "destino">>> = {
  // El diseño dice «Confirmar por WhatsApp». Aquí es solo «Confirmar»: en el
  // sistema, confirmar es que el paciente confirmó, y mandarle el mensaje es
  // otra acción (el botón de WhatsApp de arriba, que además marca el
  // recordatorio como enviado). Juntarlas mentiría en el expediente.
  CONFIRMED: { etiqueta: "Confirmar cita", icono: Check },
  CHECKED_IN: { etiqueta: "Registrar llegada", icono: DoorOpen },
  IN_CHAIR: { etiqueta: "Pasar al sillón", icono: ArrowRight },
  IN_PROGRESS: { etiqueta: "Pasar a consulta", icono: ArrowRight },
  COMPLETED: { etiqueta: "Terminar consulta", icono: Check },
  CHECKED_OUT: { etiqueta: "Marcar salida", icono: DoorOpen },
  SCHEDULED: { etiqueta: "Reabrir cita", icono: RotateCcw },
};

/**
 * Qué destinos son «el siguiente paso» desde cada estado, EN ORDEN DE
 * PREFERENCIA. Se coge el primero que la máquina de estados permita **a este
 * rol**; los demás que también permita salen como botón secundario.
 *
 * 🔴 Tiene que ser una LISTA y no un solo destino, porque el camino depende
 * del rol y elegir a ciegas dejaba a media clínica sin botón:
 *
 *  · Un DOCTOR con una cita agendada no puede confirmarla (confirmar es de
 *    recepción) pero sí empezar la consulta. Con un solo destino se le pintaba
 *    «Confirmar cita», el servidor devolvía 403, y no le quedaba NINGÚN camino
 *    para pasar su cita a «en consulta» desde la agenda.
 *  · RECEPCIÓN con un paciente en sala no puede pasarlo a consulta (es
 *    clínico) pero sí sentarlo en el sillón.
 *
 * La causa de fondo era preguntar a `possibleTransitions` sin `role`: ese
 * filtro es solo estructural y daba por buenas transiciones prohibidas para el
 * rol. Lo encontró el revisor.
 */
const SIGUIENTES: Partial<Record<AppointmentStatus, AppointmentStatus[]>> = {
  SCHEDULED: ["CONFIRMED", "CHECKED_IN", "IN_CHAIR", "IN_PROGRESS"],
  CONFIRMED: ["CHECKED_IN", "IN_CHAIR", "IN_PROGRESS"],
  CHECKED_IN: ["IN_PROGRESS", "IN_CHAIR"],
  IN_CHAIR: ["IN_PROGRESS", "COMPLETED"],
  IN_PROGRESS: ["COMPLETED"],
  COMPLETED: ["CHECKED_OUT"],
  // Reabrir es cosa de administradores; a los demás ni se les pinta el botón.
  CANCELLED: ["SCHEDULED"],
  NO_SHOW: ["SCHEDULED"],
};

export interface PanelCitaProps {
  /**
   * `Clinic.cfdiTaxMode` ("exempt" | "iva16"). 🔴 Obligatorio y sin valor por
   * defecto a propósito: con `null`, el cobro resuelve «exento» y una clínica
   * con IVA timbraría su CFDI sin desglose. Sería una diferencia FISCAL
   * causada solo por tener la bandera encendida. Lo encontró el revisor.
   */
  clinicTaxMode: string | null;
  /** El rol de quien mira; sin él no se sabe qué transiciones le tocan. */
  userRole?: Role;
  /** ws1-t11 — quien mira: un DOCTOR «toma» una cita «Sin doctor» asignándosela a sí mismo. */
  userId?: string;
}

export function PanelCita({ clinicTaxMode, userRole, userId }: PanelCitaProps) {
  const t = useT();
  // ws1-t2 (9a): la línea de ayuda bajo «Marcar llegada», «Pasar al sillón» y «Pasar a consulta».
  const ayudaDelPaso = useAyudaDelPaso();
  const { state, dispatch, permissions, invalidateRangeCache } = useAgenda();
  // El MISMO reloj por minuto que la cuadrícula: sin él, los minutos de espera
  // se congelaban al abrir el panel y «No asistió» no aparecía al cumplirse la
  // gracia de 15 min hasta cerrar y volver a abrir.
  const ahora = useMinuto();
  const ag = useAgendaNueva();
  const router = useRouter();
  const { open: abrirNuevaCita } = useNewAppointmentDialog();
  // H15 (ws1-t4) y C-86 (ws1-t1): cancelar pregunta qué hacer con el dinero pagado y si se avisa al
  // paciente — el MISMO diálogo que la ficha y «Editar cita» del expediente.
  const cancelarCita = useCancelarCita();
  // ws1-t11 (D9) — «¿Quién lo atiende?» al llegar, y el doctor obligatorio al iniciar la consulta.
  const pedirDoctor = usePedirDoctor();
  const [asignando, setAsignando] = useState(false);

  const [enVuelo, setEnVuelo] = useState<AppointmentStatus | null>(null);
  const [enviandoWa, setEnviandoWa] = useState(false);
  const [factura, setFactura] = useState<Parameters<typeof InvoiceDetailModal>[0]["invoice"] | null>(
    null,
  );
  const [buscandoFactura, setBuscandoFactura] = useState(false);
  // ws1-t11 (arreglo 6): abrir la nota con el cobro abierto («Cobrar») o solo a verla (desde el recibo, ya pagada).
  const [facturaConCobro, setFacturaConCobro] = useState(true);
  // ws1-t11 (arreglo 6): el recibo de la visita de una cita terminada (null = no aplica o sin permiso).
  const [recibo, setRecibo] = useState<{ cita: string; datos: ReciboRespuesta | "cargando" | "error" } | null>(null);
  const [viendoRecibo, setViendoRecibo] = useState(false);
  const [releerRecibo, setReleerRecibo] = useState(0);
  // ws1-t4 (8d): la cita sin nota que se está cobrando con «Cobrar hoy».
  const [cobrarHoy, setCobrarHoy] = useState<{ id: string; motivo: string | null } | null>(null);
  const [editando, setEditando] = useState(false);
  // WS1-T5 (revisión t8, N-A1): «Reabrir cita» con el hueco ya ocupado, con la
  // bandera `agenda-flexible` → «¿Seguro?» y se reabre sobreagendada.
  const [avisoReabrir, setAvisoReabrir] = useState<{
    aviso: AvisoSobreagenda;
    responder: (si: boolean) => void;
  } | null>(null);
  const [pidiendoAnticipo, setPidiendoAnticipo] = useState(false);
  // ws1-t10 (decisión 5): cómo cobra el caso de un control de ortodoncia. `undefined` = la
  // ranura todavía no contesta; `null` = esta cita no tiene caso. Ver «Pedir anticipo».
  const [modoCobroOrto, setModoCobroOrto] = useState<"PRECIO_TOTAL" | "PAGO_POR_CONTROL" | null | undefined>(undefined);

  const dto = useMemo(
    () => state.appointments.find((a) => a.id === ag.citaAbiertaId) ?? null,
    [state.appointments, ag.citaAbiertaId],
  );

  /** ws1-t11 — a quién se le puede dar la cita: quien recibe citas (las opciones de «Nueva cita»). */
  const doctoresElegibles = useMemo<DoctorElegible[]>(
    () => state.doctors.filter((d) => d.activeInAgenda !== false).map((d) => ({ id: d.id, nombre: d.displayName })),
    [state.doctors],
  );

  const cita = useMemo<CitaVista | null>(
    () =>
      dto
        ? aCitaVista(dto, {
            timezone: state.timezone,
            doctores: state.doctors,
            unidades: state.resources,
            ahora,
            nombreSinDoctor: t("agenda.sinDoctor.nombre"),
          })
        : null,
    [dto, state.timezone, state.doctors, state.resources, ahora, t],
  );

  // ws1-t11 (arreglo 6): con la cita terminada, qué se cobró en la visita. Decide el botón grande («Cobrar» o, ya
  // pagada, el siguiente paso con «Ver recibo» al lado) y es lo que enseña «Ver recibo». Sin `billing.view` el
  // servidor contesta 403 y todo queda como antes.
  const citaTerminadaId = dto && (dto.status === "COMPLETED" || dto.status === "CHECKED_OUT") ? dto.id : null;
  useEffect(() => {
    if (!citaTerminadaId) { setRecibo(null); return; }
    let vivo = true;
    setRecibo((r) => (r?.cita === citaTerminadaId && typeof r.datos === "object" ? r : { cita: citaTerminadaId, datos: "cargando" }));
    fetch(`/api/appointments/${encodeURIComponent(citaTerminadaId)}/recibo`, { credentials: "include" })
      .then(async (r) => (r.ok ? ((await r.json()) as ReciboRespuesta) : r.status === 403 ? null : "error" as const))
      .then((d) => { if (vivo) setRecibo(d === null ? null : { cita: citaTerminadaId, datos: d }); })
      .catch(() => { if (vivo) setRecibo({ cita: citaTerminadaId, datos: "error" }); });
    return () => { vivo = false; };
  }, [citaTerminadaId, dto?.status, releerRecibo]);

  /** La siguiente cita del mismo responsable ese día — la tarjeta gris del pie. */
  const siguiente = useMemo(() => {
    if (!dto || !cita) return null;
    // ws1-t11 — sin doctor no hay «siguiente con…»: emparejaría con cualquier otra «Sin doctor».
    if (!dto.doctor?.id) return null;
    const finMs = dto.endsAt ? new Date(dto.endsAt).getTime() : new Date(dto.startsAt).getTime();
    const mismas = state.appointments
      .filter(
        (a) =>
          a.id !== dto.id &&
          a.doctor?.id === dto.doctor?.id &&
          diaEnTz(a.startsAt, state.timezone) === diaEnTz(dto.startsAt, state.timezone) &&
          citaContada(a.status) &&
          new Date(a.startsAt).getTime() >= finMs,
      )
      .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
    const n = mismas[0];
    if (!n) return null;
    return `${n.patient.name} · ${formatTimeInTz(n.startsAt, state.timezone)}`;
  }, [dto, cita, state.appointments, state.timezone]);

  const transiciones = useMemo(
    () =>
      // 🔴 Una fila legacy en `PENDING` NO ofrece ninguna transición: se PINTA
      // como agendada, pero `PATCH /api/appointments/:id/status` la rechaza con
      // 409 `legacy_status`, así que cada botón acababa en un cambio optimista
      // revertido y un «[409] Status PENDING ya no soportado». La agenda de
      // siempre tampoco le pinta botones (pasa el PENDING tal cual a la
      // máquina de estados). Lo encontró el revisor de la integración.
      // (`String()`: el TIPO no conoce PENDING, la base sí — ver estados.ts.)
      dto && String(dto.status) !== ESTADO_LEGACY_PENDIENTE
        ? // 🔴 CON `role`: sin él este filtro es solo estructural y da por
          // buenas transiciones que el rol tiene prohibidas — el botón se
          // pintaba y el servidor devolvía 403.
          possibleTransitions(estadoNormalizado(dto.status), {
            role: userRole,
            now: ahora,
            appointmentStart: new Date(dto.startsAt),
          })
        : [],
    [dto, userRole, ahora],
  );

  const cambiarEstado = useCallback(
    async (destino: AppointmentStatus): Promise<boolean> => {
      if (!dto) return false;

      const esCancelar = destino === "CANCELLED";
      if (esCancelar ? !permissions.canCancel : !permissions.canEdit) {
        toast.error("No tienes permiso para esta acción.");
        return false;
      }

      let respuesta: RespuestaCancelarCita | null = null;
      if (esCancelar) {
        respuesta = await cancelarCita.preguntar(dto.id);
        if (!respuesta.confirmed) return false;
      }

      // ws1-t11 (D9) — una cita «Sin doctor»: al llegar se pregunta quién lo atiende (opcional) y al
      // iniciar la consulta es obligatorio (a un DOCTOR no: el servidor se la asigna). Cancelar = nada cambia.
      let doctorElegido: { doctorId?: string | null } | undefined;
      const pregunta = esCancelar
        ? null
        : preguntaAntesDelEstado({ destino, citaDoctorId: dto.doctor?.id ?? null, role: userRole });
      if (pregunta) {
        const r = await pedirDoctor.pedir({ modo: pregunta, paciente: cita?.nombrePaciente ?? null, doctores: doctoresElegibles });
        if (!r) return false;
        if (r.doctorId) doctorElegido = { doctorId: r.doctorId };
      }

      const original: AgendaAppointmentDTO = dto;
      setEnVuelo(destino);
      dispatch({ type: "OPTIMISTIC_STATUS", id: dto.id, status: destino });

      try {
        const actualizada: AgendaAppointmentDTO | null = respuesta
          ? (await cancelarCitaEnServidor(dto.id, respuesta)).appointment
          : await enviarConAvisoDeSobreagenda({
              enviar: (confirmacion) => patchAppointmentStatus(dto.id, destino, confirmacion, doctorElegido),
              preguntar: (aviso) =>
                new Promise<boolean>((responder) => setAvisoReabrir({ aviso, responder })),
              // ws1-t11 (P1 v2) — al llegar con un doctor elegido que ya tiene otra cita, el «¿Seguro?» habla de
              // ESE doctor (no del sillón): el 409 `sobreagendable` se confirma y la cita queda como sobreturno.
              intento: { doctorId: doctorElegido?.doctorId ?? dto.doctor?.id ?? null, resourceId: dto.resourceId },
              timeZone: state.timezone,
            });
        if (!actualizada) {
          // Dijo «Cancelar» en el «¿Seguro?»: nada cambió.
          dispatch({ type: "ROLLBACK_STATUS", original });
          return false;
        }
        startTransition(() => {
          dispatch({ type: "REPLACE_APPOINTMENT", appointment: actualizada });
        });
        // El caché SWR de rangos guarda la respuesta anterior: sin invalidarlo,
        // volver al día tras un refresh repone la cita con el estado viejo.
        invalidateRangeCache();
        // Empezar la consulta lleva a la ficha con la consulta en curso, igual
        // que la agenda de siempre: `?appointment=` es esa intención, y qué
        // pantalla abre lo decide la ficha según la clínica. Solo si el
        // servidor aceptó el cambio.
        if (destino === "IN_PROGRESS" && original.patient?.id) {
          router.push(`/dashboard/patients/${original.patient.id}?appointment=${original.id}`);
        }
        return true;
      } catch (err) {
        dispatch({ type: "ROLLBACK_STATUS", original });
        const e = err as { status?: number; reason?: string; error?: string; message?: string };
        const detalle = e?.reason ?? e?.error ?? e?.message ?? "No se pudo cambiar el estado.";
        toast.error(`${e?.status ? `[${e.status}] ` : ""}${detalle}`);
        return false;
      } finally {
        setEnVuelo(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dto, permissions, cancelarCita, dispatch, invalidateRangeCache, router, state.timezone, userRole, pedirDoctor.pedir, doctoresElegibles],
  );

  /**
   * ws1-t11 — ponerle doctor a una «Sin doctor» sin cambiar nada más (PATCH con solo `doctorId`).
   * Un DOCTOR solo se la puede dar a sí mismo («Tomar cita»); los demás eligen.
   */
  const asignarDoctor = useCallback(async () => {
    if (!dto || dto.doctor?.id) return;
    let doctorId: string | null = null;
    if (userRole === "DOCTOR") {
      doctorId = userId ?? null;
    } else {
      const r = await pedirDoctor.pedir({ modo: "asignar", paciente: dto.patient?.name ?? null, doctores: doctoresElegibles });
      doctorId = r?.doctorId ?? null;
    }
    if (!doctorId) return;
    setAsignando(true);
    try {
      // v2 (m5): si ese doctor ya tiene otra cita a esa hora y la clínica puede sobreagendar, el servidor contesta
      // 409 `sobreagendable`: se pregunta «¿Seguro?» (como al cambiar de estado) y se reenvía confirmado.
      const r = await enviarConAvisoDeSobreagenda({
        enviar: (confirmacion) => rescheduleAppointment(dto.id, { doctorId, ...(confirmacion ?? {}) }),
        preguntar: (aviso) => new Promise<boolean>((responder) => setAvisoReabrir({ aviso, responder })),
        intento: { doctorId, resourceId: dto.resourceId },
        timeZone: state.timezone,
      });
      if (!r) return; // dijo «Cancelar» en el «¿Seguro?»: nada cambió.
      const { appointment } = r;
      startTransition(() => {
        dispatch({ type: "REPLACE_APPOINTMENT", appointment });
      });
      invalidateRangeCache();
      toast.success(t("agenda.sinDoctor.asignar.listo"));
    } catch (err) {
      const e = err as { reason?: string; error?: string; message?: string };
      toast.error(e?.reason ?? mensajeDeError(err, t, { porDefecto: t("agenda.sinDoctor.asignar.error") }));
    } finally {
      setAsignando(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dto, userRole, userId, pedirDoctor.pedir, doctoresElegibles, dispatch, invalidateRangeCache, t, state.timezone]);

  const enviarWhatsapp = useCallback(async () => {
    if (!dto) return;
    setEnviandoWa(true);
    try {
      const res = await fetch("/api/whatsapp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointmentId: dto.id }),
      });
      const cuerpo = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(cuerpo?.error ?? "No se pudo enviar el WhatsApp.");
      toast.success("Recordatorio enviado por WhatsApp.");
    } catch (err) {
      toast.error(mensajeDeError(err, t, { porDefecto: "No se pudo enviar el WhatsApp." }));
    } finally {
      setEnviandoWa(false);
    }
  }, [dto]);

  const abrirCobro = useCallback(async (opciones: { sinMirarElRecibo?: boolean } = {}) => {
    if (!dto) return;
    // ws1-t11 (arreglo 6): con el recibo de la visita ya leído y algo por cobrar, se cobra LA nota que debe (no la
    // ligada a la cita, que puede estar pagada); si deben varias, el recibo, para elegir.
    const yaLeido = recibo && recibo.cita === dto.id && typeof recibo.datos === "object" ? recibo.datos : null;
    if (!opciones.sinMirarElRecibo && yaLeido?.estado === "con_saldo") {
      const deben = yaLeido.notas.filter((n) => n.debe > 0.005 && n.status !== "DRAFT");
      const unica = deben.length === 1 ? yaLeido.facturas.find((f) => f.id === deben[0].id) : null;
      if (unica) {
        setFacturaConCobro(true);
        setFactura(unica as unknown as NonNullable<typeof factura>);
        return;
      }
      if (deben.length > 1) {
        setViendoRecibo(true);
        return;
      }
    }
    setBuscandoFactura(true);
    try {
      const res = await fetch(`/api/invoices/by-appointment/${dto.id}`);
      if (res.status === 404) {
        // ws1-t11 (arreglo 6): la nota de la visita pudo cobrarse sin ligarse a la cita («Cobrar hoy» del
        // expediente). Si la visita ya tiene notas, se enseña su recibo (cobrar ESA nota), no una nota nueva.
        if (!opciones.sinMirarElRecibo && (dto.status === "COMPLETED" || dto.status === "CHECKED_OUT")) {
          const r = await fetch(`/api/appointments/${encodeURIComponent(dto.id)}/recibo`, { credentials: "include" }).catch(() => null);
          const datos = r?.ok ? ((await r.json().catch(() => null)) as ReciboRespuesta | null) : null;
          if (datos && Array.isArray(datos.notas) && datos.notas.length > 0) {
            setRecibo({ cita: dto.id, datos });
            setViendoRecibo(true);
            return;
          }
        }
        // ws1-t4 #70: un control de ortodoncia no lleva factura propia (va en la
        // mensualidad, o se cobra desde su caso): decir «no tiene factura» y dejar
        // al usuario sin camino era el «Cobrar» que no sirve; el que sirve es el
        // recuadro de Ortodoncia de este mismo panel.
        // ws1-t4 (8d): sin nota y fuera de ortodoncia, «Cobrar hoy» (concepto del motivo,
        // pago y saldo en un paso, la nota ligada a ESTA cita) en vez de un callejón.
        if (!esCitaOrtoConHoja(dto.reason ?? null)) {
          // Sin "billing.create" no hay nota que crear (el POST daría 403).
          if (!permissions.canCreateInvoice) {
            toast.error("Esta cita no tiene nota y tu usuario no puede crearla. Pídeselo a recepción.");
            return;
          }
          setCobrarHoy({ id: dto.id, motivo: dto.reason ?? null });
          return;
        }
        toast(
          "Este control no lleva factura propia: cóbralo desde el recuadro de Ortodoncia de esta cita (mensualidad o extra del caso).",
          { duration: 6000 },
        );
        return;
      }
      const cuerpo = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(cuerpo?.error ?? "No se pudo abrir el cobro.");
      setFacturaConCobro(true);
      setFactura(cuerpo.invoice);
    } catch (err) {
      toast.error(mensajeDeError(err, t, { porDefecto: "No se pudo abrir el cobro." }));
    } finally {
      setBuscandoFactura(false);
    }
  }, [dto, permissions.canCreateInvoice, recibo]);

  if (!cita || !dto) return null;

  // ws1-t11 (arreglo 6): «Ver recibo» — lo que se cobró en la visita. Si no se pudo leer, se vuelve a pedir; sin
  // permiso de ver cobros (no hay recibo), el cobro de siempre, que lo dice.
  const verRecibo = () => {
    if (!recibo) { void abrirCobro(); return; }
    if (recibo.cita !== dto.id || recibo.datos === "error") setReleerRecibo((n) => n + 1);
    setViendoRecibo(true);
  };

  const permitida = (e: AppointmentStatus) => transiciones.includes(e);
  // ws1-t11 (D3) — un DOCTOR con una «Sin doctor»: puede tomarla, marcar la llegada e iniciarla; no
  // editarla, cancelarla ni marcarla no-asistió mientras no sea suya (el servidor lo rechazaría).
  const sinDoctor = !dto.doctor?.id;
  const doctorSinSuCita = sinDoctor && userRole === "DOCTOR";
  const puedeAsignarDoctor =
    sinDoctor &&
    permissions.canEdit &&
    cita.estado !== "CANCELLED" &&
    cita.estado !== "NO_SHOW" &&
    (userRole !== "DOCTOR" || !!userId) &&
    (userRole === "DOCTOR" || doctoresElegibles.length > 0);

  // El siguiente paso: el primero de la lista de preferencia que ESTE rol
  // pueda dar. Los demás que también pueda, abajo como secundarios.
  const aAccion = (destino: AppointmentStatus): AccionEstado | null => {
    const a = ACCIONES[destino];
    return a ? { ...a, destino } : null;
  };
  const esCobro = cita.estado === "COMPLETED" || cita.estado === "CHECKED_OUT";
  const candidatos = (SIGUIENTES[cita.estado] ?? []).filter(permitida);
  const principal = candidatos[0] ? aAccion(candidatos[0]) : null;
  // ws1-t11 (arreglo 6): el recibo de ESTA cita, ya leído.
  const reciboListo = recibo && recibo.cita === dto.id && typeof recibo.datos === "object" ? recibo.datos : null;
  // Con la cita terminada el botón grande es «Cobrar» («Ver recibo» si ya salió). Con la visita ya PAGADA, el
  // botón grande es el siguiente paso («Marcar salida») y «Ver recibo» va con los secundarios (ws1-t11).
  const botonTerminada = esCobro
    ? botonDeCitaTerminada(cita.estado === "CHECKED_OUT" ? "CHECKED_OUT" : "COMPLETED", reciboListo?.estado ?? null)
    : null;
  // Pagada pero sin un siguiente paso que este rol pueda dar: el botón grande es «Ver recibo».
  const botonGrande = botonTerminada === "siguiente_paso" && !principal ? "ver_recibo" : botonTerminada;
  // Con «Cobrar» o «Ver recibo» de botón grande, el paso principal («Marcar salida») baja con los secundarios.
  // Antes se quedaba fuera de los dos sitios y el paso «Salió» era inalcanzable desde aquí.
  const cobroArriba = botonGrande === "cobrar" || botonGrande === "ver_recibo";
  const otrosPasos = (cobroArriba ? candidatos : candidatos.slice(1))
    .map(aAccion)
    .filter((a): a is AccionEstado => a !== null);
  // `cita.estado` y no `dto.status`: ya viene normalizado, así que una fila
  // legacy en `PENDING` no deja esto en `undefined` (que tumbaba el render).
  const recorrido = RECORRIDO[cita.estado];
  const terminal = recorrido.hechos === -1;
  // El detalle del estado va debajo del paso resaltado; si no hay ninguno
  // resaltado, debajo del último completado, que es donde el ojo lo busca.
  const pasoConDetalle = recorrido.actual >= 0 ? recorrido.actual : recorrido.hechos - 1;

  const hrefExpediente = cita.pacienteId ? `/dashboard/patients/${cita.pacienteId}` : null;

  return (
    <>
      {cancelarCita.elemento}
      <aside className={`${s.panel} ${s.panelCita}`} aria-label="Detalle de la cita">
        <div className={s.panelCabecera}>
          <span className={s.panelRotulo}>Cita</span>
          {hrefExpediente && (
            <Link
              className={s.panelIconoBoton}
              // SIN `?appointment=`: en la ficha ese parámetro significa «consulta
              // en curso» y abre Nueva consulta. Mirar una cita de mañana no es
              // empezarla; para eso está «Pasar a consulta».
              href={hrefExpediente}
              aria-label="Abrir la cita completa"
              title="Abrir la cita completa"
            >
              <ExternalLink size={20} strokeWidth={2} />
            </Link>
          )}
          <button
            type="button"
            className={`${s.panelIconoBoton} ${s.panelCerrar}`}
            onClick={ag.cerrarPanel}
            aria-label="Cerrar el panel"
          >
            <X size={20} strokeWidth={2} />
          </button>
        </div>

        <div className={s.panelDesplaza}>
          {/* WS1-T9: «El evento de Google cambió / se eliminó» (solo citas convertidas desde Google). */}
          <AvisoGoogleCita citaId={dto.id} onCancelar={() => void cambiarEstado("CANCELLED")} />
          {/* ── Paciente ── */}
          <div className={s.panelPaciente}>
            <span className={s.panelAvatar} style={{ background: cita.colorResponsable }}>
              {iniciales(cita.nombrePaciente)}
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              {hrefExpediente ? (
                <Link className={s.panelNombre} href={hrefExpediente}>
                  {cita.nombrePaciente}
                </Link>
              ) : (
                <div className={s.panelNombre}>{cita.nombrePaciente}</div>
              )}
              {/* ws1-t1 (C-94): el subtítulo dice el ESTADO y de dónde vino (antes «Cita agendada en la
                  clínica» fija, también en una cancelada o en un walk-in en consulta). */}
              <div className={s.panelSub}>{subtituloDeLaCita(cita.chip, dto.source, dto.isWalkIn === true)}</div>
            </div>
          </div>

          {/* ── Dos acciones rápidas ──
              El diseño pone tres (WhatsApp, Llamar, Expediente). «Llamar»
              necesita el teléfono del paciente, que NO viaja en el payload de
              la agenda; traerlo obligaría a cargar la ficha entera por cada
              clic o a mandar el teléfono de todos los pacientes del día al
              navegador. Se queda fuera y va anotado en el reporte. */}
          <div className={s.panelAcciones3}>
            {/* `POST /api/whatsapp/send` pide administrador Y «Enviar WhatsApp»
                con el override de la persona (ws1-t11 v3). El servidor de la
                agenda lo resuelve con `canSendManualReminder`, el espejo de esa
                regla (agenda/page.tsx). Antes aquí se miraba solo el rol: a un
                ADMIN al que el dueño le apagó el permiso le salía un botón que
                el servidor rechazaba con 403 (m1 de t2, ws1-t11 v5). */}
            {permissions.canSendReminder === true && (
              <button
                type="button"
                className={s.panelAccion3}
                onClick={enviarWhatsapp}
                disabled={enviandoWa}
              >
                <MessageCircle size={18} strokeWidth={2} color="var(--ag-verde)" />
                {enviandoWa ? "Enviando…" : "WhatsApp"}
              </button>
            )}
            <button
              type="button"
              className={s.panelAccion3}
              onClick={() => hrefExpediente && router.push(hrefExpediente)}
              disabled={!hrefExpediente}
              title={hrefExpediente ? undefined : "No puedes ver el expediente de este paciente"}
            >
              <FileText size={18} strokeWidth={2} />
              Expediente
            </button>
          </div>

          {/* ── Tarjeta de datos ── */}
          <div className={s.panelDatos}>
            <Dato rotulo="Horario" valor={`${fechaCorta(diaEnTz(dto.startsAt, state.timezone))} · ${cita.rango}`} />
            <Dato rotulo="Responsable" valor={cita.responsableNombre} />
            <Dato
              rotulo="Tratamiento"
              // ws1-t1 (N-44): la duración REAL; un walk-in completado en segundos decía «5 min» (el piso de la rejilla).
              valor={`${cita.tratamiento || "Sin especificar"} · ${textoDuracion(cita.duracionReal, cita.duracionMin)}`}
            />
            <Dato rotulo="Unidad dental" valor={cita.unidadNombre ?? "Sin asignar"} />
            <Dato rotulo="Origen" valor={dto.isWalkIn ? ORIGEN_WALK_IN : origenCorto(dto.source)} />
            <Dato rotulo="Estado" valor={cita.chip} color={cita.pinta.chipTinta} />
          </div>

          {/* ── Flujo de la cita ── */}
          <div className={s.panelSeccion}>
            <div className={s.rotuloSeccion}>Flujo de la cita</div>
            {terminal ? (
              <div className={s.nota} style={{ marginTop: 10 }}>
                <span className={s.notaIcono}>
                  {cita.estado === "CANCELLED" ? (
                    <Ban size={18} strokeWidth={2} />
                  ) : (
                    <UserX size={18} strokeWidth={2} />
                  )}
                </span>
                <span>{cita.detalle}</span>
              </div>
            ) : (
              <div className={s.flujo}>
                {(dto.isWalkIn ? PASOS_WALK_IN : PASOS).map((etiqueta, k) => {
                  const hecho = k < recorrido.hechos;
                  const actual = k === recorrido.actual;
                  return (
                    <div key={etiqueta} className={s.flujoPaso}>
                      <div className={s.flujoCarril}>
                        <span
                          className={`${s.flujoPunto} ${hecho ? s.flujoPuntoHecho : ""} ${
                            actual ? s.flujoPuntoActual : ""
                          }`}
                        >
                          {hecho && <Check size={14} strokeWidth={3} />}
                          {actual && <span className={s.flujoPuntoInterior} />}
                        </span>
                        {k < PASOS.length - 1 && (
                          <span className={`${s.flujoLinea} ${hecho ? s.flujoLineaHecha : ""}`} />
                        )}
                      </div>
                      <div className={s.flujoTextos}>
                        <div
                          className={`${s.flujoEtiqueta} ${hecho ? s.flujoEtiquetaHecha : ""} ${
                            actual ? s.flujoEtiquetaActual : ""
                          }`}
                        >
                          {etiqueta}
                        </div>
                        {/* ws1-t1 (N-47): sin repetir el nombre del paso («Confirmada / Confirmada»). */}
                        {k === pasoConDetalle && cita.detalle !== etiqueta && <div className={s.flujoSub}>{cita.detalle}</div>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* ── Avisos ──
              El diseño enseña aquí la nota clínica («Alergia a penicilina»).
              La agenda no la carga —vive en el expediente y traerla por cita
              sería una consulta más por tarjeta—, así que este bloque ámbar se
              reserva para lo que la agenda SÍ sabe y recepción necesita ver.  */}
          {dto.requiresValidation && cita.estado === "SCHEDULED" && (
            <div className={s.panelSeccion}>
              <div className={s.rotuloSeccion}>Atención</div>
              <div className={s.nota}>
                <span className={s.notaIcono}>
                  <AlertTriangle size={18} strokeWidth={2} />
                </span>
                <span>
                  Esta cita entró {origenCorto(dto.source).toLowerCase()} y está pendiente de que
                  recepción la valide.
                  {dto.overrideReason ? ` Motivo anotado: ${dto.overrideReason}` : ""}
                </span>
              </div>
            </div>
          )}

          {/* Apartada por un anticipo pendiente (WS1-T5 / ws1-t3): la cita
              queda fuera de cualquier hueco disponible hasta esa hora — si no
              se paga a tiempo, se libera sola. */}
          {cita.estado === "SCHEDULED" && dto.holdExpiresAt && new Date(dto.holdExpiresAt).getTime() > ahora.getTime() && (
            <div className={s.panelSeccion}>
              <div className={s.nota}>
                <span className={s.notaIcono}>
                  <Wallet size={18} strokeWidth={2} />
                </span>
                <span>
                  {/* H4 (revisión final, ws1-t4): con su día, no solo la hora. */}
                  {/* ws1-t1 (N-43): con el monto pedido, si se sabe. */}
                  {dto.anticipoPedido ? <>Anticipo pedido de <span className={s.notaDato}>{pesosCortos(dto.anticipoPedido)}</span> · </> : null}
                  Apartada · paga antes de{" "}
                  <span className={s.notaDato}>{plazoApartadoEnPalabras(dto.holdExpiresAt, ahora, state.timezone)}</span>
                </span>
              </div>
              {/* ws1-t1 (N-43): el camino para registrar la transferencia recibida o volver a copiar el texto vive en
                  la factura de la cita («Registrar anticipo recibido» / «Pedir anticipo»): un clic hasta ahí. */}
              {permissions.canDeposit && (
                <button type="button" className={s.accionSecundaria} style={{ marginTop: 8, width: "100%" }} onClick={() => void abrirCobro()} disabled={buscandoFactura}>
                  <Wallet size={16} strokeWidth={2} />
                  {buscandoFactura ? "Abriendo…" : "Registrar el anticipo o copiar el texto otra vez"}
                </button>
              )}
            </div>
          )}

          {/* Ortodoncia — Ola 0 (ws1-t1): única ranura de este panel. Se
              autocalifica sola (dto.reason === TIPO_CITA_CONTROL_ORTO) y hoy
              no pinta nada — ver MAPA DE PARTES en REPORTE-ws1-t1.md. */}
          <RanuraCita dto={dto} onModoDeCobro={setModoCobroOrto} />

          {/* v17: lo del plan de esta cita y lo que el paciente debe hoy (se calla si no hay nada del plan). */}
          <EnEstaCita appointmentId={dto.id} clave={dto.status} />

          {/* ws1-t10 (mejora 12): «Después de la consulta» — indicaciones y constancia. */}
          <RanuraIndicaciones appointmentId={dto.id} estado={cita.estado} puedeEmitir={permissions.canEdit === true} />
        </div>

        {/* ── Pie ── */}
        <div className={s.panelPie}>
          {cobroArriba ? (
            <button
              type="button"
              className={s.accionPrincipal}
              onClick={() => (botonGrande === "ver_recibo" ? verRecibo() : void abrirCobro())}
              disabled={buscandoFactura}
              data-boton-terminada={botonGrande}
            >
              {botonGrande === "ver_recibo" ? (
                <Receipt size={20} strokeWidth={2} />
              ) : (
                <CreditCard size={20} strokeWidth={2} />
              )}
              {buscandoFactura
                ? "Abriendo…"
                : botonGrande === "ver_recibo"
                  ? t("agenda.recibo.verRecibo")
                  : "Cobrar"}
            </button>
          ) : principal ? (
            <>
              <button
                type="button"
                className={s.accionPrincipal}
                onClick={() => cambiarEstado(principal.destino)}
                disabled={enVuelo !== null}
                aria-describedby={ayudaDelPaso(principal.destino) ? "ayuda-paso-principal" : undefined}
              >
                <principal.icono size={20} strokeWidth={2} />
                {enVuelo === principal.destino ? "Guardando…" : principal.etiqueta}
              </button>
              {ayudaDelPaso(principal.destino) && (
                <p id="ayuda-paso-principal" className={s.ayudaPaso}>
                  {ayudaDelPaso(principal.destino)}
                </p>
              )}
            </>
          ) : null}

          <div className={s.accionesSecundarias}>
            {/* ws1-t11 (arreglo 6): visita ya pagada → «Ver recibo» al lado del siguiente paso; con algo por
                cobrar y notas en la visita, también (para ver qué se cobró y qué falta). */}
            {(botonGrande === "siguiente_paso" || (botonGrande === "cobrar" && (reciboListo?.notas.length ?? 0) > 0)) && (
              <button type="button" className={s.accionSecundaria} onClick={verRecibo} data-ver-recibo>
                <Receipt size={18} strokeWidth={2} />
                {t("agenda.recibo.verRecibo")}
              </button>
            )}
            {/* Mover una cita VIVA es editarla, no crear otra: «Reagendar» abría
                Nueva cita sin tocar la original, así que quedaban dos citas
                vivas y el paciente recibía los recordatorios de las dos. Igual
                que la agenda de siempre: «Editar» en las vivas, «Reagendar»
                solo en canceladas y no asistidas. */}
            {/* ws1-t11 (D3) — «Asignar doctor» en una «Sin doctor»; un DOCTOR la «toma» (se la asigna a sí mismo). */}
            {puedeAsignarDoctor && (
              <button
                type="button"
                className={s.accionSecundaria}
                onClick={() => void asignarDoctor()}
                disabled={asignando || enVuelo !== null}
                data-asignar-doctor
              >
                <UserPlus size={18} strokeWidth={2} />
                {asignando
                  ? t("agenda.sinDoctor.asignar.guardando")
                  : userRole === "DOCTOR"
                    ? t("agenda.sinDoctor.asignar.tomar")
                    : t("agenda.sinDoctor.asignar.boton")}
              </button>
            )}
            {!terminal && permissions.canEdit && !doctorSinSuCita && (
              <button type="button" className={s.accionSecundaria} onClick={() => setEditando(true)}>
                <Pencil size={18} strokeWidth={2} />
                Editar
              </button>
            )}
            {terminal && permissions.canCreate && (
              <button
                type="button"
                className={s.accionSecundaria}
                onClick={async () => {
                  // ws1-t1 (plan fase 2 · P8): si la cita era de «Agendar lo pendiente», la nueva se
                  // vuelve a llevar sus procedimientos del plan (si no, quedarían «por agendar»
                  // aunque el paciente ya tenga cita). Si algo falla, se reagenda como siempre.
                  const delPlan = await fetch(`/api/appointments/plan-pendiente?appointmentId=${encodeURIComponent(dto.id)}`, { credentials: "include" })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((b: DatosDeReagendar | null) => paramsDeReagendar(b))
                    .catch(() => null);
                  abrirNuevaCita({
                    initialPatient: cita.pacienteId
                      ? { id: cita.pacienteId, name: cita.nombrePaciente }
                      : undefined,
                    initialDoctorId: dto.doctor?.id,
                    initialReason: dto.reason ?? undefined,
                    // ws1-t11 — una «Sin doctor» se reagenda «Sin doctor» (`null`), no con el primero de la lista.
                    initialSlot: { doctorId: dto.doctor?.id ?? null, resourceId: dto.resourceId },
                    openAgendaAfter: false,
                    ...(delPlan ?? {}),
                  });
                }}
              >
                <CalendarClock size={18} strokeWidth={2} />
                Reagendar
              </button>
            )}

            {permitida("CANCELLED") && permissions.canCancel && !doctorSinSuCita && (
              <button
                type="button"
                className={`${s.accionSecundaria} ${s.accionCancelar}`}
                onClick={() => cambiarEstado("CANCELLED")}
                disabled={enVuelo !== null}
              >
                <Ban size={18} strokeWidth={2} />
                Cancelar
              </button>
            )}

            {/* Los OTROS pasos que este rol también puede dar. Recepción, con
                un paciente en sala, tiene «Pasar al sillón» de principal y
                nada más; un doctor tiene «Pasar a consulta» y, además,
                «Pasar al sillón» aquí. Nadie se queda sin camino. */}
            {otrosPasos.map((a) => {
              const ayuda = ayudaDelPaso(a.destino);
              const boton = (
                <button
                  type="button"
                  className={s.accionSecundaria}
                  onClick={() => cambiarEstado(a.destino)}
                  disabled={enVuelo !== null || !permissions.canEdit}
                  aria-describedby={ayuda ? `ayuda-paso-${a.destino}` : undefined}
                >
                  <a.icono size={18} strokeWidth={2} />
                  {a.etiqueta}
                </button>
              );
              // Sin ayuda (p. ej. «Marcar salida») el botón queda tal cual estaba.
              return ayuda ? (
                <div key={a.destino} className={s.pasoConAyuda}>
                  {boton}
                  <p id={`ayuda-paso-${a.destino}`} className={s.ayudaPaso}>
                    {ayuda}
                  </p>
                </div>
              ) : (
                <Fragment key={a.destino}>{boton}</Fragment>
              );
            })}

            {/* Contextual: no asistió (antes de empezar) o marcar salida
                (después de terminar). El diseño solo tiene dos botones aquí,
                pero dejarlos fuera sería QUITAR funcionalidad de la agenda. */}
            {permitida("NO_SHOW") && permissions.canEdit && !doctorSinSuCita && (
              <button
                type="button"
                className={s.accionSecundaria}
                onClick={() => cambiarEstado("NO_SHOW")}
                disabled={enVuelo !== null}
              >
                <UserX size={18} strokeWidth={2} />
                No asistió
              </button>
            )}

            {/* Pedir anticipo (ws1-t3 fase 1): SOLO citas futuras (Ajuste 2,
                decisión de Rafael) — SCHEDULED/CONFIRMED y con inicio después
                de ahora; el servidor exige exactamente lo mismo
                (citaEsFuturaParaAnticipo), así que el botón nunca promete algo
                que el servidor va a rechazar. Con Mercado Pago, transferencia
                o ninguno de los dos — el modal dice qué falta. El botón se
                decide por el PERMISO "billing.deposit" (QA t2, fase 2), no por
                el rol: `permissions.canDeposit` lo resuelve el server
                component (page.tsx → hasPermission), así que un READONLY o un
                permiso a medida sin billing.deposit no lo ve, y el servidor lo
                vuelve a exigir igual. */}
            {/* ws1-t4 #71 (decisión 5 de Rafael): un control de un caso «a plazos» ya va en la
                mensualidad: pedir un anticipo sería pedir dinero por una visita ya pagada.
                En «pago por control» SÍ se ofrece, y también si la cita no tiene caso. */}
            {(cita.estado === "SCHEDULED" || cita.estado === "CONFIRMED") &&
              new Date(dto.startsAt).getTime() > ahora.getTime() &&
              !ocultarAnticipoPorMensualidad(esCitaOrtoConHoja(dto.reason ?? null), modoCobroOrto) &&
              // F5 (tercera auditoría, ws1-t5): con el anticipo ya pedido o pagado no se ofrece otro
              // (la factura ya no lo ofrecía; aquí seguía el botón). Lo pedido se ve en la nota de arriba.
              !dto.anticipoPedido && !dto.depositoPagado &&
              permissions.canDeposit && (
              <button type="button" className={s.accionSecundaria} onClick={() => setPidiendoAnticipo(true)}>
                <Wallet size={18} strokeWidth={2} />
                Pedir anticipo
              </button>
            )}
          </div>

          {siguiente && (
            <div className={s.siguienteEnUnidad}>
              <SkipForward size={18} strokeWidth={2} color="var(--ag-texto-2)" />
              <span className={s.siguienteTexto}>
                <b>Siguiente con {cita.responsableNombre}</b> · {siguiente}
              </span>
            </div>
          )}
        </div>
      </aside>

      {pedirDoctor.dialogo}

      <AgendaEditAppointmentModal
        appt={editando ? dto : null}
        isOpen={editando}
        onClose={() => setEditando(false)}
        ropa={ROPA_EDITAR_CITA}
      />

      {avisoReabrir && (
        <ConfirmarSobreagenda
          aviso={avisoReabrir.aviso}
          onConfirmar={() => {
            avisoReabrir.responder(true);
            setAvisoReabrir(null);
          }}
          onCancelar={() => {
            avisoReabrir.responder(false);
            setAvisoReabrir(null);
          }}
        />
      )}

      {factura && (
        <InvoiceDetailModal
          rediseno
          open
          invoice={factura}
          patientName={cita.nombrePaciente}
          clinicTaxMode={clinicTaxMode}
          // ws1-t4: se abre desde «Cobrar» → el pago ya abierto. ws1-t11: desde el recibo, una nota ya pagada
          // se abre solo a verla.
          abrirCobro={facturaConCobro}
          onClose={() => setFactura(null)}
          onMutated={() => {
            invalidateRangeCache();
            setReleerRecibo((n) => n + 1);
            router.refresh();
          }}
        />
      )}

      {viendoRecibo && recibo && recibo.cita === dto.id && (
        <ReciboDeLaVisitaVentana
          paciente={cita.nombrePaciente}
          zona={state.timezone}
          recibo={recibo.datos}
          onClose={() => setViendoRecibo(false)}
          onAbrirNota={(f, cobrar) => {
            setViendoRecibo(false);
            setFacturaConCobro(cobrar);
            setFactura(f as unknown as NonNullable<typeof factura>);
          }}
          // Nada cobrado: el cobro de siempre, sin volver a mirar el recibo (ya se vio).
          onCobrar={permissions.canCreateInvoice ? () => { setViendoRecibo(false); void abrirCobro({ sinMirarElRecibo: true }); } : undefined}
        />
      )}

      {cobrarHoy && cita.pacienteId && (
        <CobrarHoy
          open
          onClose={() => setCobrarHoy(null)}
          patientId={cita.pacienteId}
          patientName={cita.nombrePaciente}
          cita={cobrarHoy}
          clinicTaxMode={clinicTaxMode}
          // Sin "billing.charge" (un doctor) la hoja solo crea el cargo; el servidor
          // rechaza el cobro antes de crear la nota si alguien lo intenta.
          puedeCobrar={permissions.canCharge === true}
          onListo={() => {
            invalidateRangeCache();
            setReleerRecibo((n) => n + 1);
            router.refresh();
          }}
        />
      )}

      <ModalPedirAnticipo
        open={pidiendoAnticipo}
        onClose={() => setPidiendoAnticipo(false)}
        origen="cita"
        id={dto.id}
        onListo={() => {
          invalidateRangeCache();
          router.refresh();
        }}
      />
    </>
  );
}

function Dato({ rotulo, valor, color }: { rotulo: string; valor: string; color?: string }) {
  return (
    <div>
      <div className={s.datoRotulo}>{rotulo}</div>
      <div className={s.datoValor} style={color ? { color } : undefined}>
        {valor}
      </div>
    </div>
  );
}

function iniciales(nombre: string): string {
  return (
    nombre
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? "")
      .join("") || "?"
  );
}

/** El subtítulo bajo el nombre. El diseño pone el teléfono; no lo tenemos. */

/** ws1-t1 (N-43): «$300» (sin centavos cuando es entero). */
function pesosCortos(n: number): string {
  const entero = Number.isInteger(Math.round(n * 100) / 100);
  return new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN", minimumFractionDigits: entero ? 0 : 2, maximumFractionDigits: entero ? 0 : 2 }).format(n);
}

