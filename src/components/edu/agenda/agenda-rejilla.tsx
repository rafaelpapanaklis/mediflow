"use client";

import { createContext, useContext, useMemo, useRef } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import {
  CARD_TWO_ROW_MIN_PX,
  EDU_AGENDA_SLOT_MINUTES,
  EDU_AGENDA_STATUS_TONE,
  eduAgendaLanes,
  eduAgendaRowIsClosed,
  eduAgendaSlotAtY,
  eduAgendaSlotLabel,
  eduAgendaSlots,
  eduProgramColor,
  eduRowPlacement,
  showHalfHourLabels,
  type EduAgendaColumn,
  type EduAgendaLayout,
} from "@/lib/edu/agenda-rejilla";
import {
  EDU_BLOCK_ALCANCE_LABELS,
  EDU_BLOCK_KIND_LABELS,
  type EduBloqueoBanda,
} from "@/lib/edu/agenda-bloqueos-core";
import { EduAgendaGuia, useEduAgendaHover } from "./agenda-guia";
import { eduMinutesToLabel, type EduAppointmentRow } from "@/lib/edu/agenda-core";
import {
  EDU_APPOINTMENT_STATUS_LABELS,
  EDU_APPOINTMENT_TYPE_LABELS,
} from "@/lib/edu/types";

/**
 * LA REJILLA: eje de horas a la izquierda, una columna por sillón (o por
 * día en la vista de semana) y las citas colocadas a su hora.
 *
 * ── LO QUE HACE QUE ESTO SE LEA ────────────────────────────────────────
 * · UN SOLO contenedor con desplazamiento. La primera columna (las horas)
 *   se queda pegada con `position: sticky; left: 0` y la fila de
 *   encabezados con `top: 0`. Con dos contenedores anidados —uno para el
 *   alto y otro para el ancho— el `sticky` del eje se resuelve contra el
 *   contenedor de dentro, que nunca se desplaza en horizontal, y el eje se
 *   va con las columnas. Con 32 sillones eso es la diferencia entre una
 *   agenda y una hoja de cálculo sin cabecera.
 * · Y ese contenedor tiene ALTURA ACOTADA (`--edu-ag-alto`, que la
 *   pantalla mide). Un `sticky top` dentro de una caja que crece sin
 *   límite no se pega nunca: no hay contra qué.
 *
 * 🔴 AQUÍ NO SE FORMATEA NINGUNA HORA CON ZONAS. Las etiquetas de las
 * tarjetas vienen del servidor y las del eje salen de un entero.
 */

// ── El estado del arrastre, para pintar el hueco de destino ────────────
export type EduAgendaDropMode = "ok" | "conflict";

export interface EduAgendaDragState {
  /** La columna sobre la que está el dedo. */
  overKey: string | null;
  mode: EduAgendaDropMode | null;
  /** La cita que se está arrastrando. */
  id: string | null;
  /**
   * 🔴 LA HORA QUE VA A QUEDAR, calculada por el MISMO `eduAgendaDrop` que
   * ejecuta el soltar. La tarjeta la pinta tal cual en vez de volver a
   * calcularla con su `transform`, y no es una simplificación: cuando el
   * arrastre llega al borde, dnd-kit DESPLAZA la rejilla sola, y ese
   * desplazamiento entra en el `delta` del soltar pero NO en el `transform`
   * de la tarjeta. Con dos cuentas, el rótulo decía 11:30 y la cita se
   * guardaba a las 13:15 — el peor fallo posible en una agenda: el que
   * promete una cosa y hace otra.
   */
  label: string | null;
}

const DragCtx = createContext<EduAgendaDragState>({
  overKey: null,
  mode: null,
  id: null,
  label: null,
});

export const EduAgendaDragProvider = DragCtx.Provider;

// ═══════════════════════════════════════════════════════════════════════
// El eje de horas
// ═══════════════════════════════════════════════════════════════════════

