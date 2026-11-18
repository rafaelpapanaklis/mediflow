import "server-only";
// ═══════════════════════════════════════════════════════════════════════
// DaleControl BARBER — SALDO IA: recargas y auto-recarga (ws6-t8).
// (Primer commit: solo la firma que usa saldo-ia.ts; el cuerpo llega después.)
// ═══════════════════════════════════════════════════════════════════════

/** Dispara la auto-recarga con la tarjeta guardada si el saldo quedó bajo el umbral. Nunca lanza. */
export async function dispararAutoRecargaSiToca(rootId: string): Promise<void> {
  void rootId;
}
