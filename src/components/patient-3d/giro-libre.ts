/**
 * Cámara de GIRO LIBRE para los visores de mallas (escaneos intraorales).
 *
 * Antes: OrbitControls. Mantiene `camera.up` fijo y topa el ángulo polar en
 * (0, π): no se puede pasar por encima ni por debajo del modelo, así que una
 * arcada SUPERIOR no se podía voltear para verla desde atrás o desde arriba
 * (Rafael, 22-nov-2026, escaneo de Ma. Teresa: «no puedo mover los superiores
 * para atrás o arriba… se tiene que dejar mover para todos lados en ese mismo
 * punto»).
 *
 * Ahora: TrackballControls de three. Gira en cualquier dirección alrededor de
 * `controls.target` (= centro de la caja del modelo), sin topes, y arrastra
 * `camera.up` consigo. Se queda con lo que ya había:
 *   · zoom con rueda y con pellizco; pan con botón derecho y con dos dedos;
 *   · táctil: un dedo gira, dos dedos zoom + pan;
 *   · inercia suave (dynamicDampingFactor) y render SOLO cuando algo cambia;
 *   · auto-rotar (TrackballControls no lo trae: lo hace este módulo).
 *
 * TrackballControls no emite «change» al mover el puntero (lo hace en
 * update()), así que el bucle sigue vivo mientras haya un arrastre en curso
 * (eventos start/end), mientras la cámara se mueva (inercia) o con auto-rotar.
 *
 * Sin React: lo usan Model3DViewer (dental e Instituto) y el STLViewer3D de
 * ortodoncia, y las pruebas (test:visor-3d) lo ejercitan con three real.
 */
import * as THREE from "three";
import { TrackballControls } from "three/examples/jsm/controls/TrackballControls.js";

/** Velocidad de auto-rotar en rad/s (la de antes: OrbitControls.autoRotateSpeed 1.2 a 60 fps). */
export const AUTO_ROTAR_RAD_S = ((2 * Math.PI) / 60) * 1.2;

export type VistaRapida = "front" | "occlusal" | "lateral";

export interface PoseDeCamara {
  posicion: THREE.Vector3;
  arriba: THREE.Vector3;
}

/**
 * Pose de cada vista rápida a distancia `d` del centro (el modelo está centrado
 * en el origen). Absoluta: no depende de cómo haya quedado la cámara, así que
 * deja el modelo derecho aunque antes se haya volteado.
 */
export function poseDeVista(vista: VistaRapida, d: number): PoseDeCamara {
  if (vista === "occlusal") {
    // Mirada cenital (desde +Y), con -Z arriba en pantalla.
    return { posicion: new THREE.Vector3(0, d, 0), arriba: new THREE.Vector3(0, 0, -1) };
  }
  if (vista === "front") return { posicion: new THREE.Vector3(0, 0, d), arriba: new THREE.Vector3(0, 1, 0) };
  return { posicion: new THREE.Vector3(d, 0, 0), arriba: new THREE.Vector3(0, 1, 0) };
}

/** Configuración de los controles (separada para poder probarla sin DOM). */
export function configurarTrackball(controls: TrackballControls): void {
  controls.rotateSpeed = 3; // ~una vuelta por arrastre de lado a lado.
  controls.zoomSpeed = 1.2;
  controls.staticMoving = false; // inercia, como el damping de antes.
  controls.dynamicDampingFactor = 0.2;
  // Pan 1:1 (el punto bajo el cursor o los dedos los acompaña, como con
  // OrbitControls). TrackballControls, con inercia, mueve la cámara en cada
  // frame lo que FALTA y solo avanza el inicio un dynamicDampingFactor: el pan
  // total sale ×(1/factor). Además mide x en anchos e y en altos (no isótropo).
  // Se mide todo en altos del lienzo y panSpeed = alto visible / distancia × factor.
  const fov = (controls.object as THREE.PerspectiveCamera).fov ?? 45;
  controls.panSpeed = 2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2) * controls.dynamicDampingFactor;
  const enPantalla = new THREE.Vector2();
  (controls as unknown as { _getMouseOnScreen: (x: number, y: number) => THREE.Vector2 })._getMouseOnScreen = (
    pageX: number,
    pageY: number,
  ) => {
    const s = controls.screen;
    const alto = s.height || 1;
    return enPantalla.set((pageX - s.left) / alto, (pageY - s.top) / alto);
  };
  // Botones como OrbitControls: izquierdo gira, rueda/medio zoom, derecho pan.
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  // Sin atajos A/S/D globales: se escribirían notas con el visor abierto.
  controls.keys = ["", "", ""];
}

// Estado interno de TrackballControls (three 0.184) que guarda la inercia.
interface InerciaTrackball {
  _lastAngle: number;
  _movePrev: THREE.Vector2;
  _moveCurr: THREE.Vector2;
  _zoomStart: THREE.Vector2;
  _zoomEnd: THREE.Vector2;
  _panStart: THREE.Vector2;
  _panEnd: THREE.Vector2;
}

