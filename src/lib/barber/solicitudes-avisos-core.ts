/**
 * ═══════════════════════════════════════════════════════════════════════
 * DaleControl BARBER — SOLICITUDES QUE NO SE QUEDAN COLGADAS (piezas puras).
 * ws6-t6, 28-nov-2026 (revisión completa, grave 2 / t1-M1). Lo decidió Rafael:
 *
 *   · En modo «Las apruebo yo», al dueño le llega un aviso a los 15 min de
 *     una solicitud sin contestar y otro 2 h antes de la cita, por el canal
 *     de Configuración → Notificaciones (correo a los dueños; WhatsApp a su
 *     número solo si lo encendió ahí).
 *   · Al llegar su hora, la solicitud VENCE: sale de Pendientes a Resueltas
 *     como «Venció sin respuesta» y ya no se puede aceptar (booking.ts).
 *   · Si la barbería tiene WhatsApp conectado, al cliente le llega «No
 *     alcanzamos a confirmarte, elige otra hora: <liga>».
 *
 * Aquí solo las reglas (qué aviso toca y con qué palabras), sin base ni
 * red: las prueba __tests__/solicitudes-avisos-core.test.ts. El que lee la
 * base y manda es solicitudes-avisos.ts, y lo corre el cron de 5 min de
 * /api/barber/whatsapp/dispatch.
 * ═══════════════════════════════════════════════════════════════════════
 */
import { escapeHtml, noticeShopLabel } from "@/lib/barber/pedido-avisos-core";

/** Los avisos, uno por fila de barber_request_notices (con su canal). */
export type RequestNoticeKind = "OWNER_15M" | "OWNER_2H" | "CLIENT_EXPIRED";
export type RequestNoticeChannel = "EMAIL" | "WHATSAPP";
export type RequestNoticeStatus = "SENDING" | "SENT" | "FAILED" | "SKIPPED";

/** «Sin contestar»: a los 15 min de entrar. */
export const REQUEST_UNANSWERED_MS = 15 * 60 * 1000;
/** «Antes de la cita»: 2 h antes de su hora. */
export const REQUEST_BEFORE_MS = 2 * 60 * 60 * 1000;
/**
 * Si el aviso de 15 min salió hace menos de esto, el de 2 h ya no se manda:
 * dos correos casi seguidos por lo mismo no ayudan (pasa con las que entran
 * poco antes de su hora).
 */
export const REQUEST_REPEAT_GAP_MS = 30 * 60 * 1000;
/**
 * Al cliente se le avisa de una vencida solo si venció hace poco. Si el cron
 * estuvo parado (o al estrenar esto), las vencidas viejas NO reciben un
 * «elige otra hora» de días después.
 */
export const REQUEST_EXPIRED_NOTICE_MAX_MS = 6 * 60 * 60 * 1000;

/** ¿Venció sin respuesta? PENDIENTE y su hora ya llegó. */
export function isRequestExpired(r: { status: string; startAt: Date }, now: Date): boolean {
  return r.status === "PENDING" && r.startAt.getTime() < now.getTime();
}

export interface OwnerNoticePlan {
  /** El aviso que sale en esta pasada (uno a la vez), o null. */
  send: "OWNER_15M" | "OWNER_2H" | null;
  /** Los que se marcan como ya atendidos sin mandar (con el porqué). */
  skip: Array<{ kind: "OWNER_15M" | "OWNER_2H"; reason: string }>;
}

/**
 * Qué aviso al dueño toca para una solicitud PENDIENTE que todavía no llega
 * a su hora. `done` = los avisos ya reclamados, con su fecha.
 *
 *   · 15 min después de entrar → OWNER_15M.
 *   · A 2 h de la cita (y con al menos 15 min de vida) → OWNER_2H.
 *   · Si tocan los dos a la vez (entró a menos de 2 h 15 min de su hora),
 *     sale UNO, el de 2 h, y el de 15 min se marca saltado.
 *   · Si el de 15 min salió hace menos de 30 min, el de 2 h se salta.
 */
export function planOwnerNotice(args: {
  createdAt: Date;
  startAt: Date;
  now: Date;
  done: ReadonlyMap<string, Date>;
}): OwnerNoticePlan {
  const now = args.now.getTime();
  const start = args.startAt.getTime();
  const plan: OwnerNoticePlan = { send: null, skip: [] };
  if (start <= now) return plan; // ya venció: eso es otro aviso (al cliente)
  if (now - args.createdAt.getTime() < REQUEST_UNANSWERED_MS) return plan;

  const has15 = args.done.has("OWNER_15M");
  const has2h = args.done.has("OWNER_2H");
  const due2h = !has2h && start - now <= REQUEST_BEFORE_MS;

  if (due2h) {
    const at15 = args.done.get("OWNER_15M");
    if (at15 && now - at15.getTime() < REQUEST_REPEAT_GAP_MS) {
      plan.skip.push({ kind: "OWNER_2H", reason: "el aviso de 15 min acaba de salir" });
      return plan;
    }
    plan.send = "OWNER_2H";
    if (!has15) plan.skip.push({ kind: "OWNER_15M", reason: "salió junto con el de 2 h" });
    return plan;
  }
  if (!has15) plan.send = "OWNER_15M";
  return plan;
}

