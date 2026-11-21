"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
} from "@dnd-kit/core";
import {
  CalendarOff,
  ChevronLeft,
  ChevronRight,
  ListFilter,
  Plus,
  Search,
} from "lucide-react";
import { EduModal } from "@/components/edu/edu-modal";
import { EduSedeSelector } from "@/components/edu/sedes/sede-selector";
import {
  EduBloqueosPanel,
  type EduBloqueoConAutor,
} from "@/components/edu/agenda/bloqueos-panel";
import { eduBloqueoLinea } from "@/lib/edu/agenda-bloqueos-core";
import type { EduCampusOption } from "@/lib/edu/campus-core";
import {
  EDU_APPOINTMENT_STATUSES,
  EDU_APPOINTMENT_STATUS_LABELS,
  EDU_APPOINTMENT_TYPES,
  EDU_APPOINTMENT_TYPE_LABELS,
} from "@/lib/edu/types";
import {
  eduFormatDayLong,
  eduFormatDayShort,
  eduHasAgendaFilters,
  eduMinutesToLabel,
  eduShiftDayISO,
  type EduAgendaQuery,
  type EduAppointmentRow,
  type EduChairOption,
  type EduStudentOption,
  type EduSupervisorOption,
} from "@/lib/edu/agenda-core";
import {
  EDU_AGENDA_DENSITIES,
  EDU_AGENDA_DENSITY_HINTS,
  EDU_AGENDA_DEFAULT_WINDOW,
  EDU_AGENDA_DENSITY_KEY,
  EDU_AGENDA_DENSITY_LABELS,
  EDU_AGENDA_NARROW_PX,
  eduAgendaConflicto,
  eduAgendaDrop,
  eduAgendaHref,
  eduAgendaLayout,
  eduAgendaLegend,
  eduAgendaSlots,
  eduChairSinHorario,
  eduSlotHeightFor,
  parseEduAgendaDensity,
  type EduAgendaChair,
  type EduAgendaColumn,
  type EduAgendaDensity,
  type EduAgendaDrop,
  type EduAgendaUrlKey,
} from "@/lib/edu/agenda-rejilla";
import {
  EduAgendaDragProvider,
  EduAgendaRejilla,
  type EduAgendaDragState,
} from "@/components/edu/agenda/agenda-rejilla";
import { EduAgendaLista } from "@/components/edu/agenda/agenda-lista";
import {
  EduAgendaAlta,
  EduAgendaConfirmarArrastre,
  EduAgendaDetalle,
} from "@/components/edu/agenda/agenda-modales";

/**
 * /instituto/agenda — LA REJILLA.
 *
 * ═══════════════════════════════════════════════════════════════════════
 * QUÉ DECIDE ESTA PANTALLA Y QUÉ NO
 *
 * NO decide quién ve qué: eso lo resolvió el servidor con el helper único
 * (visibility.ts) y aquí no hay forma de pedir más filas. NO decide si una
 * cita se puede mover: eso lo dice el endpoint de reagendar, con el horario
 * del sillón, el choque y la sede. Lo que hace es PINTAR y PROPONER.
 *
 * ── EL COLOR ES DE LA ESPECIALIDAD ─────────────────────────────────────
 * En el dental el color es del doctor porque una clínica tiene seis. Aquí
 * hay ciento veinte estudiantes: un color por cabeza no es un código, es
 * ruido. La superficie de la tarjeta es la ESPECIALIDAD y el estado es un
 * punto — dos señales, cada una con su sitio, ninguna encima de la otra.
 * Los chips de arriba son la leyenda Y SON EL FILTRO: no hay dos controles
 * del mismo estado que se puedan contradecir.
 *
 * ── LO QUE SE MIDE ES EL CONTENEDOR, NO LA VENTANA ─────────────────────
 * `@container` y no `@media`. El panel del instituto tiene un cajón de
 * menú que en escritorio es una columna fija: con la ventana en 1024 px, a
 * la agenda le quedan ~800. Medir la ventana pintaría una rejilla de
 * escritorio en un hueco de tableta. El envoltorio `.edu-ag` lleva
 * `container-type: inline-size`, y por eso los tres diálogos se montan
 * FUERA de él — un contenedor de consulta atrapa a sus descendientes
 * `position: fixed`.
 *
 * ── EN EL TELÉFONO ─────────────────────────────────────────────────────
 * Con 32 sillones no hay forma de que la vista de día quepa en 390 px, y
 * encogerla hasta que quepa da columnas de 11 px. Lo que se hace:
 *   · ABRE EN LISTA (diseño A). En la mano la pregunta es «qué sigue», y
 *     eso lo contesta la lista. Quien quiere la rejilla la pide con el
 *     segmentado, y eso viaja en la URL (`?modo=rejilla`) como todo lo
 *     demás: no hay estado escondido.
 *   · DÍA angosto en rejilla → pinta UN sillón, con un selector para
 *     moverse entre ellos. Cuál se ve lo sigue diciendo `?sillon=`, y la
 *     pantalla avisa de cuántos hay.
 *   · SEMANA angosta → LISTA siempre. Siete columnas en 390 px no se leen
 *     de ninguna manera, y una semana es justo lo que una lista lee bien.
 *   · No se arrastra. En un teléfono el mismo gesto es desplazarse, y una
 *     cita movida por accidente es un paciente con la hora equivocada.
 * ═══════════════════════════════════════════════════════════════════════
 */

/** Alto de la fila de encabezados. Se descuenta para calcular el zoom
 *  "todo el día": si no, la última hora quedaría siempre cortada. */
