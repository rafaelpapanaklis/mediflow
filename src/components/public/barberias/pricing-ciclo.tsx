"use client";

import { useState, type ReactNode } from "react";

/**
 * El interruptor Mensual | Anual del tablero de precios de /barberias (ws6-t2),
 * con la misma conducta que el de la portada dental (pricing-section.tsx):
 * arranca en MENSUAL, `role="group"` con dos botones `aria-pressed`, y Anual
 * lleva la píldora con el % que sale de la tabla.
 *
 * Solo guarda el modo. Las tarjetas las pinta el servidor (pricing.tsx) con
 * los DOS modos ya calculados y marcados `data-ciclo-solo="month|year"`; el
 * CSS esconde el que no toca según `data-ciclo` de este contenedor. Así la
 * página sigue estática (ISR), las cifras no pasan por el navegador y sin JS
 * se ve el mensual completo.
 */
export function BarberPricingCiclo({
  labels,
  children,
}: {
  labels: { group: string; monthly: string; yearly: string; pill: string | null };
  children: ReactNode;
}) {
  const [anual, setAnual] = useState(false);
  const ciclo = anual ? "year" : "month";
  return (
    <div className="dcbl-ciclo" data-ciclo={ciclo}>
      <div className="dcbl-ciclo__bar">
        <div role="group" aria-label={labels.group} className="dcbl-ciclo__toggle">
          <button
            type="button"
            className="dcbl-ciclo__btn"
            aria-pressed={!anual}
            onClick={() => setAnual(false)}
          >
            {labels.monthly}
          </button>
          <button
            type="button"
            className="dcbl-ciclo__btn"
            aria-pressed={anual}
            onClick={() => setAnual(true)}
          >
            {labels.yearly}
            {labels.pill ? <span className="dcbl-ciclo__pill">{labels.pill}</span> : null}
          </button>
        </div>
      </div>
      {children}
    </div>
  );
}
