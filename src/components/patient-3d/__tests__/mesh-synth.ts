/**
 * Generador de mallas intraorales SINTÉTICAS para las pruebas del visor 3D.
 *
 * No hay ni un escaneo real en el repo, y no debe haberlo (son datos de
 * pacientes). Aquí se fabrica una «arcada» paramétrica en herradura, en mm, y
 * se escribe con la MISMA estructura de cabecera que usan los escáneres reales
 * — p. ej. iTero: binario LE, color uchar + normales float por vértice y la
 * propiedad de cara `int object` ANTES de la lista de índices.
 */

export interface SynthMesh {
  /** nv*3, mm. */
  pos: Float32Array;
  /** nt*3. */
  idx: Uint32Array;
}

/**
 * Arcada en herradura (~62 × 32 mm) de NU×NV vértices. `offset` desplaza en Z
 * (para fabricar la arcada antagonista en un archivo de «dos arcadas»).
 */
export function archGrid(NU: number, NV: number, offset: [number, number, number] = [0, 0, 0]): SynthMesh {
  const pos = new Float32Array(NU * NV * 3);
  let k = 0;
  for (let i = 0; i < NU; i++) {
    const u = i / (NU - 1);
    const t = (u - 0.5) * Math.PI * 0.95;
    const cx = 25 * Math.sin(t);
    const cy = -28 * Math.cos(t) + 28;
    const nx = Math.sin(t);
    const ny = -Math.cos(t);
    for (let j = 0; j < NV; j++) {
      const v = j / (NV - 1);
      const off = (v - 0.5) * 12;
      const teeth = 4 * Math.pow(Math.sin(v * Math.PI), 2) * (0.6 + 0.4 * Math.abs(Math.sin(u * 14 * Math.PI)));
      pos[k++] = cx + nx * off + offset[0];
      pos[k++] = cy + ny * off + offset[1];
      pos[k++] = teeth + 5 + offset[2];
    }
  }
  const idx = new Uint32Array((NU - 1) * (NV - 1) * 6);
  let q = 0;
  for (let i = 0; i < NU - 1; i++) {
    for (let j = 0; j < NV - 1; j++) {
      const a = i * NV + j, b = a + 1, c = a + NV, d = c + 1;
      idx[q++] = a; idx[q++] = c; idx[q++] = b;
      idx[q++] = b; idx[q++] = c; idx[q++] = d;
    }
  }
  return { pos, idx };
}

/** Une dos mallas (p. ej. superior + inferior en un solo archivo). */
export function concatMeshes(a: SynthMesh, b: SynthMesh): SynthMesh {
  const nva = a.pos.length / 3;
  const pos = new Float32Array(a.pos.length + b.pos.length);
  pos.set(a.pos);
  pos.set(b.pos, a.pos.length);
  const idx = new Uint32Array(a.idx.length + b.idx.length);
  idx.set(a.idx);
  for (let i = 0; i < b.idx.length; i++) idx[a.idx.length + i] = b.idx[i] + nva;
  return { pos, idx };
}

export function meshBox(m: SynthMesh): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.pos.length; i += 3) {
    for (let d = 0; d < 3; d++) {
      const v = Math.fround(m.pos[i + d]);
      if (v < min[d]) min[d] = v;
      if (v > max[d]) max[d] = v;
    }
  }
  return { min, max };
}

// ---------------------------------------------------------------------------
// PLY genérico
// ---------------------------------------------------------------------------

export type PlyType = "char" | "uchar" | "short" | "ushort" | "int" | "uint" | "float" | "double";
const SIZE: Record<PlyType, number> = { char: 1, uchar: 1, short: 2, ushort: 2, int: 4, uint: 4, float: 4, double: 8 };

export interface PlyScalarProp { name: string; type: PlyType; get: (i: number) => number }
export interface PlyListProp { name: string; countType: PlyType; itemType: PlyType; get: (i: number) => number[] }
export type PlyProp = PlyScalarProp | PlyListProp;
export interface PlyElementSpec { name: string; count: number; props: PlyProp[] }

export interface PlySpec {
  format: "ascii" | "binary_little_endian" | "binary_big_endian";
  comments?: string[];
  elements: PlyElementSpec[];
  /** "\n" (por defecto) o "\r\n". */
  eol?: string;
}

function isList(p: PlyProp): p is PlyListProp {
  return (p as PlyListProp).countType !== undefined;
}

function writeNum(dv: DataView, o: number, t: PlyType, v: number, le: boolean): number {
  switch (t) {
    case "char": dv.setInt8(o, v); break;
    case "uchar": dv.setUint8(o, v); break;
    case "short": dv.setInt16(o, v, le); break;
    case "ushort": dv.setUint16(o, v, le); break;
    case "int": dv.setInt32(o, v, le); break;
    case "uint": dv.setUint32(o, v, le); break;
    case "float": dv.setFloat32(o, v, le); break;
    case "double": dv.setFloat64(o, v, le); break;
  }
  return o + SIZE[t];
}

