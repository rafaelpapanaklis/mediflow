// ═══════════════════════════════════════════════════════════════════════
// Idioma de la página pública cuando NO hay barbería de la que leerlo (la
// 404 de /b/<slug>), m14 de REPORTE-ws6-t1-uso: antes salía en español y
// debajo en inglés. Ahora, un solo idioma: el que el navegador pide primero
// entre los que hablamos (es / en). Sin encabezado o con otro idioma, español.
// Puro: sin next/headers, se prueba sin servidor.
// ═══════════════════════════════════════════════════════════════════════

export type IdiomaPublico = "es" | "en";

/** «en-US,en;q=0.9,es;q=0.8» → "en"; «es-MX,es;q=0.9» → "es"; null/otro → "es". */
export function idiomaDelNavegador(acceptLanguage: string | null | undefined): IdiomaPublico {
  if (!acceptLanguage) return "es";
  const pedidos = acceptLanguage
    .split(",")
    .map((parte, i) => {
      const [tag, ...params] = parte.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const peso = q ? Number(q.slice(2)) : 1;
      return { base: tag.trim().toLowerCase().split("-")[0], peso: Number.isFinite(peso) ? peso : 0, i };
    })
    .filter((p) => p.base && p.peso > 0)
    .sort((a, b) => b.peso - a.peso || a.i - b.i);
  for (const p of pedidos) {
    if (p.base === "es") return "es";
    if (p.base === "en") return "en";
  }
  return "es";
}

/**
 * Lo mismo, desde el navegador (`navigator.languages`, o `navigator.language`
 * si no hay lista). La 404 de /b lo decide en el CLIENTE: leer el encabezado
 * con `headers()` en el servidor volvía dinámica cada página ISR de /b/<slug>
 * (Next: «Page changed from static to dynamic at runtime … reason: headers»)
 * y la página pública de TODA barbería daba 500 (unión push10, 28-nov).
 */
export function idiomaDeLaListaDelNavegador(
  languages: readonly string[] | null | undefined,
  language?: string | null,
): IdiomaPublico {
  const lista = languages && languages.length ? languages : language ? [language] : [];
  // Sin q=: el orden de la lista ES la preferencia (idiomaDelNavegador desempata por orden).
  return idiomaDelNavegador(lista.join(","));
}
