// Reglas PURAS para mandar un archivo por WhatsApp desde el Inbox (ws1-t11).
// Sin base, sin red y sin React: lo importan el navegador (para decir «no va»
// ANTES de subir nada) y las rutas del servidor (que vuelven a comprobarlo
// todo, porque del navegador no se cree nada).
//
// Tipos y límites: los de Meta Cloud API, leídos el 17-nov-2026 en
//   https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media/
//   · imagen  .jpeg .png            5 MB   (8 bits, RGB o RGBA)
//   · video   .mp4 (H.264 + AAC)   16 MB
//   · audio   .mp3 .m4a .aac .ogg  16 MB   (.ogg SOLO con códec OPUS)
//   · documento .pdf .docx .xlsx .pptx… 100 MB
// Un tipo que no coincide con lo que es el archivo lo rechaza Meta con 131053.
// Fuera de la ventana de 24 h Meta solo deja plantillas: no hay archivo libre.

import type { PerfilSubida } from "@/lib/uploads/validar-archivo";

export type TipoEnvio = "image" | "video" | "audio" | "document";

const MB = 1024 * 1024;

/** Lo que Meta admite para un documento. */
export const LIMITE_META_DOCUMENTO_BYTES = 100 * MB;

/**
 * Tope por archivo, en bytes. Imagen, video y audio: el de Meta, tal cual.
 *
 * DOCUMENTO: Meta admite 100 MB, pero aquí el archivo hace dos viajes dentro
 * de una sola petición (de nuestro Storage al servidor y del servidor a Meta,
 * con 30 s de tope en la subida a Meta), así que se deja un tope conservador.
 * Es UNA constante: subirla es cambiar este número (DECISIÓN PARA RAFAEL).
 */
export const LIMITE_ENVIO_BYTES: Record<TipoEnvio, number> = {
  image: 5 * MB,
  video: 16 * MB,
  audio: 16 * MB,
  document: 25 * MB,
};

/** Meta: «Maximum caption length: 1024 characters». El audio no lleva pie. */
export const LIMITE_PIE_CARACTERES = 1024;

type Formato = {
  /** Extensiones con las que llega (sin punto). */
  ext: readonly string[];
  tipo: TipoEnvio;
  /** El MIME que Meta espera al subirlo. */
  metaMime: string;
  /** Lo que detecta `file-type` sobre los BYTES cuando el archivo es de verdad este formato. */
  detectado: string;
};

