// Lo que el proxy de adjuntos (./[messageId]/route.ts) decide SIN tocar la red:
// qué adjunto se pidió, con qué tipo se sirve, si se pinta en línea o se
// descarga, y con qué nombre. Está aparte del handler para poder probarlo.

/** Cabeceras que se copian de Meta tal cual: son las que hacen funcionar el `Range`. */
export const PASS_THROUGH_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges"] as const;

/** Lo que el proxy necesita saber de un adjunto guardado en `InboxMessage.attachments`. */
export type StoredMedia = {
  /** Media id de Meta. null en un archivo que solo vive en nuestro Storage. */
  mediaId: string | null;
  /**
   * Path de NUESTRA copia en el bucket privado (lo que la clínica mandó desde
   * el panel). Si existe, se sirve esa: no caduca a los 30 días como la de Meta.
   */
  storageKey: string | null;
  filename: string | null;
  /** MIME que declaró el WhatsApp del paciente al mandarlo (viene en el webhook), o el ya validado de lo que mandó el panel. */
  mime: string | null;
  kind: string | null;
  /** Peso en bytes, si se guardó (lo que manda el panel sí lo trae). */
  size: number | null;
};

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * El adjunto pedido con `?i=` (0 por defecto). null si el índice no vale o si
 * esa entrada no tiene archivo que servir (ni en Meta ni en nuestro Storage):
 * los adjuntos legados llevan `url`, y la marca de «no se puede mostrar» no
 * lleva nada.
 */
export function pickAttachment(attachments: unknown, rawIndex: string | null): StoredMedia | null {
  const index = rawIndex === null || rawIndex === "" ? 0 : Number(rawIndex);
  if (!Number.isInteger(index) || index < 0) return null;
  const list = Array.isArray(attachments) ? attachments : [];
  const att = list[index];
  if (!att || typeof att !== "object" || Array.isArray(att)) return null;
  const rec = att as Record<string, unknown>;
  const mediaId = str(rec.mediaId);
  const storageKey = str(rec.storageKey);
  if (!mediaId && !storageKey) return null;
  const size = typeof rec.size === "number" && Number.isFinite(rec.size) && rec.size > 0 ? rec.size : null;
  return {
    mediaId,
    storageKey,
    filename: str(rec.filename) ?? str(rec.name),
    mime: str(rec.mime),
    kind: str(rec.kind),
    size,
  };
}

/** `image/JPEG; charset=x` → `image/jpeg`. */
export function mimeEssence(mime: string | null | undefined): string {
  return (mime ?? "").split(";")[0].trim().toLowerCase();
}

/**
 * Tipos que el navegador puede pintar EN LÍNEA sin riesgo. Todo lo demás
 * (un .html o un .svg mandado "como documento") se sirve como descarga: si se
 * pintara como página, correría con las cookies de nuestro origen. SVG queda
 * fuera a propósito: como `<img>` es inofensivo, abierto en pestaña no.
 */
export function canInline(mime: string): boolean {
  const m = mimeEssence(mime);
  if (m === "application/pdf") return true;
  if (m.startsWith("image/")) return !m.includes("svg");
  return m.startsWith("video/") || m.startsWith("audio/");
}

/** Tipos que no dicen nada del contenido: Meta los devuelve a veces para un PDF o una foto mandados «como documento». */
const GENERIC_TYPES = new Set(["", "application/octet-stream", "binary/octet-stream", "application/x-download", "application/download"]);

/**
 * Por extensión, SOLO hacia tipos que ya son seguros en línea (los de
 * canInline). Nunca se adivina hacia html, svg, xml ni nada que se ejecute.
 */
const SAFE_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  m4v: "video/mp4",
  "3gp": "video/3gpp",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  amr: "audio/amr",
  wav: "audio/wav",
};
const SAFE_TYPES = new Set(Object.values(SAFE_BY_EXTENSION));

export function extensionOf(filename: string | null | undefined): string {
  const m = /\.([a-z0-9]{1,8})$/i.exec((filename ?? "").trim());
  return m ? m[1].toLowerCase() : "";
}

/**
 * Con qué Content-Type se sirve. Manda lo que diga Meta; solo cuando Meta
 * responde un tipo genérico se afina con lo que declaró el paciente al
 * mandarlo o con la extensión del nombre — y solo hacia la lista segura. Sin
 * esto, un PDF que Meta entrega como `application/octet-stream` no se podía
 * abrir en el visor: el navegador lo descargaba.
 */
