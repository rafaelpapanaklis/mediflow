// Parseo ÚNICO de mallas intraorales (STL / PLY / OBJ) para el visor 3D, la
// miniatura y la conversión a GLB web del servidor. Isomórfico: solo depende de
// three (nada de DOM, nada de node:*), así que corre igual en el navegador y en
// el route handler.
//
// POR QUÉ NO BASTAN LOS LOADERS DE THREE
//  - STL: el STLLoader decide binario/ASCII por el tamaño EXACTO del archivo
//    (84 + 50·n). Un binario con bytes de relleno al final y una cabecera que
//    empieza con «solid» (muy común: muchos exportadores escriben «solid <nombre>»
//    en los 80 bytes) se lee como ASCII → malla vacía. Su ASCII, además, distingue
//    mayúsculas. Aquí el formato se decide por el CONTENIDO y se valida el tamaño.
//  - PLY: el PLYLoader acumula en arrays de JS (picos de memoria enormes con
//    escaneos de 50-150 MB), descarta en silencio los polígonos de más de 4
//    lados, divide entre 255 hasta los colores en float y, con un archivo
//    truncado, lanza un RangeError sin explicación. Una nube de puntos (PLY sin
//    caras) la devuelve como geometría sin índice, que el visor pintaba como
//    triángulos basura.
//  - Ninguno descarta vértices no usados ni coordenadas NaN/Infinity, que
//    descuadran el encuadre de la cámara.
//
// SALIDA: siempre una BufferGeometry INDEXADA, con `position` Float32 compacta
// (solo vértices referenciados por algún triángulo válido), `color` en espacio
// LINEAL si el archivo trae color por vértice (igual que el PLYLoader r184 y que
// COLOR_0 de glTF) y `normal` solo si el PLY las trae. Errores: MeshFileError con
// un código estable que la UI traduce a un mensaje claro.

import * as THREE from "three";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";

export type MeshFormat = "stl" | "ply" | "obj";

import { MeshFileError, isMeshFileError, type MeshProblem } from "./mesh-problem";
export { MeshFileError, isMeshFileError, type MeshProblem };

export type Vec3 = [number, number, number];

export interface ParsedMesh {
  /** Indexada, position Float32, color lineal opcional, normal opcional (PLY). */
  geometry: THREE.BufferGeometry;
  /** Formato REAL (por contenido), que puede no coincidir con la extensión. */
  format: MeshFormat;
  vertices: number;
  triangles: number;
  hasColor: boolean;
  hasFileNormals: boolean;
  box: { min: Vec3; max: Vec3 };
  /** Avisos no fatales (triángulos descartados, etc.). */
  notes: string[];
}

// ---------------------------------------------------------------------------
// Detección por contenido
// ---------------------------------------------------------------------------

function toBytes(input: ArrayBuffer | Uint8Array): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}

