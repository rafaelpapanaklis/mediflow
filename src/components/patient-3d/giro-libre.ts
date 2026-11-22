/**
 * Cámara «tipo tocadiscos sin topes» para los visores de mallas (escaneos
 * intraorales): Model3DViewer (dental e Instituto) y STLViewer3D de ortodoncia.
 *
 * Historia:
 *  · OrbitControls topaba el ángulo polar: una arcada superior no se podía
 *    voltear (Rafael, 22-nov-2026, escaneo de Ma. Teresa).
 *  · TrackballControls (d13c9d0d5) giraba libre, pero «rodaba»: arrastrar en
 *    círculos ladeaba el modelo y costaba enderezarlo; la inercia lo seguía
 *    girando al soltar.
 *  · Ahora, como los visores de escáner intraoral:
 *      - arrastre horizontal → gira alrededor del eje vertical DEL MODELO (+Y,
 *        el «arriba» de la vista Frontal), con el sentido corregido si la
 *        arcada está volteada;
 *      - arrastre vertical → gira alrededor del eje horizontal de la PANTALLA,
 *        sin tope: pasa por encima y por debajo y voltea la arcada;
 *      - ningún arrastre ladea (roll): el vector «derecha» de la cámara sigue
 *        perpendicular al eje del modelo. Ladear solo con los botones ⟲ ⟳;
 *      - siempre alrededor del centro de la caja del modelo. El pan es un
 *        desplazamiento de la IMAGEN (setViewOffset), así que no mueve el
 *        centro de giro y sigue al cursor 1:1;
 *      - sensibilidad fija por píxel (ratón y dedo igual) y SIN inercia.
 *
 * El estado de la cámara es solo camera.position, camera.up, `centro` y `pan`.
 * Toda operación re-ortonormaliza «arriba» contra la dirección de mirada, así
 * que no hay polos ni posiciones degeneradas.
 *
 * Sin React. La parte pura (ControlesTocadiscos) se prueba en node con three
 * real (test:visor-3d); crearGiroLibre añade punteros, rueda y el bucle de
 * render bajo demanda.
 */
import * as THREE from "three";

/** Radianes por píxel arrastrado: 400 px = media vuelta. Igual con ratón y con dedo. */
export const ROT_RAD_POR_PX = Math.PI / 400;
/** Lo que gira (o ladea) cada clic de los botones y cada flecha del teclado. */
export const PASO_BOTON_RAD = THREE.MathUtils.degToRad(15);
/** Giro continuo al mantener pulsado un botón o una flecha. */
export const VEL_CONTINUA_RAD_S = THREE.MathUtils.degToRad(90);
/** Auto-rotar: la velocidad de siempre (OrbitControls.autoRotateSpeed 1.2). */
export const AUTO_ROTAR_RAD_S = ((2 * Math.PI) / 60) * 1.2;
/** Cada clic de + / − acerca o aleja este factor. */
export const PASO_ZOOM = 1.25;
/** Eje vertical del modelo (el «arriba» de la vista Frontal). */
export const EJE_MODELO: Readonly<THREE.Vector3> = new THREE.Vector3(0, 1, 0);

const CLIC_PX = 6;
const DOBLE_CLIC_MS = 350;
const DOBLE_CLIC_PX = 16;

export type VistaRapida = "front" | "occlusal" | "lateral";
export type TipoGiro = "h" | "v" | "roll" | "zoom";

export interface PoseDeCamara {
  posicion: THREE.Vector3;
  arriba: THREE.Vector3;
}

export interface EstadoCamara {
  posicion: THREE.Vector3;
  arriba: THREE.Vector3;
  centro: THREE.Vector3;
  pan: THREE.Vector2;
}

/**
 * Pose de cada vista rápida a distancia `d` del centro (el modelo está centrado
 * en el origen). Absoluta: no depende de cómo haya quedado la cámara.
 */
export function poseDeVista(vista: VistaRapida, d: number): PoseDeCamara {
  if (vista === "occlusal") {
    // Mirada cenital (desde +Y), con -Z arriba en pantalla.
    return { posicion: new THREE.Vector3(0, d, 0), arriba: new THREE.Vector3(0, 0, -1) };
  }
  if (vista === "front") return { posicion: new THREE.Vector3(0, 0, d), arriba: new THREE.Vector3(0, 1, 0) };
  return { posicion: new THREE.Vector3(d, 0, 0), arriba: new THREE.Vector3(0, 1, 0) };
}

