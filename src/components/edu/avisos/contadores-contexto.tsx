"use client";

import { createContext, useContext } from "react";

/**
 * Los contadores del menú, para la pantalla que está debajo del armazón: así
 * «Por calificar (N)» dice el mismo número que «Evaluación N» sin pedirle
 * nada más al servidor. `null` = todavía no han llegado (o esta persona no
 * recibe avisos); un contador en cero no viene en el objeto.
 */
export const EduContadoresContext = createContext<Record<string, number> | null>(null);

export function useEduContadores(): Record<string, number> | null {
  return useContext(EduContadoresContext);
}
