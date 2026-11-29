// Núcleo puro (client-safe) de comisiones-bases.ts — m11 de ws6-t1.

/** La base de la fila partida en servicios y productos (para la pantalla). */
export function partirBase(base: number, deProductos: number | undefined): { servicios: number; productos: number } | null {
  if (deProductos == null || !(deProductos > 0)) return null;
  const productos = Math.round(deProductos * 100) / 100;
  return { servicios: Math.round((base - productos) * 100) / 100, productos };
}