export function resolveContentType(opts: {
  upstream: string | null;
  metaMime: string | null;
  storedMime: string | null;
  filename: string | null;
}): string {
  const base = opts.upstream ?? opts.metaMime ?? "application/octet-stream";
  if (!GENERIC_TYPES.has(mimeEssence(base))) return base;
  const fromMeta = mimeEssence(opts.metaMime);
  if (!GENERIC_TYPES.has(fromMeta)) return opts.metaMime as string;
  const stored = mimeEssence(opts.storedMime);
  if (SAFE_TYPES.has(stored)) return stored;
  const byExt = SAFE_BY_EXTENSION[extensionOf(opts.filename)];
  return byExt ?? "application/octet-stream";
}

const DEFAULT_NAMES: Array<[prefix: string, name: string]> = [
  ["application/pdf", "documento-whatsapp.pdf"],
  ["image/jpeg", "foto-whatsapp.jpg"],
  ["image/png", "foto-whatsapp.png"],
  ["image/webp", "imagen-whatsapp.webp"],
  ["image/gif", "imagen-whatsapp.gif"],
  ["video/mp4", "video-whatsapp.mp4"],
  ["audio/ogg", "audio-whatsapp.ogg"],
  ["audio/mpeg", "audio-whatsapp.mp3"],
  ["audio/mp4", "audio-whatsapp.m4a"],
];

/**
 * Nombre para guardar el archivo cuando WhatsApp no manda ninguno (fotos,
 * notas de voz y videos llegan sin nombre). Sin esto «Descargar» guardaba un
 * archivo llamado como el id del mensaje y sin extensión, que no abre nada.
 */
export function fallbackFilename(contentType: string): string | null {
  const m = mimeEssence(contentType);
  const hit = DEFAULT_NAMES.find(([prefix]) => m === prefix);
  return hit ? hit[1] : null;
}

/** Nombre de archivo seguro para Content-Disposition (sin comillas ni saltos, con la variante UTF-8). */
export function contentDisposition(kind: "inline" | "attachment", filename: string | null): string {
  if (!filename) return kind;
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\;]/g, "_").slice(0, 150);
  // RFC 5987: encodeURIComponent deja pasar ' ( ) * y ahí no valen.
  const utf8 = encodeURIComponent(filename.slice(0, 150)).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/**
 * Qué responder cuando la descarga desde Meta NO salió bien. La URL de
 * descarga es efímera (~5 min) y el archivo puede caducar entre que se pide la
 * URL y se descarga: 404/410 de Meta es «caducó» (410 para la UI); lo demás es
 * un fallo de Meta (502), que la UI ofrece reintentar.
 */
export function upstreamFailure(status: number): { status: 410 | 502; error: "expired" | "upstream" } {
  return status === 404 || status === 410
    ? { status: 410, error: "expired" }
    : { status: 502, error: "upstream" };
}

/**
 * Cabeceras de la respuesta que transmite el archivo. Se copian solo las que
 * hacen falta de Meta (así el 206 conserva su Content-Range y adelantar un
 * video funciona). `download` fuerza la descarga aunque el tipo se pueda
 * pintar: es el botón «Descargar». private: es PHI, nunca en cachés compartidas.
 */
export function buildMediaHeaders(opts: {
  upstream: Headers;
  metaMime: string | null;
  stored: Pick<StoredMedia, "filename" | "mime">;
  download: boolean;
  /**
   * Para lo que sale de NUESTRO Storage: el tipo es el que se validó por los
   * bytes al guardarlo, no el que el navegador declaró al subirlo.
   */
  forceType?: string | null;
}): Headers {
  const headers = new Headers();
  for (const name of PASS_THROUGH_HEADERS) {
    const value = opts.upstream.get(name);
    if (value) headers.set(name, value);
  }
  // undici ya descomprimió el cuerpo si venía con Content-Encoding: el
  // Content-Length de Meta sería el del comprimido y cortaría la respuesta.
  if (opts.upstream.get("content-encoding")) headers.delete("content-length");
  const contentType = opts.forceType || resolveContentType({
    upstream: headers.get("content-type"),
    metaMime: opts.metaMime,
    storedMime: opts.stored.mime,
    filename: opts.stored.filename,
  });
  headers.set("content-type", contentType);
  const inline = !opts.download && canInline(contentType);
  headers.set(
    "content-disposition",
    contentDisposition(inline ? "inline" : "attachment", opts.stored.filename ?? fallbackFilename(contentType)),
  );
  headers.set("x-content-type-options", "nosniff");
  headers.set("cache-control", "private, max-age=3600");
  return headers;
}
