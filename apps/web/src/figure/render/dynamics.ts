import * as THREE from "three/webgpu";
import { areaNormals, type BodyModel, long } from "../body/model.ts";
import {
  DRIVER,
  type EvaluatedPose,
  Poser,
  RIG_JOINTS,
  SKIN_LBS_BLEND,
  twistSkinningOf,
} from "../body/pose.ts";
import {
  type ColoredCage,
  coloredCageOf,
  type DynamicRigData,
  invertRigidMat4,
  KIN_RELAX_SWEEPS,
  KIN_STRICT_SWEEPS,
  REBASE_RECOVERY_SWEEPS,
  RECOVERY_SWEEPS,
  TAG_BELLY,
  TAG_LEFT_THIGH,
  TAG_POST_THIGH_L,
  TAG_POST_THIGH_R,
  TAG_RIGHT_THIGH,
  TAG_TRUNK_LATERAL,
  unskinStandingPoints,
} from "../sim/dynamic.ts";
import { PelvicFrame, pelvicAnchors } from "../sim/pelvic.ts";
import type { SurfaceAnchor } from "./nipples.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { retractBareFeet } from "./surface.ts";

/*
 * Real-time WebGPU compute pipeline for dynamic bare-body articulation and
 * volumetric soft-tissue physics:
 *   1. 88-joint hemisphere-aligned Dual Quaternion Skinning + swing-twist +
 *      anatomical pose-space musculoskeletal correctives + live eyelid blink.
 *   2. 4-substep graph-colored XPBD Stable Neo-Hookean tetrahedral solver
 *      (31,200 tets, zero atomics, volume-preserving hydrostatic + deviatoric
 *      with compression barrier and post-contact anti-inversion recovery).
 *   3. Graph-colored tension-only skin dermis fibres (8,038 edges).
 *   4. Layer-0 wall-relative tangential fascial sliding + monotone Layer 0 < 1 < 2
 *      core non-penetration.
 *   5. Multi-region skin-to-skin & self-contact (inframammary chest heightfield
 *      in spine_3 space, medial breast cleavage, inner thigh-thigh, arm-torso/breast,
 *      belly-thigh, and calf-hamstring folds).
 *   6. GPU cage-to-skin barycentric spread (soft vertices only), 2-pass Laplacian
 *      smoothing, anisotropy-free per-edge skin strain + principal stretch angle,
 *      and live GPU breast-surface triangle frames for flush 3D nipple attachment.
 *
 * Every compute pass stays <= 8 storage buffers and executes in a single batched
 * `renderer.compute([...])` command submission per frame.
 */

const {
  abs,
  clamp,
  cross,
  dot,
  exp,
  float,
  floor,
  Fn,
  If,
  instanceIndex,
  Loop,
  max,
  min,
  mix,
  normalize,
  smoothstep,
  sqrt,
  storage,
  uint,
  uniform,
  vec3,
  vec4,
} = tsl;

const FIBRE_K = 0.866 * 22000 * 0.0018;
const GRAVITY = 9.81;
const SUBSTEPS = 4;

/** Layout of the packed per-frame `frameBuf` (`vec4[212]`, 3.39 KB uploaded per frame):
 *  - `[0..175]`   : 88 dual quaternions `(qr, qd)` (2 vec4s per joint)
 *  - `[176..179]` : 16 anatomical pose-corrective & blink drivers (`DRIVER.*`)
 *  - `[180..183]` : `spine3ToStand` 4×4 cols (maps live world -> standing trunkField space)
 *  - `[184..187]` : `standToSpine3` 4×4 cols (maps standing trunkField space -> live world)
 *  - `[188..191]` : `hipsLiveInv` 4×4 cols (maps live world -> live hips frame)
 *  - `[192..195]` : `hipsLive` 4×4 cols (maps live hips frame -> live world)
 *  - `[196..207]` : 10 live world joint positions for limb capsules:
 *                   0:lArm, 1:lElb, 2:rArm, 3:rElb, 4:lLeg, 5:lKnee, 6:lFoot, 7:rLeg, 8:rKnee, 9:rFoot
 *  - `[208]`      : `(dtSub, invDt2, dampFactor, invDtFrame)`
 *  - `[209]`      : `(armRadius, thighRadius, shinRadius, hasTrunkField)`
 *  - `[210]`      : `(fieldX0, fieldY0, fieldInvCell, fieldW)`
 *  - `[211]`      : `(fieldH, invFibreAlpha, 0, 0)`
 */
const FRAME_VEC4_COUNT = 212;
const OFF_DRIVERS = 176;
const OFF_SPINE3_TO_STAND = 180;
const OFF_STAND_TO_SPINE3 = 184;
const OFF_HIPS_INV = 188;
const OFF_HIPS_LIVE = 192;
const OFF_CAPSULES = 196;
const OFF_TIME = 208;
const OFF_RADII = 209;
const OFF_FIELD0 = 210;
const OFF_FIELD1 = 211;

/** Builds a 2-matrix (`vec4[8]`) identity storage buffer for GPU-tracked bilateral nipples. */
export function identityNippleXform(): THREE.StorageBufferAttribute {
  const arr = new Float32Array(32);
  writeIdentityPair(arr);
  return new THREE.StorageBufferAttribute(arr, 4);
}

function writeIdentityPair(arr: Float32Array): void {
  arr.fill(0);
  for (const base of [0, 16]) {
    arr[base] = 1;
    arr[base + 5] = 1;
    arr[base + 10] = 1;
    arr[base + 15] = 1;
  }
}

/** Static per-`BodyModel` GPU topology buffers shared across all figures in a `Studio`. */
export class DynamicTopology {
  readonly model: BodyModel;
  readonly colored: ColoredCage;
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
  readonly nodeColorOrder: THREE.StorageBufferAttribute;
  readonly vTetOffset: THREE.StorageBufferAttribute;
  readonly vTetIndex: THREE.StorageBufferAttribute;
  readonly fibreNodes: THREE.StorageBufferAttribute;
  readonly softCorner: THREE.StorageBufferAttribute;
  readonly softBary: THREE.StorageBufferAttribute;
  readonly adjOffset: THREE.StorageBufferAttribute;
  readonly adjIndex: THREE.StorageBufferAttribute;
  readonly adjWeight: THREE.StorageBufferAttribute;
  private readonly all: readonly THREE.StorageBufferAttribute[];

