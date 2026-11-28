/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — «confirma tu correo» del alta (núcleo PURO).

   Revisión de seguridad 28-nov-2026, m3. El alta creaba la cuenta con el
   correo ya «confirmado»: cualquiera registraba una barbería con el correo de
   otra persona, la pagaba y DaleControl le mandaba a esa persona los recibos y
   avisos. La vía MENOS invasiva, para no romper el alta que ya funciona:

     · la cuenta se crea igual (entra con su contraseña en cuanto termina el
       registro, como siempre), pero con una marca en app_metadata de Supabase
       (`barber_correo_por_confirmar: true`), que solo el servidor puede escribir;
     · al registrarse le llega a ese correo una liga de un solo uso (la genera
       Supabase: generateLink + verifyOtp, la misma maquinaria de la casa);
     · mientras la marca siga puesta, el CHECKOUT no abre: la barbería no se
       activa (nunca sale de pending_payment) y Stripe no crea el cliente al
       que le mandaría los recibos. Al intentar pagar se le vuelve a mandar la
       liga;
     · al abrir la liga se quita la marca y vuelve a Suscripción.

   Las cuentas que ya existían no llevan la marca: no les cambia nada. Sin
   tabla nueva y sin SQL.

   Este archivo no importa nada de servidor: lo usan la ruta, las pruebas y,
   si hiciera falta, el navegador.
   ═══════════════════════════════════════════════════════════════════════ */

/** La marca en app_metadata. Solo un `true` literal cuenta. */
export const BARBER_EMAIL_PENDING_KEY = "barber_correo_por_confirmar" as const;

/** A dónde lleva la liga del correo. */
export const BARBER_EMAIL_CONFIRM_PATH = "/api/barber/auth/confirmar-correo" as const;

/** Respuesta del alta, IGUAL exista o no el correo (enumeración, m3). */
export const BARBER_REGISTER_OK_MESSAGE =
  "Te mandamos un correo. Si tu barbería es nueva, confírmalo con la liga para poder activarla; si ya tienes cuenta, te mandamos instrucciones para entrar.";

/** Lo que oye quien intenta pagar sin haber confirmado. */
export const BARBER_EMAIL_PENDING_MESSAGE =
  "Antes de activar tu barbería confirma tu correo: te mandamos la liga a tu bandeja (revisa también spam). Cuando la abras, vuelve aquí y elige tu plan.";

export function barberCorreoPorConfirmar(appMetadata: unknown): boolean {
  if (!appMetadata || typeof appMetadata !== "object") return false;
  return (appMetadata as Record<string, unknown>)[BARBER_EMAIL_PENDING_KEY] === true;
}

/** El token_hash de Supabase: hexadecimal (o base64url), sin espacios ni cosas raras. */
export function tokenHashValido(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9_-]{16,256}$/.test(v);
}

export function ligaDeConfirmacion(origin: string, tokenHash: string): string {
  return `${origin}${BARBER_EMAIL_CONFIRM_PATH}?token_hash=${encodeURIComponent(tokenHash)}`;
}

export interface CorreoArmado {
  subject: string;
  html: string;
  text: string;
}

function marco(cuerpo: string): string {
  return `<!doctype html><html><body style="margin:0;background:#f6f1ea;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#2a1d14">
<div style="max-width:520px;margin:0 auto;padding:28px 22px">
<p style="font-weight:700;font-size:16px;margin:0 0 18px">DaleControl Barber</p>
${cuerpo}
</div></body></html>`;
}

function boton(href: string, texto: string): string {
  return `<p style="margin:22px 0"><a href="${href}" style="display:inline-block;background:#A2612F;color:#fff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px">${texto}</a></p>`;
}

/**
 * El correo de «confirma tu correo». A propósito SIN el nombre de la barbería
 * ni el de la persona: va a un buzón que todavía no sabemos de quién es, y
 * esos dos textos los escribió quien llenó el formulario (sería meterle a un
 * desconocido lo que quiera con el remitente de DaleControl).
 */
export function correoConfirmarAlta(liga: string): CorreoArmado {
  const subject = "Confirma tu correo para activar tu barbería en DaleControl";
  const text = [
    "Hola:",
    "",
    "Se registró una barbería en DaleControl Barber con este correo. Para poder activarla y recibir aquí sus recibos, confirma que el correo es tuyo:",
    liga,
    "",
    "La liga es de un solo uso y dura poco. Si vence, al elegir tu plan en el panel te mandamos otra.",
    "",
    "¿No fuiste tú? Ignora este correo: la barbería no se activa y no te llegará nada más.",
  ].join("\n");
  const html = marco(`<p>Hola:</p>
<p>Se registró una barbería en DaleControl Barber con este correo. Para poder activarla y recibir aquí sus recibos, confirma que el correo es tuyo.</p>
${boton(liga, "Confirmar mi correo")}
<p style="font-size:13px;color:#6b5a4c">La liga es de un solo uso y dura poco. Si vence, al elegir tu plan en el panel te mandamos otra.</p>
<p style="font-size:13px;color:#6b5a4c">¿No fuiste tú? Ignora este correo: la barbería no se activa y no te llegará nada más.</p>`);
  return { subject, html, text };
}

/** «Ese correo ya tiene cuenta»: las instrucciones, por correo y no en pantalla. */
export function correoYaTienesCuenta(origin: string): CorreoArmado {
  const entrar = `${origin}/barber/entrar`;
  const recuperar = `${origin}/barber/recuperar`;
  const subject = "Ya tienes cuenta en DaleControl";
  const text = [
    "Hola:",
    "",
    "Alguien (quizá tú) intentó registrar una barbería en DaleControl Barber con este correo, que ya tiene una cuenta.",
    "",
    `Si fuiste tú, entra con tu contraseña: ${entrar}`,
    `¿No la recuerdas? Pide una nueva aquí: ${recuperar}`,
    "",
    "¿No fuiste tú? Ignora este correo: no se cambió nada en tu cuenta.",
  ].join("\n");
  const html = marco(`<p>Hola:</p>
<p>Alguien (quizá tú) intentó registrar una barbería en DaleControl Barber con este correo, que ya tiene una cuenta.</p>
${boton(entrar, "Entrar a mi cuenta")}
<p>¿No recuerdas tu contraseña? <a href="${recuperar}">Pide una nueva aquí</a>.</p>
<p style="font-size:13px;color:#6b5a4c">¿No fuiste tú? Ignora este correo: no se cambió nada en tu cuenta.</p>`);
  return { subject, html, text };
}

// ── El aviso de Suscripción (revisión r1 de seguridad, m4) ──────────────

export type AvisoDeCorreo =
  | { estado: "confirmado" }
  | { estado: "pendiente"; email: string; ligaVencida: boolean }
  | null;

/**
 * Qué aviso de correo enseña Suscripción. Manda la MARCA de la sesión, no el
 * parámetro de la URL: `?correo=liga_vencida` con la marca ya quitada (un
 * escáner de correo abrió la liga antes que la persona) es «confirmado».
 * Sin parámetro y sin marca no hay aviso.
 */
export function avisoDeCorreo(args: {
  param: string | string[] | undefined;
  pendiente: boolean;
  email: string | null;
}): AvisoDeCorreo {
  const param = Array.isArray(args.param) ? args.param[0] : args.param;
  if (args.pendiente && args.email) {
    return { estado: "pendiente", email: args.email, ligaVencida: param === "liga_vencida" };
  }
  if (param === "confirmado" || param === "liga_vencida") return { estado: "confirmado" };
  return null;
}
