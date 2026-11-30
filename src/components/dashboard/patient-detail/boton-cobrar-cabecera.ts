// El botón «Cobrar» de la cabecera de la ficha: qué dice, qué hace y si está activo (ws1-t11). PURO.
//
// Lo que se debe (\`pendingBalance\`, el «Saldo pendiente» de Estado de cuenta) llega cuando responde
// «lo que aún no se debe». Reglas:
//  · con la cifra: «Cobrar $X» (cobra) si se debe algo; si no, «Cobrar hoy» (o «Cobrar», desactivado);
//  · mientras llega: «Cobrar …» desactivado, 1–3 s (sin la cifra no se sabe qué ofrecer);
//  · si la lectura FALLÓ (arreglos1, M1 de t12): «Cobrar» ACTIVO y SIN cifra — cobra la factura con saldo si
//    la hay (ahí se ve su saldo real) o abre «Cobrar hoy» si no. Nunca un número que luego cambie y nunca
//    el cobro gris para siempre.

export type AccionCobrarCabecera = "cobrar" | "cobrarHoy" | null;

export interface BotonCobrarCabecera {
  /** «monto» = «Cobrar $X»; «cargando» = «Cobrar …»; «cobrarHoy» = «Cobrar hoy»; «cobrar» = «Cobrar» sin cifra. */
  texto: "monto" | "cargando" | "cobrarHoy" | "cobrar";
  accion: AccionCobrarCabecera;
  desactivado: boolean;
  /** Pinta el botón en verde (hay algo que cobrar). */
  destacado: boolean;
}

export function botonCobrarCabecera(e: {
  /** Lo que se debe; null = todavía no se sabe (cargando o falló). */
  pendingBalance: number | null;
  /** La lectura de «lo que aún no se debe» falló tras sus reintentos. */
  saldoNoCalculado?: boolean;
  /** Hay saldo en las facturas (aunque no se sepa cuánto se debe ya). */
  haySaldoDeFacturas?: boolean;
  /** Existe «Cobrar hoy». */
  hayCobrarHoy: boolean;
}): BotonCobrarCabecera {
  if (e.pendingBalance === null) {
    if (!e.saldoNoCalculado) return { texto: "cargando", accion: null, desactivado: true, destacado: false };
    if (e.haySaldoDeFacturas) return { texto: "cobrar", accion: "cobrar", desactivado: false, destacado: false };
    return e.hayCobrarHoy
      ? { texto: "cobrar", accion: "cobrarHoy", desactivado: false, destacado: false }
      : { texto: "cobrar", accion: null, desactivado: true, destacado: false };
  }
  if (e.pendingBalance > 0) return { texto: "monto", accion: "cobrar", desactivado: false, destacado: true };
  return e.hayCobrarHoy
    ? { texto: "cobrarHoy", accion: "cobrarHoy", desactivado: false, destacado: false }
    : { texto: "cobrar", accion: null, desactivado: true, destacado: false };
}
