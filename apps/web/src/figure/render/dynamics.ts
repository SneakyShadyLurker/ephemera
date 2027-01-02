import * as THREE from "three/webgpu";
import type { EyeFit } from "../body/eyes.ts";
import { retractBareFeet } from "../body/feet.ts";
import { FOLD_TRAVEL } from "../body/ground.ts";
import { PALM } from "../body/hand.ts";
import {
  addFacialMotion,
  areaNormals,
  type BodyModel,
  FACIAL_STRIDE,
  LIDS,
  long,
} from "../body/model.ts";
import {
  type EvaluatedPose,
  type Poser,
  quatRotate,
  SKIN_LBS_BLEND,
  twistSkinningOf,
} from "../body/pose.ts";
import {
  ARM_PATCH,
  AXILLARY_TRAVEL,
  EMPTY_HEIGHT,
  FLANK_GAP,
  FLANK_STIFFENING,
  INTERFACE_STEPS,
  MAX_CONTACT_STEP,
  medialPlanes,
  patchCurvature,
  SKIN_CONTACT,
  SKIN_FRICTION,
} from "../sim/contact.ts";
import {
  type ColoredCage,
  coloredCageOf,
  type DynamicRigData,
  HIP_FLEXION,
  inverseSkinRotation,
  invertRigidMat4,
  KIN_RELAX_SWEEPS,
  KIN_STRICT_SWEEPS,
  MAX_ELASTIC_STEP,
  MAX_SUBSTEPS,
  MIN_FLOOR_TANGENT_SQ,
  MIN_LAYER_GAP,
  MOTION_HZ,
  motionSubsteps,
  pelvicSupport,
  REBASE_RECOVERY_SWEEPS,
  RECOVERY,
  RECOVERY_SWEEPS,
  recoveryRegularization,
  SHEAR,
  TAG_BELLY,
  TAG_LEFT_THIGH,
  TAG_POST_THIGH_L,
  TAG_POST_THIGH_R,
  TAG_RIGHT_THIGH,
  TAG_TRUNK_LATERAL,
  unskinStandingPoints,
} from "../sim/dynamic.ts";
import {
  CUSHION,
  NIPPLE_MAX_BEND_RATIO,
  NIPPLE_MAX_BULGE,
  NIPPLE_MAX_COMPRESS,
  NIPPLE_SUBSTEPS,
  type NipplePhysicsParams,
} from "../sim/nipple.ts";
import { HAND_FLOATS, PALM_DAMPING, PALM_FLOATS, Palms } from "../sim/palm.ts";
import { PelvicFrame, pelvicAnchors } from "../sim/pelvic.ts";
import { COMPRESSION_START, GRAVITY, RECRUITMENT } from "../sim/tissue.ts";
import { type Eyes, lidOffset, lidPose } from "./eyes.ts";
import { type FacialDrive, facialOffset } from "./facial.ts";
import { foldDiscs, foldVisibility } from "./folds.ts";
import { attachmentFrame, type SurfaceAnchor } from "./nipples.ts";
import { type N, numSubgroups, tsl, type Uniform, workgroupUniformLoad } from "./nodes.ts";
import { type Load, Pressure } from "./pressure.ts";

/*
 * Real-time WebGPU compute pipeline for dynamic bare-body articulation and
 * volumetric soft-tissue physics:
 *   1. 88-joint hemisphere-aligned Dual Quaternion Skinning + swing-twist +
 *      anatomical pose-space musculoskeletal correctives + live eyelid blink.
 *   2. Adaptive graph-colored XPBD Stable Neo-Hookean tetrahedral solver
 *      (38,400 tets, zero atomics, volume-preserving hydrostatic + deviatoric
 *      with compression barrier and post-contact anti-inversion recovery).
 *   3. Graph-colored strain-stiffening dermal fibres (9,838 tension-only edges).
 *   4. Layer-0 wall-relative tangential fascial sliding + monotone Layer 0 < 1 < 2
 *      core non-penetration.
 *   5. Multi-region skin-to-skin & self-contact (inframammary chest heightfield
 *      in spine_3 space, medial breast cleavage, inner thigh-thigh, arm-torso/breast,
 *      belly-thigh, and calf-hamstring folds).
 *   6. GPU cage-to-skin barycentric spread (soft vertices only), 3-pass Laplacian
 *      smoothing, anisotropy-free per-edge skin strain + principal stretch angle,
 *      and live GPU breast-surface triangle frames for flush 3D nipple attachment.
 *
 * Every compute pass stays <= 8 storage buffers and executes in a single batched
 * `renderer.compute([...])` command submission per frame.
 */

const {
  abs,
  array,
  atomicAdd,
  atomicLoad,
  atomicOr,
  atomicStore,
  atomicSub,
  bool,
  clamp,
  countOneBits,
  countTrailingZeros,
  cross,
  dot,
  exp,
  float,
  floor,
  Fn,
  If,
  instanceIndex,
  invocationSubgroupIndex,
  localId,
  Loop,
  max,
  min,
  mix,
  normalize,
  smoothstep,
  sqrt,
  storage,
  storageBarrier,
  subgroupAdd,
  subgroupIndex,
  subgroupMax,
  subgroupMin,
  uint,
  uniform,
  uniformArray,
  vec2,
  vec3,
  vec4,
  workgroupArray,
  workgroupBarrier,
  workgroupId,
} = tsl;

const DYN_WG: [number] = [128];
const TET_WG: [number] = [64];
const COL_WG: [number] = [64];
const COL_TAIL_MAX = 128;
const PATCH_LANES = 8;
const PATCH_WG: [number] = [64];
const FIBRE_TAIL_MAX = 800;
const STAR_CACHE = 32;

/** Layout of the packed per-frame `frameBuf` (4 KB uploaded per frame):
 *  - `[0..175]`   : 88 dual quaternions `(qr, qd)` (2 vec4s per joint)
 *  - `[176..179]` : 16 anatomical pose-corrective & blink drivers (`DRIVER.*`)
 *  - `[180..183]` : `spine3ToStand` 4×4 cols (maps live world -> standing trunkField space)
 *  - `[184..187]` : `standToSpine3` 4×4 cols (maps standing trunkField space -> live world)
 *  - `[188..189]` : world-space pelvis and inner-thigh contact planes
 *  - `[196..205]` : 10 live world joint positions for limb capsules:
 *                   0:lArm, 1:lElb, 2:rArm, 3:rElb, 4:lLeg, 5:lKnee, 6:lFoot, 7:rLeg, 8:rKnee, 9:rFoot
 *  - `[208]`      : `(dtSub, invDt2, compression, invDtFrame)`
 *  - `[209]`      : `(armRadius, thighRadius, shinRadius, hasTrunkField)`
 *  - `[210]`      : `(fieldX0, fieldY0, fieldInvCell, fieldW)`
 *  - `[211]`      : `(fieldH, repairStep, maxDelta, decay)`
 *  - `[212..227]` : previous and current fitted palms, four vec4s per hand
 *  - `[228..255]` : previous contact transforms, planes and capsules
 */
const OFF_DRIVERS = 176;
const OFF_SPINE3_TO_STAND = 180;
const OFF_STAND_TO_SPINE3 = 184;
const OFF_PELVIS = 188;
const OFF_THIGHS = 189;
const OFF_SUBSTEP = 190;
const OFF_CAPSULES = 196;
const OFF_TIME = 208;
const OFF_RADII = 209;
const OFF_FIELD0 = 210;
const OFF_FIELD1 = 211;
const OFF_PALMS = 212;
const OFF_PREV_CONTACT = OFF_PALMS + (2 * PALM_FLOATS) / 4;
const OFF_NIPPLE_PHYS = OFF_PREV_CONTACT + OFF_TIME - OFF_SPINE3_TO_STAND;
const FRAME_VEC4_COUNT = OFF_NIPPLE_PHYS + 4;

/**
 * Packed per-side nipple transforms + viscoelastic deformation state in one binding
 * (`32 vec4s`: left curr `0..7`, right curr `8..15`, left prev `16..23`, right prev `24..31`).
 */
export function identityNippleXform(): THREE.StorageBufferAttribute {
  const arr = new Float32Array(32 * 4);
  for (let side = 0; side < 4; side++) {
    const b = side * 32;
    // Slots 0..3: identity affine cols + (bendU=0, bendV=0, compressN=0, bulgeR=1)
    arr[b] = 1;
    arr[b + 5] = 1;
    arr[b + 10] = 1;
    arr[b + 15] = 1;
    // Slots 4..7: pRoot=(0,0,0), cushionN=0; uAxis=(1,0,0), invH=0; vAxis=(0,1,0); nAxis=(0,0,1)
    arr[b + 20] = 1;
    arr[b + 25] = 1;
    arr[b + 30] = 1;
  }
  return new THREE.StorageBufferAttribute(arr, 4);
}

/** Static per-`BodyModel` GPU topology buffers shared across all figures in a `Studio`. */
export class DynamicTopology {
  readonly model: BodyModel;
  readonly colored: ColoredCage;
  readonly subgroupMinSize: number;
  readonly boneIndex: THREE.StorageBufferAttribute;
  readonly boneWeight: THREE.StorageBufferAttribute;
  readonly templateRest: THREE.StorageBufferAttribute;
  readonly templateNorm: THREE.StorageBufferAttribute;
  readonly closedDelta: THREE.StorageBufferAttribute;
  readonly cageBoneIndex: THREE.StorageBufferAttribute;
  readonly cageBoneWeight: THREE.StorageBufferAttribute;
  readonly cageTplRest: THREE.StorageBufferAttribute;
  readonly cageTplNorm: THREE.StorageBufferAttribute;
  readonly cageNodeVert: THREE.StorageBufferAttribute;
  readonly contactTag: THREE.StorageBufferAttribute;
  readonly tetNodes: THREE.StorageBufferAttribute;
  readonly colTris: THREE.StorageBufferAttribute;
  readonly vTetOffset: THREE.StorageBufferAttribute;
  readonly vTetIndex: THREE.StorageBufferAttribute;
  readonly fibreNodes: THREE.StorageBufferAttribute;
  readonly softCorner: THREE.StorageBufferAttribute;
  readonly softBary: THREE.StorageBufferAttribute;
  readonly adjOffset: THREE.StorageBufferAttribute;
  readonly adjIndex: THREE.StorageBufferAttribute;
  readonly adjWeight: THREE.StorageBufferAttribute;
  readonly armSites: THREE.StorageBufferAttribute;
  readonly folds: ReturnType<typeof foldDiscs>;
  private readonly all: readonly THREE.StorageBufferAttribute[];

  constructor(model: BodyModel, subgroupMinSize = 0) {
    this.model = model;
    this.subgroupMinSize = subgroupMinSize;
    this.colored = coloredCageOf(model);
    const twist = twistSkinningOf(model);
    const { skinCount, template: T, skinQuads, closed, cage } = model;
    const {
      tetNodes,
      colTris,
      nodeColorOrder,
      nodeColorBatches,
      vTetOffset,
      vTetIndex,
      fibreNodes,
      contactTag,
      softMap,
    } = this.colored;

    const bIdx = new Uint32Array(4 * skinCount);
    const bWt = new Float32Array(4 * skinCount);
    const tRest = new Float32Array(4 * skinCount);
    const tNorm = new Float32Array(4 * skinCount);
    // The blink vector points at its seven optional actions in the same
    // buffer. Skip rigid vertices entirely, including the back of the head.
    const { actions, accents, vertices, lining } = model.facial;
    const moves = (d: Float32Array, v: number) => d[v] || d[v + 1] || d[v + 2];
    const active = vertices
      .subarray(0, lining.length)
      .filter(
        (v, i) => actions.some((d) => moves(d, 3 * v)) || accents.some((d) => moves(d, 3 * i)),
      );
    const cDelta = new Float32Array(4 * skinCount + FACIAL_STRIDE * active.length);
    active.forEach((v, i) => {
      const start = 4 * skinCount + FACIAL_STRIDE * i;
      cDelta[4 * v + 3] = start / 4;
      addFacialMotion(model, cDelta, start, v);
    });
    const rawN = areaNormals(T, skinQuads, skinCount);
    const step = closed.step;
    const cVals = closed.values;
    for (let v = 0; v < skinCount; v++) {
      const v3 = 3 * v;
      const v4 = 4 * v;
      bIdx[v4] = twist.boneIndex[v4]!;
      bIdx[v4 + 1] = twist.boneIndex[v4 + 1]!;
      bIdx[v4 + 2] = twist.boneIndex[v4 + 2]!;
      bIdx[v4 + 3] = twist.boneIndex[v4 + 3]!;
      bWt[v4] = twist.boneWeight[v4]!;
      bWt[v4 + 1] = twist.boneWeight[v4 + 1]!;
      bWt[v4 + 2] = twist.boneWeight[v4 + 2]!;
      bWt[v4 + 3] = twist.boneWeight[v4 + 3]!;
      tRest[v4] = T[v3]!;
      tRest[v4 + 1] = T[v3 + 1]!;
      tRest[v4 + 2] = T[v3 + 2]!;
      tNorm[v4] = rawN[v3]!;
      tNorm[v4 + 1] = rawN[v3 + 1]!;
      tNorm[v4 + 2] = rawN[v3 + 2]!;
      tNorm[v4 + 3] = model.open[v]! / 255;
      cDelta[v4] = cVals[v3]! * step;
      cDelta[v4 + 1] = cVals[v3 + 1]! * step;
      cDelta[v4 + 2] = cVals[v3 + 2]! * step;
    }

    const baseNodes = cage.nodes.length;
    const cBIdx = new Uint32Array(4 * baseNodes);
    const cBWt = new Float32Array(4 * baseNodes);
    const cTRest = new Float32Array(4 * baseNodes);
    const cTNorm = new Float32Array(4 * baseNodes);
    for (let i = 0; i < baseNodes; i++) {
      const v4 = 4 * cage.nodes[i]!;
      const i4 = 4 * i;
      for (let k = 0; k < 4; k++) {
        cBIdx[i4 + k] = bIdx[v4 + k]!;
        cBWt[i4 + k] = bWt[v4 + k]!;
        cTRest[i4 + k] = tRest[v4 + k]!;
        cTNorm[i4 + k] = tNorm[v4 + k]!;
      }
      cTRest[i4 + 3] = pelvicSupport(tRest[v4 + 1]!, tRest[v4 + 2]!);
    }

    // Zero-initialized so all rigid vertices have `w === 0` and never read out-of-bounds cage indices or receive smoothed offsets.
    const sCorner = new Uint32Array(4 * skinCount);
    const sBary = new Float32Array(4 * skinCount);
    for (let i = 0; i < cage.soft.length; i++) {
      const v4 = 4 * cage.soft[i]!;
      const c3 = 3 * i;
      sCorner[v4] = cage.corner[c3]!;
      sCorner[v4 + 1] = cage.corner[c3 + 1]!;
      sCorner[v4 + 2] = cage.corner[c3 + 2]!;
      sCorner[v4 + 3] = 1;
      sBary[v4] = cage.bary[c3]!;
      sBary[v4 + 1] = cage.bary[c3 + 1]!;
      sBary[v4 + 2] = cage.bary[c3 + 2]!;
    }

    const fNodes2 = Uint32Array.from(fibreNodes);

    this.boneIndex = new THREE.StorageBufferAttribute(bIdx, 4);
    this.boneWeight = new THREE.StorageBufferAttribute(bWt, 4);
    this.templateRest = new THREE.StorageBufferAttribute(tRest, 4);
    this.templateNorm = new THREE.StorageBufferAttribute(tNorm, 4);
    this.closedDelta = new THREE.StorageBufferAttribute(cDelta, 4);
    this.cageBoneIndex = new THREE.StorageBufferAttribute(cBIdx, 4);
    this.cageBoneWeight = new THREE.StorageBufferAttribute(cBWt, 4);
    this.cageTplRest = new THREE.StorageBufferAttribute(cTRest, 4);
    this.cageTplNorm = new THREE.StorageBufferAttribute(cTNorm, 4);
    this.cageNodeVert = new THREE.StorageBufferAttribute(Uint32Array.from(cage.nodes), 1);
    this.contactTag = new THREE.StorageBufferAttribute(Uint32Array.from(contactTag), 1);
    this.tetNodes = new THREE.StorageBufferAttribute(Uint32Array.from(tetNodes), 4);
    this.colTris = new THREE.StorageBufferAttribute(Uint32Array.from(colTris), 4);
    // Pack each node's color index into bits 24..31 of its GPU CSR offset (offsets are < 2^18).
    const packedVTetOff = Uint32Array.from(vTetOffset);
    for (let c = 0; c < nodeColorBatches.length; c++) {
      const { offset, count } = nodeColorBatches[c]!;
      const tag = (c << 24) >>> 0;
      for (let k = offset; k < offset + count; k++) {
        const v = nodeColorOrder[k]!;
        packedVTetOff[v] = (packedVTetOff[v]! | tag) >>> 0;
      }
    }
    this.vTetOffset = new THREE.StorageBufferAttribute(packedVTetOff, 1);
    this.vTetIndex = new THREE.StorageBufferAttribute(Uint32Array.from(vTetIndex), 1);
    this.fibreNodes = new THREE.StorageBufferAttribute(fNodes2, 2);
    this.softCorner = new THREE.StorageBufferAttribute(sCorner, 4);
    this.softBary = new THREE.StorageBufferAttribute(sBary, 4);
    this.adjOffset = new THREE.StorageBufferAttribute(Uint32Array.from(softMap.adjOffset), 1);
    this.adjIndex = new THREE.StorageBufferAttribute(Uint32Array.from(softMap.adjIndex), 1);
    this.adjWeight = new THREE.StorageBufferAttribute(Float32Array.from(softMap.adjWeight), 1);
    this.armSites = new THREE.StorageBufferAttribute(softMap.armSites, 4);
    this.folds = foldDiscs(model);

    this.all = [
      this.boneIndex,
      this.boneWeight,
      this.templateRest,
      this.templateNorm,
      this.closedDelta,
      this.cageBoneIndex,
      this.cageBoneWeight,
      this.cageTplRest,
      this.cageTplNorm,
      this.cageNodeVert,
      this.contactTag,
      this.tetNodes,
      this.colTris,
      this.vTetOffset,
      this.vTetIndex,
      this.fibreNodes,
      this.softCorner,
      this.softBary,
      this.adjOffset,
      this.adjIndex,
      this.adjWeight,
      this.armSites,
      this.folds.sites,
    ];
  }

  dispose(): void {
    for (const attr of this.all) attr.dispose();
  }
}

/** Multiplies two column-major 4×4 rigid matrices `A * B`. */
function mulMat4(
  A: Float32Array,
  aOff: number,
  B: Float32Array,
  bOff: number,
  out: Float32Array,
  outOff: number,
): void {
  for (let c = 0; c < 4; c++) {
    const b0 = B[bOff + 4 * c]!;
    const b1 = B[bOff + 4 * c + 1]!;
    const b2 = B[bOff + 4 * c + 2]!;
    const b3 = B[bOff + 4 * c + 3]!;
    for (let r = 0; r < 4; r++) {
      out[outOff + 4 * c + r] =
        A[aOff + r]! * b0 + A[aOff + 4 + r]! * b1 + A[aOff + 8 + r]! * b2 + A[aOff + 12 + r]! * b3;
    }
  }
}

/** TSL helper: Gaussian bell `exp(-(d/w)^2)`. */
const bell = (d: N, w: number): N => {
  const s = d.div(w);
  return exp(s.mul(s).negate());
};

/** TSL helper: evaluates exact mirror of `body/pose.ts:correctiveOffset` on GPU (shared across wall and skin). */
function tslCorrectiveOffset(r: N, n: N, frameBuf: N, _isWall = false): N {
  const d0 = frameBuf.element(OFF_DRIVERS).toVar();
  const d1 = frameBuf.element(OFF_DRIVERS + 1).toVar();
  const d2 = frameBuf.element(OFF_DRIVERS + 2).toVar();
  const d3 = frameBuf.element(OFF_DRIVERS + 3).toVar();

  const ax = abs(r.x).toVar();
  const ry = r.y;
  const rz = r.z;
  const isLeft = r.x.greaterThanEqual(0);
  const creaseScale = 1;
  const dn = float(0).toVar();
  const dx = float(0).toVar();
  const dy = float(0).toVar();
  const dz = float(0).toVar();

  // 1. Breathing costal + diaphragmatic expansion.
  const breath = d0.x;
  If(
    abs(breath)
      .greaterThan(1e-4)
      .and(ry.greaterThan(0.94))
      .and(ry.lessThan(1.4))
      .and(ax.lessThan(0.22)),
    () => {
      const ribs = bell(ry.sub(1.21), 0.115)
        .mul(smoothstep(0.22, 0.14, ax))
        .toVar();
      const front = smoothstep(-0.04, 0.08, rz);
      const lateral = smoothstep(0.06, 0.15, ax).mul(smoothstep(-0.08, 0.04, rz));
      const belly = bell(ax, 0.085)
        .mul(bell(ry.sub(1.03), 0.065))
        .mul(smoothstep(0.06, 0.13, rz));
      dn.addAssign(
        breath.mul(
          ribs
            .mul(front.mul(0.62).add(lateral.mul(0.48)))
            .mul(0.0082)
            .add(belly.mul(0.0052)),
        ),
      );
      dy.addAssign(
        breath
          .mul(0.0032)
          .mul(ribs)
          .mul(smoothstep(1.16, 1.34, ry)),
      );
    },
  );

  // 2. Shoulder raise & adduction.
  const sRaise = isLeft.select(d0.w, d1.x).toVar();
  const sAdd = isLeft.select(d1.y, d1.z).toVar();
  If(
    sRaise
      .greaterThan(1e-4)
      .or(sAdd.greaterThan(1e-4))
      .and(ry.greaterThan(1.14))
      .and(ry.lessThan(1.46)),
    () => {
      const deltoid = bell(ax.sub(0.215), 0.048)
        .mul(bell(ry.sub(1.345), 0.055))
        .toVar();
      const pec = bell(ax.sub(0.115), 0.065)
        .mul(bell(ry.sub(1.275), 0.06))
        .mul(smoothstep(0.03, 0.1, rz))
        .toVar();
      const axilla = bell(ax.sub(0.175), 0.032)
        .mul(bell(ry.sub(1.295), 0.035))
        .mul(smoothstep(0.06, -0.02, rz));
      dn.addAssign(
        sRaise.mul(
          deltoid
            .mul(0.0032)
            .add(pec.mul(0.0014))
            .sub(axilla.mul(0.004 * creaseScale)),
        ),
      );
      dy.addAssign(sRaise.mul(0.0028).mul(deltoid));
      const side = isLeft.select(float(1), float(-1));
      dn.addAssign(sAdd.mul(0.0038).mul(pec));
      dx.subAssign(side.mul(sAdd).mul(0.0052).mul(pec));
    },
  );

  // 3. Elbow flexion (biceps, brachioradialis, olecranon, cubital anti-bulge).
  const eFlex = isLeft.select(d0.y, d0.z).toVar();
  If(
    eFlex
      .greaterThan(1e-4)
      .and(ax.greaterThan(0.17))
      .and(ry.greaterThan(0.98))
      .and(ry.lessThan(1.38)),
    () => {
      const u = ax.sub(0.176).mul(0.7).sub(ry.sub(1.371).mul(0.714)).toVar();
      const v = ax.sub(0.176).mul(0.714).add(ry.sub(1.371).mul(0.7));
      const w = rz.add(0.018).toVar();
      const biceps = bell(u.sub(0.145), 0.048)
        .mul(smoothstep(0.0, 0.032, w))
        .mul(smoothstep(-0.02, 0.025, v));
      const brachi = bell(u.sub(0.3), 0.042).mul(smoothstep(0.0, 0.032, w));
      const olecranon = bell(u.sub(0.255), 0.028).mul(smoothstep(0.01, -0.025, w));
      const cubital = bell(u.sub(0.25), 0.026).mul(smoothstep(0.0, 0.03, w));
      dn.addAssign(
        eFlex.mul(
          biceps
            .mul(0.0035)
            .add(brachi.mul(0.002))
            .add(olecranon.mul(0.002))
            .sub(cubital.mul(0.0105 * creaseScale)),
        ),
      );
    },
  );

  // 4. Hip flexion & abduction (gluteal curve preservation + anterior inguinal anti-bulge).
  const hFlex = isLeft.select(d1.w, d2.x).toVar();
  const hAbd = isLeft.select(d3.y, d3.z).toVar();
  If(
    hFlex
      .greaterThan(1e-4)
      .or(abs(hAbd).greaterThan(1e-4))
      .and(ry.greaterThan(0.58))
      .and(ry.lessThan(0.98)),
    () => {
      const glute = bell(ax.sub(0.095), 0.065)
        .mul(bell(ry.sub(0.825), 0.068))
        .mul(smoothstep(-0.02, -0.09, rz))
        .toVar();
      const inguinal = bell(ax.sub(0.095), 0.072)
        .mul(bell(ry.sub(0.84), 0.056))
        .mul(smoothstep(0.005, 0.075, rz));
      const lateralHip = bell(ax.sub(0.165), 0.045).mul(bell(ry.sub(0.85), 0.065));
      dn.addAssign(hFlex.mul(glute.mul(0.0028).sub(inguinal.mul(0.0185 * creaseScale))));
      dz.subAssign(hFlex.mul(0.0014).mul(glute));
      dn.addAssign(hAbd.mul(0.0032).mul(lateralHip));
    },
  );

  // 5. Knee flexion (patella, calf/hamstring lateral flare, popliteal anti-bulge).
  const kFlex = isLeft.select(d2.y, d2.z).toVar();
  If(kFlex.greaterThan(1e-4).and(ry.greaterThan(0.24)).and(ry.lessThan(0.66)), () => {
    const patella = bell(ry.sub(0.475), 0.036).mul(smoothstep(0.015, 0.055, rz));
    const hamCalfLat = bell(ry.sub(0.56), 0.06)
      .add(bell(ry.sub(0.375), 0.055))
      .mul(smoothstep(0.02, -0.04, rz))
      .mul(smoothstep(0.025, 0.06, abs(ax.sub(0.135))));
    const popliteal = bell(ry.sub(0.468), 0.046).mul(smoothstep(0.01, -0.045, rz));
    dn.addAssign(
      kFlex.mul(
        patella
          .mul(0.0025)
          .add(hamCalfLat.mul(0.002))
          .sub(popliteal.mul(0.0185 * creaseScale)),
      ),
    );
  });

  // 6. Spine flexion & twist waist volume conservation + anterior abdominal crease anti-bulge.
  const sFlex = d2.w;
  const sTwist = d3.x;
  If(
    abs(sFlex)
      .greaterThan(1e-4)
      .or(abs(sTwist).greaterThan(1e-4))
      .and(ry.greaterThan(0.88))
      .and(ry.lessThan(1.24))
      .and(ax.lessThan(0.2)),
    () => {
      const waistBand = bell(ry.sub(1.04), 0.095).toVar();
      const lumbar = waistBand.mul(bell(ax.sub(0.04), 0.045)).mul(smoothstep(-0.02, -0.08, rz));
      const abdCrease = bell(ry.sub(1.01), 0.075)
        .mul(smoothstep(0.2, 0.11, ax))
        .mul(smoothstep(0.01, 0.085, rz));
      const oblique = waistBand.mul(smoothstep(0.08, 0.15, ax));
      dn.addAssign(
        max(float(0), sFlex)
          .mul(lumbar.mul(0.0022).sub(abdCrease.mul(0.014 * creaseScale)))
          .add(abs(sTwist).mul(0.0032).mul(oblique)),
      );
    },
  );

  return vec3(dx, dy, dz).add(n.mul(dn));
}

