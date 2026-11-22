// Conversión SERVIDOR de mallas (STL/PLY/OBJ) → GLB web-optimizado.
//
// El GLB es SOLO una versión ligera para visualizar rápido en el navegador
// (decimación moderada + compresión Meshopt). NO sustituye al archivo original,
// que se conserva intacto para CAM/impresión. Pensado para correr en el route
// de subida (runtime nodejs); el caller lo trata como best-effort: si lanza,
// la subida del original NO debe fallar (y el visor usa el original).
//
// Pipeline (versión 2, nov-2026):
//   1. parseMesh() — el MISMO parser que usa el visor con el original
//      (src/lib/mesh-parse.ts): indexado, compacto, color por vértice lineal.
//   2. weld()      → malla indexada y deduplicada (requisito de simplify).
//   3. simplify()  → decimación moderada con MeshoptSimplifier (bordes bloqueados).
//   4. normales suaves recalculadas sobre la malla YA decimada.
//   5. meshopt()   → EXT_meshopt_compression (+ KHR_mesh_quantization): POSITION
//      sale como int16 normalizado y la escala real queda en la matriz del nodo.
//   6. Marca asset.extras.dalecontrolMesh = { version: 2, sourceBox, … } y
//      AUTOVALIDACIÓN: se relee el GLB, se des-cuantiza y su caja tiene que
//      coincidir con la del original; si no, se lanza y no se sube nada.
//
// v2 frente a v1: COLOR_0 se conserva (los PLY de iTero/Medit traen el color de
// la encía y los dientes) y existe la marca de versión con la caja del original,
// que el visor usa para decidir si se fía del GLB (src/lib/mesh-web-glb.ts).

import * as THREE from "three";
import { Document, NodeIO, Logger } from "@gltf-transform/core";
import { KHRMeshQuantization, EXTMeshoptCompression } from "@gltf-transform/extensions";
import { weld, simplify, prune, dedup, meshopt } from "@gltf-transform/functions";
import { MeshoptEncoder, MeshoptSimplifier, MeshoptDecoder } from "meshoptimizer";
import { parseMesh, boxesAgree, type ParsedMesh, type Vec3 } from "./mesh-parse";
import { WEB_GLB_EXTRAS_KEY, WEB_GLB_VERSION } from "./mesh-web-glb";

export type MeshExt = "stl" | "ply" | "obj";

export function isConvertibleMeshExt(ext: string): ext is MeshExt {
  const e = ext.toLowerCase();
  return e === "stl" || e === "ply" || e === "obj";
}

// Presupuesto de triángulos para la vista web. Por encima se decima a este
// tope; entre el umbral suave y el tope se decima moderado; por debajo se
// conserva la malla (solo se comprime, sin perder detalle).
const WEB_TRIANGLE_BUDGET = 250_000;
const SOFT_DECIMATE_ABOVE = 50_000;
const SOFT_DECIMATE_RATIO = 0.6;

function pickRatio(triCount: number): number {
  if (triCount > WEB_TRIANGLE_BUDGET) return WEB_TRIANGLE_BUDGET / triCount;
  if (triCount > SOFT_DECIMATE_ABOVE) return SOFT_DECIMATE_RATIO;
  return 1; // malla pequeña: se conserva, solo se comprime
}

// Recalcula normales suaves sobre la malla ya decimada. Las normales por-cara
// del STL original dejan de ser válidas tras el weld+simplify; sin esto el
// visor ilumina mal. Reutiliza three (computeVertexNormals) para no reinventar.
function regenerateNormals(doc: any, prim: any, buffer: any): void {
  const posArr = prim.getAttribute("POSITION").getArray() as Float32Array;
  const idxAcc = prim.getIndices();
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(posArr as any, 3));
  if (idxAcc) g.setIndex(new THREE.BufferAttribute(idxAcc.getArray() as any, 1));
  g.computeVertexNormals();
  const normal = Float32Array.from(g.getAttribute("normal").array as ArrayLike<number>);
  prim.setAttribute(
    "NORMAL",
    doc.createAccessor().setType("VEC3").setArray(normal as any).setBuffer(buffer),
  );
}

export async function convertMeshToWebGlb(
  input: ArrayBuffer | Uint8Array,
  ext: MeshExt,
): Promise<Uint8Array> {
  const parsed = parseMesh(input, ext);
  return convertParsedMeshToWebGlb(parsed);
}

