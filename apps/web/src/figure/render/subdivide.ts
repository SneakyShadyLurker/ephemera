import type { Work } from "../body/work.ts";

/** One Catmull-Clark step as a sparse matrix, so the GPU refines any body in a single pass. */
export interface Level {
  count: number;
  quads: Uint32Array<ArrayBuffer>;
  offset: Uint32Array<ArrayBuffer>;
  index: Uint32Array<ArrayBuffer>;
  weight: Float32Array<ArrayBuffer>;
}

/** Result of a conforming regional Catmull-Clark refinement step: refined child quads plus watertight transition/unrefined triangles. */
export interface AdaptiveLevel extends Level {
  /** Unrefined and conforming transition triangles emitted from `mask[q] === 0` quads (strictly CCW, zero T-junctions). */
  frozenTris: Uint32Array<ArrayBuffer>;
  /** For each emitted child quad in `quads`, 1 if it sits strictly inside the refined interior (safe for a deeper level). */
  interiorChild: Uint8Array<ArrayBuffer>;
}

/** Ordered 1-ring of neighbour vertices around each vertex (bit 31 of the first entry flags an open fan). */
export interface VertexRings {
  readonly offset: Uint32Array<ArrayBuffer>;
  readonly vert: Uint32Array<ArrayBuffer>;
}

/** How many mesh elements pass between two pauses. */
const BATCH = 6000;

/** Applies one sparse Catmull-Clark refinement matrix to a 3-channel xyz buffer on CPU. */
export function applyLevel3(level: Level, src: Float32Array): Float32Array<ArrayBuffer> {
  const out = new Float32Array(level.count * 3);
  const { offset, index, weight, count } = level;
  for (let v = 0; v < count; v++) {
    let x = 0;
    let y = 0;
    let z = 0;
    const s = offset[v]!;
    const e = offset[v + 1]!;
    for (let i = s; i < e; i++) {
      const u3 = 3 * index[i]!;
      const w = weight[i]!;
      x += src[u3]! * w;
      y += src[u3 + 1]! * w;
      z += src[u3 + 2]! * w;
    }
    const v3 = 3 * v;
    out[v3] = x;
    out[v3 + 1] = y;
    out[v3 + 2] = z;
  }
  return out;
}

/**
 * Fold a small final refinement into its parent. Most rows already have
 * their final weights. Combining the rest once avoids copying every vertex
 * and allocating full-size GPU scratch for each animated attribute.
 */
export function* composeLevels(parent: Level, last: Level): Work<Level> {
  const { count, quads } = last;
  const offset = new Uint32Array(count + 1);
  const seen = new Uint32Array(parent.count);
  const pOff = parent.offset;
  const pIdx = parent.index;
  const pWt = parent.weight;
  const lOff = last.offset;
  const lIdx = last.index;
  const lWt = last.weight;
  // Count each coarse neighbour only once, even when several paths
  // through the parent stencil lead to it.
  for (let v = 0; v < count; v++) {
    if (v % (4 * BATCH) === 0) yield;
    const from = lOff[v]!,
      end = lOff[v + 1]!;
    let size = 0;
    if (end === from + 1) {
      const p = lIdx[from]!;
      size = pOff[p + 1]! - pOff[p]!;
    } else {
      for (let i = from; i < end; i++) {
        const p = lIdx[i]!;
        const pe = pOff[p + 1]!;
        for (let j = pOff[p]!; j < pe; j++) {
          const u = pIdx[j]!;
          if (seen[u] === v + 1) continue;
          seen[u] = v + 1;
          size++;
        }
      }
    }
    offset[v + 1] = offset[v]! + size;
  }
  const index = new Uint32Array(offset[count]!);
  const weight = new Float32Array(index.length);
  // Reuse the marks as one-based positions in the current output row.
  const slot = seen.fill(0);
  for (let v = 0; v < count; v++) {
    if (v % (4 * BATCH) === 0) yield;
    const from = lOff[v]!;
    const end = lOff[v + 1]!;
    const start = offset[v]!;
    if (end === from + 1) {
      const p = lIdx[from]!;
      const lw = lWt[from]!;
      const ps = pOff[p]!;
      const pe = pOff[p + 1]!;
      if (lw === 1) {
        for (let j = ps, at = start; j < pe; j++, at++) {
          index[at] = pIdx[j]!;
          weight[at] = pWt[j]!;
        }
      } else {
        for (let j = ps, at = start; j < pe; j++, at++) {
          index[at] = pIdx[j]!;
          weight[at] = lw * pWt[j]!;
        }
      }
      continue;
    }
    let at = start;
    for (let i = from; i < end; i++) {
      const p = lIdx[i]!;
      const lw = lWt[i]!;
      const pe = pOff[p + 1]!;
      for (let j = pOff[p]!; j < pe; j++) {
        const u = pIdx[j]!;
        if (slot[u]! <= start) {
          index[at++] = u;
          slot[u] = at;
        }
        weight[slot[u]! - 1]! += lw * pWt[j]!;
      }
    }
  }
  return { count, quads, offset, index, weight };
}

