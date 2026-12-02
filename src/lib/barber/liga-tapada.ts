/* ═══════════════════════════════════════════════════════════════════════
   DaleControl BARBER — tapar la liga de «Mi cuenta» antes de GUARDAR un
   mensaje (ws6-t2, vuelta 2, 2-dic). PURO y client-safe.

   La liga es una llave viva (portal-password-core.ts). La barbería la manda a
   mano cuando el WhatsApp no sale, y el cliente la reenvía cuando «no le
   abre»: sin esto quedaba en barber_messages, la leía quien ve Mensajes
   (aunque no pueda editar clientes) y entraba al historial del bot.
   Se tapa al GUARDAR, nunca al enviar.
   ═══════════════════════════════════════════════════════════════════════ */

export const LIGA_TAPADA = "•••";

/** La dirección de la liga con su token («#», o «%23» si algo la codificó). */
const LIGA = /(mi-cuenta\/entrar\/?(?:\?[^\s#]*)?(?:#|%23))\S+/gi;
/** El token suelto (pegado sin su dirección, o cortado a media firma). */
const TOKEN = /[A-Za-z0-9_-]{8,64}\.[0-9a-z]{6,12}\.[0-9a-f]{48}(?:\.[0-9a-f]*)?/g;

/** El mismo texto sin el token de la liga. Cualquier otro sale IDÉNTICO. */
export function taparLigaCuenta(text: string): string;
export function taparLigaCuenta(text: string | null): string | null;
export function taparLigaCuenta(text: string | null): string | null {
  if (!text) return text;
  return text.replace(LIGA, `$1${LIGA_TAPADA}`).replace(TOKEN, LIGA_TAPADA);
}
