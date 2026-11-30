/**
 * Email sender wrapper — stub seguro hasta que haya transport configurado.
 *
 * Si RESEND_API_KEY existe, usa Resend. Si no, hace console.log del email
 * que se enviaría (útil para desarrollo y para registrar intent antes de
 * conectar el provider).
 *
 * Fallará "silenciosamente" (no rompe el signup) — errores se loguean pero no se tiran.
 */

type EmailPayload = {
  to: string;
  subject: string;
  html: string;
  /** Texto plano opcional (fallback). */
  text?: string;
};

/**
 * Devuelve `{ delivered }` para que quien llame pueda distinguir un envío
 * real de un stub/error sin romperse: `delivered` es `false` cuando no hay
 * transporte configurado o el provider falla, `true` solo si Resend aceptó
 * el correo. Los llamadores que ignoran el retorno siguen funcionando igual.
 */
export async function sendEmail(payload: EmailPayload): Promise<{ delivered: boolean }> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM ?? "DaleControl <no-reply@dalecontrol.com>";

  if (!key) {
    // Stub: log en desarrollo y en producción hasta que se configure el provider.
    // eslint-disable-next-line no-console
    console.log(
      `[email stub] would send to ${payload.to}: "${payload.subject}"\n` +
        `  (configure RESEND_API_KEY para enviar de verdad)`,
    );
    return { delivered: false };
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [payload.to],
        subject: payload.subject,
        html: payload.html,
        text: payload.text,
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error("[email] Resend API error:", res.status, body);
      return { delivered: false };
    }
    return { delivered: true };
  } catch (err) {
    console.error("[email] transport error:", err);
    return { delivered: false };
  }
}

/**
 * Guía de inicio del Centro de Ayuda (artículo 1.1, público: el correo se abre
 * sin sesión). Va en los dos correos de bienvenida: el del registro y el de
 * «Plan activado» (ws1-t1, 25-nov-2026).
 */
const GUIA_DE_INICIO_URL = `${(process.env.NEXT_PUBLIC_SITE_URL ?? "https://www.dalecontrol.com").replace(/\/+$/, "")}/ayuda/primeros-pasos`;

function botonGuiaDeInicio(): string {
  return `
    <a href="${GUIA_DE_INICIO_URL}" style="display: inline-block; padding: 11px 20px; border: 1px solid rgba(167,139,250,0.45); color: #c4b5fd; font-weight: 600; text-decoration: none; border-radius: 10px; font-size: 14px; margin: 0 0 28px 0;">
      Ver la guía de inicio
    </a>`;
}

/**
 * Email de bienvenida post-signup (modelo sin prueba gratis: se paga para activar).
 */
