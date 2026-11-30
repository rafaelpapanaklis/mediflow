// Plugin rehype del Centro de Ayuda — pone ANCLAS, nada más.
//
//  · id en cada h2/h3 (idDeEncabezado de su texto), para poder ligar a
//    «#preguntas-frecuentes» o a «#pasos».
//  · id «paso-N» en cada <li> de la PRIMERA lista numerada que cuelga de una
//    sección de pasos (la misma regla que extraerPasos), para que las URL de
//    los HowToStep del JSON-LD (…#paso-2) apunten a algo real.
//
// Solo añade la propiedad `id`: no crea nodos ni toca HTML crudo (el render
// sigue con skipHtml, igual que el blog). Sin dependencias: recorre el árbol
// hast a mano.

import { esTituloDePasos, idDeEncabezado } from "./contenido";

type Nodo = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Nodo[];
};

function texto(n: Nodo): string {
  if (n.type === "text") return n.value ?? "";
  return (n.children ?? []).map(texto).join("");
}

export function anclarArbol(raiz: Nodo): void {
  const usados = new Set<string>();
  let enPasos = false;
  let pasosHechos = false;
  for (const n of raiz.children ?? []) {
    if (n.type !== "element") continue;
    if (n.tagName === "h2" || n.tagName === "h3") {
      const t = texto(n);
      let id = idDeEncabezado(t) || "seccion";
      // Un id por página: «pasos», «pasos-2»…
      let k = 2;
      const base = id;
      while (usados.has(id)) id = `${base}-${k++}`;
      usados.add(id);
      n.properties = { ...(n.properties ?? {}), id };
      if (n.tagName === "h2") enPasos = !pasosHechos && esTituloDePasos(t);
      continue;
    }
    if (enPasos && !pasosHechos && n.tagName === "ol") {
      let i = 0;
      for (const li of n.children ?? []) {
        if (li.type === "element" && li.tagName === "li") {
          i += 1;
          li.properties = { ...(li.properties ?? {}), id: `paso-${i}` };
        }
      }
      if (i > 0) pasosHechos = true;
    }
  }
}

/** Para `rehypePlugins` de react-markdown. */
export function rehypeAnclasAyuda() {
  return (arbol: unknown) => {
    anclarArbol(arbol as Nodo);
  };
}
