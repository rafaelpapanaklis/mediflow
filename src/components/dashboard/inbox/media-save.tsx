"use client";

// «Guardar en expediente» de un adjunto del Inbox: el renglón bajo la pieza
// (botón, o la marca «Guardado en el expediente · dónde») y su diálogo.
//
// El diálogo le pregunta al servidor lo que no sabe la burbuja: de qué paciente
// es la conversación, a dónde puede ir ese archivo y si quien mira tiene permiso
// de subir ahí. Si la conversación no tiene paciente, deja buscarlo. El archivo
// nunca pasa por el navegador: lo baja y lo guarda el servidor
// (api/inbox/attachments/[messageId]/save), con la misma subida de la ficha.

import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { Check, FolderPlus, Loader2, Search, User } from "lucide-react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n/i18n-provider";
import {
  ETAPAS_FOTO,
  claseDeAdjunto,
  destinosPara,
  type DestinoExpediente,
  type MarcaGuardado,
} from "@/lib/inbox/guardar-en-expediente";
import { CATEGORIAS_SUBIDA_FICHA, CLAVE_ETIQUETA_CATEGORIA, categoriaSugeridaParaSubida } from "@/lib/uploads/categorias-archivo";
import { GENERAL_PHOTO_TYPES, GENERAL_PHOTO_TYPE_LABELS, STAGE_LABELS } from "@/lib/clinical-shared/photos/types";
import { markSaved, registerSaveOpener, useIsGone, useSavedMark } from "./media-saved-store";
import css from "./media-attach.module.css";

type TFn = ReturnType<typeof useT>;
type Paciente = { id: string; firstName: string; lastName: string };
type Info = {
  patient: Paciente | null;
  destinos: DestinoExpediente[];
  permisos: Partial<Record<DestinoExpediente, boolean>>;
  savedTo: MarcaGuardado | null;
};

const DEST_KEY: Record<DestinoExpediente, string> = {
  archivo: "destArchivo",
  "foto-clinica": "destFoto",
  "modelo-3d": "destModelo",
};

/** «Radiografías y archivos · Panorámica», «Fotos clínicas», «Modelos 3D». */
export function whereLabel(t: TFn, marca: MarcaGuardado): string {
  const base = t(`inbox.media.${DEST_KEY[marca.destino]}`);
  if (marca.destino === "archivo" && marca.detalle && CLAVE_ETIQUETA_CATEGORIA[marca.detalle]) {
    return `${base} · ${t(CLAVE_ETIQUETA_CATEGORIA[marca.detalle])}`;
  }
  return base;
}

/** Los códigos de error del servidor que tienen frase propia. */
const SAVE_ERRORS = new Set([
  "expired",
  "whatsapp_not_connected",
  "not_found",
  "upstream",
  "attachment_too_large",
  "no_permission",
  "patient_required",
  "patient_not_found",
  "not_saveable",
]);

export function SaveToRecord({
  messageId,
  index,
  kind,
  filename,
  mime,
  saved,
}: {
  messageId: string;
  index: number;
  kind: string;
  filename: string | null;
  mime: string | null;
  saved: MarcaGuardado | null;
}) {
  const t = useT();
  const key = `${messageId}:${index}`;
  const marca = useSavedMark(key, saved);
  // Si el archivo ya no se puede traer (caducó), no se ofrece un botón que no
  // va a funcionar. La marca de «ya guardado» sí se queda: sigue siendo verdad.
  const perdido = useIsGone(key);
  const [open, setOpen] = useState(false);

  // El botón del visor abre ESTE diálogo (media-saved-store).
  useEffect(() => registerSaveOpener(key, () => setOpen(true)), [key]);

  if (destinosPara(claseDeAdjunto({ kind, filename, mime })).length === 0) return null;
  if (perdido && !marca) return null;

  return (
    <>
      <button
        type="button"
        className={`${css.saveLine} ${marca ? css.saveLineDone : ""}`}
        onClick={() => setOpen(true)}
      >
        {marca ? <Check size={13} strokeWidth={2.4} aria-hidden /> : <FolderPlus size={13} strokeWidth={2} aria-hidden />}
        <span>{marca ? t("inbox.media.saved", { where: whereLabel(t, marca) }) : t("inbox.media.save")}</span>
      </button>
      {open && (
        <SaveDialog
          messageId={messageId}
          index={index}
          filename={filename}
          yaGuardado={marca}
          onClose={() => setOpen(false)}
          onSaved={(m) => markSaved(key, m)}
        />
      )}
    </>
  );
}

