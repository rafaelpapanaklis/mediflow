"use client";

// El clip de la caja de escribir del Inbox (ws1-t11): elegir un archivo
// (o arrastrarlo, o pegar una imagen), verlo antes de mandarlo, ponerle un pie
// y mandarlo por WhatsApp.
//
// Va montado en inbox-client.tsx en lugar del clip apagado. Todo lo demás vive
// aquí: el botón, el selector de archivos, el pegado, el arrastre, la vista
// previa y el envío. La cápsula de escribir y su estilo no son de este archivo;
// el botón recibe por `className` la clase que ya usan sus vecinos.
//
// Se manda en tres pasos (ver api/inbox/threads/[id]/attachments/*):
//   1. pedir permiso al servidor (ahí se corta si la ventana de 24 h cerró),
//   2. subir el archivo DIRECTO al bucket privado con la URL firmada,
//   3. pedirle al servidor que lo revise, lo suba a Meta y mande el mensaje.
// El token de la clínica nunca llega al navegador.
//
// Lo que no se puede mandar (tipo que WhatsApp no acepta, archivo que pasa del
// tope) se dice ANTES de subir nada, con las mismas reglas que aplica el
// servidor (lib/inbox/adjuntos-envio.ts).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import toast from "react-hot-toast";
import { FileText, Music, Paperclip, UploadCloud, Video } from "lucide-react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n/i18n-provider";
import {
  ACCEPT_ENVIO,
  LIMITE_PIE_CARACTERES,
  clasificarParaEnvio,
  megas,
  motivoClipApagado,
  type ClasificacionEnvio,
} from "@/lib/inbox/adjuntos-envio";
import { formatBytes } from "./media-items";
import css from "./media-attach.module.css";

type Phase = "idle" | "signing" | "uploading" | "sending";

/** Los errores del servidor que tienen frase propia (inbox.media.attachErr.*). */
const ATTACH_ERRORS = new Set([
  "out_of_24h_window",
  "whatsapp_not_connected",
  "missing_patient_phone",
  "channel_no_attachments",
  "attachment_type",
  "attachment_too_large",
  "attachment_invalid",
  "upload_not_found",
  "too_many_uploads",
  "not_found",
]);

/** PUT con progreso. Por XMLHttpRequest: `fetch` no informa del avance de una subida. */
function putWithProgress(url: string, file: File, onProgress: (pct: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) onProgress(Math.round((ev.loaded / ev.total) * 100));
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error("upload_failed")));
    xhr.onerror = () => reject(new Error("upload_failed"));
    xhr.ontimeout = () => reject(new Error("upload_failed"));
    xhr.send(file);
  });
}