function latin1(bytes: Uint8Array, start: number, end: number): string {
  let s = "";
  const e = Math.min(end, bytes.length);
  for (let i = start; i < e; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

function looksLikeText(bytes: Uint8Array, n: number): boolean {
  const e = Math.min(n, bytes.length);
  for (let i = 0; i < e; i++) {
    const c = bytes[i];
    if (c === 0) return false;
    if (c < 9 || (c > 13 && c < 32)) return false;
  }
  return true;
}

function stlBinaryDeclared(bytes: Uint8Array): number | null {
  if (bytes.length < 84) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return dv.getUint32(80, true);
}

/**
 * Formato REAL del archivo por su contenido (no por la extensión). null si no
 * parece ninguna malla que sepamos leer.
 */
export function detectMeshFormat(input: ArrayBuffer | Uint8Array): MeshFormat | null {
  const bytes = toBytes(input);
  if (bytes.length === 0) return null;
  let head = latin1(bytes, 0, 4096);
  if (head.charCodeAt(0) === 0xef && head.charCodeAt(1) === 0xbb && head.charCodeAt(2) === 0xbf) head = head.slice(3);

  if (/^ply[ \t]*\r?\n/.test(head)) return "ply";

  // STL binario con el tamaño exacto: inequívoco aunque la cabecera diga «solid».
  const n = stlBinaryDeclared(bytes);
  if (n !== null && 84 + 50 * n === bytes.length && (n > 0 || !looksLikeText(bytes, 84))) return "stl";

  if (looksLikeText(bytes, 4096)) {
    const lower = head.toLowerCase();
    if (/^\s*solid\b/.test(lower) && /\b(facet|vertex|endsolid)\b/.test(lower)) return "stl";
    if (/^[ \t]*(v|vn|vt|f|o|g|s|mtllib|usemtl)[ \t]/m.test(head) || /^\s*#/.test(head)) return "obj";
    if (/^\s*solid\b/.test(lower)) return "stl"; // ASCII STL sin caras: se reportará vacío
  }

  // STL binario con relleno al final (algunos exportadores): el conteo cabe.
  if (n !== null && n > 0 && 84 + 50 * n <= bytes.length) return "stl";
  // STL binario truncado: lo marcamos como STL para dar «dañado», no «no soportado».
  if (n !== null && n > 0 && !looksLikeText(bytes, 4096)) return "stl";
  return null;
}

// ---------------------------------------------------------------------------
// Soldado de vértices (hash abierto sobre los bits de los float)
// ---------------------------------------------------------------------------

const _f = new Float32Array(1);
const _u = new Uint32Array(_f.buffer);
function bits(x: number): number {
  if (x === 0) return 0; // -0 y +0 son el mismo vértice
  _f[0] = x;
  return _u[0];
}

/** Une vértices con coordenadas IDÉNTICAS (como mergeVertices, pero O(n) y sin strings). */
class Welder {
  positions: Float32Array;
  count = 0;
  private table: Int32Array;
  private mask: number;

  constructor(expected: number) {
    const cap = Math.max(1024, expected | 0);
    this.positions = new Float32Array(cap * 3);
    let size = 1024;
    while (size < cap * 2) size <<= 1;
    this.table = new Int32Array(size).fill(-1);
    this.mask = size - 1;
  }

  private slot(bx: number, by: number, bz: number): number {
    let h = Math.imul(bx, 0x9e3779b1) ^ Math.imul(by, 0x85ebca77) ^ Math.imul(bz, 0xc2b2ae3d);
    h ^= h >>> 15;
    return h & this.mask;
  }

  private grow(): void {
    const size = (this.mask + 1) << 1;
    this.table = new Int32Array(size).fill(-1);
    this.mask = size - 1;
    const p = this.positions;
    for (let i = 0; i < this.count; i++) {
      let s = this.slot(bits(p[3 * i]), bits(p[3 * i + 1]), bits(p[3 * i + 2]));
      while (this.table[s] !== -1) s = (s + 1) & this.mask;
      this.table[s] = i;
    }
  }

  add(x: number, y: number, z: number): number {
    // Math.fround: comparamos el valor tal como quedará guardado en Float32.
    x = Math.fround(x);
    y = Math.fround(y);
    z = Math.fround(z);
    const bx = bits(x), by = bits(y), bz = bits(z);
    let s = this.slot(bx, by, bz);
    const p = this.positions;
    for (;;) {
      const i = this.table[s];
      if (i === -1) break;
      if (bits(p[3 * i]) === bx && bits(p[3 * i + 1]) === by && bits(p[3 * i + 2]) === bz) return i;
      s = (s + 1) & this.mask;
    }
    const id = this.count++;
    if (id * 3 + 3 > this.positions.length) {
      const np = new Float32Array(this.positions.length * 2);
      np.set(this.positions);
      this.positions = np;
    }
    this.positions[3 * id] = x;
    this.positions[3 * id + 1] = y;
    this.positions[3 * id + 2] = z;
    this.table[s] = id;
    if (this.count * 2 > this.mask + 1) this.grow();
    return id;
  }
}

// ---------------------------------------------------------------------------
// Malla cruda común y compactación final
// ---------------------------------------------------------------------------

interface RawMesh {
  positions: Float32Array; // nv*3
  vertexCount: number;
  index: Uint32Array; // nt*3 (puede referir vértices inválidos: se filtra)
  triangleCount: number;
  colors?: Float32Array | null; // nv*3 lineal
  normals?: Float32Array | null; // nv*3
  notes: string[];
}

function finalize(raw: RawMesh, format: MeshFormat): ParsedMesh {
  const { positions, vertexCount: nv, index, triangleCount: nt } = raw;
  const notes = raw.notes;
  const finite = new Uint8Array(nv);
  for (let i = 0; i < nv; i++) {
    const x = positions[3 * i], y = positions[3 * i + 1], z = positions[3 * i + 2];
    finite[i] = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? 1 : 0;
  }
  // Triángulos válidos: índices en rango y coordenadas finitas.
  const remap = new Int32Array(nv).fill(-1);
  let kept = 0;
  let dropped = 0;
  let used = 0;
  for (let t = 0; t < nt; t++) {
    const a = index[3 * t], b = index[3 * t + 1], c = index[3 * t + 2];
    if (a >= nv || b >= nv || c >= nv || !finite[a] || !finite[b] || !finite[c]) {
      dropped++;
      continue;
    }
    kept++;
    if (remap[a] === -1) remap[a] = used++;
    if (remap[b] === -1) remap[b] = used++;
    if (remap[c] === -1) remap[c] = used++;
  }
  if (kept === 0) {
    if (nt === 0) throw new MeshFileError(nv > 0 ? "point_cloud" : "empty", "la malla no tiene triángulos");
    throw new MeshFileError("damaged", `ningún triángulo válido (${dropped} descartados)`);
  }
  if (dropped > 0) notes.push(`${dropped} triángulos con índices o coordenadas inválidos descartados`);
  // Si se descartó una fracción grande, el archivo está dañado: mejor decirlo
  // que mostrar una arcada a medias como si estuviera completa.
  if (dropped > nt * 0.05) {
    throw new MeshFileError("damaged", `${dropped} de ${nt} triángulos inválidos`);
  }

  const outIndex = new Uint32Array(kept * 3);
  let k = 0;
  for (let t = 0; t < nt; t++) {
    const a = index[3 * t], b = index[3 * t + 1], c = index[3 * t + 2];
    if (a >= nv || b >= nv || c >= nv || !finite[a] || !finite[b] || !finite[c]) continue;
    outIndex[k++] = remap[a];
    outIndex[k++] = remap[b];
    outIndex[k++] = remap[c];
  }
  const outPos = new Float32Array(used * 3);
  const outCol = raw.colors ? new Float32Array(used * 3) : null;
  const outNor = raw.normals ? new Float32Array(used * 3) : null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nv; i++) {
    const j = remap[i];
    if (j === -1) continue;
    for (let d = 0; d < 3; d++) {
      const v = positions[3 * i + d];
      outPos[3 * j + d] = v;
      if (v < min[d]) min[d] = v;
      if (v > max[d]) max[d] = v;
      if (outCol) outCol[3 * j + d] = raw.colors![3 * i + d];
      if (outNor) outNor[3 * j + d] = raw.normals![3 * i + d];
    }
  }
  // Normales del archivo inútiles (cero o NaN en una fracción apreciable) → no
  // se usan y el visor las recalcula desde la superficie.
  let normalsOk = false;
  if (outNor) {
    let bad = 0;
    for (let i = 0; i < used; i++) {
      const x = outNor[3 * i], y = outNor[3 * i + 1], z = outNor[3 * i + 2];
      if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && x * x + y * y + z * z > 1e-6)) bad++;
    }
    normalsOk = bad <= used * 0.01;
    if (!normalsOk) notes.push("normales del archivo inválidas: se recalculan");
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(outPos, 3));
  if (outCol) geometry.setAttribute("color", new THREE.BufferAttribute(outCol, 3));
  if (outNor && normalsOk) geometry.setAttribute("normal", new THREE.BufferAttribute(outNor, 3));
  geometry.setIndex(new THREE.BufferAttribute(outIndex, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  return {
    geometry,
    format,
    vertices: used,
    triangles: kept,
    hasColor: !!outCol,
    hasFileNormals: normalsOk,
    box: { min, max },
    notes,
  };
}

// ---------------------------------------------------------------------------
// STL
// ---------------------------------------------------------------------------

function parseStlBinary(bytes: Uint8Array): RawMesh {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const declared = dv.getUint32(80, true);
  const available = Math.floor((bytes.length - 84) / 50);
  const notes: string[] = [];
  if (declared === 0) throw new MeshFileError("empty", "STL binario con 0 triángulos");
  if (declared > available) {
    throw new MeshFileError("damaged", `STL truncado: declara ${declared} triángulos y solo hay ${available}`);
  }
  if (84 + 50 * declared < bytes.length) notes.push(`STL con ${bytes.length - 84 - 50 * declared} bytes de relleno al final`);
  const welder = new Welder(Math.ceil(declared * 0.6));
  const index = new Uint32Array(declared * 3);
  for (let f = 0; f < declared; f++) {
    const off = 84 + 50 * f + 12;
    for (let k = 0; k < 3; k++) {
      const o = off + 12 * k;
      index[3 * f + k] = welder.add(dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true));
    }
  }
  return {
    positions: welder.positions,
    vertexCount: welder.count,
    index,
    triangleCount: declared,
    notes,
  };
}

function parseStlAscii(text: string): RawMesh {
  const re = /vertex\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)/gi;
  const welder = new Welder(1024);
  const idx: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    idx.push(welder.add(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3])));
  }
  const notes: string[] = [];
  const nt = Math.floor(idx.length / 3);
  if (idx.length % 3 !== 0) notes.push("STL ASCII con un triángulo incompleto al final");
  return {
    positions: welder.positions,
    vertexCount: welder.count,
    index: Uint32Array.from(idx.slice(0, nt * 3)),
    triangleCount: nt,
    notes,
  };
}

