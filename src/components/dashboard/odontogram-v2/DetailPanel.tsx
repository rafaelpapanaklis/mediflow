"use client";

import { useState, useEffect, useRef } from "react";
import {
  classify, numberLabel, GROUP_COLOR, COND_BY_ID, I18N,
  SURFACES, nombreCara, GROUPS, CONDITIONS,
} from "./data";
import type { DetailPanelProps, Lang } from "./types";
import { colorDe } from "./colores";
import { admiteEstado, estadoEn, tonoDeEstado, type EstadoMarca } from "@/lib/odontogram/estado-marca";
import { Surface2D } from "./Surface2D";
import { Tooth3D } from "./Tooth3D";
import { PalmerLabel } from "./Odontogram";
import { ConditionSwatch } from "./Palette";
import { DictationMic, appendDictado } from "@/components/clinical/shared/dictation-mic";

const TYPE_NAMES: Record<string, Record<"es" | "en", string>> = {
  central: { es: "Incisivo central", en: "Central incisor" },
  lateral: { es: "Incisivo lateral", en: "Lateral incisor" },
  canine: { es: "Canino", en: "Canine" },
  premolar: { es: "Premolar", en: "Premolar" },
  molar: { es: "Molar", en: "Molar" },
};

/**
 * DetailPanel — slide-over for the selected tooth. Ported 1:1 from design
 * jsx/detail.jsx: 3D/2D view toggle, surface grid, mini palette
 * (DetailPalette), recorded findings (with remove), clinical notes and
 * clear/close actions. Drives state through the contract callbacks
 * onApply / onRemove / onNote / onPick / onClose (DetailPanelProps).
 */
