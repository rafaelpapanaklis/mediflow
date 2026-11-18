"use client";

// El visor de archivos del Inbox: la foto en grande, el PDF y el video se
// abren ENCIMA del panel, sin salir de la conversación ni abrir otra pestaña.
//
//   · Foto: a pantalla completa, flechas (y ← →, o deslizar en el celular)
//     entre las fotos del hilo, clic para verla a tamaño real.
//   · PDF: el visor del propio navegador dentro de un iframe, servido por el
//     proxy (mismo origen). Sin librería nueva: react-pdf ya está en el repo,
//     pero baja su worker de un CDN y pinta página por página; el visor nativo
//     trae búsqueda, zoom e impresión gratis. Donde el navegador no pinta PDF
//     dentro de una página (Chrome de Android), se dice y se ofrece abrirlo o
//     descargarlo.
//   · Video: el reproductor del navegador, que empieza al abrir.
//
// Antes de pintar un PDF se le pregunta al proxy si el archivo sigue en Meta:
// así un archivo caducado sale como aviso y no como un recuadro en blanco.
//
// Se monta con un portal en <body>: por eso sus colores NO usan los --ib-* del
// Inbox (allí no existen) sino los suyos, declarados en su .module.css.

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Download, ExternalLink, FileText, FolderPlus, Loader2, X, ZoomIn, ZoomOut } from "lucide-react";
import { useT } from "@/i18n/i18n-provider";
import { probeMedia, type MediaFailure, type ViewerMode } from "./media-items";
import { MediaNotice } from "./media-notice";
import { openSaveDialog } from "./media-saved-store";
import css from "./media-viewer.module.css";

export type ViewerItem = {
  /** Estable por archivo: `${messageId}:${index}`. */
  key: string;
  mode: ViewerMode;
  /** URL para pintarlo. `attempt` cambia al reintentar para saltarse el fallo que el navegador ya guardó. */
  src: (attempt: number) => string;
  downloadHref: string;
  /** URL de `?probe=1`. null = no viene del proxy (una URL de fuera): no hay a quién preguntar. */
  probeHref: string | null;
  name: string | null;
  /** La ficha acepta este archivo: se ofrece «Guardar en expediente» (lo abre la burbuja dueña del adjunto). */
  canSave?: boolean;
};

type Phase = "loading" | "ready" | MediaFailure;

/** true si el navegador pinta PDF dentro de una página. Chrome de Android dice false. */
function pdfInlineSupported(): boolean {
  if (typeof navigator === "undefined") return true;
  const flag = (navigator as Navigator & { pdfViewerEnabled?: boolean }).pdfViewerEnabled;
  return flag !== false;
}

