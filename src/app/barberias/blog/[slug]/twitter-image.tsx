import Image from "./opengraph-image";

/* Misma imagen que Open Graph (sin esto heredaría la de /barberias). La
   configuración del segmento va escrita aquí: Next no lee una reexportada. */
export const runtime = "edge";
export const alt = "Blog de DaleControl Barber";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default Image;
