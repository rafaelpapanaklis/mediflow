// Lo que el PACIENTE ve que debe en su portal (ws1-t11, arreglos1 m2 de t12). PURO.
//
// Una sola regla para los dos portales: el de cuenta (`api/paciente/summary`) y el viejo por enlace
// (`/portal/[token]`). Cuentan las facturas por cobrar emitidas (PENDING / PARTIAL / OVERDUE: ni
// borradores ni canceladas), y de cada una solo lo que ya se debe (26-oct, Rafael): su saldo menos lo que
// aún no se debe (lo por hacer de un plan, las cuotas de ortodoncia que no vencen). Antes el portal por
// enlace sumaba el saldo de todo lo no cancelado (borradores incluidos): a Diego le decía «$25,000» mientras
// su ficha, su portal con cuenta y los avisos decían $5,000.

export const ESTADOS_QUE_SE_DEBEN_EN_EL_PORTAL = ["PENDING", "PARTIAL", "OVERDUE"] as const;

export const seDebeEnElPortal = (inv: { status?: string | null }): boolean =>
  (ESTADOS_QUE_SE_DEBEN_EN_EL_PORTAL as readonly string[]).includes(String(inv.status ?? ""));

/** De UNA factura, lo que ya se debe: saldo − lo que aún no se debe, nunca negativo. */
export function exigibleDeFactura(inv: { id: string; balance: number }, noSeDebe: Map<string, number>): number {
  return Math.max(0, (Number(inv.balance) || 0) - (noSeDebe.get(inv.id) ?? 0));
}

/** Lo que se debe de unas facturas (solo las por cobrar), en centavos exactos. */
export function debeEnElPortal(
  facturas: Array<{ id: string; status?: string | null; balance: number }>,
  noSeDebe: Map<string, number>,
): number {
  const total = facturas.filter(seDebeEnElPortal).reduce((s, f) => s + exigibleDeFactura(f, noSeDebe), 0);
  return Math.round(total * 100) / 100;
}

/**
 * Lo que dice la fila de UNA factura en «Pagos» del portal por enlace (ws1-t11, m1 de la rev2 de t12): su
 * «Pendiente» con la misma regla que el resumen de arriba, para que nunca haya dos «Pendiente» distintos en la
 * misma pantalla. Borrador y cancelada: sin cifra (`null`). `porHacer`: lo de su saldo que aún no se debe (la
 * línea gris «+$X por hacer»).
 */
export function pendienteDeFacturaEnElPortal(
  inv: { id: string; status?: string | null; balance: number },
  noSeDebe: Map<string, number>,
): { pendiente: number | null; porHacer: number } {
  const estado = String(inv.status ?? "");
  if (estado === "DRAFT" || estado === "CANCELLED") return { pendiente: null, porHacer: 0 };
  if (!seDebeEnElPortal(inv)) return { pendiente: 0, porHacer: 0 };
  const pendiente = Math.round(exigibleDeFactura(inv, noSeDebe) * 100) / 100;
  const porHacer = Math.max(0, Math.round(((Number(inv.balance) || 0) - pendiente) * 100) / 100);
  return { pendiente, porHacer };
}
