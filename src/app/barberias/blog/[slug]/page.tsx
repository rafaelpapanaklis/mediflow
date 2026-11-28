import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getBarberDict } from "@/i18n/dictionaries/barber";
import { makeBarberT } from "@/lib/barber/i18n";
import { getBarberPlans } from "@/lib/barber/plans";
import { barberFromPriceLabel, barberPlanRequiredFor, serializeBarberJsonLd } from "@/lib/barber/marketing";
import { SITE_URL } from "@/lib/seo";
import { articuloCompleto } from "@/lib/barber/blog/articulos";
import { BARBER_BLOG_RESUMENES, resumenesPublicados } from "@/lib/barber/blog/datos";
import { articuloBlogLd } from "@/lib/barber/blog/jsonld";
import { metadataBlog } from "@/lib/barber/blog/metadata";
import { relacionados } from "@/lib/barber/blog/publicados";
import { partirEnSecciones, tablaDeContenido } from "@/lib/barber/blog/secciones";
import {
  BARBER_BLOG_PATH,
  etiquetaCategoriaBlog,
  fechaBlog,
  rutaArticuloBlog,
  rutaCategoriaBlog,
} from "@/lib/barber/blog/tipos";
import { ArticuloCuerpo } from "@/components/public/barberias/blog/cuerpo";
import {
  CompartirWhatsapp,
  MigasBlog,
  PreguntasBlog,
  RejillaBlog,
  TablaContenido,
} from "@/components/public/barberias/blog/piezas";

/* ═══════════════════════════════════════════════════════════════════════
   /barberias/blog/<slug> — el artículo.

   ── PUBLICACIÓN PROGRAMADA ────────────────────────────────────────────
   generateStaticParams pre-genera SOLO lo publicado al momento del build.
   Un programado se genera bajo demanda la primera vez que alguien lo pide
   DESPUÉS de su hora (dynamicParams por defecto) y antes de eso es 404:
   articuloCompleto() aplica `publishAt <= ahora`. ISR de 1 h: el 404 de
   un programado también caduca, así que sale solo sin deploy.

   ── PRECIO DEL ANUNCIO ────────────────────────────────────────────────
   getBarberPlans() (barber_plan_configs, caché 60 s + seed de respaldo):
   el «desde $X» de los anuncios nunca está escrito en el código.
   ═══════════════════════════════════════════════════════════════════════ */
export const revalidate = 3600;

interface Props {
  params: Promise<{ slug: string }>;
}

export function generateStaticParams(): { slug: string }[] {
  return resumenesPublicados().map((p) => ({ slug: p.slug }));
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { slug } = await props.params;
  const post = articuloCompleto(slug);
  if (!post) return { title: "Artículo no encontrado", robots: { index: false, follow: false } };
  return metadataBlog({
    title: post.metaTitle,
    description: post.metaDescription,
    path: rutaArticuloBlog(post.slug),
    tipo: "article",
    publicado: post.publishAt,
    seccion: etiquetaCategoriaBlog(post.category),
    keywords: [post.keyword, ...post.keywords],
  });
}

export default async function BarberBlogArticuloPage(props: Props) {
  const { slug } = await props.params;
  const ahora = new Date();
  const post = articuloCompleto(slug, ahora);
  if (!post) notFound();

  const t = makeBarberT(getBarberDict("es"), "barber.landing");
  const plans = await getBarberPlans();
  const from = barberFromPriceLabel(plans);
  const planDelBot = barberPlanRequiredFor(plans, "whatsappBot")?.name ?? null;

  const secciones = partirEnSecciones(post.contentMd);
  const toc = tablaDeContenido(secciones);
  const vecinos = relacionados(post, BARBER_BLOG_RESUMENES, ahora, 3);
  // Enlaces del texto a artículos aún programados: texto plano hasta que salgan.
  const vivos = new Set(resumenesPublicados(ahora).map((p) => p.slug));
  const categoria = etiquetaCategoriaBlog(post.category);
  const url = `${SITE_URL}${rutaArticuloBlog(post.slug)}`;
  const ld = articuloBlogLd(post, { imagen: `${rutaArticuloBlog(post.slug)}/opengraph-image` });

  return (
    <main className="dcbb-main">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeBarberJsonLd(ld) }} />
      <article className="dcbb-article">
        <header className="dcbb-article__head">
          <div className="dcbb-read">
            <MigasBlog
              items={[
                { label: "Blog", href: BARBER_BLOG_PATH },
                { label: categoria, href: rutaCategoriaBlog(post.category) },
              ]}
            />
            <h1 className="dcbb-article__title">{post.title}</h1>
            <p className="dcbb-article__lede">{post.excerpt}</p>
            <div className="dcbb-article__meta">
              <div className="dcbb-meta">
                <time dateTime={post.publishAt}>{fechaBlog(post.publishAt)}</time>
                <span className="dcbb-dot" aria-hidden="true" />
                <span>{post.readingMinutes} min de lectura</span>
              </div>
              <CompartirWhatsapp titulo={post.title} url={url} />
            </div>
          </div>
        </header>

        <div className="dcbb-read dcbb-article__body">
          <TablaContenido items={toc} />
          <ArticuloCuerpo
            t={t}
            slug={post.slug}
            titulo={post.title}
            secciones={secciones}
            from={from}
            planDelBot={planDelBot}
            enlaceVivo={(s) => vivos.has(s)}
          />
          <PreguntasBlog items={post.faq} />
          <div className="dcbb-article__end">
            <p>¿Te sirvió? Pásaselo a alguien que tenga barbería.</p>
            <CompartirWhatsapp titulo={post.title} url={url} />
          </div>
        </div>
      </article>

      {vecinos.length > 0 ? (
        <section className="dcbb-related" aria-labelledby="dcbb-related-title">
          <div className="dcbl-wrap">
            <h2 id="dcbb-related-title" className="dcbb-h2">
              Sigue leyendo
            </h2>
            <RejillaBlog posts={vecinos} />
          </div>
        </section>
      ) : null}
    </main>
  );
}