/** TSL helper: hip-localized bulge-free 88-joint hybrid DQS-LBS matching `body/pose.ts:Poser.skinPoints` 1:1. */
function tslSkinHybrid(
  p: N,
  bIdx: N,
  bWt: N,
  frameBuf: N,
  r: N,
  female: boolean,
): { pos: N; qr: N } {
  const i0 = bIdx.x.mul(2);
  const r0 = frameBuf.element(i0).toVar();
  const d0 = frameBuf.element(i0.add(1));
  const rx = r0.mul(bWt.x).toVar();
  const dx = d0.mul(bWt.x).toVar();
  const bonePos = (q: N, qd: N) => {
    const bt = vec3(
      qd.w.negate().mul(q.x).add(qd.x.mul(q.w)).sub(qd.y.mul(q.z)).add(qd.z.mul(q.y)),
      qd.w.negate().mul(q.y).add(qd.x.mul(q.z)).add(qd.y.mul(q.w)).sub(qd.z.mul(q.x)),
      qd.w.negate().mul(q.z).sub(qd.x.mul(q.y)).add(qd.y.mul(q.x)).add(qd.z.mul(q.w)),
    ).mul(2);
    return tslQuatRotate(q, p).add(bt);
  };
  const lbs = bonePos(r0, d0).mul(bWt.x).toVar();

  const blendOne = (idx: N, w: N) => {
    If(w.greaterThan(0), () => {
      const o = idx.mul(2);
      const q = frameBuf.element(o).toVar();
      const qd = frameBuf.element(o.add(1)).toVar();
      const s = dot(r0, q).lessThan(0).select(w.negate(), w);
      rx.addAssign(q.mul(s));
      dx.addAssign(qd.mul(s));
      lbs.addAssign(bonePos(q, qd).mul(w));
    });
  };
  blendOne(bIdx.y, bWt.y);
  blendOne(bIdx.z, bWt.z);
  blendOne(bIdx.w, bWt.w);

  const inv = float(1).div(max(rx.length(), 1e-8)).toVar();
  const qr = rx.mul(inv).toVar();
  const qd = dx.mul(inv).toVar();
  const t = vec3(
    qd.w.negate().mul(qr.x).add(qd.x.mul(qr.w)).sub(qd.y.mul(qr.z)).add(qd.z.mul(qr.y)),
    qd.w.negate().mul(qr.y).add(qd.x.mul(qr.z)).add(qd.y.mul(qr.w)).sub(qd.z.mul(qr.x)),
    qd.w.negate().mul(qr.z).sub(qd.x.mul(qr.y)).add(qd.y.mul(qr.x)).add(qd.z.mul(qr.w)),
  )
    .mul(2)
    .toVar();
  const dqs = tslQuatRotate(qr, p).add(t);
  let blend = float(SKIN_LBS_BLEND);
  if (female) {
    const { start, full, near, far } = HIP_FLEXION;
    const flex = r.x
      .greaterThanEqual(0)
      .select(frameBuf.element(OFF_DRIVERS + 1).w, frameBuf.element(OFF_DRIVERS + 2).x);
    const support = smoothstep(start, full, flex).mul(smoothstep(near, far, r.z.negate()));
    blend = mix(SKIN_LBS_BLEND, HIP_FLEXION.blend, support);
  }
  const beta = smoothstep(0.6, 0.72, r.y)
    .mul(smoothstep(0.98, 0.9, r.y))
    .mul(blend);
  return { pos: mix(dqs, lbs, beta), qr };
}

/** Rotates vector `v` by unit quaternion `q` `(xyz, w)`. */
const tslQuatRotate = (q: N, v: N): N => {
  const c = cross(q.xyz, v).mul(2).toVar();
  return v.add(c.mul(q.w)).add(cross(q.xyz, c));
};

/** Apply rotation only to motions relative to a moving contact surface. */
const tslMulMat4Vector = (buf: { element: (offset: number) => N }, off: number, p: N): N => {
  const c0 = buf.element(off).xyz;
  const c1 = buf.element(off + 1).xyz;
  const c2 = buf.element(off + 2).xyz;
  return c0.mul(p.x).add(c1.mul(p.y)).add(c2.mul(p.z));
};
const tslMulMat4Point = (buf: { element: (offset: number) => N }, off: number, p: N): N =>
  tslMulMat4Vector(buf, off, p).add(buf.element(off + 3).xyz);

/** Soft compliant capsule repulsion for dynamic limb-to-skin self-contact on GPU. */
const tslPushCapsule = (p: N, a: N, b: N, radius: N): N => {
  const ab = b.sub(a).toVar();
  const len2 = max(dot(ab, ab), 1e-8);
  const t = clamp(dot(p.sub(a), ab).div(len2), 0, 1);
  const d = p.sub(a.add(ab.mul(t))).toVar();
  const d2 = dot(d, d).toVar();
  const out = p.toVar();
  If(d2.lessThan(radius.mul(radius)).and(d2.greaterThan(1e-12)), () => {
    const dist = sqrt(d2);
    const push = min(float(0.015), radius.sub(dist)).mul(0.38).div(dist);
    out.assign(p.add(d.mul(push)));
  });
  return out;
};

/**
 * Per-figure real-time WebGPU soft-tissue dynamics engine.
 * Allocates GPU storage buffers bound directly to `targetSkin`
 * (`Surface.controls.skin`), `targetStrain` (`Surface.controls.strain`), and
 * `nippleXform` (live bilateral breast-surface delta matrices), submitting each
 * frame's compute graph in one batched `renderer.compute([...])` call.
 */
export class GpuDynamics {
  readonly pressure: Pressure;
  /** Live GPU-computed 4×4 delta matrices + viscoelastic deformation state (`vec4[32]`, 0..7 left, 8..15 right, 16..31 prev). */
  readonly nippleXform: THREE.StorageBufferAttribute;
  private readonly rig: DynamicRigData;
  private readonly frameArr: Float32Array<ArrayBuffer>;
  private readonly frameAttr: THREE.StorageBufferAttribute;
  private readonly posAttr: THREE.StorageBufferAttribute;
  private readonly posPrevAttr: THREE.StorageBufferAttribute;
  private readonly velAttr: THREE.StorageBufferAttribute;
  private readonly wallTargetAttr: THREE.StorageBufferAttribute;
  private readonly wallPrevAttr: THREE.StorageBufferAttribute;
  private readonly wallNormAttr: THREE.StorageBufferAttribute;
  private readonly kinRawAttr: THREE.StorageBufferAttribute;
  private readonly kinOffAttr: THREE.StorageBufferAttribute;
  private readonly kinCageAttr: THREE.StorageBufferAttribute;
  private readonly kinCagePrevAttr: THREE.StorageBufferAttribute;
  private readonly unposedSkinAttr: THREE.StorageBufferAttribute;
  private readonly unposedWallAttr: THREE.StorageBufferAttribute;
  private readonly unposedWallNormAttr: THREE.StorageBufferAttribute;
  private readonly tetInvAttr: THREE.StorageBufferAttribute;
  private readonly tetMatAttr: THREE.StorageBufferAttribute;
  private readonly fibreMaterialAttr: THREE.StorageBufferAttribute;
  private readonly nodeInvMassAttr: THREE.StorageBufferAttribute;
  private readonly nodeSlipAttr: THREE.StorageBufferAttribute;
  private readonly adjRestLenAttr: THREE.StorageBufferAttribute;
  private readonly trunkFieldAttr: THREE.StorageBufferAttribute;
  private readonly patchesAttr: THREE.StorageBufferAttribute;
  private readonly skinBindingsAttr: THREE.StorageBufferAttribute;
  private readonly snapshotAttr: THREE.StorageBufferAttribute;
  /** Posed control points followed by the rotated clothing offsets. */
  readonly kinSkinAttr: THREE.StorageBufferAttribute;
  private readonly dispAAttr: THREE.StorageBufferAttribute;
  private readonly dispBAttr: THREE.StorageBufferAttribute;
  private readonly nippleStencilAttr: THREE.StorageBufferAttribute;
  private readonly nippleRefAttr: THREE.StorageBufferAttribute;
  private readonly nippleStateAttr: THREE.StorageBufferAttribute;
  private readonly activeAttr: THREE.StorageBufferAttribute;
  private readonly held: readonly THREE.StorageBufferAttribute[];

  private readonly sequences = new Map<
    number,
    { solve: THREE.ComputeNode[]; display: THREE.ComputeNode[] }
  >();
  readonly allPasses: readonly THREE.ComputeNode[];

  private readonly jSpine3: number;
  private readonly jHips: number;
  readonly pelvicFrame: PelvicFrame | null;
  private readonly capJoints: readonly number[];
  private readonly palms: Palms;
  private readonly spine3StandMat: Float32Array;
  private readonly spine3StandInv: Float32Array;
  private readonly scratchInvMat = new Float32Array(16);
  private readonly scratchMedial = new Float32Array(8);

