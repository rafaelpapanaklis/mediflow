/* ═══════════════════════════════════════════════════════════════════════
   BLOG DE /barberias — tipos y categorías (núcleo PURO).

   El contenido NO vive en la base: cada artículo es un JSON en
   `src/lib/barber/blog/posts/<slug>.json` con el formato fijo del trabajo
   (FORMATO-ARTICULO.md). `generar-indice.cjs` los junta en dos archivos
   generados:

     · `indice.generado.ts`  → imports estáticos de los JSON completos
       (los usa SOLO la página del artículo).
     · `resumen.generado.ts` → lo mismo sin `contentMd` ni `faq`, en línea
       (listado, categorías, RSS, sitemap e imagen OG). Así la imagen OG,
       que corre en el Edge, no carga 180 artículos enteros.

   Sin prisma y sin "server-only": se importa desde el sitemap, desde las
   páginas y desde las pruebas en node.
   ═══════════════════════════════════════════════════════════════════════ */

import categoriasJson from "./categorias.json";

export interface BarberBlogCategoriaInfo {
  slug: string;
  label: string;
  descripcion: string;
}

/** Las 7 categorías del formato. La lista la comparte el validador (CJS). */
export const BARBER_BLOG_CATEGORIAS: readonly BarberBlogCategoriaInfo[] = categoriasJson;

export function esCategoriaBlog(value: unknown): value is string {
  return typeof value === "string" && BARBER_BLOG_CATEGORIAS.some((c) => c.slug === value);
}

export function categoriaBlog(slug: string): BarberBlogCategoriaInfo | null {
  return BARBER_BLOG_CATEGORIAS.find((c) => c.slug === slug) ?? null;
}

export function etiquetaCategoriaBlog(slug: string): string {
  return categoriaBlog(slug)?.label ?? "Blog";
}

export interface BarberBlogFaq {
  q: string;
  a: string;
}

/** Lo que necesita una tarjeta, el RSS, el sitemap y la imagen OG. */
export interface BarberBlogResumen {
  slug: string;
  title: string;
  metaTitle: string;
  metaDescription: string;
  excerpt: string;
  keyword: string;
  keywords: string[];
  category: string;
  cluster: string;
  /** ISO 8601. El sitio solo enseña el artículo si publishAt <= ahora. */
  publishAt: string;
  readingMinutes: number;
  related: string[];
}

/** El artículo completo: el JSON tal cual lo escribe la redacción. */
export interface BarberBlogPost extends BarberBlogResumen {
  contentMd: string;
  faq: BarberBlogFaq[];
}

/* ── Rutas ─────────────────────────────────────────────────────────── */

export const BARBER_BLOG_PATH = "/barberias/blog" as const;
export const BARBER_BLOG_RSS_PATH = "/barberias/blog/rss.xml" as const;

export function rutaArticuloBlog(slug: string): string {
  return `${BARBER_BLOG_PATH}/${slug}`;
}

export function rutaCategoriaBlog(cat: string): string {
  return `${BARBER_BLOG_PATH}/categoria/${cat}`;
}

/** Página 1 = el índice; de la 2 en adelante, /pagina/<n>. */
export function rutaPaginaBlog(n: number): string {
  return n <= 1 ? BARBER_BLOG_PATH : `${BARBER_BLOG_PATH}/pagina/${n}`;
}

/**
 * Segmentos que ya ocupa una ruta estática bajo /barberias/blog: un artículo
 * con ese slug quedaría tapado. El validador los rechaza.
 */
export const BARBER_BLOG_SLUGS_RESERVADOS: readonly string[] = [
  "categoria",
  "pagina",
  "rss.xml",
  "opengraph-image",
  "twitter-image",
];

/** «26 de noviembre de 2026» en la zona de México. */
export function fechaBlog(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("es-MX", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "America/Mexico_City",
  }).format(d);
}