function EjeHoras({
  window,
  slotHpx,
}: {
  window: { dayStart: number; dayEnd: number };
  slotHpx: number;
}) {
  const slotsPorHora = 60 / EDU_AGENDA_SLOT_MINUTES;
  const horas: number[] = [];
  for (let h = window.dayStart; h <= window.dayEnd; h++) horas.push(h);
  // Las medias horas solo cuando les queda aire de verdad (≥28 px entre
  // rótulos). Con la jornada ajustada a pantalla se apilarían.
  const conMedias = showHalfHourLabels(EDU_AGENDA_SLOT_MINUTES, slotHpx);
  // El renglón que señala el puntero. Es lo ÚNICO que se re-renderea al
  // mover el mouse: llega por contexto y las columnas ni se enteran.
  const guia = useEduAgendaHover();

  return (
    <div className="edu-ag__eje" aria-hidden="true">
      {horas.map((h, i) => {
        // 🔴 LAS DOS PUNTAS NO SE CENTRAN EN SU LÍNEA. Un rótulo centrado
        // sobresale media línea por arriba y media por abajo: en el primero
        // esa mitad cae DEBAJO de la fila de encabezados (sticky y opaca) y
        // del "08:00" se veía media raya; en el último cae por fuera del
        // contenedor, que además la contaba como contenido y dejaba dos
        // píxeles de desplazamiento en el preset que promete que no hay.
        // El primero se apoya en su línea y el último se ancla al fondo con
        // `bottom` —no con `top` + transform— para no desbordar ni un píxel.
        const primera = i === 0;
        const ultima = i === horas.length - 1;
        return (
          <span
            key={h}
            className={[
              "edu-ag__hora",
              primera ? "edu-ag__hora--primera" : "",
              ultima ? "edu-ag__hora--ultima" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            style={
              ultima
                ? { bottom: 0 }
                : { top: `calc(${(h - window.dayStart) * slotsPorHora} * var(--edu-ag-slot-h))` }
            }
          >
            {eduMinutesToLabel(h * 60)}
          </span>
        );
      })}
      {conMedias &&
        horas.slice(0, -1).map((h) => (
          <span
            key={`${h}-media`}
            className="edu-ag__media"
            style={{
              top: `calc(${(h - window.dayStart) * slotsPorHora + slotsPorHora / 2} * var(--edu-ag-slot-h))`,
            }}
          >
            {eduMinutesToLabel(h * 60 + 30)}
          </span>
        ))}
      {/* La hora del renglón bajo el cursor, centrada en su banda y con
          fondo opaco: tapa al rótulo de la hora o de la media que caiga a
          la misma altura, para que "12:15" se lea entero. El `clamp` la
          mantiene dentro del eje —que recorta lo que se salga— cuando el
          renglón mide cinco píxeles en el preset "Todo el día". */}
      {guia && (
        <span
          className="edu-ag__horacursor"
          style={{
            top: `clamp(9px, calc((${guia.slot} + 0.5) * var(--edu-ag-slot-h)), calc(100% - 9px))`,
          }}
        >
          {guia.label}
        </span>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
// Una tarjeta
// ═══════════════════════════════════════════════════════════════════════

/** Alto a partir del cual una tarjeta lleva TRES renglones (paciente,
 *  estado escrito y estudiante): tres líneas de 16 px más su relleno. */
const EDU_AG_TRES_RENGLONES_PX = 62;

function Tarjeta({
  row,
  lane,
  laneCount,
  window,
  slotHpx,
  vista,
  variasSedes,
  draggable,
  onOpen,
}: {
  row: EduAppointmentRow;
  lane: number;
  laneCount: number;
  window: { dayStart: number; dayEnd: number };
  slotHpx: number;
  vista: "dia" | "semana";
  variasSedes: boolean;
  draggable: boolean;
  onOpen: (row: EduAppointmentRow) => void;
}) {
  const color = useMemo(
    () => eduProgramColor(row.studentProgramId, row.studentProgramName),
    [row.studentProgramId, row.studentProgramName],
  );
  const sitio = eduRowPlacement(row, window);
  const drag = useContext(DragCtx);
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `edu-ag-cita:${row.id}`,
    data: { kind: "edu-cita", appointmentId: row.id },
    disabled: !draggable,
  });

  // La hora que va a quedar la calcula la pantalla con `eduAgendaDrop` —el
  // mismo que ejecuta el soltar— y llega por contexto. Ver la nota de
  // `EduAgendaDragState.label`.
  const preview = isDragging && drag.id === row.id ? drag.label : null;

  const altoPx = sitio.spanSlots * slotHpx;
  const dosRenglones = altoPx >= CARD_TWO_ROW_MIN_PX;
  // DISEÑO A · Con alto para tres renglones el estado se ESCRIBE (punto +
  // palabra) en vez de quedarse en un punto en la esquina.
  const tresRenglones = altoPx >= EDU_AG_TRES_RENGLONES_PX;
  const cerrada = eduAgendaRowIsClosed(row.status);

  return (
    <button
      ref={setNodeRef}
      type="button"
      className={[
        "edu-ag__cita",
        `edu-ag__cita--${EDU_AGENDA_STATUS_TONE[row.status]}`,
        // Tamizaje y control se siguen distinguiendo: el tamizaje es lo que
        // ABRE el caso y el control es una revisión sin tratamiento nuevo.
        row.type === "TAMIZAJE" ? "edu-ag__cita--tamizaje" : "",
        row.type === "CONTROL" ? "edu-ag__cita--control" : "",
        dosRenglones ? "edu-ag__cita--holgada" : "",
        isDragging ? "edu-ag__cita--arrastrando" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={
        {
          "--edu-ag-color": color.color,
          "--edu-ag-carril": lane,
          "--edu-ag-carriles": laneCount,
          top: `calc(${sitio.topSlots} * var(--edu-ag-slot-h))`,
          height: `calc(${sitio.spanSlots} * var(--edu-ag-slot-h) - 2px)`,
          transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
        } as React.CSSProperties
      }
      onClick={() => {
        if (isDragging) return;
        onOpen(row);
      }}
      title={`${row.startLabel}–${row.endLabel} · ${row.patientName} · ${row.studentMatricula} · ${row.studentProgramName} · ${row.chairName} · ${EDU_APPOINTMENT_STATUS_LABELS[row.status]}`}
      {...listeners}
      {...attributes}
    >
      <span className="edu-ag__cita-fila">
        <span className="edu-ag__cita-hora">{preview ?? row.startLabel}</span>
        <span className="edu-ag__cita-nombre">{row.patientName}</span>
        {/* Con poco alto el estado es solo su punto (hueco = «todavía no»,
            lleno = «ya»); con alto de sobra se escribe, en su renglón. */}
        {!tresRenglones && (
          <span
            className="edu-ag__cita-punto"
            aria-hidden="true"
            title={EDU_APPOINTMENT_STATUS_LABELS[row.status]}
          />
        )}
      </span>
      {tresRenglones && (
        <span className="edu-ag__cita-fila edu-ag__cita-estado" aria-hidden="true">
          <span className="edu-ag__cita-punto" />
          <span className="edu-ag__cita-estadotxt">{EDU_APPOINTMENT_STATUS_LABELS[row.status]}</span>
        </span>
      )}
      {dosRenglones && (
        <span className="edu-ag__cita-fila edu-ag__cita-fila--2">
          {/* El color de la especialidad es el filo de la tarjeta, y aquí va
              su NOMBRE: el color nunca dice nada solo. */}
          <span className="edu-ag__cita-meta">
            {row.studentMatricula} · {row.studentProgramName}
            {vista === "semana" ? ` · ${row.chairName}` : ""}
            {vista === "semana" && variasSedes ? ` · ${row.chairCampusName}` : ""}
          </span>
        </span>
      )}
      <span className="edu-sr-only">
        {EDU_APPOINTMENT_TYPE_LABELS[row.type]} · {EDU_APPOINTMENT_STATUS_LABELS[row.status]}
        {cerrada ? " · cerrada, no se mueve" : ""}
        {sitio.clipped ? " · termina después de la medianoche" : ""}
      </span>
    </button>
  );
}

// ═══════════════════════════════════════════════════════════════════════
// Una BANDA DE BLOQUEO (H-19)
// ═══════════════════════════════════════════════════════════════════════

/**
 * El rayado que tapa las horas cerradas de una columna.
 *
 * 🔴 VA DEBAJO DE LAS TARJETAS, no encima. Un bloqueo NO cancela las citas
 * que ya estaban (ver agenda-bloqueos.ts): si el rayado las tapara, quien
 * mira el martes del puente vería la clínica cerrada y NO vería a los tres
 * pacientes que hay que llamar para reagendar — que es justo lo único que
 * hay que hacer ese día.
 *
 * 🔴 Y NO CAPTURA EL PUNTERO (`pointer-events: none`, en el CSS): el clic
 * en un hueco tiene que seguir llegando a la columna para que el alta
 * rebote con el 409 que EXPLICA el bloqueo. Un rayado que se traga el clic
 * deja a recepción tocando una pantalla que no contesta.
 */
function Banda({
  banda,
  window,
}: {
  banda: EduBloqueoBanda;
  window: { dayStart: number; dayEnd: number };
}) {
  const topSlots = (banda.startMinute - window.dayStart * 60) / EDU_AGENDA_SLOT_MINUTES;
  const spanSlots = Math.max(
    0.5,
    (banda.endMinute - banda.startMinute) / EDU_AGENDA_SLOT_MINUTES,
  );
  const titulo = `${EDU_BLOCK_KIND_LABELS[banda.kind]} · ${banda.reason} · ${
    EDU_BLOCK_ALCANCE_LABELS[banda.alcance]
  }`;

  return (
    <div
      className={`edu-ag__bloqueo edu-ag__bloqueo--${banda.kind.toLowerCase()}`}
      style={{
        top: `calc(${topSlots} * var(--edu-ag-slot-h))`,
        height: `calc(${spanSlots} * var(--edu-ag-slot-h))`,
      }}
      title={titulo}
    >
      <span className="edu-ag__bloqueo-txt">
        {banda.desdeAntes ? "← " : ""}
        {banda.reason}
        {banda.hastaDespues ? " →" : ""}
      </span>
      <span className="edu-sr-only">{titulo}</span>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
// Una columna
// ═══════════════════════════════════════════════════════════════════════

function Columna({
  column,
  index,
  layout,
  vista,
  canManage,
  slotHpx,
  onOpen,
  onHueco,
}: {
  column: EduAgendaColumn;
  /** Su lugar en la fila. La guía del cursor lo lee del DOM para colocarse. */
  index: number;
  layout: EduAgendaLayout;
  vista: "dia" | "semana";
  canManage: boolean;
  slotHpx: number;
  onOpen: (row: EduAppointmentRow) => void;
  onHueco: (column: EduAgendaColumn, startLabel: string) => void;
}) {
  const drag = useContext(DragCtx);
  const ref = useRef<HTMLDivElement | null>(null);
  const carriles = useMemo(() => eduAgendaLanes(column.rows), [column.rows]);
  const slots = eduAgendaSlots(layout.window);

  const { setNodeRef, isOver } = useDroppable({
    id: `edu-ag-col:${column.key}`,
    data: { kind: "edu-columna", chairId: column.chairId, dayISO: column.dayISO },
    // Un sillón que ya no existe ("Otros sillones") no puede recibir citas:
    // no hay a qué sillón mandarlas.
    disabled: column.chairId === null && column.kind === "chair",
  });

  const bandas: number[] = [];
  for (let h = 1; h < layout.window.dayEnd - layout.window.dayStart; h++) bandas.push(h);

  // ¿Un click en un hueco de ESTA columna abre el alta? La guía del cursor
  // lo lee para decidir si marca el renglón como el borrador de una cita o
  // solo dice la hora. Es la MISMA condición que la de `onClick`, escrita
  // una vez: en Semana la columna es un día y el alta necesita un sillón.
  const abreHueco = canManage && column.chairId !== null;

  const resalte =
    isOver && drag.overKey === column.key
      ? drag.mode === "conflict"
        ? "edu-ag__col--choca"
        : "edu-ag__col--cabe"
      : "";

  return (
    <div
      ref={(el) => {
        ref.current = el;
        setNodeRef(el);
      }}
      className={`edu-ag__col ${resalte}`}
      data-edu-col={index}
      data-edu-hueco={abreHueco ? "1" : "0"}
      style={{ height: `calc(${slots} * var(--edu-ag-slot-h))` }}
      onClick={(e) => {
        // Tocar un hueco vacío propone agendar ahí. Sobre una tarjeta no:
        // eso abre la cita.
        if (!abreHueco) return;
        if ((e.target as HTMLElement).closest(".edu-ag__cita")) return;
        const caja = ref.current?.getBoundingClientRect();
        if (!caja || caja.height <= 0) return;
        // 🔴 El MISMO cálculo que pinta la guía del cursor (ver
        // `eduAgendaSlotAtY`): lo que se marcó es lo que se abre.
        const renglon = eduAgendaSlotAtY(e.clientY - caja.top, caja.height, slots);
        onHueco(column, eduAgendaSlotLabel(renglon, layout.window));
      }}
    >
      {bandas.map((h) => (
        <div
          key={h}
          className="edu-ag__banda"
          aria-hidden="true"
          style={{ top: `calc(${(h * 60) / EDU_AGENDA_SLOT_MINUTES} * var(--edu-ag-slot-h))` }}
        />
      ))}
      {/* H-19 · antes que las tarjetas para que quede DEBAJO de ellas: un
          bloqueo cierra el hueco de lo que venga, no borra lo agendado. */}
      {column.bloqueos.map((b) => (
        <Banda key={b.id} banda={b} window={layout.window} />
      ))}
      {column.rows.map((row) => {
        const carril = carriles.get(row.id) ?? { lane: 0, laneCount: 1 };
        return (
          <Tarjeta
            key={row.id}
            row={row}
            lane={carril.lane}
            laneCount={carril.laneCount}
            window={layout.window}
            slotHpx={slotHpx}
            vista={vista}
            variasSedes={layout.variasSedes}
            // Una cita cerrada no se arrastra: el servidor la rebota con un
            // 409 y arrastrarla solo enseñaría un error evitable.
            draggable={canManage && !eduAgendaRowIsClosed(row.status)}
            onOpen={onOpen}
          />
        );
      })}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
// La rejilla entera
// ═══════════════════════════════════════════════════════════════════════

export function EduAgendaRejilla({
  layout,
  vista,
  canManage,
  slotHpx,
  alto,
  scrollRef,
  onOpen,
  onHueco,
}: {
  layout: EduAgendaLayout;
  vista: "dia" | "semana";
  canManage: boolean;
  slotHpx: number;
  /**
   * Alto acotado del contenedor. Sin él, el encabezado sticky no pega.
   *
   * `null` = todavía no se ha medido (el render del servidor, o el primer
   * cuadro). Entonces NO se escribe la variable y manda el respaldo del
   * CSS, que se calcula contra el alto de la ventana: un número fijo aquí
   * sería un respaldo que falla callado.
   */
  alto: number | null;
  scrollRef: (el: HTMLDivElement | null) => void;
  onOpen: (row: EduAppointmentRow) => void;
  onHueco: (column: EduAgendaColumn, startLabel: string) => void;
}) {
  const slots = eduAgendaSlots(layout.window);

  return (
    <div
      ref={scrollRef}
      className="edu-ag__scroll"
      style={
        {
          "--edu-ag-slot-h": `${slotHpx}px`,
          ...(alto === null ? null : { "--edu-ag-alto": `${alto}px` }),
        } as React.CSSProperties
      }
    >
      <div
        className="edu-ag__grid"
        aria-label={
          vista === "semana"
            ? "Rejilla de la semana. Cada tarjeta es una cita."
            : "Rejilla del día por sillón. Cada tarjeta es una cita."
        }
      >
        {/* 🔴 DOS FILAS, y no una rejilla CSS. En CSS grid el bloque
            contenedor de un hijo es su ÁREA, así que un `sticky left: 0`
            puesto en la primera columna no tiene sitio a donde correrse y
            el eje de horas se va con las columnas en cuanto hay
            desplazamiento horizontal. En una FILA flex el bloque
            contenedor es la fila entera —mide todo el ancho del
            contenido— y ahí el eje sí se queda pegado. */}
        <div className="edu-ag__fila edu-ag__fila--cab">
          <div className="edu-ag__esquina" aria-hidden="true" />
          {layout.columns.map((c) => (
            <div key={`h-${c.key}`} className="edu-ag__cabecera">
              <span className="edu-ag__cabecera-tit" title={c.title}>
                {c.title}
              </span>
              <span className="edu-ag__cabecera-sub">
                {c.sub ? `${c.sub} · ` : ""}
                {c.rows.length} {c.rows.length === 1 ? "cita" : "citas"}
                {/* Un cierre de punta a punta no se ve como banda cuando la
                    columna está vacía —el rayado sobre nada es solo un
                    fondo—, así que la cabecera lo NOMBRA. */}
                {c.bloqueos.some((b) => b.todoElDia) ? " · cerrado" : ""}
              </span>
            </div>
          ))}
        </div>

        {/* La guía MONTA la fila del cuerpo —no la envuelve— porque necesita
            medir contra ella para colocar el renglón bajo el cursor. Misma
            estructura de siempre: el eje y las columnas, en ese orden. */}
        <EduAgendaGuia
          slots={slots}
          window={layout.window}
          columnCount={layout.columns.length}
        >
          <div
            className="edu-ag__ejewrap"
            style={{ height: `calc(${slots} * var(--edu-ag-slot-h))` }}
          >
            <EjeHoras window={layout.window} slotHpx={slotHpx} />
          </div>
          {layout.columns.map((c, i) => (
            <Columna
              key={c.key}
              column={c}
              index={i}
              layout={layout}
              vista={vista}
              canManage={canManage}
              slotHpx={slotHpx}
              onOpen={onOpen}
              onHueco={onHueco}
            />
          ))}
        </EduAgendaGuia>
      </div>
    </div>
  );
}
