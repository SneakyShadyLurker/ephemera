import { earlier, type ModelFile, unsqueeze } from "./packing.ts";
import type { Work } from "./work.ts";

/*
 * The statistical body: Google's GNM Body with faces from GNM Head, both
 * Apache-2.0 (NOTICE beside the file). Metres, y up, z forward, the left hand
 * at positive x. Skin vertices come first, then the eyeballs.
 */

/** The coarse mesh the soft tissue is simulated on, and how the skin hangs on it. */
export interface Cage {
  /** Skin vertices that carry tissue. */
  nodes: Uint32Array;
  /** Triangles between them, by place in `nodes`. */
  tris: Uint32Array;
  /** 1 where the tissue ends and stays with the skeleton. */
  border: Uint8Array;
  /** Skin vertices that move with the cage, three corners each and their weights. */
  soft: Uint32Array;
  corner: Uint32Array;
  bary: Float32Array;
}

/** Directions a shape can move in, in whole steps of `step` metres. */
export interface Directions {
  values: Int16Array;
  step: number;
  /** Numbers at the start of every direction that are 0 in all: a face moves nothing below the head. */
  still: number;
}

export interface BodyModel {
  n: number;
  skinCount: number;
  template: Float32Array;
  skinQuads: Uint32Array;
  eyeQuads: Uint32Array;
  /** Independent directions of unit variance: correlated bone lengths, then soft tissue. */
  k: number;
  skeletal: number;
  basis: Directions;
  /** The same for the face alone. */
  faces: number;
  face: Directions;
  /** The average face of each group, women's four then men's, beside the average of all. */
  groups: Directions;
  /** From open to closed eyes. */
  closed: Directions;
  joints: Float32Array;
  jointBasis: Float32Array;
  parents: Int32Array;
  jointNames: readonly string[];
  boneIndex: Uint8Array;
  boneWeight: Float32Array;
  /** 0 enclosed to 255 open, for ears, nostrils and hands. */
  open: Uint8Array;
  regions: Uint32Array;
  regionNames: readonly string[];
  cage: Cage;
}

/** Reads the unzipped file; the packed directions take long enough to pause between. */
export function* readModel({ head, part }: ModelFile): Work<BodyModel> {
  const { skinCount = 0, n = 0, skeletal = 0 } = head.counts;
  const skinQuads = part("skinQuads", "Uint32Array");
  const eyeQuads = part("eyeQuads", "Uint32Array");
  const before = earlier([skinQuads, eyeQuads], n);
  yield;
  const directions = function* (name: string): Work<Directions> {
    const values = yield* unsqueeze(part(name, "Uint8Array"), n, before);
    const length = 3 * n;
    let still = length;
    for (let o = 0; o < values.length; o += length) {
      let j = 0;
      while (j < still && values[o + j] === 0) j++;
      still = j;
    }
    return { values, step: head.steps[name] ?? 0, still };
  };
  const basis = yield* directions("basis");
  const face = yield* directions("face");
  return {
    n,
    skinCount,
    template: part("template", "Float32Array"),
    skinQuads,
    eyeQuads,
    k: basis.values.length / (3 * n),
    skeletal,
    basis,
    faces: face.values.length / (3 * n),
    face,
    groups: yield* directions("groups"),
    closed: yield* directions("closed"),
    joints: part("joints", "Float32Array"),
    jointBasis: part("jointBasis", "Float32Array"),
    parents: part("parents", "Int32Array"),
    jointNames: head.joints,
    boneIndex: part("boneIndex", "Uint8Array"),
    boneWeight: Float32Array.from(part("boneWeight", "Uint16Array"), (w) => w / 65535),
    open: part("open", "Uint8Array"),
    regions: part("regions", "Uint32Array"),
    regionNames: head.regions,
    cage: {
      nodes: part("cageNodes", "Uint32Array"),
      tris: part("cageTris", "Uint32Array"),
      border: part("cageBorder", "Uint8Array"),
      soft: part("cageSoft", "Uint32Array"),
      corner: part("cageCorner", "Uint32Array"),
      bary: part("cageBary", "Float32Array"),
    },
  };
}

type Regions = Pick<BodyModel, "regions" | "regionNames">;
/** Whether a vertex lies in any of the named regions. */
export function inRegion(model: Regions, ...names: string[]): (v: number) => boolean {
  let bits = 0;
  for (const name of names) bits |= 1 << model.regionNames.indexOf(name);
  return (v) => (model.regions[v]! & bits) !== 0;
}

/** Whether the joint that moves a vertex most has a name like that. */
export function movedBy(
  { boneIndex, jointNames }: Pick<BodyModel, "boneIndex" | "jointNames">,
  name: RegExp,
): (v: number) => boolean {
  const like = jointNames.map((joint) => name.test(joint));
  return (v) => like[boneIndex[4 * v]!]!;
}

