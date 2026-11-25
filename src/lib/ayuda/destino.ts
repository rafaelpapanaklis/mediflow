// A dónde manda /dashboard/ayuda/ir — función pura (la prueban los tests).
import { articuloDePantalla } from "./mapa-pantallas";
import { AYUDA_BASE_PANEL, esSlugAyuda } from "./tipos";

/**
 * `?a=<slug>` manda sobre `?ruta=<pantalla>`. Devuelve una ruta INTERNA del
 * panel: el artículo si `existe(slug)`, la portada si no. Nunca usa el valor
 * del parámetro como destino tal cual (no hay redirección abierta): solo
 * slugs con forma de slug, pegados a /dashboard/ayuda/.
 */
export async function destinoAyuda(
  params: URLSearchParams,
  existe: (slug: string) => Promise<boolean>,
): Promise<string> {
  const pedido = params.get("a");
  const slug = pedido ?? articuloDePantalla(params.get("ruta") ?? "");
  if (!slug || !esSlugAyuda(slug)) return AYUDA_BASE_PANEL;
  return (await existe(slug)) ? `${AYUDA_BASE_PANEL}/${slug}` : AYUDA_BASE_PANEL;
}
