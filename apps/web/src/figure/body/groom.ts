import type { FigureBeard, FigureHair, FigurePubic } from "@ephemera/core";
import { COLLIDER_CELL, COLLIDER_FAR, Collider } from "./collider.ts";
import { random } from "./face.ts";
import { areaNormals, type BodyModel, clamp, inRegion, long, mix, smooth } from "./model.ts";
import type { Work } from "./work.ts";

/*
 * Hair, strand by strand: roots planted along a hairline, a few hundred
 * guides combed and dropped onto the head and the shoulders, then tens of
 * thousands of strands between them, drawn into locks and curled.
 */

export type Vec = [number, number, number];

export interface Strands {
  count: number;
  /** Points of every strand, from root to tip. */
  points: number;
  /** Four numbers per point: x, y, z in metres, and how far along it lies. */
  at: Float32Array<ArrayBuffer>;
  /** Four per strand: a shade of its own, its place in the hair from 0, inmost, to 1, its lock's shade, and its width in metres. */
  own: Float32Array<ArrayBuffer>;
  /** Three vec4 offsets per beard follicle, sampled from its planting quad. */
  facialMotion?: Float32Array<ArrayBuffer>;
}

/** Sentinel lock index in `LooseHairPlan.strandIds` when a strand has no lock. */
export const NO_HAIR_LOCK = 0xffffffff;

/**
 * Compact guide-and-lock blueprint for loose scalp hair (~5 to 9 MB instead of 38 MB),
 * expandable identically on CPU (`expandLooseHairCpu`) or GPU compute (`expandLooseHairGpu`).
 */
export interface LooseHairPlan {
  readonly kind: "loose-plan";
  readonly count: number;
  readonly points: number;
  /** Packed vec4: `[0 .. lockBase)` holds root-relative guide offsets; `[lockBase ..)` holds lock triples `(pos, u, w)`. */
  readonly curves: Float32Array<ArrayBuffer>;
  readonly lockBase: number;
  /** Packed uvec4 per strand: `(g0, g1, g2, lockIdxOrNone)`. */
  readonly strandIds: Uint32Array<ArrayBuffer>;
  /** Packed 3 vec4s per strand: `(rootX, rootY, rootZ, totalLen)`, `(w0, w1, cut, depth)`, `(phase, stray, dx, dy)`. */
  readonly strandFloats: Float32Array<ArrayBuffer>;
  /** Four per strand: `(own, shadeDepth, lockShade, width)`. */
  readonly own: Float32Array<ArrayBuffer>;
  readonly collider: {
    readonly low: readonly [number, number, number];
    readonly size: readonly [number, number, number];
    readonly distance: Float32Array<ArrayBuffer>;
  };
  readonly params: {
    readonly body: number;
    readonly clump: number;
    readonly swing: number;
    readonly wave: number;
    readonly frizz: number;
    readonly stiff: number;
    readonly curlFactor: number;
  };
}

export type GroomedHair = Strands | LooseHairPlan;

export const isLooseHairPlan = (hair: GroomedHair): hair is LooseHairPlan =>
  "kind" in hair && hair.kind === "loose-plan";

/**
 * The hairline, as heights on the template by the angle around the head from
 * the front: over the forehead, the temples, around the ears, along the nape.
 */
export const HAIRLINE: readonly (readonly [angle: number, height: number])[] = [
  [0, 1.669],
  [20, 1.671],
  [36, 1.668],
  [50, 1.654],
  [62, 1.638],
  [72, 1.61],
  [80, 1.594],
  [90, 1.606],
  [104, 1.611],
  [116, 1.602],
  [128, 1.576],
  [142, 1.553],
  [180, 1.546],
];

/** How far inside the hairline a point of the template lies, in metres. */
function insideHair(x: number, y: number, z: number): number {
  const angle = (Math.atan2(Math.abs(x), z - 0.03) * 180) / Math.PI;
  const i = clamp(
    HAIRLINE.findIndex(([at]) => at > angle),
    1,
    HAIRLINE.length - 1,
  );
  const [from, low] = HAIRLINE[i - 1]!;
  const [to, high] = HAIRLINE[i]!;
  return y - mix(low, high, clamp((angle - from) / (to - from), 0, 1));
}

/** Where someone's head stands beside the template's: it is moved and scaled, never turned. */
class Head {
  readonly scale: number;
  private readonly own: Vec;
  private readonly template: Vec;

  constructor(model: BodyModel, skin: Float32Array) {
    const T = model.template;
    const own: Vec = [0, 0, 0];
    const template: Vec = [0, 0, 0];
    const skull: number[] = [];
    for (let v = 0; v < model.skinCount; v++) if (T[3 * v + 1]! > 1.56) skull.push(v);
    for (const v of skull) {
      for (let k = 0; k < 3; k++) {
        own[k]! += skin[4 * v + k]! / skull.length;
        template[k]! += T[3 * v + k]! / skull.length;
      }
    }
    let both = 0;
    let alone = 0;
    for (const v of skull) {
      for (let k = 0; k < 3; k++) {
        const t = T[3 * v + k]! - template[k]!;
        both += t * (skin[4 * v + k]! - own[k]!);
        alone += t * t;
      }
    }
    this.scale = both / alone;
    this.own = own;
    this.template = template;
  }

  toBody(t: Vec): Vec {
    return t.map((v, k) => this.own[k]! + this.scale * (v - this.template[k]!)) as Vec;
  }

  toTemplate(p: Vec): Vec {
    const inv = 1 / this.scale;
    return [
      this.template[0] + (p[0] - this.own[0]) * inv,
      this.template[1] + (p[1] - this.own[1]) * inv,
      this.template[2] + (p[2] - this.own[2]) * inv,
    ];
  }

  toTemplateX(px: number): number {
    return this.template[0] + (px - this.own[0]) / this.scale;
  }

  toTemplateY(py: number): number {
    return this.template[1] + (py - this.own[1]) / this.scale;
  }

  toTemplateZ(pz: number): number {
    return this.template[2] + (pz - this.own[2]) / this.scale;
  }
}