function SaveDialog({
  messageId,
  index,
  filename,
  yaGuardado,
  onClose,
  onSaved,
}: {
  messageId: string;
  index: number;
  filename: string | null;
  yaGuardado: MarcaGuardado | null;
  onClose: () => void;
  onSaved: (marca: MarcaGuardado) => void;
}) {
  const t = useT();
  const url = `/api/inbox/attachments/${encodeURIComponent(messageId)}/save`;
  const [info, setInfo] = useState<Info | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Paciente | null>(null);
  const [destino, setDestino] = useState<DestinoExpediente | null>(null);
  const [category, setCategory] = useState<string>(() => categoriaSugeridaParaSubida(filename ?? "") ?? "");
  const [photoType, setPhotoType] = useState("");
  const [stage, setStage] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Ya estaba guardado: se enseña el aviso y hay que confirmar la segunda copia.
  const [repetido, setRepetido] = useState<MarcaGuardado | null>(yaGuardado);

  useEffect(() => {
    const ctrl = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`${url}?i=${index}`, { signal: ctrl.signal });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "");
        const next = data as Info;
        setInfo(next);
        if (next.savedTo) setRepetido(next.savedTo);
        // El primer destino al que sí tiene permiso queda elegido.
        setDestino(next.destinos.find((d) => next.permisos[d]) ?? null);
      } catch (err) {
        if (ctrl.signal.aborted) return;
        const code = err instanceof Error ? err.message : "";
        setLoadError(SAVE_ERRORS.has(code) ? t(`inbox.media.saveErr.${code}`) : t("inbox.media.saveErr.generic"));
      }
    })();
    return () => ctrl.abort();
  }, [url, index, t]);

  const paciente = info?.patient ?? picked;
  const nombrePaciente = paciente ? `${paciente.firstName} ${paciente.lastName}`.trim() : "";
  const permitidos = info ? info.destinos.filter((d) => info.permisos[d]) : [];
  const completo =
    !!paciente &&
    !!destino &&
    (destino === "archivo" ? !!category : destino === "foto-clinica" ? !!photoType && !!stage : true);

  const guardar = useCallback(
    async (again: boolean) => {
      if (!paciente || !destino) return;
      setSaving(true);
      setError(null);
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            i: index,
            destino,
            category: destino === "archivo" ? category : null,
            photoType: destino === "foto-clinica" ? photoType : null,
            stage: destino === "foto-clinica" ? stage : null,
            patientId: paciente.id,
            again,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 409 && data.error === "already_saved" && data.savedTo) {
          setRepetido(data.savedTo as MarcaGuardado);
          return;
        }
        if (!res.ok) {
          const code = typeof data.error === "string" ? data.error : "";
          // La subida de la ficha ya redacta su motivo para la persona (tipo no permitido, sin espacio…).
          if (typeof data.detalle === "string" && data.detalle) throw new Error(data.detalle);
          if (SAVE_ERRORS.has(code)) throw new Error(t(`inbox.media.saveErr.${code}`));
          // 402 de cuota y 403 de permiso traen su frase en `error`.
          throw new Error(code && /\s/.test(code) ? code : t("inbox.media.saveErr.generic"));
        }
        const marca = data.savedTo as MarcaGuardado;
        onSaved(marca);
        toast.success(t("inbox.media.saveDone", { name: nombrePaciente, where: whereLabel(t, marca) }));
        onClose();
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : t("inbox.media.saveErr.generic"));
      } finally {
        setSaving(false);
      }
    },
    [paciente, destino, url, index, category, photoType, stage, onSaved, onClose, t, nombrePaciente],
  );

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="max-w-[480px]">
        <DialogHeader>
          <DialogTitle className="mb-1">{t("inbox.media.saveTitle")}</DialogTitle>
          {filename && <p className="text-xs text-muted-foreground mb-3 break-all">{filename}</p>}
        </DialogHeader>

        <div className={`${css.body} flex-1 overflow-y-auto min-h-0`}>
          {loadError ? (
            <p className={css.alert} role="alert">{loadError}</p>
          ) : !info ? (
            <p className={css.loading} role="status">
              <Loader2 size={16} className={css.spin} aria-hidden />
              {t("inbox.media.loading")}
            </p>
          ) : info.destinos.length === 0 ? (
            <p className={css.alert}>{t("inbox.media.saveErr.not_saveable")}</p>
          ) : permitidos.length === 0 ? (
            <p className={css.alert}>{t("inbox.media.saveErr.no_permission")}</p>
          ) : (
            <>
              {repetido && (
                <p className={css.notice} role="status">
                  {t("inbox.media.saveAlready", { where: whereLabel(t, repetido) })}
                </p>
              )}

              {/* A quién */}
              {paciente ? (
                <div className={css.target}>
                  <span className={css.targetIcon}><User size={15} strokeWidth={2} aria-hidden /></span>
                  <span className={css.targetText}>
                    <span className={css.targetLabel}>{t("inbox.media.saveInto")}</span>
                    <span className={css.targetName}>{nombrePaciente}</span>
                  </span>
                  {!info.patient && (
                    <button type="button" className={css.linkBtn} onClick={() => setPicked(null)} disabled={saving}>
                      {t("inbox.media.saveChangePatient")}
                    </button>
                  )}
                </div>
              ) : (
                <PatientSearch onPick={setPicked} />
              )}

              {/* A dónde */}
              {permitidos.length > 1 && (
                <fieldset className={css.fieldset} disabled={saving}>
                  <legend className={css.label}>{t("inbox.media.saveWhere")}</legend>
                  <div className={css.options}>
                    {permitidos.map((d) => (
                      <label key={d} className={`${css.option} ${destino === d ? css.optionOn : ""}`}>
                        <input type="radio" name="destino" value={d} checked={destino === d} onChange={() => setDestino(d)} />
                        <span>
                          <b>{t(`inbox.media.${DEST_KEY[d]}`)}</b>
                          <small>{t(`inbox.media.${DEST_KEY[d]}Hint`)}</small>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              {permitidos.length === 1 && destino && (
                <p className={css.single}>
                  {t("inbox.media.saveGoesTo")} <b>{t(`inbox.media.${DEST_KEY[destino]}`)}</b>
                </p>
              )}

              {/* El mismo cuadro «¿Qué tipo de archivo es?» de la pestaña Radiografías de la ficha. */}
              {destino === "archivo" && (
                <div className={css.field}>
                  <label className={css.label} htmlFor="save-tipo">{t("patients.xrays.tipo.titulo")}</label>
                  <select id="save-tipo" className={css.select} value={category} onChange={(e) => setCategory(e.target.value)} disabled={saving}>
                    {!category && <option value="">{t("patients.xrays.tipo.elige")}</option>}
                    {CATEGORIAS_SUBIDA_FICHA.map((c) => (
                      <option key={c} value={c}>{t(CLAVE_ETIQUETA_CATEGORIA[c])}</option>
                    ))}
                  </select>
                </div>
              )}
              {destino === "foto-clinica" && (
                <div className={css.pair}>
                  <div className={css.field}>
                    <label className={css.label} htmlFor="save-foto">{t("inbox.media.savePhotoType")}</label>
                    <select id="save-foto" className={css.select} value={photoType} onChange={(e) => setPhotoType(e.target.value)} disabled={saving}>
                      {!photoType && <option value="">{t("inbox.media.saveChoose")}</option>}
                      {GENERAL_PHOTO_TYPES.map((p) => (
                        <option key={p} value={p}>{GENERAL_PHOTO_TYPE_LABELS[p]}</option>
                      ))}
                    </select>
                  </div>
                  <div className={css.field}>
                    <label className={css.label} htmlFor="save-etapa">{t("inbox.media.saveStage")}</label>
                    <select id="save-etapa" className={css.select} value={stage} onChange={(e) => setStage(e.target.value)} disabled={saving}>
                      {!stage && <option value="">{t("inbox.media.saveChoose")}</option>}
                      {ETAPAS_FOTO.map((s) => (
                        <option key={s} value={s}>{STAGE_LABELS[s]}</option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {error && <p className={css.alert} role="alert">{error}</p>}
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>{t("common.cancel")}</Button>
          {info && permitidos.length > 0 && (
            <Button onClick={() => void guardar(!!repetido)} disabled={!completo || saving}>
              {saving ? t("inbox.media.saveSaving") : repetido ? t("inbox.media.saveAgain") : t("inbox.media.saveDo")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** El buscador de pacientes que ya usa «Iniciar conversación» (api/patients/search). */
function PatientSearch({ onPick }: { onPick: (p: Paciente) => void }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Array<Paciente & { phone?: string | null }> | null>(null);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setHits(null);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(`/api/patients/search?q=${encodeURIComponent(term)}`, { signal: ctrl.signal });
        const data = await res.json().catch(() => ({}));
        if (!ctrl.signal.aborted) setHits(Array.isArray(data.hits) ? data.hits : []);
      } catch {
        if (!ctrl.signal.aborted) setHits([]);
      } finally {
        if (!ctrl.signal.aborted) setSearching(false);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [q]);

  return (
    <div className={css.field}>
      <label className={css.label} htmlFor="save-paciente">{t("inbox.media.savePickPatient")}</label>
      <div className={css.search}>
        <Search size={15} strokeWidth={2} aria-hidden />
        <input
          id="save-paciente"
          ref={inputRef}
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("inbox.compose.searchPlaceholder")}
          autoComplete="off"
        />
      </div>
      {q.trim().length < 2 ? (
        <p className={css.hint}>{t("inbox.compose.searchHint")}</p>
      ) : searching && !hits ? (
        <p className={css.hint}>{t("inbox.compose.searching")}</p>
      ) : hits && hits.length === 0 ? (
        <p className={css.hint}>{t("inbox.compose.noResults")}</p>
      ) : (
        <ul className={css.hits}>
          {(hits ?? []).map((h) => (
            <li key={h.id}>
              <button type="button" className={css.hit} onClick={() => onPick({ id: h.id, firstName: h.firstName, lastName: h.lastName })}>
                <b>{`${h.firstName} ${h.lastName}`.trim()}</b>
                {h.phone ? <small>{h.phone}</small> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
