import { CalendarCheck, Megaphone, Scissors, Store, Users, Wallet, Wrench, type LucideIcon } from "lucide-react";
import { hashSlug } from "@/lib/barber/blog/anuncios";
import { etiquetaCategoriaBlog, type BarberBlogResumen } from "@/lib/barber/blog/tipos";

/* ═══════════════════════════════════════════════════════════════════════
   Miniatura de un artículo en el listado: la composición de su imagen OG
   (marca arriba, tono cálido oscuro, categoría en letrero abajo) hecha con
   HTML + CSS en el servidor. Cero peticiones de imagen, cero JS, nada que
   optimizar: no pesa ni toca el ISR. Decorativa (aria-hidden): el título
   y la categoría ya se leen en la tarjeta.

   Cada categoría tiene su tono apagado y su ícono; el patrón de fondo
   (piso de mosaico, rayado fino o aro de espejo) sale del hash del slug,
   así dos artículos vecinos de la misma categoría no se ven idénticos.
   ═══════════════════════════════════════════════════════════════════════ */

const ICONOS: Record<string, LucideIcon> = {
  negocio: Store,
  clientes: CalendarCheck,
  marketing: Megaphone,
  finanzas: Wallet,
  equipo: Users,
  tecnicas: Scissors,
  herramientas: Wrench,
};

export function PortadaBlog({ post, grande = false }: { post: BarberBlogResumen; grande?: boolean }) {
  const Icono = ICONOS[post.category] ?? Scissors;
  const patron = hashSlug(post.slug) % 3;
  return (
    <div
      className={`dcbb-cover dcbb-cover--p${patron}${grande ? " dcbb-cover--big" : ""}`}
      data-cat={post.category}
      aria-hidden="true"
    >
      <span className="dcbb-cover__brand">
        <span className="dcbl-mark dcbb-cover__mark" />
        <span>Barber · Blog</span>
      </span>
      <span className="dcbb-cover__icon">
        <Icono size={grande ? 76 : 52} strokeWidth={1.4} />
      </span>
      <span className="dcbb-cover__foot">
        <span className="dcbb-cover__cat">{etiquetaCategoriaBlog(post.category)}</span>
      </span>
    </div>
  );
}