  constructor(model: BodyModel) {
    this.model = model;
    this.colored = coloredCageOf(model);
    const twist = twistSkinningOf(model);
    const { skinCount, template: T, skinQuads, closed, cage } = model;
    const {
      tetNodes,
      nodeColorOrder,
      vTetOffset,
      vTetIndex,
      fibreNodes,
      contactTag,
      softMap,
      fibreCount,
    } = this.colored;

    const bIdx = new Uint32Array(4 * skinCount);
    const bWt = new Float32Array(4 * skinCount);
    const tRest = new Float32Array(4 * skinCount);
    const tNorm = new Float32Array(4 * skinCount);
    // Keep all four actions behind one binding, including on eight-buffer devices.
    const cDelta = new Float32Array(4 * skinCount * 4);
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
      cDelta[v4] = cVals[v3]! * step;
      cDelta[v4 + 1] = cVals[v3 + 1]! * step;
      cDelta[v4 + 2] = cVals[v3 + 2]! * step;
      for (let i = 0; i < model.facial.actions.length; i++) {
        const values = model.facial.actions[i]!;
        const at = v4 + 4 * skinCount * (i + 1);
        cDelta[at] = values[v3]!;
        cDelta[at + 1] = values[v3 + 1]!;
        cDelta[at + 2] = values[v3 + 2]!;
      }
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

    const fNodes4 = new Uint32Array(4 * fibreCount);
    for (let e = 0; e < fibreCount; e++) {
      fNodes4[4 * e] = fibreNodes[2 * e]!;
      fNodes4[4 * e + 1] = fibreNodes[2 * e + 1]!;
    }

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
    this.nodeColorOrder = new THREE.StorageBufferAttribute(Uint32Array.from(nodeColorOrder), 1);
    this.vTetOffset = new THREE.StorageBufferAttribute(Uint32Array.from(vTetOffset), 1);
    this.vTetIndex = new THREE.StorageBufferAttribute(Uint32Array.from(vTetIndex), 1);
    this.fibreNodes = new THREE.StorageBufferAttribute(fNodes4, 4);
    this.softCorner = new THREE.StorageBufferAttribute(sCorner, 4);
    this.softBary = new THREE.StorageBufferAttribute(sBary, 4);
    this.adjOffset = new THREE.StorageBufferAttribute(Uint32Array.from(softMap.adjOffset), 1);
    this.adjIndex = new THREE.StorageBufferAttribute(Uint32Array.from(softMap.adjIndex), 1);
    this.adjWeight = new THREE.StorageBufferAttribute(Float32Array.from(softMap.adjWeight), 1);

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
      this.nodeColorOrder,
      this.vTetOffset,
      this.vTetIndex,
      this.fibreNodes,
      this.softCorner,
      this.softBary,
      this.adjOffset,
      this.adjIndex,
      this.adjWeight,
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

/** Builds standing orthonormal rigid frame `T = [e1, e2, N, P]` from triangle `(p0, p1, p2)` & barycentrics, returning `T⁻¹`. */
function buildStandTriangleFrameInv(
  skin4: Float32Array,
  tri: readonly [number, number, number],
  bary: readonly [number, number, number],
): Float32Array {
  const [v0, v1, v2] = tri;
  const [w0, w1, w2] = bary;
  const p0x = skin4[4 * v0]!;
  const p0y = skin4[4 * v0 + 1]!;
  const p0z = skin4[4 * v0 + 2]!;
  const p1x = skin4[4 * v1]!;
  const p1y = skin4[4 * v1 + 1]!;
  const p1z = skin4[4 * v1 + 2]!;
  const p2x = skin4[4 * v2]!;
  const p2y = skin4[4 * v2 + 1]!;
  const p2z = skin4[4 * v2 + 2]!;

  const px = w0 * p0x + w1 * p1x + w2 * p2x;
  const py = w0 * p0y + w1 * p1y + w2 * p2y;
  const pz = w0 * p0z + w1 * p1z + w2 * p2z;

  const u1x = p1x - p0x;
  const u1y = p1y - p0y;
  const u1z = p1z - p0z;
  const l1 = long(u1x, u1y, u1z) || 1;
  const e1x = u1x / l1;
  const e1y = u1y / l1;
  const e1z = u1z / l1;

  const u2x = p2x - p0x;
  const u2y = p2y - p0y;
  const u2z = p2z - p0z;
  const nx0 = u1y * u2z - u1z * u2y;
  const ny0 = u1z * u2x - u1x * u2z;
  const nz0 = u1x * u2y - u1y * u2x;
  const nl = long(nx0, ny0, nz0) || 1;
  const nx = nx0 / nl;
  const ny = ny0 / nl;
  const nz = nz0 / nl;

  const e2x = ny * e1z - nz * e1y;
  const e2y = nz * e1x - nx * e1z;
  const e2z = nx * e1y - ny * e1x;

  const T = new Float32Array([e1x, e1y, e1z, 0, e2x, e2y, e2z, 0, nx, ny, nz, 0, px, py, pz, 1]);
  return invertRigidMat4(T, 0);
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
function tslSkinHybrid(p: N, bIdx: N, bWt: N, frameBuf: N, ty: N): { pos: N; qr: N } {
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
  const beta = smoothstep(0.6, 0.72, ty)
    .mul(smoothstep(0.98, 0.9, ty))
    .mul(SKIN_LBS_BLEND);
  return { pos: mix(dqs, lbs, beta), qr };
}

/** Rotates vector `v` by unit quaternion `q` `(xyz, w)`. */
const tslQuatRotate = (q: N, v: N): N => {
  const c = cross(q.xyz, v).mul(2).toVar();
  return v.add(c.mul(q.w)).add(cross(q.xyz, c));
};

/** Transforms point `p` by a column-major 4×4 matrix stored in 4 consecutive vec4s of `buf` starting at `off`. */
const tslMulMat4Point = (buf: N, off: number, p: N): N => {
  const c0 = buf.element(off).xyz;
  const c1 = buf.element(off + 1).xyz;
  const c2 = buf.element(off + 2).xyz;
  const c3 = buf.element(off + 3).xyz;
  return c0.mul(p.x).add(c1.mul(p.y)).add(c2.mul(p.z)).add(c3);
};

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
 * Allocates compact GPU storage buffers (~5.8 MB) bound directly to `targetSkin`
 * (`Surface.controls.bare`), `targetStrain` (`Surface.controls.strain`), and
 * `nippleXform` (live bilateral breast-surface delta matrices), submitting each
 * frame's compute graph in one batched `renderer.compute([...])` call.
 */
export class GpuDynamics {
  readonly topology: DynamicTopology;
  /** Live GPU-computed 4×4 delta matrices (`vec4[8]`, 0..3 left, 4..7 right) anchoring 3D nipples flush on XPBD breast skin. */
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
  private readonly fibreRestAttr: THREE.StorageBufferAttribute;
  private readonly nodeInvMassAttr: THREE.StorageBufferAttribute;
  private readonly nodeSlipAttr: THREE.StorageBufferAttribute;
  private readonly adjRestLenAttr: THREE.StorageBufferAttribute;
  private readonly trunkFieldAttr: THREE.StorageBufferAttribute;
  private readonly kinSkinAttr: THREE.StorageBufferAttribute;
  private readonly dispAAttr: THREE.StorageBufferAttribute;
  private readonly dispBAttr: THREE.StorageBufferAttribute;
  private readonly nippleTriAttr: THREE.StorageBufferAttribute;
  private readonly nippleRefAttr: THREE.StorageBufferAttribute;
  private readonly held: readonly THREE.StorageBufferAttribute[];

  private readonly initSequence: readonly THREE.ComputeNode[];
  private readonly stepSequence: readonly THREE.ComputeNode[];
  private readonly rebaseSequence: readonly THREE.ComputeNode[];
  private readonly resetSequence: readonly THREE.ComputeNode[];
  readonly allPasses: readonly THREE.ComputeNode[];

  private readonly jSpine3: number;
  private readonly jHips: number;
  readonly pelvicFrame: PelvicFrame | null;
  private readonly capJoints: readonly number[];
  private readonly spine3StandMat: Float32Array;
  private readonly spine3StandInv: Float32Array;
  private initialized = false;

  constructor(
    topology: DynamicTopology,
    rig: DynamicRigData,
    standEval: EvaluatedPose,
    standingSkin4: Float32Array,
    nippleAnchors: readonly [SurfaceAnchor, SurfaceAnchor],
    targetSkin: THREE.StorageBufferAttribute,
    targetStrain: THREE.StorageBufferAttribute,
    targetStrainDir: THREE.StorageBufferAttribute,
    hasPelvicTissue: boolean,
    expression: Uniform<THREE.Vector3>,
    closure: Float32Array,
  ) {
    this.topology = topology;
    this.rig = rig;
    const { model, colored } = topology;
    const { skinCount, cage } = model;
    const { baseNodes, nodeCount, tetCount, tetBatches, nodeColorBatches, fibreBatches, softMap } =
      colored;

    const j = (name: string) => model.jointNames.indexOf(name);
    this.jSpine3 = j("spine_3");
    this.jHips = j("hips");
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
    const unposedSkin4 = new Float32Array(4 * skinCount);
    const retractedIdx: number[] = [];
    for (let v = 0; v < skinCount; v++) {
      unposedSkin4[4 * v] = rig.unposedRestSkin[3 * v]!;
      unposedSkin4[4 * v + 1] = rig.unposedRestSkin[3 * v + 1]!;
      unposedSkin4[4 * v + 2] = rig.unposedRestSkin[3 * v + 2]!;
      // Fitted vertical lid travel, only applied beyond the relaxed pose.
      unposedSkin4[4 * v + 3] = closure[v]!;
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
      const unskinnedSub = unskinStandingPoints(
        new Poser(model),
        standSub,
        standEval.dualQuats,
        idxArr,
      );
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

    // Standing breast-surface anchor triangle indices & inverse orthonormal frames for GPU nipple tracking.
    const nippleTriData = new Uint32Array(8);
    const nippleRefData = new Float32Array(40);
    for (let side = 0; side < 2; side++) {
      const anchor = nippleAnchors[side]!;
      nippleTriData[4 * side] = anchor.skinTri[0];
      nippleTriData[4 * side + 1] = anchor.skinTri[1];
      nippleTriData[4 * side + 2] = anchor.skinTri[2];
      const baseF = 20 * side;
      nippleRefData[baseF] = anchor.skinBary[0];
      nippleRefData[baseF + 1] = anchor.skinBary[1];
      nippleRefData[baseF + 2] = anchor.skinBary[2];
      const invT = buildStandTriangleFrameInv(standBare4, anchor.skinTri, anchor.skinBary);
      nippleRefData.set(invT, baseF + 4);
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
      tetInvPacked[d] = rig.tetInvRest[s]!;
      tetInvPacked[d + 1] = rig.tetInvRest[s + 1]!;
      tetInvPacked[d + 2] = rig.tetInvRest[s + 2]!;
      tetInvPacked[d + 4] = rig.tetInvRest[s + 3]!;
      tetInvPacked[d + 5] = rig.tetInvRest[s + 4]!;
      tetInvPacked[d + 6] = rig.tetInvRest[s + 5]!;
      tetInvPacked[d + 8] = rig.tetInvRest[s + 6]!;
      tetInvPacked[d + 9] = rig.tetInvRest[s + 7]!;
      tetInvPacked[d + 10] = rig.tetInvRest[s + 8]!;
    }

    const slipPack = new Float32Array(4 * baseNodes);
    for (let i = 0; i < baseNodes; i++) {
      slipPack[4 * i] = rig.nodeSlip[i]!;
      slipPack[4 * i + 1] = rig.overhang[i]!;
      slipPack[4 * i + 2] = cage.border[i]!;
      slipPack[4 * i + 3] = rig.medial[i]!;
    }

    const initPos4 = pack3to4(rig.settledCage, nodeCount);
    this.frameArr = new Float32Array(4 * FRAME_VEC4_COUNT);
    this.frameAttr = new THREE.StorageBufferAttribute(this.frameArr, 4);
    this.posAttr = new THREE.StorageBufferAttribute(initPos4.slice(), 4);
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
    this.unposedWallNormAttr = new THREE.StorageBufferAttribute(
      pack3to4(rig.unposedWallNormal, baseNodes),
      4,
    );
    this.tetInvAttr = new THREE.StorageBufferAttribute(tetInvPacked, 4);
    this.tetMatAttr = new THREE.StorageBufferAttribute(Float32Array.from(rig.tetMat), 4);
    this.fibreRestAttr = new THREE.StorageBufferAttribute(Float32Array.from(rig.fibreRest), 1);
    this.nodeInvMassAttr = new THREE.StorageBufferAttribute(Float32Array.from(rig.nodeInvMass), 1);
    this.nodeSlipAttr = new THREE.StorageBufferAttribute(slipPack, 4);
    this.adjRestLenAttr = new THREE.StorageBufferAttribute(adjRestLen, 1);
    this.trunkFieldAttr = new THREE.StorageBufferAttribute(
      rig.trunkField ? Float32Array.from(rig.trunkField.z) : new Float32Array(4),
      1,
    );
    this.kinSkinAttr = new THREE.StorageBufferAttribute(new Float32Array(4 * skinCount), 4);
    this.dispAAttr = new THREE.StorageBufferAttribute(new Float32Array(4 * skinCount), 4);
    this.dispBAttr = new THREE.StorageBufferAttribute(new Float32Array(4 * skinCount), 4);
    this.nippleTriAttr = new THREE.StorageBufferAttribute(nippleTriData, 4);
    this.nippleRefAttr = new THREE.StorageBufferAttribute(nippleRefData, 4);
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
      this.fibreRestAttr,
      this.nodeInvMassAttr,
      this.nodeSlipAttr,
      this.adjRestLenAttr,
      this.trunkFieldAttr,
      this.kinSkinAttr,
      this.dispAAttr,
      this.dispBAttr,
      this.nippleTriAttr,
      this.nippleRefAttr,
      this.nippleXform,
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
    const colorVertsRO = storage(topology.nodeColorOrder, "uint").toReadOnly();
    const vTetOffRO = storage(topology.vTetOffset, "uint").toReadOnly();
    const vTetIdxRO = storage(topology.vTetIndex, "uint").toReadOnly();
    const fibreNodesRO = storage(topology.fibreNodes, "uvec4").toReadOnly();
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
    const fibreRestRO = storage(this.fibreRestAttr, "float").toReadOnly();
    const invMassRO = storage(this.nodeInvMassAttr, "float").toReadOnly();
    const slipRO = storage(this.nodeSlipAttr, "vec4").toReadOnly();
    const adjRestLenRO = storage(this.adjRestLenAttr, "float").toReadOnly();
    const trunkZRO = storage(this.trunkFieldAttr, "float").toReadOnly();
    const nippleTriRO = storage(this.nippleTriAttr, "uvec4").toReadOnly();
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
    })().compute(baseNodes) as unknown as THREE.ComputeNode;

    // 2. Full skin hybrid DQS-LBS + 88-joint swing-twist + anatomical correctives + eyelid blink (8 buffers exact).
    const skinBasePass = Fn(() => {
      const v = instanceIndex;
      const r = tplRestRO.element(v).xyz.toVar();
      const n = tplNormRO.element(v).xyz;
      const blink = frameRO.element(OFF_DRIVERS + 3).w;
      const corr = tslCorrectiveOffset(r, n, frameRO, false);
      const source = unposedSkinRO.element(v).toVar();
      const baseP = source.xyz.add(corr).add(closedRO.element(v).xyz.mul(blink)).toVar();
      baseP.y.addAssign(source.w.mul(blink.sub(0.13)));
      If(r.y.greaterThan(1.42), () => {
        baseP.addAssign(closedRO.element(v.add(skinCount)).xyz.mul(expression.x));
        baseP.addAssign(closedRO.element(v.add(2 * skinCount)).xyz.mul(expression.y));
        baseP.addAssign(closedRO.element(v.add(3 * skinCount)).xyz.mul(expression.z));
      });
      const { pos } = tslSkinHybrid(baseP, bIdxRO.element(v), bWtRO.element(v), frameRO, r.y);
      kinSkinRW.element(v).assign(vec4(pos, 0));
      return undefined;
    })().compute(skinCount) as unknown as THREE.ComputeNode;

    // 2b. Pack raw 3-layer kinematic cage into `kinRaw` (`L0 = wt`, `L1 = 0.5*(wt+st)`, `L2 = st` with >= 4 mm clearance; 5 buffers).
    const extractKinCagePass = Fn(() => {
      const i = instanceIndex;
      const wt = wallTargetRO.element(i).xyz.toVar();
      const wn = wallNormRO.element(i).xyz;
      const st = kinSkinRO.element(cageVertRO.element(i)).xyz.toVar();
      const gap = dot(st.sub(wt), wn).toVar();
      If(gap.lessThan(0.004), () => {
        st.addAssign(wn.mul(float(0.004).sub(gap)));
      });
      kinRawRW.element(i).assign(vec4(wt, 0));
      kinRawRW.element(i.add(baseU)).assign(vec4(wt.add(st).mul(0.5), 0));
      kinRawRW.element(i.add(base2U)).assign(vec4(st, 0));
      return undefined;
    })().compute(baseNodes) as unknown as THREE.ComputeNode;

    // 2b1. Initialize `kinCage` directly from `kinRaw` on rebase/init/reset (2 buffers).
    const initKinFromRawPass = Fn(() => {
      const v = instanceIndex;
      kinCageRW.element(v).assign(kinRawRO.element(v));
      return undefined;
    })().compute(nodeCount) as unknown as THREE.ComputeNode;

    // 2b2. Warm-start `kinCage` from `kinRaw + decayed kinOff` on continuous frames (4 buffers).
    const warmStartKinPass = Fn(() => {
      const v = instanceIndex;
      const decay = frameRO.element(OFF_FIELD1).w;
      kinCageRW
        .element(v)
        .assign(vec4(kinRawRO.element(v).xyz.add(kinOffRO.element(v).xyz.mul(decay)), 0));
      return undefined;
    })().compute(nodeCount) as unknown as THREE.ComputeNode;

    // 2b3. Record full unfolded `kinOff = kinCage - kinRaw` on rebase/init (3 buffers).
    const recordKinOffPass = Fn(() => {
      const v = instanceIndex;
      kinOffRW.element(v).assign(vec4(kinCageRO.element(v).xyz.sub(kinRawRO.element(v).xyz), 0));
      return undefined;
    })().compute(nodeCount) as unknown as THREE.ComputeNode;

    // 2b4. Bound continuous-frame kinematic offset rate (`<= 0.18 * dtFrame`) so pinned targets never jump (4 buffers).
    const boundKinOffPass = Fn(() => {
      const v = instanceIndex;
      const maxDelta = frameRO.element(OFF_FIELD1).z;
      const rawP = kinRawRO.element(v).xyz;
      const oldOff = kinOffRW.element(v).xyz.toVar();
      const delta = kinCageRW.element(v).xyz.sub(rawP).sub(oldOff).toVar();
      const dl = delta.length().toVar();
      If(dl.greaterThan(maxDelta).and(dl.greaterThan(1e-12)), () => {
        delta.mulAssign(maxDelta.div(dl));
      });
      const newOff = oldOff.add(delta).toVar();
      kinOffRW.element(v).assign(vec4(newOff, 0));
      kinCageRW.element(v).assign(vec4(rawP.add(newOff), 0));
      return undefined;
    })().compute(nodeCount) as unknown as THREE.ComputeNode;

    // 2b5. Preserve >= 1.8 mm column layer separation on `kinCage` after offset rate limiting (4 buffers).
    const kinLayerClampPass = Fn(() => {
      const i = instanceIndex;
      const wn = wallNormRO.element(i).xyz.toVar();
      const p0 = kinCageRW.element(i).xyz.toVar();
      const i1 = i.add(baseU);
      const i2 = i.add(base2U);
      const p2 = kinCageRW.element(i2).xyz.toVar();
      const d2 = dot(p2.sub(p0), wn).toVar();
      If(d2.lessThan(0.0036), () => {
        p2.addAssign(wn.mul(float(0.0036).sub(d2)));
        kinCageRW.element(i2).assign(vec4(p2, 0));
        kinOffRW.element(i2).assign(vec4(p2.sub(kinRawRO.element(i2).xyz), 0));
        d2.assign(0.0036);
      });
      const p1 = kinCageRW.element(i1).xyz.toVar();
      const d1 = dot(p1.sub(p0), wn).toVar();
      const lo = float(0.0018);
      const hi = max(lo, d2.sub(0.0018)).toVar();
      If(d1.lessThan(lo), () => {
        p1.addAssign(wn.mul(lo.sub(d1)));
        kinCageRW.element(i1).assign(vec4(p1, 0));
        kinOffRW.element(i1).assign(vec4(p1.sub(kinRawRO.element(i1).xyz), 0));
      }).Else(() => {
        If(d1.greaterThan(hi), () => {
          p1.addAssign(wn.mul(hi.sub(d1)));
          kinCageRW.element(i1).assign(vec4(p1, 0));
          kinOffRW.element(i1).assign(vec4(p1.sub(kinRawRO.element(i1).xyz), 0));
        });
      });
      return undefined;
    })().compute(baseNodes) as unknown as THREE.ComputeNode;

    // 2c. Sync unfolded kinematic Layer 0 back into `wallTarget` (2 buffers).
    const syncWallFromKinPass = Fn(() => {
      const i = instanceIndex;
      wallTargetRW.element(i).assign(kinCageRO.element(i));
      return undefined;
    })().compute(baseNodes) as unknown as THREE.ComputeNode;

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
        r.y,
      );
      wallTargetRW.element(i).assign(vec4(pos, 0));
      wallNormRW.element(i).assign(qr);
      return undefined;
    })().compute(baseNodes) as unknown as THREE.ComputeNode;

