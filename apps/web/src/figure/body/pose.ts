import { floorSwing, type GroundSupport, solePoint, supportPlane } from "./ground.ts";
import { HIP_FINGERS, HIP_NORMAL, PALM } from "./hand.ts";
import { type BodyModel, clamp, long, smooth } from "./model.ts";

/*
 * Articulation for Google GNM's 64-joint skeleton upgraded with:
 * 1. Procedural 24-joint swing-twist limb distribution (matching GNM's 88-joint
 *    deformation rig to eliminate forearm/upper-arm/thigh/shin candy-wrapper collapse).
 * 2. Hemisphere-aligned Dual Quaternion Skinning (DQS) to preserve joint volume.
 * 3. Anatomical pose-space musculoskeletal correctives (deltoid, biceps, pectorals,
 *    olecranon, glutes, quadriceps, patella, hamstrings, calves, ribcage breathing)
 *    evaluated consistently on both CPU and WebGPU.
 */

export type Vec = readonly [number, number, number];
/** Unit quaternion in `(x, y, z, w)` order. */
export type Quat = readonly [number, number, number, number];

/** 64 control joints + 24 procedural limb-twist helpers (3 per limb × 8 limbs). */
const RIG_JOINTS = 88;
/** Number of scalar anatomical pose-corrective / expression drivers. */
const DRIVER_COUNT = 16;
/**
 * Hip-localized bulge-free DQS-LBS blend factor (`(1 - β) * DQS + β * twist-LBS`, Kavan & Sorkine 2012).
 * Only the hip-pelvis junction (`ty ∈ [0.60, 0.98]`) exhibits significant DQS radial bulging (~4.5% in deep squats);
 * keeping shoulders, axillae, elbows, knees, and ankles at pure DQS (`β = 0`) avoids LBS crease pinching there.
 */
export const SKIN_LBS_BLEND = 0.55;

/** Evaluates the smooth per-vertex bulge-free LBS blend weight from canonical template height `ty`. */
export const skinLbsWeight = (ty: number): number =>
  SKIN_LBS_BLEND * smooth(0.6, 0.72, ty) * smooth(0.98, 0.9, ty);

export const DRIVER = {
  breathIn: 0,
  leftElbowFlex: 1,
  rightElbowFlex: 2,
  leftShoulderRaise: 3,
  rightShoulderRaise: 4,
  leftShoulderAdduct: 5,
  rightShoulderAdduct: 6,
  leftHipFlex: 7,
  rightHipFlex: 8,
  leftKneeFlex: 9,
  rightKneeFlex: 10,
  spineFlex: 11,
  spineTwist: 12,
  leftHipAbduct: 13,
  rightHipAbduct: 14,
  blink: 15,
} as const;

/** Player's reach in shoulder space. A normal brings the palm to the skin. */
export interface ArmGuide {
  readonly side: "left" | "right";
  readonly part: "hand" | "elbow";
  readonly point: Vec;
  readonly normal?: Vec;
  readonly clearance: number;
  readonly contact: number;
  readonly weight: number;
}

/** A complete skeletal and facial pose frame in GNM's 64-joint bone-aligned space. */
export interface PoseFrame {
  /** Local axis-angle rotations for named control joints (radians about world-aligned rest axes). */
  readonly rotations: ReadonlyMap<string, Vec>;
  /** Loads about the parent axes, applied after authored reaches and before skin correctives. */
  readonly reaction?: ReadonlyMap<number, Vec>;
  /** A released arm may still be returning as the next reach starts. */
  readonly guides?: readonly ArmGuide[];
  readonly touchExpression?: Vec;
  /** Knee yield about the hip-to-ankle axis, left then right. */
  readonly swivel?: readonly [number, number];
  /** Ease an interrupted stride onto its existing support points. */
  readonly plant?: number;
  /** Optional unbounded world-Y yaw composed outside local hips pitch/roll so turns keep tilt across revolutions. */
  readonly rootYaw?: number;
  /** Player's turn about the figure's place on the floor, outside the entire animated pose. */
  readonly heading?: number;
  /** World-space root translation delta on top of standing floor alignment (metres). */
  readonly rootOffset: Vec;
  /** Left and right footprints about the standing root, in radians and metres. */
  readonly feet?: readonly [Footprint, Footprint];
  /** Reach the fitted rear hip. Lift clear of the surface before and after the strike. */
  readonly hipHold?: {
    readonly side?: "left" | "right";
    readonly point: Vec;
    readonly weight: number;
    readonly press: number;
    readonly lift: number;
  };
  /** Release the resting finger curl, left then right. */
  readonly openHands?: readonly [number, number];
  /** Eyelid closure share along `model.closed` (`0` wide open, `0.13` relaxed, `1` shut). */
  readonly blink: number;
  /** Respiratory cycle (`-0.25` exhale, `0` resting neutral, `1` deep inhale). */
  readonly breath: number;
  /** Subtle gaze yaw/pitch (radians) added onto `left_eye` and `right_eye`. */
  readonly gazeYaw: number;
  readonly gazePitch: number;
  /** Smile, brow and jaw accents timed to a gesture. */
  readonly expression?: Vec;
}

interface Footprint {
  readonly yaw: number;
  readonly lift: number;
  /** Scale the fitted track, stagger the feet and turn the toes out about each ankle. */
  readonly stance?: { readonly width: number; readonly advance: number; readonly turnout: number };
  /** Ankle and toe pitch in radians. Walking also advances from the fitted hip in metres. */
  readonly step?: { readonly forward?: number; readonly pitch: number; readonly toe: number };
}

/** Evaluated 88-joint dual-quaternion rig plus 64 world 4×4 bone matrices and 16 corrective drivers. */
export interface EvaluatedPose {
  /** 88 dual quaternions packed as `[qr.x, qr.y, qr.z, qr.w, qd.x, qd.y, qd.z, qd.w]`. */
  readonly dualQuats: Float32Array<ArrayBuffer>;
  /** 64 world affine transforms (column-major 4×4 per joint, mapping rest space -> posed space). */
  readonly boneMatrices: Float32Array<ArrayBuffer>;
  /** 64 world joint positions in posed space (metres, after floor shift). */
  readonly worldJoints: Float32Array<ArrayBuffer>;
  /** 16 scalar anatomical corrective & expression weights (`DRIVER.*`). */
  readonly drivers: Float32Array<ArrayBuffer>;
}

/** A point on the fitted support hull, in bone-rest space. */
export interface SoleLandmark {
  readonly joint: number;
  readonly p: Vec;
  /** Optional articulated distal toe joint (`toe_base`), bone-rest sample, and blend weight matching `visible.ts`. */
  readonly toeJoint?: number;
  readonly pToe?: Vec;
  readonly toeWeight?: number;
}

/** Per-model procedural 88-joint skinning weights derived once from GNM's 64-joint template. */
interface TwistSkinning {
  readonly boneIndex: Uint8Array<ArrayBuffer>;
  readonly boneWeight: Float32Array<ArrayBuffer>;
  /** For each of the 8 twistable limbs: `[boneIdx, childIdx, twistDriverIdx, twistBase, keepBaseTwist]`. */
  readonly limbs: readonly LimbTwistSpec[];
}

interface LimbTwistSpec {
  readonly bone: number;
  readonly child: number;
  /** Joint whose axial twist drives the 3 helpers (`bone` for proximal limbs, `child` for distal). */
  readonly driver: number;
  /** First helper joint index in `64..87` (occupies `helperBase .. helperBase + 2`). */
  readonly helperBase: number;
  /** If true, `bone` drops its own axial twist so helpers distribute `0 -> 0.25 -> 0.50 -> 0.75 -> 1.0`. */
  readonly stripOwnTwist: boolean;
}

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const offset = (a: Vec, b: Vec, w: number): Vec => [
  a[0] + w * b[0],
  a[1] + w * b[1],
  a[2] + w * b[2],
];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const IDENTITY_Q: Quat = [0, 0, 0, 1];
const ZERO_V: Vec = [0, 0, 0];

/** Unit quaternion from axis and angle (radians). */
function quatAxisAngle(axis: Vec, angle: number): Quat {
  const len = long(axis[0], axis[1], axis[2]);
  if (len < 1e-12 || Math.abs(angle) < 1e-12) return IDENTITY_Q;
  const half = 0.5 * angle;
  const s = Math.sin(half) / len;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)];
}

/** Unit quaternion from compact axis-angle vector `v` (`|v|` = angle in radians). */
function quatFromAxisAngleVec(v: Vec): Quat {
  const angle = long(v[0], v[1], v[2]);
  if (angle < 1e-12) return IDENTITY_Q;
  const s = Math.sin(0.5 * angle) / angle;
  return [v[0] * s, v[1] * s, v[2] * s, Math.cos(0.5 * angle)];
}

