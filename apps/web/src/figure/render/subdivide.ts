import type { Work } from "../body/work.ts";

/** One Catmull-Clark step as a sparse matrix, so the GPU refines any body in a single pass. */
export interface Level {
  count: number;
  quads: Uint32Array<ArrayBuffer>;
  offset: Uint32Array<ArrayBuffer>;
  index: Uint32Array<ArrayBuffer>;
  weight: Float32Array<ArrayBuffer>;
}

/** How many mesh elements pass between two pauses. */
const BATCH = 6000;

export function* subdivide(quads: Uint32Array, n: number): Work<Level> {
  const faces = quads.length / 4;
  // Every edge once, found by its lower end: a chain of the edges that start there.
  const most = quads.length;
  const chain = new Int32Array(n).fill(-1);
  const after = new Int32Array(most);
  const low = new Uint32Array(most);
  const high = new Uint32Array(most);
  const left = new Uint32Array(most);
  const right = new Int32Array(most).fill(-1);
  const side = new Uint32Array(most);
  let edgeCount = 0;
  for (let i = 0; i < most; i++) {
    if (i % (4 * BATCH) === 0) yield;
    const a = quads[i]!;
    const b = quads[(i & ~3) + ((i + 1) & 3)]!;
    const from = Math.min(a, b);
    const to = Math.max(a, b);
    let e = chain[from]!;
    while (e >= 0 && high[e] !== to) e = after[e]!;
    if (e < 0) {
      e = edgeCount++;
      after[e] = chain[from]!;
      chain[from] = e;
      low[e] = from;
      high[e] = to;
      left[e] = i >> 2;
    } else right[e] = i >> 2;
    side[i] = e;
  }
  const count = n + edgeCount + faces;
  const valence = new Uint32Array(n);
  const rim = new Uint8Array(n);
  for (let e = 0; e < edgeCount; e++) {
    valence[low[e]!]!++;
    valence[high[e]!]!++;
    if (right[e]! < 0) {
      rim[low[e]!] = 1;
      rim[high[e]!] = 1;
    }
  }
  yield;
  const corners = new Uint32Array(n);
  for (let i = 0; i < most; i++) corners[quads[i]!]!++;

  // A vertex's row holds itself, then the far ends of its edges, then the far corners of its quads;
  // on the rim itself and the rim's two neighbours alone.
  const offset = new Uint32Array(count + 1);
  let size = 0;
  for (let v = 0; v < n; v++) {
    offset[v] = size;
    size += rim[v] !== 0 ? 3 : 1 + valence[v]! + corners[v]!;
  }
  const vertexSize = size;
  for (let e = 0; e < edgeCount; e++) {
    offset[n + e] = size;
    size += right[e]! < 0 ? 2 : 6;
  }
  for (let q = 0; q <= faces; q++) offset[n + edgeCount + q] = size + 4 * q;
  size += 4 * faces;
  const index = new Uint32Array(size);
  const weight = new Float32Array(size);
  const at = offset.slice(0, n);
  const put = (v: number, u: number, w: number) => {
    const k = at[v]!++;
    index[k] = u;
    weight[k] = w;
  };
  yield;
  for (let v = 0; v < n; v++) {
    const k = valence[v]!;
    // What its edges give it, and its quads: a quarter of each quad's mean is its own corner.
    const own = rim[v] !== 0 ? 0.75 : k !== 0 ? (k - 2) / k + (0.25 * corners[v]!) / k ** 2 : 1;
    put(v, v, own);
  }
  for (let e = 0; e < edgeCount; e++) {
    if (e % (2 * BATCH) === 0) yield;
    const a = low[e]!;
    const b = high[e]!;
    const outer = right[e]! < 0;
    // Two quads share an edge, and each counts its far end once more.
    if (rim[a] === 0) put(a, b, 1.5 / valence[a]! ** 2);
    else if (outer) put(a, b, 0.125);
    if (rim[b] === 0) put(b, a, 1.5 / valence[b]! ** 2);
    else if (outer) put(b, a, 0.125);
  }
  for (let i = 0; i < most; i++) {
    if (i % (4 * BATCH) === 0) yield;
    const v = quads[i]!;
    if (rim[v] === 0) put(v, quads[i ^ 2]!, 0.25 / valence[v]! ** 2);
  }

  let k = vertexSize;
  for (let e = 0; e < edgeCount; e++) {
    if (e % (2 * BATCH) === 0) yield;
    const a = low[e]!;
    const b = high[e]!;
    const outer = right[e]! < 0;
    index[k] = a;
    index[k + 1] = b;
    weight[k] = weight[k + 1] = outer ? 0.5 : 0.375;
    k += 2;
    if (outer) continue;
    for (let s = 0; s < 2; s++) {
      const q = 4 * (s === 0 ? left[e]! : right[e]!);
      for (let i = 0; i < 4; i++) {
        const u = quads[q + i]!;
        if (u === a || u === b) continue;
        index[k] = u;
        weight[k++] = 0.0625;
      }
    }
  }
  const out = new Uint32Array(16 * faces);
  for (let q = 0; q < faces; q++) {
    if (q % (2 * BATCH) === 0) yield;
    for (let i = 0; i < 4; i++) {
      index[k] = quads[4 * q + i]!;
      weight[k++] = 0.25;
      const to = 16 * q + 4 * i;
      out[to] = quads[4 * q + i]!;
      out[to + 1] = n + side[4 * q + i]!;
      out[to + 2] = n + edgeCount + q;
      out[to + 3] = n + side[4 * q + ((i + 3) & 3)]!;
    }
  }
  return { count, quads: out, offset, index, weight };
}

/** For each vertex, the quads around it. */
export function around(quads: Uint32Array, n: number) {
  const offset = new Uint32Array(n + 1);
  for (const v of quads) offset[v + 1]!++;
  for (let v = 0; v < n; v++) offset[v + 1]! += offset[v]!;
  const at = offset.slice(0, n);
  const face = new Uint32Array(quads.length);
  for (let i = 0; i < quads.length; i++) face[at[quads[i]!]!++] = i >> 2;
  return { offset, face };
}

export function triangles(quads: Uint32Array): Uint32Array<ArrayBuffer> {
  const out = new Uint32Array((quads.length / 4) * 6);
  for (let q = 0, k = 0; q < quads.length; q += 4, k += 6) {
    out[k] = out[k + 3] = quads[q]!;
    out[k + 1] = quads[q + 1]!;
    out[k + 2] = out[k + 4] = quads[q + 2]!;
    out[k + 5] = quads[q + 3]!;
  }
  return out;
}