    // 3b. Rotate inner muscle-wall outward normals by cached `qr` and pack `isBorder` in `.w` (3 buffers).
    const wallKinNormPass = Fn(() => {
      const i = instanceIndex;
      const qr = wallNormRW.element(i).toVar();
      const isBorder = slipRO.element(i).z;
      wallNormRW
        .element(i)
        .assign(vec4(normalize(tslQuatRotate(qr, unposedWallNormRO.element(i).xyz)), isBorder));
      return undefined;
    })().compute(baseNodes) as unknown as THREE.ComputeNode;

    // 3c. Clean cage rebase pass from unfolded 3-layer `kinCage` (4 buffers).
    const rebaseCagePass = Fn(() => {
      const i = instanceIndex;
      const i1 = i.add(baseU);
      const i2 = i.add(base2U);
      const p0 = kinCageRO.element(i);
      const p1 = kinCageRO.element(i1);
      const p2 = kinCageRO.element(i2);
      posRW.element(i).assign(p0);
      posRW.element(i1).assign(p1);
      posRW.element(i2).assign(p2);
      posPrevRW.element(i).assign(p0);
      posPrevRW.element(i1).assign(p1);
      posPrevRW.element(i2).assign(p2);
      velRW.element(i).assign(vec4(0));
      velRW.element(i1).assign(vec4(0));
      velRW.element(i2).assign(vec4(0));
      return undefined;
    })().compute(baseNodes) as unknown as THREE.ComputeNode;

