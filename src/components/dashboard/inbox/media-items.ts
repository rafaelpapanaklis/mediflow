// La parte SIN React de los adjuntos del Inbox: leer `attachments` (que llega
// como unknown desde la base), decidir qué es cada archivo y cómo se abre, y
// armar las URLs del proxy. Está aparte de media-bubble.tsx para poder probarla
// con `tsx --test` (npm run test:inbox-media).

import { leerMarcaGuardado, type MarcaGuardado } from "@/lib/inbox/guardar-en-expediente";

export const META_KINDS = ["image", "video", "audio", "document", "sticker"] as const;
export type MetaKind = (typeof META_KINDS)[number];

/** Un adjunto ya normalizado. `index` es su posición en el array guardado: es el `?i=` del proxy. */
export type MediaItem =
  /**
   * Se sirve por el proxy: lo que mandó el paciente (vive en Meta, caduca) y lo
   * que mandó la clínica con el clip (`stored`: tiene copia nuestra, no caduca).
   */
  | {
      via: "meta";
      index: number;
      kind: MetaKind;
      filename: string | null;
      mime: string | null;
      voice: boolean;
      size: number | null;
      stored: boolean;
      /** Ya se guardó en el expediente de un paciente: dónde. */
      saved: MarcaGuardado | null;
    }
  /** Lo mandó el panel con una URL propia (Twilio legacy / storage): enlace normal. */
  | { via: "url"; index: number; url: string; name: string | null; mime: string | null; size: number | null }
  /** Solo quedó registro ({name, mime, size}): el PDF de factura que salió por WhatsApp. */
  | { via: "record"; index: number; name: string; mime: string | null; size: number | null }
  /** Llegó, pero WhatsApp no le entregó el contenido al panel (ver describe-incoming.ts). */
  | { via: "unsupported"; index: number; waType: string; code: number | null };

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * Normaliza en la puerta. Si `attachments` no es un array (null, objeto
 * suelto, basura), devuelve null y el hilo sigue pintándose: un adjunto raro
 * no puede tumbar la conversación entera.
 */
export function normalizeAttachments(raw: unknown): MediaItem[] | null {
  if (!Array.isArray(raw)) return null;
  const items: MediaItem[] = [];
  raw.forEach((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
    const a = entry as Record<string, unknown>;
    if (str(a.mediaId) || str(a.storageKey)) {
      const kind: MetaKind = (META_KINDS as readonly string[]).includes(String(a.kind))
        ? (a.kind as MetaKind)
        : "document";
      items.push({
        via: "meta",
        index,
        kind,
        filename: str(a.filename) ?? str(a.name),
        mime: str(a.mime),
        voice: a.voice === true,
        size: num(a.size),
        stored: !!str(a.storageKey),
        saved: leerMarcaGuardado(a.savedTo),
      });
      return;
    }
    if (a.kind === "unsupported") {
      items.push({ via: "unsupported", index, waType: str(a.waType) ?? "unknown", code: num(a.code) });
      return;
    }
    const url = str(a.url);
    if (url) {
      items.push({ via: "url", index, url, name: str(a.name) ?? str(a.filename), mime: str(a.mime), size: num(a.size) });
      return;
    }
    const name = str(a.name) ?? str(a.filename);
    if (name) items.push({ via: "record", index, name, mime: str(a.mime), size: num(a.size) });
  });
  return items.length > 0 ? items : null;
}

/** "245 KB", "1.2 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 83 → "1:23". Para el reproductor de audio. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** De qué clase es un archivo, para su ícono, su etiqueta y para saber si el panel lo puede abrir. */
export type FileFlavor = "pdf" | "image" | "audio" | "video" | "word" | "sheet" | "slides" | "zip" | "model3d" | "text" | "file";

const FLAVOR_BY_EXTENSION: Record<string, FileFlavor> = {
  pdf: "pdf",
  jpg: "image", jpeg: "image", png: "image", webp: "image", gif: "image", heic: "image", bmp: "image",
  mp3: "audio", ogg: "audio", oga: "audio", opus: "audio", m4a: "audio", aac: "audio", amr: "audio", wav: "audio",
  mp4: "video", m4v: "video", mov: "video", "3gp": "video", webm: "video",
  doc: "word", docx: "word", odt: "word", rtf: "word",
  xls: "sheet", xlsx: "sheet", csv: "sheet", ods: "sheet",
  ppt: "slides", pptx: "slides", odp: "slides",
  zip: "zip", rar: "zip", "7z": "zip",
  // Los escáneres intraorales y los laboratorios mandan los modelos así.
  stl: "model3d", ply: "model3d", obj: "model3d",
  txt: "text", json: "text", xml: "text",
};

