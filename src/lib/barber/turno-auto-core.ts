// ═══════════════════════════════════════════════════════════════════════
// TURNO AUTOMÁTICO de caja (ws6-t2, 2-dic-2026) — constantes y reglas puras.
//
// Rafael: «si va a clientes y le da un nuevo cobro simplemente que cree el
// cobro, no quiero que pida abrir caja». Si al cobrar no hay turno abierto,
// el servidor abre uno solo (fondo $0, lo abre quien cobra).
//
// SIN SQL: el turno automático se reconoce por la PRIMERA línea de su nota
// (`barber_cash_sessions.notes`). Nadie puede escribirla a mano (cleanNotes la
// rechaza) y nunca viaja a la pantalla: el DTO la quita y manda `auto: true`.
// ═══════════════════════════════════════════════════════════════════════

/** Con esto empieza toda línea que escribe el sistema en la nota de un turno. */
export const AUTO_SESSION_PREFIX = "[turno-auto]";
export const AUTO_OPENED_NOTE = `${AUTO_SESSION_PREFIX} Abierto solo al cobrar`;
export const AUTO_CLOSED_NOTE = `${AUTO_SESSION_PREFIX} Cerrado solo al cambiar de día: nadie contó el efectivo`;

/** ¿Lo abrió el sistema al cobrar (y nadie lo ha hecho suyo poniendo su fondo)? */
export function isAutoSession(notes: string | null | undefined): boolean {
  return (notes ?? "").startsWith(AUTO_OPENED_NOTE);
}

/** ¿Lo cerró el sistema al cambiar de día (sin contar el efectivo)? */
export function isAutoClosedSession(s: { notes: string | null; closedAt: Date | string | null; countedAmount: unknown }): boolean {
  return s.closedAt !== null && s.countedAmount === null && (s.notes ?? "").split("\n").includes(AUTO_CLOSED_NOTE);
}

/** La nota como la escribió la gente, sin las líneas del sistema. */
export function stripAutoNotes(notes: string | null | undefined): string | null {
  const kept = (notes ?? "").split("\n").filter((l) => !l.startsWith(AUTO_SESSION_PREFIX));
  return kept.join("\n").trim() || null;
}