const FORMATOS: readonly Formato[] = [
  { ext: ["jpg", "jpeg"], tipo: "image", metaMime: "image/jpeg", detectado: "image/jpeg" },
  { ext: ["png"], tipo: "image", metaMime: "image/png", detectado: "image/png" },
  { ext: ["mp4"], tipo: "video", metaMime: "video/mp4", detectado: "video/mp4" },
  { ext: ["mp3"], tipo: "audio", metaMime: "audio/mpeg", detectado: "audio/mpeg" },
  { ext: ["m4a"], tipo: "audio", metaMime: "audio/mp4", detectado: "audio/x-m4a" },
  { ext: ["aac"], tipo: "audio", metaMime: "audio/aac", detectado: "audio/aac" },
  // Solo OPUS: un .ogg con Vorbis se detecta como "audio/ogg" a secas y Meta no lo acepta.
  { ext: ["ogg", "opus"], tipo: "audio", metaMime: "audio/ogg", detectado: "audio/ogg; codecs=opus" },
  { ext: ["pdf"], tipo: "document", metaMime: "application/pdf", detectado: "application/pdf" },
  {
    ext: ["docx"],
    tipo: "document",
    metaMime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    detectado: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  {
    ext: ["xlsx"],
    tipo: "document",
    metaMime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    detectado: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  },
  {
    ext: ["pptx"],
    tipo: "document",
    metaMime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    detectado: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  },
];

/** Para el `accept` del selector de archivos y para el mensaje de «qué sí se puede». */
export const EXTENSIONES_ENVIO: readonly string[] = FORMATOS.flatMap((f) => f.ext);
export const ACCEPT_ENVIO = EXTENSIONES_ENVIO.map((e) => `.${e}`).join(",");

export function extensionDe(nombre: string | null | undefined): string {
  const m = /\.([a-z0-9]{1,8})$/i.exec((nombre ?? "").trim());
  return m ? m[1].toLowerCase() : "";
}

function formatoPorNombre(nombre: string): Formato | null {
  const ext = extensionDe(nombre);
  return FORMATOS.find((f) => f.ext.includes(ext)) ?? null;
}

export type RechazoEnvio =
  /** 0 bytes. */
  | "vacio"
  /** No es un tipo que WhatsApp deje mandar (o no trae extensión). */
  | "tipo"
  /** Pasa del tope de su tipo. */
  | "tamano";

export type ClasificacionEnvio =
  | { ok: true; tipo: TipoEnvio; metaMime: string; maxBytes: number }
  | { ok: false; motivo: RechazoEnvio; tipo: TipoEnvio | null; maxBytes: number | null };

/**
 * ¿Este archivo se puede mandar? Por nombre y peso: es lo que se sabe antes de
 * subirlo. El servidor repite esta cuenta con el peso REAL y además mira los
 * bytes (ver `perfilDeEnvio`).
 */
export function clasificarParaEnvio(archivo: { nombre: string; bytes: number }): ClasificacionEnvio {
  const formato = formatoPorNombre(archivo.nombre);
  if (!formato) return { ok: false, motivo: "tipo", tipo: null, maxBytes: null };
  const maxBytes = LIMITE_ENVIO_BYTES[formato.tipo];
  if (!Number.isFinite(archivo.bytes) || archivo.bytes <= 0) {
    return { ok: false, motivo: "vacio", tipo: formato.tipo, maxBytes };
  }
  if (archivo.bytes > maxBytes) return { ok: false, motivo: "tamano", tipo: formato.tipo, maxBytes };
  return { ok: true, tipo: formato.tipo, metaMime: formato.metaMime, maxBytes };
}

/**
 * Perfil para `validarArchivo()` (el validador compartido de subidas): el
 * archivo tiene que SER, por sus bytes, lo que su nombre dice. Un .exe
 * renombrado a .pdf, o un .ogg que no es OPUS, no sale hacia el paciente.
 * null si el nombre no es de un formato admitido.
 */
export function perfilDeEnvio(nombre: string): PerfilSubida | null {
  const formato = formatoPorNombre(nombre);
  if (!formato) return null;
  return {
    id: `ADJUNTO_WHATSAPP_${formato.tipo.toUpperCase()}`,
    mimesPermitidos: [formato.detectado],
    maxBytes: LIMITE_ENVIO_BYTES[formato.tipo],
    // Imagen: decodificación real (una foto truncada no se manda). PDF: revisión profunda.
    imagen: formato.tipo === "image",
    pdfProfundo: formato.metaMime === "application/pdf",
    descripcion: "archivo para enviar por WhatsApp",
  };
}

/** Por qué el clip no se puede usar ahora mismo. null = sí se puede. */
export type MotivoClipApagado =
  /** Sin permiso de enviar (`inbox.send`). */
  | "permiso"
  /** Nota interna: no sale del panel, no lleva archivo. */
  | "nota"
  /** Email, formulario o portal: ahí no hay envío de archivos. */
  | "canal"
  /** Ventana de 24 h cerrada: Meta solo deja plantillas. */
  | "ventana";

export function motivoClipApagado(estado: {
  canal: string | null | undefined;
  ventanaAbierta: boolean;
  puedeEnviar: boolean;
  modo: "reply" | "internal";
}): MotivoClipApagado | null {
  if (!estado.puedeEnviar) return "permiso";
  if (estado.canal !== "WHATSAPP") return "canal";
  if (estado.modo === "internal") return "nota";
  if (!estado.ventanaAbierta) return "ventana";
  return null;
}

/** Carpeta de los adjuntos enviados de un hilo. La compone SIEMPRE el servidor con la clínica de la sesión. */
export function carpetaDeAdjuntos(clinicId: string, threadId: string): string {
  return `${clinicId}/inbox/${threadId}/`;
}

/** Path del objeto: carpeta del hilo + uuid + la extensión del formato (nunca el nombre que escribió el usuario). */
export function rutaDeAdjunto(clinicId: string, threadId: string, uuid: string, nombre: string): string {
  return `${carpetaDeAdjuntos(clinicId, threadId)}${uuid}.${extensionDe(nombre) || "bin"}`;
}

/**
 * El texto que se guarda como cuerpo del mensaje cuando no se escribió pie: lo
 * usa la lista de conversaciones («Tú: 📄 Presupuesto.pdf»). Con el archivo a
 * la vista, la burbuja no lo repite (ver captionForBubble).
 */
export function cuerpoSinPie(tipo: TipoEnvio, nombre: string): string {
  switch (tipo) {
    case "image":
      return "📷 Foto";
    case "video":
      return "🎥 Video";
    case "audio":
      return "🎵 Audio";
    default:
      return `📄 ${nombre}`;
  }
}

/** "5 MB", "25 MB". Para los mensajes de límite. */
export function megas(bytes: number): string {
  return `${Math.round(bytes / MB)} MB`;
}