export async function sendWelcomeEmail(opts: {
  email: string;
  firstName: string;
  clinicName: string;
  trialEndsAt: Date;
  dashboardUrl: string;
}) {
  const { email, firstName, clinicName, dashboardUrl } = opts;

  const html = `
<!doctype html>
<html lang="es">
<body style="font-family: system-ui, -apple-system, sans-serif; background: #0b0815; color: #f5f5f7; margin: 0; padding: 40px 20px;">
  <div style="max-width: 560px; margin: 0 auto; background: #121020; border: 1px solid rgba(255,255,255,0.08); border-radius: 14px; padding: 40px 32px;">
    <div style="font-size: 22px; font-weight: 600; letter-spacing: -0.02em; color: #a78bfa; margin-bottom: 20px;">
      DaleControl
    </div>
    <h1 style="font-size: 24px; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 12px 0; color: #f5f5f7;">
      ¡Bienvenido${firstName ? `, ${firstName}` : ""}! 🎉
    </h1>
    <p style="font-size: 15px; color: rgba(245,245,247,0.7); line-height: 1.55; margin: 0 0 24px 0;">
      Tu cuenta de DaleControl está lista y tu clínica <strong style="color: #f5f5f7;">${clinicName}</strong> ya puede empezar a operar.
    </p>

    <div style="padding: 18px 20px; background: rgba(124,58,237,0.1); border: 1px solid rgba(124,58,237,0.3); border-radius: 10px; margin: 24px 0;">
      <div style="font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: #a78bfa; font-weight: 600; margin-bottom: 6px;">
        Activa tu plan
      </div>
      <div style="font-size: 14px; color: rgba(245,245,247,0.85); line-height: 1.5;">
        Elige tu plan para activar tu cuenta y desbloquear todos los módulos.
      </div>
    </div>

    <a href="${dashboardUrl}" style="display: inline-block; padding: 14px 28px; background: linear-gradient(180deg, #8b5cf6, #7c3aed); color: #fff; font-weight: 600; text-decoration: none; border-radius: 10px; font-size: 15px; margin: 8px 0 32px 0;">
      Ir al dashboard →
    </a>
    <br />${botonGuiaDeInicio()}

    <div style="font-size: 13px; color: rgba(245,245,247,0.6); line-height: 1.6;">
      <div style="font-weight: 600; color: rgba(245,245,247,0.85); margin-bottom: 10px;">Tips para empezar:</div>
      <ul style="margin: 0; padding-left: 20px;">
        <li>Agrega tu primer paciente desde el módulo <em>Pacientes</em>.</li>
        <li>Agenda tu primera cita con la integración de WhatsApp.</li>
        <li>Configura tu RFC emisor si vas a facturar CFDI.</li>
        <li>Invita a tu equipo según tu plan.</li>
      </ul>
    </div>

    <hr style="border: none; border-top: 1px solid rgba(255,255,255,0.08); margin: 28px 0;" />

    <div style="font-size: 11px; color: rgba(245,245,247,0.4); line-height: 1.5;">
      ¿Tienes dudas? Responde este correo o escríbenos a
      <a href="mailto:soporte@dalecontrol.com" style="color: #a78bfa;">soporte@dalecontrol.com</a>.
      <br /><br />
      DaleControl — Software médico 🇲🇽
    </div>
  </div>
</body>
</html>`;

  const text =
    `¡Bienvenido${firstName ? `, ${firstName}` : ""}!\n\n` +
    `Tu cuenta de DaleControl está lista y tu clínica "${clinicName}" ya puede empezar a operar.\n\n` +
    `Activa tu plan para empezar a usar todos los módulos.\n\n` +
    `Accede a tu dashboard: ${dashboardUrl}\n\n` +
    `Guía de inicio: ${GUIA_DE_INICIO_URL}\n\n` +
    `Tips para empezar:\n` +
    `• Agrega tu primer paciente desde Pacientes\n` +
    `• Agenda tu primera cita con WhatsApp\n` +
    `• Configura tu RFC emisor para CFDI\n` +
    `• Invita a tu equipo\n\n` +
    `¿Dudas? soporte@dalecontrol.com\n` +
    `DaleControl — Software médico MX`;

  await sendEmail({
    to: email,
    subject: "Bienvenido a DaleControl · Activa tu plan",
    html,
    text,
  });
}

/* ── Página personal del socio afiliado ─────────────────────────────────────
   Los dos avisos de la moderación de /socio/<slug>. Mismo envoltorio oscuro y
   con marca que el resto de las plantillas del repo; lo único que cambia es el
   cuerpo. Ninguno lanza: sendEmail ya traga sus propios errores, así que un
   fallo del correo nunca revierte una aprobación que ya está en la base. */

