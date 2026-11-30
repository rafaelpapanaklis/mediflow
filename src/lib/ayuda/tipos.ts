// Tipos y reglas puras del Centro de Ayuda DaleControl.
//
// Sin Prisma, sin Next y sin React: lo importan las páginas, el generador de
// SQL (scripts/ayuda-articulos-a-sql.ts) y las pruebas en node.

/** Nombre de la sección, tal cual lo decidió Rafael (24-nov-2026). */
export const AYUDA_NOMBRE = "Centro de Ayuda DaleControl";
/** Nombre corto (migas, menú, footer). */
export const AYUDA_NOMBRE_CORTO = "Centro de Ayuda";

/** Raíz pública e indexable. */
export const AYUDA_BASE_PUBLICA = "/ayuda";
/** Raíz dentro del panel (mismo contenido, layout del panel). */
export const AYUDA_BASE_PANEL = "/dashboard/ayuda";
export type AyudaBase = typeof AYUDA_BASE_PUBLICA | typeof AYUDA_BASE_PANEL;

export const AYUDA_STATUSES = ["published", "draft"] as const;
export type AyudaStatus = (typeof AYUDA_STATUSES)[number];

/** WhatsApp oficial de DaleControl (+52 999 438 7769) — el mismo del footer. */
export const AYUDA_WHATSAPP_E164 = "529994387769";

/** Tarjeta del índice: todo menos el markdown. */
export interface AyudaTarjeta {
  slug: string;
  numero: string;
  capitulo: number;
  capituloTitulo: string;
  titulo: string;
  resumen: string;
  keywords: string[];
  orden: number;
  /** ¿Trae video? (para el icono del índice) */
  conVideo: boolean;
  /** ISO. */
  updatedAt: string;
}

/** Artículo completo. */
export interface AyudaArticulo extends AyudaTarjeta {
  metaTitle: string;
  metaDescription: string;
  video: string | null;
  contentMd: string;
  /** ISO. */
  createdAt: string;
}

export interface AyudaCapitulo {
  capitulo: number;
  titulo: string;
  articulos: AyudaTarjeta[];
}

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const AYUDA_SLUG_MAX = 90;

/** Mismo regex que el CHECK de sql/help_articles.sql. */
export function esSlugAyuda(slug: unknown): slug is string {
  return typeof slug === "string" && slug.length <= AYUDA_SLUG_MAX && SLUG_RE.test(slug);
}

const NUMERO_RE = /^(\d{1,3})\.(\d{1,3})$/;

