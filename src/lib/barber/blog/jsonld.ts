/* ═══════════════════════════════════════════════════════════════════════
   Datos estructurados de un artículo del blog de /barberias — PURO.

   Un solo `@graph` con Article + BreadcrumbList + FAQPage (este último
   solo si hay preguntas: un FAQPage vacío es un resultado inválido). El
   FAQ lleva EXACTAMENTE los textos del acordeón visible.

   Aquí no se serializa: la página lo pasa por `serializeBarberJsonLd`
   (marketing.ts), el serializador seguro del vertical.
   ═══════════════════════════════════════════════════════════════════════ */

import { SITE_URL } from "@/lib/seo";
import { BARBER_PRODUCT_NAME } from "@/lib/barber/marketing";
import {
  BARBER_BLOG_PATH,
  etiquetaCategoriaBlog,
  rutaArticuloBlog,
  rutaCategoriaBlog,
  type BarberBlogPost,
} from "./tipos";

export function urlAbsolutaBlog(path: string): string {
  return path.startsWith("http") ? path : `${SITE_URL}${path}`;
}

export function articuloBlogLd(post: BarberBlogPost, opts: { imagen: string }): object {
  const url = urlAbsolutaBlog(rutaArticuloBlog(post.slug));
  const categoria = etiquetaCategoriaBlog(post.category);
  const editor = {
    "@type": "Organization",
    name: BARBER_PRODUCT_NAME,
    url: urlAbsolutaBlog("/barberias"),
  };

  const graph: object[] = [
    {
      "@type": "Article",
      "@id": `${url}#articulo`,
      headline: post.title.slice(0, 110),
      description: post.metaDescription,
      url,
      mainEntityOfPage: { "@type": "WebPage", "@id": url },
      datePublished: post.publishAt,
      dateModified: post.publishAt,
      inLanguage: "es-MX",
      articleSection: categoria,
      keywords: [post.keyword, ...post.keywords].join(", "),
      image: [urlAbsolutaBlog(opts.imagen)],
      author: editor,
      publisher: editor,
    },
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { name: "Barberías", path: "/barberias" },
        { name: "Blog", path: BARBER_BLOG_PATH },
        { name: categoria, path: rutaCategoriaBlog(post.category) },
        { name: post.title, path: rutaArticuloBlog(post.slug) },
      ].map((m, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: m.name,
        item: urlAbsolutaBlog(m.path),
      })),
    },
  ];

  if (post.faq.length > 0) {
    graph.push({
      "@type": "FAQPage",
      mainEntity: post.faq.map((f) => ({
        "@type": "Question",
        name: f.q,
        acceptedAnswer: { "@type": "Answer", text: f.a },
      })),
    });
  }

  return { "@context": "https://schema.org", "@graph": graph };
}
