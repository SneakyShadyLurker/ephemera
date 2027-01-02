import type { HeadBasis } from "./dense.ts";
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

/** Store the 48 high-energy modes at finer precision and the other 52
 * as signed bytes. The identity solve uses both at their native scale. */
export const EXTRA_FACE_MODES = 52;
export const EXTRA_FACE_STEP = 4e-6;
/** Where along the direction to closed eyes a relaxed look rests. */
export const LIDS = 0.13;

/** Face channels aligned to the original GNM Body skin and eye indices. */
interface FacialData {
  /** Head skin followed by eyeballs, in packed vertex order. */
  vertices: Uint32Array;
  /** Skin vertex to local index, -1 below the head. */
  local: Int32Array;
  /** The other 52 identity directions in signed 4 micrometre steps, direction first. */
  residual: Int8Array;
  /** GNM Head UV and blend weight per head skin vertex. */
  chart: Float32Array;
  /** 0 exterior to 255 interior, graded by depth inside the nostrils. */
  lining: Uint8Array;
  /** Three head-local skin indices and barycentric weights per GNM Shape landmark. */
  landmarkIndices: Uint32Array;
  landmarkWeights: Float32Array;
  /** Smile, brow lift, and jaw opening in metres, indexed by skin vertex. */
  actions: readonly [Float32Array, Float32Array, Float32Array];
  /** Pursing, pressing, nostril flare and cheek lift, in head-local order. */
  accents: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  /** Exterior skin vertices with two rings of eight neighbours, in local order. */
  rings: Uint32Array;
  /** Quantised GNM IdentitySampler with its last layer projected into Body space. */
  layers: Int8Array;
  params: Float32Array;
  /** The native decoder's last layer and its rigid frame. */
  native: {
    layers: Int8Array;
    centres: Float32Array;
    steps: Float32Array;
    frame: Float32Array;
  };
  /** Three globe directions and 80 per-mode quantised dental directions. */
  ocular: Float32Array;
  dental: Int8Array;
  dentalScale: Float32Array;
  /** Internal mesh, xyz followed by enamel, lower-jaw and tongue masks. */
  oral: Float32Array;
  oralQuads: Uint32Array;
}

