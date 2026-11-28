import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BARBER_BLOG_RESUMENES, resumenesDeCategoria } from "@/lib/barber/blog/datos";
import { conteoPorCategoria } from "@/lib/barber/blog/publicados";
import {
  BARBER_BLOG_CATEGORIAS,
  BARBER_BLOG_PATH,
  categoriaBlog,
  rutaCategoriaBlog,
} from "@/lib/barber/blog/tipos";
import { BARBER_BLOG_NOMBRE, metadataBlog } from "@/lib/barber/blog/metadata";
import { ChipsCategorias, MigasBlog, RejillaBlog } from "@/components/public/barberias/blog/piezas";

/* /barberias/blog/categoria/<cat>. Solo las 7 del formato (dynamicParams
   false → cualquier otra es 404). Lista TODOS los publicados de la
   categoría, del más reciente al más viejo. Sin artículos todavía: se
   pinta con «muy pronto» y noindex (y el sitemap no la anuncia). */
export const revalidate = 3600;
export const dynamicParams = false;

interface Props {
  params: Promise<{ cat: string }>;
}

export function generateStaticParams(): { cat: string }[] {
  return BARBER_BLOG_CATEGORIAS.map((c) => ({ cat: c.slug }));
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { cat } = await props.params;
  const info = categoriaBlog(cat);
  if (!info) return { robots: { index: false, follow: false } };
  return metadataBlog({
    title: `${info.label} para barberías | ${BARBER_BLOG_NOMBRE}`,
    description: info.descripcion,
    path: rutaCategoriaBlog(cat),
    noindex: resumenesDeCategoria(cat).length === 0,
  });
}

export default async function BarberBlogCategoriaPage(props: Props) {
  const { cat } = await props.params;
  const info = categoriaBlog(cat);
  if (!info) notFound();
  const ahora = new Date();
  const posts = resumenesDeCategoria(cat, ahora);
  const conteo = conteoPorCategoria(BARBER_BLOG_RESUMENES, ahora);
  return (
    <main className="dcbb-main">
      <header className="dcbb-hero">
        <div className="dcbl-wrap">
          <MigasBlog
            items={[
              { label: "Barberías", href: "/barberias" },
              { label: "Blog", href: BARBER_BLOG_PATH },
              { label: info.label },
            ]}
          />
          <h1 className="dcbb-hero__title">{info.label}</h1>
          <p className="dcbb-hero__lead">{info.descripcion}</p>
          <ChipsCategorias activa={cat} conteo={conteo} />
        </div>
      </header>
      <section className="dcbb-list">
        <div className="dcbl-wrap">
          {posts.length > 0 ? (
            <RejillaBlog posts={posts} />
          ) : (
            <p className="dcbb-empty">Muy pronto, los primeros artículos de {info.label.toLowerCase()}.</p>
          )}
        </div>
      </section>
    </main>
  );
}
