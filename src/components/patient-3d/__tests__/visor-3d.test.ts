/**
 * Visor 3D de escaneos intraorales: parseo (src/lib/mesh-parse.ts), GLB web
 * (src/lib/mesh-to-glb.ts) y su lectura en el visor (src/lib/mesh-web-glb.ts).
 *
 * Origen: White Smile Qro (nov-2026) — «al subir un .stl o .ply al modelo 3D no
 * se ve correctamente». Causa: el visor horneaba la matriz del nodo del GLB
 * cuantizado DENTRO del Int16Array normalizado (desborde) → cubo de 2×2×2 de
 * picos y rayas. Pasaba con todo GLB generado desde el 22-jun-2026.
 *
 * Todo con mallas SINTÉTICAS (mesh-synth.ts) con la misma estructura que los
 * archivos reales (cabecera iTero leída de producción, 4 KB).
 *
 *   npm run test:visor-3d
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { NodeIO } from "@gltf-transform/core";
import { KHRMeshQuantization, EXTMeshoptCompression } from "@gltf-transform/extensions";
import { MeshoptDecoder as MeshoptDecoderNode } from "meshoptimizer";

import { parseMesh, detectMeshFormat, boxesAgree, isMeshFileError, type ParsedMesh, type Vec3 } from "../../../lib/mesh-parse";
import { convertMeshToWebGlb } from "../../../lib/mesh-to-glb";
import {
  readWebGlbMeta,
  geometryFromGltfScene,
  webGlbRejection,
  geometryBox,
  WEB_GLB_EXTRAS_KEY,
} from "../../../lib/mesh-web-glb";
import { validateModel3D } from "../../../lib/validate-upload";
import { extOfName, safeStudyFileName, studyStoragePath } from "../../../lib/uploads/patient-study-upload";
import { isDicomEntryName, decodeSlice, decodeSliceAsync } from "../dicom-decode-core";
import {
  archGrid,
  concatMeshes,
  meshBox,
  writePly,
  iteroPly,
  stlBinary,
  stlAscii,
  objGroups,
  type SynthMesh,
  type PlyType,
  type PlyProp,
} from "./mesh-synth";

// ---------------------------------------------------------------------------
// utilidades
// ---------------------------------------------------------------------------

const EPS = 1e-4;

function assertBox(actual: { min: Vec3; max: Vec3 }, expected: { min: Vec3; max: Vec3 }, tol = EPS, msg = "") {
  for (let d = 0; d < 3; d++) {
    assert.ok(Math.abs(actual.min[d] - expected.min[d]) <= tol, `${msg} min[${d}] ${actual.min[d]} vs ${expected.min[d]}`);
    assert.ok(Math.abs(actual.max[d] - expected.max[d]) <= tol, `${msg} max[${d}] ${actual.max[d]} vs ${expected.max[d]}`);
  }
}

function assertParsed(p: ParsedMesh, m: SynthMesh, msg: string) {
  assert.equal(p.vertices, m.pos.length / 3, `${msg}: vértices`);
  assert.equal(p.triangles, m.idx.length / 3, `${msg}: triángulos`);
  assertBox(p.box, meshBox(m), EPS, msg);
  const pos = p.geometry.getAttribute("position");
  assert.ok(pos.array instanceof Float32Array, `${msg}: position Float32`);
  assert.ok(p.geometry.index, `${msg}: indexada`);
}

/** Carga un GLB con el MISMO GLTFLoader + MeshoptDecoder que el navegador. */
async function loadGlbLikeViewer(glb: Uint8Array): Promise<{ scene: THREE.Group; asset: unknown }> {
  const ab = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer;
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  return new Promise((res, rej) => loader.parse(ab, "", (g: any) => res({ scene: g.scene, asset: g.asset }), rej));
}

/** Rejilla espacial para «¿hay un vértice original cerca de este punto?». */
function nearIndex(pos: Float32Array, cell = 0.5) {
  const map = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let i = 0; i < pos.length; i += 3) {
    const k = key(pos[i], pos[i + 1], pos[i + 2]);
    let l = map.get(k);
    if (!l) map.set(k, (l = []));
    l.push(i);
  }
  return (x: number, y: number, z: number): number => {
    let best = Infinity;
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      for (const i of map.get(`${cx + a},${cy + b},${cz + c}`) ?? []) {
        const d = Math.hypot(pos[i] - x, pos[i + 1] - y, pos[i + 2] - z);
        if (d < best) best = d;
      }
    }
    return best;
  };
}

/**
 * El GLB web, leído EXACTAMENTE como el visor, tiene la misma forma y escala
 * que el original: misma caja y cada punto muestreado cae sobre un vértice
 * original (meshopt colapsa aristas sobre vértices existentes; el error es solo
 * el de cuantización, micras).
 */
async function assertGlbMatches(glb: Uint8Array, source: ParsedMesh, msg: string) {
  const { scene, asset } = await loadGlbLikeViewer(glb);
  const meta = readWebGlbMeta(asset);
  assert.equal(meta.version, 2, `${msg}: versión del GLB`);
  const g = geometryFromGltfScene(scene);
  assert.ok(g, `${msg}: el GLB tiene malla`);
  assert.equal(webGlbRejection(meta, source.format, g), null, `${msg}: el visor acepta el GLB`);
  assertBox(geometryBox(g!)!, source.box, 0.02, `${msg} caja GLB`);
  const near = nearIndex(source.geometry.getAttribute("position").array as Float32Array);
  const pos = g!.getAttribute("position");
  const step = Math.max(1, Math.floor(pos.count / 300));
  let worst = 0;
  for (let i = 0; i < pos.count; i += step) worst = Math.max(worst, near(pos.getX(i), pos.getY(i), pos.getZ(i)));
  assert.ok(worst < 0.02, `${msg}: punto del GLB a ${worst.toFixed(4)} mm del original`);
  assert.equal(g!.hasAttribute("color"), source.hasColor, `${msg}: color por vértice conservado`);
  return { g: g!, meta };
}

// ---------------------------------------------------------------------------
// 1. El caso de White Smile: PLY de iTero
// ---------------------------------------------------------------------------

// >65 535 vértices (índices de 32 bits) y >50 000 triángulos (se decima).
const ARCH = archGrid(400, 120);

test("iTero: el PLY con `int object` antes de la lista se parsea completo", () => {
  const p = parseMesh(iteroPly(ARCH), "ply");
  assertParsed(p, ARCH, "iTero");
  assert.equal(p.format, "ply");
  assert.ok(p.hasColor, "trae color por vértice");
  assert.ok(p.hasFileNormals, "trae normales");
  // Color lineal (sRGB 236 → ~0.84 lineal), igual que el PLYLoader r184.
  const c = p.geometry.getAttribute("color");
  assert.ok(Math.abs(c.getX(1) - new THREE.Color().setRGB(236 / 255, 0, 0, THREE.SRGBColorSpace).r) < 1e-4);
});

