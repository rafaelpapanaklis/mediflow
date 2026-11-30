import { unstable_cache } from "next/cache";
import { prisma } from "@/lib/prisma";
import { aArticulo, aTarjeta, esSlugAyuda, type AyudaArticulo, type AyudaTarjeta } from "./tipos";
import { categoriasParaSitemap } from "./capitulos";
import { palabrasDelCuerpo, type IndiceDeBusqueda } from "./busqueda";

// ─────────────────────────────────────────────────────────────────────────────
// Lecturas del Centro de Ayuda. Las usan IGUAL /ayuda (público) y
// /dashboard/ayuda (panel): es contenido global de marca, sin clinicId.
//
// Regla del archivo: todo where lleva `status: "published"`.
//
// ── CACHÉ (mismo patrón que src/lib/blog/queries.ts, incidente del 1-oct) ──
// Cada lectura va por `unstable_cache` con la etiqueta AYUDA_CACHE_TAG y vive
// AYUDA_CACHE_SECONDS: un robot recorriendo /ayuda/<slug> no abre una conexión
// por visita. Los artículos entran por SQL a mano (no hay mutación en la app
// que invalide), así que un cambio se ve como mucho cinco minutos después.
// Solo se cachea el resultado BUENO: si la consulta lanza, el error no entra.
//
// ── TABLA QUE TODAVÍA NO EXISTE ─────────────────────────────────────────────
// El deploy puede llegar antes de que Rafael pegue sql/help_articles.sql. En
// vez de consultar la tabla y atrapar el 42P01 (eso llena los logs de Postgres
// de producción con «relation does not exist», ver memoria tablas-nuevas-sin-sql),
// se pregunta antes con to_regclass, que nunca falla. La respuesta vive en
// globalThis (sobrevive a las recargas de next dev): «sí existe» para siempre,
// «no existe» se vuelve a preguntar a los AYUDA_SONDA_MS.
// ─────────────────────────────────────────────────────────────────────────────

export const AYUDA_CACHE_TAG = "ayuda-publica";
export const AYUDA_CACHE_SECONDS = 300;
/** Cada cuánto se vuelve a preguntar si la tabla ya existe (mientras no exista). */
export const AYUDA_SONDA_MS = 10 * 60 * 1000;
/** Tope del índice y del sitemap (el plan es ~120 artículos). */
export const AYUDA_MAX_ARTICULOS = 1000;

type EstadoSonda = { existe: boolean; en: number };
const LLAVE_SONDA = Symbol.for("dalecontrol.ayuda.tabla-existe");

function memoSonda(): { valor: EstadoSonda | null } {
  const g = globalThis as unknown as Record<symbol, { valor: EstadoSonda | null } | undefined>;
  if (!g[LLAVE_SONDA]) g[LLAVE_SONDA] = { valor: null };
  return g[LLAVE_SONDA]!;
}

/** ¿Existe ya public.help_articles? Lanza solo si la base no contesta. */
export async function tablaAyudaExiste(ahora: number = Date.now()): Promise<boolean> {
  const memo = memoSonda();
  const v = memo.valor;
  if (v && (v.existe || ahora - v.en < AYUDA_SONDA_MS)) return v.existe;
  const filas = await prisma.$queryRaw<{ existe: boolean }[]>`
    SELECT to_regclass('public.help_articles') IS NOT NULL AS "existe"`;
  const existe = Boolean(filas?.[0]?.existe);
  memo.valor = { existe, en: ahora };
  return existe;
}

/** Solo para pruebas: olvida la respuesta de la sonda. */
export function _olvidarSondaAyuda(): void {
  memoSonda().valor = null;
}

function enCache<A extends unknown[], R>(nombre: string, leer: (...args: A) => Promise<R>) {
  return unstable_cache(leer, ["ayuda-publica", nombre], {
    tags: [AYUDA_CACHE_TAG],
    revalidate: AYUDA_CACHE_SECONDS,
  });
}

const PUBLICADO = { status: "published" } as const;

