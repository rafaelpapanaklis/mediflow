/**
 * Foto de perfil (ws1-t5) — la geometría del encuadre, PURA (sin DOM) para
 * probarla en node.
 *
 * El marco es un cuadrado de `lado` px en pantalla. La imagen se pinta
 * centrada en el marco, desplazada (`x`, `y`) y escalada por
 * `escalaBase × zoom`, donde la escala base hace que el lado CORTO de la imagen
 * llene el marco (zoom 1 = «cubrir», nunca queda hueco). El desplazamiento se
 * limita para que la imagen siempre cubra el marco entero.
 */

export interface Encuadre {
  /** 1 = el lado corto llena el marco. */
  zoom: number;
  /** Desplazamiento del centro de la imagen respecto al centro del marco, en px de pantalla. */
  x: number;
  y: number;
}

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 4;
/** Lado de la foto que se guarda (px). ~512×512 → unas decenas de KB en WebP/JPEG. */
export const LADO_SALIDA = 512;

export const ENCUADRE_INICIAL: Encuadre = { zoom: 1, x: 0, y: 0 };

export function escalaBase(anchoImg: number, altoImg: number, lado: number): number {
  const corto = Math.min(anchoImg, altoImg);
  return corto > 0 && lado > 0 ? lado / corto : 1;
}

function acotar(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/** El mismo encuadre, con el zoom dentro de [ZOOM_MIN, ZOOM_MAX] y sin dejar hueco en el marco. */
export function limitarEncuadre(e: Encuadre, anchoImg: number, altoImg: number, lado: number): Encuadre {
  const zoom = acotar(Number.isFinite(e.zoom) ? e.zoom : 1, ZOOM_MIN, ZOOM_MAX);
  const escala = escalaBase(anchoImg, altoImg, lado) * zoom;
  const maxX = Math.max(0, (anchoImg * escala - lado) / 2);
  const maxY = Math.max(0, (altoImg * escala - lado) / 2);
  return {
    zoom,
    x: acotar(Number.isFinite(e.x) ? e.x : 0, -maxX, maxX),
    y: acotar(Number.isFinite(e.y) ? e.y : 0, -maxY, maxY),
  };
}

/** Zoom nuevo conservando bajo el mismo punto del marco lo que había (para la rueda y el pellizco). */
export function zoomHacia(
  e: Encuadre,
  zoomNuevo: number,
  /** Punto del marco que se queda quieto, relativo al CENTRO del marco (px). */
  px: number,
  py: number,
  anchoImg: number,
  altoImg: number,
  lado: number,
): Encuadre {
  const z = acotar(zoomNuevo, ZOOM_MIN, ZOOM_MAX);
  const f = z / e.zoom;
  // El punto (px, py) apunta a la misma parte de la imagen antes y después.
  const x = px - (px - e.x) * f;
  const y = py - (py - e.y) * f;
  return limitarEncuadre({ zoom: z, x, y }, anchoImg, altoImg, lado);
}

/** Rectángulo de la imagen ORIGINAL (en sus píxeles) que cae dentro del marco. Es cuadrado. */
export function rectanguloFuente(
  e: Encuadre,
  anchoImg: number,
  altoImg: number,
  lado: number,
): { sx: number; sy: number; sw: number; sh: number } {
  const l = limitarEncuadre(e, anchoImg, altoImg, lado);
  const escala = escalaBase(anchoImg, altoImg, lado) * l.zoom;
  const s = lado / escala;
  const sx = anchoImg / 2 - (lado / 2 + l.x) / escala;
  const sy = altoImg / 2 - (lado / 2 + l.y) / escala;
  // Redondeo defensivo: nunca fuera de la imagen.
  const sw = Math.min(s, anchoImg, altoImg);
  return {
    sx: acotar(sx, 0, anchoImg - sw),
    sy: acotar(sy, 0, altoImg - sw),
    sw,
    sh: sw,
  };
}
