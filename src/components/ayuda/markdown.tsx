import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { rehypeAnclasAyuda } from "@/lib/ayuda/rehype-anclas";
import { tipoDeAviso } from "@/lib/ayuda/contenido";
import { ligaInterna, type AyudaBase } from "@/lib/ayuda/tipos";

// ─────────────────────────────────────────────────────────────────────────────
// Markdown de un artículo del Centro de Ayuda.
//
// Mismo dialecto (react-markdown + remark-gfm) y MISMOS invariantes de
// seguridad que el renderer del blog (src/components/blog/markdown.tsx):
//   · sin rehype-raw y `skipHtml`: el HTML que venga dentro NO se interpreta;
//   · `urlTransform` por defecto (neutraliza `javascript:`);
//   · `disallowedElements` como defensa redundante.
// Lo que cambia respecto al blog, y por eso es otro componente:
//   · el único plugin rehype pone ANCLAS (ids en h2/h3 y «paso-N» en los
//     pasos, a los que apunta el JSON-LD HowTo) — no crea nodos;
//   · `> **Consejo:**` / `> **Importante:**` se pintan como aviso;
//   · dentro del panel, las ligas `/ayuda/<slug>` van a `/dashboard/ayuda/<slug>`;
//   · los colores salen de variables `--cda-*`, que en el panel son los tokens
//     del panel (claro/oscuro).
// Sin "use client" y sin hooks: se pinta en el servidor (Google lee el texto).
// ─────────────────────────────────────────────────────────────────────────────

const DISALLOWED = ["script", "iframe", "style", "object", "embed", "form", "input"];

type NodoHast = { type: string; tagName?: string; value?: string; children?: NodoHast[] };

function textoDe(n: NodoHast | undefined): string {
  if (!n) return "";
  if (n.type === "text") return n.value ?? "";
  return (n.children ?? []).map(textoDe).join("");
}

/** «> **Consejo:** …» → "consejo". Mira el primer <strong> del primer párrafo. */
function avisoDe(node: NodoHast | undefined): "consejo" | "importante" | null {
  const p = node?.children?.find((c) => c.type === "element" && c.tagName === "p");
  const primero = p?.children?.find((c) => !(c.type === "text" && !(c.value ?? "").trim()));
  if (!primero || primero.type !== "element" || primero.tagName !== "strong") return null;
  return tipoDeAviso(textoDe(primero));
}

function componentes(base: AyudaBase): Components {
  return {
    a({ node, href, children, ...rest }) {
      if (href && /^https?:\/\//i.test(href)) {
        return (
          <a href={href} target="_blank" rel="noopener noreferrer" {...rest}>
            {children}
          </a>
        );
      }
      return (
        <a href={ligaInterna(href, base)} {...rest}>
          {children}
        </a>
      );
    },
    // <img> plano con carga diferida: las imágenes viven en el bucket público
    // «blog» de Supabase (next/image pediría remotePatterns por dominio).
    img({ node, src, alt, ...rest }) {
      // eslint-disable-next-line @next/next/no-img-element
      return <img src={typeof src === "string" ? src : undefined} alt={alt ?? ""} loading="lazy" decoding="async" {...rest} />;
    },
    table({ node, children, ...rest }) {
      return (
        <div className="cda-prosa__tabla">
          <table {...rest}>{children}</table>
        </div>
      );
    },
    blockquote({ node, children, ...rest }) {
      const tipo = avisoDe(node as unknown as NodoHast);
      if (!tipo) return <blockquote {...rest}>{children}</blockquote>;
      return (
        <aside className={`cda-aviso cda-aviso--${tipo}`} role="note">
          {children}
        </aside>
      );
    },
  };
}

export function AyudaMarkdown({ content, base }: { content: string; base: AyudaBase }) {
  return (
    <div className="cda-prosa">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeAnclasAyuda]}
        skipHtml
        disallowedElements={DISALLOWED}
        unwrapDisallowed
        components={componentes(base)}
      >
        {content ?? ""}
      </ReactMarkdown>
    </div>
  );
}
