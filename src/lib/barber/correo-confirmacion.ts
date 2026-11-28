// Sin `import "server-only"` a propósito: las pruebas cargan las rutas que lo
// usan en Node pelado (tsx). No lo importa ningún componente de cliente.
//
// «Confirma tu correo» del alta de barber: la parte con Supabase y correo.
// El porqué y las reglas están en ./correo-confirmacion-core.ts (m3, 28-nov).
import { createClient as createAdminClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { sendEmail } from "@/lib/email";
import { persistentRateLimitKey } from "@/lib/failban";
import {
  BARBER_EMAIL_PENDING_KEY,
  barberCorreoPorConfirmar,
  correoConfirmarAlta,
  correoYaTienesCuenta,
  ligaDeConfirmacion,
  tokenHashValido,
} from "@/lib/barber/correo-confirmacion-core";

export * from "@/lib/barber/correo-confirmacion-core";

function admin() {
  return createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * ¿Hay con qué mandar la liga? Sin proveedor de correo (RESEND_API_KEY) la
 * liga nunca llegaría y ninguna barbería nueva podría pagar: en ese caso el
 * alta NO pone la marca (queda como antes) y se avisa en el log.
 */
export function correoDeConfirmacionDisponible(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.RESEND_API_KEY);
}

/**
 * Topes por CORREO para que el alta y el checkout no sirvan para bombardear
 * un buzón ajeno (además del captcha y del freno por IP del alta).
 */
const TOPE_LIGA = { limit: 3, windowSec: 15 * 60 };
const TOPE_AVISO = { limit: 2, windowSec: 60 * 60 };

/**
 * Manda la liga de confirmación a ese correo (la genera Supabase: un solo uso
 * y con caducidad). Nunca lanza. true = salió.
 */
export async function enviarLigaDeConfirmacion(email: string, origin: string): Promise<boolean> {
  try {
    if (!(await persistentRateLimitKey(`barber-correo-liga:${email}`, TOPE_LIGA.limit, TOPE_LIGA.windowSec))) {
      return false;
    }
    const { data, error } = await admin().auth.admin.generateLink({ type: "magiclink", email });
    const hash = data?.properties?.hashed_token;
    if (error || !tokenHashValido(hash)) {
      console.error("[barber/correo] no se pudo generar la liga:", error?.message ?? "sin token");
      return false;
    }
    const mail = correoConfirmarAlta(ligaDeConfirmacion(origin, hash));
    return (await sendEmail({ to: email, subject: mail.subject, html: mail.html, text: mail.text })).delivered;
  } catch (err) {
    console.error("[barber/correo] no se pudo mandar la liga:", (err as Error)?.message);
    return false;
  }
}

/** «Ya tienes cuenta»: las instrucciones van al buzón, no a la pantalla. Nunca lanza. */
export async function avisarCuentaExistente(email: string, origin: string): Promise<void> {
  try {
    if (!(await persistentRateLimitKey(`barber-correo-aviso:${email}`, TOPE_AVISO.limit, TOPE_AVISO.windowSec))) {
      return;
    }
    const mail = correoYaTienesCuenta(origin);
    await sendEmail({ to: email, subject: mail.subject, html: mail.html, text: mail.text });
  } catch (err) {
    console.error("[barber/correo] no se pudo mandar el aviso de cuenta existente:", (err as Error)?.message);
  }
}

/**
 * ¿La sesión de AHORA tiene el correo por confirmar? Lee app_metadata del
 * usuario de Supabase (solo el servidor la escribe). Sin sesión o con un
 * error al leerla: { pendiente: false } — quien llama ya exigió la sesión.
 */
export async function correoPendienteDeLaSesion(): Promise<{ pendiente: boolean; email: string | null }> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { pendiente: false, email: null };
    return { pendiente: barberCorreoPorConfirmar(user.app_metadata), email: user.email ?? null };
  } catch (err) {
    console.error("[barber/correo] no se pudo leer la sesión:", (err as Error)?.message);
    return { pendiente: false, email: null };
  }
}

/**
 * Canjea la liga: verifyOtp (abre la sesión de ese usuario en este navegador)
 * y quita la marca. false = liga mala, vencida o ya usada.
 */
export async function confirmarCorreoConToken(tokenHash: unknown): Promise<boolean> {
  if (!tokenHashValido(tokenHash)) return false;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.verifyOtp({ type: "magiclink", token_hash: tokenHash });
    const user = data?.user ?? data?.session?.user ?? null;
    if (error || !user?.id) return false;
    if (barberCorreoPorConfirmar(user.app_metadata)) {
      const { error: e2 } = await admin().auth.admin.updateUserById(user.id, {
        app_metadata: { ...(user.app_metadata ?? {}), [BARBER_EMAIL_PENDING_KEY]: false },
      });
      if (e2) {
        console.error("[barber/correo] no se pudo quitar la marca:", e2.message);
        return false;
      }
    }
    return true;
  } catch (err) {
    console.error("[barber/correo] no se pudo confirmar:", (err as Error)?.message);
    return false;
  }
}
