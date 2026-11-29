// ═══════════════════════════════════════════════════════════════════════
// Pesos para mostrar: el formateador ÚNICO de precios y montos de barber
// (m9 de REPORTE-ws6-t1-uso).
//
// Antes había varios y no decían lo mismo: «$199.5» al agregar un producto
// (en el ticket salía $199.50) y «Renta de silla · $1500 al mes» junto a
// «Sueldo · $3,000 quincenal». La regla, la que ya usaban planes, membresías
// y la reserva pública:
//   · monto entero       → sin centavos:  $200 · $1,500 · $3,000
//   · monto con centavos → siempre dos:   $199.50 · $4,500.05
//   · siempre con separador de miles y el signo «$» (también en inglés: los
//     montos son en pesos y «MX$» confunde).
// Client-safe y puro: sin prisma.
// ═══════════════════════════════════════════════════════════════════════

const ENTERO = new Map<string, Intl.NumberFormat>();
const CENTAVOS = new Map<string, Intl.NumberFormat>();

function fmt(cache: Map<string, Intl.NumberFormat>, tag: string, digits: 0 | 2): Intl.NumberFormat {
  let f = cache.get(tag);
  if (!f) {
    f = new Intl.NumberFormat(tag, {
      style: "currency",
      currency: "MXN",
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    cache.set(tag, f);
  }
  return f;
}

/** «$1,500» · «$199.50». `locale` = el de la barbería ("es" | "en"). */
export function formatoPesos(value: number | string | null | undefined, locale?: string | null): string {
  const n = typeof value === "string" ? Number(value) : value;
  const v = typeof n === "number" && Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  const tag = locale === "en" ? "en-US" : "es-MX";
  return Number.isInteger(v) ? fmt(ENTERO, tag, 0).format(v) : fmt(CENTAVOS, tag, 2).format(v);
}