test("iTero: causa raíz — hornear la matriz sobre el GLB cuantizado lo mete en el cubo [-1,1]", async () => {
  const glb = await convertMeshToWebGlb(iteroPly(ARCH), "ply");
  const { scene } = await loadGlbLikeViewer(glb);
  scene.updateMatrixWorld(true);
  let mesh: THREE.Mesh | null = null;
  scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) mesh = o as THREE.Mesh; });
  assert.ok(mesh);
  const m = mesh as unknown as THREE.Mesh;
  const pos = m.geometry.getAttribute("position") as THREE.BufferAttribute;
  assert.ok(pos.normalized, "POSITION viene normalizado (KHR_mesh_quantization)");
  assert.ok(!(pos.array instanceof Float32Array), "POSITION viene en enteros");
  // Lo que hacía el visor antes: clone() + applyMatrix4 sobre los enteros.
  const old = m.geometry.clone();
  old.applyMatrix4(m.matrixWorld);
  old.computeBoundingBox();
  const ob = old.boundingBox!;
  assert.ok(ob.max.x <= 1.0001 && ob.min.x >= -1.0001, "el visor viejo encerraba la arcada en [-1,1]");
  // Lo que hace ahora.
  const g = geometryFromGltfScene(scene)!;
  const box = geometryBox(g)!;
  assert.ok(box.max[0] - box.min[0] > 50, `ancho de arcada real en mm (${box.max[0] - box.min[0]})`);
});

test("iTero: el GLB web v2 tiene la misma forma, escala y color que el original", async () => {
  const ply = iteroPly(ARCH);
  const src = parseMesh(ply, "ply");
  const glb = await convertMeshToWebGlb(ply, "ply");
  const { meta } = await assertGlbMatches(glb, src, "iTero GLB");
  assert.equal(meta.sourceFormat, "ply");
  assert.equal(meta.sourceTriangles, ARCH.idx.length / 3);
  assert.ok(meta.hasColor);
});

test("GLB ya subidos (v1, sin marca): se usan des-cuantizados, salvo los de PLY (sin color) → original", async () => {
  const ply = iteroPly(ARCH);
  const glb = await convertMeshToWebGlb(ply, "ply");
  // Simula un GLB de jun–nov 2026: sin asset.extras y sin COLOR_0.
  const io = new NodeIO()
    .registerExtensions([KHRMeshQuantization, EXTMeshoptCompression])
    .registerDependencies({ "meshopt.decoder": MeshoptDecoderNode });
  await MeshoptDecoderNode.ready;
  const doc = await io.readBinary(glb);
  const asset = doc.getRoot().getAsset();
  delete (asset as any).extras;
  for (const prim of doc.getRoot().listMeshes()[0].listPrimitives()) prim.setAttribute("COLOR_0", null);
  // Sin codificador meshopt a mano: escribimos sin compresión pero conservando la cuantización.
  doc.createExtension(EXTMeshoptCompression).dispose();
  const v1 = await new NodeIO().registerExtensions([KHRMeshQuantization]).writeBinary(doc);

  const { scene, asset: a1 } = await loadGlbLikeViewer(v1);
  const meta = readWebGlbMeta(a1);
  assert.equal(meta.version, 1);
  const g = geometryFromGltfScene(scene);
  assertBox(geometryBox(g!)!, parseMesh(ply, "ply").box, 0.02, "v1 des-cuantizado");
  assert.match(String(webGlbRejection(meta, "ply", g)), /v1/);
  assert.equal(webGlbRejection(meta, "stl", g), null, "un v1 de STL sí se usa");
  assert.equal(webGlbRejection(meta, "obj", g), null, "un v1 de OBJ sí se usa");
});

test("el visor descarta un GLB cuya caja no coincide con la del original", () => {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1, 1]), 3));
  const meta = readWebGlbMeta({ extras: { [WEB_GLB_EXTRAS_KEY]: { version: 2, sourceBox: { min: [-30, -6, 5], max: [30, 26, 9] } } } });
  assert.match(String(webGlbRejection(meta, "stl", g)), /caja/);
  assert.equal(webGlbRejection(readWebGlbMeta(null), "stl", null), "GLB sin mallas");
});

// ---------------------------------------------------------------------------
// 2. Barrido PLY
// ---------------------------------------------------------------------------

const SMALL = archGrid(60, 20); // 1 200 vértices, 2 242 triángulos

function plyVariant(opts: {
  format: "ascii" | "binary_little_endian" | "binary_big_endian";
  color: boolean;
  normals: boolean;
  extraVertex: boolean;
  extraFace: "none" | "before" | "after";
  countType: PlyType;
  indexType: PlyType;
  posType?: PlyType;
}): Uint8Array {
  const m = SMALL;
  const vp: PlyProp[] = [];
  const pt = opts.posType ?? "float";
  vp.push({ name: "x", type: pt, get: (i) => m.pos[3 * i] }, { name: "y", type: pt, get: (i) => m.pos[3 * i + 1] }, { name: "z", type: pt, get: (i) => m.pos[3 * i + 2] });
  if (opts.extraVertex) vp.push({ name: "confidence", type: "float", get: () => 0.9 }, { name: "flags", type: "uchar", get: () => 3 });
  if (opts.normals) vp.push({ name: "nx", type: "float", get: () => 0 }, { name: "ny", type: "float", get: () => 0 }, { name: "nz", type: "float", get: () => 1 });
  if (opts.color) vp.push({ name: "red", type: "uchar", get: () => 230 }, { name: "green", type: "uchar", get: () => 200 }, { name: "blue", type: "uchar", get: () => 190 });
  const fp: PlyProp[] = [];
  const list: PlyProp = { name: "vertex_indices", countType: opts.countType, itemType: opts.indexType, get: (f) => [m.idx[3 * f], m.idx[3 * f + 1], m.idx[3 * f + 2]] };
  if (opts.extraFace === "before") fp.push({ name: "object", type: "int", get: (f) => f % 2 });
  fp.push(list);
  if (opts.extraFace === "after") fp.push({ name: "quality", type: "double", get: () => 1.5 }, { name: "texcoord", countType: "uchar", itemType: "float", get: () => [0, 0, 1, 0, 0, 1] });
  return writePly({
    format: opts.format,
    elements: [
      { name: "vertex", count: m.pos.length / 3, props: vp },
      { name: "face", count: m.idx.length / 3, props: fp },
    ],
  });
}

