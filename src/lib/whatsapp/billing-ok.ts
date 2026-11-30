// Escritura de `Clinic.waBillingOk` («Con método de pago» en Plantillas).
//
// SERVER ONLY (toca Prisma). El clinicId lo pone siempre el llamador desde una
// fuente de confianza (la clínica dueña del phone_number_id o del envío), nunca
// el cliente. Las dos funciones son best-effort: NUNCA lanzan, porque se llaman
// desde el webhook (que debe responder 200 a Meta pase lo que pase) y desde el
// envío (cuyo resultado no puede depender de esta marca).
//
// La regla (ws1-t2):
//   · false — Meta rechazó una plantilla con 131042, sea al llamar (síncrono) o
//     después por el webhook (status `failed`, lo normal).
//   · true  — SOLO con un status de Meta que diga que cobró un mensaje nuestro
//     (ver billing-evidence.ts) y sin un 131042 de un mensaje enviado DESPUÉS
//     (en el Inbox o en whatsapp_reminders). Que Meta acepte la petición ya no basta: el rechazo llega más tarde.

import { prisma } from "@/lib/prisma";
import { WA_ERROR_CODE } from "@/lib/whatsapp/errors";
import { WA_REMINDER_STATUS } from "@/lib/whatsapp/reminder-status";

/** Meta rechazó una plantilla por falta de método de pago → «Sin método de pago». */
export async function marcarSinMetodoDePago(clinicId: string): Promise<void> {
  if (!clinicId) return;
  try {
    // Con `waBillingOk: true` en el where: si ya estaba en false no escribe.
    const res = await prisma.clinic.updateMany({
      where: { id: clinicId, waBillingOk: true },
      data: { waBillingOk: false },
    });
    if (res?.count > 0) {
      console.warn(`[whatsapp/billing-ok] waBillingOk=false en la clínica ${clinicId}: Meta rechazó por falta de pago (131042)`);
    }
  } catch (e) {
    console.error("[whatsapp/billing-ok] no se pudo apagar waBillingOk:", e);
  }
}

/**
 * Meta cobró un mensaje de la clínica → «Con método de pago», salvo que haya un
 * 131042 de un mensaje enviado A LA VEZ O DESPUÉS que el cobrado.
 *
 * `enviadoEn` es el `sentAt` del mensaje cobrado y `mensajeId` su fila en el
 * Inbox (se excluye de la búsqueda: el mismo mensaje no se contradice a sí
 * mismo). Se compara por fecha de ENVÍO y no de llegada del webhook porque Meta
 * reintenta y desordena: lo que cuenta es la última plantilla que salió.
 */
export async function marcarMetodoDePagoComprobado(args: {
  clinicId: string;
  enviadoEn: Date;
  mensajeId: string;
}): Promise<void> {
  if (!args.clinicId) return;
  try {
    // Tenant: el mensaje se busca por el hilo de ESTA clínica.
    const rechazoPosterior = await prisma.inboxMessage.findFirst({
      where: {
        thread: { clinicId: args.clinicId },
        direction: "OUT",
        deliveryStatus: "FAILED",
        errorCode: WA_ERROR_CODE.BILLING_REQUIRED,
        sentAt: { gte: args.enviadoEn },
        id: { not: args.mensajeId },
      },
      select: { id: true },
    });
    if (rechazoPosterior) return;
    // Los 131042 que NO dejan fila FAILED en el Inbox —el síncrono de la cola o
    // del recordatorio manual (se lanza antes de registrar), o uno por webhook
    // de un wamid que no está en el Inbox— sí quedan en whatsapp_reminders con
    // el código dentro de `errorMsg` («(#131042) …», formatWaErrorMessage).
    // Sin esto, el cobro tardío de una plantilla MÁS VIEJA pintaría verde
    // encima de ese rechazo (contraejemplo del refutador, ws1-t2).
    const recordatorioRechazado = await prisma.whatsAppReminder.findFirst({
      where: {
        clinicId: args.clinicId,
        status: WA_REMINDER_STATUS.FAILED,
        errorMsg: { contains: `(#${WA_ERROR_CODE.BILLING_REQUIRED})` },
        // `sentAt` lo pone el claim de la cola; el manual que falla al enviar
        // se crea sin él, y entonces cuenta su `createdAt`.
        OR: [{ sentAt: { gte: args.enviadoEn } }, { sentAt: null, createdAt: { gte: args.enviadoEn } }],
      },
      select: { id: true },
    });
    if (recordatorioRechazado) return;
    await prisma.clinic.updateMany({
      where: { id: args.clinicId, waBillingOk: false },
      data: { waBillingOk: true },
    });
  } catch (e) {
    console.error("[whatsapp/billing-ok] no se pudo encender waBillingOk:", e);
  }
}
