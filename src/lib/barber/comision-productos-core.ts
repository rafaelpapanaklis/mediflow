// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — COMISIÓN POR PRODUCTO, núcleo puro (ws6-t5 · idea 25).
// Sin prisma: lo usan el servidor (team.ts) y el formulario de la ficha.
// ═══════════════════════════════════════════════════════════════════════

/**
 * Valida el % de productos que manda el formulario.
 *   undefined → no se tocó; "" / null → vacío (= como hoy, sin comisión por
 *   productos); número 0..100 con hasta 2 decimales (acepta «12,5» y «10%»).
 */
// Sin unión discriminada: con "strict": false, tsc no estrecha por `ok`.
export type ProductPctInput = {
  ok: boolean;
  /** Con ok: el % (null = vacío, undefined = no se tocó). */
  value?: number | null;
  /** Sin ok: por qué. */
  error?: "bad" | "range";
};

export function parseProductPctInput(raw: unknown): ProductPctInput {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };
  const s = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim().replace(/%$/, "").trim() : null;
  if (s === null) return { ok: false, error: "bad" };
  if (s === "") return { ok: true, value: null };
  if (!/^\d{1,3}([.,]\d{1,2})?$/.test(s)) return { ok: false, error: "bad" };
  const n = Number(s.replace(",", "."));
  if (!Number.isFinite(n)) return { ok: false, error: "bad" };
  if (n < 0 || n > 100) return { ok: false, error: "range" };
  return { ok: true, value: Math.round(n * 100) / 100 };
}