for (const format of ["ascii", "binary_little_endian", "binary_big_endian"] as const) {
  for (const color of [true, false]) {
    for (const normals of [true, false]) {
      test(`PLY ${format} color=${color} normales=${normals}`, () => {
        const p = parseMesh(plyVariant({ format, color, normals, extraVertex: false, extraFace: "none", countType: "uchar", indexType: "int" }), "ply");
        assertParsed(p, SMALL, format);
        assert.equal(p.hasColor, color);
        assert.equal(p.hasFileNormals, normals);
      });
    }
  }
}

for (const [countType, indexType] of [["uchar", "uchar"], ["uchar", "ushort"], ["uchar", "uint"], ["int", "int"], ["ushort", "uint"]] as const) {
  test(`PLY índices list ${countType} ${indexType}`, () => {
    // uchar como índice solo alcanza 255 vértices: malla chica para ese caso.
    const m = indexType === "uchar" ? archGrid(10, 10) : SMALL;
    const bytes = writePly({
      format: "binary_little_endian",
      elements: [
        { name: "vertex", count: m.pos.length / 3, props: [
          { name: "x", type: "float", get: (i) => m.pos[3 * i] },
          { name: "y", type: "float", get: (i) => m.pos[3 * i + 1] },
          { name: "z", type: "float", get: (i) => m.pos[3 * i + 2] },
        ] },
        { name: "face", count: m.idx.length / 3, props: [
          { name: "vertex_index", countType, itemType: indexType, get: (f) => [m.idx[3 * f], m.idx[3 * f + 1], m.idx[3 * f + 2]] },
        ] },
      ],
    });
    assertParsed(parseMesh(bytes, "ply"), m, `${countType}/${indexType}`);
  });
}

test("PLY con propiedades extra en vértice y en cara (antes y después de la lista)", () => {
  for (const extraFace of ["before", "after"] as const) {
    for (const format of ["ascii", "binary_little_endian"] as const) {
      const p = parseMesh(plyVariant({ format, color: true, normals: true, extraVertex: true, extraFace, countType: "uchar", indexType: "int" }), "ply");
      assertParsed(p, SMALL, `${format} extra ${extraFace}`);
    }
  }
});

test("PLY con coordenadas double, CRLF, cuadriláteros y polígonos", () => {
  const p = parseMesh(plyVariant({ format: "binary_little_endian", color: false, normals: false, extraVertex: false, extraFace: "none", countType: "uchar", indexType: "int", posType: "double" }), "ply");
  assertParsed(p, SMALL, "double");
  // Un cuadrado (quad) y un pentágono → 2 + 3 triángulos.
  const quad = writePly({
    format: "ascii",
    eol: "\r\n",
    elements: [
      { name: "vertex", count: 5, props: [
        { name: "x", type: "float", get: (i) => [0, 10, 10, 0, 5][i] },
        { name: "y", type: "float", get: (i) => [0, 0, 10, 10, 15][i] },
        { name: "z", type: "float", get: () => 0 },
      ] },
      { name: "face", count: 2, props: [
        { name: "vertex_indices", countType: "uchar", itemType: "int", get: (f) => (f === 0 ? [0, 1, 2, 3] : [0, 1, 2, 4, 3]) },
      ] },
    ],
  });
  const q = parseMesh(quad, "ply");
  assert.equal(q.triangles, 5);
  assert.deepEqual(q.box.max, [10, 15, 0]);
});

test("PLY con colores en float (0..1) no se oscurecen", () => {
  const m = archGrid(5, 5);
  const bytes = writePly({
    format: "binary_little_endian",
    elements: [
      { name: "vertex", count: 25, props: [
        { name: "x", type: "float", get: (i) => m.pos[3 * i] },
        { name: "y", type: "float", get: (i) => m.pos[3 * i + 1] },
        { name: "z", type: "float", get: (i) => m.pos[3 * i + 2] },
        { name: "red", type: "float", get: () => 1 },
        { name: "green", type: "float", get: () => 1 },
        { name: "blue", type: "float", get: () => 1 },
      ] },
      { name: "face", count: m.idx.length / 3, props: [
        { name: "vertex_indices", countType: "uchar", itemType: "int", get: (f) => [m.idx[3 * f], m.idx[3 * f + 1], m.idx[3 * f + 2]] },
      ] },
    ],
  });
  const c = parseMesh(bytes, "ply").geometry.getAttribute("color");
  assert.ok(Math.abs(c.getX(0) - 1) < 1e-6, "blanco sigue siendo blanco");
});

// ---------------------------------------------------------------------------
// 3. Barrido STL
// ---------------------------------------------------------------------------

test("STL binario, binario con cabecera «solid», con relleno y ASCII (también en MAYÚSCULAS)", () => {
  const cases: Array<[string, Uint8Array]> = [
    ["binario", stlBinary(SMALL)],
    ["binario con «solid» en la cabecera", stlBinary(SMALL, "solid exported by scanner software")],
    ["binario «solid» + 7 bytes de relleno (el STLLoader de three lo lee como ASCII vacío)", stlBinary(SMALL, "solid model", 7)],
    ["binario con relleno", stlBinary(SMALL, "binary", 3)],
    ["ASCII", stlAscii(SMALL)],
    ["ASCII en mayúsculas", stlAscii(SMALL, true)],
  ];
  for (const [name, bytes] of cases) {
    const p = parseMesh(bytes, "stl");
    assert.equal(p.format, "stl", name);
    // STL repite vértices por triángulo: el soldado los vuelve a unir.
    assertParsed(p, SMALL, name);
  }
});

test("STL → GLB web con la misma forma y escala", async () => {
  const bytes = stlBinary(ARCH, "solid iTero-like");
  const src = parseMesh(bytes, "stl");
  await assertGlbMatches(await convertMeshToWebGlb(bytes, "stl"), src, "STL GLB");
});

// ---------------------------------------------------------------------------
// 4. OBJ, dos arcadas, extensión equivocada
// ---------------------------------------------------------------------------

test("OBJ con varios grupos se fusiona en una sola malla", async () => {
  const upper = archGrid(40, 12);
  const lower = archGrid(40, 12, [0, 0, -15]);
  const bytes = objGroups([upper, lower], ["upper", "lower"]);
  const p = parseMesh(bytes, "obj");
  const both = concatMeshes(upper, lower);
  assertParsed(p, both, "OBJ 2 grupos");
  await assertGlbMatches(await convertMeshToWebGlb(bytes, "obj"), p, "OBJ GLB");
});

