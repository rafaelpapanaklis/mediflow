import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/* ═══════════════════════════════════════════════════════════════════════
   Markdown del blog de /barberias. Mismo criterio de seguridad que el del
   dental (src/components/blog/markdown.tsx), con las clases del vertical:
     · sin rehype-raw: el HTML del texto NO se interpreta y `skipHtml` lo
       descarta (el validador además lo rechaza antes);
     · el urlTransform por defecto de react-markdown neutraliza javascript:;
     · `disallowedElements` como defensa redundante (incluye input: una
       lista de tareas «- [ ]» sale como lista normal, sin casillas).
   Server component sin hooks.
   ═══════════════════════════════════════════════════════════════════════ */

const DISALLOWED = ["script", "iframe", "style", "object", "embed", "form", "input", "h1"];

function esExterno(href: string | undefined): boolean {
  return !!href && /^https?:\/\//i.test(href);
}

/** Slug del artículo al que apunta un enlace interno del blog, o null. */
export function slugDeEnlaceBlog(href: string | undefined): string | null {
  const m = href?.match(/^\/barberias\/blog\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?(?:[?#].*)?$/);
  if (!m || m[1] === "categoria" || m[1] === "pagina") return null;
  return m[1];
}

/**
 * `enlaceVivo(slug)`: ¿ese artículo ya está publicado? Los redactores
 * enlazan a vecinos del plan que salen DÍAS después; un enlace a un
 * programado sería un 404 para el lector y para Google. Mientras no salga,
 * el texto se pinta sin enlace; la página es ISR (1 h), así que el enlace
 * aparece solo cuando el destino se publica.
 */
function componentes(enlaceVivo?: (slug: string) => boolean): Components {
  return {
    a({ node, href, children, ...rest }) {
      if (esExterno(href)) {
        return (
          <a href={href} target="_blank" rel="noopener noreferrer" {...rest}>
            {children}
          </a>
        );
      }
      const destino = slugDeEnlaceBlog(href);
      if (destino && enlaceVivo && !enlaceVivo(destino)) {
        return <span data-pronto={destino}>{children}</span>;
      }
      return (
        <a href={href} {...rest}>
          {children}
        </a>
      );
    },
    img({ node, src, alt, ...rest }) {
      // eslint-disable-next-line @next/next/no-img-element
      return <img src={typeof src === "string" ? src : undefined} alt={alt ?? ""} loading="lazy" decoding="async" {...rest} />;
    },
    // Las tablas anchas se desplazan dentro de su caja, nunca el body.
    table({ node, children, ...rest }) {
      return (
        <div className="dcbb-tabla" role="region" aria-label="Tabla" tabIndex={0}>
          <table {...rest}>{children}</table>
        </div>
      );
    },
  };
}

export function BarberBlogMarkdown({ md, enlaceVivo }: { md: string; enlaceVivo?: (slug: string) => boolean }) {
  if (!md) return null;
  // .dcbb-md acota los estilos de texto: los anuncios, que viven entre
  // secciones, no heredan subrayados, viñetas ni márgenes del artículo.
  return (
    <div className="dcbb-md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={DISALLOWED} unwrapDisallowed components={componentes(enlaceVivo)}>
        {md}
      </ReactMarkdown>
    </div>
  );
}