export async function convertParsedMeshToWebGlb(parsed: ParsedMesh): Promise<Uint8Array> {
  const geo = parsed.geometry;
  const position = geo.getAttribute("position").array as Float32Array;
  const index = geo.index!.array as Uint32Array;
  const color = parsed.hasColor ? (geo.getAttribute("color").array as Float32Array) : null;
  const triCount = parsed.triangles;
  if (triCount < 1) throw new Error("malla sin triángulos");

  // Documento glTF mínimo: una malla, un primitive, una escena.
  const doc = new Document();
  // Los transforms de gltf-transform imprimen INFO por defecto (p. ej. "prune:
  // Removed…"); lo silenciamos para no ensuciar los logs del servidor.
  doc.setLogger(new Logger(Logger.Verbosity.ERROR));
  const buffer = doc.createBuffer();
  // setArray(... as any): gltf-transform tipa el array como Float32Array<ArrayBuffer>
  // y TS lo ve como Float32Array<ArrayBufferLike>; el dato en runtime es correcto.
  const posAcc = doc.createAccessor().setType("VEC3").setArray(position as any).setBuffer(buffer);
  const prim = doc.createPrimitive().setMode(4 /* TRIANGLES */).setAttribute("POSITION", posAcc);
  prim.setIndices(doc.createAccessor().setType("SCALAR").setArray(index as any).setBuffer(buffer));
  if (color) {
    // COLOR_0 de glTF es LINEAL, igual que el color que entrega parseMesh.
    prim.setAttribute("COLOR_0", doc.createAccessor().setType("VEC3").setArray(color as any).setBuffer(buffer));
  }
  const mesh = doc.createMesh().addPrimitive(prim);
  doc.createScene().addChild(doc.createNode().setMesh(mesh));

  await MeshoptSimplifier.ready;
  await MeshoptEncoder.ready;

  const ratio = pickRatio(triCount);
  const transforms: any[] = [weld()];
  if (ratio < 1) {
    transforms.push(
      simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.01, lockBorder: true }),
    );
  }
  transforms.push(prune(), dedup());
  await doc.transform(...transforms);

  // Normales sobre la malla final (post-decimación).
  const finalPrim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
  regenerateNormals(doc, finalPrim, buffer);

  // Compresión Meshopt (cuantización + EXT_meshopt_compression).
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: "medium" }));

  const asset = doc.getRoot().getAsset();
  asset.extras = {
    ...((asset.extras as Record<string, unknown> | undefined) ?? {}),
    [WEB_GLB_EXTRAS_KEY]: {
      version: WEB_GLB_VERSION,
      sourceFormat: parsed.format,
      sourceBox: parsed.box,
      sourceVertices: parsed.vertices,
      sourceTriangles: parsed.triangles,
      hasColor: parsed.hasColor,
    },
  };

  const io = new NodeIO()
    .registerExtensions([KHRMeshQuantization, EXTMeshoptCompression])
    .registerDependencies({ "meshopt.encoder": MeshoptEncoder, "meshopt.decoder": MeshoptDecoder });

  const glb = await io.writeBinary(doc);
  await assertGlbMatchesSource(io, glb, parsed.box);
  return glb;
}

/**
 * Relee el GLB recién escrito, des-cuantiza POSITION (accessor normalizado +
 * matriz del nodo) y exige que su caja coincida con la del original. Es la
 * red que habría frenado un GLB con la escala o la traslación mal puestas.
 */
async function assertGlbMatchesSource(io: NodeIO, glb: Uint8Array, source: { min: Vec3; max: Vec3 }): Promise<void> {
  await MeshoptDecoder.ready;
  const doc = await io.readBinary(glb);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const el: number[] = [];
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    m.fromArray(node.getWorldMatrix() as unknown as number[]);
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute("POSITION");
      if (!pos) continue;
      for (let i = 0; i < pos.getCount(); i++) {
        pos.getElement(i, el); // des-normaliza si el accessor es normalizado
        v.set(el[0], el[1], el[2]).applyMatrix4(m);
        for (let d = 0; d < 3; d++) {
          const c = v.getComponent(d);
          if (c < min[d]) min[d] = c;
          if (c > max[d]) max[d] = c;
        }
      }
    }
  }
  if (!boxesAgree({ min, max }, source)) {
    throw new Error(
      `GLB web no coincide con el original: caja ${JSON.stringify({ min, max })} vs ${JSON.stringify(source)}`,
    );
  }
}
