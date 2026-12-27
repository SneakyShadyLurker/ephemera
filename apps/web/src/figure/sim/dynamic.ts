import type { Anatomy } from "../body/anatomy.ts";
import { buildBareFootData, retractBareFeet } from "../body/feet.ts";
import { type BodyModel, clamp, edgesOf, long, mix, smooth } from "../body/model.ts";
import {
  correctiveOffset,
  type EvaluatedPose,
  type PoseFrame,
  Poser,
  type Quat,
  type SoleLandmark,
  skinLbsWeight,
} from "../body/pose.ts";
import { type HeightField, LAYERS } from "./tissue.ts";

/*
 * Dynamic volumetric soft-tissue mechanics (Macklin & Müller 2021 XPBD Stable
 * Neo-Hookean + fascial tangential sliding + multi-region skin-to-skin contact).
 *
 * The exact same graph-colored topology, material constants, fascial slip map,
 * and constraint math drive both this CPU reference solver (unit-tested against
 * the exact Newton-FEM solver in `sim/tissue.ts`) and the real-time WebGPU
 * compute pipeline in `render/dynamics.ts`.
 */

const POISSON = 0.46;
const DENSITY = 920;
const FIBRE_K = 0.866 * 22000 * 0.0018;
const GRAVITY = 9.81;
/** Shared kinematic-target unfolding, rebase recovery, and per-substep star-guarded recovery sweep counts (CPU & GPU 1:1). */
export const KIN_RELAX_SWEEPS = 6;
export const KIN_STRICT_SWEEPS = 2;
export const REBASE_RECOVERY_SWEEPS = 2;
export const RECOVERY_SWEEPS = 2;
const MIN_LAYER_GAP = 0.0018;

/** Conflict-free color batch slicing a reordered element array `[offset .. offset + count)`. */
export interface ColorBatch {
  readonly offset: number;
  readonly count: number;
}

/** Static per-model graph-colored tetrahedral & skin-fibre topology (cached per `BodyModel`). */
export interface ColoredCage {
  readonly baseNodes: number;
  readonly nodeCount: number;
  readonly tetCount: number;
  readonly fibreCount: number;
  /** Reordered by color batch: 4 node indices per tetrahedron. */
  readonly tetNodes: Uint32Array<ArrayBuffer>;
  /** Mapping from reordered tet index -> original tet index in `Tissue` order. */
  readonly tetOrder: Uint32Array<ArrayBuffer>;
  readonly tetBatches: readonly ColorBatch[];
  /** Vertex-colored permutation over all `nodeCount` cage nodes (no shared tet AND no shared cage column per color). */
  readonly nodeColorOrder: Uint32Array<ArrayBuffer>;
  readonly nodeColorBatches: readonly ColorBatch[];
  /** Per-node incident-tet CSR adjacency into colored `tetNodes` order (`vTetOffset` length `nodeCount + 1`). */
  readonly vTetOffset: Uint32Array<ArrayBuffer>;
  readonly vTetIndex: Uint32Array<ArrayBuffer>;
  /** Reordered by color batch: 2 skin-layer node indices per fibre edge. */
  readonly fibreNodes: Uint32Array<ArrayBuffer>;
  readonly fibreOrder: Uint32Array<ArrayBuffer>;
  readonly fibreBatches: readonly ColorBatch[];
  /** Non-border layer-0 fascial mobility `[0..1]` per cage base node. */
  readonly fascialSlip: Float32Array<ArrayBuffer>;
  /** Regional contact tags per cage base node (bitmask: breast, leftThigh, rightThigh, belly, leftArm, rightArm, postThigh). */
  readonly contactTag: Uint32Array<ArrayBuffer>;
  /** Skin vertex -> 3 cage corners + barycentrics + 1-ring CSR adjacency for GPU spread & strain. */
  readonly softMap: {
    /** Per skin vertex (`0..skinCount-1`): index into `cage.soft`, or `0xffffffff` if rigid. */
    readonly vertexToSoft: Uint32Array<ArrayBuffer>;
    /** 1-ring neighbour CSR for all `skinCount` vertices (for GPU smoothing & edge-strain). */
    readonly adjOffset: Uint32Array<ArrayBuffer>;
    readonly adjIndex: Uint32Array<ArrayBuffer>;
    readonly adjWeight: Float32Array<ArrayBuffer>;
  };
}

export const TAG_BREAST = 1 << 0;
export const TAG_LEFT_THIGH = 1 << 1;
export const TAG_RIGHT_THIGH = 1 << 2;
export const TAG_BELLY = 1 << 3;
export const TAG_LEFT_ARM = 1 << 4;
export const TAG_RIGHT_ARM = 1 << 5;
export const TAG_POST_THIGH_L = 1 << 6;
export const TAG_POST_THIGH_R = 1 << 7;
export const TAG_TRUNK_LATERAL = 1 << 8;

/** Per-body rig & volumetric rest data persisted in tab memory inside `Shape` for real-time GPU dynamics. */
export interface DynamicRigData {
  /** 64 control joint rest positions for this fitted body (`192` floats). */
  readonly joints: Float32Array<ArrayBuffer>;
  /** Standing-at-ease base local quaternions (`64` quaternions). */
  readonly standingQuats: readonly Quat[];
  /** Standing floor Y offset (metres). */
  readonly floorY: number;
  /** Unposed weightless skin + eyes (`3 * model.n`) whose standing DQS maps exactly to weightless standing skin. */
  readonly unposedRestSkin: Float32Array<ArrayBuffer>;
  /** Unposed inner muscle wall (`3 * cage.nodes.length`) whose standing DQS maps to `wall` cage nodes. */
  readonly unposedWallCage: Float32Array<ArrayBuffer>;
  /** Unposed outward unit normal of the muscle wall at each cage node (`3 * cage.nodes.length`). */
  readonly unposedWallNormal: Float32Array<ArrayBuffer>;
  /** Standing equilibrium cage positions (`3 * nodeCount`, layer 0/1/2) from Newton-FEM `Tissue`. */
  readonly settledCage: Float32Array<ArrayBuffer>;
  /** Per-tet rest inverse matrix `Dm⁻¹` (`9 * tetCount`) in colored tet order. */
  readonly tetInvRest: Float32Array<ArrayBuffer>;
  /** Per-tet packed material `(vol, mu, lambda, gamma = 1 + mu/lambda)` (`4 * tetCount`) in colored order. */
  readonly tetMat: Float32Array<ArrayBuffer>;
  /** Per-fibre rest length (`fibreCount`) in colored fibre order. */
  readonly fibreRest: Float32Array<ArrayBuffer>;
  /** Per-node inverse mass (`nodeCount`): `0` for fixed border nodes, `>0` for sliding wall & free fat/skin. */
  readonly nodeInvMass: Float32Array<ArrayBuffer>;
  /** Per-base-node fascial mobility scaled by body fat depth (`baseNodes`). */
  readonly nodeSlip: Float32Array<ArrayBuffer>;
  /** Per-base-node breast overhang flag (`baseNodes`, 1 where breast overhang may rest on trunk). */
  readonly overhang: Uint8Array<ArrayBuffer>;
  /** Signed contact limit in standing chest or hip coordinates. */
  readonly medial: Float32Array<ArrayBuffer>;
  /** Trunk height field in standing `spine_2` space for breast-to-chest contact (null if flat chest). */
  readonly trunkField: HeightField | null;
  /** Estimated limb capsule radii (metres) for dynamic arm-torso, thigh-thigh, belly-thigh & calf-hamstring contact. */
  readonly radii: {
    readonly arm: number;
    readonly thigh: number;
    readonly shin: number;
    readonly trunkHalfX: number;
    readonly trunkHalfZ: number;
  };
  /** Per-skin-vertex resting 1-ring mean edge length (`skinCount`) for exact strain (stretch/compression) measurement. */
  readonly restEdgeLen: Float32Array<ArrayBuffer>;
  /** Per-half-edge exact resting length (`adjIndex.length`) matching `softMap.adjIndex` for anisotropy-free directional strain. */
  readonly adjRestLen: Float32Array<ArrayBuffer>;
  /** Standing reference skin (`3 * skinCount`) for static `Still` blend parity. */
  readonly standingSkin: Float32Array<ArrayBuffer>;
  /** Standing reference cage skin offset (`3 * baseNodes`) between settled standing and kinematic standing. */
  readonly standingCageX: Float32Array<ArrayBuffer>;
  /** Leg length from hip to sole (metres), scaling walk/squat kinematics accurately for any stature. */
  readonly legLength: number;
  /** Exact joint-local sole landmarks (heel, ball, toe tips on both feet) in bone-rest space for floor grounding. */
  readonly soleLandmarks: readonly SoleLandmark[];
}

const coloredCache = new WeakMap<BodyModel, ColoredCage>();

/** Greedy conflict-free graph coloring over elements sharing vertex indices in `[0..vertexCount)`. */
function colorElements(
  elems: Uint32Array,
  stride: number,
  vertexCount: number,
): { order: Uint32Array<ArrayBuffer>; batches: ColorBatch[] } {
  const count = elems.length / stride;
  const maxColors = 64;
  // Track which colors are already used at each vertex via two 32-bit bitmasks (supports up to 64 colors).
  const usedLo = new Uint32Array(vertexCount);
  const usedHi = new Uint32Array(vertexCount);
  const elemColor = new Uint16Array(count);
  let numColors = 0;

  for (let e = 0; e < count; e++) {
    const base = e * stride;
    let lo = 0;
    let hi = 0;
    for (let k = 0; k < stride; k++) {
      const v = elems[base + k]!;
      lo |= usedLo[v]!;
      hi |= usedHi[v]!;
    }
    let c: number;
    if (lo >>> 0 !== 0xffffffff) {
      // Find lowest unset bit in `lo`.
      const inv = ~lo;
      c = 31 - Math.clz32(inv & -inv);
    } else if (hi >>> 0 !== 0xffffffff) {
      const inv = ~hi;
      c = 32 + (31 - Math.clz32(inv & -inv));
    } else {
      throw new Error(`Graph coloring exceeded ${maxColors} colors at element ${e}`);
    }
    elemColor[e] = c;
    if (c + 1 > numColors) numColors = c + 1;
    const bit = 1 << (c & 31);
    for (let k = 0; k < stride; k++) {
      const v = elems[base + k]!;
      if (c < 32) usedLo[v]! |= bit;
      else usedHi[v]! |= bit;
    }
  }

  const counts = new Uint32Array(numColors);
  for (let e = 0; e < count; e++) counts[elemColor[e]!]!++;
  const offsets = new Uint32Array(numColors);
  let cur = 0;
  const batches: ColorBatch[] = [];
  for (let c = 0; c < numColors; c++) {
    offsets[c] = cur;
    if (counts[c]! > 0) batches.push({ offset: cur, count: counts[c]! });
    cur += counts[c]!;
  }
  const order = new Uint32Array(count);
  const write = offsets.slice();
  for (let e = 0; e < count; e++) {
    const c = elemColor[e]!;
    order[write[c]!++] = e;
  }
  return { order, batches };
}

