import type { MetadataRoute } from "next";
import { PUBLIC_SPECIALTY_SLUGS } from "@/lib/specialty-data";
import { SITE_URL } from "@/lib/seo";
import { getCategoryCityCombos, getListedClinicSlugs } from "@/lib/directory/query";
import { DIRECTORY_CATEGORIES } from "@/lib/directory/types";
import { BLOG_CATEGORIES } from "@/lib/blog/categories";
import { listPublishedForSitemap } from "@/lib/blog/queries";
import { CASOS_DE_USO, CASOS_PUBLISHED_AT } from "@/lib/casos/data";
import { HERRAMIENTAS, HERRAMIENTAS_PUBLISHED_AT } from "@/lib/herramientas/data";
import { PRODUCTO_SLUGS } from "@/lib/producto/data";
// Vertical BARBER. Ver el bloque ADITIVO al final de la función.
import { barberStaticSitemapPaths } from "@/lib/barber/seo";
import { getBarberWebSitemapEntries } from "@/lib/barber/seo-query";
// Vertical INSTITUCIONAL. Ver el bloque ADITIVO al final de la función.
import { eduStaticSitemapPaths } from "@/lib/edu/seo";
// Centro de Ayuda DaleControl (ws1-t1). Ver el bloque ADITIVO antes del return.
import { listarAyudaParaSitemap } from "@/lib/ayuda/consultas";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();

  const staticEntries: MetadataRoute.Sitemap = [
    { url: `${SITE_URL}/`,         lastModified: now, changeFrequency: "weekly", priority: 1.0 },
    { url: `${SITE_URL}/clinicas`, lastModified: now, changeFrequency: "weekly", priority: 0.7 },
    { url: `${SITE_URL}/descubre`, lastModified: now, changeFrequency: "weekly", priority: 0.8 },
    { url: `${SITE_URL}/blog`,     lastModified: now, changeFrequency: "daily",  priority: 0.8 },
    { url: `${SITE_URL}/casos-de-uso`, lastModified: now, changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}/herramientas`, lastModified: now, changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}/afiliados`, lastModified: now, changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}/terminos-afiliados`, lastModified: now, changeFrequency: "yearly", priority: 0.3 },
  ];

  // Páginas de producto por módulo — data ESTÁTICA (src/lib/producto/data.ts).
  // Prioridad alta: son las landings de intención comercial de cada función.
  const productoEntries: MetadataRoute.Sitemap = PRODUCTO_SLUGS.map((slug) => ({
    url: `${SITE_URL}/${slug}`,
    lastModified: now,
    changeFrequency: "monthly",
    priority: 0.9,
  }));

  // Sólo las 4 especialidades con landing pública; las otras 13 responden 404.
  const specialtyEntries: MetadataRoute.Sitemap = PUBLIC_SPECIALTY_SLUGS.map((slug) => ({
    url: `${SITE_URL}/${slug}`,
    lastModified: now,
    changeFrequency: "weekly",
    priority: 0.9,
  }));

  // Las 17 categorías del directorio — lista ESTÁTICA, sin DB (siempre segura).
  const categoryEntries: MetadataRoute.Sitemap = DIRECTORY_CATEGORIES.map((c) => ({
    url: `${SITE_URL}/descubre/${c.slug}`,
    lastModified: now,
    changeFrequency: "weekly",
    priority: 0.7,
  }));

  // Combinaciones categoría+ciudad reales (DB). En build sin DATABASE_URL → [].
  let comboEntries: MetadataRoute.Sitemap = [];
  try {
    const combos = await getCategoryCityCombos();
    comboEntries = combos.map((combo) => ({
      url: `${SITE_URL}/descubre/${combo.categoria}/${combo.ciudad}`,
      lastModified: now,
      changeFrequency: "weekly",
      priority: 0.6,
    }));
  } catch {
    comboEntries = [];
  }

  // Landings públicas de clínicas (DB, cap 5000). En build sin DATABASE_URL → [].
  let clinicEntries: MetadataRoute.Sitemap = [];
  try {
    const slugs = await getListedClinicSlugs();
    clinicEntries = slugs.map((slug) => ({
      url: `${SITE_URL}/${slug}`,
      lastModified: now,
      changeFrequency: "weekly",
      priority: 0.5,
    }));
  } catch {
    clinicEntries = [];
  }

  // Categorías del blog — lista ESTÁTICA, sin DB (siempre segura).
  const blogCategoryEntries: MetadataRoute.Sitemap = BLOG_CATEGORIES.map((c) => ({
    url: `${SITE_URL}/blog/categoria/${c.slug}`,
    lastModified: now,
    changeFrequency: "weekly",
    priority: 0.5,
  }));

  // Casos de uso — data ESTÁTICA en el repo (src/lib/casos/data.ts), sin DB.
  const casoEntries: MetadataRoute.Sitemap = CASOS_DE_USO.map((c) => ({
    url: `${SITE_URL}/casos-de-uso/${c.slug}`,
    lastModified: new Date(CASOS_PUBLISHED_AT),
    changeFrequency: "monthly",
    priority: 0.7,
  }));

  // Herramientas gratuitas — data ESTÁTICA (src/lib/herramientas/data.ts), sin DB.
  const herramientaEntries: MetadataRoute.Sitemap = HERRAMIENTAS.map((h) => ({
    url: `${SITE_URL}/herramientas/${h.slug}`,
    lastModified: new Date(HERRAMIENTAS_PUBLISHED_AT),
    changeFrequency: "monthly",
    priority: 0.7,
  }));

  // Artículos PUBLICADOS (DB, cap 5000). Los borradores y los programados no
  // salen: listPublishedForSitemap filtra por status en el where. En build sin
  // DATABASE_URL → [].
  let blogPostEntries: MetadataRoute.Sitemap = [];
  try {
    const posts = await listPublishedForSitemap();
    blogPostEntries = posts.map((p) => ({
      url: `${SITE_URL}/blog/${p.slug}`,
      lastModified: p.lastModified,
      changeFrequency: "monthly",
      priority: 0.7,
    }));
  } catch {
    blogPostEntries = [];
  }

  // ════════════════════════════════════════════════════════════════════
  // VERTICAL BARBER (DaleControl Barber) — bloque ADITIVO.
  //
  // Nada de lo de arriba cambia: el dental está VIVO en producción y este
  // sitemap es suyo. Las dos listas de abajo se añaden al final del return y
  // ninguna puede tumbarlo: las dos caen a [] ante cualquier fallo, igual que
  // los bloques de clínicas y blog.
  //
  // Qué entra y qué NO (y por qué) está documentado en src/lib/barber/seo.ts.
  // ════════════════════════════════════════════════════════════════════

  // Landing del vertical + comparativas. Data ESTÁTICA, sin DB (siempre
  // segura). El registro de comparativas vive en src/lib/barber/seo.ts:
  // publicar una comparativa nueva NO vuelve a tocar este archivo compartido.
  const barberStaticEntries: MetadataRoute.Sitemap = barberStaticSitemapPaths().map((r) => ({
    url: `${SITE_URL}${r.path}`,
    lastModified: now,
    changeFrequency: r.changeFrequency,
    priority: r.priority,
  }));

  // Mini-webs de barbería /b/<slug> (DB, cap 5000). Solo barberías activas,
  // con la suscripción al corriente y su página NO apagada: una barbería que
  // apagó su web se sirve con noindex y un sitemap jamás debe listarla.
  // En build sin DATABASE_URL → [].
  let barberWebEntries: MetadataRoute.Sitemap = [];
  try {
    const webs = await getBarberWebSitemapEntries();
    barberWebEntries = webs.map((w) => ({
      url: `${SITE_URL}${w.path}`,
      lastModified: w.lastModified,
      changeFrequency: "weekly",
      priority: 0.5,
    }));
  } catch {
    barberWebEntries = [];
  }

  // ════════════════════════════════════════════════════════════════════
  // VERTICAL INSTITUCIONAL (DaleControl Institucional) — bloque ADITIVO.
  //
  // Nada de lo de arriba cambia. La lista es ESTÁTICA (sin base de datos,
  // así que nunca puede tumbar el sitemap del dental) y el registro vive
  // en src/lib/edu/seo.ts: publicar una superficie pública nueva del
  // vertical NO vuelve a tocar este archivo compartido.
  //
  // Del vertical solo entra la LANDING. Todo lo que cuelga de
  // /instituto/** es panel —o una liga con token que lleva el nombre de un
  // paciente— y está documentado como no indexable en ese mismo archivo.
  // ════════════════════════════════════════════════════════════════════
  const eduStaticEntries: MetadataRoute.Sitemap = eduStaticSitemapPaths().map((r) => ({
    url: `${SITE_URL}${r.path}`,
    lastModified: now,
    changeFrequency: r.changeFrequency,
    priority: r.priority,
  }));

  // ════════════════════════════════════════════════════════════════════
  // CENTRO DE AYUDA DALECONTROL (/ayuda) — bloque ADITIVO (ws1-t1).
  // El índice siempre; los artículos PUBLICADOS desde la base (misma caché
  // de 5 min que la página) y sus CATEGORÍAS con artículos. Sin tabla todavía
  // o con la base caída → solo el
  // índice: nunca tumba el sitemap.
  // ════════════════════════════════════════════════════════════════════
  let ayudaEntries: MetadataRoute.Sitemap = [
    { url: `${SITE_URL}/ayuda`, lastModified: now, changeFrequency: "weekly", priority: 0.7 },
  ];
  try {
    const { articulos, categorias } = await listarAyudaParaSitemap();
    // Solo las categorías con artículos (las «Próximamente» son 404).
    ayudaEntries = ayudaEntries.concat(
      categorias.map((c) => ({
        url: `${SITE_URL}/ayuda/c/${c.slug}`,
        lastModified: c.lastModified,
        changeFrequency: "weekly" as const,
        priority: 0.65,
      })),
      articulos.map((a) => ({
        url: `${SITE_URL}/ayuda/${a.slug}`,
        lastModified: a.lastModified,
        changeFrequency: "monthly" as const,
        priority: 0.6,
      })),
    );
  } catch {
    // Solo el índice.
  }

  return [
    ...staticEntries,
    ...productoEntries,
    ...specialtyEntries,
    ...categoryEntries,
    ...comboEntries,
    ...clinicEntries,
    ...blogCategoryEntries,
    ...blogPostEntries,
    ...casoEntries,
    ...herramientaEntries,
    ...barberStaticEntries,
    ...barberWebEntries,
    ...eduStaticEntries,
    ...ayudaEntries,
  ];
}