/** Envoltorio compartido de los dos correos de la página de socio. */
function affiliatePageEmailShell(opts: {
  heading: string;
  intro: string;
  block?: { label: string; body: string; danger?: boolean };
  ctaHref: string;
  ctaText: string;
  outro?: string;
}): string {
  const { heading, intro, block, ctaHref, ctaText, outro } = opts;
  const accent = block?.danger ? "220,38,38" : "124,58,237";
  const accentInk = block?.danger ? "#fca5a5" : "#a78bfa";

  return `
<!doctype html>
<html lang="es">
<body style="font-family: system-ui, -apple-system, sans-serif; background: #0b0815; color: #f5f5f7; margin: 0; padding: 40px 20px;">
  <div style="max-width: 560px; margin: 0 auto; background: #121020; border: 1px solid rgba(255,255,255,0.08); border-radius: 14px; padding: 40px 32px;">
    <div style="font-size: 22px; font-weight: 600; letter-spacing: -0.02em; color: #a78bfa; margin-bottom: 20px;">
      DaleControl
    </div>
    <h1 style="font-size: 24px; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 12px 0; color: #f5f5f7;">
      ${heading}
    </h1>
    <p style="font-size: 15px; color: rgba(245,245,247,0.7); line-height: 1.55; margin: 0 0 24px 0;">
      ${intro}
    </p>

    ${
      block
        ? `<div style="padding: 18px 20px; background: rgba(${accent},0.1); border: 1px solid rgba(${accent},0.3); border-radius: 10px; margin: 24px 0;">
      <div style="font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: ${accentInk}; font-weight: 600; margin-bottom: 6px;">
        ${block.label}
      </div>
      <div style="font-size: 14px; color: rgba(245,245,247,0.85); line-height: 1.5; white-space: pre-line;">${block.body}</div>
    </div>`
        : ""
    }

    <a href="${ctaHref}" style="display: inline-block; padding: 14px 28px; background: linear-gradient(180deg, #8b5cf6, #7c3aed); color: #fff; font-weight: 600; text-decoration: none; border-radius: 10px; font-size: 15px; margin: 8px 0 32px 0;">
      ${ctaText} →
    </a>

    ${
      outro
        ? `<div style="font-size: 13px; color: rgba(245,245,247,0.6); line-height: 1.6;">${outro}</div>
    <hr style="border: none; border-top: 1px solid rgba(255,255,255,0.08); margin: 28px 0;" />`
        : `<hr style="border: none; border-top: 1px solid rgba(255,255,255,0.08); margin: 28px 0;" />`
    }

    <div style="font-size: 11px; color: rgba(245,245,247,0.4); line-height: 1.5;">
      ¿Dudas? Escríbenos desde Soporte en tu panel de afiliado.
      <br /><br />
      DaleControl — Software médico 🇲🇽
    </div>
  </div>
</body>
</html>`;
}

/** Su página quedó publicada. */
export async function sendAffiliatePageApprovedEmail(opts: {
  email: string;
  name: string;
  pageUrl: string;
}): Promise<void> {
  const { email, name, pageUrl } = opts;
  const firstName = String(name || "").trim().split(/\s+/)[0] ?? "";
  const hi = firstName ? `, ${firstName}` : "";

  const html = affiliatePageEmailShell({
    heading: "Tu página ya está publicada ✅",
    intro: `Listo${hi}: revisamos los cambios de tu página de socio y ya están en línea. Cualquiera que entre a tu enlace verá tu foto y tu presentación.`,
    ctaHref: pageUrl,
    ctaText: "Ver mi página",
    outro:
      "Si más adelante quieres cambiar algo, edítalo desde <strong style=\"color: rgba(245,245,247,0.85);\">Mi página</strong> en tu panel. Cada cambio vuelve a pasar por revisión antes de publicarse.",
  });

  const text =
    `Tu página ya está publicada.\n\n` +
    `Listo${hi}: revisamos los cambios de tu página de socio y ya están en línea.\n\n` +
    `Ver mi página: ${pageUrl}\n\n` +
    `Para cambiar algo, entra a "Mi página" en tu panel de afiliado. Cada cambio vuelve a pasar por revisión.\n\n` +
    `DaleControl — Software médico MX`;

  await sendEmail({ to: email, subject: "Tu página de socio ya está publicada · DaleControl", html, text });
}

/**
 * No se publicó (o se retiró), con el motivo que escribió el admin.
 *
 * `reason` viaja tal cual dentro de un bloque con white-space: pre-line — es
 * texto que escribió una persona, no marcado.
 */
