import { skinNeighbours } from "../body/anatomy.ts";
import { buildBareFootData, retractBareFeet } from "../body/feet.ts";
import { type GroundPatch, type GroundSupport, ribWeight } from "../body/ground.ts";
import { areaNormals, type BodyModel, clamp, long, mix, smooth, volume } from "../body/model.ts";
import {
  correctiveOffset,
  DRIVER,
  type EvaluatedPose,
  type PoseFrame,
  Poser,
  type Quat,
  quatRotate,
  SKIN_LBS_BLEND,
  type SoleLandmark,
  shoulderShare,
  skinLbsWeight,
  type Vec,
} from "../body/pose.ts";
import {
  armCapsuleScale,
  armSites,
  contactPatches,
  contactSlope,
  type HeightField,
  MAX_CONTACT_STEP,
  medialPlanes,
  resolvePatches,
  SKIN_FRICTION,
  trunkContact,
} from "./contact.ts";
import { AXILLARY_TETHER, breastRootDepth, midlineAttachment } from "./material.ts";
import { Palms, palmRates } from "./palm.ts";
import {
  COMPRESSION_START,
  cageCells,
  fibreResponse,
  GRAVITY,
  LAYERS,
  skinEdges,
  type Tissue,
} from "./tissue.ts";

/*
 * Dynamic volumetric soft-tissue mechanics (Macklin & Müller 2021 XPBD Stable
 * Neo-Hookean + fascial tangential sliding + multi-region skin-to-skin contact).
 *
 * The exact same graph-colored topology, material constants, fascial slip map,
 * and constraint math drive both this CPU reference solver (unit-tested against
 * the exact Newton-FEM solver in `sim/tissue.ts`) and the real-time WebGPU
 * compute pipeline in `render/dynamics.ts`.
 */

/** Shared kinematic-target unfolding, rebase recovery, and per-substep star-guarded recovery sweep counts (CPU & GPU 1:1). */
export const KIN_RELAX_SWEEPS = 6;
export const KIN_STRICT_SWEEPS = 2;
export const REBASE_RECOVERY_SWEEPS = 2;
export const RECOVERY_SWEEPS = 2;
export const MAX_ELASTIC_STEP = 0.005;
export const MIN_LAYER_GAP = 0.0018;
// The internal interface cannot share the ground with the surface.
// At an oblique insertion only half the available height may remain.
const innerClearance = (wallY: number) => clamp(0.5 * wallY, 0, MIN_LAYER_GAP);

// Bound the sideways correction where the floor and wall nearly coincide.
export const MIN_FLOOR_TANGENT_SQ = 0.15;
/** Estimated shear strain limits, measured relative to each moving insertion.
 * The mobile surface can travel farther than the deep fat. Compression
 * progressively recruits both layers without limiting normal indentation. */
export const SHEAR = {
  deep: 0.38,
  free: 0.9,
  pressed: 0.32,
  onset: 0.06,
  full: 0.42,
  /** Cubic loss relative to linear damping, in s²/m². */
  rate: 3,
} as const;

/** Studio batches whole ticks. Direct callers can supply arbitrary intervals
 * up to 1/30 s, with a little headroom for timestamp jitter near 60 Hz. */
export const MOTION_HZ = 240;
export const MAX_SUBSTEPS = MOTION_HZ / 30;
export function motionSubsteps(seconds: number): number {
  return Math.max(1, Math.min(MAX_SUBSTEPS, Math.ceil(seconds / 0.0045)));
}

// During deep flexion, dual-quaternion skinning pulls the posterior hip
// through a wide arc. The fat layer is then several times its rest volume
// before the first solve. Blend toward linear skinning on that arc only.
export const HIP_FLEXION = { start: 0.25, full: 0.8, near: 0.02, far: 0.08, blend: 0.95 } as const;

// Trigger before a cell collapses. During motion the wall is fixed and only
// the two mobile layers can respond. Keep a larger reserve of signed volume.
export const RECOVERY = {
  // Use 15 mm as the reference length for weak gradients on broad faces.
  // Limit each correction so a numerical repair cannot propel mobile
  // tissue through an adjacent layer in the next substep.
  // A roll can load the same fold against both the floor and its inner
  // wall. Only reversed cells need the extra projections to clear both.
  live: { tau: 0.18, reserve: 0.02, passes: 3, repairPasses: 4, maxStep: 0.0035, length: 0.015 },
  pose: {
    tau: 0.18,
    jHi: 1.6,
    wHi: 0.35,
    kAnchor: 40,
    h: 0.0008,
    maxStep: 0.008,
    repairStep: 0.00055,
  },
  // At the hip the front folds while the back stretches. Smooth the
  // penalty over both layer gaps and resist moving the whole attachment
  // when two nearly equivalent corrections compete in a deep bend.
  hip: { kAnchor: 120, h: 2 * MIN_LAYER_GAP },
  // The posterior fold runs up to the pinned shoulder edge.
  shoulder: { bottom: 1.16, front: 0.04 },
} as const;

export const pelvicSupport = (y: number, z: number): number =>
  smooth(1.1, 1, y) * smooth(0.55, 0.7, y) * smooth(0, 0.07, z);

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
    readonly armSites: Float32Array<ArrayBuffer>;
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
  readonly female: boolean;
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
  /** Standing vertical, carried by each tissue column on a change of pose. */
  readonly unposedUp: Float32Array<ArrayBuffer>;
  /** Standing load displacement in local coordinates for the middle and skin layers (metres). */
  readonly unposedLoad: Float32Array<ArrayBuffer>;
  /** Standing equilibrium cage positions (`3 * nodeCount`, layer 0/1/2) from Newton-FEM `Tissue`. */
  readonly settledCage: Float32Array<ArrayBuffer>;
  /** Per-tet rest inverse matrix `Dm⁻¹` (`9 * tetCount`) in colored tet order. */
  readonly tetInvRest: Float32Array<ArrayBuffer>;
  /** Per-tet packed material `(vol, mu, lambda, gamma = 1 + mu/lambda)` (`4 * tetCount`) in colored order. */
  readonly tetMat: Float32Array<ArrayBuffer>;
  /** Upper bound on squared shear frequency, s⁻², in the same order. */
  readonly shearRate2: Float32Array<ArrayBuffer>;
  /** Pairs of rest length (m) and compliance (m/N) in colored fibre order. */
  readonly fibreMaterial: Float32Array<ArrayBuffer>;
  /** Pose-relative velocity decay and tissue relaxation rate (1/s) per column. */
  readonly damping: Float32Array<ArrayBuffer>;
  /** Transient through-thickness stiffness of the outer layer, N/m. */
  readonly relaxation: Float32Array<ArrayBuffer>;
  /** Signed contact response frequency, selecting the left or right palm. */
  readonly palmRate: Float32Array<ArrayBuffer>;
  /** Fraction of the deep breast root carried with the ribs. */
  readonly ribFollow: Float32Array<ArrayBuffer>;
  /** Safe tangential excursion per layer beside the shoulder, in metres. */
  readonly deepGlide: Float32Array<ArrayBuffer>;
  /** Stiffness per unit mass (1/s²) at the moving shoulder attachment. */
  readonly axillaryTether: Float32Array<ArrayBuffer>;
  /** Combined shoulder and inframammary attachment, in s⁻². */
  readonly fascialTether: Float32Array<ArrayBuffer>;
  /** Per column: rest length (m), tensile stiffness per mass (s⁻²), insertion rise (m). */
  readonly septa: Float32Array<ArrayBuffer>;
  /** Longitudinal support lost to constraint splitting at MOTION_HZ, in s⁻². */
  readonly breastSupport: Float32Array<ArrayBuffer>;
  readonly compression: number;
  /** Per-node inverse mass (`nodeCount`): `0` for fixed border nodes, `>0` for sliding wall & free fat/skin. */
  readonly nodeInvMass: Float32Array<ArrayBuffer>;
  /** Per-base-node fascial mobility scaled by body fat depth (`baseNodes`). */
  readonly nodeSlip: Float32Array<ArrayBuffer>;
  /** Per-base-node breast overhang flag (`baseNodes`, 1 where breast overhang may rest on trunk). */
  readonly overhang: Uint8Array<ArrayBuffer>;
  /** Signed contact limit in standing chest or hip coordinates. */
  readonly medial: Float32Array<ArrayBuffer>;
  /** Opposing medial columns that can share pressure. */
  readonly breastSites: Float32Array<ArrayBuffer>;
  /** Sparse skin-to-skin contacts in both directions. */
  readonly patches: Float32Array<ArrayBuffer>;
  /** Rib and hip limits, then shoulder and breast contacts, one vec4 per vertex per block. */
  readonly skinBindings: Float32Array<ArrayBuffer>;
  /** Trunk height field in standing spine_3 space, null for a flat chest. */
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
  /** Standing reference skin (`3 * skinCount`) for the initial load. */
  readonly standingSkin: Float32Array<ArrayBuffer>;
  /** Unloaded standing positions of the three cage layers (`3 * nodeCount`). */
  readonly standingCageX: Float32Array<ArrayBuffer>;
  /** Leg length from hip to sole (metres), scaling walk/squat kinematics accurately for any stature. */
  readonly legLength: number;
  /** Joint-local support hull, including the articulated soles. */
  readonly ground: GroundSupport;
}

/** The volume gradient of a broad cell falls as its altitude grows.
 * Scale the regularisation length with the unloaded column beyond the
 * first 10 cm. Preserve the step limit and the no-flip checks. */
