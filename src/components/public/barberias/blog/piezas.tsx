import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { WhatsAppGlyph } from "@/components/ui/whatsapp-glyph";
import {
  BARBER_BLOG_CATEGORIAS,
  BARBER_BLOG_PATH,
  etiquetaCategoriaBlog,
  fechaBlog,
  rutaArticuloBlog,
  rutaCategoriaBlog,
  rutaPaginaBlog,
  type BarberBlogFaq,
  type BarberBlogResumen,
} from "@/lib/barber/blog/tipos";

/* ═══════════════════════════════════════════════════════════════════════
   Piezas del blog de /barberias. Todas server components, sin JS: el
   acordeón de preguntas y la tabla de contenido usan <details> nativo
   (el texto queda en el HTML para Google aunque esté cerrado).
   Estilos en blog.css (prefijo dcbb-, dentro de .dcbl).
   ═══════════════════════════════════════════════════════════════════════ */

function Meta({ post }: { post: BarberBlogResumen }) {
  return (
    <div className="dcbb-meta">
      <time dateTime={post.publishAt}>{fechaBlog(post.publishAt)}</time>
      <span className="dcbb-dot" aria-hidden="true" />
      <span>{post.readingMinutes} min de lectura</span>
    </div>
  );
}

export function TarjetaBlog({ post }: { post: BarberBlogResumen }) {
  return (
    <article className="dcbb-card">
      <span className="dcbb-cat">{etiquetaCategoriaBlog(post.category)}</span>
      <h3 className="dcbb-card__title">
        <Link href={rutaArticuloBlog(post.slug)} className="dcbb-card__link">
          {post.title}
        </Link>
      </h3>
      <p className="dcbb-card__excerpt">{post.excerpt}</p>
      <Meta post={post} />
    </article>
  );
}

export function DestacadoBlog({ post }: { post: BarberBlogResumen }) {
  return (
    <article className="dcbb-featured">
      <div className="dcbb-featured__tape" aria-hidden="true" />
      <div className="dcbb-featured__body">
        <span className="dcbb-featured__label">Lo más reciente</span>
        <span className="dcbb-cat">{etiquetaCategoriaBlog(post.category)}</span>
        <h2 className="dcbb-featured__title">
          <Link href={rutaArticuloBlog(post.slug)} className="dcbb-card__link">
            {post.title}
          </Link>
        </h2>
        <p className="dcbb-featured__excerpt">{post.excerpt}</p>
        <Meta post={post} />
      </div>
    </article>
  );
}

export function RejillaBlog({ posts }: { posts: BarberBlogResumen[] }) {
  return (
    <div className="dcbb-grid">
      {posts.map((p) => (
        <TarjetaBlog key={p.slug} post={p} />
      ))}
    </div>
  );
}

/** Chips de categoría; `activa` = la categoría de la página ("" = todas). */
export function ChipsCategorias({ activa, conteo }: { activa: string; conteo: Map<string, number> }) {
  const total = Array.from(conteo.values()).reduce((a, b) => a + b, 0);
  return (
    <nav className="dcbb-chips" aria-label="Categorías del blog">
      <Link href={BARBER_BLOG_PATH} className="dcbb-chip" aria-current={activa === "" ? "page" : undefined}>
        Todo <span className="dcbb-chip__n">{total}</span>
      </Link>
      {BARBER_BLOG_CATEGORIAS.filter((c) => (conteo.get(c.slug) ?? 0) > 0 || c.slug === activa).map((c) => (
        <Link
          key={c.slug}
          href={rutaCategoriaBlog(c.slug)}
          className="dcbb-chip"
          aria-current={activa === c.slug ? "page" : undefined}
        >
          {c.label} <span className="dcbb-chip__n">{conteo.get(c.slug) ?? 0}</span>
        </Link>
      ))}
    </nav>
  );
}

export function PaginacionBlog({ pagina, total }: { pagina: number; total: number }) {
  if (total <= 1) return null;
  const nums = Array.from({ length: total }, (_, i) => i + 1);
  return (
    <nav className="dcbb-pager" aria-label="Páginas del blog">
      {pagina > 1 ? (
        <Link href={rutaPaginaBlog(pagina - 1)} className="dcbb-pager__step" rel="prev">
          ← Anteriores
        </Link>
      ) : (
        <span />
      )}
      <ol className="dcbb-pager__nums">
        {nums.map((n) => (
          <li key={n}>
            <Link href={rutaPaginaBlog(n)} aria-current={n === pagina ? "page" : undefined}>
              {n}
            </Link>
          </li>
        ))}
      </ol>
      {pagina < total ? (
        <Link href={rutaPaginaBlog(pagina + 1)} className="dcbb-pager__step" rel="next">
          Siguientes →
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}

export function TablaContenido({ items }: { items: { id: string; titulo: string }[] }) {
  if (items.length < 2) return null;
  return (
    <details className="dcbb-toc" open>
      <summary>
        <span>En este artículo</span>
        <ChevronDown size={18} aria-hidden="true" />
      </summary>
      <ol>
        {items.map((it) => (
          <li key={it.id}>
            <a href={`#${it.id}`}>{it.titulo}</a>
          </li>
        ))}
      </ol>
    </details>
  );
}

export function PreguntasBlog({ items }: { items: BarberBlogFaq[] }) {
  if (items.length === 0) return null;
  return (
    <section className="dcbb-faq" aria-labelledby="dcbb-faq-title">
      <h2 id="dcbb-faq-title" className="dcbb-h2">
        Preguntas frecuentes
      </h2>
      <div className="dcbb-faq__list">
        {items.map((f) => (
          <details key={f.q} className="dcbb-faq__item">
            <summary>
              <span>{f.q}</span>
              <ChevronDown size={18} aria-hidden="true" />
            </summary>
            <p>{f.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

/** Compartir por WhatsApp: wa.me sin número = el usuario elige a quién. */
export function CompartirWhatsapp({ titulo, url }: { titulo: string; url: string }) {
  const href = `https://wa.me/?text=${encodeURIComponent(`${titulo} ${url}`)}`;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="dcbb-share">
      <WhatsAppGlyph size={17} />
      Compartir por WhatsApp
    </a>
  );
}

export function MigasBlog({ items }: { items: { label: string; href?: string }[] }) {
  return (
    <nav className="dcbb-crumbs" aria-label="Migas de pan">
      <ol>
        {items.map((it, i) => (
          <li key={`${it.label}-${i}`}>
            {it.href ? <Link href={it.href}>{it.label}</Link> : <span aria-current="page">{it.label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}
