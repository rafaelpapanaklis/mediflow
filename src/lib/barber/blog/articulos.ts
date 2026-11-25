/* ═══════════════════════════════════════════════════════════════════════
   El artículo COMPLETO (con contentMd y faq). Solo lo importa la página
   /barberias/blog/[slug]: arrastra los JSON enteros vía indice.generado.ts.
   ═══════════════════════════════════════════════════════════════════════ */

import { BARBER_BLOG_POSTS } from "./indice.generado";
import { buscarPublicado } from "./publicados";
import type { BarberBlogPost } from "./tipos";

export function articuloCompleto(slug: string, ahora: Date = new Date()): BarberBlogPost | null {
  return buscarPublicado(BARBER_BLOG_POSTS, slug, ahora);
}

export { BARBER_BLOG_POSTS };
