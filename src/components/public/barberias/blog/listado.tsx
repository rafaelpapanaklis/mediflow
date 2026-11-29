import { conteoPorCategoria, type PaginaBlog } from "@/lib/barber/blog/publicados";
import { BARBER_BLOG_RESUMENES } from "@/lib/barber/blog/datos";
import { BARBER_BLOG_RSS_PATH, type BarberBlogResumen } from "@/lib/barber/blog/tipos";
import { ChipsCategorias, DestacadoBlog, PaginacionBlog, RejillaBlog } from "./piezas";

/** El listado del blog (página 1 = /barberias/blog, las demás /pagina/<n>). */
export function ListadoBlog({ pagina, ahora }: { pagina: PaginaBlog<BarberBlogResumen>; ahora: Date }) {
  const conteo = conteoPorCategoria(BARBER_BLOG_RESUMENES, ahora);
  const vacio = !pagina.destacado && pagina.items.length === 0;
  return (
    <main className="dcbb-main">
      <header className="dcbb-hero">
        <div className="dcbl-wrap">
          <span className="dcbl-eyebrow">Blog</span>
          <h1 className="dcbb-hero__title">
            {pagina.pagina === 1 ? "Ideas para que tu barbería funcione mejor" : `Artículos · página ${pagina.pagina}`}
          </h1>
          <p className="dcbb-hero__lead">
            Clientes, agenda, precios, comisiones y marketing para barberías en México. Explicado como se platica en la
            silla.
          </p>
          <ChipsCategorias activa="" conteo={conteo} />
        </div>
      </header>

      <section className="dcbb-list">
        <div className="dcbl-wrap">
          {vacio ? <p className="dcbb-empty">Muy pronto, los primeros artículos.</p> : null}
          {pagina.destacado ? <DestacadoBlog post={pagina.destacado} /> : null}
          {pagina.items.length > 0 ? (
            <>
              {pagina.destacado ? <h2 className="dcbb-h2 dcbb-list__title">Más artículos</h2> : null}
              <RejillaBlog posts={pagina.items} />
            </>
          ) : null}
          <PaginacionBlog pagina={pagina.pagina} total={pagina.totalPaginas} />
          <p className="dcbb-rss">
            <a href={BARBER_BLOG_RSS_PATH}>Suscríbete por RSS</a>
          </p>
        </div>
      </section>
    </main>
  );
}