/** ¿Toca escribirle al cliente que su solicitud venció? */
export function shouldNotifyClientExpired(args: { startAt: Date; now: Date; done: ReadonlyMap<string, Date> }): boolean {
  if (args.done.has("CLIENT_EXPIRED")) return false;
  const late = args.now.getTime() - args.startAt.getTime();
  return late >= 0 && late <= REQUEST_EXPIRED_NOTICE_MAX_MS;
}

// ── Palabras ────────────────────────────────────────────────────────────

/** «jueves 4 de diciembre, 5:00 p.m.» en la zona de la barbería. */
export function requestWhen(startAt: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("es-MX", {
      timeZone: timezone,
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(startAt);
  } catch {
    return startAt.toISOString();
  }
}

/** La liga pública para reservar otra vez (`/b/<slug>/reservar`). */
export function rebookUrl(siteUrl: string, slug: string): string {
  return `${siteUrl.replace(/\/+$/, "")}/b/${encodeURIComponent(slug)}/reservar`;
}

/**
 * Lo que le llega al cliente cuando su solicitud vence. Las palabras de
 * Rafael: «No alcanzamos a confirmarte, elige otra hora: <liga>».
 */
export function clientExpiredText(args: { shopName: string; startAt: Date; timezone: string; url: string }): string {
  const when = requestWhen(args.startAt, args.timezone);
  return `${args.shopName}: no alcanzamos a confirmarte tu cita del ${when}. Elige otra hora: ${args.url}`;
}

export interface OwnerRequestNotice {
  subject: string;
  html: string;
  text: string;
  /** El mismo aviso, corto, para el WhatsApp del dueño. */
  whatsapp: string;
}

/** El aviso al dueño (correo + texto corto de WhatsApp). */
export function buildOwnerRequestNotice(args: {
  kind: "OWNER_15M" | "OWNER_2H";
  clientName: string;
  services: string[];
  startAt: Date;
  timezone: string;
  shopName: string;
  branchName?: string | null;
  panelUrl: string;
}): OwnerRequestNotice {
  const shop = noticeShopLabel(args.shopName, args.branchName);
  const when = requestWhen(args.startAt, args.timezone);
  const who = args.clientName.trim() || "Un cliente";
  const what = args.services.filter(Boolean).join(" + ");
  const soon = args.kind === "OWNER_2H";

  const subject = (soon
    ? `En 2 horas: ${who} sigue esperando tu respuesta — ${shop}`
    : `Solicitud sin contestar: ${who} — ${shop}`
  ).replace(/[\r\n]+/g, " ").slice(0, 180);
  const heading = soon ? "Una solicitud sigue sin respuesta y su cita es pronto" : "Tienes una solicitud de reserva sin contestar";
  const lead = soon
    ? `${who} pidió cita para el ${when} y todavía no le contestas. Si no la aceptas antes de esa hora, vence sola y le avisamos que elija otra.`
    : `${who} pidió cita para el ${when}. Acéptala o recházala en Solicitudes: mientras tanto el horario sigue apartado.`;
  const why =
    "Te llega porque tus reservas pasan por Solicitudes (Configuración → Reservas en línea → «Las apruebo yo»). Si eliges «Las reservas entran solas», ya no hace falta contestar.";

  const dato = (label: string, value: string) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#6F6153;font-size:13px;white-space:nowrap;vertical-align:top;">${escapeHtml(label)}</td>` +
    `<td style="padding:4px 0;color:#1F1611;font-size:14px;font-weight:600;">${escapeHtml(value)}</td></tr>`;

  const html = `<!doctype html>
<html lang="es">
<body style="margin:0;padding:32px 16px;background:#F4ECE1;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#1F1611;">
  <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #E6DACB;border-radius:14px;padding:32px 28px;">
    <div style="font-size:13px;font-weight:700;letter-spacing:0.04em;color:#7A4323;margin-bottom:18px;">${escapeHtml(shop)}</div>
    <h1 style="font-size:22px;line-height:1.3;margin:0 0 10px 0;color:#1F1611;">${escapeHtml(heading)}</h1>
    <p style="font-size:15px;line-height:1.55;margin:0 0 20px 0;color:#4A3D33;">${escapeHtml(lead)}</p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 18px 0;">
      ${dato("Cliente", who)}
      ${dato("Cuándo", when)}
      ${what ? dato("Servicio", what) : ""}
    </table>
    <div style="margin:26px 0 22px 0;">
      <a href="${escapeHtml(args.panelUrl)}" style="display:inline-block;padding:13px 26px;background:#8B4E26;color:#FFFFFF;font-size:15px;font-weight:700;text-decoration:none;border-radius:10px;">Contestar la solicitud</a>
    </div>
    <p style="font-size:12px;line-height:1.5;margin:0;color:#6F6153;">${escapeHtml(why)}</p>
  </div>
</body>
</html>`;

  const text =
    `${heading}\n\n${lead}\n\nCliente: ${who}\nCuándo: ${when}\n` +
    (what ? `Servicio: ${what}\n` : "") +
    `\nContestar la solicitud: ${args.panelUrl}\n\n${why}`;

  const whatsapp = soon
    ? `⏰ ${shop}: ${who} sigue esperando respuesta para el ${when}. Si no la aceptas antes, vence sola. Contéstala aquí: ${args.panelUrl}`
    : `📅 ${shop}: tienes una solicitud sin contestar de ${who} para el ${when}. Contéstala aquí: ${args.panelUrl}`;

  return { subject, html, text, whatsapp };
}

export const REQUEST_NOTICE_PANEL_PATH = "/barber/solicitudes";
