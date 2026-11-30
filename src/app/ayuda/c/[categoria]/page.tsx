import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { JsonLd } from "@/components/blog/json-ld";
import { AyudaCategoriaVista } from "@/components/ayuda/vistas";
import { listarArticulosAyuda } from "@/lib/ayuda/consultas";
import { categoriaActiva } from "@/lib/ayuda/capitulos";
import { breadcrumbCategoriaLd, collectionPageLd, metadataCategoria } from "@/lib/ayuda/seo";
import { AYUDA_BASE_PUBLICA } from "@/lib/ayuda/tipos";

interface Props {
  params: Promise<{ categoria: string }>;
}

// /ayuda/c/<slug> — una categoría (capítulo) con la lista de sus artículos.
// Mismo esquema ISR que /ayuda/[slug] (incidente del 1-oct): lista vacía en
// generateStaticParams y 5 min de vida; los datos salen de la MISMA lectura
// en caché que la portada, sin consulta propia.
// Una categoría sin artículos publicados (o un slug que no es de la lista)
// da 404 real: «Próximamente» solo existe como tarjeta en la portada.
export const revalidate = 300;

export function generateStaticParams(): { categoria: string }[] {
  return [];
}

async function cargar(slug: string) {
  const { articulos } = await listarArticulosAyuda();
  return categoriaActiva(articulos, slug);
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { categoria } = await props.params;
  const c = await cargar(categoria);
  if (!c) return { title: "Categoría no encontrada | DaleControl", robots: { index: false, follow: false } };
  return metadataCategoria(c);
}

export default async function AyudaCategoriaPage(props: Props) {
  const { categoria } = await props.params;
  const c = await cargar(categoria);
  if (!c) notFound();
  return (
    <>
      <AyudaCategoriaVista categoria={c} base={AYUDA_BASE_PUBLICA} />
      <JsonLd data={breadcrumbCategoriaLd(c)} />
      <JsonLd data={collectionPageLd(c)} />
    </>
  );
}
