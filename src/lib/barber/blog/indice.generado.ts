// ═══════════════════════════════════════════════════════════════════════
// GENERADO por src/lib/barber/blog/generar-indice.cjs — NO EDITAR A MANO.
// Para añadir un artículo: crea posts/<slug>.json, corre
//   node src/lib/barber/blog/validar.cjs && node src/lib/barber/blog/generar-indice.cjs
// ═══════════════════════════════════════════════════════════════════════
import type { BarberBlogPost } from "./tipos";
import p0 from "./posts/como-evitar-que-los-clientes-falten-a-su-cita-en-la-barberia.json";
import p1 from "./posts/como-pagar-comisiones-a-tus-barberos.json";
import p2 from "./posts/cuanto-cobrar-por-un-corte-de-cabello-en-tu-barberia.json";

/** Todos los artículos (publicados y programados), orden por slug. */
export const BARBER_BLOG_POSTS: readonly BarberBlogPost[] = [p0, p1, p2] as unknown as readonly BarberBlogPost[];
