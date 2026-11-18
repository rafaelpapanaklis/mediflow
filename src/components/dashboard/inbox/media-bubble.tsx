"use client";

// Lo que llegó (o salió) por WhatsApp que no es texto: la foto de la muela, la
// nota de voz, el PDF del laboratorio. Se pinta DENTRO de la burbuja, encima
// del cuerpo, que queda debajo como pie de foto. El marco de la burbuja
// (colita, hora, palomitas) no es de este archivo: aquí solo va el contenido.
//
//   · Foto / calcomanía → miniatura; al tocarla se abre en grande (media-viewer),
//     con flechas entre las fotos de la conversación.
//   · PDF              → tarjeta con «Abrir» (visor dentro del panel) y descargar.
//   · Audio            → reproductor propio: play, barra y tiempo.
//   · Video            → recuadro con play; se reproduce en el visor.
//   · Otros documentos → tarjeta con nombre, tipo, peso y «Descargar».
//   · Sin contenido    → «Este mensaje no se puede ver aquí» (el motivo va en el texto).
//
// Nada pesado se descarga de Meta hasta que alguien lo pide: las fotos van con
// loading="lazy" y el audio y el video no bajan un byte antes del play. Lo
// único que se pregunta solo, y solo cuando la tarjeta entra en pantalla, es
// si el archivo SIGUE en Meta y cuánto pesa (?probe=1: una consulta, cero
// descarga), para poder decir «WhatsApp ya no guarda este archivo» ANTES de
// que alguien pulse un botón que no va a funcionar.
//
// El binario nunca sale de Meta hacia Supabase: se lee a través del proxy
// /api/whatsapp/media/{messageId}?i=N, que es el que lleva el token de la
// clínica (el navegador jamás lo ve) y el que sabe decir "410: caducó".

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import {
  CircleHelp,
  Download,
  ExternalLink,
  FileArchive,
  FileAudio,
  FileBox,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType,
  FileVideo,
  Pause,
  Play,
  Presentation,
} from "lucide-react";
import { useT } from "@/i18n/i18n-provider";
import {
  FLAVOR_LABEL_KEY,
  bubbleLayoutOf,
  fileFlavor,
  formatBytes,
  formatDuration,
  mediaSrc,
  normalizeAttachments,
  probeMedia,
  viewerModeOf,
  type FileFlavor,
  type MediaFailure,
  type MediaItem,
  type ProbeResult,
} from "./media-items";
import { claseDeAdjunto, destinosPara } from "@/lib/inbox/guardar-en-expediente";
import { MediaNotice } from "./media-notice";
import { SaveToRecord } from "./media-save";
import { markGone } from "./media-saved-store";
import { MediaViewer, type ViewerItem } from "./media-viewer";
import css from "./media-bubble.module.css";

// ── Las fotos de la conversación abierta, para las flechas del visor ────────
// Cada miniatura se apunta aquí mientras está montada. Solo hay un hilo abierto
// a la vez, así que «todas las apuntadas» son las fotos de ESE hilo; el orden
// es el de la pantalla (no el de montaje), que es el de la conversación.
type GalleryEntry = { el: HTMLElement; item: () => ViewerItem };
const gallery = new Set<GalleryEntry>();

function galleryInOrder(): ViewerItem[] {
  return [...gallery]
    .filter((e) => e.el.isConnected)
    .sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
    .map((e) => e.item());
}

// ── «¿Sigue ahí?» una sola vez por archivo y sesión ─────────────────────────
const probeCache = new Map<string, Promise<ProbeResult>>();

function probeOnce(href: string, fresh = false): Promise<ProbeResult> {
  if (fresh) probeCache.delete(href);
  let pending = probeCache.get(href);
  if (!pending) {
    pending = probeMedia(href).then((result) => {
      // Un fallo de red no se queda guardado: la próxima vez se vuelve a preguntar.
      if (result.failure === "error") probeCache.delete(href);
      return result;
    });
    probeCache.set(href, pending);
  }
  return pending;
}