function facialData(part: ModelFile["part"], skinCount: number, n: number): FacialData {
  const vertices = part("faceVertices", "Uint32Array");
  const chart = part("faceChart", "Float32Array");
  const lining = part("lining", "Uint8Array");
  const landmarkIndices = part("landmarkIndices", "Uint32Array");
  const landmarkWeights = part("landmarkWeights", "Float32Array");
  if (
    landmarkIndices.length !== 68 * 3 ||
    landmarkWeights.length !== landmarkIndices.length ||
    landmarkIndices.some((i) => i >= lining.length) ||
    !landmarkWeights.every(
      (w, i) =>
        w >= 0 &&
        w <= 1 &&
        (i % 3 !== 0 || Math.abs(w + landmarkWeights[i + 1]! + landmarkWeights[i + 2]! - 1) < 1e-5),
    )
  ) {
    throw new Error("Invalid facial landmarks");
  }
  const packed = part("expressions", "Uint8Array");
  const tail = part("facialResidual", "Uint8Array");
  if (
    vertices.length !== lining.length + n - skinCount ||
    vertices.some((v, i) => v >= n || (i > 0 && v <= vertices[i - 1]!)) ||
    !chart.every((value) => value >= 0 && value <= 1) ||
    tail.length !== EXTRA_FACE_MODES * 3 * vertices.length ||
    packed.length !== 14 * chart.length ||
    lining.length * 3 !== chart.length ||
    chart.length !== 3 * vertices.findIndex((v) => v >= skinCount)
  ) {
    throw new Error("Facial channels do not match the body");
  }
  const oral = part("oral", "Float32Array");
  const oralQuads = part("oralQuads", "Uint32Array");
  if (
    !oral.length ||
    oral.length % 6 ||
    !oral.every(Number.isFinite) ||
    !oralQuads.length ||
    oralQuads.length % 4 ||
    oralQuads.some((v) => 6 * v >= oral.length)
  )
    throw new Error("Invalid oral surface");
  const signed = (name: string) => {
    const bytes = part(name, "Uint8Array");
    return new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length);
  };
  const layers = signed("identityLayers");
  const params = part("identityParams", "Float32Array");
  const native = {
    layers: signed("nativeLayers"),
    centres: part("nativeCentres", "Float32Array"),
    steps: part("nativeSteps", "Float32Array"),
    frame: part("nativeFrame", "Float32Array"),
  };
  if (
    native.layers.length !== 170 * 512 ||
    native.centres.length !== 8 * 170 ||
    !native.centres.every(Number.isFinite) ||
    native.frame.length !== 170 * 12 ||
    !native.frame.every(Number.isFinite) ||
    native.steps.length !== 170 ||
    !native.steps.every((s) => Number.isFinite(s) && s > 0)
  )
    throw new Error("Invalid native head basis");
  const ocular = part("ocular", "Float32Array");
  const rings = part("carveRings", "Uint32Array");
  const dental = signed("dental");
  const dentalScale = part("dentalScale", "Float32Array");
  if (
    layers.length !== 70 * 64 + 64 * 128 + 128 * 256 + 256 * 512 + 512 * 183 ||
    params.length !== 2 * (64 + 128 + 256 + 512 + 183) + 9 * 183 ||
    !params.every(Number.isFinite) ||
    ocular.length !== 9 * (n - skinCount) ||
    !ocular.every(Number.isFinite) ||
    rings.length % 17 ||
    rings.some((v) => v >= lining.length) ||
    dental.length !== (80 * oral.length) / 2 ||
    dentalScale.length !== 80 ||
    !dentalScale.every((value) => value > 0 && Number.isFinite(value))
  )
    throw new Error("Invalid facial identity data");
  const action = (channel: number) => {
    const out = new Float32Array(channel < 3 ? 3 * skinCount : chart.length);
    for (let i = 0; i < chart.length; i++) {
      const k = channel * chart.length + i;
      const value = ((packed[k]! | (packed[k + packed.length / 2]! << 8)) << 16) >> 16;
      out[channel < 3 ? 3 * vertices[Math.floor(i / 3)]! + (i % 3) : i] = value * 2e-6;
    }
    return out;
  };
  const local = new Int32Array(skinCount).fill(-1);
  for (let i = 0; i < lining.length; i++) local[vertices[i]!] = i;
  return {
    vertices,
    local,
    residual: new Int8Array(tail.buffer, tail.byteOffset, tail.length),
    chart,
    lining,
    landmarkIndices,
    landmarkWeights,
    actions: [action(0), action(1), action(2)],
    accents: [action(3), action(4), action(5), action(6)],
    layers,
    params,
    native,
    rings,
    dental,
    dentalScale,
    ocular,
    oral,
    oralQuads,
  };
}

// Shared layout for the skin and hairs rooted in it. The spare component
// of the smile holds laterality with a soft transition across the midline.
export const FACIAL_ACTIONS = 7;
export const FACIAL_STRIDE = 4 * FACIAL_ACTIONS;
export function addFacialMotion(model: BodyModel, out: Float32Array, at: number, v: number, w = 1) {
  const { local, actions, accents } = model.facial;
  const i = local[v]!;
  if (i < 0) return;
  out[at + 3]! += w * clamp(model.template[3 * v]! * 80, -1, 1);
  for (let j = 0; j < FACIAL_ACTIONS; j++) {
    const values = j < 3 ? actions[j]! : accents[j - 3]!;
    const start = 3 * (j < 3 ? v : i);
    for (let k = 0; k < 3; k++) out[at + 4 * j + k]! += w * values[start + k]!;
  }
}

