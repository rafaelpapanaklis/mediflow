/* ═══════════════════════════════════════════════════════════════════════
   Acceso a los artículos del blog de /barberias (lectura de los índices
   generados + la regla de publicación de publicados.ts).

   Dos puertas a propósito:
     · `resumenes*` / `articuloResumen` → resumen.generado.ts (ligero).
     · `articuloCompleto`               → indice.generado.ts (con el texto).
   Lo ligero no debe importar lo pesado: la imagen OG corre en el Edge.
   ═══════════════════════════════════════════════════════════════════════ */

import { BARBER_BLOG_RESUMENES } from "./resumen.generado";
import { buscarPublicado, publicados, publicadosDeCategoria } from "./publicados";
import type { BarberBlogResumen } from "./tipos";

export function resumenesPublicados(ahora: Date = new Date()): BarberBlogResumen[] {
  return publicados(BARBER_BLOG_RESUMENES, ahora);
}

export function resumenesDeCategoria(cat: string, ahora: Date = new Date()): BarberBlogResumen[] {
  return publicadosDeCategoria(BARBER_BLOG_RESUMENES, cat, ahora);
}

export function articuloResumen(slug: string, ahora: Date = new Date()): BarberBlogResumen | null {
  return buscarPublicado(BARBER_BLOG_RESUMENES, slug, ahora);
}

export { BARBER_BLOG_RESUMENES };