test("dos arcadas en un solo PLY: caja de las dos y GLB igual", async () => {
  const both = concatMeshes(archGrid(200, 60), archGrid(200, 60, [0, 0, -14]));
  const ply = iteroPly(both);
  const p = parseMesh(ply, "ply");
  assertParsed(p, both, "dos arcadas");
  await assertGlbMatches(await convertMeshToWebGlb(ply, "ply"), p, "dos arcadas GLB");
});

test("el formato sale del contenido: un PLY con extensión .stl o en MAYÚSCULAS se lee igual", () => {
  const ply = iteroPly(SMALL);
  assert.equal(detectMeshFormat(ply), "ply");
  const p = parseMesh(ply, "stl");
  assertParsed(p, SMALL, "PLY renombrado");
  assert.ok(p.notes.some((n) => /contenido es PLY/.test(n)));
  assert.equal(extOfName("UPPER_JAW.PLY"), "ply");
});

// ---------------------------------------------------------------------------
// 5. Archivos que de verdad no se pueden mostrar → error claro
// ---------------------------------------------------------------------------

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    assert.ok(isMeshFileError(e), `se esperaba MeshFileError, llegó ${e}`);
    return (e as any).code;
  }
  return "ok";
}

test("errores claros: vacío, truncado, nube de puntos, no es malla", () => {
  assert.equal(code(() => parseMesh(new Uint8Array(0), "stl")), "empty");
  const ply = iteroPly(SMALL);
  assert.equal(code(() => parseMesh(ply.subarray(0, Math.floor(ply.length * 0.6)), "ply")), "damaged", "PLY cortado a la mitad");
  assert.equal(code(() => parseMesh(ply.subarray(0, 200), "ply")), "damaged", "PLY cortado en los vértices");
  const stl = stlBinary(SMALL);
  assert.equal(code(() => parseMesh(stl.subarray(0, stl.length - 120), "stl")), "damaged", "STL truncado");
  assert.equal(code(() => parseMesh(stlBinary({ pos: new Float32Array(0), idx: new Uint32Array(0) }), "stl")), "empty");
  // Nube de puntos: PLY sin elemento face (el PLYLoader lo devolvía sin índice
  // y el visor lo pintaba como triángulos basura).
  const cloud = writePly({
    format: "binary_little_endian",
    elements: [{ name: "vertex", count: 50, props: [
      { name: "x", type: "float", get: (i) => i },
      { name: "y", type: "float", get: (i) => i * 2 },
      { name: "z", type: "float", get: () => 0 },
    ] }],
  });
  assert.equal(code(() => parseMesh(cloud, "ply")), "point_cloud");
  assert.equal(code(() => parseMesh(new TextEncoder().encode("v 0 0 0\nv 1 0 0\np 1 2\n"), "obj")), "point_cloud");
  // Un ZIP o un PDF renombrado no es malla.
  assert.equal(code(() => parseMesh(new TextEncoder().encode("%PDF-1.7\n%âãÏÓ\n"), "stl")), "unsupported");
  // Índices fuera de rango en la mayoría de las caras → dañado (no media arcada en silencio).
  const bad = writePly({
    format: "ascii",
    elements: [
      { name: "vertex", count: 3, props: [{ name: "x", type: "float", get: (i) => i }, { name: "y", type: "float", get: (i) => i * i }, { name: "z", type: "float", get: () => 0 }] },
      { name: "face", count: 4, props: [{ name: "vertex_indices", countType: "uchar", itemType: "int", get: (f) => (f === 0 ? [0, 1, 2] : [0, 1, 99]) }] },
    ],
  });
  assert.equal(code(() => parseMesh(bad, "ply")), "damaged");
});

test("vértices NaN o sueltos no descuadran la caja", () => {
  const m = archGrid(10, 10);
  // Vértice extra lejano sin caras + uno NaN usado por una cara.
  const nv = m.pos.length / 3;
  const bytes = writePly({
    format: "binary_little_endian",
    elements: [
      { name: "vertex", count: nv + 2, props: [
        { name: "x", type: "float", get: (i) => (i < nv ? m.pos[3 * i] : i === nv ? 9999 : NaN) },
        { name: "y", type: "float", get: (i) => (i < nv ? m.pos[3 * i + 1] : 0) },
        { name: "z", type: "float", get: (i) => (i < nv ? m.pos[3 * i + 2] : 0) },
      ] },
      { name: "face", count: m.idx.length / 3 + 1, props: [
        { name: "vertex_indices", countType: "uchar", itemType: "int", get: (f) => (f < m.idx.length / 3 ? [m.idx[3 * f], m.idx[3 * f + 1], m.idx[3 * f + 2]] : [0, 1, nv + 1]) },
      ] },
    ],
  });
  const p = parseMesh(bytes, "ply");
  assertParsed(p, m, "con basura");
  assert.ok(p.notes.some((n) => /descartados/.test(n)));
});

// ---------------------------------------------------------------------------
// 6. Subida: validador de contenido y nombres raros
// ---------------------------------------------------------------------------

test("el validador de subida acepta todas las variantes sintéticas", async () => {
  const all: Array<[string, Uint8Array]> = [
    ["ply", iteroPly(SMALL)],
    ["ply", plyVariant({ format: "ascii", color: true, normals: true, extraVertex: true, extraFace: "before", countType: "uchar", indexType: "int" })],
    ["ply", plyVariant({ format: "binary_big_endian", color: false, normals: false, extraVertex: false, extraFace: "after", countType: "uchar", indexType: "uint" })],
    ["stl", stlBinary(SMALL, "solid x", 5)],
    ["stl", stlAscii(SMALL, true)],
    ["obj", objGroups([SMALL, SMALL], ["a", "b"])],
  ];
  for (const [ext, b] of all) {
    const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    assert.equal(await validateModel3D(ab, ext), null, `${ext} rechazado`);
  }
});

test("nombres con «#», espacios, acentos y extensión en MAYÚSCULAS → path de storage seguro", () => {
  // Regex de src/app/api/patients/[id]/uploads/confirm/route.ts (SAFE_PATH).
  const SAFE_PATH = /^[a-zA-Z0-9/._-]+$/;
  for (const name of ["upper_jaw_with_ditch_#329995856.ply", "Arcada Superior José Ñúñez.STL", "modelo (1) #2.Obj"]) {
    const ext = extOfName(name);
    assert.ok(["ply", "stl", "obj"].includes(ext), `${name} → ${ext}`);
    const path = studyStoragePath("clinic", "patient", ext, "uuid", safeStudyFileName(name, ext));
    assert.ok(SAFE_PATH.test(path), path);
    assert.ok(!path.includes("#") && !path.includes(" "), path);
    assert.equal(extOfName(path), ext);
  }
});

