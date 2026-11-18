import "server-only";

/* ═══════════════════════════════════════════════════════════════════════
   TEMPORAL: lo reemplaza feat/barber-saldo-ia.

   La parte C (Saldo IA) crea este archivo con el monedero de verdad. Aquí
   solo está la FIRMA del contrato (ENCARGO, «Contrato entre A y C») para que
   el motor del bot (bot.ts) compile y se pruebe sin esperar a C:

     · barberIaDisponible → ¿hay con qué pagar una respuesta de IA?
     · cobrarIaBarber     → descuenta del monedero lo que costó.

   Sin la tabla (SQL de C sin pegar) la regla del contrato es: todo funciona
   como hoy. O sea, disponible = ok (motivo «sin_sql») y cobrar no hace nada.
   El tope diario de IA (aiDailyCapMxn) lo sigue aplicando bot.ts aparte.

   Al unir las ramas: se queda el archivo de C (conflicto add/add esperado).
   ═══════════════════════════════════════════════════════════════════════ */

export type BarberIaMotivo = "sin_saldo" | "apagada" | "tope_diario" | "sin_sql";

export async function barberIaDisponible(
  barbershopId: string,
): Promise<{ ok: boolean; motivo?: BarberIaMotivo }> {
  void barbershopId;
  return { ok: true, motivo: "sin_sql" };
}

export async function cobrarIaBarber(args: {
  barbershopId: string;
  costoMxn: number;
  concepto: "bot_respuesta" | "bot_nota_voz";
  referencia: string;
}): Promise<{ ok: boolean; saldoMxn?: number }> {
  void args;
  return { ok: true };
}