const EDU_AG_CABECERA_PX = 46;
/** Los dos bordes de 1 px de `.edu-ag__scroll`. Van dentro del alto acotado
 *  (`box-sizing: border-box`), así que también se descuentan: sin ellos el
 *  día "que cabe" se pasaba por dos píxeles y aparecía una barra inútil. */
const EDU_AG_BORDES_PX = 2;
/** Aire por debajo de la rejilla para que no muerda el borde de abajo. */
const EDU_AG_AIRE_PX = 20;
/**
 * Alto que se supone mientras NADIE ha medido todavía.
 *
 * 🔴 No es el respaldo de verdad: ese vive en el CSS (`--edu-ag-alto`, que
 * se calcula contra el alto de la VENTANA) y es el que se queda si la
 * medida nunca llega. Este número solo alimenta el alto de renglón del
 * primer render —el del servidor, donde no hay ventana que medir— y dura lo
 * que tarda el efecto de layout en correr, que es antes de pintar. Se deja
 * conservador a propósito: prefiere renglones cortos, que caben, a
 * renglones largos que obligarían a desplazar en el preset que promete que
 * no hace falta. */
const EDU_AG_ALTO_SIN_MEDIR = 520;

export interface EduAgendaScreenProps {
  rows: EduAppointmentRow[];
  days: string[];
  truncated: boolean;
  maxRows: number;
  query: EduAgendaQuery;
  chairs: EduAgendaChair[];
  students: EduStudentOption[];
  supervisors: EduSupervisorOption[];
  programs: { id: string; name: string }[];
  patients: { id: string; folio: string; name: string }[];
  patientsTruncated: boolean;
  canManage: boolean;
  todayISO: string;
  /** La zona del INSTITUTO (o de la sede). Solo se usa para el choque. */
  timezone: string;
  /**
   * H-19 · Los cierres del MISMO periodo que las citas. La rejilla los
   * pinta como banda y el botón «Bloqueos» los administra sin salir de
   * aquí — que es donde alguien se entera de que el sillón 7 no sirve.
   */
  bloqueos: EduBloqueoConAutor[];
  /**
   * `sillones.manage`, no `agenda.manage`: cerrar la agenda de un martes es
   * la misma decisión que capturar el horario de un sillón, y caja —que sí
   * agenda— no la toma. Sin él, el panel se ve pero no deja escribir, y lo
   * DICE (botón deshabilitado con motivo, nunca un no-op).
   */
  canManageBloqueos: boolean;
  /** Las sedes a las que ENTRA quien mira, para el alta de un bloqueo. */
  campuses: { id: string; name: string }[];
  sede: {
    options: EduCampusOption[];
    activeId: string | null;
    allLabel: string;
    showPicker: boolean;
  };
  /**
   * DISEÑO A · La cabecera de la página la pinta ESTA pantalla y no la
   * página, porque el botón lleno de la pantalla («Nueva cita») y
   * «Bloqueos» abren diálogos que viven aquí, y su sitio es junto al
   * título, como en el resto del panel. La página sigue escribiendo el
   * título y la frase (son suyos: dependen de la sede) y los pasa enteros.
   */
  encabezado: React.ReactNode;
  /** Los avisos de la página (husos mezclados, cuenta sin sede): van entre
   *  la cabecera y la barra, donde estaban. */
  avisos?: React.ReactNode;
  /** `casos.assign`: quien puede abrir la pantalla de Valoración. */
  puedeValorar: boolean;
}