/** Builds and caches the graph-colored cage topology, fascial slip map, and GPU skin adjacency for `model`. */
export function coloredCageOf(model: BodyModel): ColoredCage {
  const cached = coloredCache.get(model);
  if (cached !== undefined) return cached;

  const { cage, skinCount, skinQuads, template: T } = model;
  const baseNodes = cage.nodes.length;
  const nodeCount = baseNodes * (LAYERS + 1);
  const tris = cage.tris;
  const tetCount = tris.length * LAYERS;
  const rawTets = new Uint32Array(4 * tetCount);

  let at = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const [i, j, k] = [tris[t]!, tris[t + 1]!, tris[t + 2]!];
    const least = Math.min(i, j, k);
    const most = Math.max(i, j, k);
    const middle = i + j + k - least - most;
    const even = (i === least ? j : j === least ? k : i) === middle;
    for (let layer = 0; layer < LAYERS; layer++) {
      const a = least + layer * baseNodes;
      const b = middle + layer * baseNodes;
      const c = most + layer * baseNodes;
      const [A, B, D] = [a + baseNodes, b + baseNodes, c + baseNodes];
      rawTets.set(
        even ? [a, b, c, D, a, B, b, D, a, A, B, D] : [a, c, b, D, a, b, B, D, a, B, A, D],
        at,
      );
      at += 12;
    }
  }

  const { order: tetOrder, batches: tetBatches } = colorElements(rawTets, 4, nodeCount);
  const tetNodes = new Uint32Array(4 * tetCount);
  for (let i = 0; i < tetCount; i++) {
    const src = 4 * tetOrder[i]!;
    const dst = 4 * i;
    tetNodes[dst] = rawTets[src]!;
    tetNodes[dst + 1] = rawTets[src + 1]!;
    tetNodes[dst + 2] = rawTets[src + 2]!;
    tetNodes[dst + 3] = rawTets[src + 3]!;
  }

  // Per-vertex incident-tet CSR (into colored `tetNodes` indices) and conflict-free vertex coloring
  // where vertices sharing a tetrahedron OR sharing a cage column `(i, i + base, i + 2*base)` get distinct colors.
  const vDeg = new Uint32Array(nodeCount);
  for (let e = 0; e < tetCount; e++) {
    const o4 = 4 * e;
    vDeg[tetNodes[o4]!]!++;
    vDeg[tetNodes[o4 + 1]!]!++;
    vDeg[tetNodes[o4 + 2]!]!++;
    vDeg[tetNodes[o4 + 3]!]!++;
  }
  const vTetOffset = new Uint32Array(nodeCount + 1);
  for (let v = 0; v < nodeCount; v++) vTetOffset[v + 1] = vTetOffset[v]! + vDeg[v]!;
  const vTetIndex = new Uint32Array(vTetOffset[nodeCount]!);
  const vWrite = vTetOffset.slice(0, nodeCount);
  for (let e = 0; e < tetCount; e++) {
    const o4 = 4 * e;
    vTetIndex[vWrite[tetNodes[o4]!]!++] = e;
    vTetIndex[vWrite[tetNodes[o4 + 1]!]!++] = e;
    vTetIndex[vWrite[tetNodes[o4 + 2]!]!++] = e;
    vTetIndex[vWrite[tetNodes[o4 + 3]!]!++] = e;
  }
  const nodeColor = new Int16Array(nodeCount).fill(-1);
  let numNodeColors = 0;
  for (let v = 0; v < nodeCount; v++) {
    let usedLo = 0;
    let usedHi = 0;
    const mark = (u: number) => {
      const c = nodeColor[u]!;
      if (c < 0) return;
      if (c < 32) usedLo |= 1 << c;
      else usedHi |= 1 << (c - 32);
    };
    const s = vTetOffset[v]!;
    const en = vTetOffset[v + 1]!;
    for (let k = s; k < en; k++) {
      const o4 = 4 * vTetIndex[k]!;
      mark(tetNodes[o4]!);
      mark(tetNodes[o4 + 1]!);
      mark(tetNodes[o4 + 2]!);
      mark(tetNodes[o4 + 3]!);
    }
    const col = v % baseNodes;
    mark(col);
    mark(col + baseNodes);
    mark(col + 2 * baseNodes);
    let c: number;
    if (usedLo >>> 0 !== 0xffffffff) {
      const inv = ~usedLo;
      c = 31 - Math.clz32(inv & -inv);
    } else if (usedHi >>> 0 !== 0xffffffff) {
      const inv = ~usedHi;
      c = 32 + (31 - Math.clz32(inv & -inv));
    } else {
      throw new Error(`Vertex graph coloring exceeded 64 colors at node ${v}`);
    }
    nodeColor[v] = c;
    if (c + 1 > numNodeColors) numNodeColors = c + 1;
  }
  const ncCounts = new Uint32Array(numNodeColors);
  for (let v = 0; v < nodeCount; v++) ncCounts[nodeColor[v]!]!++;
  const ncOffsets = new Uint32Array(numNodeColors);
  let ncCur = 0;
  const nodeColorBatches: ColorBatch[] = [];
  for (let c = 0; c < numNodeColors; c++) {
    ncOffsets[c] = ncCur;
    if (ncCounts[c]! > 0) nodeColorBatches.push({ offset: ncCur, count: ncCounts[c]! });
    ncCur += ncCounts[c]!;
  }
  const nodeColorOrder = new Uint32Array(nodeCount);
  const ncWrite = ncOffsets.slice();
  for (let v = 0; v < nodeCount; v++) {
    nodeColorOrder[ncWrite[nodeColor[v]!]!++] = v;
  }

  const rawFibres = edgesOf(tris, baseNodes, 3);
  const fibreCount = rawFibres.length / 2;
  const skinOff = LAYERS * baseNodes;
  const skinFibres = new Uint32Array(rawFibres.length);
  for (let e = 0; e < fibreCount; e++) {
    skinFibres[2 * e] = skinOff + rawFibres[2 * e]!;
    skinFibres[2 * e + 1] = skinOff + rawFibres[2 * e + 1]!;
  }
  const { order: fibreOrder, batches: fibreBatches } = colorElements(skinFibres, 2, nodeCount);
  const fibreNodes = new Uint32Array(rawFibres.length);
  for (let i = 0; i < fibreCount; i++) {
    const src = 2 * fibreOrder[i]!;
    fibreNodes[2 * i] = skinFibres[src]!;
    fibreNodes[2 * i + 1] = skinFibres[src + 1]!;
  }

  // Anatomically calibrated fascial mobility and skin-to-skin contact tags on the template.
  const fascialSlip = new Float32Array(baseNodes);
  const contactTag = new Uint32Array(baseNodes);
  for (let i = 0; i < baseNodes; i++) {
    if (cage.border[i]) continue;
    const v = cage.nodes[i]!;
    const tx = T[3 * v]!;
    const ax = Math.abs(tx);
    const ty = T[3 * v + 1]!;
    const tz = T[3 * v + 2]!;

    // Retaining ligaments & bony anchors stay tightly tethered (`slip ≈ 0`) along dorsal/ventral midlines.
    const sternumLock =
      1 - smooth(0.044, 0.016, ax) * smooth(1.08, 1.15, ty) * smooth(0.04, 0.1, tz);
    const spineLock = 1 - smooth(0.042, 0.015, ax) * smooth(-0.02, -0.07, tz);
    const kneeLock = 1 - Math.exp(-(((ty - 0.475) / 0.045) ** 2));
    const ankleLock = smooth(0.16, 0.28, ty);
    const clavicleLock = 1 - smooth(1.34, 1.39, ty);

    // Subcutaneous Camper's fascia mobility: highest on belly, breasts, glutes, thighs, upper arms.
    const bellyMob =
      smooth(0.86, 0.96, ty) * (1 - smooth(1.14, 1.24, ty)) * smooth(-0.02, 0.08, tz) * 0.82;
    const breastMob =
      smooth(1.14, 1.22, ty) *
      (1 - smooth(1.34, 1.38, ty)) *
      smooth(0.03, 0.09, tz) *
      smooth(0.025, 0.06, ax) *
      smooth(0.21, 0.16, ax) *
      0.65;
    const gluteMob =
      smooth(0.74, 0.82, ty) * (1 - smooth(0.95, 1.02, ty)) * smooth(-0.01, -0.07, tz) * 0.7;
    const thighMob =
      smooth(0.5, 0.6, ty) * (1 - smooth(0.8, 0.86, ty)) * smooth(0.02, 0.07, ax) * 0.72;
    const armMob = smooth(0.18, 0.24, ax) * (1 - smooth(0.36, 0.42, ax)) * 0.52;

    const rawMob = Math.max(0.22, bellyMob, breastMob, gluteMob, thighMob, armMob);
    const lock = Math.min(sternumLock, spineLock, kneeLock, ankleLock, clavicleLock);
    fascialSlip[i] = clamp(rawMob * (0.25 + 0.75 * lock), 0, 0.85);

    let tag = 0;
    if (ty > 0.5 && ty < 0.8 && ax > 0.015 && ax < 0.24) {
      tag |= tx > 0 ? TAG_LEFT_THIGH : TAG_RIGHT_THIGH;
      if (tz < -0.01) tag |= tx > 0 ? TAG_POST_THIGH_L : TAG_POST_THIGH_R;
    }
    if (ty > 0.82 && ty < 1.1 && ax < 0.19 && tz > 0.02) {
      tag |= TAG_BELLY;
    }
    if (ty > 1.0 && ty < 1.36 && ax > 0.1 && ax < 0.22) {
      tag |= TAG_TRUNK_LATERAL;
    }
    if (ax > 0.21 && ty > 1.02 && ty < 1.38) {
      tag |= tx > 0 ? TAG_LEFT_ARM : TAG_RIGHT_ARM;
    }
    contactTag[i] = tag;
  }

  // Skin-to-cage lookup & 1-ring adjacency CSR for GPU smoothing and skin strain.
  const vertexToSoft = new Uint32Array(skinCount).fill(0xffffffff);
  for (let i = 0; i < cage.soft.length; i++) vertexToSoft[cage.soft[i]!] = i;

  const edges = edgesOf(skinQuads, skinCount);
  const adjOffset = new Uint32Array(skinCount + 1);
  for (let e = 0; e < edges.length; e++) adjOffset[edges[e]! + 1]!++;
  for (let v = 0; v < skinCount; v++) adjOffset[v + 1]! += adjOffset[v]!;
  const writeAt = adjOffset.slice(0, skinCount);
  const adjIndex = new Uint32Array(edges.length);
  for (let e = 0; e < edges.length; e++) adjIndex[writeAt[edges[e]!]!++] = edges[e ^ 1]!;
  const adjWeight = new Float32Array(edges.length);
  for (let v = 0; v < skinCount; v++) {
    const vx = T[3 * v]!;
    const vy = T[3 * v + 1]!;
    const vz = T[3 * v + 2]!;
    const s = adjOffset[v]!;
    const e = adjOffset[v + 1]!;
    let sum = 0;
    for (let j = s; j < e; j++) {
      const u = 3 * adjIndex[j]!;
      const w = 1 / Math.max(1e-4, long(T[u]! - vx, T[u + 1]! - vy, T[u + 2]! - vz));
      adjWeight[j] = w;
      sum += w;
    }
    const inv = sum > 0 ? 1 / sum : 1;
    for (let j = s; j < e; j++) adjWeight[j]! *= inv;
  }

  const result: ColoredCage = {
    baseNodes,
    nodeCount,
    tetCount,
    fibreCount,
    tetNodes,
    tetOrder,
    tetBatches,
    nodeColorOrder,
    nodeColorBatches,
    vTetOffset,
    vTetIndex,
    fibreNodes,
    fibreOrder,
    fibreBatches,
    fascialSlip,
    contactTag,
    softMap: { vertexToSoft, adjOffset, adjIndex, adjWeight },
  };
  coloredCache.set(model, result);
  return result;
}

/**
 * Unskins `standingPoints` (`3 * count`) back to unposed bone-rest space by inverting the
 * exact 3×3 affine transform `A_v * p + b_v` of `SKIN_LBS_BLEND` hybrid DQS-LBS at each vertex,
 * so re-applying standing skinning recovers `standingPoints` to machine precision.
 */
export function unskinStandingPoints(
  poser: Poser,
  standingPoints: Float32Array,
  standingDualQuats: Float32Array,
  vertexList?: Uint32Array,
): Float32Array<ArrayBuffer> {
  const { boneIndex, boneWeight } = poser.twist;
  const { template: T, skinCount } = poser.model;
  const count = vertexList ? vertexList.length : standingPoints.length / 3;
  const out = new Float32Array(3 * count);

  for (let idx = 0; idx < count; idx++) {
    const v = vertexList ? vertexList[idx]! : idx;
    const wLbs = v < skinCount ? skinLbsWeight(T[3 * v + 1]!) : 0;
    const wDqs = 1 - wLbs;
    const b0 = 8 * boneIndex[4 * v]!;
    const r0x = standingDualQuats[b0]!;
    const r0y = standingDualQuats[b0 + 1]!;
    const r0z = standingDualQuats[b0 + 2]!;
    const r0w = standingDualQuats[b0 + 3]!;
    let rx = 0;
    let ry = 0;
    let rz = 0;
    let rw = 0;
    let dx = 0;
    let dy = 0;
    let dz = 0;
    let dw = 0;
    // Accumulated LBS affine matrix + translation.
    let l00 = 0;
    let l01 = 0;
    let l02 = 0;
    let l10 = 0;
    let l11 = 0;
    let l12 = 0;
    let l20 = 0;
    let l21 = 0;
    let l22 = 0;
    let ltx = 0;
    let lty = 0;
    let ltz = 0;

    for (let k = 0; k < 4; k++) {
      const w = boneWeight[4 * v + k]!;
      if (w === 0) continue;
      const o = 8 * boneIndex[4 * v + k]!;
      const qx = standingDualQuats[o]!;
      const qy = standingDualQuats[o + 1]!;
      const qz = standingDualQuats[o + 2]!;
      const qw = standingDualQuats[o + 3]!;
      const dqx = standingDualQuats[o + 4]!;
      const dqy = standingDualQuats[o + 5]!;
      const dqz = standingDualQuats[o + 6]!;
      const dqw = standingDualQuats[o + 7]!;
      const sign = k === 0 || r0x * qx + r0y * qy + r0z * qz + r0w * qw >= 0 ? w : -w;
      rx += sign * qx;
      ry += sign * qy;
      rz += sign * qz;
      rw += sign * qw;
      dx += sign * dqx;
      dy += sign * dqy;
      dz += sign * dqz;
      dw += sign * dqw;

      const xx = qx * qx;
      const yy = qy * qy;
      const zz = qz * qz;
      const xy = qx * qy;
      const xz = qx * qz;
      const yz = qy * qz;
      const wx = qw * qx;
      const wy = qw * qy;
      const wz = qw * qz;
      l00 += w * (1 - 2 * (yy + zz));
      l01 += w * (2 * (xy - wz));
      l02 += w * (2 * (xz + wy));
      l10 += w * (2 * (xy + wz));
      l11 += w * (1 - 2 * (xx + zz));
      l12 += w * (2 * (yz - wx));
      l20 += w * (2 * (xz - wy));
      l21 += w * (2 * (yz + wx));
      l22 += w * (1 - 2 * (xx + yy));
      ltx += w * 2 * (-dqw * qx + dqx * qw - dqy * qz + dqz * qy);
      lty += w * 2 * (-dqw * qy + dqx * qz + dqy * qw - dqz * qx);
      ltz += w * 2 * (-dqw * qz - dqx * qy + dqy * qx + dqz * qw);
    }

    const inv = 1 / (Math.hypot(rx, ry, rz, rw) || 1);
    rx *= inv;
    ry *= inv;
    rz *= inv;
    rw *= inv;
    dx *= inv;
    dy *= inv;
    dz *= inv;
    dw *= inv;

    const dtx = 2 * (-dw * rx + dx * rw - dy * rz + dz * ry);
    const dty = 2 * (-dw * ry + dx * rz + dy * rw - dz * rx);
    const dtz = 2 * (-dw * rz - dx * ry + dy * rx + dz * rw);
    const xx = rx * rx;
    const yy = ry * ry;
    const zz = rz * rz;
    const xy = rx * ry;
    const xz = rx * rz;
    const yz = ry * rz;
    const wx = rw * rx;
    const wy = rw * ry;
    const wz = rw * rz;

    const a00 = wDqs * (1 - 2 * (yy + zz)) + wLbs * l00;
    const a01 = wDqs * (2 * (xy - wz)) + wLbs * l01;
    const a02 = wDqs * (2 * (xz + wy)) + wLbs * l02;
    const a10 = wDqs * (2 * (xy + wz)) + wLbs * l10;
    const a11 = wDqs * (1 - 2 * (xx + zz)) + wLbs * l11;
    const a12 = wDqs * (2 * (yz - wx)) + wLbs * l12;
    const a20 = wDqs * (2 * (xz - wy)) + wLbs * l20;
    const a21 = wDqs * (2 * (yz + wx)) + wLbs * l21;
    const a22 = wDqs * (1 - 2 * (xx + yy)) + wLbs * l22;

    const s3 = 3 * idx;
    const px = standingPoints[s3]! - (wDqs * dtx + wLbs * ltx);
    const py = standingPoints[s3 + 1]! - (wDqs * dty + wLbs * lty);
    const pz = standingPoints[s3 + 2]! - (wDqs * dtz + wLbs * ltz);

    const c00 = a11 * a22 - a12 * a21;
    const c01 = -(a10 * a22 - a12 * a20);
    const c02 = a10 * a21 - a11 * a20;
    const det = a00 * c00 + a01 * c01 + a02 * c02;
    const invDet = Math.abs(det) > 1e-12 ? 1 / det : 1;
    const c10 = -(a01 * a22 - a02 * a21);
    const c11 = a00 * a22 - a02 * a20;
    const c12 = -(a00 * a21 - a01 * a20);
    const c20 = a01 * a12 - a02 * a11;
    const c21 = -(a00 * a12 - a02 * a10);
    const c22 = a00 * a11 - a01 * a10;

    out[s3] = (c00 * px + c10 * py + c20 * pz) * invDet;
    out[s3 + 1] = (c01 * px + c11 * py + c21 * pz) * invDet;
    out[s3 + 2] = (c02 * px + c12 * py + c22 * pz) * invDet;
  }
  return out;
}

/** Rotates standing-pose normals back to unposed space via `conj(q_r)`. */
function unrotateStandingNormals(
  poser: Poser,
  standingNormals: Float32Array,
  standingDualQuats: Float32Array,
  vertexList: Uint32Array,
): Float32Array<ArrayBuffer> {
  const { boneIndex, boneWeight } = poser.twist;
  const count = vertexList.length;
  const out = new Float32Array(3 * count);
  for (let idx = 0; idx < count; idx++) {
    const v = vertexList[idx]!;
    const b0 = 8 * boneIndex[4 * v]!;
    const w0 = boneWeight[4 * v]!;
    const r0x = standingDualQuats[b0]!;
    const r0y = standingDualQuats[b0 + 1]!;
    const r0z = standingDualQuats[b0 + 2]!;
    const r0w = standingDualQuats[b0 + 3]!;
    let rx = w0 * r0x;
    let ry = w0 * r0y;
    let rz = w0 * r0z;
    let rw = w0 * r0w;
    for (let k = 1; k < 4; k++) {
      const w = boneWeight[4 * v + k]!;
      if (w === 0) continue;
      const o = 8 * boneIndex[4 * v + k]!;
      const qx = standingDualQuats[o]!;
      const qy = standingDualQuats[o + 1]!;
      const qz = standingDualQuats[o + 2]!;
      const qw = standingDualQuats[o + 3]!;
      const sign = r0x * qx + r0y * qy + r0z * qz + r0w * qw < 0 ? -w : w;
      rx += sign * qx;
      ry += sign * qy;
      rz += sign * qz;
      rw += sign * qw;
    }
    const inv = 1 / (Math.hypot(rx, ry, rz, rw) || 1);
    rx *= inv;
    ry *= inv;
    rz *= inv;
    rw *= inv;
    const s3 = 3 * v;
    const nx = standingNormals[s3]!;
    const ny = standingNormals[s3 + 1]!;
    const nz = standingNormals[s3 + 2]!;
    const cx = 2 * (-ry * nz + rz * ny);
    const cy = 2 * (-rz * nx + rx * nz);
    const cz = 2 * (-rx * ny + ry * nx);
    const ux = nx + rw * cx + (-ry * cz + rz * cy);
    const uy = ny + rw * cy + (-rz * cx + rx * cz);
    const uz = nz + rw * cz + (-rx * cy + ry * cx);
    const l = long(ux, uy, uz) || 1;
    out[3 * idx] = ux / l;
    out[3 * idx + 1] = uy / l;
    out[3 * idx + 2] = uz / l;
  }
  return out;
}