export async function sendAffiliatePageRejectedEmail(opts: {
  email: string;
  name: string;
  reason: string;
  panelUrl: string;
  /** true si se retiró una página que YA estaba publicada. */
  wasPublished?: boolean;
}): Promise<void> {
  const { email, name, reason, panelUrl, wasPublished } = opts;
  const firstName = String(name || "").trim().split(/\s+/)[0] ?? "";
  const hi = firstName ? `, ${firstName}` : "";

  const intro = wasPublished
    ? `Hola${hi}: retiramos tu página de socio y volvió a su versión estándar. Tu texto y tu foto siguen guardados en tu borrador, así que puedes corregir y volver a enviarla.`
    : `Hola${hi}: revisamos los cambios de tu página de socio y todavía no podemos publicarlos. Tu borrador sigue guardado tal como lo dejaste.`;

  const html = affiliatePageEmailShell({
    heading: wasPublished ? "Retiramos tu página" : "Tus cambios no se publicaron",
    intro,
    block: { label: "Motivo", body: reason, danger: true },
    ctaHref: panelUrl,
    ctaText: "Corregir y reenviar",
    outro:
      "Corrige lo que dice el motivo y vuelve a enviarla a revisión desde <strong style=\"color: rgba(245,245,247,0.85);\">Mi página</strong>. Si algo no te queda claro, escríbenos desde Soporte.",
  });

  const text =
    (wasPublished ? `Retiramos tu página.\n\n` : `Tus cambios no se publicaron.\n\n`) +
    `${intro.replace(/<[^>]*>/g, "")}\n\n` +
    `Motivo:\n${reason}\n\n` +
    `Corregir y reenviar: ${panelUrl}\n\n` +
    `DaleControl — Software médico MX`;

  await sendEmail({
    to: email,
    subject: wasPublished
      ? "Retiramos tu página de socio · DaleControl"
      : "Tus cambios no se publicaron · DaleControl",
    html,
    text,
  });
}

/** Formatea un monto a moneda local. Cae a "$X.XX CUR" si Intl no soporta la
 *  divisa (jamás lanza). */
function formatBillingMoney(amount: number, currency: string): string {
  const cur = (currency || "MXN").toUpperCase();
  try {
    return new Intl.NumberFormat("es-MX", { style: "currency", currency: cur }).format(amount);
  } catch {
    return `$${amount.toFixed(2)} ${cur}`;
  }
}

/** Fecha larga en español (ej. "15 de julio de 2026"). Devuelve null si la
 *  fecha es inválida — Intl.format LANZA con un Invalid Date. */
function formatBillingDate(d: Date | null | undefined): string | null {
  if (!d) return null;
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "long", year: "numeric" }).format(date);
  } catch {
    return null;
  }
}

/**
 * Correo "Plan activado" — primer pago COMPLETADO de una clínica
 * (invoice.billing_reason = "subscription_create"). Tono de bienvenida +
 * primeros pasos. Mismo estilo dark/branded que sendWelcomeEmail.
 */
