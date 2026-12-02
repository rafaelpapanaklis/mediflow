/* El token de la liga de «Mi cuenta»: cómo pasa de la dirección a la pantalla
   sin quedarse en ella (ws6-t2, 1-dic). Sin "use client": lo usa también la
   página del servidor, que pinta el script. */

const KEY = "__dcbLigaCuenta";

/**
 * Corre al leer el HTML, antes de hidratar y de las etiquetas de medición:
 * guarda lo que va después del «#» y lo quita de la dirección (y del
 * historial).
 */
export const PORTAL_LIGA_SCRIPT = `(function(){try{var h=location.hash;if(h&&h.length>1){window.${KEY}=h.slice(1);history.replaceState(history.state,"",location.pathname+location.search)}}catch(e){}})()`;

/**
 * El token, UNA vez (lo borra de donde estaba). Si el script no corrió —se
 * llegó navegando, o se tocó otra liga en la misma pestaña—, lo lee de la
 * dirección y la limpia.
 */
export function takePortalLinkToken(): string {
  const w = window as unknown as Record<string, string | undefined>;
  const guardado = w[KEY];
  delete w[KEY];
  const hash = window.location.hash.slice(1);
  if (hash) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  return hash || guardado || "";
}
