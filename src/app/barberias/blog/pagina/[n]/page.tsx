import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { resumenesPublicados } from "@/lib/barber/blog/datos";
import { paginaDelListado } from "@/lib/barber/blog/publicados";
import { BARBER_BLOG_PATH, rutaPaginaBlog } from "@/lib/barber/blog/tipos";
import { BARBER_BLOG_DESCRIPCION, BARBER_BLOG_NOMBRE, metadataBlog } from "@/lib/barber/blog/metadata";
import { ListadoBlog } from "@/components/public/barberias/blog/listado";

/* /barberias/blog/pagina/<n> (n >= 2). La 1 redirige al índice; una página
   que no existe (o con basura en <n>) es 404. Páginas nuevas aparecen
   solas por ISR conforme se publican artículos. */
export const revalidate = 3600;

interface Props {
  params: Promise<{ n: string }>;
}

function numero(n: string): number {
  return /^[1-9][0-9]{0,3}$/.test(n) ? Number(n) : NaN;
}

export function generateStaticParams(): { n: string }[] {
  const total = paginaDelListado(resumenesPublicados(), 1)?.totalPaginas ?? 1;
  return Array.from({ length: Math.max(0, total - 1) }, (_, i) => ({ n: String(i + 2) }));
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { n } = await props.params;
  const num = numero(n);
  return metadataBlog({
    title: `${BARBER_BLOG_NOMBRE} · página ${Number.isFinite(num) ? num : n}`,
    description: BARBER_BLOG_DESCRIPCION,
    path: Number.isFinite(num) ? rutaPaginaBlog(num) : BARBER_BLOG_PATH,
  });
}

export default async function BarberBlogPaginaPage(props: Props) {
  const { n } = await props.params;
  const num = numero(n);
  if (num === 1) permanentRedirect(BARBER_BLOG_PATH);
  const ahora = new Date();
  const pagina = Number.isFinite(num) ? paginaDelListado(resumenesPublicados(ahora), num) : null;
  if (!pagina) notFound();
  return <ListadoBlog pagina={pagina} ahora={ahora} />;
}