/** Quaternion multiplication `a * b` (`b` applied first, then `a`). */
function quatMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/** Inverse of a unit quaternion. */
function quatConj(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

/** Shortest swing from a limb's current direction to its target. */
function aim(q: Quat, bone: Vec, target: Vec): Quat {
  const from = quatRotate(q, bone);
  const [x, y, z] = cross(from, target);
  const w = long(...from) * long(...target) + dot(from, target);
  const length = Math.hypot(x, y, z, w);
  return length > 1e-10 ? quatMul([x / length, y / length, z / length, w / length], q) : q;
}

/** Law of cosines with a pole marking which way the elbow or knee bends. */
function hinge(span: Vec, pole: Vec, upper: number, lower: number): Vec {
  const length = Math.max(1e-8, long(...span));
  const along = (upper * upper - lower * lower + length * length) / (2 * length);
  const bend = Math.sqrt(Math.max(0, upper * upper - along * along));
  const normal = cross(cross(span, pole), span);
  return offset(
    offset([0, 0, 0], span, along / length),
    normal,
    bend / Math.max(1e-8, long(...normal)),
  );
}

function blendRotation(from: Quat, to: Quat, weight: number): Quat {
  const delta = rotationVector(quatMul(to, quatConj(from)));
  return quatMul(quatAxisAngle(delta, weight * long(...delta)), from);
}

/** Recover the local axis-angle change for the same pose correctives as authored joints. */
function rotationVector(q: Quat): Vec {
  const [x, y, z, w] = q;
  const length = long(x, y, z);
  if (length < 1e-10) return [0, 0, 0];
  const scale = (2 * Math.atan2(length, Math.abs(w)) * (w < 0 ? -1 : 1)) / length;
  return [x * scale, y * scale, z * scale];
}

/** Rotates vector `v` by unit quaternion `q`. */
export function quatRotate(q: Quat, v: Vec): Vec {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

/** Converts a rigid transform `(q, t)` (`p' = q*p*q^-1 + t`) to unit dual quaternion `(qr, qd)`. */
function writeDualQuat(out: Float32Array, idx: number, q: Quat, t: Vec): void {
  const o = 8 * idx;
  const [qx, qy, qz, qw] = q;
  const [tx, ty, tz] = t;
  out[o] = qx;
  out[o + 1] = qy;
  out[o + 2] = qz;
  out[o + 3] = qw;
  // q_d = 0.5 * (tx, ty, tz, 0) * q_r
  out[o + 4] = 0.5 * (tx * qw + ty * qz - tz * qy);
  out[o + 5] = 0.5 * (-tx * qz + ty * qw + tz * qx);
  out[o + 6] = 0.5 * (tx * qy - ty * qx + tz * qw);
  out[o + 7] = 0.5 * (-tx * qx - ty * qy - tz * qz);
}

/** Writes column-major 4×4 matrix for rigid transform `(q, t)` into `out[16*idx..]`. */
function writeMat4(out: Float32Array, idx: number, q: Quat, t: Vec): void {
  const [x, y, z, w] = q;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  const o = 16 * idx;
  out[o] = 1 - (yy + zz);
  out[o + 1] = xy + wz;
  out[o + 2] = xz - wy;
  out[o + 3] = 0;
  out[o + 4] = xy - wz;
  out[o + 5] = 1 - (xx + zz);
  out[o + 6] = yz + wx;
  out[o + 7] = 0;
  out[o + 8] = xz + wy;
  out[o + 9] = yz - wx;
  out[o + 10] = 1 - (xx + yy);
  out[o + 11] = 0;
  out[o + 12] = t[0];
  out[o + 13] = t[1];
  out[o + 14] = t[2];
  out[o + 15] = 1;
}

/** How far each joint of a resting hand's fingers bends, from the knuckle on, in radians. */
const CURL: Readonly<Record<string, readonly number[]>> = {
  thumb: [0.06, 0.12, 0.16],
  index: [0.2, 0.3, 0.2],
  middle: [0.27, 0.37, 0.25],
  ring: [0.33, 0.42, 0.28],
  pinky: [0.36, 0.44, 0.3],
};

/** Cached procedural 88-joint skinning tables per `BodyModel`. */
const twistCache = new WeakMap<BodyModel, TwistSkinning>();

/** The arm influence can double over a single triangle in the axilla.
 * Transfer only the excess to its parent shoulder before splitting twist
 * weights. The outer deltoid and arm shaft keep their original motion.
 * Coordinates are in the canonical template, in metres. */
export function shoulderShare(x: number, y: number, z: number, weight: number) {
  const limit = smooth(0.145, 0.245, Math.abs(x));
  return (
    Math.max(0, weight - limit) *
    smooth(0.09, 0.015, z) *
    smooth(1.13, 1.25, y) *
    smooth(1.46, 1.35, y)
  );
}

/**
 * Derives GNM's 24 procedural limb-twist helper skinning weights from the 64-joint
 * template once per `BodyModel`. Each limb splits smoothly across `[0, 0.25, 0.5, 0.75]`
 * along its bone axis so forearm pronation, shoulder torsion, and hip/knee twist never
 * candy-wrapper collapse.
 */
export function twistSkinningOf(model: BodyModel): TwistSkinning {
  const cached = twistCache.get(model);
  if (cached !== undefined) return cached;

  const jIdx = (name: string) => model.jointNames.indexOf(name);
  const defs: readonly (readonly [string, string, string, boolean])[] = [
    ["left_arm", "left_elbow", "left_arm", true],
    ["right_arm", "right_elbow", "right_arm", true],
    ["left_elbow", "left_hand", "left_hand", false],
    ["right_elbow", "right_hand", "right_hand", false],
    ["left_leg", "left_knee", "left_leg", true],
    ["right_leg", "right_knee", "right_leg", true],
    ["left_knee", "left_foot", "left_foot", false],
    ["right_knee", "right_foot", "right_foot", false],
  ];

  const limbs: LimbTwistSpec[] = defs.map(([boneName, childName, driverName, strip], i) => ({
    bone: jIdx(boneName),
    child: jIdx(childName),
    driver: jIdx(driverName),
    helperBase: 64 + 3 * i,
    stripOwnTwist: strip,
  }));

  const leftArm = jIdx("left_arm"),
    rightArm = jIdx("right_arm");
  const byBone = new Map<number, LimbTwistSpec>();
  for (const limb of limbs) byBone.set(limb.bone, limb);

  const { n, template: T, joints: J, boneIndex: srcIdx, boneWeight: srcWt } = model;
  const boneIndex = new Uint8Array(4 * n);
  const boneWeight = new Float32Array(4 * n);

  // Four pairs of twist helpers and one shared shoulder before keeping the top four.
  const accIdx = new Int32Array(9);
  const accWt = new Float32Array(accIdx.length);

  for (let v = 0; v < n; v++) {
    const px = T[3 * v]!;
    const py = T[3 * v + 1]!;
    const pz = T[3 * v + 2]!;
    let count = 0;

    const addWeight = (b: number, w: number) => {
      if (w <= 1e-6) return;
      for (let i = 0; i < count; i++) {
        if (accIdx[i] === b) {
          accWt[i]! += w;
          return;
        }
      }
      if (count < accIdx.length) {
        accIdx[count] = b;
        accWt[count] = w;
        count++;
      }
    };

    for (let k = 0; k < 4; k++) {
      const b = srcIdx[4 * v + k]!;
      let w = srcWt[4 * v + k]!;
      if (w <= 0) continue;
      if (b === leftArm || b === rightArm) {
        const share = shoulderShare(px, py, pz, w);
        addWeight(model.parents[b]!, share);
        w -= share;
      }
      const limb = byBone.get(b);
      if (limb === undefined) {
        addWeight(b, w);
        continue;
      }
      const ax = J[3 * limb.bone]!;
      const ay = J[3 * limb.bone + 1]!;
      const az = J[3 * limb.bone + 2]!;
      const bx = J[3 * limb.child]!;
      const by = J[3 * limb.child + 1]!;
      const bz = J[3 * limb.child + 2]!;
      const dx = bx - ax;
      const dy = by - ay;
      const dz = bz - az;
      const len2 = dx * dx + dy * dy + dz * dz || 1;
      const frac = clamp(((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / len2, 0, 0.999);
      // 4 linear segments along [0, 0.25, 0.50, 0.75, 1.0]: nodes are [bone, h0, h1, h2, h2].
      const scaled = frac * 4;
      const seg = Math.min(3, Math.floor(scaled));
      const f = scaled - seg;
      const jointAt = (s: number) => (s === 0 ? limb.bone : limb.helperBase + Math.min(2, s - 1));
      const j0 = jointAt(seg);
      const j1 = jointAt(seg + 1);
      if (j0 === j1) addWeight(j0, w);
      else {
        addWeight(j0, w * (1 - f));
        addWeight(j1, w * f);
      }
    }

    // Keep top 4 weights and renormalize to 1.0.
    for (let i = 0; i < count; i++) {
      let best = i;
      for (let j = i + 1; j < count; j++) if (accWt[j]! > accWt[best]!) best = j;
      if (best !== i) {
        const ti = accIdx[i]!;
        const tw = accWt[i]!;
        accIdx[i] = accIdx[best]!;
        accWt[i] = accWt[best]!;
        accIdx[best] = ti;
        accWt[best] = tw;
      }
    }
    const kept = Math.min(4, count);
    let sum = 0;
    for (let k = 0; k < kept; k++) sum += accWt[k]!;
    const inv = sum > 0 ? 1 / sum : 1;
    for (let k = 0; k < kept; k++) {
      boneIndex[4 * v + k] = accIdx[k]!;
      boneWeight[4 * v + k] = accWt[k]! * inv;
    }
  }

  const result: TwistSkinning = { boneIndex, boneWeight, limbs };
  twistCache.set(model, result);
  return result;
}

/**
 * Evaluates anatomical pose-space corrective displacement (metres, along outward rest normal
 * and local tangent) for a single template vertex `r` given the 16 scalar pose drivers.
 * Identical formula runs in `render/dynamics.ts` on WebGPU so CPU and GPU match exactly.
 */
export function correctiveOffset(
  rx: number,
  ry: number,
  rz: number,
  nx: number,
  ny: number,
  nz: number,
  drivers: ArrayLike<number>,
  out: Float32Array,
  at: number,
  _isWall = false,
): void {
  const bell = (d: number, w: number) => Math.exp(-((d / w) * (d / w)));
  const ax = Math.abs(rx);
  const isLeft = rx >= 0;
  let dn = 0;
  let dx = 0;
  let dy = 0;
  let dz = 0;
  // Apply identical crease anti-bulge to both wall and skin so thin joint borders move cohesively without wall-skin penetration.
  const creaseScale = 1;

  // 1. Costal + diaphragmatic breathing expansion (ribcage bucket/pump-handle + epigastrium).
  const breath = drivers[DRIVER.breathIn] ?? 0;
  if (Math.abs(breath) > 1e-4 && ry > 0.94 && ry < 1.4 && ax < 0.22) {
    const ribs = bell(ry - 1.21, 0.115) * smooth(0.22, 0.14, ax);
    const front = smooth(-0.04, 0.08, rz);
    const lateral = smooth(0.06, 0.15, ax) * smooth(-0.08, 0.04, rz);
    const belly = bell(ax, 0.085) * bell(ry - 1.03, 0.065) * smooth(0.06, 0.13, rz);
    dn += breath * (0.0082 * ribs * (0.62 * front + 0.48 * lateral) + 0.0052 * belly);
    dy += breath * 0.0032 * ribs * smooth(1.16, 1.34, ry);
  }

  // 2. Shoulder elevation/flexion & adduction (deltoid cap, pectoralis, axillary smoothing).
  const sRaise =
    (isLeft ? drivers[DRIVER.leftShoulderRaise] : drivers[DRIVER.rightShoulderRaise]) ?? 0;
  const sAdd =
    (isLeft ? drivers[DRIVER.leftShoulderAdduct] : drivers[DRIVER.rightShoulderAdduct]) ?? 0;
  if ((sRaise > 1e-4 || sAdd > 1e-4) && ry > 1.14 && ry < 1.46) {
    const deltoid = bell(ax - 0.215, 0.048) * bell(ry - 1.345, 0.055);
    const pec = bell(ax - 0.115, 0.065) * bell(ry - 1.275, 0.06) * smooth(0.03, 0.1, rz);
    const axilla = bell(ax - 0.175, 0.032) * bell(ry - 1.295, 0.035) * smooth(0.06, -0.02, rz);
    dn += sRaise * (0.0032 * deltoid + 0.0014 * pec - 0.004 * creaseScale * axilla);
    dy += sRaise * 0.0028 * deltoid;
    if (sAdd > 1e-4) {
      const side = isLeft ? 1 : -1;
      dn += sAdd * 0.0038 * pec;
      dx -= side * sAdd * 0.0052 * pec;
    }
  }

  // 3. Elbow flexion (biceps peak, brachioradialis, olecranon volume, cubital anti-bulge).
  const eFlex = (isLeft ? drivers[DRIVER.leftElbowFlex] : drivers[DRIVER.rightElbowFlex]) ?? 0;
  if (eFlex > 1e-4 && ax > 0.17 && ry > 0.98 && ry < 1.38) {
    // Along arm in scan pose (shoulder at 0.176, 1.371; elbow at 0.356, 1.187).
    const u = (ax - 0.176) * 0.7 - (ry - 1.371) * 0.714;
    const v = (ax - 0.176) * 0.714 + (ry - 1.371) * 0.7;
    const w = rz + 0.018;
    const biceps = bell(u - 0.145, 0.048) * smooth(0.0, 0.032, w) * smooth(-0.02, 0.025, v);
    const brachi = bell(u - 0.3, 0.042) * smooth(0.0, 0.032, w);
    const olecranon = bell(u - 0.255, 0.028) * smooth(0.01, -0.025, w);
    const cubital = bell(u - 0.25, 0.026) * smooth(0.0, 0.03, w);
    dn +=
      eFlex *
      (0.0035 * biceps + 0.002 * brachi + 0.002 * olecranon - 0.0105 * creaseScale * cubital);
  }

  // 4. Hip flexion & abduction (gluteal curve preservation, anterior inguinal DQS anti-bulge).
  const hFlex = (isLeft ? drivers[DRIVER.leftHipFlex] : drivers[DRIVER.rightHipFlex]) ?? 0;
  const hAbd = (isLeft ? drivers[DRIVER.leftHipAbduct] : drivers[DRIVER.rightHipAbduct]) ?? 0;
  if ((hFlex > 1e-4 || Math.abs(hAbd) > 1e-4) && ry > 0.58 && ry < 0.98) {
    const glute = bell(ax - 0.095, 0.065) * bell(ry - 0.825, 0.068) * smooth(-0.02, -0.09, rz);
    const inguinal = bell(ax - 0.095, 0.072) * bell(ry - 0.84, 0.056) * smooth(0.005, 0.075, rz);
    const lateralHip = bell(ax - 0.165, 0.045) * bell(ry - 0.85, 0.065);
    // Counteract gluteal flattening on the posterior curve and DQS candy-bulge in the front groin crease.
    dn += hFlex * (0.0028 * glute - 0.0185 * creaseScale * inguinal);
    dz -= hFlex * 0.0014 * glute;
    dn += hAbd * 0.0032 * lateralHip;
  }

  // 5. Knee flexion (patellar contour, lateral calf/hamstring flare, popliteal DQS anti-bulge).
  const kFlex = (isLeft ? drivers[DRIVER.leftKneeFlex] : drivers[DRIVER.rightKneeFlex]) ?? 0;
  if (kFlex > 1e-4 && ry > 0.24 && ry < 0.66) {
    const patella = bell(ry - 0.475, 0.036) * smooth(0.015, 0.055, rz);
    const hamCalfLat =
      (bell(ry - 0.56, 0.06) + bell(ry - 0.375, 0.055)) *
      smooth(0.02, -0.04, rz) *
      smooth(0.025, 0.06, Math.abs(ax - 0.135));
    const popliteal = bell(ry - 0.468, 0.046) * smooth(0.01, -0.045, rz);
    dn += kFlex * (0.0025 * patella + 0.002 * hamCalfLat - 0.0185 * creaseScale * popliteal);
  }

  // 6. Spine flexion & axial twist volume conservation around waist/obliques and anterior abdominal crease.
  const sFlex = drivers[DRIVER.spineFlex] ?? 0;
  const sTwist = drivers[DRIVER.spineTwist] ?? 0;
  if ((Math.abs(sFlex) > 1e-4 || Math.abs(sTwist) > 1e-4) && ry > 0.88 && ry < 1.24 && ax < 0.2) {
    const waistBand = bell(ry - 1.04, 0.095);
    const lumbar = waistBand * bell(ax - 0.04, 0.045) * smooth(-0.02, -0.08, rz);
    const abdCrease = bell(ry - 1.01, 0.075) * smooth(0.2, 0.11, ax) * smooth(0.01, 0.085, rz);
    const oblique = waistBand * smooth(0.08, 0.15, ax);
    dn +=
      Math.max(0, sFlex) * (0.0022 * lumbar - 0.014 * creaseScale * abdCrease) +
      Math.abs(sTwist) * 0.0032 * oblique;
  }

  out[at] = dx + dn * nx;
  out[at + 1] = dy + dn * ny;
  out[at + 2] = dz + dn * nz;
}

/** Brings a body from the scan's spread arms and flat hands to standing at ease or any live pose. */
export class Poser {
  readonly model: BodyModel;
  readonly twist: TwistSkinning;
  private readonly jointMap: ReadonlyMap<string, number>;
  private readonly fingers: readonly number[][];
  private readonly jHips: number;
  private readonly jLeftEye: number;
  private readonly jRightEye: number;
  private readonly jDriver: readonly [
    lArm: number,
    rArm: number,
    lElb: number,
    rElb: number,
    lLeg: number,
    rLeg: number,
    lKnee: number,
    rKnee: number,
    sp1: number,
    sp2: number,
    sp3: number,
  ];
  // Reusable per-instance scratch arrays eliminating ~450 tiny JS array allocations per frame.
  private readonly scratchLocalQ: Quat[];
  private readonly scratchDelta: Vec[];
  private readonly activeWorldQ: Quat[];
  private readonly activeWorldT: Vec[];
  private readonly scratchWorldQ: [number, number, number, number][];
  private readonly scratchWorldT: [number, number, number][];
  private readonly scratchEffQ: [number, number, number, number][];
  private readonly scratchEffT: [number, number, number][];

  constructor(model: BodyModel) {
    this.model = model;
    this.twist = twistSkinningOf(model);
    const map = new Map<string, number>();
    for (let idx = 0; idx < model.jointNames.length; idx++) {
      map.set(model.jointNames[idx]!, idx);
    }
    this.jointMap = map;
    this.jHips = map.get("hips") ?? 0;
    this.jLeftEye = map.get("left_eye") ?? -1;
    this.jRightEye = map.get("right_eye") ?? -1;
    const j = (name: string) => map.get(name) ?? 0;
    this.jDriver = [
      j("left_arm"),
      j("right_arm"),
      j("left_elbow"),
      j("right_elbow"),
      j("left_leg"),
      j("right_leg"),
      j("left_knee"),
      j("right_knee"),
      j("spine_1"),
      j("spine_2"),
      j("spine_3"),
    ];
    const count = model.jointNames.length;
    this.scratchLocalQ = Array.from({ length: count }, () => IDENTITY_Q);
    this.scratchDelta = Array.from({ length: count }, () => ZERO_V);
    this.scratchWorldQ = Array.from({ length: count }, () => [0, 0, 0, 1]);
    this.scratchWorldT = Array.from({ length: count }, () => [0, 0, 0]);
    this.activeWorldQ = this.scratchWorldQ.slice();
    this.activeWorldT = this.scratchWorldT.slice();
    this.scratchEffQ = Array.from({ length: count }, () => [0, 0, 0, 1]);
    this.scratchEffT = Array.from({ length: count }, () => [0, 0, 0]);
    this.fingers = ["left", "right"].map((side) =>
      Object.entries(CURL).flatMap(([finger, angles]) =>
        finger === "thumb" ? [] : angles.map((_, i) => map.get(`${side}_hand_${finger}_${i + 1}`)!),
      ),
    );
  }

  /** Where the 64 control joints sit in a body of these shape weights. */
  joints(z: Float64Array): Float64Array {
    const { joints, jointBasis } = this.model;
    const J = Float64Array.from(joints);
    for (let i = 0; i < z.length; i++) {
      for (let j = 0; j < J.length; j++) J[j]! += z[i]! * jointBasis[i * J.length + j]!;
    }
    return J;
  }

  private at(J: ArrayLike<number>, name: string): Vec {
    const i = 3 * (this.jointMap.get(name) ?? 0);
    return [J[i]!, J[i + 1]!, J[i + 2]!];
  }

  /** Fit the hanging upper arm against the flank, then let the forearm clear the hip. */
  private restingArm(P: Float32Array, J: ArrayLike<number>) {
    const { template: T, skinCount } = this.model;
    const shoulder = this.at(J, "left_arm");
    const elbow = this.at(J, "left_elbow");
    const hand = this.at(J, "left_hand");
    const upper = sub(elbow, shoulder);
    const length = Math.hypot(upper[0], upper[1]);
    const forearm = long(...sub(hand, elbow));
    const ax = upper[0] / length,
      ay = upper[1] / length;
    // Sample just below mid-humerus, clear of the shared axillary fold.
    // A rounded probe discounts points away from the contact line, in
    // particular the chest in front of the arm. Work in the open scan.
    const along = 0.58 * length;
    const depth = shoulder[2] + 0.58 * upper[2];
    let hip = 0,
      ribs = 0,
      medial = 0;
    for (let v = 0; v < skinCount; v++) {
      const k = 3 * v,
        x = Math.abs(T[k]!),
        y = T[k + 1]!;
      const side = Math.abs(P[k]!);
      if (y > 0.68 && y < 1 && x < 0.24) hip = Math.max(hip, side);
      if (y < 1.05 || y > 1.4 || x > 0.38) continue;
      const dx = side - shoulder[0],
        dy = P[k + 1]! - shoulder[1],
        dz = P[k + 2]! - depth;
      const distance = x < 0.18 ? dy + along : dx * ax + dy * ay - along;
      const drop = (distance * distance + dz * dz) / (0.32 * length);
      if (x < 0.18) ribs = Math.max(ribs, side - drop);
      if (x > 0.2) medial = Math.max(medial, dx * ay - dy * ax - drop);
    }
    // Skin and muscle can yield. Only the inner part of the arm sets
    // the skeletal angle. The cage solves pressure over the remaining pad.
    const hang = clamp(Math.atan2(ribs + 0.69 * medial - shoulder[0], along), 0.018, 0.375);
    const reach = hip + 0.2 * forearm - shoulder[0];
    const carry = 0.23;
    const clear = (reach - forearm * Math.sin(carry)) / (length + forearm);
    const angle = Math.max(hang, Math.asin(clamp(clear, 0, 0.75)));
    const wrist = (reach - length * Math.sin(angle)) / forearm;
    return {
      lower: Math.atan2(ax, -ay) - angle,
      carry: clamp(Math.asin(clamp(wrist, 0, 1)) - angle, 0, carry),
    };
  }

  /** Fit an authored wrist target relative to the shoulder. The resulting
   * joint angles can be blended into a moving pose before any player input. */
  armPose(
    J: ArrayLike<number>,
    base: readonly Quat[],
    side: "left" | "right",
    reach: Vec,
    pole: Vec,
    fingers: Vec,
    facing: Vec,
    raise = 0,
  ) {
    const at = (part: string) => this.at(J, `${side}_${part}`);
    const rest = (part: string) => base[this.jointMap.get(`${side}_${part}`)!]!;
    const upper = sub(at("elbow"), at("arm")),
      lower = sub(at("hand"), at("elbow"));
    const span = offset(
      ZERO_V,
      reach,
      Math.min(1, (long(...upper) + long(...lower) - 0.004) / long(...reach)),
    );
    const bend = hinge(span, pole, long(...upper), long(...lower));
    // Fit the humerus in the raised clavicle frame. Subtracting an angle
    // after solving would rotate the elbow out of its intended plane.
    const shoulder = quatMul(quatAxisAngle([0, 0, 1], raise), rest("shoulder"));
    const arm = aim(quatMul(shoulder, rest("arm")), upper, bend);
    const fore = aim(quatMul(arm, rest("elbow")), lower, sub(span, bend));
    const index = at("hand_index_1"),
      pinky = at("hand_pinky_1");
    const across = sub(index, pinky),
      palm = sub(offset(pinky, across, 0.5), at("hand"));
    const normal = side === "left" ? cross(palm, across) : cross(across, palm);
    const aligned = aim(
      aim(IDENTITY_Q, palm, fingers),
      normal,
      cross(cross(fingers, facing), fingers),
    );
    const delta = (parent: Quat, target: Quat, part: string) =>
      rotationVector(quatMul(quatMul(quatConj(parent), target), quatConj(rest(part))));
    // Pronation belongs along the forearm. Turning about its own axis
    // leaves the wrist position and the solved elbow bend intact.
    const roll = dot(delta(fore, aligned, "hand"), lower) / long(...lower);
    const turned = quatMul(fore, quatAxisAngle(lower, clamp(0.82 * roll, -1.16, 1.16)));
    return {
      raise,
      arm: delta(shoulder, arm, "arm"),
      elbow: delta(arm, turned, "elbow"),
      hand: delta(turned, aligned, "hand"),
    };
  }

  /** Base standing-at-ease local joint quaternions for a body's proportions. */
  standingQuats(P: Float32Array, J: ArrayLike<number>): Quat[] {
    const quats: Quat[] = Array.from({ length: this.model.jointNames.length }, () => IDENTITY_Q);
    const set = (name: string, q: Quat) => {
      const idx = this.jointMap.get(name);
      if (idx !== undefined) quats[idx] = q;
    };
    const { lower: arms, carry } = this.restingArm(P, J);
    const stance = 0.028;
    for (const [side, s] of [
      ["left", -1],
      ["right", 1],
    ] as const) {
      set(`${side}_shoulder`, quatAxisAngle([0, 0, 1], s * arms * 0.14));
      const upper = sub(this.at(J, `${side}_elbow`), this.at(J, `${side}_arm`));
      const fore = sub(this.at(J, `${side}_hand`), this.at(J, `${side}_elbow`));
      const lower = quatAxisAngle([0, 0, 1], s * arms * 0.86);
      set(`${side}_arm`, quatMul(lower, quatAxisAngle(upper, -s * 0.12)));
      const bent = quatAxisAngle([1, 0, 0], side === "left" ? -0.2 : -0.27);
      const outward = quatAxisAngle([0, 0, 1], -s * carry);
      set(`${side}_elbow`, quatMul(outward, quatMul(bent, quatAxisAngle(fore, -s * 0.5))));
      set(`${side}_hand`, quatAxisAngle(fore, -s * 0.5));
      set(`${side}_leg`, quatAxisAngle([0, 0, 1], s * stance));
      set(`${side}_foot`, quatAxisAngle([0, 0, 1], -s * stance));
      const joint = (name: string) => this.at(J, `${side}_hand${name}`);
      const forward = sub(joint("_middle_1"), joint(""));
      const across = sub(joint("_index_1"), joint("_pinky_1"));
      const out = cross(forward, across);
      const palm: Vec = out[1] > 0 ? [-out[0], -out[1], -out[2]] : out;
      for (const [finger, angles] of Object.entries(CURL)) {
        angles.forEach((angle, i) => {
          const along = sub(joint(`_${finger}_${i + 2}`), joint(`_${finger}_${i + 1}`));
          const curl = quatAxisAngle(cross(along, palm), angle);
          const near =
            finger === "thumb" && i === 0 ? quatAxisAngle(cross(along, forward), 0.34) : null;
          set(`${side}_hand_${finger}_${i + 1}`, near === null ? curl : quatMul(near, curl));
        });
      }
    }
    return quats;
  }

  /**
   * Place each ankle on its own footprint, then solve the two fitted bones
   * analytically. A lateral weight shift can put the standing hip beyond
   * full extension. Lower the pelvis smoothly before solving either leg.
   */
  private plantFeet(
    J: ArrayLike<number>,
    base: readonly Quat[],
    local: Quat[],
    angles: Vec[],
    frame: PoseFrame,
    feet: readonly [Footprint, Footprint],
    floorY: number,
    soles: readonly SoleLandmark[] | undefined,
  ): number {
    const root = this.at(J, "hips");
    const hips = local[this.jointMap.get("hips")!]!;
    const [dx, dy, dz] = frame.rootOffset;
    let height = dy;
    const legs = (["left", "right"] as const).map((side, i) => {
      const { yaw, lift, step, stance } = feet[i]!;
      const leg = this.jointMap.get(`${side}_leg`)!;
      const knee = this.jointMap.get(`${side}_knee`)!;
      const foot = this.jointMap.get(`${side}_foot`)!;
      const a = this.at(J, `${side}_leg`);
      const b = this.at(J, `${side}_knee`);
      const c = this.at(J, `${side}_foot`);
      const thigh = sub(b, a),
        shin = sub(c, b);
      const upper = long(...thigh),
        lower = long(...shin);
      const hip = sub(a, root);
      const origin = quatRotate(hips, hip);
      const ankle = quatRotate(base[leg]!, sub(c, a));
      let facing = quatAxisAngle([0, 1, 0], yaw);
      const target = quatRotate(facing, [
        (hip[0] + ankle[0]) * (stance?.width ?? 1),
        0,
        hip[2] + ankle[2] + (stance?.advance ?? 0),
      ]);
      const direction = yaw + (stance?.turnout ?? 0);
      if (stance) facing = quatAxisAngle([0, 1, 0], direction);
      let lateral = target[0],
        forward = target[2];
      let bottom = Infinity;
      if (step) {
        const toe = this.jointMap.get(`${side}_toe_base`)!;
        const tip = this.at(J, `${side}_toe_base`);
        facing = quatMul(facing, quatAxisAngle([1, 0, 0], step.pitch));
        local[toe] = quatAxisAngle([1, 0, 0], step.toe);
        angles[toe] = [step.toe, 0, 0];
        // The two pitch rotations share an axis. Project the same blended
        // samples as the final floor check before setting either leg's reach.
        const s = Math.sin(step.pitch),
          co = Math.cos(step.pitch);
        const st = Math.sin(step.pitch + step.toe),
          ct = Math.cos(step.pitch + step.toe);
        const ball = tip[2] - c[2];
        const toeY = c[1] + co * (tip[1] - c[1]) - s * ball;
        let heel = 0;
        if (soles)
          for (const lm of soles) {
            if (lm.joint !== foot) continue;
            const depth = lm.p[2] - c[2];
            heel = Math.min(heel, depth);
            let y = c[1] + co * (lm.p[1] - c[1]) - s * depth;
            if (lm.pToe && lm.toeWeight) {
              const ty = toeY + ct * (lm.pToe[1] - tip[1]) - st * (lm.pToe[2] - tip[2]);
              y += lm.toeWeight * (ty - y);
            }
            bottom = Math.min(bottom, y);
          }
        // Walk on a narrower track than the standing stance. Roll each
        // planted foot about its heel on landing and the ball on departure.
        if (step.forward !== undefined) {
          const pivot = step.pitch > 0 ? ball : heel;
          lateral *= 0.43;
          forward = hip[2] + step.forward + (1 - co) * pivot + s * (c[1] - floorY);
        }
      } else if (soles) {
        for (const lm of soles) if (lm.joint === foot) bottom = Math.min(bottom, lm.p[1]);
      }
      const x = lateral - origin[0] - dx;
      const z = forward - origin[2] - dz;
      const y =
        (Number.isFinite(bottom) ? c[1] - bottom + floorY - root[1] : hip[1] + ankle[1]) +
        lift -
        origin[1];
      const reach = upper + lower - 0.001;
      const ceiling = y + Math.sqrt(Math.max(0, reach * reach - x * x - z * z));
      height = 0.5 * (height + ceiling - Math.hypot(height - ceiling, 0.002));
      return { leg, knee, foot, thigh, shin, upper, lower, facing, yaw: direction, x, y, z };
    });

    const set = (index: number, q: Quat) => {
      local[index] = q;
      angles[index] = rotationVector(quatMul(q, quatConj(base[index]!)));
    };
    for (const { leg, knee, foot, thigh, shin, upper, lower, facing, yaw, x, y, z } of legs) {
      const span: Vec = [x, y - height, z];
      // Follow the toes with the knee, sharing the remaining twist with the thigh.
      const heading = quatAxisAngle([0, 1, 0], 0.7 * yaw + 0.3 * (frame.rootYaw ?? 0));
      const toKnee = hinge(span, quatRotate(heading, [0, 0, 1]), upper, lower);
      const q = aim(quatMul(heading, base[leg]!), thigh, toKnee);
      const s = aim(q, shin, sub(span, toKnee));
      set(leg, quatMul(quatConj(hips), q));
      set(knee, quatMul(quatConj(q), s));
      set(foot, quatMul(quatConj(s), facing));
    }
    return height;
  }

  /** A clip may key the legs directly instead of specifying footprints.
   * During a hold, settle each near-ground sole vertically without changing
   * its heading or track. Share any missing reach at the hips. */
  private settleStep(
    J: ArrayLike<number>,
    base: readonly Quat[],
    local: Quat[],
    angles: Vec[],
    worldQ: Quat[],
    worldT: Vec[],
    point: (j: number, p: Vec) => Vec,
    soles: readonly SoleLandmark[],
    height: number,
    amount: number,
  ): number {
    let sink = 0;
    const legs = ["left", "right"].map((side) => {
      const leg = this.jointMap.get(`${side}_leg`)!;
      const knee = this.jointMap.get(`${side}_knee`)!;
      const foot = this.jointMap.get(`${side}_foot`)!;
      const toe = this.jointMap.get(`${side}_toe_base`)!;
      let bottom = Infinity;
      for (const lm of soles)
        if (lm.joint === foot) bottom = Math.min(bottom, solePoint(lm, point)[1]);
      const a = this.at(J, `${side}_leg`),
        b = this.at(J, `${side}_knee`),
        c = this.at(J, `${side}_foot`);
      const start = point(leg, a),
        span = sub(point(foot, c), start);
      const upper = long(...sub(b, a)),
        lower = long(...sub(c, b));
      const drop = amount * Math.max(0, bottom - height);
      const reach = Math.sqrt(Math.max(0, (upper + lower) ** 2 - span[0] ** 2 - span[2] ** 2));
      sink = Math.max(sink, drop - span[1] - reach);
      return { leg, knee, foot, toe, a, b, c, start, span, upper, lower, drop };
    });
    // Keep an intentionally raised or unsupported limb in its own pose.
    if (legs.some(({ drop, upper, lower }) => drop > amount * 0.18 * (upper + lower))) return 0;
    for (const { leg, knee, foot, toe, a, b, c, start, span, upper, lower, drop } of legs) {
      const shift: Vec = [0, sink - drop, 0];
      if (Math.abs(shift[1]) < 1e-7) continue;
      const target = offset(span, shift, 1);
      const pole = sub(point(knee, b), start);
      const bend = hinge(
        target,
        long(...cross(span, pole)) < 1e-5 ? quatRotate(worldQ[foot]!, [0, 0, 1]) : pole,
        upper,
        lower,
      );
      worldQ[leg] = aim(worldQ[leg]!, sub(b, a), bend);
      worldQ[knee] = aim(worldQ[knee]!, sub(c, b), sub(target, bend));
      worldT[leg] = sub(start, quatRotate(worldQ[leg]!, a));
      worldT[knee] = sub(offset(start, bend, 1), quatRotate(worldQ[knee]!, b));
      for (const j of [foot, toe]) worldT[j] = offset(worldT[j]!, shift, 1);
      for (const j of [leg, knee, foot]) {
        local[j] = quatMul(quatConj(worldQ[this.model.parents[j]!]!), worldQ[j]!);
        angles[j] = rotationVector(quatMul(local[j]!, quatConj(base[j]!)));
      }
    }
    return sink;
  }

  /** Aim the palm into the fitted support plane. Leave the wrist and hand
   * kinematic so the pressure comes from actual contact with moving skin. */
  private reachArm(
    J: ArrayLike<number>,
    base: readonly Quat[],
    local: Quat[],
    angles: Vec[],
    hold: NonNullable<PoseFrame["hipHold"]> | ArmGuide,
    worldQ: Quat[],
    worldT: Vec[],
  ): void {
    const hips = this.jointMap.get("hips")!;
    const side = hold.side ?? "left";
    const sign = side === "left" ? 1 : -1;
    const reflect = ([x, y, z]: Vec): Vec => [sign * x, y, z];
    const shoulder = this.jointMap.get(`${side}_shoulder`)!;
    const arm = this.jointMap.get(`${side}_arm`)!;
    const elbow = this.jointMap.get(`${side}_elbow`)!;
    const hand = this.jointMap.get(`${side}_hand`)!;
    const a = this.at(J, `${side}_arm`),
      b = this.at(J, `${side}_elbow`),
      c = this.at(J, `${side}_hand`);
    const upper = sub(b, a),
      lower = sub(c, b);
    const guided = "part" in hold;
    const start = offset(worldT[shoulder]!, quatRotate(worldQ[shoulder]!, a), 1);
    const reach = (joint: number, parent: Quat, target: Quat, limit: number, mix = 1) => {
      let rotation = quatMul(quatConj(parent), target);
      if (guided) {
        const swing = rotationVector(quatMul(rotation, quatConj(base[joint]!)));
        const turn = long(...swing);
        if (turn > limit) rotation = blendRotation(base[joint]!, rotation, limit / turn);
      }
      local[joint] = blendRotation(local[joint]!, rotation, hold.weight * mix);
      angles[joint] = rotationVector(quatMul(local[joint]!, quatConj(base[joint]!)));
    };
    const shoulderQ = worldQ[shoulder]!;
    const point = guided
      ? offset(worldT[shoulder]!, quatRotate(shoulderQ, hold.point), 1)
      : hold.point;
    const upperQ = quatMul(shoulderQ, local[arm]!);
    if (guided && hold.part === "elbow") {
      reach(arm, shoulderQ, aim(upperQ, upper, sub(point, start)), 1.94);
      return;
    }
    const index = this.at(J, `${side}_hand_index_1`),
      pinky = this.at(J, `${side}_hand_pinky_1`);
    const palm = sub(offset(index, sub(pinky, index), 0.5), c);
    const across = sub(index, pinky);
    const inward = side === "left" ? cross(palm, across) : cross(across, palm);
    const normal = guided ? hold.normal && quatRotate(shoulderQ, hold.normal) : reflect(HIP_NORMAL);
    const contact = guided ? hold.contact : 1;
    const pole = quatRotate(shoulderQ, guided ? [sign, -0.24, -0.76] : [sign, 0, 0.14]);
    // Swing the elbow clear of the support so the forearm doesn't push
    // the palm away. Let the fingers continue the line of the forearm.
    const bend = guided && normal ? offset(pole, normal, 2.2 * contact) : pole;
    const upperLength = long(...upper),
      lowerLength = long(...lower);
    const press = guided ? 0.4 : hold.press;
    const lift = guided ? 0 : hold.lift;
    let aimAt = point;
    let orientation: Quat | undefined;
    if (normal) {
      let fingers = reflect(HIP_FINGERS);
      if (guided) {
        const span = sub(point, start);
        const forearm = sub(span, hinge(span, bend, upperLength, lowerLength));
        const down = offset(forearm, quatRotate(shoulderQ, [0, -1, 0]), 0.32 * lowerLength);
        fingers = offset(down, normal, -dot(down, normal));
      }
      const palmQ = aim(IDENTITY_Q, palm, fingers);
      const flat = aim(palmQ, inward, offset(ZERO_V, normal, -1));
      const aligned = quatMul(quatAxisAngle([1, 0, 0], 0.37 * lift), flat);
      const width = long(...across);
      const centre = offset(point, normal, (1 - press) * 0.53 * width);
      const raised = offset(centre, [sign * 2.41, 0.68, -1.12], lift * width);
      const wrist = offset(raised, quatRotate(aligned, palm), -PALM.centre);
      aimAt = guided
        ? offset(point, sub(wrist, point), contact)
        : offset(worldT[hips]!, quatRotate(worldQ[hips]!, wrist), 1);
      if (guided) {
        // A forearm can meet the torso first. Flex the wrist to bridge
        // the remaining gap instead of pulling the elbow through the body.
        const gap = Math.max(0, hold.clearance - PALM.thickness * width);
        const flex = Math.min(0.52, Math.atan2(gap, long(...palm)));
        orientation = quatMul(quatAxisAngle(cross(normal, fingers), flex), aligned);
      } else orientation = quatMul(worldQ[hips]!, aligned);
    }
    // Soften full extension, and limit how tightly a guided elbow folds.
    const target = sub(aimAt, start);
    const distance = Math.max(1e-8, long(...target));
    const armLength = upperLength + lowerLength;
    const soft = 0.045 * armLength;
    const length =
      distance > armLength - soft
        ? armLength - soft * Math.exp((armLength - distance) / soft - 1)
        : guided
          ? Math.max(0.39 * armLength, distance)
          : distance;
    const span = offset(ZERO_V, target, length / distance);
    const toElbow = hinge(span, bend, upperLength, lowerLength);
    const q = aim(upperQ, upper, toElbow);
    reach(arm, shoulderQ, q, 1.94);
    const parent = guided ? quatMul(shoulderQ, local[arm]!) : q;
    const remaining = sub(span, guided ? quatRotate(parent, upper) : toElbow);
    const s = aim(quatMul(parent, local[elbow]!), lower, remaining);
    reach(elbow, parent, s, 2.36);
    if (!orientation) return;
    reach(hand, guided ? quatMul(parent, local[elbow]!) : s, orientation, 0.98, contact);
    // In the scan the thumb opposes the palm. Abduct it into the open
    // hand instead of driving it through the body as the others uncurl.
    const thumb = sub(this.at(J, `${side}_hand_thumb_4`), this.at(J, `${side}_hand_thumb_1`));
    const scale = long(...inward);
    const open = offset(
      thumb,
      inward,
      -(dot(thumb, inward) / scale + 0.12 * long(...thumb)) / scale,
    );
    const thumbQ = aim(IDENTITY_Q, thumb, open);
    for (const finger of Object.keys(CURL)) {
      const straighten = finger === "thumb" ? 1 : 0.69 + 0.22 * press - 0.63 * lift;
      for (let k = 1; k <= 3; k++) {
        const j = this.jointMap.get(`${side}_hand_${finger}_${k}`)!;
        const target = finger === "thumb" && k === 1 ? thumbQ : IDENTITY_Q;
        local[j] = blendRotation(local[j]!, target, straighten * hold.weight * contact);
      }
    }
  }

  /**
   * Evaluates 88 dual quaternions (64 control joints + 24 procedural swing-twist helpers),
   * 64 column-major 4×4 world bone matrices, world joint positions, and 16 anatomical
   * corrective drivers for an arbitrary `PoseFrame` layered on top of standing-at-ease.
   */
  evaluate(
    J: ArrayLike<number>,
    baseQuats: readonly Quat[],
    frame: PoseFrame | null,
    floorY = 0,
    out?: EvaluatedPose,
    ground?: GroundSupport,
  ): EvaluatedPose {
    const { jointNames, parents } = this.model;
    const count = jointNames.length;
    const result: EvaluatedPose = out ?? {
      dualQuats: new Float32Array(8 * RIG_JOINTS),
      boneMatrices: new Float32Array(16 * count),
      worldJoints: new Float32Array(3 * count),
      drivers: new Float32Array(DRIVER_COUNT),
    };

    const localQ = this.scratchLocalQ;
    const deltaAngle = this.scratchDelta;
    for (let j = 0; j < count; j++) {
      localQ[j] = baseQuats[j]!;
      deltaAngle[j] = ZERO_V;
    }
    if (frame !== null) {
      for (const [name, vec] of frame.rotations) {
        const idx = this.jointMap.get(name);
        if (idx === undefined) continue;
        deltaAngle[idx] = vec;
        const dq = quatFromAxisAngleVec(vec);
        // Spine/head/legs/arms compose in joint rest frame around base standing pose.
        localQ[idx] = quatMul(dq, localQ[idx]!);
      }
      if (frame.openHands) {
        for (const [side, joints] of this.fingers.entries()) {
          for (const j of joints)
            localQ[j] = blendRotation(localQ[j]!, IDENTITY_Q, frame.openHands[side]!);
        }
      }
      if (frame.rootYaw !== undefined && Math.abs(frame.rootYaw) > 1e-6) {
        const hipsIdx = this.jHips;
        localQ[hipsIdx] = quatMul(quatAxisAngle([0, 1, 0], frame.rootYaw), localQ[hipsIdx]!);
      }
      if (Math.abs(frame.gazeYaw) > 1e-5 || Math.abs(frame.gazePitch) > 1e-5) {
        // Bring the two optical axes to the same fixation, roughly two metres ahead.
        const pitch = quatAxisAngle([1, 0, 0], frame.gazePitch);
        const lIdx = this.jLeftEye;
        if (lIdx >= 0) {
          const yaw = frame.gazeYaw - Math.atan2(J[3 * lIdx]!, 2);
          localQ[lIdx] = quatMul(quatMul(quatAxisAngle([0, 1, 0], yaw), pitch), localQ[lIdx]!);
        }
        const rIdx = this.jRightEye;
        if (rIdx >= 0) {
          const yaw = frame.gazeYaw - Math.atan2(J[3 * rIdx]!, 2);
          localQ[rIdx] = quatMul(quatMul(quatAxisAngle([0, 1, 0], yaw), pitch), localQ[rIdx]!);
        }
      }
    }

    const hips = this.jHips;
    // An unkeyed limb need not brace the entire body in the standing
    // stance. Let the lower arm settle and the feet relax. Explicit
    // limb keys, planted steps and gestures always own their joints.
    const down = quatRotate(quatConj(localQ[hips] ?? IDENTITY_Q), [0, -1, 0]);
    let lying =
      frame && ground && !frame.feet && !frame.hipHold ? smooth(0.46, 0, Math.abs(down[1])) : 0;
    if (lying) {
      // The pelvis can pitch through horizontal over standing legs.
      // Project each articulated hip-to-ankle span onto world down
      // before allowing the floor to rotate the body or relax a limb.
      for (const side of ["left", "right"]) {
        const leg = `${side}_leg`,
          knee = `${side}_knee`;
        const thigh = sub(this.at(J, knee), this.at(J, leg));
        const shin = sub(this.at(J, `${side}_foot`), this.at(J, knee));
        const lower = quatRotate(localQ[this.jointMap.get(knee)!]!, shin);
        const span = quatRotate(localQ[this.jointMap.get(leg)!]!, offset(thigh, lower, 1));
        const drop = dot(down, span) / (long(...thigh) + long(...shin));
        lying = Math.min(lying, smooth(0.7, 0.46, drop));
      }
    }
    if (lying && frame) {
      const settle = (name: string, delta: Vec) => {
        const j = this.jointMap.get(name);
        if (j === undefined || frame.rotations.has(name)) return;
        localQ[j] = quatMul(quatFromAxisAngleVec(delta), localQ[j]!);
        deltaAngle[j] = delta;
      };
      for (const side of ["left", "right"] as const) {
        const sign = side === "left" ? 1 : -1;
        const under = lying * smooth(0.1, 1, sign * down[0]);
        const prone = lying * smooth(0.1, 1, down[2]);
        if (
          !["shoulder", "arm", "elbow", "hand"].some((j) => frame.rotations.has(`${side}_${j}`))
        ) {
          // Keep the dependent arm behind the ribs so it can take load
          // without crossing the falling chest. Ease the elbow and
          // let the free arm clear the waist.
          const reach = lying * smooth(0.03, 0.89, sign * down[0]);
          const swing = under * (1 - 0.15 * smooth(-0.05, -0.85, down[2]));
          settle(`${side}_shoulder`, [0, sign * 0.16 * swing, 0]);
          settle(`${side}_arm`, [0.72 * swing, 0, sign * (0.32 * lying - 0.54 * reach)]);
          settle(`${side}_elbow`, [
            -0.24 * swing + 0.15 * prone,
            sign * 0.175 * swing,
            -sign * 0.06 * swing,
          ]);
        }
        settle(`${side}_leg`, [0, 0, -sign * 0.125 * under]);
        settle(`${side}_foot`, [0.45 * prone, 0, 0]);
      }
    }

    const rootDx = frame?.rootOffset[0] ?? 0;
    const rootDy =
      (frame?.feet
        ? this.plantFeet(J, baseQuats, localQ, deltaAngle, frame, frame.feet, floorY, ground?.soles)
        : (frame?.rootOffset[1] ?? 0)) - floorY;
    const rootDz = frame?.rootOffset[2] ?? 0;

    // Swivel the two links together, undoing the rotation at the ankle.
    // This leaves the foot transform intact even on a clip without explicit
    // footprints. A straight leg has no transverse travel.
    if (frame?.swivel)
      for (const [i, side] of ["left", "right"].entries()) {
        const angle = frame.swivel[i]!;
        if (Math.abs(angle) < 1e-6) continue;
        const leg = this.jointMap.get(`${side}_leg`)!;
        const knee = this.jointMap.get(`${side}_knee`)!;
        const foot = this.jointMap.get(`${side}_foot`)!;
        const a = this.at(J, `${side}_leg`),
          b = this.at(J, `${side}_knee`),
          c = this.at(J, `${side}_foot`);
        const shin = quatMul(localQ[leg]!, localQ[knee]!);
        const span = offset(quatRotate(localQ[leg]!, sub(b, a)), quatRotate(shin, sub(c, b)), 1);
        const about = quatAxisAngle(span, angle);
        localQ[leg] = quatMul(about, localQ[leg]!);
        localQ[foot] = quatMul(quatConj(quatMul(about, shin)), quatMul(shin, localQ[foot]!));
        deltaAngle[leg] = rotationVector(quatMul(localQ[leg]!, quatConj(baseQuats[leg]!)));
      }

    // 1. Forward kinematics over all 64 control joints in world rigid-transform form `(q_w, t_w)`.
    const worldQ = this.activeWorldQ;
    const worldT = this.activeWorldT;
    const hold = frame?.hipHold;
    const guides = frame?.guides;
    const reachingArm = hold?.side === "right" ? "right_arm" : "left_arm";
    const heading = frame?.heading ?? 0;
    const headHalf = 0.5 * heading;
    const headSin = heading ? Math.sin(headHalf) : 0;
    const headCos = heading ? Math.cos(headHalf) : 1;
    for (let j = 0; j < count; j++) {
      if (hold && jointNames[j] === reachingArm) {
        this.reachArm(J, baseQuats, localQ, deltaAngle, hold, worldQ, worldT);
      }
      if (guides && (j === this.jDriver[0] || j === this.jDriver[1])) {
        for (const guide of guides) {
          if (j === this.jDriver[guide.side === "left" ? 0 : 1])
            this.reachArm(J, baseQuats, localQ, deltaAngle, guide, worldQ, worldT);
        }
      }
      const deflection = frame?.reaction?.get(j);
      if (deflection) {
        localQ[j] = quatMul(quatFromAxisAngleVec(deflection), localQ[j]!);
        deltaAngle[j] = rotationVector(quatMul(localQ[j]!, quatConj(baseQuats[j]!)));
      }
      const q = localQ[j]!;
      const qx = q[0],
        qy = q[1],
        qz = q[2],
        qw = q[3];
      const jx = J[3 * j]!;
      const jy = J[3 * j + 1]!;
      const jz = J[3 * j + 2]!;
      // Inline rj = quatRotate(q, [jx, jy, jz])
      const rtx = 2 * (qy * jz - qz * jy);
      const rty = 2 * (qz * jx - qx * jz);
      const rtz = 2 * (qx * jy - qy * jx);
      const lx = jx - (jx + qw * rtx + (qy * rtz - qz * rty));
      const ly = jy - (jy + qw * rty + (qz * rtx - qx * rtz));
      const lz = jz - (jz + qw * rtz + (qx * rty - qy * rtx));
      const parent = parents[j]!;
      const wq = this.scratchWorldQ[j]!;
      const wt = this.scratchWorldT[j]!;
      if (parent < 0) {
        // Solve footprints in the clip's frame first. Turn the whole stride,
        // including its translation, before building any world-space targets.
        const tx = lx + rootDx;
        const ty = ly + rootDy;
        const tz = lz + rootDz;
        if (heading) {
          // turn = [0, headSin, 0, headCos]
          wq[0] = headCos * qx + headSin * qz;
          wq[1] = headCos * qy + headSin * qw;
          wq[2] = headCos * qz - headSin * qx;
          wq[3] = headCos * qw - headSin * qy;
          const ttx = 2 * headSin * tz;
          const ttz = -2 * headSin * tx;
          wt[0] = tx + headCos * ttx + headSin * ttz;
          wt[1] = ty;
          wt[2] = tz + headCos * ttz - headSin * ttx;
        } else {
          wq[0] = qx;
          wq[1] = qy;
          wq[2] = qz;
          wq[3] = qw;
          wt[0] = tx;
          wt[1] = ty;
          wt[2] = tz;
        }
      } else {
        const pq = worldQ[parent]!;
        const pt = worldT[parent]!;
        const px = pq[0],
          py = pq[1],
          pz = pq[2],
          pw = pq[3];
        // Inline rotatedL = quatRotate(pq, [lx, ly, lz])
        const ptx = 2 * (py * lz - pz * ly);
        const pty = 2 * (pz * lx - px * lz);
        const ptz = 2 * (px * ly - py * lx);
        wq[0] = pw * qx + px * qw + py * qz - pz * qy;
        wq[1] = pw * qy - px * qz + py * qw + pz * qx;
        wq[2] = pw * qz + px * qy - py * qx + pz * qw;
        wq[3] = pw * qw - px * qx - py * qy - pz * qz;
        wt[0] = lx + pw * ptx + (py * ptz - pz * pty) + pt[0];
        wt[1] = ly + pw * pty + (pz * ptx - px * ptz) + pt[1];
        wt[2] = lz + pw * ptz + (px * pty - py * ptx) + pt[2];
      }
      worldQ[j] = wq;
      worldT[j] = wt;
    }

    let groundShiftY = 0;
    if (frame && ground) {
      const point = (j: number, p: Vec, vector = false): Vec => {
        const d = quatRotate(worldQ[j]!, p);
        return vector ? d : offset(worldT[j]!, d, 1);
      };
      const pivot = point(hips, ground.center);
      const [x, , z] = quatRotate(worldQ[hips]!, [0, 1, 0]);
      const len = Math.hypot(x, z) || 1;
      const axis: Vec = [x / len, 0, z / len];
      const { height, angle } = supportPlane(ground, point, pivot, axis, lying);
      if (angle) {
        const tilt = quatAxisAngle([-axis[2], 0, axis[0]], angle);
        for (let j = 0; j < count; j++) {
          worldQ[j] = quatMul(tilt, worldQ[j]!);
          worldT[j] = offset(pivot, quatRotate(tilt, sub(worldT[j]!, pivot)), 1);
        }
      }
      if (Number.isFinite(height)) groundShiftY = -height;
      if (frame.plant && !frame.feet && !lying && Number.isFinite(height)) {
        groundShiftY -= this.settleStep(
          J,
          baseQuats,
          localQ,
          deltaAngle,
          worldQ,
          worldT,
          point,
          ground.soles,
          height,
          frame.plant,
        );
      }
      if (lying) {
        // A forearm taking the load during a roll can lever the feet
        // off the ground. Let unloaded segments swing at their own
        // pivots, stopping before they would pick up additional load.
        const relax = (chains: string[][], range: number) => {
          if (!range || chains.some((chain) => chain.some((name) => frame.rotations.has(name))))
            return;
          const pivots = new Map<number, Vec>();
          const branches = chains.map((chain) => {
            const joints = chain.map((name) => this.jointMap.get(name)!);
            const root = joints[0]!;
            const origin = point(root, this.at(J, chain[0]!));
            // The thigh already participates in load-bearing hip contact.
            for (const j of joints) if (j !== root || range < 0) pivots.set(j, origin);
            return { joints, root, origin };
          });
          const swing = lying * floorSwing(ground, point, pivots, axis, height, range);
          if (Math.abs(swing) < 1e-6) return;
          const q = quatAxisAngle([-axis[2], 0, axis[0]], swing);
          for (const { joints, root, origin } of branches) {
            for (const j of joints) {
              worldQ[j] = quatMul(q, worldQ[j]!);
              worldT[j] = offset(origin, quatRotate(q, sub(worldT[j]!, origin)), 1);
            }
            localQ[root] = quatMul(quatConj(worldQ[parents[root]!]!), worldQ[root]!);
            deltaAngle[root] = rotationVector(quatMul(localQ[root]!, quatConj(baseQuats[root]!)));
          }
        };
        relax(
          [
            ["left_leg", "left_knee", "left_foot", "left_toe_base"],
            ["right_leg", "right_knee", "right_foot", "right_toe_base"],
          ],
          0.4,
        );
        relax(
          [["neck", "head", "left_eye", "right_eye"]],
          -0.55 * smooth(0.42, 1, Math.abs(down[0])),
        );
      }
    }
    const effQ = this.scratchEffQ;
    const effT = this.scratchEffT;
    for (let j = 0; j < count; j++) {
      const q = worldQ[j]!;
      const t = worldT[j]!;
      const qx = q[0],
        qy = q[1],
        qz = q[2],
        qw = q[3];
      const tx = t[0],
        ty = t[1] + groundShiftY,
        tz = t[2];
      const jx = J[3 * j]!,
        jy = J[3 * j + 1]!,
        jz = J[3 * j + 2]!;
      const rtx = 2 * (qy * jz - qz * jy);
      const rty = 2 * (qz * jx - qx * jz);
      const rtz = 2 * (qx * jy - qy * jx);
      result.worldJoints[3 * j] = jx + qw * rtx + (qy * rtz - qz * rty) + tx;
      result.worldJoints[3 * j + 1] = jy + qw * rty + (qz * rtx - qx * rtz) + ty;
      result.worldJoints[3 * j + 2] = jz + qw * rtz + (qx * rty - qy * rtx) + tz;
      const eq = effQ[j]!;
      const et = effT[j]!;
      eq[0] = qx;
      eq[1] = qy;
      eq[2] = qz;
      eq[3] = qw;
      et[0] = tx;
      et[1] = ty;
      et[2] = tz;
      writeMat4(result.boneMatrices, j, eq, et);
    }

    // 2. Write 64 control dual quaternions, then apply 24 procedural swing-twist limb helpers.
    const { limbs } = this.twist;
    const tmpQ: [number, number, number, number] = [0, 0, 0, 1];
    const tmpT: [number, number, number] = [0, 0, 0];
    for (let li = 0; li < limbs.length; li++) {
      const limb = limbs[li]!;
      const b = limb.bone;
      const c = limb.child;
      const bx = J[3 * b]!;
      const by = J[3 * b + 1]!;
      const bz = J[3 * b + 2]!;
      const rx = J[3 * c]! - bx;
      const ry = J[3 * c + 1]! - by;
      const rz = J[3 * c + 2]! - bz;
      const invLen = 1 / (long(rx, ry, rz) || 1);
      const ax = rx * invLen;
      const ay = ry * invLen;
      const az = rz * invLen;

      // Inline twist angle extraction (avoids swing/twist object allocation)
      const dq = localQ[limb.driver]!;
      const proj = dq[0] * ax + dq[1] * ay + dq[2] * az;
      let tqx = ax * proj;
      let tqy = ay * proj;
      let tqz = az * proj;
      let tqw = dq[3];
      const tLen = Math.hypot(tqx, tqy, tqz, tqw);
      let twistAngle = 0;
      if (tLen >= 1e-8) {
        const inv = (tqw < 0 ? -1 : 1) / tLen;
        tqx *= inv;
        tqy *= inv;
        tqz *= inv;
        tqw *= inv;
        twistAngle = 2 * Math.atan2(tqx * ax + tqy * ay + tqz * az, tqw);
      }

      const wqb = effQ[b]!;
      const wtb = effT[b]!;
      const wqx = wqb[0],
        wqy = wqb[1],
        wqz = wqb[2],
        wqw = wqb[3];
      const wtx = wtb[0],
        wty = wtb[1],
        wtz = wtb[2];
      // worldPivot = quatRotate(wqb, [bx, by, bz]) + wtb
      const btx = 2 * (wqy * bz - wqz * by);
      const bty = 2 * (wqz * bx - wqx * bz);
      const btz = 2 * (wqx * by - wqy * bx);
      const wpx = bx + wqw * btx + (wqy * btz - wqz * bty) + wtx;
      const wpy = by + wqw * bty + (wqz * btx - wqx * btz) + wty;
      const wpz = bz + wqw * btz + (wqx * bty - wqy * btx) + wtz;

      for (let h = 0; h < 3; h++) {
        const frac = (h + 1) * 0.25;
        const delta = limb.stripOwnTwist ? (frac - 1) * twistAngle : frac * twistAngle;
        const half = 0.5 * delta;
        const s = Math.sin(half);
        const cw = Math.cos(half);
        const sx = ax * s,
          sy = ay * s,
          sz = az * s;
        // qh = worldQ[b] * [sx, sy, sz, cw]
        const qhx = wqw * sx + wqx * cw + wqy * sz - wqz * sy;
        const qhy = wqw * sy - wqx * sz + wqy * cw + wqz * sx;
        const qhz = wqw * sz + wqx * sy - wqy * sx + wqz * cw;
        const qhw = wqw * cw - wqx * sx - wqy * sy - wqz * sz;
        const htx = 2 * (qhy * bz - qhz * by);
        const hty = 2 * (qhz * bx - qhx * bz);
        const htz = 2 * (qhx * by - qhy * bx);
        tmpQ[0] = qhx;
        tmpQ[1] = qhy;
        tmpQ[2] = qhz;
        tmpQ[3] = qhw;
        tmpT[0] = wpx - (bx + qhw * htx + (qhy * htz - qhz * hty));
        tmpT[1] = wpy - (by + qhw * hty + (qhz * htx - qhx * htz));
        tmpT[2] = wpz - (bz + qhw * htz + (qhx * hty - qhy * htx));
        writeDualQuat(result.dualQuats, limb.helperBase + h, tmpQ, tmpT);
      }

      if (limb.stripOwnTwist) {
        const half = -0.5 * twistAngle;
        const s = Math.sin(half);
        const cw = Math.cos(half);
        const sx = ax * s,
          sy = ay * s,
          sz = az * s;
        const q0x = wqw * sx + wqx * cw + wqy * sz - wqz * sy;
        const q0y = wqw * sy - wqx * sz + wqy * cw + wqz * sx;
        const q0z = wqw * sz + wqx * sy - wqy * sx + wqz * cw;
        const q0w = wqw * cw - wqx * sx - wqy * sy - wqz * sz;
        const rtx = 2 * (q0y * bz - q0z * by);
        const rty = 2 * (q0z * bx - q0x * bz);
        const rtz = 2 * (q0x * by - q0y * bx);
        wqb[0] = q0x;
        wqb[1] = q0y;
        wqb[2] = q0z;
        wqb[3] = q0w;
        wtb[0] = wpx - (bx + q0w * rtx + (q0y * rtz - q0z * rty));
        wtb[1] = wpy - (by + q0w * rty + (q0z * rtx - q0x * rtz));
        wtb[2] = wpz - (bz + q0w * rtz + (q0x * rty - q0y * rtx));
      }
    }

    for (let j = 0; j < count; j++) {
      writeDualQuat(result.dualQuats, j, effQ[j]!, effT[j]!);
    }

    // 3. Compute 16 anatomical pose-space corrective & facial expression drivers.
    const d = result.drivers;
    d.fill(0);
    const jd = this.jDriver;
    const lArm = deltaAngle[jd[0]]!;
    const rArm = deltaAngle[jd[1]]!;
    const lElb = deltaAngle[jd[2]]!;
    const rElb = deltaAngle[jd[3]]!;
    const lLeg = deltaAngle[jd[4]]!;
    const rLeg = deltaAngle[jd[5]]!;
    const lKnee = deltaAngle[jd[6]]!;
    const rKnee = deltaAngle[jd[7]]!;
    const sp1 = deltaAngle[jd[8]]!;
    const sp2 = deltaAngle[jd[9]]!;
    const sp3 = deltaAngle[jd[10]]!;

    d[DRIVER.breathIn] = frame?.breath ?? 0;
    // Standing already has ~0.2..0.27 rad elbow flexion; add extra flexion cleanly.
    d[DRIVER.leftElbowFlex] = clamp((-lElb[0] + 0.05) / 1.9, 0, 1);
    d[DRIVER.rightElbowFlex] = clamp((-rElb[0] + 0.05) / 1.9, 0, 1);
    d[DRIVER.leftShoulderRaise] = clamp(
      (Math.max(0, lArm[2]) + Math.max(0, -lArm[0]) * 0.8) / 1.6,
      0,
      1,
    );
    d[DRIVER.rightShoulderRaise] = clamp(
      (Math.max(0, -rArm[2]) + Math.max(0, -rArm[0]) * 0.8) / 1.6,
      0,
      1,
    );
    d[DRIVER.leftShoulderAdduct] = clamp(Math.max(0, -lArm[2]) / 0.55, 0, 1);
    d[DRIVER.rightShoulderAdduct] = clamp(Math.max(0, rArm[2]) / 0.55, 0, 1);
    d[DRIVER.leftHipFlex] = clamp(Math.max(0, -lLeg[0]) / 1.65, 0, 1);
    d[DRIVER.rightHipFlex] = clamp(Math.max(0, -rLeg[0]) / 1.65, 0, 1);
    d[DRIVER.leftKneeFlex] = clamp(Math.max(0, lKnee[0]) / 1.95, 0, 1);
    d[DRIVER.rightKneeFlex] = clamp(Math.max(0, rKnee[0]) / 1.95, 0, 1);
    d[DRIVER.spineFlex] = clamp((sp1[0] + sp2[0] + sp3[0]) / 0.9, -0.5, 1);
    d[DRIVER.spineTwist] = clamp((sp1[1] + sp2[1] + sp3[1]) / 0.85, -1, 1);
    d[DRIVER.leftHipAbduct] = clamp(lLeg[2] / 0.7, -0.6, 1);
    d[DRIVER.rightHipAbduct] = clamp(-rLeg[2] / 0.7, -0.6, 1);
    d[DRIVER.blink] = frame?.blink ?? 0.13;

    return result;
  }

  /** Applies hybrid DQS-LBS. For sparse attachments, points and output
   * are packed in index-list order while influences use the original IDs. */
  skinPoints(
    points: Float32Array,
    dualQuats: Float32Array,
    out: Float32Array = new Float32Array(points.length),
    vertices: number | Uint32Array = this.model.n,
  ): Float32Array {
    const { boneIndex, boneWeight } = this.twist;
    const count = typeof vertices === "number" ? vertices : vertices.length;
    for (let i = 0; i < count; i++) {
      const v = typeof vertices === "number" ? i : vertices[i]!;
      const p3 = 3 * i;
      const px = points[p3]!;
      const py = points[p3 + 1]!;
      const pz = points[p3 + 2]!;
      const b0 = 8 * boneIndex[4 * v]!;
      const r0x = dualQuats[b0]!;
      const r0y = dualQuats[b0 + 1]!;
      const r0z = dualQuats[b0 + 2]!;
      const r0w = dualQuats[b0 + 3]!;
      let rx = 0;
      let ry = 0;
      let rz = 0;
      let rw = 0;
      let dx = 0;
      let dy = 0;
      let dz = 0;
      let dw = 0;
      let lx = 0;
      let ly = 0;
      let lz = 0;

      for (let k = 0; k < 4; k++) {
        const w = boneWeight[4 * v + k]!;
        if (w === 0) continue;
        const o = 8 * boneIndex[4 * v + k]!;
        const qx = dualQuats[o]!;
        const qy = dualQuats[o + 1]!;
        const qz = dualQuats[o + 2]!;
        const qw = dualQuats[o + 3]!;
        const dqx = dualQuats[o + 4]!;
        const dqy = dualQuats[o + 5]!;
        const dqz = dualQuats[o + 6]!;
        const dqw = dualQuats[o + 7]!;
        // Antipodal hemisphere alignment keeps shortest-arc blending across joints.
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
        const bcx = 2 * (qy * pz - qz * py);
        const bcy = 2 * (qz * px - qx * pz);
        const bcz = 2 * (qx * py - qy * px);
        lx += w * (px + qw * bcx + (qy * bcz - qz * bcy) + btx);
        ly += w * (py + qw * bcy + (qz * bcx - qx * bcz) + bty);
        lz += w * (pz + qw * bcz + (qx * bcy - qy * bcx) + btz);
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

      // Translation: t = 2 * (q_d * conj(q_r)).xyz
      const tx = 2 * (-dw * rx + dx * rw - dy * rz + dz * ry);
      const ty = 2 * (-dw * ry + dx * rz + dy * rw - dz * rx);
      const tz = 2 * (-dw * rz - dx * ry + dy * rx + dz * rw);

      const cx = 2 * (ry * pz - rz * py);
      const cy = 2 * (rz * px - rx * pz);
      const cz = 2 * (rx * py - ry * px);
      const dqsX = px + rw * cx + (ry * cz - rz * cy) + tx;
      const dqsY = py + rw * cy + (rz * cx - rx * cz) + ty;
      const dqsZ = pz + rw * cz + (rx * cy - ry * cx) + tz;
      const beta = v < this.model.skinCount ? skinLbsWeight(this.model.template[3 * v + 1]!) : 0;
      out[p3] = dqsX + beta * (lx - dqsX);
      out[p3 + 1] = dqsY + beta * (ly - dqsY);
      out[p3 + 2] = dqsZ + beta * (lz - dqsZ);
    }
    return out;
  }

  /** The standing-at-ease DQS+twist posing transform for one body's joints (skin & core share it). */
  standing(P: Float32Array, J: Float64Array): (points: Float32Array) => Float32Array {
    const baseQuats = this.standingQuats(P, J);
    const { dualQuats } = this.evaluate(J, baseQuats, null, 0);
    return (points) => this.skinPoints(points, dualQuats);
  }
}