/**
 * Conforming regional Catmull-Clark refinement: subdivides quads with `mask[q] === 1`
 * into 4 child quads while emitting crack-free CCW transition triangles on adjacent
 * unrefined quads. When `allowed` is provided, only quads with `allowed[q] === 1` may
 * be refined (preventing any split along an outer boundary shared with an earlier level).
 */
export function* subdivideRegion(
  quads: Uint32Array,
  n: number,
  rawMask: Uint8Array,
  allowed?: Uint8Array,
): Work<AdaptiveLevel> {
  const faces = quads.length / 4;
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
  yield;

  // Determine which quads touch the open boundary of `quads` (cannot split edges shared with a coarser level).
  const openEdge = new Uint8Array(edgeCount);
  const quadBlocked = new Uint8Array(faces);
  if (allowed !== undefined) {
    for (let q = 0; q < faces; q++) {
      if (q % (8 * BATCH) === 0) yield;
      if (allowed[q] === 0) quadBlocked[q] = 1;
    }
  }
  for (let e = 0; e < edgeCount; e++) {
    if (e % (8 * BATCH) === 0) yield;
    if (right[e]! < 0) {
      openEdge[e] = 1;
      if (allowed !== undefined) quadBlocked[left[e]!] = 1;
    }
  }

  // Copy initial mask, respecting blocked quads.
  const mask = new Uint8Array(faces);
  for (let q = 0; q < faces; q++) {
    if (q % (8 * BATCH) === 0) yield;
    if (rawMask[q] !== 0 && quadBlocked[q] === 0) mask[q] = 1;
  }

  // Closure: no unrefined quad may have >= 3 split edges.
  // If a blocked quad would acquire >= 3 split edges, unmark its offending neighbors instead;
  // otherwise promote the unrefined quad into `mask`. Use a worklist over affected quads so
  // large regions converge in O(changed) rather than rescanning every quad repeatedly.
  const inQueue = new Uint8Array(faces);
  const cap = faces + 1;
  const queue = new Uint32Array(cap);
  let qHead = 0;
  let qTail = 0;
  const enqueue = (q: number) => {
    if (q >= 0 && mask[q] === 0 && inQueue[q] === 0) {
      inQueue[q] = 1;
      queue[qTail] = q;
      qTail = qTail + 1 === cap ? 0 : qTail + 1;
    }
  };
  for (let q = 0; q < faces; q++) {
    if (q % (2 * BATCH) === 0) yield;
    if (mask[q] !== 0) continue;
    let splits = 0;
    const q4 = 4 * q;
    for (let i = 0; i < 4; i++) {
      const e = side[q4 + i]!;
      const other = left[e] === q ? right[e]! : left[e]!;
      if (other >= 0 && mask[other] !== 0) splits++;
    }
    if (splits >= 3) enqueue(q);
  }
  let closureSteps = 0;
  while (qHead !== qTail) {
    if (++closureSteps % (2 * BATCH) === 0) yield;
    const q = queue[qHead]!;
    qHead = qHead + 1 === cap ? 0 : qHead + 1;
    inQueue[q] = 0;
    if (mask[q] !== 0) continue;
    let splits = 0;
    const q4 = 4 * q;
    for (let i = 0; i < 4; i++) {
      const e = side[q4 + i]!;
      const other = left[e] === q ? right[e]! : left[e]!;
      if (other >= 0 && mask[other] !== 0) splits++;
    }
    if (splits < 3) continue;
    if (quadBlocked[q] === 0) {
      mask[q] = 1;
      for (let i = 0; i < 4; i++) {
        const e = side[q4 + i]!;
        const other = left[e] === q ? right[e]! : left[e]!;
        enqueue(other);
      }
    } else {
      for (let i = 0; i < 4; i++) {
        const e = side[q4 + i]!;
        const other = left[e] === q ? right[e]! : left[e]!;
        if (other >= 0 && mask[other] !== 0) {
          mask[other] = 0;
          enqueue(other);
        }
      }
    }
  }
  yield;

  // Classify split edges (edges incident to at least one masked quad) and strictly interior vertices.
  const edgeSplit = new Uint8Array(edgeCount);
  const edgeNewIdx = new Int32Array(edgeCount).fill(-1);
  let splitEdges = 0;
  const valence = new Uint32Array(n);
  const rim = new Uint8Array(n);
  const touchMasked = new Uint8Array(n);
  const touchUnmasked = new Uint8Array(n);

  for (let e = 0; e < edgeCount; e++) {
    if (e % (2 * BATCH) === 0) yield;
    const a = low[e]!;
    const b = high[e]!;
    valence[a]!++;
    valence[b]!++;
    const mL = mask[left[e]!] !== 0;
    const hasR = right[e]! >= 0;
    const mR = hasR && mask[right[e]!] !== 0;
    if (!hasR) {
      rim[a] = 1;
      rim[b] = 1;
    }
    if (mL || mR) {
      edgeSplit[e] = 1;
      edgeNewIdx[e] = n + splitEdges++;
    }
  }
  const corners = new Uint32Array(n);
  let maskedFaces = 0;
  for (let q = 0; q < faces; q++) {
    if (q % (2 * BATCH) === 0) yield;
    const m = mask[q] !== 0;
    if (m) maskedFaces++;
    const q4 = 4 * q;
    for (let i = 0; i < 4; i++) {
      const v = quads[q4 + i]!;
      corners[v]!++;
      if (m) touchMasked[v] = 1;
      else touchUnmasked[v] = 1;
    }
  }
  yield;

  // A transition is not an open rim. Use the complete neighbouring ring
  // on both sides, as a uniform subdivision would. Only the next level
  // needs to distinguish a transition from a fully refined neighbourhood.
  const smoothVert = new Uint8Array(n);
  const interiorVert = new Uint8Array(n);
  for (let v = 0; v < n; v++) {
    if (v % (8 * BATCH) === 0) yield;
    if (touchMasked[v] !== 0 && rim[v] === 0 && valence[v]! > 0) {
      smoothVert[v] = 1;
      if (touchUnmasked[v] === 0) interiorVert[v] = 1;
    }
  }

  const faceNewIdx = new Int32Array(faces).fill(-1);
  let faceCursor = 0;
  for (let q = 0; q < faces; q++) {
    if (q % (8 * BATCH) === 0) yield;
    if (mask[q] !== 0) faceNewIdx[q] = n + splitEdges + faceCursor++;
  }
  const count = n + splitEdges + maskedFaces;

  // Build sparse refinement matrix CSR offsets.
  const offset = new Uint32Array(count + 1);
  let size = 0;
  for (let v = 0; v < n; v++) {
    if (v % (4 * BATCH) === 0) yield;
    offset[v] = size;
    size += smoothVert[v] !== 0 ? 1 + valence[v]! + corners[v]! : 1;
  }
  const vertexSize = size;
  for (let e = 0; e < edgeCount; e++) {
    if (e % (4 * BATCH) === 0) yield;
    if (edgeSplit[e] === 0) continue;
    offset[edgeNewIdx[e]!] = size;
    size += openEdge[e] === 0 ? 6 : 2;
  }
  for (let q = 0; q < maskedFaces; q++) {
    if (q % (8 * BATCH) === 0) yield;
    offset[n + splitEdges + q] = size + 4 * q;
  }
  size += 4 * maskedFaces;
  offset[count] = size;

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
    if (v % (4 * BATCH) === 0) yield;
    if (smoothVert[v] === 0) {
      put(v, v, 1);
    } else {
      const k = valence[v]!;
      put(v, v, (k - 2) / k + (0.25 * corners[v]!) / k ** 2);
    }
  }
  for (let e = 0; e < edgeCount; e++) {
    if (e % (2 * BATCH) === 0) yield;
    const a = low[e]!;
    const b = high[e]!;
    if (smoothVert[a] !== 0) put(a, b, 1.5 / valence[a]! ** 2);
    if (smoothVert[b] !== 0) put(b, a, 1.5 / valence[b]! ** 2);
  }
  for (let i = 0; i < most; i++) {
    if (i % (4 * BATCH) === 0) yield;
    const v = quads[i]!;
    if (smoothVert[v] !== 0) put(v, quads[i ^ 2]!, 0.25 / valence[v]! ** 2);
  }

  let k = vertexSize;
  for (let e = 0; e < edgeCount; e++) {
    if (e % (2 * BATCH) === 0) yield;
    if (edgeSplit[e] === 0) continue;
    const a = low[e]!;
    const b = high[e]!;
    const interior = openEdge[e] === 0;
    index[k] = a;
    index[k + 1] = b;
    weight[k] = weight[k + 1] = interior ? 0.375 : 0.5;
    k += 2;
    if (!interior) continue;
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

  // Emit child quads for masked quads and watertight CCW transition/unrefined triangles for unmasked quads.
  const childQuads = new Uint32Array(16 * maskedFaces);
  const interiorChild = new Uint8Array(4 * maskedFaces);
  // Each unmasked quad emits at most 4 transition triangles (12 vertex indices).
  const triScratch = new Uint32Array((faces - maskedFaces) * 12);
  let triLen = 0;
  let childQ = 0;
  for (let q = 0; q < faces; q++) {
    if (q % (2 * BATCH) === 0) yield;
    const q4 = 4 * q;
    if (mask[q] !== 0) {
      const fv = faceNewIdx[q]!;
      const allInnerVerts =
        interiorVert[quads[q4]!] !== 0 &&
        interiorVert[quads[q4 + 1]!] !== 0 &&
        interiorVert[quads[q4 + 2]!] !== 0 &&
        interiorVert[quads[q4 + 3]!] !== 0;
      for (let i = 0; i < 4; i++) {
        index[k] = quads[q4 + i]!;
        weight[k++] = 0.25;
        const to = 4 * childQ;
        childQuads[to] = quads[q4 + i]!;
        childQuads[to + 1] = edgeNewIdx[side[q4 + i]!]!;
        childQuads[to + 2] = fv;
        childQuads[to + 3] = edgeNewIdx[side[q4 + ((i + 3) & 3)]!]!;
        // Child quad is strictly interior for another level if none of its parent's corners touch the boundary.
        interiorChild[childQ] = allInnerVerts ? 1 : 0;
        childQ++;
      }
      continue;
    }

    const s0 = edgeSplit[side[q4]!] !== 0;
    const s1 = edgeSplit[side[q4 + 1]!] !== 0;
    const s2 = edgeSplit[side[q4 + 2]!] !== 0;
    const s3 = edgeSplit[side[q4 + 3]!] !== 0;
    const splitCount = Number(s0) + Number(s1) + Number(s2) + Number(s3);
    const v0 = quads[q4]!;
    const v1 = quads[q4 + 1]!;
    const v2 = quads[q4 + 2]!;
    const v3 = quads[q4 + 3]!;
    if (splitCount === 0) {
      triScratch[triLen++] = v0;
      triScratch[triLen++] = v1;
      triScratch[triLen++] = v2;
      triScratch[triLen++] = v0;
      triScratch[triLen++] = v2;
      triScratch[triLen++] = v3;
    } else if (splitCount === 1) {
      const rot = s0 ? 0 : s1 ? 1 : s2 ? 2 : 3;
      const a = quads[q4 + rot]!;
      const b = quads[q4 + ((rot + 1) & 3)]!;
      const c = quads[q4 + ((rot + 2) & 3)]!;
      const d = quads[q4 + ((rot + 3) & 3)]!;
      const m = edgeNewIdx[side[q4 + rot]!]!;
      triScratch[triLen++] = a;
      triScratch[triLen++] = m;
      triScratch[triLen++] = d;
      triScratch[triLen++] = m;
      triScratch[triLen++] = c;
      triScratch[triLen++] = d;
      triScratch[triLen++] = m;
      triScratch[triLen++] = b;
      triScratch[triLen++] = c;
    } else if (splitCount === 2) {
      if ((s0 && s2) || (s1 && s3)) {
        // Two opposite split edges -> 2 conforming sub-quads (4 CCW tris).
        const rot = s0 ? 0 : 1;
        const a = quads[q4 + rot]!;
        const b = quads[q4 + ((rot + 1) & 3)]!;
        const c = quads[q4 + ((rot + 2) & 3)]!;
        const d = quads[q4 + ((rot + 3) & 3)]!;
        const m0 = edgeNewIdx[side[q4 + rot]!]!;
        const m1 = edgeNewIdx[side[q4 + ((rot + 2) & 3)]!]!;
        triScratch[triLen++] = a;
        triScratch[triLen++] = m0;
        triScratch[triLen++] = m1;
        triScratch[triLen++] = a;
        triScratch[triLen++] = m1;
        triScratch[triLen++] = d;
        triScratch[triLen++] = m0;
        triScratch[triLen++] = b;
        triScratch[triLen++] = c;
        triScratch[triLen++] = m0;
        triScratch[triLen++] = c;
        triScratch[triLen++] = m1;
      } else {
        // Two adjacent split edges -> 4 CCW tris.
        const rot = s0 && s1 ? 0 : s1 && s2 ? 1 : s2 && s3 ? 2 : 3;
        const a = quads[q4 + rot]!;
        const b = quads[q4 + ((rot + 1) & 3)]!;
        const c = quads[q4 + ((rot + 2) & 3)]!;
        const d = quads[q4 + ((rot + 3) & 3)]!;
        const m0 = edgeNewIdx[side[q4 + rot]!]!;
        const m1 = edgeNewIdx[side[q4 + ((rot + 1) & 3)]!]!;
        triScratch[triLen++] = a;
        triScratch[triLen++] = m0;
        triScratch[triLen++] = d;
        triScratch[triLen++] = m0;
        triScratch[triLen++] = b;
        triScratch[triLen++] = m1;
        triScratch[triLen++] = m0;
        triScratch[triLen++] = m1;
        triScratch[triLen++] = d;
        triScratch[triLen++] = m1;
        triScratch[triLen++] = c;
        triScratch[triLen++] = d;
      }
    }
  }

  return {
    count,
    quads: childQuads,
    frozenTris: triScratch.slice(0, triLen),
    interiorChild,
    offset,
    index,
    weight,
  };
}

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