export function DetailPanel({
  fdi, lang, numbering, record, brush, eraser,
  onApply, onClose, onClearTooth, onNote, onNoteDraft, onNoteFlush, onRemove, onPick,
  conEstado, onEstado, estadoPincel, selectorModo,
}: DetailPanelProps) {
  const t = I18N[lang];
  const meta = classify(fdi);
  const num = numberLabel(fdi, numbering);
  // Default 2D en dispositivos táctiles (teléfono/tablet), 3D en escritorio con
  // mouse. El usuario puede cambiar con el toggle 3D/2D; esto solo fija el inicio.
  const [view, setView] = useState<"3d" | "2d">(() => {
    if (typeof window === "undefined") return "3d";
    return window.matchMedia("(pointer: coarse)").matches ? "2d" : "3d";
  });
  const [resetKey, setResetKey] = useState(0);
  const [note, setNoteLocal] = useState(record.note || "");
  const noteRef = useRef(note);
  noteRef.current = note;

  // Re-sync the textarea when the tooth changes or the note is updated/cleared
  // externally (e.g. "clear tooth"). Local edits survive surface/finding edits.
  // Mientras se teclea, cada tecla ya sube a record.note (onNoteDraft), así
  // que este efecto no pisa lo escrito: llega el mismo texto.
  useEffect(() => { setNoteLocal(record.note || ""); }, [fdi, record.note]);

  /**
   * 🔴 MIRAR UNA NOTA NO ES ESCRIBIRLA.
   *
   * El `onBlur` disparaba `onNote` SIEMPRE, hubiera cambiado el texto o no.
   * Y `onNote` acaba en un guardado que reescribe QUIÉN escribió la nota y
   * CUÁNDO: basta con hacer clic dentro de la nota de un diente para leerla
   * completa y hacer clic fuera para que pase a figurar como tuya, con la
   * hora de hoy, en el expediente del paciente.
   *
   * Autoguardado (ws1-t11): la nota se guarda sola tras una pausa al teclear,
   * y solo si se TECLEÓ algo (onChange). Salir del cuadro, cerrar el panel o
   * cambiar de diente manda ya lo tecleado; si no se tecleó nada, no manda
   * nada. El diente va en cada llamada: al cambiar de diente, lo pendiente es
   * del anterior.
   */
  const dirtyRef = useRef(false);
  const fdiRef = useRef(fdi);
  const flushNote = () => {
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    onNoteFlush(fdiRef.current);
  };
  const flushRef = useRef(flushNote);
  flushRef.current = flushNote;
  // cambiar de diente o cerrar el panel: lo tecleado en el anterior sale ya
  useEffect(() => {
    fdiRef.current = fdi;
    return () => flushRef.current();
  }, [fdi]);

  const typeName =
    TYPE_NAMES[meta.type][lang] + (meta.primary ? (lang === "es" ? " (temporal)" : " (primary)") : "");
  const surfaceLetters = meta.posterior ? SURFACES.posterior : SURFACES.anterior;

  // Color of a surface button = group color of its last (top-most) finding (o su rojo/azul, ws1-t6).
  const surfaceColor = (letter: string): string | null => {
    const arr = (record.surfaces || {})[letter];
    if (!arr || !arr.length) return null;
    const cond = COND_BY_ID[arr[arr.length - 1]];
    return cond ? colorDe(record, letter, cond) : null;
  };
  const rotuloEstado = (e: EstadoMarca) => (e === "por_hacer" ? t.estadoPorHacer : e === "previo" ? t.estadoPrevio : t.estadoHecho);

  // Assemble the findings list: whole-tooth conditions first, then per-surface.
  const findings: { scope: "tooth" | "surface"; letter?: string; id: string }[] = [];
  (record.tooth || []).forEach((id) => findings.push({ scope: "tooth", id }));
  Object.entries(record.surfaces || {}).forEach(([letter, arr]) =>
    (arr as string[]).forEach((id) => findings.push({ scope: "surface", letter, id })));

  const applyFace = (letter: string) => onApply(fdi, "surface", letter);

  return (
    <div className="odo-detail-backdrop" onClick={onClose}>
      <aside className="odo-detail" onClick={(e) => e.stopPropagation()}>
        <div className="odo-dt-head">
          <div className="odo-dt-tooth">
            <span className="odo-dt-num">
              {numbering === "palmer" ? <PalmerLabel quad={num.quad} label={num.label} /> : num.label}
            </span>
            <div>
              <div className="odo-dt-type">{typeName}</div>
              <div className="odo-dt-type" style={{ color: "var(--ink-2)", fontWeight: 700 }}>
                {(meta.upper ? t.upperArch : t.lowerArch) + " · " +
                  (meta.side === "right"
                    ? (lang === "es" ? "derecha" : "right")
                    : (lang === "es" ? "izquierda" : "left"))}
              </div>
            </div>
          </div>
          <button type="button" className="odo-dt-close" onClick={onClose}>×</button>
        </div>

        <div className="odo-dt-body">
          {/* view toggle */}
          <div className="odo-viewtabs">
            <button type="button" className={"odo-viewtab" + (view === "3d" ? " on" : "")} onClick={() => setView("3d")}>{t.view3d}</button>
            <button type="button" className={"odo-viewtab" + (view === "2d" ? " on" : "")} onClick={() => setView("2d")}>{t.view2d}</button>
          </div>

          {view === "3d" ? (
            <div className="odo-3d-stage">
              <button type="button" className="odo-3d-reset" onClick={() => setResetKey((k) => k + 1)}>{t.resetView}</button>
              <Tooth3D
                meta={meta}
                record={record}
                onSurface={applyFace}
                style={typeof document !== "undefined" && document.querySelector(".odo-app")?.className.includes("mono") ? "mono" : "light"}
                resetKey={resetKey}
              />
              <div className="odo-3d-hint">{t.rotate}</div>
            </div>
          ) : (
            <div className="odo-2d-stage">
              <Surface2D meta={meta} record={record} size={170} onSurface={applyFace} nombres={lang} />
            </div>
          )}

          {/* surfaces */}
          <div className="odo-section-t">{t.surfaces}</div>
          {/* sin hallazgo elegido, tocar una cara no marca nada: se dice */}
          {!brush && !eraser && <div className="odo-dt-pick" role="note">{t.pickFirst}</div>}
          <div className="odo-surf-grid">
            {surfaceLetters.map((letter) => {
              const col = surfaceColor(letter);
              return (
                <button type="button"
                  key={letter}
                  className={"odo-surf-btn" + (col ? " has" : "")}
                  style={col ? { background: col } : {}}
                  onClick={() => applyFace(letter)}
                >
                  {letter}
                  <small style={col ? { color: "rgba(255,255,255,.85)" } : {}}>
                    {/* «L» es Palatino arriba y Lingual abajo (ws1-t9) */}
                    {nombreCara(letter, fdi, lang)}
                  </small>
                </button>
              );
            })}
          </div>

          {/* mini palette */}
          <div className="odo-section-t">{t.brush}</div>
          {selectorModo}
          <DetailPalette lang={lang} brush={brush} onPick={onPick} estado={estadoPincel ?? null} />

          {/* findings */}
          <div className="odo-section-t">{t.history}</div>
          <div className="odo-find-list">
            {findings.length === 0 && <div className="odo-empty">{t.noFindings}</div>}
            {findings.map((f, i) => {
              const cond = COND_BY_ID[f.id];
              const cara = f.scope === "surface" ? (f.letter ?? null) : null;
              const estado = estadoEn(record, cara, f.id);
              const tono = tonoDeEstado(estado);
              // Con estado en la base, un procedimiento se pasa de rojo a azul (o al revés) desde aquí.
              const otro: EstadoMarca | null = conEstado && onEstado && admiteEstado(f.id)
                ? (estado === "por_hacer" ? "hecho" : "por_hacer")
                : null;
              return (
                <div className="odo-find" key={i} data-marca={`${f.letter ?? "_"}:${f.id}`} data-estado={estado ?? ""}>
                  <span className="odo-find-dot" style={{ background: cond ? colorDe(record, cara, cond) : "#ccc" }} />
                  <span className="odo-find-lb">{cond ? cond[lang] : f.id}</span>
                  {estado && tono && <span className={`odo-estado-tag ${tono}`}>{rotuloEstado(estado)}</span>}
                  <span className="odo-find-loc" title={f.scope === "surface" && f.letter ? nombreCara(f.letter, fdi, lang) : undefined}>{f.scope === "surface" ? f.letter : (lang === "es" ? "diente" : "tooth")}</span>
                  {otro && (
                    <button type="button" className="odo-find-estado" onClick={() => onEstado!(fdi, f.scope, f.letter, f.id, otro)}>
                      {otro === "hecho" ? t.pasarAHecho : t.pasarAPorHacer}
                    </button>
                  )}
                  <button type="button" className="odo-find-rm" onClick={() => onRemove(fdi, f.scope, f.letter, f.id)}>×</button>
                </div>
              );
            })}
          </div>

          {/* notes */}
          <div className="odo-section-t" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            {t.notes}
            <DictationMic onText={(txt) => { const next = appendDictado(noteRef.current, txt).slice(0, 2000); setNoteLocal(next); dirtyRef.current = false; if (next !== (record.note || "")) onNote(fdi, next); }} />
          </div>
          <textarea
            className="odo-note"
            placeholder={t.notesPh}
            maxLength={2000 /* el tope de /api/odontogram/note: más largo no se guardaría */}
            value={note}
            onChange={(e) => { setNoteLocal(e.target.value); dirtyRef.current = true; onNoteDraft(fdi, e.target.value); }}
            onBlur={flushNote}
          />

          <div className="odo-dt-actions">
            <button type="button" className="odo-btn danger" onClick={onClearTooth}>{t.clear} {t.tooth.toLowerCase()}</button>
            <button type="button" className="odo-btn" onClick={onClose}>{t.close}</button>
          </div>
        </div>
      </aside>
    </div>
  );
}