/**
 * Distancia para encuadrar un modelo de diagonal `diagonal`: 1.3 diagonales
 * (la de siempre), y más en un lienzo más alto que ancho (celular), donde el
 * campo horizontal es el estrecho y la arcada salía cortada por los lados.
 */
export function distanciaDeEncuadre(diagonal: number, aspecto: number): number {
  return diagonal * 1.3 * Math.max(1, aspecto > 0 ? 1 / aspecto : 1);
}

/** Vector «derecha» de la cámara en el mundo (el que usa lookAt: up × z). */
export function derechaDe(camera: THREE.Camera, centro: THREE.Vector3): THREE.Vector3 {
  const z = camera.position.clone().sub(centro).normalize();
  return new THREE.Vector3().crossVectors(camera.up, z).normalize();
}

/** Ladeo (roll) respecto del eje del modelo, en radianes: 0 = derecho. */
export function ladeoDe(camera: THREE.Camera, centro: THREE.Vector3 = new THREE.Vector3()): number {
  return Math.asin(THREE.MathUtils.clamp(derechaDe(camera, centro).dot(EJE_MODELO), -1, 1));
}

const _q = new THREE.Quaternion();

/**
 * Cámara tocadiscos, sin DOM. Cada operación deja la cámara mirando a `centro`
 * y llama `alCambiar` (el visor pide un frame).
 */
export class ControlesTocadiscos {
  readonly camera: THREE.PerspectiveCamera;
  readonly centro = new THREE.Vector3();
  readonly pan = new THREE.Vector2();
  /** Medir: el arrastre no gira (los botones sí). */
  noRotate = false;
  minDistance = 0;
  maxDistance = Infinity;
  private inicio: EstadoCamara | null = null;
  private ancho = 0;
  private alto = 0;
  private readonly alCambiar: () => void;

  constructor(camera: THREE.PerspectiveCamera, alCambiar: () => void = () => {}) {
    this.camera = camera;
    this.alCambiar = alCambiar;
  }

  private ojo(): THREE.Vector3 {
    return this.camera.position.clone().sub(this.centro);
  }

  /** Coloca la cámara en centro + ojo con «arriba» ortogonal a la mirada. */
  private aplicar(ojo: THREE.Vector3, arriba: THREE.Vector3): void {
    const z = ojo.clone().normalize();
    const up = arriba.clone().addScaledVector(z, -arriba.dot(z));
    if (up.lengthSq() < 1e-12) return; // no debería pasar: «arriba» siempre se gira junto con el ojo.
    this.camera.up.copy(up.normalize());
    this.camera.position.copy(this.centro).add(ojo);
    this.camera.lookAt(this.centro);
    this.camera.updateMatrixWorld();
    this.alCambiar();
  }

  private rotar(eje: THREE.Vector3, rad: number): void {
    _q.setFromAxisAngle(eje, rad);
    this.aplicar(this.ojo().applyQuaternion(_q), this.camera.up.clone().applyQuaternion(_q));
  }

  /** +1 si el modelo está derecho, −1 si está volteado (se fija al empezar cada arrastre). */
  signoArriba(): 1 | -1 {
    return this.camera.up.dot(EJE_MODELO) < 0 ? -1 : 1;
  }

  /** rad > 0: el modelo gira hacia la derecha (como arrastrar a la derecha). Eje: el del modelo. */
  girarHorizontal(rad: number, signo: 1 | -1 = this.signoArriba()): void {
    this.rotar(EJE_MODELO as THREE.Vector3, -rad * signo);
  }

  /** rad > 0: el frente del modelo sube (como arrastrar hacia arriba). Eje: horizontal de la pantalla. */
  girarVertical(rad: number): void {
    this.rotar(derechaDe(this.camera, this.centro), rad);
  }