function parseStl(bytes: Uint8Array): RawMesh {
  const n = stlBinaryDeclared(bytes);
  if (n !== null && n > 0 && 84 + 50 * n === bytes.length) return parseStlBinary(bytes);
  if (looksLikeText(bytes, 4096)) {
    const text = new TextDecoder().decode(bytes);
    if (/^\s*(﻿)?\s*solid\b/i.test(text)) return parseStlAscii(text);
  }
  if (n !== null) return parseStlBinary(bytes);
  throw new MeshFileError("damaged", "STL demasiado corto");
}

// ---------------------------------------------------------------------------
// PLY
// ---------------------------------------------------------------------------

type PlyScalar = "int8" | "uint8" | "int16" | "uint16" | "int32" | "uint32" | "float32" | "float64";
const PLY_TYPES: Record<string, PlyScalar> = {
  char: "int8", int8: "int8",
  uchar: "uint8", uint8: "uint8",
  short: "int16", int16: "int16",
  ushort: "uint16", uint16: "uint16",
  int: "int32", int32: "int32",
  uint: "uint32", uint32: "uint32",
  float: "float32", float32: "float32",
  double: "float64", float64: "float64",
};
const PLY_SIZE: Record<PlyScalar, number> = {
  int8: 1, uint8: 1, int16: 2, uint16: 2, int32: 4, uint32: 4, float32: 4, float64: 8,
};