const SELECT_TARJETA = {
  slug: true,
  numero: true,
  capitulo: true,
  capituloTitulo: true,
  titulo: true,
  metaTitle: true,
  metaDescription: true,
  keywords: true,
  resumen: true,
  video: true,
  orden: true,
  createdAt: true,
  updatedAt: true,
} as const;

const listaEnCache = enCache("lista", async (): Promise<AyudaTarjeta[]> => {
  if (!(await tablaAyudaExiste())) return [];
  const filas = await prisma.helpArticle.findMany({
    where: PUBLICADO,
    orderBy: [{ capitulo: "asc" }, { orden: "asc" }, { numero: "asc" }],
    select: SELECT_TARJETA,
    take: AYUDA_MAX_ARTICULOS,
  });
  return filas.map((f) => aTarjeta(aArticulo({ ...f, contentMd: "" })));
});

const articuloEnCache = enCache("articulo", async (slug: string): Promise<AyudaArticulo | null> => {
  if (!(await tablaAyudaExiste())) return null;
  const fila = await prisma.helpArticle.findFirst({ where: { ...PUBLICADO, slug } });
  return fila ? aArticulo(fila) : null;
});

const indiceEnCache = enCache("indice-busqueda", async (): Promise<IndiceDeBusqueda> => {
  if (!(await tablaAyudaExiste())) return {};
  const filas = await prisma.helpArticle.findMany({
    where: PUBLICADO,
    select: { slug: true, contentMd: true },
    take: AYUDA_MAX_ARTICULOS,
  });
  const out: IndiceDeBusqueda = {};
  for (const f of filas) out[f.slug] = palabrasDelCuerpo(f.contentMd);
  return out;
});

/**
 * Índice ligero para buscar dentro del TEXTO (slug → palabras únicas). Lo
 * sirve /ayuda/buscar; una lectura por 5 min, como las demás. Nunca lanza.
 */
export async function indiceDeBusquedaAyuda(): Promise<IndiceDeBusqueda> {
  try {
    return await indiceEnCache();
  } catch (e) {
    console.error("[ayuda/consultas] indiceDeBusquedaAyuda:", e);
    return {};
  }
}

export interface ListaAyuda {
  articulos: AyudaTarjeta[];
  /** false si la base no contestó (se muestra un aviso, no un 500). */
  ok: boolean;
}

/**
 * Todos los artículos publicados (sin el markdown), en orden de lectura. Nunca
 * lanza: sin tabla → []; con la base caída → [] y ok=false.
 */
export async function listarArticulosAyuda(): Promise<ListaAyuda> {
  try {
    return { articulos: await listaEnCache(), ok: true };
  } catch (e) {
    console.error("[ayuda/consultas] listarArticulosAyuda:", e);
    return { articulos: [], ok: false };
  }
}

/**
 * Artículo publicado por slug. null (→ 404) si no existe, es borrador, la
 * tabla todavía no existe, o el slug ni siquiera tiene forma de slug (eso no
 * llega a la base).
 *
 * Un fallo de la base SE LANZA (como en el blog): la página es ISR y un 404
 * guardado por un hipo de la base haría que Google desindexe el artículo.
 */
export async function obtenerArticuloAyuda(slug: string): Promise<AyudaArticulo | null> {
  if (!esSlugAyuda(slug)) return null;
  try {
    return await articuloEnCache(slug);
  } catch (e) {
    console.error("[ayuda/consultas] obtenerArticuloAyuda:", e);
    throw e;
  }
}

/**
 * Para el sitemap: cada artículo publicado y cada CATEGORÍA con artículos
 * (las «Próximamente» no van: su página es 404). Lanza si la base falla (el
 * sitemap lo atrapa y deja solo /ayuda).
 */
export async function listarAyudaParaSitemap(): Promise<{
  articulos: { slug: string; lastModified: Date }[];
  categorias: { slug: string; lastModified: Date }[];
}> {
  const articulos = await listaEnCache();
  return {
    articulos: articulos.map((a) => ({ slug: a.slug, lastModified: new Date(a.updatedAt) })),
    categorias: categoriasParaSitemap(articulos),
  };
}