export function recoveryRegularization(rig: DynamicRigData, col: number): number {
  const { standingCageX: x, overhang } = rig;
  const length = RECOVERY.live.length;
  if (!overhang[col]) return 1 / length ** 2;
  const a = 3 * col;
  const b = a + 3 * LAYERS * overhang.length;
  const depth = long(x[b]! - x[a]!, x[b + 1]! - x[a + 1]!, x[b + 2]! - x[a + 2]!);
  return 1 / (length ** 2 + (0.075 * Math.max(0, depth - 0.1)) ** 2);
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

  const { cage, skinCount, template: T } = model;
  const baseNodes = cage.nodes.length;
  const nodeCount = baseNodes * (LAYERS + 1);
  const tris = cage.tris;
  const tetCount = tris.length * LAYERS;
  const rawTets = cageCells(tris, baseNodes);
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

  const rawFibres = skinEdges(tris, baseNodes);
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
    const glide = clamp(rawMob * (0.25 + 0.75 * lock), 0, 0.85);
    fascialSlip[i] = glide * (1 - midlineAttachment(ax, ty, tz));

    let tag = 0;
    if (ty > 0.5 && ty < 0.8 && ax > 0.015 && ax < 0.24) {
      tag |= tx > 0 ? TAG_LEFT_THIGH : TAG_RIGHT_THIGH;
      if (tz < -0.01) tag |= tx > 0 ? TAG_POST_THIGH_L : TAG_POST_THIGH_R;
    }
    // Skin on a limb is continuous with its root. Testing it against
    // its own bone capsule wedges the joint open during flexion.
    const owner = model.jointNames[model.boneIndex[4 * v]!]!;
    if (ty > 0.82 && ty < 1.1 && ax < 0.19 && tz > 0.02 && !owner.endsWith("_leg")) {
      tag |= TAG_BELLY;
    }
    if (ty > 1.0 && ty < 1.36 && ax > 0.1 && ax < 0.22 && !owner.endsWith("_arm")) {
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

  const { from: adjOffset, to: adjIndex, motion: adjWeight } = skinNeighbours(model);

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
    softMap: { vertexToSoft, adjOffset, adjIndex, adjWeight, armSites: armSites(model) },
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

/** Inverse of the blended rotation used to carry local offsets with a live vertex. */
export function inverseSkinRotation(
  poser: Poser,
  standingDualQuats: Float32Array,
  v: number,
): Quat {
  const { boneIndex, boneWeight } = poser.twist;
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
  return [-rx * inv, -ry * inv, -rz * inv, rw * inv];
}

/** Carry the wall normal and each layer's standing displacement in the
 * column's local frame. Only a clip discontinuity uses this initial load. */
function unposeStandingCage(
  poser: Poser,
  tissue: Tissue,
  standingDualQuats: Float32Array,
  vertexList: Uint32Array,
) {
  const count = vertexList.length;
  const { X, x } = tissue;
  const unposedWallNormal = new Float32Array(3 * count);
  const unposedUp = new Float32Array(3 * count);
  const unposedLoad = new Float32Array(3 * LAYERS * count);
  for (let idx = 0; idx < count; idx++) {
    const v = vertexList[idx]!;
    const inverse = inverseSkinRotation(poser, standingDualQuats, v);
    const w = 3 * idx;
    const s = 3 * LAYERS * count + w;
    // The true prism axis preserves positive layer spacing at concave creases.
    const [nx, ny, nz] = quatRotate(inverse, [
      X[s]! - X[w]!,
      X[s + 1]! - X[w + 1]!,
      X[s + 2]! - X[w + 2]!,
    ]);
    const length = long(nx, ny, nz) || 1;
    unposedWallNormal.set([nx / length, ny / length, nz / length], w);
    unposedUp.set(quatRotate(inverse, [0, 1, 0]), w);
    if (!tissue.free[count + idx]) continue;
    for (let l = 1; l <= LAYERS; l++) {
      const k = 3 * l * count + w;
      const displacement = quatRotate(inverse, [
        x[k]! - X[k]!,
        x[k + 1]! - X[k + 1]!,
        x[k + 2]! - X[k + 2]!,
      ]);
      unposedLoad.set(displacement, k - 3 * count);
    }
  }
  return { unposedWallNormal, unposedUp, unposedLoad };
}

/** The cage ends at fascia. Estimate the yielding muscle depth
 * from the fitted girths. These broad tapers leave the rib wall fixed
 * and put most of the additional travel over the shoulder and hip. */
function muscleDepth(x: number, y: number, z: number, r: DynamicRigData["radii"]) {
  const hip =
    smooth(0.19, 0.12, x) *
    smooth(0.55, 0.75, y) *
    smooth(0.96, 0.88, y) *
    smooth(-0.004, -0.05, z);
  const arm =
    smooth(0.155, 0.235, x) * smooth(0.5, 0.36, x) * smooth(1.05, 1.22, y) * smooth(1.46, 1.38, y);
  const thigh = smooth(0.42, 0.55, y) * smooth(0.98, 0.85, y);
  const calf = smooth(0.17, 0.28, y) * smooth(0.48, 0.35, y);
  const waist = smooth(0.89, 1.03, y) * smooth(1.12, 1.045, y) * smooth(0.235, 0.16, x);
  return Math.max(
    0.4 * r.arm * arm,
    0.25 * r.thigh * thigh,
    0.32 * r.thigh * hip,
    0.24 * r.shin * calf,
    0.08 * r.trunkHalfZ * waist,
  );
}

/** Sample the unloaded cage and rigid silhouette in joint coordinates.
 * Weight falls on deformable columns until the core, a limb or the soles
 * take the remaining load. The actual displacement is solved in the cage. */
function bodySupport(
  model: BodyModel,
  stand: EvaluatedPose,
  joints: Float64Array,
  skin: Float32Array,
  tissue: Tissue,
  vertexToSoft: Uint32Array,
  ribFollow: Float32Array,
  radii: DynamicRigData["radii"],
): Pick<GroundSupport, "center" | "segments" | "fascia"> {
  const segments = model.jointNames.map((_, joint) => ({
    joint,
    center: [joints[3 * joint]!, joints[3 * joint + 1]!, joints[3 * joint + 2]!] as Vec,
    radius: 0,
    rigid: [] as Vec[],
    patches: [] as GroundPatch[],
  }));
  const inverses = segments.map(({ joint }) => invertRigidMat4(stand.boneMatrices, joint));
  const local = (joint: number, p: ArrayLike<number>, a: number, point = true): Vec => {
    const inv = inverses[joint]!;
    const at = (d: number) =>
      inv[d]! * p[a]! +
      inv[4 + d]! * p[a + 1]! +
      inv[8 + d]! * p[a + 2]! +
      (point ? inv[12 + d]! : 0);
    const v: Vec = [at(0), at(1), at(2)];
    if (point) {
      const segment = segments[joint]!;
      const [x, y, z] = segment.center;
      segment.radius = Math.max(segment.radius, long(v[0] - x, v[1] - y, v[2] - z));
    }
    return v;
  };
  const directions = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
  ] as const;
  const count = directions.length * segments.length;
  const scores = new Float64Array(count).fill(-Infinity);
  const picked = new Int32Array(count).fill(-1);
  for (let v = 0; v < model.skinCount; v++) {
    const a = 3 * v;
    if (model.template[a + 1]! < 0.14 || vertexToSoft[v] !== 0xffffffff) continue;
    const start = model.boneIndex[4 * v]! * directions.length;
    for (const [d, [u, w]] of directions.entries()) {
      const projection = u * skin[a]! + w * skin[a + 2]!;
      if (projection > scores[start + d]!) {
        scores[start + d] = projection;
        picked[start + d] = v;
      }
    }
  }
  for (const v of new Set(picked)) {
    if (v < 0) continue;
    const joint = model.boneIndex[4 * v]!;
    segments[joint]!.rigid.push(local(joint, skin, 3 * v));
  }
  const { nodes, border } = model.cage;
  const fascia = new Float32Array(2 * nodes.length);
  const modulus = tissue.constrainedModulus();
  const normals = areaNormals(skin, model.skinQuads, model.skinCount);
  const chest = model.jointNames.indexOf("spine_3");
  for (let i = 0; i < nodes.length; i++) {
    const v = nodes[i]!,
      joint = model.boneIndex[4 * v]!;
    const segment = segments[joint]!;
    const site = (j: number) => ({
      skin: local(j, tissue.X, 3 * (i + LAYERS * nodes.length)),
      wall: local(j, tissue.X, 3 * i),
      normal: local(j, normals, 3 * v, false),
    });
    const { skin: surface, wall, normal } = site(joint);
    const dx = surface[0] - wall[0],
      dy = surface[1] - wall[1],
      dz = surface[2] - wall[2];
    const depth = long(dx, dy, dz);
    const fixed = border[i] || depth <= 2 * MIN_LAYER_GAP;
    // Breathing and blended joint motion can take a column below the
    // rigid support sample. Even without yielding muscle, keep both
    // layer gaps clear of the floor. A fixed column keeps its full depth.
    fascia[2 * i + 1] = fixed ? 1 : (2 * MIN_LAYER_GAP) / depth;
    const t = 3 * v;
    const arm = model.jointNames[joint]!.endsWith("_arm");
    const attachment = arm ? model.parents[joint]! : chest;
    const follow = arm
      ? shoulderShare(
          model.template[t]!,
          model.template[t + 1]!,
          model.template[t + 2]!,
          model.boneWeight[4 * v]!,
        )
      : joint === chest
        ? 0
        : ribFollow[i]!;
    if (fixed && !follow) {
      segment.rigid.push(surface);
      continue;
    }
    // At a common effective modulus, the two depths in series share
    // normal strain equally. Leave at least 40% of the deep cushion
    // and both cage gaps at the hard stop.
    const deep = fixed
      ? 0
      : muscleDepth(
          Math.abs(model.template[t]!),
          model.template[t + 1]!,
          model.template[t + 2]!,
          radii,
        );
    if (deep) fascia[2 * i] = deep / (depth + deep);
    segment.patches.push({
      skin: surface,
      wall,
      normal,
      ...(follow ? { attachment: { joint: attachment, follow, ...site(attachment) } } : {}),
      margin: fixed ? 1 : (2 * MIN_LAYER_GAP - 0.6 * deep) / depth,
      depth: depth + deep,
      force: fixed ? 0 : modulus[i]! * tissue.area[i]!,
    });
  }
  const centroid = new Float64Array(3);
  volume(skin, model.skinQuads, centroid);
  const center = local(model.jointNames.indexOf("hips"), centroid, 0);
  return { center, segments: segments.filter((s) => s.radius > 0), fascia };
}

/**
 * Packages the per-body rest tetrahedral matrices, material parameters, fibre rest lengths,
 * fascial mobility weights, and unposed skin/wall for real-time XPBD simulation.
 */
export function buildDynamicRigData(params: {
  weightKg: number;
  model: BodyModel;
  poser: Poser;
  female: boolean;
  joints: Float64Array;
  standingQuats: readonly Quat[];
  standEval: EvaluatedPose;
  floorY: number;
  standingRestSkin: Float32Array;
  standingWallSkin: Float32Array;
  standingSettledSkin: Float32Array;
  skinBindings: Float32Array<ArrayBuffer>;
  tissue: Tissue;
  damping: Float32Array<ArrayBuffer>;
  axillaryTether: Float32Array<ArrayBuffer>;
  fascialTether: Float32Array<ArrayBuffer>;
  fatDepthMm: Float32Array;
  breastLoad: readonly [number, number] | undefined;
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
    tissue,
    damping,
    fatDepthMm,
    radii,
  } = params;
  const colored = coloredCageOf(model);
  const { cage, skinCount } = model;
  const { baseNodes, nodeCount, tetOrder, fibreOrder } = colored;
  const { X: restCageX, x: settledCageX, mass, overhang, field: trunkField } = tissue;

  // Standing evaluation for unskinning rest skin & wall back to bone-rest space.
  const { standEval } = params;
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
  const { unposedWallNormal, unposedUp, unposedLoad } = unposeStandingCage(
    poser,
    tissue,
    standEval.dualQuats,
    cage.nodes,
  );

  const { tetInvRest, tetMat, fibreMaterial, septa } = tissue.pack(tetOrder, fibreOrder);
  // Per-node inverse mass & fat-depth-scaled fascial mobility.
  const nodeInvMass = new Float32Array(nodeCount);
  const nodeSlip = new Float32Array(baseNodes);
  // Limit glide by the narrowest incident wall triangle. A long thin
  // face can turn inside out well before a column travels one edge
  // length. Its smallest altitude is twice the area over the longest edge.
  const span = new Float32Array(baseNodes).fill(Infinity);
  const edge = new Uint8Array(baseNodes);
  for (let t = 0; t < cage.tris.length; t += 3) {
    const a = cage.tris[t]!,
      b = cage.tris[t + 1]!,
      c = cage.tris[t + 2]!;
    const i = 3 * a,
      j = 3 * b,
      k = 3 * c;
    const ux = restCageX[j]! - restCageX[i]!,
      uy = restCageX[j + 1]! - restCageX[i + 1]!,
      uz = restCageX[j + 2]! - restCageX[i + 2]!;
    const vx = restCageX[k]! - restCageX[i]!,
      vy = restCageX[k + 1]! - restCageX[i + 1]!,
      vz = restCageX[k + 2]! - restCageX[i + 2]!;
    const ab = long(ux, uy, uz),
      ac = long(vx, vy, vz),
      bc = long(ux - vx, uy - vy, uz - vz);
    const alt =
      long(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / Math.max(1e-8, ab, ac, bc);
    span[a] = Math.min(span[a]!, alt);
    span[b] = Math.min(span[b]!, alt);
    span[c] = Math.min(span[c]!, alt);
    if (cage.border[a]! + cage.border[b]! + cage.border[c]! >= 2) edge[a] = edge[b] = edge[c] = 1;
  }
  // When two sides of a triangle glide toward each other, leave at
  // least a third of its altitude. At the shoulder a slanted cell can
  // collapse sooner still. A tangential shift d of its wall corner
  // changes J by ∇J·d. Limit that contribution to a third as well.
  const glideLimit = span.map((width) => width / 3);
  const { vTetOffset, vTetIndex, tetNodes } = colored;
  for (let i = 0; i < baseNodes; i++) {
    const v = 3 * cage.nodes[i]!;
    if (model.template[v + 1]! < RECOVERY.shoulder.bottom || Math.abs(model.template[v]!) < 0.14)
      continue;
    const a = 3 * i,
      b = a + 3 * LAYERS * baseNodes;
    const dx = restCageX[b]! - restCageX[a]!,
      dy = restCageX[b + 1]! - restCageX[a + 1]!,
      dz = restCageX[b + 2]! - restCageX[a + 2]!;
    const depth2 = dx * dx + dy * dy + dz * dz;
    for (let k = vTetOffset[i]!; k < vTetOffset[i + 1]!; k++) {
      const e = vTetIndex[k]!,
        t = 4 * e;
      if (!tetMat[t]) continue;
      // The three rows of the inverse rest matrix are the gradients
      // at corners 1..3. Their negative sum is the gradient at 0.
      const corner =
        tetNodes[t] === i ? 0 : tetNodes[t + 1] === i ? 1 : tetNodes[t + 2] === i ? 2 : 3;
      const component = (j: number) =>
        corner === 0
          ? -(tetInvRest[j]! + tetInvRest[j + 3]! + tetInvRest[j + 6]!)
          : tetInvRest[j + 3 * (corner - 1)]!;
      const gx = component(9 * e),
        gy = component(9 * e + 1),
        gz = component(9 * e + 2);
      const along = (gx * dx + gy * dy + gz * dz) / (depth2 + 1e-12);
      const slope = long(gx - along * dx, gy - along * dy, gz - along * dz);
      if (slope > 0) glideLimit[i] = Math.min(glideLimit[i]!, 1 / (3 * slope));
    }
  }
  // As the loaded root grows deeper than the rib wall, recruit the
  // axillary tail into the same frame. Keep the rear fold mobile.
  const attachment = (load = 1) => ({
    load,
    front: mix(0.09, 0.025, smooth(0.1, 0.165, breastRootDepth(load))),
  });
  const left = attachment(params.breastLoad?.[0]);
  const right = attachment(params.breastLoad?.[1]);
  const ribFollow = new Float32Array(baseNodes);
  const deepGlide = new Float32Array(baseNodes);
  const fascialTether = params.fascialTether.slice();
  for (let i = 0; i < baseNodes; i++) {
    const v = 3 * cage.nodes[i]!;
    const x = Math.abs(model.template[v]!);
    const y = model.template[v + 1]!,
      z = model.template[v + 2]!;
    // At a slanted wall even a positive normal gap can leave an inverted
    // cell. Limit deep shear by the same span as wall glide. Where
    // glide ends at a fixed insertion, extend the strain limit to skin.
    if (y > RECOVERY.shoulder.bottom && x > 0.14 && !overhang[i]) deepGlide[i] = glideLimit[i]!;
    if (cage.border[i]) {
      nodeSlip[i] = 0;
      continue;
    }
    // Thicker subcutaneous adipose glides more freely over deep fascia than paper-thin skin.
    const dMm = fatDepthMm[cage.nodes[i]!] ?? 6;
    const mobility = colored.fascialSlip[i]! * smooth(4, 18, dMm);
    // The full hip ring shares the same bound. The front of the hip
    // compresses as the gluteal fold stretches during flexion.
    const patch = (y > 1.085 && y < 1.41 && (z > 0.01 || x > 0.14)) || (y > 0.71 && y < 0.98);
    // The load tightens the deep attachment. Limit glide at the root
    // without pinning either mobile layer or changing the torso behind it.
    const { load, front } = model.template[v]! > 0 ? left : right;
    const root =
      smooth(1.04, 1.12, y) *
      smooth(1.395, 1.315, y) *
      smooth(0.005, front, z) *
      smooth(0.215, 0.16, x);
    // Carry the unloaded columns in the same frame as the rib contact
    // field. Otherwise a spine twist shears the root against its own
    // obstacle, even with no pressure from the opposing breast.
    ribFollow[i] = root * (1 - 1 / (load * load));
    const restraint = Math.hypot(1, root * (load - 1));
    // At an edge with two pinned columns a tetrahedron can have no
    // mobile corner other than the sliding wall. End glide here, taper
    // the outer layers to the same attachment and keep both deformable.
    const fold = overhang[i] ? 0 : Math.min(1, params.fascialTether[i]! / AXILLARY_TETHER);
    if (fold) {
      // The shortest shear transit time falls with the width of the
      // attachment. Below 8 mm scale the implicit rate as 1/width².
      fascialTether[i]! *= Math.max(1, (0.008 / Math.max(0.0005, span[i]!)) ** 2);
    }
    // At a two-pin edge a single free corner carries the full reaction.
    // Halve the response time at the shoulder. The pinched front of
    // the hip has two fully immobilised neighbours and needs a firmer tie.
    if (edge[i] && !overhang[i]) {
      if (params.axillaryTether[i]) fascialTether[i]! += 4 * params.axillaryTether[i]!;
      if (y > 0.65 && y < 1 && z > 0) fascialTether[i]! += 8 * AXILLARY_TETHER;
    }
    const slip = edge[i]
      ? 0
      : ((patch ? Math.min(mobility, glideLimit[i]! / 0.018) : mobility) * (1 - 0.5 * fold)) /
        restraint;
    nodeSlip[i] = slip;
    // Layer 0 (inner muscle wall) gets soft tangential mobility mass when slip > 0.
    nodeInvMass[i] = slip > 0.02 ? (0.45 * slip) / Math.max(mass[i]!, 1e-4) : 0;
    for (let l = 1; l <= LAYERS; l++) {
      const idx = l * baseNodes + i;
      nodeInvMass[idx] = 1 / Math.max(mass[idx]!, 1e-4);
    }
  }

  // The trace of the mass-weighted shear operator bounds its largest
  // eigenvalue. For each rest shape function N, add μ V |∇N|² / mass.
  // Use the mobile masses even for a fixed-wall check (a conservative bound).
  const shearRate2 = new Float32Array(colored.tetCount);
  const relaxation = new Float32Array(baseNodes);
  for (let e = 0; e < colored.tetCount; e++) {
    const t = 4 * e;
    const a = nodeInvMass[colored.tetNodes[t]!]!;
    const b = nodeInvMass[colored.tetNodes[t + 1]!]!;
    const c = nodeInvMass[colored.tetNodes[t + 2]!]!;
    const d = nodeInvMass[colored.tetNodes[t + 3]!]!;
    let trace = 0;
    for (let j = 9 * e; j < 9 * e + 3; j++) {
      const u = tetInvRest[j]!;
      const v = tetInvRest[j + 3]!;
      const w = tetInvRest[j + 6]!;
      trace += a * (u + v + w) ** 2 + b * u * u + c * v * v + d * w * w;
    }
    shearRate2[e] = tetMat[t]! * tetMat[t + 1]! * trace;
    // Lump the outer layer's shear energy onto its columns. Assign a
    // transient branch 30% of that stiffness (a visual estimate). A column
    // of thickness h and volume V has spring constant 0.3 μ V / h².
    const ids = colored.tetNodes;
    if (Math.min(ids[t]!, ids[t + 1]!, ids[t + 2]!, ids[t + 3]!) >= baseNodes) {
      const share = (0.3 * tetMat[t]! * tetMat[t + 1]!) / 4;
      for (let j = t; j < t + 4; j++) relaxation[ids[j]! % baseNodes]! += share;
    }
  }
  for (let i = 0; i < baseNodes; i++) {
    const a = 3 * (baseNodes + i),
      b = a + 3 * baseNodes;
    const dx = restCageX[b]! - restCageX[a]!;
    const dy = restCageX[b + 1]! - restCageX[a + 1]!;
    const dz = restCageX[b + 2]! - restCageX[a + 2]!;
    relaxation[i]! /= Math.max(MIN_LAYER_GAP ** 2, dx * dx + dy * dy + dz * dz);
  }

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
  const soles: SoleLandmark[] = [];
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
    // When the relaxed foot points back in prone, the top of the
    // toe cap can touch down before the sole.
    [0, -0.5, -1],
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
        soles.push({
          joint: jFoot,
          p: [ux, uy, uz],
          toeJoint: jToe,
          pToe: [ux, uy, uz],
          toeWeight: wToe,
        });
      } else {
        soles.push({ joint: jFoot, p: [ux, uy, uz] });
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
        soles.push({
          joint: jFoot,
          p: [fx, fy, fz],
          toeJoint: jToe,
          pToe: [tx, ty, tz],
          toeWeight: wToe,
        });
      } else {
        soles.push({ joint: jFoot, p: [fx, fy, fz] });
      }
    }
  }

  return {
    female: params.female,
    joints: Float32Array.from(joints),
    standingQuats,
    floorY,
    unposedRestSkin,
    unposedWallCage,
    unposedWallNormal,
    unposedUp,
    unposedLoad,
    settledCage: Float32Array.from(settledCageX),
    palmRate: palmRates(model, tissue.area, nodeInvMass),
    ribFollow,
    deepGlide,
    tetInvRest,
    tetMat,
    shearRate2,
    relaxation,
    fibreMaterial,
    damping,
    compression: tissue.compression,
    nodeInvMass,
    nodeSlip,
    axillaryTether: params.axillaryTether,
    fascialTether,
    septa,
    breastSupport: new Float32Array(baseNodes),
    overhang: Uint8Array.from(overhang),
    medial: Float32Array.from(tissue.medial),
    breastSites: tissue.breastSites,
    patches: contactPatches(model, tissue, nodeInvMass, params.female),
    skinBindings: params.skinBindings,
    trunkField,
    radii,
    restEdgeLen,
    adjRestLen,
    standingSkin: Float32Array.from(standingSettledSkin.subarray(0, 3 * skinCount)),
    standingCageX: Float32Array.from(restCageX),
    legLength,
    ground: {
      soles,
      weightN: params.weightKg * GRAVITY,
      ...bodySupport(
        model,
        standEval,
        joints,
        standingRestSkin,
        tissue,
        colored.softMap.vertexToSoft,
        ribFollow,
        radii,
      ),
    },
  };
}

