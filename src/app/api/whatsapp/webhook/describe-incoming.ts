// Qué se guarda en la bandeja cuando el paciente manda por WhatsApp algo que
// NO es texto. Vivía dentro de route.ts; se sacó a este archivo (ws1-t11) para
// poder probarlo: un route.ts de Next solo puede exportar sus handlers.
//
// Los nombres de tipo y los códigos de error son los de la referencia de Meta
// («Unsupported messages webhook reference», leída el 17-nov-2026):
//   · type "unsupported" trae errors[].code y, a veces, unsupported.type.
//   · 131051 = Cloud API no entrega ese tipo de contenido.
//   · 131060 = «This message is currently unavailable»: pasa sobre todo con el
//     PRIMER mensaje que un paciente le manda a un número dado de alta con la
//     app WhatsApp Business (coexistencia). El contenido no llega nunca por la
//     API: solo se ve en el celular del consultorio.

/** Adjunto que vive en Meta: el binario se pide con su media id (api/whatsapp/media). */
export type IncomingMedia = {
  kind: "image" | "video" | "audio" | "document" | "sticker";
  /** Media id de Meta; el binario se pide con él (api/whatsapp/media). */
  mediaId: string;
  mime?: string;
  filename?: string;
  /** Nota de voz grabada en el chat (no un archivo de audio reenviado). */
  voice?: true;
};

/**
 * Marca de «esto llegó pero WhatsApp no le entregó el contenido al panel».
 * No es un archivo: no lleva mediaId y el proxy de media no la sirve. Se guarda
 * para que el panel pueda decir POR QUÉ no se ve (y para poder contar cuáles
 * llegan de verdad: hasta ahora el tipo de Meta se perdía).
 */
export type IncomingUnsupported = {
  kind: "unsupported";
  /** `unsupported.type` de Meta si lo manda; si no, el `type` del mensaje. */
  waType: string;
  /** Código del error de Meta (131051, 131060…), si vino. */
  code?: number;
};

/** Adjunto entrante tal y como se guarda en `InboxMessage.attachments` (Json). */
export type IncomingAttachment = IncomingMedia | IncomingUnsupported;

/**
 * Lo que de verdad no se sabe qué es. Hasta el 17-nov-2026 la frase terminaba
 * en «Ábrelo en el WhatsApp del consultorio.» (así quedaron guardados los
 * mensajes anteriores); ahora eso lo dice la nota interna, y aquí no se repite.
 */
export const UNSUPPORTED_BODY = "Te mandaron un mensaje que el panel todavía no sabe mostrar.";

/** Meta no entregó el contenido porque es el primer mensaje a un número de la app WhatsApp Business. */
export const WA_ERROR_FIRST_MESSAGE_UNAVAILABLE = 131060;

// ── Nota interna para el equipo (decisión de Rafael, 17-nov-2026) ───────────
// Cuando Meta avisa de un mensaje pero no lo entrega, al paciente NO se le
// contesta nada (antes el bot decía «Recibí tu archivo…», aunque no fuera un
// archivo) y en el hilo se deja una nota interna —que el paciente nunca
// recibe— diciendo dónde verlo. El webhook es quien la escribe; aquí se decide
// si toca y con qué texto.

/** Texto de la nota interna cuando hay algo que ver en el celular. */
export const NOTA_NO_VISIBLE = "Para ver este mensaje, ábrelo en el WhatsApp de tu celular.";
/** Texto de la nota interna cuando el paciente editó un mensaje que ya había mandado. */
export const NOTA_EDITADO = "El paciente editó un mensaje. Para ver el texto corregido, ábrelo en el WhatsApp de tu celular.";

/**
 * Acciones sobre el chat que no traen nada que ver (reaccionó, fijó o conservó
 * un mensaje): ni respuesta al paciente ni nota para el equipo.
 */
const SIN_NADA_QUE_VER = new Set(["reaction", "pin", "keep_in_chat"]);

/**
 * Frase por cada `unsupported.type` documentado por Meta. Son cosas que el
 * paciente SÍ hizo en su WhatsApp y que Cloud API no entrega: se dice QUÉ fue.
 * Dónde verlo lo dice la nota interna (NOTA_NO_VISIBLE), no la frase.
 */
