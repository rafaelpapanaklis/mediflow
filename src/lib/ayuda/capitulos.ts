// Los capítulos (categorías) del Centro de Ayuda DaleControl — ws1-t1, 25-nov-2026.
//
// Viven en el CÓDIGO (decisión de Rafael): nombre, slug de la URL, una línea
// de descripción y el ícono. Los ARTÍCULOS siguen en la base (help_articles) y
// se agrupan aquí por su número de capítulo. Una categoría sin artículos sale
// «Próximamente», sin liga, y su página da 404 y no va al sitemap; se activa
// sola cuando entra su primer artículo por SQL.
//
// Puro: sin Prisma, sin Next, sin React (lo prueban los tests en node).

import { coincide, compararArticulos, type AyudaBase, type AyudaTarjeta } from "./tipos";

/** Nombre de un ícono de lucide-react (el que ya usa el menú del panel). Ver components/ayuda/icono-capitulo.tsx. */
export type IconoCapitulo =
  | "compass"
  | "calendar"
  | "users"
  | "clipboard"
  | "receipt"
  | "message"
  | "sparkles"
  | "chart"
  | "smile"
  | "shield"
  | "book";

export interface CapituloAyuda {
  numero: number;
  nombre: string;
  slug: string;
  /** Una línea, clara y con la keyword del capítulo. */
  descripcion: string;
  icono: IconoCapitulo;
}

export const CAPITULOS_AYUDA: readonly CapituloAyuda[] = [
  { numero: 1, nombre: "Bienvenida y primeros pasos", slug: "bienvenida-y-primeros-pasos", icono: "compass",
    descripcion: "Conoce el panel y deja lista tu clínica dental en DaleControl desde el primer día." },
  { numero: 2, nombre: "Agenda y citas", slug: "agenda-y-citas", icono: "calendar",
    descripcion: "Agenda dental por doctor y sillón: crear, mover, confirmar y cancelar citas." },
  { numero: 3, nombre: "Pacientes y expediente clínico", slug: "pacientes-y-expediente-clinico", icono: "users",
    descripcion: "Alta de pacientes, ficha, odontograma y expediente clínico dental en un solo lugar." },
  { numero: 4, nombre: "Planes de tratamiento y presupuestos", slug: "planes-de-tratamiento-y-presupuestos", icono: "clipboard",
    descripcion: "Arma planes de tratamiento dental y presupuestos que el paciente acepta y firma." },
  { numero: 5, nombre: "Cobros, caja y facturación (CFDI)", slug: "cobros-caja-y-facturacion", icono: "receipt",
    descripcion: "Cobra en caja, registra pagos y timbra facturas CFDI 4.0 de tu clínica dental." },
  { numero: 6, nombre: "WhatsApp, recordatorios y mensajes", slug: "whatsapp-recordatorios-y-mensajes", icono: "message",
    descripcion: "Conecta WhatsApp y envía recordatorios de cita automáticos a tus pacientes." },
  { numero: 7, nombre: "Sabina e inteligencia artificial", slug: "sabina-e-inteligencia-artificial", icono: "sparkles",
    descripcion: "Pregúntale a Sabina por tu clínica y usa la IA para dictar y ahorrar tiempo." },
  { numero: 8, nombre: "Reportes", slug: "reportes", icono: "chart",
    descripcion: "Reportes e indicadores de tu clínica dental: ingresos, citas y pacientes." },
  { numero: 9, nombre: "Especialidades (ortodoncia y más)", slug: "especialidades", icono: "smile",
    descripcion: "Ortodoncia y otras especialidades dentales: casos, controles y cobros." },
  { numero: 10, nombre: "Tu cuenta, suscripción y seguridad", slug: "tu-cuenta-suscripcion-y-seguridad", icono: "shield",
    descripcion: "Tu plan de DaleControl, sedes, usuarios, contraseña y verificación en dos pasos." },
];

/** Una categoría con sus artículos (ya en orden de lectura). */
export interface CategoriaAyuda extends CapituloAyuda {
  articulos: AyudaTarjeta[];
  /** false = «Próximamente»: sin liga, sin página, fuera del sitemap. */
  activa: boolean;
}

export function capituloPorNumero(numero: number): CapituloAyuda | null {
  return CAPITULOS_AYUDA.find((c) => c.numero === numero) ?? null;
}

export function capituloPorSlug(slug: string): CapituloAyuda | null {
  return CAPITULOS_AYUDA.find((c) => c.slug === slug) ?? null;
}