/**
 * One pass through the live constraints slightly underestimates the support
 * of the stretched skin. Measure the error in one tick from FEM equilibrium
 * and fit one restoring rate per side to the loaded displacement. Projecting
 * by mass rejects local, opposing corrections at the folds. No animation
 * positions or velocities are retained from this step.
 */
export function balanceBreasts(model: BodyModel, rig: DynamicRigData, height: Float32Array): void {
  const { nodes } = model.cage;
  const { settledCage, standingCageX, nodeInvMass, breastSupport } = rig;
  if (!height.some((h) => h > 0.001)) return;
  const probe = new DynamicTissueCpu(model, rig);
  probe.step(null, 1 / MOTION_HZ);
  for (const side of [-1, 1]) {
    let work = 0;
    let norm = 0;
    for (let i = 0; i < nodes.length; i++) {
      const v = nodes[i]!;
      if (model.cage.border[i] || model.template[3 * v]! * side <= 0) continue;
      const share = smooth(0.001, 0.012, height[v]!);
      if (!share) continue;
      breastSupport[i] = share;
      for (let l = 1; l <= LAYERS; l++) {
        const node = l * nodes.length + i;
        if (!nodeInvMass[node]) continue;
        const y = 3 * node + 1;
        const offset = settledCage[y]! - standingCageX[y]!;
        const weighted = (offset * share) / nodeInvMass[node]!;
        work += weighted * (probe.x[y]! - settledCage[y]!);
        norm += weighted * offset;
      }
    }
    const rate = MOTION_HZ ** 2 * clamp(work / Math.max(1e-12, norm), 0, 1);
    for (let i = 0; i < nodes.length; i++) {
      if (model.template[3 * nodes[i]!]! * side > 0) breastSupport[i]! *= rate;
    }
  }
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
  private readonly contactNormal = new Float64Array(3);
  private readonly contactSurface: Float32Array;
  private lastPose: EvaluatedPose;
  private readonly armAxes = new Float32Array(12);
  private readonly palms: Palms;
  private readonly relaxedLength: Float32Array;

  constructor(model: BodyModel, rig: DynamicRigData) {
    this.model = model;
    this.poser = new Poser(model);
    this.palms = new Palms(model);
    this.colored = coloredCageOf(model);
    this.rig = rig;
    const { nodeCount, baseNodes } = this.colored;
    this.relaxedLength = new Float32Array(baseNodes);
    this.x = Float32Array.from(rig.settledCage);
    this.xPrev = Float32Array.from(rig.settledCage);
    this.v = new Float32Array(3 * nodeCount);
    this.wallTarget = new Float32Array(3 * baseNodes);
    this.wallPrev = new Float32Array(3 * baseNodes);
    this.contactSurface = new Float32Array(3 * baseNodes);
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
      rig.ground,
    );
    this.lastPose = stand;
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
      this.rig.ground,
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
      this.rig.ground,
    );
    // Start from the loaded shape. Keep the unloaded kinematic targets separate
    // so the standing displacement is never applied as a second force.
    this.updateKinematics(pose, true, 1 / 60, this.x);
    const wall = 3 * this.colored.baseNodes;
    this.x.set(this.borderTarget.subarray(0, wall));
    for (let k = wall; k < this.x.length; k++) this.x[k]! += this.borderTarget[k]!;
    // Share an initial indentation across both layers. Projecting each
    // point separately can start both on the plane, with zero thickness.
    for (let i = 1; i < wall; i += 3) {
      const lift = Math.max(0, -this.x[2 * wall + i]!);
      this.x[wall + i]! += 0.5 * lift;
      this.x[2 * wall + i]! += lift;
    }
    this.enforceLayers();
    this.solveStarRecovery(this.x, REBASE_RECOVERY_SWEEPS, true, true, RECOVERY.live.maxStep);
    this.xPrev.set(this.x);
    this.v.fill(0);
    return pose;
  }

  /** Enforces unilateral muscle-wall non-penetration & strict monotone `Layer 0 < Layer 1 < Layer 2` ordering on interior columns only. */
  private enforceLayers(ground = true, alpha?: number): void {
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
      if (alpha !== undefined) {
        // Measure the change in each unloaded director in the wall's
        // tangent plane. Rigid translation and rotation produce no shear.
        // The floor approach is a fraction of the full column depth.
        const old = this.borderPrev,
          next = this.borderTarget;
        const penetration = ground ? Math.max(0, -mix(old[n2 + 1]!, next[n2 + 1]!, alpha)) : 0;
        for (let l = 1; l <= LAYERS; l++) {
          const b = l === 1 ? n1 : n2;
          const ux = mix(old[b]! - old[i3]!, next[b]! - next[i3]!, alpha);
          const uy = mix(old[b + 1]! - old[i3 + 1]!, next[b + 1]! - next[i3 + 1]!, alpha);
          const uz = mix(old[b + 2]! - old[i3 + 2]!, next[b + 2]! - next[i3 + 2]!, alpha);
          const dx = x[b]! - wx - ux,
            dy = x[b + 1]! - wy - uy,
            dz = x[b + 2]! - wz - uz;
          const normal = dx * nx + dy * ny + dz * nz;
          const tx = dx - normal * nx,
            ty = dy - normal * ny,
            tz = dz - normal * nz;
          const h = long(ux, uy, uz);
          const load = smooth(
            SHEAR.onset,
            SHEAR.full,
            penetration / Math.max(0.001, (LAYERS * h) / l),
          );
          const free = l === 1 && !this.rig.overhang[i] ? SHEAR.deep : SHEAR.free;
          let bound = h * mix(free, SHEAR.pressed, load);
          const glide = this.rig.deepGlide[i]!;
          if (glide > 0 && (l === 1 || this.rig.nodeSlip[i] === 0))
            bound = Math.min(bound, l * glide);
          const distance2 = tx * tx + ty * ty + tz * tz;
          if (distance2 > bound * bound) {
            const reduce = 1 - bound / Math.sqrt(distance2);
            x[b]! -= reduce * tx;
            x[b + 1]! -= reduce * ty;
            x[b + 2]! -= reduce * tz;
          }
        }
      }
      if (ground) {
        x[n2 + 1] = Math.max(0, x[n2 + 1]!);
        x[n1 + 1] = Math.max(innerClearance(wy), x[n1 + 1]!);
      }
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
      // Restoring the layer gaps can cross the floor again. Solve the
      // remaining gap along the floor, keeping the surface in contact.
      if (ground) {
        for (let l = 1; l <= LAYERS; l++) {
          const b = l === 1 ? n1 : n2;
          const floor = l === 1 ? innerClearance(wy) : 0;
          const dy = floor - x[b + 1]!;
          if (dy <= 0) continue;
          const shift = (-ny * dy) / Math.max(MIN_FLOOR_TANGENT_SQ, nx * nx + nz * nz);
          x[b]! += shift * nx;
          x[b + 1] = floor;
          x[b + 2]! += shift * nz;
        }
      }
    }
  }

  /**
   * Recover distorted cells one vertex at a time (mirrors GPU 1:1).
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
    const { tetMat } = this.rig;
    const { wallNormal: wn, starDirty: dirty, starBuf } = this;
    const { border } = this.model.cage;
    const { tau } = liveMode ? RECOVERY.live : RECOVERY.pose;
    const { jHi, wHi } = RECOVERY.pose;

    const signedDet = (e: number) => {
      const o4 = 4 * e;
      const a3 = 3 * tetNodes[o4]!;
      const b3 = 3 * tetNodes[o4 + 1]!;
      const c3 = 3 * tetNodes[o4 + 2]!;
      const d3 = 3 * tetNodes[o4 + 3]!;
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
      return ux * (vy * wz - vz * wy) + uy * (vz * wx - vx * wz) + uz * (vx * wy - vy * wx);
    };

    for (let sw = 0; sw < sweeps; sw++) {
      // Check both tails before locking the posed wall. An overstretched
      // cell can otherwise collapse a neighbour on the first elastic step.
      // Live recovery only resists collapse. Expansion is left to pressure.
      // Skip clean vertices and revisit the neighbours of each accepted step.
      dirty.fill(0);
      let needsRecovery = false;
      for (let e = 0; e < tetCount; e++) {
        if (tetMat[4 * e]! <= 0) continue;
        const det = signedDet(e);
        const rest = 6 * tetMat[4 * e]!;
        if (det < tau * rest || (!strictNoFlip && det > jHi * rest)) {
          const o4 = 4 * e;
          dirty[tetNodes[o4]!] = 1;
          dirty[tetNodes[o4 + 1]!] = 1;
          dirty[tetNodes[o4 + 2]!] = 1;
          dirty[tetNodes[o4 + 3]!] = 1;
          needsRecovery = true;
        }
      }
      if (!needsRecovery) return;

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
          let distorted = false;
          let stepLimit = maxStep;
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
            const inv = 1 / (6 * tetMat[o4]!);
            const bx = (vy * wz - vz * wy) * inv;
            const by = (vz * wx - vx * wz) * inv;
            const bz = (vx * wy - vy * wx) * inv;
            const cx = (wy * uz - wz * uy) * inv;
            const cy = (wz * ux - wx * uz) * inv;
            const cz = (wx * uy - wy * ux) * inv;
            const dx = (uy * vz - uz * vy) * inv;
            const dy = (uz * vx - ux * vz) * inv;
            const dz = (ux * vy - uy * vx) * inv;
            const J = ux * bx + uy * by + uz * bz;
            if (J < tau || (!strictNoFlip && J > jHi)) distorted = true;
            // If contact already reversed a cell, allow recovery to undo
            // a full elastic step. Healthy neighbours still bound the move.
            if (liveMode && J < 0) stepLimit = MAX_ELASTIC_STEP;
            const gx = v === nb ? bx : v === nc ? cx : v === nd ? dx : -(bx + cx + dx);
            const gy = v === nb ? by : v === nc ? cy : v === nd ? dy : -(by + cy + dy);
            const gz = v === nb ? bz : v === nc ? cz : v === nd ? dz : -(bz + cz + dz);
            const gL = long(gx, gy, gz);
            const st = 5 * starN++;
            starBuf[st] = J;
            starBuf[st + 1] = gx;
            starBuf[st + 2] = gy;
            starBuf[st + 3] = gz;
            starBuf[st + 4] = gL > 1e-9 ? 1 / gL : 0;
          }
          if (!distorted) continue;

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
          const groundY = liveMode && layer === 1 ? innerClearance(buf[l0 + 1]!) : 0;

          const clampD = () => {
            const dl = long(dx, dy, dz);
            if (dl > stepLimit) {
              const sc = stepLimit / dl;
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
            if (liveMode) dy = Math.max(dy, groundY - oy);
          };

          const site = 3 * this.model.cage.nodes[col]!;
          const y = this.model.template[site + 1]!,
            z = this.model.template[site + 2]!;
          const support = !liveMode && this.rig.female ? pelvicSupport(y, z) : 0;
          const kAnchor = mix(RECOVERY.pose.kAnchor, RECOVERY.hip.kAnchor, support);
          const width = mix(RECOVERY.pose.h, RECOVERY.hip.h, support);
          // J is affine in this corner. At the repair threshold the
          // distance to collapse is tau / |∇J|. Smoothing beyond that can
          // drag a thin shoulder triangle even after the arm returns to rest.
          const shoulder = y > RECOVERY.shoulder.bottom && z < RECOVERY.shoulder.front;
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
              const h = shoulder ? Math.min(width, tau * invG) : width;
              const sd = (Jc - tau) * invG;
              const ov = (Jc - jHi) * invG;
              E += 0.5 * (Math.hypot(sd, h) - sd) + 0.5 * wHi * (Math.hypot(ov, h) + ov);
            }
            return E;
          };

          if (strictNoFlip) {
            // With the three other corners fixed, J(d) = J0 + g·d is
            // affine. Project onto J >= tau, then onto the layer bounds.
            // A smooth average of the star's energies can leave a single
            // inverted sliver behind in a heavily loaded fold.
            // Repeat the reserve projection only around a reversed cell.
            const passes =
              RECOVERY.live.passes + (stepLimit > maxStep ? RECOVERY.live.repairPasses : 0);
            for (let pass = 0; pass < passes; pass++) {
              // Keep a weak gradient from dominating the elastic solve.
              // The last sweep is a geometric barrier, so it must reach
              // the positive side even for a broad, almost flat cell.
              const reserve = pass >= RECOVERY.live.passes - 1;
              const target = reserve ? RECOVERY.live.reserve : tau;
              const regularization =
                liveMode && !reserve ? recoveryRegularization(this.rig, col) : 0;
              for (let m = 0; m < starN; m++) {
                const st = 5 * m;
                const gx = starBuf[st + 1]!,
                  gy = starBuf[st + 2]!,
                  gz = starBuf[st + 3]!,
                  invG = starBuf[st + 4]!;
                const gap = target - starBuf[st]! - gx * dx - gy * dy - gz * dz;
                const amount =
                  (Math.max(0, gap) * invG * invG) / (1 + regularization * invG * invG);
                if (liveMode && oy + dy + amount * gy < groundY) {
                  // If the normal step is blocked by the ground, solve
                  // the remaining signed-volume deficit in the plane.
                  const along =
                    Math.max(0, gap + (oy + dy - groundY) * gy) /
                    (gx * gx + gz * gz + regularization + 1e-10);
                  dx += along * gx;
                  dz += along * gz;
                  dy = groundY - oy;
                } else {
                  dx += amount * gx;
                  dy += amount * gy;
                  dz += amount * gz;
                }
              }
              clampD();
            }
          } else {
            // The kinematic target can move at every layer. Minimise its
            // smooth two-sided distortion energy with Newton steps.
            let curE = evalE(0, 0, 0);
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
                const h = shoulder ? Math.min(width, tau * invG) : width;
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
          }
          if (strictNoFlip) {
            // Signed volume is affine in this vertex. Intersect the trial
            // displacement with every positive neighbour's feasible interval.
            // Preserve a small reserve through later updates. Near collapse
            // still allow half the remaining volume to go to a neighbour:
            // locking it outright can trap an adjacent inverted cell.
            let fraction = 1;
            for (let m = 0; m < starN; m++) {
              const st = 5 * m,
                j0 = starBuf[st]!;
              const change = starBuf[st + 1]! * dx + starBuf[st + 2]! * dy + starBuf[st + 3]! * dz;
              const limit = Math.min(0.95 * j0, Math.max(0.5 * j0, j0 - RECOVERY.live.reserve));
              if (j0 > 0 && change < -limit) fraction = Math.min(fraction, -limit / change);
            }
            const adx = dx * fraction;
            const ady = dy * fraction;
            const adz = dz * fraction;
            let ok = false;
            for (const frac of [1.0, 0.5, 0.25]) {
              dx = adx * frac;
              dy = ady * frac;
              dz = adz * frac;
              clampD();
              // Test the position that the Float32 buffer can actually
              // store. A sub-micrometre step can round across a thin face.
              dx = Math.fround(ox + dx) - ox;
              dy = Math.fround(oy + dy) - oy;
              dz = Math.fround(oz + dz) - oz;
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
              if (!flipped) {
                ok = true;
                break;
              }
            }
            if (!ok) continue;
          }
          buf[v3] = ox + dx;
          buf[v3 + 1] = oy + dy;
          buf[v3 + 2] = oz + dz;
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

  /** Evaluates kinematic wall targets, wall normals, and temporally smooth unfolded kinematic layer targets for `pose`. */
  private updateKinematics(
    pose: EvaluatedPose,
    snapPrev: boolean,
    dtFrame: number,
    preload?: Float32Array,
  ): void {
    this.palms.update(pose, snapPrev);
    if (snapPrev) this.lastPose = pose;
    if (snapPrev) this.relaxedLength.fill(0);
    const { model, poser, rig, colored } = this;
    const { baseNodes, nodeCount } = colored;
    const { cage, template: T } = model;
    const { boneIndex, boneWeight } = poser.twist;
    const dq = pose.dualQuats;
    const corrSkin = new Float32Array(3);
    const corrWall = new Float32Array(3);
    const ribs = mulRigidMat4(pose.boneMatrices, this.jSpine2, this.spine2StandInv);
    const rest = rig.standingCageX;
    const onRibs = (j: number, d: number) =>
      ribs[d]! * rest[j]! +
      ribs[4 + d]! * rest[j + 1]! +
      ribs[8 + d]! * rest[j + 2]! +
      ribs[12 + d]!;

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
      let beta = skinLbsWeight(T[v3 + 1]!);
      if (rig.female && beta > 0) {
        const { start, full, near, far, blend } = HIP_FLEXION;
        const flex = pose.drivers[T[v3]! >= 0 ? DRIVER.leftHipFlex : DRIVER.rightHipFlex]!;
        const support = smooth(start, full, flex) * smooth(near, far, -T[v3 + 2]!);
        beta *= 1 + (blend / SKIN_LBS_BLEND - 1) * support;
      }
      let wtX = wdX + beta * (wlx - wdX);
      let wtY = wdY + beta * (wly - wdY);
      let wtZ = wdZ + beta * (wlz - wdZ);

      if (preload) {
        const q: Quat = [rx, ry, rz, rw];
        // Seed only the component still loaded by world gravity. A yaw
        // preserves the standing solution, a quarter roll starts unloaded.
        const up = rig.unposedUp;
        const share = clamp(quatRotate(q, [up[i3]!, up[i3 + 1]!, up[i3 + 2]!])[1], 0, 1);
        for (let l = 0; l < LAYERS; l++) {
          const k = i3 + 3 * l * baseNodes;
          const d = rig.unposedLoad;
          preload.set(
            quatRotate(q, [share * d[k]!, share * d[k + 1]!, share * d[k + 2]!]),
            k + 3 * baseNodes,
          );
        }
      }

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
      let wnX = rnx / nl;
      let wnY = rny / nl;
      let wnZ = rnz / nl;

      const sdCx = 2 * (ry * sz - rz * sy);
      const sdCy = 2 * (rz * sx - rx * sz);
      const sdCz = 2 * (rx * sy - ry * sx);
      const sdX = sx + rw * sdCx + (ry * sdCz - rz * sdCy) + tx;
      const sdY = sy + rw * sdCy + (rz * sdCx - rx * sdCz) + ty;
      const sdZ = sz + rw * sdCz + (rx * sdCy - ry * sdCx) + tz;
      let stX = sdX + beta * (slx - sdX);
      let stY = sdY + beta * (sly - sdY);
      let stZ = sdZ + beta * (slz - sdZ);

      const s3 = 3 * (2 * baseNodes + i);
      const follow = rig.ribFollow[i]!;
      if (follow > 0) {
        // Carry both ends by the same fraction. Moving only the surface
        // would compress the layer before the contact solve even starts.
        const x = onRibs(i3, 0) - wtX,
          y = onRibs(i3, 1) - wtY,
          z = onRibs(i3, 2) - wtZ;
        const w = ribWeight(follow, x, y, z);
        wtX += w * x;
        wtY += w * y;
        wtZ += w * z;
        stX = mix(stX, onRibs(s3, 0), w);
        stY = mix(stY, onRibs(s3, 1), w);
        stZ = mix(stZ, onRibs(s3, 2), w);
        const len = long(stX - wtX, stY - wtY, stZ - wtZ);
        if (len > 1e-8) {
          wnX = (stX - wtX) / len;
          wnY = (stY - wtY) / len;
          wnZ = (stZ - wtZ) / len;
        }
      }
      this.wallNormal[i3] = wnX;
      this.wallNormal[i3 + 1] = wnY;
      this.wallNormal[i3 + 2] = wnZ;

      // Guarantee positive outer-skin clearance above muscle wall at every border and rebase node.
      const kinGap = (stX - wtX) * wnX + (stY - wtY) * wnY + (stZ - wtZ) * wnZ;
      if (kinGap < 0.004) {
        const lift = 0.004 - kinGap;
        stX += lift * wnX;
        stY += lift * wnY;
        stZ += lift * wnZ;
      }

      // Move the insertion by the deep share of indentation or enough
      // to keep the column's hard stop above the floor, whichever is larger.
      const { fascia } = rig.ground;
      if (stY < 0) {
        const shift = Math.max(-stY * fascia[2 * i]!, -mix(wtY, stY, fascia[2 * i + 1]!));
        wtY += shift;
        stY += shift;
      }
      this.kinRaw[i3] = wtX;
      this.kinRaw[i3 + 1] = wtY;
      this.kinRaw[i3 + 2] = wtZ;
      const m3 = 3 * (baseNodes + i);
      this.kinRaw[m3] = 0.5 * (wtX + stX);
      this.kinRaw[m3 + 1] = 0.5 * (wtY + stY);
      this.kinRaw[m3 + 2] = 0.5 * (wtZ + stZ);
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
    this.solveStarRecovery(borderTarget, KIN_RELAX_SWEEPS, false, false, RECOVERY.pose.maxStep);
    if (!snapPrev) {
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
        }
      }
    }
    // The per-node rate and layer limits can undo a positive-volume
    // projection at a pinned edge. Check the positions actually used.
    this.solveStarRecovery(
      borderTarget,
      KIN_STRICT_SWEEPS,
      false,
      true,
      snapPrev ? RECOVERY.pose.maxStep : Math.min(RECOVERY.pose.repairStep, 0.18 * dtFrame),
    );
    for (let k = 0; k < borderTarget.length; k++) {
      kinOff[k] = borderTarget[k]! - kinRaw[k]!;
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
    const allowSlide = options.allowSlide ?? true;
    const allowContact = options.allowContact ?? true;
    const pose = this.poser.evaluate(
      this.rig.joints,
      this.rig.standingQuats,
      frame,
      this.rig.floorY,
      undefined,
      this.rig.ground,
    );
    const clampedFrame = clamp(dtFrame, 1e-4, 1 / 30);
    const substeps = options.substeps ?? motionSubsteps(clampedFrame);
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
    const { baseNodes, fibreNodes, fibreBatches, contactTag } = colored;
    const { fibreMaterial, nodeInvMass, nodeSlip, overhang, trunkField, radii } = rig;
    const { border } = this.model.cage;

    const dt = clampedFrame / substeps;
    const invDtFrame = 1 / clampedFrame;
    const invDt2 = 1 / (dt * dt);

    // Contact and the wall must advance at the same time. Testing the
    // first substep against the final pose adds a frame of penetration
    // to the reaction, especially when a body lands or rolls over.
    const previous = this.lastPose;
    this.lastPose = pose;
    const toRest = (p: EvaluatedPose) =>
      mulRigidMat4(this.spine2StandMat, 0, invertRigidMat4(p.boneMatrices, this.jSpine2));
    const separators = (p: EvaluatedPose) =>
      medialPlanes(p, this.jHips, this.jLLeg, this.jLKnee, this.jRLeg, this.jRKnee);
    const oldTrunk = toRest(previous),
      newTrunk = toRest(pose);
    const oldPlanes = separators(previous),
      newPlanes = separators(pose);
    const spine2ToStand = new Float32Array(16);
    const planes = new Float32Array(8);
    const wj = new Float32Array(pose.worldJoints.length);
    const arms = this.armAxes;
    const interpolate = (out: Float32Array, a: Float32Array, b: Float32Array, t: number) => {
      for (let j = 0; j < out.length; j++) out[j] = mix(a[j]!, b[j]!, t);
    };

    // At shorter steps the splitting error falls with dt². Only restore
    // support along the moving torso, leaving transverse shear free.
    const supportScale = Math.min(1, (dt * MOTION_HZ) ** 2);
    // Split the attachment projection around the elastic solve. Acting
    // only at the end lets a taut tether undo the settled indentation.
    // Two half projections retain exactly 1 / (1 + k dt²) of the offset.
    const halfTether = (alpha: number, damp: boolean) => {
      // Row Y of world-to-standing is the moving superior axis. Sample
      // it at the same instant as the wall, including through a turn.
      const ux = spine2ToStand[1]!,
        uy = spine2ToStand[5]!,
        uz = spine2ToStand[9]!;
      for (let i = 0; i < baseNodes; i++) {
        const support = rig.breastSupport[i]! * supportScale;
        if (support > 0) {
          const share = 1 - Math.sqrt(invDt2 / (support + invDt2));
          for (let l = 1; l <= LAYERS; l++) {
            const j = 3 * (l * baseNodes + i);
            const dx = mix(borderPrev[j]!, borderTarget[j]!, alpha) - x[j]!;
            const dy = mix(borderPrev[j + 1]!, borderTarget[j + 1]!, alpha) - x[j + 1]!;
            const dz = mix(borderPrev[j + 2]!, borderTarget[j + 2]!, alpha) - x[j + 2]!;
            const step = share * (ux * dx + uy * dy + uz * dz);
            x[j]! += ux * step;
            x[j + 1]! += uy * step;
            x[j + 2]! += uz * step;
          }
        }
        // The deep insertion is kinematic. Apply the same tension-only
        // length constraint as the standing solve, leaving rotation free.
        const b = 3 * i;
        const rate = rig.septa[b + 1]!;
        if (rate > 0) {
          const rise = rig.septa[b + 2]!;
          const a = 3 * (LAYERS * baseNodes + i);
          const dx = x[a]! - mix(borderPrev[b]!, borderTarget[b]!, alpha) - rise * ux;
          const dy = x[a + 1]! - mix(borderPrev[b + 1]!, borderTarget[b + 1]!, alpha) - rise * uy;
          const dz = x[a + 2]! - mix(borderPrev[b + 2]!, borderTarget[b + 2]!, alpha) - rise * uz;
          const len = long(dx, dy, dz);
          const rest = rig.septa[b]!;
          if (len > rest) {
            const step = (1 - Math.sqrt(invDt2 / (rate + invDt2))) * (1 - rest / len);
            x[a]! -= step * dx;
            x[a + 1]! -= step * dy;
            x[a + 2]! -= step * dz;
          }
        }
        const tether = rig.fascialTether[i]!;
        if (!tether) continue;
        const w = 1 - Math.sqrt(invDt2 / (tether + invDt2));
        // A spring and a viscous attachment in parallel. Apply the
        // implicit velocity term once, relative to the moving target.
        // c/m = sqrt(k/m) gives an estimated damping ratio of 0.5.
        const drag = damp ? Math.sqrt(tether * invDt2) : 0;
        const loss = drag / (invDt2 + tether + drag);
        for (let l = 1; l <= LAYERS; l++) {
          const n = 3 * (l * baseNodes + i);
          for (let k = n; k < n + 3; k++) {
            const start = borderPrev[k]!;
            const end = borderTarget[k]!;
            const elastic = mix(x[k]!, mix(start, end, alpha), w);
            const carried = xPrev[k]! + (end - start) * dt * invDtFrame;
            x[k] = mix(elastic, carried, loss);
          }
        }
      }
    };

    for (let sub = 0; sub < substeps; sub++) {
      const alpha = (sub + 1) / substeps;
      interpolate(spine2ToStand, oldTrunk, newTrunk, alpha);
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

      this.relaxColumns(dt, invDt2);
      halfTether(alpha, false);
      this.solveElements(invDt2, allowSlide);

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
          const restL = fibreMaterial[2 * e]!;
          const compliance = fibreMaterial[2 * e + 1]!;
          if (len <= restL || len < 1e-8) continue;
          const extension = len - restL;
          const { energy, force } = fibreResponse(extension, restL);
          const grad2 = (force * force) / energy;
          const corr = (extension * force) / (((wa + wb) * grad2 + compliance * invDt2) * len);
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

      halfTether(alpha, true);

      // 5. Dynamic multi-region skin-to-skin & self-contact folds.
      if (allowContact) {
        interpolate(planes, oldPlanes, newPlanes, alpha);
        interpolate(wj, previous.worldJoints, pose.worldJoints, alpha);
        arms.set(wj.subarray(3 * this.jLArm, 3 * this.jLArm + 3), 0);
        arms.set(wj.subarray(3 * this.jLElb, 3 * this.jLElb + 3), 3);
        arms.set(wj.subarray(3 * this.jRArm, 3 * this.jRArm + 3), 6);
        arms.set(wj.subarray(3 * this.jRElb, 3 * this.jRElb + 3), 9);
        this.palms.resolve(x, xPrev, wallNormal, rig.palmRate, dt, alpha, 1 / substeps);
        resolvePatches(rig.patches, x, xPrev, this.contactSurface, invDt2, arms);
        const slope = contactSlope(rig.breastSites, x, trunkField?.sternumZ ?? 0, spine2ToStand);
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

            let pushedX = sx,
              pushedY = sy,
              pushedZ = sz;
            const normal = this.contactNormal;
            const depth = trunkContact(trunkField, sx, sy, sz, normal);
            let hit = depth > 0;
            if (hit) {
              // Slip relative to the moving chest, expressed in the same
              // standing frame as the obstacle. Limit drag by normal load.
              const wall = 3 * i;
              const dx = px - xPrev[s3]! - (wallTarget[wall]! - wallPrev[wall]!) / substeps;
              const dy =
                py - xPrev[s3 + 1]! - (wallTarget[wall + 1]! - wallPrev[wall + 1]!) / substeps;
              const dz =
                pz - xPrev[s3 + 2]! - (wallTarget[wall + 2]! - wallPrev[wall + 2]!) / substeps;
              const rx = spine2ToStand[0]! * dx + spine2ToStand[4]! * dy + spine2ToStand[8]! * dz;
              const ry = spine2ToStand[1]! * dx + spine2ToStand[5]! * dy + spine2ToStand[9]! * dz;
              const rz = spine2ToStand[2]! * dx + spine2ToStand[6]! * dy + spine2ToStand[10]! * dz;
              const [nx, ny, nz] = [normal[0]!, normal[1]!, normal[2]!];
              const along = rx * nx + ry * ny + rz * nz;
              const tx = rx - along * nx,
                ty = ry - along * ny,
                tz = rz - along * nz;
              const push = Math.min(depth, MAX_CONTACT_STEP);
              const stick = Math.min(1, (SKIN_FRICTION * push) / Math.max(1e-8, long(tx, ty, tz)));
              pushedX += push * nx - stick * tx;
              pushedY += push * ny - stick * ty;
              pushedZ += push * nz - stick * tz;
            }
            // Transfer normal momentum across the moving contact patch.
            const lever = Math.max(0, pushedZ - trunkField.sternumZ);
            const depthX = slope * lever + limit - pushedX;
            if (depthX * limit > 0) {
              const push = lever ? depthX / (1 + slope * slope) : depthX;
              pushedX += push;
              if (lever) pushedZ -= slope * push;
              hit = true;
            }
            if (hit) {
              // Transform only the reaction by the transpose. An
              // interpolated rotation and its transpose need not cancel.
              const dx = pushedX - sx,
                dy = pushedY - sy,
                dz = pushedZ - sz;
              px += spine2ToStand[0]! * dx + spine2ToStand[1]! * dy + spine2ToStand[2]! * dz;
              py += spine2ToStand[4]! * dx + spine2ToStand[5]! * dy + spine2ToStand[6]! * dz;
              pz += spine2ToStand[8]! * dx + spine2ToStand[9]! * dy + spine2ToStand[10]! * dz;
              x[s3] = px;
              x[s3 + 1] = py;
              x[s3 + 2] = pz;
            }
          }

          const tag = contactTag[i]!;
          const glute = !overhang[i] && limit !== 0;
          if (tag === 0 && !glute && !overhang[i]) continue;

          // 5b. The thigh separator tilts with the knees independently of the pelvis.
          if (glute || (tag & (TAG_LEFT_THIGH | TAG_RIGHT_THIGH)) !== 0) {
            const bound = glute ? limit : (tag & TAG_LEFT_THIGH) !== 0 ? 0.0025 : -0.0025;
            const o = glute ? 0 : 4;
            const nx = planes[o]!,
              ny = planes[o + 1]!,
              nz = planes[o + 2]!;
            const delta = bound - (nx * px + ny * py + nz * pz + planes[o + 3]!);
            if (delta * bound > 0) {
              px += nx * delta;
              py += ny * delta;
              pz += nz * delta;
              x[s3] = px;
              x[s3 + 1] = py;
              x[s3 + 2] = pz;
            }
          }

          // 5c. Abdomen and breast overhang against the thighs during flexion.
          if ((tag & TAG_BELLY) !== 0 || overhang[i]) {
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
            const armRadius = radii.arm * armCapsuleScale(rig.axillaryTether[i]!);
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
                armRadius,
                x,
                s3,
              );
            }
          }
        }
      }

      // 5f-g. Enforce strict monotone layer separation on interior columns BEFORE strict star-guarded live recovery
      // (locked border & all Layer-0 wall nodes stay exact; zero previously positive incident cells can flip).
      this.enforceLayers(allowContact, alpha);
      this.solveStarRecovery(this.x, RECOVERY_SWEEPS, true, true, RECOVERY.live.maxStep);

      // 6. Each layer has its own transport velocity. Using the wall's
      // velocity on the outer skin would drag thick tissue during turns.
      const invDt = 1 / dt;
      const maxVel = 3.5;
      for (let i = 0; i < baseNodes; i++) {
        const loss = (options.damping ?? rig.damping[i]!) * dt;
        const dampFactor = Math.exp(-loss);
        for (let l = 0; l <= LAYERS; l++) {
          const nIdx = l * baseNodes + i;
          const n3 = 3 * nIdx;
          const vkx = (borderTarget[n3]! - borderPrev[n3]!) * invDtFrame;
          const vky = (borderTarget[n3 + 1]! - borderPrev[n3 + 1]!) * invDtFrame;
          const vkz = (borderTarget[n3 + 2]! - borderPrev[n3 + 2]!) * invDtFrame;
          if (border[i] || (l === 0 && (!allowSlide || nodeSlip[i]! <= 0.02))) {
            v[n3] = vkx;
            v[n3 + 1] = vky;
            v[n3 + 2] = vkz;
            continue;
          }
          // Split linear damping and cubic drag on relative velocity.
          // The latter dissipates rapid shear on impact and vanishes at rest.
          const rx = ((x[n3]! - xPrev[n3]!) * invDt - vkx) * dampFactor;
          const ry = ((x[n3 + 1]! - xPrev[n3 + 1]!) * invDt - vky) * dampFactor;
          const rz = ((x[n3 + 2]! - xPrev[n3 + 2]!) * invDt - vkz) * dampFactor;
          const drag = 1 / Math.sqrt(1 + 2 * loss * SHEAR.rate * (rx * rx + ry * ry + rz * rz));
          let vx = vkx + rx * drag;
          let vy = vky + ry * drag;
          let vz = vkz + rz * drag;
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

  /**
   * Maxwell branch in parallel with the elastic solid. The reference
   * thickness follows the last solved gap with the material's loss rate.
   * Solve the next spring impulse implicitly, using both inverse masses.
   * A held deformation loses its extra stress and a rigid turn excites none.
   */
  private relaxColumns(dt: number, invDt2: number): void {
    const { x, xPrev, relaxedLength, rig } = this;
    const { nodeInvMass, relaxation, damping } = rig;
    const n = relaxedLength.length;
    for (let i = 0; i < n; i++) {
      const wa = nodeInvMass[n + i]!,
        wb = nodeInvMass[2 * n + i]!;
      if (wa + wb === 0) continue;
      const a = 3 * (n + i),
        b = a + 3 * n;
      const old = long(
        xPrev[b]! - xPrev[a]!,
        xPrev[b + 1]! - xPrev[a + 1]!,
        xPrev[b + 2]! - xPrev[a + 2]!,
      );
      const loss = 1 + damping[i]! * dt;
      const rest = old + ((relaxedLength[i] || old) - old) / loss;
      relaxedLength[i] = rest;
      const dx = x[b]! - x[a]!,
        dy = x[b + 1]! - x[a + 1]!,
        dz = x[b + 2]! - x[a + 2]!;
      const length = Math.max(1e-8, long(dx, dy, dz));
      const k = relaxation[i]!;
      const impulse = (k * (length - rest)) / (length * (invDt2 * loss + k * (wa + wb)));
      x[a]! += wa * impulse * dx;
      x[a + 1]! += wa * impulse * dy;
      x[a + 2]! += wa * impulse * dz;
      x[b]! -= wb * impulse * dx;
      x[b + 1]! -= wb * impulse * dy;
      x[b + 2]! -= wb * impulse * dz;
    }
  }

  private solveElements(invDt2: number, allowSlide: boolean): void {
    const { colored, rig, x } = this;
    const { baseNodes, tetBatches, tetNodes } = colored;
    const { tetInvRest, tetMat, nodeInvMass } = rig;
    // Coupled stable Neo-Hookean XPBD. The distortional and pressure
    // constraints share a gradient at rest. Solve their 2x2 system together
    // so they cancel before moving a node, even in stiff tissue.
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
        const wa = allowSlide || ia >= baseNodes ? nodeInvMass[ia]! : 0;
        const wb = allowSlide || ib >= baseNodes ? nodeInvMass[ib]! : 0;
        const wc = allowSlide || ic >= baseNodes ? nodeInvMass[ic]! : 0;
        const wd = allowSlide || id >= baseNodes ? nodeInvMass[id]! : 0;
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

        const ax = x[a3]!;
        const ay = x[a3 + 1]!;
        const az = x[a3 + 2]!;
        const ux = x[b3]! - ax;
        const uy = x[b3 + 1]! - ay;
        const uz = x[b3 + 2]! - az;
        const vx = x[c3]! - ax;
        const vy = x[c3 + 1]! - ay;
        const vz = x[c3 + 2]! - az;
        const wx = x[d3]! - ax;
        const wy = x[d3 + 1]! - ay;
        const wz = x[d3 + 2]! - az;

        const f0 = ux * b0 + vx * b3m + wx * b6;
        const f1 = ux * b1 + vx * b4 + wx * b7;
        const f2 = ux * b2 + vx * b5 + wx * b8;
        const f3 = uy * b0 + vy * b3m + wy * b6;
        const f4 = uy * b1 + vy * b4 + wy * b7;
        const f5 = uy * b2 + vy * b5 + wy * b8;
        const f6 = uz * b0 + vz * b3m + wz * b6;
        const f7 = uz * b1 + vz * b4 + wz * b7;
        const f8 = uz * b2 + vz * b5 + wz * b8;

        const frob2 =
          f0 * f0 + f1 * f1 + f2 * f2 + f3 * f3 + f4 * f4 + f5 * f5 + f6 * f6 + f7 * f7 + f8 * f8;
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

        // J = det(Ds) / det(Dm). Direct edge products avoid subtracting
        // large cofactors of F on narrow cells at the sternum and fold.
        const invDet = 1 / (6 * vol);
        const h1x = (vy * wz - vz * wy) * invDet;
        const h1y = (vz * wx - vx * wz) * invDet;
        const h1z = (vx * wy - vy * wx) * invDet;
        const h2x = (wy * uz - wz * uy) * invDet;
        const h2y = (wz * ux - wx * uz) * invDet;
        const h2z = (wx * uy - wy * ux) * invDet;
        const h3x = (uy * vz - uz * vy) * invDet;
        const h3y = (uz * vx - ux * vz) * invDet;
        const h3z = (ux * vy - uy * vx) * invDet;
        const h0x = -(h1x + h2x + h3x);
        const h0y = -(h1y + h2y + h3y);
        const h0z = -(h1z + h2z + h3z);
        const J = ux * h1x + uy * h1y + uz * h1z;
        const mobile = smooth(0.08, 0.55, J);
        const loss = Math.max(0, COMPRESSION_START - J);
        // Use the secant stiffness of the same cubic penalty as the
        // standing solve. Keep the pressure target at the stress-free ratio.
        const hardening = 1 + (rig.compression * loss * loss) / Math.max(0.5, gamma - J);
        const alphaH = invDt2 / (lam * vol * hardening);
        const alphaD = invDt2 / (mu * vol);
        const hh =
          wa * (h0x * h0x + h0y * h0y + h0z * h0z) +
          wb * (h1x * h1x + h1y * h1y + h1z * h1z) +
          wc * (h2x * h2x + h2y * h2y + h2z * h2z) +
          wd * (h3x * h3x + h3y * h3y + h3z * h3z);
        const gh =
          wa * (g0x * h0x + g0y * h0y + g0z * h0z) +
          wb * (g1x * h1x + g1y * h1y + g1z * h1z) +
          wc * (g2x * h2x + g2y * h2y + g2z * h2z) +
          wd * (g3x * h3x + g3y * h3y + g3z * h3z);
        const ratio = gh / (hh + alphaH);
        const drive = (gamma - J) / (hh + alphaH);
        // Schur complement as a sum of squares. A nearly singular pair of
        // gradients retains the material compliance without cancellation.
        const r0x = g0x - ratio * h0x;
        const r0y = g0y - ratio * h0y;
        const r0z = g0z - ratio * h0z;
        const r1x = g1x - ratio * h1x;
        const r1y = g1y - ratio * h1y;
        const r1z = g1z - ratio * h1z;
        const r2x = g2x - ratio * h2x;
        const r2y = g2y - ratio * h2y;
        const r2z = g2z - ratio * h2z;
        const r3x = g3x - ratio * h3x;
        const r3y = g3y - ratio * h3y;
        const r3z = g3z - ratio * h3z;
        const rr =
          wa * (r0x * r0x + r0y * r0y + r0z * r0z) +
          wb * (r1x * r1x + r1y * r1y + r1z * r1z) +
          wc * (r2x * r2x + r2y * r2y + r2z * r2z) +
          wd * (r3x * r3x + r3y * r3y + r3z * r3z);
        // Thin, stiff cells can alternate across equilibrium even at rest.
        // Bound their shear step by dt² ω² ≤ 1. Relax the matching pressure
        // offset too, so both forces still cancel at J=1. Keep the full
        // volume correction (1-J) and the existing compression response.
        const relax = invDt2 / Math.max(invDt2, rig.shearRate2[e]!);
        const pressure = drive - ((1 - relax) * (gamma - 1)) / (hh + alphaH);
        const scale =
          (-relax * (frob2 + gh * drive) * mobile) /
          (alphaD * frob2 + (rr + ratio * ratio * alphaH) * mobile + 1e-18);
        const d0x = wa * (pressure * h0x + scale * r0x);
        const d0y = wa * (pressure * h0y + scale * r0y);
        const d0z = wa * (pressure * h0z + scale * r0z);
        const d1x = wb * (pressure * h1x + scale * r1x);
        const d1y = wb * (pressure * h1y + scale * r1y);
        const d1z = wb * (pressure * h1z + scale * r1z);
        const d2x = wc * (pressure * h2x + scale * r2x);
        const d2y = wc * (pressure * h2y + scale * r2y);
        const d2z = wc * (pressure * h2z + scale * r2z);
        const d3x = wd * (pressure * h3x + scale * r3x);
        const d3y = wd * (pressure * h3y + scale * r3y);
        const d3z = wd * (pressure * h3z + scale * r3z);
        const maxStep = Math.sqrt(
          Math.max(
            d0x * d0x + d0y * d0y + d0z * d0z,
            d1x * d1x + d1y * d1y + d1z * d1z,
            d2x * d2x + d2y * d2y + d2z * d2z,
            d3x * d3x + d3y * d3y + d3z * d3z,
          ),
        );
        const limit = MAX_ELASTIC_STEP / Math.max(MAX_ELASTIC_STEP, maxStep);
        x[a3]! += limit * d0x;
        x[a3 + 1]! += limit * d0y;
        x[a3 + 2]! += limit * d0z;
        x[b3]! += limit * d1x;
        x[b3 + 1]! += limit * d1y;
        x[b3 + 2]! += limit * d1z;
        x[c3]! += limit * d2x;
        x[c3 + 1]! += limit * d2y;
        x[c3 + 2]! += limit * d2z;
        x[d3]! += limit * d3x;
        x[d3 + 1]! += limit * d3y;
        x[d3 + 2]! += limit * d3z;
      }
    }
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