/**
 * DetailPalette — compact specialty tabs + finding chips inside the panel.
 * Ported 1:1 from design jsx/detail.jsx; reuses the shared ConditionSwatch.
 */
function DetailPalette({ lang, brush, onPick, estado }: { lang: Lang; brush: string | null; onPick: (id: string) => void; estado: EstadoMarca | null }) {
  const [active, setActive] = useState<string>("diagnostic");
  const conds = CONDITIONS.filter((c) => c.group === active);
  const gc = GROUP_COLOR[active];
  return (
    <div>
      <div className="odo-pal-tabs" style={{ borderBottom: "1px solid var(--line-2)", marginBottom: 10 }}>
        {GROUPS.map((g) => (
          <button type="button"
            key={g.id}
            className={"odo-tab" + (active === g.id ? " on" : "")}
            style={{ padding: "7px 9px", fontSize: 12, ...(active === g.id ? { color: g.color } : {}) }}
            onClick={() => setActive(g.id)}
          >
            <span className="odo-tab-dot" style={{ background: g.color }} />
            {g[lang]}
          </button>
        ))}
      </div>
      <div className="odo-dt-pal">
        {conds.map((c) => (
          <button type="button"
            key={c.id}
            className={"odo-chip" + (brush === c.id ? " on" : "")}
            style={brush === c.id ? { borderColor: gc, boxShadow: `0 0 0 2px ${gc}33` } : {}}
            onClick={() => onPick(c.id)}
          >
            <span className="odo-chip-ic"><ConditionSwatch cond={c} estado={estado} /></span>
            <span className="odo-chip-lb">{c[lang]}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