export function writePly(spec: PlySpec): Uint8Array {
  const eol = spec.eol ?? "\n";
  const lines = ["ply", `format ${spec.format} 1.0`, ...(spec.comments ?? []).map((c) => `comment ${c}`)];
  for (const el of spec.elements) {
    lines.push(`element ${el.name} ${el.count}`);
    for (const p of el.props) {
      lines.push(isList(p) ? `property list ${p.countType} ${p.itemType} ${p.name}` : `property ${p.type} ${p.name}`);
    }
  }
  lines.push("end_header");
  const header = new TextEncoder().encode(lines.join(eol) + eol);

  if (spec.format === "ascii") {
    const body: string[] = [];
    for (const el of spec.elements) {
      for (let i = 0; i < el.count; i++) {
        const parts: string[] = [];
        for (const p of el.props) {
          if (isList(p)) {
            const l = p.get(i);
            parts.push(String(l.length), ...l.map(String));
          } else {
            const v = p.get(i);
            parts.push(p.type === "float" || p.type === "double" ? String(Math.fround(v)) : String(v));
          }
        }
        body.push(parts.join(" "));
      }
    }
    const b = new TextEncoder().encode(body.join(eol) + eol);
    const out = new Uint8Array(header.length + b.length);
    out.set(header);
    out.set(b, header.length);
    return out;
  }

  const le = spec.format === "binary_little_endian";
  let size = 0;
  for (const el of spec.elements) {
    for (let i = 0; i < el.count; i++) {
      for (const p of el.props) {
        size += isList(p) ? SIZE[p.countType] + SIZE[p.itemType] * p.get(i).length : SIZE[p.type];
      }
    }
  }
  const out = new Uint8Array(header.length + size);
  out.set(header);
  const dv = new DataView(out.buffer);
  let o = header.length;
  for (const el of spec.elements) {
    for (let i = 0; i < el.count; i++) {
      for (const p of el.props) {
        if (isList(p)) {
          const l = p.get(i);
          o = writeNum(dv, o, p.countType, l.length, le);
          for (const v of l) o = writeNum(dv, o, p.itemType, v, le);
        } else o = writeNum(dv, o, p.type, p.get(i), le);
      }
    }
  }
  return out;
}

/** Color «encía/diente» determinista por vértice (uchar). */
export function synthColor(i: number): [number, number, number] {
  return i % 7 === 0 ? [200, 90, 100] : [236, 228, 210];
}

/** PLY exactamente con la cabecera de iTero (la del archivo de White Smile). */
export function iteroPly(m: SynthMesh): Uint8Array {
  const nv = m.pos.length / 3;
  const nf = m.idx.length / 3;
  return writePly({
    format: "binary_little_endian",
    comments: ["PLY generated by iTero software"],
    elements: [
      {
        name: "vertex",
        count: nv,
        props: [
          { name: "x", type: "float", get: (i) => m.pos[3 * i] },
          { name: "y", type: "float", get: (i) => m.pos[3 * i + 1] },
          { name: "z", type: "float", get: (i) => m.pos[3 * i + 2] },
          { name: "red", type: "uchar", get: (i) => synthColor(i)[0] },
          { name: "green", type: "uchar", get: (i) => synthColor(i)[1] },
          { name: "blue", type: "uchar", get: (i) => synthColor(i)[2] },
          { name: "nx", type: "float", get: () => 0 },
          { name: "ny", type: "float", get: () => 0 },
          { name: "nz", type: "float", get: () => 1 },
        ],
      },
      {
        name: "face",
        count: nf,
        props: [
          { name: "object", type: "int", get: (f) => f % 3 },
          { name: "vertex_indices", countType: "uchar", itemType: "int", get: (f) => [m.idx[3 * f], m.idx[3 * f + 1], m.idx[3 * f + 2]] },
        ],
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// STL y OBJ
// ---------------------------------------------------------------------------

/** STL binario. `header` (≤80 bytes) — muchos exportadores escriben «solid …». */
export function stlBinary(m: SynthMesh, header = "binary stl", padding = 0): Uint8Array {
  const nt = m.idx.length / 3;
  const out = new Uint8Array(84 + 50 * nt + padding);
  out.set(new TextEncoder().encode(header).subarray(0, 80));
  const dv = new DataView(out.buffer);
  dv.setUint32(80, nt, true);
  for (let t = 0; t < nt; t++) {
    let o = 84 + 50 * t + 12; // normal en cero (como muchos exportadores)
    for (let k = 0; k < 3; k++) {
      const v = m.idx[3 * t + k];
      dv.setFloat32(o, m.pos[3 * v], true);
      dv.setFloat32(o + 4, m.pos[3 * v + 1], true);
      dv.setFloat32(o + 8, m.pos[3 * v + 2], true);
      o += 12;
    }
  }
  return out;
}

export function stlAscii(m: SynthMesh, upper = false): Uint8Array {
  const nt = m.idx.length / 3;
  const L: string[] = ["solid synth"];
  for (let t = 0; t < nt; t++) {
    L.push("  facet normal 0 0 1", "    outer loop");
    for (let k = 0; k < 3; k++) {
      const v = m.idx[3 * t + k];
      L.push(`      vertex ${Math.fround(m.pos[3 * v])} ${Math.fround(m.pos[3 * v + 1])} ${Math.fround(m.pos[3 * v + 2])}`);
    }
    L.push("    endloop", "  endfacet");
  }
  L.push("endsolid synth");
  const s = L.join("\n") + "\n";
  return new TextEncoder().encode(upper ? s.toUpperCase() : s);
}

/** OBJ con un grupo por malla (índices 1-based globales, como Medit/exocad). */
export function objGroups(meshes: SynthMesh[], names: string[]): Uint8Array {
  const L: string[] = ["# synth obj", "mtllib none.mtl"];
  let base = 1;
  meshes.forEach((m, gi) => {
    L.push(`o ${names[gi] ?? `g${gi}`}`, `g ${names[gi] ?? `g${gi}`}`);
    for (let i = 0; i < m.pos.length; i += 3) {
      L.push(`v ${Math.fround(m.pos[i])} ${Math.fround(m.pos[i + 1])} ${Math.fround(m.pos[i + 2])}`);
    }
    for (let t = 0; t < m.idx.length; t += 3) {
      L.push(`f ${m.idx[t] + base} ${m.idx[t + 1] + base} ${m.idx[t + 2] + base}`);
    }
    base += m.pos.length / 3;
  });
  return new TextEncoder().encode(L.join("\n") + "\n");
}