/** For each vertex, the triangles around it (paced generator so large meshes stay cancellable). */
export function* aroundTrisWork(
  tris: Uint32Array,
  n: number,
): Work<{ offset: Uint32Array; face: Uint32Array }> {
  const offset = new Uint32Array(n + 1);
  for (let i = 0; i < tris.length; i++) {
    if (i % (8 * BATCH) === 0) yield;
    offset[tris[i]! + 1]!++;
  }
  for (let v = 0; v < n; v++) {
    if (v % (8 * BATCH) === 0) yield;
    offset[v + 1]! += offset[v]!;
  }
  yield;
  const at = offset.slice(0, n);
  const face = new Uint32Array(tris.length);
  const triCount = tris.length / 3;
  for (let t = 0; t < triCount; t++) {
    if (t % (4 * BATCH) === 0) yield;
    const t3 = 3 * t;
    face[at[tris[t3]!]!++] = t;
    face[at[tris[t3 + 1]!]!++] = t;
    face[at[tris[t3 + 2]!]!++] = t;
  }
  return { offset, face };
}

/** For each vertex, the triangles around it. */
export function aroundTris(tris: Uint32Array, n: number) {
  const offset = new Uint32Array(n + 1);
  for (let i = 0; i < tris.length; i++) offset[tris[i]! + 1]!++;
  for (let v = 0; v < n; v++) offset[v + 1]! += offset[v]!;
  const at = offset.slice(0, n);
  const face = new Uint32Array(tris.length);
  const triCount = tris.length / 3;
  for (let t = 0; t < triCount; t++) {
    const t3 = 3 * t;
    face[at[tris[t3]!]!++] = t;
    face[at[tris[t3 + 1]!]!++] = t;
    face[at[tris[t3 + 2]!]!++] = t;
  }
  return { offset, face };
}

