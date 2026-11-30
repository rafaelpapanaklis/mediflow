import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { JsonLd } from "@/components/blog/json-ld";
import { AyudaArticuloVista } from "@/components/ayuda/vistas";
import { listarArticulosAyuda, obtenerArticuloAyuda } from "@/lib/ayuda/consultas";
import { breadcrumbArticuloLd, faqLd, howToLd, metadataArticulo, techArticleLd } from "@/lib/ayuda/seo";
import { AYUDA_BASE_PUBLICA } from "@/lib/ayuda/tipos";

interface Props {
  params: Promise<{ slug: string }>;
}

// /ayuda/<slug> — artículo público. Mismo esquema que /blog/[slug]
// (incidente del 1-oct-2026): generateStaticParams vacío para que la ruta sea
// ISR y no se renderice —con consulta— en cada visita; cada artículo se genera
// la primera vez que alguien lo pide y queda guardado 5 min. Solo
// `status = 'published'`: un borrador da 404 real.
export const revalidate = 300;

export function generateStaticParams(): { slug: string }[] {
  return [];
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { slug } = await props.params;
  const articulo = await obtenerArticuloAyuda(slug);
  if (!articulo) {
    return { title: "Artículo no encontrado | DaleControl", robots: { index: false, follow: false } };
  }
  return metadataArticulo(articulo);
}

export default async function AyudaArticuloPage(props: Props) {
  const { slug } = await props.params;
  const articulo = await obtenerArticuloAyuda(slug);
  if (!articulo) notFound();
  const { articulos } = await listarArticulosAyuda();

  const howTo = howToLd(articulo);
  const faq = faqLd(articulo);
  return (
    <>
      <AyudaArticuloVista articulo={articulo} todos={articulos} base={AYUDA_BASE_PUBLICA} />
      <JsonLd data={breadcrumbArticuloLd(articulo)} />
      <JsonLd data={techArticleLd(articulo)} />
      {howTo ? <JsonLd data={howTo} /> : null}
      {faq ? <JsonLd data={faq} /> : null}
    </>
  );
}