  /** rad > 0: el modelo se ladea en sentido horario en la pantalla. Único modo de cambiar el ladeo. */
  ladear(rad: number): void {
    const z = this.ojo().normalize();
    _q.setFromAxisAngle(z, rad);
    this.aplicar(this.ojo(), this.camera.up.clone().applyQuaternion(_q));
  }

  /** Arrastre de (dx, dy) píxeles: mismo arrastre = mismo ángulo, a cualquier zoom. */
  arrastrarPx(dx: number, dy: number, signo: 1 | -1 = this.signoArriba()): void {
    if (this.noRotate) return;
    if (dx) this.girarHorizontal(dx * ROT_RAD_POR_PX, signo);
    if (dy) this.girarVertical(-dy * ROT_RAD_POR_PX);
  }

  /** «Arriba» del modelo hacia arriba en pantalla, sin cambiar desde dónde se mira. */
  enderezar(): void {
    const z = this.ojo().normalize();
    let up = (EJE_MODELO as THREE.Vector3).clone().addScaledVector(z, -EJE_MODELO.dot(z));
    // Mirando justo a lo largo del eje (Oclusal): la «derecha» queda libre; se
    // toma la de la vista Oclusal (-Z arriba).
    if (up.lengthSq() < 1e-8) up = new THREE.Vector3(0, 0, -1).addScaledVector(z, z.z);
    this.aplicar(this.ojo(), up);
  }

  /** factor < 1 acerca, > 1 aleja; hacia el centro de giro. */
  zoom(factor: number): void {
    const ojo = this.ojo();
    const d = THREE.MathUtils.clamp(ojo.length() * factor, this.minDistance, this.maxDistance);
    if (!(d > 0) || !Number.isFinite(d)) return;
    this.aplicar(ojo.setLength(d), this.camera.up.clone());
  }

  /** Pan: desplaza la imagen (dx, dy) píxeles, 1:1, sin mover el centro de giro. */
  moverPx(dx: number, dy: number): void {
    this.pan.x += dx;
    this.pan.y += dy;
    this.aplicarPan();
    this.alCambiar();
  }

  /** Tamaño del lienzo en píxeles CSS (para el pan). Llamar tras cada resize. */
  medir(ancho: number, alto: number): void {
    this.ancho = ancho;
    this.alto = alto;
    this.aplicarPan();
  }

  private aplicarPan(): void {
    if (this.pan.x === 0 && this.pan.y === 0) {
      if (this.camera.view?.enabled) this.camera.clearViewOffset();
      return;
    }
    if (!this.ancho || !this.alto) return;
    this.camera.setViewOffset(this.ancho, this.alto, -this.pan.x, -this.pan.y, this.ancho, this.alto);
  }

  /** Pose absoluta (vistas rápidas, encuadre): centro en `centro`, sin pan. */
  ponerPose(pose: PoseDeCamara, centro: THREE.Vector3 = new THREE.Vector3()): void {
    this.centro.copy(centro);
    this.pan.set(0, 0);
    this.aplicarPan();
    this.aplicar(pose.posicion.clone(), pose.arriba.clone());
  }

  estado(): EstadoCamara {
    return {
      posicion: this.camera.position.clone(),
      arriba: this.camera.up.clone(),
      centro: this.centro.clone(),
      pan: this.pan.clone(),
    };
  }

  /** Recuerda la vista con que abrió el modelo (para «Inicio» y el doble clic). */
  guardarInicio(): void {
    this.inicio = this.estado();
  }

  /** Vuelve EXACTAMENTE a la vista y el zoom con que abrió. */
  irAInicio(): void {
    const e = this.inicio;
    if (!e) return;
    this.centro.copy(e.centro);
    this.pan.copy(e.pan);
    this.aplicarPan();
    this.camera.up.copy(e.arriba);
    this.camera.position.copy(e.posicion);
    this.camera.lookAt(this.centro);
    this.camera.updateMatrixWorld();
    this.alCambiar();
  }

  /** Un paso de botón: 15° de giro o ladeo, o un PASO_ZOOM. signo +1 = → ↑ ⟳ +. */
  paso(tipo: TipoGiro, signo: 1 | -1): void {
    if (tipo === "h") this.girarHorizontal(signo * PASO_BOTON_RAD);
    else if (tipo === "v") this.girarVertical(signo * PASO_BOTON_RAD);
    else if (tipo === "roll") this.ladear(signo * PASO_BOTON_RAD);
    else this.zoom(signo > 0 ? 1 / PASO_ZOOM : PASO_ZOOM);
  }