/**
 * For each vertex, the CCW-ordered 1-ring of adjacent vertices around it.
 * Closed manifold rings omit the repeated start vertex; open boundary fans set
 * bit 31 on their first entry so the normal kernel skips the closing edge.
 */
export function* vertexRingsWork(tris: Uint32Array, n: number): Work<VertexRings> {
  const headOff = new Uint32Array(n + 1);
  for (let i = 0; i < tris.length; i++) {
    if (i % (8 * BATCH) === 0) yield;
    headOff[tris[i]! + 1]!++;
  }
  for (let v = 0; v < n; v++) {
    if (v % (8 * BATCH) === 0) yield;
    headOff[v + 1]! += headOff[v]!;
  }
  yield;
  const cur = headOff.slice(0, n);
  const nextV = new Uint32Array(tris.length);
  const prevV = new Uint32Array(tris.length);
  const triCount = tris.length / 3;
  for (let t = 0; t < triCount; t++) {
    if (t % (4 * BATCH) === 0) yield;
    const t3 = 3 * t;
    const a = tris[t3]!;
    const b = tris[t3 + 1]!;
    const c = tris[t3 + 2]!;
    let k = cur[a]!++;
    nextV[k] = b;
    prevV[k] = c;
    k = cur[b]!++;
    nextV[k] = c;
    prevV[k] = a;
    k = cur[c]!++;
    nextV[k] = a;
    prevV[k] = b;
  }
  yield;
  const offset = new Uint32Array(n + 1);
  const vertTmp = new Uint32Array(tris.length + n);
  let outPos = 0;
  for (let v = 0; v < n; v++) {
    if (v % (4 * BATCH) === 0) yield;
    offset[v] = outPos;
    const s = headOff[v]!;
    const e = headOff[v + 1]!;
    const d = e - s;
    if (d === 0) continue;
    let startIdx = s;
    let isOpen = false;
    // Closed manifold rings contain every adjacent vertex once in `nextV` and once in `prevV`,
    // so an O(d) XOR+sum check skips the O(d^2) boundary search on 99.9% of vertices.
    let xorDiff = 0;
    let sumDiff = 0;
    for (let i = s; i < e; i++) {
      const nv = nextV[i]!;
      const pv = prevV[i]!;
      xorDiff ^= nv ^ pv;
      sumDiff = (sumDiff + nv - pv) | 0;
    }
    if (xorDiff !== 0 || sumDiff !== 0) {
      for (let i = s; i < e; i++) {
        const u = nextV[i]!;
        let hasPrev = false;
        for (let j = s; j < e; j++) {
          if (prevV[j] === u) {
            hasPrev = true;
            break;
          }
        }
        if (!hasPrev) {
          startIdx = i;
          isOpen = true;
          break;
        }
      }
    }
    const first = nextV[startIdx]!;
    vertTmp[outPos++] = isOpen ? (first | 0x80000000) >>> 0 : first;
    let curIdx = startIdx;
    let steps = 1;
    while (steps < d) {
      const target = prevV[curIdx]!;
      vertTmp[outPos++] = target;
      let found = -1;
      for (let j = s; j < e; j++) {
        if (nextV[j] === target) {
          found = j;
          break;
        }
      }
      if (found < 0) break;
      curIdx = found;
      steps++;
    }
    if (isOpen) vertTmp[outPos++] = prevV[curIdx]!;
  }
  offset[n] = outPos;
  const vert = outPos === vertTmp.length ? vertTmp : vertTmp.slice(0, outPos);
  return { offset, vert };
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
