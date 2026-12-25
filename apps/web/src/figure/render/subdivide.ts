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
  const edges = new Map<number, number>();
  const ends: number[] = [];
  const left: number[] = [];
  const right: number[] = [];
  const side = new Uint32Array(quads.length);
  for (let i = 0; i < quads.length; i++) {
    if (i % BATCH === 0) yield;
    const a = quads[i]!;
    const b = quads[(i & ~3) + ((i + 1) & 3)]!;
    const key = a < b ? a * n + b : b * n + a;
    let e = edges.get(key);
    if (e === undefined) {
      e = left.length;
      edges.set(key, e);
      ends.push(a, b);
      left.push(i >> 2);
      right.push(-1);
    } else right[e] = i >> 2;
    side[i] = e;
  }
  const edgeCount = left.length;
  const count = n + edgeCount + faces;
  const valence = new Uint32Array(n);
  const rim = new Uint8Array(n);
  for (let e = 0; e < edgeCount; e++) {
    for (const v of [ends[2 * e]!, ends[2 * e + 1]!]) {
      valence[v]!++;
      if (right[e]! < 0) rim[v] = 1;
    }
  }
  // Vertex rows are gathered as small maps, edges and faces are written directly.
  const rows: Map<number, number>[] = [];
  const add = (v: number, u: number, w: number) => rows[v]!.set(u, (rows[v]!.get(u) ?? 0) + w);
  for (let v = 0; v < n; v++) {
    if (v % BATCH === 0) yield;
    const own = rim[v] ? 0.75 : valence[v] ? (valence[v]! - 2) / valence[v]! : 1;
    rows.push(new Map([[v, own]]));
  }
  for (let e = 0; e < edgeCount; e++) {
    if (e % BATCH === 0) yield;
    const a = ends[2 * e]!;
    const b = ends[2 * e + 1]!;
    for (const [v, u] of [
      [a, b],
      [b, a],
    ] as const) {
      if (!rim[v]) add(v, u, 1 / valence[v]! ** 2);
      else if (right[e]! < 0) add(v, u, 0.125);
    }
  }
  for (let i = 0; i < quads.length; i++) {
    if (i % BATCH === 0) yield;
    const v = quads[i]!;
    if (rim[v]) continue;
    for (let j = 0; j < 4; j++) add(v, quads[(i & ~3) + j]!, 0.25 / valence[v]! ** 2);
  }
  let size = 4 * faces;
  for (const row of rows) size += row.size;
  for (const other of right) size += other < 0 ? 2 : 6;
  const offset = new Uint32Array(count + 1);
  const index = new Uint32Array(size);
  const weight = new Float32Array(size);
  let k = 0;
  let r = 0;
  const put = (u: number, w: number) => {
    index[k] = u;
    weight[k++] = w;
  };
  for (const [v, row] of rows.entries()) {
    if (v % BATCH === 0) yield;
    for (const [u, w] of row) put(u, w);
    offset[++r] = k;
  }
  for (let e = 0; e < edgeCount; e++) {
    if (e % BATCH === 0) yield;
    const a = ends[2 * e]!;
    const b = ends[2 * e + 1]!;
    const outer = right[e]! < 0;
    put(a, outer ? 0.5 : 0.375);
    put(b, outer ? 0.5 : 0.375);
    for (const q of outer ? [] : [left[e]!, right[e]!]) {
      for (let i = 0; i < 4; i++) {
        const u = quads[4 * q + i]!;
        if (u !== a && u !== b) put(u, 0.0625);
      }
    }
    offset[++r] = k;
  }
  const out = new Uint32Array(16 * faces);
  for (let q = 0; q < faces; q++) {
    if (q % BATCH === 0) yield;
    for (let i = 0; i < 4; i++) put(quads[4 * q + i]!, 0.25);
    offset[++r] = k;
    for (let i = 0; i < 4; i++) {
      const at = 16 * q + 4 * i;
      out[at] = quads[4 * q + i]!;
      out[at + 1] = n + side[4 * q + i]!;
      out[at + 2] = n + edgeCount + q;
      out[at + 3] = n + side[4 * q + ((i + 3) & 3)]!;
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
  quads.forEach((v, i) => {
    face[at[v]!++] = i >> 2;
  });
  return { offset, face };
}

export function triangles(quads: Uint32Array): Uint32Array<ArrayBuffer> {
  const out = new Uint32Array((quads.length / 4) * 6);
  for (let q = 0, k = 0; q < quads.length; q += 4) {
    for (const i of [0, 1, 2, 0, 2, 3]) out[k++] = quads[q + i]!;
  }
  return out;
}
