/* ============================================================
   Odontograma v2 — shared types (THE CONTRACT)
   Derived 1:1 from the design handoff: js/data.js + jsx/*.jsx.
   WS3-T3..T6 import their prop interfaces from here.
   ============================================================ */

export type Lang = "es" | "en";
export type Numbering = "fdi" | "universal" | "palmer";
export type Dentition = "permanent" | "mixed" | "primary";

export type ToothType = "central" | "lateral" | "canine" | "premolar" | "molar";
export type ArchSide = "upper" | "lower";
export type Side = "right" | "left";

/** Surface letters. Center is "O" (occlusal/posterior) or "I" (incisal/anterior). */
export type SurfaceLetter = "O" | "I" | "M" | "D" | "V" | "L";

/** Result of classify(fdi) — full anatomical metadata for a tooth. */
export interface ToothMeta {
  fdi: number;
  q: number;
  n: number;
  type: ToothType;
  roots: number;
  posterior: boolean;
  upper: boolean;
  right: boolean;
  primary: boolean;
  arch: ArchSide;
  side: Side;
  center: "O" | "I";
}

export type PalmerQuad = "ur" | "ul" | "lr" | "ll";

/** Result of numberLabel(fdi, system). `quad` is present only for palmer. */
export interface NumberLabel {
  label: string;
  quad?: PalmerQuad;
}

import type { ReactNode } from "react";
import type { EstadoMarca, ModoMarca } from "@/lib/odontogram/estado-marca";

export type ConditionTarget = "surface" | "tooth";

/** How a finding is drawn. See Surface2D / ToothGlyph renderers. */
export type RenderKind =
  | "fill" | "outline" | "stipple" | "dots" | "ring" | "hatch" | "missing"
  | "badge" | "roman" | "icon" | "cross" | "endo" | "apical" | "implant"
  | "fracture" | "post" | "veneer" | "pontic" | "remnant" | "apico"
  | "bracket" | "recession";

/** A finding/treatment. ~45 of these, grouped by specialty. */
export interface Condition {
  id: string;
  group: string;
  es: string;
  en: string;
  target: ConditionTarget;
  render: RenderKind;
  /* per-condition extras */
  letter?: string;
  mm?: number;
  degree?: number;
  icon?: string;
  dashed?: boolean;
  partial?: boolean;
  soft?: boolean;
  steel?: boolean;
  band?: boolean;
  surfacesOnly?: string[];
}

/** A specialty group with its accent color. */
export interface Group {
  id: string;
  color: string;
  es: string;
  en: string;
}

/* ============================================================
   STATE SHAPE — records (persisted via the adapter, NOT localStorage)
   records = { [fdi]: { surfaces: { cara: condId[] }, tooth: condId[], note? } }
   ============================================================ */
export interface ToothRecord {
  /** by surface letter → array of condition ids (target "surface") */
  surfaces: { [surface: string]: string[] };
  /** whole-tooth condition ids (target "tooth") */
  tooth: string[];
  /** free clinical note (optional) */
  note?: string;
  /**
   * Rojo/azul (ws1-t6): estado de las marcas de procedimiento, por `«cara»:«condición»` (`_` = diente
   * completo; la cara con la letra de la pantalla). Lo guardado antes no lo trae: se pinta como hoy.
   */
  estados?: { [clave: string]: EstadoMarca };
}

export type Records = { [fdi: number]: ToothRecord };

/** Registro vacío COMPARTIDO para paths de render: identidad estable para que
 *  React.memo (ToothCell / DetailPanel) no se invalide con literales `{...}`
 *  nuevos en cada render. NUNCA mutarlo — los builders (applyToRecords y el
 *  adapter) crean siempre objetos frescos. */
export const EMPTY_RECORD: ToothRecord = { surfaces: {}, tooth: [] };

/* ---------- interaction callback shapes (shared) ---------- */
export type ApplyKind = "surface" | "tooth" | "glyphErase";
export type OnApply = (fdi: number, kind: ApplyKind, letter?: SurfaceLetter | string) => void;
export type RemoveScope = "surface" | "tooth";
export type OnRemove = (fdi: number, scope: RemoveScope, letter: string | undefined, condId: string) => void;
export type OnSurface = (letter: SurfaceLetter | string) => void;

/* ============================================================
   COMPONENT PROP INTERFACES (derived from the real design jsx).
   Each stub component (T3-T6) implements exactly these.
   ============================================================ */

/** Surface2D — the 5-zone clickable circle. (design: jsx/surface2d.jsx) */
export interface Surface2DProps {
  meta: ToothMeta;
  record: ToothRecord;
  onSurface: OnSurface;
  onTooth?: () => void;
  dimmed?: boolean;
  size?: number;
  /**
   * Idioma de los nombres de las caras (el `<title>` de cada zona: «Lingual» en un 46,
   * «Palatino» en un 16). Sin él no se ponen: la muestra de la paleta no es un diente.
   */
  nombres?: Lang;
}

/** ToothGlyph — schematic anatomical tooth drawing. (design: jsx/surface2d.jsx) */
export interface ToothGlyphProps {
  meta: ToothMeta;
  record: ToothRecord;
  w?: number;
  h?: number;
}

/** OdoDefs — global SVG <pattern> defs (stipple/dots/hatch per group). Takes no props. */
export type OdoDefsProps = Record<string, never>;

/** Tooth3D — procedural Three.js tooth with 5 clickable faces. (design: jsx/tooth3d.jsx) */
export interface Tooth3DProps {
  meta: ToothMeta;
  record: ToothRecord;
  onSurface: OnSurface;
  style?: "light" | "mono" | string;
  resetKey?: number;
}