  /** Giro continuo durante `dt` segundos (botón o flecha mantenidos). */
  continuo(tipo: TipoGiro, signo: 1 | -1, dt: number): void {
    const rad = signo * VEL_CONTINUA_RAD_S * dt;
    if (tipo === "h") this.girarHorizontal(rad);
    else if (tipo === "v") this.girarVertical(rad);
    else if (tipo === "roll") this.ladear(rad);
    else this.zoom(Math.pow(2, -signo * dt)); // ×2 por segundo
  }
}

export interface GiroLibre {
  controles: ControlesTocadiscos;
  /** Pide un frame (escena cambiada fuera de la cámara) y arranca el bucle si estaba parado. */
  pedirFrame: () => void;
  /** Vuelve a medir el lienzo (tras un resize). */
  medir: () => void;
  /** Botón o flecha mantenidos: gira continuo hasta detenerContinuo(). */
  iniciarContinuo: (tipo: TipoGiro, signo: 1 | -1) => void;
  detenerContinuo: () => void;
  dispose: () => void;
}

/**
 * Punteros (ratón y táctil), rueda y bucle de render bajo demanda sobre `lienzo`.
 *  · botón izquierdo o un dedo: gira (nada si noRotate: Medir);
 *  · botón derecho, central o izquierdo con Mayús/Ctrl/⌘: pan;
 *  · dos dedos: pellizco (zoom) + pan con el punto medio;
 *  · rueda: zoom; doble clic o doble toque sin arrastre: opts.alDobleClic.
 * No escucha el teclado: las teclas las maneja el visor solo con el foco en él.
 */
