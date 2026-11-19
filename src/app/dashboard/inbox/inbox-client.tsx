"use client";

import { franjaDelDia, horaEnZona, zonaValida } from "@/lib/home/greet";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Inbox as InboxIcon,
  Clock,
  Send,
  Archive,
  MessageCircle,
  Mail,
  MailOpen,
  FileText,
  ShieldCheck,
  Bell,
  MessageSquare,
  Plus,
  Search,
  Bot,
  Check,
  CheckCheck,
  Menu,
  ArrowLeft,
  ArrowDown,
  User,
  UserX,
  UserPlus,
  Pause,
  Play,
  Lock,
  Zap,
  SquarePen,
  MoreHorizontal,
  Filter,
  ExternalLink,
  AlertCircle,
  X,
} from "lucide-react";
import toast from "react-hot-toast";
import { instrumentSans } from "@/fonts/menu";
import { useT } from "@/i18n/i18n-provider";
import { avisarCambioArmazon } from "@/lib/armazon/refrescar";
import type { TFunction } from "@/i18n/t";
import { parseSystemKind } from "@/lib/whatsapp/system-message";
import { esRespuestaDelBot } from "@/lib/whatsapp/bot/aprende/detectar";
import { ValorarRespuesta } from "@/components/dashboard/bot-aprende/valorar-respuesta";
import type { WaDeliveryStatus } from "@/lib/whatsapp/delivery-status";
import { describeReminderFailure } from "@/lib/whatsapp/reminder-error";
import { REMINDER_REASON_KEY } from "@/lib/whatsapp/reason-i18n";
import {
  applyDraft,
  dropDraft as dropDraftFrom,
  forgetEmptyDraft,
  getDraft,
  type ComposerMode,
  type DraftMap,
  type DraftPatch,
} from "@/lib/inbox/composer-drafts";
import type { InboxTemplateOption } from "@/lib/inbox/composer-templates";
import { StartConversationModal } from "@/components/dashboard/inbox/start-conversation-modal";
import { MediaBubble } from "@/components/dashboard/inbox/media-bubble";
import { bubbleLayoutOf, captionForBubble } from "@/components/dashboard/inbox/media-items";
import { MediaAttach } from "@/components/dashboard/inbox/media-attach";
import styles from "./inbox.module.css";

type Channel = "WHATSAPP" | "EMAIL" | "PORTAL_FORM" | "VALIDATION" | "REMINDER" | "PORTAL";
type Status = "UNREAD" | "READ" | "ARCHIVED" | "SNOOZED";
type Direction = "IN" | "OUT";

interface Viewer {
  id: string;
  firstName: string;
  lastName: string;
  clinicName: string;
  /** "inbox.send". Sin él no se responde ni se inicia una conversación. */
  canSend?: boolean;
  /** ws1-t11: "whatsapp.send" — 👍/👎 sobre las respuestas del bot. */
  canTeachBot?: boolean;
  /** ws1-t1 (C-119): zona horaria de la clínica, para el saludo y la fecha. */
  timezone?: string | null;
}

interface Thread {
  id: string;
  channel: Channel;
  subject: string;
  status: Status;
  assignedToId: string | null;
  snoozedUntil: string | null;
  lastMessageAt: string;
  tags: string[];
  externalId: string | null;
  botActive: boolean;
  patient: { id: string; firstName: string; lastName: string } | null;
  assignedTo: { id: string; firstName: string; lastName: string } | null;
  _count: { messages: number };
  // Contrato del rediseño (GET /api/inbox/threads). /api/inbox/since NO los
  // trae — el merge del polling los preserva y reconcilia (ver pollSince).
  lastMessage?: {
    direction: Direction;
    sentAt: string;
    excerpt: string;
    isInternal: boolean;
  } | null;
  lastInboundAt?: string | null;
  /** ws1-t5 (#4): el bot derivó y nadie del equipo ha contestado todavía. */
  esperaPersona?: boolean;
}

interface Counts {
  total: number;
  byChannel: Record<string, number>;
}

interface Stats {
  waitingOver20m: number;
  resolvedToday: number;
  botAuto: number;
}

interface ThreadMessage {
  id: string;
  direction: Direction;
  body: string;
  attachments: unknown;
  sentAt: string;
  isInternal: boolean;
  externalId: string | null;
  /** Entrega REAL que reporta Meta. Null = todavía sin dato (≠ "no llegó"). */
  deliveryStatus: WaDeliveryStatus | null;
  deliveredAt: string | null;
  readAt: string | null;
  errorCode: number | null;
  errorTitle: string | null;
  sentBy: { id: string; firstName: string; lastName: string } | null;
}

interface ThreadDetail extends Thread {
  patient: { id: string; firstName: string; lastName: string; phone?: string | null; email?: string | null } | null;
  messages: ThreadMessage[];
}

interface TeamMember {
  id: string;
  firstName: string;
  lastName: string;
  role: string;
  color: string | null;
}

interface LiveEvent {
  id: string;
  threadId: string;
  text: string;
  at: string;
}

/**
 * Paciente al que está acotado el Inbox cuando se llega desde su ficha con
 * ?patientId=. Lo devuelve GET /api/inbox/threads: el nombre NO se puede sacar
 * de la lista porque el caso interesante es justo cuando viene vacía.
 */
interface PatientFilterInfo {
  id: string;
  name: string;
  hasPhone: boolean;
}

/** Respuesta de GET /api/inbox/threads/[id]/templates. */
interface TemplatesPayload {
  windowOpen: boolean;
  waConnected: boolean;
  billingOk: boolean;
  patientName: string | null;
  options: InboxTemplateOption[];
  /** Por qué HOY no se puede mandar ninguna, o null si alguna sirve. */
  unavailableReason: string | null;
  manageHref: string;
}

const CHANNEL_META: Record<Channel, { labelKey: string; color: string; icon: typeof InboxIcon }> = {
  WHATSAPP:    { labelKey: "inbox.client.channelWhatsapp",   color: "#22c55e", icon: MessageCircle },
  EMAIL:       { labelKey: "inbox.client.channelEmail",      color: "#ef4444", icon: Mail },
  PORTAL_FORM: { labelKey: "inbox.client.channelForm",       color: "#3b82f6", icon: FileText },
  VALIDATION:  { labelKey: "inbox.client.channelValidation", color: "#f59e0b", icon: ShieldCheck },
  REMINDER:    { labelKey: "inbox.client.channelReminder",   color: "#8b5cf6", icon: Bell },
  PORTAL:      { labelKey: "inbox.client.channelPortal",     color: "#06b6d4", icon: MessageSquare },
};

/**
 * ws1-t1 (C-108): los canales que se ofrecen como FILTRO. «Validación» y «Recordatorio» existen en el enum pero
 * ningún código crea conversaciones con ellos: eran dos filtros siempre vacíos y sin explicación. Si algún día
 * llega una, se sigue pintando bien (CHANNEL_META la conoce); solo no se ofrece como filtro.
 */
const CANALES_DEL_FILTRO = (Object.keys(CHANNEL_META) as Channel[]).filter(
  (ch) => ch !== "VALIDATION" && ch !== "REMINDER",
);

/**
 * Palomita de entrega REAL (M-06).
 *
 * Antes se pintaba SIEMPRE la doble palomita, que en WhatsApp significa
 * "entregado": era mentira en cuanto Meta rechazaba el mensaje, que es
 * justamente lo que pasa fuera de la ventana de 24 h.
 *
 *   null (Meta aún no reporta) / SENT → UNA palomita: lo único que sabemos es
 *     que salió. NO es "no llegó": es "todavía sin confirmar".
 *   DELIVERED → doble palomita.  READ → doble palomita en acento.
 *   FAILED → aspa, y el motivo en español debajo de la burbuja.
 *
 * Solo para WhatsApp: en los demás canales Meta no reporta nada y el estado
 * sería null para todos, así que se conserva la palomita de siempre.
 */
function DeliveryTick({
  message,
  channel,
  t,
}: {
  message: ThreadMessage;
  channel: Channel;
  t: TFunction;
}) {
  // ws1-t9: todas las salientes van en verde claro, así que la palomita ya no
  // necesita una variante «sobre morado» para los mensajes del equipo.
  const base = styles.checkSoft;

  if (channel !== "WHATSAPP") {
    return (
      <span className={base}>
        <CheckCheck size={15} strokeWidth={2} aria-hidden />
      </span>
    );
  }

  const st = message.deliveryStatus;

  if (st === "FAILED") {
    const label = t("inbox.client.deliveryFailed");
    return (
      <span className={styles.checkFailed} title={label} aria-label={label}>
        <AlertCircle size={14} strokeWidth={2.2} aria-hidden />
      </span>
    );
  }

  const delivered = st === "DELIVERED" || st === "READ";
  const Icon = delivered ? CheckCheck : Check;
  const label = t(
    st === "READ"
      ? "inbox.client.deliveryRead"
      : st === "DELIVERED"
        ? "inbox.client.deliveryDelivered"
        : "inbox.client.deliverySent",
  );

  return (
    <span
      className={[base, st === "READ" ? styles.checkRead : ""].filter(Boolean).join(" ")}
      title={label}
      aria-label={label}
    >
      <Icon size={15} strokeWidth={2} aria-hidden />
    </span>
  );
}

/**
 * Motivo del fallo en español. Prefiere el código de Meta (dato estable) y solo
 * cae al título crudo cuando no hay traducción: mejor un texto feo en inglés
 * que inventarle a la clínica una causa que no es.
 */
function describeDelivery(m: ThreadMessage, t: TFunction): string {
  const key = describeReminderFailure({ code: m.errorCode, errorMsg: m.errorTitle });
  if (key) return t(REMINDER_REASON_KEY[key]);
  return m.errorTitle?.trim() || t("inbox.client.deliveryFailedGeneric");
}

const SYSTEM_FOLDERS: Array<{ id: string; labelKey: string; icon: typeof InboxIcon }> = [
  { id: "inbox",    labelKey: "inbox.client.folderInbox",    icon: InboxIcon },
  { id: "snoozed",  labelKey: "inbox.client.folderSnoozed",  icon: Clock },
  { id: "sent",     labelKey: "inbox.client.folderSent",     icon: Send },
  { id: "archived", labelKey: "inbox.client.folderArchived", icon: Archive },
];

/* Avatares = iniciales en tinta sobre un tinte suave, estable por nombre. Los
   colores viven en inbox.module.css (.tone0…5, con sus tokens --ib-tone-*). */
const AVATAR_TONES = [styles.tone0, styles.tone1, styles.tone2, styles.tone3, styles.tone4, styles.tone5];

function toneFor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  return AVATAR_TONES[Math.abs(h) % AVATAR_TONES.length];
}

function getInitials(p: { firstName: string; lastName: string } | null, fallback?: string): string {
  if (p) return `${p.firstName[0] ?? ""}${p.lastName[0] ?? ""}`.toUpperCase();
  const f = (fallback ?? "?").trim();
  return f.slice(0, 2).toUpperCase() || "?";
}

function threadName(th: { patient: { firstName: string; lastName: string } | null; subject: string }): string {
  return th.patient ? `${th.patient.firstName} ${th.patient.lastName}` : th.subject;
}

const WAIT_THRESHOLD_MS = 20 * 60 * 1000;
const WINDOW_MS = 24 * 60 * 60 * 1000;

function waitingMs(th: Thread, now: number): number | null {
  if (th.status !== "UNREAD" && th.status !== "READ") return null;
  const last = th.lastMessage;
  if (!last || last.direction !== "IN" || last.isInternal) return null;
  return now - new Date(last.sentAt).getTime();
}