export async function sendPlanActivatedEmail(opts: {
  email: string;
  firstName?: string | null;
  clinicName: string;
  planName: string;
  dashboardUrl: string;
}): Promise<void> {
  const { email, firstName, clinicName, planName, dashboardUrl } = opts;
  const hi = firstName ? `, ${firstName}` : "";

  const html = `
<!doctype html>
<html lang="es">
<body style="font-family: system-ui, -apple-system, sans-serif; background: #0b0815; color: #f5f5f7; margin: 0; padding: 40px 20px;">
  <div style="max-width: 560px; margin: 0 auto; background: #121020; border: 1px solid rgba(255,255,255,0.08); border-radius: 14px; padding: 40px 32px;">
    <div style="font-size: 22px; font-weight: 600; letter-spacing: -0.02em; color: #a78bfa; margin-bottom: 20px;">
      DaleControl
    </div>
    <h1 style="font-size: 24px; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 12px 0; color: #f5f5f7;">
      ¡Listo${hi}! Tu plan ${planName} está activo 🎉
    </h1>
    <p style="font-size: 15px; color: rgba(245,245,247,0.7); line-height: 1.55; margin: 0 0 24px 0;">
      Confirmamos tu pago. Tu clínica <strong style="color: #f5f5f7;">${clinicName}</strong> ya está operando con el plan <strong style="color: #f5f5f7;">${planName}</strong> y todos sus módulos desbloqueados.
    </p>

    <div style="padding: 18px 20px; background: rgba(124,58,237,0.1); border: 1px solid rgba(124,58,237,0.3); border-radius: 10px; margin: 24px 0;">
      <div style="font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: #a78bfa; font-weight: 600; margin-bottom: 6px;">
        Suscripción activa
      </div>
      <div style="font-size: 14px; color: rgba(245,245,247,0.85); line-height: 1.5;">
        Plan ${planName} · tu cuenta quedó activada.
      </div>
    </div>

    <a href="${dashboardUrl}" style="display: inline-block; padding: 14px 28px; background: linear-gradient(180deg, #8b5cf6, #7c3aed); color: #fff; font-weight: 600; text-decoration: none; border-radius: 10px; font-size: 15px; margin: 8px 0 32px 0;">
      Ir a mi panel →
    </a>
    <br />${botonGuiaDeInicio()}

    <div style="font-size: 13px; color: rgba(245,245,247,0.6); line-height: 1.6;">
      <div style="font-weight: 600; color: rgba(245,245,247,0.85); margin-bottom: 10px;">Primeros pasos:</div>
      <ul style="margin: 0; padding-left: 20px;">
        <li>Agrega tu primer paciente desde el módulo <em>Pacientes</em>.</li>
        <li>Agenda una cita y activa los recordatorios por WhatsApp.</li>
        <li>Configura tu RFC emisor para facturar CFDI.</li>
        <li>Invita a tu equipo según tu plan.</li>
      </ul>
    </div>

    <hr style="border: none; border-top: 1px solid rgba(255,255,255,0.08); margin: 28px 0;" />

    <div style="font-size: 11px; color: rgba(245,245,247,0.4); line-height: 1.5;">
      ¿Tienes dudas? Responde este correo o escríbenos a
      <a href="mailto:soporte@dalecontrol.com" style="color: #a78bfa;">soporte@dalecontrol.com</a>.
      <br /><br />
      DaleControl — Software médico 🇲🇽
    </div>
  </div>
</body>
</html>`;

  const text =
    `¡Listo${hi}! Tu plan ${planName} está activo.\n\n` +
    `Confirmamos tu pago. Tu clínica "${clinicName}" ya está operando con el plan ${planName} y todos sus módulos desbloqueados.\n\n` +
    `Ir a mi panel: ${dashboardUrl}\n\n` +
    `Guía de inicio: ${GUIA_DE_INICIO_URL}\n\n` +
    `Primeros pasos:\n` +
    `• Agrega tu primer paciente desde Pacientes\n` +
    `• Agenda una cita y activa los recordatorios por WhatsApp\n` +
    `• Configura tu RFC emisor para CFDI\n` +
    `• Invita a tu equipo\n\n` +
    `¿Dudas? soporte@dalecontrol.com\n` +
    `DaleControl — Software médico MX`;

  await sendEmail({
    to: email,
    subject: `¡Tu plan ${planName} está activo! · DaleControl`,
    html,
    text,
  });
}

/**
 * Correo "Plan renovado" — cada RENOVACIÓN del ciclo
 * (invoice.billing_reason = "subscription_cycle"). Tono de recibo: monto,
 * plan y próxima fecha de cobro. Mismo estilo dark/branded.
 */
