import type { Metadata } from "next";
import { resumenesPublicados } from "@/lib/barber/blog/datos";
import { paginaDelListado } from "@/lib/barber/blog/publicados";
import { BARBER_BLOG_PATH } from "@/lib/barber/blog/tipos";
import { BARBER_BLOG_DESCRIPCION, BARBER_BLOG_NOMBRE, metadataBlog } from "@/lib/barber/blog/metadata";
import { ListadoBlog } from "@/components/public/barberias/blog/listado";

/* /barberias/blog — el índice. Sin base: lee los JSON del repo y enseña
   SOLO lo publicado (publishAt <= ahora). ISR de 1 h: un artículo
   programado aparece solo, sin deploy, a lo más una hora después. */
export const revalidate = 3600;

export function generateMetadata(): Metadata {
  return metadataBlog({
    title: `${BARBER_BLOG_NOMBRE}: guías para barberías en México`,
    description: BARBER_BLOG_DESCRIPCION,
    path: BARBER_BLOG_PATH,
  });
}

export default function BarberBlogIndexPage() {
  const ahora = new Date();
  // La página 1 siempre existe (aunque no haya nada publicado todavía).
  const pagina = paginaDelListado(resumenesPublicados(ahora), 1)!;
  return <ListadoBlog pagina={pagina} ahora={ahora} />;
}