/** Pregunta por el archivo cuando la pieza entra en pantalla. null = todavía no se sabe. */
function useProbeWhenVisible(href: string | null): [ProbeResult | null, RefObject<HTMLDivElement | null>, () => void] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [result, setResult] = useState<ProbeResult | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!href || !el) return;
    let alive = true;
    const ask = () => {
      void probeOnce(href, round > 0).then((r) => {
        if (alive) setResult(r);
      });
    };
    if (typeof IntersectionObserver === "undefined") {
      ask();
      return () => {
        alive = false;
      };
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          ask();
        }
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [href, round]);

  const again = useCallback(() => {
    setResult(null);
    setRound((n) => n + 1);
  }, []);
  return [result, ref, again];
}

// Un solo audio sonando a la vez: al dar play a otro, el anterior se pausa.
let playing: HTMLAudioElement | null = null;

const FLAVOR_ICON: Record<FileFlavor, typeof FileText> = {
  pdf: FileText,
  image: FileImage,
  audio: FileAudio,
  video: FileVideo,
  word: FileType,
  sheet: FileSpreadsheet,
  slides: Presentation,
  zip: FileArchive,
  model3d: FileBox,
  text: FileText,
  file: FileText,
};

export function MediaBubble({ messageId, attachments }: { messageId: string; attachments: unknown }) {
  const items = useMemo(() => normalizeAttachments(attachments), [attachments]);
  if (!items) return null;
  return (
    // data-media-layout: para que el marco de la burbuja pueda ajustarse a lo
    // que lleva dentro (p. ej. menos relleno alrededor de una foto).
    <div className={css.stack} data-media-layout={bubbleLayoutOf(attachments)}>
      {items.map((item) => (
        <MediaPiece key={item.index} messageId={messageId} item={item} />
      ))}
    </div>
  );
}

function MediaPiece({ messageId, item }: { messageId: string; item: MediaItem }) {
  const t = useT();

  if (item.via === "unsupported") {
    return (
      <div className={css.unsupported}>
        <CircleHelp size={16} strokeWidth={1.9} aria-hidden />
        <span>{t("inbox.media.unsupportedTitle")}</span>
      </div>
    );
  }

  if (item.via === "record") {
    // Solo quedó el registro de lo que salió: nombre y peso, sin a dónde ir.
    return <DocCard flavor={fileFlavor(item.name, item.mime)} name={item.name} size={item.size} />;
  }

  if (item.via === "url") {
    const name = item.name ?? item.url.split("?")[0].split("/").pop() ?? null;
    if (viewerModeOf(item) === "image") {
      return (
        <PhotoPiece
          viewerItem={{
            key: `${messageId}:${item.index}`,
            mode: "image",
            src: () => item.url,
            downloadHref: item.url,
            probeHref: null,
            name,
          }}
        />
      );
    }
    return (
      <DocCard
        flavor={fileFlavor(name, item.mime)}
        name={name ?? t("inbox.media.typeFile")}
        size={item.size}
        action={
          <a className={css.docBtn} href={item.url} target="_blank" rel="noopener noreferrer">
            {t("inbox.media.open")}
            <ExternalLink size={13} strokeWidth={2} aria-hidden />
          </a>
        }
      />
    );
  }

  // Se sirve por el proxy: lo de Meta (lo mandó el paciente) y nuestra copia (lo mandó la clínica).
  const guardable = destinosPara(claseDeAdjunto(item)).length > 0;
  const viewerItem = (mode: ViewerItem["mode"]): ViewerItem => ({
    key: `${messageId}:${item.index}`,
    mode,
    src: (attempt) => mediaSrc(messageId, item.index, { attempt }),
    downloadHref: mediaSrc(messageId, item.index, { download: true }),
    probeHref: mediaSrc(messageId, item.index, { probe: true }),
    name: item.filename,
    canSave: guardable,
  });
  const mode = viewerModeOf(item);

  if (item.kind === "audio") {
    return (
      <AudioPiece
        src={(attempt) => mediaSrc(messageId, item.index, { attempt })}
        probeHref={mediaSrc(messageId, item.index, { probe: true })}
        label={t(item.voice ? "inbox.media.voiceNote" : "inbox.media.audio")}
      />
    );
  }
  const pieza =
    mode === "image" ? (
      <PhotoPiece viewerItem={viewerItem("image")} sticker={item.kind === "sticker"} />
    ) : mode === "video" ? (
      <VideoPiece viewerItem={viewerItem("video")} />
    ) : (
      <MetaDocPiece messageId={messageId} item={item} viewerItem={mode === "pdf" ? viewerItem("pdf") : null} />
    );
  return (
    <>
      {pieza}
      {/* «Guardar en expediente» (o dónde quedó). No pinta nada si la ficha no acepta ese tipo. */}
      <SaveToRecord
        messageId={messageId}
        index={item.index}
        kind={item.kind}
        filename={item.filename}
        mime={item.mime}
        saved={item.saved}
      />
    </>
  );
}

