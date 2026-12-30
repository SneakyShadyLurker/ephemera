import { areaNormals, type BodyModel, inRegion, long } from "./model.ts";
import type { Vec } from "./vec.ts";
import type { Work } from "./work.ts";

/** Strands with every point worked out, for hair too short to swing. */
export interface Strands {
  count: number;
  /** Points of every strand, from root to tip. */
  points: number;
  /** Four numbers per point: x, y, z in metres, and how far along it lies. */
  at: Float32Array<ArrayBuffer>;
  /** Four per strand: a shade of its own, its place in the hair from 0, inmost, to 1, its lock's shade, and its width in metres. */
  own: Float32Array<ArrayBuffer>;
  /** Facial action offsets per beard follicle, sampled from its planting quad. */
  facialMotion?: Float32Array<ArrayBuffer>;
}

export function empty(count: number, points: number, thicker: number): Strands {
  const own = new Float32Array(4 * count);
  for (let i = 0; i < count; i++) own[4 * i + 3] = 0.000088 * thicker;
  return { count, points, at: new Float32Array(4 * count * points), own };
}

export interface Root {
  /** On the body, on the template, and the way the skin faces. */
  p: Vec;
  t: Vec;
  n: Vec;
}

/** Packed skin positions and area normals shared across scalp, beard and pubic planting. */
export interface SkinSurfaceData {
  readonly P: Float32Array;
  readonly N: Float32Array;
}

/** Computes packed 3-component skin coordinates and area-weighted vertex normals once per body. */
export function skinSurfaceData(model: BodyModel, skin: Float32Array): SkinSurfaceData {
  const { skinCount, skinQuads } = model;
  const P = new Float32Array(3 * skinCount);
  for (let v = 0; v < skinCount; v++) {
    const s4 = 4 * v;
    const p3 = 3 * v;
    P[p3] = skin[s4]!;
    P[p3 + 1] = skin[s4 + 1]!;
    P[p3 + 2] = skin[s4 + 2]!;
  }
  return { P, N: areaNormals(P, skinQuads, skinCount) };
}

export type SkinSurfaceSource = SkinSurfaceData | (() => SkinSurfaceData);

/** Plants roots over the skin, `chance` of a template point at a time. */
export function* plant(
  model: BodyModel,
  skin: Float32Array,
  count: number,
  chance: (t: Vec) => number,
  next: () => number,
  minY = 1.45,
  maxY = Infinity,
  surface?: SkinSurfaceSource,
  planted?: (root: number, quad: number, weights: readonly number[]) => void,
): Work<Root[]> {
  const { template: T, skinQuads: Q } = model;
  const hidden = inRegion(model, "ears", "mouth_sock", "eye_sockets");
  const resolved = typeof surface === "function" ? surface() : surface;
  const { P, N } = resolved ?? skinSurfaceData(model, skin);
  const patches: number[] = [];
  const sums: number[] = [];
  let total = 0;
  const probe: Vec = [0, 0, 0];
  for (let q = 0; q < Q.length; q += 4) {
    const v0 = Q[q]!;
    const v1 = Q[q + 1]!;
    const v2 = Q[q + 2]!;
    const v3 = Q[q + 3]!;
    if (hidden(v0) || hidden(v1) || hidden(v2) || hidden(v3)) continue;
    let some = false;
    for (let c = 0; c < 4; c++) {
      const v = Q[q + c]!;
      const ty = T[3 * v + 1]!;
      if (ty <= minY || ty >= maxY) continue;
      probe[0] = T[3 * v]!;
      probe[1] = ty;
      probe[2] = T[3 * v + 2]!;
      if (chance(probe) > 0) {
        some = true;
        break;
      }
    }
    if (!some) continue;
    const a = 3 * v0;
    const b = 3 * v1;
    const c = 3 * v2;
    const d = 3 * v3;
    const ux = P[c]! - P[a]!;
    const uy = P[c + 1]! - P[a + 1]!;
    const uz = P[c + 2]! - P[a + 2]!;
    const wx = P[d]! - P[b]!;
    const wy = P[d + 1]! - P[b + 1]!;
    const wz = P[d + 2]! - P[b + 2]!;
    const cx = uy * wz - uz * wy;
    const cy = uz * wx - ux * wz;
    const cz = ux * wy - uy * wx;
    total += long(cx, cy, cz) * 0.5;
    patches.push(q);
    sums.push(total);
  }
  yield;
  const roots: Root[] = [];
  if (patches.length === 0 || total <= 0) return roots;
  const lastPatch = sums.length - 1;
  for (let tries = 0; roots.length < count && tries < 6 * count; tries++) {
    if (tries % 4000 === 0) yield;
    const want = next() * total;
    let low = 0;
    let high = lastPatch;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sums[middle]! < want) low = middle + 1;
      else high = middle;
    }
    const q = patches[low]!;
    const u = next();
    const w = next();
    const s0 = (1 - u) * (1 - w);
    const s1 = u * (1 - w);
    const s2 = u * w;
    const s3 = (1 - u) * w;
    const a = 3 * Q[q]!;
    const b = 3 * Q[q + 1]!;
    const c = 3 * Q[q + 2]!;
    const d = 3 * Q[q + 3]!;
    const tx = s0 * T[a]! + s1 * T[b]! + s2 * T[c]! + s3 * T[d]!;
    const ty = s0 * T[a + 1]! + s1 * T[b + 1]! + s2 * T[c + 1]! + s3 * T[d + 1]!;
    const tz = s0 * T[a + 2]! + s1 * T[b + 2]! + s2 * T[c + 2]! + s3 * T[d + 2]!;
    probe[0] = tx;
    probe[1] = ty;
    probe[2] = tz;
    if (next() > chance(probe)) continue;
    const px = s0 * P[a]! + s1 * P[b]! + s2 * P[c]! + s3 * P[d]!;
    const py = s0 * P[a + 1]! + s1 * P[b + 1]! + s2 * P[c + 1]! + s3 * P[d + 1]!;
    const pz = s0 * P[a + 2]! + s1 * P[b + 2]! + s2 * P[c + 2]! + s3 * P[d + 2]!;
    const nx = s0 * N[a]! + s1 * N[b]! + s2 * N[c]! + s3 * N[d]!;
    const ny = s0 * N[a + 1]! + s1 * N[b + 1]! + s2 * N[c + 1]! + s3 * N[d + 1]!;
    const nz = s0 * N[a + 2]! + s1 * N[b + 2]! + s2 * N[c + 2]! + s3 * N[d + 2]!;
    const nl = long(nx, ny, nz) || 1;
    planted?.(roots.length, q, [s0, s1, s2, s3]);
    roots.push({
      p: [px, py, pz],
      t: [tx, ty, tz],
      n: [nx / nl, ny / nl, nz / nl],
    });
  }
  return roots;
}