/**
 * Packages the per-body rest tetrahedral matrices, material parameters, fibre rest lengths,
 * fascial mobility weights, and unposed skin/wall for real-time XPBD simulation.
 */
export function buildDynamicRigData(params: {
  model: BodyModel;
  poser: Poser;
  anatomy: Anatomy;
  joints: Float64Array;
  standingQuats: readonly Quat[];
  floorY: number;
  standingRestSkin: Float32Array;
  standingWallSkin: Float32Array;
  standingSettledSkin: Float32Array;
  restCageX: Float64Array;
  settledCageX: Float64Array;
  fibreRestOrig: Float64Array;
  overhang: Uint8Array;
  medial: Float32Array;
  trunkField: HeightField | null;
  fatDepthMm: Float32Array;
  youngOf: (a: number, b: number, c: number) => number;
  radii: DynamicRigData["radii"];
}): DynamicRigData {
  const {
    model,
    poser,
    joints,
    standingQuats,
    floorY,
    standingRestSkin,
    standingWallSkin,
    standingSettledSkin,
    restCageX,
    settledCageX,
    fibreRestOrig,
    overhang,
    trunkField,
    fatDepthMm,
    youngOf,
    radii,
  } = params;
  const colored = coloredCageOf(model);
  const { cage, skinCount } = model;
  const { baseNodes, nodeCount, tetCount, fibreCount, tetNodes, fibreOrder } = colored;

  // Standing evaluation for unskinning rest skin & wall back to bone-rest space.
  const standEval = poser.evaluate(joints, standingQuats, null, floorY);
  const unposedRestSkin = unskinStandingPoints(poser, standingRestSkin, standEval.dualQuats);
  const wallCageStanding = new Float32Array(3 * baseNodes);
  for (let i = 0; i < baseNodes; i++) {
    const v3 = 3 * cage.nodes[i]!;
    wallCageStanding[3 * i] = standingWallSkin[v3]!;
    wallCageStanding[3 * i + 1] = standingWallSkin[v3 + 1]!;
    wallCageStanding[3 * i + 2] = standingWallSkin[v3 + 2]!;
  }
  const unposedWallCage = unskinStandingPoints(
    poser,
    wallCageStanding,
    standEval.dualQuats,
    cage.nodes,
  );
  // True outward prism normal per cage column (`normalize(restSkin - restWall)`) so concave creases
  // like the axilla always have strictly positive layer separation matching the rest tetrahedra (>= 4 mm).
  const prismNormalsStanding = new Float32Array(3 * skinCount);
  for (let i = 0; i < baseNodes; i++) {
    const v3 = 3 * cage.nodes[i]!;
    const i0 = 3 * i;
    const i2 = 3 * (2 * baseNodes + i);
    const dx = restCageX[i2]! - restCageX[i0]!;
    const dy = restCageX[i2 + 1]! - restCageX[i0 + 1]!;
    const dz = restCageX[i2 + 2]! - restCageX[i0 + 2]!;
    const dl = long(dx, dy, dz) || 1;
    prismNormalsStanding[v3] = dx / dl;
    prismNormalsStanding[v3 + 1] = dy / dl;
    prismNormalsStanding[v3 + 2] = dz / dl;
  }
  const unposedWallNormal = unrotateStandingNormals(
    poser,
    prismNormalsStanding,
    standEval.dualQuats,
    cage.nodes,
  );

  // Per-tet Dm⁻¹, volume, Lamé parameters and masses in colored tet order.
  const tetInvRest = new Float32Array(9 * tetCount);
  const tetMat = new Float32Array(4 * tetCount);
  const mass = new Float64Array(nodeCount);
  for (let e = 0; e < tetCount; e++) {
    const ia = tetNodes[4 * e]!;
    const ib = tetNodes[4 * e + 1]!;
    const ic = tetNodes[4 * e + 2]!;
    const id = tetNodes[4 * e + 3]!;
    const a = 3 * ia;
    const b = 3 * ib;
    const c = 3 * ic;
    const d = 3 * id;
    const ax = restCageX[a]!;
    const ay = restCageX[a + 1]!;
    const az = restCageX[a + 2]!;
    const p = restCageX[b]! - ax;
    const s = restCageX[b + 1]! - ay;
    const v = restCageX[b + 2]! - az;
    const q = restCageX[c]! - ax;
    const t = restCageX[c + 1]! - ay;
    const w = restCageX[c + 2]! - az;
    const r = restCageX[d]! - ax;
    const u = restCageX[d + 1]! - ay;
    const x = restCageX[d + 2]! - az;
    const det = p * (t * x - u * w) - q * (s * x - u * v) + r * (s * w - t * v);
    const o9 = 9 * e;
    const o4 = 4 * e;
    let vol = 0;
    if (det > 2e-11) {
      vol = det / 6;
      const inv = 1 / det;
      tetInvRest[o9] = (t * x - u * w) * inv;
      tetInvRest[o9 + 1] = (r * w - q * x) * inv;
      tetInvRest[o9 + 2] = (q * u - r * t) * inv;
      tetInvRest[o9 + 3] = (u * v - s * x) * inv;
      tetInvRest[o9 + 4] = (p * x - r * v) * inv;
      tetInvRest[o9 + 5] = (r * s - p * u) * inv;
      tetInvRest[o9 + 6] = (s * w - t * v) * inv;
      tetInvRest[o9 + 7] = (q * v - p * w) * inv;
      tetInvRest[o9 + 8] = (p * t - q * s) * inv;
    }
    const c0 = ia % baseNodes;
    const c1 = ib % baseNodes;
    const c2 = ic % baseNodes;
    const c3 = id % baseNodes;
    const n1 = c1 !== c0 ? c1 : c2;
    const n2 = c2 !== c0 && c2 !== n1 ? c2 : c3;
    const young = youngOf(c0, n1, n2);
    const mu = young / (2 * (1 + POISSON));
    const lam = (young * POISSON) / ((1 + POISSON) * (1 - 2 * POISSON)) + mu;
    tetMat[o4] = vol;
    tetMat[o4 + 1] = mu;
    tetMat[o4 + 2] = lam;
    tetMat[o4 + 3] = 1 + mu / Math.max(lam, 1e-6);

    const quarter = (DENSITY * vol) / 4;
    mass[ia]! += quarter;
    mass[ib]! += quarter;
    mass[ic]! += quarter;
    mass[id]! += quarter;
  }

  // Skin area mass floor (exact match with `Tissue.setRest`).
  const area = new Float64Array(baseNodes);
  const skinOff = 3 * LAYERS * baseNodes;
  const { tris } = cage;
  for (let t = 0; t < tris.length; t += 3) {
    const t0 = tris[t]!;
    const t1 = tris[t + 1]!;
    const t2 = tris[t + 2]!;
    const a = skinOff + 3 * t0;
    const b = skinOff + 3 * t1;
    const c = skinOff + 3 * t2;
    const ux = restCageX[b]! - restCageX[a]!;
    const uy = restCageX[b + 1]! - restCageX[a + 1]!;
    const uz = restCageX[b + 2]! - restCageX[a + 2]!;
    const vx = restCageX[c]! - restCageX[a]!;
    const vy = restCageX[c + 1]! - restCageX[a + 1]!;
    const vz = restCageX[c + 2]! - restCageX[a + 2]!;
    const third = long(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 6;
    area[t0]! += third;
    area[t1]! += third;
    area[t2]! += third;
  }
  for (let i = 0; i < baseNodes; i++) {
    mass[i]! += area[i]! * 1.4;
    for (let l = 1; l <= LAYERS; l++) {
      mass[l * baseNodes + i]! += area[i]! * (l === LAYERS ? 1.8 : 0.2);
    }
  }

  // Per-node inverse mass & fat-depth-scaled fascial mobility.
  const nodeInvMass = new Float32Array(nodeCount);
  const nodeSlip = new Float32Array(baseNodes);
  for (let i = 0; i < baseNodes; i++) {
    if (cage.border[i]) {
      nodeSlip[i] = 0;
      continue;
    }
    // Thicker subcutaneous adipose glides more freely over deep fascia than paper-thin skin.
    const dMm = fatDepthMm[cage.nodes[i]!] ?? 6;
    const slip = colored.fascialSlip[i]! * smooth(4, 18, dMm);
    nodeSlip[i] = slip;
    // Layer 0 (inner muscle wall) gets soft tangential mobility mass when slip > 0.
    nodeInvMass[i] = slip > 0.02 ? (0.45 * slip) / Math.max(mass[i]!, 1e-4) : 0;
    for (let l = 1; l <= LAYERS; l++) {
      const idx = l * baseNodes + i;
      nodeInvMass[idx] = 1 / Math.max(mass[idx]!, 1e-4);
    }
  }

  const fibreRest = new Float32Array(fibreCount);
  for (let e = 0; e < fibreCount; e++) fibreRest[e] = fibreRestOrig[fibreOrder[e]!]!;

  // Per-vertex & per-half-edge exact resting edge lengths on standing equilibrium skin for anisotropy-free strain.
  const { adjOffset, adjIndex } = colored.softMap;
  const restEdgeLen = new Float32Array(skinCount);
  const adjRestLen = new Float32Array(adjIndex.length);
  for (let v = 0; v < skinCount; v++) {
    const s = adjOffset[v]!;
    const e = adjOffset[v + 1]!;
    const deg = e - s;
    if (deg === 0) {
      restEdgeLen[v] = 0.01;
      continue;
    }
    const v3 = 3 * v;
    const vx = standingSettledSkin[v3]!;
    const vy = standingSettledSkin[v3 + 1]!;
    const vz = standingSettledSkin[v3 + 2]!;
    let sum = 0;
    for (let j = s; j < e; j++) {
      const u3 = 3 * adjIndex[j]!;
      const len = Math.max(
        1e-4,
        long(
          standingSettledSkin[u3]! - vx,
          standingSettledSkin[u3 + 1]! - vy,
          standingSettledSkin[u3 + 2]! - vz,
        ),
      );
      adjRestLen[j] = len;
      sum += len;
    }
    restEdgeLen[v] = Math.max(1e-4, sum / deg);
  }

  const hipIdx = model.jointNames.indexOf("left_leg");
  const legLength = hipIdx >= 0 ? Math.max(0.65, joints[3 * hipIdx + 1]! - floorY) : 0.84;

  // Extract exact lower convex-hull sole landmarks from BOTH the retracted bare foot skin (using actual bone
  // skinning weights) and the fitted 5-toe `buildBareFootData` mesh (using exact `visible.ts` toe blend) across
  // pitch and roll angles so `Poser.evaluate` grounds feet flush to `y = 0` for all heights/weights without sink or hover.
  const soleLandmarks: SoleLandmark[] = [];
  const T = model.template;
  const standSkin4 = new Float32Array(4 * skinCount);
  for (let v = 0; v < skinCount; v++) {
    standSkin4[4 * v] = standingSettledSkin[3 * v]!;
    standSkin4[4 * v + 1] = standingSettledSkin[3 * v + 1]!;
    standSkin4[4 * v + 2] = standingSettledSkin[3 * v + 2]!;
  }
  const bareSkin4 = standSkin4.slice();
  retractBareFeet(model, bareSkin4);
  const standBare3 = new Float32Array(3 * skinCount);
  for (let v = 0; v < skinCount; v++) {
    standBare3[3 * v] = bareSkin4[4 * v]!;
    standBare3[3 * v + 1] = bareSkin4[4 * v + 1]!;
    standBare3[3 * v + 2] = bareSkin4[4 * v + 2]!;
  }
  const unposedBareSkin = unskinStandingPoints(poser, standBare3, standEval.dualQuats);
  const hullDirs: readonly (readonly [number, number, number])[] = [
    [0, 1, 0],
    [0, 1, 0.35],
    [0, 1, 0.75],
    [0, 1, 1.3],
    [0, 1, -0.35],
    [0, 1, -0.75],
    [0, 1, -1.3],
    [0.35, 1, 0],
    [-0.35, 1, 0],
    [0.35, 1, -0.75],
    [-0.35, 1, -0.75],
    [0.35, 1, 0.75],
    [-0.35, 1, 0.75],
  ];
  for (const [side, footName, toeName] of [
    [1, "left_foot", "left_toe_base"],
    [-1, "right_foot", "right_toe_base"],
  ] as const) {
    const jFoot = model.jointNames.indexOf(footName);
    const jToe = model.jointNames.indexOf(toeName);
    if (jFoot < 0) continue;
    const invFoot = invertRigidMat4(standEval.boneMatrices, jFoot);
    const invToe = jToe >= 0 ? invertRigidMat4(standEval.boneMatrices, jToe) : invFoot;
    const pivotZ = jToe >= 0 ? standEval.worldJoints[3 * jToe + 2]! : 0.088;

    // 1. Retracted bare foot skin lower hull (exact unposed coordinates + actual foot/toe skinning weight).
    const skinPicked = new Set<number>();
    for (let d = 0; d < hullDirs.length; d++) {
      const [dx, dy, dz] = hullDirs[d]!;
      let best = Infinity;
      let bestV = -1;
      for (let v = 0; v < skinCount; v++) {
        if (T[3 * v]! * side < 0.08 || T[3 * v + 1]! > 0.085) continue;
        const score =
          bareSkin4[4 * v]! * side * dx + bareSkin4[4 * v + 1]! * dy + bareSkin4[4 * v + 2]! * dz;
        if (score < best) {
          best = score;
          bestV = v;
        }
      }
      if (bestV >= 0) skinPicked.add(bestV);
    }
    for (const v of skinPicked) {
      let wToe = 0;
      if (jToe >= 0) {
        for (let m = 0; m < 4; m++) {
          if (poser.twist.boneIndex[4 * v + m] === jToe) {
            wToe += poser.twist.boneWeight[4 * v + m]!;
          }
        }
      }
      const ux = unposedBareSkin[3 * v]!;
      const uy = unposedBareSkin[3 * v + 1]!;
      const uz = unposedBareSkin[3 * v + 2]!;
      if (wToe > 1e-4 && jToe >= 0) {
        soleLandmarks.push({
          joint: jFoot,
          p: [ux, uy, uz],
          toeJoint: jToe,
          pToe: [ux, uy, uz],
          toeWeight: wToe,
        });
      } else {
        soleLandmarks.push({ joint: jFoot, p: [ux, uy, uz] });
      }
    }

    // 2. Fitted sculpted bare 5-toe mesh lower hull (pre- and post-hinge, exact `visible.ts` toe blend).
    const barePos = buildBareFootData(model, standSkin4, [side]).pos;
    const barePicked = new Set<number>();
    for (let d = 0; d < hullDirs.length; d++) {
      const [dx, dy, dz] = hullDirs[d]!;
      let bestAll = Infinity;
      let bestAllI = -1;
      let bestToe = Infinity;
      let bestToeI = -1;
      for (let i = 0; i < barePos.length; i += 3) {
        const x = barePos[i]!;
        const y = barePos[i + 1]!;
        const z = barePos[i + 2]!;
        const score = x * side * dx + y * dy + z * dz;
        if (score < bestAll) {
          bestAll = score;
          bestAllI = i;
        }
        if (z > pivotZ && score < bestToe) {
          bestToe = score;
          bestToeI = i;
        }
      }
      if (bestAllI >= 0) barePicked.add(bestAllI);
      if (bestToeI >= 0) barePicked.add(bestToeI);
    }
    for (const idx of barePicked) {
      const sx = barePos[idx]!;
      const sy = barePos[idx + 1]!;
      const sz = barePos[idx + 2]!;
      const wToe = jToe >= 0 ? smooth(pivotZ - 0.012, pivotZ + 0.014, sz) : 0;
      const fx = invFoot[0]! * sx + invFoot[4]! * sy + invFoot[8]! * sz + invFoot[12]!;
      const fy = invFoot[1]! * sx + invFoot[5]! * sy + invFoot[9]! * sz + invFoot[13]!;
      const fz = invFoot[2]! * sx + invFoot[6]! * sy + invFoot[10]! * sz + invFoot[14]!;
      if (wToe > 1e-4 && jToe >= 0) {
        const tx = invToe[0]! * sx + invToe[4]! * sy + invToe[8]! * sz + invToe[12]!;
        const ty = invToe[1]! * sx + invToe[5]! * sy + invToe[9]! * sz + invToe[13]!;
        const tz = invToe[2]! * sx + invToe[6]! * sy + invToe[10]! * sz + invToe[14]!;
        soleLandmarks.push({
          joint: jFoot,
          p: [fx, fy, fz],
          toeJoint: jToe,
          pToe: [tx, ty, tz],
          toeWeight: wToe,
        });
      } else {
        soleLandmarks.push({ joint: jFoot, p: [fx, fy, fz] });
      }
    }
  }

  return {
    joints: Float32Array.from(joints),
    standingQuats,
    floorY,
    unposedRestSkin,
    unposedWallCage,
    unposedWallNormal,
    settledCage: Float32Array.from(settledCageX),
    tetInvRest,
    tetMat,
    fibreRest,
    nodeInvMass,
    nodeSlip,
    overhang: Uint8Array.from(overhang),
    medial: Float32Array.from(params.medial),
    trunkField,
    radii,
    restEdgeLen,
    adjRestLen,
    standingSkin: Float32Array.from(standingSettledSkin.subarray(0, 3 * skinCount)),
    standingCageX: Float32Array.from(restCageX),
    legLength,
    soleLandmarks,
  };
}

/**
 * Segment-point closest distance helper for dynamic bone capsules (arm-torso, thigh-thigh,
 * belly-thigh, calf-hamstring contact). Returns pushed position in-place if penetrating.
 */
function pushOutCapsule(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radius: number,
  out: Float32Array,
  idx3: number,
): boolean {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const len2 = abx * abx + aby * aby + abz * abz || 1e-8;
  const t = clamp(((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / len2, 0, 1);
  const cx = ax + t * abx;
  const cy = ay + t * aby;
  const cz = az + t * abz;
  const dx = px - cx;
  const dy = py - cy;
  const dz = pz - cz;
  const dist2 = dx * dx + dy * dy + dz * dz;
  if (dist2 >= radius * radius || dist2 < 1e-12) return false;
  const dist = Math.sqrt(dist2);
  // Soft compliant contact projection avoids crushing thin crease tetrahedra in a single substep.
  const push = (0.38 * Math.min(0.015, radius - dist)) / dist;
  out[idx3] = px + dx * push;
  out[idx3 + 1] = py + dy * push;
  out[idx3 + 2] = pz + dz * push;
  return true;
}

/**
 * Pure CPU reference implementation of the real-time XPBD Stable Neo-Hookean dynamic soft-tissue
 * solver with momentum, viscous relative damping, Layer-0 fascial sliding, and multi-region
 * skin-to-skin contact. Mirrors `render/dynamics.ts` 1:1 so unit tests verify physics correctness
 * against Newton-FEM (`sim/tissue.ts`) without requiring headless WebGPU.
 */
export class DynamicTissueCpu {
  readonly model: BodyModel;
  readonly poser: Poser;
  readonly colored: ColoredCage;
  readonly rig: DynamicRigData;
  /** Live node positions (`3 * nodeCount`), previous substep positions, and velocities. */
  readonly x: Float32Array<ArrayBuffer>;
  readonly xPrev: Float32Array<ArrayBuffer>;
  readonly v: Float32Array<ArrayBuffer>;
  /** Live kinematic wall targets and normals for the `baseNodes` cage wall anchors. */
  readonly wallTarget: Float32Array<ArrayBuffer>;
  readonly wallPrev: Float32Array<ArrayBuffer>;
  readonly wallNormal: Float32Array<ArrayBuffer>;
  /** Live kinematic border targets for border nodes (and full kinematic cage for rebasing). */
  readonly borderTarget: Float32Array<ArrayBuffer>;
  readonly borderPrev: Float32Array<ArrayBuffer>;
  /** Raw pre-unfolding 3-layer kinematic cage and persistent smooth unfolding offset (`3 * nodeCount`). */
  readonly kinRaw: Float32Array<ArrayBuffer>;
  readonly kinOff: Float32Array<ArrayBuffer>;
  /** Scratch output for full deformed L0 skin (`3 * skinCount`) and per-vertex `(stretch, compress)`. */
  readonly skinOut: Float32Array<ArrayBuffer>;
  readonly strainOut: Float32Array<ArrayBuffer>;

  private readonly jSpine2: number;
  private readonly jHips: number;
  private readonly jLArm: number;
  private readonly jLElb: number;
  private readonly jRArm: number;
  private readonly jRElb: number;
  private readonly jLLeg: number;
  private readonly jLKnee: number;
  private readonly jLFoot: number;
  private readonly jRLeg: number;
  private readonly jRKnee: number;
  private readonly jRFoot: number;
  private readonly spine2StandMat: Float32Array;
  private readonly spine2StandInv: Float32Array;
  private readonly restNormals: Float32Array;
  private readonly starDirty: Uint8Array;
  private readonly starBuf: Float64Array;

  constructor(model: BodyModel, rig: DynamicRigData) {
    this.model = model;
    this.poser = new Poser(model);
    this.colored = coloredCageOf(model);
    this.rig = rig;
    const { nodeCount, baseNodes } = this.colored;
    this.x = Float32Array.from(rig.settledCage);
    this.xPrev = Float32Array.from(rig.settledCage);
    this.v = new Float32Array(3 * nodeCount);
    this.wallTarget = new Float32Array(3 * baseNodes);
    this.wallPrev = new Float32Array(3 * baseNodes);
    this.wallNormal = new Float32Array(3 * baseNodes);
    this.borderTarget = new Float32Array(3 * nodeCount);
    this.borderPrev = new Float32Array(3 * nodeCount);
    this.kinRaw = new Float32Array(3 * nodeCount);
    this.kinOff = new Float32Array(3 * nodeCount);
    this.skinOut = Float32Array.from(rig.standingSkin);
    this.strainOut = new Float32Array(2 * model.skinCount);

    const j = (name: string) => model.jointNames.indexOf(name);
    this.jSpine2 = j("spine_3");
    this.jHips = j("hips");
    this.jLArm = j("left_arm");
    this.jLElb = j("left_elbow");
    this.jRArm = j("right_arm");
    this.jRElb = j("right_elbow");
    this.jLLeg = j("left_leg");
    this.jLKnee = j("left_knee");
    this.jLFoot = j("left_foot");
    this.jRLeg = j("right_leg");
    this.jRKnee = j("right_knee");
    this.jRFoot = j("right_foot");

    // Precompute standing spine_3 affine matrix and inverse to map dynamic trunk heightfield cleanly.
    const stand = this.poser.evaluate(
      rig.joints,
      rig.standingQuats,
      null,
      rig.floorY,
      undefined,
      rig.soleLandmarks,
    );
    this.spine2StandMat = Float32Array.from(
      stand.boneMatrices.subarray(16 * this.jSpine2, 16 * this.jSpine2 + 16),
    );
    this.spine2StandInv = invertRigidMat4(stand.boneMatrices, this.jSpine2);
    this.starDirty = new Uint8Array(nodeCount);
    this.starBuf = new Float64Array(64 * 5);
    this.restNormals = new Float32Array(3 * model.skinCount);
    // Approximate template normals for corrective evaluation.
    const { skinQuads: Q, template: T, skinCount } = model;
    for (let q = 0; q < Q.length; q += 4) {
      const a = 3 * Q[q]!;
      const b = 3 * Q[q + 1]!;
      const c = 3 * Q[q + 2]!;
      const d = 3 * Q[q + 3]!;
      const ux = T[c]! - T[a]!;
      const uy = T[c + 1]! - T[a + 1]!;
      const uz = T[c + 2]! - T[a + 2]!;
      const vx = T[d]! - T[b]!;
      const vy = T[d + 1]! - T[b + 1]!;
      const vz = T[d + 2]! - T[b + 2]!;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      for (const k of [a, b, c, d]) {
        this.restNormals[k]! += nx;
        this.restNormals[k + 1]! += ny;
        this.restNormals[k + 2]! += nz;
      }
    }
    for (let v = 0; v < skinCount; v++) {
      const i = 3 * v;
      const l = long(this.restNormals[i]!, this.restNormals[i + 1]!, this.restNormals[i + 2]!) || 1;
      this.restNormals[i]! /= l;
      this.restNormals[i + 1]! /= l;
      this.restNormals[i + 2]! /= l;
    }

    this.updateKinematics(stand, true, 1 / 60);
  }

  /** Resets cage nodes and velocities back to exact Newton-FEM standing equilibrium. */
  reset(): void {
    this.x.set(this.rig.settledCage);
    this.xPrev.set(this.rig.settledCage);
    this.v.fill(0);
    this.kinOff.fill(0);
    const stand = this.poser.evaluate(
      this.rig.joints,
      this.rig.standingQuats,
      null,
      this.rig.floorY,
      undefined,
      this.rig.soleLandmarks,
    );
    this.updateKinematics(stand, true, 1 / 60);
  }

  /** Rebases cage positions, wall history, and velocities cleanly onto a new pose after a clip switch or discontinuity. */
  rebase(frame: PoseFrame | null): EvaluatedPose {
    const pose = this.poser.evaluate(
      this.rig.joints,
      this.rig.standingQuats,
      frame,
      this.rig.floorY,
      undefined,
      this.rig.soleLandmarks,
    );
    this.updateKinematics(pose, true, 1 / 60);
    this.x.set(this.borderTarget);
    // `borderTarget` is already unfolded with >= 1.8 mm layer gaps; polish free interior layers with strict
    // star-guarded live recovery so locked wall/border nodes stay exact and zero positive cells can ever flip.
    this.solveStarRecovery(this.x, REBASE_RECOVERY_SWEEPS, true, true, 0.02);
    this.xPrev.set(this.x);
    this.v.fill(0);
    return pose;
  }

  /** Enforces unilateral muscle-wall non-penetration & strict monotone `Layer 0 < Layer 1 < Layer 2` ordering on interior columns only. */
  private enforceLayers(): void {
    const { baseNodes } = this.colored;
    const { x, wallNormal } = this;
    const { border } = this.model.cage;
    for (let i = 0; i < baseNodes; i++) {
      if (border[i]) continue;
      const i3 = 3 * i;
      const wx = x[i3]!;
      const wy = x[i3 + 1]!;
      const wz = x[i3 + 2]!;
      const nx = wallNormal[i3]!;
      const ny = wallNormal[i3 + 1]!;
      const nz = wallNormal[i3 + 2]!;
      const n1 = 3 * (baseNodes + i);
      const n2 = 3 * (2 * baseNodes + i);
      let d2 = (x[n2]! - wx) * nx + (x[n2 + 1]! - wy) * ny + (x[n2 + 2]! - wz) * nz;
      if (d2 < 2 * MIN_LAYER_GAP) {
        const lift = 2 * MIN_LAYER_GAP - d2;
        x[n2]! += lift * nx;
        x[n2 + 1]! += lift * ny;
        x[n2 + 2]! += lift * nz;
        d2 = 2 * MIN_LAYER_GAP;
      }
      const d1 = (x[n1]! - wx) * nx + (x[n1 + 1]! - wy) * ny + (x[n1 + 2]! - wz) * nz;
      const minD1 = MIN_LAYER_GAP;
      const maxD1 = Math.max(minD1, d2 - MIN_LAYER_GAP);
      if (d1 < minD1) {
        const shift = minD1 - d1;
        x[n1]! += shift * nx;
        x[n1 + 1]! += shift * ny;
        x[n1 + 2]! += shift * nz;
      } else if (d1 > maxD1) {
        const shift = maxD1 - d1;
        x[n1]! += shift * nx;
        x[n1 + 1]! += shift * ny;
        x[n1 + 2]! += shift * nz;
      }
    }
  }

  /**
   * Vertex-colored, array-free, star-guarded two-sided Escobar smooth convex Newton untangler (mirrors GPU 1:1).
   * - Because vertices sharing a tet OR sharing a cage column have distinct colors, every vertex reads its full
   *   incident star and adjacent column layers race-free.
   * - `liveMode = false` (kinematic target unfolding) operates on all cage layers before pinning.
   * - `liveMode = true` (live playback / rebase recovery) keeps ALL border nodes and ALL Layer-0 muscle-wall
   *   nodes completely frozen (zero locked-node drift, zero wall penetration, zero fascial glide overshoot),
   *   moving only free interior Layer-1/2 nodes.
   * - `strictNoFlip = true` verifies every incident cell after displacement so zero previously positive cells
   *   can ever invert.
   */
  solveStarRecovery(
    buf: Float32Array,
    sweeps: number,
    liveMode: boolean,
    strictNoFlip: boolean,
    maxStep: number,
  ): void {
    const {
      baseNodes,
      tetCount,
      tetNodes,
      nodeColorOrder,
      nodeColorBatches,
      vTetOffset,
      vTetIndex,
    } = this.colored;
    const { tetInvRest, tetMat } = this.rig;
    const { wallNormal: wn, starDirty: dirty, starBuf } = this;
    const { border } = this.model.cage;
    const tau = 0.06;
    const jHi = 1.35;
    const wHi = 0.35;
    const kAnchor = 40;
    const h = 0.0008;

    const tetJOnly = (e: number): number => {
      const o4 = 4 * e;
      const a3 = 3 * tetNodes[o4]!;
      const b3 = 3 * tetNodes[o4 + 1]!;
      const c3 = 3 * tetNodes[o4 + 2]!;
      const d3 = 3 * tetNodes[o4 + 3]!;
      const o9 = 9 * e;
      const b0 = tetInvRest[o9]!;
      const b1 = tetInvRest[o9 + 1]!;
      const b2 = tetInvRest[o9 + 2]!;
      const b3m = tetInvRest[o9 + 3]!;
      const b4 = tetInvRest[o9 + 4]!;
      const b5 = tetInvRest[o9 + 5]!;
      const b6 = tetInvRest[o9 + 6]!;
      const b7 = tetInvRest[o9 + 7]!;
      const b8 = tetInvRest[o9 + 8]!;
      const ax = buf[a3]!;
      const ay = buf[a3 + 1]!;
      const az = buf[a3 + 2]!;
      const ux = buf[b3]! - ax;
      const uy = buf[b3 + 1]! - ay;
      const uz = buf[b3 + 2]! - az;
      const vx = buf[c3]! - ax;
      const vy = buf[c3 + 1]! - ay;
      const vz = buf[c3 + 2]! - az;
      const wx = buf[d3]! - ax;
      const wy = buf[d3 + 1]! - ay;
      const wz = buf[d3 + 2]! - az;
      const f0 = ux * b0 + vx * b3m + wx * b6;
      const f1 = ux * b1 + vx * b4 + wx * b7;
      const f2 = ux * b2 + vx * b5 + wx * b8;
      const f3 = uy * b0 + vy * b3m + wy * b6;
      const f4 = uy * b1 + vy * b4 + wy * b7;
      const f5 = uy * b2 + vy * b5 + wy * b8;
      const f6 = uz * b0 + vz * b3m + wz * b6;
      const f7 = uz * b1 + vz * b4 + wz * b7;
      const f8 = uz * b2 + vz * b5 + wz * b8;
      return f0 * (f4 * f8 - f5 * f7) + f1 * (f5 * f6 - f3 * f8) + f2 * (f3 * f7 - f4 * f6);
    };

    for (let sw = 0; sw < sweeps; sw++) {
      // Single linear O(tetCount) pre-scan marks only vertices incident to inverted cells (zero allocations;
      // bit-for-bit identical to per-vertex scanning because moved vertices in relaxed sweeps also mark neighbors).
      dirty.fill(0);
      let anyInv = false;
      for (let e = 0; e < tetCount; e++) {
        if (tetMat[4 * e]! <= 0) continue;
        if (tetJOnly(e) <= 0) {
          const o4 = 4 * e;
          dirty[tetNodes[o4]!] = 1;
          dirty[tetNodes[o4 + 1]!] = 1;
          dirty[tetNodes[o4 + 2]!] = 1;
          dirty[tetNodes[o4 + 3]!] = 1;
          anyInv = true;
        }
      }
      if (!anyInv) return;

      for (let bIdx = 0; bIdx < nodeColorBatches.length; bIdx++) {
        const batch = nodeColorBatches[bIdx]!;
        const bEnd = batch.offset + batch.count;
        for (let bi = batch.offset; bi < bEnd; bi++) {
          const v = nodeColorOrder[bi]!;
          if (dirty[v] === 0) continue;
          const col = v % baseNodes;
          const layer = (v - col) / baseNodes;
          if (liveMode && (border[col] || layer === 0)) continue;

          const s = vTetOffset[v]!;
          const en = vTetOffset[v + 1]!;
          // Cache constant affine star entries `(J0, gx, gy, gz, invG)` once per active vertex (zero GC allocations).
          let hasInv = false;
          let starN = 0;
          for (let k = s; k < en; k++) {
            const e = vTetIndex[k]!;
            if (tetMat[4 * e]! <= 0) continue;
            const o4 = 4 * e;
            const na = tetNodes[o4]!;
            const nb = tetNodes[o4 + 1]!;
            const nc = tetNodes[o4 + 2]!;
            const nd = tetNodes[o4 + 3]!;
            const a3 = 3 * na;
            const b3 = 3 * nb;
            const c3 = 3 * nc;
            const d3 = 3 * nd;
            const o9 = 9 * e;
            const b0 = tetInvRest[o9]!;
            const b1 = tetInvRest[o9 + 1]!;
            const b2 = tetInvRest[o9 + 2]!;
            const b3m = tetInvRest[o9 + 3]!;
            const b4 = tetInvRest[o9 + 4]!;
            const b5 = tetInvRest[o9 + 5]!;
            const b6 = tetInvRest[o9 + 6]!;
            const b7 = tetInvRest[o9 + 7]!;
            const b8 = tetInvRest[o9 + 8]!;
            const ax = buf[a3]!;
            const ay = buf[a3 + 1]!;
            const az = buf[a3 + 2]!;
            const ux = buf[b3]! - ax;
            const uy = buf[b3 + 1]! - ay;
            const uz = buf[b3 + 2]! - az;
            const vx = buf[c3]! - ax;
            const vy = buf[c3 + 1]! - ay;
            const vz = buf[c3 + 2]! - az;
            const wx = buf[d3]! - ax;
            const wy = buf[d3 + 1]! - ay;
            const wz = buf[d3 + 2]! - az;
            const f0 = ux * b0 + vx * b3m + wx * b6;
            const f1 = ux * b1 + vx * b4 + wx * b7;
            const f2 = ux * b2 + vx * b5 + wx * b8;
            const f3 = uy * b0 + vy * b3m + wy * b6;
            const f4 = uy * b1 + vy * b4 + wy * b7;
            const f5 = uy * b2 + vy * b5 + wy * b8;
            const f6 = uz * b0 + vz * b3m + wz * b6;
            const f7 = uz * b1 + vz * b4 + wz * b7;
            const f8 = uz * b2 + vz * b5 + wz * b8;
            const k0 = f4 * f8 - f5 * f7;
            const k1 = f5 * f6 - f3 * f8;
            const k2 = f3 * f7 - f4 * f6;
            const J = f0 * k0 + f1 * k1 + f2 * k2;
            if (J <= 0) hasInv = true;
            const k3 = f2 * f7 - f1 * f8;
            const k4 = f0 * f8 - f2 * f6;
            const k5 = f1 * f6 - f0 * f7;
            const k6 = f1 * f5 - f2 * f4;
            const k7 = f2 * f3 - f0 * f5;
            const k8 = f0 * f4 - f1 * f3;
            let gx: number;
            let gy: number;
            let gz: number;
            if (v === nb) {
              gx = k0 * b0 + k1 * b1 + k2 * b2;
              gy = k3 * b0 + k4 * b1 + k5 * b2;
              gz = k6 * b0 + k7 * b1 + k8 * b2;
            } else if (v === nc) {
              gx = k0 * b3m + k1 * b4 + k2 * b5;
              gy = k3 * b3m + k4 * b4 + k5 * b5;
              gz = k6 * b3m + k7 * b4 + k8 * b5;
            } else if (v === nd) {
              gx = k0 * b6 + k1 * b7 + k2 * b8;
              gy = k3 * b6 + k4 * b7 + k5 * b8;
              gz = k6 * b6 + k7 * b7 + k8 * b8;
            } else {
              const r0 = b0 + b3m + b6;
              const r1 = b1 + b4 + b7;
              const r2 = b2 + b5 + b8;
              gx = -(k0 * r0 + k1 * r1 + k2 * r2);
              gy = -(k3 * r0 + k4 * r1 + k5 * r2);
              gz = -(k6 * r0 + k7 * r1 + k8 * r2);
            }
            const gL = long(gx, gy, gz);
            const st = 5 * starN++;
            starBuf[st] = J;
            starBuf[st + 1] = gx;
            starBuf[st + 2] = gy;
            starBuf[st + 3] = gz;
            starBuf[st + 4] = gL > 1e-9 ? 1 / gL : 0;
          }
          if (!hasInv) continue;

          const v3 = 3 * v;
          const ox = buf[v3]!;
          const oy = buf[v3 + 1]!;
          const oz = buf[v3 + 2]!;
          let dx = 0;
          let dy = 0;
          let dz = 0;
          const c3 = 3 * col;
          const nx = wn[c3]!;
          const ny = wn[c3 + 1]!;
          const nz = wn[c3 + 2]!;
          const l0 = 3 * col;
          const l1 = 3 * (baseNodes + col);
          const l2 = 3 * (2 * baseNodes + col);

          const clampD = () => {
            const dl = long(dx, dy, dz);
            if (dl > maxStep) {
              const sc = maxStep / dl;
              dx *= sc;
              dy *= sc;
              dz *= sc;
            }
            const px = ox + dx;
            const py = oy + dy;
            const pz = oz + dz;
            if (layer === 0) {
              const g01 =
                (buf[l1]! - px) * nx + (buf[l1 + 1]! - py) * ny + (buf[l1 + 2]! - pz) * nz;
              if (g01 < MIN_LAYER_GAP) {
                const sh = g01 - MIN_LAYER_GAP;
                dx += sh * nx;
                dy += sh * ny;
                dz += sh * nz;
              }
            } else if (layer === 1) {
              const d01 =
                (px - buf[l0]!) * nx + (py - buf[l0 + 1]!) * ny + (pz - buf[l0 + 2]!) * nz;
              const d02 =
                (buf[l2]! - buf[l0]!) * nx +
                (buf[l2 + 1]! - buf[l0 + 1]!) * ny +
                (buf[l2 + 2]! - buf[l0 + 2]!) * nz;
              const lo = MIN_LAYER_GAP;
              const hi = Math.max(lo, d02 - MIN_LAYER_GAP);
              if (d01 < lo) {
                const sh = lo - d01;
                dx += sh * nx;
                dy += sh * ny;
                dz += sh * nz;
              } else if (d01 > hi) {
                const sh = hi - d01;
                dx += sh * nx;
                dy += sh * ny;
                dz += sh * nz;
              }
            } else {
              const g12 =
                (px - buf[l1]!) * nx + (py - buf[l1 + 1]!) * ny + (pz - buf[l1 + 2]!) * nz;
              if (g12 < MIN_LAYER_GAP) {
                const sh = MIN_LAYER_GAP - g12;
                dx += sh * nx;
                dy += sh * ny;
                dz += sh * nz;
              }
            }
          };

          const evalE = (tx: number, ty: number, tz: number): number => {
            let E = 0.5 * kAnchor * (tx * tx + ty * ty + tz * tz);
            for (let m = 0; m < starN; m++) {
              const st = 5 * m;
              const invG = starBuf[st + 4]!;
              if (invG === 0) continue;
              const Jc =
                starBuf[st]! +
                starBuf[st + 1]! * tx +
                starBuf[st + 2]! * ty +
                starBuf[st + 3]! * tz;
              const sd = (Jc - tau) * invG;
              const ov = (Jc - jHi) * invG;
              E += 0.5 * (Math.hypot(sd, h) - sd) + 0.5 * wHi * (Math.hypot(ov, h) + ov);
            }
            return E;
          };

          const e0 = evalE(0, 0, 0);
          let curE = e0;
          for (let it = 0; it < 3; it++) {
            let gxSum = kAnchor * dx;
            let gySum = kAnchor * dy;
            let gzSum = kAnchor * dz;
            let h00 = kAnchor;
            let h01 = 0;
            let h02 = 0;
            let h11 = kAnchor;
            let h12 = 0;
            let h22 = kAnchor;
            for (let m = 0; m < starN; m++) {
              const st = 5 * m;
              const invG = starBuf[st + 4]!;
              if (invG === 0) continue;
              const gx = starBuf[st + 1]!;
              const gy = starBuf[st + 2]!;
              const gz = starBuf[st + 3]!;
              const ux = gx * invG;
              const uy = gy * invG;
              const uz = gz * invG;
              const Jc = starBuf[st]! + gx * dx + gy * dy + gz * dz;
              const sd = (Jc - tau) * invG;
              const rLo = Math.hypot(sd, h);
              const ov = (Jc - jHi) * invG;
              const rHi = Math.hypot(ov, h);
              const fp = 0.5 * (sd / rLo - 1) + 0.5 * wHi * (ov / rHi + 1);
              const fpp = 0.5 * (h * h) * (1 / (rLo * rLo * rLo) + wHi / (rHi * rHi * rHi));
              gxSum += fp * ux;
              gySum += fp * uy;
              gzSum += fp * uz;
              h00 += fpp * ux * ux;
              h01 += fpp * ux * uy;
              h02 += fpp * ux * uz;
              h11 += fpp * uy * uy;
              h12 += fpp * uy * uz;
              h22 += fpp * uz * uz;
            }
            const reg = 0.02 * (h00 + h11 + h22) + 1.0;
            const a00 = h00 + reg;
            const a11 = h11 + reg;
            const a22 = h22 + reg;
            const c00 = a11 * a22 - h12 * h12;
            const c01 = -(h01 * a22 - h12 * h02);
            const c02 = h01 * h12 - a11 * h02;
            const c11 = a00 * a22 - h02 * h02;
            const c12 = -(a00 * h12 - h01 * h02);
            const c22 = a00 * a11 - h01 * h01;
            const det = a00 * c00 + h01 * c01 + h02 * c02;
            if (det <= 1e-18) break;
            const invD = -1 / det;
            const sx = (c00 * gxSum + c01 * gySum + c02 * gzSum) * invD;
            const sy = (c01 * gxSum + c11 * gySum + c12 * gzSum) * invD;
            const sz = (c02 * gxSum + c12 * gySum + c22 * gzSum) * invD;

            let improved = false;
            const bdx = dx;
            const bdy = dy;
            const bdz = dz;
            for (const frac of [1.0, 0.5, 0.25]) {
              dx = bdx + sx * frac;
              dy = bdy + sy * frac;
              dz = bdz + sz * frac;
              clampD();
              const nE = evalE(dx, dy, dz);
              if (nE < curE - 1e-9) {
                curE = nE;
                improved = true;
                break;
              }
            }
            if (!improved) {
              dx = bdx;
              dy = bdy;
              dz = bdz;
              break;
            }
          }

          if (strictNoFlip) {
            const adx = dx;
            const ady = dy;
            const adz = dz;
            let ok = false;
            for (const frac of [1.0, 0.5, 0.25]) {
              dx = adx * frac;
              dy = ady * frac;
              dz = adz * frac;
              clampD();
              let flipped = false;
              for (let m = 0; m < starN; m++) {
                const st = 5 * m;
                const J0 = starBuf[st]!;
                if (
                  J0 > 0 &&
                  J0 + starBuf[st + 1]! * dx + starBuf[st + 2]! * dy + starBuf[st + 3]! * dz <= 0
                ) {
                  flipped = true;
                  break;
                }
              }
              if (!flipped && evalE(dx, dy, dz) < e0 - 1e-9) {
                ok = true;
                break;
              }
            }
            if (!ok) continue;
          }
          buf[v3] = ox + dx;
          buf[v3 + 1] = oy + dy;
          buf[v3 + 2] = oz + dz;
          if (!strictNoFlip) {
            for (let k = s; k < en; k++) {
              const o4 = 4 * vTetIndex[k]!;
              dirty[tetNodes[o4]!] = 1;
              dirty[tetNodes[o4 + 1]!] = 1;
              dirty[tetNodes[o4 + 2]!] = 1;
              dirty[tetNodes[o4 + 3]!] = 1;
            }
          }
        }
      }
    }
  }

  /** Evaluates kinematic wall targets, wall normals, and temporally smooth unfolded kinematic layer targets for `pose`. */
  private updateKinematics(pose: EvaluatedPose, snapPrev: boolean, dtFrame: number): void {
    const { model, poser, rig, colored } = this;
    const { baseNodes, nodeCount } = colored;
    const { cage, template: T } = model;
    const { boneIndex, boneWeight } = poser.twist;
    const dq = pose.dualQuats;
    const corrSkin = new Float32Array(3);
    const corrWall = new Float32Array(3);

    if (!snapPrev) {
      this.wallPrev.set(this.wallTarget);
      this.borderPrev.set(this.borderTarget);
    }

    for (let i = 0; i < baseNodes; i++) {
      const v = cage.nodes[i]!;
      const v3 = 3 * v;
      const i3 = 3 * i;
      correctiveOffset(
        T[v3]!,
        T[v3 + 1]!,
        T[v3 + 2]!,
        this.restNormals[v3]!,
        this.restNormals[v3 + 1]!,
        this.restNormals[v3 + 2]!,
        pose.drivers,
        corrSkin,
        0,
        false,
      );
      correctiveOffset(
        T[v3]!,
        T[v3 + 1]!,
        T[v3 + 2]!,
        this.restNormals[v3]!,
        this.restNormals[v3 + 1]!,
        this.restNormals[v3 + 2]!,
        pose.drivers,
        corrWall,
        0,
        true,
      );

      // Blend dual quaternion & compute hybrid bulge-free DQS-LBS for cage vertex `v`.
      const b0 = 8 * boneIndex[4 * v]!;
      const r0x = dq[b0]!;
      const r0y = dq[b0 + 1]!;
      const r0z = dq[b0 + 2]!;
      const r0w = dq[b0 + 3]!;
      let rx = 0;
      let ry = 0;
      let rz = 0;
      let rw = 0;
      let dx = 0;
      let dy = 0;
      let dz = 0;
      let dw = 0;
      const wx = rig.unposedWallCage[i3]! + corrWall[0]!;
      const wy = rig.unposedWallCage[i3 + 1]! + corrWall[1]!;
      const wz = rig.unposedWallCage[i3 + 2]! + corrWall[2]!;
      const sx = rig.unposedRestSkin[v3]! + corrSkin[0]!;
      const sy = rig.unposedRestSkin[v3 + 1]! + corrSkin[1]!;
      const sz = rig.unposedRestSkin[v3 + 2]! + corrSkin[2]!;
      let wlx = 0;
      let wly = 0;
      let wlz = 0;
      let slx = 0;
      let sly = 0;
      let slz = 0;
      for (let k = 0; k < 4; k++) {
        const w = boneWeight[4 * v + k]!;
        if (w === 0) continue;
        const o = 8 * boneIndex[4 * v + k]!;
        const qx = dq[o]!;
        const qy = dq[o + 1]!;
        const qz = dq[o + 2]!;
        const qw = dq[o + 3]!;
        const dqx = dq[o + 4]!;
        const dqy = dq[o + 5]!;
        const dqz = dq[o + 6]!;
        const dqw = dq[o + 7]!;
        const sign = k === 0 || r0x * qx + r0y * qy + r0z * qz + r0w * qw >= 0 ? w : -w;
        rx += sign * qx;
        ry += sign * qy;
        rz += sign * qz;
        rw += sign * qw;
        dx += sign * dqx;
        dy += sign * dqy;
        dz += sign * dqz;
        dw += sign * dqw;
        const btx = 2 * (-dqw * qx + dqx * qw - dqy * qz + dqz * qy);
        const bty = 2 * (-dqw * qy + dqx * qz + dqy * qw - dqz * qx);
        const btz = 2 * (-dqw * qz - dqx * qy + dqy * qx + dqz * qw);
        const wcx = 2 * (qy * wz - qz * wy);
        const wcy = 2 * (qz * wx - qx * wz);
        const wcz = 2 * (qx * wy - qy * wx);
        wlx += w * (wx + qw * wcx + (qy * wcz - qz * wcy) + btx);
        wly += w * (wy + qw * wcy + (qz * wcx - qx * wcz) + bty);
        wlz += w * (wz + qw * wcz + (qx * wcy - qy * wcx) + btz);
        const scx = 2 * (qy * sz - qz * sy);
        const scy = 2 * (qz * sx - qx * sz);
        const scz = 2 * (qx * sy - qy * sx);
        slx += w * (sx + qw * scx + (qy * scz - qz * scy) + btx);
        sly += w * (sy + qw * scy + (qz * scx - qx * scz) + bty);
        slz += w * (sz + qw * scz + (qx * scy - qy * scx) + btz);
      }
      const inv = 1 / (Math.hypot(rx, ry, rz, rw) || 1);
      rx *= inv;
      ry *= inv;
      rz *= inv;
      rw *= inv;
      dx *= inv;
      dy *= inv;
      dz *= inv;
      dw *= inv;
      const tx = 2 * (-dw * rx + dx * rw - dy * rz + dz * ry);
      const ty = 2 * (-dw * ry + dx * rz + dy * rw - dz * rx);
      const tz = 2 * (-dw * rz - dx * ry + dy * rx + dz * rw);

      const wdCx = 2 * (ry * wz - rz * wy);
      const wdCy = 2 * (rz * wx - rx * wz);
      const wdCz = 2 * (rx * wy - ry * wx);
      const wdX = wx + rw * wdCx + (ry * wdCz - rz * wdCy) + tx;
      const wdY = wy + rw * wdCy + (rz * wdCx - rx * wdCz) + ty;
      const wdZ = wz + rw * wdCz + (rx * wdCy - ry * wdCx) + tz;
      const beta = skinLbsWeight(T[v3 + 1]!);
      const wtX = wdX + beta * (wlx - wdX);
      const wtY = wdY + beta * (wly - wdY);
      const wtZ = wdZ + beta * (wlz - wdZ);
      this.wallTarget[i3] = wtX;
      this.wallTarget[i3 + 1] = wtY;
      this.wallTarget[i3 + 2] = wtZ;

      // Rotate unposed wall normal to live pose.
      const nx = rig.unposedWallNormal[i3]!;
      const ny = rig.unposedWallNormal[i3 + 1]!;
      const nz = rig.unposedWallNormal[i3 + 2]!;
      const ncx = 2 * (ry * nz - rz * ny);
      const ncy = 2 * (rz * nx - rx * nz);
      const ncz = 2 * (rx * ny - ry * nx);
      const rnx = nx + rw * ncx + (ry * ncz - rz * ncy);
      const rny = ny + rw * ncy + (rz * ncx - rx * ncz);
      const rnz = nz + rw * ncz + (rx * ncy - ry * ncx);
      const nl = long(rnx, rny, rnz) || 1;
      const wnX = rnx / nl;
      const wnY = rny / nl;
      const wnZ = rnz / nl;
      this.wallNormal[i3] = wnX;
      this.wallNormal[i3 + 1] = wnY;
      this.wallNormal[i3 + 2] = wnZ;

      const sdCx = 2 * (ry * sz - rz * sy);
      const sdCy = 2 * (rz * sx - rx * sz);
      const sdCz = 2 * (rx * sy - ry * sx);
      const sdX = sx + rw * sdCx + (ry * sdCz - rz * sdCy) + tx;
      const sdY = sy + rw * sdCy + (rz * sdCx - rx * sdCz) + ty;
      const sdZ = sz + rw * sdCz + (rx * sdCy - ry * sdCx) + tz;
      let stX = sdX + beta * (slx - sdX);
      let stY = sdY + beta * (sly - sdY);
      let stZ = sdZ + beta * (slz - sdZ);

      // Guarantee positive outer-skin clearance above muscle wall at every border and rebase node.
      const kinGap = (stX - wtX) * wnX + (stY - wtY) * wnY + (stZ - wtZ) * wnZ;
      if (kinGap < 0.004) {
        const lift = 0.004 - kinGap;
        stX += lift * wnX;
        stY += lift * wnY;
        stZ += lift * wnZ;
      }

      this.kinRaw[i3] = wtX;
      this.kinRaw[i3 + 1] = wtY;
      this.kinRaw[i3 + 2] = wtZ;
      const m3 = 3 * (baseNodes + i);
      this.kinRaw[m3] = 0.5 * (wtX + stX);
      this.kinRaw[m3 + 1] = 0.5 * (wtY + stY);
      this.kinRaw[m3 + 2] = 0.5 * (wtZ + stZ);
      const s3 = 3 * (2 * baseNodes + i);
      this.kinRaw[s3] = stX;
      this.kinRaw[s3 + 1] = stY;
      this.kinRaw[s3 + 2] = stZ;
    }

    // Warm-start continuous frames from `kinRaw + decayed kinOff`, unfold inverted kinematic crease cells,
    // and bound per-frame offset rate (`<= 0.18 * dtFrame`) so pinned border/wall targets move continuously.
    const { kinRaw, kinOff, borderTarget, wallNormal } = this;
    if (snapPrev) {
      borderTarget.set(kinRaw);
    } else {
      const decay = Math.exp(-4.0 * dtFrame);
      for (let k = 0; k < borderTarget.length; k++) {
        borderTarget[k] = kinRaw[k]! + kinOff[k]! * decay;
      }
    }
    this.solveStarRecovery(borderTarget, KIN_RELAX_SWEEPS, false, false, 0.025);
    this.solveStarRecovery(borderTarget, KIN_STRICT_SWEEPS, false, true, 0.025);
    if (snapPrev) {
      for (let k = 0; k < borderTarget.length; k++) {
        kinOff[k] = borderTarget[k]! - kinRaw[k]!;
      }
    } else {
      const maxDelta = 0.18 * dtFrame;
      for (let v = 0; v < nodeCount; v++) {
        const v3 = 3 * v;
        const ox = kinOff[v3]!;
        const oy = kinOff[v3 + 1]!;
        const oz = kinOff[v3 + 2]!;
        let dx = borderTarget[v3]! - kinRaw[v3]! - ox;
        let dy = borderTarget[v3 + 1]! - kinRaw[v3 + 1]! - oy;
        let dz = borderTarget[v3 + 2]! - kinRaw[v3 + 2]! - oz;
        const dl = long(dx, dy, dz);
        if (dl > maxDelta && dl > 1e-12) {
          const sc = maxDelta / dl;
          dx *= sc;
          dy *= sc;
          dz *= sc;
        }
        const nx = ox + dx;
        const ny = oy + dy;
        const nz = oz + dz;
        kinOff[v3] = nx;
        kinOff[v3 + 1] = ny;
        kinOff[v3 + 2] = nz;
        borderTarget[v3] = kinRaw[v3]! + nx;
        borderTarget[v3 + 1] = kinRaw[v3 + 1]! + ny;
        borderTarget[v3 + 2] = kinRaw[v3 + 2]! + nz;
      }
      // Preserve >= MIN_LAYER_GAP across every column after offset rate limiting.
      for (let i = 0; i < baseNodes; i++) {
        const i3 = 3 * i;
        const m3 = 3 * (baseNodes + i);
        const s3 = 3 * (2 * baseNodes + i);
        const wnx = wallNormal[i3]!;
        const wny = wallNormal[i3 + 1]!;
        const wnz = wallNormal[i3 + 2]!;
        let d2 =
          (borderTarget[s3]! - borderTarget[i3]!) * wnx +
          (borderTarget[s3 + 1]! - borderTarget[i3 + 1]!) * wny +
          (borderTarget[s3 + 2]! - borderTarget[i3 + 2]!) * wnz;
        if (d2 < 2 * MIN_LAYER_GAP) {
          const sh = 2 * MIN_LAYER_GAP - d2;
          borderTarget[s3]! += sh * wnx;
          borderTarget[s3 + 1]! += sh * wny;
          borderTarget[s3 + 2]! += sh * wnz;
          kinOff[s3] = borderTarget[s3]! - kinRaw[s3]!;
          kinOff[s3 + 1] = borderTarget[s3 + 1]! - kinRaw[s3 + 1]!;
          kinOff[s3 + 2] = borderTarget[s3 + 2]! - kinRaw[s3 + 2]!;
          d2 = 2 * MIN_LAYER_GAP;
        }
        const d1 =
          (borderTarget[m3]! - borderTarget[i3]!) * wnx +
          (borderTarget[m3 + 1]! - borderTarget[i3 + 1]!) * wny +
          (borderTarget[m3 + 2]! - borderTarget[i3 + 2]!) * wnz;
        const lo = MIN_LAYER_GAP;
        const hi = Math.max(lo, d2 - MIN_LAYER_GAP);
        if (d1 < lo || d1 > hi) {
          const sh = d1 < lo ? lo - d1 : hi - d1;
          borderTarget[m3]! += sh * wnx;
          borderTarget[m3 + 1]! += sh * wny;
          borderTarget[m3 + 2]! += sh * wnz;
          kinOff[m3] = borderTarget[m3]! - kinRaw[m3]!;
          kinOff[m3 + 1] = borderTarget[m3 + 1]! - kinRaw[m3 + 1]!;
          kinOff[m3 + 2] = borderTarget[m3 + 2]! - kinRaw[m3 + 2]!;
        }
      }
    }
    this.wallTarget.set(borderTarget.subarray(0, 3 * baseNodes));
    if (snapPrev) {
      this.wallPrev.set(this.wallTarget);
      this.borderPrev.set(borderTarget);
    }
  }

  /**
   * Advances dynamic soft tissue by `dtFrame` seconds for `frame` using `substeps` XPBD substeps.
   * Pass `allowSlide = false` and `allowContact = true` to verify exact static settling vs `Tissue`.
   */
  step(
    frame: PoseFrame | null,
    dtFrame: number,
    options: {
      substeps?: number;
      damping?: number;
      allowSlide?: boolean;
      allowContact?: boolean;
    } = {},
  ): EvaluatedPose {
    const substeps = options.substeps ?? 4;
    const damping = options.damping ?? 9.5;
    const allowSlide = options.allowSlide ?? true;
    const allowContact = options.allowContact ?? true;
    const pose = this.poser.evaluate(
      this.rig.joints,
      this.rig.standingQuats,
      frame,
      this.rig.floorY,
      undefined,
      this.rig.soleLandmarks,
    );
    const clampedFrame = clamp(dtFrame, 1e-4, 1 / 30);
    this.updateKinematics(pose, false, clampedFrame);

    const {
      colored,
      rig,
      x,
      xPrev,
      v,
      wallTarget,
      wallPrev,
      wallNormal,
      borderTarget,
      borderPrev,
    } = this;
    const { baseNodes, tetNodes, tetBatches, fibreNodes, fibreBatches, contactTag } = colored;
    const { tetInvRest, tetMat, fibreRest, nodeInvMass, nodeSlip, overhang, trunkField, radii } =
      rig;
    const { border } = this.model.cage;

    const dt = clampedFrame / substeps;
    const invDtFrame = 1 / clampedFrame;
    const invDt2 = 1 / (dt * dt);
    const invFibreAlpha = 1 / (FIBRE_K * dt * dt);
    const dampFactor = Math.exp(-damping * dt);

    // Precompute dynamic bone transforms matching GPU 1:1:
    //   `spine2ToStand = M_stand * M_live⁻¹` (maps live world -> standing trunkField space)
    //   `standToSpine2 = M_live * M_stand⁻¹` (maps standing trunkField space -> live world)
    const spine2LiveInv = invertRigidMat4(pose.boneMatrices, this.jSpine2);
    const spine2ToStand = mulRigidMat4(this.spine2StandMat, 0, spine2LiveInv);
    const standToSpine2 = mulRigidMat4(pose.boneMatrices, this.jSpine2, this.spine2StandInv);
    const hipsLiveInv = invertRigidMat4(pose.boneMatrices, this.jHips);
    const wj = pose.worldJoints;

    for (let sub = 0; sub < substeps; sub++) {
      const alpha = (sub + 1) / substeps;
      // 1. Predict positions with momentum + gravity + wall-relative sliding velocity.
      for (let i = 0; i < baseNodes; i++) {
        const i3 = 3 * i;
        const wtx = mix(wallPrev[i3]!, wallTarget[i3]!, alpha);
        const wty = mix(wallPrev[i3 + 1]!, wallTarget[i3 + 1]!, alpha);
        const wtz = mix(wallPrev[i3 + 2]!, wallTarget[i3 + 2]!, alpha);
        const slip = allowSlide ? nodeSlip[i]! : 0;

        if (border[i] || slip <= 0.02) {
          xPrev[i3] = x[i3]!;
          xPrev[i3 + 1] = x[i3 + 1]!;
          xPrev[i3 + 2] = x[i3 + 2]!;
          x[i3] = wtx;
          x[i3 + 1] = wty;
          x[i3 + 2] = wtz;
        } else {
          // Layer-0 fascial-sliding node: carry incremental muscle-wall motion + damped wall-relative velocity (zero double-counting).
          const vkx = (wallTarget[i3]! - wallPrev[i3]!) * invDtFrame;
          const vky = (wallTarget[i3 + 1]! - wallPrev[i3 + 1]!) * invDtFrame;
          const vkz = (wallTarget[i3 + 2]! - wallPrev[i3 + 2]!) * invDtFrame;
          const stepWx = vkx * dt;
          const stepWy = vky * dt;
          const stepWz = vkz * dt;
          xPrev[i3] = x[i3]!;
          xPrev[i3 + 1] = x[i3 + 1]!;
          xPrev[i3 + 2] = x[i3 + 2]!;
          x[i3]! += stepWx + (v[i3]! - vkx) * dt * 0.35;
          x[i3 + 1]! += stepWy + ((v[i3 + 1]! - vky) * 0.35 - GRAVITY * dt * 0.25) * dt;
          x[i3 + 2]! += stepWz + (v[i3 + 2]! - vkz) * dt * 0.35;
        }

        for (let l = 1; l <= LAYERS; l++) {
          const nIdx = l * baseNodes + i;
          const n3 = 3 * nIdx;
          xPrev[n3] = x[n3]!;
          xPrev[n3 + 1] = x[n3 + 1]!;
          xPrev[n3 + 2] = x[n3 + 2]!;
          if (border[i]) {
            x[n3] = mix(borderPrev[n3]!, borderTarget[n3]!, alpha);
            x[n3 + 1] = mix(borderPrev[n3 + 1]!, borderTarget[n3 + 1]!, alpha);
            x[n3 + 2] = mix(borderPrev[n3 + 2]!, borderTarget[n3 + 2]!, alpha);
          } else {
            x[n3]! += v[n3]! * dt;
            x[n3 + 1]! += v[n3 + 1]! * dt - GRAVITY * dt * dt;
            x[n3 + 2]! += v[n3 + 2]! * dt;
          }
        }
      }

      // 2. Graph-colored XPBD Stable Neo-Hookean tetrahedral solve (deviatoric + volume-preserving hydrostatic).
      const solveTets = (inversionOnly: boolean) => {
        for (const batch of tetBatches) {
          const end = batch.offset + batch.count;
          for (let e = batch.offset; e < end; e++) {
            const o4 = 4 * e;
            const vol = tetMat[o4]!;
            if (vol <= 0) continue;
            const mu = tetMat[o4 + 1]!;
            const lam = tetMat[o4 + 2]!;
            const gamma = tetMat[o4 + 3]!;
            const ia = tetNodes[o4]!;
            const ib = tetNodes[o4 + 1]!;
            const ic = tetNodes[o4 + 2]!;
            const id = tetNodes[o4 + 3]!;
            const wa = (!inversionOnly && allowSlide) || ia >= baseNodes ? nodeInvMass[ia]! : 0;
            const wb = (!inversionOnly && allowSlide) || ib >= baseNodes ? nodeInvMass[ib]! : 0;
            const wc = (!inversionOnly && allowSlide) || ic >= baseNodes ? nodeInvMass[ic]! : 0;
            const wd = (!inversionOnly && allowSlide) || id >= baseNodes ? nodeInvMass[id]! : 0;
            if (wa + wb + wc + wd === 0) continue;

            const a3 = 3 * ia;
            const b3 = 3 * ib;
            const c3 = 3 * ic;
            const d3 = 3 * id;
            const o9 = 9 * e;
            const b0 = tetInvRest[o9]!;
            const b1 = tetInvRest[o9 + 1]!;
            const b2 = tetInvRest[o9 + 2]!;
            const b3m = tetInvRest[o9 + 3]!;
            const b4 = tetInvRest[o9 + 4]!;
            const b5 = tetInvRest[o9 + 5]!;
            const b6 = tetInvRest[o9 + 6]!;
            const b7 = tetInvRest[o9 + 7]!;
            const b8 = tetInvRest[o9 + 8]!;

            let ax = x[a3]!;
            let ay = x[a3 + 1]!;
            let az = x[a3 + 2]!;
            let ux = x[b3]! - ax;
            let uy = x[b3 + 1]! - ay;
            let uz = x[b3 + 2]! - az;
            let vx = x[c3]! - ax;
            let vy = x[c3 + 1]! - ay;
            let vz = x[c3 + 2]! - az;
            let wx = x[d3]! - ax;
            let wy = x[d3 + 1]! - ay;
            let wz = x[d3 + 2]! - az;

            let f0 = ux * b0 + vx * b3m + wx * b6;
            let f1 = ux * b1 + vx * b4 + wx * b7;
            let f2 = ux * b2 + vx * b5 + wx * b8;
            let f3 = uy * b0 + vy * b3m + wy * b6;
            let f4 = uy * b1 + vy * b4 + wy * b7;
            let f5 = uy * b2 + vy * b5 + wy * b8;
            let f6 = uz * b0 + vz * b3m + wz * b6;
            let f7 = uz * b1 + vz * b4 + wz * b7;
            let f8 = uz * b2 + vz * b5 + wz * b8;

            if (!inversionOnly) {
              // --- Deviatoric constraint: C_D = ||F||_F ---
              // Skip deviatoric shrinkage when cell is already heavily compressed (prevents C_D pulling through J=0).
              const preJ =
                f0 * (f4 * f8 - f5 * f7) + f1 * (f5 * f6 - f3 * f8) + f2 * (f3 * f7 - f4 * f6);
              if (preJ > 0.35) {
                const frob2 =
                  f0 * f0 +
                  f1 * f1 +
                  f2 * f2 +
                  f3 * f3 +
                  f4 * f4 +
                  f5 * f5 +
                  f6 * f6 +
                  f7 * f7 +
                  f8 * f8;
                const g1x = f0 * b0 + f1 * b1 + f2 * b2;
                const g1y = f3 * b0 + f4 * b1 + f5 * b2;
                const g1z = f6 * b0 + f7 * b1 + f8 * b2;
                const g2x = f0 * b3m + f1 * b4 + f2 * b5;
                const g2y = f3 * b3m + f4 * b4 + f5 * b5;
                const g2z = f6 * b3m + f7 * b4 + f8 * b5;
                const g3x = f0 * b6 + f1 * b7 + f2 * b8;
                const g3y = f3 * b6 + f4 * b7 + f5 * b8;
                const g3z = f6 * b6 + f7 * b7 + f8 * b8;
                const g0x = -(g1x + g2x + g3x);
                const g0y = -(g1y + g2y + g3y);
                const g0z = -(g1z + g2z + g3z);

                const n0d = long(g0x, g0y, g0z);
                const n1d = long(g1x, g1y, g1z);
                const n2d = long(g2x, g2y, g2z);
                const n3d = long(g3x, g3y, g3z);
                const wSumD = wa * n0d * n0d + wb * n1d * n1d + wc * n2d * n2d + wd * n3d * n3d;
                const alphaD = invDt2 / (mu * vol);
                let sD = -frob2 / (wSumD + alphaD * frob2 + 1e-18);
                const maxMD = Math.max(wa * n0d, wb * n1d, wc * n2d, wd * n3d);
                if (Math.abs(sD) * maxMD > 0.005) sD = (Math.sign(sD) * 0.005) / maxMD;
                x[a3]! += wa * sD * g0x;
                x[a3 + 1]! += wa * sD * g0y;
                x[a3 + 2]! += wa * sD * g0z;
                x[b3]! += wb * sD * g1x;
                x[b3 + 1]! += wb * sD * g1y;
                x[b3 + 2]! += wb * sD * g1z;
                x[c3]! += wc * sD * g2x;
                x[c3 + 1]! += wc * sD * g2y;
                x[c3 + 2]! += wc * sD * g2z;
                x[d3]! += wd * sD * g3x;
                x[d3 + 1]! += wd * sD * g3y;
                x[d3 + 2]! += wd * sD * g3z;

                ax = x[a3]!;
                ay = x[a3 + 1]!;
                az = x[a3 + 2]!;
                ux = x[b3]! - ax;
                uy = x[b3 + 1]! - ay;
                uz = x[b3 + 2]! - az;
                vx = x[c3]! - ax;
                vy = x[c3 + 1]! - ay;
                vz = x[c3 + 2]! - az;
                wx = x[d3]! - ax;
                wy = x[d3 + 1]! - ay;
                wz = x[d3 + 2]! - az;

                f0 = ux * b0 + vx * b3m + wx * b6;
                f1 = ux * b1 + vx * b4 + wx * b7;
                f2 = ux * b2 + vx * b5 + wx * b8;
                f3 = uy * b0 + vy * b3m + wy * b6;
                f4 = uy * b1 + vy * b4 + wy * b7;
                f5 = uy * b2 + vy * b5 + wy * b8;
                f6 = uz * b0 + vz * b3m + wz * b6;
                f7 = uz * b1 + vz * b4 + wz * b7;
                f8 = uz * b2 + vz * b5 + wz * b8;
              }
            }

            // --- Hydrostatic volume-preserving constraint: C_H = det(F) - (1 + mu/lam) ---
            const k0 = f4 * f8 - f5 * f7;
            const k1 = f5 * f6 - f3 * f8;
            const k2 = f3 * f7 - f4 * f6;
            const k3 = f2 * f7 - f1 * f8;
            const k4 = f0 * f8 - f2 * f6;
            const k5 = f1 * f6 - f0 * f7;
            const k6 = f1 * f5 - f2 * f4;
            const k7 = f2 * f3 - f0 * f5;
            const k8 = f0 * f4 - f1 * f3;
            const J = f0 * k0 + f1 * k1 + f2 * k2;
            if (inversionOnly && J >= 0.06) continue;
            const targetJ = inversionOnly ? 0.14 : gamma;
            const ch = J - targetJ;

            const h1x = k0 * b0 + k1 * b1 + k2 * b2;
            const h1y = k3 * b0 + k4 * b1 + k5 * b2;
            const h1z = k6 * b0 + k7 * b1 + k8 * b2;
            const h2x = k0 * b3m + k1 * b4 + k2 * b5;
            const h2y = k3 * b3m + k4 * b4 + k5 * b5;
            const h2z = k6 * b3m + k7 * b4 + k8 * b5;
            const h3x = k0 * b6 + k1 * b7 + k2 * b8;
            const h3y = k3 * b6 + k4 * b7 + k5 * b8;
            const h3z = k6 * b6 + k7 * b7 + k8 * b8;
            const h0x = -(h1x + h2x + h3x);
            const h0y = -(h1y + h2y + h3y);
            const h0z = -(h1z + h2z + h3z);

            const n0h = long(h0x, h0y, h0z);
            const n1h = long(h1x, h1y, h1z);
            const n2h = long(h2x, h2y, h2z);
            const n3h = long(h3x, h3y, h3z);
            const wSumH = wa * n0h * n0h + wb * n1h * n1h + wc * n2h * n2h + wd * n3h * n3h;
            const rawAlphaH = invDt2 / (lam * vol);
            const alphaH = inversionOnly ? 0 : J < 0.5 ? rawAlphaH * 0.1 : rawAlphaH;
            let sH = -ch / (wSumH + alphaH + 1e-18);
            const maxMH = Math.max(wa * n0h, wb * n1h, wc * n2h, wd * n3h);
            const limH = inversionOnly ? 0.004 : 0.005;
            if (Math.abs(sH) * maxMH > limH) sH = (Math.sign(sH) * limH) / maxMH;
            x[a3]! += wa * sH * h0x;
            x[a3 + 1]! += wa * sH * h0y;
            x[a3 + 2]! += wa * sH * h0z;
            x[b3]! += wb * sH * h1x;
            x[b3 + 1]! += wb * sH * h1y;
            x[b3 + 2]! += wb * sH * h1z;
            x[c3]! += wc * sH * h2x;
            x[c3 + 1]! += wc * sH * h2y;
            x[c3 + 2]! += wc * sH * h2z;
            x[d3]! += wd * sH * h3x;
            x[d3 + 1]! += wd * sH * h3y;
            x[d3 + 2]! += wd * sH * h3z;
          }
        }
      };

      solveTets(false);

      // 3. Graph-colored tension-only skin membrane fibres (slack skin wrinkles instead of pushing back).
      for (const batch of fibreBatches) {
        const end = batch.offset + batch.count;
        for (let e = batch.offset; e < end; e++) {
          const ia = fibreNodes[2 * e]!;
          const ib = fibreNodes[2 * e + 1]!;
          const wa = nodeInvMass[ia]!;
          const wb = nodeInvMass[ib]!;
          if (wa + wb === 0) continue;
          const a3 = 3 * ia;
          const b3 = 3 * ib;
          const dx = x[b3]! - x[a3]!;
          const dy = x[b3 + 1]! - x[a3 + 1]!;
          const dz = x[b3 + 2]! - x[a3 + 2]!;
          const len = long(dx, dy, dz);
          const restL = fibreRest[e]!;
          if (len <= restL || len < 1e-8) continue;
          const corr = (len - restL) / ((wa + wb + invFibreAlpha) * len);
          x[a3]! += wa * corr * dx;
          x[a3 + 1]! += wa * corr * dy;
          x[a3 + 2]! += wa * corr * dz;
          x[b3]! -= wb * corr * dx;
          x[b3 + 1]! -= wb * corr * dy;
          x[b3 + 2]! -= wb * corr * dz;
        }
      }

      // 4. Layer-0 fascial surface constraint: stick strictly to muscle-wall tangent plane with bounded tangential slip.
      if (allowSlide) {
        for (let i = 0; i < baseNodes; i++) {
          const slip = nodeSlip[i]!;
          if (border[i] || slip <= 0.02) continue;
          const i3 = 3 * i;
          const wtx = mix(wallPrev[i3]!, wallTarget[i3]!, alpha);
          const wty = mix(wallPrev[i3 + 1]!, wallTarget[i3 + 1]!, alpha);
          const wtz = mix(wallPrev[i3 + 2]!, wallTarget[i3 + 2]!, alpha);
          const nx = wallNormal[i3]!;
          const ny = wallNormal[i3 + 1]!;
          const nz = wallNormal[i3 + 2]!;
          const rx = x[i3]! - wtx;
          const ry = x[i3 + 1]! - wty;
          const rz = x[i3 + 2]! - wtz;
          const dn = rx * nx + ry * ny + rz * nz;
          // Project out normal separation/penetration; keep tangential fascial glide damped by retaining tether.
          let tx = rx - dn * nx;
          let ty = ry - dn * ny;
          let tz = rz - dn * nz;
          const tether = 1 / (1 + 26 * (1 - 0.72 * slip) * dt);
          tx *= tether;
          ty *= tether;
          tz *= tether;
          const tLen = long(tx, ty, tz);
          const maxGlide = 0.018 * slip;
          if (tLen > maxGlide && tLen > 1e-8) {
            const sc = maxGlide / tLen;
            tx *= sc;
            ty *= sc;
            tz *= sc;
          }
          x[i3] = wtx + tx;
          x[i3 + 1] = wty + ty;
          x[i3 + 2] = wtz + tz;
        }
      }

      // 5. Dynamic multi-region skin-to-skin & self-contact folds.
      if (allowContact) {
        const skinBase = LAYERS * baseNodes;
        for (let i = 0; i < baseNodes; i++) {
          if (border[i]) continue;
          const s3 = 3 * (skinBase + i);
          let px = x[s3]!;
          let py = x[s3 + 1]!;
          let pz = x[s3 + 2]!;

          const limit = rig.medial[i]!;
          // 5a. Breast-to-ribcage inframammary contact + medial breast-to-breast cleavage contact.
          if (overhang[i] && trunkField !== null) {
            // Map live point to standing spine_3 space in a single transform (`M_stand * M_live⁻¹`), matching GPU 1:1.
            const sx =
              spine2ToStand[0]! * px +
              spine2ToStand[4]! * py +
              spine2ToStand[8]! * pz +
              spine2ToStand[12]!;
            const sy =
              spine2ToStand[1]! * px +
              spine2ToStand[5]! * py +
              spine2ToStand[9]! * pz +
              spine2ToStand[13]!;
            const sz =
              spine2ToStand[2]! * px +
              spine2ToStand[6]! * py +
              spine2ToStand[10]! * pz +
              spine2ToStand[14]!;

            const u = (sx - trunkField.x0) / trunkField.cell;
            const vv = (sy - trunkField.y0) / trunkField.cell;
            const iu = Math.floor(u);
            const iv = Math.floor(vv);
            let pushedX = sx;
            let pushedY = sy;
            let pushedZ = sz;
            let hit = false;
            if (iu >= 0 && iv >= 0 && iu < trunkField.w - 1 && iv < trunkField.h - 1) {
              const fu = u - iu;
              const fv = vv - iv;
              const o = iv * trunkField.w + iu;
              const h0 = trunkField.z[o]!;
              const h1 = trunkField.z[o + 1]!;
              const h2 = trunkField.z[o + trunkField.w]!;
              const h3 = trunkField.z[o + trunkField.w + 1]!;
              const top =
                h0 * (1 - fu) * (1 - fv) + h1 * fu * (1 - fv) + h2 * (1 - fu) * fv + h3 * fu * fv;
              const depth = top - sz;
              if (depth > 0 && depth < 0.06) {
                const gx = ((h1 - h0) * (1 - fv) + (h3 - h2) * fv) / trunkField.cell;
                const gy = ((h2 - h0) * (1 - fu) + (h3 - h1) * fu) / trunkField.cell;
                const invL = 1 / long(gx, gy, 1);
                const dN = depth * invL;
                pushedX -= dN * gx * invL;
                pushedY -= dN * gy * invL;
                pushedZ += dN * invL;
                hit = true;
              }
            }
            // Medial cleavage plane: prevent left/right breasts from crossing sagittal midline `x = 0`.
            if ((pushedX - limit) * limit < 0) {
              pushedX = limit;
              hit = true;
            }
            if (hit) {
              // Map back from standing space to live space in one transform (`M_live * M_stand⁻¹`), matching GPU 1:1.
              px =
                standToSpine2[0]! * pushedX +
                standToSpine2[4]! * pushedY +
                standToSpine2[8]! * pushedZ +
                standToSpine2[12]!;
              py =
                standToSpine2[1]! * pushedX +
                standToSpine2[5]! * pushedY +
                standToSpine2[9]! * pushedZ +
                standToSpine2[13]!;
              pz =
                standToSpine2[2]! * pushedX +
                standToSpine2[6]! * pushedY +
                standToSpine2[10]! * pushedZ +
                standToSpine2[14]!;
              x[s3] = px;
              x[s3 + 1] = py;
              x[s3 + 2] = pz;
            }
          }

          const tag = contactTag[i]!;
          const glute = !overhang[i] && limit !== 0;
          if (tag === 0 && !glute && !overhang[i]) continue;

          // 5b. Medial contact moves with the hips, even during a turn.
          if (glute || (tag & (TAG_LEFT_THIGH | TAG_RIGHT_THIGH)) !== 0) {
            const nhx = glute ? limit : (tag & TAG_LEFT_THIGH) !== 0 ? 0.0025 : -0.0025;
            const hx =
              hipsLiveInv[0]! * px + hipsLiveInv[4]! * py + hipsLiveInv[8]! * pz + hipsLiveInv[12]!;
            const hy =
              hipsLiveInv[1]! * px + hipsLiveInv[5]! * py + hipsLiveInv[9]! * pz + hipsLiveInv[13]!;
            const hz =
              hipsLiveInv[2]! * px +
              hipsLiveInv[6]! * py +
              hipsLiveInv[10]! * pz +
              hipsLiveInv[14]!;
            if ((hx - nhx) * nhx < 0) {
              const ho = 16 * this.jHips;
              const M = pose.boneMatrices;
              px = M[ho]! * nhx + M[ho + 4]! * hy + M[ho + 8]! * hz + M[ho + 12]!;
              py = M[ho + 1]! * nhx + M[ho + 5]! * hy + M[ho + 9]! * hz + M[ho + 13]!;
              pz = M[ho + 2]! * nhx + M[ho + 6]! * hy + M[ho + 10]! * hz + M[ho + 14]!;
              x[s3] = px;
              x[s3 + 1] = py;
              x[s3 + 2] = pz;
            }
          }

          // 5c. Belly-to-anterior-thigh fold contact during hip flexion / squat.
          if ((tag & TAG_BELLY) !== 0) {
            for (const [leg, knee] of [
              [this.jLLeg, this.jLKnee],
              [this.jRLeg, this.jRKnee],
            ] as const) {
              if (
                pushOutCapsule(
                  x[s3]!,
                  x[s3 + 1]!,
                  x[s3 + 2]!,
                  wj[3 * leg]!,
                  wj[3 * leg + 1]!,
                  wj[3 * leg + 2]!,
                  wj[3 * knee]!,
                  wj[3 * knee + 1]!,
                  wj[3 * knee + 2]!,
                  radii.thigh,
                  x,
                  s3,
                )
              ) {
                px = x[s3]!;
                py = x[s3 + 1]!;
                pz = x[s3 + 2]!;
              }
            }
          }

          // 5d. Posterior thigh / hamstring-to-calf contact during deep knee flexion.
          if ((tag & TAG_POST_THIGH_L) !== 0) {
            pushOutCapsule(
              px,
              py,
              pz,
              wj[3 * this.jLKnee]!,
              wj[3 * this.jLKnee + 1]!,
              wj[3 * this.jLKnee + 2]!,
              wj[3 * this.jLFoot]!,
              wj[3 * this.jLFoot + 1]!,
              wj[3 * this.jLFoot + 2]!,
              radii.shin,
              x,
              s3,
            );
          } else if ((tag & TAG_POST_THIGH_R) !== 0) {
            pushOutCapsule(
              px,
              py,
              pz,
              wj[3 * this.jRKnee]!,
              wj[3 * this.jRKnee + 1]!,
              wj[3 * this.jRKnee + 2]!,
              wj[3 * this.jRFoot]!,
              wj[3 * this.jRFoot + 1]!,
              wj[3 * this.jRFoot + 2]!,
              radii.shin,
              x,
              s3,
            );
          }

          // 5e. Lateral trunk / outer breast against upper-arm capsules.
          if ((tag & TAG_TRUNK_LATERAL) !== 0 || overhang[i]) {
            for (const [arm, elb] of [
              [this.jLArm, this.jLElb],
              [this.jRArm, this.jRElb],
            ] as const) {
              pushOutCapsule(
                x[s3]!,
                x[s3 + 1]!,
                x[s3 + 2]!,
                wj[3 * arm]!,
                wj[3 * arm + 1]!,
                wj[3 * arm + 2]!,
                wj[3 * elb]!,
                wj[3 * elb + 1]!,
                wj[3 * elb + 2]!,
                radii.arm,
                x,
                s3,
              );
            }
          }
        }
      }

      // 5f-g. Enforce strict monotone layer separation on interior columns BEFORE strict star-guarded live recovery
      // (locked border & all Layer-0 wall nodes stay exact; zero previously positive incident cells can flip).
      this.enforceLayers();
      this.solveStarRecovery(this.x, RECOVERY_SWEEPS, true, true, 0.02);

      // 6. Update velocities with kinematic-relative visco-elastic damping (zero artificial drag on turns/walks).
      const invDt = 1 / dt;
      const maxVel = 3.5;
      for (let i = 0; i < baseNodes; i++) {
        const i3 = 3 * i;
        const vkx = (wallTarget[i3]! - wallPrev[i3]!) / Math.max(dtFrame, 1e-4);
        const vky = (wallTarget[i3 + 1]! - wallPrev[i3 + 1]!) / Math.max(dtFrame, 1e-4);
        const vkz = (wallTarget[i3 + 2]! - wallPrev[i3 + 2]!) / Math.max(dtFrame, 1e-4);
        for (let l = 0; l <= LAYERS; l++) {
          const nIdx = l * baseNodes + i;
          const n3 = 3 * nIdx;
          if (border[i] || (l === 0 && (!allowSlide || nodeSlip[i]! <= 0.02))) {
            v[n3] = vkx;
            v[n3 + 1] = vky;
            v[n3 + 2] = vkz;
            continue;
          }
          let vx = (x[n3]! - xPrev[n3]!) * invDt;
          let vy = (x[n3 + 1]! - xPrev[n3 + 1]!) * invDt;
          let vz = (x[n3 + 2]! - xPrev[n3 + 2]!) * invDt;
          vx = vkx + (vx - vkx) * dampFactor;
          vy = vky + (vy - vky) * dampFactor;
          vz = vkz + (vz - vkz) * dampFactor;
          const spd = long(vx, vy, vz);
          if (spd > maxVel) {
            const sc = maxVel / spd;
            vx *= sc;
            vy *= sc;
            vz *= sc;
          }
          v[n3] = vx;
          v[n3 + 1] = vy;
          v[n3 + 2] = vz;
        }
      }
    }

    return pose;
  }

  /** Computes current minimum & mean tetrahedral volume Jacobian `det(F)`, active inversions, and signed adjacent-layer gaps. */
  volumeStats(): {
    minJ: number;
    meanJ: number;
    maxSlideMm: number;
    activeTets: number;
    invertedCount: number;
    invertedVolCm3: number;
    minLayerGapMm: number;
  } {
    const { tetNodes, tetCount, baseNodes } = this.colored;
    const { tetInvRest, tetMat } = this.rig;
    const { x, wallTarget, wallNormal } = this;
    let minJ = Infinity;
    let sumJ = 0;
    let count = 0;
    let invertedCount = 0;
    let invertedVol = 0;
    for (let e = 0; e < tetCount; e++) {
      const vol = tetMat[4 * e]!;
      if (vol <= 0) continue;
      const o4 = 4 * e;
      const a = 3 * tetNodes[o4]!;
      const b = 3 * tetNodes[o4 + 1]!;
      const c = 3 * tetNodes[o4 + 2]!;
      const d = 3 * tetNodes[o4 + 3]!;
      const o9 = 9 * e;
      const b0 = tetInvRest[o9]!;
      const b1 = tetInvRest[o9 + 1]!;
      const b2 = tetInvRest[o9 + 2]!;
      const b3 = tetInvRest[o9 + 3]!;
      const b4 = tetInvRest[o9 + 4]!;
      const b5 = tetInvRest[o9 + 5]!;
      const b6 = tetInvRest[o9 + 6]!;
      const b7 = tetInvRest[o9 + 7]!;
      const b8 = tetInvRest[o9 + 8]!;
      const ux = x[b]! - x[a]!;
      const uy = x[b + 1]! - x[a + 1]!;
      const uz = x[b + 2]! - x[a + 2]!;
      const vx = x[c]! - x[a]!;
      const vy = x[c + 1]! - x[a + 1]!;
      const vz = x[c + 2]! - x[a + 2]!;
      const wx = x[d]! - x[a]!;
      const wy = x[d + 1]! - x[a + 1]!;
      const wz = x[d + 2]! - x[a + 2]!;
      const f0 = ux * b0 + vx * b3 + wx * b6;
      const f1 = ux * b1 + vx * b4 + wx * b7;
      const f2 = ux * b2 + vx * b5 + wx * b8;
      const f3 = uy * b0 + vy * b3 + wy * b6;
      const f4 = uy * b1 + vy * b4 + wy * b7;
      const f5 = uy * b2 + vy * b5 + wy * b8;
      const f6 = uz * b0 + vz * b3 + wz * b6;
      const f7 = uz * b1 + vz * b4 + wz * b7;
      const f8 = uz * b2 + vz * b5 + wz * b8;
      const J = f0 * (f4 * f8 - f5 * f7) + f1 * (f5 * f6 - f3 * f8) + f2 * (f3 * f7 - f4 * f6);
      if (J < minJ) minJ = J;
      if (J <= 0) {
        invertedCount++;
        invertedVol += vol;
      }
      sumJ += J;
      count++;
    }
    let maxSlide = 0;
    let minGap = Infinity;
    for (let i = 0; i < baseNodes; i++) {
      const i3 = 3 * i;
      const s = long(
        x[i3]! - wallTarget[i3]!,
        x[i3 + 1]! - wallTarget[i3 + 1]!,
        x[i3 + 2]! - wallTarget[i3 + 2]!,
      );
      if (s > maxSlide) maxSlide = s;
      const nx = wallNormal[i3]!;
      const ny = wallNormal[i3 + 1]!;
      const nz = wallNormal[i3 + 2]!;
      const n1 = 3 * (baseNodes + i);
      const n2 = 3 * (2 * baseNodes + i);
      const g01 =
        (x[n1]! - x[i3]!) * nx + (x[n1 + 1]! - x[i3 + 1]!) * ny + (x[n1 + 2]! - x[i3 + 2]!) * nz;
      const g12 =
        (x[n2]! - x[n1]!) * nx + (x[n2 + 1]! - x[n1 + 1]!) * ny + (x[n2 + 2]! - x[n1 + 2]!) * nz;
      if (g01 < minGap) minGap = g01;
      if (g12 < minGap) minGap = g12;
    }
    return {
      minJ,
      meanJ: sumJ / Math.max(1, count),
      maxSlideMm: maxSlide * 1000,
      activeTets: count,
      invertedCount,
      invertedVolCm3: invertedVol * 1e6,
      minLayerGapMm: minGap * 1000,
    };
  }
}

/** Exact inverse of a rigid column-major 4×4 transform `M[16*idx..]` (`R^T`, `-R^T t`). */
export function invertRigidMat4(M: Float32Array, idx: number): Float32Array<ArrayBuffer> {
  const o = 16 * idx;
  const r00 = M[o]!;
  const r10 = M[o + 1]!;
  const r20 = M[o + 2]!;
  const r01 = M[o + 4]!;
  const r11 = M[o + 5]!;
  const r21 = M[o + 6]!;
  const r02 = M[o + 8]!;
  const r12 = M[o + 9]!;
  const r22 = M[o + 10]!;
  const tx = M[o + 12]!;
  const ty = M[o + 13]!;
  const tz = M[o + 14]!;
  const out = new Float32Array(16);
  out[0] = r00;
  out[1] = r01;
  out[2] = r02;
  out[4] = r10;
  out[5] = r11;
  out[6] = r12;
  out[8] = r20;
  out[9] = r21;
  out[10] = r22;
  out[12] = -(r00 * tx + r10 * ty + r20 * tz);
  out[13] = -(r01 * tx + r11 * ty + r21 * tz);
  out[14] = -(r02 * tx + r12 * ty + r22 * tz);
  out[15] = 1;
  return out;
}

/** Multiplies column-major 4×4 `A` (at `16*idx`) with `B` (16 floats). */
function mulRigidMat4(A: Float32Array, idx: number, B: Float32Array): Float32Array<ArrayBuffer> {
  const o = 16 * idx;
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    const b0 = B[4 * c]!;
    const b1 = B[4 * c + 1]!;
    const b2 = B[4 * c + 2]!;
    const b3 = B[4 * c + 3]!;
    for (let r = 0; r < 4; r++) {
      out[4 * c + r] =
        A[o + r]! * b0 + A[o + 4 + r]! * b1 + A[o + 8 + r]! * b2 + A[o + 12 + r]! * b3;
    }
  }
  return out;
}