export interface BodyModel {
  /** Absent only in the offline body packer, before Head is baked. */
  headBasis?: HeadBasis;
  n: number;
  skinCount: number;
  template: Float32Array;
  skinQuads: Uint32Array;
  eyeQuads: Uint32Array;
  /** Unit-variance directions in order of skeletal, body and bilateral hand identity. */
  k: number;
  skeletal: number;
  hands: number;
  basis: Directions;
  /** The same for the face alone. */
  faces: number;
  face: Directions;
  facial: FacialData;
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
export function* readModel({ head, part }: ModelFile, headBasis?: HeadBasis): Work<BodyModel> {
  const { skinCount = 0, n = 0, skeletal = 0, hands = 0 } = head.counts;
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
  const k = basis.values.length / (3 * n);
  const joints = part("joints", "Float32Array");
  const jointBasis = part("jointBasis", "Float32Array");
  if (!Number.isInteger(k) || k <= skeletal + hands || jointBasis.length !== k * joints.length)
    throw new Error("GNM body and joint directions disagree");
  const face = yield* directions("face");
  if (face.values.length !== (100 - EXTRA_FACE_MODES) * 3 * n)
    throw new Error("Unexpected GNM face direction count");
  if (headBasis && headBasis.seam.length !== part("faceVertices", "Uint32Array").length)
    throw new RangeError("Head and body do not share the same vertices");
  return {
    ...(headBasis && { headBasis }),
    n,
    skinCount,
    template: part("template", "Float32Array"),
    skinQuads,
    eyeQuads,
    k,
    skeletal,
    hands,
    basis,
    faces: face.values.length / (3 * n),
    face,
    facial: facialData(part, skinCount, n),
    groups: yield* directions("groups"),
    closed: yield* directions("closed"),
    joints,
    jointBasis,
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

/** Skin control nearest a landmark in the shared template, before fitting. */
export function nearestSkin(model: BodyModel, tx: number, ty: number, tz: number): number {
  const { template: T, skinCount } = model;
  let bestD2 = Infinity;
  let bestV = 0;
  for (let v = 0; v < skinCount; v++) {
    const v3 = 3 * v;
    const dx = T[v3]! - tx;
    const dy = T[v3 + 1]! - ty;
    const dz = T[v3 + 2]! - tz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestV = v;
    }
  }
  return bestV;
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
/** Vertical support for identity and portrait offsets. The lower head
 * overlaps the shoulder simulation. Leave its wall and the crown fixed. */
export const headFade = (y: number) => smooth(1.46, 1.482, y) * smooth(1.704, 1.656, y);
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
    out[a]! += nx;
    out[a + 1]! += ny;
    out[a + 2]! += nz;
    out[b]! += nx;
    out[b + 1]! += ny;
    out[b + 2]! += nz;
    out[c]! += nx;
    out[c + 1]! += ny;
    out[c + 2]! += nz;
    out[d]! += nx;
    out[d + 1]! += ny;
    out[d + 2]! += nz;
  }
  for (let i = 0; i < 3 * count; i += 3) {
    const l = long(out[i]!, out[i + 1]!, out[i + 2]!) || 1;
    const inv = 1 / l;
    out[i]! *= inv;
    out[i + 1]! *= inv;
    out[i + 2]! *= inv;
  }
  return out;
}

/** Vertex area-weighted unit normals and vertex areas in a single pass over quads. */
export function areaAndNormals(
  P: Float32Array,
  quads: Uint32Array,
  count: number,
): { normals: Float32Array; areas: Float32Array } {
  const normals = new Float32Array(3 * count);
  const outAreas = new Float32Array(count);
  for (let q = 0; q < quads.length; q += 4) {
    const qa = quads[q]!;
    const qb = quads[q + 1]!;
    const qc = quads[q + 2]!;
    const qd = quads[q + 3]!;
    const a = 3 * qa;
    const b = 3 * qb;
    const c = 3 * qc;
    const d = 3 * qd;
    const ux = P[c]! - P[a]!;
    const uy = P[c + 1]! - P[a + 1]!;
    const uz = P[c + 2]! - P[a + 2]!;
    const vx = P[d]! - P[b]!;
    const vy = P[d + 1]! - P[b + 1]!;
    const vz = P[d + 2]! - P[b + 2]!;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const share = long(nx, ny, nz) * 0.125;
    outAreas[qa]! += share;
    outAreas[qb]! += share;
    outAreas[qc]! += share;
    outAreas[qd]! += share;
    normals[a]! += nx;
    normals[a + 1]! += ny;
    normals[a + 2]! += nz;
    normals[b]! += nx;
    normals[b + 1]! += ny;
    normals[b + 2]! += nz;
    normals[c]! += nx;
    normals[c + 1]! += ny;
    normals[c + 2]! += nz;
    normals[d]! += nx;
    normals[d + 1]! += ny;
    normals[d + 2]! += nz;
  }
  for (let i = 0; i < 3 * count; i += 3) {
    const l = long(normals[i]!, normals[i + 1]!, normals[i + 2]!) || 1;
    const inv = 1 / l;
    normals[i]! *= inv;
    normals[i + 1]! *= inv;
    normals[i + 2]! *= inv;
  }
  return { normals, areas: outAreas };
}

/** Skin area that belongs to each vertex, in square metres. */
export function areas(P: Float32Array, quads: Uint32Array, count: number): Float32Array {
  const out = new Float32Array(count);
  for (let q = 0; q < quads.length; q += 4) {
    const qa = quads[q]!;
    const qb = quads[q + 1]!;
    const qc = quads[q + 2]!;
    const qd = quads[q + 3]!;
    const a = 3 * qa;
    const b = 3 * qb;
    const c = 3 * qc;
    const d = 3 * qd;
    const ux = P[c]! - P[a]!;
    const uy = P[c + 1]! - P[a + 1]!;
    const uz = P[c + 2]! - P[a + 2]!;
    const vx = P[d]! - P[b]!;
    const vy = P[d + 1]! - P[b + 1]!;
    const vz = P[d + 2]! - P[b + 2]!;
    const share = long(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) * 0.125;
    out[qa]! += share;
    out[qb]! += share;
    out[qc]! += share;
    out[qd]! += share;
  }
  return out;
}

/** Volume enclosed by the skin, in cubic metres, and optionally its centroid. */
export function volume(P: Float32Array, quads: Uint32Array, center?: Float64Array): number {
  let v = 0;
  center?.fill(0);
  for (let q = 0; q < quads.length; q += 4) {
    for (let s = 0; s < 2; s++) {
      const a = 3 * quads[q]!;
      const b = 3 * quads[q + 1 + s]!;
      const c = 3 * quads[q + 2 + s]!;
      const signed =
        P[a]! * (P[b + 1]! * P[c + 2]! - P[b + 2]! * P[c + 1]!) -
        P[a + 1]! * (P[b]! * P[c + 2]! - P[b + 2]! * P[c]!) +
        P[a + 2]! * (P[b]! * P[c + 1]! - P[b + 1]! * P[c]!);
      v += signed;
      // The fourth corner of each signed tetrahedron is the origin.
      if (center)
        for (let k = 0; k < 3; k++) center[k]! += signed * (P[a + k]! + P[b + k]! + P[c + k]!);
    }
  }
  if (center && v) for (let k = 0; k < 3; k++) center[k]! /= 4 * v;
  return Math.abs(v / 6);
}

/**
 * Adds directions, each times its weight, to `out[from..to)` in cache-tiled
 * eight-way strips so `out` stays in L1 across all active directions.
 */
export function addDirections(
  out: Float32Array,
  { values, step, still }: Directions,
  weights: ArrayLike<number>,
  from = still,
  to = out.length,
): void {
  const stride = out.length;
  const start = Math.max(still, from);
  if (start >= to) return;
  const used: number[] = [];
  for (let i = 0; i < weights.length; i++) if (Math.abs(weights[i]!) >= 1e-5) used.push(i);
  const count = used.length;
  if (count === 0) return;
  const scaled = new Float64Array(count);
  const offsets = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const d = used[i]!;
    scaled[i] = weights[d]! * step;
    offsets[i] = d * stride;
  }
  const BLOCK = 2048;
  for (let j0 = start; j0 < to; j0 += BLOCK) {
    const j1 = Math.min(to, j0 + BLOCK);
    let i = 0;
    for (; i + 7 < count; i += 8) {
      const w0 = scaled[i]!;
      const w1 = scaled[i + 1]!;
      const w2 = scaled[i + 2]!;
      const w3 = scaled[i + 3]!;
      const w4 = scaled[i + 4]!;
      const w5 = scaled[i + 5]!;
      const w6 = scaled[i + 6]!;
      const w7 = scaled[i + 7]!;
      const o0 = offsets[i]!;
      const o1 = offsets[i + 1]!;
      const o2 = offsets[i + 2]!;
      const o3 = offsets[i + 3]!;
      const o4 = offsets[i + 4]!;
      const o5 = offsets[i + 5]!;
      const o6 = offsets[i + 6]!;
      const o7 = offsets[i + 7]!;
      for (let j = j0; j < j1; j++) {
        out[j]! +=
          w0 * values[o0 + j]! +
          w1 * values[o1 + j]! +
          w2 * values[o2 + j]! +
          w3 * values[o3 + j]! +
          w4 * values[o4 + j]! +
          w5 * values[o5 + j]! +
          w6 * values[o6 + j]! +
          w7 * values[o7 + j]!;
      }
    }
    for (; i + 3 < count; i += 4) {
      const w0 = scaled[i]!;
      const w1 = scaled[i + 1]!;
      const w2 = scaled[i + 2]!;
      const w3 = scaled[i + 3]!;
      const o0 = offsets[i]!;
      const o1 = offsets[i + 1]!;
      const o2 = offsets[i + 2]!;
      const o3 = offsets[i + 3]!;
      for (let j = j0; j < j1; j++) {
        out[j]! +=
          w0 * values[o0 + j]! + w1 * values[o1 + j]! + w2 * values[o2 + j]! + w3 * values[o3 + j]!;
      }
    }
    for (; i < count; i++) {
      const w = scaled[i]!;
      const o = offsets[i]!;
      for (let j = j0; j < j1; j++) out[j]! += w * values[o + j]!;
    }
  }
}