interface PlyProp {
  name: string;
  type: PlyScalar; // tipo del valor (o de los ítems si es lista)
  countType?: PlyScalar; // solo listas
}
interface PlyElement {
  name: string;
  count: number;
  props: PlyProp[];
}
interface PlyHeader {
  format: "ascii" | "binary_little_endian" | "binary_big_endian";
  elements: PlyElement[];
  bodyStart: number;
}

function plyType(t: string | undefined): PlyScalar {
  const r = t ? PLY_TYPES[t] : undefined;
  if (!r) throw new MeshFileError("unsupported", `PLY con un tipo de propiedad desconocido: ${t}`);
  return r;
}

function parsePlyHeader(bytes: Uint8Array): PlyHeader {
  // La cabecera es ASCII y termina en «end_header» + salto de línea.
  const limit = Math.min(bytes.length, 1 << 16);
  const text = latin1(bytes, 0, limit);
  const m = /end_header[ \t]*(\r\n|\n|\r)/.exec(text);
  if (!m) throw new MeshFileError("damaged", "PLY sin end_header");
  const bodyStart = m.index + m[0].length;
  const lines = text.slice(0, m.index).split(/\r\n|\n|\r/);
  let format: PlyHeader["format"] | null = null;
  const elements: PlyElement[] = [];
  let cur: PlyElement | null = null;
  for (const raw of lines) {
    const parts = raw.trim().split(/\s+/);
    switch (parts[0]) {
      case "format":
        if (parts[1] === "ascii" || parts[1] === "binary_little_endian" || parts[1] === "binary_big_endian") {
          format = parts[1];
        } else throw new MeshFileError("unsupported", `PLY con formato desconocido: ${parts[1]}`);
        break;
      case "element": {
        const count = Number(parts[2]);
        if (!Number.isInteger(count) || count < 0) throw new MeshFileError("damaged", `PLY con conteo inválido: ${raw}`);
        cur = { name: parts[1], count, props: [] };
        elements.push(cur);
        break;
      }
      case "property":
        if (!cur) throw new MeshFileError("damaged", "PLY con propiedad fuera de un elemento");
        if (parts[1] === "list") {
          cur.props.push({ name: parts[4], countType: plyType(parts[2]), type: plyType(parts[3]) });
        } else {
          cur.props.push({ name: parts[2], type: plyType(parts[1]) });
        }
        break;
      default:
        break; // ply, comment, obj_info, líneas vacías
    }
  }
  if (!format) throw new MeshFileError("damaged", "PLY sin línea format");
  return { format, elements, bodyStart };
}

