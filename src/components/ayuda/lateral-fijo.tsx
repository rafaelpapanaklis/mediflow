"use client";

import { useEffect, useRef, type ReactNode } from "react";

// Índice lateral del artículo, FIJO (sticky) justo debajo de la barra superior
// — pedido de Rafael (25-nov-2026): al bajar por el post, el nombre del
// capítulo y el primer artículo se escondían bajo la barra del panel.
//
// El tope NO es un número escrito a mano: se mide la barra real. Se suben los
// ancestros del índice y, en cada nivel, se miran sus hermanos ANTERIORES: los
// que son sticky/fixed pegados arriba (la cabecera pública, la barra superior
// del panel y, si hay consulta activa, la barra del paciente que va debajo de
// ella) suman su `top` + alto. Medido el 25-nov: cabecera pública 71 px, barra
// del panel 56 px; esos dos valores son solo el respaldo del CSS mientras
// hidrata. ResizeObserver sigue los cambios de alto (igual que
// patient-context-bar.tsx).
//
// Si el índice no cabe en la pantalla, tiene su propio scroll (CSS) y aquí se
// deja el artículo actual a la vista dentro de esa caja, sin mover la página.

/** Margen entre la barra y el índice, en px. */
const MARGEN = 16;

function barrasDeArriba(desde: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  const considerar = (el: Element | null) => {
    if (!(el instanceof HTMLElement)) return;
    const c = getComputedStyle(el);
    if (c.position !== "sticky" && c.position !== "fixed") return;
    const top = parseFloat(c.top);
    // Solo BARRAS: pegadas arriba, que cruzan la pantalla y bajas. Una capa
    // fija de pantalla casi completa (el contenedor de avisos, `fixed` con
    // inset de 16 px: 868 px de alto a 900) no es una barra y no cuenta.
    if (!Number.isFinite(top) || top > 160) return;
    if (el.offsetWidth < window.innerWidth * 0.4 || el.offsetHeight > window.innerHeight * 0.35) return;
    out.push(el);
  };
  for (let a: HTMLElement | null = desde; a && a !== document.body; a = a.parentElement) {
    for (let s = a.previousElementSibling; s; s = s.previousElementSibling) {
      considerar(s);
      // La cabecera pública vive dentro de un envoltorio sin posición.
      considerar(s.firstElementChild);
    }
  }
  return out;
}

export function LateralFijo({ etiqueta, children }: { etiqueta: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const aside = ref.current;
    if (!aside) return;
    const barras = barrasDeArriba(aside);
    const medir = () => {
      let tope = 0;
      for (const b of barras) {
        const top = parseFloat(getComputedStyle(b).top) || 0;
        if (b.offsetHeight > 0) tope = Math.max(tope, top + b.offsetHeight);
      }
      aside.style.setProperty("--cda-tope", `${Math.round(tope)}px`);
      aside.style.setProperty("--cda-tope-margen", `${MARGEN}px`);
    };
    medir();
    // El artículo actual, a la vista dentro del índice (solo su scroll).
    const actual = aside.querySelector<HTMLElement>('[aria-current="page"]');
    if (actual && aside.scrollHeight > aside.clientHeight) {
      aside.scrollTop = Math.max(0, actual.offsetTop - aside.clientHeight / 2 + actual.offsetHeight / 2);
    }
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(medir);
    for (const b of barras) obs.observe(b);
    window.addEventListener("resize", medir);
    return () => {
      obs.disconnect();
      window.removeEventListener("resize", medir);
    };
  }, []);

  return (
    <aside ref={ref} className="cda-lateral" aria-label={etiqueta}>
      {children}
    </aside>
  );
}