interface Root {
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
function* plant(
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

const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function unit(a: Vec): Vec {
  const l = long(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
const along = (a: Vec, b: Vec, t: number): Vec => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
];

/** Hair that has begun to fall goes on falling: a strand it slides off never lifts it again. */
function falling(way: Vec): Vec {
  return way[1] < -0.12 ? way : unit([way[0], -0.12 - 0.5 * Math.hypot(way[0], way[2]), way[2]]);
}

/** Moves one coordinate towards a place, a few millimetres at most. */
function nudge(p: Vec, axis: 0 | 2, to: number): void {
  p[axis] += clamp(to - p[axis], -0.008, 0.008);
}

/** The way a piece of a strand goes, held to a bend from the piece before it: hair never folds. */
function unfolded(way: Vec, before: Vec): Vec {
  const straight = dot(way, before);
  return straight > 0.8 ? way : unit(along(way, before, clamp(0.8 - straight, 0, 0.75)));
}

/** A curve as x, y, z of each point in turn. */
type Curve = Float32Array;
const point = (c: Curve, i: number): Vec => [c[3 * i]!, c[3 * i + 1]!, c[3 * i + 2]!];

/** Zero-allocation spatial index for one hair group's guides or locks. */
class FlatNear {
  private readonly count: number;
  private readonly ids: Int32Array;
  private readonly coords: Float32Array;
  private readonly invCell: number;
  private readonly minX: number;
  private readonly minY: number;
  private readonly minZ: number;
  private readonly nx: number;
  private readonly ny: number;
  private readonly nz: number;
  private readonly head: Int32Array | null;
  private readonly next: Int32Array | null;

  constructor(roots: readonly Root[], memberIds: readonly number[], cell: number) {
    const n = memberIds.length;
    this.count = n;
    this.ids = new Int32Array(n);
    this.coords = new Float32Array(3 * n);
    this.invCell = 1 / cell;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let k = 0; k < n; k++) {
      const id = memberIds[k]!;
      this.ids[k] = id;
      const p = roots[id]!.p;
      this.coords[3 * k] = p[0];
      this.coords[3 * k + 1] = p[1];
      this.coords[3 * k + 2] = p[2];
      // Compute bounds from the stored Float32 coordinates so Float32 rounding can never yield negative cells.
      const x = this.coords[3 * k]!;
      const y = this.coords[3 * k + 1]!;
      const z = this.coords[3 * k + 2]!;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    this.minX = minX;
    this.minY = minY;
    this.minZ = minZ;
    if (n <= 64) {
      this.nx = 0;
      this.ny = 0;
      this.nz = 0;
      this.head = null;
      this.next = null;
      return;
    }
    const nx = Math.max(1, Math.floor((maxX - minX) * this.invCell) + 1);
    const ny = Math.max(1, Math.floor((maxY - minY) * this.invCell) + 1);
    const nz = Math.max(1, Math.floor((maxZ - minZ) * this.invCell) + 1);
    this.nx = nx;
    this.ny = ny;
    this.nz = nz;
    const head = new Int32Array(nx * ny * nz).fill(-1);
    const next = new Int32Array(n);
    for (let k = 0; k < n; k++) {
      const cx = Math.max(
        0,
        Math.min(nx - 1, Math.floor((this.coords[3 * k]! - minX) * this.invCell)),
      );
      const cy = Math.max(
        0,
        Math.min(ny - 1, Math.floor((this.coords[3 * k + 1]! - minY) * this.invCell)),
      );
      const cz = Math.max(
        0,
        Math.min(nz - 1, Math.floor((this.coords[3 * k + 2]! - minZ) * this.invCell)),
      );
      const bucket = (cz * ny + cy) * nx + cx;
      next[k] = head[bucket]!;
      head[bucket] = k;
    }
    this.head = head;
    this.next = next;
  }

  /** Nearest member id, or -1 if empty. */
  find1(px: number, py: number, pz: number): number {
    const n = this.count;
    if (n === 0) return -1;
    const coords = this.coords;
    const ids = this.ids;
    const head = this.head;
    const next = this.next;
    if (head === null || next === null) {
      let best = -1;
      let bestD2 = Infinity;
      for (let k = 0; k < n; k++) {
        const dx = px - coords[3 * k]!;
        const dy = py - coords[3 * k + 1]!;
        const dz = pz - coords[3 * k + 2]!;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = ids[k]!;
        }
      }
      return best;
    }
    const { nx, ny, nz, invCell, minX, minY, minZ } = this;
    const ix = Math.floor((px - minX) * invCell);
    const iy = Math.floor((py - minY) * invCell);
    const iz = Math.floor((pz - minZ) * invCell);
    for (let reach = 1; reach <= 4; reach++) {
      const x0 = Math.max(0, ix - reach);
      const y0 = Math.max(0, iy - reach);
      const z0 = Math.max(0, iz - reach);
      const x1 = Math.min(nx - 1, ix + reach);
      const y1 = Math.min(ny - 1, iy + reach);
      const z1 = Math.min(nz - 1, iz + reach);
      let best = -1;
      let bestD2 = Infinity;
      for (let z = z0; z <= z1; z++) {
        const zOff = z * ny;
        for (let y = y0; y <= y1; y++) {
          const row = (zOff + y) * nx;
          for (let x = x0; x <= x1; x++) {
            for (let k = head[row + x]!; k !== -1; k = next[k]!) {
              const dx = px - coords[3 * k]!;
              const dy = py - coords[3 * k + 1]!;
              const dz = pz - coords[3 * k + 2]!;
              const d2 = dx * dx + dy * dy + dz * dz;
              if (d2 < bestD2) {
                bestD2 = d2;
                best = ids[k]!;
              }
            }
          }
        }
      }
      if (best !== -1) return best;
    }
    return -1;
  }

  /** Up to 3 nearest member ids and squared distances written into `outIdx`/`outD2`; returns count found (0..3). */
  find3(px: number, py: number, pz: number, outIdx: Int32Array, outD2: Float32Array): number {
    const n = this.count;
    if (n === 0) return 0;
    const coords = this.coords;
    const ids = this.ids;
    const head = this.head;
    const next = this.next;
    let i0 = -1;
    let i1 = -1;
    let i2 = -1;
    let d0 = Infinity;
    let d1 = Infinity;
    let d2 = Infinity;
    if (head === null || next === null) {
      for (let k = 0; k < n; k++) {
        const dx = px - coords[3 * k]!;
        const dy = py - coords[3 * k + 1]!;
        const dz = pz - coords[3 * k + 2]!;
        const dd = dx * dx + dy * dy + dz * dz;
        if (dd < d2) {
          const id = ids[k]!;
          if (dd < d1) {
            if (dd < d0) {
              i2 = i1;
              d2 = d1;
              i1 = i0;
              d1 = d0;
              i0 = id;
              d0 = dd;
            } else {
              i2 = i1;
              d2 = d1;
              i1 = id;
              d1 = dd;
            }
          } else {
            i2 = id;
            d2 = dd;
          }
        }
      }
      let found = 0;
      if (i0 !== -1) {
        outIdx[found] = i0;
        outD2[found++] = d0;
      }
      if (i1 !== -1) {
        outIdx[found] = i1;
        outD2[found++] = d1;
      }
      if (i2 !== -1) {
        outIdx[found] = i2;
        outD2[found++] = d2;
      }
      return found;
    }
    const { nx, ny, nz, invCell, minX, minY, minZ } = this;
    const ix = Math.floor((px - minX) * invCell);
    const iy = Math.floor((py - minY) * invCell);
    const iz = Math.floor((pz - minZ) * invCell);
    for (let reach = 1; reach <= 4; reach++) {
      i0 = i1 = i2 = -1;
      d0 = d1 = d2 = Infinity;
      const x0 = Math.max(0, ix - reach);
      const y0 = Math.max(0, iy - reach);
      const z0 = Math.max(0, iz - reach);
      const x1 = Math.min(nx - 1, ix + reach);
      const y1 = Math.min(ny - 1, iy + reach);
      const z1 = Math.min(nz - 1, iz + reach);
      for (let z = z0; z <= z1; z++) {
        const zOff = z * ny;
        for (let y = y0; y <= y1; y++) {
          const row = (zOff + y) * nx;
          for (let x = x0; x <= x1; x++) {
            for (let k = head[row + x]!; k !== -1; k = next[k]!) {
              const dx = px - coords[3 * k]!;
              const dy = py - coords[3 * k + 1]!;
              const dz = pz - coords[3 * k + 2]!;
              const dd = dx * dx + dy * dy + dz * dz;
              if (dd < d2) {
                const id = ids[k]!;
                if (dd < d1) {
                  if (dd < d0) {
                    i2 = i1;
                    d2 = d1;
                    i1 = i0;
                    d1 = d0;
                    i0 = id;
                    d0 = dd;
                  } else {
                    i2 = i1;
                    d2 = d1;
                    i1 = id;
                    d1 = dd;
                  }
                } else {
                  i2 = id;
                  d2 = dd;
                }
              }
            }
          }
        }
      }
      if (i2 !== -1) break;
    }
    let found = 0;
    if (i0 !== -1) {
      outIdx[found] = i0;
      outD2[found++] = d0;
    }
    if (i1 !== -1) {
      outIdx[found] = i1;
      outD2[found++] = d1;
    }
    if (i2 !== -1) {
      outIdx[found] = i2;
      outD2[found++] = d2;
    }
    return found;
  }
}

function buildGroupNear(
  roots: readonly Root[],
  groups: Uint8Array,
  cell: number,
): readonly FlatNear[] {
  const buckets: [number[], number[], number[], number[]] = [[], [], [], []];
  for (let i = 0; i < roots.length; i++) buckets[groups[i]!]!.push(i);
  return buckets.map((ids) => new FlatNear(roots, ids, cell));
}

/** How a head of hair is cut, combed and drawn, from its description. */
interface Cut {
  points: number;
  count: number;
  /** Metres between scalp and the outermost strand, once clear of the roots. */
  body: number;
  /** 0 loose strands to 1 one tight lock. */
  clump: number;
  /** Strands to a lock. */
  lock: number;
  /** Metres a curl swings and the length of one turn. */
  swing: number;
  wave: number;
  frizz: number;
  /** 0 falls by its weight, 1 stands as combed. */
  stiff: number;
  /** Where the part runs, on the template; null for hair without one. */
  part: number | null;
}

function cutOf(hair: FigureHair): Cut {
  const { length, curl, volume, mess, tie, locks } = hair;
  const coily = curl > 0.85;
  const curly = curl > 0.5;
  const short = length < 0.14;
  const base = {
    body:
      (short ? Math.min(0.02, 0.24 * length + 0.002) : 0.0045 + 0.013 * volume) * (1 + 0.5 * curl),
    frizz: 0.0004 + 0.0014 * mess + (coily ? 0.0018 : 0),
    stiff: clamp(1 - (length - 0.03) / 0.14, 0, 1),
    part:
      hair.parting === "back" || coily || (short && curly)
        ? null
        : hair.parting === "side"
          ? 0.034
          : 0,
  };
  if (locks) {
    return {
      ...base,
      points: 34,
      count: 42_000,
      clump: 0.975,
      lock: 170,
      frizz: 0.0007,
      swing: 0.0014,
      wave: 0.045,
    };
  }
  if (length < 0.02) {
    return { ...base, points: 5, count: 90_000, clump: 0, lock: 60, swing: 0, wave: 1 };
  }
  if (coily) {
    return {
      ...base,
      body: base.body + 0.05 * length,
      stiff: 1,
      points: 34,
      count: 52_000,
      clump: 0.35,
      lock: 26,
      swing: 0.0042,
      wave: 0.0125,
    };
  }
  if (curly) {
    return {
      ...base,
      points: clamp(Math.round(length * 125), 22, 56),
      count: short ? 60_000 : 36_000,
      clump: 0.86,
      lock: 42,
      swing: short ? 0.005 : 0.0098,
      wave: short ? 0.024 : 0.036,
    };
  }
  const wavy = curl > 0.2;
  return {
    ...base,
    points: short ? 12 : tie !== "loose" ? 40 : wavy ? 44 : 30,
    count: short ? 84_000 : wavy ? 54_000 : 72_000,
    clump: wavy ? 0.5 : 0.3 + 0.1 * mess,
    lock: 46,
    swing: wavy ? 0.0062 * (curl / 0.36) : 0.0009 + 0.0022 * curl,
    wave: 0.088,
  };
}

/** Which guides a strand may lie between: those of its side of the part, or of the fringe. */
type Group = number;
const FRINGE = 3;

/** Where hair is gathered, on the template, by how it is worn. */
const TIES: Readonly<Record<Exclude<FigureHair["tie"], "loose">, readonly Vec[]>> = {
  ponytail: [[0, 1.638, -0.088]],
  bun: [[0, 1.652, -0.082]],
  braid: [[0, 1.578, -0.068]],
  twintails: [
    [0.088, 1.642, -0.014],
    [-0.088, 1.642, -0.014],
  ],
  braids: [
    [0.074, 1.566, -0.026],
    [-0.074, 1.566, -0.026],
  ],
};
/** Points of a tied strand that lie on the scalp, before the tie. */
const TO_TIE = 11;

class Groomer {
  private readonly head: Head;
  private readonly skin: Collider;
  private readonly hair: FigureHair;
  private readonly cut: Cut;
  private readonly next: () => number;

  constructor(head: Head, skin: Collider, hair: FigureHair, next: () => number) {
    this.head = head;
    this.skin = skin;
    this.hair = hair;
    this.cut = cutOf(hair);
    this.next = next;
  }

  /** The strand's length: shorter at the sides and the nape where the cut is. */
  private lengthAt({ t }: Root, group: Group): number {
    const { length, sides } = this.hair;
    if (group === FRINGE) return 0.056 + 1.5 * Math.max(0, insideHair(...t));
    return mix(sides, length, smooth(1.6, 1.685, t[1]));
  }

  groupOf({ t }: Root): Group {
    const [x, , z] = t;
    if (this.hair.fringe && z > 0.05 && Math.abs(x) < 0.056 && insideHair(...t) < 0.03)
      return FRINGE;
    if (this.cut.part === null || z < -0.03) return 0;
    return x > this.cut.part ? 1 : 2;
  }

  /** The way the comb leaves a root lying, along the skin. */
  private comb({ t, n }: Root, group: Group): Vec {
    const [x, , z] = t;
    const front = smooth(-0.06, 0.05, z);
    const side = group === 1 ? 1 : group === 2 ? -1 : 0;
    const raw: Vec =
      group === FRINGE
        ? [x, -0.3, 1]
        : this.cut.stiff > 0.35 && side !== 0
          ? [side * 0.55 * front, -0.15, 0.35 * front - 0.2]
          : side === 0
            ? this.hair.parting !== "back" && this.cut.part === null
              ? [x * 1.5, -0.2 - 0.4 * (1 - front), 0.7 * front - 0.2]
              : // Down where the head turns away behind: a comb straight back would point nowhere there.
                [x * 1.2, front - 1.1, -front]
            : [side * (0.25 + 0.95 * front), -0.3, -0.42];
    const out = dot(raw, n);
    return unit([raw[0] - out * n[0], raw[1] - out * n[1], raw[2] - out * n[2]]);
  }

  /** Keeps a point off the skin by `gap`. */
  private clear(p: Vec, gap: number): void {
    const d = this.skin.read(p[0], p[1], p[2], gap);
    if (d >= gap) return;
    const push = Math.min(0.03, gap - d);
    for (let k = 0; k < 3; k++) p[k]! += push * this.skin.away[k]!;
  }

  /**
   * Where long hair goes as it falls: beside the face, never over it, and
   * past the shoulders in front or behind, never lying across them. `free`
   * runs from 0 at the root to 1 once a strand is clear of it.
   */
  private steer(p: Vec, side: number, ahead: boolean, free: number): void {
    const { scale } = this.head;
    const x = this.head.toTemplateX(p[0]);
    const y = this.head.toTemplateY(p[1]);
    const z = this.head.toTemplateZ(p[2]);
    const middle = p[0] - x * scale;
    const back = p[2] - z * scale;
    const up = (y - 1.55) / 0.165;
    const room = 1 - up * up;
    // Off the forehead and along the temples, back from the cheeks.
    if (z > 0.02 && room > 0) {
      const wide = 0.08 * Math.sqrt(room) * free * scale;
      if ((p[0] - middle) * side < wide) nudge(p, 0, middle + side * wide);
      const most = mix(mix(0.095, 0.066, smooth(1.5, 1.56, y)), 0.15, smooth(1.625, 1.68, y));
      if (z > most) nudge(p, 2, back + mix(z, most, free) * scale);
    }
    const most = mix(mix(0.13, 0.104, smooth(1.63, 1.56, y)), 0.084, smooth(1.52, 1.36, y)) * scale;
    nudge(p, 0, middle + clamp(p[0] - middle, -most, most));
    const low = smooth(1.66, 1.4, y);
    if (low === 0) return;
    if (ahead) nudge(p, 2, Math.max(p[2], back + mix(-0.1, 0.055, low) * scale));
    else nudge(p, 2, Math.min(p[2], back + mix(0.06, -0.108, low) * scale));
  }

  /** Bends the way a strand grows along the head, back to it where it would leave in a straight line. */
  private hug(d: Vec, at: Vec, body: number, hold: number): void {
    const { away } = this.skin;
    const far = this.skin.read(at[0], at[1], at[2]);
    if (far > 0.05) return;
    const out = d[0] * away[0]! + d[1] * away[1]! + d[2] * away[2]!;
    const back = Math.max(0, out) + 12 * clamp(far - body, 0, 0.05);
    for (let k = 0; k < 3; k++) d[k]! -= hold * back * away[k]!;
    d.splice(0, 3, ...unit(d));
  }

  /** One guide of loose hair: laid out from its root, then dropped to rest. */
  guide(root: Root, group: Group): Curve {
    if (group === FRINGE) return this.fringe(root);
    const { points, body, stiff } = this.cut;
    const curl = this.hair.curl;
    // Curls take up length: what is left hangs shorter.
    const length = this.lengthAt(root, group) * (1 - 0.32 * curl * (curl > 0.85 ? 1.5 : 1));
    const step = length / (points - 1);
    const comb = this.comb(root, group);
    const stand = curl > 0.85 ? 1.8 : mix(0.16 + 0.24 * this.hair.volume, 0.95, stiff);
    const lay = unit([0, 1, 2].map((k) => comb[k]! + stand * root.n[k]!) as Vec);
    const [x, , z] = root.t;
    const side = group === 1 ? 1 : group === 2 ? -1 : Math.sign(x || 1);
    const steered = stiff < 0.6;
    // Hair by the part crosses the head before it falls.
    const crossing =
      group === 0 || !steered
        ? 0
        : Math.max(0, 0.075 - Math.abs(x - (this.cut.part ?? 0))) * smooth(0, 0.08, z);
    // Broad, even rear-crown dome lift (avoids flat top or double-hump beside the front center part).
    const crownDome = 0.0045 * smooth(1.64, 1.705, root.t[1]) * smooth(0.07, -0.02, z);
    const layer = body * mix(0.32, 1, smooth(1.56, 1.69, root.t[1])) + crownDome;
    const settle = (p: Vec, i: number) => {
      const s = i * step;
      this.clear(p, 0.0015 + layer * smooth(0, 0.065, s));
      if (steered) this.steer(p, side, z > 0.052, smooth(0, 0.05 + 0.5 * crossing, s));
    };
    const falls = steered ? Math.ceil((0.06 + crossing) / step) : points;
    const curve = new Float32Array(3 * points);
    curve.set(root.p);
    let at = root.p;
    for (let i = 1; i < points; i++) {
      const s = i * step;
      const fall =
        (1 - stiff) * smooth(0.012 + crossing, 0.09 + crossing, s) +
        0.5 * stiff * (curl > 0.85 ? 0 : s / (length || 1));
      const lift = lay.map((v, k) => v + 0.8 * comb[k]! * smooth(0, 0.03, s)) as Vec;
      const d = unit(along(unit(lift), [0, -1, 0], fall));
      if (steered) this.hug(d, at, layer, smooth(0.006, 0.04, s));
      at = [at[0] + step * d[0], at[1] + step * d[1], at[2] + step * d[2]];
      settle(at, i);
      const last = point(curve, i - 1);
      const free = unit(sub(at, last));
      const way = i >= falls ? falling(free) : free;
      at = [last[0] + step * way[0], last[1] + step * way[1], last[2] + step * way[2]];
      curve.set(at, 3 * i);
    }
    if (stiff < 0.9) this.drop(curve, step, settle, falls, stiff);
    return curve;
  }

  /**
   * Lets a curve sink to rest, its root held, at an even step and off the skin;
   * from its point `falls` on it only goes down. It carries no speed from turn to turn, which would tangle it.
   */
  private drop(
    c: Curve,
    step: number,
    settle: (p: Vec, i: number) => void,
    falls: number,
    stiff: number,
  ): void {
    const points = c.length / 3;
    const laid = c.slice();
    const pull = 0.0014 * (1 - 0.8 * stiff);
    const p: Vec = [0, 0, 0];
    for (let turn = 0; turn < 28; turn++) {
      let wx = c[3]! - c[0]!;
      let wy = c[4]! - c[1]!;
      let wz = c[5]! - c[2]!;
      const wl = long(wx, wy, wz) || 1;
      wx /= wl;
      wy /= wl;
      wz /= wl;
      for (let i = 2; i < points; i++) {
        const prev = 3 * (i - 1);
        const cur = 3 * i;
        const ax = c[prev]!;
        const ay = c[prev + 1]!;
        const az = c[prev + 2]!;
        const keep = stiff * 0.5 * (1 - i / points);
        p[0] = c[cur]! + keep * (laid[cur]! - c[cur]!);
        p[1] = c[cur + 1]! - pull + keep * (laid[cur + 1]! - (c[cur + 1]! - pull));
        p[2] = c[cur + 2]! + keep * (laid[cur + 2]! - c[cur + 2]!);
        settle(p, i);
        let nx = p[0] - ax;
        let ny = p[1] - ay;
        let nz = p[2] - az;
        let nl = long(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;
        const straight = nx * wx + ny * wy + nz * wz;
        if (straight <= 0.8) {
          const blend = clamp(0.8 - straight, 0, 0.75);
          nx = nx + (wx - nx) * blend;
          ny = ny + (wy - ny) * blend;
          nz = nz + (wz - nz) * blend;
          nl = long(nx, ny, nz) || 1;
          nx /= nl;
          ny /= nl;
          nz /= nl;
        }
        if (i >= falls && ny >= -0.12) {
          ny = -0.12 - 0.5 * Math.sqrt(nx * nx + nz * nz);
          nl = long(nx, ny, nz) || 1;
          nx /= nl;
          ny /= nl;
          nz /= nl;
        }
        wx = nx;
        wy = ny;
        wz = nz;
        c[cur] = ax + wx * step;
        c[cur + 1] = ay + wy * step;
        c[cur + 2] = az + wz * step;
      }
    }
  }

  /** From one point to another around the skull rather than through it, `gap` metres off the skin. */
  private across(from: Vec, to: Vec, points: number, gap: (u: number) => number): Vec[] {
    const centre = this.head.toBody([0, 1.61, 0.022]);
    const start = unit([from[0] - centre[0], from[1] - centre[1], from[2] - centre[2]]);
    const end = unit([to[0] - centre[0], to[1] - centre[1], to[2] - centre[2]]);
    const a = Math.hypot(from[0] - centre[0], from[1] - centre[1], from[2] - centre[2]);
    const b = Math.hypot(to[0] - centre[0], to[1] - centre[1], to[2] - centre[2]);
    const angle = Math.max(1e-3, Math.acos(clamp(dot(start, end), -1, 1)));
    return Array.from({ length: points }, (_, i) => {
      const u = i / (points - 1);
      const s = Math.sin((1 - u) * angle) / Math.sin(angle);
      const e = Math.sin(u * angle) / Math.sin(angle);
      const r = mix(a, b, u);
      const p = [0, 1, 2].map((k) => centre[k]! + r * (s * start[k]! + e * end[k]!)) as Vec;
      if (i > 0) this.clear(p, gap(u));
      return p;
    });
  }

  /** A strand of a fringe, combed straight down to the brows. */
  private fringe({ p, t }: Root): Curve {
    const { points, body } = this.cut;
    const x = t[0] * 1.12;
    const low = 1.6285 - 0.012 * smooth(0.036, 0.06, Math.abs(x)) + 0.004 * (this.next() - 0.5);
    const tip = this.head.toBody([x, low, 0.128 - 9 * x * x]);
    for (let i = 0; i < 5; i++) this.clear(tip, 0.004);
    const own = this.next();
    const line = this.across(
      p,
      tip,
      points,
      (u) => 0.001 + (0.002 + 0.7 * body * own) * smooth(0, 0.4, u),
    );
    return Float32Array.from(line.flat());
  }

  /** The middle line of gathered hair, hanging from its tie. */
  private tail(tie: Vec, points: number, length: number, radius: number): Curve {
    const side = Math.sign(tie[0]) * (Math.abs(tie[0]) > 0.03 ? 1 : 0);
    const curve = new Float32Array(3 * points);
    const step = length / (points - 1);
    const braid = this.hair.tie === "braid" || this.hair.tie === "braids";
    const out: Vec = unit(
      side === 0 ? [0, braid ? -0.6 : 0.25, -1] : [side, braid ? -0.8 : 0.1, braid ? 0.35 : -0.25],
    );
    const settle = (p: Vec, i: number) => this.clear(p, 0.003 + radius * smooth(0, 0.05, i * step));
    let at = tie;
    let way = out;
    for (let i = 0; i < points; i++) {
      curve.set(at, 3 * i);
      const last = at;
      const d = along(out, [0, -1, 0], smooth(0, 0.07, i * step));
      at = [0, 1, 2].map((k) => last[k]! + step * d[k]!) as Vec;
      settle(at, i + 1);
      way = unfolded(unit(sub(at, last)), way);
      at = [0, 1, 2].map((k) => last[k]! + step * way[k]!) as Vec;
    }
    this.drop(curve, step, settle, Math.ceil(0.07 / step), 0);
    return curve;
  }

  /** Writes a skull-hugging arc directly into `outAt` starting at `outOffset` (4 floats per point). */
  private acrossInto(
    centre: Vec,
    from: Vec,
    to: Vec,
    points: number,
    totalPoints: number,
    depth: number,
    outAt: Float32Array,
    outOffset: number,
  ): void {
    const fx = from[0] - centre[0];
    const fy = from[1] - centre[1];
    const fz = from[2] - centre[2];
    const tx = to[0] - centre[0];
    const ty = to[1] - centre[1];
    const tz = to[2] - centre[2];
    const a = Math.hypot(fx, fy, fz) || 1;
    const b = Math.hypot(tx, ty, tz) || 1;
    const sx = fx / a;
    const sy = fy / a;
    const sz = fz / a;
    const ex = tx / b;
    const ey = ty / b;
    const ez = tz / b;
    const angle = Math.max(1e-3, Math.acos(clamp(sx * ex + sy * ey + sz * ez, -1, 1)));
    const invSin = 1 / Math.sin(angle);
    const invP = 1 / (points - 1);
    const invTotal = 1 / (totalPoints - 1);
    const skin = this.skin;
    const away = skin.away;
    for (let i = 0; i < points; i++) {
      const u = i * invP;
      const s = Math.sin((1 - u) * angle) * invSin;
      const e = Math.sin(u * angle) * invSin;
      const r = a + (b - a) * u;
      let px = centre[0] + r * (s * sx + e * ex);
      let py = centre[1] + r * (s * sy + e * ey);
      let pz = centre[2] + r * (s * sz + e * ez);
      if (i > 0 && u < 1) {
        const gap = 0.0012 + (0.003 + 0.0085 * depth) * smooth(0, 0.35, u);
        const d = skin.read(px, py, pz, gap);
        if (d < gap) {
          const push = Math.min(0.03, gap - d);
          px += push * away[0]!;
          py += push * away[1]!;
          pz += push * away[2]!;
        }
      }
      const o = outOffset + 4 * i;
      outAt[o] = px;
      outAt[o + 1] = py;
      outAt[o + 2] = pz;
      outAt[o + 3] = i * invTotal;
    }
  }

  /** Every strand, gathered at its nearest tie and going on as tail, bun or braid. */
  *tied(roots: readonly Root[]): Work<Strands> {
    const { tie, length, volume } = this.hair;
    if (tie === "loose") throw new Error("Loose hair has no tie");
    const { points, count, frizz, swing, wave } = this.cut;
    const left = points - TO_TIE;
    const rest = Math.max(0.09, length - 0.13);
    const thick = 0.017 + 0.012 * volume;
    const ties = TIES[tie].map((t) => this.head.toBody(t));
    const share = 1 / Math.sqrt(ties.length);
    const tails = ties.map((t) => {
      const curve = this.tail(t, 64, rest, thick * share);
      return { curve, frames: frames(curve) };
    });
    const out = empty(roots.length, points, 90_000 / count);
    const outAt = out.at;
    const outOwn = out.own;
    const centre = this.head.toBody([0, 1.61, 0.022]);
    const headMidX = this.head.toBody([0, 0, 0])[0];
    const invTotal = 1 / (points - 1);
    const invWave = (2 * Math.PI) / wave;
    const isBraid = tie === "braid" || tie === "braids";
    const isBun = tie === "bun";
    const bunBack = unit([0, 0.35, -1]);
    const bunUp = cross([1, 0, 0], bunBack);
    const bunRing = 0.0205 + 0.25 * thick;
    const bunTubeBase = 0.013 + 0.3 * thick;
    for (let i = 0; i < roots.length; i++) {
      if (i % 600 === 0) yield;
      const root = roots[i]!;
      const at = ties.length === 1 || root.p[0] > headMidX ? 0 : 1;
      const depth = Math.sqrt(this.next());
      const group = this.groupOf(root);
      const own = this.next();
      const baseOff = 4 * i * points;
      if (group === FRINGE) {
        const curve = this.guide(root, group);
        for (let p = 0; p < points; p++) {
          const o = baseOff + 4 * p;
          outAt[o] = curve[3 * p]!;
          outAt[o + 1] = curve[3 * p + 1]!;
          outAt[o + 2] = curve[3 * p + 2]!;
          outAt[o + 3] = p * invTotal;
        }
      } else {
        const { curve, frames: turned } = tails[at]!;
        const tiePos = ties[at]!;
        const angle = 2 * Math.PI * this.next();
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);
        const reach = Math.sqrt(this.next());
        const cut = 1 - 0.16 * this.next() ** 2;
        const strand = Math.floor(3 * this.next());
        const phase = 2 * Math.PI * own;
        this.acrossInto(centre, root.p, tiePos, TO_TIE, points, depth, outAt, baseOff);
        const curvePts = curve.length / 3;
        const maxJ = curvePts - 2;
        const angleBin = 3 * Math.floor(angle * 3);
        const braidScale = thick / 0.023;
        const bunTube = bunTubeBase * (0.35 + 0.65 * reach);
        for (let p = 0; p < left; p++) {
          const s = ((p + 1) / left) * cut;
          const o = baseOff + 4 * (TO_TIE + p);
          if (isBun) {
            const turn = angle + s * 2 * Math.PI * 1.35;
            const twist = 2.4 * angle + s * 5;
            const r = (bunRing + bunTube * Math.cos(twist)) * smooth(-0.03, 0.12, s);
            const lift = 0.018 + 0.9 * bunTube * Math.sin(twist);
            const ct = Math.cos(turn);
            const st = Math.sin(turn);
            outAt[o] = tiePos[0] + r * (ct + st * bunUp[0]) + lift * bunBack[0];
            outAt[o + 1] = tiePos[1] + r * (st * bunUp[1]) + lift * bunBack[1];
            outAt[o + 2] = tiePos[2] + r * (st * bunUp[2]) + lift * bunBack[2];
            outAt[o + 3] = (TO_TIE + p) * invTotal;
            continue;
          }
          const f = s * (curvePts - 1);
          const j = Math.min(maxJ, Math.floor(f));
          const frac = f - j;
          const j3 = 3 * j;
          const mx = curve[j3]! + (curve[j3 + 3]! - curve[j3]!) * frac;
          const my = curve[j3 + 1]! + (curve[j3 + 4]! - curve[j3 + 1]!) * frac;
          const mz = curve[j3 + 2]! + (curve[j3 + 5]! - curve[j3 + 2]!) * frac;
          const frame = turned[j]!;
          const u = frame[0];
          const w = frame[1];
          const m = s * rest;
          let a: number;
          let b: number;
          let r = thick * share * reach;
          if (isBraid) {
            const turn = (2 * Math.PI * m) / 0.062 + (2 * Math.PI * strand) / 3;
            const tuft = smooth(rest - 0.055, rest - 0.045, m);
            const slim = 1 - 0.45 * s;
            a = 0.0125 * Math.sin(turn) * (1 - tuft) * slim * braidScale;
            b = 0.0072 * Math.sin(2 * turn) * (1 - tuft) * slim * braidScale;
            r = mix(0.0098 * reach * slim * braidScale, 0.011 * reach, tuft) * smooth(0, 0.012, m);
          } else {
            r *= smooth(-0.02, 0.09, m) * (1 - 0.72 * smooth(0.45, 1, s));
            const turn = m * invWave + phase * 0.25 + 4 * at + angleBin;
            const grown = smooth(0.02, 0.1, m);
            a = swing * Math.sin(turn) * grown;
            b = 0.6 * swing * Math.cos(turn) * grown;
          }
          a += r * cosA + frizz * Math.sin(m * 45 + phase);
          b += r * sinA + frizz * Math.cos(m * 52 + 2 * phase);
          outAt[o] = mx + a * u[0] + b * w[0];
          outAt[o + 1] = my + a * u[1] + b * w[1];
          outAt[o + 2] = mz + a * u[2] + b * w[2];
          outAt[o + 3] = (TO_TIE + p) * invTotal;
        }
      }
      outOwn[4 * i] = own;
      outOwn[4 * i + 1] = mix(0.45, 1, depth);
      outOwn[4 * i + 2] = (i * 0.618) % 1;
    }
    return out;
  }

  /** Builds a compact blueprint for loose hair (guides, locks, per-strand weights & RNG params). */
  *loosePlan(roots: readonly Root[]): Work<LooseHairPlan> {
    const { points, count, body, clump, lock, swing, wave, frizz, stiff } = this.cut;
    const { next } = this;
    const guideCount0 = Math.min(900, roots.length);
    const guideRoots = roots.slice(0, guideCount0);
    const guideGroups = new Uint8Array(guideCount0);
    const guides: Curve[] = [];
    for (let i = 0; i < guideCount0; i++) {
      if (i % 12 === 0) yield;
      const root = guideRoots[i]!;
      const g = this.groupOf(root);
      guideGroups[i] = g;
      guides.push(this.guide(root, g));
    }
    const nearGuides = buildGroupNear(guideRoots, guideGroups, 0.014);
    const idxScratch = new Int32Array(3);
    const d2Scratch = new Float32Array(3);

    const followInto = (root: Root, group: Group): Curve => {
      const found = nearGuides[group]!.find3(
        root.p[0],
        root.p[1],
        root.p[2],
        idxScratch,
        d2Scratch,
      );
      if (found === 0) return this.guide(root, group);
      const curve = new Float32Array(3 * points);
      let sum = 0;
      for (let j = 0; j < found; j++) sum += 1 / (d2Scratch[j]! + 4e-6);
      const invSum = 1 / sum;
      for (let j = 0; j < found; j++) {
        const guide = guides[idxScratch[j]!]!;
        const w = invSum / (d2Scratch[j]! + 4e-6);
        for (let k = 0; k < curve.length; k++) curve[k]! += w * guide[k]!;
      }
      const dx = root.p[0] - curve[0]!;
      const dy = root.p[1] - curve[1]!;
      const dz = root.p[2] - curve[2]!;
      for (let p = 0; p < points; p++) {
        curve[3 * p]! += dx;
        curve[3 * p + 1]! += dy;
        curve[3 * p + 2]! += dz;
      }
      return curve;
    };

    const lockCount = Math.ceil(roots.length / lock);
    const lockRoots = roots.slice(900, 900 + lockCount);
    const lockGroups = new Uint8Array(lockRoots.length);
    const locks: {
      curve: Curve;
      frames: [Vec, Vec][];
      phase: number;
      shade: number;
    }[] = [];
    for (let i = 0; i < lockRoots.length; i++) {
      if (i % 60 === 0) yield;
      const root = lockRoots[i]!;
      const group = this.groupOf(root);
      lockGroups[i] = group;
      const curve = followInto(root, group);
      locks.push({
        curve,
        frames: frames(curve),
        phase: 2 * Math.PI * next(),
        shade: next(),
      });
    }
    const nearLocks = buildGroupNear(lockRoots, lockGroups, 0.008);

    const nStrands = roots.length;
    const strandIds = new Uint32Array(4 * nStrands);
    const strandFloats = new Float32Array(12 * nStrands);
    const own = new Float32Array(4 * nStrands);
    const width = (0.000088 * 90_000) / count;
    const extraGuides: Curve[] = [];

    for (let i = 0; i < nStrands; i++) {
      if (i % 1500 === 0) yield;
      const root = roots[i]!;
      const rx = root.p[0];
      const ry = root.p[1];
      const rz = root.p[2];
      const group = this.groupOf(root);
      const found = nearGuides[group]!.find3(rx, ry, rz, idxScratch, d2Scratch);
      let g0: number;
      let g1: number;
      let g2: number;
      let w0: number;
      let w1: number;
      if (found === 0) {
        g0 = guides.length + extraGuides.length;
        extraGuides.push(this.guide(root, group));
        g1 = g0;
        g2 = g0;
        w0 = 1;
        w1 = 0;
      } else {
        const s0 = 1 / (d2Scratch[0]! + 4e-6);
        const s1 = found > 1 ? 1 / (d2Scratch[1]! + 4e-6) : 0;
        const s2 = found > 2 ? 1 / (d2Scratch[2]! + 4e-6) : 0;
        const invSum = 1 / (s0 + s1 + s2);
        g0 = idxScratch[0]!;
        g1 = found > 1 ? idxScratch[1]! : g0;
        g2 = found > 2 ? idxScratch[2]! : g0;
        w0 = s0 * invSum;
        w1 = s1 * invSum;
      }
      const lockIdx = nearLocks[group]!.find1(rx, ry, rz);
      const mine = lockIdx >= 0 ? locks[lockIdx] : undefined;
      const depth = Math.sqrt(next());
      const ownVal = next();
      const stray = ownVal > 0.975 ? 1 + 2.5 * next() : 1;
      const cut = 1 - (group === FRINGE ? 0.12 : 0.17) * next() ** 1.6;
      const phase = (mine?.phase ?? 0) + (1 - clump) * 1.6 * (ownVal - 0.5);
      const total = this.lengthAt(root, group);
      const dx = next() - 0.5;
      const dy = next() - 0.5;

      const idOff = 4 * i;
      strandIds[idOff] = g0;
      strandIds[idOff + 1] = g1;
      strandIds[idOff + 2] = g2;
      strandIds[idOff + 3] = lockIdx >= 0 ? lockIdx : NO_HAIR_LOCK;

      const fOff = 12 * i;
      strandFloats[fOff] = rx;
      strandFloats[fOff + 1] = ry;
      strandFloats[fOff + 2] = rz;
      strandFloats[fOff + 3] = total;
      strandFloats[fOff + 4] = w0;
      strandFloats[fOff + 5] = w1;
      strandFloats[fOff + 6] = cut;
      strandFloats[fOff + 7] = depth;
      strandFloats[fOff + 8] = phase;
      strandFloats[fOff + 9] = stray;
      strandFloats[fOff + 10] = dx;
      strandFloats[fOff + 11] = dy;

      own[idOff] = ownVal;
      own[idOff + 1] = mix(0.35, 1, depth);
      own[idOff + 2] = mine?.shade ?? 0.5;
      own[idOff + 3] = width;
    }

    const totalGuides = guides.length + extraGuides.length;
    const lockBase = totalGuides * points;
    const totalVec4 = lockBase + locks.length * points * 3;
    const curves = new Float32Array(4 * totalVec4);
    for (let g = 0; g < totalGuides; g++) {
      const curve = g < guides.length ? guides[g]! : extraGuides[g - guides.length]!;
      const x0 = curve[0]!;
      const y0 = curve[1]!;
      const z0 = curve[2]!;
      const base = g * points;
      for (let p = 0; p < points; p++) {
        const o = 4 * (base + p);
        curves[o] = curve[3 * p]! - x0;
        curves[o + 1] = curve[3 * p + 1]! - y0;
        curves[o + 2] = curve[3 * p + 2]! - z0;
      }
    }
    for (let l = 0; l < locks.length; l++) {
      const { curve, frames: lockFrames } = locks[l]!;
      const base = lockBase + l * points * 3;
      for (let p = 0; p < points; p++) {
        const o = 4 * (base + 3 * p);
        curves[o] = curve[3 * p]!;
        curves[o + 1] = curve[3 * p + 1]!;
        curves[o + 2] = curve[3 * p + 2]!;
        const frame = lockFrames[p]!;
        const u = frame[0];
        const w = frame[1];
        curves[o + 4] = u[0];
        curves[o + 5] = u[1];
        curves[o + 6] = u[2];
        curves[o + 8] = w[0];
        curves[o + 9] = w[1];
        curves[o + 10] = w[2];
      }
    }

    return {
      kind: "loose-plan",
      count: nStrands,
      points,
      curves,
      lockBase,
      strandIds,
      strandFloats,
      own,
      collider: {
        low: this.skin.low,
        size: this.skin.size,
        distance: this.skin.distance,
      },
      params: {
        body,
        clump,
        swing,
        wave,
        frizz,
        stiff,
        curlFactor: this.hair.curl > 0.5 ? 1 : 0.35,
      },
    };
  }
}

/** Expands a `LooseHairPlan` to full vertex buffers on the CPU with zero inner-loop allocations. */
export function expandLooseHairCpu(plan: LooseHairPlan): Strands {
  const { count, points, curves, lockBase, strandIds, strandFloats, own, collider, params } = plan;
  const { body, clump, swing, wave, frizz, stiff, curlFactor } = params;
  const { low, size, distance } = collider;
  const [lowX, lowY, lowZ] = low;
  const [sizeX, sizeY, sizeZ] = size;
  const maxX = sizeX - 1;
  const maxY = sizeY - 1;
  const maxZ = sizeZ - 1;
  const back = sizeX * sizeY;
  const invCell = 1 / COLLIDER_CELL;
  const at = new Float32Array(4 * count * points);
  const invP = 1 / (points - 1);
  const maxJ = points - 2;
  const tight = clump > 0.9;
  const togetherEnd = tight ? 0.12 : 0.75;
  const spread2 = 2 * (tight ? 0.0036 : 0.0025 + 0.004 * (1 - clump));
  const grownEnd = stiff > 0.5 ? 0.02 : 0.075;
  const invWave = (2 * Math.PI) / wave;

  for (let i = 0; i < count; i++) {
    const idOff = 4 * i;
    const g0 = strandIds[idOff]! * points;
    const g1 = strandIds[idOff + 1]! * points;
    const g2 = strandIds[idOff + 2]! * points;
    const lockIdx = strandIds[idOff + 3]!;
    const hasLock = lockIdx !== NO_HAIR_LOCK;
    const lockStartBase = hasLock ? lockBase + lockIdx * points * 3 : 0;

    const fOff = 12 * i;
    const rx = strandFloats[fOff]!;
    const ry = strandFloats[fOff + 1]!;
    const rz = strandFloats[fOff + 2]!;
    const total = strandFloats[fOff + 3]!;
    const w0 = strandFloats[fOff + 4]!;
    const w1 = strandFloats[fOff + 5]!;
    const w2 = 1 - w0 - w1;
    const cut = strandFloats[fOff + 6]!;
    const depth = strandFloats[fOff + 7]!;
    const phase = strandFloats[fOff + 8]!;
    const stray = strandFloats[fOff + 9]!;
    const dx = strandFloats[fOff + 10]!;
    const dy = strandFloats[fOff + 11]!;
    const swirl = 2 * Math.PI * own[idOff]!;
    const sinkScale = (1 - depth) * body;
    const frizzStray = frizz * stray;
    const strandBase = 4 * i * points;

    for (let p = 0; p < points; p++) {
      const u = p * invP;
      const s = u * cut;
      const f = s * (points - 1);
      const j = Math.min(maxJ, Math.floor(f));
      const frac = f - j;
      const oneMinus = 1 - frac;

      const o00 = 4 * (g0 + j);
      const o10 = 4 * (g1 + j);
      const o20 = 4 * (g2 + j);
      const d0x = w0 * curves[o00]! + w1 * curves[o10]! + w2 * curves[o20]!;
      const d0y = w0 * curves[o00 + 1]! + w1 * curves[o10 + 1]! + w2 * curves[o20 + 1]!;
      const d0z = w0 * curves[o00 + 2]! + w1 * curves[o10 + 2]! + w2 * curves[o20 + 2]!;
      const d1x = w0 * curves[o00 + 4]! + w1 * curves[o10 + 4]! + w2 * curves[o20 + 4]!;
      const d1y = w0 * curves[o00 + 5]! + w1 * curves[o10 + 5]! + w2 * curves[o20 + 5]!;
      const d1z = w0 * curves[o00 + 6]! + w1 * curves[o10 + 6]! + w2 * curves[o20 + 6]!;
      let ax = rx + d0x * oneMinus + d1x * frac;
      let ay = ry + d0y * oneMinus + d1y * frac;
      let az = rz + d0z * oneMinus + d1z * frac;

      const m = s * total;
      const sunk = sinkScale * smooth(0, 0.07, m);
      if (sunk > 0) {
        const cx = (ax - lowX) * invCell;
        const cy = (ay - lowY) * invCell;
        const cz = (az - lowZ) * invCell;
        const ci = Math.floor(cx);
        const cj = Math.floor(cy);
        const ck = Math.floor(cz);
        if (ci >= 0 && cj >= 0 && ck >= 0 && ci < maxX && cj < maxY && ck < maxZ) {
          const fu = cx - ci;
          const fv = cy - cj;
          const fw = cz - ck;
          const o = (ck * sizeY + cj) * sizeX + ci;
          const a = distance[o]!;
          const b = distance[o + 1]!;
          const c = distance[o + sizeX]!;
          const d = distance[o + sizeX + 1]!;
          const e = distance[o + back]!;
          const ff = distance[o + back + 1]!;
          const g = distance[o + back + sizeX]!;
          const h = distance[o + back + sizeX + 1]!;
          const x00 = a + (b - a) * fu;
          const x10 = c + (d - c) * fu;
          const x01 = e + (ff - e) * fu;
          const x11 = g + (h - g) * fu;
          const y0 = x00 + (x10 - x00) * fv;
          const y1 = x01 + (x11 - x01) * fv;
          const dist = y0 + (y1 - y0) * fw;
          if (dist < 0.055 && dist < COLLIDER_FAR) {
            const gx =
              ((b - a) * (1 - fv) + (d - c) * fv) * (1 - fw) +
              ((ff - e) * (1 - fv) + (h - g) * fv) * fw;
            const gy = (x10 - x00) * (1 - fw) + (x11 - x01) * fw;
            const gz = y1 - y0;
            const gl = Math.hypot(gx, gy, gz);
            if (gl > 1e-9) {
              const push = Math.min(sunk, Math.max(0, dist - 0.001)) / gl;
              ax -= gx * push;
              ay -= gy * push;
              az -= gz * push;
            }
          }
        }
      }

      if (hasLock) {
        const together = clump * smooth(0.02, togetherEnd, tight ? m : s);
        const lo = 4 * (lockStartBase + 3 * j);
        const loNext = lo + 12;
        const midX = curves[lo]! * oneMinus + curves[loNext]! * frac;
        const midY = curves[lo + 1]! * oneMinus + curves[loNext + 1]! * frac;
        const midZ = curves[lo + 2]! * oneMinus + curves[loNext + 2]! * frac;
        const ux = curves[lo + 4]!;
        const uy = curves[lo + 5]!;
        const uz = curves[lo + 6]!;
        const wx = curves[lo + 8]!;
        const wy = curves[lo + 9]!;
        const wz = curves[lo + 10]!;
        const grown = smooth(0.006, grownEnd, m);
        const turn = m * invWave + phase;
        const wild = frizzStray * smooth(0.004, 0.05, m);
        const ca =
          swing * grown * Math.sin(turn) +
          wild * (Math.sin(m * 38 + swirl) + 0.5 * Math.sin(m * 85 + 3 * swirl));
        const cb =
          swing * grown * (curlFactor * Math.cos(turn)) +
          wild * (Math.cos(m * 45 + 2 * swirl) + 0.5 * Math.cos(m * 78 + swirl));
        const gX = midX + spread2 * (dx * ux + dy * wx);
        const gY = midY + spread2 * (dx * uy + dy * wy);
        const gZ = midZ + spread2 * (dx * uz + dy * wz);
        ax = ax + (gX - ax) * together + ca * wx + cb * ux;
        ay = ay + (gY - ay) * together + ca * wy + cb * uy;
        az = az + (gZ - az) * together + ca * wz + cb * uz;
      }

      const outOff = strandBase + 4 * p;
      at[outOff] = ax;
      at[outOff + 1] = ay;
      at[outOff + 2] = az;
      at[outOff + 3] = u;
    }
  }
  return { count, points, at, own };
}

/** Two directions across a curve at each of its points, turning no more than it does. */
function frames(curve: Curve): [Vec, Vec][] {
  const points = curve.length / 3;
  let across: Vec = [1, 0, 0];
  return Array.from({ length: points }, (_, i) => {
    const a = point(curve, Math.max(0, i - 1));
    const b = point(curve, Math.min(points - 1, i + 1));
    const t = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const lean = dot(across, t);
    const flat: Vec = [across[0] - lean * t[0], across[1] - lean * t[1], across[2] - lean * t[2]];
    across = Math.hypot(...flat) < 0.05 ? unit(cross(t, [0, 0, 1])) : unit(flat);
    return [across, cross(t, across)];
  });
}

function empty(count: number, points: number, thicker: number): Strands {
  const own = new Float32Array(4 * count);
  for (let i = 0; i < count; i++) own[4 * i + 3] = 0.000088 * thicker;
  return { count, points, at: new Float32Array(4 * count * points), own };
}

/** Prepares scalp hair for WebGPU (compact `LooseHairPlan` for loose styles, `Strands` for tied). */
export function* prepareHair(
  model: BodyModel,
  skin: Float32Array,
  hair: FigureHair,
  seed: number,
  surface?: SkinSurfaceSource,
): Work<GroomedHair | null> {
  if (hair.length <= 0) return null;
  const next = random(seed ^ 0x9e3779b9);
  const head = new Head(model, skin);
  const crown = head.toBody([0, 1.708, 0])[1];
  const collider = yield* Collider.create(model, skin, Math.max(0.5, crown - hair.length - 0.12));
  const roots = yield* plant(
    model,
    skin,
    cutOf(hair).count,
    (t) => {
      const d = insideHair(...t);
      // Soft feathered hairline transition (delicate baby hairs right along the forehead/temple margin).
      return (
        0.18 * smooth(-0.0045, 0.001, d) * (1 - smooth(0.002, 0.009, d)) + smooth(-0.001, 0.0085, d)
      );
    },
    next,
    1.45,
    Infinity,
    surface,
  );
  const groomer = new Groomer(head, collider, hair, next);
  return yield* hair.tie === "loose" ? groomer.loosePlan(roots) : groomer.tied(roots);
}

/** Combs the hair of someone's head onto CPU buffers; null for a bald one. */
export function* groom(
  model: BodyModel,
  skin: Float32Array,
  hair: FigureHair,
  seed: number,
): Work<Strands | null> {
  const prepared = yield* prepareHair(model, skin, hair, seed);
  if (prepared === null) return null;
  return isLooseHairPlan(prepared) ? expandLooseHairCpu(prepared) : prepared;
}

/** How much beard grows at a point of the template, by its cut. */
const BEARD_AREAS: Partial<
  Record<FigureBeard, { length: number; area: (x: number, y: number) => number }>
> = {
  moustache: { length: 0.013, area: (x, y) => (y > 1.543 && y < 1.555 && x < 0.03 ? 1 : 0) },
  goatee: {
    length: 0.02,
    area: (x, y) =>
      x < 0.028 && (y < 1.519 || y > 1.543) && y > 1.482 && y < 1.555
        ? 1
        : x < 0.034 && x > 0.027 && y > 1.5 && y < 1.545
          ? 0.8
          : 0,
  },
  short: { length: 0.0062, area: () => 1 },
  full: { length: 0.032, area: () => 1 },
};

/** Grows a man's beard; null for a shave or stubble, which the skin itself shows. */
export function* growBeard(
  model: BodyModel,
  skin: Float32Array,
  beard: FigureBeard,
  seed: number,
  surface?: SkinSurfaceSource,
): Work<Strands | null> {
  const cut = BEARD_AREAS[beard];
  if (cut === undefined) return null;
  const next = random(seed ^ 0x51f15e);
  const count = beard === "full" ? 24_000 : beard === "short" ? 18_000 : 7000;
  const motion = new Float32Array(12 * count);
  const lips = (x: number, y: number) => x < 0.027 && y > 1.5235 && y < 1.5435;
  const beardDensityAt = ([x0, y, z]: Vec): number => {
    const x = Math.abs(x0);
    if (z < 0.02 || lips(x, y) || (x < 0.019 && y > 1.5545)) return 0;
    // Anatomically sculpted cheek line: dips gracefully from sideburn/zygoma down toward mouth corner
    // then rises cleanly over a continuous upper-lip mustache, with tight feathered cheek & neck fade.
    const mouthCornerDip = 0.022 * Math.exp(-(((x - 0.045) / 0.024) ** 2));
    const mustachePeak = 0.009 * Math.exp(-((x / 0.022) ** 2));
    const cheekLine =
      1.552 +
      mustachePeak -
      mouthCornerDip +
      0.24 * Math.max(0, x - 0.045) +
      0.48 * Math.max(0, 0.05 - z);
    // Natural chin-to-neck contour fading softly under the mandibular edge.
    const jaw = 1.474 + 0.52 * Math.max(0, 0.1 - z) - 0.008 * Math.exp(-((x / 0.032) ** 2));
    const underLipGap =
      1 -
      0.72 *
        smooth(0.024, 0.009, x) *
        smooth(1.524, 1.515, y) *
        smooth(1.503, 1.512, y) *
        (1 - Math.exp(-((x / 0.007) ** 2)));
    return (
      cut.area(x, y) *
      underLipGap *
      smooth(cheekLine + 0.008, cheekLine - 0.014, y) *
      smooth(jaw - 0.006, jaw + 0.024, y)
    );
  };
  const roots = yield* plant(
    model,
    skin,
    count,
    beardDensityAt,
    next,
    1.44,
    1.58,
    surface,
    (root, quad, weights) => {
      for (let k = 0; k < 3; k++) {
        const action = model.facial.actions[k]!;
        for (let j = 0; j < 4; j++) {
          const v = model.skinQuads[quad + j]!;
          for (let axis = 0; axis < 3; axis++)
            motion[12 * root + 4 * k + axis]! += weights[j]! * action[3 * v + axis]!;
        }
      }
    },
  );
  const points = 8;
  const invPts = 1 / (points - 1);
  const swirlFreq = 6 + 20 * cut.length * 10;
  const out = empty(roots.length, points, 0.96);
  out.facialMotion = motion.subarray(0, 12 * roots.length);
  const outAt = out.at;
  const outOwn = out.own;
  for (let i = 0; i < roots.length; i++) {
    if (i % 500 === 0) yield;
    const { p, n, t } = roots[i]!;
    // Taper hair length smoothly along the feathered cheek & neck margins so beard blends organically into skin.
    const borderWeight = beardDensityAt(t);
    const edgeTaper = 0.22 + 0.78 * clamp(borderWeight, 0, 1);
    const length = cut.length * edgeTaper * (0.65 + 0.45 * next()) * (t[1] > 1.54 ? 0.58 : 1);
    const own = next();
    const step = length * invPts;
    // Neighbouring follicles have a common grain with some individual
    // scatter. Sweep the moustache away from the philtrum and over the lip.
    const upperLip = smooth(1.532, 1.546, t[1]) * smooth(0.037, 0.022, Math.abs(t[0]));
    const grain =
      Math.sin(t[0] * 332 + t[1] * 136) * 0.16 + Math.sin(t[0] * 108 - t[1] * 231) * 0.13;
    const sideBias =
      Math.tanh(t[0] * 200) * (0.47 * upperLip - 0.1) + grain + Math.sin(own * 73) * 0.19;
    const baseAt = 4 * i * points;
    let ax = p[0];
    let ay = p[1];
    let az = p[2];
    const nx = n[0] * 0.42;
    const ny = n[1] * 0.55 - 0.8;
    const nz = n[2] * (0.32 + 0.24 * own + 0.12 * upperLip);
    for (let s = 0; s < points; s++) {
      const f = s * invPts;
      const o = baseAt + 4 * s;
      outAt[o] = ax;
      outAt[o + 1] = ay;
      outAt[o + 2] = az;
      outAt[o + 3] = f;
      const swirl = 0.35 * Math.sin(own * 40 + f * swirlFreq * (0.7 + 0.6 * own));
      const dx = nx + swirl * 0.68 + sideBias;
      const dy = ny - 0.4 * f;
      const dz = nz + 0.3 * Math.cos(own * 60 + 5 * f) * 0.4;
      const invL = step / (long(dx, dy, dz) || 1);
      ax += dx * invL;
      ay += dy * invL;
      az += dz * invL;
    }
    const o4 = 4 * i;
    outOwn[o4] = own;
    outOwn[o4 + 1] = 0.55 + 0.45 * own;
    outOwn[o4 + 2] = next();
    outOwn[o4 + 3]! *= 0.72 + 0.48 * outOwn[o4 + 2]!;
  }
  return out;
}

/** Outer female vulva relief parameters matched 1:1 with `surface.ts`. */
export interface VulvaOuterRelief {
  majoraFullness: number;
  majoraSpread: number;
  monsFullness: number;
  cleftLength: number;
}

/** Grows naturally curled strand-based pubic hair; null when shaved. */
export function* growPubic(
  model: BodyModel,
  skin: Float32Array,
  pubic: FigurePubic,
  anatomy: "male" | "female",
  vulvaOuter: VulvaOuterRelief,
  seed: number,
  surface?: SkinSurfaceSource,
): Work<Strands | null> {
  if (pubic === "none") return null;
  const trimmed = pubic === "trimmed";
  const next = random(seed ^ 0x7a31c9);
  const isMale = anatomy === "male";
  const count = trimmed ? 950 : 1450;
  const spread01 = clamp((vulvaOuter.majoraSpread - 0.55) / 0.9, 0, 1);
  const cleftClearInner = 0.0132 + 0.0055 * spread01;
  const cleftClearOuter = cleftClearInner + 0.01;
  const pubicDensityAt = ([x0, y, z]: Vec): number => {
    const x = Math.abs(x0);
    if (z < 0.04 || y < 0.76 || y > 0.92) return 0;
    // Gently domed organic upper hairline with wide feathered perimeter fade so hair blends into skin.
    const arch = 0.011 * Math.cos(clamp(x / 0.056, 0, 1) * Math.PI * 0.5) - 0.006 * (x / 0.06) ** 2;
    const top = (isMale ? (trimmed ? 0.854 : 0.868) : trimmed ? 0.842 : 0.852) + arch;
    const bot = isMale ? 0.785 : 0.768;
    const tY = smooth(bot, top - 0.008, y);
    const roundTop = 1 - 0.24 * smooth(top - 0.024, top + 0.008, y);
    const halfW = mix(trimmed ? 0.019 : 0.024, trimmed ? 0.044 : 0.058, tY) * roundTop;
    const tri =
      smooth(halfW + 0.026, halfW - 0.024, x) *
      smooth(bot - 0.008, bot + 0.02, y) *
      smooth(top + 0.028, top - 0.028, y) *
      smooth(0.045, 0.095, z);
    // Subtle sparse lower-belly midline trail on natural male builds.
    const trail =
      isMale && !trimmed
        ? 0.2 *
          smooth(0.016, 0.002, x) *
          smooth(0.94, 0.855, y) *
          smooth(0.84, 0.875, y) *
          smooth(0.11, 0.135, z)
        : 0;
    const dy0 = y - 0.802;
    const clear = isMale
      ? smooth(0.021, 0.032, Math.sqrt(x * x + dy0 * dy0))
      : 1 - (1 - smooth(cleftClearInner, cleftClearOuter, x)) * smooth(0.812, 0.798, y);
    return clamp((tri ** 1.25 + trail) * clear, 0, 1);
  };
  const roots = yield* plant(model, skin, count, pubicDensityAt, next, 0.72, 0.96, surface);
  if (roots.length === 0) return null;
  const points = trimmed ? 5 : 7;
  const invPts = 1 / (points - 1);
  const baseLen = trimmed ? 0.0076 : 0.0155;
  const out = empty(roots.length, points, 0.78);
  const outAt = out.at;
  const outOwn = out.own;
  const femalePelvis = isMale ? 0 : 1;
  const zLo = 0.012 - (vulvaOuter.cleftLength - 1) * 0.008;
  const zHi = 0.118 + (vulvaOuter.cleftLength - 1) * 0.012;
  const majWidth = 0.0106 + clamp(vulvaOuter.majoraFullness - 0.75, 0, 0.8) * 0.0038;
  const sulcusDepth = 0.0024 + clamp(vulvaOuter.majoraFullness - 0.65, 0, 1) * 0.0014;
  const cleftBroadDepth = 0.0052 + spread01 * 0.0042;
  const cleftSharpDepth = 0.0036 + spread01 * 0.002;
  const curlRate = trimmed ? 3.2 : 7.5;
  const liftBase = trimmed ? 0.44 : 0.3;
  const sweepBase = trimmed ? 0.45 : 0.78;
  for (let i = 0; i < roots.length; i++) {
    if (i % 400 === 0) yield;
    const { p, n, t } = roots[i]!;
    const own = next();
    const curlPhase = 2 * Math.PI * next();
    const edgeFade = 0.25 + 0.75 * pubicDensityAt(t);
    const len = baseLen * edgeFade * (0.65 + 0.52 * next());
    // Tangent frame on the pelvic skin so tightly curled strands hug the mons without poking through it.
    const nx = n[0];
    const ny = n[1];
    const nz = n[2];
    const downRawX = ny * nx;
    const downRawY = -1 + ny * ny;
    const downRawZ = ny * nz;
    const invDown = 1 / (long(downRawX, downRawY, downRawZ) || 1);
    const downX = downRawX * invDown;
    const downY = downRawY * invDown;
    const downZ = downRawZ * invDown;
    const acRawX = downY * nz - downZ * ny;
    const acRawY = downZ * nx - downX * nz;
    const acRawZ = downX * ny - downY * nx;
    const invAc = 1 / (long(acRawX, acRawY, acRawZ) || 1);
    const acX = acRawX * invAc;
    const acY = acRawY * invAc;
    const acZ = acRawZ * invAc;
    const step = len * invPts;
    // Exact closed-form match to the sculpted female mons/majora/sulcus/cleft relief in surface.ts.
    let femaleLift = 0;
    if (femalePelvis !== 0) {
      const vulvaZone =
        smooth(zLo, zLo + 0.017, t[2]) *
        smooth(zHi, zHi - 0.018, t[2]) *
        smooth(0.816, 0.788, t[1]);
      const upperPart = smooth(0.062, 0.108, t[2]) * Math.max(0, vulvaOuter.majoraSpread - 0.98);
      const majCenterX = 0.0114 + spread01 * 0.0086 + upperPart * 0.0044;
      const sulcusX = majCenterX + majWidth * 1.48;
      const cleftBroadW = 0.0046 + spread01 * 0.0058 + upperPart * 0.003;
      const cleftSharpW = 0.0024 + spread01 * 0.0026;
      const ax = Math.abs(t[0]);
      femaleLift =
        0.0052 *
          vulvaOuter.monsFullness *
          Math.exp(-((t[0] / 0.048) ** 2 + ((t[1] - 0.828) / 0.035) ** 2)) *
          smooth(0.084, 0.118, t[2]) +
        0.0066 *
          vulvaOuter.majoraFullness *
          Math.exp(-(((ax - majCenterX) / majWidth) ** 2)) *
          vulvaZone -
        sulcusDepth * Math.exp(-(((ax - sulcusX) / 0.0065) ** 2)) * vulvaZone -
        cleftBroadDepth * Math.exp(-((t[0] / cleftBroadW) ** 2)) * vulvaZone -
        cleftSharpDepth * Math.exp(-((t[0] / cleftSharpW) ** 2)) * vulvaZone;
    }
    const lift0 = 0.0004 + femaleLift;
    let ax = p[0] + lift0 * nx;
    let ay = p[1] + lift0 * ny;
    let az = p[2] + lift0 * nz;
    const inward = -Math.sign(t[0] || 1) * 0.25;
    const baseAt = 4 * i * points;
    for (let s = 0; s < points; s++) {
      const f = s * invPts;
      const o = baseAt + 4 * s;
      outAt[o] = ax;
      outAt[o + 1] = ay;
      outAt[o + 2] = az;
      outAt[o + 3] = f;
      const angle = curlPhase + f * curlRate;
      const lift = liftBase * (1 - 0.74 * f) + 0.12 * Math.sin(angle);
      const sweep = sweepBase * Math.cos(angle) + inward * (1 - f);
      const fall = 0.65 + 0.45 * Math.sin(angle * 0.75 + own * 5);
      const dx = lift * nx + fall * downX + sweep * acX;
      const dy = lift * ny + fall * downY + sweep * acY;
      const dz = lift * nz + fall * downZ + sweep * acZ;
      const invL = step / (long(dx, dy, dz) || 1);
      ax += dx * invL;
      ay += dy * invL;
      az += dz * invL;
    }
    const o4 = 4 * i;
    outOwn[o4] = own;
    outOwn[o4 + 1] = 0.72 + 0.28 * own;
    outOwn[o4 + 2] = next();
  }
  return out;
}
