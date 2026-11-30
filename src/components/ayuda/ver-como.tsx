import Link from "next/link";
import { ligaAyudaSegura } from "@/lib/ayuda/mapa-pantallas";

// Liga discreta «Ver cómo» al artículo del Centro de Ayuda de un paso de
// «Primeros pasos» (pantalla Hoy). Va AL LADO de la liga del paso, nunca
// dentro (un <a> dentro de otro no es válido). Pasa por /dashboard/ayuda/ir:
// si el artículo aún no está publicado, abre la portada, nunca un 404.
// Estilos en línea con los tokens del panel a propósito: un .module.css nuevo
// aquí rompe las pruebas que pintan la tarjeta en node.
export function VerComo({ slug, texto }: { slug: string; texto: string }) {
  return (
    <Link
      href={ligaAyudaSegura(slug)}
      prefetch={false}
      data-ver-como={slug}
      style={{
        flex: "none",
        padding: "6px 8px",
        fontSize: 12,
        fontWeight: 500,
        color: "var(--text-3)",
        textDecoration: "underline",
        textUnderlineOffset: 2,
        whiteSpace: "nowrap",
      }}
    >
      {texto}
    </Link>
  );
}