export function extensionOf(filename: string | null | undefined): string {
  const m = /\.([a-z0-9]{1,8})$/i.exec((filename ?? "").trim());
  return m ? m[1].toLowerCase() : "";
}

/**
 * Primero la extensión del nombre (es lo que la persona reconoce) y, si no
 * dice nada, el MIME. SVG nunca cuenta como imagen: el proxy lo sirve como
 * descarga (abierto como página correría con las cookies del panel).
 */
export function fileFlavor(filename: string | null, mime: string | null): FileFlavor {
  const ext = extensionOf(filename);
  if (ext === "svg") return "file";
  const byExt = FLAVOR_BY_EXTENSION[ext];
  if (byExt) return byExt;
  const m = (mime ?? "").split(";")[0].trim().toLowerCase();
  if (m === "application/pdf") return "pdf";
  if (m.startsWith("image/")) return m.includes("svg") ? "file" : "image";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  if (m.includes("wordprocessingml") || m === "application/msword") return "word";
  if (m.includes("spreadsheetml") || m === "application/vnd.ms-excel" || m === "text/csv") return "sheet";
  if (m.includes("presentationml") || m === "application/vnd.ms-powerpoint") return "slides";
  if (m === "application/zip" || m.includes("compressed")) return "zip";
  if (m === "application/vnd.ms-pki.stl" || m === "model/stl" || m === "application/sla") return "model3d";
  if (m.startsWith("text/")) return "text";
  return "file";
}

/** Clave de i18n (`inbox.media.<clave>`) con el nombre corto del tipo: "PDF", "Word"… */
export const FLAVOR_LABEL_KEY: Record<FileFlavor, string> = {
  pdf: "typePdf",
  image: "typeImage",
  audio: "typeAudio",
  video: "typeVideo",
  word: "typeWord",
  sheet: "typeSheet",
  slides: "typeSlides",
  zip: "typeZip",
  model3d: "type3d",
  text: "typeText",
  file: "typeFile",
};

/** Cómo se abre dentro del panel. null = no se abre: solo se descarga. */
export type ViewerMode = "image" | "pdf" | "video";

/**
 * Qué abre el visor. Un «documento» que en realidad es una foto (la
 * radiografía mandada como archivo para que no pierda calidad) se abre como
 * foto; un Word, un STL o un ZIP no se pueden pintar: se descargan.
 */
export function viewerModeOf(item: MediaItem): ViewerMode | null {
  if (item.via === "meta") {
    if (item.kind === "image" || item.kind === "sticker") return "image";
    if (item.kind === "video") return "video";
    if (item.kind === "audio") return null;
    const flavor = fileFlavor(item.filename, item.mime);
    return flavor === "pdf" || flavor === "image" || flavor === "video" ? flavor : null;
  }
  if (item.via === "url") {
    // Una URL de fuera solo se pinta como imagen (img-src lo permite); un PDF
    // de fuera no entra en un iframe del panel (frame-src), se abre aparte.
    return fileFlavor(item.name ?? item.url.split("?")[0], item.mime) === "image" ? "image" : null;
  }
  return null;
}

/** URL del proxy para un adjunto de Meta. `download` = botón Descargar; `probe` = solo preguntar si sigue ahí. */
export function mediaSrc(messageId: string, index: number, opts?: { download?: boolean; probe?: boolean; attempt?: number }): string {
  const params = new URLSearchParams({ i: String(index) });
  if (opts?.download) params.set("dl", "1");
  if (opts?.probe) params.set("probe", "1");
  // Reintentar: cambia la URL para que el navegador no reuse el fallo que ya tiene.
  if (opts?.attempt) params.set("r", String(opts.attempt));
  return `/api/whatsapp/media/${encodeURIComponent(messageId)}?${params.toString()}`;
}

/** Por qué no se pudo traer un archivo. Cada uno se dice distinto en pantalla. */
export type MediaFailure =
  /** 410: Meta ya lo borró (los guarda ~30 días). No tiene arreglo: hay que pedirlo otra vez. */
  | "expired"
  /** 503: la clínica desconectó WhatsApp; sin token no hay a quién pedírselo. */
  | "disconnected"
  /** 401/403/404: sin permiso, o el mensaje ya no existe. Reintentar no sirve. */
  | "unavailable"
  /** Red caída, 5xx, Meta lento: se ofrece reintentar. */
  | "error";

