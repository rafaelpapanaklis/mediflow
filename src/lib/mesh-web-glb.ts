// Lectura del GLB web-optimizado (`<original>.web.glb`) en el VISOR. Isomórfico
// (solo three): lo usan el visor en el navegador y las pruebas en node.
//
// EL FALLO QUE ARREGLA (White Smile, nov-2026): el GLB sale cuantizado
// (KHR_mesh_quantization): POSITION como int16 NORMALIZADO en [-1, 1] y la escala
// real (≈34 mm) + la traslación en la matriz del nodo. El visor horneaba esa
// matriz con `geometry.applyMatrix4(matrixWorld)`, pero three escribe el
// resultado DENTRO del mismo Int16Array normalizado: todo valor fuera de [-1, 1]
// se envuelve (desborde de int16) y la arcada se convertía en un cubo de 2×2×2
// lleno de triángulos cruzados — el «cuadro gris de picos y rayas». Pasaba con
// TODO GLB generado desde el 22-jun-2026 (STL, PLY y OBJ por igual). El GLB
// guardado estaba bien; el error era solo del visor, por eso los archivos ya
// subidos se arreglan sin volver a subirlos.
//
// Aquí cada atributo se pasa a Float32 SIN normalizar antes de aplicar la matriz.
//
// Versión del GLB (asset.extras.dalecontrolMesh.version):
//   1 (sin marca) → GLB de jun–nov 2026: geometría correcta pero SIN color por
//     vértice. Para PLY (iTero, Medit… traen color) el visor usa el original.
//   2 → conserva COLOR_0 y declara la caja del original, que el visor comprueba.

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { boxesAgree, type MeshFormat, type Vec3 } from "./mesh-parse";

export const WEB_GLB_VERSION = 2;
export const WEB_GLB_EXTRAS_KEY = "dalecontrolMesh";

export interface WebGlbMeta {
  /** 1 = GLB sin marca (anterior a esta versión). */
  version: number;
  sourceFormat?: MeshFormat;
  sourceBox?: { min: Vec3; max: Vec3 };
  sourceVertices?: number;
  sourceTriangles?: number;
  hasColor?: boolean;
}

function isVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));
}

/** Metadatos de un `asset` glTF (gltf.asset en GLTFLoader). Nunca lanza. */
export function readWebGlbMeta(asset: unknown): WebGlbMeta {
  const raw = (asset as any)?.extras?.[WEB_GLB_EXTRAS_KEY];
  if (!raw || typeof raw !== "object" || typeof raw.version !== "number") return { version: 1 };
  const meta: WebGlbMeta = { version: raw.version };
  if (raw.sourceFormat === "stl" || raw.sourceFormat === "ply" || raw.sourceFormat === "obj") meta.sourceFormat = raw.sourceFormat;
  if (raw.sourceBox && isVec3(raw.sourceBox.min) && isVec3(raw.sourceBox.max)) meta.sourceBox = { min: raw.sourceBox.min, max: raw.sourceBox.max };
  if (typeof raw.sourceVertices === "number") meta.sourceVertices = raw.sourceVertices;
  if (typeof raw.sourceTriangles === "number") meta.sourceTriangles = raw.sourceTriangles;
  if (typeof raw.hasColor === "boolean") meta.hasColor = raw.hasColor;
  return meta;
}

/**
 * Copia de la geometría con TODOS los atributos en Float32 sin normalizar y sin
 * intercalar (getX/getY/getZ ya des-normalizan y leen intercalados). Es lo que
 * permite aplicar después una matriz sin desbordar el tipo entero original.
 */
export function dequantizeGeometry(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry();
  for (const name of Object.keys(src.attributes)) {
    const a = src.attributes[name] as THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    const size = a.itemSize;
    const arr = new Float32Array(a.count * size);
    for (let i = 0; i < a.count; i++) {
      arr[i * size] = a.getX(i);
      if (size > 1) arr[i * size + 1] = a.getY(i);
      if (size > 2) arr[i * size + 2] = a.getZ(i);
      if (size > 3) arr[i * size + 3] = a.getW(i);
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  if (src.index) {
    const idx = src.index;
    const arr = new Uint32Array(idx.count);
    for (let i = 0; i < idx.count; i++) arr[i] = idx.getX(i);
    out.setIndex(new THREE.BufferAttribute(arr, 1));
  }
  return out;
}

/**
 * Todas las mallas de la escena del GLB en coordenadas de mundo (mm reales),
 * en una sola geometría Float32. null si no hay mallas o no se pueden fusionar.
 */
export function geometryFromGltfScene(scene: THREE.Object3D): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  scene.updateMatrixWorld(true);
  scene.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const g = dequantizeGeometry(mesh.geometry);
    g.applyMatrix4(mesh.matrixWorld);
    parts.push(g);
  });
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];
  const merged = mergeGeometries(parts, false);
  for (const g of parts) g.dispose();
  return merged;
}

export function geometryBox(g: THREE.BufferGeometry): { min: Vec3; max: Vec3 } | null {
  g.computeBoundingBox();
  const b = g.boundingBox;
  if (!b || b.isEmpty()) return null;
  return { min: b.min.toArray() as Vec3, max: b.max.toArray() as Vec3 };
}

/**
 * ¿Debe el visor usar este GLB web, o ir al original? Devuelve el motivo para
 * NO usarlo (para el log), o null si se puede usar.
 */
export function webGlbRejection(
  meta: WebGlbMeta,
  format: MeshFormat | null | undefined,
  geometry: THREE.BufferGeometry | null,
): string | null {
  if (!geometry) return "GLB sin mallas";
  const pos = geometry.getAttribute("position");
  if (!pos || pos.count === 0) return "GLB sin vértices";
  // v1 no guardaba el color por vértice: un PLY de escáner se vería gris en vez
  // de con sus colores. El original sí los tiene.
  if (meta.version < 2 && format === "ply") return "GLB v1 sin color para un PLY";
  const box = geometryBox(geometry);
  if (!box) return "GLB con caja vacía";
  for (const v of [...box.min, ...box.max]) if (!Number.isFinite(v)) return "GLB con coordenadas no finitas";
  if (meta.sourceBox && !boxesAgree(box, meta.sourceBox)) return "la caja del GLB no coincide con la del original";
  return null;
}
