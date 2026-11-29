import { SITE_URL } from "@/lib/seo";
import { resumenesPublicados } from "@/lib/barber/blog/datos";
import { BARBER_BLOG_RSS_LIMITE } from "@/lib/barber/blog/publicados";
import { BARBER_BLOG_PATH, BARBER_BLOG_RSS_PATH, etiquetaCategoriaBlog, rutaArticuloBlog } from "@/lib/barber/blog/tipos";
import { BARBER_BLOG_DESCRIPCION, BARBER_BLOG_NOMBRE } from "@/lib/barber/blog/metadata";

/* /barberias/blog/rss.xml — los últimos 50 PUBLICADOS (publishAt <= ahora).
   Segmento estático: gana sobre [slug] (y "rss.xml" es slug reservado). */
export const revalidate = 3600;

function xml(value: string): string {
  return (value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function GET() {
  const posts = resumenesPublicados(new Date()).slice(0, BARBER_BLOG_RSS_LIMITE);
  const items = posts.map((p) => {
    const url = `${SITE_URL}${rutaArticuloBlog(p.slug)}`;
    return [
      "    <item>",
      `      <title>${xml(p.title)}</title>`,
      `      <link>${xml(url)}</link>`,
      `      <guid isPermaLink="true">${xml(url)}</guid>`,
      `      <description>${xml(p.excerpt)}</description>`,
      `      <category>${xml(etiquetaCategoriaBlog(p.category))}</category>`,
      `      <pubDate>${new Date(p.publishAt).toUTCString()}</pubDate>`,
      "    </item>",
    ].join("\n");
  });
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${xml(BARBER_BLOG_NOMBRE)}</title>`,
    `    <link>${SITE_URL}${BARBER_BLOG_PATH}</link>`,
    `    <description>${xml(BARBER_BLOG_DESCRIPCION)}</description>`,
    "    <language>es-MX</language>",
    `    <lastBuildDate>${(posts[0] ? new Date(posts[0].publishAt) : new Date()).toUTCString()}</lastBuildDate>`,
    `    <atom:link href="${SITE_URL}${BARBER_BLOG_RSS_PATH}" rel="self" type="application/rss+xml" />`,
    ...items,
    "  </channel>",
    "</rss>",
  ].join("\n");
  return new Response(body, {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