export function EduAgendaScreen({
  rows,
  days,
  truncated,
  maxRows,
  query,
  chairs,
  students,
  supervisors,
  programs,
  patients,
  patientsTruncated,
  canManage,
  todayISO,
  timezone,
  bloqueos,
  canManageBloqueos,
  campuses,
  sede,
  encabezado,
  avisos,
  puedeValorar,
}: EduAgendaScreenProps) {
  const router = useRouter();
  const parametros = useSearchParams();
  const [navegando, startNav] = useTransition();
  const [alta, setAlta] = useState<{ chairId: string; startLabel: string } | null>(null);
  const [altaAbierta, setAltaAbierta] = useState(false);
  const [detalle, setDetalle] = useState<EduAppointmentRow | null>(null);
  const [bloqueosAbiertos, setBloqueosAbiertos] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState(query.q ?? "");

  const esLista = query.mode === "lista";
  // DISEÑO A · En celular la agenda abre en lista, así que «rejilla» deja de
  // ser lo que pasa cuando nadie dice nada: hay que poder distinguir a quien
  // la PIDIÓ. `eduAgendaHref` no escribe `modo=rejilla` (es el default del
  // servidor), y por eso se lee de la URL y se vuelve a mandar en cada
  // navegación mientras siga puesta.
  const rejillaPedida = parametros.get("modo") === "rejilla";

  // ── Navegación: TODO viaja en la URL ────────────────────────────────
  const ir = useCallback(
    (next: Partial<Record<EduAgendaUrlKey, string>>) => {
      const conModo = rejillaPedida && !("modo" in next) ? { ...next, modo: "rejilla" } : next;
      startNav(() => router.replace(eduAgendaHref(query, conModo), { scroll: false }));
    },
    [query, router, rejillaPedida],
  );

  const recargar = useCallback(
    (mensaje: string) => {
      setFlash(mensaje);
      startNav(() => router.refresh());
    },
    [router],
  );

  // El buscador escribe en la URL con un respiro, no en cada tecla: cada
  // navegación es una consulta a la base.
  useEffect(() => {
    setBusqueda(query.q ?? "");
  }, [query.q]);

  useEffect(() => {
    const actual = query.q ?? "";
    const limpio = busqueda.trim().replace(/\s+/g, " ");
    if (limpio === actual) return;
    const t = setTimeout(() => ir({ q: limpio }), 450);
    return () => clearTimeout(t);
  }, [busqueda, query.q, ir]);

  // ── Medidas: el ancho decide cuántas columnas, el alto el zoom ───────
  const cajaRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [ancho, setAncho] = useState<number | null>(null);
  // `null` = TODAVÍA NADIE HA MEDIDO. No es lo mismo que "mide 520": mientras
  // vale null la pantalla no escribe `--edu-ag-alto` en línea y manda el
  // respaldo del CSS, que se calcula contra el alto de la ventana. Un número
  // fijo aquí sería un respaldo silencioso —520 px pasara lo que pasara— y
  // en una pantalla de 1080 dejaba la rejilla a la mitad de lo que cabe.
  const [alto, setAlto] = useState<number | null>(null);

  const medirAlto = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Se mide desde dónde EMPIEZA la rejilla hasta el borde de abajo de la
    // ventana. El resultado no depende del alto propio del elemento, así
    // que no puede realimentarse.
    const arriba = el.getBoundingClientRect().top;
    const disponible = window.innerHeight - arriba - EDU_AG_AIRE_PX;
    const acotado = Math.max(300, Math.min(1100, Math.round(disponible)));
    setAlto((prev) => (prev !== null && Math.abs(prev - acotado) < 5 ? prev : acotado));
  }, []);

  /**
   * 🔴 SE MIDE EN CUANTO EL NODO EXISTE, no en un efecto de después.
   *
   * El efecto de layout de abajo corre con `scrollRef.current` ya puesto
   * SOLO si la rejilla estaba montada en ese render; si la pantalla arrancó
   * en modo lista (o angosta en Semana, que cae a lista sola), el efecto se
   * encontraba un `null`, se iba sin medir, y al volver a la rejilla no
   * había ninguna dependencia que lo despertara: el alto se quedaba en el
   * respaldo para siempre. Midiendo desde el propio callback de la `ref` no
   * hay ventana donde eso pase — el nodo no puede existir sin medirse.
   */
  const montarScroll = useCallback(
    (el: HTMLDivElement | null) => {
      scrollRef.current = el;
      if (el) medirAlto();
    },
    [medirAlto],
  );

  useLayoutEffect(() => {
    const caja = cajaRef.current;
    if (!caja) return;
    const anotar = (w: number) => {
      if (w > 0) setAncho((prev) => (prev !== null && Math.abs(prev - w) < 2 ? prev : w));
    };
    // 🔴 UNA MEDIDA DIRECTA, ANTES DEL OBSERVADOR. Un ResizeObserver no
    // entrega su primera llamada hasta el siguiente paso de renderizado, y
    // una pestaña que el navegador no está pintando (en segundo plano, o
    // dentro de un iframe oculto) no da ninguno: sin esta línea, el ancho
    // se quedaba en `null`, `angosto` en false, y un teléfono pintaba las
    // 32 columnas. Con ella, el observador solo se ocupa de los cambios.
    anotar(caja.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      anotar(entries[0]?.contentRect.width ?? 0);
      // Y de paso el alto: cualquier cosa que cambie de tamaño por encima de
      // la rejilla (la leyenda que se envuelve en otro renglón, un aviso que
      // aparece, una fuente que carga tarde) mueve dónde empieza la rejilla.
      // No se realimenta: `medirAlto` no lee el alto de la rejilla, lee dónde
      // EMPIEZA, así que el segundo pase mide lo mismo y no cambia el estado.
      medirAlto();
    });
    ro.observe(caja);
    return () => ro.disconnect();
  }, [medirAlto]);

  const angosto = ancho !== null && ancho < EDU_AGENDA_NARROW_PX;
  // La semana en un teléfono se lee como lista, no como siete columnas de
  // 50 px. La decisión la toma la pantalla y la DICE (aviso abajo).
  const listaForzada = angosto && query.view === "semana" && !esLista;
  // DISEÑO A · En una pantalla angosta la agenda ABRE en lista. La rejilla
  // de un solo sillón sigue ahí para quien la pide (`?modo=rejilla`).
  const listaPorAncho = angosto && !esLista && !rejillaPedida;
  const pintaLista = esLista || listaForzada || listaPorAncho;

  // DISEÑO A · Los filtros van PLEGADOS en todos los anchos, detrás de un
  // botón que dice cuántos hay puestos. Seis desplegables siempre abiertos
  // eran un renglón entero de alto que la rejilla necesita, y la mayoría de
  // los días nadie los toca. Quien LLEGA con filtros en la URL (el salto
  // «Ver este sillón en la agenda» del plano, un enlace guardado) los
  // encuentra abiertos: un filtro puesto que no se ve parece un fallo.
  const filtrosPuestos = [
    query.chairId,
    query.studentId,
    query.supervisorUserId,
    query.type,
    query.status,
    query.q,
  ].filter(Boolean).length;
  const [filtrosAbiertos, setFiltrosAbiertos] = useState(filtrosPuestos > 0);

  // Se vuelve a medir cada vez que cambia algo POR ENCIMA de la rejilla: el
  // ancho, la vista, y el desplegable de filtros —que al plegarse le
  // devuelve 110 px de alto y sin esto la rejilla no se enteraba—.
  useLayoutEffect(() => {
    medirAlto();
    // Y otra vez en el siguiente cuadro: la primera medida es correcta para
    // el layout de ESE instante, y hay cosas que lo mueven justo después
    // (una fuente que termina de cargar, la barra del navegador del teléfono
    // que se retrae). Sin esta segunda pasada, la rejilla se quedaba con el
    // alto de un layout que ya no existe.
    const cuadro = requestAnimationFrame(medirAlto);
    window.addEventListener("resize", medirAlto);
    return () => {
      cancelAnimationFrame(cuadro);
      window.removeEventListener("resize", medirAlto);
    };
  }, [medirAlto, esLista, query.view, ancho, filtrosAbiertos]);

  // ── Zoom ────────────────────────────────────────────────────────────
  const [densidad, setDensidad] = useState<EduAgendaDensity>("fit");
  useEffect(() => {
    try {
      const guardada = parseEduAgendaDensity(window.localStorage.getItem(EDU_AGENDA_DENSITY_KEY));
      if (guardada) setDensidad(guardada);
    } catch {
      // Un navegador con el almacenamiento bloqueado se queda con "todo el
      // día", que es el default. No es motivo para romper la agenda.
    }
  }, []);
  const cambiarDensidad = useCallback((d: EduAgendaDensity) => {
    setDensidad(d);
    try {
      window.localStorage.setItem(EDU_AGENDA_DENSITY_KEY, d);
    } catch {
      /* ídem */
    }
  }, []);

  // ── El reparto en columnas ──────────────────────────────────────────
  const layout = useMemo(
    () =>
      eduAgendaLayout({
        rows,
        chairs,
        query,
        days,
        todayISO,
        timezone,
        soloUno: angosto && query.view === "dia",
        bloqueos,
      }),
    [rows, chairs, query, days, todayISO, timezone, angosto, bloqueos],
  );

  const slots = eduAgendaSlots(layout.window);
  // El hueco REAL de los renglones: el alto acotado menos la fila de
  // encabezados y los dos bordes. Dividir el alto entero repartía de más y
  // la última hora se salía por abajo justo en el preset que promete que
  // todo cabe.
  const hueco = Math.max(
    120,
    (alto ?? EDU_AG_ALTO_SIN_MEDIR) - EDU_AG_CABECERA_PX - EDU_AG_BORDES_PX,
  );
  const slotHpx = eduSlotHeightFor(densidad, hueco, slots);

  // ¿El eje quedó MÁS CORTO que la jornada de siempre, y por el horario de
  // los sillones? (Con un sillón sin horario nunca puede pasar: ese aporta
  // la jornada entera.) Es la diferencia entre "esto está roto" y "esto es
  // lo que configuraste", y solo la pantalla la puede contar.
  const ejeRecortado =
    !chairs.some(eduChairSinHorario) &&
    (layout.window.dayStart > EDU_AGENDA_DEFAULT_WINDOW.dayStart ||
      layout.window.dayEnd < EDU_AGENDA_DEFAULT_WINDOW.dayEnd);

  // ── Arrastrar ───────────────────────────────────────────────────────
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const [arrastre, setArrastre] = useState<EduAgendaDragState>({
    overKey: null,
    mode: null,
    id: null,
    label: null,
  });
  const SIN_ARRASTRE: EduAgendaDragState = { overKey: null, mode: null, id: null, label: null };
  const [pendiente, setPendiente] = useState<{
    row: EduAppointmentRow;
    drop: EduAgendaDrop;
    destino: string;
    advertencia: string | null;
  } | null>(null);

  const resolverArrastre = useCallback(
    (event: DragMoveEvent | DragEndEvent) => {
      const { active, over, delta } = event;
      if (!over) return null;
      const id = (active.data.current as { appointmentId?: string } | undefined)?.appointmentId;
      const target = over.data.current as
        | { kind?: string; chairId?: string | null; dayISO?: string | null }
        | undefined;
      if (!id || target?.kind !== "edu-columna") return null;
      const row = rows.find((r) => r.id === id);
      if (!row) return null;
      const drop = eduAgendaDrop({
        row,
        deltaY: delta.y,
        slotHpx,
        window: layout.window,
        target: { chairId: target.chairId ?? null, dayISO: target.dayISO ?? null },
      });
      if (!drop) return null;
      const columna = layout.columns.find((c) => c.key === String(over.id).replace("edu-ag-col:", ""));
      return { row, drop, columna: columna ?? null };
    },
    [rows, slotHpx, layout],
  );

  const onDragMove = useCallback(
    (event: DragMoveEvent) => {
      const r = resolverArrastre(event);
      if (!r) {
        setArrastre(SIN_ARRASTRE);
        return;
      }
      const choca = eduAgendaConflicto({ rows, row: r.row, drop: r.drop, timezone });
      setArrastre({
        overKey: r.columna?.key ?? null,
        mode: choca ? "conflict" : "ok",
        id: r.row.id,
        // 🔴 El rótulo que sigue a la tarjeta sale de ESTE `drop`, el mismo
        // que se ejecuta al soltar. Ver EduAgendaDragState.label.
        label: r.drop.startLabel,
      });
    },
    [resolverArrastre, rows, timezone],
  );

  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      setArrastre(SIN_ARRASTRE);
      const r = resolverArrastre(event);
      if (!r || !r.drop.changed) return;
      const choca = eduAgendaConflicto({ rows, row: r.row, drop: r.drop, timezone });
      setFlash(null);
      setPendiente({
        row: r.row,
        drop: r.drop,
        destino: r.columna?.kind === "day" ? r.row.chairName : (r.columna?.title ?? r.row.chairName),
        advertencia: choca
          ? "En ese hueco ya hay una cita del mismo sillón o del mismo estudiante. Si insistes, el servidor la va a rechazar."
          : null,
      });
    },
    [resolverArrastre, rows, timezone],
  );

  // ── Listas de los filtros ───────────────────────────────────────────
  // Se arman con el padrón MÁS quien aparece en las filas que ya están en
  // pantalla. Así el filtro cubre todo lo que se ve —incluido el
  // estudiante dado de baja que todavía tiene citas— sin traer al navegador
  // ni una fila que el servidor no hubiera mandado ya (P1-4 de la
  // auditoría: la lista de estudiantes no viaja a quien no la usa).
  const opcionesAlumno = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of students) m.set(s.id, `${s.matricula} · ${s.name}`);
    for (const r of rows) if (!m.has(r.studentId)) m.set(r.studentId, `${r.studentMatricula} · ${r.studentName}`);
    if (query.studentId && !m.has(query.studentId)) m.set(query.studentId, "Estudiante seleccionado");
    return Array.from(m.entries()).sort((a, b) => a[1].localeCompare(b[1], "es"));
  }, [students, rows, query.studentId]);

  const opcionesDocente = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of supervisors) m.set(s.id, s.isActive ? s.name : `${s.name} (baja)`);
    for (const r of rows) {
      if (r.supervisorUserId && !m.has(r.supervisorUserId)) {
        m.set(r.supervisorUserId, r.supervisorName ?? "Docente");
      }
    }
    if (query.supervisorUserId && !m.has(query.supervisorUserId)) {
      m.set(query.supervisorUserId, "Docente seleccionado");
    }
    return Array.from(m.entries()).sort((a, b) => a[1].localeCompare(b[1], "es"));
  }, [supervisors, rows, query.supervisorUserId]);

  const leyenda = useMemo(() => eduAgendaLegend(programs, rows), [programs, rows]);
  const chairOptions: EduChairOption[] = useMemo(
    () =>
      chairs.map((c) => ({
        id: c.id,
        name: c.name,
        number: c.number,
        isActive: c.isActive,
        campusId: c.campusId,
        campusName: c.campusName,
      })),
    [chairs],
  );

  const hayFiltros = eduHasAgendaFilters(query);
  const sillonesVisibles = chairs.filter(
    (c) => c.isActive || rows.some((r) => r.chairId === c.id),
  );
  const sillonPintado = angosto && query.view === "dia" ? layout.columns[0] : null;

  function abrirDetalle(row: EduAppointmentRow) {
    setFlash(null);
    setDetalle(row);
  }

  function abrirHueco(column: EduAgendaColumn, startLabel: string) {
    if (!column.chairId) return;
    setFlash(null);
    setAlta({ chairId: column.chairId, startLabel });
    setAltaAbierta(true);
  }

  return (
    <>
      {/* ── La cabecera de la página: el título (de la página) y las tres
           acciones. UN botón lleno: «Nueva cita». ── */}
      <header className="edu-pagehead">
        {encabezado}
        <div className="edu-pagehead__actions">
          {puedeValorar && (
            <Link href="/instituto/agenda/tamizaje" className="edu-btn edu-btn--ghost">
              Valoración
            </Link>
          )}
          {/* 🔴 H-19 · EL BOTÓN SE PINTA AUNQUE NO SE PUEDA ESCRIBIR, y no
              es un no-op: quien abre la agenda con `agenda.view` tiene que
              poder VER por qué un hueco está cerrado. Dentro, el alta va
              bajo `canManageBloqueos` y el botón de retirar sale
              deshabilitado CON motivo. */}
          <button
            type="button"
            className="edu-btn edu-btn--ghost"
            onClick={() => {
              setFlash(null);
              setBloqueosAbiertos(true);
            }}
            title="Festivos, puentes y sillones en mantenimiento del periodo que estás viendo."
          >
            Bloqueos
            {bloqueos.length > 0 ? ` (${bloqueos.length})` : ""}
          </button>
          {canManage && (
            <button
              type="button"
              className="edu-btn edu-btn--primary"
              onClick={() => {
                setFlash(null);
                setAlta(null);
                setAltaAbierta(true);
              }}
            >
              <Plus size={18} aria-hidden="true" />
              Nueva cita
            </button>
          )}
        </div>
      </header>

      {avisos}

      {flash && (
        <div className="edu-banner edu-alert--ok" role="status">
          <div>
            <p className="edu-banner__title">{flash}</p>
          </div>
        </div>
      )}

      <div className="edu-ag" ref={cajaRef}>
        {/* ── Barra de herramientas, en un renglón: el día, el rango, cómo
             se pinta, el zoom y los filtros ── */}
        <div className="edu-ag__barra">
          <div className="edu-ag__nav">
            <button
              type="button"
              className="edu-iconbtn edu-iconbtn--borde"
              aria-label={query.view === "semana" ? "Semana anterior" : "Día anterior"}
              onClick={() => ir({ dia: eduShiftDayISO(query.dayISO, query.view === "semana" ? -7 : -1) })}
            >
              <ChevronLeft size={18} />
            </button>
            <button
              type="button"
              className="edu-iconbtn edu-iconbtn--borde"
              aria-label={query.view === "semana" ? "Semana siguiente" : "Día siguiente"}
              onClick={() => ir({ dia: eduShiftDayISO(query.dayISO, query.view === "semana" ? 7 : 1) })}
            >
              <ChevronRight size={18} />
            </button>
            <span className="edu-ag__fecha" aria-live="polite">
              {query.view === "semana"
                ? `${eduFormatDayShort(days[0])} – ${eduFormatDayShort(days[days.length - 1])}`
                : eduFormatDayLong(query.dayISO)}
            </span>
            {query.dayISO !== todayISO && (
              <button
                type="button"
                className="edu-btn edu-btn--ghost edu-btn--sm"
                onClick={() => ir({ dia: todayISO })}
              >
                Hoy
              </button>
            )}
          </div>

          <div className="edu-ag__modos">
            <div className="edu-seg" role="group" aria-label="Qué rango se ve">
              <button
                type="button"
                className={`edu-seg__btn ${query.view === "dia" ? "edu-seg__btn--on" : ""}`}
                aria-pressed={query.view === "dia"}
                onClick={() => ir({ vista: "dia" })}
              >
                Día
              </button>
              <button
                type="button"
                className={`edu-seg__btn ${query.view === "semana" ? "edu-seg__btn--on" : ""}`}
                aria-pressed={query.view === "semana"}
                onClick={() => ir({ vista: "semana" })}
              >
                Semana
              </button>
            </div>

            {/* El segmentado dice lo que se está PINTANDO (`pintaLista`), no
                solo lo que dice la URL: en una pantalla angosta la lista es
                lo que sale cuando nadie ha pedido otra cosa. */}
            <div className="edu-seg" role="group" aria-label="Cómo se pinta">
              <button
                type="button"
                className={`edu-seg__btn ${!pintaLista ? "edu-seg__btn--on" : ""}`}
                aria-pressed={!pintaLista}
                onClick={() => ir({ modo: "rejilla" })}
              >
                Rejilla
              </button>
              <button
                type="button"
                className={`edu-seg__btn ${pintaLista ? "edu-seg__btn--on" : ""}`}
                aria-pressed={pintaLista}
                onClick={() => ir({ modo: "lista" })}
              >
                Lista
              </button>
            </div>

            {!pintaLista && (
              <div className="edu-seg" role="group" aria-label="Zoom">
                {EDU_AGENDA_DENSITIES.map((d) => (
                  <button
                    key={d}
                    type="button"
                    className={`edu-seg__btn ${densidad === d ? "edu-seg__btn--on" : ""}`}
                    aria-pressed={densidad === d}
                    title={EDU_AGENDA_DENSITY_HINTS[d]}
                    onClick={() => cambiarDensidad(d)}
                  >
                    {EDU_AGENDA_DENSITY_LABELS[d]}
                  </button>
                ))}
              </div>
            )}

            <button
              type="button"
              className="edu-btn edu-btn--ghost edu-ag__filtrobtn"
              aria-expanded={filtrosAbiertos}
              aria-controls="edu-ag-filtros"
              onClick={() => setFiltrosAbiertos((v) => !v)}
            >
              <ListFilter size={16} aria-hidden="true" />
              Filtros
              {filtrosPuestos > 0 ? (
                <span className="edu-ag__filtron">
                  {filtrosPuestos}
                  <span className="edu-sr-only"> {filtrosPuestos === 1 ? "puesto" : "puestos"}</span>
                </span>
              ) : null}
            </button>
          </div>
        </div>

        {/* ── Filtros: UNA barra, plegada hasta que se pide ── */}
        <div id="edu-ag-filtros" className="edu-toolbar edu-ag__filtros" hidden={!filtrosAbiertos}>
          <div className="edu-field edu-ag__buscador">
            <label className="edu-field__label" htmlFor="edu-ag-q">
              Paciente
            </label>
            <span className="edu-ag__buscabox">
              <Search size={16} aria-hidden="true" />
              <input
                id="edu-ag-q"
                className="edu-input edu-input--sm"
                type="search"
                placeholder="Nombre o folio"
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
              />
            </span>
          </div>

          {sede.showPicker && (
            <div className="edu-field">
              <span className="edu-field__label">Sede</span>
              <EduSedeSelector
                options={sede.options}
                activeId={sede.activeId}
                allLabel={sede.allLabel}
                slot="agenda"
              />
            </div>
          )}

          <div className="edu-field">
            <label className="edu-field__label" htmlFor="edu-ag-sillon">
              Sillón
            </label>
            <select
              id="edu-ag-sillon"
              className="edu-input edu-input--sm"
              value={query.chairId ?? ""}
              onChange={(e) => ir({ sillon: e.target.value })}
            >
              <option value="">Todos</option>
              {chairs.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {layout.variasSedes ? ` · ${c.campusName}` : ""}
                  {c.isActive ? "" : " (baja)"}
                </option>
              ))}
            </select>
          </div>

          <div className="edu-field">
            <label className="edu-field__label" htmlFor="edu-ag-alumno">
              Estudiante
            </label>
            <select
              id="edu-ag-alumno"
              className="edu-input edu-input--sm"
              value={query.studentId ?? ""}
              onChange={(e) => ir({ alumno: e.target.value })}
            >
              <option value="">Todos</option>
              {opcionesAlumno.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="edu-field">
            <label className="edu-field__label" htmlFor="edu-ag-docente">
              Docente
            </label>
            <select
              id="edu-ag-docente"
              className="edu-input edu-input--sm"
              value={query.supervisorUserId ?? ""}
              onChange={(e) => ir({ docente: e.target.value })}
            >
              <option value="">Todos</option>
              {opcionesDocente.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="edu-field">
            <label className="edu-field__label" htmlFor="edu-ag-tipo">
              Tipo
            </label>
            <select
              id="edu-ag-tipo"
              className="edu-input edu-input--sm"
              value={query.type ?? ""}
              onChange={(e) => ir({ tipo: e.target.value })}
            >
              <option value="">Todos</option>
              {EDU_APPOINTMENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {EDU_APPOINTMENT_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </div>

          <div className="edu-field">
            <label className="edu-field__label" htmlFor="edu-ag-estado">
              Estado
            </label>
            <select
              id="edu-ag-estado"
              className="edu-input edu-input--sm"
              value={query.status ?? ""}
              onChange={(e) => ir({ estado: e.target.value })}
            >
              <option value="">Todos</option>
              {EDU_APPOINTMENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {EDU_APPOINTMENT_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </div>

          {hayFiltros && (
            <button
              type="button"
              className="edu-btn edu-btn--quiet edu-btn--sm"
              onClick={() =>
                ir({
                  sillon: "",
                  programa: "",
                  alumno: "",
                  docente: "",
                  tipo: "",
                  estado: "",
                  q: "",
                })
              }
            >
              Limpiar
            </button>
          )}
        </div>

        {/* ── La leyenda (que ES el filtro de especialidad) y el contador
             del periodo. Van juntos porque hablan de lo mismo: al encender
             una especialidad, el contador de al lado cambia. ── */}
        <div className="edu-ag__pie">
          <div className="edu-ag__leyenda" role="group" aria-label="Especialidades. Toca una para filtrar.">
            {leyenda.length > 1 &&
              leyenda.map((p) => {
                const activa = query.programId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`edu-ag__chip ${activa ? "edu-ag__chip--on" : ""} ${p.count === 0 ? "edu-ag__chip--vacio" : ""}`}
                    style={{ "--edu-ag-color": p.color } as React.CSSProperties}
                    aria-pressed={activa}
                    onClick={() => ir({ programa: activa ? "" : p.id })}
                  >
                    <span className="edu-ag__chip-punto" aria-hidden="true" />
                    {p.name}
                    <span className="edu-ag__chip-n">{p.count}</span>
                  </button>
                );
              })}
          </div>

          <span className="edu-count edu-ag__cuenta" aria-live="polite">
            {navegando
              ? "Cargando…"
              : `${rows.length} ${rows.length === 1 ? "cita" : "citas"} ${
                  query.view === "semana" ? "esta semana" : "este día"
                }${truncated ? ` (se muestran las primeras ${maxRows})` : ""}`}
          </span>
        </div>

        {/* ── Avisos de lo que la pantalla decidió por su cuenta ── */}
        {listaForzada && rejillaPedida && (
          <p className="edu-ag__aviso">
            <ListFilter size={14} aria-hidden="true" />
            {/* El texto va DENTRO de un span: el aviso es un contenedor flex
                y sin esto cada trozo suelto (y el <strong>) se vuelve un
                elemento flexible por su cuenta, con lo que la frase sale
                repartida por el renglón en vez de leerse seguida. */}
            <span>
              La semana se está enseñando como lista: siete columnas no se leen en una
              pantalla de este ancho. Cambia a <strong>Día</strong> para ver la rejilla.
            </span>
          </p>
        )}

        {!pintaLista && sillonPintado && (
          <div className="edu-ag__unosillon">
            <button
              type="button"
              className="edu-iconbtn"
              aria-label="Sillón anterior"
              disabled={sillonesVisibles.findIndex((c) => c.id === sillonPintado.chairId) <= 0}
              onClick={() => {
                const i = sillonesVisibles.findIndex((c) => c.id === sillonPintado.chairId);
                if (i > 0) ir({ sillon: sillonesVisibles[i - 1].id });
              }}
            >
              <ChevronLeft size={16} />
            </button>
            <span className="edu-ag__unosillon-txt">
              {sillonPintado.title}
              <small>
                {sillonesVisibles.length > 1
                  ? `${Math.max(1, sillonesVisibles.findIndex((c) => c.id === sillonPintado.chairId) + 1)} de ${sillonesVisibles.length} sillones`
                  : "el único sillón"}
              </small>
            </span>
            <button
              type="button"
              className="edu-iconbtn"
              aria-label="Sillón siguiente"
              disabled={
                sillonesVisibles.findIndex((c) => c.id === sillonPintado.chairId) >=
                sillonesVisibles.length - 1
              }
              onClick={() => {
                const i = sillonesVisibles.findIndex((c) => c.id === sillonPintado.chairId);
                if (i >= 0 && i < sillonesVisibles.length - 1) ir({ sillon: sillonesVisibles[i + 1].id });
              }}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        )}

        {/* ── El contenido ── */}
        {layout.columns.length === 0 && !pintaLista ? (
          <div className="edu-empty">
            <p className="edu-empty__title">Todavía no hay sillones</p>
            <p className="edu-empty__detail">
              La agenda se organiza por unidad dental. Da de alta los sillones que tenga la
              clínica en <strong>Sillones</strong> y aquí aparecerán sus columnas.
            </p>
          </div>
        ) : pintaLista ? (
          <EduAgendaLista
            rows={rows}
            variasSedes={layout.variasSedes}
            todayISO={todayISO}
            hayFiltros={hayFiltros}
            onOpen={abrirDetalle}
          />
        ) : (
          <EduAgendaDragProvider value={arrastre}>
            <DndContext
              sensors={sensors}
              onDragMove={onDragMove}
              onDragEnd={onDragEnd}
              onDragCancel={() => setArrastre(SIN_ARRASTRE)}
            >
              <EduAgendaRejilla
                layout={layout}
                vista={query.view}
                canManage={canManage && !angosto}
                slotHpx={slotHpx}
                alto={alto}
                scrollRef={montarScroll}
                onOpen={abrirDetalle}
                onHueco={abrirHueco}
              />
            </DndContext>
          </EduAgendaDragProvider>
        )}

        {/* El contador de arriba cuenta TODO el periodo; si la rejilla no
            está pintando todas las columnas, la diferencia hay que decirla
            —o parece que se perdieron citas—. Y el porqué es distinto según
            quién dejó fuera las columnas: el filtro, o el ancho. */}
        {!pintaLista && layout.hiddenRows > 0 && (
          <p className="edu-ag__aviso">
            <ListFilter size={14} aria-hidden="true" />
            <span>
              {sillonPintado
                ? `Aquí solo cabe un sillón: las otras ${layout.hiddenRows} ${
                    layout.hiddenRows === 1 ? "cita es" : "citas son"
                  } de los demás. Cámbialo arriba o pásate a Lista para verlas todas.`
                : `Hay ${layout.hiddenRows} ${
                    layout.hiddenRows === 1 ? "cita" : "citas"
                  } fuera del sillón que estás filtrando. Quita el filtro o pásate a Lista.`}
            </span>
          </p>
        )}

        {/* 🔴 H-19 · «NO HAY BANDA» Y «NO HAY BLOQUEO» NO PUEDEN VERSE
            IGUAL. En la vista de SEMANA la columna es un día, así que solo
            se raya lo que cierra a TODOS los sillones que se están viendo:
            el sillón 7 en mantenimiento el martes no tacha el martes entero
            —diría que la escuela no trabaja, que es lo contrario— pero
            tampoco desaparece. Se cuenta aquí, con el camino para verlo. */}
        {!pintaLista && layout.bloqueosSueltos.length > 0 && (
          <p className="edu-ag__aviso">
            <CalendarOff size={14} aria-hidden="true" />
            <span>
              Hay {layout.bloqueosSueltos.length}{" "}
              {layout.bloqueosSueltos.length === 1 ? "bloqueo" : "bloqueos"} de este periodo que esta
              vista no puede rayar porque no alcanzan a todo lo que estás viendo
              {layout.bloqueosSueltos.length <= 3
                ? `: ${layout.bloqueosSueltos.map((b) => eduBloqueoLinea(b)).join(" · ")}.`
                : "."}{" "}
              <button
                type="button"
                className="edu-link"
                onClick={() => setBloqueosAbiertos(true)}
              >
                Verlos todos
              </button>
              {query.view === "semana" ? ", o pásate a la vista de Día." : "."}
            </span>
          </p>
        )}

        {/* 🔴 UN EJE CORTO NO SE EXPLICA SOLO. Cuando los sillones tienen
            horario, el eje pinta ESE horario y no la jornada de siempre — es
            lo correcto, pero visto desde fuera es idéntico a una agenda
            rota: "solo llega a las dos y no me deja bajar". Aquí la pantalla
            dice de dónde salió el recorte y dónde se cambia, que es la misma
            regla que el resto de esta pantalla (lo que decide, lo DICE). */}
        {!pintaLista && ejeRecortado && (
          <p className="edu-ag__aviso">
            <ListFilter size={14} aria-hidden="true" />
            <span>
              El eje va de {eduMinutesToLabel(layout.window.dayStart * 60)} a{" "}
              {eduMinutesToLabel(layout.window.dayEnd * 60)} porque ese es el horario de los
              sillones. Se cambia en{" "}
              <Link href="/instituto/sillones" className="edu-link">
                Sillones
              </Link>
              ; una cita fuera de ese rango se sigue viendo.
            </span>
          </p>
        )}
      </div>

      {/* 🔴 Los diálogos van FUERA de `.edu-ag`: ese envoltorio lleva
          `container-type` y un contenedor de consulta atrapa dentro de su
          caja a los descendientes `position: fixed`. */}
      {altaAbierta && (
        <EduAgendaAlta
          chairs={chairOptions}
          students={students}
          supervisors={supervisors}
          patients={patients}
          patientsTruncated={patientsTruncated}
          dayISO={query.dayISO}
          slot={alta}
          onClose={() => {
            setAltaAbierta(false);
            setAlta(null);
          }}
          onDone={() => {
            setAltaAbierta(false);
            setAlta(null);
            recargar("La cita quedó agendada.");
          }}
        />
      )}

      {detalle && (
        <EduAgendaDetalle
          row={detalle}
          chairs={chairOptions}
          students={students}
          supervisors={supervisors}
          canManage={canManage}
          onClose={() => setDetalle(null)}
          onDone={(mensaje) => {
            setDetalle(null);
            recargar(mensaje);
          }}
        />
      )}

      {bloqueosAbiertos && (
        <EduModal
          title="Bloqueos de agenda"
          subtitle="Festivos, puentes y sillones fuera de servicio del periodo que estás viendo. Cierran el hueco para lo que venga; no cancelan lo que ya está agendado."
          onClose={() => setBloqueosAbiertos(false)}
        >
          <EduBloqueosPanel
            bloqueos={bloqueos}
            campuses={campuses}
            chairs={chairs.map((c) => ({
              id: c.id,
              name: c.name,
              campusId: c.campusId,
              campusName: c.campusName,
            }))}
            canManage={canManageBloqueos}
            timezone={timezone}
            periodoLabel={query.view === "semana" ? "esta semana" : "este día"}
          />
        </EduModal>
      )}

      {pendiente && (
        <EduAgendaConfirmarArrastre
          row={pendiente.row}
          drop={pendiente.drop}
          destino={pendiente.destino}
          advertencia={pendiente.advertencia}
          onCancel={() => setPendiente(null)}
          onDone={(mensaje) => {
            setPendiente(null);
            recargar(mensaje);
          }}
        />
      )}
    </>
  );
}