/** Every edge of a mesh once, as its two ends, in the order the faces first name them. */
export function edgesOf(
  faces: Uint32Array,
  count: number,
  corners: 3 | 4 = 4,
): Uint32Array<ArrayBuffer> {
  // Each vertex starts a chain of the edges it is the lower end of.
  const chain = new Int32Array(count).fill(-1);
  const after = new Int32Array(faces.length);
  const out = new Uint32Array(2 * faces.length);
  let size = 0;
  for (let f = 0; f < faces.length; f += corners) {
    for (let i = 0; i < corners; i++) {
      const a = faces[f + i]!;
      const b = faces[f + ((i + 1) % corners)]!;
      const low = Math.min(a, b);
      let e = chain[low]!;
      while (e >= 0 && out[2 * e]! + out[2 * e + 1]! !== a + b) e = after[e]!;
      if (e >= 0) continue;
      after[size] = chain[low]!;
      chain[low] = size;
      out[2 * size] = a;
      out[2 * size + 1] = b;
      size++;
    }
  }
  return out.slice(0, 2 * size);
}

export const clamp = (x: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, x));
export function smooth(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
/** `Math.hypot` guards against overflow, which costs it half its speed: this is for inner loops. */
export const long = (x: number, y: number, z: number): number => Math.sqrt(x * x + y * y + z * z);

/** Vertex normals, each quad counting by its area. */
export function areaNormals(P: Float32Array, quads: Uint32Array, count: number): Float32Array {
  const out = new Float32Array(3 * count);
  for (let q = 0; q < quads.length; q += 4) {
    const a = 3 * quads[q]!;
    const b = 3 * quads[q + 1]!;
    const c = 3 * quads[q + 2]!;
    const d = 3 * quads[q + 3]!;
    const ux = P[c]! - P[a]!;
    const uy = P[c + 1]! - P[a + 1]!;
    const uz = P[c + 2]! - P[a + 2]!;
    const vx = P[d]! - P[b]!;
    const vy = P[d + 1]! - P[b + 1]!;
    const vz = P[d + 2]! - P[b + 2]!;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const i of [a, b, c, d]) {
      out[i]! += nx;
      out[i + 1]! += ny;
      out[i + 2]! += nz;
    }
  }
  for (let i = 0; i < 3 * count; i += 3) {
    const l = long(out[i]!, out[i + 1]!, out[i + 2]!) || 1;
    out[i]! /= l;
    out[i + 1]! /= l;
    out[i + 2]! /= l;
  }
  return out;
}

/** Skin area that belongs to each vertex, in square metres. */
export function areas(P: Float32Array, quads: Uint32Array, count: number): Float32Array {
  const out = new Float32Array(count);
  for (let q = 0; q < quads.length; q += 4) {
    const a = 3 * quads[q]!;
    const b = 3 * quads[q + 1]!;
    const c = 3 * quads[q + 2]!;
    const d = 3 * quads[q + 3]!;
    const ux = P[c]! - P[a]!;
    const uy = P[c + 1]! - P[a + 1]!;
    const uz = P[c + 2]! - P[a + 2]!;
    const vx = P[d]! - P[b]!;
    const vy = P[d + 1]! - P[b + 1]!;
    const vz = P[d + 2]! - P[b + 2]!;
    const share = long(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 8;
    for (let i = 0; i < 4; i++) out[quads[q + i]!]! += share;
  }
  return out;
}

/** Volume enclosed by the skin, in cubic metres. */
export function volume(P: Float32Array, quads: Uint32Array): number {
  let v = 0;
  for (let q = 0; q < quads.length; q += 4) {
    for (let s = 0; s < 2; s++) {
      const a = 3 * quads[q]!;
      const b = 3 * quads[q + 1 + s]!;
      const c = 3 * quads[q + 2 + s]!;
      v +=
        P[a]! * (P[b + 1]! * P[c + 2]! - P[b + 2]! * P[c + 1]!) -
        P[a + 1]! * (P[b]! * P[c + 2]! - P[b + 2]! * P[c]!) +
        P[a + 2]! * (P[b]! * P[c + 1]! - P[b + 1]! * P[c]!);
    }
  }
  return Math.abs(v / 6);
}

/** Adds directions, each times its weight, to a shape: four at a time, which spares most of the reading and writing of `out`. */
export function addDirections(
  out: Float32Array,
  { values, step, still }: Directions,
  weights: ArrayLike<number>,
): void {
  const length = out.length;
  const used: number[] = [];
  for (let i = 0; i < weights.length; i++) if (Math.abs(weights[i]!) >= 1e-5) used.push(i);
  let i = 0;
  for (; i + 3 < used.length; i += 4) {
    const [a, b, c, d] = [used[i]!, used[i + 1]!, used[i + 2]!, used[i + 3]!];
    const [wa, wb, wc, wd] = [a, b, c, d].map((k) => weights[k]! * step) as [
      number,
      number,
      number,
      number,
    ];
    const [oa, ob, oc, od] = [a * length, b * length, c * length, d * length];
    for (let j = still; j < length; j++) {
      out[j]! +=
        wa * values[oa + j]! + wb * values[ob + j]! + wc * values[oc + j]! + wd * values[od + j]!;
    }
  }
  for (; i < used.length; i++) {
    const w = weights[used[i]!]! * step;
    const o = used[i]! * length;
    for (let j = still; j < length; j++) out[j]! += w * values[o + j]!;
  }
}