export function crearGiroLibre(
  camera: THREE.PerspectiveCamera,
  lienzo: HTMLElement,
  opts: { dibujar: () => void; autoRotar?: () => boolean; alDobleClic?: (clientX: number, clientY: number) => void },
): GiroLibre {
  let raf = 0;
  let vivo = true;
  let pendiente = false;
  let ultimo = 0;
  let continuo: { tipo: TipoGiro; signo: 1 | -1 } | null = null;

  const animando = () => continuo !== null || !!opts.autoRotar?.();
  const bucle = (ahora: number) => {
    if (!vivo) {
      raf = 0;
      return;
    }
    const dt = Math.min(Math.max((ahora - ultimo) / 1000, 0), 0.1);
    ultimo = ahora;
    if (continuo) controles.continuo(continuo.tipo, continuo.signo, dt);
    if (opts.autoRotar?.()) controles.girarHorizontal(AUTO_ROTAR_RAD_S * dt);
    if (pendiente) {
      pendiente = false;
      opts.dibujar();
    }
    raf = animando() ? requestAnimationFrame(bucle) : 0;
  };
  const pedirFrame = () => {
    if (!vivo) return;
    pendiente = true;
    if (raf === 0) {
      ultimo = performance.now();
      raf = requestAnimationFrame(bucle);
    }
  };
  const controles = new ControlesTocadiscos(camera, pedirFrame);
  const medir = () => controles.medir(lienzo.clientWidth, lienzo.clientHeight);
  medir();

  // ---- Punteros ----
  const punteros = new Map<number, { x: number; y: number }>();
  let modo: "nada" | "girar" | "mover" | "dedos" = "nada";
  let signo: 1 | -1 = 1;
  let previo = { x: 0, y: 0 };
  let bajada = { x: 0, y: 0, movido: false };
  let dedos = { dist: 0, mx: 0, my: 0 };
  let ultimoClic = { x: 0, y: 0, t: -Infinity };

  const medirDedos = () => {
    const [a, b] = [...punteros.values()];
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  };
  const empezarUno = (x: number, y: number, deGiro: boolean) => {
    modo = deGiro ? (controles.noRotate ? "nada" : "girar") : "mover";
    signo = controles.signoArriba();
    previo = { x, y };
  };

  const alBajar = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button > 2) return;
    try {
      lienzo.setPointerCapture(e.pointerId);
    } catch {
      /* puntero sintético */
    }
    punteros.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (punteros.size === 1) {
      bajada = { x: e.clientX, y: e.clientY, movido: false };
      const pan = e.pointerType === "mouse" && (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey);
      empezarUno(e.clientX, e.clientY, !pan);
    } else if (punteros.size === 2) {
      modo = "dedos";
      bajada.movido = true; // un pellizco nunca es doble toque.
      dedos = medirDedos();
    }
  };
  const alMover = (e: PointerEvent) => {
    const p = punteros.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    if (modo === "dedos" && punteros.size >= 2) {
      const n = medirDedos();
      if (n.dist > 0 && dedos.dist > 0) controles.zoom(dedos.dist / n.dist);
      controles.moverPx(n.mx - dedos.mx, n.my - dedos.my);
      dedos = n;
      return;
    }
    if (punteros.size !== 1) return;
    if (Math.hypot(e.clientX - bajada.x, e.clientY - bajada.y) > CLIC_PX) bajada.movido = true;
    const dx = e.clientX - previo.x;
    const dy = e.clientY - previo.y;
    previo = { x: e.clientX, y: e.clientY };
    if (modo === "girar") controles.arrastrarPx(dx, dy, signo);
    else if (modo === "mover") controles.moverPx(dx, dy);
  };
  const alSoltar = (e: PointerEvent, cancelado = false) => {
    if (!punteros.has(e.pointerId)) return;
    punteros.delete(e.pointerId);
    try {
      lienzo.releasePointerCapture(e.pointerId);
    } catch {
      /* ya liberado */
    }
    if (punteros.size === 1) {
      // De dos dedos a uno: sigue girando con el que queda, sin salto.
      const [q] = [...punteros.values()];
      empezarUno(q.x, q.y, true);
      return;
    }
    if (punteros.size > 0) return;
    const eraClic = !cancelado && !bajada.movido && modo !== "mover" && (e.pointerType !== "mouse" || e.button === 0);
    modo = "nada";
    if (!eraClic) return;
    const t = performance.now();
    if (t - ultimoClic.t < DOBLE_CLIC_MS && Math.hypot(e.clientX - ultimoClic.x, e.clientY - ultimoClic.y) < DOBLE_CLIC_PX) {
      ultimoClic = { x: 0, y: 0, t: -Infinity };
      opts.alDobleClic?.(e.clientX, e.clientY);
    } else {
      ultimoClic = { x: e.clientX, y: e.clientY, t };
    }
  };
  const alSoltarNormal = (e: PointerEvent) => alSoltar(e);
  const alCancelar = (e: PointerEvent) => alSoltar(e, true);
  const alRueda = (e: WheelEvent) => {
    e.preventDefault();
    const px = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
    controles.zoom(Math.exp(THREE.MathUtils.clamp(px, -200, 200) * 0.0015));
  };
  const alMenu = (e: Event) => e.preventDefault();

  lienzo.style.touchAction = "none";
  lienzo.addEventListener("pointerdown", alBajar);
  lienzo.addEventListener("pointermove", alMover);
  lienzo.addEventListener("pointerup", alSoltarNormal);
  lienzo.addEventListener("pointercancel", alCancelar);
  lienzo.addEventListener("wheel", alRueda, { passive: false });
  lienzo.addEventListener("contextmenu", alMenu);

  return {
    controles,
    pedirFrame,
    medir,
    iniciarContinuo: (tipo, s) => {
      continuo = { tipo, signo: s };
      pedirFrame();
    },
    detenerContinuo: () => {
      continuo = null;
    },
    dispose: () => {
      vivo = false;
      continuo = null;
      cancelAnimationFrame(raf);
      raf = 0;
      lienzo.removeEventListener("pointerdown", alBajar);
      lienzo.removeEventListener("pointermove", alMover);
      lienzo.removeEventListener("pointerup", alSoltarNormal);
      lienzo.removeEventListener("pointercancel", alCancelar);
      lienzo.removeEventListener("wheel", alRueda);
      lienzo.removeEventListener("contextmenu", alMenu);
      lienzo.style.touchAction = "";
    },
  };
}