/** «1.2» → [1, 2]; null si no tiene forma de número de artículo. */
export function partesDelNumero(numero: string): [number, number] | null {
  const m = NUMERO_RE.exec(String(numero ?? "").trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/**
 * Orden de lectura: capítulo, después `orden`, después el punto del número
 * (1.9 antes que 1.10 — nunca como decimal), y el slug para desempatar.
 */
export function compararArticulos(
  a: Pick<AyudaTarjeta, "capitulo" | "orden" | "numero" | "slug">,
  b: Pick<AyudaTarjeta, "capitulo" | "orden" | "numero" | "slug">,
): number {
  if (a.capitulo !== b.capitulo) return a.capitulo - b.capitulo;
  if (a.orden !== b.orden) return a.orden - b.orden;
  const pa = partesDelNumero(a.numero)?.[1] ?? 0;
  const pb = partesDelNumero(b.numero)?.[1] ?? 0;
  if (pa !== pb) return pa - pb;
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
}

/** Agrupa por capítulo, en orden de lectura. El título del capítulo es el del primer artículo. */
export function agruparPorCapitulo(tarjetas: AyudaTarjeta[]): AyudaCapitulo[] {
  const ordenadas = tarjetas.slice().sort(compararArticulos);
  const out: AyudaCapitulo[] = [];
  for (const t of ordenadas) {
    const ultimo = out[out.length - 1];
    if (ultimo && ultimo.capitulo === t.capitulo) ultimo.articulos.push(t);
    else out.push({ capitulo: t.capitulo, titulo: t.capituloTitulo, articulos: [t] });
  }
  return out;
}

/** Anterior y siguiente en orden de lectura (cruzan de capítulo). */
export function vecinos(
  tarjetas: AyudaTarjeta[],
  slug: string,
): { anterior: AyudaTarjeta | null; siguiente: AyudaTarjeta | null } {
  const ordenadas = tarjetas.slice().sort(compararArticulos);
  const i = ordenadas.findIndex((t) => t.slug === slug);
  if (i < 0) return { anterior: null, siguiente: null };
  return { anterior: ordenadas[i - 1] ?? null, siguiente: ordenadas[i + 1] ?? null };
}

/**
 * Las ligas entre artículos se escriben como `/ayuda/<slug>` (contrato con
 * t8). Dentro del panel se reescriben a `/dashboard/ayuda/<slug>` para no
 * sacar a nadie del panel. Lo demás pasa tal cual.
 */
export function ligaInterna(href: string | undefined, base: AyudaBase): string | undefined {
  if (!href || base === AYUDA_BASE_PUBLICA) return href;
  if (href === AYUDA_BASE_PUBLICA) return AYUDA_BASE_PANEL;
  if (href.startsWith(`${AYUDA_BASE_PUBLICA}/`) || href.startsWith(`${AYUDA_BASE_PUBLICA}#`)) {
    return AYUDA_BASE_PANEL + href.slice(AYUDA_BASE_PUBLICA.length);
  }
  return href;
}

/** Fila de la base → artículo serializable (fechas en ISO: viaja por la caché). */
export function aArticulo(row: {
  slug: string;
  numero: string;
  capitulo: number;
  capituloTitulo: string;
  titulo: string;
  metaTitle: string;
  metaDescription: string;
  keywords: string[] | null;
  resumen: string;
  video: string | null;
  contentMd: string;
  orden: number;
  createdAt: Date | string;
  updatedAt: Date | string;
}): AyudaArticulo {
  const iso = (d: Date | string) => (d instanceof Date ? d.toISOString() : new Date(d).toISOString());
  const video = row.video && row.video.trim() ? row.video.trim() : null;
  return {
    slug: row.slug,
    numero: row.numero,
    capitulo: row.capitulo,
    capituloTitulo: row.capituloTitulo,
    titulo: row.titulo,
    metaTitle: row.metaTitle,
    metaDescription: row.metaDescription,
    keywords: Array.isArray(row.keywords) ? row.keywords.filter(Boolean) : [],
    resumen: row.resumen,
    video,
    conVideo: Boolean(video),
    contentMd: row.contentMd ?? "",
    orden: row.orden,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function aTarjeta(a: AyudaArticulo): AyudaTarjeta {
  return {
    slug: a.slug,
    numero: a.numero,
    capitulo: a.capitulo,
    capituloTitulo: a.capituloTitulo,
    titulo: a.titulo,
    resumen: a.resumen,
    keywords: a.keywords,
    orden: a.orden,
    conVideo: a.conVideo,
    updatedAt: a.updatedAt,
  };
}

/** Quita acentos y pasa a minúsculas: «Configuración» ≈ «configuracion». */
export function normalizarBusqueda(s: string): string {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * ¿La tarjeta coincide con lo que se busca? Cada palabra tiene que aparecer en
 * el número, el título, el resumen, las keywords o el título del capítulo y,
 * si se pasa `cuerpo` (las palabras del texto, ver busqueda.ts), también ahí.
 * Basta con que aparezca como inicio o parte de una palabra («factur» →
 * «facturación»).
 */
export function coincide(t: AyudaTarjeta, consulta: string, cuerpo = ""): boolean {
  const q = normalizarBusqueda(consulta);
  if (!q) return true;
  const pajar = `${normalizarBusqueda(
    [t.numero, t.titulo, t.resumen, t.capituloTitulo, ...(t.keywords ?? [])].join(" "),
  )} ${cuerpo}`;
  return q.split(" ").every((palabra) => pajar.includes(palabra));
}