const SRGB_LUT = (() => {
  const t = new Float32Array(256);
  for (let i = 0; i < 256; i++) t[i] = srgbToLinear(i / 255);
  return t;
})();
function srgbToLinear(c: number): number {
  c = c < 0 ? 0 : c > 1 ? 1 : c;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function colorScale(t: PlyScalar): number {
  switch (t) {
    case "uint8": case "int8": return 255;
    case "uint16": case "int16": return 65535;
    case "uint32": case "int32": return 4294967295;
    default: return 1; // float: ya viene en 0..1
  }
}

const PLY_NAMES = {
  x: ["x"], y: ["y"], z: ["z"],
  nx: ["nx", "normal_x"], ny: ["ny", "normal_y"], nz: ["nz", "normal_z"],
  r: ["red", "diffuse_red", "r"], g: ["green", "diffuse_green", "g"], b: ["blue", "diffuse_blue", "b"],
};
function findProp(props: PlyProp[], names: string[]): number {
  for (const n of names) {
    const i = props.findIndex((p) => p.name === n && !p.countType);
    if (i >= 0) return i;
  }
  return -1;
}

/** Lector secuencial de valores (binario LE/BE o tokens ASCII) con control de límites. */
interface PlyReader {
  read(t: PlyScalar): number;
  pos(): number;
}

function binaryReader(bytes: Uint8Array, start: number, little: boolean): PlyReader & { skip(n: number): void } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = start;
  const len = bytes.length;
  return {
    pos: () => o,
    skip(n: number) {
      o += n;
      if (o > len) throw new MeshFileError("damaged", "PLY truncado");
    },
    read(t: PlyScalar): number {
      const s = PLY_SIZE[t];
      if (o + s > len) throw new MeshFileError("damaged", "PLY truncado");
      let v: number;
      switch (t) {
        case "int8": v = dv.getInt8(o); break;
        case "uint8": v = dv.getUint8(o); break;
        case "int16": v = dv.getInt16(o, little); break;
        case "uint16": v = dv.getUint16(o, little); break;
        case "int32": v = dv.getInt32(o, little); break;
        case "uint32": v = dv.getUint32(o, little); break;
        case "float32": v = dv.getFloat32(o, little); break;
        default: v = dv.getFloat64(o, little); break;
      }
      o += s;
      return v;
    },
  };
}

