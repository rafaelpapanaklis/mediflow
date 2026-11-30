// SEO del Centro de Ayuda: metadata y JSON-LD — funciones puras.
//
// Solo la versión PÚBLICA (/ayuda) es indexable. La del panel lleva noindex
// (además de estar detrás de sesión y del disallow de /dashboard en robots).

import type { Metadata } from "next";
import { SITE_NAME, SITE_URL } from "@/lib/seo";
import {
  AYUDA_BASE_PUBLICA,
  AYUDA_NOMBRE,
  AYUDA_NOMBRE_CORTO,
  type AyudaArticulo,
} from "./tipos";
import { nombreDeCategoria, rutaCategoria, slugDeCategoria, type CategoriaAyuda } from "./capitulos";
import { extraerPasos, extraerPreguntas, primeraImagen } from "./contenido";

/** Tope de Google para el <title> que se ve en resultados. */
export const AYUDA_TITLE_MAX = 60;
export const AYUDA_OG_DEFAULT = "/og/default.png";

/** Recorta a `max` caracteres sin partir palabras (con «…» si hizo falta). */
export function recortar(s: string, max: number): string {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const corte = t.slice(0, max - 1);
  const espacio = corte.lastIndexOf(" ");
  return `${(espacio > max * 0.6 ? corte.slice(0, espacio) : corte).replace(/[\s,.;:–-]+$/, "")}…`;
}

export function urlArticulo(slug: string): string {
  return `${SITE_URL}${AYUDA_BASE_PUBLICA}/${slug}`;
}

/** Título del <title>: metaTitle (o el título) ≤ 60, SIN la plantilla «| DaleControl» del layout raíz. */
export function tituloSeo(a: Pick<AyudaArticulo, "metaTitle" | "titulo">): string {
  return recortar(a.metaTitle?.trim() || a.titulo, AYUDA_TITLE_MAX);
}

export const AYUDA_INDICE_TITLE = "Centro de Ayuda DaleControl: guías del software";
export const AYUDA_INDICE_DESCRIPTION =
  "Guías paso a paso de DaleControl, el software para clínicas dentales: agenda, pacientes, cobros, WhatsApp y configuración, ordenadas por categoría.";

export function metadataIndice(): Metadata {
  const url = `${SITE_URL}${AYUDA_BASE_PUBLICA}`;
  return {
    title: { absolute: AYUDA_INDICE_TITLE },
    description: AYUDA_INDICE_DESCRIPTION,
    keywords: [
      "centro de ayuda DaleControl",
      "manual software dental",
      "tutorial software para clínicas dentales",
      "ayuda DaleControl",
    ],
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: {
      title: AYUDA_INDICE_TITLE,
      description: AYUDA_INDICE_DESCRIPTION,
      url,
      siteName: SITE_NAME,
      locale: "es_MX",
      type: "website",
      images: [{ url: AYUDA_OG_DEFAULT, width: 1200, height: 630, alt: AYUDA_NOMBRE }],
    },
  };
}

export function metadataArticulo(a: AyudaArticulo): Metadata {
  const url = urlArticulo(a.slug);
  const title = tituloSeo(a);
  const description = a.metaDescription?.trim() || recortar(a.resumen, 155);
  const imagen = primeraImagen(a.contentMd);
  return {
    title: { absolute: title },
    description,
    keywords: a.keywords.length > 0 ? a.keywords : undefined,
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: {
      title,
      description,
      url,
      siteName: SITE_NAME,
      locale: "es_MX",
      type: "article",
      publishedTime: a.createdAt,
      modifiedTime: a.updatedAt,
      section: nombreDeCategoria(a),
      tags: a.keywords,
      images: imagen ? [{ url: imagen, alt: a.titulo }] : [{ url: AYUDA_OG_DEFAULT, width: 1200, height: 630, alt: a.titulo }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [imagen ?? AYUDA_OG_DEFAULT],
    },
  };
}

/** Metadata de las páginas del PANEL: título de pestaña y noindex. */
export function metadataPanel(titulo?: string): Metadata {
  const t = titulo ? `${titulo} — ${AYUDA_NOMBRE_CORTO}` : `${AYUDA_NOMBRE_CORTO} — ${SITE_NAME}`;
  return { title: { absolute: t }, robots: { index: false, follow: false } };
}

const ORG = { "@type": "Organization", name: SITE_NAME, url: SITE_URL } as const;

export function breadcrumbIndiceLd() {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Inicio", item: `${SITE_URL}/` },
      { "@type": "ListItem", position: 2, name: AYUDA_NOMBRE_CORTO, item: `${SITE_URL}${AYUDA_BASE_PUBLICA}` },
    ],
  };
}

export function breadcrumbArticuloLd(a: AyudaArticulo) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: AYUDA_NOMBRE_CORTO, item: `${SITE_URL}${AYUDA_BASE_PUBLICA}` },
      {
        "@type": "ListItem",
        position: 2,
        name: nombreDeCategoria(a),
        item: urlCategoria(slugDeCategoria(a)),
      },
      { "@type": "ListItem", position: 3, name: a.titulo, item: urlArticulo(a.slug) },
    ],
  };
}