test("boxesAgree tolera la decimación pero no un error de escala", () => {
  const a = { min: [-30, -6, 5] as Vec3, max: [30, 26, 9] as Vec3 };
  assert.ok(boxesAgree(a, { min: [-29.9, -6, 5.05], max: [30, 25.95, 9] }));
  assert.ok(!boxesAgree(a, { min: [-1, -1, -1], max: [1, 1, 1] }));
  assert.ok(!boxesAgree(a, { min: [-300, -60, 50], max: [300, 260, 90] }));
});

test("sets CBCT: cortes con nombre por UID, .IMA o sin extensión se aceptan; lo demás no", () => {
  for (const n of ["IMG0001.dcm", "a/b/CT0001.DICOM", "I0000001.IMA", "1.2.840.113619.2.55.3.123", "CT.1.2.392.200036.9116.48", "DICOM/PA0/ST0/SE0/IM0", "slice_001"]) {
    assert.ok(isDicomEntryName(n), n);
  }
  for (const n of ["README.txt", "visor/viewer.exe", "report.pdf", "thumb.jpg"]) assert.ok(!isDicomEntryName(n), n);
});

/**
 * .dcm suelto COMPRIMIDO (RLE Lossless, 1.2.840.10008.1.2.5), encapsulado a mano.
 * El visor 2D (DicomViewer2D) antes lo cortaba con «DICOM comprimido»; ahora lo
 * pasa por decodeSliceAsync, la misma ruta con códec de los sets CBCT.
 */
function rleDicom(px: Uint16Array, rows: number, cols: number): Uint8Array {
  function el(g:number,e:number,vr:string,body:Uint8Array, undef=false){const long=["OB","OW","SQ","UN","UT"].includes(vr);const h=new Uint8Array(long?12:8);const dv=new DataView(h.buffer);dv.setUint16(0,g,true);dv.setUint16(2,e,true);h[4]=vr.charCodeAt(0);h[5]=vr.charCodeAt(1);if(long)dv.setUint32(8,undef?0xffffffff:body.length,true);else dv.setUint16(6,body.length,true);return cat([h,body]);}
  function cat(a:Uint8Array[]){const o=new Uint8Array(a.reduce((s,x)=>s+x.length,0));let k=0;for(const x of a){o.set(x,k);k+=x.length;}return o;}
  function str(s:string){if(s.length%2)s+=" ";return new TextEncoder().encode(s);}
  function uid(s:string){const b=new TextEncoder().encode(s.length%2?s+"\0":s);return b;}
  function us(n:number){const b=new Uint8Array(2);new DataView(b.buffer).setUint16(0,n,true);return b;}
  function item(body:Uint8Array){const h=new Uint8Array(8);const dv=new DataView(h.buffer);dv.setUint16(0,0xfffe,true);dv.setUint16(2,0xe000,true);dv.setUint32(4,body.length,true);return cat([h,body]);}
  function packbitsLiteral(bytes:Uint8Array){const out:number[]=[];for(let i=0;i<bytes.length;i+=128){const n=Math.min(128,bytes.length-i);out.push(n-1);for(let k=0;k<n;k++)out.push(bytes[i+k]);}if(out.length%2)out.push(0x80);return Uint8Array.from(out);}

  const msb=Uint8Array.from(px,v=>v>>8), lsb=Uint8Array.from(px,v=>v&255);
  const s1=packbitsLiteral(msb), s2=packbitsLiteral(lsb);
  const hdr=new Uint8Array(64);const hv=new DataView(hdr.buffer);hv.setUint32(0,2,true);hv.setUint32(4,64,true);hv.setUint32(8,64+s1.length,true);
  const frag=cat([hdr,s1,s2]);
  const seqEnd=new Uint8Array([0xfe,0xff,0xdd,0xe0,0,0,0,0]);
  const TS="1.2.840.10008.1.2.5";
  const meta=cat([el(2,0x10,"UI",uid(TS))]);
  const metaLen=el(2,0,"UL",(()=>{const b=new Uint8Array(4);new DataView(b.buffer).setUint32(0,meta.length,true);return b;})());
  const body=cat([el(8,0x60,"CS",str("CT")),el(0x28,2,"US",us(1)),el(0x28,4,"CS",str("MONOCHROME2")),el(0x28,0x10,"US",us(rows)),el(0x28,0x11,"US",us(cols)),el(0x28,0x100,"US",us(16)),el(0x28,0x101,"US",us(16)),el(0x28,0x102,"US",us(15)),el(0x28,0x103,"US",us(0)),
   el(0x7fe0,0x10,"OB",cat([item(new Uint8Array(0)),item(frag),seqEnd]),true)]);
  return cat([new Uint8Array(128),new TextEncoder().encode("DICM"),metaLen,meta,body]);
}

test("DICOM suelto comprimido (RLE): se descomprime con el códec, no se queda en «comprimido»", async () => {
  const rows = 16, cols = 16;
  const px = new Uint16Array(rows * cols);
  for (let i = 0; i < px.length; i++) px[i] = i * 10;
  const file = rleDicom(px, rows, cols);
  const ab = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
  assert.equal(decodeSlice(ab, 0), null, "la ruta sin códec no lo lee");
  const r = await decodeSliceAsync(ab, 0);
  assert.ok(r && r.length === 1);
  assert.equal(r![0].rows, rows);
  assert.deepEqual(Array.from(r![0].pixels.slice(0, 8)), Array.from(px.slice(0, 8)));
});

// ---------------------------------------------------------------------------
// 7. Radiografías para «Analizar con IA» (src/lib/xray-vision-image.ts)
// ---------------------------------------------------------------------------

/** TIFF base de 16 bits, gris, sin comprimir, una tira — como lo exporta un sensor. */
function tiff16(raw16: Buffer, w: number, h: number): Buffer {
  const tags: Array<[number, number, number]> = [
    [256, 4, w], [257, 4, h], [258, 3, 16], [259, 3, 1], [262, 3, 1],
    [273, 4, 0 /* se rellena */], [277, 3, 1], [278, 4, h], [279, 4, raw16.length],
  ];
  const ifdSize = 2 + tags.length * 12 + 4;
  const dataOff = 8 + ifdSize;
  const out = Buffer.alloc(dataOff + raw16.length);
  out.write("II", 0);
  out.writeUInt16LE(42, 2);
  out.writeUInt32LE(8, 4);
  out.writeUInt16LE(tags.length, 8);
  tags.forEach(([tag, type, val], i) => {
    const o = 10 + i * 12;
    out.writeUInt16LE(tag, o);
    out.writeUInt16LE(type, o + 2);
    out.writeUInt32LE(1, o + 4);
    if (type === 3) out.writeUInt16LE(val, o + 8);
    else out.writeUInt32LE(tag === 273 ? dataOff : val, o + 8);
  });
  raw16.copy(out, dataOff);
  return out;
}

