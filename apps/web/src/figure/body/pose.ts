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
export const RIG_JOINTS = 88;
/** Number of scalar anatomical pose-corrective / expression drivers. */
export const DRIVER_COUNT = 16;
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

/** A complete skeletal and facial pose frame in GNM's 64-joint bone-aligned space. */
export interface PoseFrame {
  /** Local axis-angle rotations for named control joints (radians about world-aligned rest axes). */
  readonly rotations: ReadonlyMap<string, Vec>;
  /** Optional unbounded world-Y yaw composed outside local hips pitch/roll so turns keep tilt across revolutions. */
  readonly rootYaw?: number;
  /** World-space root translation delta on top of standing floor alignment (metres). */
  readonly rootOffset: Vec;
  /** Eyelid closure share along `model.closed` (`0` wide open, `0.13` relaxed, `1` shut). */
  readonly blink: number;
  /** Respiratory cycle (`-0.25` exhale, `0` resting neutral, `1` deep inhale). */
  readonly breath: number;
  /** Subtle gaze yaw/pitch (radians) added onto `left_eye` and `right_eye`. */
  readonly gazeYaw: number;
  readonly gazePitch: number;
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

/** Joint-local sole contact sample in bone-rest space used for exact foot-to-floor grounding. */
export interface SoleLandmark {
  readonly joint: number;
  readonly p: Vec;
  /** Optional articulated distal toe joint (`toe_base`), bone-rest sample, and blend weight matching `visible.ts`. */
  readonly toeJoint?: number;
  readonly pToe?: Vec;
  readonly toeWeight?: number;
}

/** Per-model procedural 88-joint skinning weights derived once from GNM's 64-joint template. */
export interface TwistSkinning {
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
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const IDENTITY_Q: Quat = [0, 0, 0, 1];

/** Unit quaternion from axis and angle (radians). */
export function quatAxisAngle(axis: Vec, angle: number): Quat {
  const len = long(axis[0], axis[1], axis[2]);
  if (len < 1e-12 || Math.abs(angle) < 1e-12) return IDENTITY_Q;
  const half = 0.5 * angle;
  const s = Math.sin(half) / len;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)];
}

/** Unit quaternion from compact axis-angle vector `v` (`|v|` = angle in radians). */
export function quatFromAxisAngleVec(v: Vec): Quat {
  const angle = long(v[0], v[1], v[2]);
  if (angle < 1e-12) return IDENTITY_Q;
  const s = Math.sin(0.5 * angle) / angle;
  return [v[0] * s, v[1] * s, v[2] * s, Math.cos(0.5 * angle)];
}

