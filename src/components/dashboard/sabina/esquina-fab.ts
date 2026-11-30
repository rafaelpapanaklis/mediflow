/**
 * ¿El botón flotante de Sabina taparía algo? (ws1-t9, 24-nov-2026)
 *
 * El botón vive abajo a la derecha, encima de todo. En la clínica de prueba
 * tapaba «Cerrar» del panel del diente, el diente 38 en el iPad y la etiqueta
 * de estado de la cita en la Agenda. Ninguna posición fija está libre en
 * todas las pantallas, así que el botón mira qué hay debajo de su sitio y, si
 * hay algo que leer o pulsar, se aparta: se encoge a una pestaña pegada al
 * borde derecho (el margen que dejan todas las pantallas del panel). Cuando la
 * esquina vuelve a estar vacía, vuelve a ser el botón redondo.
 *
 * Qué cuenta como «algo»:
 *   · lo que se pulsa: botones, enlaces, campos, cualquier cosa con
 *     `cursor: pointer` (las caras y los dientes del odontograma, las citas de
 *     la Agenda, el fondo de un panel que se cierra al tocarlo);
 *   · texto: un nodo de texto del elemento que cae dentro del sitio del botón;
 *   · dibujos: SVG, imágenes, canvas, vídeo.
 * Lo que NO cuenta: el fondo de una tarjeta, de la página o del menú.
 *
 * Se mira el sitio del botón REDONDO aunque esté apartado (si no, al
 * encogerse la esquina quedaría «libre» y volvería a crecer: parpadeo).
 * Sin React y sin estado: la decisión es una función de lo que hay en pantalla.
 */

export interface Caja {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Medidas del botón redondo (las de `panel.module.css` y `cajon-sabina.module.css`). */
export const FAB_ESCRITORIO = { lado: 52, margen: 20 } as const;
export const FAB_MOVIL = { lado: 48, margen: 16 } as const;
/** El corte de `@media (max-width: 768px)` de las dos hojas. */
export const CONSULTA_MOVIL = "(max-width: 768px)";

/** La pestaña del botón apartado (`.fab.fabApartado` en las dos hojas): pegada al borde derecho. */
export const PESTANA = { ancho: 20, alto: 44 } as const;

/** Dónde estaría la pestaña. */
export function cajaDeLaPestana(anchoVentana: number, altoVentana: number, desdeAbajo: number): Caja {
  const bottom = altoVentana - desdeAbajo;
  return { left: anchoVentana - PESTANA.ancho, top: bottom - PESTANA.alto, right: anchoVentana, bottom };
}

/** Dónde está (o estaría) el botón redondo, en coordenadas de la ventana. */
export function cajaDelFab(anchoVentana: number, altoVentana: number, desdeAbajo: number, movil: boolean): Caja {
  const { lado, margen } = movil ? FAB_MOVIL : FAB_ESCRITORIO;
  const right = anchoVentana - margen;
  const bottom = altoVentana - desdeAbajo;
  return { left: right - lado, top: bottom - lado, right, bottom };
}

/**
 * Puntos donde se pregunta qué hay: una rejilla de n×n que va de borde a borde
 * de la caja (a 1 px de cada borde). Por defecto 5×5, uno cada ~12 px: una
 * línea de texto no cabe entre dos, y un botón que solo asoma por el borde
 * (el chip «Desplazado» del panel del diente, QA del 24-nov) también se ve.
 */
export function puntosDeMuestra(caja: Caja, n = 5): Array<[number, number]> {
  const puntos: Array<[number, number]> = [];
  const paso = (a: number, b: number, i: number) => a + 1 + ((b - a - 2) * i) / (n - 1);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) puntos.push([paso(caja.left, caja.right, i), paso(caja.top, caja.bottom, j)]);
  }
  return puntos;
}

const PULSABLES =
  'a[href],button,input,select,textarea,label,summary,[role="button"],[role="link"],[role="tab"],' +
  '[role="checkbox"],[role="radio"],[role="switch"],[role="menuitem"],[role="option"],[contenteditable="true"]';

const DIBUJOS = new Set(["IMG", "CANVAS", "VIDEO", "IFRAME", "OBJECT", "EMBED"]);

function seCruzan(a: { left: number; top: number; right: number; bottom: number }, b: Caja): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** ¿El elemento tiene texto propio (no de sus hijos) dentro de la caja? */
function textoPropioDentro(el: Element, caja: Caja): boolean {
  const doc = el.ownerDocument;
  for (const nodo of Array.from(el.childNodes)) {
    if (nodo.nodeType !== 3 /* TEXT_NODE */ || !(nodo.textContent ?? "").trim()) continue;
    const rango = doc.createRange();
    rango.selectNodeContents(nodo);
    const rects = Array.from(rango.getClientRects());
    rango.detach?.();
    if (rects.some((r) => r.width > 0 && r.height > 0 && seCruzan(r, caja))) return true;
  }
  return false;
}

/** ¿Este elemento (el de más arriba en un punto) es algo que el botón taparía? */
export function tapaAlgo(el: Element, caja: Caja): boolean {
  const doc = el.ownerDocument;
  if (el === doc.documentElement || el === doc.body) return false;
  const vista = doc.defaultView;
  if (vista && el instanceof vista.SVGElement) return true;
  if (DIBUJOS.has(el.tagName)) return true;
  if (el.closest(PULSABLES)) return true;
  if (vista && vista.getComputedStyle(el).cursor === "pointer") return true;
  return textoPropioDentro(el, caja);
}

export type Postura = "redondo" | "pestana" | "escondido";

/**
 * Qué hace el botón: redondo si su esquina está libre; pestaña si no lo está
 * pero el borde sí; escondido si hasta el borde está ocupado (un panel que
 * llega al borde de la ventana con un botón ahí). Escondido, Sabina sigue a un
 * Alt + S y en «Sabina» del menú.
 */
export function posturaDelFab(
  doc: Document,
  vista: { ancho: number; alto: number; desdeAbajo: number; movil: boolean },
  esPropio: (el: Element) => boolean,
): Postura {
  const redondo = cajaDelFab(vista.ancho, vista.alto, vista.desdeAbajo, vista.movil);
  if (!esquinaOcupada(doc, redondo, esPropio)) return "redondo";
  const pestana = cajaDeLaPestana(vista.ancho, vista.alto, vista.desdeAbajo);
  return esquinaOcupada(doc, pestana, esPropio) ? "escondido" : "pestana";
}

/**
 * ¿Hay algo debajo del sitio del botón? `esPropio` dice qué elementos son del
 * propio botón (o del cajón de Sabina) y se saltan.
 */
export function esquinaOcupada(doc: Document, caja: Caja, esPropio: (el: Element) => boolean): boolean {
  for (const [x, y] of puntosDeMuestra(caja)) {
    const pila = typeof doc.elementsFromPoint === "function" ? doc.elementsFromPoint(x, y) : [];
    const arriba = pila.find((el) => !esPropio(el));
    if (arriba && tapaAlgo(arriba, caja)) return true;
  }
  return false;
}
