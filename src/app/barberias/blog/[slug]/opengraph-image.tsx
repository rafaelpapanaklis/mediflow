import { ImageResponse } from "next/og";
import landingEs from "@/i18n/dictionaries/barber/landing.es.json";
import { BarberOgArtwork } from "@/components/public/barberias/og-artwork";
import { articuloResumen } from "@/lib/barber/blog/datos";
import { etiquetaCategoriaBlog } from "@/lib/barber/blog/tipos";

/* Imagen social de cada artículo (1200×630), con el arte de /barberias.
   Edge, como la de la landing: lee SOLO resumen.generado.ts (sin el texto
   de los artículos). Un programado o inexistente → 404, igual que la
   página. Ningún precio en la imagen. */
export const runtime = "edge";
export const alt = "Blog de DaleControl Barber";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const post = articuloResumen(slug, new Date());
  if (!post) return new Response("No encontrado", { status: 404 });
  const titulo = post.title.length > 90 ? `${post.title.slice(0, 87).trimEnd()}…` : post.title;
  return new ImageResponse(
    (
      <BarberOgArtwork
        brand={landingEs.nav.brand}
        vertical={`${landingEs.nav.vertical} · Blog`}
        title={titulo}
        sub={etiquetaCategoriaBlog(post.category)}
        titleSize={titulo.length > 60 ? 52 : 62}
        footer={`dalecontrol.com/barberias/blog`}
      />
    ),
    { ...size },
  );
}