/**
 * Corta la inercia pendiente (giro, zoom y pan). `reset()` de three no lo hace:
 * sin esto, una vista rápida pulsada con el modelo aún girando se «seguía
 * moviendo» después de colocarse. Las pruebas comprueban estos campos contra
 * three real, así que un cambio de versión que los renombre se nota.
 */
export function detenerInercia(controls: TrackballControls): void {
  const c = controls as unknown as InerciaTrackball;
  c._lastAngle = 0;
  c._movePrev.copy(c._moveCurr);
  c._zoomStart.copy(c._zoomEnd);
  c._panStart.copy(c._panEnd);
}

/** Coloca la cámara mirando a `centro` con la pose dada, sin inercia residual. */
export function ponerCamara(
  controls: TrackballControls,
  camera: THREE.PerspectiveCamera,
  pose: PoseDeCamara,
  centro: THREE.Vector3 = new THREE.Vector3(0, 0, 0),
): void {
  detenerInercia(controls);
  controls.target.copy(centro);
  camera.up.copy(pose.arriba).normalize();
  camera.position.copy(centro).add(pose.posicion);
  camera.lookAt(centro);
  controls.update();
}

/** Auto-rotar: gira la cámara `angulo` rad alrededor de `centro`, sobre el eje vertical de pantalla. */
export function girarAlrededor(camera: THREE.Camera, centro: THREE.Vector3, angulo: number): void {
  const ojo = camera.position.clone().sub(centro);
  ojo.applyAxisAngle(camera.up.clone().normalize(), angulo);
  camera.position.copy(centro).add(ojo);
  camera.lookAt(centro);
}

export interface GiroLibre {
  controls: TrackballControls;
  /** Pide un frame (escena cambiada fuera de la cámara) y arranca el bucle si estaba parado. */
  pedirFrame: () => void;
  /** Vuelve a medir el lienzo (tras un resize). */
  medir: () => void;
  dispose: () => void;
}

/**
 * Crea los controles sobre `lienzo` y el bucle de render bajo demanda.
 * `dibujar` pinta la escena; `autoRotar` dice si hay que girar solo.
 */
export function crearGiroLibre(
  camera: THREE.PerspectiveCamera,
  lienzo: HTMLElement,
  opts: { dibujar: () => void; autoRotar?: () => boolean },
): GiroLibre {
  // Sin lienzo al construir, para registrar ANTES nuestro pointerdown: el
  // lienzo se vuelve a medir justo antes de que los controles lean el puntero
  // (el visor vive en un modal/pestaña que se mueve después de montarse).
  const controls = new TrackballControls(camera);
  configurarTrackball(controls);
  const alBajar = () => controls.handleResize();
  lienzo.addEventListener("pointerdown", alBajar);
  controls.connect(lienzo);
  controls.handleResize();

  let raf = 0;
  let vivo = true;
  let pendiente = false;
  let interactuando = false;
  let cambio = false;
  let ultimo = 0;
  const girando = () => !!opts.autoRotar?.();

  const bucle = (ahora: number) => {
    if (!vivo) {
      raf = 0;
      return;
    }
    const dt = Math.min(Math.max((ahora - ultimo) / 1000, 0), 0.1);
    ultimo = ahora;
    if (girando()) girarAlrededor(camera, controls.target, AUTO_ROTAR_RAD_S * dt);
    cambio = false;
    controls.update(); // emite «change» (→ cambio = true) si la cámara se movió.
    if (pendiente || cambio) {
      pendiente = false;
      opts.dibujar();
    }
    raf = cambio || interactuando || girando() ? requestAnimationFrame(bucle) : 0;
  };
  const pedirFrame = () => {
    if (!vivo) return;
    pendiente = true;
    if (raf === 0) {
      ultimo = performance.now();
      raf = requestAnimationFrame(bucle);
    }
  };
  const alCambiar = () => {
    cambio = true;
    pedirFrame();
  };
  const alEmpezar = () => {
    interactuando = true;
    pedirFrame();
  };
  const alTerminar = () => {
    interactuando = false;
    pedirFrame(); // deja correr la inercia.
  };
  controls.addEventListener("change", alCambiar);
  controls.addEventListener("start", alEmpezar);
  controls.addEventListener("end", alTerminar);

  return {
    controls,
    pedirFrame,
    medir: () => controls.handleResize(),
    dispose: () => {
      vivo = false;
      cancelAnimationFrame(raf);
      raf = 0;
      lienzo.removeEventListener("pointerdown", alBajar);
      controls.removeEventListener("change", alCambiar);
      controls.removeEventListener("start", alEmpezar);
      controls.removeEventListener("end", alTerminar);
      controls.dispose();
    },
  };
}