const UNSUPPORTED_PHRASES: Record<string, string> = {
  edit: "✏️ Editó un mensaje que ya había mandado. WhatsApp no le pasa al panel el texto corregido.",
  poll_creation: "📊 Te mandaron una encuesta.",
  poll_update: "📊 Votó en una encuesta.",
  pin: "📌 Fijó un mensaje en el chat.",
  keep_in_chat: "Conservó un mensaje temporal en el chat.",
  group_invite: "Te mandaron una invitación a un grupo de WhatsApp.",
  media_placeholder:
    "Te mandaron un archivo que WhatsApp no le entrega al panel (suele ser una foto o un video para ver una sola vez).",
  image: "📷 Te mandaron una imagen que WhatsApp no le entregó al panel.",
  gif: "Te mandaron un GIF.",
  link_preview: "🔗 Te mandaron un enlace que WhatsApp no le entregó al panel.",
  location: "📍 Te compartieron una ubicación que WhatsApp no le entrega al panel (suele ser la ubicación en tiempo real).",
  order: "🛒 Te mandaron un pedido del catálogo de WhatsApp.",
  product: "🛒 Te preguntaron por un producto del catálogo de WhatsApp.",
  button: "Tocó un botón de un mensaje, pero WhatsApp no le pasó la respuesta al panel.",
  interactive: "Contestó un mensaje con opciones, pero WhatsApp no le pasó la respuesta al panel.",
  list: "Eligió una opción de una lista, pero WhatsApp no le pasó la respuesta al panel.",
  hsm: "Contestó a una plantilla, pero WhatsApp no le pasó la respuesta al panel.",
  reaction: "Reaccionó a un mensaje.",
};

/** Primer mensaje a un número de la app WhatsApp Business: Meta avisa que llegó, pero no dice qué. */
const FIRST_MESSAGE_BODY =
  "Te escribieron, pero WhatsApp todavía no le entrega este mensaje al panel: pasa con el primer mensaje de un paciente nuevo. Lo siguiente que mande ya se verá aquí.";

/** Lo que devuelve describeIncoming(). */
export type IncomingDescription = {
  body: string;
  attachments: IncomingAttachment[] | null;
  /**
   * Solo en lo que Meta avisa pero NO entrega (y en los avisos del sistema):
   *   · texto  → no se le contesta al paciente y se deja esa nota interna;
   *   · null   → no se le contesta y tampoco hace falta nota (no hay nada que ver).
   * Ausente = mensaje que sí llegó (foto, PDF, audio…): sigue como siempre.
   */
  notaInterna?: string | null;
};

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/**
 * Describe en una frase, para el Inbox, un mensaje entrante que NO es texto,
 * y extrae sus adjuntos (por media id: aquí no se descarga nada).
 *
 * Existe porque el webhook tiraba en silencio todo lo que no fuera `text`. El
 * objetivo es que nada vuelva a desaparecer: por eso un tipo desconocido NO
 * devuelve null sino una frase honesta ("el panel todavía no sabe mostrarlo").
 * Solo devuelve null para `text` (ese ya lo cubre rawText; si venía vacío no
 * hay nada que contar).
 *
 * Ubicación, contacto y reacción NO llevan adjunto: dos números o un nombre
 * pesan cero y el texto sirve tal cual.
 */
