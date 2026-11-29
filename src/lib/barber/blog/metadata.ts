import type { Metadata } from "next";
import { SITE_URL } from "@/lib/seo";
import { BARBER_PRODUCT_NAME } from "@/lib/barber/marketing";

/* Metadata de las páginas del blog de /barberias: canónica, OG y Twitter.
   La imagen la pone opengraph-image.tsx / twitter-image.tsx (convención de
   archivo de Next) — no se declara aquí para no duplicarla. */

export const BARBER_BLOG_NOMBRE = "Blog de DaleControl Barber" as const;
export const BARBER_BLOG_DESCRIPCION =
  "Guías prácticas para dueños y barberos en México: clientes, agenda, precios, comisiones, marketing y finanzas, en pesos y sin rodeos.";

export function metadataBlog(opts: {
  title: string;
  description: string;
  path: string;
  tipo?: "website" | "article";
  publicado?: string;
  keywords?: string[];
  seccion?: string;
  noindex?: boolean;
}): Metadata {
  const url = `${SITE_URL}${opts.path}`;
  return {
    title: { absolute: opts.title },
    description: opts.description,
    ...(opts.keywords && opts.keywords.length ? { keywords: opts.keywords } : {}),
    alternates: {
      canonical: url,
      types: { "application/rss+xml": `${SITE_URL}/barberias/blog/rss.xml` },
    },
    robots: opts.noindex ? { index: false, follow: true } : { index: true, follow: true },
    openGraph: {
      type: opts.tipo ?? "website",
      locale: "es_MX",
      url,
      siteName: BARBER_PRODUCT_NAME,
      title: opts.title,
      description: opts.description,
      ...(opts.tipo === "article" && opts.publicado
        ? { publishedTime: opts.publicado, section: opts.seccion }
        : {}),
    },
    twitter: {
      card: "summary_large_image",
      title: opts.title,
      description: opts.description,
    },
  };
}
