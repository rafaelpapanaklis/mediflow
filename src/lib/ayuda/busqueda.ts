// Búsqueda dentro del TEXTO de los artículos — funciones puras.
//
// El índice es ligero a propósito: por artículo, las palabras ÚNICAS de su
// cuerpo, ya normalizadas (minúsculas, sin acentos), de 3 letras o más, en un
// solo texto separado por espacios. No viaja el Markdown. Lo sirve
// /ayuda/buscar (JSON en caché 5 min) y el navegador lo pide SOLO la primera
// vez que alguien escribe en el buscador: la portada no lo carga.

import { normalizarBusqueda } from "./tipos";

/** Palabras de menos letras no entran al índice (artículos, preposiciones). */
export const LETRAS_MINIMAS = 3;

/** Las palabras únicas del cuerpo de un artículo, normalizadas, en orden de aparición. */
export function palabrasDelCuerpo(md: string): string {
  const limpio = String(md ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, " $1 ") // el alt de la imagen sí cuenta
    .replace(/\[([^\]]*)\]\([^)]*\)/g, " $1 ") // de una liga, el texto (no la URL)
    .replace(/https?:\/\/\S+/g, " ");
  const vistas = new Set<string>();
  for (const p of normalizarBusqueda(limpio).split(/[^a-z0-9]+/)) {
    if (p.length >= LETRAS_MINIMAS) vistas.add(p);
  }
  return Array.from(vistas).join(" ");
}

/** slug → palabras del cuerpo. */
export type IndiceDeBusqueda = Record<string, string>;