/**
 * Capítulo de un número que NO está en la lista (p. ej. alguien publica un
 * 11.0 antes de que se agregue aquí): se arma con el título que trae el
 * artículo para que no se pierda. Slug «capitulo-11».
 */
function capituloDeRespaldo(t: AyudaTarjeta): CapituloAyuda {
  return {
    numero: t.capitulo,
    nombre: t.capituloTitulo || `Capítulo ${t.capitulo}`,
    slug: `capitulo-${t.capitulo}`,
    descripcion: "",
    icono: "book",
  };
}

/** Los 10 capítulos (más los de respaldo que traigan los artículos), cada uno con sus artículos. */
export function agruparEnCategorias(tarjetas: AyudaTarjeta[]): CategoriaAyuda[] {
  const ordenadas = tarjetas.slice().sort(compararArticulos);
  const out: CategoriaAyuda[] = CAPITULOS_AYUDA.map((c) => ({ ...c, articulos: [], activa: false }));
  for (const t of ordenadas) {
    let cat = out.find((c) => c.numero === t.capitulo);
    if (!cat) {
      cat = { ...capituloDeRespaldo(t), articulos: [], activa: false };
      out.push(cat);
    }
    cat.articulos.push(t);
  }
  for (const c of out) c.activa = c.articulos.length > 0;
  return out.sort((a, b) => a.numero - b.numero);
}

/** La categoría por slug, SOLO si tiene artículos (si no, la página es 404). */
export function categoriaActiva(tarjetas: AyudaTarjeta[], slug: string): CategoriaAyuda | null {
  const c = agruparEnCategorias(tarjetas).find((x) => x.slug === slug);
  return c && c.activa ? c : null;
}

/** Slug de la categoría de un artículo. */
export function slugDeCategoria(t: Pick<AyudaTarjeta, "capitulo" | "capituloTitulo">): string {
  return capituloPorNumero(t.capitulo)?.slug ?? `capitulo-${t.capitulo}`;
}

/** Nombre de la categoría de un artículo (el de la lista manda sobre el que trae el artículo). */
export function nombreDeCategoria(t: Pick<AyudaTarjeta, "capitulo" | "capituloTitulo">): string {
  return capituloPorNumero(t.capitulo)?.nombre ?? (t.capituloTitulo || `Capítulo ${t.capitulo}`);
}

/** /ayuda/c/<slug> o /dashboard/ayuda/c/<slug>. */
export function rutaCategoria(base: AyudaBase, slug: string): string {
  return `${base}/c/${slug}`;
}

/** Para el sitemap: solo categorías con artículos, con la fecha del más reciente. */
export function categoriasParaSitemap(tarjetas: AyudaTarjeta[]): { slug: string; lastModified: Date }[] {
  return agruparEnCategorias(tarjetas)
    .filter((c) => c.activa)
    .map((c) => ({
      slug: c.slug,
      lastModified: new Date(Math.max(...c.articulos.map((a) => new Date(a.updatedAt).getTime()))),
    }));
}

/** «1 artículo» / «3 artículos». */
export function cuantosArticulos(n: number): string {
  return `${n} ${n === 1 ? "artículo" : "artículos"}`;
}

/**
 * Buscador de la portada: busca en TODOS los artículos (de todas las
 * categorías) y devuelve cada resultado con su categoría, en orden de lectura.
 * Consulta vacía → [] (la portada enseña la rejilla).
 */
export function buscarEnCategorias(
  categorias: CategoriaAyuda[],
  consulta: string,
  /** slug → palabras del texto (busqueda.ts). Sin él, solo título/resumen/keywords. */
  cuerpos?: Readonly<Record<string, string>> | null,
): { articulo: AyudaTarjeta; categoria: CategoriaAyuda; soloEnTexto: boolean }[] {
  if (!consulta.trim()) return [];
  const out: { articulo: AyudaTarjeta; categoria: CategoriaAyuda; soloEnTexto: boolean }[] = [];
  for (const c of categorias) {
    for (const a of c.articulos) {
      if (coincide(a, consulta)) out.push({ articulo: a, categoria: c, soloEnTexto: false });
      else if (cuerpos?.[a.slug] && coincide(a, consulta, cuerpos[a.slug])) out.push({ articulo: a, categoria: c, soloEnTexto: true });
    }
  }
  // Primero los que coinciden por título/resumen/keywords; luego los del texto.
  return out.filter((r) => !r.soloEnTexto).concat(out.filter((r) => r.soloEnTexto));
}
