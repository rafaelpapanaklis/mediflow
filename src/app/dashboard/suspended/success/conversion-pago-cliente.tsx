"use client";

// Conversión «Pago completado» (WS1-T3) + `purchase` de GA4 (WS1-T6) — el lado del NAVEGADOR.
//
// No pinta nada. La página (servidor) solo lo monta cuando ya confirmó con
// Stripe que la sesión está pagada, es de esta clínica y es la primera
// contratación; aquí únicamente se dispara el gtag UNA vez:
//   · marca local por transaction_id (localStorage): al recargar no se reenvía;
//   · transaction_id = id de la sesión de Stripe: Google deduplica por él si la
//     marca local no existiera (otro navegador, modo privado);
//   · gtag.js llega DESPUÉS de hidratar (afterInteractive): si aún no existe se
//     reintenta cada 100 ms hasta ~4 s, como ga-pageview.tsx. Sin gtag
//     (bloqueador) no pasa nada y NO se marca: la página sigue igual.
// localStorage puede lanzar (Safari privado, storage bloqueado): todo va en
// try/catch y sin marca simplemente confiamos en la deduplicación de Google.

import { useEffect } from "react";
import type { ConversionPagoCompletado } from "./conversion-pago";
import { MAX_REINTENTOS_GTAG, medirPagoCompletado, REINTENTO_GTAG_MS } from "./medicion-pago";

export function ConversionPagoCompletadoGads({
  emailSha256,
  phoneSha256,
  ...conversion
}: ConversionPagoCompletado & {
  /** SHA-256 hex del correo (normalizado como pide Google), calculado en el servidor: nunca el correo en claro. */
  emailSha256?: string | null;
  /** SHA-256 hex del teléfono en E.164, ídem. */
  phoneSha256?: string | null;
}) {
  const { transactionId, valueMxn, currency, plan } = conversion;

  useEffect(() => {
    let timer: number | undefined;
    let intentos = 0;

    const intentar = () => {
      // Conversiones mejoradas: los hashes viajan hasta el `set user_data` que va justo antes del evento.
      const resultado = medirPagoCompletado(
        { transactionId, valueMxn, currency, plan },
        {
          ...(emailSha256 ? { sha256_email_address: emailSha256 } : {}),
          ...(phoneSha256 ? { sha256_phone_number: phoneSha256 } : {}),
        },
      );
      if (resultado !== "sin-gtag") return;
      if (intentos++ >= MAX_REINTENTOS_GTAG) return; // gtag bloqueado → se deja pasar
      timer = window.setTimeout(intentar, REINTENTO_GTAG_MS);
    };

    intentar();
    return () => window.clearTimeout(timer);
    // Si `plan` cambia de identidad (router.refresh) el efecto repite, pero la
    // marca local ya impide el segundo envío.
  }, [transactionId, valueMxn, currency, plan, emailSha256, phoneSha256]);

  return null;
}