/** Odontogram — both arches grid. (design: jsx/odontogram.jsx) */
export interface OdontogramProps {
  dentition: Dentition;
  lang: Lang;
  numbering: Numbering;
  records: Records;
  brush: string | null;
  eraser: boolean;
  selected: number | null;
  onApply: OnApply;
  onSelect: (fdi: number) => void;
  compact?: boolean;
}

/** ToothCell — one tooth (glyph + circle + label).
 *  NOTE: `selected` here is a boolean — Arch passes `selected === fdi`. */
export interface ToothCellProps {
  fdi: number;
  lang: Lang;
  numbering: Numbering;
  record: ToothRecord;
  brush: string | null;
  eraser: boolean;
  selected: boolean;
  onApply: OnApply;
  onSelect: (fdi: number) => void;
  compact?: boolean;
}

/** PalmerLabel — bracket-hugging quadrant label. (design: jsx/odontogram.jsx) */
export interface PalmerLabelProps {
  quad?: PalmerQuad;
  label: string;
}

/** Palette — conditions grouped by specialty + eraser. (design: jsx/odontogram.jsx) */
export interface PaletteProps {
  lang: Lang;
  brush: string | null;
  eraser: boolean;
  onPick: (id: string) => void;
  onEraser: () => void;
  /** El estado del modo activo (ws1-t6): los procedimientos se previsualizan en rojo/azul. */
  estado?: EstadoMarca | null;
}

/** ConditionSwatch — mini preview of how a condition renders. (design: jsx/odontogram.jsx) */
export interface ConditionSwatchProps {
  cond: Condition;
  /** ws1-t6: si el procedimiento lleva estado, se previsualiza con su rojo/azul. */
  estado?: EstadoMarca | null;
}

/** Legend — specialty color legend. (design: jsx/odontogram.jsx) */
export interface LegendProps {
  lang: Lang;
  /** ws1-t6: delante, «Por hacer» (rojo) y «Realizado» (azul). */
  conEstado?: boolean;
  /** Solo esos dos (cuando la paleta ya enseña los colores de especialidad). */
  soloEstado?: boolean;
}

/** DetailPanel — slide-over for the selected tooth. (design: jsx/detail.jsx) */
export interface DetailPanelProps {
  fdi: number;
  lang: Lang;
  numbering: Numbering;
  record: ToothRecord;
  brush: string | null;
  eraser: boolean;
  onApply: OnApply;
  onClose: () => void;
  onClearTooth: () => void;
  /** Nota firme (dictado): se guarda ya. Lleva el diente porque el panel puede haber cambiado de diente. */
  onNote: (fdi: number, txt: string) => void;
  /** Nota mientras se teclea: el odontograma vivo la guarda solo tras una pausa (autosave.ts). */
  onNoteDraft: (fdi: number, txt: string) => void;
  /** Salir del cuadro, cerrar el panel o cambiar de diente: lo tecleado se manda ya. */
  onNoteFlush: (fdi: number) => void;
  onRemove: OnRemove;
  onPick: (id: string) => void;
  /** ws1-t6: la base guarda el estado (rojo/azul) de las marcas. */
  conEstado?: boolean;
  /** Cambiar el estado de una marca de la lista («Marcar realizado» / «Marcar por hacer»). */
  onEstado?: (fdi: number, scope: RemoveScope, letter: string | undefined, condId: string, estado: EstadoMarca) => void;
  /** El estado del modo activo (para previsualizar el pincel). */
  estadoPincel?: EstadoMarca | null;
  /** El selector «Por hacer / Realizado», también dentro del panel. */
  selectorModo?: ReactNode;
}

/** El selector «Por hacer / Realizado» del odontograma (ws1-t6). */
export interface ModoProps {
  modo: ModoMarca;
  previo: boolean;
}

/** OdontogramV2 root. Modo VIVO: solo `patientId` (lee/escribe odontogram_entries).
 *  Modo CONTROLADO: además `value` + `onChange` -> el estado lo maneja el padre
 *  (input de formulario, foto por consulta) y NO toca el servidor. */
export interface OdontogramV2Props {
  patientId: string;
  value?: Records;
  onChange?: (records: Records) => void;
  /**
   * Clínica y usuario de la SESIÓN con que el servidor pintó la página: de quién
   * es la cola de autoguardado. Antes de reintentar algo que falló se comprueba
   * que la sesión siga siendo esta (nada sale firmado por otro usuario ni a otra
   * sede). Sin esto, se toma la sesión que devuelve el primer GET.
   */
  sesion?: { clinicId: string; userId: string };
  /**
   * La paleta ya enseña grupo + color por cada hallazgo (`odo-pal-tabs`): con
   * esto en `true` no se repite la misma leyenda estática debajo del chart.
   * Default `false` — ningún caller existente (dental-form.tsx en "Nueva
   * consulta", instituto) cambia de aspecto si no lo pide.
   */
  dedupeLegend?: boolean;
  /**
   * En <640px el chart siempre desborda (min-width 620px): esto pinta un
   * degradado fijo en los bordes para que se note que hay más dientes a los
   * lados, sin tocar el gesto de scroll que ya existe. Default `false`.
   */
  edgeScrollHint?: boolean;
  /**
   * Modo CONTROLADO: si la base guarda el estado de las marcas (rojo/azul). En modo vivo lo dice
   * la lectura del servidor. Sin él, el selector sale solo si lo que se ve ya trae estados.
   */
  conEstado?: boolean;
}