export function failureFromStatus(status: number): MediaFailure | null {
  if (status >= 200 && status < 300) return null;
  if (status === 410) return "expired";
  if (status === 503) return "disconnected";
  if (status === 401 || status === 403 || status === 404) return "unavailable";
  return "error";
}

/** Lo que contesta el proxy con `?probe=1`: el archivo sigue en Meta, es de este tipo y pesa esto. */
// Objeto plano y no una unión por `ok`: el repo compila con "strict": false y
// ahí TypeScript no estrecha una unión por un booleano.
export type ProbeResult = {
  /** null = el archivo está; si no, por qué no se pudo traer. */
  failure: MediaFailure | null;
  mime: string | null;
  size: number | null;
};

/**
 * Pregunta por un archivo sin descargarlo. Nunca lanza: un fallo de red es un
 * resultado más ("error", que en pantalla ofrece reintentar).
 */
export async function probeMedia(
  href: string,
  opts?: { signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<ProbeResult> {
  try {
    const res = await (opts?.fetchImpl ?? fetch)(href, { credentials: "same-origin", signal: opts?.signal });
    const failure = failureFromStatus(res.status);
    if (failure) return { failure, mime: null, size: null };
    const json = (await res.json().catch(() => null)) as { mime?: unknown; size?: unknown } | null;
    return { failure: null, mime: str(json?.mime), size: num(json?.size) };
  } catch {
    return { failure: "error", mime: null, size: null };
  }
}

/** Las frases con las que el webhook describe un adjunto (describe-incoming.ts). */
const GENERIC_BODIES = [
  "📷 Te mandaron una foto",
  "🎥 Te mandaron un video",
  "🎤 Te mandaron una nota de voz",
  "🎵 Te mandaron un audio",
  "Te mandaron una calcomanía",
] as const;

/** Lo que guarda el clip del Inbox cuando se manda un archivo sin pie (lib/inbox/adjuntos-envio.ts → cuerpoSinPie). */
const SENT_BODIES = ["📷 Foto", "🎥 Video", "🎵 Audio"] as const;

/**
 * El texto que tiene sentido poner DEBAJO de un adjunto que ya se ve.
 *
 * El webhook guarda «📷 Te mandaron una foto — Me la tomaron en octubre»: la
 * primera parte existe para la lista de conversaciones y para cuando no había
 * miniatura. Con la foto a la vista sobra; lo que queda es el pie que escribió
 * el paciente («Me la tomaron en octubre»), o nada.
 *
 * Solo recorta cuando hay un archivo de Meta que de verdad se pinta y el texto
 * empieza EXACTAMENTE por la frase del webhook; cualquier otra cosa (la
 * transcripción de una nota de voz, un mensaje normal) se devuelve intacta.
 */
export function captionForBubble(body: string, attachments: unknown): string {
  const items = normalizeAttachments(attachments);
  const first = items?.find((it) => it.via === "meta");
  if (!first || first.via !== "meta") return body;
  // Lo que mandó la clínica sin pie: el cuerpo es solo la etiqueta del archivo.
  if ((SENT_BODIES as readonly string[]).includes(body)) return "";
  if (first.filename && body === `📄 ${first.filename}`) return "";
  const prefixes: string[] = [...GENERIC_BODIES];
  if (first.kind === "document") prefixes.push(`📄 Te mandaron el archivo ${first.filename ?? "sin nombre"}`);
  for (const prefix of prefixes) {
    if (body === prefix) return "";
    if (body.startsWith(`${prefix} — `)) return body.slice(prefix.length + 3);
  }
  return body;
}

/**
 * Cómo le conviene al marco de la burbuja tratar este mensaje:
 *   "visual"      → foto, calcomanía o video: va de orilla a orilla (menos relleno).
 *   "card"        → documento o audio: una tarjeta dentro del relleno normal.
 *   "unsupported" → no se puede mostrar: burbuja punteada.
 *   "none"        → sin adjuntos que pintar.
 */
export function bubbleLayoutOf(attachments: unknown): "visual" | "card" | "unsupported" | "none" {
  const items = normalizeAttachments(attachments);
  if (!items) return "none";
  if (items.some((it) => it.via === "unsupported")) return "unsupported";
  const visual = items.some((it) => {
    const mode = viewerModeOf(it);
    return mode === "image" || mode === "video";
  });
  return visual ? "visual" : "card";
}
