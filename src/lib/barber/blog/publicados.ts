/* ═══════════════════════════════════════════════════════════════════════
   Publicación programada del blog de /barberias — funciones PURAS.

   La regla es UNA y vale para todas las superficies (listado, artículo,
   categoría, sitemap, RSS, imagen OG): un artículo existe para el público
   solo si `publishAt <= ahora`. Un `publishAt` ilegible cuenta como futuro
   (nunca se publica por accidente). Cada función recibe `ahora` para que
   las pruebas fijen el reloj; las páginas pasan `new Date()` y, como son
   ISR (revalidate 3600), un artículo programado aparece solo, sin deploy,
   a lo más una hora después de su hora.
   ═══════════════════════════════════════════════════════════════════════ */

import type { BarberBlogResumen } from "./tipos";

/** Tarjetas por página del listado (sin contar el destacado de la 1). */
export const BARBER_BLOG_POR_PAGINA = 12;

/** Artículos en el RSS. */
export const BARBER_BLOG_RSS_LIMITE = 50;

function tiempo(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
}

export function estaPublicado(post: Pick<BarberBlogResumen, "publishAt">, ahora: Date): boolean {
  return tiempo(post.publishAt) <= ahora.getTime();
}

/** Los publicados, del más reciente al más viejo (empate: por slug). */
export function publicados<T extends BarberBlogResumen>(posts: readonly T[], ahora: Date): T[] {
  return posts
    .filter((p) => estaPublicado(p, ahora))
    .sort((a, b) => tiempo(b.publishAt) - tiempo(a.publishAt) || a.slug.localeCompare(b.slug));
}

/** Un artículo por slug, solo si ya salió. Futuro o inexistente → null (404). */
export function buscarPublicado<T extends BarberBlogResumen>(
  posts: readonly T[],
  slug: string,
  ahora: Date,
): T | null {
  const post = posts.find((p) => p.slug === slug);
  return post && estaPublicado(post, ahora) ? post : null;
}

export function publicadosDeCategoria<T extends BarberBlogResumen>(
  posts: readonly T[],
  cat: string,
  ahora: Date,
): T[] {
  return publicados(posts, ahora).filter((p) => p.category === cat);
}

export interface PaginaBlog<T> {
  /** Solo en la página 1: el más reciente, en grande. */
  destacado: T | null;
  items: T[];
  pagina: number;
  totalPaginas: number;
}

/**
 * Corta el listado. La página 1 lleva el destacado + 12; las demás, 12.
 * Devuelve null si la página no existe (→ 404). Con cero artículos la
 * página 1 existe y sale vacía (el índice nunca es 404).
 */
export function paginaDelListado<T>(ordenados: readonly T[], pagina: number): PaginaBlog<T> | null {
  if (!Number.isInteger(pagina) || pagina < 1) return null;
  const resto = Math.max(0, ordenados.length - 1);
  const totalPaginas = Math.max(1, Math.ceil(resto / BARBER_BLOG_POR_PAGINA));
  if (pagina > totalPaginas) return null;
  const destacado = pagina === 1 ? (ordenados[0] ?? null) : null;
  const inicio = 1 + (pagina - 1) * BARBER_BLOG_POR_PAGINA;
  return {
    destacado,
    items: ordenados.slice(inicio, inicio + BARBER_BLOG_POR_PAGINA),
    pagina,
    totalPaginas,
  };
}

/**
 * Hasta `n` relacionados PUBLICADOS: primero los `related` del JSON en su
 * orden; si alguno falta (aún no sale, o no existe), se rellena con el
 * mismo cluster y luego con la misma categoría, de lo más reciente a lo
 * más viejo. Nunca el propio artículo ni repetidos.
 */
export function relacionados<T extends BarberBlogResumen>(
  post: BarberBlogResumen,
  posts: readonly T[],
  ahora: Date,
  n = 3,
): T[] {
  const vivos = publicados(posts, ahora).filter((p) => p.slug !== post.slug);
  const porSlug = new Map(vivos.map((p) => [p.slug, p]));
  const out: T[] = [];
  const meter = (p: T | undefined) => {
    if (p && out.length < n && !out.includes(p)) out.push(p);
  };
  for (const s of post.related ?? []) meter(porSlug.get(s));
  for (const p of vivos) if (p.cluster === post.cluster) meter(p);
  for (const p of vivos) if (p.category === post.category) meter(p);
  return out;
}

/** Cuántos publicados hay por categoría (para los chips). */
export function conteoPorCategoria(posts: readonly BarberBlogResumen[], ahora: Date): Map<string, number> {
  const m = new Map<string, number>();
  for (const p of publicados(posts, ahora)) m.set(p.category, (m.get(p.category) ?? 0) + 1);
  return m;
}