  constructor(
    topology: DynamicTopology,
    rig: DynamicRigData,
    poser: Poser,
    standEval: EvaluatedPose,
    standingSkin4: Float32Array,
    clothedSkin4: Float32Array,
    clothed: Uniform<number>,
    nippleAnchors: readonly [SurfaceAnchor, SurfaceAnchor],
    targetSkin: THREE.StorageBufferAttribute,
    targetStrain: THREE.StorageBufferAttribute,
    targetStrainDir: THREE.StorageBufferAttribute,
    hasPelvicTissue: boolean,
    drive: FacialDrive,
    fit: EyeFit,
    eyes: Eyes,
    areolaRelief: readonly [N, N],
    nippleMuscleLifts: readonly [number, number] = [0, 0],
  ) {
    this.rig = rig;
    const { model, colored } = topology;
    const { skinCount, cage } = model;
    const { baseNodes, nodeCount, tetCount, colBatches, nodeColorBatches, fibreBatches, softMap } =
      colored;

    const j = (name: string) => model.jointNames.indexOf(name);
    this.jSpine3 = j("spine_3");
    this.jHips = j("hips");
    this.palms = new Palms(model);
    this.capJoints = [
      j("left_arm"),
      j("left_elbow"),
      j("right_arm"),
      j("right_elbow"),
      j("left_leg"),
      j("left_knee"),
      j("left_foot"),
      j("right_leg"),
      j("right_knee"),
      j("right_foot"),
    ];
    this.spine3StandMat = Float32Array.from(
      standEval.boneMatrices.subarray(16 * this.jSpine3, 16 * this.jSpine3 + 16),
    );
    this.spine3StandInv = invertRigidMat4(standEval.boneMatrices, this.jSpine3);

    // Exact retracted + relaxed-blink (0.13) standing skin for zero-bias rest edge lengths & standing nipple triangle frames.
    // Retract ONCE in standing space, then inverse-skin the retracted foot vertices into bone-rest space so
    // re-applying standing DQS-LBS reproduces `standBare4` to machine precision with strictly zero neutral foot strain.
    const standBare4 = standingSkin4.slice(0, 4 * skinCount);
    retractBareFeet(model, standBare4);
    // Keep fitted garment offsets in the second half of the same binding.
    // They follow the live skin rotation without loading the tissue solver.
    const unposedSkin4 = new Float32Array(8 * skinCount + fit.arc.length);
    unposedSkin4.set(fit.arc, 8 * skinCount);
    const retractedIdx: number[] = [];
    for (let v = 0; v < skinCount; v++) {
      unposedSkin4[4 * v] = rig.unposedRestSkin[3 * v]!;
      unposedSkin4[4 * v + 1] = rig.unposedRestSkin[3 * v + 1]!;
      unposedSkin4[4 * v + 2] = rig.unposedRestSkin[3 * v + 2]!;
      // Reuse both spare words. The second row's xyz still holds clothing.
      unposedSkin4[4 * v + 3] = fit.row[v]!;
      unposedSkin4[4 * (v + skinCount) + 3] = fit.closure[v]!;
      const k = 4 * v;
      const dx = clothedSkin4[k]! - standBare4[k]!;
      const dy = clothedSkin4[k + 1]! - standBare4[k + 1]!;
      const dz = clothedSkin4[k + 2]! - standBare4[k + 2]!;
      if (dx || dy || dz) {
        const inverse = inverseSkinRotation(poser, standEval.dualQuats, v);
        unposedSkin4.set(quatRotate(inverse, [dx, dy, dz]), 4 * skinCount + k);
      }
      if (
        Math.abs(standBare4[4 * v]! - standingSkin4[4 * v]!) > 1e-7 ||
        Math.abs(standBare4[4 * v + 1]! - standingSkin4[4 * v + 1]!) > 1e-7 ||
        Math.abs(standBare4[4 * v + 2]! - standingSkin4[4 * v + 2]!) > 1e-7
      ) {
        retractedIdx.push(v);
      }
    }
    if (retractedIdx.length > 0) {
      const idxArr = Uint32Array.from(retractedIdx);
      const standSub = new Float32Array(3 * retractedIdx.length);
      for (let i = 0; i < retractedIdx.length; i++) {
        const v4 = 4 * retractedIdx[i]!;
        standSub[3 * i] = standBare4[v4]!;
        standSub[3 * i + 1] = standBare4[v4 + 1]!;
        standSub[3 * i + 2] = standBare4[v4 + 2]!;
      }
      const unskinnedSub = unskinStandingPoints(poser, standSub, standEval.dualQuats, idxArr);
      for (let i = 0; i < retractedIdx.length; i++) {
        const v4 = 4 * retractedIdx[i]!;
        unposedSkin4[v4] = unskinnedSub[3 * i]!;
        unposedSkin4[v4 + 1] = unskinnedSub[3 * i + 1]!;
        unposedSkin4[v4 + 2] = unskinnedSub[3 * i + 2]!;
      }
    }
    const { adjOffset, adjIndex } = softMap;
    const adjRestLen = new Float32Array(adjIndex.length);
    for (let v = 0; v < skinCount; v++) {
      const s = adjOffset[v]!;
      const e = adjOffset[v + 1]!;
      const v4 = 4 * v;
      const vx = standBare4[v4]!;
      const vy = standBare4[v4 + 1]!;
      const vz = standBare4[v4 + 2]!;
      for (let k = s; k < e; k++) {
        const u4 = 4 * adjIndex[k]!;
        adjRestLen[k] = Math.max(
          1e-4,
          long(standBare4[u4]! - vx, standBare4[u4 + 1]! - vy, standBare4[u4 + 2]! - vz),
        );
      }
    }

    // Each side carries its own sparse surface attachment, the inverse of the
    // standing frame, and standing gravity projection for delta-gravity cantilever physics.
    const nippleStencil = new Float32Array(
      nippleAnchors[0].stencil.length + nippleAnchors[1].stencil.length,
    );
    const nippleRefData = new Float32Array(48);
    let at = 0;
    for (let side = 0; side < 2; side++) {
      const { stencil } = nippleAnchors[side]!;
      const standFrame = attachmentFrame(standBare4, stencil);
      const base = 24 * side;
      nippleRefData[base] = at / 4;
      nippleStencil.set(stencil, at);
      at += stencil.length;
      nippleRefData[base + 1] = at / 4;
      // Standing gravity (0, -GRAVITY, 0) projected onto standing (U, V, N) columns.
      nippleRefData[base + 2] = -GRAVITY * standFrame[1]!;
      nippleRefData[base + 3] = -GRAVITY * standFrame[5]!;
      nippleRefData.set(invertRigidMat4(standFrame, 0), base + 4);
      nippleRefData[base + 20] = -GRAVITY * standFrame[9]!;
      nippleRefData[base + 21] = side === 0 ? 1 : -1;
      nippleRefData[base + 22] = rig.trunkField?.sternumZ ?? 0;
      nippleRefData[base + 23] = nippleMuscleLifts[side]!;
    }

    const pack3to4 = (src: Float32Array, count: number): Float32Array<ArrayBuffer> => {
      const out = new Float32Array(4 * count);
      for (let i = 0; i < count; i++) {
        out[4 * i] = src[3 * i]!;
        out[4 * i + 1] = src[3 * i + 1]!;
        out[4 * i + 2] = src[3 * i + 2]!;
      }
      return out;
    };

    const tetInvPacked = new Float32Array(12 * tetCount);
    for (let e = 0; e < tetCount; e++) {
      const s = 9 * e;
      const d = 12 * e;
      const rest6 = rig.tetMat[4 * e]! * 6;
      tetInvPacked[d] = rig.tetInvRest[s]!;
      tetInvPacked[d + 1] = rig.tetInvRest[s + 1]!;
      tetInvPacked[d + 2] = rig.tetInvRest[s + 2]!;
      tetInvPacked[d + 3] = rig.shearRate2[e]!;
      tetInvPacked[d + 4] = rig.tetInvRest[s + 3]!;
      tetInvPacked[d + 5] = rig.tetInvRest[s + 4]!;
      tetInvPacked[d + 6] = rig.tetInvRest[s + 5]!;
      tetInvPacked[d + 7] = rest6 > 0 ? 1 / rest6 : 0;
      tetInvPacked[d + 8] = rig.tetInvRest[s + 6]!;
      tetInvPacked[d + 9] = rig.tetInvRest[s + 7]!;
      tetInvPacked[d + 10] = rig.tetInvRest[s + 8]!;
      tetInvPacked[d + 11] = rest6;
    }

    // All four blocks describe the same tissue column. One binding leaves
    // room for the previous position in the damped attachment solve.
    const sitesStart = 4 * baseNodes;
    const slipPack = new Float32Array(4 * sitesStart + rig.breastSites.length);
    slipPack.set(rig.breastSites, 4 * sitesStart);
    for (let i = 0; i < baseNodes; i++) {
      slipPack[4 * i] = rig.nodeSlip[i]!;
      // A nonnegative insertion height also marks the overhang. Zero
      // still needs contact, including on an implant without a septum.
      slipPack[4 * i + 1] = rig.overhang[i] ? rig.septa[3 * i + 2]! : -1;
      slipPack[4 * i + 2] = cage.border[i]!;
      slipPack[4 * i + 3] = rig.medial[i]!;
      slipPack[4 * (baseNodes + i) + 2] = rig.palmRate[i]!;
      slipPack[4 * (baseNodes + i) + 3] = rig.relaxation[i]!;
      slipPack[4 * (baseNodes + i)] = rig.damping[i]!;
      slipPack[4 * (baseNodes + i) + 1] = rig.fascialTether[i]!;
      slipPack[4 * (2 * baseNodes + i)] = rig.breastSupport[i]!;
      slipPack[4 * (2 * baseNodes + i) + 1] = rig.armScale[i]!;
      slipPack[4 * (2 * baseNodes + i) + 2] = recoveryRegularization(rig, i);
      slipPack[4 * (2 * baseNodes + i) + 3] = rig.deepGlide[i]!;
      slipPack[4 * (3 * baseNodes + i)] = rig.septa[3 * i]!;
      slipPack[4 * (3 * baseNodes + i) + 1] = rig.septa[3 * i + 1]!;
      slipPack[4 * (3 * baseNodes + i) + 2] = rig.ground.fascia[2 * i]!;
      slipPack[4 * (3 * baseNodes + i) + 3] = rig.ground.fascia[2 * i + 1]!;
    }

    const initPos4 = pack3to4(rig.settledCage, nodeCount);
    this.frameArr = new Float32Array(4 * FRAME_VEC4_COUNT);
    this.frameAttr = new THREE.StorageBufferAttribute(this.frameArr, 4);
    // One trailing vec4 holds the shared contact position in the chest
    // frame. Keep the eight bindings of the limb and rib contact pass.
    const positions = new Float32Array(initPos4.length + 4);
    positions.set(initPos4);
    this.posAttr = new THREE.StorageBufferAttribute(positions, 4);
    this.posPrevAttr = new THREE.StorageBufferAttribute(initPos4.slice(), 4);
    this.velAttr = new THREE.StorageBufferAttribute(new Float32Array(4 * nodeCount), 4);
    this.wallTargetAttr = new THREE.StorageBufferAttribute(initPos4.slice(0, 4 * baseNodes), 4);
    this.wallPrevAttr = new THREE.StorageBufferAttribute(initPos4.slice(0, 4 * baseNodes), 4);
    this.wallNormAttr = new THREE.StorageBufferAttribute(new Float32Array(4 * baseNodes), 4);
    this.kinRawAttr = new THREE.StorageBufferAttribute(initPos4.slice(), 4);
    this.kinOffAttr = new THREE.StorageBufferAttribute(new Float32Array(4 * nodeCount), 4);
    this.kinCageAttr = new THREE.StorageBufferAttribute(initPos4.slice(), 4);
    this.kinCagePrevAttr = new THREE.StorageBufferAttribute(initPos4.slice(), 4);
    this.unposedSkinAttr = new THREE.StorageBufferAttribute(unposedSkin4, 4);
    this.unposedWallAttr = new THREE.StorageBufferAttribute(
      pack3to4(rig.unposedWallCage, baseNodes),
      4,
    );
    // The fold follows the standing wall and skin in the rib frame. Pack
    // those two surfaces after the wall normals and the two load layers.
    const reference = new Float32Array(4 * (nodeCount + 2 * baseNodes));
    reference.set(pack3to4(rig.unposedWallNormal, baseNodes));
    reference.set(pack3to4(rig.unposedLoad, nodeCount - baseNodes), 4 * baseNodes);
    // Spare w components carry the local standing vertical for rebasing.
    for (let i = 0; i < baseNodes; i++) {
      for (let d = 0; d < 3; d++)
        reference[4 * (d * baseNodes + i) + 3] = rig.unposedUp[3 * i + d]!;
    }
    reference.set(pack3to4(rig.standingCageX, baseNodes), 4 * nodeCount);
    reference.set(
      pack3to4(rig.standingCageX.subarray(6 * baseNodes), baseNodes),
      4 * (nodeCount + baseNodes),
    );
    for (let i = 0; i < baseNodes; i++) {
      reference[4 * (nodeCount + i) + 3] = rig.ribFollow[i]!;
    }
    this.unposedWallNormAttr = new THREE.StorageBufferAttribute(reference, 4);
    this.tetInvAttr = new THREE.StorageBufferAttribute(tetInvPacked, 4);
    this.tetMatAttr = new THREE.StorageBufferAttribute(Float32Array.from(rig.tetMat), 4);
    this.fibreMaterialAttr = new THREE.StorageBufferAttribute(
      Float32Array.from(rig.fibreMaterial),
      2,
    );
    this.nodeInvMassAttr = new THREE.StorageBufferAttribute(Float32Array.from(rig.nodeInvMass), 1);
    this.nodeSlipAttr = new THREE.StorageBufferAttribute(slipPack, 4);
    this.adjRestLenAttr = new THREE.StorageBufferAttribute(adjRestLen, 1);
    const hasPatches = rig.patches.length > 4 * baseNodes;
    // Compact active patch nodes (row.y > row.x) into the tail of `patches` so patchPass
    // dispatches only active rows (~8 workgroups instead of 27) with zero extra storage buffers.
    const activePatchList: number[] = [];
    if (hasPatches) {
      for (let i = 0; i < baseNodes; i++) {
        if (rig.patches[4 * i + 1]! > rig.patches[4 * i]!) activePatchList.push(i);
      }
      // Sort descending by pair count so 32-lane warps share uniform loop lengths with minimal tail stall.
      activePatchList.sort(
        (a, b) =>
          rig.patches[4 * b + 1]! -
          rig.patches[4 * b]! -
          (rig.patches[4 * a + 1]! - rig.patches[4 * a]!),
      );
    }
    const patchActiveOffset = rig.patches.length / 4;
    const patchActiveCount = Math.max(1, activePatchList.length);
    const patchesPacked = new Float32Array(rig.patches.length + 4 * patchActiveCount);
    patchesPacked.set(rig.patches);
    for (let k = 0; k < activePatchList.length; k++) {
      patchesPacked[rig.patches.length + 4 * k] = activePatchList[k]!;
    }
    this.patchesAttr = new THREE.StorageBufferAttribute(patchesPacked, 4);
    this.skinBindingsAttr = new THREE.StorageBufferAttribute(rig.skinBindings, 4);
    this.snapshotAttr = new THREE.StorageBufferAttribute(new Float32Array(4 * baseNodes), 4);
    this.trunkFieldAttr = new THREE.StorageBufferAttribute(
      rig.trunkField?.planes ?? new Float32Array(4),
      4,
    );
    this.kinSkinAttr = new THREE.StorageBufferAttribute(new Float32Array(8 * skinCount), 4);
    this.dispAAttr = new THREE.StorageBufferAttribute(new Float32Array(4 * skinCount), 4);
    this.dispBAttr = new THREE.StorageBufferAttribute(new Float32Array(4 * skinCount), 4);
    this.nippleStencilAttr = new THREE.StorageBufferAttribute(nippleStencil, 4);
    this.nippleRefAttr = new THREE.StorageBufferAttribute(nippleRefData, 4);
    this.nippleStateAttr = new THREE.StorageBufferAttribute(new Float32Array(14 * 4), 4);
    this.nippleXform = identityNippleXform();

    const anchors = hasPelvicTissue
      ? new THREE.StorageBufferAttribute(
          pelvicAnchors(
            model.template,
            standBare4,
            new THREE.Matrix4().fromArray(invertRigidMat4(standEval.boneMatrices, this.jHips)),
          ),
          4,
        )
      : null;
    this.pelvicFrame = anchors
      ? new PelvicFrame(
          model,
          standEval,
          anchors.array as Float32Array,
          rig.unposedRestSkin,
          topology.templateNorm.array as Float32Array,
        )
      : null;
    const pelvicLive = this.pelvicFrame ? uniform(this.pelvicFrame.live) : null;
    const numNodeColors = nodeColorBatches.length;
    const activeInqOff = 1 + 3 * numNodeColors;
    const activeListOff = activeInqOff + nodeCount;
    const activeInit = new Uint32Array(activeListOff + 2 * nodeCount);
    for (let c = 0; c < numNodeColors; c++) {
      activeInit[1 + 2 * numNodeColors + c] = nodeColorBatches[c]!.offset;
    }
    this.activeAttr = new THREE.StorageBufferAttribute(activeInit, 1);
    this.held = [
      ...(anchors ? [anchors] : []),
      this.frameAttr,
      this.posAttr,
      this.posPrevAttr,
      this.velAttr,
      this.wallTargetAttr,
      this.wallPrevAttr,
      this.wallNormAttr,
      this.kinRawAttr,
      this.kinOffAttr,
      this.kinCageAttr,
      this.kinCagePrevAttr,
      this.unposedSkinAttr,
      this.unposedWallAttr,
      this.unposedWallNormAttr,
      this.tetInvAttr,
      this.tetMatAttr,
      this.fibreMaterialAttr,
      this.nodeInvMassAttr,
      this.nodeSlipAttr,
      this.adjRestLenAttr,
      this.trunkFieldAttr,
      this.patchesAttr,
      this.skinBindingsAttr,
      this.snapshotAttr,
      this.kinSkinAttr,
      this.dispAAttr,
      this.dispBAttr,
      this.nippleStencilAttr,
      this.nippleRefAttr,
      this.nippleStateAttr,
      this.nippleXform,
      this.activeAttr,
    ];

    // --- Storage node handles ---
    const frameRO = storage(this.frameAttr, "vec4").toReadOnly();
    const bIdxRO = storage(topology.boneIndex, "uvec4").toReadOnly();
    const bWtRO = storage(topology.boneWeight, "vec4").toReadOnly();
    const tplRestRO = storage(topology.templateRest, "vec4").toReadOnly();
    const tplNormRO = storage(topology.templateNorm, "vec4").toReadOnly();
    const closedRO = storage(topology.closedDelta, "vec4").toReadOnly();
    const cageBIdxRO = storage(topology.cageBoneIndex, "uvec4").toReadOnly();
    const cageBWtRO = storage(topology.cageBoneWeight, "vec4").toReadOnly();
    const cageTplRestRO = storage(topology.cageTplRest, "vec4").toReadOnly();
    const cageTplNormRO = storage(topology.cageTplNorm, "vec4").toReadOnly();
    const cageVertRO = storage(topology.cageNodeVert, "uint").toReadOnly();
    const contactTagRO = storage(topology.contactTag, "uint").toReadOnly();
    const tetNodesRO = storage(topology.tetNodes, "uvec4").toReadOnly();
    const colTrisRO = storage(topology.colTris, "uvec4").toReadOnly();
    const vTetOffRO = storage(topology.vTetOffset, "uint").toReadOnly();
    const vTetIdxRO = storage(topology.vTetIndex, "uint").toReadOnly();
    const activeAtomic = storage(this.activeAttr, "uint").toAtomic();
    const fibreNodesRO = storage(topology.fibreNodes, "uvec2").toReadOnly();
    const softCornerRO = storage(topology.softCorner, "uvec4").toReadOnly();
    const softBaryRO = storage(topology.softBary, "vec4").toReadOnly();
    const adjOffRO = storage(topology.adjOffset, "uint").toReadOnly();
    const adjIdxRO = storage(topology.adjIndex, "uint").toReadOnly();
    const adjWtRO = storage(topology.adjWeight, "float").toReadOnly();

    const unposedSkinRO = storage(this.unposedSkinAttr, "vec4").toReadOnly();
    const unposedWallRO = storage(this.unposedWallAttr, "vec4").toReadOnly();
    const unposedWallNormRO = storage(this.unposedWallNormAttr, "vec4").toReadOnly();
    const tetInvRO = storage(this.tetInvAttr, "vec4").toReadOnly();
    const tetMatRO = storage(this.tetMatAttr, "vec4").toReadOnly();
    const fibreRO = storage(this.fibreMaterialAttr, "vec2").toReadOnly();
    const invMassRO = storage(this.nodeInvMassAttr, "float").toReadOnly();
    const slipRO = storage(this.nodeSlipAttr, "vec4").toReadOnly();
    const adjRestLenRO = storage(this.adjRestLenAttr, "float").toReadOnly();
    const patchesRO = storage(this.patchesAttr, "vec4").toReadOnly();
    const skinBindingsRO = storage(this.skinBindingsAttr, "vec4").toReadOnly();
    const snapshotRO = storage(this.snapshotAttr, "vec4").toReadOnly();
    const snapshotRW = storage(this.snapshotAttr, "vec4");
    const planeRO = storage(this.trunkFieldAttr, "vec4").toReadOnly();
    const nippleStencilRO = storage(this.nippleStencilAttr, "vec4").toReadOnly();
    const nippleRefRO = storage(this.nippleRefAttr, "vec4").toReadOnly();

    const posRW = storage(this.posAttr, "vec4");
    const posRO = storage(this.posAttr, "vec4").toReadOnly();
    const posPrevRW = storage(this.posPrevAttr, "vec4");
    const posPrevRO = storage(this.posPrevAttr, "vec4").toReadOnly();
    const velRW = storage(this.velAttr, "vec4");
    const wallTargetRW = storage(this.wallTargetAttr, "vec4");
    const wallTargetRO = storage(this.wallTargetAttr, "vec4").toReadOnly();
    const wallPrevRW = storage(this.wallPrevAttr, "vec4");
    const wallPrevRO = storage(this.wallPrevAttr, "vec4").toReadOnly();
    const wallNormRW = storage(this.wallNormAttr, "vec4");
    const wallNormRO = storage(this.wallNormAttr, "vec4").toReadOnly();
    const kinRawRW = storage(this.kinRawAttr, "vec4");
    const kinRawRO = storage(this.kinRawAttr, "vec4").toReadOnly();
    const kinOffRW = storage(this.kinOffAttr, "vec4");
    const kinOffRO = storage(this.kinOffAttr, "vec4").toReadOnly();
    const kinCageRW = storage(this.kinCageAttr, "vec4");
    const kinCageRO = storage(this.kinCageAttr, "vec4").toReadOnly();
    const kinCagePrevRW = storage(this.kinCagePrevAttr, "vec4");
    const kinCagePrevRO = storage(this.kinCagePrevAttr, "vec4").toReadOnly();
    const kinSkinRW = storage(this.kinSkinAttr, "vec4");
    const kinSkinRO = storage(this.kinSkinAttr, "vec4").toReadOnly();
    const dispARW = storage(this.dispAAttr, "vec4");
    const dispARO = storage(this.dispAAttr, "vec4").toReadOnly();
    const dispBRW = storage(this.dispBAttr, "vec4");
    const dispBRO = storage(this.dispBAttr, "vec4").toReadOnly();
    const targetSkinRW = storage(targetSkin, "vec4");
    const targetSkinRO = storage(targetSkin, "vec4").toReadOnly();
    const targetStrainRW = storage(targetStrain, "vec4");
    const targetStrainDirRW = storage(targetStrainDir, "vec4");
    const nippleStateRW = storage(this.nippleStateAttr, "vec4");
    const nippleXformRW = storage(this.nippleXform, "vec4");

    const baseU = uint(baseNodes);
    const base2U = uint(2 * baseNodes);

    // 1. Copy previous frame's unfolded `wallTarget` and 3-layer `kinCage` history (4 buffers).
    const copyPrevPass = Fn(() => {
      const i = instanceIndex;
      wallPrevRW.element(i).assign(wallTargetRO.element(i));
      const i1 = i.add(baseU);
      const i2 = i.add(base2U);
      kinCagePrevRW.element(i).assign(kinCageRO.element(i));
      kinCagePrevRW.element(i1).assign(kinCageRO.element(i1));
      kinCagePrevRW.element(i2).assign(kinCageRO.element(i2));
      return undefined;
    })().compute(baseNodes, DYN_WG) as unknown as THREE.ComputeNode;

    // 2. Full skin hybrid DQS-LBS + 88-joint swing-twist + anatomical correctives + eyelid blink (8 buffers exact).
    const skinBasePass = Fn(() => {
      const v = instanceIndex;
      const r = tplRestRO.element(v).xyz.toVar();
      const n = tplNormRO.element(v).xyz;
      const corr = tslCorrectiveOffset(r, n, frameRO, false);
      const source = unposedSkinRO.element(v).toVar();
      const lid = closedRO.element(v).toVar();
      const baseP = source.xyz.add(corr).toVar();
      If(source.w.greaterThan(0), () => {
        const { pose, axis } = lidPose(eyes, r.x);
        const arc = unposedSkinRO.element(uint(source.w).add(uint(2 * skinCount))).toVar();
        const correction = unposedSkinRO.element(v.add(uint(skinCount))).w;
        const delta = lid.xyz.add(vec3(0, correction, 0));
        baseP.addAssign(lid.xyz.mul(LIDS).add(lidOffset(delta, arc, pose, axis)));
      });
      If(lid.w.greaterThan(0), () => {
        baseP.addAssign(facialOffset(closedRO, uint(lid.w), drive));
      });
      const { pos, qr } = tslSkinHybrid(
        baseP,
        bIdxRO.element(v),
        bWtRO.element(v),
        frameRO,
        r,
        rig.female,
      );
      kinSkinRW.element(v).assign(vec4(pos, 0));
      If(clothed.greaterThan(0), () => {
        const i = v.add(uint(skinCount));
        kinSkinRW.element(i).assign(vec4(tslQuatRotate(qr, unposedSkinRO.element(i).xyz), 0));
      });
      return undefined;
    })().compute(skinCount, DYN_WG) as unknown as THREE.ComputeNode;

    // 2b. Pack the wall, midpoint and skin of each kinematic column (8 buffers).
    const extractKinCagePass = Fn(() => {
      const i = instanceIndex;
      const wt = wallTargetRO.element(i).xyz.toVar();
      const axis = wallNormRW.element(i).toVar();
      const wn = axis.xyz.toVar();
      const st = kinSkinRO.element(cageVertRO.element(i)).xyz.toVar();
      const bind = unposedWallNormRO.element(i.add(uint(nodeCount))).toVar();
      If(bind.w.greaterThan(0), () => {
        const outer = unposedWallNormRO.element(i.add(uint(nodeCount + baseNodes))).toVar();
        const delta = tslMulMat4Point(frameRO, OFF_STAND_TO_SPINE3, bind.xyz).sub(wt).toVar();
        const r2 = dot(delta, delta)
          .div(FOLD_TRAVEL ** 2)
          .toVar();
        const w = bind.w.div(sqrt(sqrt(r2.mul(r2).add(1)))).toVar();
        wt.addAssign(delta.mul(w));
        st.assign(mix(st, tslMulMat4Point(frameRO, OFF_STAND_TO_SPINE3, outer.xyz), w));
        const edge = st.sub(wt).toVar();
        If(edge.length().greaterThan(1e-8), () => {
          wn.assign(normalize(edge));
          wallNormRW.element(i).assign(vec4(wn, axis.w));
        });
      });
      const gap = dot(st.sub(wt), wn).toVar();
      If(gap.lessThan(0.004), () => {
        st.addAssign(wn.mul(float(0.004).sub(gap)));
      });
      If(st.y.lessThan(0), () => {
        const fascia = slipRO.element(i.add(uint(3 * baseNodes))).zw.toVar();
        const shift = max(st.y.negate().mul(fascia.x), mix(wt.y, st.y, fascia.y).negate()).toVar();
        wt.y.addAssign(shift);
        st.y.addAssign(shift);
      });
      kinRawRW.element(i).assign(vec4(wt, 0));
      kinRawRW.element(i.add(baseU)).assign(vec4(wt.add(st).mul(0.5), 0));
      kinRawRW.element(i.add(base2U)).assign(vec4(st, 0));
      return undefined;
    })().compute(baseNodes, DYN_WG) as unknown as THREE.ComputeNode;

    // 2b1. Initialize `kinCage` directly from `kinRaw` on rebase/init/reset (2 buffers).
    const initKinFromRawPass = Fn(() => {
      const v = instanceIndex;
      kinCageRW.element(v).assign(kinRawRO.element(v));
      return undefined;
    })().compute(nodeCount, DYN_WG) as unknown as THREE.ComputeNode;

    // 2b2. Warm-start `kinCage` from `kinRaw + decayed kinOff` on continuous frames (4 buffers).
    const warmStartKinPass = Fn(() => {
      const v = instanceIndex;
      const decay = frameRO.element(OFF_FIELD1).w;
      kinCageRW
        .element(v)
        .assign(vec4(kinRawRO.element(v).xyz.add(kinOffRO.element(v).xyz.mul(decay)), 0));
      return undefined;
    })().compute(nodeCount, DYN_WG) as unknown as THREE.ComputeNode;

    // 2b3+2c. Record the final unfolded offset across all 3 layers and sync Layer 0 back into
    // `wallTarget` in one fused pass over columns (4 buffers, saves 1 dispatch + barrier/frame).
    const recordKinAndSyncWallPass = Fn(() => {
      const i = instanceIndex;
      const i1 = i.add(baseU);
      const i2 = i.add(base2U);
      const p0 = kinCageRO.element(i).xyz.toVar();
      wallTargetRW.element(i).assign(vec4(p0, 0));
      kinOffRW.element(i).assign(vec4(p0.sub(kinRawRO.element(i).xyz), 0));
      kinOffRW.element(i1).assign(vec4(kinCageRO.element(i1).xyz.sub(kinRawRO.element(i1).xyz), 0));
      kinOffRW.element(i2).assign(vec4(kinCageRO.element(i2).xyz.sub(kinRawRO.element(i2).xyz), 0));
      return undefined;
    })().compute(baseNodes, DYN_WG) as unknown as THREE.ComputeNode;

    // 2b4+2b5. Bound continuous-frame kinematic offset rate (`<= 0.18 * dtFrame`) and preserve
    // >= 1.8 mm column layer separation in one fused pass over columns (5 buffers).
    const boundAndClampKinPass = Fn(() => {
      const i = instanceIndex;
      const maxDelta = frameRO.element(OFF_FIELD1).z.toVar();
      const wn = wallNormRO.element(i).xyz.toVar();
      const i1 = i.add(baseU);
      const i2 = i.add(base2U);
      const boundLayer = (v: N) => {
        const rawP = kinRawRO.element(v).xyz;
        const oldOff = kinOffRO.element(v).xyz.toVar();
        const delta = kinCageRW.element(v).xyz.sub(rawP).sub(oldOff).toVar();
        const dl2 = dot(delta, delta).toVar();
        If(dl2.greaterThan(maxDelta.mul(maxDelta)), () => {
          delta.mulAssign(maxDelta.div(sqrt(dl2)));
        });
        return rawP.add(oldOff).add(delta).toVar();
      };
      const p0 = boundLayer(i);
      const p1 = boundLayer(i1);
      const p2 = boundLayer(i2);
      const d2 = dot(p2.sub(p0), wn).toVar();
      If(d2.lessThan(0.0036), () => {
        p2.addAssign(wn.mul(float(0.0036).sub(d2)));
        d2.assign(0.0036);
      });
      const d1 = dot(p1.sub(p0), wn).toVar();
      const lo = float(0.0018);
      const hi = max(lo, d2.sub(0.0018)).toVar();
      If(d1.lessThan(lo), () => {
        p1.addAssign(wn.mul(lo.sub(d1)));
      }).Else(() => {
        If(d1.greaterThan(hi), () => {
          p1.addAssign(wn.mul(hi.sub(d1)));
        });
      });
      kinCageRW.element(i).assign(vec4(p0, 0));
      kinCageRW.element(i1).assign(vec4(p1, 0));
      kinCageRW.element(i2).assign(vec4(p2, 0));
      return undefined;
    })().compute(baseNodes, DYN_WG) as unknown as THREE.ComputeNode;

    // 3a. Inner muscle-wall kinematic anchor update + cache `qr` in `wallNormRW` (8 buffers exact).
    const wallKinPosPass = Fn(() => {
      const i = instanceIndex;
      const r = cageTplRestRO.element(i).xyz.toVar();
      const n = cageTplNormRO.element(i).xyz;
      const corr = tslCorrectiveOffset(r, n, frameRO, true);
      const wallP = unposedWallRO.element(i).xyz.add(corr);
      const { pos, qr } = tslSkinHybrid(
        wallP,
        cageBIdxRO.element(i),
        cageBWtRO.element(i),
        frameRO,
        r,
        rig.female,
      );
      wallTargetRW.element(i).assign(vec4(pos, 0));
      wallNormRW.element(i).assign(qr);
      return undefined;
    })().compute(baseNodes, DYN_WG) as unknown as THREE.ComputeNode;

    // Rebase and live contact share the same fitted load in the moving
    // wall frame. Never use a previous dent as the next stroke's rest shape.
    const makeWallKinNormPass = (mode: "live" | "rebase" | "contact") =>
      Fn(() => {
        const i = instanceIndex;
        const qr = wallNormRW.element(i).toVar();
        const isBorder = slipRO.element(i).z;
        if (mode !== "live") {
          const up = vec3(
            unposedWallNormRO.element(i).w,
            unposedWallNormRO.element(i.add(baseU)).w,
            unposedWallNormRO.element(i.add(base2U)).w,
          );
          const share = tslQuatRotate(qr, up).y.clamp(0, 1).toVar();
          const load = (j: N) => tslQuatRotate(qr, unposedWallNormRO.element(j).xyz).mul(share);
          if (mode === "contact") this.pressure.preload(i, load(i.add(base2U)));
          else {
            // The rebase discards velocity, so reuse it for both layers.
            for (const j of [i.add(baseU), i.add(base2U)])
              velRW.element(j).assign(vec4(load(j), 0));
          }
        }
        wallNormRW
          .element(i)
          .assign(vec4(normalize(tslQuatRotate(qr, unposedWallNormRO.element(i).xyz)), isBorder));
        return undefined;
      })().compute(baseNodes, DYN_WG) as unknown as THREE.ComputeNode;
    const wallKinNormPass = makeWallKinNormPass("live");

    // Rebase from the unfolded pose plus the rotated standing displacement.
    const rebaseCagePass = Fn(() => {
      const i = instanceIndex;
      const i1 = i.add(baseU);
      const i2 = i.add(base2U);
      // Zero substep time tells the layer pass this is a rebase.
      const p0 = vec4(kinCageRO.element(i).xyz, 0);
      const p1 = kinCageRO.element(i1).add(velRW.element(i1)).toVar();
      const p2 = kinCageRO.element(i2).add(velRW.element(i2)).toVar();
      const lift = max(0, p2.y.negate()).toVar();
      p1.y.addAssign(lift.mul(0.5));
      p2.y.addAssign(lift);
      posRW.element(i).assign(p0);
      posRW.element(i1).assign(p1);
      posRW.element(i2).assign(p2);
      posPrevRW.element(i).assign(p0);
      posPrevRW.element(i1).assign(p1);
      posPrevRW.element(i2).assign(p2);
      velRW.element(i).assign(vec4(0));
      velRW.element(i1).assign(vec4(0));
      velRW.element(i2).assign(vec4(0));
      If(i.equal(uint(0)), () => {
        posRW.element(nodeCount).y.assign(float(0));
      });
      return undefined;
    })().compute(baseNodes, DYN_WG) as unknown as THREE.ComputeNode;

    // Live substep interpolation fraction `(stepIdx + 1) / substeps` read from GPU state,
    // collapsing 66 per-alpha compute pipelines into 3 reusable passes.
    const currentAlpha = () =>
      min(float(1), posRW.element(nodeCount).y.add(1).mul(frameRO.element(OFF_SUBSTEP).x)).toVar();

    this.pressure = new Pressure(
      model,
      rig,
      posRW,
      posPrevRO,
      kinCageRO,
      kinCagePrevRO,
      dispBRW,
      currentAlpha,
      () => frameRO.element(OFF_TIME),
      () => frameRO.element(OFF_SUBSTEP).y,
    );

    // 4a. Predict the wall and both mobile layers and record posPrev (8 buffers).
    const predictPass = Fn(() => {
      const i = instanceIndex;
      const alphaU = currentAlpha();
      const tInfo = frameRO.element(OFF_TIME).toVar();
      const dt = tInfo.x;
      const invDtFrame = tInfo.w;
      const meta = slipRO.element(i).toVar();
      const slip = meta.x;
      const isBorder = meta.z.greaterThan(0.5);
      const wp = wallPrevRO.element(i).xyz;
      const wt = wallTargetRO.element(i).xyz;
      const wNow = mix(wp, wt, alphaU).toVar();

      // Layer 0 (inner muscle fascia wall): carry wall step + damped wall-relative velocity (zero double-counting).
      const p0 = posRW.element(i).xyz.toVar();
      posPrevRW.element(i).assign(vec4(p0, 0));
      If(isBorder.or(slip.lessThanEqual(0.02)), () => {
        posRW.element(i).assign(vec4(wNow, 0));
      }).Else(() => {
        const vk = wt.sub(wp).mul(invDtFrame).toVar();
        const vRel = velRW.element(i).xyz.sub(vk);
        posRW.element(i).assign(
          vec4(
            p0
              .add(vk.mul(dt))
              .add(vRel.mul(dt.mul(0.35)))
              .add(vec3(0, dt.mul(dt).mul(-GRAVITY * 0.25), 0)),
            0,
          ),
        );
      });

      // Layer 1 & Layer 2 (mid-fat & outer skin)
      const i1 = i.add(baseU);
      const i2 = i.add(base2U);
      const p1 = posRW.element(i1).xyz.toVar();
      const p2 = posRW.element(i2).xyz.toVar();
      posPrevRW.element(i1).assign(vec4(p1, 0));
      posPrevRW.element(i2).assign(vec4(p2, 0));
      If(meta.z.lessThanEqual(0.5), () => {
        const v1 = velRW.element(i1).xyz;
        const v2 = velRW.element(i2).toVar();
        const grav = vec3(0, dt.mul(dt).mul(-GRAVITY), 0);
        const mid = p1.add(v1.mul(dt)).add(grav).toVar();
        const skin = p2.add(v2.xyz.mul(dt)).add(grav).toVar();
        // Maxwell branch, identical to DynamicTissueCpu.relaxColumns.
        // Skin velocity.w holds the last relaxed gap. A rebase clears it.
        const params = slipRO.element(i1).toVar();
        const w1 = invMassRO.element(i1).toVar();
        const w2 = invMassRO.element(i2).toVar();
        const old = p2.sub(p1).length().toVar();
        const loss = params.x.mul(dt).add(1).toVar();
        const rest = old.add(v2.w.greaterThan(0).select(v2.w, old).sub(old).div(loss)).toVar();
        const edge = skin.sub(mid).toVar();
        const len = max(1e-8, edge.length()).toVar();
        const denom = tInfo.y.mul(loss).add(params.w.mul(w1.add(w2)));
        const impulse = edge.mul(params.w.mul(len.sub(rest)).div(len.mul(denom))).toVar();
        posRW.element(i1).assign(vec4(mid.add(impulse.mul(w1)), 0));
        posRW.element(i2).assign(vec4(skin.sub(impulse.mul(w2)), 0));
        velRW.element(i2).assign(vec4(v2.xyz, rest));
      });
      return undefined;
    })().compute(baseNodes, DYN_WG) as unknown as THREE.ComputeNode;

    const contactFrame = (t: N = posRW.element(0).w.toVar()) => ({
      element: (at: number | N) =>
        mix(
          frameRO.element(uint(at).add(uint(OFF_PREV_CONTACT - OFF_SPINE3_TO_STAND))),
          frameRO.element(at),
          t,
        ),
    });

    // Same symmetric split as DynamicTissueCpu. Reuse the two passes on
    // either side of the elastic solve, keeping each within eight bindings.
    const halfTether = (i: N, alpha: N, damp: boolean) => {
      const up = contactFrame(alpha).element(OFF_STAND_TO_SPINE3 + 1).xyz;
      const support = slipRO.element(i.add(base2U)).x.toVar();
      If(support.greaterThan(0), () => {
        const invDt2 = frameRO.element(OFF_TIME).y;
        const scale = min(1, float(MOTION_HZ ** 2).div(invDt2));
        const share = sqrt(invDt2.div(support.mul(scale).add(invDt2)))
          .oneMinus()
          .toVar();
        for (const j of [i.add(baseU), i.add(base2U)]) {
          const point = posRW.element(j).xyz.toVar();
          const target = mix(kinCagePrevRO.element(j).xyz, kinCageRO.element(j).xyz, alpha);
          const step = dot(up, target.sub(point)).mul(share);
          posRW.element(j).assign(vec4(point.add(up.mul(step)), 0));
        }
      });
      const septum = slipRO.element(i.add(uint(3 * baseNodes))).xy.toVar();
      If(septum.y.greaterThan(0), () => {
        const j = i.add(base2U);
        const point = posRW.element(j).xyz.toVar();
        const root = mix(kinCagePrevRO.element(i).xyz, kinCageRO.element(i).xyz, alpha);
        const rise = max(0, slipRO.element(i).y);
        const delta = point.sub(root).sub(up.mul(rise)).toVar();
        const len = delta.length().toVar();
        If(len.greaterThan(septum.x), () => {
          const invDt2 = frameRO.element(OFF_TIME).y;
          const step = sqrt(invDt2.div(septum.y.add(invDt2)))
            .oneMinus()
            .mul(septum.x.div(len).oneMinus());
          posRW.element(j).assign(vec4(point.sub(delta.mul(step)), 0));
        });
      });
      const tether = slipRO.element(i.add(baseU)).y.toVar();
      If(tether.greaterThan(0), () => {
        const time = frameRO.element(OFF_TIME).toVar();
        const invDt2 = time.y;
        const w = sqrt(invDt2.div(tether.add(invDt2)))
          .oneMinus()
          .toVar();
        const drag = sqrt(tether.mul(invDt2));
        const loss = drag.div(invDt2.add(tether).add(drag));
        for (const j of [i.add(baseU), i.add(base2U)]) {
          const point = posRW.element(j).xyz.toVar();
          const start = kinCagePrevRO.element(j).xyz.toVar();
          const end = kinCageRO.element(j).xyz.toVar();
          const elastic = mix(point, mix(start, end, alpha), w);
          if (damp) {
            const carried = posPrevRO.element(j).xyz.add(end.sub(start).mul(time.x.mul(time.w)));
            posRW.element(j).assign(vec4(mix(elastic, carried, loss), 0));
          } else posRW.element(j).assign(vec4(elastic, 0));
        }
      });
    };

    // 4b. Interpolate unfolded border targets and apply half the attachment response.
    const pinBorderPass = Fn(() => {
      const i = instanceIndex;
      const alphaU = currentAlpha();
      If(slipRO.element(i).z.greaterThan(0.5), () => {
        const i1 = i.add(baseU);
        const i2 = i.add(base2U);
        posRW
          .element(i1)
          .assign(vec4(mix(kinCagePrevRO.element(i1).xyz, kinCageRO.element(i1).xyz, alphaU), 0));
        posRW
          .element(i2)
          .assign(vec4(mix(kinCagePrevRO.element(i2).xyz, kinCageRO.element(i2).xyz, alphaU), 0));
      }).Else(() => halfTether(i, alphaU, false));
      return undefined;
    })().compute(baseNodes, DYN_WG) as unknown as THREE.ComputeNode;

    // 4c. Triangle-column fused Stable Neo-Hookean XPBD tetrahedral solve (6 buffers).
    // Solves all 6 tets across LAYERS=2 in two phased scalar-register halves (p0..p5 then p3..p8;
    // zero thread-local arrays) with stride-1 coalesced tetMat/tetInv reads.
    const COL_PHASE0: readonly (readonly [number, number, number, number])[] = [
      [0, 1, 2, 5],
      [0, 4, 1, 5],
      [0, 3, 4, 5],
    ];
    const COL_PHASE1: readonly (readonly [number, number, number, number])[] = [
      [3, 4, 5, 8],
      [3, 7, 4, 8],
      [3, 6, 7, 8],
    ];
    const solveColumn = (col: N, tetBase: N, stride: N, localIdx: N) => {
      const tri = colTrisRO.element(col).toVar();
      const v0 = tri.x;
      const v1 = tri.y;
      const v2 = tri.z;
      const isEven = tri.w.notEqual(uint(0));
      const g0 = v0,
        g1 = v1,
        g2 = v2;
      const g3 = v0.add(baseU).toVar(),
        g4 = v1.add(baseU).toVar(),
        g5 = v2.add(baseU).toVar();
      const g6 = v0.add(base2U).toVar(),
        g7 = v1.add(base2U).toVar(),
        g8 = v2.add(base2U).toVar();
      const w0 = invMassRO.element(g0).toVar();
      const w1 = invMassRO.element(g1).toVar();
      const w2 = invMassRO.element(g2).toVar();
      const w3 = invMassRO.element(g3).toVar();
      const w4 = invMassRO.element(g4).toVar();
      const w5 = invMassRO.element(g5).toVar();
      const w6 = invMassRO.element(g6).toVar();
      const w7 = invMassRO.element(g7).toVar();
      const w8 = invMassRO.element(g8).toVar();
      const anyW = w0.add(w1).add(w2).add(w3).add(w4).add(w5).add(w6).add(w7).add(w8);
      If(anyW.greaterThan(0), () => {
        const time = frameRO.element(OFF_TIME).toVar();
        const invDt2 = time.y;
        const compression = time.z;
        const ws = [w0, w1, w2, w3, w4, w5, w6, w7, w8] as const;

        const solveSlot = (
          slot: number,
          ia: number,
          eb: number,
          ec: number,
          id: number,
          ps: readonly (N | null)[],
        ) => {
          const e = tetBase
            .add(stride.mul(uint(slot)))
            .add(localIdx)
            .toVar();
          const mat = tetMatRO.element(e).toVar();
          const vol = mat.x;
          If(vol.greaterThan(0), () => {
            const wa = ws[ia]!;
            const wEb = ws[eb]!;
            const wEc = ws[ec]!;
            const wd = ws[id]!;
            const wb = isEven.select(wEb, wEc).toVar();
            const wc = isEven.select(wEc, wEb).toVar();
            If(wa.add(wb).add(wc).add(wd).greaterThan(0), () => {
              const e3 = e.mul(uint(3));
              const first = tetInvRO.element(e3).toVar();
              const second = tetInvRO.element(e3.add(uint(1))).toVar();
              const r0 = first.xyz;
              const r1 = second.xyz;
              const r2 = tetInvRO.element(e3.add(uint(2))).xyz.toVar();

              const pA = ps[ia]!;
              const pEb = ps[eb]!;
              const pEc = ps[ec]!;
              const pD = ps[id]!;
              const pa = pA.toVar();
              const pb = isEven.select(pEb, pEc).toVar();
              const pc = isEven.select(pEc, pEb).toVar();
              const pd = pD.toVar();

              const u = pb.sub(pa).toVar();
              const v = pc.sub(pa).toVar();
              const w = pd.sub(pa).toVar();
              const f0 = u.mul(r0.x).add(v.mul(r1.x)).add(w.mul(r2.x)).toVar();
              const f1 = u.mul(r0.y).add(v.mul(r1.y)).add(w.mul(r2.y)).toVar();
              const f2 = u.mul(r0.z).add(v.mul(r1.z)).add(w.mul(r2.z)).toVar();
              // Coupled distortional / volume solve, matching DynamicTissueCpu.
              const frob2 = dot(f0, f0).add(dot(f1, f1)).add(dot(f2, f2)).toVar();
              const grad = (row: N) => f0.mul(row.x).add(f1.mul(row.y)).add(f2.mul(row.z)).toVar();
              const gr1 = grad(r0),
                gr2 = grad(r1),
                gr3 = grad(r2);
              const gr0 = gr1.add(gr2).add(gr3).negate().toVar();
              const invDet = second.w;
              const h1 = cross(v, w).mul(invDet).toVar();
              const h2 = cross(w, u).mul(invDet).toVar();
              const h3 = cross(u, v).mul(invDet).toVar();
              const h0 = h1.add(h2).add(h3).negate().toVar();
              const J = dot(u, h1).toVar();
              const mobile = smoothstep(0.08, 0.55, J).toVar();
              const loss = max(0, float(COMPRESSION_START).sub(J)).toVar();
              const hardening = compression
                .mul(loss)
                .mul(loss)
                .div(max(0.5, mat.w.sub(J)))
                .add(1)
                .toVar();
              const alphaH = invDt2.div(mat.z.mul(vol).mul(hardening)).toVar();
              const alphaD = invDt2.div(mat.y.mul(vol));
              const sum = (a: N, b: N, c: N, d: N) =>
                wa.mul(a).add(wb.mul(b)).add(wc.mul(c)).add(wd.mul(d)).toVar();
              const hh = sum(dot(h0, h0), dot(h1, h1), dot(h2, h2), dot(h3, h3));
              const gh = sum(dot(gr0, h0), dot(gr1, h1), dot(gr2, h2), dot(gr3, h3));
              const ratio = gh.div(hh.add(alphaH)).toVar();
              const drive = mat.w.sub(J).div(hh.add(alphaH)).toVar();
              // Same per-cell shear limit as the CPU. The first inverse
              // row's spare component holds the squared frequency bound.
              const relax = invDt2.div(max(invDt2, first.w)).toVar();
              const pressure = drive
                .sub(relax.oneMinus().mul(mat.w.sub(1)).div(hh.add(alphaH)))
                .toVar();
              const rA = gr0.sub(h0.mul(ratio)).toVar();
              const rB = gr1.sub(h1.mul(ratio)).toVar();
              const rC = gr2.sub(h2.mul(ratio)).toVar();
              const rD = gr3.sub(h3.mul(ratio)).toVar();
              const rr = sum(dot(rA, rA), dot(rB, rB), dot(rC, rC), dot(rD, rD));
              const scale = frob2
                .add(gh.mul(drive))
                .negate()
                .mul(relax)
                .mul(mobile)
                .div(
                  alphaD
                    .mul(frob2)
                    .add(rr.add(ratio.mul(ratio).mul(alphaH)).mul(mobile))
                    .add(1e-18),
                )
                .toVar();
              const step = (weight: N, h: N, r: N) =>
                h.mul(pressure).add(r.mul(scale)).mul(weight).toVar();
              const da = step(wa, h0, rA),
                db = step(wb, h1, rB);
              const dc = step(wc, h2, rC),
                dd = step(wd, h3, rD);
              const maxStep2 = max(
                max(dot(da, da), dot(db, db)),
                max(dot(dc, dc), dot(dd, dd)),
              ).toVar();
              const limit = float(1).toVar();
              If(maxStep2.greaterThan(MAX_ELASTIC_STEP * MAX_ELASTIC_STEP), () => {
                limit.assign(float(MAX_ELASTIC_STEP).div(sqrt(maxStep2)));
              });
              If(wa.greaterThan(0), () => {
                pA.assign(pa.add(da.mul(limit)));
              });
              const dEb = isEven.select(db, dc);
              const dEc = isEven.select(dc, db);
              If(wEb.greaterThan(0), () => {
                pEb.addAssign(dEb.mul(limit));
              });
              If(wEc.greaterThan(0), () => {
                pEc.addAssign(dEc.mul(limit));
              });
              If(wd.greaterThan(0), () => {
                pD.assign(pd.add(dd.mul(limit)));
              });
            });
          });
        };

        // Phase 0: Layer 0..1 (tets 0..2), only 6 vec3 registers live.
        const p0 = posRW.element(g0).xyz.toVar();
        const p1 = posRW.element(g1).xyz.toVar();
        const p2 = posRW.element(g2).xyz.toVar();
        const p3 = posRW.element(g3).xyz.toVar();
        const p4 = posRW.element(g4).xyz.toVar();
        const p5 = posRW.element(g5).xyz.toVar();
        const ps0 = [p0, p1, p2, p3, p4, p5, null, null, null] as const;
        for (let s = 0; s < 3; s++) {
          const [ia, eb, ec, id] = COL_PHASE0[s]!;
          solveSlot(s, ia, eb, ec, id, ps0);
        }
        If(w0.greaterThan(0), () => {
          posRW.element(g0).assign(vec4(p0, 0));
        });
        If(w1.greaterThan(0), () => {
          posRW.element(g1).assign(vec4(p1, 0));
        });
        If(w2.greaterThan(0), () => {
          posRW.element(g2).assign(vec4(p2, 0));
        });

        // Phase 1: Layer 1..2 (tets 3..5), p0..p2 dead -> still only 6 vec3 registers live.
        const p6 = posRW.element(g6).xyz.toVar();
        const p7 = posRW.element(g7).xyz.toVar();
        const p8 = posRW.element(g8).xyz.toVar();
        const ps1 = [null, null, null, p3, p4, p5, p6, p7, p8] as const;
        for (let s = 0; s < 3; s++) {
          const [ia, eb, ec, id] = COL_PHASE1[s]!;
          solveSlot(s + 3, ia, eb, ec, id, ps1);
        }
        If(w3.greaterThan(0), () => {
          posRW.element(g3).assign(vec4(p3, 0));
        });
        If(w4.greaterThan(0), () => {
          posRW.element(g4).assign(vec4(p4, 0));
        });
        If(w5.greaterThan(0), () => {
          posRW.element(g5).assign(vec4(p5, 0));
        });
        If(w6.greaterThan(0), () => {
          posRW.element(g6).assign(vec4(p6, 0));
        });
        If(w7.greaterThan(0), () => {
          posRW.element(g7).assign(vec4(p7, 0));
        });
        If(w8.greaterThan(0), () => {
          posRW.element(g8).assign(vec4(p8, 0));
        });
      });
    };

    const makeColBatchPass = (offset: number, count: number) => {
      const offU = uniform(offset, "uint");
      const tetBaseU = uniform(6 * offset, "uint");
      const cntU = uniform(count, "uint");
      return Fn(() => {
        solveColumn(offU.add(instanceIndex), tetBaseU, cntU, instanceIndex);
        return undefined;
      })().compute(count, COL_WG) as unknown as THREE.ComputeNode;
    };

    const makeFusedColTailPass = (batches: readonly { offset: number; count: number }[]) => {
      const WG = 64;
      const offs = uniformArray(
        batches.map((b) => b.offset),
        "uint",
      );
      const cnts = uniformArray(
        batches.map((b) => b.count),
        "uint",
      );
      return Fn(() => {
        const lane = localId.x;
        Loop(
          { name: "b", start: uint(0), end: uint(batches.length), type: "uint", condition: "<" },
          ({ b }: { b: N }) => {
            const off = offs.element(b).toVar();
            const cnt = cnts.element(b).toVar();
            const tetBase = off.mul(uint(6)).toVar();
            const steps = cnt
              .add(uint(WG - 1))
              .div(uint(WG))
              .toVar();
            Loop(
              { name: "it", start: uint(0), end: steps, type: "uint", condition: "<" },
              ({ it }: { it: N }) => {
                const idx = it.mul(uint(WG)).add(lane).toVar();
                If(idx.lessThan(cnt), () => {
                  solveColumn(off.add(idx), tetBase, cnt, idx);
                });
              },
            );
            storageBarrier();
          },
        );
        return undefined;
      })().compute([1, 1, 1], [WG, 1, 1]) as unknown as THREE.ComputeNode;
    };

    // 4d. Active-set GPU vertex-colored star recovery (5-6 buffers for mark, 8 buffers exact for fused recovery).
    // Scans all 38,400 tets once to seed only vertices incident to distorted cells, then resolves all
    // sweeps and colors inside one single-workgroup pass with exact neighbor wakeups (zero-cost early skip
    // on quiet frames and 100% mathematical equivalence to full multi-sweep coloring).
    const makeMarkDistortedPass = (bufRO: N, liveMode: boolean, strictNoFlip: boolean) => {
      const settings = liveMode ? RECOVERY.live : RECOVERY.pose;
      const tauF = float(settings.tau);
      const jHiF = float(RECOVERY.pose.jHi);
      const inqOffU = uint(activeInqOff);
      const listOffU = uint(activeListOff);
      const baseOffStartU = uint(1 + 2 * numNodeColors);
      return Fn(() => {
        const e = instanceIndex;
        const vol = tetMatRO.element(e).x.toVar();
        If(vol.greaterThan(0), () => {
          const nodes = tetNodesRO.element(e).toVar();
          const pa = bufRO.element(nodes.x).xyz.toVar();
          const u = bufRO.element(nodes.y).xyz.sub(pa);
          const vv = bufRO.element(nodes.z).xyz.sub(pa);
          const w = bufRO.element(nodes.w).xyz.sub(pa);
          const det = dot(u, cross(vv, w)).toVar();
          const rest = vol.mul(6);
          const low = det.lessThan(rest.mul(tauF));
          const distorted = strictNoFlip ? low : low.or(det.greaterThan(rest.mul(jHiF)));
          If(distorted, () => {
            const enqueue = (uNode: N) => {
              const push = () => {
                const prev = atomicOr(activeAtomic.element(inqOffU.add(uNode)), uint(1));
                If(prev.equal(uint(0)), () => {
                  const c = vTetOffRO.element(uNode).shiftRight(uint(24)).toVar();
                  const slot = atomicAdd(activeAtomic.element(uint(1).add(c)), uint(1));
                  const base = atomicLoad(activeAtomic.element(baseOffStartU.add(c)));
                  atomicStore(activeAtomic.element(listOffU.add(base).add(slot)), uNode);
                  atomicAdd(activeAtomic.element(uint(0)), uint(1));
                });
              };
              if (liveMode) {
                If(
                  uNode
                    .greaterThanEqual(baseU)
                    .and(wallNormRO.element(uNode.mod(baseU)).w.lessThan(0.5)),
                  push,
                );
              } else push();
            };
            enqueue(nodes.x);
            enqueue(nodes.y);
            enqueue(nodes.z);
            enqueue(nodes.w);
          });
        });
        return undefined;
      })().compute(tetCount, DYN_WG) as unknown as THREE.ComputeNode;
    };

    const makeFusedStarRecoveryPass = (
      bufRW: N,
      liveMode: boolean,
      strictNoFlip: boolean,
      maxStep: number,
      sweeps: number,
    ) => {
      const WG = 256;
      const wgActive = workgroupArray("uint", 1);
      const settings = liveMode ? RECOVERY.live : RECOVERY.pose;
      const tauF = float(settings.tau);
      const jHiF = float(RECOVERY.pose.jHi);
      const wHiF = float(RECOVERY.pose.wHi);
      const minGapF = float(MIN_LAYER_GAP);
      const maxStepF = strictNoFlip && !liveMode ? frameRO.element(OFF_FIELD1).y : float(maxStep);
      const inqOffU = uint(activeInqOff);
      const listOffU = uint(activeListOff);
      const parityOffU = uint(1 + numNodeColors);
      const baseOffStartU = uint(1 + 2 * numNodeColors);
      const colorBases = uniformArray(
        nodeColorBatches.map((b) => b.offset),
        "uint",
      );
      const nodeCountU = uint(nodeCount);
      const mask24 = uint(0x00ffffff);

      const tetEdges = (e: N) => {
        const volume = tetMatRO.element(e).x.toVar();
        const nodes = tetNodesRO.element(e).toVar();
        const pa = bufRW.element(nodes.x).xyz.toVar();
        const u = bufRW.element(nodes.y).xyz.sub(pa).toVar();
        const vv = bufRW.element(nodes.z).xyz.sub(pa).toVar();
        const w = bufRW.element(nodes.w).xyz.sub(pa).toVar();
        return { volume, nodes, u, vv, w };
      };
      const evalTet = (e: N, vIdx: N) => {
        const { volume, nodes, u, vv, w } = tetEdges(e);
        const active = volume.greaterThan(0);
        const invDet = float(1)
          .div(max(1e-18, volume.mul(6)))
          .toVar();
        const b = cross(vv, w).mul(invDet).toVar();
        const c = cross(w, u).mul(invDet).toVar();
        const d = cross(u, vv).mul(invDet).toVar();
        const J0 = dot(u, b);
        const g = vIdx
          .equal(nodes.y)
          .select(
            b,
            vIdx.equal(nodes.z).select(c, vIdx.equal(nodes.w).select(d, b.add(c).add(d).negate())),
          );
        return { active, J0, g };
      };

      const enqueueNeighbor = (uNode: N) => {
        const push = () => {
          const prev = atomicOr(activeAtomic.element(inqOffU.add(uNode)), uint(1));
          If(prev.equal(uint(0)), () => {
            const c = vTetOffRO.element(uNode).shiftRight(uint(24)).toVar();
            const bank = atomicLoad(activeAtomic.element(parityOffU.add(c)));
            const slot = atomicAdd(activeAtomic.element(uint(1).add(c)), uint(1));
            const base = colorBases.element(c);
            atomicStore(
              activeAtomic.element(listOffU.add(bank.mul(nodeCountU)).add(base).add(slot)),
              uNode,
            );
            atomicAdd(activeAtomic.element(uint(0)), uint(1));
          });
        };
        if (liveMode) {
          If(
            uNode.greaterThanEqual(baseU).and(wallNormRO.element(uNode.mod(baseU)).w.lessThan(0.5)),
            push,
          );
        } else push();
      };

      return Fn(() => {
        const lane = localId.x;
        If(lane.equal(uint(0)), () => {
          wgActive.element(uint(0)).assign(atomicLoad(activeAtomic.element(uint(0))));
        });
        const everActive = workgroupUniformLoad(wgActive.element(uint(0))).toVar();
        If(everActive.greaterThan(uint(0)), () => {
          Loop(
            { name: "sw", start: uint(0), end: uint(sweeps), type: "uint", condition: "<" },
            ({ sw }: { sw: N }) => {
              If(lane.equal(uint(0)), () => {
                wgActive.element(uint(0)).assign(atomicLoad(activeAtomic.element(uint(0))));
              });
              const anyActive = workgroupUniformLoad(wgActive.element(uint(0)));
              If(anyActive.equal(uint(0)), () => {
                tsl.Break();
              });
              Loop(
                {
                  name: "colIdx",
                  start: uint(0),
                  end: uint(numNodeColors),
                  type: "uint",
                  condition: "<",
                },
                ({ colIdx }: { colIdx: N }) => {
                  // Single-lane header read + reset removes 256-lane atomic contention and avoids
                  // any global storageBarrier on empty colors.
                  If(lane.equal(uint(0)), () => {
                    const c = atomicLoad(activeAtomic.element(uint(1).add(colIdx))).toVar();
                    const b = atomicLoad(activeAtomic.element(parityOffU.add(colIdx))).toVar();
                    If(c.greaterThan(uint(0)), () => {
                      atomicStore(activeAtomic.element(parityOffU.add(colIdx)), uint(1).sub(b));
                      atomicStore(activeAtomic.element(uint(1).add(colIdx)), uint(0));
                      atomicSub(activeAtomic.element(uint(0)), c);
                    });
                    wgActive.element(uint(0)).assign(c.bitOr(b.shiftLeft(uint(31))));
                  });
                  const hdr = workgroupUniformLoad(wgActive.element(uint(0))).toVar();
                  const cnt = hdr.bitAnd(uint(0x7fffffff)).toVar();
                  If(cnt.greaterThan(uint(0)), () => {
                    // Order lane 0's storage atomic bank flip and count reset before other lanes enqueue.
                    storageBarrier();
                    const bank = hdr.shiftRight(uint(31));
                    const cBase = colorBases.element(colIdx);
                    const readOff = listOffU.add(bank.mul(nodeCountU)).add(cBase).toVar();
                    const steps = cnt
                      .add(uint(WG - 1))
                      .div(uint(WG))
                      .toVar();
                    Loop(
                      { name: "it", start: uint(0), end: steps, type: "uint", condition: "<" },
                      ({ it }: { it: N }) => {
                        const idx = it.mul(uint(WG)).add(lane).toVar();
                        If(idx.lessThan(cnt), () => {
                          const v = atomicLoad(activeAtomic.element(readOff.add(idx))).toVar();
                          atomicStore(activeAtomic.element(inqOffU.add(v)), uint(0));
                          const col = v.mod(baseU).toVar();
                          const layer = v.div(baseU).toVar();
                          const wn4 = wallNormRO.element(col).toVar();
                          const wn = wn4.xyz.toVar();
                          const s = vTetOffRO.element(v).bitAnd(mask24).toVar();
                          const en = vTetOffRO
                            .element(v.add(uint(1)))
                            .bitAnd(mask24)
                            .toVar();
                          const needsRecovery = float(0).toVar();
                          Loop(
                            { start: s, end: en, type: "uint", condition: "<" },
                            ({ i }: { i: N }) => {
                              If(needsRecovery.lessThan(0.5), () => {
                                const e = vTetIdxRO.element(i);
                                const { volume, u, vv, w } = tetEdges(e);
                                const det = dot(u, cross(vv, w)).toVar();
                                const rest = volume.mul(6);
                                const low = det.lessThan(rest.mul(tauF));
                                const distorted = strictNoFlip
                                  ? low
                                  : low.or(det.greaterThan(rest.mul(jHiF)));
                                If(volume.greaterThan(0).and(distorted), () => {
                                  needsRecovery.assign(1);
                                });
                              });
                            },
                          );

                          If(needsRecovery.greaterThan(0.5), () => {
                            const ox = bufRW.element(v).xyz.toVar();
                            const d = vec3(0).toVar();
                            const stepLimit = maxStepF.toVar();
                            const groundY = liveMode
                              ? layer
                                  .equal(uint(1))
                                  .select(
                                    clamp(bufRW.element(col).y.mul(0.5), 0, minGapF),
                                    float(0),
                                  )
                                  .toVar()
                              : float(0);

                            // Incident tets are invariant throughout vertex `v`'s local solve:
                            // cache `(g, J0)` once for 99.8% of nodes (deg <= STAR_CACHE), avoiding
                            // 10-14x repeated global memory gathers and cross products.
                            const deg = en.sub(s);
                            const useCache = deg.lessThanEqual(uint(STAR_CACHE)).toVar();
                            const cached = array("vec4", STAR_CACHE);
                            const cacheLen = uint(0).toVar();
                            If(useCache, () => {
                              Loop(
                                { start: s, end: en, type: "uint", condition: "<" },
                                ({ i }: { i: N }) => {
                                  const { active, J0, g } = evalTet(vTetIdxRO.element(i), v);
                                  If(active, () => {
                                    cached.element(cacheLen).assign(vec4(g, J0));
                                    cacheLen.addAssign(uint(1));
                                  });
                                },
                              );
                            });
                            const forEachTet = (body: (J0: N, g: N) => void) => {
                              If(useCache, () => {
                                Loop(
                                  { start: uint(0), end: cacheLen, type: "uint", condition: "<" },
                                  ({ i }: { i: N }) => {
                                    const row = cached.element(i).toVar();
                                    body(row.w, row.xyz);
                                  },
                                );
                              }).Else(() => {
                                Loop(
                                  { start: s, end: en, type: "uint", condition: "<" },
                                  ({ i }: { i: N }) => {
                                    const { active, J0, g } = evalTet(vTetIdxRO.element(i), v);
                                    If(active, () => {
                                      body(J0, g);
                                    });
                                  },
                                );
                              });
                            };

                            const clampD = (dVar: N) => {
                              const dl = dVar.length().toVar();
                              If(dl.greaterThan(stepLimit), () => {
                                dVar.mulAssign(stepLimit.div(dl));
                              });
                              const px = ox.add(dVar).toVar();
                              If(layer.equal(uint(0)), () => {
                                const g01 = dot(
                                  bufRW.element(col.add(baseU)).xyz.sub(px),
                                  wn,
                                ).toVar();
                                If(g01.lessThan(minGapF), () => {
                                  dVar.addAssign(wn.mul(g01.sub(minGapF)));
                                });
                              }).Else(() => {
                                If(layer.equal(uint(1)), () => {
                                  const p0 = bufRW.element(col).xyz.toVar();
                                  const d01 = dot(px.sub(p0), wn).toVar();
                                  const d02 = dot(bufRW.element(col.add(base2U)).xyz.sub(p0), wn);
                                  const hi = max(minGapF, d02.sub(minGapF)).toVar();
                                  If(d01.lessThan(minGapF), () => {
                                    dVar.addAssign(wn.mul(minGapF.sub(d01)));
                                  }).Else(() => {
                                    If(d01.greaterThan(hi), () => {
                                      dVar.addAssign(wn.mul(hi.sub(d01)));
                                    });
                                  });
                                }).Else(() => {
                                  const g12 = dot(
                                    px.sub(bufRW.element(col.add(baseU)).xyz),
                                    wn,
                                  ).toVar();
                                  If(g12.lessThan(minGapF), () => {
                                    dVar.addAssign(wn.mul(minGapF.sub(g12)));
                                  });
                                });
                              });
                              if (liveMode) dVar.y.assign(max(dVar.y, groundY.sub(ox.y)));
                            };

                            const site = strictNoFlip
                              ? undefined
                              : cageTplRestRO.element(col).toVar();
                            const support = site && rig.female ? site.w : float(0);
                            const kAnchorF = mix(
                              RECOVERY.pose.kAnchor,
                              RECOVERY.hip.kAnchor,
                              support,
                            );
                            const width = mix(RECOVERY.pose.h, RECOVERY.hip.h, support);
                            const shoulder = site?.y
                              .greaterThan(RECOVERY.shoulder.bottom)
                              .and(site.z.lessThan(RECOVERY.shoulder.front));
                            const widthSquared = (invG: N) => {
                              const h = shoulder
                                ? shoulder.select(min(width, tauF.mul(invG)), width)
                                : width;
                              return h.mul(h).toVar();
                            };
                            const evalE = (dVal: N): N => {
                              const E = dot(dVal, dVal).mul(kAnchorF.mul(0.5)).toVar();
                              forEachTet((J0, g) => {
                                const gL = g.length().toVar();
                                If(gL.greaterThan(1e-9), () => {
                                  const invG = float(1).div(gL).toVar();
                                  const h2F = widthSquared(invG);
                                  const Jc = J0.add(dot(g, dVal)).toVar();
                                  const sd = Jc.sub(tauF).mul(invG).toVar();
                                  const ov = Jc.sub(jHiF).mul(invG).toVar();
                                  E.addAssign(
                                    sqrt(sd.mul(sd).add(h2F))
                                      .sub(sd)
                                      .mul(0.5)
                                      .add(sqrt(ov.mul(ov).add(h2F)).add(ov).mul(wHiF.mul(0.5))),
                                  );
                                });
                              });
                              return E;
                            };

                            if (strictNoFlip) {
                              const regularization = liveMode
                                ? slipRO.element(col.add(base2U)).z.toVar()
                                : float(0);
                              const project = (first: boolean, reserve: boolean) => {
                                const target = reserve ? float(RECOVERY.live.reserve) : tauF;
                                forEachTet((J0, g) => {
                                  if (liveMode && first) {
                                    If(J0.lessThan(0), () => {
                                      stepLimit.assign(MAX_ELASTIC_STEP);
                                    });
                                  }
                                  const norm2 = dot(g, g).toVar();
                                  If(norm2.greaterThan(1e-18), () => {
                                    const gap = target.sub(J0).sub(dot(g, d)).toVar();
                                    const amount = max(0, gap)
                                      .div(reserve ? norm2 : norm2.add(regularization))
                                      .toVar();
                                    if (liveMode) {
                                      const y = ox.y.add(d.y).sub(groundY).toVar();
                                      If(y.add(amount.mul(g.y)).lessThan(0), () => {
                                        const tangent = vec3(g.x, 0, g.z).toVar();
                                        const denom = dot(tangent, tangent)
                                          .add(reserve ? 0 : regularization)
                                          .add(1e-10);
                                        d.addAssign(
                                          tangent.mul(max(0, gap.add(y.mul(g.y))).div(denom)),
                                        );
                                        d.y.assign(groundY.sub(ox.y));
                                      }).Else(() => {
                                        d.addAssign(g.mul(amount));
                                      });
                                    } else d.addAssign(g.mul(amount));
                                  });
                                });
                                clampD(d);
                              };
                              for (let pass = 0; pass < RECOVERY.live.passes - 1; pass++) {
                                project(pass === 0, false);
                              }
                              project(false, true);
                              if (liveMode) {
                                If(stepLimit.greaterThan(maxStepF), () => {
                                  for (let pass = 0; pass < RECOVERY.live.repairPasses; pass++)
                                    project(false, true);
                                });
                              }
                            } else {
                              const curE = evalE(d).toVar();
                              const keepGoing = float(1).toVar();
                              for (let it = 0; it < 3; it++) {
                                If(keepGoing.greaterThan(0.5), () => {
                                  const gSum = d.mul(kAnchorF).toVar();
                                  const h00 = kAnchorF.toVar();
                                  const h01 = float(0).toVar();
                                  const h02 = float(0).toVar();
                                  const h11 = kAnchorF.toVar();
                                  const h12 = float(0).toVar();
                                  const h22 = kAnchorF.toVar();
                                  forEachTet((J0, g) => {
                                    const gL = g.length().toVar();
                                    If(gL.greaterThan(1e-9), () => {
                                      const invG = float(1).div(gL).toVar();
                                      const h2F = widthSquared(invG);
                                      const uVec = g.mul(invG).toVar();
                                      const Jc = J0.add(dot(g, d)).toVar();
                                      const sd = Jc.sub(tauF).mul(invG).toVar();
                                      const rLo = sqrt(sd.mul(sd).add(h2F)).toVar();
                                      const ov = Jc.sub(jHiF).mul(invG).toVar();
                                      const rHi = sqrt(ov.mul(ov).add(h2F)).toVar();
                                      const fp = sd
                                        .div(rLo)
                                        .sub(1)
                                        .mul(0.5)
                                        .add(ov.div(rHi).add(1).mul(wHiF.mul(0.5)))
                                        .toVar();
                                      const fpp = h2F
                                        .mul(0.5)
                                        .mul(
                                          float(1)
                                            .div(rLo.mul(rLo).mul(rLo))
                                            .add(wHiF.div(rHi.mul(rHi).mul(rHi))),
                                        )
                                        .toVar();
                                      gSum.addAssign(uVec.mul(fp));
                                      h00.addAssign(fpp.mul(uVec.x).mul(uVec.x));
                                      h01.addAssign(fpp.mul(uVec.x).mul(uVec.y));
                                      h02.addAssign(fpp.mul(uVec.x).mul(uVec.z));
                                      h11.addAssign(fpp.mul(uVec.y).mul(uVec.y));
                                      h12.addAssign(fpp.mul(uVec.y).mul(uVec.z));
                                      h22.addAssign(fpp.mul(uVec.z).mul(uVec.z));
                                    });
                                  });
                                  const reg = h00.add(h11).add(h22).mul(0.02).add(1.0).toVar();
                                  const a00 = h00.add(reg).toVar();
                                  const a11 = h11.add(reg).toVar();
                                  const a22 = h22.add(reg).toVar();
                                  const c00 = a11.mul(a22).sub(h12.mul(h12)).toVar();
                                  const c01 = h01.mul(a22).sub(h12.mul(h02)).negate().toVar();
                                  const c02 = h01.mul(h12).sub(a11.mul(h02)).toVar();
                                  const c11 = a00.mul(a22).sub(h02.mul(h02)).toVar();
                                  const c12 = a00.mul(h12).sub(h01.mul(h02)).negate().toVar();
                                  const c22 = a00.mul(a11).sub(h01.mul(h01)).toVar();
                                  const det = a00
                                    .mul(c00)
                                    .add(h01.mul(c01))
                                    .add(h02.mul(c02))
                                    .toVar();
                                  If(det.greaterThan(1e-18), () => {
                                    const invD = float(-1).div(det);
                                    const stepV = vec3(
                                      c00.mul(gSum.x).add(c01.mul(gSum.y)).add(c02.mul(gSum.z)),
                                      c01.mul(gSum.x).add(c11.mul(gSum.y)).add(c12.mul(gSum.z)),
                                      c02.mul(gSum.x).add(c12.mul(gSum.y)).add(c22.mul(gSum.z)),
                                    )
                                      .mul(invD)
                                      .toVar();
                                    const baseD = d.toVar();
                                    const improved = float(0).toVar();
                                    for (const frac of [1.0, 0.5, 0.25]) {
                                      If(improved.lessThan(0.5), () => {
                                        const cand = baseD.add(stepV.mul(frac)).toVar();
                                        clampD(cand);
                                        const nE = evalE(cand).toVar();
                                        If(nE.lessThan(curE.sub(1e-9)), () => {
                                          d.assign(cand);
                                          curE.assign(nE);
                                          improved.assign(1);
                                        });
                                      });
                                    }
                                    If(improved.lessThan(0.5), () => {
                                      keepGoing.assign(0);
                                    });
                                  }).Else(() => {
                                    keepGoing.assign(0);
                                  });
                                });
                              }
                            }
                            const moved = float(0).toVar();
                            if (strictNoFlip) {
                              const fraction = float(1).toVar();
                              forEachTet((J0, g) => {
                                const change = dot(g, d).toVar();
                                const limit = min(
                                  J0.mul(0.95),
                                  max(J0.mul(0.5), J0.sub(RECOVERY.live.reserve)),
                                ).toVar();
                                If(J0.greaterThan(0).and(change.lessThan(limit.negate())), () => {
                                  fraction.assign(min(fraction, limit.negate().div(change)));
                                });
                              });
                              const ad = d.mul(fraction).toVar();
                              const ok = float(0).toVar();
                              for (const frac of [1.0, 0.5, 0.25]) {
                                If(ok.lessThan(0.5), () => {
                                  const cand = ad.mul(frac).toVar();
                                  clampD(cand);
                                  const next = ox.add(cand).toVar();
                                  const stored = next.sub(ox).toVar();
                                  const flipped = float(0).toVar();
                                  forEachTet((J0, g) => {
                                    If(
                                      flipped
                                        .lessThan(0.5)
                                        .and(J0.greaterThan(0))
                                        .and(J0.add(dot(g, stored)).lessThanEqual(0)),
                                      () => {
                                        flipped.assign(1);
                                      },
                                    );
                                  });
                                  If(flipped.lessThan(0.5), () => {
                                    bufRW.element(v).assign(vec4(next, 0));
                                    ok.assign(1);
                                    If(dot(stored, stored).greaterThan(1e-18), () => {
                                      moved.assign(1);
                                    });
                                  });
                                });
                              }
                            } else {
                              bufRW.element(v).assign(vec4(ox.add(d), 0));
                              If(dot(d, d).greaterThan(1e-18), () => {
                                moved.assign(1);
                              });
                            }
                            If(
                              moved
                                .greaterThan(0.5)
                                .and(
                                  sw
                                    .lessThan(uint(sweeps - 1))
                                    .or(colIdx.lessThan(uint(numNodeColors - 1))),
                                ),
                              () => {
                                Loop(
                                  { start: s, end: en, type: "uint", condition: "<" },
                                  ({ i }: { i: N }) => {
                                    const ns = tetNodesRO.element(vTetIdxRO.element(i)).toVar();
                                    enqueueNeighbor(ns.x);
                                    enqueueNeighbor(ns.y);
                                    enqueueNeighbor(ns.z);
                                    enqueueNeighbor(ns.w);
                                  },
                                );
                                enqueueNeighbor(col);
                                enqueueNeighbor(col.add(baseU));
                                enqueueNeighbor(col.add(base2U));
                              },
                            );
                          });
                        });
                      },
                    );
                    storageBarrier();
                  });
                },
              );
            },
          );
          // Clear any leftover queued entries from the final sweep and reset headers/parities to 0.
          If(lane.equal(uint(0)), () => {
            wgActive.element(uint(0)).assign(atomicLoad(activeAtomic.element(uint(0))));
          });
          const leftover = workgroupUniformLoad(wgActive.element(uint(0)));
          If(leftover.greaterThan(uint(0)), () => {
            Loop(
              {
                name: "colIdx",
                start: uint(0),
                end: uint(numNodeColors),
                type: "uint",
                condition: "<",
              },
              ({ colIdx }: { colIdx: N }) => {
                If(lane.equal(uint(0)), () => {
                  const c = atomicLoad(activeAtomic.element(uint(1).add(colIdx)));
                  const b = atomicLoad(activeAtomic.element(parityOffU.add(colIdx)));
                  wgActive.element(uint(0)).assign(c.bitOr(b.shiftLeft(uint(31))));
                });
                const hdr = workgroupUniformLoad(wgActive.element(uint(0))).toVar();
                const cnt = hdr.bitAnd(uint(0x7fffffff)).toVar();
                If(cnt.greaterThan(uint(0)), () => {
                  const bank = hdr.shiftRight(uint(31));
                  const cBase = colorBases.element(colIdx);
                  const readOff = listOffU.add(bank.mul(nodeCountU)).add(cBase).toVar();
                  const steps = cnt
                    .add(uint(WG - 1))
                    .div(uint(WG))
                    .toVar();
                  Loop(
                    { name: "it", start: uint(0), end: steps, type: "uint", condition: "<" },
                    ({ it }: { it: N }) => {
                      const idx = it.mul(uint(WG)).add(lane).toVar();
                      If(idx.lessThan(cnt), () => {
                        const u = atomicLoad(activeAtomic.element(readOff.add(idx)));
                        atomicStore(activeAtomic.element(inqOffU.add(u)), uint(0));
                      });
                    },
                  );
                });
              },
            );
            storageBarrier();
          });
          If(lane.equal(uint(0)), () => {
            Loop(
              { name: "k", start: uint(0), end: baseOffStartU, type: "uint", condition: "<" },
              ({ k }: { k: N }) => {
                atomicStore(activeAtomic.element(k), uint(0));
              },
            );
          });
        });
        return undefined;
      })().compute([1, 1, 1], [WG, 1, 1]) as unknown as THREE.ComputeNode;
    };

    // 4e. Graph-colored tension-only skin dermis fibre solve helper (5 buffers).
    const solveFibre = (e: N) => {
      const pair = fibreNodesRO.element(e).toVar();
      const wa = invMassRO.element(pair.x).toVar();
      const wb = invMassRO.element(pair.y).toVar();
      If(wa.add(wb).greaterThan(0), () => {
        const pa = posRW.element(pair.x).xyz.toVar();
        const pb = posRW.element(pair.y).xyz.toVar();
        const d = pb.sub(pa).toVar();
        const l = d.length().toVar();
        const fibre = fibreRO.element(e).toVar();
        const restL = fibre.x;
        If(l.greaterThan(restL).and(l.greaterThan(1e-8)), () => {
          const compliance = fibre.y.mul(frameRO.element(OFF_TIME).y);
          // Same potential and gradient as fibreResponse in sim/tissue.ts.
          const extension = l.sub(restL).toVar();
          const strain = extension.div(restL.mul(RECRUITMENT.strain)).toVar();
          const q = float(1).div(strain.mul(strain).add(1)).toVar();
          const energy = q.oneMinus().mul(RECRUITMENT.gain).add(1);
          const force = q.mul(q).oneMinus().mul(RECRUITMENT.gain).add(1).toVar();
          const grad2 = force.mul(force).div(energy);
          const corr = extension
            .mul(force)
            .div(wa.add(wb).mul(grad2).add(compliance).mul(l))
            .toVar();
          If(wa.greaterThan(0), () => {
            posRW.element(pair.x).assign(vec4(pa.add(d.mul(wa.mul(corr))), 0));
          });
          If(wb.greaterThan(0), () => {
            posRW.element(pair.y).assign(vec4(pb.sub(d.mul(wb.mul(corr))), 0));
          });
        });
      });
    };

    const makeFibreBatchPass = (offset: number, count: number) => {
      const offU = uniform(offset, "uint");
      return Fn(() => {
        solveFibre(offU.add(instanceIndex));
        return undefined;
      })().compute(count, TET_WG) as unknown as THREE.ComputeNode;
    };

    const makeFusedFibreTailPass = (batches: readonly { offset: number; count: number }[]) => {
      const WG = 256;
      const offs = uniformArray(
        batches.map((b) => b.offset),
        "uint",
      );
      const cnts = uniformArray(
        batches.map((b) => b.count),
        "uint",
      );
      return Fn(() => {
        const lane = localId.x;
        Loop(
          { name: "b", start: uint(0), end: uint(batches.length), type: "uint", condition: "<" },
          ({ b }: { b: N }) => {
            const off = offs.element(b).toVar();
            const cnt = cnts.element(b).toVar();
            const steps = cnt
              .add(uint(WG - 1))
              .div(uint(WG))
              .toVar();
            Loop(
              { name: "it", start: uint(0), end: steps, type: "uint", condition: "<" },
              ({ it }: { it: N }) => {
                const idx = it.mul(uint(WG)).add(lane).toVar();
                If(idx.lessThan(cnt), () => {
                  solveFibre(off.add(idx));
                });
              },
            );
            storageBarrier();
          },
        );
        return undefined;
      })().compute([1, 1, 1], [WG, 1, 1]) as unknown as THREE.ComputeNode;
    };

    // Same unilateral, damped pressure as Palms.resolve. Use the existing
    // slide bindings, before freezing either side of the self-contact pairs.
    const pressPalm = (i: N, alpha: N) => {
      const rate = slipRO.element(i.add(baseU)).z.toVar();
      If(rate.notEqual(0), () => {
        const node = i.add(base2U);
        const p = posRW.element(node).xyz.toVar();
        const o = rate.greaterThan(0).select(uint(OFF_PALMS), uint(OFF_PALMS + HAND_FLOATS / 4));
        const k = o.add(uint(PALM_FLOATS / 4));
        const before = frameRO.element(o).toVar();
        const centre = frameRO.element(k).toVar();
        const delta = p.sub(mix(before.xyz, centre.xyz, alpha)).toVar();
        const d2 = dot(delta, delta).toVar();
        If(d2.lessThanEqual(0.14 ** 2), () => {
          const oldN = frameRO.element(o.add(uint(2))).xyz.toVar();
          const axis = frameRO.element(k.add(uint(2))).toVar();
          const normal = mix(oldN, axis.xyz, alpha).toVar();
          const gap = dot(normal, delta).toVar();
          const facing = dot(normal, wallNormRO.element(i).xyz).lessThan(0);
          If(
            facing
              .and(gap.greaterThanEqual(centre.w.negate()))
              .and(gap.lessThanEqual(axis.w.mul(1.4))),
            () => {
              const oldU = frameRO.element(o.add(uint(1))).xyz.toVar();
              const hand = frameRO.element(k.add(uint(1))).toVar();
              const along = dot(mix(oldU, hand.xyz, alpha), delta).toVar();
              const u = along.div(hand.w).toVar();
              const oldV = frameRO.element(o.add(uint(3))).xyz.toVar();
              const lateral = frameRO.element(k.add(uint(3))).xyz.toVar();
              const across = dot(mix(oldV, lateral, alpha), delta).toVar();
              const v = across.div(centre.w).toVar();
              const support = sqrt(
                max(0, float(1).sub(u.mul(u).mul(u).mul(u)).sub(v.mul(v).mul(v).mul(v))),
              ).toVar();
              const depth = axis.w
                .mul(float(1).sub(u.mul(PALM.taper)))
                .mul(support)
                .sub(gap)
                .toVar();
              If(depth.greaterThan(0).and(support.greaterThan(0)), () => {
                const time = frameRO.element(OFF_TIME).toVar();
                const travel = centre.xyz
                  .sub(before.xyz)
                  .add(hand.xyz.sub(oldU).mul(along))
                  .add(axis.xyz.sub(oldN).mul(gap))
                  .add(lateral.sub(oldV).mul(across));
                const rel = p
                  .sub(posPrevRO.element(node).xyz)
                  .sub(travel.mul(time.x.mul(time.w)))
                  .toVar();
                const vn = dot(rel, normal).toVar();
                const h = abs(rate).mul(time.x).mul(support).toVar();
                const drag = h.mul(PALM_DAMPING);
                const force = h.mul(h).mul(depth).sub(drag.mul(vn)).div(h.mul(h).add(drag).add(1));
                const push = clamp(force, 0, min(depth, MAX_CONTACT_STEP)).toVar();
                const tangent = normal.mul(vn).sub(rel).toVar();
                const stick = min(1, push.mul(SKIN_FRICTION).div(max(1e-8, tangent.length())));
                posRW
                  .element(node)
                  .assign(vec4(p.add(normal.mul(push)).add(tangent.mul(stick)), 0));
              });
            },
          );
        });
      });
    };

    // 4f. Project fascial glide and freeze a read-only surface for pair contact.
    const slidePass = Fn(() => {
      const i = instanceIndex;
      const alphaU = currentAlpha();
      const meta = slipRO.element(i).toVar();
      const slip = meta.x;
      // Layer zero of the kinematic cage is also the wall. Reading the
      // three targets together keeps this pass within eight buffers.
      const target = (j: N) => mix(kinCagePrevRO.element(j).xyz, kinCageRO.element(j).xyz, alphaU);
      halfTether(i, alphaU, true);
      pressPalm(i, alphaU);
      if (hasPatches) snapshotRW.element(i).assign(posRW.element(i.add(base2U)));
      If(meta.z.lessThanEqual(0.5), () => {
        const dt = frameRO.element(OFF_TIME).x;
        const wt = target(i).toVar();
        const wn = wallNormRO.element(i).xyz.toVar();

        // A. Layer-0 tangential fascial glide clamped to muscle surface plane.
        const p0 = posRW.element(i).xyz.toVar();
        If(slip.greaterThan(0.02), () => {
          const rel = p0.sub(wt);
          const tang = rel.sub(wn.mul(dot(rel, wn))).toVar();
          const tether = float(1).div(float(1).add(float(1).sub(slip.mul(0.72)).mul(26).mul(dt)));
          tang.mulAssign(tether);
          const tLen = tang.length().toVar();
          const maxG = slip.mul(0.018);
          If(tLen.greaterThan(maxG).and(tLen.greaterThan(1e-8)), () => {
            tang.mulAssign(maxG.div(tLen));
          });
          p0.assign(wt.add(tang));
          posRW.element(i).assign(vec4(p0, 0));
        });
      });
      // Layer zero stays read-only throughout the three contact
      // passes. Its spare component carries the current substep time.
      If(i.equal(uint(0)), () => {
        posRW.element(i).w.assign(alphaU);
      });
      return undefined;
    })().compute(baseNodes, DYN_WG) as unknown as THREE.ComputeNode;

    // 8-lane coalesced cooperative Jacobi patch contact: each active node uses 8 consecutive lanes
    // reading contiguous `patchesRO[k..k+7]` entries (8x occupancy + 100% cache-line coalescing),
    // then reduces `delta` in workgroup shared memory (portable across all subgroup lane orderings).
    const patchReduce = workgroupArray("vec3", PATCH_WG[0]);
    const patchPass = Fn(() => {
      const contact = contactFrame();
      const nodeIdx = instanceIndex.shiftRight(uint(3)).toVar();
      const lane = instanceIndex.bitAnd(uint(PATCH_LANES - 1)).toVar();
      const delta = vec3(0).toVar();
      const point = vec3(0).toVar();
      const a = uint(0).toVar();
      const active = bool(false).toVar();
      If(nodeIdx.lessThan(uint(patchActiveCount)), () => {
        const i = uint(patchesRO.element(nodeIdx.add(uint(patchActiveOffset))).x).toVar();
        const row = patchesRO.element(i).toVar();
        If(row.y.greaterThan(row.x), () => {
          active.assign(bool(true));
          a.assign(i.add(base2U));
          point.assign(snapshotRO.element(i).xyz);
          const previous = posPrevRO.element(a).xyz.toVar();
          const invDt2 = frameRO.element(OFF_TIME).y.toVar();
          const skinStart = uint(row.x).toVar();
          const armStart = uint(row.z).toVar();
          const armEnd = uint(row.y).toVar();
          const applyPush = (normal: N, push: N, travel: N, weight: N) => {
            If(push.greaterThan(0), () => {
              const tangent = normal.mul(dot(normal, travel)).sub(travel).toVar();
              const stick = min(1, push.mul(SKIN_FRICTION).div(max(1e-8, tangent.length())));
              delta.addAssign(normal.mul(push).add(tangent.mul(stick)).mul(weight));
            });
          };
          // Loop 1: pure skin-to-skin swept contact (8-lane coalesced stride).
          If(armStart.greaterThan(skinStart), () => {
            const skinSteps = armStart
              .sub(skinStart)
              .add(uint(PATCH_LANES - 1))
              .shiftRight(uint(3));
            Loop(
              { name: "sk", start: uint(0), end: skinSteps, type: "uint", condition: "<" },
              ({ sk }: { sk: N }) => {
                const k = skinStart
                  .add(sk.shiftLeft(uint(3)))
                  .add(lane)
                  .toVar();
                If(k.lessThan(armStart), () => {
                  const pair = patchesRO.element(k).toVar();
                  const j = uint(pair.x);
                  const peerPos = snapshotRO.element(j).xyz;
                  const sep = point.sub(peerPos).toVar();
                  const d2 = dot(sep, sep).toVar();
                  const old = previous.sub(posPrevRO.element(j.add(base2U)).xyz).toVar();
                  const travel = sep.sub(old).toVar();
                  const gap2 = pair.y.mul(pair.y).toVar();
                  const align = dot(sep, old).toVar();
                  If(d2.lessThan(gap2).or(align.lessThan(gap2)), () => {
                    const old2 = dot(old, old).toVar();
                    const from = old2.sub(gap2).toVar();
                    const axis = sep.toVar();
                    const hit = d2.lessThan(gap2).toVar();
                    If(from.greaterThanEqual(0), () => {
                      // Same swept contact and stable first root as resolvePatches.
                      const approach = dot(old, travel).negate().toVar();
                      const disc = approach
                        .mul(approach)
                        .sub(dot(travel, travel).mul(from))
                        .toVar();
                      const denom = approach.add(sqrt(max(0, disc))).toVar();
                      hit.assign(
                        approach.greaterThan(0).and(disc.greaterThan(0)).and(from.lessThan(denom)),
                      );
                      axis.assign(old.add(travel.mul(from.div(max(1e-16, denom)))));
                    }).Else(() => {
                      If(align.lessThanEqual(0).and(old2.greaterThan(1e-16)), () => {
                        axis.assign(old);
                        hit.assign(true);
                      });
                    });
                    If(hit, () => {
                      const normal = axis.div(max(1e-8, axis.length())).toVar();
                      const signed = dot(normal, sep).toVar();
                      const depth = clamp(pair.y.sub(max(0, signed)), 0, MAX_CONTACT_STEP).toVar();
                      const denominator = pair.w.mul(invDt2).add(1);
                      const push = max(0, signed.negate()).add(depth.div(denominator)).toVar();
                      applyPush(normal, push, travel, pair.z);
                    });
                  });
                });
              },
            );
          });
          // Loop 2: arm-chest two-way surface contact with hoisted capsule frame + early bound skip.
          If(armEnd.greaterThan(armStart), () => {
            const isChest = row.w.greaterThan(0).toVar();
            const start = uint(abs(row.w))
              .mul(uint(2))
              .add(uint(OFF_CAPSULES - 2));
            const shoulder = contact.element(start).xyz.toVar();
            const axis = contact
              .element(start.add(uint(1)))
              .xyz.sub(shoulder)
              .toVar();
            const invAxis2 = float(1)
              .div(max(1e-8, dot(axis, axis)))
              .toVar();
            const chestNormal = vec3(0).toVar();
            const nearArm = bool(true).toVar();
            If(isChest, () => {
              const r = point.sub(shoulder).toVar();
              const t = clamp(dot(axis, r).mul(invAxis2), 0, 1);
              const radial = r.sub(axis.mul(t)).toVar();
              const radLen = radial.length().toVar();
              // Conservative upper bound on any arm surface point + 0.12 m contact range.
              const maxReach = frameRO.element(OFF_RADII).x.mul(2.4).add(0.13);
              nearArm.assign(radLen.lessThan(maxReach));
              chestNormal.assign(radial.div(max(1e-8, radLen)));
            });
            If(nearArm, () => {
              const armSteps = armEnd
                .sub(armStart)
                .add(uint(PATCH_LANES - 1))
                .shiftRight(uint(3));
              Loop(
                { name: "ak", start: uint(0), end: armSteps, type: "uint", condition: "<" },
                ({ ak }: { ak: N }) => {
                  const k = armStart
                    .add(ak.shiftLeft(uint(3)))
                    .add(lane)
                    .toVar();
                  If(k.lessThan(armEnd), () => {
                    const pair = patchesRO.element(k).toVar();
                    const j = uint(pair.x);
                    const peerPos = snapshotRO.element(j).xyz.toVar();
                    const sep = point.sub(peerPos).toVar();
                    const d2 = dot(sep, sep).toVar();
                    If(d2.lessThan(0.12 ** 2), () => {
                      const normal = vec3(0).toVar();
                      If(isChest, () => {
                        normal.assign(chestNormal);
                      }).Else(() => {
                        const r = peerPos.sub(shoulder).toVar();
                        const t = clamp(dot(axis, r).mul(invAxis2), 0, 1);
                        const radial = r.sub(axis.mul(t)).toVar();
                        normal.assign(radial.negate().div(max(1e-8, radial.length())));
                      });
                      const signed = dot(normal, sep).toVar();
                      const support = max(
                        0,
                        float(1).sub(d2.sub(signed.mul(signed)).div(ARM_PATCH * ARM_PATCH)),
                      ).toVar();
                      If(signed.lessThan(pair.y).and(support.greaterThan(0)), () => {
                        const old = previous.sub(posPrevRO.element(j.add(base2U)).xyz);
                        const travel = sep.sub(old).toVar();
                        const denominator = pair.w.mul(invDt2).add(1);
                        const depth = pair.y.sub(signed).toVar();
                        const pressure = min(depth, MAX_CONTACT_STEP).div(denominator).toVar();
                        If(pair.y.equal(FLANK_GAP), () => {
                          const index = k.sub(armStart).toVar();
                          const depths = patchesRO.element(armEnd.add(index.shiftRight(uint(2))));
                          const rest = depths.element(index.bitAnd(uint(3)));
                          const extra = clamp(depth.sub(rest), 0, MAX_CONTACT_STEP);
                          pressure.addAssign(
                            extra.div(pair.w.mul(invDt2).div(FLANK_STIFFENING).add(1)),
                          );
                        });
                        const push = support.mul(support).mul(pressure).toVar();
                        applyPush(normal, push, travel, pair.z);
                      });
                    });
                  });
                },
              );
            });
          });
        });
      });
      const lid = localId.x;
      patchReduce.element(lid).assign(delta);
      workgroupBarrier();
      If(active.and(lane.equal(uint(0))), () => {
        const sum = patchReduce.element(lid).toVar();
        for (let s = 1; s < PATCH_LANES; s++) {
          sum.addAssign(patchReduce.element(lid.add(uint(s))));
        }
        posRW.element(a).assign(vec4(point.add(sum), 0));
      });
      return undefined;
    })().compute(patchActiveCount * PATCH_LANES, PATCH_WG) as unknown as THREE.ComputeNode;

    const sternumZ = rig.trunkField?.sternumZ ?? 0;
    // One workgroup balances both sides. When `subgroups` supports >=32 lanes, a single
    // 32-lane SIMD group reduces in registers with zero barriers (falling back across subgroups if split).
    const useSubgroupInterface = topology.subgroupMinSize >= 32;
    const lanes = useSubgroupInterface ? 32 : 64;
    const scan = workgroupArray("vec2", lanes);
    const siteCount = rig.breastSites.length / 4;
    const interfacePass = Fn(() => {
      const contact = contactFrame();
      const lane = localId.x;
      const slope = float(0).toVar();
      const overlap = bool(false).toVar();
      const sites: N[] = [];
      for (let first = 0; first < siteCount; first += lanes) {
        const sample = vec4(0).toVar();
        If(lane.lessThan(uint(siteCount - first)), () => {
          const site = slipRO.element(lane.add(uint(sitesStart + first))).toVar();
          const point = posRW.element(uint(site.x)).xyz.toVar();
          const local = tslMulMat4Point(contact, OFF_SPINE3_TO_STAND, point).toVar();
          sample.assign(vec4(local.x.sub(site.y), local.z.sub(sternumZ), site.y, site.w));
        });
        sites.push(sample);
      }
      // First find the angular gap, then sum the moments just as in contactSlope.
      Loop(
        {
          name: "stage",
          start: uint(0),
          end: uint(INTERFACE_STEPS + 1),
          type: "uint",
          condition: "<",
        },
        ({ stage }: { stage: N }) => {
          const first = stage.equal(uint(0));
          const sum = first.select(vec2(1e10, -1e10), vec2(0)).toVar();
          for (const p of sites) {
            If(p.y.greaterThan(0), () => {
              If(first, () => {
                const tangent = p.x.div(p.y).toVar();
                If(p.z.greaterThan(0), () => {
                  sum.x.assign(min(sum.x, tangent));
                }).Else(() => {
                  sum.y.assign(max(sum.y, tangent));
                });
              }).Else(() => {
                If(slope.mul(p.y).sub(p.x).mul(p.z).greaterThanEqual(0), () => {
                  sum.addAssign(p.xy.mul(p.w.mul(p.y)));
                });
              });
            });
          }
          if (useSubgroupInterface) {
            const sgMinX = subgroupMin(sum.x);
            const sgMaxY = subgroupMax(sum.y);
            const sgTotal = subgroupAdd(sum);
            const res = first.select(vec2(sgMinX, sgMaxY), sgTotal).toVar();
            If(numSubgroups.greaterThan(uint(1)), () => {
              If(invocationSubgroupIndex.equal(uint(0)), () => {
                scan.element(subgroupIndex).assign(res);
              });
              workgroupBarrier();
              const acc = scan.element(uint(0)).toVar();
              Loop(
                { name: "sg", start: uint(1), end: numSubgroups, type: "uint", condition: "<" },
                ({ sg }: { sg: N }) => {
                  const other = scan.element(sg).toVar();
                  const bounds = vec2(min(acc.x, other.x), max(acc.y, other.y));
                  acc.assign(first.select(bounds, acc.add(other)));
                },
              );
              res.assign(acc);
              workgroupBarrier();
            });
            If(first, () => {
              const mid = res.x.add(res.y).mul(0.5);
              overlap.assign(res.x.lessThan(res.y));
              slope.assign(overlap.select(mid, max(res.y, min(res.x, slope))).clamp(-1, 1));
            }).Else(() => {
              If(overlap.and(res.y.greaterThan(0)), () => {
                slope.assign(res.x.div(res.y).clamp(-1, 1));
              });
            });
          } else {
            const here = scan.element(lane);
            here.assign(sum);
            workgroupBarrier();
            for (let stride = lanes / 2; stride >= 1; stride /= 2) {
              If(lane.lessThan(uint(stride)), () => {
                const other = scan.element(lane.add(uint(stride))).toVar();
                const bounds = vec2(min(here.x, other.x), max(here.y, other.y));
                here.assign(first.select(bounds, here.add(other)));
              });
              workgroupBarrier();
            }
            const result = scan.element(uint(0)).toVar();
            If(first, () => {
              const mid = result.x.add(result.y).mul(0.5);
              overlap.assign(result.x.lessThan(result.y));
              slope.assign(overlap.select(mid, max(result.y, min(result.x, slope))).clamp(-1, 1));
            }).Else(() => {
              If(overlap.and(result.y.greaterThan(0)), () => {
                slope.assign(result.x.div(result.y).clamp(-1, 1));
              });
            });
            workgroupBarrier();
          }
        },
      );
      If(lane.equal(uint(0)), () => {
        posRW.element(nodeCount).x.assign(slope);
      });
      return undefined;
    })().compute([1, 1, 1], [lanes, 1, 1]) as unknown as THREE.ComputeNode;
    const interfaceSolve = rig.breastSites.length ? [interfacePass] : [];

    // Contact with the moving trunk, sagittal guards and limbs (8 buffers).
    const contactPass = Fn(() => {
      const contact = contactFrame();
      const i = instanceIndex;
      const meta = slipRO.element(i).toVar();
      const isOverhang = meta.y.greaterThanEqual(0);
      const limit = meta.w;
      const glute = meta.y.lessThan(0).and(limit.notEqual(0));
      If(meta.z.lessThanEqual(0.5), () => {
        // B. Layer-2 skin-to-skin & self-contact folds.
        const i2 = i.add(base2U);
        const p2 = posRW.element(i2).xyz.toVar();
        const rad = frameRO.element(OFF_RADII).toVar();

        // B1. Dynamic breast-to-chest heightfield (spine_3 space) + medial cleavage contact.
        If(isOverhang.and(rad.w.greaterThan(0.5)), () => {
          const start = tslMulMat4Point(contact, OFF_SPINE3_TO_STAND, p2).toVar();
          const sp = start.toVar();
          const f0 = frameRO.element(OFF_FIELD0);
          const f1 = frameRO.element(OFF_FIELD1);
          const u = sp.x.sub(f0.x).mul(f0.z);
          const vv = sp.y.sub(f0.y).mul(f0.z);
          const iu = floor(u).toInt().toVar();
          const iv = floor(vv).toInt().toVar();
          const wInt = f0.w.toInt();
          const hInt = f1.x.toInt();
          const hit = float(0).toVar();
          If(
            iu
              .greaterThanEqual(0)
              .and(iv.greaterThanEqual(0))
              .and(iu.lessThan(wInt.sub(1)))
              .and(iv.lessThan(hInt.sub(1))),
            () => {
              const fu = u.sub(iu.toFloat());
              const fv = vv.sub(iv.toFloat());
              const o = iv.mul(wInt).add(iu).toUint();
              // Same C1 blend of tangent plane distances and gradient
              // as trunkContact. All four samples must be inside the wall.
              const a = planeRO.element(o).toVar();
              const b = planeRO.element(o.add(uint(1))).toVar();
              const c = planeRO.element(o.add(wInt.toUint())).toVar();
              const d = planeRO.element(o.add(wInt.toUint()).add(uint(1))).toVar();
              const sx = fu
                .mul(fu)
                .mul(float(3).sub(fu.mul(2)))
                .toVar();
              const sy = fv
                .mul(fv)
                .mul(float(3).sub(fv.mul(2)))
                .toVar();
              const gap = (p: N, col: number, row: number) =>
                p.w
                  .sub(sp.z)
                  .mul(p.z)
                  .sub(fu.sub(col).mul(p.x).add(fv.sub(row).mul(p.y)).div(f0.z))
                  .toVar();
              const ga = gap(a, 0, 0),
                gb = gap(b, 1, 0),
                gc = gap(c, 0, 1),
                gd = gap(d, 1, 1);
              const depth = mix(mix(ga, gb, sx), mix(gc, gd, sx), sy).toVar();
              const valid = min(min(a.w, b.w), min(c.w, d.w)).greaterThan(EMPTY_HEIGHT);
              If(valid.and(depth.greaterThan(0)), () => {
                const grad = mix(mix(a.xyz, b.xyz, sx), mix(c.xyz, d.xyz, sx), sy).toVar();
                grad.x.addAssign(
                  fu
                    .mul(6)
                    .mul(float(1).sub(fu))
                    .mul(mix(ga.sub(gb), gc.sub(gd), sy))
                    .mul(f0.z),
                );
                grad.y.addAssign(
                  fv
                    .mul(6)
                    .mul(float(1).sub(fv))
                    .mul(mix(ga.sub(gc), gb.sub(gd), sx))
                    .mul(f0.z),
                );
                const invL = float(1).div(grad.length()).toVar();
                const normal = grad.mul(invL).toVar();
                const push = min(MAX_CONTACT_STEP, depth.mul(invL)).toVar();
                const wallStep = wallTargetRO
                  .element(i)
                  .xyz.sub(wallPrevRO.element(i).xyz)
                  .mul(frameRO.element(OFF_TIME).x.mul(frameRO.element(OFF_TIME).w));
                const rel = p2.sub(posPrevRO.element(i2).xyz).sub(wallStep).toVar();
                const slip = tslMulMat4Vector(contact, OFF_SPINE3_TO_STAND, rel).toVar();
                const tangent = slip.sub(normal.mul(dot(normal, slip))).toVar();
                const stick = min(1, push.mul(SKIN_FRICTION).div(max(1e-8, tangent.length())));
                sp.addAssign(normal.mul(push).sub(tangent.mul(stick)));
                hit.assign(1);
              });
            },
          );
          const lever = sp.z.sub(sternumZ).toVar();
          const slope = lever.greaterThan(0).select(posRW.element(nodeCount).x, float(0)).toVar();
          const depthX = slope.mul(lever).add(limit).sub(sp.x).toVar();
          If(depthX.mul(limit).greaterThan(0), () => {
            const push = depthX.div(slope.mul(slope).add(1)).toVar();
            sp.x.addAssign(push);
            sp.z.subAssign(slope.mul(push));
            hit.assign(1);
          });
          If(hit.greaterThan(0.5), () => {
            p2.addAssign(tslMulMat4Vector(contact, OFF_STAND_TO_SPINE3, sp.sub(start)));
          });
        });

        const tag = contactTagRO.element(i).toVar();
        If(tag.notEqual(uint(0)).or(glute).or(isOverhang), () => {
          const isLThigh = tag.bitAnd(uint(TAG_LEFT_THIGH)).notEqual(uint(0));
          const isRThigh = tag.bitAnd(uint(TAG_RIGHT_THIGH)).notEqual(uint(0));
          If(isLThigh.or(isRThigh).or(glute), () => {
            const plane = contact.element(glute.select(uint(OFF_PELVIS), uint(OFF_THIGHS))).toVar();
            const bound = glute.select(limit, isLThigh.select(float(0.0025), float(-0.0025)));
            const delta = bound.sub(dot(plane.xyz, p2).add(plane.w)).toVar();
            If(delta.mul(bound).greaterThan(0), () => {
              p2.addAssign(plane.xyz.mul(delta));
            });
          });

          If(tag.bitAnd(uint(TAG_BELLY)).notEqual(uint(0)).or(isOverhang), () => {
            p2.assign(
              tslPushCapsule(
                p2,
                contact.element(OFF_CAPSULES + 4).xyz,
                contact.element(OFF_CAPSULES + 5).xyz,
                rad.y,
              ),
            );
            p2.assign(
              tslPushCapsule(
                p2,
                contact.element(OFF_CAPSULES + 7).xyz,
                contact.element(OFF_CAPSULES + 8).xyz,
                rad.y,
              ),
            );
          });

          If(tag.bitAnd(uint(TAG_POST_THIGH_L)).notEqual(uint(0)), () => {
            p2.assign(
              tslPushCapsule(
                p2,
                contact.element(OFF_CAPSULES + 5).xyz,
                contact.element(OFF_CAPSULES + 6).xyz,
                rad.z,
              ),
            );
          });
          If(tag.bitAnd(uint(TAG_POST_THIGH_R)).notEqual(uint(0)), () => {
            p2.assign(
              tslPushCapsule(
                p2,
                contact.element(OFF_CAPSULES + 8).xyz,
                contact.element(OFF_CAPSULES + 9).xyz,
                rad.z,
              ),
            );
          });

          If(tag.bitAnd(uint(TAG_TRUNK_LATERAL)).notEqual(uint(0)).or(isOverhang), () => {
            const armRadius = rad.x.mul(slipRO.element(i2).y).toVar();
            p2.assign(
              tslPushCapsule(
                p2,
                contact.element(OFF_CAPSULES).xyz,
                contact.element(OFF_CAPSULES + 1).xyz,
                armRadius,
              ),
            );
            p2.assign(
              tslPushCapsule(
                p2,
                contact.element(OFF_CAPSULES + 2).xyz,
                contact.element(OFF_CAPSULES + 3).xyz,
                armRadius,
              ),
            );
          });
        });

        posRW.element(i2).assign(vec4(p2, 0));
      });
      return undefined;
    })().compute(baseNodes, DYN_WG) as unknown as THREE.ComputeNode;

    // 4f2. Enforce layer ordering before star recovery.
    const layerClampPass = Fn(() => {
      const i = instanceIndex;
      const wn4 = wallNormRO.element(i).toVar();
      If(wn4.w.lessThan(0.5), () => {
        const p0 = posRW.element(i).xyz;
        const wn = wn4.xyz;
        const i1 = i.add(baseU);
        const i2 = i.add(base2U);
        const p1 = posRW.element(i1).xyz.toVar();
        const p2 = posRW.element(i2).xyz.toVar();
        const alpha = posRW.element(0).w.toVar();
        If(alpha.greaterThan(0), () => {
          // Same compressed shear bound as DynamicTissueCpu.enforceLayers.
          const old = kinCagePrevRO.element(i).xyz.toVar();
          const next = kinCageRO.element(i).xyz.toVar();
          const penetration = max(
            0,
            mix(kinCagePrevRO.element(i2).y, kinCageRO.element(i2).y, alpha).negate(),
          ).toVar();
          const limitShear = (point: N, index: N, layer: number) => {
            const u = mix(
              kinCagePrevRO.element(index).xyz.sub(old),
              kinCageRO.element(index).xyz.sub(next),
              alpha,
            ).toVar();
            const delta = point.sub(p0).sub(u).toVar();
            const tangent = delta.sub(wn.mul(dot(delta, wn))).toVar();
            const h = u.length().toVar();
            const load = smoothstep(
              SHEAR.onset,
              SHEAR.full,
              penetration.div(max(0.001, h.mul(2 / layer))),
            );
            const free =
              layer === 1
                ? slipRO.element(i).y.lessThan(0).select(float(SHEAR.deep), float(SHEAR.free))
                : float(SHEAR.free);
            const bound = h.mul(mix(free, SHEAR.pressed, load)).toVar();
            const glide = slipRO.element(i2).w;
            const limited =
              layer === 1
                ? glide.greaterThan(0)
                : glide.greaterThan(0).and(slipRO.element(i).x.equal(0));
            If(limited, () => {
              bound.assign(min(bound, glide.mul(layer)));
            });
            const dist2 = dot(tangent, tangent).toVar();
            If(dist2.greaterThan(bound.mul(bound)), () => {
              point.subAssign(tangent.mul(bound.div(sqrt(dist2)).oneMinus()));
            });
          };
          limitShear(p1, i1, 1);
          limitShear(p2, i2, 2);
        });
        // One-sided ground contact before restoring layer separation.
        p2.y.assign(max(0, p2.y));
        const inner = clamp(p0.y.mul(0.5), 0, MIN_LAYER_GAP).toVar();
        p1.y.assign(max(inner, p1.y));
        const d2 = dot(p2.sub(p0), wn).toVar();
        If(d2.lessThan(2 * MIN_LAYER_GAP), () => {
          p2.addAssign(wn.mul(float(2 * MIN_LAYER_GAP).sub(d2)));
          d2.assign(2 * MIN_LAYER_GAP);
        });
        const d1 = dot(p1.sub(p0), wn).toVar();
        const upper = max(MIN_LAYER_GAP, d2.sub(MIN_LAYER_GAP));
        p1.addAssign(wn.mul(clamp(d1, MIN_LAYER_GAP, upper).sub(d1)));
        // Resolve the two active planes together, as in enforceLayers.
        const onFloor = (p: N, floor: N) => {
          const dy = floor.sub(p.y).toVar();
          If(dy.greaterThan(0), () => {
            const shift = wn.y
              .negate()
              .mul(dy)
              .div(max(MIN_FLOOR_TANGENT_SQ, dot(wn.xz, wn.xz)))
              .toVar();
            p.x.addAssign(wn.x.mul(shift));
            p.y.assign(floor);
            p.z.addAssign(wn.z.mul(shift));
          });
        };
        onFloor(p1, inner);
        onFloor(p2, float(0));
        posRW.element(i1).assign(vec4(p1, 0));
        posRW.element(i2).assign(vec4(p2, 0));
      });
      If(i.equal(uint(0)), () => {
        const nextStep = posRW.element(nodeCount).y.add(1).toVar();
        const totalSteps = frameRO.element(OFF_SUBSTEP).y;
        posRW
          .element(nodeCount)
          .y.assign(nextStep.greaterThanEqual(totalSteps.sub(0.5)).select(float(0), nextStep));
      });
      return undefined;
    })().compute(baseNodes, DYN_WG) as unknown as THREE.ComputeNode;

    // 4g. Regional damping relative to each layer's own motion.
    const velocityPass = Fn(() => {
      const i = instanceIndex;
      const tInfo = frameRO.element(OFF_TIME).toVar();
      const invDt = float(1).div(tInfo.x);
      const loss = slipRO.element(i.add(baseU)).x.mul(tInfo.x).toVar();
      const damp = exp(loss.negate()).toVar();
      const meta = slipRO.element(i).toVar();
      const isBorder = meta.z.greaterThan(0.5);
      const updateLayer = (nodeIdx: N, locked: N) => {
        const vk = kinCageRO
          .element(nodeIdx)
          .xyz.sub(kinCagePrevRO.element(nodeIdx).xyz)
          .mul(tInfo.w)
          .toVar();
        If(locked, () => {
          velRW.element(nodeIdx).assign(vec4(vk, 0));
        }).Else(() => {
          const rawV = posRO.element(nodeIdx).xyz.sub(posPrevRO.element(nodeIdx).xyz).mul(invDt);
          const relative = rawV.sub(vk).mul(damp).toVar();
          const drag = sqrt(
            dot(relative, relative)
              .mul(2 * SHEAR.rate)
              .mul(loss)
              .add(1),
          );
          const dv = vk.add(relative.div(drag)).toVar();
          const spd = dv.length().toVar();
          If(spd.greaterThan(3.5), () => {
            dv.mulAssign(float(3.5).div(spd));
          });
          velRW.element(nodeIdx).assign(vec4(dv, velRW.element(nodeIdx).w));
        });
      };

      updateLayer(i, isBorder.or(meta.x.lessThanEqual(0.02)));
      updateLayer(i.add(baseU), isBorder);
      updateLayer(i.add(base2U), isBorder);
      return undefined;
    })().compute(baseNodes, DYN_WG) as unknown as THREE.ComputeNode;

    // Group consecutive small color batches (<= maxCount) into a single fused workgroup pass
    // while keeping large batches multi-workgroup for full GPU occupancy.
    const packColorPasses = (
      batches: readonly { offset: number; count: number }[],
      maxCount: number,
      makeSingle: (offset: number, count: number) => THREE.ComputeNode,
      makeFused: (run: readonly { offset: number; count: number }[]) => THREE.ComputeNode,
    ): THREE.ComputeNode[] => {
      const out: THREE.ComputeNode[] = [];
      let run: { offset: number; count: number }[] = [];
      const flush = () => {
        if (run.length === 1) out.push(makeSingle(run[0]!.offset, run[0]!.count));
        else if (run.length > 1) out.push(makeFused(run));
        run = [];
      };
      for (const b of batches) {
        if (b.count <= maxCount) run.push(b);
        else {
          flush();
          out.push(makeSingle(b.offset, b.count));
        }
      }
      flush();
      return out;
    };

    const tetPasses = packColorPasses(
      colBatches,
      COL_TAIL_MAX,
      makeColBatchPass,
      makeFusedColTailPass,
    );
    const fibrePasses = packColorPasses(
      fibreBatches,
      FIBRE_TAIL_MAX,
      makeFibreBatchPass,
      makeFusedFibreTailPass,
    );

    const kinRelaxPasses: THREE.ComputeNode[] = [
      makeMarkDistortedPass(kinCageRO, false, false),
      makeFusedStarRecoveryPass(kinCageRW, false, false, RECOVERY.pose.maxStep, KIN_RELAX_SWEEPS),
    ];
    const kinStrictPasses: THREE.ComputeNode[] = [
      makeMarkDistortedPass(kinCageRO, false, true),
      makeFusedStarRecoveryPass(kinCageRW, false, true, RECOVERY.pose.maxStep, KIN_STRICT_SWEEPS),
    ];
    const markLiveRecoveryPass = makeMarkDistortedPass(posRO, true, true);
    const liveRecoveryPass = makeFusedStarRecoveryPass(
      posRW,
      true,
      true,
      RECOVERY.live.maxStep,
      RECOVERY_SWEEPS,
    );
    const recoveryCycle: THREE.ComputeNode[] = [markLiveRecoveryPass, liveRecoveryPass];
    const rebaseRecovery: THREE.ComputeNode[] =
      REBASE_RECOVERY_SWEEPS === RECOVERY_SWEEPS
        ? recoveryCycle
        : [
            markLiveRecoveryPass,
            makeFusedStarRecoveryPass(
              posRW,
              true,
              true,
              RECOVERY.live.maxStep,
              REBASE_RECOVERY_SWEEPS,
            ),
          ];

    const kinUnfoldSnap: THREE.ComputeNode[] = [
      initKinFromRawPass,
      ...kinRelaxPasses,
      ...kinStrictPasses,
      recordKinAndSyncWallPass,
    ];
    const kinUnfoldStep: THREE.ComputeNode[] = [
      warmStartKinPass,
      ...kinRelaxPasses,
      boundAndClampKinPass,
      ...kinStrictPasses,
      recordKinAndSyncWallPass,
    ];

    const substepBlock: THREE.ComputeNode[] = [
      predictPass,
      pinBorderPass,
      ...tetPasses,
      ...fibrePasses,
      slidePass,
      ...(hasPatches ? [patchPass] : []),
      ...interfaceSolve,
      contactPass,
      layerClampPass,
      ...recoveryCycle,
      velocityPass,
    ];
    const substepPasses = (count: number) => {
      const passes: THREE.ComputeNode[] = [];
      for (let s = 0; s < count; s++) passes.push(...substepBlock);
      return passes;
    };

    // 5. Spread cage skin displacement onto soft skin vertices ONLY (`sc.w === 1`, rigid stays strictly 0; 6 buffers).
    const spreadPass = Fn(() => {
      const v = instanceIndex;
      const sc = softCornerRO.element(v).toVar();
      If(sc.w.greaterThan(uint(0)), () => {
        const bw = softBaryRO.element(v);
        const dispOf = (c: N) =>
          posRO.element(c.add(base2U)).xyz.sub(kinSkinRO.element(cageVertRO.element(c)).xyz);
        const d = dispOf(sc.x).mul(bw.x).add(dispOf(sc.y).mul(bw.y)).add(dispOf(sc.z).mul(bw.z));
        dispARW.element(v).assign(vec4(d, 0));
      }).Else(() => {
        dispARW.element(v).assign(vec4(0));
      });
      return undefined;
    })().compute(skinCount, DYN_WG) as unknown as THREE.ComputeNode;

    // 6. Match Anatomy.spread with 3-pass weighted Laplacian smoothing over soft skin vertices only (6 buffers).
    const makeSmoothPass = (src: N, dst: N) =>
      Fn(() => {
        const v = instanceIndex;
        const sc = softCornerRO.element(v);
        If(sc.w.greaterThan(uint(0)), () => {
          const sum = vec3(0).toVar();
          Loop(
            {
              start: adjOffRO.element(v),
              end: adjOffRO.element(v.add(uint(1))),
              type: "uint",
              condition: "<",
            },
            ({ i }: { i: N }) => {
              sum.addAssign(src.element(adjIdxRO.element(i)).xyz.mul(adjWtRO.element(i)));
            },
          );
          dst.element(v).assign(vec4(src.element(v).xyz.add(sum).mul(0.5), 0));
        }).Else(() => {
          dst.element(v).assign(vec4(0));
        });
        return undefined;
      })().compute(skinCount, DYN_WG) as unknown as THREE.ComputeNode;

    const smooth1Pass = makeSmoothPass(dispARO, dispBRW);
    const smooth2Pass = makeSmoothPass(dispBRO, dispARW);

    // 7. Compose the live skin and anchor the cleft before subdivision.
    // Mirror settleSkin in the live chest and pelvis frames (up to 8 buffers).
    const anchorsRO = anchors ? storage(anchors, "vec4").toReadOnly() : null;
    const composeSkinPass = Fn(() => {
      const v = instanceIndex;
      const displacement = dispBRO.element(v).xyz.toVar();
      const skin = kinSkinRO.element(v).xyz.add(displacement).toVar();
      const binding = skinBindingsRO.element(v).toVar();
      If(binding.w.greaterThan(0), () => {
        const lift = tslMulMat4Vector(frameRO, OFF_STAND_TO_SPINE3, binding.xyz);
        skin.subAssign(lift.add(displacement).mul(binding.w));
      });
      If(binding.w.lessThan(0), () => {
        const plane = mix(
          frameRO.element(OFF_THIGHS),
          frameRO.element(OFF_PELVIS),
          binding.y,
        ).toVar();
        const delta = binding.x.sub(dot(plane.xyz, skin).add(plane.w)).toVar();
        If(delta.mul(binding.x).greaterThan(0), () => {
          skin.addAssign(plane.xyz.mul(delta).mul(binding.w.negate()));
        });
      });
      if (anchorsRO && pelvicLive) {
        const anchor = anchorsRO.element(v).toVar();
        If(anchor.w.greaterThan(0), () => {
          const bed = pelvicLive.mul(vec4(anchor.xyz, 1)).xyz;
          skin.assign(mix(skin, bed, anchor.w));
        });
      }
      // Compare only displacement from the individual's skinned pose.
      // Each end already follows its own joint weights, including the arm.
      const fold = skinBindingsRO.element(v.add(uint(skinCount))).toVar();
      If(fold.w.greaterThan(0), () => {
        const motion = skin.sub(kinSkinRO.element(v).xyz).sub(dispBRO.element(uint(fold.y)).xyz);
        const relative = tslMulMat4Vector(frameRO, OFF_SPINE3_TO_STAND, motion);
        // Let the crease unfold as the upper arm rises or swings forward.
        const side = tslMulMat4Point(frameRO, OFF_SPINE3_TO_STAND, kinSkinRO.element(v).xyz).x;
        const raise = side
          .greaterThan(0)
          .select(frameRO.element(OFF_DRIVERS).w, frameRO.element(OFF_DRIVERS + 1).x);
        const support = float(1).sub(smoothstep(0, 0.25, raise));
        const delta = fold.xz.sub(relative.xz).mul(fold.w).mul(support).toVar();
        delta.x.mulAssign(smoothstep(1.26, 1.31, tplRestRO.element(v).y));
        const limit = AXILLARY_TRAVEL * rig.radii.arm;
        const ratio = dot(delta, delta)
          .div(limit * limit)
          .toVar();
        const gain = float(1).div(sqrt(sqrt(ratio.mul(ratio).add(1))));
        const shift = vec3(delta.x, 0, delta.y).mul(gain);
        skin.addAssign(tslMulMat4Vector(frameRO, OFF_STAND_TO_SPINE3, shift));
      });
      If(clothed.greaterThan(0), () => {
        skin.addAssign(kinSkinRO.element(v.add(uint(skinCount))).xyz);
      });
      const indentation = float(0).toVar();
      if (rig.female) {
        const inner = fold;
        const slope = posRO.element(nodeCount).x;
        If(v.equal(uint(0)), () => {
          // Carry the shared world-space tangent through subdivision. Only
          // the control points are refined, never this last equation.
          const axis = frameRO.element(OFF_STAND_TO_SPINE3).xyz;
          const forward = frameRO.element(OFF_STAND_TO_SPINE3 + 2).xyz;
          const offset = frameRO.element(OFF_SPINE3_TO_STAND + 3);
          targetSkinRW
            .element(skinCount)
            .assign(
              vec4(axis.sub(forward.mul(slope)), offset.x.sub(slope.mul(offset.z.sub(sternumZ)))),
            );
        });
        If(inner.w.lessThan(0), () => {
          const local = tslMulMat4Point(frameRO, OFF_SPINE3_TO_STAND, skin).toVar();
          const lever = max(0, local.z.sub(sternumZ));
          const delta = slope.mul(lever).add(inner.x).sub(local.x).toVar();
          const side = inner.x.sign();
          const push = max(0, delta.mul(side)).mul(inner.w.negate()).toVar();
          skin.addAssign(frameRO.element(OFF_STAND_TO_SPINE3).xyz.mul(push.mul(side)));
          // Include the face tolerance even at zero pressure so cloth
          // and fine relief cannot cross the tangent on their own.
          indentation.assign(lever.greaterThan(0).select(push.add(abs(inner.x)), float(0)));
        });
      }
      // Interpolating displacements over the curved rest surface can
      // cross the plane even when every cage node is supported.
      skin.y.assign(max(0, skin.y));
      targetSkinRW.element(v).assign(vec4(skin, indentation));
      return undefined;
    })().compute(skinCount, DYN_WG) as unknown as THREE.ComputeNode;

    // The cage carries momentum. Restore contact lost when transferring
    // displacements to the skin, before computing strain or attachments.
    // Reuse both smoothing buffers. The site list contains no duplicates.
    const skinContact: THREE.ComputeNode[] = [];
    if (softMap.armSites.length > 16) {
      const sites = storage(topology.armSites, "vec4").toReadOnly();
      const rawSites = softMap.armSites;
      const count = rawSites.length / 4 - 4;
      const { thickness, smoothing, connected, separate, near2, far2, chestShare } = SKIN_CONTACT;
      const curvature = patchCurvature(rig.radii.arm);

      // Build contiguous per-group workgroup dispatch map shared by both `sample` and `restore`
      // so `sample` precomputes exact 4D `(minXYZ, minW)` / `(maxXYZ, maxW)` tile bounds into
      // the unused tail of `dispA`/`dispB` (`[count..count+wgCursor)`) with zero extra bindings.
      const TILE = 128;
      const groupRanges: {
        myStart: number;
        myEnd: number;
        wgStart: number;
        wgEnd: number;
        gIdx: number;
      }[] = [];
      const groupWgStart = new Int32Array(4);
      let wgCursor = 0;
      for (let g = 0; g < 4; g++) {
        let lo = count;
        let hi = 0;
        for (let i = 0; i < count; i++) {
          if (rawSites[4 * (i + 4) + 3] === g) {
            if (i < lo) lo = i;
            if (i + 1 > hi) hi = i + 1;
          }
        }
        if (hi > lo) {
          groupWgStart[g] = wgCursor;
          const startWg = wgCursor;
          wgCursor += Math.ceil((hi - lo) / TILE);
          groupRanges.push({ myStart: lo, myEnd: hi, wgStart: startWg, wgEnd: wgCursor, gIdx: g });
        }
      }
      const maxGroupWgs = groupRanges.reduce((m, gr) => Math.max(m, gr.wgEnd - gr.wgStart), 0);
      const hasTileBounds = count + wgCursor <= skinCount && maxGroupWgs <= 32;
      const useSubgroupReduce = hasTileBounds && topology.subgroupMinSize >= 16;

      const sample = (smoothed: boolean) => {
        const wgMin = hasTileBounds ? workgroupArray("vec4", TILE) : null;
        const wgMax = hasTileBounds ? workgroupArray("vec4", TILE) : null;
        return Fn(() => {
          const lane = localId.x;
          const wg = workgroupId.x;
          const myStart = uint(0).toVar();
          const myEnd = uint(0).toVar();
          const localWg = uint(0).toVar();
          for (let r = 0; r < groupRanges.length; r++) {
            const gr = groupRanges[r]!;
            const hit = wg.greaterThanEqual(uint(gr.wgStart)).and(wg.lessThan(uint(gr.wgEnd)));
            If(hit, () => {
              myStart.assign(uint(gr.myStart));
              myEnd.assign(uint(gr.myEnd));
              localWg.assign(wg.sub(uint(gr.wgStart)));
            });
          }
          const i = myStart
            .add(localWg.mul(uint(TILE)))
            .add(lane)
            .toVar();
          const active = i.lessThan(myEnd);
          const pMin = vec4(1e9).toVar();
          const pMax = vec4(-1e9).toVar();
          If(active, () => {
            const site = sites.element(i.add(uint(4))).toVar();
            const v = uint(site.x);
            const point = targetSkinRO.element(v).xyz.toVar();
            if (smoothed) {
              const mean = vec3(0).toVar();
              Loop(
                {
                  start: adjOffRO.element(v),
                  end: adjOffRO.element(v.add(uint(1))),
                  type: "uint",
                  condition: "<",
                },
                ({ i: k }: { i: N }) => {
                  mean.addAssign(
                    targetSkinRO.element(adjIdxRO.element(k)).xyz.mul(adjWtRO.element(k)),
                  );
                },
              );
              point.assign(mix(point, mean, smoothing));
            }
            const start = uint(sites.element(uint(site.w)).z).add(uint(OFF_CAPSULES));
            const shoulder = frameRO.element(start).xyz.toVar();
            const axis = frameRO
              .element(start.add(uint(1)))
              .xyz.sub(shoulder)
              .toVar();
            const r = point.sub(shoulder).toVar();
            const t = clamp(dot(axis, r).div(max(1e-8, dot(axis, axis))), 0, 1);
            const radial = r.sub(axis.mul(t)).toVar();
            const packed = vec4(point, radial.length()).toVar();
            dispARW.element(i).assign(packed);
            dispBRW.element(i).assign(vec4(radial, 0));
            pMin.assign(packed);
            pMax.assign(packed);
          });
          if (hasTileBounds && wgMin && wgMax) {
            if (useSubgroupReduce) {
              const sMin = subgroupMin(pMin).toVar();
              const sMax = subgroupMax(pMax).toVar();
              If(invocationSubgroupIndex.equal(uint(0)), () => {
                wgMin.element(subgroupIndex).assign(sMin);
                wgMax.element(subgroupIndex).assign(sMax);
              });
              workgroupBarrier();
              If(lane.equal(uint(0)), () => {
                const bMin = wgMin.element(uint(0)).toVar();
                const bMax = wgMax.element(uint(0)).toVar();
                Loop(
                  { name: "sg", start: uint(1), end: numSubgroups, type: "uint", condition: "<" },
                  ({ sg }: { sg: N }) => {
                    bMin.assign(min(bMin, wgMin.element(sg)));
                    bMax.assign(max(bMax, wgMax.element(sg)));
                  },
                );
                dispARW.element(uint(count).add(wg)).assign(bMin);
                dispBRW.element(uint(count).add(wg)).assign(bMax);
              });
            } else {
              wgMin.element(lane).assign(pMin);
              wgMax.element(lane).assign(pMax);
              workgroupBarrier();
              for (let stride = TILE >> 1; stride >= 1; stride >>= 1) {
                If(lane.lessThan(uint(stride)), () => {
                  wgMin
                    .element(lane)
                    .assign(min(wgMin.element(lane), wgMin.element(lane.add(uint(stride)))));
                  wgMax
                    .element(lane)
                    .assign(max(wgMax.element(lane), wgMax.element(lane.add(uint(stride)))));
                });
                workgroupBarrier();
              }
              If(lane.equal(uint(0)), () => {
                dispARW.element(uint(count).add(wg)).assign(wgMin.element(uint(0)));
                dispBRW.element(uint(count).add(wg)).assign(wgMax.element(uint(0)));
              });
            }
          }
          return undefined;
        })().compute([wgCursor, 1, 1], [TILE, 1, 1]) as unknown as THREE.ComputeNode;
      };

      const tilePeer = workgroupArray("vec4", TILE);
      const tileBox = hasTileBounds ? workgroupArray("vec4", 2) : null;
      const wgMask = hasTileBounds ? workgroupArray("uint", 1) : null;
      const restore = Fn(() => {
        const lane = localId.x;
        const wg = workgroupId.x;
        const gIdx = uint(0).toVar();
        const myStart = uint(0).toVar();
        const myEnd = uint(0).toVar();
        const localWg = uint(0).toVar();
        const peerWgStart = uint(0).toVar();
        for (let r = 0; r < groupRanges.length; r++) {
          const gr = groupRanges[r]!;
          const hit = wg.greaterThanEqual(uint(gr.wgStart)).and(wg.lessThan(uint(gr.wgEnd)));
          If(hit, () => {
            gIdx.assign(uint(gr.gIdx));
            myStart.assign(uint(gr.myStart));
            myEnd.assign(uint(gr.myEnd));
            localWg.assign(wg.sub(uint(gr.wgStart)));
            peerWgStart.assign(uint(groupWgStart[gr.gIdx ^ 1]!));
          });
        }
        const i = myStart
          .add(localWg.mul(uint(TILE)))
          .add(lane)
          .toVar();
        const active = i.lessThan(myEnd).toVar();
        const safeI = min(i, uint(count - 1)).toVar();
        const site = sites.element(safeI.add(uint(4))).toVar();
        const group = sites.element(gIdx).toVar();
        const peerStart = uint(group.x).toVar();
        const peerEnd = uint(group.y).toVar();
        const point = dispARO.element(safeI).toVar();
        const correction = float(0).toVar();
        const numTiles = peerEnd
          .sub(peerStart)
          .add(uint(TILE - 1))
          .div(uint(TILE))
          .toVar();
        const posSide = group.w.greaterThan(0);
        const runTile = (t: N, tileWg: N) => {
          const base = peerStart.add(t.mul(uint(TILE))).toVar();
          const loadJ = base.add(lane).toVar();
          If(loadJ.lessThan(peerEnd), () => {
            tilePeer.element(lane).assign(dispARO.element(loadJ));
          });
          if (hasTileBounds && tileBox) {
            If(lane.equal(uint(0)), () => {
              tileBox.element(uint(0)).assign(dispARO.element(uint(count).add(tileWg)));
              tileBox.element(uint(1)).assign(dispBRO.element(uint(count).add(tileWg)));
            });
          }
          workgroupBarrier();
          const tileLen = min(uint(TILE), peerEnd.sub(base)).toVar();
          const runInner = () => {
            Loop(
              { name: "k", start: uint(0), end: tileLen, type: "uint", condition: "<" },
              ({ k }: { k: N }) => {
                const other = tilePeer.element(k).toVar();
                const dr = group.w.mul(point.w.sub(other.w)).toVar();
                If(dr.lessThan(thickness), () => {
                  const delta = point.xyz.sub(other.xyz).toVar();
                  const tangent = dot(delta, delta).sub(dr.mul(dr)).toVar();
                  If(tangent.lessThan(far2), () => {
                    const depth = float(thickness).sub(dr).sub(tangent.mul(curvature)).toVar();
                    If(depth.greaterThan(correction), () => {
                      const peer = sites.element(base.add(k).add(uint(4))).toVar();
                      const split = smoothstep(
                        connected,
                        separate,
                        group.w.mul(peer.z.sub(site.z)),
                      );
                      const proximity = float(1).sub(smoothstep(near2, far2, tangent));
                      correction.assign(
                        max(correction, depth.mul(split).mul(peer.y).mul(proximity)),
                      );
                    });
                  });
                });
              },
            );
          };
          If(active, () => {
            if (hasTileBounds && tileBox) {
              const tMin = tileBox.element(uint(0));
              const tMax = tileBox.element(uint(1));
              const laneMinDr = posSide.select(point.w.sub(tMax.w), tMin.w.sub(point.w));
              const laneHiDr = posSide.select(point.w.sub(tMin.w), tMax.w.sub(point.w));
              const laneNegDr = posSide.select(tMax.w.sub(point.w), point.w.sub(tMin.w));
              const laneMaxAbs = max(
                max(float(0), min(float(thickness), laneHiDr)),
                max(float(0), laneNegDr),
              ).toVar();
              const gap = max(vec3(0), max(tMin.xyz.sub(point.xyz), point.xyz.sub(tMax.xyz)));
              If(
                laneMinDr
                  .lessThan(thickness)
                  .and(dot(gap, gap).lessThan(float(far2).add(laneMaxAbs.mul(laneMaxAbs)))),
                runInner,
              );
            } else runInner();
          });
          workgroupBarrier();
        };
        if (hasTileBounds && wgMask) {
          // Precompute overlapping peer-tile bitmask once in lane 0 (1 uniform load total, 0 barriers for skipped tiles).
          If(lane.equal(uint(0)), () => {
            const myMin = dispARO.element(uint(count).add(wg)).toVar();
            const myMax = dispBRO.element(uint(count).add(wg)).toVar();
            const m = uint(0).toVar();
            Loop(
              { name: "t", start: uint(0), end: numTiles, type: "uint", condition: "<" },
              ({ t }: { t: N }) => {
                const tw = peerWgStart.add(t);
                const bMin = dispARO.element(uint(count).add(tw)).toVar();
                const bMax = dispBRO.element(uint(count).add(tw)).toVar();
                const minDr = posSide.select(myMin.w.sub(bMax.w), bMin.w.sub(myMax.w));
                const hiDr = posSide.select(myMax.w.sub(bMin.w), bMax.w.sub(myMin.w));
                const negDr = posSide.select(bMax.w.sub(myMin.w), myMax.w.sub(bMin.w));
                const maxAbsDr = max(
                  max(float(0), min(float(thickness), hiDr)),
                  max(float(0), negDr),
                ).toVar();
                const wgGap = max(vec3(0), max(myMin.xyz.sub(bMax.xyz), bMin.xyz.sub(myMax.xyz)));
                If(
                  minDr
                    .lessThan(thickness)
                    .and(dot(wgGap, wgGap).lessThan(float(far2).add(maxAbsDr.mul(maxAbsDr)))),
                  () => {
                    m.assign(m.bitOr(uint(1).shiftLeft(t)));
                  },
                );
              },
            );
            wgMask.element(uint(0)).assign(m);
          });
          const rem = workgroupUniformLoad(wgMask.element(uint(0))).toVar();
          const hits = countOneBits(rem).toVar();
          Loop({ name: "it", start: uint(0), end: hits, type: "uint", condition: "<" }, () => {
            const t = countTrailingZeros(rem).toVar();
            rem.assign(rem.bitAnd(rem.sub(uint(1))));
            runTile(t, peerWgStart.add(t));
          });
        } else {
          Loop(
            { name: "t", start: uint(0), end: numTiles, type: "uint", condition: "<" },
            ({ t }: { t: N }) => {
              runTile(t, peerWgStart.add(t));
            },
          );
        }
        If(active, () => {
          const share = group.w.greaterThan(0).select(float(chestShare), float(1 - chestShare));
          const scale = group.w
            .mul(share)
            .mul(min(rig.radii.arm, correction.mul(site.y)))
            .div(max(1e-8, point.w));
          const v = uint(site.x);
          const p = targetSkinRW.element(v).xyz.add(dispBRO.element(safeI).xyz.mul(scale));
          targetSkinRW.element(v).assign(vec4(p.x, max(0, p.y), p.z, targetSkinRW.element(v).w));
        });
        return undefined;
      })().compute([wgCursor, 1, 1], [TILE, 1, 1]) as unknown as THREE.ComputeNode;
      skinContact.push(sample(false), restore, sample(true), restore);
    }

    // 8. Exact per-edge skin strain (stretch, compress) + principal 3D tension angle in rest tangent plane (7 buffers).
    const strainPass = Fn(() => {
      const v = instanceIndex;
      const p = targetSkinRO.element(v).xyz.toVar();
      const rp = tplRestRO.element(v).xyz.toVar();
      const rn = normalize(tplNormRO.element(v).xyz).toVar();
      const s = adjOffRO.element(v);
      const e = adjOffRO.element(v.add(uint(1)));
      const deg = e.sub(s);
      const sumR = float(0).toVar();
      const minRatio = float(2).toVar();
      const maxRatio = float(0).toVar();
      const bestEdge = vec3(0, 1, 0).toVar();
      Loop({ start: s, end: e, type: "uint", condition: "<" }, ({ i }: { i: N }) => {
        const nb = adjIdxRO.element(i);
        const l = targetSkinRO.element(nb).xyz.sub(p).length();
        const r = l.div(adjRestLenRO.element(i)).toVar();
        sumR.addAssign(r);
        minRatio.assign(min(minRatio, r));
        If(r.greaterThan(maxRatio), () => {
          maxRatio.assign(r);
          bestEdge.assign(tplRestRO.element(nb).xyz.sub(rp));
        });
      });
      const meanR = sumR.div(max(deg.toFloat(), 1));
      const stretch = clamp(max(meanR.sub(1.018), maxRatio.sub(1.05).mul(0.7)).div(0.2), 0, 1);
      const compress = clamp(
        max(float(0.982).sub(meanR), float(0.945).sub(minRatio).mul(0.75)).div(0.2),
        0,
        1,
      );
      // Project principal stretched edge onto rest tangent plane and write frame-independent, sign-free
      // 3D symmetric rank-1 nematic tensor `w * (d ⊗ d)` across `targetStrain` & `targetStrainDir` (8 buffers exact).
      const tRaw = bestEdge.sub(rn.mul(dot(bestEdge, rn))).toVar();
      const tLen = tRaw.length().toVar();
      const fallbackAxis = abs(rn.y)
        .lessThan(0.92)
        .select(vec3(0, 1, 0), vec3(1, 0, 0));
      const d = tLen
        .greaterThan(1e-6)
        .select(tRaw.div(max(tLen, 1e-6)), normalize(cross(fallbackAxis, rn)))
        .toVar();
      const dirW = smoothstep(0.005, 0.08, stretch).toVar();
      // Subtract mzz I. An isotropic term cannot rotate the principal
      // axis, even after linear subdivision and tangent projection. This
      // leaves a channel for pose-dependent sky visibility.
      const zz = d.z.mul(d.z);
      targetStrainRW
        .element(v)
        .assign(
          vec4(stretch, compress, dirW.mul(d.x.mul(d.x).sub(zz)), dirW.mul(d.y.mul(d.y).sub(zz))),
        );
      targetStrainDirRW
        .element(v)
        .assign(
          vec4(
            dirW.mul(d.x.mul(d.y)),
            dirW.mul(d.y.mul(d.z)),
            dirW.mul(d.z.mul(d.x)),
            tplNormRO.element(v).w,
          ),
        );
      return undefined;
    })().compute(skinCount, DYN_WG) as unknown as THREE.ComputeNode;

    // 9. Derive exact live 4×4 delta matrix + viscoelastic nipple-areola tissue physics (6 buffers <= 8 limit).
    // Driven by `sim/nipple.ts`: gravity/inertial cantilever bend, firmness-driven axial resistance,
    // subareolar cushion compliance, Poisson radial bulge, and Coulomb sliding friction against palms,
    // upper-arm/thigh capsules, opposing breast medial contact plane, and floor.
    const nippleFramePass = Fn(() => {
      const side = instanceIndex;
      const relief = side.equal(uint(0)).select(areolaRelief[0], areolaRelief[1]).toVar();
      const areolaLift = relief.y.sub(relief.z).toVar();
      const refBase = side.mul(uint(6));
      const range = nippleRefRO.element(refBase).toVar();
      const extra = nippleRefRO.element(refBase.add(uint(5))).toVar();
      const start = uint(range.x).toVar();
      const origin = targetSkinRW.element(uint(nippleStencilRO.element(start).x)).xyz.toVar();
      const P = vec3(0).toVar();
      const u1 = vec3(0).toVar();
      const u2 = vec3(0).toVar();
      Loop({ start, end: uint(range.y), type: "uint", condition: "<" }, ({ i }: { i: N }) => {
        const row = nippleStencilRO.element(i).toVar();
        const d = targetSkinRW.element(uint(row.x)).xyz.sub(origin).toVar();
        P.addAssign(d.mul(row.y));
        u1.addAssign(d.mul(row.z));
        u2.addAssign(d.mul(row.w));
      });
      P.addAssign(origin);
      const e1 = normalize(u1.add(vec3(1e-12, 0, 0))).toVar();
      const Nv = normalize(cross(u1, u2).add(vec3(0, 0, 1e-16))).toVar();
      const e2 = cross(Nv, e1).toVar();

      // Carry local skin stretch/shear into the attachment while preserving volume.
      const U = e1.toVar();
      const V = e2.toVar();
      const W = Nv.toVar();
      const liveSx = float(1).toVar();
      const liveSy = float(1).toVar();
      const liveShear = float(0).toVar();
      const liveSz = float(1).toVar();
      if (rig.trunkField) {
        const sx = clamp(dot(u1, e1), 0.8, 1.25).toVar();
        const sy = clamp(dot(u2, e2), 0.8, 1.25).toVar();
        const shear = clamp(dot(u2, e1), -0.22, 0.22).toVar();
        const sz = float(1).div(sx.mul(sy)).toVar();
        liveSx.assign(sx);
        liveSy.assign(sy);
        liveShear.assign(shear);
        liveSz.assign(sz);
        U.assign(e1.mul(sx));
        V.assign(e2.mul(sy).add(e1.mul(shear)));
        W.assign(Nv.mul(sz));
        P.addAssign(Nv.mul(sz.oneMinus()).mul(areolaLift));
      }

      // Live world position of the papilla root on the displaced areola surface.
      const pRoot = P.add(W.mul(areolaLift.add(extra.w))).toVar();
      const stBase = side.mul(uint(7));
      const prevRoot4 = nippleStateRW.element(stBase).toVar();
      const prevVel4 = nippleStateRW.element(stBase.add(uint(1))).toVar();
      const def4 = nippleStateRW.element(stBase.add(uint(2))).toVar();
      const defVel4 = nippleStateRW.element(stBase.add(uint(3))).toVar();
      const prevE1_4 = nippleStateRW.element(stBase.add(uint(4))).toVar();
      const prevNv_4 = nippleStateRW.element(stBase.add(uint(5))).toVar();
      const prevStrain4 = nippleStateRW.element(stBase.add(uint(6))).toVar();

      const pOff = uint(OFF_NIPPLE_PHYS).add(side.mul(uint(2)));
      const pA = frameRO.element(pOff).toVar(); // (height, radius, omegaFlex, omegaAxial)
      const pB = frameRO.element(pOff.add(uint(1))).toVar(); // (zeta, inertiaGain, cushionGain, omegaCushion)
      const height = max(float(0.0005), pA.x.mul(liveSz)).toVar();
      const radius = max(float(0.0022), pA.y).toVar();
      const omegaFlex = max(float(12), pA.z).toVar();
      const omegaAxial = max(float(16), pA.w).toVar();
      const zeta = clamp(pB.x, 0.45, 0.92).toVar();
      const inertiaGain = pB.y.toVar();
      const cushionGain = pB.z.toVar();
      const cushionHeight = max(float(0), areolaLift).toVar();
      const rise = (length: N) => cushionHeight.add(length).mul(CUSHION.travel);

      const isRebase = frameRO
        .element(OFF_SUBSTEP)
        .y.lessThan(0.5)
        .or(prevRoot4.w.lessThan(0.5))
        .toVar();
      const isLive = frameRO
        .element(OFF_SUBSTEP)
        .y.greaterThanEqual(0.5)
        .and(prevRoot4.w.greaterThanEqual(0.5))
        .toVar();
      const writeXform = frameRO.element(OFF_SUBSTEP).z.greaterThan(0.5).or(isRebase).toVar();
      const bendU = def4.x.toVar();
      const bendV = def4.y.toVar();
      const compressN = def4.z.toVar();
      const cushionN = def4.w.toVar();
      const velBendU = defVel4.x.toVar();
      const velBendV = defVel4.y.toVar();
      const velCompN = defVel4.z.toVar();
      const velCushN = defVel4.w.toVar();

      const prevRootPos = isRebase.select(pRoot, prevRoot4.xyz).toVar();
      const prevE1 = isRebase.select(e1, prevE1_4.xyz).toVar();
      const prevNv = isRebase.select(Nv, prevNv_4.xyz).toVar();
      const prevE2 = cross(prevNv, prevE1).toVar();
      const prevSx = isRebase.select(liveSx, prevStrain4.x).toVar();
      const prevSy = isRebase.select(liveSy, prevStrain4.y).toVar();
      const prevShear = isRebase.select(liveShear, prevStrain4.z).toVar();
      const prevSz = isRebase.select(liveSz, prevStrain4.w).toVar();
      const invDt = clamp(frameRO.element(OFF_TIME).w, 30, 240).toVar();
      const dt = float(1).div(invDt).toVar();
      const vRoot = vec3(0).toVar();
      const aRoot = vec3(0).toVar();
      const fU = float(0).toVar();
      const fV = float(0).toVar();
      const fN = float(0).toVar();

      const medPlane = targetSkinRW.element(uint(skinCount)).toVar();
      const currFwd0 = frameRO.element(OFF_STAND_TO_SPINE3 + 2).xyz;
      const currSlope = rig.female ? dot(medPlane.xyz, currFwd0).negate().toVar() : float(0);
      const prevSlope = isRebase.select(currSlope, prevE1_4.w).toVar();

      If(isRebase, () => {
        bendU.assign(0);
        bendV.assign(0);
        compressN.assign(0);
        cushionN.assign(0);
        velBendU.assign(0);
        velBendV.assign(0);
        velCompN.assign(0);
        velCushN.assign(0);
        nippleStateRW.element(stBase).assign(vec4(pRoot, 1));
        nippleStateRW.element(stBase.add(uint(1))).assign(vec4(0));
      }).Else(() => {
        vRoot.assign(clamp(pRoot.sub(prevRootPos).mul(invDt), vec3(-4), vec3(4)));
        aRoot.assign(clamp(vRoot.sub(prevVel4.xyz).mul(invDt), vec3(-45), vec3(45)));
        nippleStateRW.element(stBase).assign(vec4(pRoot, 1));
        nippleStateRW.element(stBase.add(uint(1))).assign(vec4(vRoot, 0));

        // Delta gravity relative to standing equilibrium + live root inertial acceleration.
        const dgU = float(-GRAVITY).mul(e1.y).sub(range.z);
        const dgV = float(-GRAVITY).mul(e2.y).sub(range.w);
        const dgN = float(-GRAVITY).mul(Nv.y).sub(extra.x);
        fU.assign(dgU.sub(dot(aRoot, e1)).mul(inertiaGain));
        fV.assign(dgV.sub(dot(aRoot, e2)).mul(inertiaGain));
        fN.assign(
          dgN.sub(dot(aRoot, Nv)).mul(cushionGain).mul(cushionHeight).mul(CUSHION.inertiaPerMetre),
        );
      });
      nippleStateRW.element(stBase.add(uint(4))).assign(vec4(e1, currSlope));
      nippleStateRW.element(stBase.add(uint(5))).assign(vec4(Nv, 0));
      nippleStateRW.element(stBase.add(uint(6))).assign(vec4(liveSx, liveSy, liveShear, liveSz));

      const subDt = dt.div(float(NIPPLE_SUBSTEPS)).toVar();
      const kFlex = omegaFlex.mul(omegaFlex).toVar();
      const cFlex = zeta.mul(omegaFlex).mul(2).toVar();
      const kAxial = omegaAxial.mul(omegaAxial).toVar();
      const denomAxial = float(1)
        .add(min(float(0.95), zeta.add(0.08)).mul(omegaAxial).mul(subDt).mul(2))
        .add(kAxial.mul(subDt).mul(subDt))
        .toVar();
      const omegaCush = max(float(CUSHION.minRate), pB.w).toVar();
      const kCush = omegaCush.mul(omegaCush).toVar();
      const maxSink = cushionGain
        .mul(CUSHION.extraSink)
        .add(CUSHION.travel)
        .mul(cushionHeight)
        .add(CUSHION.baseGive)
        .toVar();
      const cushFrac = cushionGain.mul(kAxial).div(kAxial.add(kCush)).toVar();
      const denomCush = float(1)
        .add(omegaCush.mul(subDt).mul(1.36))
        .add(kCush.mul(subDt).mul(subDt))
        .toVar();
      const compliance = clamp(float(2600).div(kAxial.add(2600)), 0.12, 0.88).toVar();
      const flexCompliance = clamp(float(2200).div(kFlex.add(2200)), 0.14, 0.88).toVar();
      const sideSign = extra.y;

      const applyContact = (
        cNorm: N,
        depth: N,
        obsVel: N,
        sU: N,
        sV: N,
        sN: N,
        vTipFrame: N,
        subH: N,
      ) => {
        If(depth.greaterThan(0), () => {
          const clampedD = min(depth, float(0.012)).toVar();
          const push = clampedD.mul(compliance).toVar();
          const latPush = clampedD.mul(flexCompliance).toVar();
          const cnU = dot(cNorm, sU);
          const cnV = dot(cNorm, sV);
          const cnN = dot(cNorm, sN).toVar();
          If(cnN.lessThan(-0.05), () => {
            const effH = max(float(0.0005), subH).toVar();
            const axialPen = cnN.negate().mul(clampedD).toVar();
            const tipRoom = float(NIPPLE_MAX_COMPRESS).sub(compressN).mul(effH);
            const baseStep = cushionGain
              .greaterThan(0.02)
              .select(
                min(
                  max(float(0), maxSink.add(cushionN)),
                  max(axialPen.mul(cushFrac), axialPen.sub(tipRoom)),
                ),
                float(0),
              )
              .toVar();
            cushionN.subAssign(baseStep);
            compressN.assign(
              clamp(compressN.add(axialPen.sub(baseStep).div(effH)), 0, NIPPLE_MAX_COMPRESS),
            );
            velCompN.assign(max(float(0), velCompN));
            velCushN.assign(min(float(0), velCushN));
          });
          bendU.addAssign(cnU.mul(latPush));
          bendV.addAssign(cnV.mul(latPush));
          // Remove inward cantilever velocity into the contact surface (matching normal non-penetration).
          const cnLat2 = cnU.mul(cnU).add(cnV.mul(cnV)).toVar();
          If(cnLat2.greaterThan(1e-6), () => {
            const vnBend = velBendU.mul(cnU).add(velBendV.mul(cnV)).toVar();
            If(vnBend.lessThan(0), () => {
              const s = vnBend.div(cnLat2);
              velBendU.subAssign(cnU.mul(s));
              velBendV.subAssign(cnV.mul(s));
            });
          });

          // Coulomb tangential sliding friction (`SKIN_FRICTION = 0.42`); skipped on zero-velocity reset.
          If(isLive, () => {
            const tipVel = vTipFrame.add(sU.mul(velBendU)).add(sV.mul(velBendV));
            const relV = obsVel.sub(tipVel).toVar();
            const relVn = dot(relV, cNorm);
            const tanD = relV.sub(cNorm.mul(relVn)).mul(subDt).toVar();
            const tanLen = tanD.length().toVar();
            If(tanLen.greaterThan(1e-7), () => {
              const maxDrag = push.mul(SKIN_FRICTION).mul(float(0.65).add(compliance.mul(0.55)));
              const dSlide = tanD.mul(min(float(1), maxDrag.div(tanLen))).toVar();
              const dU = dot(dSlide, sU).toVar();
              const dV = dot(dSlide, sV).toVar();
              bendU.addAssign(dU);
              bendV.addAssign(dV);
              velBendU.assign(mix(velBendU, dU.div(subDt), 0.35));
              velBendV.assign(mix(velBendV, dV.div(subDt), 0.35));
            });
          });
        });
      };

      const prevCapOff = OFF_PREV_CONTACT + (OFF_CAPSULES - OFF_SPINE3_TO_STAND);
      const prevStandToSpine3Off = OFF_PREV_CONTACT + (OFF_STAND_TO_SPINE3 - OFF_SPINE3_TO_STAND);

      const runSubstep = (sub: number) => {
        const alpha =
          sub === 0
            ? isRebase.select(float(1), float(1 / NIPPLE_SUBSTEPS)).toVar()
            : float((sub + 1) / NIPPLE_SUBSTEPS);
        const sxA = mix(prevSx, liveSx, alpha).toVar();
        const syA = mix(prevSy, liveSy, alpha).toVar();
        const shearA = mix(prevShear, liveShear, alpha).toVar();
        const szA = mix(prevSz, liveSz, alpha).toVar();
        const subH = max(float(0.0005), pA.x.mul(szA)).toVar();
        const subMaxBend = subH.mul(NIPPLE_MAX_BEND_RATIO).toVar();

        If(isLive, () => {
          // 1. Implicit Kelvin-Voigt viscoelastic step with progressive hyperelastic stiffening
          // (time-integrated so steady equilibrium velocity is strictly 0 across all frame rates).
          const bendMag0 = sqrt(bendU.mul(bendU).add(bendV.mul(bendV)));
          const strainR = subMaxBend
            .greaterThan(1e-6)
            .select(bendMag0.div(subMaxBend), float(0))
            .toVar();
          const kEff = kFlex.mul(float(1).add(strainR.mul(strainR).mul(2.5))).toVar();
          const denomFlex = float(1).add(cFlex.mul(subDt)).add(kEff.mul(subDt).mul(subDt)).toVar();
          velBendU.assign(
            clamp(velBendU.add(fU.sub(kEff.mul(bendU)).mul(subDt)).div(denomFlex), -1.2, 1.2),
          );
          velBendV.assign(
            clamp(velBendV.add(fV.sub(kEff.mul(bendV)).mul(subDt)).div(denomFlex), -1.2, 1.2),
          );
          bendU.addAssign(velBendU.mul(subDt));
          bendV.addAssign(velBendV.mul(subDt));

          velCompN.assign(
            clamp(velCompN.sub(kAxial.mul(compressN).mul(subDt)).div(denomAxial), -24, 24),
          );
          compressN.assign(clamp(compressN.add(velCompN.mul(subDt)), 0, NIPPLE_MAX_COMPRESS));

          velCushN.assign(
            clamp(velCushN.add(fN.sub(kCush.mul(cushionN)).mul(subDt)).div(denomCush), -0.8, 0.8),
          );
          cushionN.assign(clamp(cushionN.add(velCushN.mul(subDt)), maxSink.negate(), rise(subH)));
        });

        // Keep the probe's forward extent at the tip, relative to the
        // translated collar even when it sinks behind the unloaded root.
        const subRoot = mix(prevRootPos, pRoot, alpha).toVar();
        const subNv = normalize(mix(prevNv, Nv, alpha).add(vec3(0, 0, 1e-12))).toVar();
        const rawSubE1 = mix(prevE1, e1, alpha);
        const subE1 = normalize(
          rawSubE1.sub(subNv.mul(dot(rawSubE1, subNv))).add(vec3(1e-12, 0, 0)),
        ).toVar();
        const subE2 = cross(subNv, subE1).toVar();

        const sAx = max(float(0.45), float(1).sub(compressN)).toVar();
        const bulgeLive = clamp(
          float(1).div(sqrt(max(float(0.42), float(1).sub(compressN)))),
          1,
          NIPPLE_MAX_BULGE,
        ).toVar();
        const cShift = clamp(cushionN, maxSink.negate(), rise(subH)).toVar();
        const bend2 = bendU.mul(bendU).add(bendV.mul(bendV));
        const foreshort = bend2.div(subH).mul(-0.22);
        const tipApexH = max(float(0.0002), subH.mul(sAx).add(foreshort)).toVar();
        const rLat = radius.mul(0.65).mul(bulgeLive).toVar();
        const rAx = min(rLat, tipApexH).toVar();
        const probeOffN = cShift.add(tipApexH.sub(rAx)).toVar();
        const tip = subRoot
          .add(subNv.mul(probeOffN))
          .add(subE1.mul(bendU))
          .add(subE2.mul(bendV))
          .toVar();

        // Rigid attachment-frame angular sweep velocity at the offset probe (zero slip under rigid torso rotation).
        const vTipFrame = vRoot
          .add(
            e1
              .sub(prevE1)
              .mul(bendU)
              .add(e2.sub(prevE2).mul(bendV))
              .add(Nv.sub(prevNv).mul(probeOffN))
              .mul(invDt),
          )
          .toVar();
        // Directional ellipsoidal support matching interpolated attachment stretch/shear `(sxA, syA, shearA)`.
        const rLatMax = rLat.mul(max(sxA, syA).add(abs(shearA))).toVar();
        const maxSupp = max(rAx, rLatMax).toVar();
        const subUStr = subE1.mul(sxA).toVar();
        const subVStr = subE2.mul(syA).add(subE1.mul(shearA)).toVar();
        const supportR = (cNorm: N) => {
          const cU = dot(cNorm, subUStr);
          const cV = dot(cNorm, subVStr);
          const cN = dot(cNorm, subNv);
          return sqrt(
            rAx
              .mul(rAx)
              .mul(cN.mul(cN))
              .add(rLat.mul(rLat).mul(cU.mul(cU).add(cV.mul(cV)))),
          );
        };

        // A. Both moving palms (exact rounded pad support & moving palm surface velocity).
        for (let hand = 0; hand < 2; hand++) {
          const o = uint(OFF_PALMS + (hand * HAND_FLOATS) / 4);
          const k = o.add(uint(PALM_FLOATS / 4));
          const beforeC = frameRO.element(o).toVar();
          const currC = frameRO.element(k).toVar();
          const delta = tip.sub(mix(beforeC.xyz, currC.xyz, alpha)).toVar();
          If(dot(delta, delta).lessThanEqual(0.14 ** 2), () => {
            const oldN = frameRO.element(o.add(uint(2))).xyz.toVar();
            const currN = frameRO.element(k.add(uint(2))).toVar();
            const pNorm = normalize(mix(oldN, currN.xyz, alpha).add(vec3(0, 0, 1e-12))).toVar();
            const rSupp = supportR(pNorm).toVar();
            const gap = dot(pNorm, delta).toVar();
            If(
              gap
                .greaterThanEqual(currC.w.negate())
                .and(gap.lessThanEqual(currN.w.mul(1.4).add(rSupp))),
              () => {
                const oldU = frameRO.element(o.add(uint(1))).xyz.toVar();
                const currU = frameRO.element(k.add(uint(1))).toVar();
                const along = dot(mix(oldU, currU.xyz, alpha), delta).toVar();
                const u = along.div(max(float(1e-4), currU.w)).toVar();
                const oldV = frameRO.element(o.add(uint(3))).xyz.toVar();
                const currV = frameRO.element(k.add(uint(3))).toVar();
                const across = dot(mix(oldV, currV.xyz, alpha), delta).toVar();
                const v = across.div(max(float(1e-4), currC.w)).toVar();
                const u2 = u.mul(u);
                const v2 = v.mul(v);
                const sup = sqrt(max(float(0), float(1).sub(u2.mul(u2)).sub(v2.mul(v2)))).toVar();
                If(sup.greaterThan(0), () => {
                  const depth = currN.w
                    .mul(float(1).sub(u.mul(PALM.taper)))
                    .mul(sup)
                    .add(rSupp)
                    .sub(gap)
                    .toVar();
                  If(depth.greaterThan(0), () => {
                    const obsV = currC.xyz
                      .sub(beforeC.xyz)
                      .add(currU.xyz.sub(oldU).mul(along))
                      .add(currN.xyz.sub(oldN).mul(gap))
                      .add(currV.xyz.sub(oldV).mul(across))
                      .mul(invDt);
                    applyContact(pNorm, depth, obsV, subE1, subE2, subNv, vTipFrame, subH);
                  });
                });
              },
            );
          });
        }

        // B. Upper-arm & thigh limb capsules with live capsule velocity for brushing friction.
        const armBase = frameRO.element(OFF_RADII).x;
        const thighBase = frameRO.element(OFF_RADII).y;
        const capPairs: readonly (readonly [number, number, N])[] = [
          [0, 1, armBase],
          [2, 3, armBase],
          [4, 5, thighBase],
          [7, 8, thighBase],
        ];
        for (const [ia, ib, capBase] of capPairs) {
          const pA0 = frameRO.element(uint(prevCapOff + ia)).xyz.toVar();
          const cA0 = frameRO.element(uint(OFF_CAPSULES + ia)).xyz.toVar();
          const pB0 = frameRO.element(uint(prevCapOff + ib)).xyz.toVar();
          const cB0 = frameRO.element(uint(OFF_CAPSULES + ib)).xyz.toVar();
          const aPt = mix(pA0, cA0, alpha).toVar();
          const bPt = mix(pB0, cB0, alpha).toVar();
          const ab = bPt.sub(aPt).toVar();
          const t = clamp(dot(tip.sub(aPt), ab).div(max(float(1e-8), dot(ab, ab))), 0, 1).toVar();
          const closest = aPt.add(ab.mul(t));
          const diff = tip.sub(closest).toVar();
          const d2 = dot(diff, diff).toVar();
          const maxRad = capBase.add(maxSupp);
          If(d2.lessThan(maxRad.mul(maxRad)).and(d2.greaterThan(1e-12)), () => {
            const dist = sqrt(d2);
            const cNorm = diff.div(dist).toVar();
            const depth = capBase.add(supportR(cNorm)).sub(dist).toVar();
            If(depth.greaterThan(0), () => {
              const obsV = mix(cA0.sub(pA0), cB0.sub(pB0), t).mul(invDt);
              applyContact(cNorm, depth, obsV, subE1, subE2, subNv, vTipFrame, subH);
            });
          });
        }

        // C. Opposing breast medial cleavage contact plane evaluated via endpoint torso-local coordinates
        // and interpolated cleavage slope at `alpha` (zero slip under arbitrary off-axis rigid rotation).
        if (rig.female) {
          const medActive = medPlane.xyz.length().greaterThan(0.5);
          const prevTipPt = prevRootPos
            .add(prevNv.mul(probeOffN))
            .add(prevE1.mul(bendU))
            .add(prevE2.mul(bendV));
          const currTipPt = pRoot.add(Nv.mul(probeOffN)).add(e1.mul(bendU)).add(e2.mul(bendV));
          const localTipPrev = tslMulMat4Point(frameRO, OFF_PREV_CONTACT, prevTipPt);
          const localTipCurr = tslMulMat4Point(frameRO, OFF_SPINE3_TO_STAND, currTipPt);
          const localTipA = mix(localTipPrev, localTipCurr, alpha).toVar();
          If(localTipA.z.greaterThan(extra.z).and(medActive), () => {
            const currAxis = frameRO.element(OFF_STAND_TO_SPINE3).xyz;
            const currFwd = frameRO.element(OFF_STAND_TO_SPINE3 + 2).xyz;
            const prevAxis = frameRO.element(prevStandToSpine3Off).xyz;
            const prevFwd = frameRO.element(prevStandToSpine3Off + 2).xyz;
            const slopeA = mix(prevSlope, currSlope, alpha).toVar();
            const planeLenA = sqrt(float(1).add(slopeA.mul(slopeA)));
            const signed = localTipA.x.sub(slopeA.mul(localTipA.z.sub(extra.z))).div(planeLenA);
            const cNorm = normalize(
              mix(prevAxis, currAxis, alpha)
                .sub(mix(prevFwd, currFwd, alpha).mul(slopeA))
                .add(vec3(1e-12, 0, 0)),
            )
              .mul(sideSign)
              .toVar();
            const depth = supportR(cNorm).sub(signed.mul(sideSign)).toVar();
            If(depth.greaterThan(0), () => {
              const currPlanePt = tslMulMat4Point(frameRO, OFF_STAND_TO_SPINE3, localTipA);
              const prevPlanePt = tslMulMat4Point(frameRO, prevStandToSpine3Off, localTipA);
              const planeVel = currPlanePt.sub(prevPlanePt).mul(invDt);
              applyContact(cNorm, depth, planeVel, subE1, subE2, subNv, vTipFrame, subH);
            });
          });
        }

        // D. Floor plane (`y = 0`).
        const floorNorm = vec3(0, 1, 0);
        const floorDepth = supportR(floorNorm).sub(tip.y).toVar();
        If(floorDepth.greaterThan(0), () => {
          applyContact(floorNorm, floorDepth, vec3(0), subE1, subE2, subNv, vTipFrame, subH);
        });

        // Hard safety boundary clamp ONLY when deflection actually exceeds `subMaxBend`.
        const bendMag = sqrt(bendU.mul(bendU).add(bendV.mul(bendV))).toVar();
        If(subMaxBend.lessThanEqual(1e-6), () => {
          bendU.assign(0);
          bendV.assign(0);
          velBendU.assign(0);
          velBendV.assign(0);
        }).Else(() => {
          If(bendMag.greaterThan(subMaxBend), () => {
            const rx = bendU.div(bendMag).toVar();
            const ry = bendV.div(bendMag).toVar();
            bendU.assign(rx.mul(subMaxBend));
            bendV.assign(ry.mul(subMaxBend));
            const outVel = velBendU.mul(rx).add(velBendV.mul(ry)).toVar();
            If(outVel.greaterThan(0), () => {
              velBendU.subAssign(rx.mul(outVel));
              velBendV.subAssign(ry.mul(outVel));
            });
          });
        });
      };

      runSubstep(0);
      for (let sub = 1; sub < NIPPLE_SUBSTEPS; sub++) {
        If(isLive, () => {
          runSubstep(sub);
        });
      }

      nippleStateRW.element(stBase.add(uint(2))).assign(vec4(bendU, bendV, compressN, cushionN));
      nippleStateRW
        .element(stBase.add(uint(3)))
        .assign(vec4(velBendU, velBendV, velCompN, velCushN));

      // Update displayed `nippleXform` + TAA history only on displayed frames or rebase (preserving TAA history across solve batches).
      If(writeXform, () => {
        const bulgeR = clamp(
          float(1).div(sqrt(max(float(0.42), float(1).sub(compressN)))),
          1,
          NIPPLE_MAX_BULGE,
        ).toVar();
        const invH = pA.x.greaterThan(0.0005).select(float(1).div(height), float(0)).toVar();

        // Pack 8 vec4s per side into the single `nippleXform` buffer (copying curr -> prev half first).
        const outBase = side.mul(uint(8));
        const halfCount = uint(this.nippleXform.count / 2);
        const writeSlot = (slot: number, val: N) => {
          const idx = outBase.add(uint(slot));
          const prevIdx = idx.add(halfCount);
          If(isRebase, () => {
            nippleXformRW.element(prevIdx).assign(val);
          }).Else(() => {
            nippleXformRW.element(prevIdx).assign(nippleXformRW.element(idx));
          });
          nippleXformRW.element(idx).assign(val);
        };

        const wSlots = [bendU, bendV, compressN, bulgeR];
        for (let col = 0; col < 4; col++) {
          const b = nippleRefRO.element(refBase.add(uint(1 + col)));
          const outCol = U.mul(b.x).add(V.mul(b.y)).add(W.mul(b.z)).add(P.mul(b.w));
          writeSlot(col, vec4(outCol, wSlots[col]!));
        }
        // Give the skin and the attached collar the very same translation.
        // The extra words follow the contact plane, outside all stencils.
        const shift = pA.x.greaterThan(0.0005).select(cushionN, float(0)).toVar();
        targetSkinRW.element(side.add(uint(skinCount + 1))).assign(vec4(Nv.mul(shift), 0));
        writeSlot(4, vec4(pRoot, shift));
        writeSlot(5, vec4(e1, invH));
        writeSlot(6, vec4(e2, 0));
        writeSlot(7, vec4(Nv, 0));
      });
      return undefined;
    })().compute([1, 1, 1], [2, 1, 1]) as unknown as THREE.ComputeNode;

    // Cached batched compute sequences (1 WebGPU command buffer submit per frame instead of ~205).
    // Keep coarse skin composition + `nippleFramePass` in every solve/rebase batch so nipple state,
    // contacts and rebases stay locked to exact batch `dt` while TAA history advances only on display.
    const skinPrep = [
      spreadPass,
      smooth1Pass,
      smooth2Pass,
      smooth1Pass,
      composeSkinPass,
      ...skinContact,
      nippleFramePass,
    ];
    const displayOnly = [
      strainPass,
      ...foldVisibility(
        topology.folds,
        clothed,
        targetSkinRO,
        targetStrainDirRW,
        this.dispAAttr,
        this.dispBAttr,
        topology.subgroupMinSize,
      ),
    ];
    const contactNormals = makeWallKinNormPass("contact");
    const schedule = (count: number, solve: THREE.ComputeNode[]) => {
      const stepped = [...solve, ...skinPrep];
      this.sequences.set(count, { solve: stepped, display: [...stepped, ...displayOnly] });
      if (count === 0) return;
      // Negative keys select the same integration with contact. Leave the
      // inactive path free of extra dispatches and all collision passes last.
      const pressed: THREE.ComputeNode[] = [];
      for (const pass of stepped) {
        if (pass === slidePass) pressed.push(this.pressure.volume);
        // Add the fine impression to the smoothed displacement. Composition
        // then enforces the same insertions and separation planes as at rest.
        if (pass === composeSkinPass) pressed.push(this.pressure.skin);
        pressed.push(pass === wallKinNormPass ? contactNormals : pass);
      }
      this.sequences.set(-count, { solve: pressed, display: [...pressed, ...displayOnly] });
    };
    for (let count = 1; count <= MAX_SUBSTEPS; count++) {
      schedule(count, [
        copyPrevPass,
        wallKinPosPass,
        wallKinNormPass,
        skinBasePass,
        extractKinCagePass,
        ...kinUnfoldStep,
        ...substepPasses(count),
      ]);
    }
    // A clip change or rejoin rebases the cage instead of integrating it.
    schedule(0, [
      wallKinPosPass,
      makeWallKinNormPass("rebase"),
      skinBasePass,
      extractKinCagePass,
      ...kinUnfoldSnap,
      copyPrevPass,
      rebaseCagePass,
      layerClampPass,
      ...rebaseRecovery,
      ...interfaceSolve,
    ]);
    const unique = new Set<THREE.ComputeNode>([
      patchPass,
      ...Array.from(this.sequences.values()).flatMap(({ display }) => display),
    ]);
    this.allPasses = [...unique];

    this.packFrameUniforms(standEval, 1 / 60, true, true);
  }

