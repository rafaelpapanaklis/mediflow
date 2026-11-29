/* ═══════════════════════════════════════════════════════════════════════
   El cuerpo del artículo partido en secciones `##` — funciones PURAS.

   El renderer no pinta el Markdown de un tirón: lo parte en
   [intro, sección 1, sección 2, …] para
     · pintar cada `##` con un id estable (la tabla de contenido apunta ahí);
     · meter los DOS anuncios entre secciones, sin que el texto los traiga:
         (a) la FRANJA, justo antes de la 2.ª sección `##`;
         (b) el anuncio GRANDE, antes de la sección `##` que empieza más
             cerca de la mitad de la lectura (por palabras), siempre
             DESPUÉS de la franja y con al menos una sección entre los dos.
       Si el artículo es tan corto que no hay dónde, el que no cabe se va
       al final del cuerpo (antes de las preguntas). Nunca se pierden.

   Los bloques de código (``` o ~~~) no se parten: un «## » dentro de un
   bloque es texto, no un encabezado.
   ═══════════════════════════════════════════════════════════════════════ */

export interface SeccionBlog {
  /** null en la intro (lo que va antes del primer `##`). */
  titulo: string | null;
  /** id del <h2>, único dentro del artículo; null en la intro. */
  id: string | null;
  /** El Markdown de la sección SIN su línea `##`. */
  md: string;
  palabras: number;
}

const RE_H2 = /^##(?!#)[ \t]+(.+?)[ \t#]*$/;
const RE_VALLA = /^\s{0,3}(```|~~~)/;

/** Texto plano de un encabezado con Markdown en línea. */
export function textoPlano(md: string): string {
  return md
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(\*|_)(.+?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

/** «¿Cuánto cobrar por un fade?» → «cuanto-cobrar-por-un-fade». */
export function idDeEncabezado(texto: string): string {
  const id = texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
  return id || "seccion";
}

export function contarPalabras(md: string): number {
  const limpio = textoPlano(md).replace(/[#>|*_\-]+/g, " ").trim();
  return limpio ? limpio.split(/\s+/).length : 0;
}

export function partirEnSecciones(contentMd: string): SeccionBlog[] {
  const lineas = (contentMd ?? "").replace(/\r\n?/g, "\n").split("\n");
  const secciones: SeccionBlog[] = [];
  const usados = new Map<string, number>();
  let actual: { titulo: string | null; id: string | null; lineas: string[] } = {
    titulo: null,
    id: null,
    lineas: [],
  };
  let valla: string | null = null;

  const cerrar = () => {
    const md = actual.lineas.join("\n").trim();
    // La intro vacía (artículo que arranca con ##) no se guarda.
    if (actual.titulo === null && !md) return;
    secciones.push({ titulo: actual.titulo, id: actual.id, md, palabras: contarPalabras(md) });
  };

  for (const linea of lineas) {
    const v = linea.match(RE_VALLA);
    if (v) {
      if (valla === null) valla = v[1];
      else if (v[1] === valla) valla = null;
      actual.lineas.push(linea);
      continue;
    }
    const h = valla === null ? linea.match(RE_H2) : null;
    if (h) {
      cerrar();
      const titulo = textoPlano(h[1]);
      const base = idDeEncabezado(titulo);
      const n = (usados.get(base) ?? 0) + 1;
      usados.set(base, n);
      actual = { titulo, id: n === 1 ? base : `${base}-${n}`, lineas: [] };
      continue;
    }
    actual.lineas.push(linea);
  }
  cerrar();
  return secciones;
}

/** La tabla de contenido: los `##` en orden. */
export function tablaDeContenido(secciones: readonly SeccionBlog[]): { id: string; titulo: string }[] {
  return secciones
    .filter((s): s is SeccionBlog & { id: string; titulo: string } => s.id !== null && s.titulo !== null)
    .map((s) => ({ id: s.id, titulo: s.titulo }));
}

export interface PlanDeAnuncios {
  /** Índice de la sección ANTES de la cual va la franja (= length → al final). */
  franja: number;
  /** Índice de la sección ANTES de la cual va el anuncio grande (= length → al final). */
  grande: number;
}

export function planDeAnuncios(secciones: readonly SeccionBlog[]): PlanDeAnuncios {
  const fin = secciones.length;
  const h2 = secciones.map((s, i) => (s.titulo !== null ? i : -1)).filter((i) => i >= 0);

  const franja = h2.length >= 2 ? h2[1] : fin;

  // Palabras acumuladas ANTES de cada sección.
  const antes: number[] = [];
  let total = 0;
  for (const s of secciones) {
    antes.push(total);
    total += s.palabras;
  }
  const mitad = total / 2;

  // Candidatos: los ## a partir del 3.º — así la 2.ª sección (la que abre
  // la franja) queda siempre entre los dos anuncios.
  const candidatos = h2.length >= 2 ? h2.slice(2) : [];
  let grande = fin;
  let mejor = Number.POSITIVE_INFINITY;
  for (const i of candidatos) {
    const d = Math.abs(antes[i] - mitad);
    if (d < mejor) {
      mejor = d;
      grande = i;
    }
  }
  return { franja, grande };
}