/** Quaternion multiplication `a * b` (`b` applied first, then `a`). */
export function quatMul(a: Quat, b: Quat): Quat {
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

/**
 * Exact Swing-Twist decomposition of unit quaternion `q` about unit bone axis `axis`:
 * returns `{ swing, twist, twistAngle }` such that `q === quatMul(swing, twist)`.
 */
export function swingTwist(q: Quat, axis: Vec): { swing: Quat; twist: Quat; twistAngle: number } {
  const proj = q[0] * axis[0] + q[1] * axis[1] + q[2] * axis[2];
  let tx = axis[0] * proj;
  let ty = axis[1] * proj;
  let tz = axis[2] * proj;
  let tw = q[3];
  const len = Math.hypot(tx, ty, tz, tw);
  if (len < 1e-8) {
    return { swing: q, twist: IDENTITY_Q, twistAngle: 0 };
  }
  const sign = tw < 0 ? -1 : 1;
  const inv = sign / len;
  tx *= inv;
  ty *= inv;
  tz *= inv;
  tw *= inv;
  const twist: Quat = [tx, ty, tz, tw];
  const swing = quatMul(q, quatConj(twist));
  const twistSin = tx * axis[0] + ty * axis[1] + tz * axis[2];
  const twistAngle = 2 * Math.atan2(twistSin, tw);
  return { swing, twist, twistAngle };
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

  const byBone = new Map<number, LimbTwistSpec>();
  for (const limb of limbs) byBone.set(limb.bone, limb);

  const { n, template: T, joints: J, boneIndex: srcIdx, boneWeight: srcWt } = model;
  const boneIndex = new Uint8Array(4 * n);
  const boneWeight = new Float32Array(4 * n);

  // Per-vertex temporary accumulator (at most 8 entries before top-4 renormalize).
  const accIdx = new Int32Array(8);
  const accWt = new Float32Array(8);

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
      if (count < 8) {
        accIdx[count] = b;
        accWt[count] = w;
        count++;
      }
    };

    for (let k = 0; k < 4; k++) {
      const b = srcIdx[4 * v + k]!;
      const w = srcWt[4 * v + k]!;
      if (w <= 0) continue;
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

  constructor(model: BodyModel) {
    this.model = model;
    this.twist = twistSkinningOf(model);
    const map = new Map<string, number>();
    for (let idx = 0; idx < model.jointNames.length; idx++) {
      map.set(model.jointNames[idx]!, idx);
    }
    this.jointMap = map;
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

  /** How far the arms come down, in radians, so that the hands clear the hips. */
  lowering(P: Float32Array, J: ArrayLike<number>): number {
    const { template: T, skinCount } = this.model;
    const shoulder = this.at(J, "left_arm");
    const elbow = this.at(J, "left_elbow");
    const hand = this.at(J, "left_hand");
    let hip = 0;
    for (let v = 0; v < skinCount; v++) {
      const y = T[3 * v + 1]!;
      if (y > 0.68 && y < 1 && Math.abs(T[3 * v]!) < 0.24) hip = Math.max(hip, P[3 * v]!);
    }
    const reach = Math.hypot(...sub(elbow, shoulder)) + Math.hypot(...sub(hand, elbow));
    const now = Math.atan2(elbow[0] - shoulder[0], shoulder[1] - elbow[1]);
    const clear = Math.asin(Math.min(0.75, (hip + 0.055 - shoulder[0]) / reach));
    return now - Math.min(now, Math.max(0.17, clear));
  }

  /** Base standing-at-ease local joint quaternions for a body's proportions. */
  standingQuats(P: Float32Array, J: ArrayLike<number>): Quat[] {
    const quats: Quat[] = Array.from({ length: this.model.jointNames.length }, () => IDENTITY_Q);
    const set = (name: string, q: Quat) => {
      const idx = this.jointMap.get(name);
      if (idx !== undefined) quats[idx] = q;
    };
    const arms = this.lowering(P, J);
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
      set(`${side}_elbow`, quatMul(bent, quatAxisAngle(fore, -s * 0.5)));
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
    soleLandmarks?: readonly SoleLandmark[],
  ): EvaluatedPose {
    const { jointNames, parents } = this.model;
    const count = jointNames.length;
    const result: EvaluatedPose = out ?? {
      dualQuats: new Float32Array(8 * RIG_JOINTS),
      boneMatrices: new Float32Array(16 * count),
      worldJoints: new Float32Array(3 * count),
      drivers: new Float32Array(DRIVER_COUNT),
    };

    const localQ: Quat[] = baseQuats.slice();
    const deltaAngle: Vec[] = Array.from({ length: count }, () => [0, 0, 0]);
    if (frame !== null) {
      for (const [name, vec] of frame.rotations) {
        const idx = this.jointMap.get(name);
        if (idx === undefined) continue;
        deltaAngle[idx] = vec;
        const dq = quatFromAxisAngleVec(vec);
        // Spine/head/legs/arms compose in joint rest frame around base standing pose.
        localQ[idx] = quatMul(dq, localQ[idx]!);
      }
      if (frame.rootYaw !== undefined && Math.abs(frame.rootYaw) > 1e-6) {
        const hipsIdx = this.jointMap.get("hips");
        if (hipsIdx !== undefined) {
          localQ[hipsIdx] = quatMul(quatAxisAngle([0, 1, 0], frame.rootYaw), localQ[hipsIdx]!);
        }
      }
      if (Math.abs(frame.gazeYaw) > 1e-5 || Math.abs(frame.gazePitch) > 1e-5) {
        // Bring the two optical axes to the same fixation, roughly two metres ahead.
        const pitch = quatAxisAngle([1, 0, 0], frame.gazePitch);
        for (const eyeName of ["left_eye", "right_eye"] as const) {
          const idx = this.jointMap.get(eyeName);
          if (idx === undefined) continue;
          const yaw = frame.gazeYaw - Math.atan2(J[3 * idx]!, 2);
          localQ[idx] = quatMul(quatMul(quatAxisAngle([0, 1, 0], yaw), pitch), localQ[idx]!);
        }
      }
    }

    const rootDx = frame?.rootOffset[0] ?? 0;
    const rootDy = (frame?.rootOffset[1] ?? 0) - floorY;
    const rootDz = frame?.rootOffset[2] ?? 0;

    // 1. Forward kinematics over all 64 control joints in world rigid-transform form `(q_w, t_w)`.
    const worldQ: Quat[] = new Array<Quat>(count);
    const worldT: Vec[] = new Array<Vec>(count);
    for (let j = 0; j < count; j++) {
      const q = localQ[j]!;
      const jx = J[3 * j]!;
      const jy = J[3 * j + 1]!;
      const jz = J[3 * j + 2]!;
      const rj = quatRotate(q, [jx, jy, jz]);
      const lx = jx - rj[0];
      const ly = jy - rj[1];
      const lz = jz - rj[2];
      const parent = parents[j]!;
      if (parent < 0) {
        worldQ[j] = q;
        worldT[j] = [lx + rootDx, ly + rootDy, lz + rootDz];
      } else {
        const pq = worldQ[parent]!;
        const pt = worldT[parent]!;
        const rotatedL = quatRotate(pq, [lx, ly, lz]);
        worldQ[j] = quatMul(pq, q);
        worldT[j] = [rotatedL[0] + pt[0], rotatedL[1] + pt[1], rotatedL[2] + pt[2]];
      }
    }

    // 1b. Exact analytical foot-to-floor grounding from fitted sole landmarks (with exact toe-base blend matching visible bare feet).
    let groundShiftY = 0;
    if (frame !== null && soleLandmarks !== undefined && soleLandmarks.length > 0) {
      let minY = Infinity;
      for (let i = 0; i < soleLandmarks.length; i++) {
        const lm = soleLandmarks[i]!;
        const q = worldQ[lm.joint]!;
        const t = worldT[lm.joint]!;
        const rp = quatRotate(q, lm.p);
        let wy = rp[1] + t[1];
        if (lm.toeJoint !== undefined && lm.pToe !== undefined && lm.toeWeight! > 0) {
          const qt = worldQ[lm.toeJoint]!;
          const tt = worldT[lm.toeJoint]!;
          const rpt = quatRotate(qt, lm.pToe);
          const wyToe = rpt[1] + tt[1];
          wy += lm.toeWeight! * (wyToe - wy);
        }
        if (wy < minY) minY = wy;
      }
      if (Number.isFinite(minY)) {
        // Keep the support sole planted flush on y = 0 (eliminating both subterranean sink and hover).
        groundShiftY = -minY;
      }
    }
    for (let j = 0; j < count; j++) {
      if (groundShiftY !== 0) {
        const t = worldT[j]!;
        worldT[j] = [t[0], t[1] + groundShiftY, t[2]];
      }
      const wj = quatRotate(worldQ[j]!, [J[3 * j]!, J[3 * j + 1]!, J[3 * j + 2]!]);
      result.worldJoints[3 * j] = wj[0] + worldT[j]![0];
      result.worldJoints[3 * j + 1] = wj[1] + worldT[j]![1];
      result.worldJoints[3 * j + 2] = wj[2] + worldT[j]![2];
      writeMat4(result.boneMatrices, j, worldQ[j]!, worldT[j]!);
    }

    // 2. Write 64 control dual quaternions, then apply 24 procedural swing-twist limb helpers.
    const effectiveQ = worldQ.slice();
    const effectiveT = worldT.slice();
    const { limbs } = this.twist;
    for (const limb of limbs) {
      const b = limb.bone;
      const c = limb.child;
      const bx = J[3 * b]!;
      const by = J[3 * b + 1]!;
      const bz = J[3 * b + 2]!;
      const rawAxis: Vec = [J[3 * c]! - bx, J[3 * c + 1]! - by, J[3 * c + 2]! - bz];
      const axisLen = long(rawAxis[0], rawAxis[1], rawAxis[2]) || 1;
      const axis: Vec = [rawAxis[0] / axisLen, rawAxis[1] / axisLen, rawAxis[2] / axisLen];

      const { twistAngle } = swingTwist(localQ[limb.driver]!, axis);
      const basePos: Vec = [bx, by, bz];
      const wBase = quatRotate(worldQ[b]!, basePos);
      const worldPivot: Vec = [
        wBase[0] + worldT[b]![0],
        wBase[1] + worldT[b]![1],
        wBase[2] + worldT[b]![2],
      ];

      // For proximal limbs (upper arm, thigh), strip own axial twist at the proximal socket (0%)
      // and ramp it cleanly across 25% -> 50% -> 75% -> 100% at the distal joint.
      // For distal limbs (forearm, shin), ramp the child's axial twist across 0% -> 25% -> 50% -> 75% -> 100%.
      if (limb.stripOwnTwist) {
        const unTwist = quatAxisAngle(axis, -twistAngle);
        const q0 = quatMul(worldQ[b]!, unTwist);
        const r0 = quatRotate(q0, basePos);
        effectiveQ[b] = q0;
        effectiveT[b] = [worldPivot[0] - r0[0], worldPivot[1] - r0[1], worldPivot[2] - r0[2]];
      }

      for (let h = 0; h < 3; h++) {
        const frac = (h + 1) * 0.25;
        const delta = limb.stripOwnTwist ? (frac - 1) * twistAngle : frac * twistAngle;
        const qh = quatMul(worldQ[b]!, quatAxisAngle(axis, delta));
        const rh = quatRotate(qh, basePos);
        const th: Vec = [worldPivot[0] - rh[0], worldPivot[1] - rh[1], worldPivot[2] - rh[2]];
        writeDualQuat(result.dualQuats, limb.helperBase + h, qh, th);
      }
    }

    for (let j = 0; j < count; j++) {
      writeDualQuat(result.dualQuats, j, effectiveQ[j]!, effectiveT[j]!);
    }

    // 3. Compute 16 anatomical pose-space corrective & facial expression drivers.
    const d = result.drivers;
    d.fill(0);
    const rotOf = (name: string): Vec => deltaAngle[this.jointMap.get(name) ?? 0]!;
    const lArm = rotOf("left_arm");
    const rArm = rotOf("right_arm");
    const lElb = rotOf("left_elbow");
    const rElb = rotOf("right_elbow");
    const lLeg = rotOf("left_leg");
    const rLeg = rotOf("right_leg");
    const lKnee = rotOf("left_knee");
    const rKnee = rotOf("right_knee");
    const sp1 = rotOf("spine_1");
    const sp2 = rotOf("spine_2");
    const sp3 = rotOf("spine_3");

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