// ── Foto ────────────────────────────────────────────────────────────────────
function PhotoPiece({ viewerItem, sticker = false }: { viewerItem: ViewerItem; sticker?: boolean }) {
  const t = useT();
  const ref = useRef<HTMLButtonElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [ratio, setRatio] = useState<number | null>(null);
  const [failure, setFailure] = useState<MediaFailure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState<{ items: ViewerItem[]; index: number } | null>(null);

  // Se apunta en la galería del hilo mientras se pueda ver. El objeto
  // `viewerItem` se rehace en cada pintado: se guarda el último en una ref y la
  // galería lo lee al abrir, en vez de darse de baja y de alta cada vez.
  const latest = useRef(viewerItem);
  useEffect(() => {
    latest.current = viewerItem;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || failure) return;
    const entry: GalleryEntry = { el, item: () => latest.current };
    gallery.add(entry);
    return () => {
      gallery.delete(entry);
    };
  }, [failure]);

  const probeHref = viewerItem.probeHref;
  const viewerKey = viewerItem.key;
  const onError = useCallback(async () => {
    if (!probeHref) {
      setFailure("error");
      return;
    }
    // La miniatura falló: se pregunta por qué, para no llamar «caducó» a un
    // corte de red ni ofrecer «reintentar» sobre algo que ya no existe.
    const result = await probeOnce(probeHref, true);
    setFailure(result.failure ?? "error");
    // Lo que no tiene arreglo (caducó, desconectado) no se ofrece para guardar.
    if (result.failure && result.failure !== "error") markGone(viewerKey);
  }, [probeHref, viewerKey]);
  const onLoaded = useCallback(
    (img: HTMLImageElement) => {
      if (!sticker && img.naturalWidth > 0 && img.naturalHeight > 0) setRatio(img.naturalWidth / img.naturalHeight);
      setLoaded(true);
    },
    [sticker],
  );

  // Una foto que el navegador ya tenía (caché, o página servida ya pintada)
  // termina de cargar ANTES de que React escuche su `load`: sin esta
  // comprobación al montar se quedaba invisible detrás del «cargando».
  const imgRef = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const img = imgRef.current;
    if (!img || !img.complete) return;
    if (img.naturalWidth > 0) onLoaded(img);
    else if (img.currentSrc) void onError();
  }, [attempt, onLoaded, onError]);

  if (failure) {
    return (
      <MediaNotice
        failure={failure}
        onRetry={() => {
          setFailure(null);
          setLoaded(false);
          setAttempt((n) => n + 1);
        }}
      />
    );
  }

  return (
    <>
      <button
        ref={ref}
        type="button"
        className={`${css.photo} ${sticker ? css.sticker : ""}`}
        data-loaded={loaded}
        // Mientras carga se reserva un 4:3; después, la proporción real acotada
        // (ni una tira altísima ni una rendija): la foto entera está a un clic.
        style={ratio ? { aspectRatio: String(Math.min(Math.max(ratio, 0.8), 1.9)) } : undefined}
        onClick={() => {
          const items = galleryInOrder();
          const index = items.findIndex((it) => it.key === viewerItem.key);
          setOpen(index >= 0 ? { items, index } : { items: [viewerItem], index: 0 });
        }}
        aria-label={t("inbox.media.openPhoto")}
        title={t("inbox.media.openPhoto")}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- viene del proxy, no de un dominio de next/image */}
        <img
          key={attempt}
          ref={imgRef}
          src={viewerItem.src(attempt)}
          alt={t(sticker ? "inbox.media.stickerAlt" : "inbox.media.photoAlt")}
          loading="lazy"
          draggable={false}
          onLoad={(e) => onLoaded(e.currentTarget)}
          onError={() => void onError()}
        />
      </button>
      {open && <MediaViewer items={open.items} startIndex={open.index} onClose={() => setOpen(null)} />}
    </>
  );
}

