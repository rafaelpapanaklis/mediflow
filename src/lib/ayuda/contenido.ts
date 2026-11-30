// Lectura del cuerpo Markdown de un artículo de ayuda — funciones PURAS.
//
// De aquí salen los datos estructurados (HowTo y FAQPage) y el id del video.
// Se lee el markdown línea a línea, sin parser completo: el formato está fijado
// en el contrato con t8 (CONTRATO-ARTICULOS.md) y lo que importa es no
// inventar nada — si una sección no tiene la forma esperada, no se genera su
// JSON-LD (un HowTo o un FAQPage vacíos son rich results inválidos).

export interface AyudaPaso {
  /** 1, 2, 3… */
  posicion: number;
  /** El paso en texto plano. */
  texto: string;
  /** Imagen que va justo debajo del paso (si la hay). */
  imagen: string | null;
}

export interface AyudaPregunta {
  pregunta: string;
  respuesta: string;
}

const YT_ID = /^[A-Za-z0-9_-]{11}$/;

/**
 * Id de YouTube de una URL `watch?v=`, `youtu.be/`, `/embed/`, `/shorts/` o
 * `/live/`. null si no es de YouTube o el id no tiene forma de id.
 */
export function idDeYoutube(url: string | null | undefined): string | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.replace(/^www\.|^m\./, "");
  let id: string | null = null;
  if (host === "youtu.be") {
    id = u.pathname.split("/")[1] ?? null;
  } else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") id = u.searchParams.get("v");
    else {
      const m = /^\/(embed|shorts|live|v)\/([^/?#]+)/.exec(u.pathname);
      id = m ? m[2] : null;
    }
  }
  return id && YT_ID.test(id) ? id : null;
}

/** Texto plano de una línea Markdown: sin imágenes, ligas, negritas ni código. */
export function textoPlano(md: string): string {
  return String(md ?? "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/^>\s?/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Texto de un encabezado → id de ancla: «Preguntas frecuentes» → «preguntas-frecuentes». */
export function idDeEncabezado(texto: string): string {
  return textoPlano(texto)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/** Líneas fuera de bloques de código (```), con su número. */
function lineasSinCodigo(md: string): string[] {
  const out: string[] = [];
  let enCodigo = false;
  for (const linea of String(md ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(linea)) {
      enCodigo = !enCodigo;
      out.push("");
      continue;
    }
    out.push(enCodigo ? "" : linea);
  }
  return out;
}

/** Las líneas de la sección `## <título>` (hasta el siguiente `## ` o el final). */
function seccion(md: string, esTitulo: (t: string) => boolean): string[] | null {
  const lineas = lineasSinCodigo(md);
  let inicio = -1;
  for (let i = 0; i < lineas.length; i++) {
    const m = /^##\s+(.+?)\s*#*\s*$/.exec(lineas[i]);
    if (m && !lineas[i].startsWith("###") && esTitulo(textoPlano(m[1]))) {
      inicio = i + 1;
      break;
    }
  }
  if (inicio < 0) return null;
  const out: string[] = [];
  for (let i = inicio; i < lineas.length; i++) {
    if (/^##\s/.test(lineas[i])) break;
    out.push(lineas[i]);
  }
  return out;
}

const sinAcentos = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/** ¿Es la sección de pasos? «Pasos», «Pasos para …» o «Cómo …» (contrato). */
export function esTituloDePasos(t: string): boolean {
  const s = sinAcentos(t);
  return s === "pasos" || s.startsWith("pasos ") || s.startsWith("como ");
}

/**
 * Pasos de la primera sección de pasos que tenga lista NUMERADA. [] si no hay
 * (entonces no se genera HowTo). La imagen de un paso es la primera imagen que
 * aparece entre ese paso y el siguiente.
 */
export function extraerPasos(md: string): AyudaPaso[] {
  const lineas = lineasSinCodigo(md);
  // Puede haber varias secciones «Cómo …»: se usa la primera con lista numerada.
  const titulos: number[] = [];
  for (let i = 0; i < lineas.length; i++) {
    const m = /^##\s+(.+?)\s*#*\s*$/.exec(lineas[i]);
    if (m && !lineas[i].startsWith("###") && esTituloDePasos(textoPlano(m[1]))) titulos.push(i);
  }
  for (const t of titulos) {
    const pasos: AyudaPaso[] = [];
    for (let i = t + 1; i < lineas.length; i++) {
      const linea = lineas[i];
      if (/^##\s/.test(linea)) break;
      const item = /^\s{0,3}(\d{1,3})[.)]\s+(.*)$/.exec(linea);
      if (item) {
        const texto = textoPlano(item[2]);
        const img = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)/.exec(item[2]);
        pasos.push({ posicion: pasos.length + 1, texto, imagen: img ? img[1] : null });
        continue;
      }
      const ultimo = pasos[pasos.length - 1];
      if (!ultimo) continue;
      const img = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)/.exec(linea);
      if (img && !ultimo.imagen) {
        ultimo.imagen = img[1];
        continue;
      }
      // Continuación del paso (línea sangrada dentro del mismo ítem).
      if (/^\s{2,}\S/.test(linea) && !/^\s*[-*+]\s/.test(linea)) {
        const extra = textoPlano(linea);
        if (extra) ultimo.texto = `${ultimo.texto} ${extra}`.trim();
      }
    }
    const buenos = pasos.filter((p) => p.texto);
    if (buenos.length > 0) return buenos.map((p, i) => ({ ...p, posicion: i + 1 }));
  }
  return [];
}

/**
 * Preguntas de `## Preguntas frecuentes`: cada `### pregunta` con el texto que
 * la sigue. Una pregunta sin respuesta se descarta.
 */
export function extraerPreguntas(md: string): AyudaPregunta[] {
  const lineas = seccion(md, (t) => sinAcentos(t) === "preguntas frecuentes");
  if (!lineas) return [];
  const out: AyudaPregunta[] = [];
  let actual: { pregunta: string; partes: string[] } | null = null;
  const cerrar = () => {
    if (!actual) return;
    const respuesta = textoPlano(actual.partes.join(" "));
    if (actual.pregunta && respuesta) out.push({ pregunta: actual.pregunta, respuesta });
  };
  for (const linea of lineas) {
    const m = /^###\s+(.+?)\s*#*\s*$/.exec(linea);
    if (m) {
      cerrar();
      actual = { pregunta: textoPlano(m[1]), partes: [] };
      continue;
    }
    if (actual && linea.trim()) actual.partes.push(linea.replace(/^\s*[-*+]\s+/, ""));
  }
  cerrar();
  return out;
}

/** Primera imagen del cuerpo (para Open Graph y el JSON-LD). */
export function primeraImagen(md: string): string | null {
  const m = /!\[[^\]]*\]\(\s*<?(https?:\/\/[^)\s>]+)>?[^)]*\)/.exec(lineasSinCodigo(md).join("\n"));
  return m ? m[1] : null;
}

/** Aviso de un blockquote: `> **Consejo:** …` / `> **Importante:** …`. */
export function tipoDeAviso(textoInicial: string): "consejo" | "importante" | null {
  const s = sinAcentos(textoInicial).replace(/[:.]\s*$/, "");
  if (s === "consejo") return "consejo";
  if (s === "importante") return "importante";
  return null;
}
