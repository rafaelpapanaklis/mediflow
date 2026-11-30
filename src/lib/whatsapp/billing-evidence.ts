// ¿Qué dice un status de Meta sobre el método de pago de la clínica?
//
// PROBLEMA QUE RESUELVE (ws1-t2, 9-nov): `Clinic.waBillingOk` («Con método de
// pago» en Plantillas) se ponía en true en cuanto Meta ACEPTABA la petición de
// una plantilla, y solo volvía a false si la LLAMADA lanzaba 131042. Pero el
// 131042 casi siempre llega DESPUÉS, por el webhook, como status `failed`:
// White Smile tuvo cuatro plantillas rechazadas por falta de pago y la pantalla
// seguía diciendo «Con método de pago».
//
// La regla nueva, en dos funciones puras:
//
//   · rojo  — un status `failed` con errors[].code 131042.
//   · verde — un status sent/delivered/read que Meta marca COBRABLE
//             (`pricing.billable: true` o `pricing.type: "regular"`). Meta solo
//             cobra lo que pasó su control de pago, así que es la prueba de que
//             la cuenta paga. Un texto libre dentro de la ventana de 24 h es
//             gratis (`category: "service"`, billable false) y NO prueba nada.
//
// El ORDEN (Meta reintenta y desordena) lo resuelve billing-ok.ts con la fecha
// de envío del mensaje, no aquí.
//
// PURO: sin Prisma ni Next. Lo prueban los tests con payloads a mano.

import { WA_ERROR_CODE } from "@/lib/whatsapp/errors";

/** Primer código de error de un status (`errors[0].code`), o null. */
function codigoDeError(st: any): number | null {
  const err = Array.isArray(st?.errors) ? st.errors[0] : null;
  const c = err?.code;
  if (typeof c === "number") return c;
  if (typeof c === "string" && c.trim() !== "" && !isNaN(Number(c))) return Number(c);
  return null;
}

/** ¿Meta rechazó ESTE mensaje porque la WABA de la clínica no tiene método de pago? */
export function esRechazoPorPago(st: unknown): boolean {
  const s = st as any;
  if (typeof s?.status !== "string" || s.status.trim().toLowerCase() !== "failed") return false;
  return codigoDeError(s) === WA_ERROR_CODE.BILLING_REQUIRED;
}

const ESTADOS_DE_EXITO = new Set(["sent", "delivered", "read"]);

/**
 * ¿Este status prueba que Meta COBRÓ el mensaje (y por tanto que la cuenta de
 * la clínica tiene método de pago)?
 *
 * Solo con el objeto `pricing` que manda Meta: sin él no hay forma de saber si
 * el mensaje fue una plantilla de pago o un texto gratis, y ante la duda NO se
 * pone verde (el verde que miente es justo el bug que se arregla).
 */
export function esPruebaDeCobro(st: unknown): boolean {
  const s = st as any;
  if (typeof s?.status !== "string" || !ESTADOS_DE_EXITO.has(s.status.trim().toLowerCase())) return false;
  // Un status de éxito con errores no se toma como prueba de nada.
  if (Array.isArray(s?.errors) && s.errors.length > 0) return false;
  const p = s?.pricing;
  if (!p || typeof p !== "object") return false;
  return p.billable === true || p.type === "regular";
}