// ── Video ───────────────────────────────────────────────────────────────────
function VideoPiece({ viewerItem }: { viewerItem: ViewerItem }) {
  const t = useT();
  const [probe, ref, again] = useProbeWhenVisible(viewerItem.probeHref);
  const [open, setOpen] = useState(false);

  if (probe?.failure) {
    return (
      <div ref={ref} className={css.pieceWrap}>
        <MediaNotice failure={probe.failure} onRetry={again} />
      </div>
    );
  }
  return (
    <div ref={ref} className={css.pieceWrap}>
      <button type="button" className={css.videoTile} onClick={() => setOpen(true)} aria-label={t("inbox.media.openVideo")}>
        <span className={css.videoPlay} aria-hidden>
          <Play size={20} fill="currentColor" strokeWidth={0} />
        </span>
        <span className={css.videoLabel}>
          {t("inbox.media.video")}
          {probe?.size ? ` · ${formatBytes(probe.size)}` : ""}
        </span>
      </button>
      {open && <MediaViewer items={[viewerItem]} startIndex={0} onClose={() => setOpen(false)} />}
    </div>
  );
}

// ── Audio ───────────────────────────────────────────────────────────────────
function AudioPiece({
  src,
  probeHref,
  label,
}: {
  src: (attempt: number) => string;
  probeHref: string;
  label: string;
}) {
  const t = useT();
  const audioRef = useRef<HTMLAudioElement>(null);
  const [probe, ref, again] = useProbeWhenVisible(probeHref);
  const [isPlaying, setIsPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState<number | null>(null);
  const [failure, setFailure] = useState<MediaFailure | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Si se cierra la conversación con el audio sonando, se calla.
  useEffect(() => {
    return () => {
      // Se lee al desmontar: tras un reintento el elemento <audio> es otro.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const el = audioRef.current;
      if (el && playing === el) playing = null;
      el?.pause();
    };
  }, []);

  const shownFailure = failure ?? probe?.failure ?? null;
  if (shownFailure) {
    return (
      <div ref={ref} className={css.pieceWrap}>
        <MediaNotice
          failure={shownFailure}
          onRetry={() => {
            setFailure(null);
            setAttempt((n) => n + 1);
            again();
          }}
        />
      </div>
    );
  }

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      if (playing && playing !== el) playing.pause();
      playing = el;
      // play() rechaza si el archivo no carga: de eso ya se ocupa onError.
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  };
  const readDuration = (el: HTMLAudioElement) => {
    // Las notas de voz (ogg/opus) dan Infinity hasta que el navegador las recorre.
    if (Number.isFinite(el.duration) && el.duration > 0) setDuration(el.duration);
  };
  const progress = duration ? Math.min(time / duration, 1) : 0;

  return (
    <div ref={ref} className={css.audio}>
      <button
        type="button"
        className={css.play}
        onClick={toggle}
        aria-label={`${t(isPlaying ? "inbox.media.pause" : "inbox.media.play")}: ${label}`}
      >
        {isPlaying ? (
          <Pause size={15} fill="currentColor" strokeWidth={0} aria-hidden />
        ) : (
          <Play size={15} fill="currentColor" strokeWidth={0} aria-hidden className={css.playGlyph} />
        )}
      </button>
      <span className={css.wave} style={{ "--mb-progress": `${(progress * 100).toFixed(2)}%` } as CSSProperties}>
        <span className={css.waveBase} aria-hidden />
        <span className={css.waveFill} aria-hidden />
        <input
          type="range"
          className={css.seek}
          min={0}
          max={duration ?? 0}
          step={0.1}
          value={Math.min(time, duration ?? 0)}
          disabled={!duration}
          aria-label={t("inbox.media.seek")}
          aria-valuetext={formatDuration(time)}
          onChange={(e) => {
            const el = audioRef.current;
            const next = Number(e.target.value);
            if (el && Number.isFinite(next)) {
              el.currentTime = next;
              setTime(next);
            }
          }}
        />
      </span>
      <span className={css.dur}>
        {isPlaying || time > 0 ? formatDuration(time) : duration ? formatDuration(duration) : label}
      </span>
      {/* preload="none": no se baja nada hasta el play. */}
      <audio
        key={attempt}
        ref={audioRef}
        src={src(attempt)}
        preload="none"
        onLoadedMetadata={(e) => readDuration(e.currentTarget)}
        onDurationChange={(e) => readDuration(e.currentTarget)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={(e) => {
          setIsPlaying(false);
          setTime(0);
          e.currentTarget.currentTime = 0;
        }}
        onError={() => {
          setIsPlaying(false);
          void probeOnce(probeHref, true).then((r) => setFailure(r.failure ?? "error"));
        }}
      />
    </div>
  );
}

// ── Documento que vive en Meta ──────────────────────────────────────────────
function MetaDocPiece({
  messageId,
  item,
  viewerItem,
}: {
  messageId: string;
  item: Extract<MediaItem, { via: "meta" }>;
  /** null = no se puede abrir dentro del panel (Word, STL, ZIP…): solo descargar. */
  viewerItem: ViewerItem | null;
}) {
  const t = useT();
  const [probe, ref, again] = useProbeWhenVisible(mediaSrc(messageId, item.index, { probe: true }));
  const [open, setOpen] = useState(false);
  const perdido = !!probe?.failure && probe.failure !== "error";
  useEffect(() => {
    if (perdido) markGone(`${messageId}:${item.index}`);
  }, [perdido, messageId, item.index]);

  if (probe?.failure) {
    return (
      <div ref={ref} className={css.pieceWrap}>
        <MediaNotice failure={probe.failure} onRetry={again} />
      </div>
    );
  }

  // El tipo de verdad lo dice Meta; sirve cuando el archivo llegó sin nombre.
  const flavor = fileFlavor(item.filename, probe?.mime ?? item.mime);
  const name = item.filename ?? t("inbox.media.document");
  const downloadHref = mediaSrc(messageId, item.index, { download: true });

  return (
    <div ref={ref} className={css.pieceWrap}>
      <DocCard
        flavor={flavor}
        name={name}
        size={probe?.size ?? item.size}
        action={
          viewerItem ? (
            <>
              <button type="button" className={css.docBtn} onClick={() => setOpen(true)}>
                {t("inbox.media.open")}
              </button>
              <a
                className={css.docIconBtn}
                href={downloadHref}
                download={item.filename ?? ""}
                aria-label={`${t("inbox.media.download")}: ${name}`}
                title={t("inbox.media.download")}
              >
                <Download size={15} strokeWidth={2} aria-hidden />
              </a>
            </>
          ) : (
            <a className={`${css.docBtn} ${css.docBtnDownload}`} href={downloadHref} download={item.filename ?? ""}>
              <Download size={13} strokeWidth={2.1} aria-hidden />
              <span>{t("inbox.media.download")}</span>
            </a>
          )
        }
      />
      {open && viewerItem && <MediaViewer items={[viewerItem]} startIndex={0} onClose={() => setOpen(false)} />}
    </div>
  );
}

function DocCard({
  flavor,
  name,
  size,
  action,
}: {
  flavor: FileFlavor;
  name: string;
  size: number | null;
  action?: ReactNode;
}) {
  const t = useT();
  const Icon = FLAVOR_ICON[flavor];
  return (
    <div className={css.doc}>
      <span className={css.docIcon} data-flavor={flavor} aria-hidden>
        <Icon size={18} strokeWidth={1.8} />
      </span>
      <span className={css.docInfo}>
        <b title={name}>{name}</b>
        <small>
          {t(`inbox.media.${FLAVOR_LABEL_KEY[flavor]}`)}
          {size ? ` · ${formatBytes(size)}` : ""}
        </small>
      </span>
      {action && <span className={css.docActions}>{action}</span>}
    </div>
  );
}