    // 4a. Predict Layer 0 (wall-relative sliding velocity), Layer 1, Layer 2 free nodes and record `posPrev` (7 buffers).
    const makePredictPass = (alphaVal: number) => {
      const alphaU = uniform(alphaVal);
      return Fn(() => {
        const i = instanceIndex;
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
          const v2 = velRW.element(i2).xyz;
          const grav = vec3(0, dt.mul(dt).mul(-GRAVITY), 0);
          posRW.element(i1).assign(vec4(p1.add(v1.mul(dt)).add(grav), 0));
          posRW.element(i2).assign(vec4(p2.add(v2.mul(dt)).add(grav), 0));
        });
        return undefined;
      })().compute(baseNodes) as unknown as THREE.ComputeNode;
    };

    // 4b. Interpolate unfolded 3-layer border targets across substeps (matching CPU 1:1; 4 buffers).
    const makePinBorderPass = (alphaVal: number) => {
      const alphaU = uniform(alphaVal);
      return Fn(() => {
        const i = instanceIndex;
        If(slipRO.element(i).z.greaterThan(0.5), () => {
          const i1 = i.add(baseU);
          const i2 = i.add(base2U);
          posRW
            .element(i1)
            .assign(vec4(mix(kinCagePrevRO.element(i1).xyz, kinCageRO.element(i1).xyz, alphaU), 0));
          posRW
            .element(i2)
            .assign(vec4(mix(kinCagePrevRO.element(i2).xyz, kinCageRO.element(i2).xyz, alphaU), 0));
        });
        return undefined;
      })().compute(baseNodes) as unknown as THREE.ComputeNode;
    };

    // 4c. Graph-colored Stable Neo-Hookean XPBD tetrahedral pass with compression barrier & trust-region clamp (6 buffers).
    const makeTetBatchPass = (offset: number, count: number) => {
      const offU = uniform(offset, "uint");
      return Fn(() => {
        const e = offU.add(instanceIndex);
        const mat = tetMatRO.element(e).toVar();
        const vol = mat.x;
        If(vol.greaterThan(0), () => {
          const nodes = tetNodesRO.element(e).toVar();
          const wa = invMassRO.element(nodes.x).toVar();
          const wb = invMassRO.element(nodes.y).toVar();
          const wc = invMassRO.element(nodes.z).toVar();
          const wd = invMassRO.element(nodes.w).toVar();
          If(wa.add(wb).add(wc).add(wd).greaterThan(0), () => {
            const invDt2 = frameRO.element(OFF_TIME).y;
            const e3 = e.mul(uint(3));
            const r0 = tetInvRO.element(e3).xyz.toVar();
            const r1 = tetInvRO.element(e3.add(uint(1))).xyz.toVar();
            const r2 = tetInvRO.element(e3.add(uint(2))).xyz.toVar();

            const pa = posRW.element(nodes.x).xyz.toVar();
            const pb = posRW.element(nodes.y).xyz.toVar();
            const pc = posRW.element(nodes.z).xyz.toVar();
            const pd = posRW.element(nodes.w).xyz.toVar();

            const u = pb.sub(pa).toVar();
            const v = pc.sub(pa).toVar();
            const w = pd.sub(pa).toVar();
            const f0 = u.mul(r0.x).add(v.mul(r1.x)).add(w.mul(r2.x)).toVar();
            const f1 = u.mul(r0.y).add(v.mul(r1.y)).add(w.mul(r2.y)).toVar();
            const f2 = u.mul(r0.z).add(v.mul(r1.z)).add(w.mul(r2.z)).toVar();
            const preJ = dot(f0, cross(f1, f2));

            // Deviatoric constraint skipped when cell is already heavily compressed (prevents C_D pulling through J=0).
            If(preJ.greaterThan(0.35), () => {
              const frob2 = dot(f0, f0).add(dot(f1, f1)).add(dot(f2, f2)).toVar();
              const g1 = f0.mul(r0.x).add(f1.mul(r0.y)).add(f2.mul(r0.z)).toVar();
              const g2 = f0.mul(r1.x).add(f1.mul(r1.y)).add(f2.mul(r1.z)).toVar();
              const g3 = f0.mul(r2.x).add(f1.mul(r2.y)).add(f2.mul(r2.z)).toVar();
              const g0 = g1.add(g2).add(g3).negate().toVar();
              const n0 = g0.length();
              const n1 = g1.length();
              const n2 = g2.length();
              const n3 = g3.length();
              const wSumD = wa
                .mul(n0.mul(n0))
                .add(wb.mul(n1.mul(n1)))
                .add(wc.mul(n2.mul(n2)))
                .add(wd.mul(n3.mul(n3)));
              const alphaD = invDt2.div(mat.y.mul(vol));
              const rawSD = frob2
                .negate()
                .div(wSumD.add(alphaD.mul(frob2)).add(1e-18))
                .toVar();
              const maxMD = max(max(wa.mul(n0), wb.mul(n1)), max(wc.mul(n2), wd.mul(n3)));
              const limD = float(0.005).div(max(maxMD, 1e-12));
              const sD = clamp(rawSD, limD.negate(), limD).toVar();
              pa.addAssign(g0.mul(wa.mul(sD)));
              pb.addAssign(g1.mul(wb.mul(sD)));
              pc.addAssign(g2.mul(wc.mul(sD)));
              pd.addAssign(g3.mul(wd.mul(sD)));
            });

            // Hydrostatic volume-preserving constraint with compression barrier.
            const u2 = pb.sub(pa).toVar();
            const v2 = pc.sub(pa).toVar();
            const w2 = pd.sub(pa).toVar();
            const q0 = u2.mul(r0.x).add(v2.mul(r1.x)).add(w2.mul(r2.x)).toVar();
            const q1 = u2.mul(r0.y).add(v2.mul(r1.y)).add(w2.mul(r2.y)).toVar();
            const q2 = u2.mul(r0.z).add(v2.mul(r1.z)).add(w2.mul(r2.z)).toVar();
            const c0 = cross(q1, q2).toVar();
            const c1 = cross(q2, q0).toVar();
            const c2 = cross(q0, q1).toVar();
            const J = dot(q0, c0).toVar();
            const ch = J.sub(mat.w);

            const h1 = c0.mul(r0.x).add(c1.mul(r0.y)).add(c2.mul(r0.z)).toVar();
            const h2 = c0.mul(r1.x).add(c1.mul(r1.y)).add(c2.mul(r1.z)).toVar();
            const h3 = c0.mul(r2.x).add(c1.mul(r2.y)).add(c2.mul(r2.z)).toVar();
            const h0 = h1.add(h2).add(h3).negate().toVar();
            const m0 = h0.length();
            const m1 = h1.length();
            const m2 = h2.length();
            const m3 = h3.length();
            const wSumH = wa
              .mul(m0.mul(m0))
              .add(wb.mul(m1.mul(m1)))
              .add(wc.mul(m2.mul(m2)))
              .add(wd.mul(m3.mul(m3)));
            const rawAlphaH = invDt2.div(mat.z.mul(vol));
            const alphaH = J.lessThan(0.5).select(rawAlphaH.mul(0.1), rawAlphaH);
            const rawSH = ch.negate().div(wSumH.add(alphaH).add(1e-18));
            const maxMH = max(max(wa.mul(m0), wb.mul(m1)), max(wc.mul(m2), wd.mul(m3)));
            const limH = float(0.005).div(max(maxMH, 1e-12));
            const sH = clamp(rawSH, limH.negate(), limH).toVar();
            posRW.element(nodes.x).assign(vec4(pa.add(h0.mul(wa.mul(sH))), 0));
            posRW.element(nodes.y).assign(vec4(pb.add(h1.mul(wb.mul(sH))), 0));
            posRW.element(nodes.z).assign(vec4(pc.add(h2.mul(wc.mul(sH))), 0));
            posRW.element(nodes.w).assign(vec4(pd.add(h3.mul(wd.mul(sH))), 0));
          });
        });
        return undefined;
      })().compute(count) as unknown as THREE.ComputeNode;
    };

    // 4d. Vertex-colored, array-free, star-guarded two-sided Escobar smooth convex Newton untangler (7 buffers exact).
    // Mirrors `sim/dynamic.ts:DynamicTissueCpu.solveStarRecovery` 1:1:
    // - `liveMode = false` unfolds kinematic target cages across all layers before pinning.
    // - `liveMode = true` keeps ALL border nodes and ALL Layer-0 muscle-wall nodes completely frozen (zero drift,
    //   zero wall penetration, zero fascial glide overshoot) and strictly guards against flipping any positive tet.
    const makeStarRecoveryPass = (
      bufRW: N,
      offset: number,
      count: number,
      liveMode: boolean,
      strictNoFlip: boolean,
      maxStep: number,
    ) => {
      const offU = uniform(offset, "uint");
      const tauF = float(0.06);
      const jHiF = float(1.35);
      const wHiF = float(0.35);
      const kAnchorF = float(40);
      const h2F = float(0.0008 * 0.0008);
      const minGapF = float(0.0018);
      const maxStepF = float(maxStep);

      const evalTetJ = (e: N) => {
        const e3 = e.mul(uint(3));
        const r0 = tetInvRO.element(e3).xyz.toVar();
        const r1 = tetInvRO.element(e3.add(uint(1))).xyz.toVar();
        const r2 = tetInvRO.element(e3.add(uint(2))).xyz.toVar();
        const active = dot(r0, r0).add(dot(r1, r1)).add(dot(r2, r2)).greaterThan(0);
        const nodes = tetNodesRO.element(e).toVar();
        const pa = bufRW.element(nodes.x).xyz.toVar();
        const u = bufRW.element(nodes.y).xyz.sub(pa).toVar();
        const vv = bufRW.element(nodes.z).xyz.sub(pa).toVar();
        const w = bufRW.element(nodes.w).xyz.sub(pa).toVar();
        const q0 = u.mul(r0.x).add(vv.mul(r1.x)).add(w.mul(r2.x));
        const q1 = u.mul(r0.y).add(vv.mul(r1.y)).add(w.mul(r2.y));
        const q2 = u.mul(r0.z).add(vv.mul(r1.z)).add(w.mul(r2.z));
        return { active, J0: dot(q0, cross(q1, q2)) };
      };

      const evalTet = (e: N, vIdx: N) => {
        const e3 = e.mul(uint(3));
        const r0 = tetInvRO.element(e3).xyz.toVar();
        const r1 = tetInvRO.element(e3.add(uint(1))).xyz.toVar();
        const r2 = tetInvRO.element(e3.add(uint(2))).xyz.toVar();
        const active = dot(r0, r0).add(dot(r1, r1)).add(dot(r2, r2)).greaterThan(0);
        const nodes = tetNodesRO.element(e).toVar();
        const pa = bufRW.element(nodes.x).xyz.toVar();
        const u = bufRW.element(nodes.y).xyz.sub(pa).toVar();
        const vv = bufRW.element(nodes.z).xyz.sub(pa).toVar();
        const w = bufRW.element(nodes.w).xyz.sub(pa).toVar();
        const q0 = u.mul(r0.x).add(vv.mul(r1.x)).add(w.mul(r2.x)).toVar();
        const q1 = u.mul(r0.y).add(vv.mul(r1.y)).add(w.mul(r2.y)).toVar();
        const q2 = u.mul(r0.z).add(vv.mul(r1.z)).add(w.mul(r2.z)).toVar();
        const c0 = cross(q1, q2).toVar();
        const c1 = cross(q2, q0).toVar();
        const c2 = cross(q0, q1).toVar();
        const J0 = dot(q0, c0);
        const rSel = vIdx
          .equal(nodes.y)
          .select(
            r0,
            vIdx
              .equal(nodes.z)
              .select(r1, vIdx.equal(nodes.w).select(r2, r0.add(r1).add(r2).negate())),
          )
          .toVar();
        const g = c0.mul(rSel.x).add(c1.mul(rSel.y)).add(c2.mul(rSel.z));
        return { active, J0, g };
      };

      return Fn(() => {
        const v = colorVertsRO.element(offU.add(instanceIndex)).toVar();
        const col = v.mod(baseU).toVar();
        const layer = v.div(baseU).toVar();
        const wn4 = wallNormRO.element(col).toVar();
        const wn = wn4.xyz.toVar();
        const allowed = liveMode
          ? wn4.w.lessThan(0.5).and(layer.greaterThan(uint(0)))
          : uint(1).greaterThan(uint(0));
        If(allowed, () => {
          const s = vTetOffRO.element(v).toVar();
          const en = vTetOffRO.element(v.add(uint(1))).toVar();
          const hasInv = float(0).toVar();
          Loop({ start: s, end: en, type: "uint", condition: "<" }, ({ i }: { i: N }) => {
            If(hasInv.lessThan(0.5), () => {
              const e = vTetIdxRO.element(i);
              const { active, J0 } = evalTetJ(e);
              If(active.and(J0.lessThanEqual(0)), () => {
                hasInv.assign(1);
              });
            });
          });

          If(hasInv.greaterThan(0.5), () => {
            const ox = bufRW.element(v).xyz.toVar();
            const d = vec3(0).toVar();

            const clampD = (dVar: N) => {
              const dl = dVar.length().toVar();
              If(dl.greaterThan(maxStepF), () => {
                dVar.mulAssign(maxStepF.div(dl));
              });
              const px = ox.add(dVar).toVar();
              If(layer.equal(uint(0)), () => {
                const g01 = dot(bufRW.element(col.add(baseU)).xyz.sub(px), wn).toVar();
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
                  const g12 = dot(px.sub(bufRW.element(col.add(baseU)).xyz), wn).toVar();
                  If(g12.lessThan(minGapF), () => {
                    dVar.addAssign(wn.mul(minGapF.sub(g12)));
                  });
                });
              });
            };

            const evalE = (dVal: N): N => {
              const E = dot(dVal, dVal).mul(kAnchorF.mul(0.5)).toVar();
              Loop({ start: s, end: en, type: "uint", condition: "<" }, ({ i }: { i: N }) => {
                const e = vTetIdxRO.element(i);
                const { active, J0, g } = evalTet(e, v);
                If(active, () => {
                  const gL = g.length().toVar();
                  If(gL.greaterThan(1e-9), () => {
                    const invG = float(1).div(gL);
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
              });
              return E;
            };

            const e0 = evalE(d).toVar();
            const curE = e0.toVar();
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
                Loop({ start: s, end: en, type: "uint", condition: "<" }, ({ i }: { i: N }) => {
                  const e = vTetIdxRO.element(i);
                  const { active, J0, g } = evalTet(e, v);
                  If(active, () => {
                    const gL = g.length().toVar();
                    If(gL.greaterThan(1e-9), () => {
                      const invG = float(1).div(gL).toVar();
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
                const det = a00.mul(c00).add(h01.mul(c01)).add(h02.mul(c02)).toVar();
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

            if (strictNoFlip) {
              const ad = d.toVar();
              const ok = float(0).toVar();
              for (const frac of [1.0, 0.5, 0.25]) {
                If(ok.lessThan(0.5), () => {
                  const cand = ad.mul(frac).toVar();
                  clampD(cand);
                  const flipped = float(0).toVar();
                  Loop({ start: s, end: en, type: "uint", condition: "<" }, ({ i }: { i: N }) => {
                    If(flipped.lessThan(0.5), () => {
                      const e = vTetIdxRO.element(i);
                      const { active, J0, g } = evalTet(e, v);
                      If(
                        active.and(J0.greaterThan(0)).and(J0.add(dot(g, cand)).lessThanEqual(0)),
                        () => {
                          flipped.assign(1);
                        },
                      );
                    });
                  });
                  If(flipped.lessThan(0.5), () => {
                    If(evalE(cand).lessThan(e0.sub(1e-9)), () => {
                      bufRW.element(v).assign(vec4(ox.add(cand), 0));
                      ok.assign(1);
                    });
                  });
                });
              }
            } else {
              bufRW.element(v).assign(vec4(ox.add(d), 0));
            }
          });
        });
        return undefined;
      })().compute(count) as unknown as THREE.ComputeNode;
    };

    // 4e. Graph-colored tension-only skin dermis fibre pass (5 buffers).
    const makeFibreBatchPass = (offset: number, count: number) => {
      const offU = uniform(offset, "uint");
      return Fn(() => {
        const e = offU.add(instanceIndex);
        const pair = fibreNodesRO.element(e).toVar();
        const wa = invMassRO.element(pair.x).toVar();
        const wb = invMassRO.element(pair.y).toVar();
        If(wa.add(wb).greaterThan(0), () => {
          const pa = posRW.element(pair.x).xyz.toVar();
          const pb = posRW.element(pair.y).xyz.toVar();
          const d = pb.sub(pa).toVar();
          const l = d.length().toVar();
          const restL = fibreRestRO.element(e);
          If(l.greaterThan(restL).and(l.greaterThan(1e-8)), () => {
            const invAlpha = frameRO.element(OFF_FIELD1).y;
            const corr = l.sub(restL).div(wa.add(wb).add(invAlpha).mul(l)).toVar();
            posRW.element(pair.x).assign(vec4(pa.add(d.mul(wa.mul(corr))), 0));
            posRW.element(pair.y).assign(vec4(pb.sub(d.mul(wb.mul(corr))), 0));
          });
        });
        return undefined;
      })().compute(count) as unknown as THREE.ComputeNode;
    };

    // 4f. Combined Layer-0 fascial sliding + multi-region skin-to-skin self-contact + monotone Layer 0 < 1 < 2 ordering (8 buffers exact).
    const makeSlideContactPass = (alphaVal: number) => {
      const alphaU = uniform(alphaVal);
      return Fn(() => {
        const i = instanceIndex;
        const meta = slipRO.element(i).toVar();
        const slip = meta.x;
        const isOverhang = meta.y.greaterThan(0.5);
        const limit = meta.w;
        const glute = meta.y.lessThan(0.5).and(limit.notEqual(0));
        If(meta.z.lessThanEqual(0.5), () => {
          const dt = frameRO.element(OFF_TIME).x;
          const wt = mix(wallPrevRO.element(i).xyz, wallTargetRO.element(i).xyz, alphaU).toVar();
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
          }).Else(() => {
            p0.assign(wt);
          });

          // B. Layer-2 skin-to-skin & self-contact folds.
          const i2 = i.add(base2U);
          const p2 = posRW.element(i2).xyz.toVar();
          const rad = frameRO.element(OFF_RADII).toVar();

          // B1. Dynamic breast-to-chest heightfield (spine_3 space) + medial cleavage contact.
          If(isOverhang.and(rad.w.greaterThan(0.5)), () => {
            const sp = tslMulMat4Point(frameRO, OFF_SPINE3_TO_STAND, p2).toVar();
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
                const z0 = trunkZRO.element(o);
                const z1 = trunkZRO.element(o.add(uint(1)));
                const z2 = trunkZRO.element(o.add(wInt.toUint()));
                const z3 = trunkZRO.element(o.add(wInt.toUint()).add(uint(1)));
                const top = mix(mix(z0, z1, fu), mix(z2, z3, fu), fv);
                const depth = top.sub(sp.z).toVar();
                If(depth.greaterThan(0).and(depth.lessThan(0.06)), () => {
                  const gx = mix(z1.sub(z0), z3.sub(z2), fv).mul(f0.z);
                  const gy = mix(z2.sub(z0), z3.sub(z1), fu).mul(f0.z);
                  const invL = float(1).div(vec3(gx, gy, 1).length());
                  const dN = depth.mul(invL);
                  sp.assign(sp.add(vec3(gx.negate(), gy.negate(), 1).mul(dN.mul(invL))));
                  hit.assign(1);
                });
              },
            );
            If(sp.x.sub(limit).mul(limit).lessThan(0), () => {
              sp.x.assign(limit);
              hit.assign(1);
            });
            If(hit.greaterThan(0.5), () => {
              p2.assign(tslMulMat4Point(frameRO, OFF_STAND_TO_SPINE3, sp));
            });
          });

          const tag = contactTagRO.element(i).toVar();
          If(tag.notEqual(uint(0)).or(glute).or(isOverhang), () => {
            const isLThigh = tag.bitAnd(uint(TAG_LEFT_THIGH)).notEqual(uint(0));
            const isRThigh = tag.bitAnd(uint(TAG_RIGHT_THIGH)).notEqual(uint(0));
            If(isLThigh.or(isRThigh).or(glute), () => {
              const hp = tslMulMat4Point(frameRO, OFF_HIPS_INV, p2).toVar();
              const bound = glute.select(limit, isLThigh.select(float(0.0025), float(-0.0025)));
              If(hp.x.sub(bound).mul(bound).lessThan(0), () => {
                hp.x.assign(bound);
                p2.assign(tslMulMat4Point(frameRO, OFF_HIPS_LIVE, hp));
              });
            });

            If(tag.bitAnd(uint(TAG_BELLY)).notEqual(uint(0)), () => {
              p2.assign(
                tslPushCapsule(
                  p2,
                  frameRO.element(OFF_CAPSULES + 4).xyz,
                  frameRO.element(OFF_CAPSULES + 5).xyz,
                  rad.y,
                ),
              );
              p2.assign(
                tslPushCapsule(
                  p2,
                  frameRO.element(OFF_CAPSULES + 7).xyz,
                  frameRO.element(OFF_CAPSULES + 8).xyz,
                  rad.y,
                ),
              );
            });

            If(tag.bitAnd(uint(TAG_POST_THIGH_L)).notEqual(uint(0)), () => {
              p2.assign(
                tslPushCapsule(
                  p2,
                  frameRO.element(OFF_CAPSULES + 5).xyz,
                  frameRO.element(OFF_CAPSULES + 6).xyz,
                  rad.z,
                ),
              );
            });
            If(tag.bitAnd(uint(TAG_POST_THIGH_R)).notEqual(uint(0)), () => {
              p2.assign(
                tslPushCapsule(
                  p2,
                  frameRO.element(OFF_CAPSULES + 8).xyz,
                  frameRO.element(OFF_CAPSULES + 9).xyz,
                  rad.z,
                ),
              );
            });

            If(tag.bitAnd(uint(TAG_TRUNK_LATERAL)).notEqual(uint(0)).or(isOverhang), () => {
              p2.assign(
                tslPushCapsule(
                  p2,
                  frameRO.element(OFF_CAPSULES).xyz,
                  frameRO.element(OFF_CAPSULES + 1).xyz,
                  rad.x,
                ),
              );
              p2.assign(
                tslPushCapsule(
                  p2,
                  frameRO.element(OFF_CAPSULES + 2).xyz,
                  frameRO.element(OFF_CAPSULES + 3).xyz,
                  rad.x,
                ),
              );
            });
          });

          // C. Monotone Layer 0 < Layer 1 < Layer 2 non-penetration (matches CPU Step 5f 1:1).
          const d2 = dot(p2.sub(p0), wn).toVar();
          If(d2.lessThan(0.0036), () => {
            p2.addAssign(wn.mul(float(0.0036).sub(d2)));
            d2.assign(0.0036);
          });
          posRW.element(i2).assign(vec4(p2, 0));

          const i1 = i.add(baseU);
          const p1 = posRW.element(i1).xyz.toVar();
          const d1 = dot(p1.sub(p0), wn).toVar();
          const minD1 = float(0.0018);
          const maxD1 = max(minD1, d2.sub(0.0018));
          If(d1.lessThan(minD1), () => {
            p1.addAssign(wn.mul(minD1.sub(d1)));
            posRW.element(i1).assign(vec4(p1, 0));
          }).Else(() => {
            If(d1.greaterThan(maxD1), () => {
              p1.addAssign(wn.mul(maxD1.sub(d1)));
              posRW.element(i1).assign(vec4(p1, 0));
            });
          });
        });
        return undefined;
      })().compute(baseNodes) as unknown as THREE.ComputeNode;
    };

    // 4f2. Pre-recovery monotone Layer 0 < Layer 1 < Layer 2 clamp on interior columns only (2 buffers; runs strictly BEFORE recovery).
    const layerClampPass = Fn(() => {
      const i = instanceIndex;
      const wn4 = wallNormRO.element(i).toVar();
      If(wn4.w.lessThan(0.5), () => {
        const p0 = posRW.element(i).xyz;
        const wn = wn4.xyz;
        const i1 = i.add(baseU);
        const i2 = i.add(base2U);
        const p2 = posRW.element(i2).xyz.toVar();
        const d2 = dot(p2.sub(p0), wn).toVar();
        If(d2.lessThan(0.0036), () => {
          p2.addAssign(wn.mul(float(0.0036).sub(d2)));
          posRW.element(i2).assign(vec4(p2, 0));
          d2.assign(0.0036);
        });
        const p1 = posRW.element(i1).xyz.toVar();
        const d1 = dot(p1.sub(p0), wn).toVar();
        const minD1 = float(0.0018);
        const maxD1 = max(minD1, d2.sub(0.0018));
        If(d1.lessThan(minD1), () => {
          p1.addAssign(wn.mul(minD1.sub(d1)));
          posRW.element(i1).assign(vec4(p1, 0));
        }).Else(() => {
          If(d1.greaterThan(maxD1), () => {
            p1.addAssign(wn.mul(maxD1.sub(d1)));
            posRW.element(i1).assign(vec4(p1, 0));
          });
        });
      });
      return undefined;
    })().compute(baseNodes) as unknown as THREE.ComputeNode;

    // 4g. Velocity update + kinematic-relative visco-elastic damping (7 buffers).
    const velocityPass = Fn(() => {
      const i = instanceIndex;
      const tInfo = frameRO.element(OFF_TIME).toVar();
      const invDt = float(1).div(tInfo.x);
      const damp = tInfo.z;
      const meta = slipRO.element(i).toVar();
      const isBorder = meta.z.greaterThan(0.5);
      const vk = wallTargetRO.element(i).xyz.sub(wallPrevRO.element(i).xyz).mul(tInfo.w).toVar();

      const updateLayer = (nodeIdx: N, locked: N) => {
        If(locked, () => {
          velRW.element(nodeIdx).assign(vec4(vk, 0));
        }).Else(() => {
          const rawV = posRO.element(nodeIdx).xyz.sub(posPrevRO.element(nodeIdx).xyz).mul(invDt);
          const dv = vk.add(rawV.sub(vk).mul(damp)).toVar();
          const spd = dv.length().toVar();
          If(spd.greaterThan(3.5), () => {
            dv.mulAssign(float(3.5).div(spd));
          });
          velRW.element(nodeIdx).assign(vec4(dv, 0));
        });
      };

      updateLayer(i, isBorder.or(meta.x.lessThanEqual(0.02)));
      updateLayer(i.add(baseU), isBorder);
      updateLayer(i.add(base2U), isBorder);
      return undefined;
    })().compute(baseNodes) as unknown as THREE.ComputeNode;

    // Build shared tet, vertex-colored star recovery, and fibre passes once (reused cleanly across substeps!).
    const tetPasses = tetBatches.map((b) => makeTetBatchPass(b.offset, b.count));
    const kinRelaxPasses = nodeColorBatches.map((b) =>
      makeStarRecoveryPass(kinCageRW, b.offset, b.count, false, false, 0.025),
    );
    const kinStrictPasses = nodeColorBatches.map((b) =>
      makeStarRecoveryPass(kinCageRW, b.offset, b.count, false, true, 0.025),
    );
    const liveRecoveryPasses = nodeColorBatches.map((b) =>
      makeStarRecoveryPass(posRW, b.offset, b.count, true, true, 0.02),
    );
    const fibrePasses = fibreBatches.map((b) => makeFibreBatchPass(b.offset, b.count));
    const kinUnfoldSweeps: THREE.ComputeNode[] = [];
    for (let r = 0; r < KIN_RELAX_SWEEPS; r++) kinUnfoldSweeps.push(...kinRelaxPasses);
    for (let r = 0; r < KIN_STRICT_SWEEPS; r++) kinUnfoldSweeps.push(...kinStrictPasses);
    const kinUnfoldSnap: THREE.ComputeNode[] = [
      initKinFromRawPass,
      ...kinUnfoldSweeps,
      recordKinOffPass,
      syncWallFromKinPass,
    ];
    const kinUnfoldStep: THREE.ComputeNode[] = [
      warmStartKinPass,
      ...kinUnfoldSweeps,
      boundKinOffPass,
      kinLayerClampPass,
      syncWallFromKinPass,
    ];
    // Clamp interior layers strictly BEFORE strict star-guarded live recovery (locked wall & border nodes never move).
    const recoveryCycle: THREE.ComputeNode[] = [layerClampPass];
    for (let r = 0; r < RECOVERY_SWEEPS; r++) recoveryCycle.push(...liveRecoveryPasses);
    const rebaseRecovery: THREE.ComputeNode[] = [];
    for (let r = 0; r < REBASE_RECOVERY_SWEEPS; r++) rebaseRecovery.push(...liveRecoveryPasses);
    const substepPasses: THREE.ComputeNode[] = [];
    for (let s = 0; s < SUBSTEPS; s++) {
      const alphaVal = (s + 1) / SUBSTEPS;
      substepPasses.push(
        makePredictPass(alphaVal),
        makePinBorderPass(alphaVal),
        ...tetPasses,
        ...fibrePasses,
        makeSlideContactPass(alphaVal),
        ...recoveryCycle,
        velocityPass,
      );
    }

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
    })().compute(skinCount) as unknown as THREE.ComputeNode;

    // 6. 2-pass weighted Laplacian smoothing over soft skin vertices only (6 buffers).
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
      })().compute(skinCount) as unknown as THREE.ComputeNode;

    const smooth1Pass = makeSmoothPass(dispARO, dispBRW);
    const smooth2Pass = makeSmoothPass(dispBRO, dispARW);

    // 7. Compose the live skin and anchor the cleft before subdivision.
    // The finer tissue warp is applied once, after embossing (3-4 buffers).
    const anchorsRO = anchors ? storage(anchors, "vec4").toReadOnly() : null;
    const composeSkinPass = Fn(() => {
      const v = instanceIndex;
      const skin = kinSkinRO.element(v).xyz.add(dispARO.element(v).xyz).toVar();
      if (anchorsRO && pelvicLive) {
        const anchor = anchorsRO.element(v).toVar();
        If(anchor.w.greaterThan(0), () => {
          const bed = pelvicLive.mul(vec4(anchor.xyz, 1)).xyz;
          skin.assign(mix(skin, bed, anchor.w));
        });
      }
      targetSkinRW.element(v).assign(vec4(skin, 0));
      return undefined;
    })().compute(skinCount) as unknown as THREE.ComputeNode;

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
      targetStrainRW
        .element(v)
        .assign(vec4(stretch, compress, dirW.mul(d.x.mul(d.x)), dirW.mul(d.y.mul(d.y))));
      targetStrainDirRW
        .element(v)
        .assign(vec4(dirW.mul(d.x.mul(d.y)), dirW.mul(d.y.mul(d.z)), dirW.mul(d.z.mul(d.x)), dirW));
      return undefined;
    })().compute(skinCount) as unknown as THREE.ComputeNode;

    // 9. Derive exact live 4×4 delta matrix `T_live * T_stand⁻¹` for both 3D nipples from deformed breast skin (4 buffers).
    const nippleFramePass = Fn(() => {
      const side = instanceIndex;
      const tri = nippleTriRO.element(side).toVar();
      const p0 = targetSkinRO.element(tri.x).xyz.toVar();
      const p1 = targetSkinRO.element(tri.y).xyz.toVar();
      const p2 = targetSkinRO.element(tri.z).xyz.toVar();
      const refBase = side.mul(uint(5));
      const bary = nippleRefRO.element(refBase).xyz;
      const P = p0.mul(bary.x).add(p1.mul(bary.y)).add(p2.mul(bary.z)).toVar();
      const u1 = p1.sub(p0).toVar();
      const u2 = p2.sub(p0);
      const e1 = normalize(u1.add(vec3(1e-7, 0, 0))).toVar();
      const Nv = normalize(cross(u1, u2).add(vec3(0, 0, 1e-7))).toVar();
      const e2 = cross(Nv, e1).toVar();

      // Multiply column-major `T_live * T_stand⁻¹` where `T_live = [e1, e2, Nv, P]`.
      const outBase = side.mul(uint(4));
      for (let col = 0; col < 4; col++) {
        const b = nippleRefRO.element(refBase.add(uint(1 + col)));
        const outCol = e1.mul(b.x).add(e2.mul(b.y)).add(Nv.mul(b.z)).add(P.mul(b.w));
        nippleXformRW.element(outBase.add(uint(col))).assign(vec4(outCol, col === 3 ? 1 : 0));
      }
      return undefined;
    })().compute(2) as unknown as THREE.ComputeNode;

    // Cached batched compute sequences (1 WebGPU command buffer submit per frame instead of ~205).
    const tail = [
      spreadPass,
      smooth1Pass,
      smooth2Pass,
      composeSkinPass,
      strainPass,
      nippleFramePass,
    ];
    this.initSequence = [
      wallKinPosPass,
      wallKinNormPass,
      skinBasePass,
      extractKinCagePass,
      ...kinUnfoldSnap,
      copyPrevPass,
      ...substepPasses,
      ...tail,
    ];
    this.stepSequence = [
      copyPrevPass,
      wallKinPosPass,
      wallKinNormPass,
      skinBasePass,
      extractKinCagePass,
      ...kinUnfoldStep,
      ...substepPasses,
      ...tail,
    ];
    this.rebaseSequence = [
      wallKinPosPass,
      wallKinNormPass,
      skinBasePass,
      extractKinCagePass,
      ...kinUnfoldSnap,
      copyPrevPass,
      rebaseCagePass,
      ...rebaseRecovery,
      ...tail,
    ];
    this.resetSequence = [
      wallKinPosPass,
      wallKinNormPass,
      skinBasePass,
      extractKinCagePass,
      initKinFromRawPass,
      syncWallFromKinPass,
      copyPrevPass,
    ];

    const unique = new Set<THREE.ComputeNode>([
      copyPrevPass,
      skinBasePass,
      extractKinCagePass,
      ...kinUnfoldSnap,
      ...kinUnfoldStep,
      wallKinPosPass,
      wallKinNormPass,
      rebaseCagePass,
      layerClampPass,
      ...substepPasses,
      ...tail,
    ]);
    this.allPasses = [...unique];

    this.packFrameUniforms(standEval, 1 / 60);
  }

  /** Uploads per-frame 88-joint dual quaternions, corrective drivers, bone transforms, and capsule endpoints (3.4 KB). */
  private packFrameUniforms(pose: EvaluatedPose, dtFrame: number): void {
    this.pelvicFrame?.update(pose);
    const arr = this.frameArr;
    arr.set(pose.dualQuats, 0);
    arr.set(pose.drivers, 4 * OFF_DRIVERS);

    const spine3LiveInv = invertRigidMat4(pose.boneMatrices, this.jSpine3);
    mulMat4(this.spine3StandMat, 0, spine3LiveInv, 0, arr, 4 * OFF_SPINE3_TO_STAND);
    mulMat4(
      pose.boneMatrices,
      16 * this.jSpine3,
      this.spine3StandInv,
      0,
      arr,
      4 * OFF_STAND_TO_SPINE3,
    );

    const hipsLiveInv = invertRigidMat4(pose.boneMatrices, this.jHips);
    arr.set(hipsLiveInv, 4 * OFF_HIPS_INV);
    arr.set(pose.boneMatrices.subarray(16 * this.jHips, 16 * this.jHips + 16), 4 * OFF_HIPS_LIVE);

    const wj = pose.worldJoints;
    for (let c = 0; c < this.capJoints.length; c++) {
      const j = this.capJoints[c]!;
      const o = 4 * (OFF_CAPSULES + c);
      arr[o] = wj[3 * j]!;
      arr[o + 1] = wj[3 * j + 1]!;
      arr[o + 2] = wj[3 * j + 2]!;
      arr[o + 3] = 0;
    }

    const clampedFrame = Math.min(1 / 30, Math.max(1 / 240, dtFrame));
    const dtSub = clampedFrame / SUBSTEPS;
    const invDt2 = 1 / (dtSub * dtSub);
    const damp = Math.exp(-9.5 * dtSub);
    const oT = 4 * OFF_TIME;
    arr[oT] = dtSub;
    arr[oT + 1] = invDt2;
    arr[oT + 2] = damp;
    arr[oT + 3] = 1 / clampedFrame;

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
    arr[oF1 + 1] = 1 / (FIBRE_K * dtSub * dtSub);
    arr[oF1 + 2] = 0.18 * clampedFrame;
    arr[oF1 + 3] = Math.exp(-4.0 * clampedFrame);
    this.frameAttr.needsUpdate = true;
  }

  /** Resets GPU soft-tissue positions, velocities, and nipple frames back to exact standing Newton-FEM equilibrium. */
  reset(renderer: THREE.WebGPURenderer, standEval: EvaluatedPose): void {
    const { nodeCount } = this.topology.colored;
    const settled = this.rig.settledCage;
    const posArr = this.posAttr.array as Float32Array;
    const prevArr = this.posPrevAttr.array as Float32Array;
    const velArr = this.velAttr.array as Float32Array;
    for (let i = 0; i < nodeCount; i++) {
      const s3 = 3 * i;
      const d4 = 4 * i;
      posArr[d4] = prevArr[d4] = settled[s3]!;
      posArr[d4 + 1] = prevArr[d4 + 1] = settled[s3 + 1]!;
      posArr[d4 + 2] = prevArr[d4 + 2] = settled[s3 + 2]!;
      posArr[d4 + 3] = prevArr[d4 + 3] = 0;
    }
    velArr.fill(0);
    (this.kinOffAttr.array as Float32Array).fill(0);
    writeIdentityPair(this.nippleXform.array as Float32Array);
    this.posAttr.needsUpdate = true;
    this.posPrevAttr.needsUpdate = true;
    this.velAttr.needsUpdate = true;
    this.kinOffAttr.needsUpdate = true;
    this.nippleXform.needsUpdate = true;
    this.packFrameUniforms(standEval, 1 / 60);
    void renderer.compute(this.resetSequence as never);
    this.initialized = true;
  }

  /** Rebases GPU cage positions, wall history, and velocities cleanly onto a new pose after a clip switch or rejoin. */
  rebase(renderer: THREE.WebGPURenderer, pose: EvaluatedPose, dtFrame: number): void {
    this.packFrameUniforms(pose, dtFrame);
    void renderer.compute(this.rebaseSequence as never);
    this.initialized = true;
  }

  /** Advances GPU skinning + 4-substep volumetric XPBD soft-tissue + strain + nipple frames in one batched GPU submit. */
  step(renderer: THREE.WebGPURenderer, pose: EvaluatedPose, dtFrame: number): void {
    this.packFrameUniforms(pose, dtFrame);
    if (!this.initialized) {
      void renderer.compute(this.initSequence as never);
      this.initialized = true;
    } else {
      void renderer.compute(this.stepSequence as never);
    }
  }

  dispose(): void {
    for (const pass of this.allPasses) pass.dispose();
    for (const attr of this.held) attr.dispose();
  }
}

export { DRIVER, RIG_JOINTS };
