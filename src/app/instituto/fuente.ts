import localFont from "next/font/local";

/**
 * LA LETRA DEL INSTITUTO: Instrument Sans (diseño A «Ordenado»).
 *
 * El archivo es el mismo `.woff2` que ya vive en `src/fonts` (lo usa el menú
 * de dos niveles del dental, en `src/fonts/menu.ts`): no entra una fuente
 * nueva al repo, solo otra DECLARACIÓN. Va aquí y no en `src/fonts/` porque
 * `scripts/edu-guard.cjs` no deja que una tarea del Instituto toque esa
 * carpeta, que es de todos; y porque así ni el dental ni la portada cargan
 * un `@font-face` que no usan (cada `localFont()` emite su CSS en las
 * páginas que importan su módulo, y este solo lo importa
 * `src/app/instituto/layout.tsx`).
 *
 * Un solo archivo variable (eje de peso 400–700): por eso los pesos
 * intermedios del diseño (550, 650) existen de verdad y no se redondean.
 * Con precarga: en /instituto TODO el texto va con esta letra.
 *
 * La variable `--font-edu` la lee `--edu-font`, en edu-theme.css.
 */
export const instrumentEdu = localFont({
  src: [{ path: "../../fonts/instrument-sans-latin-var.woff2", weight: "400 700", style: "normal" }],
  variable: "--font-edu",
  display: "swap",
});