export function describeIncoming(msg: any): IncomingDescription | null {
  if (!msg || msg.type === "text") return null;

  const media = (kind: IncomingMedia["kind"], obj: any): IncomingMedia[] | null => {
    if (typeof obj?.id !== "string" || obj.id.length === 0) return null;
    const att: IncomingMedia = { kind, mediaId: obj.id };
    if (typeof obj.mime_type === "string" && obj.mime_type) att.mime = obj.mime_type;
    if (typeof obj.filename === "string" && obj.filename.trim()) att.filename = obj.filename.trim();
    if (kind === "audio" && obj.voice === true) att.voice = true;
    return [att];
  };
  // El pie de foto que escribió el paciente va detrás de la descripción.
  const withCaption = (body: string, obj: any): string => {
    const caption = typeof obj?.caption === "string" ? obj.caption.trim() : "";
    return caption ? `${body} — ${caption}` : body;
  };
  /**
   * Lo que no se puede mostrar: frase + la marca con el tipo real de Meta +
   * la nota interna que le toca (o null si no hay nada que ver).
   */
  const unsupported = (body: string, waType: string, code?: number, nota: string | null = NOTA_NO_VISIBLE): IncomingDescription => {
    const mark: IncomingUnsupported = { kind: "unsupported", waType: waType.slice(0, 40) || "unknown" };
    if (typeof code === "number" && Number.isFinite(code)) mark.code = code;
    return { body, attachments: [mark], notaInterna: nota };
  };

  switch (msg.type) {
    case "image":
      return { body: withCaption("📷 Te mandaron una foto", msg.image), attachments: media("image", msg.image) };
    case "video":
      return { body: withCaption("🎥 Te mandaron un video", msg.video), attachments: media("video", msg.video) };
    case "audio":
      return {
        body: msg.audio?.voice === true ? "🎤 Te mandaron una nota de voz" : "🎵 Te mandaron un audio",
        attachments: media("audio", msg.audio),
      };
    case "document": {
      const filename = typeof msg.document?.filename === "string" ? msg.document.filename.trim() : "";
      return {
        body: withCaption(`📄 Te mandaron el archivo ${filename || "sin nombre"}`, msg.document),
        attachments: media("document", msg.document),
      };
    }
    case "sticker":
      return { body: "Te mandaron una calcomanía", attachments: media("sticker", msg.sticker) };
    case "location": {
      const lat = Number(msg.location?.latitude);
      const lng = Number(msg.location?.longitude);
      let body = "📍 Te mandaron su ubicación";
      if (Number.isFinite(lat) && Number.isFinite(lng)) body += `: https://maps.google.com/?q=${lat},${lng}`;
      const place = [msg.location?.name, msg.location?.address]
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim())
        .join(", ");
      if (place) body += ` — ${place}`;
      return { body, attachments: null };
    }
    case "contacts": {
      const contacts: any[] = Array.isArray(msg.contacts) ? msg.contacts : [];
      const names = contacts
        .map((c) => {
          const name = typeof c?.name?.formatted_name === "string" ? c.name.formatted_name.trim() : "";
          // El teléfono es lo que la clínica necesita del contacto: sin él la
          // tarjeta no sirve de nada desde el panel.
          const phone = typeof c?.phones?.[0]?.phone === "string" ? c.phones[0].phone.trim() : "";
          return phone ? `${name || "sin nombre"} (${phone})` : name;
        })
        .filter((s) => s.length > 0);
      return {
        body: `👤 Te compartieron el contacto de ${names.length > 0 ? names.join(", ") : "alguien"}`,
        attachments: null,
      };
    }
    case "reaction": {
      const emoji = typeof msg.reaction?.emoji === "string" ? msg.reaction.emoji.trim() : "";
      // Emoji vacío = quitó la reacción que había puesto.
      return { body: emoji ? `Reaccionó ${emoji} a un mensaje` : "Quitó su reacción a un mensaje", attachments: null };
    }
    case "unsupported": {
      // Meta avisa que llegó algo y dice (a veces) qué era, pero no lo entrega.
      const error = Array.isArray(msg.errors) ? msg.errors[0] : null;
      const code = Number(error?.code);
      const waType = str(msg.unsupported?.type).toLowerCase();
      if (code === WA_ERROR_FIRST_MESSAGE_UNAVAILABLE) {
        return unsupported(FIRST_MESSAGE_BODY, waType || "unavailable", code);
      }
      const phrase = waType ? UNSUPPORTED_PHRASES[waType] : undefined;
      const nota = waType === "edit" ? NOTA_EDITADO : SIN_NADA_QUE_VER.has(waType) ? null : NOTA_NO_VISIBLE;
      return unsupported(phrase ?? UNSUPPORTED_BODY, waType || "unsupported", Number.isFinite(code) ? code : undefined, nota);
    }
    case "order": {
      // Pedido armado desde el catálogo de WhatsApp Business.
      const items: any[] = Array.isArray(msg.order?.product_items) ? msg.order.product_items : [];
      const count = items.reduce((sum, it) => sum + (Number(it?.quantity) > 0 ? Number(it.quantity) : 1), 0);
      let body = "🛒 Te mandaron un pedido del catálogo de WhatsApp";
      if (count > 0) body += ` (${count} ${count === 1 ? "producto" : "productos"})`;
      const note = str(msg.order?.text);
      if (note) body += ` — ${note}`;
      return unsupported(`${body}.`, "order");
    }
    case "system": {
      // Avisos de WhatsApp sobre el propio chat: el paciente cambió de número, etc.
      const detail = str(msg.system?.body);
      return {
        body: detail ? `ℹ️ Aviso de WhatsApp: ${detail}` : "ℹ️ WhatsApp mandó un aviso sobre este chat.",
        attachments: null,
        // No lo escribió el paciente: no se le contesta. El aviso ya se lee entero aquí.
        notaInterna: null,
      };
    }
    case "interactive": {
      // Los botones y las listas los lee leerEleccion() antes de llegar aquí;
      // lo que cae en este caso es lo demás (p. ej. un formulario de WhatsApp).
      const sub = str(msg.interactive?.type).toLowerCase();
      if (sub === "nfm_reply") {
        return unsupported("📝 Contestó un formulario de WhatsApp.", "interactive.nfm_reply");
      }
      return unsupported(UNSUPPORTED_PHRASES.interactive, sub ? `interactive.${sub}` : "interactive");
    }
    case "button":
      // Botón de plantilla sin texto (con texto lo cubre leerEleccion()).
      return unsupported(UNSUPPORTED_PHRASES.button, "button");
    default:
      // Un tipo que Meta todavía no documenta: se guarda cuál fue para poder
      // darle su frase después, y se dice la verdad de siempre.
      return unsupported(UNSUPPORTED_BODY, str(msg.type).toLowerCase() || "unknown");
  }
}