export function MediaAttach({
  threadId,
  channel,
  windowOpen,
  canSend,
  mode,
  patientName,
  caption,
  className,
  onSent,
}: {
  threadId: string;
  channel: string;
  /** Ventana de 24 h de WhatsApp abierta (fuera de ella Meta solo deja plantillas). */
  windowOpen: boolean;
  /** Permiso `inbox.send`: el mismo de mandar texto. */
  canSend: boolean;
  mode: "reply" | "internal";
  patientName?: string | null;
  /** Lo que haya escrito en la caja: se propone como pie del archivo. */
  caption: string;
  /** Clase del botón del clip (la de los íconos de la caja de escribir). */
  className?: string;
  /** El mensaje ya guardado en el hilo. `usedCaption`: el texto de la caja salió como pie. */
  onSent: (message: unknown, info: { usedCaption: boolean; sendError: string | null }) => void;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const pieRef = useRef<HTMLTextAreaElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [pie, setPie] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [pct, setPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const apagado = motivoClipApagado({ canal: channel, ventanaAbierta: windowOpen, puedeEnviar: canSend, modo: mode });
  const busy = phase !== "idle";

  const clase: ClasificacionEnvio | null = useMemo(
    () => (file ? clasificarParaEnvio({ nombre: file.name, bytes: file.size }) : null),
    [file],
  );
  const previewUrl = useMemo(
    () => (file && clase?.ok && (clase.tipo === "image" || clase.tipo === "video") ? URL.createObjectURL(file) : null),
    [file, clase],
  );
  useEffect(() => {
    if (!previewUrl) return;
    return () => URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  const pick = useCallback(
    (next: File | null | undefined) => {
      if (!next) return;
      setFile(next);
      setPie(caption.slice(0, LIMITE_PIE_CARACTERES));
      setError(null);
      setPhase("idle");
      setPct(0);
    },
    [caption],
  );
  const close = useCallback(() => {
    setFile(null);
    setError(null);
    if (inputRef.current) inputRef.current.value = "";
  }, []);

  // Si se cambia de conversación con la vista previa abierta, se cierra: el
  // archivo era para la otra persona.
  useEffect(() => {
    setFile(null);
    setError(null);
  }, [threadId]);

  // Pegar una imagen (captura de pantalla) estando en la caja de escribir.
  useEffect(() => {
    if (apagado) return;
    const onPaste = (e: ClipboardEvent) => {
      const pegado = e.clipboardData?.files?.[0];
      if (!pegado || !(e.target instanceof HTMLTextAreaElement)) return;
      e.preventDefault();
      pick(pegado);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [apagado, pick]);

  // Arrastrar un archivo sobre la conversación.
  useEffect(() => {
    if (apagado) return;
    const traeArchivos = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    let dentro = 0;
    const onEnter = (e: DragEvent) => {
      if (!traeArchivos(e)) return;
      dentro += 1;
      setDragging(true);
    };
    const onOver = (e: DragEvent) => {
      if (traeArchivos(e)) e.preventDefault();
    };
    const onLeave = (e: DragEvent) => {
      if (!traeArchivos(e)) return;
      dentro = Math.max(0, dentro - 1);
      if (dentro === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!traeArchivos(e)) return;
      e.preventDefault();
      dentro = 0;
      setDragging(false);
      pick(e.dataTransfer?.files?.[0]);
    };
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
      setDragging(false);
    };
  }, [apagado, pick]);

  /** El error del servidor, en palabras. 402 (sin espacio) y 403 (sin permiso) ya traen su frase. */
  const frase = useCallback(
    (data: { error?: unknown; detalle?: unknown; maxBytes?: unknown }): string => {
      const code = typeof data.error === "string" ? data.error : "";
      if (code === "attachment_invalid" && typeof data.detalle === "string") {
        return t("inbox.media.attachErr.attachment_invalid", { detalle: data.detalle });
      }
      if (code === "attachment_too_large" && typeof data.maxBytes === "number") {
        return t("inbox.media.attachErr.attachment_too_large", { max: megas(data.maxBytes) });
      }
      if (ATTACH_ERRORS.has(code)) return t(`inbox.media.attachErr.${code}`, { max: "", detalle: "" });
      return code && /\s/.test(code) ? code : t("inbox.media.attachErr.generic");
    },
    [t],
  );

  const send = useCallback(async () => {
    if (!file || !clase?.ok || busy) return;
    const texto = clase.tipo === "audio" ? "" : pie.trim();
    setError(null);
    try {
      setPhase("signing");
      const firma = await fetch(`/api/inbox/threads/${threadId}/attachments/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: file.name, size: file.size }),
      });
      const firmado = await firma.json().catch(() => ({}));
      if (!firma.ok) throw new Error(frase(firmado));

      setPhase("uploading");
      setPct(0);
      await putWithProgress(firmado.signedUrl as string, file, setPct).catch(() => {
        throw new Error(t("inbox.media.attachErr.upload_failed"));
      });

      setPhase("sending");
      const res = await fetch(`/api/inbox/threads/${threadId}/attachments/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: firmado.path, name: file.name, caption: texto || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(frase(data));

      const sendError = typeof data.sendError === "string" ? data.sendError : null;
      onSent(data.message, { usedCaption: texto.length > 0 && texto === caption.trim(), sendError });
      if (sendError) toast(t("inbox.media.attachSentButFailed", { error: sendError }), { icon: "⚠️" });
      else toast.success(t("inbox.media.attachSent"));
      close();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t("inbox.media.attachErr.generic"));
    } finally {
      setPhase("idle");
    }
  }, [file, clase, busy, pie, threadId, frase, t, onSent, caption, close]);

  const motivo = apagado ? t(`inbox.media.attachOff.${apagado}`) : null;
  const rechazo =
    clase && clase.ok === false
      ? clase.motivo === "tamano" && clase.tipo && clase.maxBytes
        ? t("inbox.media.attachRej.tamano", {
            size: formatBytes(file?.size ?? 0),
            tipo: t(`inbox.media.attachKind.${clase.tipo}`),
            max: megas(clase.maxBytes),
          })
        : t(`inbox.media.attachRej.${clase.motivo}`)
      : null;

  return (
    <>
      <button
        type="button"
        className={className}
        onClick={() => inputRef.current?.click()}
        disabled={!!apagado}
        title={motivo ?? t("inbox.media.attach")}
        aria-label={motivo ? `${t("inbox.media.attach")}: ${motivo}` : t("inbox.media.attach")}
      >
        <Paperclip size={16} strokeWidth={2} aria-hidden />
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT_ENVIO}
        className={css.hiddenInput}
        tabIndex={-1}
        aria-hidden
        onChange={(e) => pick(e.target.files?.[0])}
      />

      {dragging && !file && typeof document !== "undefined" &&
        createPortal(
          <div className={css.dropHint} aria-hidden>
            <div>
              <UploadCloud size={30} strokeWidth={1.6} />
              <span>{t("inbox.media.attachDrop")}</span>
            </div>
          </div>,
          document.body,
        )}

      {file && (
        <Dialog open onOpenChange={(o) => !o && !busy && close()}>
          <DialogContent
            className="max-w-[460px]"
            // Al abrir, el cursor va al texto que acompaña al archivo (si lo lleva), no a «Elegir otro».
            onOpenAutoFocus={(e) => {
              if (!pieRef.current) return;
              e.preventDefault();
              pieRef.current.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle className="mb-1">{t("inbox.media.attachTitle")}</DialogTitle>
              {patientName && <p className="text-xs text-muted-foreground mb-3">{t("inbox.media.attachTo", { name: patientName })}</p>}
            </DialogHeader>

            <div className={`${css.body} flex-1 overflow-y-auto min-h-0`}>
              {/* Vista previa: la foto o el video tal cual; lo demás, su tarjeta. */}
              {previewUrl && clase?.ok && clase.tipo === "image" ? (
                // eslint-disable-next-line @next/next/no-img-element -- es el archivo local que se va a mandar
                <img src={previewUrl} alt={file.name} className={css.previewImg} />
              ) : previewUrl && clase?.ok && clase.tipo === "video" ? (
                <video src={previewUrl} className={css.previewImg} controls muted playsInline />
              ) : null}
              <div className={css.fileCard}>
                <span className={css.fileIcon} aria-hidden>
                  {clase?.ok && clase.tipo === "audio" ? <Music size={18} /> : clase?.ok && clase.tipo === "video" ? <Video size={18} /> : <FileText size={18} />}
                </span>
                <span className={css.fileInfo}>
                  <b title={file.name}>{file.name}</b>
                  <small>{formatBytes(file.size)}</small>
                </span>
                <button type="button" className={css.linkBtn} onClick={() => inputRef.current?.click()} disabled={busy}>
                  {t("inbox.media.attachChange")}
                </button>
              </div>

              {rechazo ? (
                <div className={css.alert} role="alert">
                  <b>{rechazo}</b>
                  {clase && clase.ok === false && clase.motivo === "tipo" && <span>{t("inbox.media.attachRej.tipoHint")}</span>}
                </div>
              ) : clase?.ok && clase.tipo === "audio" ? (
                <p className={css.hint}>{t("inbox.media.attachNoCaptionAudio")}</p>
              ) : (
                <div className={css.field}>
                  <label className={css.label} htmlFor="attach-pie">{t("inbox.media.attachCaption")}</label>
                  <textarea
                    id="attach-pie"
                    ref={pieRef}
                    className={css.textarea}
                    rows={2}
                    maxLength={LIMITE_PIE_CARACTERES}
                    value={pie}
                    onChange={(e) => setPie(e.target.value)}
                    placeholder={t("inbox.media.attachCaptionPh")}
                    disabled={busy}
                  />
                </div>
              )}

              {busy && (
                <div className={css.progress} role="status">
                  <span>
                    {phase === "uploading"
                      ? t("inbox.media.attachUploading", { pct })
                      : phase === "sending"
                      ? t("inbox.media.attachSending")
                      : t("inbox.media.attachSigning")}
                  </span>
                  <div className={css.bar}>
                    <div style={{ width: `${phase === "uploading" ? pct : phase === "sending" ? 100 : 4}%` }} />
                  </div>
                </div>
              )}
              {error && <p className={css.alert} role="alert">{error}</p>}
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={close} disabled={busy}>{t("common.cancel")}</Button>
              {/* Unión (ws1-t9): mandar es verde en todo Mensajes, igual que el botón de la cápsula. */}
              <Button className={css.sendBtn} onClick={() => void send()} disabled={!clase?.ok || busy}>
                {busy ? t("inbox.client.sending") : t("common.send")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