  /** Upload bone transforms, corrective drivers and contact geometry together. */
  private packFrameUniforms(
    pose: EvaluatedPose,
    dtFrame: number,
    rebase: boolean,
    display = true,
  ): number {
    this.pelvicFrame?.update(pose);
    const arr = this.frameArr;
    arr.set(pose.dualQuats, 0);
    arr.set(pose.drivers, 4 * OFF_DRIVERS);
    this.palms.update(pose, rebase);
    arr.set(this.palms.frames, 4 * OFF_PALMS);

    const saveContacts = () =>
      arr.copyWithin(4 * OFF_PREV_CONTACT, 4 * OFF_SPINE3_TO_STAND, 4 * OFF_TIME);
    if (!rebase) saveContacts();
    const spine3LiveInv = invertRigidMat4(pose.boneMatrices, this.jSpine3, this.scratchInvMat);
    mulMat4(this.spine3StandMat, 0, spine3LiveInv, 0, arr, 4 * OFF_SPINE3_TO_STAND);
    mulMat4(
      pose.boneMatrices,
      16 * this.jSpine3,
      this.spine3StandInv,
      0,
      arr,
      4 * OFF_STAND_TO_SPINE3,
    );

    const joints = this.capJoints;
    arr.set(
      medialPlanes(
        pose,
        this.jHips,
        joints[4]!,
        joints[5]!,
        joints[7]!,
        joints[8]!,
        this.scratchMedial,
      ),
      4 * OFF_PELVIS,
    );

    const wj = pose.worldJoints;
    for (let c = 0; c < this.capJoints.length; c++) {
      const j = this.capJoints[c]!;
      const o = 4 * (OFF_CAPSULES + c);
      arr[o] = wj[3 * j]!;
      arr[o + 1] = wj[3 * j + 1]!;
      arr[o + 2] = wj[3 * j + 2]!;
      arr[o + 3] = 0;
    }

    if (rebase) saveContacts();
    const clampedFrame = Math.min(1 / 30, Math.max(1 / 240, dtFrame));
    const substeps = motionSubsteps(clampedFrame);
    const dtSub = clampedFrame / substeps;
    const invDt2 = 1 / (dtSub * dtSub);
    const oT = 4 * OFF_TIME;
    arr[oT] = dtSub;
    arr[oT + 1] = invDt2;
    arr[oT + 2] = this.rig.compression;
    arr[oT + 3] = 1 / clampedFrame;

    const oS = 4 * OFF_SUBSTEP;
    arr[oS] = rebase ? 0 : 1 / substeps;
    arr[oS + 1] = rebase ? 0 : substeps;
    arr[oS + 2] = display || rebase ? 1 : 0;
    arr[oS + 3] = 0;

    const { radii, trunkField } = this.rig;
    const oR = 4 * OFF_RADII;
    arr[oR] = radii.arm;
    arr[oR + 1] = radii.thigh;
    arr[oR + 2] = radii.shin;
    arr[oR + 3] = trunkField !== null ? 1 : 0;

    const oF0 = 4 * OFF_FIELD0;
    const oF1 = 4 * OFF_FIELD1;
    if (trunkField !== null) {
      arr[oF0] = trunkField.x0;
      arr[oF0 + 1] = trunkField.y0;
      arr[oF0 + 2] = 1 / trunkField.cell;
      arr[oF0 + 3] = trunkField.w;
      arr[oF1] = trunkField.h;
    } else {
      arr[oF0] = 0;
      arr[oF0 + 1] = 0;
      arr[oF0 + 2] = 1;
      arr[oF0 + 3] = 1;
      arr[oF1] = 1;
    }
    arr[oF1 + 1] = rebase
      ? RECOVERY.pose.maxStep
      : Math.min(RECOVERY.pose.repairStep, 0.18 * clampedFrame);
    arr[oF1 + 2] = 0.18 * clampedFrame;
    arr[oF1 + 3] = Math.exp(-4.0 * clampedFrame);
    this.frameAttr.needsUpdate = true;
    return substeps;
  }