export function MediaViewer({
  items,
  startIndex,
  onClose,
}: {
  items: ViewerItem[];
  startIndex: number;
  onClose: () => void;
}) {
  const t = useT();
  const [index, setIndex] = useState(() => Math.min(Math.max(startIndex, 0), Math.max(items.length - 1, 0)));
  const [phase, setPhase] = useState<Phase>("loading");
  const [attempt, setAttempt] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const [canZoom, setCanZoom] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const touchX = useRef<number | null>(null);

  const item = items[index];
  const many = items.length > 1;

  // Cada archivo (y cada reintento) arranca cargando y sin zoom. Se reinicia
  // AQUÍ, en el mismo cambio de estado que monta el archivo nuevo, y no en un
  // efecto: una foto que ya está en la caché del navegador dispara su `load`
  // antes de que corran los efectos, y un reinicio tardío la dejaría oculta
  // detrás de un «Cargando…» eterno.
  const restart = useCallback(() => {
    setPhase("loading");
    setZoomed(false);
    setCanZoom(false);
  }, []);
  const go = useCallback(
    (delta: number) => {
      const next = index + delta;
      if (next < 0 || next >= items.length) return;
      setIndex(next);
      restart();
    },
    [index, items.length, restart],
  );
  const retry = useCallback(() => {
    setAttempt((n) => n + 1);
    restart();
  }, [restart]);

  // El PDF se pregunta ANTES de pintarse; foto y video se pintan y, si fallan,
  // se pregunta por qué (ver onMediaError).
  useEffect(() => {
    if (!item || item.mode !== "pdf") return;
    const ctrl = new AbortController();
    void (async () => {
      const failure = item.probeHref ? (await probeMedia(item.probeHref, { signal: ctrl.signal })).failure : null;
      if (ctrl.signal.aborted) return;
      setPhase(failure ?? "ready");
    })();
    return () => ctrl.abort();
  }, [item, attempt]);

  const onMediaError = useCallback(async () => {
    if (!item) return;
    if (!item.probeHref) {
      setPhase("error");
      return;
    }
    const result = await probeMedia(item.probeHref);
    // El archivo existe pero no se pudo pintar: fallo de red o formato raro.
    setPhase(result.failure ?? "error");
  }, [item]);

  // Teclado. En captura y cortando la propagación: mientras el visor está
  // abierto, los atajos del Inbox (la «C» de Componer) no deben dispararse
  // debajo. Tab se queda dentro del visor.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (!typing && e.key === "ArrowLeft") go(-1);
      if (!typing && e.key === "ArrowRight") go(1);
      if (e.key === "Tab") {
        const focusables = rootRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], iframe, video, [tabindex]:not([tabindex="-1"])',
        );
        if (!focusables || focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && (active === first || !rootRef.current?.contains(active))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [go, onClose]);

  // Al abrir: el foco entra al visor y la página de atrás no se desplaza. Al
  // cerrar, el foco vuelve a la miniatura que lo abrió.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, []);

  if (!item || typeof document === "undefined") return null;

  const src = item.src(attempt);
  const failed = phase !== "loading" && phase !== "ready";
  const noInlinePdf = item.mode === "pdf" && phase === "ready" && !pdfInlineSupported();
  const title = item.name ?? t(`inbox.media.${item.mode === "pdf" ? "typePdf" : item.mode === "video" ? "video" : "photo"}`);

  return createPortal(
    <div
      ref={rootRef}
      className={css.root}
      role="dialog"
      aria-modal="true"
      aria-label={t("inbox.media.viewerLabel")}
      // El portal sigue siendo hijo de la burbuja para React: sin esto un clic
      // aquí dentro subiría hasta la conversación.
      onClick={(e) => e.stopPropagation()}
    >
      <header className={css.bar}>
        <div className={css.barTitle}>
          <span className={css.name}>{title}</span>
          {many && (
            <span className={css.counter} aria-live="polite">
              {t("inbox.media.counter", { current: index + 1, total: items.length })}
            </span>
          )}
        </div>
        <div className={css.barActions}>
          {item.mode === "image" && canZoom && phase === "ready" && (
            <button
              type="button"
              className={css.iconBtn}
              onClick={() => setZoomed((z) => !z)}
              aria-label={t(zoomed ? "inbox.media.zoomOut" : "inbox.media.zoomIn")}
              title={t(zoomed ? "inbox.media.zoomOut" : "inbox.media.zoomIn")}
            >
              {zoomed ? <ZoomOut size={19} aria-hidden /> : <ZoomIn size={19} aria-hidden />}
            </button>
          )}
          {item.mode === "pdf" && !failed && (
            <a
              className={css.iconBtn}
              href={src}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t("inbox.media.openNewTab")}
              title={t("inbox.media.openNewTab")}
            >
              <ExternalLink size={18} aria-hidden />
            </a>
          )}
          {item.canSave && !failed && (
            <button
              type="button"
              className={css.textBtn}
              // Unión (ws1-t9): en celular la palabra se esconde y queda solo el
              // ícono; sin esto el botón se quedaba sin nombre para el lector de
              // pantalla (y sin ayuda al dejar el dedo).
              aria-label={t("inbox.media.save")}
              title={t("inbox.media.save")}
              onClick={() => {
                // El diálogo de guardar es del panel (por debajo del visor): se
                // cierra el visor y lo abre la burbuja dueña de este adjunto.
                const key = item.key;
                onClose();
                setTimeout(() => openSaveDialog(key), 0);
              }}
            >
              <FolderPlus size={17} aria-hidden />
              <span>{t("inbox.media.save")}</span>
            </button>
          )}
          {phase !== "expired" && phase !== "unavailable" && phase !== "disconnected" && (
            <a className={css.textBtn} href={item.downloadHref} download={item.name ?? ""} aria-label={t("inbox.media.download")} title={t("inbox.media.download")}>
              <Download size={17} aria-hidden />
              <span>{t("inbox.media.download")}</span>
            </a>
          )}
          <button
            ref={closeRef}
            type="button"
            className={css.iconBtn}
            onClick={onClose}
            aria-label={t("inbox.media.close")}
            title={t("inbox.media.close")}
          >
            <X size={21} aria-hidden />
          </button>
        </div>
      </header>

      <div
        className={`${css.stage} ${zoomed ? css.stageZoomed : ""}`}
        // Clic en el fondo (no en el archivo) cierra.
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
        onTouchStart={(e) => {
          touchX.current = e.touches.length === 1 ? e.touches[0].clientX : null;
        }}
        onTouchEnd={(e) => {
          const start = touchX.current;
          touchX.current = null;
          if (start === null || zoomed || item.mode !== "image") return;
          const dx = e.changedTouches[0].clientX - start;
          if (Math.abs(dx) > 60) go(dx < 0 ? 1 : -1);
        }}
      >
        {phase === "loading" && (
          <div className={css.loading} role="status">
            <Loader2 size={26} className={css.spin} aria-hidden />
            <span>{t("inbox.media.loading")}</span>
          </div>
        )}

        {failed && (
          <div className={css.noticeWrap}>
            <MediaNotice failure={phase as MediaFailure} onRetry={retry} tone="dark" />
          </div>
        )}

        {!failed && item.mode === "image" && (
          // eslint-disable-next-line @next/next/no-img-element -- viene del proxy (o de una URL ya guardada), no de un dominio de next/image
          <img
            key={`${item.key}:${attempt}`}
            src={src}
            alt={item.name ?? t("inbox.media.photoAlt")}
            className={`${css.image} ${phase === "ready" ? css.shown : ""}`}
            draggable={false}
            onLoad={(e) => {
              const img = e.currentTarget;
              setCanZoom(img.naturalWidth > img.clientWidth * 1.15 || img.naturalHeight > img.clientHeight * 1.15);
              setPhase("ready");
            }}
            onError={() => void onMediaError()}
            onClick={() => canZoom && setZoomed((z) => !z)}
            style={canZoom ? { cursor: zoomed ? "zoom-out" : "zoom-in" } : undefined}
          />
        )}

        {!failed && item.mode === "video" && (
          <video
            key={`${item.key}:${attempt}`}
            src={src}
            className={`${css.video} ${phase === "ready" ? css.shown : ""}`}
            controls
            autoPlay
            playsInline
            onLoadedData={() => setPhase("ready")}
            onError={() => void onMediaError()}
          />
        )}

        {item.mode === "pdf" && phase === "ready" && !noInlinePdf && (
          <iframe key={`${item.key}:${attempt}`} src={src} title={title} className={css.pdf} />
        )}

        {noInlinePdf && (
          <div className={css.pdfFallback}>
            <FileText size={34} aria-hidden />
            <b>{title}</b>
            <span>{t("inbox.media.noInlinePdfHint")}</span>
            <div className={css.pdfFallbackActions}>
              <a className={css.solidBtn} href={src} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={16} aria-hidden />
                {t("inbox.media.openPdf")}
              </a>
              <a className={css.ghostBtn} href={item.downloadHref} download={item.name ?? ""}>
                <Download size={16} aria-hidden />
                {t("inbox.media.download")}
              </a>
            </div>
          </div>
        )}

        {many && (
          <>
            <button
              type="button"
              className={`${css.nav} ${css.navPrev}`}
              onClick={() => go(-1)}
              disabled={index === 0}
              aria-label={t("inbox.media.previous")}
            >
              <ChevronLeft size={26} aria-hidden />
            </button>
            <button
              type="button"
              className={`${css.nav} ${css.navNext}`}
              onClick={() => go(1)}
              disabled={index === items.length - 1}
              aria-label={t("inbox.media.next")}
            >
              <ChevronRight size={26} aria-hidden />
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