function asciiReader(bytes: Uint8Array, start: number): PlyReader {
  let o = start;
  const len = bytes.length;
  return {
    pos: () => o,
    read(): number {
      while (o < len && bytes[o] <= 32) o++;
      if (o >= len) throw new MeshFileError("damaged", "PLY ASCII truncado");
      const s = o;
      while (o < len && bytes[o] > 32) o++;
      const v = Number(latin1(bytes, s, o));
      return v;
    },
  };
}

function parsePly(bytes: Uint8Array): RawMesh {
  const h = parsePlyHeader(bytes);
  const little = h.format === "binary_little_endian";
  const reader = h.format === "ascii" ? asciiReader(bytes, h.bodyStart) : binaryReader(bytes, h.bodyStart, little);
  const notes: string[] = [];

  let positions: Float32Array | null = null;
  let colors: Float32Array | null = null;
  let normals: Float32Array | null = null;
  let nv = 0;
  let index: Uint32Array = new Uint32Array(0);
  let nt = 0;
  let faceSeen = false;
  let bigPolys = 0;

  for (const el of h.elements) {
    if (el.name === "vertex") {
      nv = el.count;
      const ix = findProp(el.props, PLY_NAMES.x), iy = findProp(el.props, PLY_NAMES.y), iz = findProp(el.props, PLY_NAMES.z);
      if (ix < 0 || iy < 0 || iz < 0) throw new MeshFileError("unsupported", "PLY sin coordenadas x/y/z");
      const inx = findProp(el.props, PLY_NAMES.nx), iny = findProp(el.props, PLY_NAMES.ny), inz = findProp(el.props, PLY_NAMES.nz);
      const ir = findProp(el.props, PLY_NAMES.r), ig = findProp(el.props, PLY_NAMES.g), ib = findProp(el.props, PLY_NAMES.b);
      const hasN = inx >= 0 && iny >= 0 && inz >= 0;
      const hasC = ir >= 0 && ig >= 0 && ib >= 0;
      positions = new Float32Array(nv * 3);
      if (hasN) normals = new Float32Array(nv * 3);
      if (hasC) colors = new Float32Array(nv * 3);
      const cScale = hasC ? [colorScale(el.props[ir].type), colorScale(el.props[ig].type), colorScale(el.props[ib].type)] : [1, 1, 1];
      const cByte = hasC && cScale.every((s) => s === 255);
      const vals = new Float64Array(el.props.length);
      const fixed = el.props.every((p) => !p.countType) && h.format !== "ascii";
      if (fixed) {
        // Comprobación previa de tamaño: un PLY truncado en los vértices se
        // detecta sin leer nada.
        const stride = el.props.reduce((s, p) => s + PLY_SIZE[p.type], 0);
        if (reader.pos() + stride * nv > bytes.length) throw new MeshFileError("damaged", "PLY truncado en los vértices");
      }
      for (let i = 0; i < nv; i++) {
        for (let p = 0; p < el.props.length; p++) {
          const pr = el.props[p];
          if (pr.countType) {
            const n = reader.read(pr.countType);
            for (let k = 0; k < n; k++) reader.read(pr.type);
            vals[p] = 0;
          } else vals[p] = reader.read(pr.type);
        }
        positions[3 * i] = vals[ix];
        positions[3 * i + 1] = vals[iy];
        positions[3 * i + 2] = vals[iz];
        if (normals) {
          normals[3 * i] = vals[inx];
          normals[3 * i + 1] = vals[iny];
          normals[3 * i + 2] = vals[inz];
        }
        if (colors) {
          if (cByte) {
            colors[3 * i] = SRGB_LUT[vals[ir] & 255];
            colors[3 * i + 1] = SRGB_LUT[vals[ig] & 255];
            colors[3 * i + 2] = SRGB_LUT[vals[ib] & 255];
          } else {
            colors[3 * i] = srgbToLinear(vals[ir] / cScale[0]);
            colors[3 * i + 1] = srgbToLinear(vals[ig] / cScale[1]);
            colors[3 * i + 2] = srgbToLinear(vals[ib] / cScale[2]);
          }
        }
      }
    } else if (el.name === "face") {
      faceSeen = true;
      const li = el.props.findIndex((p) => !!p.countType && (p.name === "vertex_indices" || p.name === "vertex_index"));
      if (li < 0) throw new MeshFileError("unsupported", "PLY con caras sin vertex_indices");
      // La mayoría son triángulos: reservamos 3 por cara y crecemos si hay polígonos.
      let buf = new Uint32Array(Math.max(3, el.count * 3));
      let n3 = 0;
      const poly: number[] = [];
      for (let f = 0; f < el.count; f++) {
        poly.length = 0;
        for (let p = 0; p < el.props.length; p++) {
          const pr = el.props[p];
          if (pr.countType) {
            const n = reader.read(pr.countType);
            if (p === li) {
              for (let k = 0; k < n; k++) poly.push(reader.read(pr.type));
            } else {
              for (let k = 0; k < n; k++) reader.read(pr.type);
            }
          } else {
            reader.read(pr.type); // propiedades extra de cara (iTero: int object)
          }
        }
        if (poly.length < 3) continue;
        if (poly.length > 4) bigPolys++;
        // Abanico: triángulo, cuadrilátero o polígono convexo.
        const tris = poly.length - 2;
        if (n3 + tris * 3 > buf.length) {
          const nb = new Uint32Array(Math.max(buf.length * 2, n3 + tris * 3));
          nb.set(buf);
          buf = nb;
        }
        for (let k = 1; k <= tris; k++) {
          // Índices negativos (int con signo corrupto) → fuera de rango vía >>> 0.
          buf[n3++] = poly[0] >>> 0;
          buf[n3++] = poly[k] >>> 0;
          buf[n3++] = poly[k + 1] >>> 0;
        }
      }
      index = buf;
      nt = n3 / 3;
    } else {
      // Elementos que no usamos (edge, material, camera…): se recorren para
      // llegar a los que sí, porque en binario no hay forma de saltarlos sin leer.
      for (let i = 0; i < el.count; i++) {
        for (const pr of el.props) {
          if (pr.countType) {
            const n = reader.read(pr.countType);
            for (let k = 0; k < n; k++) reader.read(pr.type);
          } else reader.read(pr.type);
        }
      }
    }
  }
  if (!positions || nv === 0) throw new MeshFileError("empty", "PLY sin vértices");
  if (!faceSeen || nt === 0) throw new MeshFileError("point_cloud", "PLY sin caras (nube de puntos)");
  if (bigPolys > 0) notes.push(`${bigPolys} polígonos de más de 4 lados triangulados en abanico`);
  return { positions, vertexCount: nv, index, triangleCount: nt, colors, normals, notes };
}