  /** Updates live per-side nipple-areola firmness, dimensions and cushion compliance without rebuilding the rig. */
  setNipplePhysics(left: NipplePhysicsParams, right: NipplePhysicsParams): void {
    const arr = this.frameArr;
    const write = (side: number, p: NipplePhysicsParams) => {
      const o = 4 * (OFF_NIPPLE_PHYS + 2 * side);
      arr[o] = p.height;
      arr[o + 1] = p.radius;
      arr[o + 2] = p.omegaFlex;
      arr[o + 3] = p.omegaAxial;
      arr[o + 4] = p.zeta;
      arr[o + 5] = p.inertiaGain;
      arr[o + 6] = p.cushionGain;
      arr[o + 7] = p.omegaCushion;
    };
    write(0, left);
    write(1, right);
    this.frameAttr.needsUpdate = true;
  }

  /** Submit one batch, with the visible surface only on the last batch of a frame. */
  step(
    renderer: THREE.WebGPURenderer,
    pose: EvaluatedPose,
    dtFrame: number,
    rebase: boolean,
    display: boolean,
    load?: Load,
    batch?: THREE.ComputeNode[],
  ): void {
    const count = this.packFrameUniforms(pose, dtFrame, rebase, display);
    this.pressure.apply(rebase ? undefined : load);
    const sequence = this.sequences.get(rebase ? 0 : load ? -count : count)!;
    const passes = display ? sequence.display : sequence.solve;
    if (batch !== undefined) {
      batch.push(...passes);
    } else {
      void renderer.compute(passes as never);
    }
  }

  dispose(): void {
    for (const pass of this.allPasses) pass.dispose();
    this.pressure.dispose();
    for (const attr of this.held) attr.dispose();
  }
}