export async function sendPlanRenewedEmail(opts: {
  email: string;
  firstName?: string | null;
  clinicName: string;
  planName: string;
  /** Monto cobrado YA en unidades mayores (Stripe amount_paid / 100). */
  amountPaid: number;
  /** Código ISO de la divisa de la factura (ej. "mxn"). */
  currency: string;
  /** Próxima fecha de cobro (fin del periodo facturado o nextBillingDate). */
  nextBillingDate?: Date | null;
  receiptsUrl: string;
}): Promise<void> {
  const { email, firstName, clinicName, planName, amountPaid, currency, nextBillingDate, receiptsUrl } = opts;
  const hi = firstName ? `, ${firstName}` : "";
  const amountLabel = formatBillingMoney(amountPaid, currency);
  const nextLabel = formatBillingDate(nextBillingDate);

  const cell = "padding: 6px 0; font-size: 13px; line-height: 1.4;";
  const rows =
    `<tr><td style="${cell} color: rgba(245,245,247,0.6);">Plan</td><td style="${cell} text-align: right; color: #f5f5f7; font-weight: 600;">${planName}</td></tr>` +
    `<tr><td style="${cell} color: rgba(245,245,247,0.6);">Monto cobrado</td><td style="${cell} text-align: right; color: #f5f5f7; font-weight: 600;">${amountLabel}</td></tr>` +
    (nextLabel
      ? `<tr><td style="${cell} color: rgba(245,245,247,0.6);">Próximo cobro</td><td style="${cell} text-align: right; color: #f5f5f7; font-weight: 600;">${nextLabel}</td></tr>`
      : "");

  const html = `
<!doctype html>
<html lang="es">
<body style="font-family: system-ui, -apple-system, sans-serif; background: #0b0815; color: #f5f5f7; margin: 0; padding: 40px 20px;">
  <div style="max-width: 560px; margin: 0 auto; background: #121020; border: 1px solid rgba(255,255,255,0.08); border-radius: 14px; padding: 40px 32px;">
    <div style="font-size: 22px; font-weight: 600; letter-spacing: -0.02em; color: #a78bfa; margin-bottom: 20px;">
      DaleControl
    </div>
    <h1 style="font-size: 24px; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 12px 0; color: #f5f5f7;">
      Renovación confirmada ✅
    </h1>
    <p style="font-size: 15px; color: rgba(245,245,247,0.7); line-height: 1.55; margin: 0 0 24px 0;">
      Hola${hi}, confirmamos la renovación de tu plan <strong style="color: #f5f5f7;">${planName}</strong> para <strong style="color: #f5f5f7;">${clinicName}</strong>. Tu servicio sigue activo sin interrupciones.
    </p>

    <div style="padding: 18px 20px; background: rgba(124,58,237,0.08); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; margin: 24px 0;">
      <table style="width: 100%; border-collapse: collapse;">
        ${rows}
      </table>
    </div>

    <a href="${receiptsUrl}" style="display: inline-block; padding: 14px 28px; background: linear-gradient(180deg, #8b5cf6, #7c3aed); color: #fff; font-weight: 600; text-decoration: none; border-radius: 10px; font-size: 15px; margin: 8px 0 32px 0;">
      Ver mis recibos →
    </a>

    <hr style="border: none; border-top: 1px solid rgba(255,255,255,0.08); margin: 28px 0;" />

    <div style="font-size: 11px; color: rgba(245,245,247,0.4); line-height: 1.5;">
      Este es el comprobante de tu renovación. ¿Dudas con tu factura? Escríbenos a
      <a href="mailto:soporte@dalecontrol.com" style="color: #a78bfa;">soporte@dalecontrol.com</a>.
      <br /><br />
      DaleControl — Software médico 🇲🇽
    </div>
  </div>
</body>
</html>`;

  const text =
    `Renovación confirmada\n\n` +
    `Hola${hi}, confirmamos la renovación de tu plan ${planName} para "${clinicName}".\n\n` +
    `Plan: ${planName}\n` +
    `Monto cobrado: ${amountLabel}\n` +
    (nextLabel ? `Próximo cobro: ${nextLabel}\n` : "") +
    `\nVer mis recibos: ${receiptsUrl}\n\n` +
    `¿Dudas? soporte@dalecontrol.com\n` +
    `DaleControl — Software médico MX`;

  await sendEmail({
    to: email,
    subject: `Renovación confirmada · Plan ${planName} · DaleControl`,
    html,
    text,
  });
}