// ---------------------------------------------------------------------------
// OBJ (texto): OBJLoader de three + fusión de grupos en una sola malla
// ---------------------------------------------------------------------------

function parseObj(bytes: Uint8Array): RawMesh {
  const text = new TextDecoder().decode(bytes);
  const group = new OBJLoader().parse(text);
  group.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  let pointsOrLines = 0;
  group.traverse((o) => {
    const anyO = o as any;
    if (anyO.isMesh && anyO.geometry) meshes.push(o as THREE.Mesh);
    else if (anyO.isPoints || anyO.isLine) pointsOrLines++;
  });
  if (meshes.length === 0) {
    throw new MeshFileError(pointsOrLines > 0 ? "point_cloud" : "empty", "OBJ sin caras");
  }
  const allColor = meshes.every((m) => m.geometry.hasAttribute("color"));
  let total = 0;
  for (const m of meshes) {
    const g = m.geometry;
    total += g.index ? g.index.count : g.getAttribute("position").count;
  }
  const welder = new Welder(Math.ceil(total / 2));
  const index = new Uint32Array(total - (total % 3));
  // Color por vértice soldado: guardamos el del primer vértice que llegue a cada posición.
  let colors: Float32Array | null = allColor ? new Float32Array(Math.ceil(total / 2) * 3) : null;
  const v = new THREE.Vector3();
  let k = 0;
  for (const m of meshes) {
    const g = m.geometry;
    const pos = g.getAttribute("position");
    const col = allColor ? g.getAttribute("color") : null;
    const n = g.index ? g.index.count : pos.count;
    const usable = n - (n % 3);
    for (let i = 0; i < usable && k < index.length; i++) {
      const vi = g.index ? g.index.getX(i) : i;
      v.fromBufferAttribute(pos as THREE.BufferAttribute, vi).applyMatrix4(m.matrixWorld);
      const id = welder.add(v.x, v.y, v.z);
      index[k++] = id;
      if (colors && col) {
        if (id * 3 + 3 > colors.length) {
          const nc = new Float32Array(Math.max(colors.length * 2, id * 3 + 3));
          nc.set(colors);
          colors = nc;
        }
        if (id === welder.count - 1) {
          colors[3 * id] = col.getX(vi);
          colors[3 * id + 1] = col.getY(vi);
          colors[3 * id + 2] = col.getZ(vi);
        }
      }
    }
  }
  return {
    positions: welder.positions,
    vertexCount: welder.count,
    index: index.subarray(0, k),
    triangleCount: Math.floor(k / 3),
    colors,
    notes: meshes.length > 1 ? [`OBJ con ${meshes.length} grupos fusionados`] : [],
  };
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

/**
 * Parsea una malla. `declared` es lo que dice la extensión; si el contenido es
 * de otro formato que sabemos leer (un PLY renombrado a .stl), se usa el real.
 * Lanza MeshFileError con un código estable si no se puede mostrar.
 */
export function parseMesh(input: ArrayBuffer | Uint8Array, declared?: MeshFormat | null): ParsedMesh {
  const bytes = toBytes(input);
  if (bytes.length === 0) throw new MeshFileError("empty", "archivo de 0 bytes");
  const detected = detectMeshFormat(bytes);
  const format = detected ?? null;
  if (!format) {
    throw new MeshFileError(
      "unsupported",
      `el contenido no es STL, PLY ni OBJ${declared ? ` (extensión .${declared})` : ""}`,
    );
  }
  let raw: RawMesh;
  try {
    raw = format === "ply" ? parsePly(bytes) : format === "stl" ? parseStl(bytes) : parseObj(bytes);
  } catch (e) {
    if (isMeshFileError(e)) throw e;
    // Cualquier otra excepción de un loader = archivo que no cuadra.
    throw new MeshFileError("damaged", `no se pudo leer el ${format}: ${(e as Error)?.message ?? e}`);
  }
  if (declared && declared !== format) raw.notes.push(`extensión .${declared} pero el contenido es ${format.toUpperCase()}`);
  return finalize(raw, format);
}

/** Diagonal de una caja (mm). */
export function boxDiagonal(box: { min: Vec3; max: Vec3 }): number {
  const dx = box.max[0] - box.min[0], dy = box.max[1] - box.min[1], dz = box.max[2] - box.min[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * ¿Dos cajas describen el mismo objeto? Tolerancia relativa a la diagonal: la
 * decimación del GLB web puede recortar un poco los extremos, pero un error de
 * escala o de traslación (lo que rompió el visor) se sale por mucho.
 */
export function boxesAgree(a: { min: Vec3; max: Vec3 }, b: { min: Vec3; max: Vec3 }, rel = 0.02): boolean {
  const diag = Math.max(boxDiagonal(a), boxDiagonal(b));
  if (!Number.isFinite(diag) || diag <= 0) return false;
  const tol = diag * rel;
  for (let d = 0; d < 3; d++) {
    if (Math.abs(a.min[d] - b.min[d]) > tol) return false;
    if (Math.abs(a.max[d] - b.max[d]) > tol) return false;
  }
  return true;
}
