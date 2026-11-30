"use client";

import { useEffect } from "react";

/**
 * Si se llegó con `#<prefijo>…`, pone ese renglón a la vista y lo señala.
 * Sirve igual al cargar la página y al navegar dentro del panel (donde el
 * navegador no activa `:target`).
 */
export function useEduIrAlAncla(prefijo: string) {
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!id.startsWith(prefijo)) return;
    let marcado: HTMLElement | null = null;
    const cuadro = window.requestAnimationFrame(() => {
      marcado = document.getElementById(id);
      marcado?.setAttribute("data-aqui", "");
      marcado?.scrollIntoView({ block: "start" });
    });
    return () => {
      window.cancelAnimationFrame(cuadro);
      marcado?.removeAttribute("data-aqui");
    };
  }, [prefijo]);
}