function escaparHtml(valor: string): string {
  return valor
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Correo "No pudimos cobrar tu plan" — se manda UNA vez por cobro rechazado (el primer
 * `invoice.payment_failed` de la renovación; ver webhooks/stripe). Dice lo que pasó, hasta cuándo sigue
 * el acceso (hora de la clínica, ya formateada por quien llama) y que nada se pierde: en cuanto se paga,
 * todo vuelve como estaba. Español neutro, tuteo.
 */
export function buildPaymentFailedEmail(opts: {
  firstName?: string | null;
  clinicName: string;
  planName: string;
  /** Fecha y hora de suspensión YA formateada en la zona de la clínica. */
  suspensionLabel: string;
  payUrl: string;
}): { subject: string; html: string; text: string } {
  const hi = opts.firstName ? `, ${escaparHtml(opts.firstName)}` : "";
  const clinica = escaparHtml(opts.clinicName);
  const plan = escaparHtml(opts.planName);
  const cuando = escaparHtml(opts.suspensionLabel);
  const url = escaparHtml(opts.payUrl);

  const html = `
<!doctype html>
<html lang="es">
<body style="font-family: system-ui, -apple-system, sans-serif; background: #0b0815; color: #f5f5f7; margin: 0; padding: 40px 20px;">
  <div style="max-width: 560px; margin: 0 auto; background: #121020; border: 1px solid rgba(255,255,255,0.08); border-radius: 14px; padding: 40px 32px;">
    <div style="font-size: 22px; font-weight: 600; letter-spacing: -0.02em; color: #a78bfa; margin-bottom: 20px;">
      DaleControl
    </div>
    <h1 style="font-size: 24px; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 12px 0; color: #f5f5f7;">
      No pudimos cobrar tu plan
    </h1>
    <p style="font-size: 15px; color: rgba(245,245,247,0.7); line-height: 1.55; margin: 0 0 24px 0;">
      Hola${hi}, tu banco rechazó el cobro del plan <strong style="color: #f5f5f7;">${plan}</strong> de <strong style="color: #f5f5f7;">${clinica}</strong>.
    </p>

    <div style="padding: 18px 20px; background: rgba(239,68,68,0.12); border: 1px solid rgba(239,68,68,0.4); border-radius: 10px; margin: 24px 0;">
      <div style="font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: #fca5a5; font-weight: 600; margin-bottom: 6px;">
        Tu acceso se suspende
      </div>
      <div style="font-size: 15px; color: #f5f5f7; line-height: 1.5; font-weight: 600;">
        ${cuando}
      </div>
    </div>

    <p style="font-size: 14px; color: rgba(245,245,247,0.7); line-height: 1.55; margin: 0 0 24px 0;">
      Hasta entonces puedes seguir trabajando con normalidad. Actualiza tu tarjeta o paga desde tu panel
      para que no se interrumpa el servicio. Si pasa la hora, tu acceso se suspende, pero
      <strong style="color: #f5f5f7;">tus datos quedan completos y a salvo</strong>: en cuanto pagues, todo vuelve como estaba.
    </p>

    <a href="${url}" style="display: inline-block; padding: 14px 28px; background: linear-gradient(180deg, #8b5cf6, #7c3aed); color: #fff; font-weight: 600; text-decoration: none; border-radius: 10px; font-size: 15px; margin: 8px 0 32px 0;">
      Actualizar mi tarjeta →
    </a>

    <hr style="border: none; border-top: 1px solid rgba(255,255,255,0.08); margin: 28px 0;" />

    <div style="font-size: 11px; color: rgba(245,245,247,0.4); line-height: 1.5;">
      ¿Dudas? Responde este correo o escríbenos a
      <a href="mailto:soporte@dalecontrol.com" style="color: #a78bfa;">soporte@dalecontrol.com</a>.
      <br /><br />
      DaleControl — Software médico 🇲🇽
    </div>
  </div>
</body>
</html>`;

  const text =
    `No pudimos cobrar tu plan\n\n` +
    `Hola${opts.firstName ? `, ${opts.firstName}` : ""}, tu banco rechazó el cobro del plan ${opts.planName} de "${opts.clinicName}".\n\n` +
    `Fecha y hora de suspensión: ${opts.suspensionLabel}\n\n` +
    `Hasta entonces puedes seguir trabajando con normalidad. Actualiza tu tarjeta o paga desde tu panel para que no se interrumpa el servicio. ` +
    `Si pasa la hora, tu acceso se suspende, pero tus datos quedan completos y a salvo: en cuanto pagues, todo vuelve como estaba.\n\n` +
    `Actualizar mi tarjeta: ${opts.payUrl}\n\n` +
    `¿Dudas? soporte@dalecontrol.com\n` +
    `DaleControl — Software médico MX`;

  return { subject: "No pudimos cobrar tu plan · DaleControl", html, text };
}

export async function sendPaymentFailedEmail(opts: {
  email: string;
  firstName?: string | null;
  clinicName: string;
  planName: string;
  suspensionLabel: string;
  payUrl: string;
}): Promise<void> {
  const { subject, html, text } = buildPaymentFailedEmail(opts);
  await sendEmail({ to: opts.email, subject, html, text });
}

/**
 * Correo «Tu acceso está suspendido por falta de pago» — el cobro rechazado se avisó cuando la gracia de 24 h ya
 * había vencido (webhook caído o entrega reintentada). Mismo candado que «No pudimos cobrar tu plan»: nunca los dos.
 * Dice que los datos están a salvo y qué hacer para volver a entrar. Español neutro, tuteo.
 */
export function buildPlanSuspendedEmail(opts: {
  firstName?: string | null;
  clinicName: string;
  planName: string;
  payUrl: string;
}): { subject: string; html: string; text: string } {
  const hi = opts.firstName ? `, ${escaparHtml(opts.firstName)}` : "";
  const clinica = escaparHtml(opts.clinicName);
  const plan = escaparHtml(opts.planName);
  const url = escaparHtml(opts.payUrl);

  const html = `
<!doctype html>
<html lang="es">
<body style="font-family: system-ui, -apple-system, sans-serif; background: #0b0815; color: #f5f5f7; margin: 0; padding: 40px 20px;">
  <div style="max-width: 560px; margin: 0 auto; background: #121020; border: 1px solid rgba(255,255,255,0.08); border-radius: 14px; padding: 40px 32px;">
    <div style="font-size: 22px; font-weight: 600; letter-spacing: -0.02em; color: #a78bfa; margin-bottom: 20px;">
      DaleControl
    </div>
    <h1 style="font-size: 24px; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 12px 0; color: #f5f5f7;">
      Tu acceso está suspendido por falta de pago
    </h1>
    <p style="font-size: 15px; color: rgba(245,245,247,0.7); line-height: 1.55; margin: 0 0 24px 0;">
      Hola${hi}, tu banco rechazó el cobro del plan <strong style="color: #f5f5f7;">${plan}</strong> de <strong style="color: #f5f5f7;">${clinica}</strong> y el acceso a tu panel quedó suspendido.
    </p>

    <div style="padding: 18px 20px; background: rgba(239,68,68,0.12); border: 1px solid rgba(239,68,68,0.4); border-radius: 10px; margin: 24px 0;">
      <div style="font-size: 15px; color: #f5f5f7; line-height: 1.5;">
        <strong>Tus datos están completos y a salvo.</strong> En cuanto pagues, todo vuelve como estaba.
      </div>
    </div>

    <a href="${url}" style="display: inline-block; padding: 14px 28px; background: linear-gradient(180deg, #8b5cf6, #7c3aed); color: #fff; font-weight: 600; text-decoration: none; border-radius: 10px; font-size: 15px; margin: 8px 0 32px 0;">
      Pagar y volver a entrar →
    </a>

    <hr style="border: none; border-top: 1px solid rgba(255,255,255,0.08); margin: 28px 0;" />

    <div style="font-size: 11px; color: rgba(245,245,247,0.4); line-height: 1.5;">
      ¿Dudas o necesitas ayuda? Responde este correo o escríbenos a
      <a href="mailto:soporte@dalecontrol.com" style="color: #a78bfa;">soporte@dalecontrol.com</a>.
      <br /><br />
      DaleControl — Software médico 🇲🇽
    </div>
  </div>
</body>
</html>`;

  const text =
    `Tu acceso está suspendido por falta de pago\n\n` +
    `Hola${opts.firstName ? `, ${opts.firstName}` : ""}, tu banco rechazó el cobro del plan ${opts.planName} de "${opts.clinicName}" y el acceso a tu panel quedó suspendido.\n\n` +
    `Tus datos están completos y a salvo. En cuanto pagues, todo vuelve como estaba.\n\n` +
    `Pagar y volver a entrar: ${opts.payUrl}\n\n` +
    `¿Dudas? soporte@dalecontrol.com\n` +
    `DaleControl — Software médico MX`;

  return { subject: "Tu acceso está suspendido por falta de pago · DaleControl", html, text };
}

export async function sendPlanSuspendedEmail(opts: {
  email: string;
  firstName?: string | null;
  clinicName: string;
  planName: string;
  payUrl: string;
}): Promise<void> {
  const { subject, html, text } = buildPlanSuspendedEmail(opts);
  await sendEmail({ to: opts.email, subject, html, text });
}