function isWaitingOver20m(th: Thread, now: number): boolean {
  const ms = waitingMs(th, now);
  return ms !== null && ms > WAIT_THRESHOLD_MS;
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function formatClock(d: Date): string {
  return new Intl.DateTimeFormat("es-MX", { hour: "numeric", minute: "2-digit", hour12: true }).format(d);
}

function formatBubbleTime(iso: string): string {
  return formatClock(new Date(iso));
}

/* Clave de día en hora LOCAL (agrupar por fecha UTC partía la noche en dos). */
function dayKey(iso: string): string {
  const d = new Date(iso);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/**
 * Los «no se puede ver» de ANTES de que el webhook guardara el tipo real
 * (describe-incoming.ts): solo traen este texto, sin adjunto que los marque.
 * Se les pone la misma marca que llevan los nuevos para que se pinten igual.
 */
const LEGACY_UNSUPPORTED_PREFIX = "Te mandaron un mensaje que el panel todavía no sabe mostrar";
const LEGACY_UNSUPPORTED_MARK = [{ kind: "unsupported", waType: "unknown" }];

/**
 * Cómo arma el marco de la burbuja lo que lleva dentro (unión ws1-t9 + ws1-t11):
 *   kind "visual"      → foto, calcomanía o video: casi de orilla a orilla.
 *   kind "unsupported" → llegó pero WhatsApp no entregó el contenido: punteada.
 *   kind "card"/"none" → tarjeta (PDF, audio) o solo texto: relleno normal.
 * `text` es lo que va debajo del adjunto: solo lo que escribió la persona, sin
 * el «📷 Te mandaron una foto — » que el webhook guarda para la lista.
 */
function frameOf(m: ThreadMessage): { kind: "visual" | "card" | "unsupported" | "none"; attachments: unknown; text: string } {
  const layout = bubbleLayoutOf(m.attachments);
  if (layout === "none" && m.direction === "IN" && m.body.startsWith(LEGACY_UNSUPPORTED_PREFIX)) {
    return { kind: "unsupported", attachments: LEGACY_UNSUPPORTED_MARK, text: m.body };
  }
  return { kind: layout, attachments: m.attachments, text: captionForBubble(m.body, m.attachments) };
}

/**
 * Quién «habla» en un mensaje. Los seguidos de la misma voz se agrupan como en
 * WhatsApp: van casi pegados y solo el primero lleva colita y etiqueta.
 */
function voiceOf(m: ThreadMessage): string {
  if (m.isInternal) return `note:${m.id}`;              // una nota nunca se agrupa
  if (m.direction === "IN") return "in";
  if (m.sentBy) return `staff:${m.sentBy.id}`;
  const kind = parseSystemKind(m.externalId);
  if (kind) return `sys:${kind}`;
  return esRespuestaDelBot({ direction: m.direction, isInternal: m.isInternal, sentById: null, externalId: m.externalId })
    ? "bot"
    : "generic";
}

/** `useLayoutEffect` avisa en SSR; en el servidor no hay scroll que colocar. */
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Holgura en px para dar por bueno "está mirando el final del hilo". */
const AT_BOTTOM_SLACK = 48;
/** Margen que se le da a la animación suave antes de rematar el salto a mano. */
const SMOOTH_SETTLE_MS = 400;

export function InboxClient({ viewer, pulido = false }: { viewer: Viewer; pulido?: boolean }) {
  const t = useT();
  const router = useRouter();
  const sp = useSearchParams();
  const patientIdFilter = sp.get("patientId");

  const [threads, setThreads] = useState<Thread[]>([]);
  const [counts, setCounts] = useState<Counts>({ total: 0, byChannel: {} });
  const [stats, setStats] = useState<Stats | null>(null);
  const [folder, setFolder] = useState<string>("inbox");
  const [activeChannel, setActiveChannel] = useState<Channel | null>(null);
  // Segmented Todos / Míos / Sin asignar — filtro CLIENT-side (cambio instantáneo
  // y contadores de los tres segmentos a la vez).
  const [segment, setSegment] = useState<"all" | "mine" | "unassigned">("all");
  // Filtro rápido accionable: banner SLA ("sla") o CTA Supervisar ("bot").
  const [quickFilter, setQuickFilter] = useState<null | "sla" | "bot">(null);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [activeThread, setActiveThread] = useState<ThreadDetail | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  // Borradores por hilo (lib/inbox/composer-drafts). El composer lee SIEMPRE el
  // del hilo activo: cambiar de conversación restaura su propio texto y su modo.
  const [drafts, setDrafts] = useState<DraftMap>({});
  const [sending, setSending] = useState(false);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  // La insignia de «Mensajes» del menú cuenta los hilos sin leer, y el servidor
  // la guarda en caché. Cuando aquí cambia cuántos hay sin leer —se abre uno,
  // se marca no leído, llega uno nuevo— avisamos: el menú recarga YA y sin
  // caché, y no se queda con el número de antes (@/lib/armazon/refrescar).
  // Las acciones de abajo tocan `threads` cuando su PATCH ya terminó. Mientras
  // la lista se está recargando (abrir Mensajes, cambiar de carpeta, canal o
  // búsqueda) el cambio no es de nadie: solo se toma como punto de partida.
  const sinLeer = useMemo(() => threads.reduce((n, th) => n + (th.status === "UNREAD" ? 1 : 0), 0), [threads]);
  const sinLeerAntes = useRef<number | null>(null);
  const vistaAntes = useRef<string | null>(null);
  useEffect(() => {
    const vista = `${folder}|${activeChannel ?? ""}|${search}|${patientIdFilter ?? ""}`;
    const mismaVista = vistaAntes.current === vista;
    vistaAntes.current = vista;
    if (loadingList) { sinLeerAntes.current = null; return; }
    if (mismaVista && sinLeerAntes.current !== null && sinLeerAntes.current !== sinLeer) {
      avisarCambioArmazon("contadores");
    }
    sinLeerAntes.current = sinLeer;
  }, [sinLeer, folder, activeChannel, search, patientIdFilter, loadingList]);
  // ── Ancho REAL del panel (no del viewport) ────────────────────────────────
  // El <main> del dashboard mide 1031 px a viewport 1280 con el sidebar del
  // panel abierto, así que el @media (max-width:1199px) del CSS nunca disparaba
  // ahí y la conversación se quedaba con 383 px: encabezado del paciente
  // recortado y botón de enviar cortado. Medimos .page y marcamos data-narrow.
  // No se usa @container porque container-type volvería a .page bloque
  // contenedor de sus cinco position:fixed (drawer, los dos backdrops, el FAB y
  // el detalle de móvil) y eso sí cambiaría dónde se ven.
  const pageRef = useRef<HTMLDivElement>(null);
  const [narrowPanel, setNarrowPanel] = useState(false);
  // ws1-t9: «holgado» = cabe la palabra junto a Posponer/Asignar y el rótulo de
  // los atajos. 1280 de pantalla de Mensajes deja ~650 px a la conversación.
  const [roomyPanel, setRoomyPanel] = useState(false);
  useIsoLayoutEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    // 1140: por debajo, 264+384 fijos dejan la conversación por debajo de los
    // ~490 px que necesita el composer en modo "Nota interna". Por encima
    // (1159 y 1180) el reparto queda exactamente como hoy.
    const measure = (w: number) => {
      setNarrowPanel(w > 0 && w < 1140);
      setRoomyPanel(w >= 1280);
    };
    measure(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const box = entries[0];
      measure(box ? box.contentRect.width : el.getBoundingClientRect().width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Menús flotantes del header de conversación (uno abierto a la vez).
  const [openMenu, setOpenMenu] = useState<null | "snooze" | "assign" | "more">(null);
  // Equipo para asignar (lazy vía /api/team/light). "error" = sin acceso →
  // fallback: solo "Asignarme a mí" / "Quitar asignación".
  const [team, setTeam] = useState<TeamMember[] | "error" | null>(null);
  // Eventos de sistema SOLO en vivo (v1 no los persiste): "X tomó la conversación".
  const [liveEvents, setLiveEvents] = useState<LiveEvent[]>([]);
  // Pospuestos que vuelven hoy (footer de la lista). Se calcula una vez al montar.
  const [snoozedToday, setSnoozedToday] = useState(0);
  // Tick de 30s para refrescar tiempos relativos / SLA / ventana 24h sin re-fetch.
  const [nowTick, setNowTick] = useState(0);
  // Paciente del ?patientId= (lo resuelve el servidor). Sin esto, cuando el
  // paciente no tiene ni un hilo no habría de dónde sacar su nombre y el vacío
  // volvería a ser el genérico "sin conversaciones" que no explica nada.
  const [patientFilter, setPatientFilter] = useState<PatientFilterInfo | null>(null);
  // Plantillas aprobadas del hilo activo (solo se piden fuera de la ventana).
  const [tplData, setTplData] = useState<TemplatesPayload | null>(null);
  const [tplLoading, setTplLoading] = useState(false);
  const [tplError, setTplError] = useState<string | null>(null);
  // Plantilla elegida y todavía NO enviada: pulsar el chip solo la pone aquí
  // para enseñar su texto. Cada plantilla se la cobra Meta a la clínica, así
  // que nadie manda a ciegas: primero se ve exactamente qué va a recibir.
  const [pendingTemplate, setPendingTemplate] = useState<InboxTemplateOption | null>(null);
  const [tplSending, setTplSending] = useState(false);
  // "+ Componer": iniciar una conversación con un paciente que todavía no tiene
  // hilo. Antes era un toast de "próximamente" y la clínica solo podía RESPONDER.
  const [composeOpen, setComposeOpen] = useState(false);

  // Aviso "nuevos mensajes" cuando llega algo y el usuario está leyendo
  // historial más arriba. Arrastrarlo al fondo en ese momento es de lo más
  // molesto que puede hacer un chat: se le pierde el renglón que estaba leyendo.
  const [hasNewBelow, setHasNewBelow] = useState(false);

  const composerRef = useRef<HTMLTextAreaElement>(null);
  // Contenedor con scroll de los mensajes. Se mueve el contenedor, no un ancla
  // con scrollIntoView: eso también desplazaba a los ancestros.
  const messagesRef = useRef<HTMLDivElement>(null);
  /** ¿El usuario está pegado al fondo? Ref: cambia en cada evento de scroll. */
  const atBottomRef = useRef(true);
  /**
   * «Quiere seguir viendo el final». No es lo mismo que atBottomRef (que dice
   * si AHORA MISMO está al final): mientras una bajada suave va de camino, o
   * cuando una foto recién llegada crece al cargar, ya no se está «al final»
   * pero la intención sigue siendo ésa. Solo lo apaga la persona al subir.
   */
  const stickRef = useRef(true);
  const lastTopRef = useRef(0);
  /** Id del hilo que YA se posicionó abajo (para no volver a saltar en cada mensaje). */
  const positionedForRef = useRef<string | null>(null);
  /** El propio usuario acaba de enviar: su mensaje sí lo seguimos al fondo. */
  const followOwnSendRef = useRef(false);
  /** Cuántas burbujas se habían visto ya, y de qué hilo. Distingue "llegó algo
      nuevo" de "el mismo mensaje cambió de palomita" (el polling reenvía los
      recientes cuando Meta confirma la entrega). */
  const seenCountRef = useRef<{ threadId: string | null; total: number }>({
    threadId: null,
    total: 0,
  });
  // Cursor del polling en tiempo real (lo siembra el listado con serverTime y lo
  // avanza cada poll de /api/inbox/since). Ref para no re-disparar efectos.
  const lastSyncRef = useRef<string | null>(null);
  const activeThreadIdRef = useRef<string | null>(null);
  // Contador de polls para reconciliar en duro (silencioso) 1 de cada 6 (~30s).
  const pollTickRef = useRef(0);
  // Debounce de la reconciliación extra que dispara el merge del polling (los
  // threads de /since no traen lastMessage; el fetch completo los repone).
  const reconcilePendingRef = useRef(false);
  const teamLoadingRef = useRef(false);
  // Candado del auto-abrir al llegar desde una ficha: guarda el patientId con el
  // que ya se abrió conversación. Sin él, cada reconciliación de la lista
  // reabriría el primer hilo debajo de los dedos de quien ya se movió a otro.
  const autoOpenedForRef = useRef<string | null>(null);

  const now = Date.now() + nowTick * 0; // nowTick fuerza el re-render periódico

  /* Permiso de envío. Por defecto NO: si algún día alguien monta este cliente
     sin resolverlo, que se quede sin los botones de escribir en vez de ofrecer
     algo que el servidor va a rechazar con 403. */
  const canSend = viewer.canSend ?? false;

  /* ── Composer: siempre el borrador del hilo activo ──
     La llave es el id del hilo CARGADO (activeThread), no el seleccionado
     (activeThreadId): mientras el detalle viaja, en pantalla sigue el hilo
     anterior, y es a ese al que `sendReply` postea. Atando el borrador al mismo
     id, lo que se lee, lo que se escribe y a dónde se envía son siempre el
     mismo hilo. */
  const draftThreadId = activeThread?.id ?? null;
  const activeDraft = getDraft(drafts, draftThreadId);
  const composerText = activeDraft.text;
  const composerMode = activeDraft.mode;

  /**
   * Escribe el borrador de UN hilo concreto (nunca "el activo"): el envío es
   * asíncrono y el usuario puede haber saltado a otra conversación mientras
   * tanto — limpiar "el activo" borraría el borrador del hilo equivocado.
   * La transición vive en lib/inbox/composer-drafts (pura y testeada).
   */
  const setDraftFor = useCallback((threadId: string, patch: DraftPatch) => {
    setDrafts((prev) => applyDraft(prev, threadId, patch));
  }, []);

  /** Olvida por completo el borrador de un hilo (al resolverlo/archivarlo). */
  const dropDraft = useCallback((threadId: string) => {
    setDrafts((prev) => dropDraftFrom(prev, threadId));
  }, []);

  /* Al salir de una conversación, su borrador se olvida si quedó SIN texto.
     Recordar el modo "Nota interna" vacío no guarda ningún trabajo y sí cambia
     el destino del siguiente mensaje: al volver, una respuesta escrita para el
     paciente se guardaría como nota y él nunca la recibiría. Mientras el hilo
     está en pantalla no se toca — mover el selector bajo los dedos de quien
     escribe es justo el camino por el que una nota acaba saliendo al paciente. */
  useEffect(() => {
    if (!draftThreadId) return;
    return () => setDrafts((prev) => forgetEmptyDraft(prev, draftThreadId));
  }, [draftThreadId]);

  // Wrappers con la firma de siempre para el composer (acepta valor o updater).
  const setComposerText = useCallback(
    (value: string | ((prev: string) => string)) => {
      if (!draftThreadId) return;
      setDraftFor(draftThreadId, (d) => ({
        text: typeof value === "function" ? value(d.text) : value,
      }));
    },
    [draftThreadId, setDraftFor],
  );

  const setComposerMode = useCallback(
    (mode: ComposerMode) => {
      if (!draftThreadId) return;
      setDraftFor(draftThreadId, { mode });
    },
    [draftThreadId, setDraftFor],
  );

  useEffect(() => {
    const id = window.setInterval(() => setNowTick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Debounce del buscador (250ms) — el fetch autoritativo depende de `search`.
  useEffect(() => {
    const id = window.setTimeout(() => setSearch(searchInput), 250);
    return () => window.clearTimeout(id);
  }, [searchInput]);

  // Esc cierra menús, drawer o el detalle (solo móvil).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (openMenu) setOpenMenu(null);
      else if (mobileSidebarOpen) setMobileSidebarOpen(false);
      else if (activeThreadId && window.matchMedia("(max-width: 767px)").matches) {
        setActiveThreadId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openMenu, mobileSidebarOpen, activeThreadId]);

  // Carga autoritativa de la lista. `silent: true` la usa la reconciliación del
  // polling: recarga la lista completa SIN spinner ni tocar el cursor, para
  // reflejar bajas/cambios que el incremental no puede ver.
  const fetchThreads = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent ?? false;
    if (!silent) {
      setLoadingList(true);
      setError(null);
      // Pausa el polling mientras recargamos en duro: cualquier poll que entre
      // en esta ventana corta (since=null) en vez de avanzar un cursor obsoleto.
      lastSyncRef.current = null;
    }
    try {
      const params = new URLSearchParams();
      if (folder === "snoozed") params.set("status", "SNOOZED");
      if (folder === "archived") params.set("status", "ARCHIVED");
      if (activeChannel) params.set("channel", activeChannel);
      if (search.trim()) params.set("search", search.trim());
      if (patientIdFilter) params.set("patientId", patientIdFilter);
      // Stats globales solo en cargas visibles (no en cada reconciliación).
      if (!silent) params.set("include", "stats");

      const res = await fetch(`/api/inbox/threads?${params.toString()}`);
      if (!res.ok) {
        if (silent) return; // reconciliación silenciosa: no toca la UI en fallo
        const data = await res.json().catch(() => ({}));
        if (res.status === 503) {
          setError(data.hint ?? t("inbox.client.errorSchemaNotMigrated"));
          setThreads([]);
          return;
        }
        throw new Error(data.error ?? t("inbox.client.errorLoadInbox"));
      }
      const data = await res.json();
      setThreads(data.threads ?? []);
      setCounts(data.counts ?? { total: 0, byChannel: {} });
      // Se asigna SIEMPRE (también en null): al quitar el ?patientId= el banner
      // tiene que desaparecer, no quedarse con el paciente de la vez anterior.
      setPatientFilter(data.patientFilter ?? null);
      if (data.stats) setStats(data.stats);
      // Sólo la carga NO silenciosa siembra/avanza el cursor. La reconciliación
      // deja el cursor intacto a propósito: así el siguiente poll incremental
      // sigue trayendo los mensajes nuevos del hilo abierto sin huecos.
      if (!silent && data.serverTime) lastSyncRef.current = data.serverTime;
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : t("inbox.client.errorLoadInbox"));
    } finally {
      if (!silent) setLoadingList(false);
    }
  }, [folder, activeChannel, search, patientIdFilter, t]);

  // Polling en tiempo real: cada 5s pide a /api/inbox/since SÓLO lo que cambió
  // desde el último cursor y lo mergea sin recargar la vista. Se pausa cuando la
  // pestaña está oculta. El aislamiento por clínica lo garantiza el servidor.
  const pollSince = useCallback(async () => {
    if (typeof document !== "undefined" && document.hidden) return;
    const since = lastSyncRef.current;
    if (!since) return;

    // 1 de cada 6 polls (~30s) reconciliamos la lista completa en silencio.
    pollTickRef.current += 1;
    if (pollTickRef.current % 6 === 0) {
      await fetchThreads({ silent: true });
      return;
    }

    try {
      const params = new URLSearchParams();
      params.set("ts", since);
      if (folder === "snoozed") params.set("status", "SNOOZED");
      if (folder === "archived") params.set("status", "ARCHIVED");
      if (activeChannel) params.set("channel", activeChannel);
      if (search.trim()) params.set("search", search.trim());
      if (patientIdFilter) params.set("patientId", patientIdFilter);
      if (activeThreadIdRef.current) params.set("threadId", activeThreadIdRef.current);

      const res = await fetch(`/api/inbox/since?${params.toString()}`);
      if (!res.ok) return; // polling silencioso: nunca rompe la UI
      const data = await res.json();
      if (data.serverTime) lastSyncRef.current = data.serverTime;

      // Threads cambiados: /since NO trae lastMessage/lastInboundAt → se
      // preservan los del estado previo y se agenda una reconciliación corta
      // que repone el shape completo (preview, SLA, ventana).
      const incoming: Thread[] = data.threads ?? [];
      if (incoming.length > 0) {
        setThreads((prev) => {
          const byId: Record<string, Thread> = {};
          for (const th of prev) byId[th.id] = th;
          for (const th of incoming) {
            const old = byId[th.id];
            byId[th.id] = old
              ? {
                  ...th,
                  lastMessage: th.lastMessage ?? old.lastMessage,
                  lastInboundAt: th.lastInboundAt ?? old.lastInboundAt,
                  esperaPersona: th.esperaPersona ?? old.esperaPersona,
                }
              : th;
          }
          return Object.keys(byId)
            .map((k) => byId[k])
            .sort(
              (a, b) =>
                new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime(),
            );
        });
        if (!reconcilePendingRef.current) {
          reconcilePendingRef.current = true;
          window.setTimeout(() => {
            reconcilePendingRef.current = false;
            void fetchThreads({ silent: true });
          }, 500);
        }
      }

      if (data.counts?.byChannel) {
        setCounts((prev) => ({ ...prev, byChannel: data.counts.byChannel }));
      }

      // Mensajes del hilo abierto. Los nuevos se anexan; los que YA estaban se
      // PARCHEAN con la versión del servidor — /since reenvía a propósito los
      // recientes cuando Meta confirma la entrega, y anexar solo por id nuevo
      // dejaba la palomita congelada en el estado con el que nació el mensaje.
      const newMsgs: ThreadMessage[] = data.messages ?? [];
      if (newMsgs.length > 0) {
        setActiveThread((prev) => {
          if (!prev) return prev;
          const incomingById: Record<string, ThreadMessage> = {};
          for (const m of newMsgs) incomingById[m.id] = m;
          const haveIds: Record<string, true> = {};
          for (const m of prev.messages) haveIds[m.id] = true;
          const extra = newMsgs.filter((m) => !haveIds[m.id]);
          // Se compara por CONTENIDO, no por identidad: el objeto que llega del
          // JSON siempre es nuevo, así que quedarse con él sin más marcaría
          // "cambió" en cada poll y re-renderizaría el hilo cada 5 s. Solo
          // cambian los campos de entrega; body y sentAt son inmutables.
          const patched = prev.messages.map((m) => {
            const inc = incomingById[m.id];
            if (!inc) return m;
            const same =
              inc.deliveryStatus === m.deliveryStatus &&
              inc.deliveredAt === m.deliveredAt &&
              inc.readAt === m.readAt &&
              inc.errorCode === m.errorCode;
            return same ? m : inc;
          });
          // Sin altas y sin cambios reales: devolver `prev` evita el re-render
          // (y el salto de scroll) en un hilo que no se movió.
          const changed = patched.some((m, i) => m !== prev.messages[i]);
          if (extra.length === 0 && !changed) return prev;
          const merged = patched
            .concat(extra)
            .sort((a, b) => new Date(a.sentAt).getTime() - new Date(b.sentAt).getTime());
          return { ...prev, messages: merged };
        });
      }
    } catch {
      // silencioso: un poll fallido se reintenta en el siguiente tick
    }
  }, [folder, activeChannel, search, patientIdFilter, fetchThreads]);

  useEffect(() => {
    void fetchThreads();
  }, [fetchThreads]);

  useEffect(() => {
    activeThreadIdRef.current = activeThreadId;
  }, [activeThreadId]);

  // Arranca/limpia el intervalo de polling + poll inmediato al volver a la pestaña.
  useEffect(() => {
    const id = window.setInterval(() => {
      void pollSince();
    }, 5000);
    const onVisible = () => {
      if (!document.hidden) void pollSince();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pollSince]);

  // Pospuestos que vuelven hoy — una consulta al montar (footer de la lista).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/inbox/threads?status=SNOOZED");
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        const end = new Date();
        end.setHours(23, 59, 59, 999);
        const list: Thread[] = data.threads ?? [];
        setSnoozedToday(
          list.filter((th) => th.snoozedUntil && new Date(th.snoozedUntil) <= end).length,
        );
      } catch {
        // opcional: sin footer si falla
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Cuando se selecciona un thread, fetch detalle + marcar leído.
  useEffect(() => {
    if (!activeThreadId) {
      setActiveThread(null);
      return;
    }
    let cancelled = false;
    setLoadingDetail(true);
    // OJO: aquí NO se toca el composer. Antes se hacía setComposerMode("reply")
    // sin limpiar el texto, y esa mezcla —modo nuevo, texto viejo— era justo la
    // que mandaba una nota interna al paciente equivocado. El borrador (texto Y
    // modo) es propio de cada hilo y se restaura solo.
    setOpenMenu(null);
    (async () => {
      try {
        const res = await fetch(`/api/inbox/threads/${activeThreadId}`);
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (cancelled) return;
        setActiveThread(data.thread);
        if (data.thread.status === "UNREAD") {
          await fetch(`/api/inbox/threads/${activeThreadId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: "READ" }),
          });
          setThreads((prev) =>
            prev.map((th) => (th.id === activeThreadId ? { ...th, status: "READ" } : th)),
          );
        }
      } catch {
        if (!cancelled) toast.error(t("inbox.client.toastLoadConversationError"));
      } finally {
        if (!cancelled) setLoadingDetail(false);
      }
    })();
    return () => { cancelled = true; };
  }, [activeThreadId, t]);

  /* ── Posición del hilo: abajo al abrir, sin arrastrar a quien lee arriba ──

     El efecto anterior dependía de `[activeThread?.messages.length,
     liveEvents.length]` y hacía `scrollIntoView({ behavior: "smooth" })`:
       · al cambiar a una conversación con el MISMO número de mensajes el valor
         no cambiaba, el efecto no corría y el chat se quedaba arriba; y
       · cuando sí corría, la animación al abrir se percibe como "empieza arriba".
     Ahora abrir y recibir son dos cosas distintas (ver los dos efectos abajo). */

  /**
   * Baja del todo el contenedor de mensajes.
   *
   * El salto directo NUNCA usa `behavior: "smooth"`, y el suave lleva red de
   * seguridad, porque el desplazamiento suave se puede APAGAR: Chrome tiene el
   * ajuste "Smooth Scrolling" (y está apagado en máquinas reales), y con él
   * `scrollTo({behavior:"smooth"})`, `scroll-behavior: smooth` y
   * `scrollIntoView({behavior:"smooth"})` no hacen absolutamente nada — ni un
   * píxel. Ese era el fondo del fallo reportado: el efecto viejo hacía justo
   * ese scrollIntoView suave, así que aunque llegara a correr, la conversación
   * se quedaba arriba igual.
   */
  const scrollToBottom = useCallback((behavior: ScrollBehavior) => {
    const el = messagesRef.current;
    if (!el) return;
    atBottomRef.current = true;
    stickRef.current = true;
    setHasNewBelow(false);

    const reduced =
      typeof window !== "undefined" &&
      !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (behavior !== "smooth" || reduced) {
      el.scrollTop = el.scrollHeight;   // asignación directa: siempre funciona
      return;
    }

    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    window.setTimeout(() => {
      const cur = messagesRef.current;
      // Si el usuario subió a propósito mientras tanto, mandan sus manos: el
      // onScroll ya habrá puesto atBottomRef en false.
      if (!cur || !atBottomRef.current) return;
      // Remate incondicional (no "si falta más de AT_BOTTOM_SLACK"): esa holgura
      // sirve para leer la INTENCIÓN del usuario, no para dar por terminado un
      // desplazamiento nuestro. Con el suave apagado, una burbuja nueva deja el
      // hilo ~44 px corto —dentro de la holgura— y el último mensaje se queda a
      // medias. Si la animación ya llegó, esto no hace nada.
      cur.scrollTop = cur.scrollHeight;
    }, SMOOTH_SETTLE_MS);
  }, []);

  /** ¿Sigue pegado al fondo? Lo decide cada evento de scroll, no un estado. */
  const onMessagesScroll = useCallback(() => {
    const el = messagesRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= AT_BOTTOM_SLACK;
    atBottomRef.current = atBottom;
    // Subió (la posición bajó de número): deja de querer el final. Bajar, o
    // que el hilo crezca por debajo, no cambia la intención; llegar al final
    // la vuelve a encender.
    if (el.scrollTop < lastTopRef.current - 2) stickRef.current = false;
    if (atBottom) stickRef.current = true;
    lastTopRef.current = el.scrollTop;
    if (atBottom) setHasNewBelow(false);
  }, []);

  /* Cambiar de conversación (o cerrarla) rearma el posicionamiento: la nueva se
     abre otra vez por el final, aunque sea la misma de antes. */
  useEffect(() => {
    positionedForRef.current = null;
    atBottomRef.current = true;
    stickRef.current = true;
    lastTopRef.current = 0;
    setHasNewBelow(false);
  }, [activeThreadId]);

  /* Al ABRIR: al último mensaje de golpe, sin animación. useLayoutEffect para
     que el salto ocurra antes de pintar — con useEffect se ve un fotograma
     arriba, que es justo lo que se reportó. */
  useIsoLayoutEffect(() => {
    const id = activeThread?.id ?? null;
    if (!id || loadingDetail) return;
    if (positionedForRef.current === id) return;
    positionedForRef.current = id;
    scrollToBottom("auto");
  }, [activeThread?.id, loadingDetail, scrollToBottom]);

  /* ── Derivados ── */

  const waitingThreads = useMemo(
    () =>
      threads
        .filter((th) => isWaitingOver20m(th, now))
        .sort(
          (a, b) =>
            new Date(a.lastMessage?.sentAt ?? a.lastMessageAt).getTime() -
            new Date(b.lastMessage?.sentAt ?? b.lastMessageAt).getTime(),
        ),
    [threads, now],
  );

  const mineCount = useMemo(
    () => threads.filter((th) => th.assignedToId === viewer.id).length,
    [threads, viewer.id],
  );
  const unassignedCount = useMemo(
    () => threads.filter((th) => th.assignedToId === null).length,
    [threads],
  );

  const visibleThreads = useMemo(() => {
    let list = threads;
    if (segment === "mine") list = list.filter((th) => th.assignedToId === viewer.id);
    else if (segment === "unassigned") list = list.filter((th) => th.assignedToId === null);
    if (quickFilter === "sla") list = list.filter((th) => isWaitingOver20m(th, now));
    else if (quickFilter === "bot") {
      list = list.filter((th) => th.channel === "WHATSAPP" && th.botActive && th.status !== "ARCHIVED");
    }
    return list;
  }, [threads, segment, quickFilter, viewer.id, now]);

  const unreadVisible = useMemo(
    () => visibleThreads.filter((th) => th.status === "UNREAD").length,
    [visibleThreads],
  );
  const unreadAll = useMemo(
    () => threads.filter((th) => th.status === "UNREAD").length,
    [threads],
  );

  const hasFilters = activeChannel !== null || segment !== "all" || quickFilter !== null || searchInput.trim() !== "";

  /* ── Llegada desde la ficha del paciente (?patientId=) ──
     Filtrar la lista no basta: quien pulsa "Ver conversación" en la ficha viene
     a LEERLA, y dejarle una lista de un solo elemento sin abrir era un clic de
     más que parecía un fallo ("tampoco me abre la conversación"). Se abre el
     primer hilo —el más reciente, la lista ya viene ordenada— UNA sola vez por
     valor de patientId: si después cierra o cambia de conversación, mandan sus
     manos, no este efecto. */
  useEffect(() => {
    if (!patientIdFilter) {
      // Al volver a "todas" se rearma: una segunda llegada desde otra ficha
      // tiene que volver a abrir.
      autoOpenedForRef.current = null;
      return;
    }
    if (loadingList) return; // sin lista todavía no hay nada que abrir
    if (autoOpenedForRef.current === patientIdFilter) return;
    // El candado se echa aunque no haya nada que abrir (lista vacía, o el
    // usuario ya tenía una conversación abierta): el intento se gasta aquí.
    autoOpenedForRef.current = patientIdFilter;
    if (activeThreadId) return;
    const first = visibleThreads[0];
    if (first) setActiveThreadId(first.id);
  }, [patientIdFilter, loadingList, activeThreadId, visibleThreads]);

  /* Nombre del paciente filtrado. Preferimos el del servidor (existe aunque no
     haya ni un hilo); si esa respuesta aún no llegó, el del primer hilo, que es
     del mismo paciente. Vacío = todavía no sabemos cómo se llama. */
  const patientFilterName = useMemo(() => {
    const fromApi = patientFilter?.name?.trim();
    if (fromApi) return fromApi;
    const first = threads[0];
    return first ? threadName(first).trim() : "";
  }, [patientFilter, threads]);

  /* ── Acciones ── */

  const pushLiveEvent = useCallback((threadId: string, text: string) => {
    setLiveEvents((prev) => [
      ...prev,
      { id: `live-${Date.now()}-${prev.length}`, threadId, text, at: new Date().toISOString() },
    ]);
  }, []);

  const sendReply = useCallback(async () => {
    if (!activeThread || !composerText.trim() || sending) return;
    setSending(true);
    try {
      const res = await fetch(`/api/inbox/threads/${activeThread.id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          body: composerText.trim(),
          isInternal: composerMode === "internal",
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? t("inbox.client.errorSend"));
      }
      const data = await res.json();
      // Si un humano respondió un hilo de WhatsApp, el server pausó el bot:
      // reflejarlo en el detalle y en la lista + evento de sistema en vivo.
      const pausedBot =
        composerMode !== "internal" && activeThread.channel === "WHATSAPP" && activeThread.botActive;
      // Lo que escribe uno mismo sí se sigue al fondo, aunque estuviera leyendo
      // más arriba: acaba de pulsar enviar y quiere ver salir su mensaje.
      followOwnSendRef.current = true;
      setActiveThread((prev) =>
        prev
          ? { ...prev, messages: [...prev.messages, data.message], ...(pausedBot ? { botActive: false } : {}) }
          : prev,
      );
      if (pausedBot) {
        setThreads((prev) =>
          prev.map((th) => (th.id === activeThread.id ? { ...th, botActive: false } : th)),
        );
        pushLiveEvent(
          activeThread.id,
          t("inbox.client.eventTookOver", { name: `${viewer.firstName} ${viewer.lastName}`.trim() }),
        );
      }
      // Limpia el borrador DEL HILO AL QUE SE ENVIÓ (no el activo: pudo cambiar
      // durante el POST). El modo se conserva: si estabas tomando notas en esa
      // conversación, sigues en notas.
      setDraftFor(activeThread.id, { text: "" });
      if (data.sendError) {
        toast(t("inbox.client.toastSavedButError", { error: data.sendError }), { icon: "⚠️" });
      } else {
        toast.success(composerMode === "internal" ? t("inbox.client.toastInternalNoteSaved") : t("inbox.client.toastMessageSent"));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("inbox.client.errorSend"));
    } finally {
      setSending(false);
    }
  }, [activeThread, composerText, composerMode, sending, t, viewer.firstName, viewer.lastName, pushLiveEvent, setDraftFor]);

  // ws1-t11 — el clip (MediaAttach) ya mandó un archivo: el mensaje entra al
  // hilo igual que un texto enviado (se sigue al fondo, el bot queda en pausa)
  // y, si el texto de la caja salió como pie del archivo, se limpia el borrador.
  const onAttachmentSent = useCallback(
    (message: unknown, info: { usedCaption: boolean }) => {
      if (!activeThread) return;
      const threadId = activeThread.id;
      const pausedBot = activeThread.botActive;
      followOwnSendRef.current = true;
      setActiveThread((prev) =>
        prev && prev.id === threadId
          ? { ...prev, messages: [...prev.messages, message as (typeof prev.messages)[number]], botActive: false }
          : prev,
      );
      if (pausedBot) {
        setThreads((prev) => prev.map((th) => (th.id === threadId ? { ...th, botActive: false } : th)));
        pushLiveEvent(threadId, t("inbox.client.eventTookOver", { name: `${viewer.firstName} ${viewer.lastName}`.trim() }));
      }
      if (info.usedCaption) setDraftFor(threadId, { text: "" });
    },
    [activeThread, t, viewer.firstName, viewer.lastName, pushLiveEvent, setDraftFor],
  );

  // Pausa/reactiva el bot de WhatsApp en el hilo activo (PATCH botActive).
  const toggleBot = useCallback(async () => {
    if (!activeThread) return;
    const next = !activeThread.botActive;
    try {
      const res = await fetch(`/api/inbox/threads/${activeThread.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ botActive: next }),
      });
      if (!res.ok) throw new Error();
      setActiveThread((prev) => (prev ? { ...prev, botActive: next } : prev));
      setThreads((prev) =>
        prev.map((th) => (th.id === activeThread.id ? { ...th, botActive: next } : th)),
      );
      if (!next) {
        pushLiveEvent(
          activeThread.id,
          t("inbox.client.eventTookOver", { name: `${viewer.firstName} ${viewer.lastName}`.trim() }),
        );
      }
      toast.success(next ? t("inbox.client.toastBotResumed") : t("inbox.client.toastBotPaused"));
    } catch {
      toast.error(t("inbox.client.errorSend"));
    }
  }, [activeThread, t, viewer.firstName, viewer.lastName, pushLiveEvent]);

  // Resolver = ARCHIVED, con toast para deshacer.
  const resolveThread = useCallback(async () => {
    if (!activeThread) return;
    const snapshot = threads.find((th) => th.id === activeThread.id) ?? null;
    const threadId = activeThread.id;
    try {
      const res = await fetch(`/api/inbox/threads/${threadId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "ARCHIVED" }),
      });
      if (!res.ok) throw new Error();
      setThreads((prev) => prev.filter((th) => th.id !== threadId));
      setActiveThreadId(null);
      setActiveThread(null);
      // La conversación se cierra: su borrador se olvida en vez de quedar
      // esperando a que alguien la reabra semanas después.
      dropDraft(threadId);
      setStats((prev) => (prev ? { ...prev, resolvedToday: prev.resolvedToday + 1 } : prev));
      toast(
        (tk) => (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
            {t("inbox.client.toastResolved")}
            <button
              type="button"
              onClick={async () => {
                toast.dismiss(tk.id);
                try {
                  const undo = await fetch(`/api/inbox/threads/${threadId}`, {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ status: "READ" }),
                  });
                  if (!undo.ok) throw new Error();
                  if (snapshot) {
                    setThreads((prev) =>
                      [...prev.filter((th) => th.id !== threadId), { ...snapshot, status: "READ" as Status }].sort(
                        (a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime(),
                      ),
                    );
                  } else {
                    void fetchThreads({ silent: true });
                  }
                  setStats((prev) => (prev ? { ...prev, resolvedToday: Math.max(0, prev.resolvedToday - 1) } : prev));
                } catch {
                  toast.error(t("inbox.client.toastArchiveError"));
                }
              }}
              style={{
                border: "none",
                background: "transparent",
                color: "#7c3aed",
                fontWeight: 700,
                cursor: "pointer",
                fontFamily: "inherit",
                fontSize: 13,
                padding: 0,
              }}
            >
              {t("inbox.client.undo")}
            </button>
          </span>
        ),
        { duration: 5000 },
      );
    } catch {
      toast.error(t("inbox.client.toastArchiveError"));
    }
  }, [activeThread, threads, t, fetchThreads, dropDraft]);

  // La X de la fila. SOLO ARCHIVA — no borra nada, nunca (el DELETE y su
  // permiso inbox.delete no se tocan). Misma limpieza local y mismo toast con
  // "Deshacer" que resolveThread; la diferencia es que actúa sobre cualquier
  // fila de la lista, esté abierta o no.
  const archiveFromList = useCallback(async (threadId: string) => {
    const snapshot = threads.find((th) => th.id === threadId) ?? null;
    try {
      const res = await fetch(`/api/inbox/threads/${threadId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "ARCHIVED" }),
      });
      if (!res.ok) throw new Error();
      setThreads((prev) => prev.filter((th) => th.id !== threadId));
      if (activeThreadId === threadId) {
        setActiveThreadId(null);
        setActiveThread(null);
      }
      dropDraft(threadId);
      setStats((prev) => (prev ? { ...prev, resolvedToday: prev.resolvedToday + 1 } : prev));
      toast(
        (tk) => (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
            {t("inbox.client.toastArchivedFromList")}
            <button
              type="button"
              onClick={async () => {
                toast.dismiss(tk.id);
                try {
                  const undo = await fetch(`/api/inbox/threads/${threadId}`, {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ status: "READ" }),
                  });
                  if (!undo.ok) throw new Error();
                  if (snapshot) {
                    setThreads((prev) =>
                      [...prev.filter((th) => th.id !== threadId), { ...snapshot, status: "READ" as Status }].sort(
                        (a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime(),
                      ),
                    );
                  } else {
                    void fetchThreads({ silent: true });
                  }
                  setStats((prev) => (prev ? { ...prev, resolvedToday: Math.max(0, prev.resolvedToday - 1) } : prev));
                } catch {
                  toast.error(t("inbox.client.toastArchiveError"));
                }
              }}
              style={{
                border: "none",
                background: "transparent",
                color: "#7c3aed",
                fontWeight: 700,
                cursor: "pointer",
                fontFamily: "inherit",
                fontSize: 13,
                padding: 0,
              }}
            >
              {t("inbox.client.undo")}
            </button>
          </span>
        ),
        { duration: 5000 },
      );
    } catch {
      toast.error(t("inbox.client.toastArchiveError"));
      // La fila sigue en pantalla: se repone desde el servidor para que la
      // lista no se quede mintiendo sobre el estado real del hilo.
      void fetchThreads({ silent: true });
    }
  }, [threads, activeThreadId, t, fetchThreads, dropDraft]);

  // Posponer → SNOOZED + snoozedUntil.
  const snoozeUntil = useCallback(async (when: Date) => {
    if (!activeThread) return;
    const threadId = activeThread.id;
    setOpenMenu(null);
    try {
      const res = await fetch(`/api/inbox/threads/${threadId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "SNOOZED", snoozedUntil: when.toISOString() }),
      });
      if (!res.ok) throw new Error();
      if (folder !== "snoozed") {
        setThreads((prev) => prev.filter((th) => th.id !== threadId));
        setActiveThreadId(null);
        setActiveThread(null);
      }
      const todayEnd = new Date();
      todayEnd.setHours(23, 59, 59, 999);
      if (when <= todayEnd) setSnoozedToday((n) => n + 1);
      toast.success(
        t("inbox.client.toastSnoozed", {
          when: sameDay(when, new Date())
            ? formatClock(when)
            : new Intl.DateTimeFormat("es-MX", { weekday: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(when),
        }),
      );
    } catch {
      toast.error(t("inbox.client.errorSend"));
    }
  }, [activeThread, folder, t]);

  const snoozeIn3h = useCallback(() => {
    void snoozeUntil(new Date(Date.now() + 3 * 60 * 60 * 1000));
  }, [snoozeUntil]);
  const snoozeTomorrow9 = useCallback(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    void snoozeUntil(d);
  }, [snoozeUntil]);
  const snoozeMonday9 = useCallback(() => {
    const d = new Date();
    const add = (8 - d.getDay()) % 7 || 7;
    d.setDate(d.getDate() + add);
    d.setHours(9, 0, 0, 0);
    void snoozeUntil(d);
  }, [snoozeUntil]);

  // Asignar / desasignar (PATCH assignedToId).
  const assignTo = useCallback(async (member: { id: string; firstName: string; lastName: string } | null) => {
    if (!activeThread) return;
    const threadId = activeThread.id;
    setOpenMenu(null);
    try {
      const res = await fetch(`/api/inbox/threads/${threadId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignedToId: member ? member.id : null }),
      });
      if (!res.ok) throw new Error();
      const assigned = member ? { id: member.id, firstName: member.firstName, lastName: member.lastName } : null;
      setActiveThread((prev) => (prev ? { ...prev, assignedToId: member?.id ?? null, assignedTo: assigned } : prev));
      setThreads((prev) =>
        prev.map((th) => (th.id === threadId ? { ...th, assignedToId: member?.id ?? null, assignedTo: assigned } : th)),
      );
      toast.success(
        member
          ? t("inbox.client.toastAssigned", { name: `${member.firstName} ${member.lastName}`.trim() })
          : t("inbox.client.toastUnassigned"),
      );
    } catch {
      toast.error(t("inbox.client.errorSend"));
    }
  }, [activeThread, t]);

  const loadTeam = useCallback(async () => {
    if (team !== null || teamLoadingRef.current) return;
    teamLoadingRef.current = true;
    try {
      const res = await fetch("/api/team/light");
      if (!res.ok) throw new Error();
      const data = await res.json();
      setTeam(Array.isArray(data) ? data : "error");
    } catch {
      setTeam("error");
    } finally {
      teamLoadingRef.current = false;
    }
  }, [team]);

  const markUnread = useCallback(async () => {
    if (!activeThread) return;
    const threadId = activeThread.id;
    setOpenMenu(null);
    try {
      const res = await fetch(`/api/inbox/threads/${threadId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "UNREAD" }),
      });
      if (!res.ok) throw new Error();
      setThreads((prev) => prev.map((th) => (th.id === threadId ? { ...th, status: "UNREAD" } : th)));
      setActiveThreadId(null);
      setActiveThread(null);
    } catch {
      toast.error(t("inbox.client.errorSend"));
    }
  }, [activeThread, t]);

  const handleKey = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void sendReply();
    }
  }, [sendReply]);

  const handleFolderClick = useCallback((id: string) => {
    setFolder(id);
    setActiveChannel(null);
    setSegment("all");
    setQuickFilter(null);
    setActiveThreadId(null);
    setMobileSidebarOpen(false);
  }, []);

  const handleChannelClick = useCallback((ch: Channel) => {
    setFolder("inbox");
    setActiveChannel((prev) => (prev === ch ? null : ch));
    setActiveThreadId(null);
    setMobileSidebarOpen(false);
  }, []);

  const handleSegmentClick = useCallback((seg: "all" | "mine" | "unassigned") => {
    setFolder((prev) => (prev === "snoozed" || prev === "archived" ? "inbox" : prev));
    setSegment(seg);
    setMobileSidebarOpen(false);
  }, []);

  const clearFilters = useCallback(() => {
    setActiveChannel(null);
    setSegment("all");
    setQuickFilter(null);
    setSearchInput("");
  }, []);

  /* Quita el ?patientId= de la URL. `replace` y no `push` a propósito: con push,
     el botón "atrás" del navegador devolvería al mismo Inbox filtrado del que el
     usuario acaba de pedir salir. */
  const clearPatientFilter = useCallback(() => {
    router.replace("/dashboard/inbox");
  }, [router]);

  /* "+ Componer" — iniciar una conversación con quien todavía no ha escrito.
     Era un toast de "próximamente": el Inbox solo sabía RESPONDER. El modal es
     el MISMO que usa la ficha del paciente, para que "escribirle primero a
     alguien" signifique exactamente lo mismo desde los dos sitios. */
  const openCompose = useCallback(() => setComposeOpen(true), []);

  /* Tras enviar (o al abrir una conversación que ya existía): se salta a ella.
     `threadId` puede venir null si el mensaje salió pero el registro en el
     Inbox falló — entonces solo se recarga la lista, nunca se da el envío por
     fallido. */
  const openThreadFromCompose = useCallback((threadId: string | null) => {
    if (threadId) setActiveThreadId(threadId);
    // El hilo puede acabar de nacer: sin recargar no aparecería en la lista de
    // la izquierda aunque la conversación ya esté abierta a la derecha.
    void fetchThreads({ silent: true });
  }, [fetchThreads]);

  const openOldestWaiting = useCallback(() => {
    if (waitingThreads.length > 0) {
      setActiveThreadId(waitingThreads[0].id);
    } else {
      setQuickFilter("sla");
    }
  }, [waitingThreads]);

  const insertTemplate = useCallback((text: string) => {
    setComposerText((prev) => (prev.trim() ? `${prev.trimEnd()}\n${text}` : text));
    composerRef.current?.focus();
  }, [setComposerText]);

  /* ── La cápsula crece con el texto: un renglón vacía, hasta el tope del CSS ── */
  useIsoLayoutEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [composerText, composerMode, activeThread?.id]);

  /* ── Grupos de mensajes por día ── */
  const messagesByDay = useMemo(() => {
    type Item = { m: ThreadMessage; voice: string; first: boolean };
    if (!activeThread) return [] as Array<{ day: string; items: Item[] }>;
    const groups = new Map<string, Item[]>();
    for (const m of activeThread.messages) {
      const k = dayKey(m.sentAt);
      const arr = groups.get(k) ?? [];
      const voice = voiceOf(m);
      // `first`: cambia la voz respecto al mensaje anterior DEL MISMO DÍA (el
      // separador de día siempre abre tanda nueva).
      arr.push({ m, voice, first: arr.length === 0 || arr[arr.length - 1].voice !== voice });
      groups.set(k, arr);
    }
    return Array.from(groups.entries()).map(([day, items]) => ({ day, items }));
  }, [activeThread]);

  const activeLiveEvents = useMemo(
    () => liveEvents.filter((ev) => ev.threadId === activeThreadId),
    [liveEvents, activeThreadId],
  );

  /* ── Llegó algo NUEVO con la conversación ya abierta ──
     · mirando el final  → se sigue solo, con desplazamiento suave;
     · leyendo historial → NO se le mueve nada. Aparece el aviso "nuevos
       mensajes" y baja cuando él lo pulse. Arrastrar a alguien al fondo
       mientras lee es de lo más molesto que puede hacer un chat.
     El contador distingue un mensaje nuevo de un simple cambio de palomita: el
     polling reenvía a propósito los recientes cuando Meta confirma la entrega. */
  const messageCount = activeThread?.messages.length ?? 0;
  const liveCount = activeLiveEvents.length;
  useEffect(() => {
    const id = activeThread?.id ?? null;
    if (!id || loadingDetail) return;
    // Todavía sin posicionar: del salto inicial se encarga el efecto de abrir.
    if (positionedForRef.current !== id) return;

    const prev = seenCountRef.current;
    const total = messageCount + liveCount;
    seenCountRef.current = { threadId: id, total };
    if (prev.threadId !== id || total <= prev.total) return;

    if (followOwnSendRef.current || atBottomRef.current) {
      followOwnSendRef.current = false;
      scrollToBottom("smooth");
    } else {
      setHasNewBelow(true);
    }
  }, [activeThread?.id, messageCount, liveCount, loadingDetail, scrollToBottom]);

  /* ── El hilo CRECE sin que llegue nada nuevo → seguir pegado al final ──
     Unión con los adjuntos (ws1-t11): una foto reserva un 4:3 y al cargar toma
     su proporción real, así que una conversación recién abierta se quedaba
     corta justo por lo que mide esa diferencia y el último mensaje no se veía.
     Lo mismo cuando la caja de escribir crece y le quita alto al hilo.
     Regla: si la persona estaba mirando el final, sigue mirando el final; si
     había subido a leer, no se le mueve nada. Los mensajes NUEVOS no pasan por
     aquí: de ésos se ocupa el efecto de arriba (suave, o el aviso). */
  const messagesInnerRef = useRef<HTMLDivElement>(null);
  const totalNowRef = useRef(0);
  const pinnedTotalRef = useRef(-1);
  // En efecto de maquetación: tiene que estar al día ANTES de que el
  // ResizeObserver (que corre tras maquetar) decida si esto fue un mensaje nuevo.
  useIsoLayoutEffect(() => {
    totalNowRef.current = messageCount + liveCount;
  }, [messageCount, liveCount]);
  useEffect(() => {
    const box = messagesRef.current;
    const inner = messagesInnerRef.current;
    if (!box || !inner || typeof ResizeObserver === "undefined") return;
    // Al armarse, lo que hay ya está contado: la PRIMERA medición (que llega
    // enseguida y ya trae el crecimiento de las fotos que estaban en caché)
    // tiene que re-pegar, no descartarse como si fuera un mensaje nuevo.
    pinnedTotalRef.current = totalNowRef.current;
    // «¿Estaba al final?» se contesta contra el alto de ANTES de crecer. No
    // basta atBottomRef: el evento de scroll de nuestro propio salto al final
    // se despacha cuando el hilo ya creció, mide contra el alto nuevo y lo deja
    // en false justo antes de que llegue esta medición.
    let prevHeight = box.scrollHeight;
    const ro = new ResizeObserver(() => {
      const wasAtBottom = prevHeight - box.scrollTop - box.clientHeight <= AT_BOTTOM_SLACK;
      prevHeight = box.scrollHeight;
      if (totalNowRef.current !== pinnedTotalRef.current) {
        pinnedTotalRef.current = totalNowRef.current;
        return;
      }
      // stickRef cubre lo que wasAtBottom no ve: la foto que uno mismo acaba de
      // mandar crece mientras la bajada suave todavía va de camino.
      if (wasAtBottom || atBottomRef.current || stickRef.current) {
        box.scrollTop = box.scrollHeight;
        atBottomRef.current = true;
      }
    });
    ro.observe(inner);
    ro.observe(box);
    return () => ro.disconnect();
  }, [activeThread?.id, loadingDetail]);

  /* ── Ventana 24h del hilo activo (client-side; el server la respeta igual) ── */
  const windowInfo = useMemo(() => {
    if (!activeThread || activeThread.channel !== "WHATSAPP") return null;
    let lastIn: string | null = null;
    for (const m of activeThread.messages) {
      if (m.direction === "IN" && !m.isInternal) lastIn = m.sentAt;
    }
    if (!lastIn) {
      const fromList = threads.find((th) => th.id === activeThread.id)?.lastInboundAt ?? null;
      lastIn = fromList;
    }
    if (!lastIn) return { open: false, closesAt: null as Date | null };
    const closesAt = new Date(new Date(lastIn).getTime() + WINDOW_MS);
    return { open: closesAt.getTime() > now, closesAt };
  }, [activeThread, threads, now]);

  const windowClosed = windowInfo !== null && !windowInfo.open;
  const replyDisabled = sending || (composerMode === "reply" && windowClosed);

  /* ── Plantillas aprobadas de Meta (solo con la ventana CERRADA) ──
     Es justo al revés de como estaba: pasadas las 24 h el texto libre no se
     entrega y una plantilla aprobada es lo ÚNICO que WhatsApp acepta, así que es
     ahora cuando hacen falta. Se piden por hilo y NO entran en el polling de 5 s:
     el catálogo de la clínica no cambia mientras se lee una conversación, y cada
     consulta pega contra Meta. */
  const templatesThreadId =
    activeThread && activeThread.channel === "WHATSAPP" && windowClosed ? activeThread.id : null;

  useEffect(() => {
    if (!templatesThreadId) {
      // Dentro de ventana (o en otro canal) no hay nada que ofrecer. Se limpia
      // para que al saltar de conversación no queden a la vista —ni enviables—
      // las plantillas rellenadas con los datos del paciente anterior.
      setTplData(null);
      setTplError(null);
      setTplLoading(false);
      setPendingTemplate(null);
      return;
    }
    let cancelled = false;
    setTplLoading(true);
    setTplError(null);
    setTplData(null);
    setPendingTemplate(null);
    (async () => {
      try {
        const res = await fetch(`/api/inbox/threads/${templatesThreadId}/templates`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || t("inbox.client.tplSendFailed"));
        if (cancelled) return;
        // Se normaliza en la puerta: un 200 con el cuerpo a medias (o un HTML de
        // error colado como 200) reventaría el render al hacer options.map, y
        // tumbar el Inbox entero por una plantilla es un precio absurdo.
        setTplData({
          windowOpen: !!data.windowOpen,
          waConnected: !!data.waConnected,
          billingOk: !!data.billingOk,
          patientName: data.patientName ?? null,
          options: Array.isArray(data.options) ? data.options : [],
          unavailableReason: data.unavailableReason ?? null,
          manageHref: data.manageHref ?? "",
        });
      } catch (err) {
        if (!cancelled) {
          setTplError(err instanceof Error ? err.message : t("inbox.client.tplSendFailed"));
        }
      } finally {
        if (!cancelled) setTplLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [templatesThreadId, t]);

  /**
   * Vuelve a pedir el detalle de UN hilo concreto (no "el activo": el usuario
   * pudo saltar de conversación mientras la plantilla viajaba) y lo pinta solo
   * si sigue en pantalla. Tras enviar, el mensaje tiene que VERSE ya: esperar al
   * poll de 5 s es lo que hace que se pulse "enviar" dos veces, y la segunda
   * también se cobra.
   */
  const refreshThreadDetail = useCallback(async (threadId: string) => {
    try {
      const res = await fetch(`/api/inbox/threads/${threadId}`);
      if (!res.ok) return;
      const data = await res.json();
      setActiveThread((prev) => (prev && prev.id === threadId ? data.thread : prev));
    } catch {
      // silencioso: si falla, el polling repone el mensaje en el siguiente tick
    }
  }, []);

  const sendTemplate = useCallback(async () => {
    if (!activeThread || !pendingTemplate || tplSending) return;
    const threadId = activeThread.id;
    // Nombre para el toast: el del servidor manda (es el del paciente ligado al
    // hilo); si el hilo es huérfano, el del propio hilo (su teléfono/asunto).
    const name = tplData?.patientName?.trim() || threadName(activeThread);
    setTplSending(true);
    try {
      const res = await fetch(`/api/inbox/threads/${threadId}/templates`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: pendingTemplate.kind }),
      });
      const data = await res.json().catch(() => ({}));
      // El servidor ya devuelve el motivo en español: mostrarlo tal cual, nunca
      // el error crudo de Meta ni un genérico que no dice qué arreglar.
      if (!res.ok) throw new Error(data.error || t("inbox.client.tplSendFailed"));
      setPendingTemplate(null);
      toast.success(t("inbox.client.tplSent", { name }));
      followOwnSendRef.current = true;   // la plantilla la mandó el propio staff
      await refreshThreadDetail(threadId);
      void fetchThreads({ silent: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("inbox.client.tplSendFailed"));
    } finally {
      setTplSending(false);
    }
  }, [activeThread, pendingTemplate, tplSending, tplData, t, refreshThreadDetail, fetchThreads]);

  const cancelTemplate = useCallback(() => setPendingTemplate(null), []);

  /** Sufijo corto del chip apagado: un chip muerto sin motivo no se entiende. */
  const templateStateSuffix = useCallback(
    (state: InboxTemplateOption["state"]): string | null => {
      if (state === "pending") return t("inbox.client.tplStatePending");
      if (state === "rejected") return t("inbox.client.tplStateRejected");
      if (state === "missing") return t("inbox.client.tplStateMissing");
      return null;
    },
    [t],
  );

  /* ── Formatos de texto ── */

  const formatListTime = useCallback((iso: string): string => {
    const d = new Date(iso);
    const today = new Date();
    if (sameDay(d, today)) return formatClock(d);
    const yesterday = new Date(today.getTime() - 86_400_000);
    if (sameDay(d, yesterday)) return t("inbox.client.yesterday");
    const diffD = Math.floor((today.getTime() - d.getTime()) / 86_400_000);
    if (diffD < 7) return new Intl.DateTimeFormat("es-MX", { weekday: "short" }).format(d);
    return new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short" }).format(d);
  }, [t]);

  const formatWaiting = useCallback((ms: number): string => {
    const min = Math.floor(ms / 60_000);
    if (min < 60) return t("inbox.client.waitMinutes", { count: min });
    return t("inbox.client.waitHours", { count: Math.floor(min / 60) });
  }, [t]);

  const formatDayDivider = useCallback((iso: string): string => {
    const d = new Date(`${iso}T12:00:00`);
    const today = new Date();
    if (sameDay(d, today)) return t("inbox.client.today");
    const yesterday = new Date(today.getTime() - 86_400_000);
    if (sameDay(d, yesterday)) return t("inbox.client.yesterday");
    return new Intl.DateTimeFormat("es-MX", { weekday: "long", day: "numeric", month: "long" }).format(d);
  }, [t]);

  const formatCloses = useCallback((closesAt: Date): string => {
    const time = formatClock(closesAt);
    return sameDay(closesAt, new Date())
      ? t("inbox.client.windowClosesToday", { time })
      : t("inbox.client.windowClosesTomorrow", { time });
  }, [t]);

  // ws1-t1 (C-119): la hora y la fecha de la CLÍNICA, no las del navegador (a las 03:20 de México decía
  // «Buenos días» con el navegador en Nueva York, mientras Inicio decía «Buenas noches»).
  const greeting = useMemo(() => {
    const h = horaEnZona(new Date(), viewer.timezone);
    // C-119 (ronda final): los mismos cortes que Inicio (antes de las 6, «noches»).
    const franja = franjaDelDia(h);
    const key = franja === "manana" ? "inbox.client.goodMorning" : franja === "tarde" ? "inbox.client.goodAfternoon" : "inbox.client.goodEvening";
    return t(key, { name: viewer.firstName });
  }, [t, viewer.firstName, viewer.timezone]);

  const emptyDateLine = useMemo(() => {
    const zona = zonaValida(viewer.timezone);
    const d = new Intl.DateTimeFormat("es-MX", { weekday: "long", day: "numeric", month: "long", ...(zona ? { timeZone: zona } : {}) }).format(new Date());
    return `${d} · ${viewer.clinicName} · ${t("inbox.client.inboxToday")}`;
  }, [t, viewer.clinicName, viewer.timezone]);

  const folderTitle = folder === "snoozed"
    ? t("inbox.client.folderSnoozed")
    : folder === "sent"
    ? t("inbox.client.folderSent")
    : folder === "archived"
    ? t("inbox.client.folderArchived")
    : activeChannel
    ? t(CHANNEL_META[activeChannel].labelKey)
    : segment === "mine"
    ? t("inbox.client.assigneeMe")
    : segment === "unassigned"
    ? t("inbox.client.assigneeUnassigned")
    : t("inbox.client.folderInbox");

  const activePatient = activeThread?.patient ?? null;
  const channelMeta = activeThread ? CHANNEL_META[activeThread.channel] : null;
  const activeContact = activeThread
    ? activePatient?.phone ?? activePatient?.email ?? activeThread.externalId ?? null
    : null;

  const teamList = Array.isArray(team) ? team : [];

  /* ═══════════════════ Render ═══════════════════ */

  return (
    <div
      ref={pageRef}
      className={pulido ? `${styles.page} ${instrumentSans.variable}` : styles.page}
      data-narrow={narrowPanel ? "true" : undefined}
      data-roomy={roomyPanel ? "true" : undefined}
      data-mobile-sidebar-open={mobileSidebarOpen || undefined}
      data-mobile-detail-open={activeThreadId ? "true" : undefined}
      data-pulido={pulido ? "true" : undefined}
    >
      {mobileSidebarOpen && (
        <button
          type="button"
          aria-label={t("inbox.client.closePanel")}
          className={styles.mobileBackdrop}
          onClick={() => setMobileSidebarOpen(false)}
        />
      )}

      {/* ─── Col 1: Sidebar (drawer en <1200px) ─── */}
      <aside
        className={styles.sidebar}
        role={mobileSidebarOpen ? "dialog" : undefined}
        aria-modal={mobileSidebarOpen ? "true" : undefined}
        aria-label={t("inbox.client.channelsAndFolders")}
      >
        <div className={styles.sidebarTop}>
          <div className={styles.brandRow}>
            <span className={styles.brandIcon}><InboxIcon size={18} strokeWidth={1.9} aria-hidden /></span>
            {/* ws1-t1 (C-108): el mismo nombre que el menú. */}
            {t("sidebar.nav.inbox")}
          </div>
          {/* Sin "inbox.send" no se puede escribir a nadie: el botón no se
              pinta en vez de abrir un modal que acabaría en 403. */}
          {canSend && (
            <button type="button" className={styles.composeBtn} onClick={openCompose}>
              <SquarePen size={16} strokeWidth={2} aria-hidden /> {t("inbox.client.compose")}
              <kbd>C</kbd>
            </button>
          )}
        </div>

        <div className={styles.sidebarScroll}>
          <div className={styles.groupLabel}>{t("inbox.client.groupFolders")}</div>
          <div className={styles.navGroup}>
            {SYSTEM_FOLDERS.map((f) => {
              const isActive = folder === f.id && !activeChannel && segment === "all";
              return (
                <button
                  key={f.id}
                  type="button"
                  className={`${styles.navItem} ${isActive ? styles.navItemActive : ""}`}
                  onClick={() => handleFolderClick(f.id)}
                >
                  <span className={styles.navIcon}><f.icon size={16} strokeWidth={2} aria-hidden /></span>
                  <span className={styles.navLabel}>{t(f.labelKey)}</span>
                  {f.id === "inbox" && unreadAll > 0 && (
                    <span className={styles.navBadge}>{unreadAll}</span>
                  )}
                  {f.id === "snoozed" && snoozedToday > 0 && (
                    <span className={styles.navCount}>{t("inbox.client.snoozedTodayShort", { count: snoozedToday })}</span>
                  )}
                </button>
              );
            })}
          </div>

          <div className={styles.groupLabel}>{t("inbox.client.groupChannels")}</div>
          <div className={styles.navGroup}>
            {CANALES_DEL_FILTRO.map((ch) => {
              const meta = CHANNEL_META[ch];
              const c = counts.byChannel[ch] ?? 0;
              const isActive = activeChannel === ch;
              return (
                <button
                  key={ch}
                  type="button"
                  className={`${styles.navItem} ${isActive ? styles.navItemActive : ""}`}
                  style={{ ["--mf-ch-color" as never]: meta.color }}
                  onClick={() => handleChannelClick(ch)}
                >
                  <span className={styles.navDot} aria-hidden />
                  <span className={styles.navLabel}>{t(meta.labelKey)}</span>
                  {c > 0 && <span className={styles.navCount}>{c}</span>}
                </button>
              );
            })}
          </div>

          <div className={styles.groupLabel}>{t("inbox.client.groupAssignedTo")}</div>
          <div className={styles.navGroup}>
            <button
              type="button"
              className={`${styles.navItem} ${segment === "mine" ? styles.navItemActive : ""}`}
              onClick={() => handleSegmentClick(segment === "mine" ? "all" : "mine")}
            >
              <span className={styles.navIcon}><User size={16} strokeWidth={2} aria-hidden /></span>
              <span className={styles.navLabel}>{t("inbox.client.assigneeMe")}</span>
              {mineCount > 0 && <span className={styles.navCount}>{mineCount}</span>}
            </button>
            <button
              type="button"
              className={`${styles.navItem} ${segment === "unassigned" ? styles.navItemActive : ""}`}
              onClick={() => handleSegmentClick(segment === "unassigned" ? "all" : "unassigned")}
            >
              <span className={styles.navIcon}><UserX size={16} strokeWidth={2} aria-hidden /></span>
              <span className={styles.navLabel}>{t("inbox.client.assigneeUnassigned")}</span>
              {unassignedCount > 0 && <span className={styles.navBadgeAmber}>{unassignedCount}</span>}
            </button>
          </div>
        </div>

        <div className={styles.userBlock}>
          <div className={`${styles.userAvatar} ${styles.tone0}`}>{getInitials({ firstName: viewer.firstName, lastName: viewer.lastName })}</div>
          <div className={styles.userMeta}>
            <span className={styles.userName}>{`${viewer.firstName} ${viewer.lastName}`.trim()}</span>
            <span className={styles.userRole}>{viewer.clinicName}</span>
          </div>
        </div>
      </aside>

      {/* ─── Col 2: Lista ─── */}
      <section className={styles.listCol}>
        <div className={styles.listHeader}>
          <div className={styles.listTitleRow}>
            <button
              type="button"
              className={styles.mobileMenuBtn}
              onClick={() => setMobileSidebarOpen(true)}
              aria-label={t("inbox.client.openChannelsAndFolders")}
            >
              <Menu size={18} strokeWidth={2} aria-hidden />
            </button>
            <div className={styles.listTitleBox}>
              <span className={styles.listTitle}>{folderTitle}</span>
              {/* Mientras loadingList sigue en pie, visibleThreads.length y
                  unreadVisible valen 0 porque la lista todavía está vacía, no
                  porque no haya conversaciones: enseñar "0 · 0" ahí es enseñar
                  un cero que no es un dato. Se calla hasta tener respuesta. */}
              {!(pulido && loadingList) && (
                <span className={styles.listSub}>
                  {t("inbox.client.conversationsCount", { count: visibleThreads.length })}
                  {" · "}
                  {t("inbox.client.unreadCount", { count: unreadVisible })}
                </span>
              )}
            </div>
            <button
              type="button"
              className={`${styles.filterBtn} ${hasFilters ? styles.filterBtnActive : ""}`}
              onClick={clearFilters}
              title={hasFilters ? t("inbox.client.clearFilters") : t("inbox.client.filters")}
              aria-label={hasFilters ? t("inbox.client.clearFilters") : t("inbox.client.filters")}
            >
              <Filter size={15} strokeWidth={2} aria-hidden />
            </button>
            {/* El de la columna Carpetas vive en un cajón cuando el panel es
                estrecho: este queda siempre a mano (el CSS lo muestra solo
                entonces). Mismo permiso y misma acción que aquel. */}
            {canSend && (
              <button
                type="button"
                className={styles.composeHeaderBtn}
                onClick={openCompose}
                title={t("inbox.client.compose")}
                aria-label={t("inbox.client.compose")}
              >
                <Plus size={16} strokeWidth={2.4} aria-hidden />
              </button>
            )}
          </div>

          {/* Banner del filtro por paciente: sin él, llegar desde una ficha deja
              un Inbox que parece vacío o incompleto sin decir por qué, y sin
              forma evidente de volver a ver todas las conversaciones.
              Si todavía no sabemos el nombre (ni servidor ni hilos) se usa el
              título sin nombre en vez de dejar la preposición colgando —"…las
              conversaciones de ."—, que es lo que pasaría al interpolar vacío. */}
          {patientIdFilter && (
            <div className={styles.patientFilterBar}>
              <span className={styles.patientFilterIcon}>
                <User size={14} strokeWidth={2.2} aria-hidden />
              </span>
              <span className={styles.patientFilterText}>
                {patientFilterName
                  ? t("inbox.client.patientFilterTitle", { name: patientFilterName })
                  : t("inbox.client.emptyPatientThreads")}
              </span>
              <button type="button" className={styles.patientFilterClear} onClick={clearPatientFilter}>
                {t("inbox.client.patientFilterClear")}
              </button>
            </div>
          )}

          {(waitingThreads.length > 0 || quickFilter === "sla") && folder === "inbox" && (
            <button
              type="button"
              className={styles.slaBanner}
              onClick={() => setQuickFilter((prev) => (prev === "sla" ? null : "sla"))}
              aria-pressed={quickFilter === "sla"}
            >
              <span className={styles.slaIcon}><Clock size={16} strokeWidth={2} aria-hidden /></span>
              <span className={styles.slaTexts}>
                <span className={styles.slaTitle}>
                  {t("inbox.client.slaWaiting", { count: waitingThreads.length })}
                </span>
                <span className={styles.slaSub}>
                  {quickFilter === "sla" ? t("inbox.client.slaShowingOnly") : t("inbox.client.slaOver20")}
                </span>
              </span>
              <span className={styles.slaAction}>
                {quickFilter === "sla" ? t("inbox.client.slaClear") : t("inbox.client.slaFilter")}
              </span>
            </button>
          )}

          {quickFilter === "bot" && (
            <button
              type="button"
              className={styles.slaBanner}
              style={{ background: "var(--ib-teal-bg)", borderColor: "var(--ib-teal-border)" }}
              onClick={() => setQuickFilter(null)}
            >
              <span className={styles.slaIcon} style={{ color: "var(--ib-teal)" }}>
                <Bot size={16} strokeWidth={2} aria-hidden />
              </span>
              <span className={styles.slaTexts}>
                <span className={styles.slaTitle} style={{ color: "var(--ib-teal-deep)" }}>
                  {t("inbox.client.botFilterTitle")}
                </span>
              </span>
              <span className={styles.slaAction} style={{ color: "var(--ib-teal-deep)", borderColor: "var(--ib-teal-border)" }}>
                {t("inbox.client.slaClear")}
              </span>
            </button>
          )}

          <div className={styles.searchWrap}>
            <Search size={15} strokeWidth={2} aria-hidden className={styles.searchIcon} />
            <input
              type="text"
              className={styles.searchInput}
              placeholder={t("inbox.client.searchPlaceholder")}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </div>

          <div className={styles.segmented} role="group" aria-label={t("inbox.client.groupAssignedTo")}>
            <button
              type="button"
              className={`${styles.segment} ${segment === "all" ? styles.segmentActive : ""}`}
              onClick={() => handleSegmentClick("all")}
            >
              {t("inbox.client.segmentAll")}
              {!(pulido && loadingList) && <span className={styles.segmentCount}>{threads.length}</span>}
            </button>
            <button
              type="button"
              className={`${styles.segment} ${segment === "mine" ? styles.segmentActive : ""}`}
              onClick={() => handleSegmentClick("mine")}
            >
              {t("inbox.client.segmentMine")}
              {!(pulido && loadingList) && <span className={styles.segmentCount}>{mineCount}</span>}
            </button>
            <button
              type="button"
              className={`${styles.segment} ${segment === "unassigned" ? styles.segmentActive : ""}`}
              onClick={() => handleSegmentClick("unassigned")}
            >
              {t("inbox.client.segmentUnassigned")}
              {!(pulido && loadingList) && <span className={styles.segmentCount}>{unassignedCount}</span>}
            </button>
          </div>

          <div className={styles.chipsRow}>
            {CANALES_DEL_FILTRO.map((ch) => (
              <button
                key={ch}
                type="button"
                className={`${styles.chip} ${activeChannel === ch ? styles.chipActive : ""}`}
                onClick={() => handleChannelClick(ch)}
              >
                <span className={styles.chipDot} style={{ background: CHANNEL_META[ch].color }} aria-hidden />
                {t(CHANNEL_META[ch].labelKey)}
              </button>
            ))}
          </div>
        </div>

        {/* Vacío CON explicación cuando se llega filtrado por paciente: el
            genérico "sin conversaciones en bandeja de entrada" aquí es una
            mentira a medias —la bandeja puede estar llena y lo que falta es este
            paciente—. Y si ni teléfono tiene, el motivo es otro y se dice:
            esperar un WhatsApp que nunca podrá existir es tiempo perdido. */}
        <div className={styles.threadList}>
          {loadingList ? (
            <div className={styles.emptyList}>
              {pulido && (
                <InboxIcon size={28} strokeWidth={1.75} aria-hidden style={{ opacity: 0.25, marginBottom: 8 }} />
              )}
              {t("common.loading")}
            </div>
          ) : error ? (
            <div className={styles.emptyList} style={{ color: "var(--ib-red)" }}>{error}</div>
          ) : visibleThreads.length === 0 && patientIdFilter ? (
            <div className={styles.emptyList}>
              <InboxIcon size={36} strokeWidth={1.75} aria-hidden style={{ opacity: 0.3, marginBottom: 8 }} />
              <div className={styles.emptyPatientTitle}>{t("inbox.client.emptyPatientThreads")}</div>
              {patientFilterName && (
                <div className={styles.emptyPatientHint}>
                  {patientFilter && patientFilter.hasPhone === false
                    ? t("inbox.client.emptyPatientThreadsNoPhone", { name: patientFilterName })
                    : t("inbox.client.emptyPatientThreadsHint", { name: patientFilterName })}
                </div>
              )}
              {/* Aquí acababa el camino: se llegaba desde la ficha, no había
                  conversación y lo único que se ofrecía era "ver todas". Ahora
                  se puede EMPEZARLA — que es a lo que venía quien pulsó "Abrir
                  chat" en la ficha. Sin teléfono no se ofrece: no hay WhatsApp
                  posible y el texto de arriba ya lo explica. */}
              {canSend && patientFilter && patientFilter.hasPhone !== false && (
                <button
                  type="button"
                  className={`${styles.patientFilterClear} ${styles.emptyPatientAction}`}
                  onClick={openCompose}
                >
                  {t("inbox.compose.startCta")}
                </button>
              )}
              <button
                type="button"
                className={`${styles.patientFilterClear} ${styles.emptyPatientAction}`}
                onClick={clearPatientFilter}
              >
                {t("inbox.client.patientFilterClear")}
              </button>
            </div>
          ) : visibleThreads.length === 0 ? (
            <div className={styles.emptyList}>
              <InboxIcon size={36} strokeWidth={1.75} aria-hidden style={{ opacity: 0.3, marginBottom: 8 }} />
              <div>{t("inbox.client.emptyThreadsIn", { folder: folderTitle.toLowerCase() })}</div>
            </div>
          ) : (
            visibleThreads.map((th) => {
              const meta = CHANNEL_META[th.channel];
              const Icon = meta.icon;
              const isActive = th.id === activeThreadId;
              const isUnread = th.status === "UNREAD";
              const isSnoozed = th.status === "SNOOZED";
              const name = threadName(th);
              const wait = waitingMs(th, now);
              const waiting = wait !== null && wait > WAIT_THRESHOLD_MS;
              const preview = th.lastMessage
                ? (th.lastMessage.direction === "OUT" && th.botActive ? `${t("inbox.client.previewBotPrefix")} ` : "") + th.lastMessage.excerpt
                : th.subject;
              const showHumanChip = th.assignedTo !== null;
              const showBotChip = !showHumanChip && th.channel === "WHATSAPP" && th.botActive;
              // El bot pasó el hilo a una persona y nadie contestó (#4).
              const showEsperaPersona = !showHumanChip && !th.botActive && th.esperaPersona === true;
              const showUnattended = !showHumanChip && !showBotChip && !showEsperaPersona && isUnread;
              return (
                // div[role=button] y NO <button>: la X de archivar vive DENTRO de la
                // fila y un <button> anidado es HTML inválido (React revienta en la
                // hidratación). Enter/Espacio abren el hilo igual que un botón.
                <div
                  key={th.id}
                  role="button"
                  tabIndex={0}
                  className={[
                    styles.row,
                    isActive ? styles.rowSelected : "",
                    isUnread ? styles.rowUnread : "",
                    isSnoozed ? styles.rowSnoozed : "",
                  ].filter(Boolean).join(" ")}
                  onClick={() => setActiveThreadId(th.id)}
                  onKeyDown={(e) => {
                    // Solo la fila en sí: la X interior maneja sus propias teclas
                    // y su keydown burbujea hasta aquí.
                    if (e.target !== e.currentTarget) return;
                    if (e.key === "Enter" || e.key === " ") {
                      if (e.key === " ") e.preventDefault();
                      setActiveThreadId(th.id);
                    }
                  }}
                >
                  <span className={styles.avatarWrap}>
                    <span className={`${styles.avatar} ${toneFor(name)}`}>
                      {getInitials(th.patient, th.subject)}
                    </span>
                    <span
                      className={styles.channelBadge}
                      style={{ ["--mf-ch-color" as never]: meta.color }}
                      title={t(meta.labelKey)}
                    >
                      <Icon size={10} strokeWidth={2.4} aria-hidden />
                    </span>
                  </span>
                  <span className={styles.rowBody}>
                    <span className={styles.rowTop}>
                      <span className={styles.rowName}>{name}</span>
                      {waiting ? (
                        <span className={styles.rowWait}>
                          <Clock size={11} strokeWidth={2.4} aria-hidden />
                          {formatWaiting(wait)}
                        </span>
                      ) : (
                        <span className={styles.rowTime}>
                          {isSnoozed && <Clock size={11} strokeWidth={2} aria-hidden />}
                          {formatListTime(th.lastMessageAt)}
                        </span>
                      )}
                    </span>
                    <span className={styles.rowBottom}>
                      {th.lastMessage?.direction === "OUT" && !waiting && (
                        <span className={styles.rowCheck}>
                          <CheckCheck size={15} strokeWidth={2} aria-hidden />
                        </span>
                      )}
                      <span className={styles.rowPreview}>{preview}</span>
                      {th.tags.length > 0 && <span className={styles.tagPill}>{th.tags[0]}</span>}
                      {showUnattended && (
                        <span className={`${styles.stateChip} ${styles.stateChipAmber}`}>
                          <Pause size={10} strokeWidth={2.4} aria-hidden />
                          {t("inbox.client.chipUnattended")}
                        </span>
                      )}
                      {showEsperaPersona && (
                        <span className={`${styles.stateChip} ${styles.stateChipAmber}`} title={t("inbox.client.chipWaitsHumanTitle")}>
                          <User size={10} strokeWidth={2.4} aria-hidden />
                          {t("inbox.client.chipWaitsHuman")}
                        </span>
                      )}
                      {showBotChip && (
                        <span className={`${styles.stateChip} ${styles.stateChipBot}`}>
                          <Bot size={11} strokeWidth={2.2} aria-hidden />
                          {t("inbox.client.chipBotActive")}
                        </span>
                      )}
                      {showHumanChip && th.assignedTo && (() => {
                        // A quién está asignada: sus iniciales, como en la lista de
                        // chats del mockup. El nombre completo va en el title.
                        const quien = `${th.assignedTo.firstName} ${th.assignedTo.lastName}`.trim();
                        const rotulo = t("inbox.client.attendedByPill", { name: quien });
                        return (
                          <span className={`${styles.rowAssignee} ${toneFor(quien)}`} title={rotulo} aria-label={rotulo} role="img">
                            {getInitials(th.assignedTo)}
                          </span>
                        );
                      })()}
                      {isUnread && <span className={styles.unreadPill} aria-label={t("inbox.client.unreadAria")} />}
                    </span>
                  </span>
                  {/* Quitar de la lista = archivar (nunca borrar). En "archivados"
                      no se pinta: archivar lo archivado no hace nada. */}
                  {folder !== "archived" && (
                    <button
                      type="button"
                      className={styles.rowRemove}
                      aria-label={t("inbox.client.removeAria", { name })}
                      title={t("inbox.client.removeTitle")}
                      onClick={(e) => {
                        // Sin esto la X archiva Y abre la conversación.
                        e.stopPropagation();
                        void archiveFromList(th.id);
                      }}
                    >
                      <X size={14} strokeWidth={2.4} aria-hidden />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        {snoozedToday > 0 && folder === "inbox" && (
          <div className={styles.listFooter}>
            <Clock size={14} strokeWidth={2} aria-hidden />
            <span className={styles.listFooterText}>
              {t("inbox.client.snoozedReturnToday", { count: snoozedToday })}
            </span>
            <button type="button" className={styles.listFooterLink} onClick={() => handleFolderClick("snoozed")}>
              {t("inbox.client.view")}
            </button>
          </div>
        )}

        {canSend && (
          <button type="button" className={styles.fab} onClick={openCompose} aria-label={t("inbox.client.compose")}>
            <SquarePen size={22} strokeWidth={2} aria-hidden />
          </button>
        )}
      </section>

      {/* ─── Col 3: Conversación / panel vacío ─── */}
      <section className={styles.detailCol}>
        {!activeThread ? (
          loadingDetail ? (
            <div className={styles.emptyLoading}>{t("common.loading")}</div>
          ) : pulido && !stats ? (
            // `stats` todavía no llegó: sin conteos que enseñar, el saludo a
            // pantalla completa se veía como una pantalla rota, no como una
            // pantalla vacía. Mientras no hay nada útil que decir, se queda
            // chico y arriba — el contenido completo (abajo) vuelve en cuanto
            // stats resuelve, aunque sea con ceros reales.
            <div className={styles.emptyPanelCompact}>
              <div className={styles.emptyInnerCompact}>
                <div className={styles.greetTitleCompact}>{greeting}</div>
                <div className={styles.greetSub}>{emptyDateLine}</div>
              </div>
            </div>
          ) : (
            <div className={styles.emptyPanel}>
              <div className={styles.emptyInner}>
                <div>
                  <div className={styles.greetTitle}>{greeting}</div>
                  <div className={styles.greetSub}>{emptyDateLine}</div>
                </div>
                {stats && (
                  <div className={styles.statGrid}>
                    <div className={styles.statCard}>
                      <span className={`${styles.statIcon} ${styles.statIconRed}`}>
                        <Clock size={16} strokeWidth={2} aria-hidden />
                      </span>
                      <span className={styles.statNumber}>{stats.waitingOver20m}</span>
                      <span className={styles.statLabel}>{t("inbox.client.statWaitingLabel")}</span>
                      {stats.waitingOver20m > 0 && (
                        <button type="button" className={styles.statCta} onClick={openOldestWaiting}>
                          {t("inbox.client.statWaitingCta")}
                        </button>
                      )}
                    </div>
                    <div className={styles.statCard}>
                      <span className={`${styles.statIcon} ${styles.statIconGreen}`}>
                        <CheckCheck size={16} strokeWidth={2} aria-hidden />
                      </span>
                      <span className={styles.statNumber}>{stats.resolvedToday}</span>
                      <span className={styles.statLabel}>{t("inbox.client.statResolvedLabel")}</span>
                    </div>
                    <div className={styles.statCard}>
                      <span className={`${styles.statIcon} ${styles.statIconTeal}`}>
                        <Bot size={17} strokeWidth={2} aria-hidden />
                      </span>
                      <span className={styles.statNumber}>{stats.botAuto}</span>
                      <span className={styles.statLabel}>{t("inbox.client.statBotLabel")}</span>
                      {stats.botAuto > 0 && (
                        <button
                          type="button"
                          className={`${styles.statCta} ${styles.statCtaTeal}`}
                          onClick={() => setQuickFilter("bot")}
                        >
                          {t("inbox.client.statBotCta")}
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {waitingThreads.length > 0 && (
                  <div className={styles.needCard}>
                    <div className={styles.needHead}>
                      <span className={styles.needDot} aria-hidden />
                      <span className={styles.needTitle}>{t("inbox.client.needAttentionNow")}</span>
                    </div>
                    {waitingThreads.slice(0, 3).map((th) => {
                      const name = threadName(th);
                      const wait = waitingMs(th, now) ?? 0;
                      return (
                        <div key={th.id} className={styles.needRow}>
                          <span className={`${styles.needAvatar} ${toneFor(name)}`}>
                            {getInitials(th.patient, th.subject)}
                          </span>
                          <span className={styles.needInfo}>
                            <span className={styles.needName}>{name}</span>
                            <span className={styles.needMeta}>
                              {t(CHANNEL_META[th.channel].labelKey)} · {t("inbox.client.waitingFor", { time: formatWaiting(wait) })}
                            </span>
                          </span>
                          <button type="button" className={styles.needOpen} onClick={() => setActiveThreadId(th.id)}>
                            {t("inbox.client.open")}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className={styles.emptyFootnote}>{t("inbox.client.emptyFootnote")}</div>
              </div>
            </div>
          )
        ) : (
          <>
            <header className={styles.convHeader}>
              <button
                type="button"
                className={styles.mobileBackBtn}
                onClick={() => setActiveThreadId(null)}
                aria-label={t("inbox.client.backToList")}
              >
                <ArrowLeft size={20} strokeWidth={2} aria-hidden />
              </button>
              <span className={`${styles.convAvatar} ${toneFor(threadName(activeThread))}`}>
                {getInitials(activePatient, activeThread.subject)}
              </span>
              <div className={styles.convHeadInfo}>
                <div className={styles.convNameRow}>
                  <h2 className={styles.convName}>{threadName(activeThread)}</h2>
                  {activeThread.tags.length > 0 && (
                    <span className={styles.convTag}>{activeThread.tags[0]}</span>
                  )}
                </div>
                <div className={styles.convSub}>
                  {channelMeta && (
                    <channelMeta.icon size={12} strokeWidth={2.2} aria-hidden style={{ color: channelMeta.color }} />
                  )}
                  <span>
                    {/* En celular no cabe todo: el ícono ya dice el canal, así que
                        ahí manda el contacto (teléfono o correo) y se van el
                        nombre del canal y el conteo. */}
                    <span className={activeContact ? styles.convSubExtra : undefined}>
                      {channelMeta ? t(channelMeta.labelKey) : ""}
                      {activeContact ? " · " : ""}
                    </span>
                    {activeContact ?? ""}
                    <span className={styles.convSubExtra}>
                      {` · ${t("inbox.client.messageCount", { count: activeThread.messages.length })}`}
                    </span>
                  </span>
                </div>
              </div>
              <div className={styles.convActions}>
                <div className={styles.menuWrap}>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    title={t("inbox.client.snooze")}
                    aria-label={t("inbox.client.snooze")}
                    aria-expanded={openMenu === "snooze"}
                    onClick={() => setOpenMenu((m) => (m === "snooze" ? null : "snooze"))}
                  >
                    <Clock size={17} strokeWidth={1.9} aria-hidden />
                    <span className={styles.iconBtnLabel}>{t("inbox.client.snooze")}</span>
                  </button>
                  {openMenu === "snooze" && (
                    <div className={styles.menu} role="menu">
                      <div className={styles.menuLabel}>{t("inbox.client.snoozeUntil")}</div>
                      <button type="button" className={styles.menuItem} onClick={snoozeIn3h} role="menuitem">
                        <Clock size={14} strokeWidth={2} aria-hidden />
                        {t("inbox.client.snooze3h")}
                      </button>
                      <button type="button" className={styles.menuItem} onClick={snoozeTomorrow9} role="menuitem">
                        <Clock size={14} strokeWidth={2} aria-hidden />
                        {t("inbox.client.snoozeTomorrow")}
                      </button>
                      <button type="button" className={styles.menuItem} onClick={snoozeMonday9} role="menuitem">
                        <Clock size={14} strokeWidth={2} aria-hidden />
                        {t("inbox.client.snoozeMonday")}
                      </button>
                    </div>
                  )}
                </div>
                <div className={styles.menuWrap}>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    title={t("inbox.client.assign")}
                    aria-label={t("inbox.client.assign")}
                    aria-expanded={openMenu === "assign"}
                    onClick={() => {
                      setOpenMenu((m) => (m === "assign" ? null : "assign"));
                      void loadTeam();
                    }}
                  >
                    <UserPlus size={17} strokeWidth={1.9} aria-hidden />
                    <span className={styles.iconBtnLabel}>{t("inbox.client.assign")}</span>
                  </button>
                  {openMenu === "assign" && (
                    <div className={styles.menu} role="menu">
                      <div className={styles.menuLabel}>{t("inbox.client.assignTo")}</div>
                      <button
                        type="button"
                        className={`${styles.menuItem} ${activeThread.assignedToId === viewer.id ? styles.menuItemActive : ""}`}
                        onClick={() => assignTo({ id: viewer.id, firstName: viewer.firstName, lastName: viewer.lastName })}
                        role="menuitem"
                      >
                        <span className={`${styles.menuAvatar} ${toneFor(`${viewer.firstName} ${viewer.lastName}`)}`}>
                          {getInitials({ firstName: viewer.firstName, lastName: viewer.lastName })}
                        </span>
                        {t("inbox.client.assignMe")}
                      </button>
                      {activeThread.assignedToId && (
                        <button type="button" className={styles.menuItem} onClick={() => assignTo(null)} role="menuitem">
                          <UserX size={14} strokeWidth={2} aria-hidden />
                          {t("inbox.client.unassign")}
                        </button>
                      )}
                      {teamList
                        .filter((m) => m.id !== viewer.id)
                        .map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            className={`${styles.menuItem} ${activeThread.assignedToId === m.id ? styles.menuItemActive : ""}`}
                            onClick={() => assignTo(m)}
                            role="menuitem"
                          >
                            <span
                              className={
                                m.color
                                  ? `${styles.menuAvatar} ${styles.menuAvatarOwn}`
                                  : `${styles.menuAvatar} ${toneFor(`${m.firstName} ${m.lastName}`)}`
                              }
                              style={m.color ? { background: m.color } : undefined}
                            >
                              {getInitials(m)}
                            </span>
                            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
                              {m.firstName} {m.lastName}
                            </span>
                          </button>
                        ))}
                      {team === "error" && (
                        <div className={styles.menuEmpty}>{t("inbox.client.teamUnavailable")}</div>
                      )}
                      {team === null && <div className={styles.menuEmpty}>{t("common.loading")}</div>}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className={styles.resolveBtn}
                  onClick={resolveThread}
                  title={t("inbox.client.resolve")}
                  aria-label={t("inbox.client.resolve")}
                >
                  <Check size={16} strokeWidth={2.2} aria-hidden />
                  <span className={styles.resolveLabel}>{t("inbox.client.resolve")}</span>
                </button>
                <div className={styles.menuWrap}>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    title={t("inbox.client.moreOptions")}
                    aria-label={t("inbox.client.moreOptions")}
                    aria-expanded={openMenu === "more"}
                    onClick={() => setOpenMenu((m) => (m === "more" ? null : "more"))}
                  >
                    <MoreHorizontal size={18} strokeWidth={2.2} aria-hidden />
                  </button>
                  {openMenu === "more" && (
                    <div className={styles.menu} role="menu">
                      {activePatient && (
                        <a className={styles.menuItem} href={`/dashboard/patients/${activePatient.id}`} role="menuitem">
                          <ExternalLink size={14} strokeWidth={2} aria-hidden />
                          {t("inbox.client.viewRecord")}
                        </a>
                      )}
                      <button type="button" className={styles.menuItem} onClick={markUnread} role="menuitem">
                        <MailOpen size={14} strokeWidth={2} aria-hidden />
                        {t("inbox.client.markUnread")}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </header>
            {openMenu && (
              <button
                type="button"
                className={styles.menuBackdrop}
                aria-label={t("inbox.client.closePanel")}
                onClick={() => setOpenMenu(null)}
              />
            )}

            {/* Avisos de sistema: bot (WhatsApp) / quién atiende + ventana de 24 h,
                juntos y centrados sobre el tapiz. La ventana trae aquí también
                CUÁNDO cierra: antes eso vivía en una franja verde encima de la
                caja de escribir, que ya no existe. */}
            <div className={styles.stateStrip}>
              {activeThread.channel === "WHATSAPP" ? (
                activeThread.botActive ? (
                  <span className={`${styles.pill} ${styles.pillWithBtn}`}>
                    <Bot size={15} strokeWidth={2} aria-hidden className={styles.pillIconBot} />
                    <strong>{t("inbox.client.botAutoPill")}</strong>
                    <button type="button" className={styles.pillBtn} onClick={toggleBot}>
                      <Pause size={12} strokeWidth={2.2} aria-hidden />
                      {t("inbox.client.botPause")}
                    </button>
                  </span>
                ) : (
                  <span className={`${styles.pill} ${styles.pillWithBtn}`}>
                    <Pause size={14} strokeWidth={2.2} aria-hidden className={styles.pillIconAmber} />
                    <strong>
                      {activeThread.assignedTo
                        ? t("inbox.client.botPausedByPill", { name: `${activeThread.assignedTo.firstName} ${activeThread.assignedTo.lastName}`.trim() })
                        : t("inbox.client.botPausedPill")}
                    </strong>
                    <button type="button" className={styles.pillBtn} onClick={toggleBot}>
                      <Play size={12} strokeWidth={2.2} aria-hidden />
                      {t("inbox.client.botResume")}
                    </button>
                  </span>
                )
              ) : (
                <span className={styles.pill}>
                  <User size={14} strokeWidth={2.2} aria-hidden className={activeThread.assignedTo ? styles.pillIconBot : styles.pillIconAmber} />
                  <strong>
                    {activeThread.assignedTo
                      ? t("inbox.client.attendedByPill", { name: `${activeThread.assignedTo.firstName} ${activeThread.assignedTo.lastName}`.trim() })
                      : t("inbox.client.assigneeUnassigned")}
                  </strong>
                </span>
              )}
              {windowInfo && (
                windowInfo.open ? (
                  <span className={styles.pill}>
                    <span className={styles.pulseDot} aria-hidden />
                    <strong>{t("inbox.client.windowOpenPill")}</strong>
                    {windowInfo.closesAt && formatCloses(windowInfo.closesAt)}
                  </span>
                ) : (
                  <span className={`${styles.pill} ${styles.pillWrap}`}>
                    <span className={styles.redDot} aria-hidden />
                    <strong>{t("inbox.client.windowStripClosed")}</strong>
                  </span>
                )
              )}
            </div>

            {/* Mensajes */}
            <div className={styles.messagesWrap}>
              <div className={styles.messages} ref={messagesRef} onScroll={onMessagesScroll}>
                {/* Envoltura que mide cuánto ocupa el hilo (ver el ResizeObserver). */}
                <div className={styles.messagesInner} ref={messagesInnerRef}>
                  {loadingDetail ? (
                    <div className={styles.msgLoading}>{t("inbox.client.loadingMessages")}</div>
                  ) : activeThread.messages.length === 0 && activeLiveEvents.length === 0 ? (
                    <div className={styles.msgLoading}>{t("inbox.client.noMessagesYet")}</div>
                  ) : (
                    messagesByDay.map((g) => (
                      <div key={g.day} style={{ display: "contents" }}>
                        <div className={styles.dayWrap}>
                          <span className={styles.dayChip}>{formatDayDivider(g.day)}</span>
                        </div>
                        {g.items.map(({ m, first }) => {
                          if (m.isInternal) {
                            // «Ximena no la recibe»: con el nombre cuando lo hay.
                            return (
                              <div key={m.id} className={styles.noteCard}>
                                <div className={styles.noteHead}>
                                  <Lock size={13} strokeWidth={2.2} aria-hidden />
                                  <span className={styles.noteTitle}>{t("inbox.client.internalNote")}</span>
                                  <span>
                                    {activePatient?.firstName
                                      ? t("inbox.client.internalNoteOnlyTeam", { name: activePatient.firstName })
                                      : t("inbox.client.internalNoteOnlyTeamGeneric")}
                                  </span>
                                </div>
                                <div className={styles.noteBody}>{m.body}</div>
                                <div className={styles.noteFoot}>
                                  {/* ws1-t11 — una nota que escribió el sistema (externalId `sys:`) la firma DaleControl, no «Equipo». */}
                                  {m.sentBy
                                    ? `${m.sentBy.firstName} ${m.sentBy.lastName}`
                                    : m.externalId?.startsWith("sys:")
                                    ? t("inbox.client.genericOutLabel")
                                    : t("inbox.client.staff")}
                                  {" · "}
                                  {formatBubbleTime(m.sentAt)}
                                </div>
                              </div>
                            );
                          }
                          const groupCls = first ? `${styles.msgGroup} ${styles.msgFirst}` : styles.msgGroup;
                          // El marco se ajusta a lo que lleva dentro (ver frameOf): foto o
                          // video casi sin relleno, «no se puede ver» punteada, lo demás normal.
                          const frame = frameOf(m);
                          const frameCls =
                            frame.kind === "visual" ? styles.bubbleVisual : frame.kind === "unsupported" ? styles.bubbleUnsupported : "";
                          // Texto + hora. Bajo una foto (o en la punteada) van en su
                          // propio renglón con relleno: la burbuja ahí casi no tiene.
                          const textAndTime = (time: React.ReactNode) =>
                            frame.kind === "visual" || frame.kind === "unsupported" ? (
                              <div className={styles.bubbleCaption}>
                                {frame.text}
                                {time}
                              </div>
                            ) : (
                              <>
                                {frame.text}
                                {time}
                              </>
                            );
                          if (m.direction === "IN") {
                            return (
                              <div key={m.id} className={`${groupCls} ${styles.msgGroupIn}`}>
                                <div className={`${styles.bubble} ${styles.bubbleIn} ${frameCls}`}>
                                  {/* La foto / nota de voz / PDF va ENCIMA del texto, que
                                      queda debajo como pie de foto. Sin adjuntos devuelve
                                      null y la burbuja se ve igual que siempre. El aviso
                                      «Este mensaje no se puede ver aquí» también lo pinta
                                      MediaBubble: aquí solo va la frase que lo explica. */}
                                  <MediaBubble messageId={m.id} attachments={frame.attachments} />
                                  {textAndTime(<span className={styles.bubbleTime}>{formatBubbleTime(m.sentAt)}</span>)}
                                </div>
                              </div>
                            );
                          }
                          // OUT: staff desde el panel (sentBy) vs automático (sin sentBy).
                          // Dentro de los automáticos, los envíos de la plataforma
                          // (recordatorios, reseñas, recetas…) traen su origen en el
                          // externalId `sys:<kind>:…` y llevan etiqueta precisa; las
                          // respuestas del bot dicen «DaleBot», y el resto (eco del
                          // celular de la clínica) queda con el genérico «DaleControl».
                          const fromStaff = m.sentBy !== null;
                          const autoKind = fromStaff ? null : parseSystemKind(m.externalId);
                          const isBotReply = esRespuestaDelBot({ direction: m.direction, isInternal: m.isInternal, sentById: m.sentBy?.id ?? null, externalId: m.externalId });
                          const autoLabel = autoKind
                            ? t(`inbox.client.autoLabel.${autoKind}`)
                            : isBotReply && activeThread.channel === "WHATSAPP"
                              ? t("inbox.client.botLabel")
                              : t("inbox.client.genericOutLabel");
                          // 👍/👎 de «El bot aprende»: solo en respuestas del bot y con permiso.
                          const canRate = viewer.canTeachBot && activeThread.channel === "WHATSAPP" && isBotReply;
                          const bubbleEl = (
                            <div className={`${styles.bubble} ${styles.bubbleOut} ${frameCls}`}>
                              {/* Quién habla va DENTRO de la burbuja y solo en la
                                  primera de cada tanda (antes iba encima de cada una). */}
                              {first && (
                                fromStaff ? (
                                  <span className={`${styles.msgLabel} ${styles.msgLabelStaff}`}>
                                    <User size={13} strokeWidth={2} aria-hidden />
                                    {t("inbox.client.staffFromPanel", { name: `${m.sentBy!.firstName} ${m.sentBy!.lastName}`.trim() })}
                                  </span>
                                ) : activeThread.channel === "WHATSAPP" && (autoKind || isBotReply) ? (
                                  <span className={styles.msgLabel}>
                                    {autoKind ? (
                                      <Clock size={13} strokeWidth={2} aria-hidden />
                                    ) : (
                                      <Bot size={13} strokeWidth={2} aria-hidden />
                                    )}
                                    {autoLabel}
                                  </span>
                                ) : (
                                  <span className={`${styles.msgLabel} ${styles.msgLabelPlain}`}>{autoLabel}</span>
                                )
                              )}
                              <MediaBubble messageId={m.id} attachments={frame.attachments} />
                              {textAndTime(
                                <span className={styles.bubbleTime}>
                                  {formatBubbleTime(m.sentAt)}
                                  <DeliveryTick message={m} channel={activeThread.channel} t={t} />
                                </span>,
                              )}
                            </div>
                          );
                          return (
                            <div key={m.id} className={`${groupCls} ${styles.msgGroupOut}`}>
                              {/* ws1-t11: la clínica califica al bot (👎 = «así debió ser»).
                                  ws1-t9: los pulgares ya no van en un renglón propio bajo
                                  la burbuja (rompían la agrupación): ValorarRespuesta abraza
                                  la burbuja y los pone en una pastilla pegada a ella. */}
                              {canRate ? (
                                <ValorarRespuesta messageId={m.id} puedeEditar variante="burbuja" className={styles.bubbleRate}>
                                  {bubbleEl}
                                </ValorarRespuesta>
                              ) : (
                                bubbleEl
                              )}
                              {/* El motivo del fallo va FUERA de la burbuja: dentro
                                  competiría con el texto del mensaje y en un hilo
                                  largo se perdería. */}
                              {activeThread.channel === "WHATSAPP" && m.deliveryStatus === "FAILED" && (
                                <span className={styles.deliveryError}>
                                  <AlertCircle size={12} strokeWidth={2.2} aria-hidden />
                                  {describeDelivery(m, t)}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ))
                  )}
                  {activeLiveEvents.map((ev) => (
                    <div key={ev.id} className={styles.sysEvent}>
                      <span className={styles.sysEventPill}>
                        <Pause size={11} strokeWidth={2.2} aria-hidden />
                        {ev.text} · {formatBubbleTime(ev.at)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              {hasNewBelow && (
                <button
                  type="button"
                  className={styles.newBelow}
                  onClick={() => scrollToBottom("smooth")}
                >
                  <ArrowDown size={13} strokeWidth={2.4} aria-hidden />
                  {t("inbox.client.newMessagesBelow")}
                </button>
              )}
            </div>

            {/* Caja de escribir: barra con la cápsula y el botón redondo. El aviso
                de la ventana de 24 h ya no va aquí: está arriba, con el del bot. */}
            <div className={`${styles.composer} ${composerMode === "internal" ? styles.composerNote : ""}`}>
              <div className={styles.composerTop}>
                <div className={styles.composerTabs}>
                  <button
                    type="button"
                    className={`${styles.composerTab} ${composerMode === "reply" ? styles.composerTabActive : ""}`}
                    onClick={() => setComposerMode("reply")}
                    aria-pressed={composerMode === "reply"}
                  >
                    <MessageCircle size={14} strokeWidth={2} aria-hidden />
                    {t("inbox.client.tabReply")}
                  </button>
                  <button
                    type="button"
                    className={`${styles.composerTab} ${composerMode === "internal" ? styles.composerTabNoteActive : ""}`}
                    onClick={() => setComposerMode("internal")}
                    aria-pressed={composerMode === "internal"}
                  >
                    <Lock size={13} strokeWidth={2.2} aria-hidden />
                    {t("inbox.client.tabInternalNote")}
                  </button>
                </div>
                {composerMode === "internal" && (
                  <span className={styles.noteHint}>
                    <Lock size={12} strokeWidth={2.2} aria-hidden />
                    {t("inbox.client.noteHint")}
                  </span>
                )}

                {/* DENTRO de la ventana: los atajos de siempre. Son texto libre
                    que se pega en el recuadro —ni pasan por Meta ni cuestan— y por
                    eso ahora se llaman "atajos" y no "plantillas": confundirlos es
                    lo que hacía creer que el Inbox ya mandaba plantillas. */}
                {composerMode === "reply" && !windowClosed && (
                  <div className={`${styles.tplRow} ${styles.tplRowShortcuts}`}>
                    <span className={styles.tplLabel} title={t("inbox.client.tplShortcuts")}>
                      <Zap size={13} strokeWidth={2} aria-hidden />
                      <span className={styles.tplLabelText}>{t("inbox.client.tplShortcuts")}</span>
                    </span>
                    {(["tplConfirm", "tplLocation", "tplPostCare"] as const).map((k) => (
                      <button
                        key={k}
                        type="button"
                        className={styles.tplChip}
                        onClick={() => insertTemplate(t(`inbox.client.${k}Text`))}
                      >
                        {t(`inbox.client.${k}Label`)}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* FUERA de la ventana: las plantillas aprobadas de Meta, que es lo
                  único que WhatsApp entrega a estas alturas. Aquí SÍ están
                  habilitadas. */}
              {composerMode === "reply" && windowClosed && activeThread.channel === "WHATSAPP" && (
                <div className={styles.tplMetaBlock}>
                  <div className={styles.tplRow}>
                    <span className={styles.tplLabel}>
                      <ShieldCheck size={12} strokeWidth={2.2} aria-hidden />
                      <span>{t("inbox.client.tplMeta")}</span>
                    </span>
                    {tplLoading ? (
                      <span className={styles.tplMetaNote}>{t("inbox.client.tplLoading")}</span>
                    ) : tplError ? (
                      <span className={styles.tplMetaAlert}>{tplError}</span>
                    ) : tplData && tplData.unavailableReason ? (
                      <span className={styles.tplMetaAlert}>
                        {tplData.unavailableReason}{" "}
                        {tplData.manageHref && (
                          <Link href={tplData.manageHref} className={styles.tplManageLink}>
                            {t("inbox.client.tplManage")}
                          </Link>
                        )}
                      </span>
                    ) : tplData ? (
                      tplData.options.map((opt) => {
                        const blocked = opt.blockedReason !== null;
                        const suffix = blocked ? templateStateSuffix(opt.state) : null;
                        const chosen = pendingTemplate !== null && pendingTemplate.kind === opt.kind;
                        return (
                          <button
                            key={opt.kind}
                            type="button"
                            className={`${styles.tplChip} ${chosen ? styles.tplChipChosen : ""}`}
                            disabled={blocked || tplSending}
                            title={opt.blockedReason ?? undefined}
                            onClick={() => setPendingTemplate(opt)}
                          >
                            {t(opt.labelKey)}
                            {suffix && <span className={styles.tplChipState}> · {suffix}</span>}
                          </button>
                        );
                      })
                    ) : null}
                  </div>

                  {/* El coste va a la vista, no en un tooltip: cada plantilla se
                      la cobra Meta a la clínica y eso cambia la decisión. */}
                  {tplData && tplData.unavailableReason === null && (
                    <div className={styles.tplMetaHint}>{t("inbox.client.tplMetaHint")}</div>
                  )}

                  {pendingTemplate && pendingTemplate.preview && (
                    <div className={styles.tplPreview}>
                      <div className={styles.tplPreviewTitle}>{t("inbox.client.tplPreviewTitle")}</div>
                      <div className={styles.tplPreviewBody}>{pendingTemplate.preview}</div>
                      <div className={styles.tplPreviewActions}>
                        <button
                          type="button"
                          className={styles.tplSendBtn}
                          onClick={sendTemplate}
                          disabled={tplSending}
                        >
                          <Send size={13} strokeWidth={2.2} aria-hidden />
                          {tplSending ? t("inbox.client.tplSending") : t("inbox.client.tplSend")}
                        </button>
                        <button
                          type="button"
                          className={styles.tplCancelBtn}
                          onClick={cancelTemplate}
                          disabled={tplSending}
                        >
                          {t("inbox.client.tplCancel")}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Sigue siendo cierto y no contradice a los chips: el aviso habla
                  del TEXTO LIBRE, que ahí abajo continúa deshabilitado. */}
              {composerMode === "reply" && windowClosed && (
                <div className={styles.oowNotice}>{t("inbox.client.outOfWindowNotice")}</div>
              )}

              <div className={styles.composerMain}>
                <div className={styles.capsule}>
                  {/* ws1-t11 — el clip: elegir/arrastrar/pegar, vista previa y envío viven en
                      MediaAttach; aquí solo se le da el sitio y la clase del botón de la
                      cápsula. Apagado (ventana cerrada, nota interna, canal sin archivos,
                      sin permiso) dice por qué al pasar el cursor. Los otros adornos
                      apagados (emoji, audio, agendar, mencionar) se quitaron: no hacían nada. */}
                  <MediaAttach
                    threadId={activeThread.id}
                    channel={activeThread.channel}
                    windowOpen={!windowClosed}
                    canSend={canSend}
                    mode={composerMode === "internal" ? "internal" : "reply"}
                    patientName={activePatient?.firstName}
                    caption={composerText}
                    className={styles.composerIconBtn}
                    onSent={onAttachmentSent}
                  />
                  <div className={styles.textareaWrap}>
                    <textarea
                      ref={composerRef}
                      className={styles.textarea}
                      rows={1}
                      placeholder={
                        composerMode === "internal"
                          ? t("inbox.client.placeholderInternalNote")
                          : activePatient
                          ? t("inbox.client.placeholderReplyFor", { name: activePatient.firstName })
                          : t("inbox.client.placeholderReply")
                      }
                      aria-label={
                        composerMode === "internal"
                          ? t("inbox.client.placeholderInternalNote")
                          : t("inbox.client.placeholderReply")
                      }
                      value={composerText}
                      onChange={(e) => setComposerText(e.target.value)}
                      onKeyDown={handleKey}
                      disabled={sending || (composerMode === "reply" && windowClosed)}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  className={`${styles.sendBtn} ${composerMode === "internal" ? styles.sendBtnNote : ""}`}
                  onClick={sendReply}
                  disabled={!composerText.trim() || replyDisabled}
                  title={
                    composerMode === "internal"
                      ? t("inbox.client.saveNote")
                      : `${t("common.send")} · ${t("inbox.client.enterToSend")}`
                  }
                >
                  {composerMode === "internal" ? (
                    <Lock size={18} strokeWidth={2} aria-hidden />
                  ) : (
                    <Send size={19} strokeWidth={1.9} aria-hidden />
                  )}
                  <span className={styles.sendLabel}>
                    {sending
                      ? t("inbox.client.sending")
                      : composerMode === "internal"
                      ? t("inbox.client.saveNote")
                      : t("common.send")}
                  </span>
                </button>
              </div>
            </div>
          </>
        )}
      </section>

      {/* Iniciar conversación. Se monta solo al pedirlo: su GET consulta citas y
          saldo del paciente, y no tiene por qué correr al abrir el Inbox.
          Si se llegó filtrado por un paciente (?patientId= desde su ficha) ese
          va de partida, pero SÍ se puede cambiar: aquí el filtro es una vista,
          no el expediente de nadie. */}
      {composeOpen && (
        <StartConversationModal
          open={composeOpen}
          onOpenChange={setComposeOpen}
          patient={
            patientFilter && patientFilter.hasPhone !== false
              ? { id: patientFilter.id, name: patientFilterName || patientFilter.name }
              : null
          }
          onSent={openThreadFromCompose}
          onOpenThread={openThreadFromCompose}
        />
      )}
    </div>
  );
}