test("IA de radiografías: TIFF 16 bits y PNG >5 MB salen como JPEG; JPEG chico pasa igual; BMP → null", async () => {
  const sharp = (await import("sharp")).default;
  const { imagenParaVision, VISION_MAX_LADO } = await import("../../../lib/xray-vision-image");
  // TIFF de sensor: 16 bits con datos de 12 (0..4095) → casi negro sin estirar.
  const w = 1200, h = 900;
  const raw16 = Buffer.alloc(w * h * 2);
  for (let i = 0; i < w * h; i++) raw16.writeUInt16LE((i % w) * 3 % 4096, i * 2);
  const tiff = tiff16(raw16, w, h);
  assert.equal((await sharp(tiff).metadata()).depth, "ushort", "TIFF de 16 bits de verdad");
  const t = await imagenParaVision(tiff, "image/tiff");
  assert.ok(t);
  assert.equal(t!.mediaType, "image/jpeg");
  const tm = await sharp(t!.data).stats();
  assert.ok(tm.channels[0].max > 200, `contraste estirado (max ${tm.channels[0].max})`);

  const big = await sharp(Buffer.from(Array.from({ length: 2400 * 2400 }, (_, i) => (i * 2654435761) >>> 24)), { raw: { width: 2400, height: 2400, channels: 1 } }).png({ compressionLevel: 0 }).toBuffer();
  assert.ok(big.length > 5_000_000);
  const b = await imagenParaVision(big, "image/png");
  assert.equal(b!.mediaType, "image/jpeg");
  const bm = await sharp(b!.data).metadata();
  assert.ok(Math.max(bm.width!, bm.height!) <= VISION_MAX_LADO);

  const small = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#888" } }).jpeg().toBuffer();
  const s = await imagenParaVision(small, "image/jpeg");
  assert.equal(s!.data, small, "sin recomprimir");

  // BMP 2×2 de 24 bits hecho a mano: sharp no lo lee → null (la ruta da mensaje claro).
  const bmp = Buffer.alloc(70);
  bmp.write("BM", 0); bmp.writeUInt32LE(70, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(2, 18); bmp.writeInt32LE(2, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28); bmp.writeUInt32LE(16, 34);
  assert.equal(await imagenParaVision(bmp, "image/bmp"), null);
});

// ---- Giro en ejes de pantalla (rondas 5, 6 y 7) ----
// Rafael: «no puedo mover los superiores para atrás o arriba» (OrbitControls
// topaba en el polo), «está un poco difícil de mover y enderezar» (Trackball) y
// «si quiero ver los molares no puedo ya que se voltea… hace como vuelta
// entera» (el tocadiscos giraba sobre el eje del modelo, que en Oclusal apunta
// a la cámara). Ahora el modelo sigue al puntero en ejes de PANTALLA. Con three real.
async function visor(vista: "front" | "occlusal" | "lateral" = "front", d = 100) {
  const g = await import("../giro-libre");
  const camera = new THREE.PerspectiveCamera(45, 820 / 520, 0.1, 5000);
  const c = new g.ControlesGiro(camera);
  c.medir(820, 520);
  c.ponerPose(g.poseDeVista(vista, d));
  c.guardarInicio();
  return { g, camera, c };
}
const cerca = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const anguloEntre = (a: THREE.Vector3, b: THREE.Vector3) => a.angleTo(b);
/** Dirección del mundo vista desde la cámara: x a la derecha de la pantalla, y arriba, z hacia el que mira. */
const enPantalla = (camera: THREE.Camera, v: THREE.Vector3) => {
  camera.updateMatrixWorld();
  return v.clone().transformDirection(camera.matrixWorldInverse);
};
const OCLUSAL = new THREE.Vector3(0, 1, 0); // normal de la cara que se ve en la vista Oclusal
const FRENTE = new THREE.Vector3(0, 0, 1); // la que se ve en Frontal

test("ejes de pantalla: desde Oclusal, arrastrar a un lado voltea el modelo hacia ese lado (se ven los molares), no lo hace girar sobre sí mismo", async () => {
  for (const lado of [1, -1] as const) {
    const { g, camera, c } = await visor("occlusal");
    const n0 = enPantalla(camera, OCLUSAL);
    assert.ok(cerca(n0.z, 1, 1e-9), "en Oclusal la cara oclusal mira a la cámara");
    // 200 px = 90°: la cara oclusal termina apuntando al lado arrastrado.
    for (let i = 0; i < 20; i++) c.arrastrarPx(10 * lado, 0);
    const n = enPantalla(camera, OCLUSAL);
    assert.ok(cerca(n.x, lado, 1e-9), `la normal oclusal quedó hacia ${lado > 0 ? "la derecha" : "la izquierda"} (x=${n.x.toFixed(3)})`);
    assert.ok(cerca(n.z, 0, 1e-9), "y ya no mira a la cámara: se ve el lado (los molares)");
    // A mitad de camino la normal se inclina hacia el lado arrastrado, sin girar en el plano de la pantalla.
    c.irAInicio();
    c.arrastrarPx(50 * lado, 0);
    const m = enPantalla(camera, OCLUSAL);
    assert.ok(cerca(m.x, lado * Math.sin(50 * g.ROT_RAD_POR_PX), 1e-9) && cerca(m.y, 0, 1e-9));
    // Arriba de la pantalla (-Z del modelo en Oclusal) no se mueve con un arrastre horizontal.
    assert.ok(cerca(enPantalla(camera, new THREE.Vector3(0, 0, -1)).y, 1, 1e-9), "sin vuelta en la pantalla");
  }
});

test("ejes de pantalla: desde Frontal, a la derecha/izquierda muestra cada lado y arriba/abajo la cara oclusal o la palatina", async () => {
  const { g, camera, c } = await visor("front");
  c.arrastrarPx(200, 0);
  assert.ok(cerca(enPantalla(camera, FRENTE).x, 1, 1e-9), "→: el frente se va a la derecha");
  c.irAInicio();
  c.arrastrarPx(-200, 0);
  assert.ok(cerca(enPantalla(camera, FRENTE).x, -1, 1e-9), "←: a la izquierda");
  c.irAInicio();
  c.arrastrarPx(0, 200); // hacia abajo: la cara de arriba (+Y) gira hacia la cámara
  assert.ok(cerca(enPantalla(camera, OCLUSAL).z, 1, 1e-9), "↓ 90°: se ve la cara +Y de frente");
  assert.ok(cerca(enPantalla(camera, FRENTE).y, -1, 1e-9), "el frente bajó con el puntero");
  c.irAInicio();
  c.arrastrarPx(0, -200);
  assert.ok(cerca(enPantalla(camera, OCLUSAL).z, -1, 1e-9), "↑ 90°: se ve la cara −Y");
  assert.ok(cerca(enPantalla(camera, FRENTE).y, 1, 1e-9));
  assert.ok(cerca(g.ladeoDe(camera), 0, 1e-9), "un arrastre recto vertical no ladea");
});

test("ejes de pantalla: en CUALQUIER orientación (volteado, ladeado) lo que se ve sigue al puntero, también en diagonal", async () => {
  const { g, camera, c } = await visor("front");
  const azar = (() => {
    let x = 12345;
    return () => ((x = (x * 16807) % 2147483647) / 2147483647) * 2 - 1;
  })();
  // Voltear por encima, ladear y girar un poco: orientación cualquiera.
  c.arrastrarPx(0, 400);
  assert.ok(cerca(camera.up.y, -1, 1e-9), "volteado");
  c.ladear(0.9);
  c.arrastrarPx(37, -81);
  for (let k = 0; k < 25; k++) {
    if (k % 5 === 0) {
      c.arrastrarPx(300 * azar(), 300 * azar());
      c.ladear(azar());
    }
    // La cara que ahora mira a la cámara…
    const cara = camera.position.clone().sub(c.centro).normalize();
    const dx = 120 * azar();
    const dy = 120 * azar();
    c.arrastrarPx(dx, dy);
    const v = enPantalla(camera, cara);
    const th = Math.hypot(dx, dy) * g.ROT_RAD_POR_PX;
    // …se va en la dirección del trazo (x a la derecha, y de pantalla hacia abajo), el ángulo exacto.
    assert.ok(cerca(v.x, (dx / Math.hypot(dx, dy)) * Math.sin(th), 1e-9), `x en el paso ${k}`);
    assert.ok(cerca(v.y, (-dy / Math.hypot(dx, dy)) * Math.sin(th), 1e-9), `y en el paso ${k}`);
    assert.ok(cerca(v.z, Math.cos(th), 1e-9), `ángulo en el paso ${k}`);
    assert.ok(cerca(camera.position.length(), 100, 1e-9), "siempre alrededor del centro de la caja");
  }
});

test("ejes de pantalla: sin topes (una vuelta entera por encima vuelve al inicio) y el mismo arrastre da el mismo ángulo, sin inercia", async () => {
  const { g, camera, c } = await visor("front");
  const p0 = camera.position.clone();
  const u0 = camera.up.clone();
  let maxY = 0;
  for (let i = 0; i < 80; i++) {
    c.arrastrarPx(0, 10);
    maxY = Math.max(maxY, camera.position.y);
  }
  assert.ok(cerca(maxY, 100, 1e-6), `pasó justo por el polo (y máx ${maxY})`);
  assert.ok(camera.position.distanceTo(p0) < 1e-9 && camera.up.distanceTo(u0) < 1e-9, "800 px = vuelta entera");
  c.irAInicio();
  c.arrastrarPx(200, 0);
  const deGolpe = camera.position.clone();
  assert.ok(cerca(anguloEntre(p0, deGolpe), 200 * g.ROT_RAD_POR_PX, 1e-9), "200 px = 200·ROT_RAD_POR_PX");
  c.irAInicio();
  for (let i = 0; i < 20; i++) c.arrastrarPx(10, 0);
  assert.ok(camera.position.distanceTo(deGolpe) < 1e-9, "20 × 10 px = 200 px");
  c.irAInicio();
  for (let i = 0; i < 8; i++) c.arrastrarPx(0, -25);
  assert.ok(cerca(anguloEntre(p0, camera.position), 200 * g.ROT_RAD_POR_PX, 1e-9), "vertical igual");
  c.irAInicio();
  c.zoom(0.4);
  const cercano = camera.position.clone();
  c.arrastrarPx(120, 0);
  assert.ok(cerca(anguloEntre(cercano, camera.position), 120 * g.ROT_RAD_POR_PX, 1e-9), "a cualquier zoom");
  // Sin inercia: no hay update() que siga girando; tras un arrastre la cámara solo cambia si se vuelve a llamar.
  assert.equal(typeof (c as unknown as { update?: unknown }).update, "undefined");
  const quieto = camera.position.clone();
  c.arrastrarPx(0, 0);
  assert.ok(camera.position.equals(quieto), "un movimiento de 0 px no mueve nada");
});

test("ejes de pantalla: los botones ↑ ↓ ← → usan los mismos ejes (15° exactos) y ⟲ ⟳ ladean 15°", async () => {
  const { g, camera, c } = await visor("occlusal");
  const quince = (15 * Math.PI) / 180;
  const p0 = camera.position.clone();
  c.paso("h", 1);
  assert.ok(cerca(anguloEntre(p0, camera.position), quince, 1e-12), "→ 15°");
  for (let i = 0; i < 5; i++) c.paso("h", 1);
  assert.ok(cerca(enPantalla(camera, OCLUSAL).x, 1, 1e-9), "6 × → desde Oclusal: la cara oclusal a la derecha (como el arrastre)");
  for (let i = 0; i < 6; i++) c.paso("h", -1);
  assert.ok(camera.position.distanceTo(p0) < 1e-9, "← lo deshace");
  for (let i = 0; i < 6; i++) c.paso("h", -1);
  assert.ok(cerca(enPantalla(camera, OCLUSAL).x, -1, 1e-9), "6 × ←: a la izquierda");
  c.irAInicio();
  for (let i = 0; i < 6; i++) c.paso("v", 1);
  assert.ok(cerca(enPantalla(camera, OCLUSAL).y, 1, 1e-9), "6 × ↑: la cara oclusal sube");
  c.irAInicio();
  // Igual que arrastrar: un clic de → = arrastrar 15°/ROT_RAD_POR_PX px a la derecha.
  c.arrastrarPx(quince / g.ROT_RAD_POR_PX, 0);
  const porArrastre = camera.position.clone();
  c.irAInicio();
  c.paso("h", 1);
  assert.ok(camera.position.distanceTo(porArrastre) < 1e-9, "botón y arrastre, mismo eje");
  c.irAInicio();
  const up0 = camera.up.clone();
  c.paso("roll", 1);
  assert.ok(cerca(anguloEntre(up0, camera.up), quince, 1e-12), "⟳ 15°");
  assert.ok(camera.position.distanceTo(p0) < 1e-9, "ladear no cambia desde dónde se mira");
  c.paso("roll", -1);
  c.ponerPose(g.poseDeVista("front", 100));
  c.paso("roll", 1);
  assert.ok(camera.up.x < 0, "⟳: horario en pantalla (el «arriba» de la cámara gira antihorario)");
  c.paso("roll", -1);
  const d0 = camera.position.length();
  c.paso("zoom", 1);
  assert.ok(cerca(camera.position.length(), d0 / g.PASO_ZOOM, 1e-9), "+ acerca");
  c.paso("zoom", -1);
  assert.ok(cerca(camera.position.length(), d0, 1e-9), "− aleja lo mismo");
  c.minDistance = 50;
  c.maxDistance = 150;
  for (let i = 0; i < 10; i++) c.paso("zoom", 1);
  assert.ok(cerca(camera.position.length(), 50, 1e-9), "tope de acercamiento");
  for (let i = 0; i < 10; i++) c.paso("zoom", -1);
  assert.ok(cerca(camera.position.length(), 150, 1e-9), "tope de alejamiento");
  // Continuo (mantener pulsado): 90°/s, mismo eje.
  c.ponerPose(g.poseDeVista("occlusal", 100));
  c.continuo("h", 1, 1);
  assert.ok(cerca(enPantalla(camera, OCLUSAL).x, 1, 1e-9), "1 s de → continuo = 90° hacia la derecha");
});

test("ejes de pantalla: Enderezar deja el «arriba» del modelo arriba sin cambiar hacia dónde se mira", async () => {
  const { g, camera, c } = await visor("front");
  c.arrastrarPx(130, 0);
  c.arrastrarPx(0, 250); // volteada por encima
  for (let i = 0; i < 360; i += 6) c.arrastrarPx(Math.cos((i * Math.PI) / 180) * 40, Math.sin((i * Math.PI) / 180) * 40); // círculos: algo de ladeo
  c.ladear(0.7);
  const mira = camera.position.clone();
  c.enderezar();
  assert.ok(camera.position.distanceTo(mira) < 1e-9, "misma posición");
  assert.ok(cerca(g.ladeoDe(camera), 0, 1e-9), "sin ladeo");
  assert.ok(camera.up.dot(g.EJE_MODELO) > 0, "el «arriba» del modelo hacia arriba en pantalla");
  assert.ok(cerca(camera.up.dot(camera.position.clone().normalize()), 0, 1e-9), "«arriba» perpendicular a la mirada");
  c.ponerPose(g.poseDeVista("occlusal", 100));
  c.ladear(1.1);
  c.enderezar();
  assert.deepEqual(camera.up.toArray().map((v) => Math.round(v * 1e9) / 1e9 + 0), [0, 0, -1]);
});

test("ejes de pantalla: Inicio vuelve exactamente a la vista y el zoom con que abrió; vistas y pan 1:1", async () => {
  const { g, camera, c } = await visor("front");
  const inicio = { p: camera.position.toArray(), u: camera.up.toArray(), m: camera.projectionMatrix.toArray() };
  c.arrastrarPx(123, -77);
  c.ladear(0.4);
  c.zoom(0.6);
  c.moverPx(40, -25);
  c.irAInicio();
  assert.deepEqual(camera.position.toArray(), inicio.p);
  assert.deepEqual(camera.up.toArray(), inicio.u);
  assert.deepEqual(camera.projectionMatrix.toArray(), inicio.m, "sin pan ni zoom residual");
  assert.deepEqual(c.centro.toArray(), [0, 0, 0]);

  c.moverPx(60, 40);
  const p = new THREE.Vector3(0, 0, 0).project(camera);
  assert.ok(cerca(((p.x + 1) / 2) * 820 - 410, 60, 1e-6), "x 1:1");
  assert.ok(cerca(((1 - p.y) / 2) * 520 - 260, 40, 1e-6), "y 1:1");
  c.arrastrarPx(80, 30);
  assert.deepEqual(c.centro.toArray(), [0, 0, 0], "gira en el mismo punto aunque se haya movido la imagen");
  assert.ok(cerca(camera.position.length(), 100, 1e-9));

  const dir = new THREE.Vector3();
  for (const [vista, pos, up, mira] of [
    ["front", [0, 0, 80], [0, 1, 0], [0, 0, -1]],
    ["occlusal", [0, 80, 0], [0, 0, -1], [0, -1, 0]],
    ["lateral", [80, 0, 0], [0, 1, 0], [-1, 0, 0]],
  ] as const) {
    c.arrastrarPx(0, 333);
    c.ladear(0.3);
    c.ponerPose(g.poseDeVista(vista, 80));
    const r = (v: THREE.Vector3) => v.toArray().map((x) => Math.round(x * 1e9) / 1e9 + 0);
    assert.deepEqual(r(camera.position), [...pos], `${vista}: posición`);
    assert.deepEqual(r(camera.up), [...up], `${vista}: arriba`);
    camera.getWorldDirection(dir);
    assert.deepEqual(r(dir), [...mira], `${vista}: mira al centro`);
    assert.deepEqual(c.pan.toArray(), [0, 0], `${vista}: sin pan`);
  }
});

test("ejes de pantalla: Medir no gira con el arrastre; auto-rotar gira sobre el eje del modelo sin ladear", async () => {
  const { g, camera, c } = await visor("front");
  c.noRotate = true;
  c.arrastrarPx(100, 100);
  assert.deepEqual(camera.position.toArray(), [0, 0, 100], "Medir: el arrastre no gira");
  c.noRotate = false;
  assert.ok(Math.abs(g.AUTO_ROTAR_RAD_S - 0.12566) < 1e-4, "≈ 50 s por vuelta, como antes");
  c.arrastrarPx(0, 60);
  const y = camera.position.y;
  c.girarSobreEje(g.AUTO_ROTAR_RAD_S * 3);
  assert.ok(cerca(camera.position.y, y, 1e-9), "auto-rotar: misma altura (eje del modelo)");
  assert.ok(cerca(g.ladeoDe(camera), 0, 1e-9));
});

test("encuadre: igual que siempre en pantallas anchas y sin cortar la arcada en celular", async () => {
  const { distanciaDeEncuadre } = await import("../giro-libre");
  assert.equal(distanciaDeEncuadre(10, 1440 / 520), 13);
  assert.equal(distanciaDeEncuadre(10, 1), 13);
  // Lienzo de celular (343×520): la diagonal cabe a lo ancho.
  const camera = new THREE.PerspectiveCamera(45, 343 / 520, 0.1, 5000);
  const d = distanciaDeEncuadre(10, camera.aspect);
  const anchoVisible = 2 * Math.tan(THREE.MathUtils.degToRad(45) / 2) * d * camera.aspect;
  assert.ok(anchoVisible >= 10, `cabe a lo ancho (${anchoVisible.toFixed(2)} ≥ 10)`);
});