export function techArticleLd(a: AyudaArticulo) {
  const url = urlArticulo(a.slug);
  const imagen = primeraImagen(a.contentMd);
  return {
    "@context": "https://schema.org",
    "@type": "TechArticle",
    headline: recortar(a.titulo, 110),
    description: a.metaDescription || a.resumen,
    url,
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    datePublished: a.createdAt,
    dateModified: a.updatedAt,
    inLanguage: "es-MX",
    articleSection: nombreDeCategoria(a),
    isPartOf: { "@type": "WebSite", name: AYUDA_NOMBRE, url: `${SITE_URL}${AYUDA_BASE_PUBLICA}` },
    image: [imagen ?? `${SITE_URL}${AYUDA_OG_DEFAULT}`],
    author: ORG,
    publisher: ORG,
    ...(a.keywords.length > 0 ? { keywords: a.keywords.join(", ") } : {}),
    // Sin VideoObject a propósito: Google lo exige con `uploadDate` y no lo
    // tenemos (el artículo solo guarda la URL). Un VideoObject incompleto es
    // un error en Rich Results; el video se ve igual en la página.
  };
}

/** HowTo solo si el cuerpo trae «## Pasos» (o «Cómo …») con lista numerada. */
export function howToLd(a: AyudaArticulo) {
  const pasos = extraerPasos(a.contentMd);
  if (pasos.length === 0) return null;
  const url = urlArticulo(a.slug);
  return {
    "@context": "https://schema.org",
    "@type": "HowTo",
    name: a.titulo,
    description: a.resumen,
    inLanguage: "es-MX",
    step: pasos.map((p) => ({
      "@type": "HowToStep",
      position: p.posicion,
      name: recortar(p.texto, 110),
      text: p.texto,
      url: `${url}#paso-${p.posicion}`,
      ...(p.imagen ? { image: p.imagen } : {}),
    })),
  };
}

/** FAQPage solo si el cuerpo trae «## Preguntas frecuentes» con preguntas y respuestas. */
export function faqLd(a: AyudaArticulo) {
  const preguntas = extraerPreguntas(a.contentMd);
  if (preguntas.length === 0) return null;
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    inLanguage: "es-MX",
    mainEntity: preguntas.map((p) => ({
      "@type": "Question",
      name: p.pregunta,
      acceptedAnswer: { "@type": "Answer", text: p.respuesta },
    })),
  };
}

// ── Páginas de categoría (/ayuda/c/<slug>) ─────────────────────────────────

export function urlCategoria(slug: string): string {
  return `${SITE_URL}${rutaCategoria(AYUDA_BASE_PUBLICA, slug)}`;
}

/** «Agenda y citas · Ayuda DaleControl» (≤ 60, sin la plantilla del layout). */
export function tituloCategoria(c: Pick<CategoriaAyuda, "nombre">): string {
  const largo = `${c.nombre} · Centro de Ayuda DaleControl`;
  return largo.length <= AYUDA_TITLE_MAX ? largo : recortar(`${c.nombre} · Ayuda DaleControl`, AYUDA_TITLE_MAX);
}

export function descripcionCategoria(c: Pick<CategoriaAyuda, "nombre" | "descripcion" | "articulos">): string {
  const base = c.descripcion || `Guías de ${c.nombre} en DaleControl.`;
  return recortar(`${base} ${c.articulos.length > 1 ? `${c.articulos.length} guías paso a paso` : "Guía paso a paso"} del Centro de Ayuda.`, 160);
}

export function metadataCategoria(c: CategoriaAyuda): Metadata {
  const url = urlCategoria(c.slug);
  const title = tituloCategoria(c);
  const description = descripcionCategoria(c);
  return {
    title: { absolute: title },
    description,
    keywords: [c.nombre, `${c.nombre} DaleControl`, "centro de ayuda DaleControl", "software para clínicas dentales"],
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: {
      title,
      description,
      url,
      siteName: SITE_NAME,
      locale: "es_MX",
      type: "website",
      images: [{ url: AYUDA_OG_DEFAULT, width: 1200, height: 630, alt: c.nombre }],
    },
  };
}

export function breadcrumbCategoriaLd(c: Pick<CategoriaAyuda, "nombre" | "slug">) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: AYUDA_NOMBRE_CORTO, item: `${SITE_URL}${AYUDA_BASE_PUBLICA}` },
      { "@type": "ListItem", position: 2, name: c.nombre, item: urlCategoria(c.slug) },
    ],
  };
}

/** CollectionPage con la ItemList de los artículos de la categoría, en orden. */
export function collectionPageLd(c: CategoriaAyuda) {
  const url = urlCategoria(c.slug);
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: c.nombre,
    description: descripcionCategoria(c),
    url,
    inLanguage: "es-MX",
    isPartOf: { "@type": "WebSite", name: AYUDA_NOMBRE, url: `${SITE_URL}${AYUDA_BASE_PUBLICA}` },
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: c.articulos.length,
      itemListElement: c.articulos.map((a, i) => ({
        "@type": "ListItem",
        position: i + 1,
        url: urlArticulo(a.slug),
        name: a.titulo,
      })),
    },
  };
}
