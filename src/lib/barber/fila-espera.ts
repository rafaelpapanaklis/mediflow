// ═══════════════════════════════════════════════════════════════════════
// Encabezado de la Fila virtual del panel (m2 de REPORTE-ws6-t1-uso).
//
// Antes decía «0 personas en la fila · Espera aprox. 32 min»: el número era
// la duración promedio del servicio, no una espera. Ahora:
//   · fila vacía  → «sin espera»;
//   · con gente   → lo que esperaría quien llega AHORA, con la misma cuenta
//                   que ve cada cliente en su celular (estimateWaitMinutes).
// Client-safe: sin prisma.
// ═══════════════════════════════════════════════════════════════════════
import { estimateWaitMinutes, formatMinutes } from "@/lib/barber/agenda";

export type EsperaFila = { tipo: "sinEspera" } | { tipo: "minutos"; minutos: number; texto: string };

export function esperaDeLaFila(input: { enFila: number; sillas: number; avgServiceMin: number }): EsperaFila {
  const enFila = Math.max(0, Math.floor(input.enFila) || 0);
  if (enFila === 0) return { tipo: "sinEspera" };
  const minutos = estimateWaitMinutes({ ahead: enFila, chairs: input.sillas, avgServiceMin: input.avgServiceMin });
  return { tipo: "minutos", minutos, texto: formatMinutes(minutos) };
}
